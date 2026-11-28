import { isContextValid } from './helpers.js';
import { recordMarketRejection } from '../shared/market-diagnostics.js';

let installed = false, writes = Promise.resolve();
export const flushMarketDiagnostics = () => writes;
export function setupMarketDiagnostics() {
    if (installed) return;
    installed = true;
    window.addEventListener('message', event => {
        if (event.source !== window || event.data?.type !== 'COR3_MARKET_REJECTION' || !isContextValid()) return;
        const observation = event.data.observation, at = Date.now();
        writes = writes.catch(() => {}).then(async () => {
            if (!isContextValid()) return;
            const saved = await chrome.storage.local.get('marketReachabilityDiagnostics');
            const next = recordMarketRejection(saved.marketReachabilityDiagnostics, observation, at);
            if (next !== saved.marketReachabilityDiagnostics) await chrome.storage.local.set({ marketReachabilityDiagnostics: next });
        }).catch(error => console.log('[COR3 Helper] Could not save market diagnostics:', error.message));
    });
}
