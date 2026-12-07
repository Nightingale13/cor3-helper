import { running, log, delay, humanDelay, setCachedMapData, updateMaintenanceUI } from './state.js';
import { request, bridge, context, setValuableDeadline } from './runtime.js';
import { ensureServerAccess, setEndpoint } from './server-access.js';
import { ensureSearchOnlyLoadout, getLoadoutData } from './loadout.js';
import { findBestSoftwareLoadout, findSearchSoftwareForServerType } from '../shared/loadout-resolver.js';
import { protectedJobServers, serverPlan } from '../shared/valuable-planner.js';
import { MARKET_SELL_ORDER, HOME_SERVER_ID } from '../shared/server-constants.js';
import { MARKET_KEYS, dailySafety, dailyWindow, maintenanceTargets, dailyStateForWindow, retryableDailyDeferral, DAILY_VALUABLE_AVAILABLE } from '../shared/daily-valuable.js';
import { runValuableWorkflow } from './workflow.js';
import { CREDIT_CAP } from '../shared/credit-cap.js';
import { isTransientAutomationError } from '../shared/automation-recovery.js';

const stopped = () => { if (!running) throw new Error('Aborted'); };
const waiting = message => Object.assign(new Error(message), { code: 'daily_waiting' });
export async function readMaintenanceMap() {
    stopped();
    const map = await request('network-map', 'get.map');
    if (!Array.isArray(map?.servers) || !Array.isArray(map.connections)) throw new Error('Could not read the live server map.');
    setCachedMapData({ servers: Object.fromEntries(map.servers.map(server => [server.id, server])) });
    updateMaintenanceUI({ servers: map.servers.filter(server => server.timeUntilMaintenance || server.maintenanceEndsAt) });
    return map;
}
export async function refreshDailyJobs() {
    const ctx = await context(true);
    const keys = { HOME: 'marketData', D4RK: 'darkMarketData', SOYUZ: 'soyuzMarketData', USOL: 'usolMarketData' };
    for (const market of MARKET_SELL_ORDER) {
        stopped();
        if (!await setEndpoint(market.serverId || HOME_SERVER_ID)) throw waiting('Waiting for current job data from ' + market.name + '.');
        const result = await request('market', 'get.jobs', { marketId: market.id });
        if (!Array.isArray(result?.jobs) || !result.nextJobsResetAt) throw waiting('Waiting for current job data from ' + market.name + '.');
        ctx[keys[market.name]] = { ...result, recentJobs: result.recentJobs || [] };
    }
    await bridge('COR3_VALUABLE_JOBS_PERSIST', { markets: Object.fromEntries(MARKET_KEYS.map(key => [key, ctx[key]])) });
    return ctx;
}
function notify(message, completed, total, extra = {}) {
    window.postMessage({ type: 'COR3_VALUABLE_RUN_PROGRESS', progress: { mode: 'maintenance', phase: 'maintenance',
        completed, total, serversCompleted: completed, serverTotal: total, message, at: Date.now(), ...extra } }, '*');
}
const persistMaintenance = (progress, daily) => bridge('COR3_VALUABLE_MAINTENANCE_PERSIST', { progress, daily });
async function availableSearchTypes(map) {
    const loadout = await getLoadoutData(true);
    if (!loadout || !Array.isArray(loadout.ownedSoftware)) throw waiting('Waiting for current loadout data.');
    return [...new Set(map.servers.map(server => server.serverTypeName))].filter(type => {
        const candidates = findSearchSoftwareForServerType(loadout.ownedSoftware, type);
        return findBestSoftwareLoadout(loadout, candidates, 'SEARCH')?.power > 0;
    });
}

export async function forceMaintenanceBatch(options = {}) {
    const automatic = options.automatic === true;
    const targetOptions = { countdownOnly: automatic };
    if (!automatic) setValuableDeadline(Infinity);
    let ctx = automatic ? await refreshDailyJobs() : await context(true);
    let map = await readMaintenanceMap();
    const saved = ctx.forceMaintenanceProgress || {};
    const progress = { ...saved, servers: { ...(saved.servers || {}) }, startedAt: Date.now(), status: 'running' };
    for (const row of map.servers) {
        const prior = progress.servers[row.id];
        if (prior?.state === 'pending') prior.state = 'uncertain';
        if (prior?.state === 'uncertain' && (row.isInMaintenance === true ||
            (row.timeUntilMaintenance && row.timeUntilMaintenance !== prior.countdown))) progress.servers[row.id] = { ...prior, state: 'reconciled' };
    }
    const protection = protectedJobServers(ctx, map, automatic ? 'all' : ctx.valuableJobProtection);
    if (ctx.helperMode) throw new Error('Helper-Only Mode is on');
    if (protection.unknown) throw waiting('Waiting for current job data.');
    const approved = Array.isArray(options.approvedServers) ? new Set(options.approvedServers.map(server => server.id)) : null;
    if (automatic && !approved && dailySafety(ctx, map, { collection: false }).ready) ctx.dailySearchTypes = await availableSearchTypes(map);
    const safety = automatic ? dailySafety(ctx, map, { collection: false, serverIds: approved ? [...approved] : undefined }) : null;
    const planned = serverPlan(map);
    const targets = (approved ? options.approvedServers.map(server => planned.find(row => row.id === server.id) || server) : maintenanceTargets(map, protection, targetOptions))
        .filter(server => !automatic || safety.serverIds?.includes(server.id));
    if (automatic && !safety.ready) throw waiting(safety.message);
    let completed = 0;
    const failures = new Map();
    const fail = (target, reason) => {
        failures.set(target.id, target.name + ': ' + reason);
        const previous = progress.servers[target.id];
        progress.servers[target.id] = { ...previous,
            state: ['pending', 'uncertain'].includes(previous?.state) ? 'uncertain' : 'deferred', reason, at: Date.now() };
    };
    notify('Checking servers for maintenance…', 0, targets.length);
    try {
        for (const target of targets) {
            stopped();
            map = await readMaintenanceMap(); ctx = await context();
            if (ctx.helperMode) throw new Error('Helper-Only Mode is on');
            let safe = automatic ? dailySafety(ctx, map, { collection: false, serverIds: [target.id] }) : { ready: true };
            let currentProtection = protectedJobServers(ctx, map, automatic ? 'all' : ctx.valuableJobProtection);
            if (currentProtection.unknown) throw waiting('Waiting for current job data.');
            let row = map.servers.find(server => server.id === target.id);
            if (row?.isInMaintenance === true) { completed++; continue; }
            if (!row || (automatic && !Number.isFinite(Date.parse(row.timeUntilMaintenance)))) { fail(target, 'server unavailable or no live countdown for automatic maintenance'); continue; }
            if (!safe.ready || (automatic && !safe.serverIds?.includes(target.id))) throw waiting(safe.message);
            if (automatic) setValuableDeadline(safe.notAfter);
            if (!maintenanceTargets(map, currentProtection, targetOptions).some(server => server.id === target.id)) { fail(target, 'job protected, unavailable route or inconsistent maintenance status'); continue; }
            if (!await ensureServerAccess(target.id)) { fail(target, 'unreachable'); continue; }
            if (!await ensureSearchOnlyLoadout(target.id)) { fail(target, 'search software unavailable'); continue; }
            let confirmed = false;
            let stalledReason = null;
            let searchAction = 'file.search-valuable';
            for (let attempt = 0; running; attempt++) {
                stopped(); map = await readMaintenanceMap(); ctx = await context();
                row = map.servers.find(server => server.id === target.id);
                if (row?.isInMaintenance === true) { confirmed = true; break; }
                if (!row || (automatic && !Number.isFinite(Date.parse(row.timeUntilMaintenance)))) break;
                if (ctx.helperMode) throw new Error('Helper-Only Mode is on');
                currentProtection = protectedJobServers(ctx, map, automatic ? 'all' : ctx.valuableJobProtection);
                if (currentProtection.unknown) throw waiting('Waiting for current job data.');
                if (!maintenanceTargets(map, currentProtection, targetOptions).some(server => server.id === target.id)) break;
                safe = automatic ? dailySafety(ctx, map, { collection: false, serverIds: [target.id] }) : { ready: true };
                if (!safe.ready || (automatic && !safe.serverIds?.includes(target.id))) throw waiting(safe.message);
                if (automatic) setValuableDeadline(safe.notAfter);
                const previous = progress.servers[target.id];
                if (previous?.state === 'uncertain') throw waiting('Rechecking an unconfirmed maintenance search on ' + target.name + '.');
                const before = Date.parse(row.timeUntilMaintenance);
                progress.servers[target.id] = { state: 'pending', at: Date.now(), countdown: row.timeUntilMaintenance, attempt: attempt + 1, action: searchAction };
                await persistMaintenance(progress);
                notify('Forcing maintenance on ' + target.name + '…', completed, targets.length);
                try {
                    await request('sai', searchAction, { serverId: target.id }, 30000, undefined, { notAfter: safe.notAfter, protectManual: true });
                    progress.servers[target.id].state = 'confirmed';
                    await persistMaintenance(progress);
                } catch (error) {
                    progress.servers[target.id].state = error.notSent || error.rejected ? 'rejected' : 'uncertain';
                    if (running) await persistMaintenance(progress);
                    if (!running) throw error;
                    if (!error.notSent && !error.rejected) throw waiting('A maintenance search was not confirmed. Waiting to reconcile the server.');
                    if (error.rejected && !isTransientAutomationError(error)) {
                        if (searchAction === 'file.search-valuable' && /sai-files-not-available/i.test([error.message, error.code].join(' '))) {
                            searchAction = 'log.search-valuable';
                            continue;
                        }
                        stalledReason = error.message || 'Search rejected by the game';
                        break;
                    }
                    throw error;
                }
                await delay(humanDelay());
                // Do not stop at an arbitrary search count, and do not issue
                // another search until the live map confirms real progress.
                let progressed = false;
                for (let check = 0; check < 4; check++) {
                    stopped(); map = await readMaintenanceMap();
                    const after = map.servers.find(server => server.id === target.id);
                    if (after?.isInMaintenance === true) { confirmed = true; break; }
                    const until = Date.parse(after?.timeUntilMaintenance);
                    if (Number.isFinite(until) && (!Number.isFinite(before) || until < before - 1000)) { progressed = true; break; }
                    if (check < 3) await delay(1500);
                }
                if (confirmed) break;
                if (!progressed) { stalledReason = Number.isFinite(before) ? 'countdown did not shorten after a confirmed search' : 'search did not start a countdown or maintenance'; break; }
            }
            map = await readMaintenanceMap();
            confirmed ||= map.servers.find(server => server.id === target.id)?.isInMaintenance === true;
            if (confirmed) {
                completed++;
                progress.servers[target.id] = { state: 'maintenance', at: Date.now() };
                log(target.name + ': maintenance confirmed.', 'success');
                await persistMaintenance(progress);
            } else fail(target, stalledReason || 'maintenance not confirmed');
            notify('Processed ' + target.name + '.', completed, targets.length);
        }
        map = await readMaintenanceMap();
        completed = 0;
        for (const target of targets) {
            const current = map.servers.find(server => server.id === target.id);
            if (current?.isInMaintenance === true) {
                completed++; failures.delete(target.id);
                progress.servers[target.id] = { state: 'maintenance', at: progress.servers[target.id]?.at || Date.now() };
            }
            else if (!failures.has(target.id)) fail(target, current?.timeUntilMaintenance ? 'still counting down' : 'maintenance not confirmed on final check');
        }
        const failed = [...failures.values()];
        progress.completed = completed;
        progress.total = targets.length;
        progress.status = failed.length ? 'partial' : 'complete';
        progress.failed = failed;
        for (const reason of failed) log(reason, 'warn');
        progress.finishedAt = Date.now();
        await persistMaintenance(progress);
        notify(failed.length ? 'Maintenance partial: ' + completed + ' of ' + targets.length + ' confirmed. ' + failed.join('; ') : 'Maintenance complete: ' + completed + ' server(s) confirmed.',
            completed, targets.length, { stopped: failed.length > 0, phase: failed.length ? 'maintenance' : 'complete' });
        return { completed, total: targets.length, failed, deferred: safety?.deferred || [] };
    } finally {
        // UI running locks are released by the common engine completion handler,
        // including every rejected request, cancellation and thrown exception.
        if (running) await readMaintenanceMap().catch(() => {});
    }
}

export async function runDailyValuable() {
    if (!DAILY_VALUABLE_AVAILABLE) return;
    setValuableDeadline(Infinity);
    const settings = await context();
    const window = dailyWindow(settings.dailyValuable);
    if (!window.inside || !settings.dailyValuable?.enabled || settings.helperMode) return;
    setValuableDeadline(window.endAt);
    let ctx = await refreshDailyJobs(), map = await readMaintenanceMap();
    const day = dailyWindow(ctx.dailyValuable).day;
    const previous = dailyStateForWindow(ctx.dailyValuableState, day);
    if (['complete', 'paused'].includes(previous.phase)) return;
    let state = { ...previous, day, phase: 'collecting', startedAt: previous.startedAt || Date.now(), attempts: (previous.attempts || 0) + 1 };
    const save = async patch => { state = { ...state, ...patch, updatedAt: Date.now() }; await persistMaintenance((await context()).forceMaintenanceProgress || {}, state); };
    const balance = await request('profile', 'get.credits');
    if (!Number.isFinite(balance?.balance)) throw waiting('Waiting for a confirmed credit balance.');
    const capped = balance.balance >= CREDIT_CAP;
    const checked = new Set(previous.checkedServerIds || []);
    const savedPending = previous.pendingMaintenanceServerIds || (previous.resumeMaintenance ? previous.plan?.serverIds || [] : []);
    for (const id of savedPending) if (map.servers.find(server => server.id === id)?.isInMaintenance === true ||
        ctx.valuableMaintenanceFinished?.[id] > previous.startedAt) checked.add(id);
    const pending = savedPending.filter(id => !checked.has(id));
    state.checkedServerIds = [...checked];
    const resumeMaintenance = capped || pending.length > 0;
    const scope = pending.length ? pending : serverPlan(map).filter(server => !checked.has(server.id)).map(server => server.id);
    let safety = dailySafety(ctx, map, { collection: !resumeMaintenance, serverIds: scope });
    if (safety.ready && safety.serverCount) {
        ctx.dailySearchTypes = await availableSearchTypes(map);
        safety = dailySafety(ctx, map, { collection: !resumeMaintenance, serverIds: scope });
    }
    if (!safety.ready) { await save({ phase: 'waiting', message: safety.message, deferred: safety.deferred || [] }); return; }
    setValuableDeadline(safety.notAfter);
    await save({ message: resumeMaintenance ? 'Resuming maintenance.' : 'Collecting and selling valuables.', creditCap: capped,
        plan: { notAfter: safety.notAfter, nextResetAt: new Date(safety.nextReset).toISOString(), recoveryMs: safety.recoveryMs,
            serverCount: safety.serverCount, serverIds: safety.serverIds, deferred: safety.deferred,
            window: { start: ctx.dailyValuable.start, end: ctx.dailyValuable.end } } });
    try {
        if (!resumeMaintenance) {
            try {
                const collection = await runValuableWorkflow(true, { automatic: true, notAfter: safety.notAfter, serverIds: safety.serverIds });
                if (!collection?.complete) throw waiting('Collection could not be confirmed. Maintenance deferred.');
                await save({ lastCollection: { at: Date.now(), sold: collection.sold, unsold: collection.unsold,
                    serverCount: safety.serverCount }, itemsSold: (state.itemsSold || 0) + (collection.sold || 0) });
            }
            catch (error) { if (error.code !== 'credit_cap_reached') throw error; log('Credit limit reached; aligning existing maintenance countdowns.', 'warn'); }
        }
        await save({ phase: 'maintenance', resumeMaintenance: true, pendingMaintenanceServerIds: safety.serverIds,
            message: 'Aligning pending maintenance.' });
        const result = await forceMaintenanceBatch({ automatic: true, approvedServers: safety.serverIds.map(id => ({ id })) });
        if (result.failed.length) {
            await save({ phase: 'waiting', message: 'Some maintenance is unfinished. Will recheck the same servers.' });
            return;
        }
        for (const id of safety.serverIds) checked.add(id);
        map = await readMaintenanceMap();
        const remaining = serverPlan(map).filter(server => !checked.has(server.id));
        const latest = { ...await context(), dailySearchTypes: ctx.dailySearchTypes };
        const later = dailySafety(latest, map, { serverIds: remaining.map(server => server.id) });
        const deferred = later.deferred || [];
        const awaitingRecovery = remaining.some(server => server.isInMaintenance && latest.maintenanceTiming?.[server.typeName]?.count >= 2 &&
            (!latest.dailySearchTypes || latest.dailySearchTypes.includes(server.typeName)) && !/EMERMODE/i.test(server.typeName || ''));
        const retryLater = (later.ready && later.serverCount > 0) || deferred.some(retryableDailyDeferral) || awaitingRecovery;
        await save({ phase: retryLater ? 'waiting' : 'complete', deferred, checkedServerIds: [...checked],
            resumeMaintenance: false, pendingMaintenanceServerIds: [],
            message: retryLater ? 'Batch finished; waiting to check remaining servers.' : deferred.length ?
                'Daily run complete; ' + deferred.length + ' server(s) deferred.' : 'Daily collection and maintenance complete.' });
    } catch (error) {
        if (running) await save({ phase: 'waiting', message: error.message });
        throw error;
    }
}
