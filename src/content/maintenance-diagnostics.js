import { isContextValid, getAutomationActive, getAutomationQueue } from './helpers.js';
import { automationPaused } from '../shared/ws-utils.js';
import { MAINTENANCE_DIAGNOSTICS_KEY as KEY, MAINTENANCE_ACTIONS, maintenanceDiagnostics, recordMaintenanceMap,
    recordMaintenanceAction, recordMaintenanceJobs, recordMaintenanceSession, recordMaintenancePollStatus } from '../shared/maintenance-diagnostics.js';

let installed = false, data, initialFetchDone = false, dirty = false, saveTimer, pending, sequence = 0;
let lastAttempt = 0, actionCheckAt = Infinity, work = Promise.resolve(), writes = Promise.resolve();
function enqueue(update) {
    work = work.catch(() => {}).then(() => {
        if (!isContextValid() || !data) return;
        const next = update(data);
        if (!next || next === data) return;
        data = next; dirty = true;
        if (!saveTimer) saveTimer = setTimeout(() => { saveTimer = null; flushMaintenanceDiagnostics().catch(reportError); }, 1000);
    });
    return work;
}
function reportError(error) { console.log('[COR3 Helper] Maintenance recorder:', error.message); }
export async function flushMaintenanceDiagnostics() {
    await work;
    clearTimeout(saveTimer); saveTimer = null;
    if (!dirty || !data || !isContextValid()) return writes;
    const snapshot = data; dirty = false;
    writes = writes.catch(() => {}).then(async () => {
        if (!isContextValid()) return;
        try { await chrome.storage.local.set({ [KEY]: snapshot }); }
        catch (error) { dirty = true; throw error; }
    });
    return writes;
}
function cancelPoll() {
    if (!pending) return;
    clearTimeout(pending.timer);
    window.postMessage({ type: 'COR3_CANCEL_REQUEST', requestId: pending.id }, '*'); pending = null;
}
function pollStatus(status, at = Date.now()) { enqueue(state => recordMaintenancePollStatus(state, status, at)).catch(reportError); }
export function checkMaintenanceObservation() {
    if (!isContextValid() || !data || pending) return;
    if (dirty && !saveTimer) flushMaintenanceDiagnostics().catch(reportError);
    if (!initialFetchDone) { pollStatus('waiting_initial_data'); return; }
    if (getAutomationActive() || getAutomationQueue().length || automationPaused() || window.__cor3RateLimitUntil > Date.now()) {
        pollStatus('deferred_for_automation_or_user'); return;
    }
    const now = Date.now(), since = now - Math.max(lastAttempt, data.lastMapAt || 0);
    const approaching = Object.values(data.servers).some(row => [row.timeUntilMaintenance, row.maintenanceEndsAt]
        .some(value => Number.isFinite(Date.parse(value)) && Math.abs(Date.parse(value) - now) <= 5 * 60000));
    if (since < 30000 || (since < (approaching ? 60000 : 5 * 60000) && now < actionCheckAt)) return;
    lastAttempt = now; actionCheckAt = Infinity;
    const id = 'maintenance-observer:' + now + ':' + (++sequence);
    pending = { id, timer: setTimeout(() => { cancelPoll(); pollStatus('read_timeout'); }, 20000) };
    window.postMessage({ type: 'COR3_MAINTENANCE_POLL', requestId: id }, '*');
}
export function setupMaintenanceDiagnostics() {
    if (installed) return;
    installed = true;
    function load() { return chrome.storage.local.get([KEY, 'initialFetchDoneAt']).then(saved => {
        if (!isContextValid()) return;
        data = recordMaintenanceSession(maintenanceDiagnostics(saved[KEY])); dirty = true;
        initialFetchDone = !!saved.initialFetchDoneAt;
        saveTimer = setTimeout(() => { saveTimer = null; flushMaintenanceDiagnostics().catch(reportError); }, 1000);
    }).catch(error => {
        reportError(error);
        setTimeout(() => { if (isContextValid()) work = load(); }, 30000);
    }); }
    work = load();
    chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local') return;
        if (changes.initialFetchDoneAt) initialFetchDone = !!changes.initialFetchDoneAt.newValue;
        if (changes.automationQueueStatus?.newValue?.active || changes.automationQueueStatus?.newValue?.queued?.length) cancelPoll();
    });
    window.addEventListener('message', event => {
        if (event.source !== window || !isContextValid()) return;
        const message = event.data, at = Date.now();
        if (message?.type === 'COR3_WS_MAP_DATA' && Array.isArray(message.servers)) {
            enqueue(state => recordMaintenanceMap(state, message.servers, message.connections, at)).catch(reportError);
            pollStatus('listening', at);
        }
        if (message?.type === 'COR3_MAINTENANCE_OBSERVATION') {
            const observation = message.observation;
            if (observation?.kind === 'action') {
                enqueue(state => recordMaintenanceAction(state, observation, at)).catch(reportError);
                actionCheckAt = at + 1000;
            } else if (observation?.kind === 'summary' && observation.server) {
                enqueue(state => recordMaintenanceMap(state, [observation.server], undefined, at, 'summary')).catch(reportError);
            } else if (observation?.kind === 'jobs') {
                enqueue(state => recordMaintenanceJobs(state, observation.marketId, observation.data, at)).catch(reportError);
            }
        }
        if (message?.type === 'COR3_WS_LOG' && message.direction === 'sent' && typeof message.message === 'string' && message.message.startsWith('42[')) {
            try {
                const [type, command] = JSON.parse(message.message.slice(2));
                if (type === 'event' && command?.event?.name === 'sai' && MAINTENANCE_ACTIONS.includes(command.event.action)) {
                    const observation = { action: command.event.action, serverId: command.data?.serverId, source: message.source, result: 'attempt' };
                    enqueue(state => recordMaintenanceAction(state, observation, at)).catch(reportError); actionCheckAt = at + 1000;
                }
            } catch { /* Ignore frames unrelated to the small diagnostics allowlist. */ }
        }
        if (message?.type === 'COR3_MAINTENANCE_POLL_RESULT' && message.requestId === pending?.id) {
            cancelPoll();
            if (message.skipped || message.error) pollStatus(message.skipped ? 'waiting_for_connection' : 'read_failed');
        }
    });
    setInterval(checkMaintenanceObservation, 15000);
}
