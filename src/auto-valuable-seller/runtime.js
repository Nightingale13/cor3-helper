import { running } from './state.js';
import { safeTimeout, safeClearTimeout } from '../shared/ws-utils.js';

let sequence = 0;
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
export const request = (name, action, data = {}, timeoutMs, creditSale) => bridge('COR3_VALUABLE_ACTION', { name, action, data, creditSale }, timeoutMs);
