import { MAINTENANCE_ACTIONS } from '../shared/maintenance-diagnostics.js';

// Only a small allowlist is relayed; file contents, tokens and chat are excluded.
export function observeMaintenanceReply(name, payload, outbound) {
    if (!payload?.event) return;
    const action = payload.event.action;
    if (name === 'sai' && MAINTENANCE_ACTIONS.includes(action)) window.postMessage({ type: 'COR3_MAINTENANCE_OBSERVATION',
        observation: { kind: 'action', action, serverId: outbound?.ambiguous ? null : outbound?.serverId || payload.data?.serverId,
            source: outbound?.source, result: outbound?.ambiguous ? 'ambiguous' : payload.error ? 'rejected' : 'confirmed',
            error: payload.error ? payload.error.code || 'game_request_rejected' : null } }, '*');
    if (name === 'sai' && action === 'get.summary' && !payload.error && outbound?.serverId && !outbound.ambiguous &&
        typeof payload.data?.isInMaintenance === 'boolean') window.postMessage({ type: 'COR3_MAINTENANCE_OBSERVATION',
        observation: { kind: 'summary', server: { id: outbound.serverId, serverName: payload.data.serverName,
            serverTypeName: payload.data.serverTypeName, isInMaintenance: payload.data.isInMaintenance,
            timeUntilMaintenance: payload.data.timeUntilMaintenance, maintenanceEndsAt: payload.data.maintenanceEndsAt } } }, '*');
    if (name === 'market' && action === 'get.jobs' && !payload.error && Array.isArray(payload.data?.jobs)) {
        const marketId = payload.data.market?.id || payload.data.marketId || (!outbound?.ambiguous && outbound?.marketId);
        if (marketId) window.postMessage({ type: 'COR3_MAINTENANCE_OBSERVATION',
            observation: { kind: 'jobs', marketId, data: payload.data } }, '*');
    }
}
