import { getAutomationActive, getAutomationQueue, isContextValid } from './helpers.js';
import { automationPaused } from '../shared/ws-utils.js';
import { dailyValuableSettings, dailyWindow, dailyStateForWindow, DAILY_VALUABLE_AVAILABLE } from '../shared/daily-valuable.js';
import { queueDailyValuable } from './message-listener.js';

let checking = false, installed = false;
export async function checkDailyValuable() {
    if (!DAILY_VALUABLE_AVAILABLE || checking || !isContextValid() || getAutomationActive() || getAutomationQueue().length || automationPaused()) return;
    checking = true;
    try {
        const settings = await chrome.storage.sync.get(['dailyValuable', 'helperMode']);
        const cfg = dailyValuableSettings(settings.dailyValuable);
        if (!cfg.enabled || settings.helperMode) return;
        const local = await chrome.storage.local.get(['initialFetchDoneAt', 'dailyValuableState', 'valuableDailyRunning', 'automationQueueStatus']);
        if (!local.initialFetchDoneAt || local.valuableDailyRunning || local.automationQueueStatus?.active || local.automationQueueStatus?.queued?.length) return;
        const window = dailyWindow(cfg), previous = local.dailyValuableState;
        const current = dailyStateForWindow(previous, window.day);
        if (!window.inside) {
            if (previous?.phase !== 'complete' && previous?.phase !== 'paused') await chrome.storage.local.set({ dailyValuableState: { ...previous, phase: 'waiting', message: 'Waiting for the UTC run window.' } });
            return;
        }
        if (['complete', 'paused'].includes(current.phase)) return;
        if (current.phase === 'queued' && Date.now() - current.updatedAt < 2 * 60000) return;
        if (current.updatedAt && Date.now() - current.updatedAt < (current.phase === 'waiting' ? 5 * 60000 : 60000)) return;
        await chrome.storage.local.set({ dailyValuableState: { ...current, day: window.day, phase: 'queued', message: 'Waiting for the current action to finish.', updatedAt: Date.now() } });
        const result = queueDailyValuable();
        if (['already-running', 'already-queued'].includes(result)) await chrome.storage.local.set({ dailyValuableState: { ...current, day: window.day, phase: 'waiting', message: 'Waiting for the current action to finish.', updatedAt: Date.now() } });
    } finally { checking = false; }
}

async function recoverStoredRun() {
    const status = await chrome.runtime.sendMessage({ action: 'getAutomationOwnerState' }).catch(() => null);
    if (!status || !Number.isInteger(status.tabId) || getAutomationActive() || getAutomationQueue().length) return;
    const owner = status.owner;
    if (owner && (owner.tabId !== status.tabId || owner.documentId === status.documentId)) return;
    const saved = await chrome.storage.local.get('dailyValuableState');
    await chrome.storage.local.set({ valuableSearchRunning: false, valuableSellerRunning: false, valuableDailyRunning: false,
        forceMaintenanceRunning: false, automationQueueStatus: { active: null, queued: [] }, dailyValuableState: { ...saved.dailyValuableState,
            ...(['queued', 'collecting', 'maintenance'].includes(saved.dailyValuableState?.phase) ? { phase: 'waiting', message: 'Rechecking an interrupted run.', updatedAt: 0 } : {}) } });
    await chrome.storage.local.remove('forceMaintenanceInProgress');
}

export function setupDailyValuable() {
    if (installed) return;
    installed = true;
    if (!DAILY_VALUABLE_AVAILABLE) {
        recoverStoredRun().then(async () => {
            if (!isContextValid()) return;
            const saved = await chrome.storage.sync.get('dailyValuable');
            if (saved.dailyValuable?.enabled) await chrome.storage.sync.set({ dailyValuable: { ...saved.dailyValuable, enabled: false } });
            window.postMessage({ type: 'COR3_VALUABLE_STOP_DAILY' }, '*');
        }).catch(error => console.log('[COR3 Helper] Disabling experimental daily collection:', error.message));
        return;
    }
    const check = () => checkDailyValuable().catch(error => console.log('[COR3 Helper] Daily valuable check:', error.message));
    recoverStoredRun().then(check).catch(() => {});
    setInterval(check, 60000);
    chrome.storage.onChanged.addListener((changes, area) => {
        if ((area === 'sync' && (changes.dailyValuable || changes.helperMode)) ||
            (area === 'local' && (changes.initialFetchDoneAt || changes.valuableDailyRunning || changes.autoJobsRunning))) check();
        if (area === 'sync' && (changes.helperMode?.newValue || changes.dailyValuable?.newValue?.enabled === false)) {
            chrome.storage.local.get(['valuableDailyRunning', 'dailyValuableState']).then(saved => {
                if (saved.valuableDailyRunning) window.postMessage({ type: 'COR3_VALUABLE_STOP' }, '*');
                else if (saved.dailyValuableState?.phase === 'queued') chrome.storage.local.set({ dailyValuableState: { ...saved.dailyValuableState, phase: 'waiting', updatedAt: 0 } });
            });
        }
    });
    window.addEventListener('online', check);
}
