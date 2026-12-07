import { protectedJobServers, serverPlan } from './valuable-planner.js';

// Keep the experimental scheduler unavailable in published builds while its
// timing data is still being collected. Tests can exercise the future path.
export const DAILY_VALUABLE_AVAILABLE = typeof __COR3_DAILY_VALUABLE_AVAILABLE__ !== 'undefined' && __COR3_DAILY_VALUABLE_AVAILABLE__ === true;

export const MARKET_KEYS = ['marketData', 'darkMarketData', 'soyuzMarketData', 'usolMarketData'];
export function dailyValuableSettings(saved = {}) {
    const valid = value => /^([01]\d|2[0-3]):[0-5]\d$/.test(value || '');
    return { enabled: saved.enabled === true, start: valid(saved.start) ? saved.start : '20:00', end: valid(saved.end) ? saved.end : '00:00' };
}
export function dailyWindow(saved, now = Date.now()) {
    const cfg = dailyValuableSettings(saved), date = new Date(now);
    const minute = value => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
    const start = minute(cfg.start), end = minute(cfg.end), current = date.getUTCHours() * 60 + date.getUTCMinutes();
    const inside = start === end || (start < end ? current >= start && current < end : current >= start || current < end);
    if (start > end && current < end) date.setUTCDate(date.getUTCDate() - 1);
    const day = date.toISOString().slice(0, 10);
    const endAt = Date.parse(day + 'T00:00:00Z') + start * 60000 + ((end - start + 1440) % 1440 || 1440) * 60000;
    return { inside, day, endAt };
}
export const retryableDailyDeferral = row => ['Not enough time before the next market reset.',
    'Server or access route is unavailable.'].includes(row?.reason);

export function dailyStateForWindow(saved, day) {
    if (saved?.day !== day) return {};
    // Earlier builds completed the entire day after a partial batch. Reopen
    // those records without repeating collection on the servers already read.
    if (saved.phase === 'complete' && saved.deferred?.some(retryableDailyDeferral)) return { ...saved,
        phase: 'waiting', updatedAt: 0, resumeMaintenance: false, pendingMaintenanceServerIds: [],
        checkedServerIds: saved.checkedServerIds || saved.plan?.serverIds || [], message: 'Rechecking deferred servers.' };
    return saved;
}
export function maintenanceTiming(diagnostics = {}) {
    const timing = {};
    const raiseBound = (type, upperMs) => {
        if (!type || !Number.isFinite(upperMs) || upperMs <= 0) return;
        const sample = timing[type] ||= { count: 0, maxMs: 0 };
        sample.maxMs = Math.max(sample.maxMs, upperMs);
    };
    const cycles = [...(diagnostics.cycles || [])], active = new Map();
    const known = new Set(cycles.map(cycle => cycle.serverId + ':' + cycle.finishedAt));
    for (const event of diagnostics.events || []) {
        if (event.kind === 'maintenance_started' && event.transitionBetween) {
            active.set(event.serverId, event);
            // Announced long outages raise the safety bound immediately, but
            // never qualify as completed observations on their own.
            raiseBound(event.after?.type, Date.parse(event.after?.maintenanceEndsAt) - event.transitionBetween[0]);
        }
        if (event.kind === 'maintenance_finished' && event.transitionBetween && active.has(event.serverId)) {
            const start = active.get(event.serverId); active.delete(event.serverId);
            if (!known.has(event.serverId + ':' + event.at)) cycles.push({ serverId: event.serverId, type: event.after?.type,
                finishedAt: event.at, upperMs: event.transitionBetween[1] - start.transitionBetween[0],
                reliable: start.transitionBetween[1] - start.transitionBetween[0] <= 10 * 60000 && event.transitionBetween[1] - event.transitionBetween[0] <= 10 * 60000 });
        }
    }
    for (const cycle of Object.values(diagnostics.activeCycles || {})) raiseBound(cycle.type, Date.parse(cycle.announcedEnd) - cycle.startLow);
    // Summaries survive pruning of the much noisier action/status history.
    for (const cycle of cycles) {
        if (!cycle.reliable || !cycle.type || !(cycle.upperMs > 0) || cycle.finishedAt < Date.now() - 14 * 86400000) continue;
        const type = timing[cycle.type] ||= { count: 0, maxMs: 0 };
        type.count++; type.maxMs = Math.max(type.maxMs, cycle.upperMs,
            Number.isFinite(Date.parse(cycle.announcedEnd)) ? Date.parse(cycle.announcedEnd) - cycle.startLow : 0);
    }
    return timing;
}
export function dailySafety(context, map, { now = Date.now(), collection = true, serverIds } = {}) {
    const cfg = dailyValuableSettings(context.dailyValuable);
    if (!cfg.enabled || context.helperMode) return { ready: false, message: 'Daily collection is off.' };
    if (!dailyWindow(cfg, now).inside) return { ready: false, message: 'Waiting for the UTC run window.' };
    if (MARKET_KEYS.some(key => !Array.isArray(context[key]?.jobs) || !Array.isArray(context[key]?.recentJobs))) return { ready: false, message: 'Waiting for current job data from all markets.' };
    const protection = protectedJobServers(context, map, 'all');
    if (protection.unknown || protection.protectedIds.size) return { ready: false, message: 'Waiting for unfinished jobs.' };
    const reset = Math.min(...MARKET_KEYS.map(key => Date.parse(context[key]?.nextJobsResetAt)));
    if (!Number.isFinite(reset) || reset <= now) return { ready: false, message: 'Waiting for current market reset times.' };
    const selected = Array.isArray(serverIds) ? new Set(serverIds) : null;
    const servers = serverPlan(map).filter(server => (!selected || selected.has(server.id)) && !server.isInMaintenance &&
        (collection || Number.isFinite(Date.parse(server.timeUntilMaintenance))));
    const eligible = [], deferred = [];
    let recovery = 0, notAfter = dailyWindow(cfg, now).endAt;
    for (const server of servers) {
        const defer = reason => deferred.push({ id: server.id, name: server.name, type: server.typeName, reason });
        if (collection && /EMERMODE/i.test(server.typeName || '')) { defer('Quest server; no sellable valuables.'); continue; }
        if (Array.isArray(context.dailySearchTypes) && !context.dailySearchTypes.includes(server.typeName)) {
            defer('No compatible search loadout owned.'); continue;
        }
        const sample = context.maintenanceTiming?.[server.typeName];
        if (!sample || sample.count < 2 || !(sample.maxMs > 0) || !Number.isFinite(sample.maxMs)) {
            defer('Waiting for maintenance timing observations for ' + server.typeName + '.'); continue;
        }
        if (!server.path || server.path.some(step => protection.protectedIds.has(step.id))) { defer('Server or access route is unavailable.'); continue; }
        // Observed durations are estimates, not a guaranteed upper bound. Keep
        // a margin and assess each server instead of blocking on other types.
        const deadline = Math.min(dailyWindow(cfg, now).endAt, reset - sample.maxMs - 30 * 60000);
        const work = (eligible.length + 1) * 3 * 60000 + (collection ? 15 * 60000 : 0);
        if (now + work >= Math.min(notAfter, deadline)) { defer('Not enough time before the next market reset.'); continue; }
        eligible.push(server);
        notAfter = Math.min(notAfter, deadline);
        recovery = Math.max(recovery, sample.maxMs);
    }
    const noTime = deferred.some(server => server.reason === 'Not enough time before the next market reset.');
    return { ready: eligible.length > 0 || (!collection && servers.length === 0), message: eligible.length ? 'Ready.' : noTime ?
        'Not enough time before the next market reset for the observed servers.' : deferred[0]?.reason ||
            (collection ? 'Waiting for servers to become available.' : 'No pending servers.'),
        notAfter, nextReset: reset, recoveryMs: recovery, serverCount: eligible.length,
        serverIds: eligible.map(server => server.id), deferred };
}

export function maintenanceTargets(map, protection, { countdownOnly = false } = {}) {
    return serverPlan(map).filter(server => !server.isInMaintenance && !(Date.parse(server.maintenanceEndsAt) > Date.now()) && server.path &&
        (!countdownOnly || Number.isFinite(Date.parse(server.timeUntilMaintenance))) && !protection.protectedIds.has(server.id) &&
        !server.path.some(step => protection.protectedIds.has(step.id)));
}
