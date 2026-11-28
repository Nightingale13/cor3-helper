// Entry point for auto-valuable-seller.
// Thin listener that dispatches to search, seller, and maintenance modes.

import { log, running, setRunning, setMode, signalDone } from './state.js';
import { runValuableWorkflow } from './workflow.js';
import { forceMaintenanceBatch } from './maintenance.js';

(function () {
    if (window.__cor3ValuableEngineLoaded) return;
    window.__cor3ValuableEngineLoaded = true;
    let active = false;
    function start(collect) {
        if (active || running) { log('A valuable run is still active', 'warn'); return; }
        active = true; setRunning(true); setMode(collect ? 'seller' : 'search');
        runValuableWorkflow(collect).catch(error => {
            if (error.message !== 'Aborted') log(error.message, 'error');
        }).finally(() => { active = false; signalDone(); });
    }

    window.addEventListener('message', function (event) {
        if (event.source !== window) return;

        if (event.data && event.data.type === 'COR3_VALUABLE_START_SEARCH') {
            start(false);
        }

        if (event.data && event.data.type === 'COR3_VALUABLE_START_SELLER') {
            start(true);
        }

        if (event.data && event.data.type === 'COR3_VALUABLE_STOP') {
            if (running) {
                log('Stopping...', 'warn');
                setRunning(false);
            }
        }

        if (event.data && event.data.type === 'COR3_VALUABLE_FORCE_MAINTENANCE_BATCH') {
            if (active || running) return;
            var fmServers = event.data.servers;
            if (fmServers && fmServers.length > 0) {
                forceMaintenanceBatch(fmServers);
            }
        }
    });

    log('Auto Valuable Seller engine loaded', 'info');
})();
