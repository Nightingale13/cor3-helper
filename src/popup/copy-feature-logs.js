import { getCor3Tab } from './utils.js';
import { BUILD_ID } from '../shared/build-info.js';
import { sanitizeLogExport } from '../shared/log-privacy.js';

const features = {
    jobs: { category: 'auto-jobs', storageKey: 'autoJobsDebugLogs', payloadKey: 'autoJobSolverLogs', name: 'Auto Jobs' },
    valuables: { category: 'auto-valuable', storageKey: 'valuableDebugLogs', payloadKey: 'autoValuableSellerLogs', name: 'Auto Valuable Seller' }
};

// Serialized by executeScript: keep this function independent of module state.
export function readFeatureLogHistory(category, maxEntries = 5000) {
    if (!['auto-jobs', 'auto-valuable'].includes(category)) return Promise.resolve({ logs: [], available: false });
    return new Promise(resolve => {
        let db, settled = false, scanned = 0;
        const logs = [], limit = Number.isInteger(maxEntries) && maxEntries > 0 ? Math.min(5000, maxEntries) : 5000;
        const timer = setTimeout(() => finish(!!db, true), 5000);
        function finish(available, truncated = false) {
            if (settled) return;
            settled = true; clearTimeout(timer); db?.close();
            resolve({ logs, available, truncated });
        }
        try {
            const request = indexedDB.open('cor3_ws_db');
            request.onupgradeneeded = () => { request.transaction.abort(); finish(false); };
            request.onerror = () => finish(false);
            request.onblocked = () => finish(false);
            request.onsuccess = () => {
                db = request.result;
                if (settled) { db.close(); return; }
                db.onversionchange = () => finish(false);
                if (!db.objectStoreNames.contains('logs')) { finish(false); return; }
                try {
                    const transaction = db.transaction('logs', 'readonly'), store = transaction.objectStore('logs');
                    transaction.onerror = transaction.onabort = () => finish(false);
                    let cursor;
                    if (store.indexNames.contains('cat_ts')) cursor = store.index('cat_ts').openCursor(
                        IDBKeyRange.bound([category, ''], [category, '\uffff']), 'prev');
                    else if (store.indexNames.contains('category')) cursor = store.index('category').openCursor(IDBKeyRange.only(category), 'prev');
                    else cursor = store.openCursor(null, 'prev');
                    cursor.onerror = () => finish(false);
                    cursor.onsuccess = event => {
                        if (settled) return;
                        const row = event.target.result;
                        if (!row) { finish(true); return; }
                        const entry = row.value; scanned++;
                        if (entry?.category === category) logs.push({ category, timestamp: entry.timestamp, level: entry.level, message: entry.message });
                        if (logs.length >= limit || scanned >= 20000) { finish(true, true); return; }
                        row.continue();
                    };
                } catch { finish(false); }
            };
        } catch { finish(false); }
    });
}

export async function collectFeatureLogs(feature) {
    if (!Object.hasOwn(features, feature)) throw new Error('Unknown log category');
    const config = features[feature];
    let history = { logs: [], available: false }, timer;
    try {
        const tab = await getCor3Tab();
        if (tab) {
            await chrome.tabs.sendMessage(tab.id, { action: 'flushMaintenanceDiagnostics' }).catch(() => {});
            const result = await Promise.race([
                chrome.scripting.executeScript({ target: { tabId: tab.id }, func: readFeatureLogHistory, args: [config.category, 5000] }),
                new Promise(resolve => { timer = setTimeout(() => resolve([]), 7000); })
            ]);
            if (result?.[0]?.result) history = result[0].result;
        }
    } catch { /* Cached feature logs are still useful when the game tab is closed. */ }
    finally { clearTimeout(timer); }
    const local = await chrome.storage.local.get([config.storageKey, 'marketReachabilityDiagnostics', ...(feature === 'valuables' ? ['maintenanceDiagnostics', 'valuableCollectionProgress', 'dailyValuableState', 'dailyValuableHistory', 'forceMaintenanceProgress'] : [])]);
    const normalize = rows => (Array.isArray(rows) ? rows : []).filter(row => row && (!row.category || row.category === config.category))
        .map(row => ({ timestamp: String(row.timestamp || row.time || ''), level: row.level || 'info', message: String(row.message ?? row.msg ?? '') }));
    const recorded = normalize(history.logs), cached = normalize(local[config.storageKey]);
    const latest = Math.max(-Infinity, ...recorded.map(row => Date.parse(row.timestamp)).filter(Number.isFinite));
    const combined = recorded.length ? [...recorded, ...cached.filter(row => Date.parse(row.timestamp) >= latest)] : cached;
    const unique = [...new Map(combined.map(row => [JSON.stringify([row.timestamp, row.level, row.message]), row])).values()]
        .sort((a, b) => a.timestamp.localeCompare(b.timestamp));
    let truncated = !!history.truncated || unique.length > 5000;
    let logs = unique.slice(-5000).map(row => {
        if (row.message.length <= 100000) return row;
        truncated = true; return { ...row, message: row.message.slice(0, 100000) + '\n[Entry truncated]' };
    });
    const payload = { exportedAt: new Date().toISOString(), extensionVersion: chrome.runtime.getManifest().version,
        helperBuild: BUILD_ID, logScope: config.category, logSource: recorded.length ? 'game-history' : 'local-cache',
        truncated, marketReachabilityDiagnostics: local.marketReachabilityDiagnostics || null, [config.payloadKey]: logs };
    if (feature === 'valuables') {
        payload.maintenanceDiagnostics = local.maintenanceDiagnostics || null;
        payload.valuableCollectionProgress = local.valuableCollectionProgress || null;
        payload.dailyValuableState = local.dailyValuableState || null;
        payload.dailyValuableHistory = local.dailyValuableHistory || [];
        payload.forceMaintenanceProgress = local.forceMaintenanceProgress || null;
    }
    const maxBytes = (feature === 'valuables' ? 2 : 1) * 1024 * 1024;
    while (JSON.stringify(payload, null, 2).length > maxBytes && logs.length > 1) {
        logs = logs.slice(Math.max(1, Math.ceil(logs.length / 10)));
        payload[config.payloadKey] = logs; payload.truncated = true;
    }
    while (JSON.stringify(payload, null, 2).length > maxBytes && payload.maintenanceDiagnostics?.events?.length) {
        const old = payload.maintenanceDiagnostics, count = Math.max(1, Math.ceil(old.events.length / 10));
        payload.maintenanceDiagnostics = { ...old, events: old.events.slice(count), droppedEvents: (old.droppedEvents || 0) + count };
        payload.truncated = true;
    }
    if (JSON.stringify(payload, null, 2).length > maxBytes && payload.valuableCollectionProgress) {
        payload.valuableCollectionProgress = null; payload.truncated = true;
    }
    return sanitizeLogExport(payload);
}

export function bindFeatureLogCopy(button, feature) {
    if (!button || !Object.hasOwn(features, feature)) return;
    const config = features[feature], title = 'Copy ' + config.name + ' logs only';
    let resetTimer;
    const feedback = (icon, label) => {
        button.textContent = icon;
        button.title = label;
        button.setAttribute('aria-label', label);
    };
    button.addEventListener('click', async () => {
        if (button.dataset.busy === 'true') return;
        clearTimeout(resetTimer);
        button.dataset.busy = 'true'; button.disabled = true; feedback('⏳', 'Copying ' + config.name + ' logs…');
        try {
            const payload = await collectFeatureLogs(feature);
            await navigator.clipboard.writeText('```json\n' + JSON.stringify(payload, null, 2) + '\n```');
            feedback('✅', 'Copied ' + payload[config.payloadKey].length + ' ' + config.name + ' log entries');
        } catch {
            feedback('❌', 'Could not copy ' + config.name + ' logs. Try again.');
        } finally {
            button.dataset.busy = 'false'; button.disabled = false;
            resetTimer = setTimeout(() => feedback('📋', title), 2000);
        }
    });
}
