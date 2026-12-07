import { getCor3Tab } from './utils.js';
import { confirmValuableAction } from './valuable-confirmation.js';

const force = document.getElementById('forceMaintenanceBtn'), forceStatus = document.getElementById('forceMaintenanceStatus');
let local = {}, pending = false, notice = '';
function render() {
    const busy = local.valuableSearchRunning || local.valuableSellerRunning || local.forceMaintenanceRunning || local.automationQueueStatus?.active;
    force.textContent = local.forceMaintenanceRunning ? 'Stop maintenance' : pending ? 'Checking servers…' : 'Force maintenance';
    force.className = 'valuable-btn ' + (local.forceMaintenanceRunning ? 'stop' : 'start');
    force.disabled = pending || (!!busy && !local.forceMaintenanceRunning);
    const result = !pending && !local.forceMaintenanceRunning ? local.forceMaintenanceProgress : null;
    forceStatus.textContent = notice || (result?.status === 'partial' ? 'Maintenance partial: ' + (result.completed || 0) + ' of ' + result.total + ' servers confirmed. See progress details.' :
        result?.status === 'complete' && Number.isFinite(result.total) ? 'Maintenance complete: ' + result.completed + ' server(s) confirmed.' : '');
}
force.addEventListener('click', async () => {
    if (pending) return;
    pending = true; notice = ''; render();
    try {
        const tab = await getCor3Tab();
        if (!tab) throw new Error('Open the game first.');
        if (local.forceMaintenanceRunning) {
            const result = await chrome.tabs.sendMessage(tab.id, { action: 'stopValuable' });
            if (!result?.success) throw new Error(result?.error || 'Could not stop maintenance.');
            return;
        }
        const preview = await chrome.tabs.sendMessage(tab.id, { action: 'getMaintenancePreview' });
        if (!preview?.success) throw new Error(preview?.error || 'Could not refresh server maintenance.');
        if (!preview.servers?.length) { notice = 'No available, unprotected servers to put into maintenance.'; return; }
        if (!await confirmValuableAction({ title: 'Force maintenance?',
            message: 'Put ' + preview.servers.length + ' available server' + (preview.servers.length === 1 ? '' : 's') + ' into maintenance?',
            warning: 'They will be unavailable until maintenance finishes.', confirmLabel: 'Force maintenance' })) return;
        const result = await chrome.tabs.sendMessage(tab.id, { action: 'forceMaintenanceBatch', servers: preview.servers });
        if (!result?.success) throw new Error(result?.error || 'Could not start maintenance.');
    } catch (error) { notice = error.message; }
    finally { pending = false; render(); force.focus(); }
});
chrome.storage.local.get(['valuableSearchRunning', 'valuableSellerRunning', 'valuableDailyRunning', 'forceMaintenanceRunning', 'forceMaintenanceProgress', 'automationQueueStatus']).then(saved => {
    local = { ...saved, ...local }; render();
});
chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local') for (const [key, change] of Object.entries(changes)) {
        local[key] = change.newValue;
    }
    render();
});
