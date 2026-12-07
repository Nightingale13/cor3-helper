import { sanitizeLog } from './log-privacy.js';

export async function cleanStoredLogs() {
    const keys = ['cor3_console_logs', 'cor3_errors', 'autoJobsDebugLogs', 'valuableDebugLogs'];
    const saved = await chrome.storage.local.get(keys), updates = {};
    for (const key of keys) if (Array.isArray(saved[key])) updates[key] = sanitizeLog(saved[key]);
    if (Object.keys(updates).length) await chrome.storage.local.set(updates);
}
