import { isContextValid, getAutomationActive, getAutomationQueue, setAutomationQueue, setAutomationActive, _automationEnqueue, _automationFinish, _broadcastQueueStatus } from './helpers.js';
import { requestLoadout, applyLoadoutChanges } from '../shared/loadout-client.js';
import { resolveLoadoutPresetSelection, presetSummary, presetBlockReason } from '../shared/loadout-presets.js';

let busy = false, sequence = 0;
function transport() {
    let waiting;
    return {
        wait(type, timeout, predicate) { return new Promise((resolve, reject) => { waiting = { resolve, reject, timeout, predicate }; }); },
        send(command, data) {
            const pending = waiting; waiting = null;
            if (!pending) throw new Error('Missing loadout confirmation listener');
            const action = command === 'loadout.get' ? 'get.options' : command.slice('loadout.'.length);
            const requestId = 'loadout-preset:' + Date.now() + ':' + (++sequence);
            const timer = setTimeout(() => finish(new Error('Timed out confirming loadout ' + action)), pending.timeout);
            function finish(error, reply) {
                clearTimeout(timer); window.removeEventListener('message', listener);
                window.postMessage({ type: 'COR3_CANCEL_REQUEST', requestId }, '*');
                if (error) pending.reject(error); else pending.resolve(reply);
            }
            function listener(event) {
                if (event.source !== window || event.data?.type !== 'COR3_LOADOUT_PRESET_REPLY' || event.data.requestId !== requestId) return;
                const reply = { action, data: event.data.data, error: event.data.error };
                if (!isContextValid()) { finish(new Error('Game connection changed')); return; }
                if (pending.predicate && !pending.predicate(reply)) { finish(new Error('Loadout change was not confirmed')); return; }
                finish(null, reply);
            }
            window.addEventListener('message', listener);
            window.postMessage({ type: 'COR3_LOADOUT_PRESET_ACTION', requestId, action, data }, '*');
        },
        async delay(ms) {
            if (!isContextValid()) throw new Error('Game connection changed');
            if (ms) await new Promise(resolve => setTimeout(resolve, ms));
            if (!isContextValid()) throw new Error('Game connection changed');
        },
        log(message) { if (typeof cor3LogEntry === 'function') cor3LogEntry('ext-console', message, 'info'); }
    };
}

export async function applyManualLoadoutPreset(ability, target, targets) {
    if (!isContextValid()) return { success: false, error: 'Open the active game tab first' };
    const blocked = () => presetBlockReason({ automationQueueStatus: { active: getAutomationActive()?.type, queued: getAutomationQueue().map(task => task.type) } });
    if (busy || blocked()) return { success: false, error: blocked() || 'A preset is already being applied' };
    busy = true;
    if (getAutomationActive()) {
        try { await chrome.storage.local.set({ loadoutPresetStatus: { running: true, label: 'Waiting for the current action to finish…' } }); }
        catch (error) { busy = false; return { success: false, error: error.message }; }
        if (blocked()) {
            busy = false;
            await chrome.storage.local.set({ loadoutPresetStatus: { running: false, error: true, label: blocked() } });
            return { success: false, error: blocked() };
        }
        if (getAutomationActive()) return new Promise(resolve => {
            let started = false, timer;
            _automationEnqueue('loadout-preset', async () => {
                started = true; clearTimeout(timer);
                try { resolve(await runPreset(ability, target, targets)); }
                catch (error) { resolve({ success: false, error: error.message }); }
            });
            function monitor() {
                if (started) return;
                if (!isContextValid() || !getAutomationQueue().some(task => task.type === 'loadout-preset')) {
                    setAutomationQueue(getAutomationQueue().filter(task => task.type !== 'loadout-preset'));
                    busy = false;
                    chrome.storage.local.set({ loadoutPresetStatus: { running: false, error: true, label: 'Preset request cancelled' } });
                    resolve({ success: false, error: 'Preset request cancelled' }); return;
                }
                timer = setTimeout(monitor, 250);
            }
            timer = setTimeout(monitor, 250);
        });
    }
    // Reserve synchronously before any async work so a job cannot start between
    // the fresh inventory check and the last confirmed equipment change.
    setAutomationActive({ type: 'loadout-preset', startedAt: Date.now() }); _broadcastQueueStatus();
    return runPreset(ability, target, targets);
}

async function runPreset(ability, target, targets) {
    let status = { running: true, key: JSON.stringify([ability, target]), label: 'Applying preset…' };
    try {
        await chrome.storage.local.set({ loadoutPresetStatus: status });
        const client = transport();
        const fresh = await requestLoadout(client.send, client.wait, 15000);
        await chrome.storage.local.set({ loadoutData: fresh, loadoutUpdatedAt: Date.now(), loadoutError: null });
        const preset = resolveLoadoutPresetSelection(fresh, ability, target, targets);
        if (!preset.available) throw new Error(preset.reason);
        status = { ...status, label: 'Applying ' + preset.label + '…' };
        await chrome.storage.local.set({ loadoutPresetStatus: status });
        const confirmed = await applyLoadoutChanges(fresh, preset.hardware, [preset.sw.id], client);
        await chrome.storage.local.set({ loadoutData: confirmed, loadoutUpdatedAt: Date.now(), loadoutError: null });
        status = { running: false, key: preset.key, label: 'Equipped ' + preset.label + ' · ' + presetSummary(preset) };
        return { success: true };
    } catch (error) {
        status = { running: false, error: true, label: error.message };
        return { success: false, error: error.message };
    } finally {
        try { await chrome.storage.local.set({ loadoutPresetStatus: status }); }
        finally { busy = false; _automationFinish('loadout-preset'); }
    }
}

// Equipment purchases are rare. Refresh once when a successful purchase is a
// hardware/software lot, rather than polling the inventory for preset buttons.
let purchaseTimer;
window.addEventListener('message', event => {
    if (event.source !== window || event.data?.type !== 'COR3_EQUIPMENT_PURCHASE_CHECK' || !isContextValid()) return;
    const { lotId, purchase } = event.data;
    chrome.storage.local.get(['marketData', 'darkMarketData', 'soyuzMarketData', 'usolMarketData']).then(local => {
        const lot = Object.values(local).flatMap(market => market?.lots || []).find(item => item.id === lotId);
        const category = String(lot?.category || purchase?.category || purchase?.module?.category || '').toUpperCase();
        if (!['HARDWARE', 'SOFTWARE', 'MODULE', 'CPU', 'GPU', 'RAM', 'PSU'].includes(category)) return;
        clearTimeout(purchaseTimer);
        purchaseTimer = setTimeout(() => { if (isContextValid()) window.postMessage({ type: 'COR3_REQUEST_LOADOUT' }, '*'); }, 300);
    });
});
