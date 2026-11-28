import { el } from './dom-helpers.js';
import { inventoryName, matchingInventoryRules, currentInventoryRules, effectiveInventoryRules } from '../shared/inventory-protection.js';
import { DRONE_CONSTRUCTION_ITEMS, DRONE_PROTECTION_KEYS, hasUnlockedDrone } from '../shared/drone-construction-protection.js';
import { createInventoryItemPicker, inventoryItemIcon } from './inventory-item-picker.js';

let rules = [];
let stash = [];
let revision = 0;
let writes = Promise.resolve();
let editingRule = null;
const droneProtection = {};
const droneKeysChanged = new Set();
let droneLoaded = false;
let droneSaving = false;
const droneToggle = document.getElementById('protectDroneConstructionItems');
const droneStatus = document.getElementById('droneConstructionProtectionStatus');
const form = document.getElementById('inventoryRuleForm');
const nameInput = document.getElementById('protectedItemName');
const mode = document.getElementById('protectedItemMode');
const minimum = document.getElementById('protectedItemMinimum');
const list = document.getElementById('inventoryProtectionRules');
const status = document.getElementById('inventoryRuleStatus');
const saveButton = document.getElementById('saveInventoryRule');
const cancelButton = document.getElementById('cancelInventoryRuleEdit');
const itemPicker = createInventoryItemPicker({
    picker: document.getElementById('protectedItemPicker'), input: nameInput,
    browse: document.getElementById('protectedItemBrowse'), choices: document.getElementById('protectedItemChoices'),
    getItems: () => [...stash, ...rules], emptyText: 'No matching items. You can type a name to add a rule.'
});

function sameRule(a, b) {
    return b && inventoryName(a) === inventoryName(b);
}

function itemIcon(name) {
    return inventoryItemIcon(name, [...stash, ...rules]);
}

function resetEditor() {
    editingRule = null; nameInput.value = ''; mode.value = 'all'; minimum.value = '1';
    minimum.hidden = true; minimum.required = false; saveButton.textContent = 'Save rule'; cancelButton.hidden = true;
    itemPicker.close();
}

function editRule(rule) {
    editingRule = { ...rule }; nameInput.value = rule.name || ''; mode.value = rule.minimum == null ? 'all' : 'minimum';
    minimum.value = String(rule.minimum ?? 1); minimum.hidden = mode.value !== 'minimum'; minimum.required = !minimum.hidden;
    saveButton.textContent = 'Save changes'; cancelButton.hidden = false;
    itemPicker.close(); form.scrollIntoView?.({ block: 'nearest' }); nameInput.focus();
    status.textContent = 'Editing protection for ' + rule.name + '.';
}

function updateRules(change) {
    const pending = writes.catch(() => {}).then(async () => {
        const saved = await chrome.storage.local.get('protectedInventoryRules');
        const next = change(currentInventoryRules(saved.protectedInventoryRules));
        revision++;
        await chrome.storage.local.set({ protectedInventoryRules: next });
        rules = next;
        renderRules();
        return true;
    });
    writes = pending;
    return pending.catch(() => { status.textContent = 'Could not save the rule. Please try again.'; return false; });
}

export function inventoryKeepMinimum(item) {
    const matching = matchingInventoryRules(item, rules).filter(rule => Number.isSafeInteger(rule.minimum));
    return matching.length ? Math.max(...matching.map(rule => rule.minimum)) : item.quantity || 1;
}

export function inventoryProtectionLabel(item) {
    const matching = matchingInventoryRules(item, effectiveInventoryRules({ ...droneProtection, protectedInventoryRules: rules }));
    if (!matching.length) return '';
    if (matching.some(rule => rule.source === 'drone-construction')) return '🔒 Kept for drone construction';
    if (matching.some(rule => rule.minimum == null)) return '🔒 Protected from automatic selling';
    return '🔒 Keeping at least ' + Math.max(...matching.map(rule => rule.minimum)) + ' copies';
}

export function saveInventoryProtection(item, count = null, previous = null) {
    const name = String(item.name || '').trim();
    if (!name || (count !== null && (!Number.isSafeInteger(count) || count < 1 || count > 999999))) return Promise.resolve(false);
    return updateRules(current => {
        status.textContent = count == null ? 'Keeping all copies of ' + name + '.' : 'Keeping at least ' + count + ' of ' + name + '.';
        const imageUrl = item.imageUrl || [...stash, ...current].find(entry => inventoryName(entry) === inventoryName({ name }) && entry.imageUrl)?.imageUrl;
        return [...current.filter(rule => !sameRule(rule, previous) && inventoryName(rule) !== inventoryName({ name })),
            { name, minimum: count, ...(imageUrl ? { imageUrl } : {}) }];
    });
}

export function updateProtectedStash(items = []) {
    stash = items;
    renderRules();
}

function renderRules() {
    itemPicker.refresh();
    renderDroneProtection();
    document.getElementById('droneConstructionItems').replaceChildren(...DRONE_CONSTRUCTION_ITEMS.map(name =>
        el('li', null, itemIcon(name), name)));
    list.replaceChildren(...rules.map(rule => {
        const label = rule.minimum == null ? 'Keep all copies' : 'Keep at least ' + rule.minimum;
        return el('div', { className: 'inventory-protection-rule' },
            el('div', null, el('strong', { className: 'inventory-rule-name' }, itemIcon(rule.name),
                el('span', null, rule.name || 'Protected item')), el('span', null, label)),
            el('div', { className: 'inventory-rule-actions' },
                el('button', { type: 'button', className: 'refresh-btn-small', title: 'Edit rule', 'aria-label': 'Edit protection for ' + rule.name,
                    onclick: () => editRule(rule) }, '✏️'),
                el('button', { type: 'button', className: 'refresh-btn-small inventory-rule-delete', title: 'Delete rule', 'aria-label': 'Remove protection for ' + rule.name,
                    onclick: async () => {
                        const removed = await updateRules(current => current.filter(entry => !sameRule(entry, rule)));
                        if (removed && sameRule(rule, editingRule)) resetEditor();
                    } }, '❌')));
    }));
    if (!rules.length) list.appendChild(el('p', { className: 'helper-panel-note' }, 'No rules yet. Use Keep all or Keep qty in My Stash, or add a rule above.'));
}

function renderDroneProtection() {
    const unlocked = hasUnlockedDrone(droneProtection);
    droneToggle.checked = droneProtection.protectDroneConstructionItems === true;
    droneToggle.disabled = !droneLoaded || droneSaving || unlocked;
    droneStatus.textContent = unlocked ? 'Drone already unlocked' : !droneLoaded ? 'Loading…'
        : droneToggle.checked ? 'Protecting all copies until your drone is unlocked' : 'Drone construction protection is off';
}

droneToggle.addEventListener('change', async () => {
    if (!droneLoaded || droneSaving || hasUnlockedDrone(droneProtection)) return;
    const previous = droneProtection.protectDroneConstructionItems;
    const enabled = droneToggle.checked;
    droneKeysChanged.add('protectDroneConstructionItems');
    droneProtection.protectDroneConstructionItems = enabled;
    droneSaving = true;
    renderDroneProtection();
    try { await chrome.storage.local.set({ protectDroneConstructionItems: enabled }); }
    catch {
        droneProtection.protectDroneConstructionItems = previous;
        droneStatus.textContent = 'Could not save drone protection. Try again.';
    } finally {
        droneSaving = false;
        droneToggle.checked = droneProtection.protectDroneConstructionItems === true;
        droneToggle.disabled = hasUnlockedDrone(droneProtection);
    }
});

cancelButton.addEventListener('click', () => { resetEditor(); status.textContent = ''; });
mode.addEventListener('change', () => { minimum.hidden = mode.value !== 'minimum'; minimum.required = !minimum.hidden; });
form.addEventListener('submit', async event => {
    event.preventDefault();
    const name = nameInput.value.trim();
    const count = mode.value === 'minimum' ? Number(minimum.value) : null;
    if (!name || (count !== null && (!Number.isSafeInteger(count) || count < 1 || count > 999999))) return;
    const previous = editingRule;
    saveButton.disabled = true;
    if (await saveInventoryProtection({ name }, count, previous) && editingRule === previous) resetEditor();
    saveButton.disabled = false;
});
function loadRules(saved) {
    rules = currentInventoryRules(saved);
    renderRules();
    if (rules.length !== (saved || []).length) updateRules(current => current);
}
chrome.storage.local.get(['protectedInventoryRules', ...DRONE_PROTECTION_KEYS]).then(saved => {
    for (const key of DRONE_PROTECTION_KEYS) if (!droneKeysChanged.has(key)) droneProtection[key] = saved[key];
    droneLoaded = true;
    if (!revision) loadRules(saved.protectedInventoryRules);
    else renderDroneProtection();
}).catch(() => { droneStatus.textContent = 'Could not load drone protection. Reopen the helper to retry.'; });
chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.protectedInventoryRules) { revision++; loadRules(changes.protectedInventoryRules.newValue); }
    if (area === 'local' && DRONE_PROTECTION_KEYS.some(key => changes[key])) {
        for (const key of DRONE_PROTECTION_KEYS) if (changes[key]) { droneKeysChanged.add(key); droneProtection[key] = changes[key].newValue; }
        renderDroneProtection();
    }
});
