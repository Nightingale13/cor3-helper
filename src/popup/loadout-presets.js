import { _h } from './dom-helpers.js';
import { getCor3Tab } from './utils.js';
import { loadoutPresets, groupLoadoutPresets, presetSummary, presetInventoryKey, presetEquipped, presetBlockReason } from '../shared/loadout-presets.js';
import { validLoadoutSnapshot } from '../shared/loadout-client.js';

const container = document.getElementById('loadoutPresetsContainer');
const status = document.getElementById('loadoutPresetStatus');
const readiness = document.getElementById('loadoutPresetReadiness');
const loading = document.getElementById('loadoutPresetLoading');
const keys = ['loadoutData', 'loadoutPresetStatus', 'automationQueueStatus', 'autoJobsRunning',
    'valuableSearchRunning', 'valuableSellerRunning', 'marketData', 'darkMarketData', 'soyuzMarketData', 'usolMarketData', 'loadoutError'];
let data = {}, plans = [], controls = [], sending = false, revision = 0, signature = '';
let collecting = false, collectionError = '', collectionTimer;
const busy = () => sending || !!presetBlockReason(data);
const specsReady = () => validLoadoutSnapshot(data.loadoutData) && Array.isArray(data.loadoutData.ownedHardware);

async function collectSpecs(request = true) {
    if (collecting) return;
    collecting = true; collectionError = ''; render();
    clearTimeout(collectionTimer);
    collectionTimer = setTimeout(() => {
        collecting = false;
        collectionError = 'Could not collect specs. Refresh Loadout to retry.'; render();
    }, 30000);
    if (!request) return;
    try {
        const tab = await getCor3Tab();
        if (!tab) throw new Error('Open the game to collect loadout specs.');
        const result = await chrome.tabs.sendMessage(tab.id, { action: 'requestLoadout' });
        if (!result?.success) throw new Error(result?.error || 'Could not request loadout specs.');
    } catch (error) {
        if (!collecting) return;
        clearTimeout(collectionTimer); collecting = false; collectionError = error.message; render();
    }
}
function inputs() {
    const catalog = ['marketData', 'darkMarketData', 'soyuzMarketData', 'usolMarketData'].flatMap(key =>
        (data[key]?.lots || []).map(lot => lot.details || lot.module || lot.moduleConfig || lot.item || lot));
    const types = [...new Set(catalog.flatMap(sw => (Array.isArray(sw.specs) ? sw.specs : [sw.specs]).filter(Boolean)
        .filter(spec => ['HACK', 'SEARCH', 'DECRYPT'].includes(spec.type))
        .flatMap(spec => (spec.type === 'DECRYPT' ? spec.fileTypes || [] : spec.serverTypes || []).map(target => JSON.stringify([spec.type, target])))))].sort();
    return { catalog, key: JSON.stringify([presetInventoryKey(data.loadoutData), types]) };
}
function build() {
    container.replaceChildren(); controls = [];
    for (const [section, name] of [['servers', 'Servers'], ['decryption', 'Decryption']]) {
        const group = _h('div', { className: 'loadout-preset-group' }, _h('div', { className: 'loadout-preset-heading' }, name));
        const buttons = _h('div', { className: 'loadout-preset-buttons' });
        for (const preset of plans.filter(item => item.section === section)) {
            const level = _h('span', { className: 'loadout-preset-level' });
            const button = _h('button', { type: 'button', className: 'loadout-preset-button', dataset: { preset: preset.key } },
                _h('span', null, preset.label), level);
            button.addEventListener('click', () => apply(preset));
            controls.push({ button, level, preset }); buttons.appendChild(button);
        }
        group.appendChild(buttons); container.appendChild(group);
    }
}
function render() {
    const ready = specsReady(), blocked = presetBlockReason(data), pending = collecting || !ready;
    const queue = data.automationQueueStatus || {};
    const waiting = queue.active !== 'loadout-preset' && queue.queued?.includes('loadout-preset');
    const switching = !waiting && (sending || queue.active === 'loadout-preset');
    const progress = waiting ? 'Waiting for the current action to finish…' : switching ? 'Switching hardware and software…' : '';
    readiness.textContent = switching ? 'Switching parts…' : waiting ? 'Waiting…'
        : pending ? (collectionError ? 'Specs unavailable' : 'Collecting specs…') : busy() ? 'Presets disabled' : 'Ready';
    readiness.classList.toggle('ready', !pending && !busy());
    readiness.classList.toggle('switching', !!progress);
    loading.hidden = !pending || !!collectionError;
    container.hidden = !ready;
    container.setAttribute('aria-busy', String(pending && !collectionError));
    if (ready) {
        const source = inputs();
        // Equipment swaps and routine snapshots do not rebuild the buttons or
        // rerun the hardware search. Only inventory/type changes do.
        if (source.key !== signature && (!blocked || !plans.length)) {
            signature = source.key; plans = groupLoadoutPresets(loadoutPresets(data.loadoutData, null, source.catalog)); build();
        }
        for (const { button, level, preset } of controls) {
            const equipped = presetEquipped(preset, data.loadoutData);
            button.classList.toggle('equipped', equipped);
            level.textContent = presetSummary(preset) + (equipped ? ' · Equipped' : !preset.available ? ' · Unavailable' : '');
            button.disabled = pending || busy() || !preset.available || equipped;
            button.title = progress || (pending ? 'Collecting specs…' : blocked) ||
                (preset.reason || [equipped ? 'Already equipped' : '', ...preset.members.map(member => member.label + ' · Level ' + member.power),
                    preset.sw.name, ...Object.values(preset.hardware).filter(Boolean).map(item => item.name)].filter(Boolean).join('\n'));
        }
    }
    const current = data.loadoutPresetStatus;
    status.textContent = progress || collectionError || blocked || (!current?.running ? current?.label || '' : '');
    status.classList.toggle('switching', !!progress);
    status.classList.toggle('error', !progress && (!!collectionError || (!blocked && !!current?.error)));
    status.hidden = !status.textContent;
    for (const button of document.querySelectorAll('#loadoutHwContainer button, #loadoutSwContainer button')) {
        if (data.automationQueueStatus?.active === 'loadout-preset' || sending) {
            if (!button.disabled) button.dataset.presetLocked = 'true';
            button.disabled = true;
        } else if (button.dataset.presetLocked) { button.disabled = false; delete button.dataset.presetLocked; }
    }
}
async function apply(preset) {
    if (!specsReady() || collecting || busy() || !preset.available || presetEquipped(preset, data.loadoutData)) return;
    sending = true; render();
    try {
        const tab = await getCor3Tab();
        if (!tab) throw new Error('Open the game before applying a preset');
        const result = await chrome.tabs.sendMessage(tab.id, { action: 'applyLoadoutPreset', ability: preset.ability, target: preset.target,
            targets: preset.members.map(({ ability, target }) => ({ ability, target })) });
        if (!result?.success) throw new Error(result?.error || 'Could not apply preset');
        Object.assign(data, await chrome.storage.local.get(keys));
    } catch (error) { data.loadoutPresetStatus = { error: true, label: error.message }; }
    finally { sending = false; render(); }
}
chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !keys.some(key => changes[key])) return;
    revision++;
    for (const key of keys) if (changes[key]) data[key] = changes[key].newValue;
    if (changes.loadoutData && specsReady()) { clearTimeout(collectionTimer); collecting = false; collectionError = ''; }
    else if (changes.loadoutError?.newValue && collecting) {
        clearTimeout(collectionTimer); collecting = false;
        collectionError = (changes.loadoutError.newValue.message || 'Could not collect specs.') + ' Refresh Loadout to retry.';
    }
    render();
});
// The existing Loadout refresh button supplies the request. No extra polling.
document.getElementById('refreshLoadoutBtn').addEventListener('click', () => collectSpecs(false));
render();
const initialRevision = revision;
chrome.storage.local.get(keys).then(initial => {
    for (const key of keys) if (revision === initialRevision || !(key in data)) data[key] = initial[key];
    render();
    if (!specsReady()) collectSpecs();
}).catch(error => { collectionError = error.message; render(); });
