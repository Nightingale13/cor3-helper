// --- Auto Valuable Seller UI ---
import { _h } from './dom-helpers.js';
import { getCor3Tab } from './utils.js';
import { bindFeatureLogCopy } from './copy-feature-logs.js';
import { confirmValuableAction } from './valuable-confirmation.js';

bindFeatureLogCopy(document.getElementById('copyValuableLogsBtn'), 'valuables');

let serverSnapshot, mapSnapshot, maintenanceSnapshot;
const serverSort = { key: 'name', direction: 1 }, maintenanceSort = { key: 'name', direction: 1 };

const valuableToggle = document.getElementById('autoValuableSellerToggle');
const valuableStatus = document.getElementById('autoValuableSellerStatus');
const valuableSection = document.getElementById('autoValuableSellerSection');
const valuableTabServers = document.getElementById('valuableTabServers');
const valuableTabDownloads = document.getElementById('valuableTabDownloads');
const valuableTabMaintenance = document.getElementById('valuableTabMaintenance');
const valuableContentServers = document.getElementById('valuableContentServers');
const valuableContentDownloads = document.getElementById('valuableContentDownloads');
const valuableContentMaintenance = document.getElementById('valuableContentMaintenance');
const valuableMaintenanceList = document.getElementById('valuableMaintenanceList');
const valuableSellerBtn = document.getElementById('valuableSellerBtn');
const valuableSearchBtn = document.getElementById('valuableSearchBtn');
const valuableDebugToggle = document.getElementById('valuableDebugToggle');
const valuableDebugConsole = document.getElementById('valuableDebugConsole');
const valuableDebugLogsBody = document.getElementById('valuableDebugLogsBody');

let valuableSearchRunning = false;
let valuableSellerRunning = false;
let maintenanceRunning = false;
let dailyRunning = false;
let valuableDebugLogs = [];
let valuableRunProgress;
const VALUABLE_MAX_LOGS = 200;

function updateValuableStatus(enabled) {
    valuableStatus.textContent = enabled ? 'Shown' : 'Hidden';
    valuableStatus.style.color = enabled ? 'var(--accent-green)' : 'var(--text-dim)';
    valuableSection.style.display = enabled ? '' : 'none';
    var card = valuableSection.closest('.popout-card');
    if (card) card.style.display = enabled ? '' : 'none';
}

chrome.storage.sync.get('autoValuableSellerEnabled', (data) => {
    const enabled = !!data.autoValuableSellerEnabled;
    valuableToggle.checked = enabled;
    updateValuableStatus(enabled);
    if (enabled) renderValuableTabs();
});

valuableToggle.addEventListener('change', async () => {
    const enabled = valuableToggle.checked;
    await chrome.storage.sync.set({ autoValuableSellerEnabled: enabled });
    updateValuableStatus(enabled);
    if (enabled) renderValuableTabs();
});

// Tab switching
function switchValuableTab(tab) {
    valuableTabServers.classList.toggle('active', tab === 'servers');
    valuableTabDownloads.classList.toggle('active', tab === 'downloads');
    valuableTabMaintenance.classList.toggle('active', tab === 'maintenance');
    valuableContentServers.classList.toggle('active', tab === 'servers');
    valuableContentDownloads.classList.toggle('active', tab === 'downloads');
    valuableContentMaintenance.classList.toggle('active', tab === 'maintenance');
}

valuableTabServers.addEventListener('click', () => switchValuableTab('servers'));
valuableTabDownloads.addEventListener('click', () => switchValuableTab('downloads'));
valuableTabMaintenance.addEventListener('click', () => switchValuableTab('maintenance'));

// Render tabs from storage data
async function renderValuableTabs() {
    const data = await chrome.storage.local.get(['valuableServersData', 'valuableDownloadsData', 'valuableMaintenanceData', 'networkMapData']);
    mapSnapshot = data.networkMapData;
    renderValuableServers(data.valuableServersData);
    renderValuableDownloads(data.valuableDownloadsData);
    renderValuableMaintenance(data.valuableMaintenanceData);
}

function credit(value, base = false) {
    return _h('span', { className: 'valuable-credit' }, Number.isFinite(value) ? (base ? 'Base ' : '') + '💰 ' + value.toLocaleString() + ' CR' : '—');
}

function columns(className, labels) {
    return _h('div', { className }, ...labels.map(label => _h('span', null, label)));
}
const byName = (a, b) => String(a.name || a.serverName || '').localeCompare(String(b.name || b.serverName || ''), undefined, { numeric: true, sensitivity: 'base' });
function sorted(rows, state, values) {
    return [...rows].sort((a, b) => {
        const av = values[state.key](a), bv = values[state.key](b);
        if (av == null || bv == null) return av == null && bv == null ? byName(a, b) : av == null ? 1 : -1;
        const order = typeof av === 'number' ? av - bv : String(av).localeCompare(String(bv), undefined, { numeric: true, sensitivity: 'base' });
        return state.direction * order || byName(a, b);
    });
}
function sortableColumns(className, labels, state, render, target) {
    return _h('div', { className }, ...labels.map(([key, label]) => {
        const active = state.key === key;
        const button = _h('button', { type: 'button', className: 'valuable-column-sort' + (active ? ' sorted' : ''),
            title: 'Sort by ' + label, 'aria-label': label + (active ? (state.direction === 1 ? ', ascending' : ', descending') : ', sort'),
            'aria-pressed': String(active), dataset: { sort: key } }, _h('span', null, label),
            _h('span', { 'aria-hidden': 'true' }, active ? state.direction === 1 ? ' ↑' : ' ↓' : ' ↕'));
        button.addEventListener('click', () => {
            state.direction = state.key === key ? -state.direction : 1; state.key = key;
            render(); target.scrollTop = 0;
            target.querySelector('button[data-sort="' + key + '"]')?.focus({ preventScroll: true });
        });
        return button;
    }));
}

function renderValuableServers(data = serverSnapshot) {
    serverSnapshot = data;
    valuableContentServers.replaceChildren();
    if (!data?.servers?.length) {
        valuableContentServers.appendChild(_h('div', { className: 'auto-jobs-no-jobs' }, 'Scan servers to see known valuables.'));
        return;
    }
    valuableContentServers.appendChild(sortableColumns('valuable-server-columns', [['name', 'Server'], ['count', 'Known'], ['status', 'Status']], serverSort,
        () => renderValuableServers(), valuableContentServers));
    const ordered = sorted(data.servers, serverSort, { name: row => row.name || '',
        count: row => (row.files?.length || 0) + (row.logs?.length || 0), status: row => row.status || 'UNSEARCHED' });
    for (const server of ordered) {
        const type = server.serverTypeName || mapSnapshot?.servers?.find(item => item.id === server.id)?.serverTypeName || 'Other servers';
        const row = _h('section', { className: 'valuable-server-row', dataset: { serverId: server.id } });
        const entries = [...(server.files || []).map(file => ({ ...file, label: file.name })),
            ...(server.logs || []).map(item => ({ ...item, label: item.message }))].sort((a, b) => byName({ name: a.label }, { name: b.label }));
        row.appendChild(_h('div', { className: 'valuable-server-header' },
            _h('span', { className: 'server-name' }, _h('span', null, server.name), _h('span', { className: 'valuable-server-type' }, type)),
            _h('span', { className: 'valuable-count' }, String(entries.length)),
            _h('span', { className: 'valuable-status' }, server.status || 'UNSEARCHED')));
        if (server.reason) row.appendChild(_h('p', { className: 'helper-panel-note' }, server.reason));
        if (entries.length) row.appendChild(columns('valuable-server-item-columns', ['File / log', 'Base value']));
        for (const item of entries) row.appendChild(_h('div', { className: 'valuable-file-row valuable-server-item' },
            _h('span', { className: 'file-source' }, item.label || 'Valuable log'), credit(item.basePrice, true)));
        valuableContentServers.appendChild(row);
    }
}

function renderValuableDownloads(data) {
    valuableContentDownloads.replaceChildren();
    if (!data?.files?.length) {
        valuableContentDownloads.appendChild(_h('div', { className: 'auto-jobs-no-jobs' }, 'No downloaded valuables found.'));
        return;
    }
    for (const file of data.files) {
        const row = _h('div', { className: 'valuable-file-row' },
            _h('span', { className: 'file-source' }, file.name || 'Valuable file'),
            credit(file.price ?? file.basePrice, file.price == null),
            _h('span', { className: 'valuable-status' }, file.status || 'READY'));
        if (file.market) row.appendChild(_h('span', { className: 'file-tag' }, file.market));
        if (file.reason) row.appendChild(_h('span', { className: 'valuable-file-reason' }, file.reason));
        valuableContentDownloads.appendChild(row);
    }
}

let _maintTimerInterval = null;

function renderValuableMaintenance(data = maintenanceSnapshot) {
    maintenanceSnapshot = data;
    valuableMaintenanceList.replaceChildren();
    if (_maintTimerInterval) { clearInterval(_maintTimerInterval); _maintTimerInterval = null; }
    if (!data?.servers?.length) {
        valuableMaintenanceList.appendChild(_h('div', { className: 'auto-jobs-no-jobs' }, 'No upcoming or active maintenance found.'));
        return;
    }
    valuableMaintenanceList.appendChild(sortableColumns('valuable-maint-columns', [['name', 'Server'], ['time', 'Time left'], ['status', 'Status']],
        maintenanceSort, () => renderValuableMaintenance(), valuableMaintenanceList));
    const timers = [];
    const now = Date.now();
    const ordered = sorted(data.servers, maintenanceSort, { name: row => row.serverName || row.name || '',
        time: row => { const at = Date.parse(row.maintenanceEndsAt || row.timeUntilMaintenance); return Number.isFinite(at) ? Math.max(0, at - now) : null; },
        status: row => row.isInMaintenance || row.maintenanceEndsAt ? 'IN MAINTENANCE' : 'UPCOMING' });
    for (const server of ordered) {
        const timer = _h('span', { className: 'maint-timer' });
        timers.push({ element: timer, target: server.maintenanceEndsAt || server.timeUntilMaintenance });
        const active = !!server.isInMaintenance || !!server.maintenanceEndsAt;
        valuableMaintenanceList.appendChild(_h('div', { className: 'maint-row' },
            _h('span', { className: 'maint-name' }, server.serverName || server.name), timer,
            _h('span', { className: 'maint-status ' + (active ? 'in-maintenance' : 'upcoming') }, active ? 'IN MAINTENANCE' : 'UPCOMING')));
    }
    function updateTimers() {
        for (const { element, target } of timers) {
            const diff = Date.parse(target) - Date.now();
            if (!Number.isFinite(diff)) { element.textContent = '—'; continue; }
            if (diff <= 0) { element.textContent = 'now'; continue; }
            const hours = Math.floor(diff / 3600000), minutes = Math.floor(diff % 3600000 / 60000), seconds = Math.floor(diff % 60000 / 1000);
            element.textContent = (hours ? hours + 'h ' : '') + minutes + 'm ' + seconds + 's';
        }
    }
    updateTimers();
    _maintTimerInterval = setInterval(updateTimers, 1000);
}

const protectionSelect = document.getElementById('valuableJobProtection');
let sending = false;
chrome.storage.sync.get('valuableJobProtection', data => {
    protectionSelect.value = ['off', 'taken', 'all'].includes(data.valuableJobProtection) ? data.valuableJobProtection : 'taken';
});
protectionSelect.addEventListener('change', () => chrome.storage.sync.set({ valuableJobProtection: protectionSelect.value }));

function updateValuableButtons() {
    valuableSearchBtn.textContent = valuableSearchRunning ? 'Stop scanning' : 'Scan servers';
    valuableSellerBtn.textContent = valuableSellerRunning ? dailyRunning ? 'Stop daily run' : 'Stop selling' : 'Collect & sell all';
    valuableSearchBtn.className = 'valuable-btn ' + (valuableSearchRunning ? 'stop' : 'start');
    valuableSellerBtn.className = 'valuable-btn ' + (valuableSellerRunning ? 'stop' : 'start');
    valuableSearchBtn.disabled = sending || valuableSellerRunning || maintenanceRunning;
    valuableSellerBtn.disabled = sending || valuableSearchRunning || maintenanceRunning;
    protectionSelect.disabled = valuableSearchRunning || valuableSellerRunning || maintenanceRunning || sending;
    renderRunProgress();
}

function renderRunProgress() {
    const box = document.getElementById('valuableRunProgress'), bar = document.getElementById('valuableRunProgressBar');
    box.hidden = !valuableSearchRunning && !valuableSellerRunning && !maintenanceRunning && !valuableRunProgress?.stopped;
    if (box.hidden) return;
    const mode = maintenanceRunning || (dailyRunning && valuableRunProgress?.mode === 'maintenance') ? 'maintenance' : valuableSellerRunning ? 'seller' : valuableSearchRunning ? 'search' : valuableRunProgress?.mode;
    const current = valuableRunProgress?.mode === mode ? valuableRunProgress : null;
    bar.hidden = !!current?.stopped;
    const measured = Number.isFinite(current?.total) && current.total > 0 && Number.isFinite(current.completed);
    const percent = measured ? Math.min(100, Math.max(0, Math.round(current.completed / current.total * 100))) : null;
    if (measured) bar.value = percent; else bar.removeAttribute('value');
    const stage = current?.phase === 'selling'
        ? (Number.isFinite(current.itemTotal) ? ' · ' + current.itemsSold + '/' + current.itemTotal + ' sold' : ' · Selling…')
        : (Number.isFinite(current?.serverTotal) ? ' · ' + current.serversCompleted + '/' + current.serverTotal + ' servers' : '');
    document.getElementById('valuableRunProgressTitle').textContent = (mode === 'maintenance' ? 'Force maintenance' : mode === 'seller' ? 'Collect & sell' : 'Scan') +
        (current?.stopped ? ' · Stopped' : stage +
        (measured ? ' · ' + percent + '%' : ' · Waiting to start…'));
    document.getElementById('valuableRunProgressMessage').textContent = current?.message || 'Waiting for the current action to finish…';
}

async function startOrStop(collect) {
    if (sending) return;
    sending = true;
    const stop = collect ? valuableSellerRunning : valuableSearchRunning;
    updateValuableButtons();
    try {
        const tab = await getCor3Tab();
        if (!tab) throw new Error('Open the game before running the valuable seller.');
        if (collect && !stop) {
            const saved = await chrome.storage.local.get('valuableCollectionProgress');
            const last = saved.valuableCollectionProgress?._lastRun?.startedAt;
            if (!await confirmValuableAction({ title: 'Collect & sell valuables?',
                message: 'Search available servers, collect valuables and sell to reachable buyers.',
                warning: 'Searches start or shorten maintenance timers.', confirmLabel: 'Collect & sell', lastRunAt: last })) return;
        }
        if (!stop) {
            valuableSearchRunning = !collect;
            valuableSellerRunning = collect;
            valuableRunProgress = null;
            await chrome.storage.local.set({ valuableSearchRunning, valuableSellerRunning, valuableRunProgress: null });
        }
        const response = await chrome.tabs.sendMessage(tab.id, { action: stop ? 'stopValuable' : collect ? 'startValuableSeller' : 'startValuableSearch' });
        if (!response?.success) throw new Error(response?.error || 'Unable to start the valuable seller.');
        if (stop) await chrome.storage.local.set({ valuableSearchRunning: false, valuableSellerRunning: false });
        const state = await chrome.storage.local.get(['valuableSearchRunning', 'valuableSellerRunning']);
        valuableSearchRunning = !stop && !!state.valuableSearchRunning;
        valuableSellerRunning = !stop && !!state.valuableSellerRunning;
    } catch (error) {
        if (!stop) {
            valuableSearchRunning = false; valuableSellerRunning = false;
            await chrome.storage.local.set({ valuableSearchRunning: false, valuableSellerRunning: false });
        }
        addValuableLog(error.message, 'error');
    }
    finally { sending = false; updateValuableButtons(); if (collect) valuableSellerBtn.focus(); }
}
valuableSearchBtn.addEventListener('click', () => startOrStop(false));
valuableSellerBtn.addEventListener('click', () => startOrStop(true));
updateValuableButtons();

// Debug console toggle
chrome.storage.sync.get('valuableDebugConsoleEnabled', (data) => {
    const enabled = !!data.valuableDebugConsoleEnabled;
    valuableDebugToggle.checked = enabled;
    valuableDebugConsole.style.display = enabled ? '' : 'none';
    if (enabled) renderValuableDebugLogs();
});
valuableDebugToggle.addEventListener('change', () => {
    const enabled = valuableDebugToggle.checked;
    chrome.storage.sync.set({ valuableDebugConsoleEnabled: enabled });
    valuableDebugConsole.style.display = enabled ? '' : 'none';
    if (enabled) renderValuableDebugLogs();
});

function addValuableLog(msg, level = 'info') {
    valuableDebugLogs.push({ timestamp: new Date().toISOString(), msg, level });
    if (valuableDebugLogs.length > VALUABLE_MAX_LOGS) valuableDebugLogs.shift();
    renderValuableDebugLogs();
    chrome.storage.local.set({ valuableDebugLogs });
}

function renderValuableDebugLogs() {
    if (valuableDebugLogs.length === 0) {
        valuableDebugLogsBody.replaceChildren(_h('div', {style: 'color:var(--text-dim);'}, 'No logs yet.'));
        return;
    }
    const frag = document.createDocumentFragment();
    for (const log of valuableDebugLogs) {
        const row = document.createElement('div');
        let levelClass = '';
        if (log.level === 'error') levelClass = ' log-error';
        else if (log.level === 'success') levelClass = ' log-success';
        else if (log.level === 'warn') levelClass = ' log-warn';
        row.className = 'debug-log-row' + levelClass;
        const displayTime = log.timestamp ? log.timestamp.slice(11, 19) : (log.time || '');
        row.appendChild(_h('span', {className: 'log-time'}, '[' + displayTime + ']'));
        row.appendChild(document.createTextNode(' ' + log.msg));
        frag.appendChild(row);
    }
    valuableDebugLogsBody.replaceChildren(frag);
    valuableDebugLogsBody.scrollTop = valuableDebugLogsBody.scrollHeight;
}

// Listen for storage changes from auto-valuable-seller engine
chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;

    if (changes.networkMapData) mapSnapshot = changes.networkMapData.newValue;
    if (changes.networkMapData && !changes.valuableServersData) renderValuableServers();
    if (changes.valuableServersData) {
        renderValuableServers(changes.valuableServersData.newValue);
    }
    if (changes.valuableDownloadsData) {
        renderValuableDownloads(changes.valuableDownloadsData.newValue);
    }
    if (changes.valuableMaintenanceData) {
        renderValuableMaintenance(changes.valuableMaintenanceData.newValue);
    }
    if (changes.valuableRunProgress) { valuableRunProgress = changes.valuableRunProgress.newValue; renderRunProgress(); }
    if (changes.forceMaintenanceRunning) { maintenanceRunning = !!changes.forceMaintenanceRunning.newValue; updateValuableButtons(); }
    if (changes.valuableDailyRunning) { dailyRunning = !!changes.valuableDailyRunning.newValue; updateValuableButtons(); }
    if (changes.valuableSearchRunning) {
        valuableSearchRunning = !!changes.valuableSearchRunning.newValue;
        updateValuableButtons();
    }
    if (changes.valuableSellerRunning) {
        valuableSellerRunning = !!changes.valuableSellerRunning.newValue;
        updateValuableButtons();
    }
    if (changes.valuableDebugLogs) {
        valuableDebugLogs = changes.valuableDebugLogs.newValue || [];
        renderValuableDebugLogs();
    }
});

// Restore state on popup open
chrome.storage.local.get(['valuableDebugLogs', 'valuableSearchRunning', 'valuableSellerRunning', 'valuableRunProgress', 'forceMaintenanceRunning', 'valuableDailyRunning'], (data) => {
    maintenanceRunning = !!data.forceMaintenanceRunning; dailyRunning = !!data.valuableDailyRunning;
    valuableRunProgress = data.valuableRunProgress;
    updateValuableButtons();
    if (data.valuableDebugLogs) {
        valuableDebugLogs = data.valuableDebugLogs;
        renderValuableDebugLogs();
    }
    if (data.valuableSearchRunning) {
        valuableSearchRunning = true;
        updateValuableButtons();
    }
    if (data.valuableSellerRunning) {
        valuableSellerRunning = true;
        updateValuableButtons();
    }
});
