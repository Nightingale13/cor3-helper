import { running, setRunning, log, mode } from './state.js';
import { safeTimeout, safeClearTimeout } from '../shared/ws-utils.js';
import { isTransientAutomationError, automationRetrySeconds } from '../shared/automation-recovery.js';

let sequence = 0;
let deadline = Infinity, deadlineTimer;
let lastProgress = {};
window.addEventListener('message', event => {
    if (event.source === window && event.data?.type === 'COR3_VALUABLE_RUN_PROGRESS') lastProgress = event.data.progress || {};
});
export function setValuableDeadline(at) {
    clearTimeout(deadlineTimer);
    deadline = Number.isFinite(at) ? Math.min(deadline, at) : Infinity;
    if (!Number.isFinite(deadline)) return;
    function tick() {
        if (!running) return;
        if (Date.now() >= deadline) {
            setRunning(false);
            window.postMessage({ type: 'COR3_VALUABLE_RUN_PROGRESS', progress: { mode: 'seller', stopped: true,
                message: 'Daily run paused: the safe maintenance window has closed.', at: Date.now() } }, '*');
            return;
        }
        deadlineTimer = setTimeout(tick, Math.min(1000, Math.max(1, deadline - Date.now())));
    }
    tick();
}
export function bridge(type, data = {}, timeoutMs = 15000) {
    if (!running) return Promise.reject(new Error('Aborted'));
    const requestId = 'valuable:' + Date.now() + ':' + (++sequence);
    return new Promise((resolve, reject) => {
        let timer, abortTimer;
        function cleanup() { window.removeEventListener('message', listener); safeClearTimeout(timer); clearTimeout(abortTimer); }
        function cancel(error) { cleanup(); window.postMessage({ type: 'COR3_CANCEL_REQUEST', requestId }, '*'); reject(error); }
        function listener(event) {
            if (event.source !== window || event.data?.type !== 'COR3_VALUABLE_REPLY' || event.data.requestId !== requestId) return;
            cleanup();
            if (!running) { reject(new Error('Aborted')); return; }
            if (event.data.error) reject(Object.assign(new Error(event.data.error.message || 'Game request failed'), event.data.error));
            else resolve(event.data.data);
        }
        function check() {
            if (!running) { cancel(new Error('Aborted')); return; }
            if (Number.isFinite(data.notAfter) && Date.now() >= data.notAfter) {
                cancel(Object.assign(new Error('The safe maintenance window has closed.'), { code: 'maintenance_window_closed' })); return;
            }
            abortTimer = setTimeout(check, 200);
        }
        window.addEventListener('message', listener);
        timer = safeTimeout(() => cancel(Object.assign(new Error('Timed out waiting for ' + (data.action || type)), { code: 'game_reply_timeout' })), timeoutMs);
        check();
        window.postMessage({ type, requestId, ...data }, '*');
    });
}
export const context = (includeCollectionHistory = false) => bridge('COR3_VALUABLE_CONTEXT', { includeCollectionHistory });
export const persist = progress => bridge('COR3_VALUABLE_PERSIST', { progress });
export async function request(name, action, data = {}, timeoutMs, creditSale, guards = {}) {
    // Read-only requests and setting the current endpoint can be repeated after
    // a fresh cooldown. Searches, downloads and sales always remain single sends.
    // Credit reads have their own retry loop, which also invalidates old quotes.
    const retryable = name !== 'profile' && (action.startsWith('get.') || action === 'open.folder' || (name === 'network-map' && action === 'set.endpoint'));
    let failures = 0;
    while (running) {
        try { return await bridge('COR3_VALUABLE_ACTION', { name, action, data, creditSale, ...guards }, timeoutMs); }
        catch (error) {
            if (!running || !retryable || !isTransientAutomationError(error)) throw error;
            const nextAt = Date.now() + automationRetrySeconds(++failures) * 1000;
            log(action + ' delayed: ' + error.message + ' Retrying after the cooldown.', 'warn');
            window.postMessage({ type: 'COR3_VALUABLE_RUN_PROGRESS', progress: { ...lastProgress, mode: lastProgress.mode || (mode === 'maintenance' ? 'maintenance' : mode === 'search' ? 'search' : 'seller'),
                message: 'Waiting to retry ' + action + '…', nextAt, at: Date.now() } }, '*');
            while (running && Date.now() < nextAt) {
                if (Number.isFinite(guards.notAfter) && Date.now() >= guards.notAfter) throw Object.assign(new Error('The safe maintenance window has closed.'), { code: 'maintenance_window_closed' });
                await new Promise(resolve => setTimeout(resolve, Math.min(200, nextAt - Date.now())));
            }
        }
    }
    throw new Error('Aborted');
}
