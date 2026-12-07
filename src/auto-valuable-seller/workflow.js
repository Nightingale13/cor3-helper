import { running, sendCmd, waitForEvent, log, setCachedMapData, setLastServersData,
    updateServersUI, updateDownloadsUI } from './state.js';
import { ensureServerAccess, setEndpoint } from './server-access.js';
import { ensureSearchOnlyLoadout } from './loadout.js';
import { bridge, context, persist, request as rawRequest, setValuableDeadline } from './runtime.js';
import { dailySafety } from '../shared/daily-valuable.js';
import { serverPlan, protectedJobServers, searchCycle, manualSearchCycle, generatedFileIds, canSearch, canDownload, valuable, itemId, itemKey, bestOffers, offerPrice, jobProtection, collectionComplete, skipCollectedCycle } from '../shared/valuable-planner.js';
import { HOME_SERVER_ID, MARKET_SELL_ORDER } from '../shared/server-constants.js';
import { requireCreditRoom, isCreditSaleError } from '../shared/credit-cap.js';
import { isTransientAutomationError, automationRetrySeconds } from '../shared/automation-recovery.js';

// Recorded searches reduced countdowns by both 30 and 60 minutes. Reserve the
// larger observed reduction, plus the access margin checked below.
const SEARCH_COST_MS = 60 * 60000;
let mapData, progress, servers, downloads, salesUncertain, collectionIncomplete;
let runProgress;
let runOptions = {};
async function request(name, action, data, timeout, creditSale) {
    let guards = runOptions.automatic ? { notAfter: runOptions.notAfter } : undefined;
    if (runOptions.automatic && name === 'sai' && ['file.search-valuable', 'log.search-valuable', 'file.download', 'log.download'].includes(action)) {
        await freshMap();
        const safe = dailySafety(await context(), mapData, { serverIds: [data.serverId] });
        if (!runOptions.serverIds?.includes(data.serverId) || !safe.ready || !safe.serverIds?.includes(data.serverId))
            throw Object.assign(new Error(safe.message || 'Server is outside the approved daily plan.'), { code: 'daily_waiting', notSent: true });
        guards = { notAfter: Math.min(runOptions.notAfter, safe.notAfter), protectManual: true };
    }
    return rawRequest(name, action, data, timeout, creditSale, guards);
}
function reportProgress(message, updates = {}) {
    runProgress = { ...runProgress, nextAt: null, ...updates, message, at: Date.now() };
    window.postMessage({ type: 'COR3_VALUABLE_RUN_PROGRESS', progress: runProgress }, '*');
}
function publish() { updateServersUI({ servers }); updateDownloadsUI({ files: [...downloads.values()] }); }
function check() { if (!running) throw new Error('Aborted'); }
async function saleCredits(proceeds) {
    let failures = 0;
    while (running) {
        try {
            const data = await request('profile', 'get.credits');
            requireCreditRoom(data?.balance, proceeds);
            return { balance: data.balance, proceeds, at: Date.now(), retried: failures > 0 };
        } catch (error) {
            check();
            if (isTransientAutomationError(error)) {
                const seconds = automationRetrySeconds(++failures), until = Date.now() + seconds * 1000;
                log('Credit balance check delayed: ' + error.message + ' Retrying in ' + seconds + 's.', 'warn');
                reportProgress('Waiting to check credit balance · retrying in ' + seconds + 's', { nextAt: until, stopped: false });
                // No sale or server mutation is sent until a new balance reply succeeds.
                while (running && Date.now() < until) await new Promise(resolve => setTimeout(resolve, Math.min(200, until - Date.now())));
                check();
                continue;
            }
            const problem = isCreditSaleError(error) ? error : Object.assign(
                new Error('Stopped selling: could not confirm your credit balance.'), { code: 'credit_balance_unavailable', notSent: true });
            reportProgress(problem.message, { stopped: true });
            throw problem;
        }
    }
    check();
}
function failed(error) {
    if (!running || error.message === 'Aborted' || (isTransientAutomationError(error) && (error.rejected || error.notSent)) ||
        ['maintenance_window_closed', 'daily_waiting'].includes(error.code)) throw error;
    log(error.message, 'warn');
}
async function freshMap() {
    check();
    mapData = await request('network-map', 'get.map');
    if (!Array.isArray(mapData?.servers) || !Array.isArray(mapData.connections)) throw new Error('Could not read the live server map.');
    setCachedMapData({ servers: Object.fromEntries(mapData.servers.map(server => [server.id, server])) });
    for (const server of mapData.servers) {
        const cycle = progress[server.id];
        if (!cycle) continue;
        if (server.isInMaintenance === true) cycle.sawMaintenance = true;
        // Keep the earliest observed countdown, including reductions caused by
        // searches. Its expiry alone does not prove that maintenance finished.
        const deadline = Date.parse(server.timeUntilMaintenance), previous = Date.parse(cycle.maintenanceDeadline);
        if (Number.isFinite(deadline) && (!Number.isFinite(previous) || deadline < previous)) cycle.maintenanceDeadline = server.timeUntilMaintenance;
    }
    return mapData;
}

async function inventory() {
    reportProgress('Reading downloaded valuables…');
    const options = await bridge('COR3_VALUABLE_DESKTOP_ROOT', {}, 20000);
    const folder = options?.folders?.find(folder => folder.name === 'Downloads');
    if (!folder) throw new Error('Downloads folder is unavailable');
    const data = await request('desktop', 'open.folder', { folderId: folder.id, source: 'desktop' });
    if (!Array.isArray(data?.files)) throw new Error('Downloads could not be read');
    for (const file of data.files.filter(file => file.isValuable)) {
        let analysis;
        try { analysis = await request('desktop', 'get.file.analysis', { fileId: file.id, source: 'desktop' }); }
        catch (error) { failed(error); }
        downloads.set('file:' + file.id, { ...downloads.get('file:' + file.id), id: file.id, name: file.name,
            source: analysis?.source || 'Downloads', basePrice: analysis?.basePrice ?? file.basePrice ?? null,
            status: downloads.get('file:' + file.id)?.status === 'SOLD' ? 'SOLD' : 'READY', tags: analysis?.tags || [], reason: '' });
    }
    publish();
}

async function quotes() {
    const result = [];
    for (const market of MARKET_SELL_ORDER) {
        check();
        reportProgress('Checking offers at ' + market.name + '…');
        try {
            if (!await setEndpoint(market.serverId || HOME_SERVER_ID)) continue;
            const data = await request('market', 'get.sellable-items', { marketId: market.id });
            if (!Array.isArray(data?.items)) throw new Error(market.name + ': invalid market quote');
            result.push({ market, items: data.items });
            for (const item of data.items) {
                const id = itemId(item);
                if (!id || !['file', 'log'].includes(String(item.itemType || 'file').toLowerCase())) continue;
                const key = itemKey(item), old = downloads.get(key);
                downloads.set(key, { ...old, id, name: item.name || item.fileName || old?.name || 'Valuable ' + String(item.itemType || 'file'),
                    source: old?.source || 'Downloads', status: old?.status === 'SOLD' ? 'SOLD' : 'READY',
                    basePrice: item.basePrice ?? old?.basePrice ?? null, reason: '' });
            }
        } catch (error) { failed(error); }
    }
    for (const offer of bestOffers(result)) {
        const row = downloads.get(offer.key);
        if (row) Object.assign(row, { price: offer.price, market: offer.market.name, reason: '' });
    }
    publish();
    return result;
}

async function sellAll(start, end) {
    if (salesUncertain) return 0;
    const attempted = new Set(), saleItems = new Set();
    let sold = 0;
    const reportSales = message => reportProgress(message, {
        phase: 'selling', itemsSold: sold, itemTotal: saleItems.size,
        completed: Math.max(runProgress.completed, start + (saleItems.size ? sold / saleItems.size : 0) * (end - start))
    });
    reportProgress('Checking buyers for valuables…', { phase: 'selling', itemsSold: 0, itemTotal: null, completed: start });
    for (let pass = 0; pass < MARKET_SELL_ORDER.length && running; pass++) {
        const offers = bestOffers((await quotes()).map(quote => ({ ...quote,
            items: quote.items.filter(item => downloads.get(itemKey(item))?.status !== 'SOLD' &&
                !attempted.has(itemKey(item) + ':' + quote.market.id)) })));
        for (const offer of offers) saleItems.add(offer.key);
        reportSales('Checking buyers for remaining valuables…');
        if (!offers.length) break;
        for (const market of MARKET_SELL_ORDER) {
            const selected = offers.filter(offer => offer.market.id === market.id);
            if (!selected.length) continue;
            check();
            if (!await setEndpoint(market.serverId || HOME_SERVER_ID)) {
                for (const offer of selected) attempted.add(offer.key + ':' + market.id);
                continue;
            }
            for (const offer of selected) {
                check();
                attempted.add(offer.key + ':' + market.id);
                const row = downloads.get(offer.key);
                let accepted = false, saleRequested = false;
                try {
                    let item, creditSale;
                    do {
                        const latest = await request('market', 'get.sellable-items', { marketId: market.id });
                        item = latest?.items?.find(item => itemKey(item) === offer.key);
                        if (!item) break;
                        creditSale = await saleCredits(offerPrice(item));
                        // A cooldown may have changed the quote as well as the
                        // balance. Refresh both before authorizing the sale.
                    } while (creditSale.retried);
                    if (!item) continue;
                    log('Selling ' + row.name + ' at ' + market.name);
                    reportProgress('Selling ' + row.name + ' at ' + market.name + '…');
                    saleRequested = true;
                    const result = await request('market', 'sell.items', { marketId: market.id,
                        items: [{ itemType: item.itemType || 'file', itemId: itemId(item) }] }, undefined, creditSale);
                    accepted = true;
                    if (!result?.items?.some(soldItem => itemKey(soldItem) === offer.key)) {
                        const after = await request('market', 'get.sellable-items', { marketId: market.id });
                        if (!Array.isArray(after?.items) || after.items.some(remaining => itemKey(remaining) === offer.key))
                            throw new Error('Sale response did not confirm the item');
                    }
                    Object.assign(row, { status: 'SOLD', reason: '', price: offerPrice(item), market: market.name });
                    sold++;
                    publish();
                    reportSales('Sold ' + row.name + ' at ' + market.name + '.');
                } catch (error) {
                    failed(error);
                    const uncertain = saleRequested && (accepted || (!error.rejected && !error.notSent));
                    Object.assign(row, { status: uncertain ? 'UNCONFIRMED' : 'UNSOLD', reason: error.message }); publish();
                    if (isCreditSaleError(error)) { reportProgress(error.message, { stopped: true }); throw error; }
                    // A lost acknowledgement is reconciled by the next manual
                    // run's fresh market quotes, never replayed during this run.
                    if (uncertain) { salesUncertain = true; return sold; }
                }
            }
        }
    }
    for (const row of downloads.values()) if (row.status === 'READY') Object.assign(row, { status: 'UNSOLD', reason: 'No reachable buyer' });
    publish();
    reportProgress('Sale checks complete.', { completed: end });
    return sold;
}

async function list(serverId, kind) {
    try {
        const data = await request('sai', kind === 'files' ? 'get.files' : 'get.logs', { serverId });
        if (!Array.isArray(data?.[kind])) throw new Error('Invalid ' + kind + ' response');
        return data[kind];
    } catch (error) {
        if (error.message.includes(kind === 'files' ? 'sai-files-not-available' : 'sai-logs-not-available')) return null;
        throw error;
    }
}

async function collectKnown(server, cycle, files, logs) {
    for (const [kind, entries] of [['file', files], ['log', logs]]) {
        for (const item of (entries || []).filter(item => valuable(item) && item.isValuableMarked !== false)) {
            check();
            const original = kind === 'file' ? itemId(item) : item.seq;
            if (original === undefined || original === null) continue;
            const key = kind + ':' + original;
            if (!canDownload(cycle.downloads[key])) continue;
            const latest = await context();
            if (latest.helperMode) throw new Error('Helper-Only Mode is on');
            const protection = protectedJobServers(latest, mapData, runOptions.automatic ? 'all' : jobProtection(latest.valuableJobProtection));
            if (protection.unknown || protection.protectedIds.has(server.id)) throw Object.assign(
                new Error('Collection deferred to protect unfinished jobs.'), { code: 'job_protected' });
            log(server.name + ': downloading ' + (item.name || item.message || 'valuable log'));
            reportProgress('Downloading ' + (item.name || item.message || 'valuable log') + ' from ' + server.name + '…');
            cycle.downloads[key] = { state: 'pending', at: Date.now() };
            await persist(progress);
            try {
                await request('sai', kind === 'file' ? 'file.download' : 'log.download',
                    { serverId: server.id, ...(kind === 'file' ? { fileId: original } : { seq: original }) }, 30000);
                cycle.downloads[key].state = 'confirmed';
                cycle.lastCollectedAt = Date.now();
                await persist(progress);
            } catch (error) {
                cycle.downloads[key].state = error.rejected || error.notSent ? 'rejected' : 'uncertain';
                if (running) await persist(progress);
                throw error;
            }
        }
    }
}

async function activeSearch(server, cycle, kind, power) {
    if (!canSearch(cycle.searches[kind])) return false;
    const latest = await context();
    if (latest.helperMode) throw new Error('Helper-Only Mode is on');
    const protection = protectedJobServers(latest, mapData, runOptions.automatic ? 'all' : jobProtection(latest.valuableJobProtection));
    if (protection.unknown || protection.protectedIds.has(server.id)) return false;
    const info = mapData.servers.find(info => info.id === server.id);
    const until = Date.parse(info?.timeUntilMaintenance);
    if (info?.isInMaintenance || (Number.isFinite(until) && until - Date.now() <= SEARCH_COST_MS + 120000)) return false;
    const path = serverPlan(mapData).find(item => item.id === server.id)?.path;
    if (!path || path.some(step => {
        const gateway = mapData.servers.find(info => info.id === step.id);
        return gateway?.isInMaintenance || Date.parse(gateway?.timeUntilMaintenance) - Date.now() <= 120000;
    })) return false;
    cycle.searches[kind] = { state: 'pending', power, at: Date.now() };
    await persist(progress);
    try {
        const result = await request('sai', kind === 'files' ? 'file.search-valuable' : 'log.search-valuable', { serverId: server.id }, 30000);
        cycle.searches[kind].state = 'confirmed';
        if (Number.isFinite(result?.searchPowerUsed)) cycle.searches[kind].usedPower = result.searchPowerUsed;
        await persist(progress);
        return true;
    } catch (error) {
        cycle.searches[kind].state = error.rejected || error.notSent ? 'rejected' : 'uncertain';
        // Retain pending/uncertain history even if Stop prevents this last write.
        if (running) await persist(progress);
        throw error;
    }
}

export async function runValuableWorkflow(collect = false, options = {}) {
    runOptions = options;
    if (!options.automatic) setValuableDeadline(Infinity);
    servers = []; downloads = new Map(); salesUncertain = false; collectionIncomplete = false;
    runProgress = { mode: collect ? 'seller' : 'search', completed: 0, total: null, serversCompleted: 0, serverTotal: null };
    reportProgress(collect ? 'Preparing collection…' : 'Preparing scan…');
    const initial = await context(true);
    if (initial.helperMode) throw new Error('Helper-Only Mode is on');
    if (collect) await saleCredits(0);
    progress = initial.valuableCollectionProgress && typeof initial.valuableCollectionProgress === 'object' ? initial.valuableCollectionProgress : {};
    const previousRows = new Map((initial.valuableServersData?.servers || []).map(row => [row.id, row]));
    if (collect) {
        const previous = progress._lastRun?.startedAt;
        if (Number.isFinite(previous)) log('Last collection started: ' + new Date(previous).toLocaleString());
        progress._lastRun = { startedAt: Date.now() };
        await persist(progress);
    }
    setLastServersData({ servers });
    log(collect ? '=== Collect & sell all started ===' : '=== Server scan started ===');
    await freshMap();
    reportProgress('Preparing server access…', { total: collect ? 100 : serverPlan(mapData).length + 2, serverTotal: serverPlan(mapData).length });
    // Finish existing downloads before opening any new maintenance countdowns.
    try { await inventory(); } catch (error) { failed(error); }
    // Reserve progress for existing downloads, collection, final sales and cleanup.
    let sold = collect ? await sellAll(0, 10) : (await quotes(), 0);
    if (salesUncertain) {
        reportProgress('Stopped: a sale could not be confirmed.', { stopped: true });
        log('Stopped: sale confirmation missing. Run again to check the remaining items.', 'warn');
        updateMaintenance();
        return { complete: false, salesUncertain: true };
    }
    await freshMap();
    const plan = serverPlan(mapData).filter(server => !options.automatic || options.serverIds?.includes(server.id));
    const collectionProgress = completed => collect ? 10 + (plan.length ? completed / plan.length : 1) * 60 : completed + 1;
    reportProgress('Server preparation complete.', { phase: collect ? 'collecting' : 'scanning',
        itemsSold: null, itemTotal: null, completed: collectionProgress(0), total: collect ? 100 : plan.length + 2, serverTotal: plan.length });
    for (let index = 0; index < plan.length; index++) {
        check();
        const server = plan[index];
        reportProgress((collect ? 'Collecting from ' : 'Scanning ') + server.name + '…', { completed: collectionProgress(index), serversCompleted: index });
        const row = { id: server.id, name: server.name, serverTypeName: server.typeName, status: 'SCANNING', files: [], logs: [], reason: '' };
        servers.push(row); publish();
        try {
            const info = mapData.servers.find(info => info.id === server.id);
            const cachedCycle = progress[server.id];
            // Older versions recorded this terminal state in the server list.
            // Promote it once so an upgrade need not revisit completed servers.
            const recordedSearches = Object.values(cachedCycle?.searches || {});
            const confirmed = record => record === true || record?.state === 'confirmed';
            if (cachedCycle && previousRows.get(server.id)?.status === 'WAITING FOR REFRESH' && recordedSearches.length &&
                recordedSearches.every(confirmed) && Object.values(cachedCycle.downloads || {}).every(confirmed))
                cachedCycle.completedAt ||= cachedCycle.lastCollectedAt || Math.max(...Object.values(cachedCycle.searches).map(record => record.at || 0));
            const localCycle = searchCycle(cachedCycle, info, null);
            if (collect && !options.freshSearch && skipCollectedCycle(localCycle, info, initial.valuableMaintenanceFinished?.[server.id])) {
                progress[server.id] = localCycle;
                Object.assign(row, { files: previousRows.get(server.id)?.files || [], logs: previousRows.get(server.id)?.logs || [],
                    status: 'WAITING FOR REFRESH', reason: 'Already collected this cycle; skipped using saved history.' });
                log(server.name + ': ' + row.reason);
                continue;
            }
            if (collect) await saleCredits(0);
            await freshMap();
            const current = serverPlan(mapData).find(item => item.id === server.id);
            if (!current?.path || current.isInMaintenance) { row.status = 'UNAVAILABLE'; row.reason = 'Server or access route is unavailable'; continue; }
            if (!await ensureServerAccess(server.id)) { row.status = 'UNAVAILABLE'; row.reason = 'Could not establish access'; continue; }
            let files = await list(server.id, 'files'), logs = await list(server.id, 'logs');
            const existingCycle = searchCycle(progress[server.id], mapData.servers.find(info => info.id === server.id), files);
            const cycle = collect && options.freshSearch && !options.automatic ? manualSearchCycle(existingCycle) : existingCycle;
            progress[server.id] = cycle;
            if (!collectionComplete(cycle, files, logs)) delete cycle.completedAt;
            row.files = (files || []).filter(valuable); row.logs = (logs || []).filter(valuable);
            row.status = row.files.length || row.logs.length ? 'KNOWN' : 'UNSEARCHED';
            if (!collect) continue;
            if (files === null && logs === null) { row.status = 'UNAVAILABLE'; row.reason = 'Files and logs are not available'; continue; }
            const latest = await context();
            const protectedState = protectedJobServers(latest, mapData, runOptions.automatic ? 'all' : jobProtection(latest.valuableJobProtection));
            if (protectedState.unknown || protectedState.protectedIds.has(server.id)) {
                row.status = 'JOB PROTECTED'; row.reason = protectedState.unknown ? 'Job data unavailable; collection deferred' : 'Searches and downloads deferred for unfinished jobs';
                continue;
            }
            await collectKnown(server, cycle, files, logs);
            if (![['files', files], ['logs', logs]].some(([kind, entries]) => entries !== null && canSearch(cycle.searches[kind]))) {
                const complete = collectionComplete(cycle, files, logs);
                if (complete) cycle.completedAt ||= Date.now();
                row.status = complete ? 'WAITING FOR REFRESH' : 'UNCONFIRMED';
                row.reason = complete ? 'Already attempted this cycle; waiting for a confirmed server refresh.' :
                    'An earlier search or download is unconfirmed; it has not been repeated.';
                log(server.name + ': ' + row.reason);
                continue;
            }
            const power = await ensureSearchOnlyLoadout(server.id);
            if (!power) { row.status = 'UNAVAILABLE'; row.reason = 'No compatible search software'; continue; }
            let searched = false;
            for (const kind of ['files', 'logs']) {
                if ((kind === 'files' ? files : logs) === null) continue;
                await freshMap();
                if (await activeSearch(server, cycle, kind, power)) {
                    searched = true;
                    row.searched = true;
                    // Collect immediately after each search, before a second
                    // search can shorten the deadline again.
                    if (kind === 'files') files = await list(server.id, 'files');
                    else logs = await list(server.id, 'logs');
                    if (!cycle.generated?.length) cycle.generated = generatedFileIds(files || []);
                    await collectKnown(server, cycle, files, logs);
                }
            }
            row.files = (files || []).filter(valuable); row.logs = (logs || []).filter(valuable);
            const complete = collectionComplete(cycle, files, logs);
            row.status = complete ? 'COLLECTED' : 'SEARCH DEFERRED';
            row.reason = complete ? '' : 'Some searches or downloads were not completed or confirmed.';
            if (complete) cycle.completedAt ||= Date.now();
            row.searched = searched;
        } catch (error) {
            if (isCreditSaleError(error)) throw error;
            if (error.code !== 'job_protected') collectionIncomplete = true;
            failed(error); row.status = error.code === 'job_protected' ? 'JOB PROTECTED' : 'ERROR'; row.reason = error.message;
        }
        finally {
            if (running) {
                await persist(progress); publish();
                reportProgress('Processed ' + server.name + '.', { completed: collectionProgress(index + 1), serversCompleted: index + 1 });
            }
        }
    }
    reportProgress(collect ? 'Selling remaining valuables…' : 'Checking final market offers…');
    if (collect) {
        try { await inventory(); } catch (error) { failed(error); }
        sold += await sellAll(70, 99);
    } else await quotes();
    await freshMap();
    const deferred = collect ? servers.filter(row => ['ERROR', 'UNAVAILABLE', 'JOB PROTECTED', 'SEARCH DEFERRED', 'UNCONFIRMED'].includes(row.status)).length : 0;
    const searched = servers.filter(row => row.searched).length;
    collectionIncomplete ||= deferred > 0;
    const unsold = collect ? [...downloads.values()].filter(row => row.status !== 'SOLD').length : 0;
    const complete = !salesUncertain && !unsold && !collectionIncomplete;
    if (collect && complete) progress._lastRun.finishedAt = Date.now();
    await persist(progress);
    updateMaintenance();
    reportProgress(salesUncertain ? 'Stopped: a sale could not be confirmed.' : unsold ? 'Collection finished with ' + unsold + ' unsold valuable item(s).' : collectionIncomplete ?
        collect ? 'Collection partial: sold ' + sold + ' valuable item(s); ' + deferred + ' server(s) deferred. See Servers for reasons.' : 'Some servers could not be scanned. See Servers for reasons.' :
        collect ? 'Searched ' + searched + ' server(s); sold ' + sold + ' valuable item(s).' : 'Scan complete.',
        { serversSearched: searched, serversDeferred: deferred, ...(!complete ? { stopped: true } : { phase: 'complete', completed: collect ? 100 : plan.length + 2 }) });
    log(salesUncertain ? 'Stopped: sale confirmation missing. Run again to check the remaining items.' :
        collect ? '=== Collection ' + (!complete ? 'partial' : 'complete') + ': sold ' + sold + ' valuable item(s), searched ' + searched + ' server(s), ' + deferred + ' deferred' + (unsold ? ', ' + unsold + ' unsold' : '') + ' ===' : complete ? '=== Scan complete ===' : '=== Scan incomplete ===', complete ? 'success' : 'warn');
    return { complete, salesUncertain, sold, unsold, searched, deferred };
}

function updateMaintenance() {
    window.postMessage({ type: 'COR3_VALUABLE_MAINTENANCE_UPDATE', data: { servers: mapData.servers.filter(server =>
        server.timeUntilMaintenance || server.maintenanceEndsAt).map(server => ({ ...server })) } }, '*');
}
