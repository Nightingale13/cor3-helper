const RETENTION_MS = 14 * 86400000;
const MAX_EVENTS = 200;
const short = value => typeof value === 'string' ? value.slice(0, 120) : null;

export function recordMarketRejection(saved, observation, at = Date.now()) {
    if (observation?.error !== 'market-not-reachable') return saved;
    const events = (saved?.version === 1 && Array.isArray(saved.events) ? saved.events : [])
        .filter(event => Number.isFinite(event.at) && event.at >= at - RETENTION_MS);
    events.push({ at, error: 'market-not-reachable', action: short(observation.action),
        marketId: short(observation.marketId), expectedEndpoint: short(observation.expectedEndpoint), endpoint: short(observation.endpoint),
        source: ['helper', 'game', 'ambiguous'].includes(observation.source) ? observation.source : 'untracked',
        automationOwner: short(observation.automationOwner), wireFormat: short(observation.wireFormat),
        manualInputActive: observation.manualInputActive === true, deferredReads: Math.min(12, Math.max(0, observation.deferredReads || 0)) });
    return { version: 1, retentionDays: 14, events: events.slice(-MAX_EVENTS) };
}
