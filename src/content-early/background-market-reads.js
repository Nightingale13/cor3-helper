import { currentEndpoint, hasPendingRequest } from './request-tracker.js';
import { isInteractionPaused } from './interaction-guard.js';
import { MARKET_IDS, MARKET_SERVER_IDS } from '../shared/server-constants.js';

const reads = new Set(['get.options', 'get.jobs', 'get.lots', 'get.sellable-items']);
const deferred = new Map();
let owner = null;

export function reserveMarketEndpoint(value) {
    owner = ['auto-jobs', 'auto-valuable'].includes(value) ? value : null;
}
export function releaseMarketEndpoint(value) {
    if (owner === value) owner = null;
}

export function marketReadContext(socket) {
    return { automationOwner: owner, endpoint: currentEndpoint(socket) || null,
        deferredReads: deferred.get(socket)?.reads.size || 0, manualInputActive: isInteractionPaused('network') };
}

// A game window refreshes its original market after ANY job/sale update. While
// automation is elsewhere, keep only its latest read instead of sending a
// request guaranteed to fail. Never change its market ID or replay a mutation.
export function deferBackgroundMarketRead(socket, command, send) {
    if (!owner || command?.event?.name !== 'market' || !reads.has(command.event.action) || isInteractionPaused('network')) return false;
    const key = Object.keys(MARKET_SERVER_IDS).find(key => MARKET_IDS[key] === command.data?.marketId);
    const endpoint = key && MARKET_SERVER_IDS[key];
    if (!endpoint || currentEndpoint(socket) === endpoint) return false;
    let state = deferred.get(socket);
    if (!state) { state = { reads: new Map(), timer: null }; deferred.set(socket, state); }
    const id = command.data.marketId + ':' + command.event.action;
    const first = !state.reads.has(id);
    state.reads.set(id, { endpoint, action: command.event.action, send });
    if (first) console.log('[COR3 Helper] Waiting to refresh ' + key.toUpperCase() + ' ' + command.event.action + ': automation is using another endpoint.');
    return true;
}

export function flushBackgroundMarketReads(socket) {
    const state = deferred.get(socket);
    if (!state || state.timer !== null) return;
    if (socket.readyState !== 1) { clearBackgroundMarketReads(socket); return; }
    const ready = () => [...state.reads.entries()].find(([, read]) =>
        read.endpoint === currentEndpoint(socket) && !hasPendingRequest(socket, 'market', read.action));
    if (!ready()) return;
    state.timer = setTimeout(() => {
        state.timer = null;
        if (socket.readyState !== 1) { clearBackgroundMarketReads(socket); return; }
        const next = ready();
        if (!next) return;
        const [id, read] = next;
        state.reads.delete(id);
        // Retain native/manual request ownership and the original wire format.
        try { read.send(); } catch { /* A closed connection must not replay old reads. */ }
        if (!state.reads.size) deferred.delete(socket);
        else flushBackgroundMarketReads(socket);
    }, 250);
}

export function clearBackgroundMarketReads(socket) {
    const state = deferred.get(socket);
    if (state) clearTimeout(state.timer);
    deferred.delete(socket);
}
