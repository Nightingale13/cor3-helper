// Read-only observations. Daily scheduling uses complete cycles alongside live job/reset checks.
export const MAINTENANCE_DIAGNOSTICS_KEY = 'maintenanceDiagnostics';
export const DIAGNOSTIC_RETENTION_MS = 14 * 86400000;
export const MAINTENANCE_ACTIONS = ['file.search-valuable', 'log.search-valuable', 'file.download', 'log.download',
    'file.delete', 'log.delete', 'file.upload', 'transit.add', 'transit.remove'];
const text = (value, max = 100) => typeof value === 'string' ? value.slice(0, max) : null;
const time = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export function maintenanceDiagnostics(saved, now = Date.now()) {
    if (saved?.version === 1 && Array.isArray(saved.events) && saved.servers && saved.markets) return saved;
    return { version: 1, startedAt: now, lastMapAt: null, servers: {}, markets: {}, connections: [], events: [],
        droppedEvents: 0, retentionDays: 14,
        timingNote: 'Transitions occurred within the recorded observation windows. Gaps are not proof of a reset.' };
}
function finish(state, now) {
    const events = state.events.filter(event => event.at >= now - DIAGNOSTIC_RETENTION_MS);
    const removed = Math.max(0, events.length - 3000);
    state = { ...state, events: events.slice(-3000), droppedEvents: state.droppedEvents + state.events.length - events.length + removed };
    // Keep this export independent of the much shorter raw WebSocket log.
    while (state.events.length && JSON.stringify(state).length > 800000) {
        const count = Math.max(1, Math.ceil(state.events.length / 10));
        state.events = state.events.slice(count); state.droppedEvents += count;
    }
    return state;
}
function serverState(server) {
    return { id: text(server.id), name: text(server.serverName || server.name), type: text(server.serverTypeName || server.typeName || server.type),
        isInMaintenance: typeof server.isInMaintenance === 'boolean' ? server.isInMaintenance : null,
        timeUntilMaintenance: time(server.timeUntilMaintenance), maintenanceEndsAt: time(server.maintenanceEndsAt) };
}
export function recordMaintenanceMap(saved, servers, connections, at = Date.now(), source = 'map') {
    if (!Array.isArray(servers)) return saved;
    let state = maintenanceDiagnostics(saved, at), events = [...state.events], next = { ...state.servers };
    const activeCycles = { ...(state.activeCycles || {}) }, cycles = [...(state.cycles || [])];
    if (source === 'map' && state.lastMapAt && at - state.lastMapAt > 15 * 60000)
        events.push({ kind: 'observation_gap', at, from: state.lastMapAt, to: at });
    for (const raw of servers.slice(0, 256)) {
        if (!raw || typeof raw.id !== 'string' || !raw.id || raw.id.length > 100 || ['__proto__', 'constructor', 'prototype'].includes(raw.id)) continue;
        const row = serverState(raw), old = next[row.id];
        // A summary may omit the type/name known from the full map.
        if (old && source !== 'map') {
            row.name ||= old.name; row.type ||= old.type;
            if (raw.timeUntilMaintenance === undefined) row.timeUntilMaintenance = old.timeUntilMaintenance;
            if (raw.maintenanceEndsAt === undefined) row.maintenanceEndsAt = old.maintenanceEndsAt;
        }
        const prior = old ? serverState(old) : null;
        if (!same(row, prior)) {
            const kind = !old ? 'server_first_seen' : old.isInMaintenance === false && row.isInMaintenance === true ? 'maintenance_started'
                : old.isInMaintenance === true && row.isInMaintenance === false ? 'maintenance_finished' : 'server_timer_changed';
            events.push({ kind, at, source, serverId: row.id, before: prior, after: row,
                ...(kind === 'maintenance_started' || kind === 'maintenance_finished' ? { transitionBetween: [old.seenAt, at] } : {}) });
            if (kind === 'maintenance_started') activeCycles[row.id] = { serverId: row.id, name: row.name, type: row.type,
                startLow: old.seenAt, startHigh: at, announcedEnd: row.maintenanceEndsAt };
            if (kind === 'maintenance_finished' && activeCycles[row.id]) {
                const cycle = activeCycles[row.id];
                cycles.push({ ...cycle, finishedAt: at, endLow: old.seenAt, endHigh: at,
                    lowerMs: Math.max(0, old.seenAt - cycle.startHigh), upperMs: at - cycle.startLow,
                    reliable: cycle.startHigh - cycle.startLow <= 10 * 60000 && at - old.seenAt <= 10 * 60000 });
                delete activeCycles[row.id];
            }
        }
        next[row.id] = { ...row, seenAt: at };
    }
    // Bound cached rows too, including servers that disappear from later maps.
    next = Object.fromEntries(Object.entries(next).filter(([, row]) => row.seenAt >= at - DIAGNOSTIC_RETENTION_MS)
        .sort((a, b) => b[1].seenAt - a[1].seenAt).slice(0, 256));
    let topology = state.connections;
    if (Array.isArray(connections)) {
        topology = connections.slice(0, 512).filter(edge => typeof edge?.serverA === 'string' && typeof edge?.serverB === 'string')
            .map(edge => ({ serverA: text(edge.serverA), serverB: text(edge.serverB) }))
            .sort((a, b) => (a.serverA + a.serverB).localeCompare(b.serverA + b.serverB));
        if (!same(topology, state.connections)) events.push({ kind: 'topology_changed', at, connections: topology });
    }
    return finish({ ...state, servers: next, connections: topology, events, activeCycles,
        cycles: cycles.filter(cycle => cycle.finishedAt >= at - DIAGNOSTIC_RETENTION_MS).slice(-300), lastMapAt: source === 'map' ? at : state.lastMapAt }, at);
}
export function recordMaintenanceAction(saved, observation, at = Date.now()) {
    if (!MAINTENANCE_ACTIONS.includes(observation?.action) || !['attempt', 'confirmed', 'rejected', 'ambiguous'].includes(observation.result)) return saved;
    const state = maintenanceDiagnostics(saved, at), id = text(observation.serverId);
    return finish({ ...state, events: [...state.events, { kind: 'server_action', at, action: observation.action,
        result: observation.result, source: ['helper', 'manual'].includes(observation.source) ? observation.source : 'unattributed',
        serverId: id, before: id && state.servers[id] ? serverState(state.servers[id]) : null,
        error: text(observation.error, 60) }] }, at);
}
export function recordMaintenanceJobs(saved, marketId, data, at = Date.now(), source = 'live') {
    if (typeof marketId !== 'string' || marketId.length > 100 || !Array.isArray(data?.jobs)) return saved;
    const state = maintenanceDiagnostics(saved, at), jobs = new Map();
    for (const job of [...data.jobs, ...(Array.isArray(data.recentJobs) ? data.recentJobs : [])].slice(0, 200)) {
        if (!job || typeof job.id !== 'string') continue;
        jobs.set(text(job.id), { id: text(job.id), type: text(job.name, 60), status: text(job.status, 30) || 'AVAILABLE',
            canComplete: job.canComplete === true, serverIds: [...new Set([...(Array.isArray(job.relatedServers) ? job.relatedServers : []).map(server => server?.id),
                job.serverId, job.conditions?.serverConfigId].filter(id => typeof id === 'string').map(id => text(id)))].slice(0, 20) });
    }
    const row = { nextJobsResetAt: time(data.nextJobsResetAt), jobs: [...jobs.values()].sort((a, b) => a.id.localeCompare(b.id)) };
    const before = state.markets[marketId];
    const events = before && same({ nextJobsResetAt: before.nextJobsResetAt, jobs: before.jobs }, row) ? state.events :
        [...state.events, { kind: 'market_jobs', at, marketId, source, ...row }];
    const markets = Object.fromEntries(Object.entries({ ...state.markets, [marketId]: { ...row, seenAt: at } })
        .sort((a, b) => b[1].seenAt - a[1].seenAt).slice(0, 4));
    return finish({ ...state, events, markets }, at);
}
export function recordMaintenanceSession(saved, at = Date.now()) {
    const state = maintenanceDiagnostics(saved, at);
    return finish({ ...state, events: [...state.events, { kind: 'session_started', at, previousMapAt: state.lastMapAt }] }, at);
}
export function recordMaintenancePollStatus(saved, status, at = Date.now()) {
    const state = maintenanceDiagnostics(saved, at);
    if (state.pollStatus === status) return state;
    return finish({ ...state, pollStatus: status, events: [...state.events, { kind: 'observer_status', at, status }] }, at);
}
