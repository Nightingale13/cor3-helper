import { ServerMap, FALLBACK_PATH_MAP } from './server-map.js';
import { HOME_SERVER_ID, MARKET_SERVER_IDS } from './server-constants.js';

export const JOB_PROTECTION = { off: 'Off', taken: 'Protect taken jobs', all: 'Protect all unfinished jobs' };
export const jobProtection = value => Object.hasOwn(JOB_PROTECTION, value) ? value : 'taken';
export const itemId = item => item?.itemId || item?.fileId || item?.id;
export const valuable = item => Number.isFinite(item?.basePrice) && item.basePrice > 0 && Array.isArray(item.tags) && item.tags.length > 0;
export const itemKey = item => String(item.itemType || 'file').toLowerCase() + ':' + itemId(item);
export function offerPrice(item) {
    return [item.price, item.sellPrice, item.credits, item.totalPrice].find(value => Number.isFinite(value) && value >= 0) ?? null;
}

export function serverPlan(mapData) {
    const graph = new ServerMap(); graph.update(mapData);
    return Object.values(graph.getAllServers()).filter(server => server.id !== HOME_SERVER_ID && server.typeName !== 'Home')
        .map(server => ({ ...server, path: graph.findBestReachablePath(server.id) }))
        .sort((a, b) => (b.path?.length || 0) - (a.path?.length || 0) ||
            (Date.parse(a.timeUntilMaintenance) || Infinity) - (Date.parse(b.timeUntilMaintenance) || Infinity) || a.name.localeCompare(b.name));
}

export function protectedJobServers(context, mapData, setting) {
    setting = jobProtection(setting);
    const protectedIds = new Set();
    if (setting === 'off') return { protectedIds, unknown: false };
    const graph = new ServerMap(); graph.update(mapData);
    const markets = ['marketData', 'darkMarketData', 'soyuzMarketData', 'usolMarketData'];
    const done = new Set((context.autoJobsCompletedResults || []).filter(job => job.status === 'done').map(job => job.jobId));
    const finished = new Set(['DONE', 'COMPLETED', 'FAILED', 'DISMISSED', 'EXPIRED', 'CANCELLED']);
    // A completed server job is still occasionally present in an older open list.
    for (const key of markets) for (const job of context[key]?.recentJobs || []) {
        if (job.isCompleted || finished.has(String(job.status || '').toUpperCase())) done.add(job.id || job.jobId);
    }
    let unknown = false;
    for (const key of markets) {
        const market = context[key];
        if (!market || !Array.isArray(market.jobs) || !Array.isArray(market.recentJobs)) { unknown = true; continue; }
        const jobs = [...market.recentJobs.filter(job => String(job.status).toUpperCase() === 'TAKEN'),
            ...(setting === 'all' ? market.jobs : [])];
        for (const job of jobs) {
            if (done.has(job.id || job.jobId) || job.isCompleted || job.isExpired ||
                finished.has(String(job.status || '').toUpperCase())) continue;
            const servers = [...(job.relatedServers || []), ...(job.serverId ? [{ id: job.serverId }] : []),
                ...(job.conditions?.serverConfigId ? [{ id: job.conditions.serverConfigId }] : [])];
            if (!servers.length) unknown = true;
            for (const server of servers) {
                const id = server.id || graph.getServerIdByName(server.serverName);
                if (!id) { unknown = true; continue; }
                protectedIds.add(id);
                const path = graph.findBestReachablePath(id) || FALLBACK_PATH_MAP[server.serverName];
                if (!path) { unknown = true; continue; }
                for (const step of path) protectedIds.add(step.id);
            }
            // Preserve the route needed to claim an accepted job's reward too.
            const marketKey = { darkMarketData: 'dark', soyuzMarketData: 'soyuz', usolMarketData: 'usol' }[key];
            const marketId = MARKET_SERVER_IDS[marketKey];
            if (marketId) for (const step of graph.findBestReachablePath(marketId) || []) protectedIds.add(step.id);
        }
    }
    return { protectedIds, unknown };
}

export function generatedFileIds(files) {
    return files.filter(file => file.source === 'generated' && itemId(file)).map(itemId).sort();
}

export function searchCycle(previous, server, files, maintenanceFinishedAt) {
    const generated = generatedFileIds(files);
    const regenerated = previous?.generated?.length && generated.length && !previous.generated.some(id => generated.includes(id));
    // A countdown ending means maintenance is due, not that it has finished.
    // If maintenance happened while offline, require both a cleared live timer
    // and regenerated server content before treating this as a new cycle.
    const refreshedOffline = Date.parse(previous?.maintenanceDeadline) <= Date.now() &&
        Object.hasOwn(server, 'timeUntilMaintenance') && server.timeUntilMaintenance === null && regenerated;
    const end = Date.parse(server.maintenanceEndsAt);
    const lastAction = Math.max(previous?.startedAt || 0, previous?.completedAt || 0, ...Object.values(previous?.searches || {}).map(record => record?.at).filter(Number.isFinite),
        ...Object.values(previous?.downloads || {}).map(record => record?.at).filter(Number.isFinite));
    const completedMaintenance = Number.isFinite(end) && end <= Date.now() && lastAction > 0 && end > lastAction;
    const fresh = previous && server.isInMaintenance === false && !(end > Date.now()) &&
        (previous.sawMaintenance === true || completedMaintenance || refreshedOffline ||
            (Number.isFinite(maintenanceFinishedAt) && maintenanceFinishedAt <= Date.now() && maintenanceFinishedAt > lastAction));
    return fresh || !previous ? { startedAt: Date.now(), generated, searches: {}, downloads: {}, maintenanceDeadline: server.timeUntilMaintenance || null,
        sawMaintenance: server.isInMaintenance === true } :
        { ...previous, sawMaintenance: previous.sawMaintenance === true || server.isInMaintenance === true,
            generated: previous.generated?.length ? previous.generated : generated,
            searches: previous.searches || {}, downloads: previous.downloads || {} };
}

export const canSearch = record => !record || record.state === 'rejected';
export const canDownload = record => !record || record.state === 'rejected';

export function collectionComplete(cycle, files, logs) {
    if (files === null && logs === null) return false;
    return [['files', files], ['logs', logs]].every(([kind, entries]) => entries === null ||
        (!canSearch(cycle.searches[kind]) && entries.filter(item => valuable(item) && item.isValuableMarked !== false)
            .every(item => !canDownload(cycle.downloads[(kind === 'files' ? 'file:' + itemId(item) : 'log:' + item.seq)]))));
}

// An elapsed countdown is not a refresh. Only probe a completed server again
// when its live countdown has cleared and its contents could have regenerated.
export function skipCollectedCycle(cycle, server) {
    if (!Number.isFinite(cycle?.completedAt) || cycle.completedAt <= 0 || cycle.completedAt > Date.now()) return false;
    const couldHaveRefreshed = Date.parse(cycle.maintenanceDeadline) <= Date.now() &&
        server.isInMaintenance === false && server.timeUntilMaintenance === null;
    return !couldHaveRefreshed;
}

export function bestOffers(quotes) {
    const offers = new Map();
    for (const quote of quotes) for (const item of quote.items || []) {
        if (!itemId(item) || !['file', 'log'].includes(String(item.itemType || 'file').toLowerCase())) continue;
        const key = itemKey(item), price = offerPrice(item), old = offers.get(key);
        if (!old || (price !== null && (old.price === null || price > old.price))) offers.set(key, { ...quote, item, price, key });
    }
    return [...offers.values()];
}
