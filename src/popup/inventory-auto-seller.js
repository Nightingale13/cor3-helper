import { el } from './dom-helpers.js';
import { getCor3Tab } from './utils.js';
import { SELLER_MODES, SELLER_RARITIES, sellerSettings, sellerRuleError, planInventorySales, sellerQuantity, sellerMatchingQuantity, sellerConfigurationError, sellerInventoryError } from '../shared/inventory-auto-seller.js';
import { itemTierLabel } from '../shared/item-tier.js';
import { createInventoryItemPicker } from './inventory-item-picker.js';
import { effectiveInventoryRules } from '../shared/inventory-protection.js';
import { DRONE_PROTECTION_KEYS } from '../shared/drone-construction-protection.js';

const get = id => document.getElementById(id);
const form = get('sellerForm');
const mode = get('sellerRuleMode');
const button = get('sellerRunButton');
const respect = get('sellerRespectProtection');
const confirmation = get('sellerConfirmDialog');
let pendingStart = null;
let stash = [];
let protection = [];
let protectionLoaded = false;
const protectionKeys = ['protectedInventoryRules', ...DRONE_PROTECTION_KEYS];
const protectionSnapshot = {};
const protectionKeysChanged = new Set();
let helperMode = false;
let runStatus = null;
let sending = false;
let revision = 0;
const itemPicker = createInventoryItemPicker({ picker: get('sellerItemPicker'), input: get('sellerRuleName'),
    browse: get('sellerItemBrowse'), choices: get('sellerItemChoices'),
    getItems: () => [...stash, ...(Array.isArray(protection) ? protection : [])],
    onChange: () => { revision++; preview(); } });

mode.replaceChildren(...Object.entries(SELLER_MODES).map(([value, text]) => el('option', { value }, text)));

function selectedRule() {
    const rule = { id: 'selection', mode: mode.value };
    if (rule.mode.startsWith('value')) rule.value = get('sellerRuleValue').value.trim() ? Number(get('sellerRuleValue').value) : NaN;
    if (rule.mode.startsWith('item')) rule.name = get('sellerRuleName').value.trim();
    if (rule.mode.startsWith('rarity')) rule.rarity = get('sellerRuleRarity').value;
    if (rule.mode.endsWith('-keep')) rule.keep = get('sellerRuleKeep').value.trim() ? Number(get('sellerRuleKeep').value) : NaN;
    return rule;
}

function settings() {
    return { respectProtection: respect.checked, rules: [selectedRule()] };
}

function fields() {
    const running = runStatus?.running === true;
    mode.disabled = running; respect.disabled = running;
    for (const [field, input, visible] of [['sellerValueField', 'sellerRuleValue', mode.value.startsWith('value')],
        ['sellerNameField', 'sellerRuleName', mode.value.startsWith('item')],
        ['sellerRarityField', 'sellerRuleRarity', mode.value.startsWith('rarity')],
        ['sellerKeepField', 'sellerRuleKeep', mode.value.endsWith('-keep')]]) {
        get(field).hidden = !visible;
        get(input).required = visible; get(input).disabled = !visible || running;
    }
    get('sellerKeepLabel').textContent = mode.value === 'value-keep' ? 'Keep at least (total items)' : 'Keep at least (selected item)';
    get('sellerItemBrowse').disabled = !mode.value.startsWith('item') || running;
    if (get('sellerItemBrowse').disabled) itemPicker.close();
    const rarity = get('sellerRuleRarity');
    const previous = rarity.value;
    const choices = [...SELLER_RARITIES, ...(mode.value === 'rarity' ? ['QUEST'] : [])];
    rarity.replaceChildren(...choices.map(value => el('option', { value, className: 'seller-rarity-' + value }, itemTierLabel(value))));
    rarity.value = choices.includes(previous) ? previous : 'COMMON';
    rarity.className = 'seller-rarity-' + rarity.value;
    button.textContent = running ? 'Stop selling' : 'Run seller';
    button.className = running ? 'seller-run-button danger' : 'seller-run-button';
    button.disabled = sending || (!running && (helperMode || !protectionLoaded));
}

function preview() {
    const cfg = settings();
    const invalid = sellerConfigurationError(cfg, protection) || sellerInventoryError(stash);
    const sales = invalid ? [] : planInventorySales(stash, cfg, protection);
    const count = sales.reduce((sum, sale) => sum + sale.quantity, 0);
    const total = stash.reduce((sum, item) => sum + sellerQuantity(item), 0);
    const value = sales.reduce((sum, sale) => sum + sale.quantity * sale.item.sellPrice, 0);
    const matching = get('sellerKeepMatches');
    const rule = cfg.rules[0];
    matching.hidden = !!invalid || !rule.mode.endsWith('-keep');
    if (!matching.hidden) {
        const matches = sellerMatchingQuantity(stash, rule);
        matching.textContent = matches.toLocaleString() + ' matching items' + (matches > 0 && matches <= rule.keep ? ' · all kept' : '');
    } else matching.textContent = '';
    get('sellerPreviewSummary').replaceChildren(el('span', null, count.toLocaleString() + ' of ' + total.toLocaleString() + ' items will be sold'));
    if (value) get('sellerPreviewSummary').appendChild(el('span', { className: 'seller-credit-amount' }, ' · 💰 ' + value.toLocaleString() + ' CR'));
    get('sellerPreviewItems').replaceChildren(...sales.map(sale => el('li', null,
        sale.quantity + ' × ' + sale.item.name + ' · ',
        el('span', { className: 'seller-credit-amount' }, '💰 ' + (sale.quantity * sale.item.sellPrice).toLocaleString() + ' CR'))));
}

function renderStatus() {
    if (runStatus?.running || helperMode) cancelConfirmation();
    fields(); preview();
    if (!helperMode && runStatus?.message?.startsWith('Sold ') && Number.isFinite(runStatus.earned)) {
        get('sellerRunStatus').replaceChildren(el('span', null, 'Sold ' + runStatus.sold + ' items · '),
            el('span', { className: 'seller-credit-amount' }, '💰 ' + runStatus.earned.toLocaleString() + ' CR'));
    } else get('sellerRunStatus').textContent = helperMode ? 'Helper-Only Mode is on.' : runStatus?.message || '';
}

function cancelConfirmation() {
    pendingStart = null;
    if (confirmation.open) confirmation.close();
}

async function runOrStop(confirmed = false) {
    if (sending) return;
    const stopping = runStatus?.running === true;
    if (!stopping) {
        if (helperMode || !protectionLoaded) return;
        if (form.reportValidity?.() === false) return;
        const invalid = sellerRuleError(selectedRule()) || sellerConfigurationError(settings(), protection) || sellerInventoryError(stash);
        if (invalid) { get('sellerRunStatus').textContent = invalid; return; }
        if (!confirmed) {
            pendingStart = settings();
            const sales = planInventorySales(stash, pendingStart, protection);
            const count = sales.reduce((sum, sale) => sum + sale.quantity, 0);
            const value = sales.reduce((sum, sale) => sum + sale.quantity * sale.item.sellPrice, 0);
            get('sellerConfirmSummary').replaceChildren(el('span', null, 'Sell ' + count.toLocaleString() + ' items for '),
                el('span', { className: 'seller-credit-amount' }, '💰 ' + value.toLocaleString() + ' CR'), '?');
            confirmation.showModal();
            return;
        }
        if (!pendingStart) return;
    }
    const cfg = pendingStart;
    cancelConfirmation();
    sending = true; button.disabled = true;
    try {
        const tab = await getCor3Tab();
        if (!tab) throw new Error('Open the game before running the seller.');
        if (!stopping) await chrome.storage.local.set({ inventoryAutoSeller: cfg });
        const reply = await chrome.tabs.sendMessage(tab.id, { action: stopping ? 'stopInventoryAutoSeller' : 'runInventoryAutoSeller' });
        if (!reply?.success) throw new Error(reply?.error || 'Refresh the game to connect the seller.');
        if (!stopping) {
            const local = await chrome.storage.local.get('inventoryAutoSellerStatus');
            runStatus = local.inventoryAutoSellerStatus || { running: true, message: 'Starting seller' };
        } else runStatus = { running: false, message: 'Stopped' };
        renderStatus();
    } catch (error) { get('sellerRunStatus').textContent = error.message; }
    finally { sending = false; button.disabled = !runStatus?.running && (helperMode || !protectionLoaded); }
}

button.addEventListener('click', () => runOrStop());
get('sellerConfirmCancel').addEventListener('click', cancelConfirmation);
get('sellerConfirmStart').addEventListener('click', () => pendingStart && runOrStop(true));
confirmation.addEventListener('cancel', cancelConfirmation);
confirmation.addEventListener('close', () => { if (!confirmation.open) pendingStart = null; });
form.addEventListener('submit', event => { event.preventDefault(); runOrStop(); });
mode.addEventListener('change', () => { revision++; fields(); preview(); });
get('sellerRuleRarity').addEventListener('change', () => { revision++; fields(); preview(); });
for (const id of ['sellerRuleValue', 'sellerRuleKeep', 'sellerRespectProtection']) {
    get(id).addEventListener('input', () => { revision++; preview(); });
    get(id).addEventListener('change', () => { revision++; preview(); });
}

mode.value = 'value'; get('sellerRuleValue').value = '400'; get('sellerRuleKeep').value = '10'; respect.checked = true;
fields(); preview();
const initialRevision = revision;
Promise.all([chrome.storage.local.get(['inventoryAutoSeller', 'stashData', ...protectionKeys, 'inventoryAutoSellerStatus']), chrome.storage.sync.get('helperMode')])
    .then(([local, sync]) => {
        stash = Array.isArray(local.stashData?.items) ? local.stashData.items : [];
        for (const key of protectionKeys) if (!protectionKeysChanged.has(key)) protectionSnapshot[key] = local[key];
        protection = effectiveInventoryRules(protectionSnapshot);
        protectionLoaded = true;
        runStatus = local.inventoryAutoSellerStatus; helperMode = !!sync.helperMode;
        if (revision === initialRevision) {
            const cfg = sellerSettings(local.inventoryAutoSeller);
            const rule = cfg.rules.find(rule => rule.enabled !== false && !sellerRuleError(rule));
            respect.checked = cfg.respectProtection;
            if (rule) {
                mode.value = rule.mode; fields();
                if (rule.value != null) get('sellerRuleValue').value = String(rule.value);
                if (rule.name) get('sellerRuleName').value = rule.name;
                if (rule.keep != null) get('sellerRuleKeep').value = String(rule.keep);
                if (rule.rarity) get('sellerRuleRarity').value = rule.rarity;
            }
        }
        itemPicker.refresh();
        renderStatus();
    }).catch(() => { get('sellerRunStatus').textContent = 'Could not load Inventory Protection. Reopen the helper to retry.'; });
chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local') {
        let protectionChanged = false;
        if (protectionKeys.some(key => changes[key])) {
            for (const key of protectionKeys) if (changes[key]) { protectionKeysChanged.add(key); protectionSnapshot[key] = changes[key].newValue; }
            const next = effectiveInventoryRules(protectionSnapshot);
            protectionChanged = JSON.stringify(next) !== JSON.stringify(protection);
            protection = next;
        }
        if (changes.stashData || protectionChanged) cancelConfirmation();
        if (changes.stashData) {
            stash = Array.isArray(changes.stashData.newValue?.items) ? changes.stashData.newValue.items : [];
        }
        if (changes.stashData || protectionChanged) itemPicker.refresh();
        if (changes.inventoryAutoSellerStatus) runStatus = changes.inventoryAutoSellerStatus.newValue;
        if (changes.stashData || protectionChanged || changes.inventoryAutoSellerStatus) renderStatus();
    } else if (area === 'sync' && changes.helperMode) { helperMode = !!changes.helperMode.newValue; renderStatus(); }
});
