// Entry point for auto-valuable-seller.
// Thin listener that dispatches to search, seller, and maintenance modes.

import { log, running, setRunning, setMode, signalDone } from './state.js';
import { runValuableWorkflow } from './workflow.js';
import { forceMaintenanceBatch, runDailyValuable } from './maintenance-run.js';
import { setValuableDeadline } from './runtime.js';
import { BUILD_ID } from '../shared/build-info.js';

(function () {
    if (window.__cor3ValuableEngineLoaded) return;
    window.__cor3ValuableEngineLoaded = true;
    window.__cor3ValuableEngineBuild = BUILD_ID;
    let active = false;
    let activeKind = null;
    function start(collect, kind = collect ? 'seller' : 'search', options = {}) {
        if (active || running) { log('A valuable run is still active', 'warn'); return; }
        active = true; activeKind = kind; setRunning(true); setMode(kind);
        const task = kind === 'maintenance' ? forceMaintenanceBatch(options) : kind === 'daily' ? runDailyValuable() : runValuableWorkflow(collect, options);
        task.catch(error => {
            if (error.message !== 'Aborted') {
                log(error.message, 'error');
                window.postMessage({ type: 'COR3_VALUABLE_RUN_PROGRESS', progress: { mode: kind === 'maintenance' ? 'maintenance' : 'seller', stopped: true, message: error.message, at: Date.now() } }, '*');
            }
        }).finally(() => {
            setValuableDeadline(Infinity);
            active = false; activeKind = null;
            if (kind === 'maintenance') {
                setRunning(false); setMode(null);
                window.postMessage({ type: 'COR3_VALUABLE_FORCE_MAINT_DONE' }, '*');
            } else signalDone();
        });
    }

    window.addEventListener('message', function (event) {
        if (event.source !== window) return;
        if (event.data?.type === 'COR3_VALUABLE_ENGINE_QUERY') window.postMessage({ type: 'COR3_VALUABLE_ENGINE_READY', requestId: event.data.requestId, build: BUILD_ID }, '*');

        if (event.data && event.data.type === 'COR3_VALUABLE_START_SEARCH') {
            start(false);
        }

        if (event.data && event.data.type === 'COR3_VALUABLE_START_SELLER') {
            start(true, 'seller', { freshSearch: true });
        }
        if (event.data?.type === 'COR3_VALUABLE_START_DAILY') start(true, 'daily');
        if (event.data?.type === 'COR3_VALUABLE_STOP_DAILY' && activeKind === 'daily') setRunning(false);

        if (event.data && event.data.type === 'COR3_VALUABLE_STOP') {
            if (running) {
                log('Stopping...', 'warn');
                setRunning(false);
            }
        }

        if (event.data && event.data.type === 'COR3_VALUABLE_FORCE_MAINTENANCE_BATCH') {
            start(false, 'maintenance', { approvedServers: event.data.servers });
        }
        if (event.data?.type === 'COR3_MANUAL_STATE_CHANGE' && active && ['maintenance', 'daily'].includes(activeKind)) {
            log('Stopped after a manual game change. Recheck before continuing.', 'warn');
            window.postMessage({ type: 'COR3_VALUABLE_RUN_PROGRESS', progress: { mode: activeKind === 'maintenance' ? 'maintenance' : 'seller',
                stopped: true, message: 'Stopped after a manual game change. Recheck before continuing.', at: Date.now() } }, '*');
            setRunning(false);
        }
    });

    log('Auto Valuable Seller engine loaded', 'info');
})();
