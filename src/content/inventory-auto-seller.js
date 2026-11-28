import { isContextValid, _automationEnqueue, _automationFinish, getAutomationQueue, setAutomationQueue, _broadcastQueueStatus } from './helpers.js';
import { waitForGameReply } from './expedition-mail.js';
import { planInventorySales, sellerSettings, sellerRuleError, sellerQuantity, sellerConfigurationError, sellerInventoryError } from '../shared/inventory-auto-seller.js';
import { isTransientAutomationError, automationRetrySeconds } from '../shared/automation-recovery.js';
import { checkSellerCredits } from './seller-credits.js';
import { effectiveInventoryRules } from '../shared/inventory-protection.js';
import { DRONE_PROTECTION_KEYS, hasUnlockedDrone } from '../shared/drone-construction-protection.js';

const TYPE = 'inventory-auto-seller';
let installed = false;
let controller = null;
let timer = null;
let revision = 0;
let retryAt = 0;
let nextPollAt = 0;
let failures = 0;
let requested = false;
let starting = null;
let droneProtectionEnabled = false;
let totals = { sold: 0, earned: 0 };
let lastStatus = '';
let requestSequence = 0;
const PENDING_KEY = 'inventoryAutoSellerPendingSale';

async function configuration() {
    const [local, sync] = await Promise.all([chrome.storage.local.get(['inventoryAutoSeller', 'protectedInventoryRules', ...DRONE_PROTECTION_KEYS, 'initialFetchDoneAt', PENDING_KEY]),
        chrome.storage.sync.get('helperMode')]);
    droneProtectionEnabled = local.protectDroneConstructionItems === true;
    return { ...local, protectedInventoryRules: effectiveInventoryRules(local), cfg: sellerSettings(local.inventoryAutoSeller), helperMode: !!sync.helperMode };
}

async function status(message, extra = {}) {
    const signature = JSON.stringify({ message, running: requested, ...extra });
    if (signature === lastStatus) return;
    lastStatus = signature;
    if (isContextValid()) await chrome.storage.local.set({ inventoryAutoSellerStatus: { message, running: requested, at: Date.now(), ...extra } });
}

function cancel() {
    revision++;
    controller?.abort();
    clearTimeout(timer); timer = null;
    setAutomationQueue(getAutomationQueue().filter(task => task.type !== TYPE));
    _broadcastQueueStatus();
}

function schedule() {
    if (!requested || !isContextValid() || timer || controller) return;
    timer = setTimeout(() => {
        timer = null;
        prepare().catch(error => console.log('[COR3 Helper] Inventory Auto Seller:', error.message));
    }, 500);
}

export function startInventoryAutoSeller() {
    if (starting) return starting;
    starting = startRequested().finally(() => { starting = null; });
    return starting;
}

async function startRequested() {
    if (!isContextValid()) return { success: false, error: 'The game connection is unavailable.' };
    if (requested) return { success: true };
    const epoch = revision;
    const { cfg, helperMode, protectedInventoryRules } = await configuration();
    if (epoch !== revision || !isContextValid()) return { success: false, error: 'Seller start cancelled.' };
    const invalid = sellerConfigurationError(cfg, protectedInventoryRules ?? []);
    if (helperMode || invalid || !cfg.rules.some(rule => rule.enabled !== false && !sellerRuleError(rule))) {
        const error = helperMode ? 'Helper-Only Mode is on.' : invalid || 'Choose a selling option.';
        await status(error, { error: true });
        return { success: false, error };
    }
    requested = true; retryAt = 0; nextPollAt = 0; failures = 0;
    totals = { sold: 0, earned: 0 };
    await status('Starting seller');
    schedule();
    return { success: requested };
}

export async function stopInventoryAutoSeller(message = 'Stopped') {
    requested = false;
    cancel();
    await status(message);
    return { success: true };
}

async function prepare() {
    const epoch = revision;
    const { cfg, helperMode, initialFetchDoneAt, protectedInventoryRules } = await configuration();
    if (!requested || !isContextValid() || epoch !== revision) return;
    if (helperMode) { await stopInventoryAutoSeller('Paused in Helper-Only Mode'); return; }
    const invalid = sellerConfigurationError(cfg, protectedInventoryRules ?? []);
    if (invalid) { requested = false; await status(invalid, { error: true }); return; }
    if (!cfg.rules.some(rule => rule.enabled !== false && !sellerRuleError(rule))) { await stopInventoryAutoSeller('Choose a selling option'); return; }
    if (!initialFetchDoneAt) { await status('Waiting for initial game data'); return; }
    if (Date.now() < retryAt || Date.now() < nextPollAt) return;
    const queued = _automationEnqueue(TYPE, () => run(epoch));
    if (queued === 'queued') await status('Waiting for the current automation to finish');
}

function inventoryRequest(request, signal, requestId = 'inventory-seller:' + Date.now() + ':' + (++requestSequence)) {
    return waitForGameReply('COR3_WS_STASH', request, signal, () => true, { requestId, requireRequestId: true }).then(reply => {
        const invalid = sellerInventoryError(reply.stash?.items);
        if (invalid) throw new Error(invalid);
        return reply.stash;
    });
}

async function clearPending(requestId) {
    if (!isContextValid()) return;
    const saved = await chrome.storage.local.get(PENDING_KEY);
    if (isContextValid() && saved[PENDING_KEY]?.requestId === requestId) await chrome.storage.local.remove(PENDING_KEY);
}

function pendingConfirmed(pending, stash) {
    if (typeof pending.requestId !== 'string' || !pending.requestId.startsWith('inventory-seller:') ||
        typeof pending.itemId !== 'string' || !pending.itemId || typeof pending.name !== 'string' || !pending.name ||
        !Number.isSafeInteger(pending.before) || pending.before < 1) return false;
    const item = stash.items.find(entry => entry.id === pending.itemId);
    return !item || (item.name === pending.name && sellerQuantity(item) <= pending.before - 1);
}

async function run(epoch) {
    const current = new AbortController();
    controller = current;
    let sold = totals.sold;
    let earned = totals.earned;
    let complete = false;
    try {
        if (!requested || epoch !== revision || !isContextValid()) return;
        const initial = await configuration();
        if (!requested || initial.helperMode || current.signal.aborted) return;
        await status('Checking current inventory');
        // Always reconcile with the game before selling, including after a lost
        // acknowledgement. A cached plan is never replayed on a retry.
        let stash = await inventoryRequest({ type: 'COR3_REQUEST_STASH' }, current.signal);
        const pending = initial[PENDING_KEY];
        if (pending) {
            if (!pendingConfirmed(pending, stash)) {
                retryAt = Date.now() + 30000;
                await status('Waiting to confirm the previous sale; no further items will be sold yet', { nextAt: retryAt });
                return;
            }
            await clearPending(pending.requestId);
        }
        for (let step = 0; step < 100; step++) {
            if (epoch !== revision || current.signal.aborted || !isContextValid()) return;
            // Other game actions can change stock between sales. Read again
            // rather than treating the previous acknowledgement as a new plan.
            if (step > 0) stash = await inventoryRequest({ type: 'COR3_REQUEST_STASH' }, current.signal);
            const { cfg, protectedInventoryRules, helperMode } = await configuration();
            if (!requested || helperMode || current.signal.aborted) return;
            const invalid = sellerConfigurationError(cfg, protectedInventoryRules ?? []);
            if (invalid) throw new Error(invalid);
            const sale = planInventorySales(stash.items, cfg, protectedInventoryRules ?? [])[0];
            if (!sale) { complete = true; break; }
            const { item } = sale;
            const creditSale = await checkSellerCredits(item.sellPrice, current.signal);
            const latest = await configuration();
            if (!requested || latest.helperMode || current.signal.aborted || epoch !== revision) return;
            if (!planInventorySales(stash.items, latest.cfg, latest.protectedInventoryRules).some(sale => sale.item.id === item.id)) continue;
            // The preview can group quantities; each game command sells one copy.
            const quantity = 1;
            await status('Selling 1 × ' + item.name, { sold, earned });
            const before = sellerQuantity(item);
            const requestId = 'inventory-seller:' + Date.now() + ':' + (++requestSequence);
            const pendingSale = { requestId, itemId: item.id, name: item.name, before, at: Date.now() };
            await chrome.storage.local.set({ [PENDING_KEY]: pendingSale });
            if (current.signal.aborted || epoch !== revision || !isContextValid()) { await clearPending(requestId); return; }
            try {
                stash = await inventoryRequest({ type: 'COR3_SELL_ITEM', itemId: item.id, quantity, skipStashRefresh: true, creditSale }, current.signal, requestId);
                if (!pendingConfirmed(pendingSale, stash)) throw Object.assign(
                    new Error('The game has not confirmed that the item was sold.'), { code: 'game_reply_timeout' });
                await clearPending(requestId);
            } catch (error) {
                if (error.notSent || error.rejected) await clearPending(requestId);
                throw error;
            }
            sold += quantity; earned += quantity * item.sellPrice;
            totals = { sold, earned };
        }
        failures = 0; retryAt = 0; requested = !complete; nextPollAt = Date.now() + 1000;
        await status(sold ? 'Sold ' + sold + ' items · ' + earned.toLocaleString() + ' CR' : 'No matching items to sell', { sold, earned });
    } catch (error) {
        if (current.signal.aborted || error.name === 'AbortError' || !isContextValid()) return;
        const expiredCheck = error.code === 'credit_balance_changed' && error.notSent;
        const temporary = expiredCheck || isTransientAutomationError(error);
        if (!temporary) requested = false;
        const seconds = expiredCheck ? 1 : temporary ? automationRetrySeconds(++failures) : 300;
        retryAt = Date.now() + seconds * 1000;
        await status(error.message + (temporary ? ' · retrying in ' + seconds + 's' : ''), { error: true, nextAt: temporary ? retryAt : null, sold, earned });
        console.log('[COR3 Helper] Inventory Auto Seller:', error.message);
    } finally {
        if (controller === current) controller = null;
        _automationFinish(TYPE);
        schedule();
    }
}

export function setupInventoryAutoSeller() {
    if (installed) return;
    installed = true;
    chrome.storage.onChanged.addListener((changes, area) => {
        const droneOwnershipChanged = droneProtectionEnabled && changes.droneData &&
            hasUnlockedDrone({ droneData: changes.droneData.oldValue }) !== hasUnlockedDrone({ droneData: changes.droneData.newValue });
        if ((area === 'local' && (changes.inventoryAutoSeller || changes.protectedInventoryRules || changes.protectDroneConstructionItems || droneOwnershipChanged)) || (area === 'sync' && changes.helperMode)) {
            if (requested || starting) stopInventoryAutoSeller(area === 'sync' && changes.helperMode?.newValue ? 'Paused in Helper-Only Mode' : 'Stopped').catch(() => {});
        } else if (area === 'local' && (changes.stashData || changes.initialFetchDoneAt)) {
            if (!controller) { nextPollAt = 0; schedule(); }
        }
    });
    window.addEventListener('message', event => {
        if (event.source === window && event.data?.type === 'COR3_AUTOMATION_OWNERSHIP' && !event.data.active) { requested = false; cancel(); }
        if (event.source === window && event.data?.type === 'COR3_INVENTORY_SELLER_CANCELLED' && event.data.sent === false && isContextValid()) {
            clearPending(event.data.requestId).catch(error => console.log('[COR3 Helper] Inventory Auto Seller:', error.message));
        }
    });
    setInterval(schedule, 5000);
    status('').catch(() => {});
}
