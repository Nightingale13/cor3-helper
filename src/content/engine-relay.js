// Engine relay — 2nd window message listener for auto-job/valuable messages

import { isContextValid, _automationFinish } from './helpers.js';
import { setMarketRefreshInProgress, setAutoJobsActive } from './auto-update-markets.js';
import { setInitialFetchDone, setAutoSendInProgress, setAutoSendAwaitingMercenaries, setAutoSendAwaitingUsolMercs, setAutoSendDeferredWaiting, setAutoSendUsolSkipped, setAutoSendMercRetryCount, autoSendInProgress, checkAutoSendOnExpeditionData } from './auto-send.js';
import { injectDecryptSolver, injectIceWallSolver, injectSimpleDecryptSolver } from './solvers.js';
import { queueAutoJobLog, queueValuableLog } from './log-writers.js';
import { waitForMarketWrites } from './ws-relay.js';
import { saveProgress } from './progress.js';
import { maintenanceTiming } from '../shared/daily-valuable.js';

export function setupEngineRelay() {
    window.addEventListener('message', (event) => {
        if (event.source !== window) return;
        if (!isContextValid()) return;
        if (event.data?.type === 'COR3_VALUABLE_RUN_PROGRESS') {
            chrome.storage.local.set({ valuableRunProgress: event.data.progress });
        }
        if (event.data?.type === 'COR3_VALUABLE_CONTEXT') {
            const requestId = event.data.requestId;
            const includeHistory = event.data.includeCollectionHistory === true;
            Promise.all([waitForMarketWrites().then(() => chrome.storage.local.get(['marketData', 'darkMarketData', 'soyuzMarketData', 'usolMarketData',
                'autoJobsCompletedResults', 'valuableCollectionProgress', 'networkMapData', 'maintenanceDiagnostics', 'dailyValuableState', 'forceMaintenanceProgress', ...(includeHistory ? ['valuableServersData'] : [])])),
                chrome.storage.sync.get(['valuableJobProtection', 'helperMode', 'dailyValuable'])]).then(([local, sync]) => {
                    const { maintenanceDiagnostics, ...snapshot } = local;
                    const valuableMaintenanceFinished = {};
                    for (const cycle of maintenanceDiagnostics?.cycles || []) if (cycle.serverId && Number.isFinite(cycle.finishedAt))
                        valuableMaintenanceFinished[cycle.serverId] = Math.max(valuableMaintenanceFinished[cycle.serverId] || 0, cycle.finishedAt);
                    for (const event of maintenanceDiagnostics?.events || []) if (event.kind === 'maintenance_finished' && event.serverId && Number.isFinite(event.at))
                        valuableMaintenanceFinished[event.serverId] = Math.max(valuableMaintenanceFinished[event.serverId] || 0, event.at);
                    if (isContextValid()) window.postMessage({ type: 'COR3_VALUABLE_REPLY', requestId, data: { ...snapshot, ...sync, valuableMaintenanceFinished, maintenanceTiming: maintenanceTiming(maintenanceDiagnostics) } }, '*');
                });
        }
        if (event.data?.type === 'COR3_VALUABLE_PERSIST') {
            const requestId = event.data.requestId;
            chrome.storage.local.set({ valuableCollectionProgress: event.data.progress }).then(() => {
                if (isContextValid()) window.postMessage({ type: 'COR3_VALUABLE_REPLY', requestId, data: { saved: true } }, '*');
            });
        }
        if (event.data?.type === 'COR3_VALUABLE_MAINTENANCE_PERSIST') {
            const { requestId, progress, daily } = event.data;
            const values = { forceMaintenanceProgress: progress };
            (async () => {
                if (daily) {
                    values.dailyValuableState = daily;
                    const saved = await chrome.storage.local.get('dailyValuableHistory');
                    values.dailyValuableHistory = [...(saved.dailyValuableHistory || []).filter(entry => entry.day !== daily.day), daily].slice(-14);
                }
                await chrome.storage.local.set(values);
                if (isContextValid()) window.postMessage({ type: 'COR3_VALUABLE_REPLY', requestId, data: { saved: true } }, '*');
            })().catch(error => window.postMessage({ type: 'COR3_VALUABLE_REPLY', requestId, error: { message: error.message } }, '*'));
        }
        if (event.data?.type === 'COR3_VALUABLE_JOBS_PERSIST') {
            const { requestId, markets } = event.data;
            const keys = ['marketData', 'darkMarketData', 'soyuzMarketData', 'usolMarketData'];
            (async () => {
                await waitForMarketWrites();
                const old = await chrome.storage.local.get(keys), next = {};
                for (const key of keys) {
                    if (!Array.isArray(markets?.[key]?.jobs) || !Array.isArray(markets[key].recentJobs) || !Number.isFinite(Date.parse(markets[key].nextJobsResetAt))) throw new Error('Incomplete market job snapshot.');
                    next[key] = { ...old[key], ...markets[key] };
                }
                await chrome.storage.local.set(next);
                window.postMessage({ type: 'COR3_VALUABLE_REPLY', requestId, data: { saved: true } }, '*');
            })().catch(error => window.postMessage({ type: 'COR3_VALUABLE_REPLY', requestId, error: { message: error.message } }, '*'));
        }
        if (event.data?.type === 'COR3_AUTOMATION_PROGRESS' && ['jobs', 'valuables'].includes(event.data.feature)) {
            const progress = event.data.progress;
            if (progress?.message) saveProgress(event.data.feature, progress.message, { name: progress.jobName, serverName: progress.serverName }, progress.nextAt, progress.at);
        }

        if (event.data && event.data.type === 'COR3_AUTOJOB_ENABLE_DECRYPT_SOLVER') {
            chrome.storage.sync.get('autoDecryptEnabled', (result) => {
                if (!result.autoDecryptEnabled) {
                    chrome.storage.sync.set({ autoDecryptEnabled: true });
                    console.log('[COR3 Helper] Auto Job: Enabling decrypt solver for minigame');
                }
                injectDecryptSolver();
            });
        }
        if (event.data && event.data.type === 'COR3_ICE_WALL_STATUS') {
            chrome.storage.local.set({
                iceWallSolverStatus: {
                    message: event.data.message,
                    level: event.data.level || 'info',
                    timestamp: Date.now()
                }
            });
        }
        if (event.data && event.data.type === 'COR3_SIMPLE_DECRYPT_STATUS') {
            chrome.storage.local.set({
                simpleDecryptSolverStatus: {
                    message: event.data.message,
                    level: event.data.level || 'info',
                    timestamp: Date.now()
                }
            });
        }
        if (event.data && event.data.type === 'COR3_AUTOJOB_ENABLE_SIMPLE_DECRYPT_SOLVER') {
            chrome.storage.sync.get('autoSimpleDecryptEnabled', (result) => {
                if (!result.autoSimpleDecryptEnabled) {
                    chrome.storage.sync.set({ autoSimpleDecryptEnabled: true });
                    console.log('[COR3 Helper] Auto Job: Enabling Simple Decrypt solver for minigame');
                }
                injectSimpleDecryptSolver();
            });
        }
        if (event.data && event.data.type === 'COR3_AUTOJOB_ENABLE_ICE_WALL_SOLVER') {
            chrome.storage.sync.get('autoIceWallEnabled', (result) => {
                if (!result.autoIceWallEnabled) {
                    chrome.storage.sync.set({ autoIceWallEnabled: true });
                    console.log('[COR3 Helper] Auto Job: Enabling ICE Wall solver for minigame');
                }
                injectIceWallSolver();
            });
        }
        if (event.data && event.data.type === 'COR3_AUTOJOB_LOG') {
            queueAutoJobLog(event.data.msg, event.data.level);
        }
        if (event.data && event.data.type === 'COR3_WS_NETWORK_MAP') {
            chrome.storage.local.set({ serverMaintenanceMap: event.data.servers });
        }
        if (event.data?.type === 'COR3_WS_MAP_DATA' && Array.isArray(event.data.servers)) {
            chrome.storage.local.set({ networkMapData: { servers: event.data.servers, connections: event.data.connections || [] } });
        }
        if (event.data && event.data.type === 'COR3_DEV_TC_REACH_PROGRESS') {
            chrome.storage.local.set({ _devTcReachProgress: { log: event.data.log || [] } });
        }
        if (event.data && event.data.type === 'COR3_DEV_TC_REACH_RESULT') {
            chrome.storage.local.set({ _devTcReachResult: { reachable: event.data.reachable, reason: event.data.reason || null, log: event.data.log || [] } });
        }
        // Secret Finder: relay log updates and auto-disable toggle on completion
        if (event.data && event.data.type === 'COR3_IP_SEARCH_LOG') {
            if (isContextValid()) {
                try { chrome.storage.local.set({ secretFinderLog: event.data.html }); } catch (e) {}
            }
        }
        if (event.data && event.data.type === 'COR3_IP_SEARCH_DONE') {
            if (isContextValid()) {
                try {
                    chrome.storage.local.set({ secretFinderLog: event.data.html });
                    chrome.storage.sync.set({ secretFinderEnabled: false });
                } catch (e) {}
            }
        }
        if (event.data && event.data.type === 'COR3_AUTOJOB_TRACKER_UPDATE') {
            chrome.storage.local.set({ autoJobsTracker: event.data.tracker });
        }
        if (event.data && event.data.type === 'COR3_AUTOJOB_DONE') {
            setAutoJobsActive(false);
            chrome.storage.local.set({ autoJobsRunning: false });
            _automationFinish('auto-jobs');
        }
        if (event.data && event.data.type === 'COR3_AUTOJOB_ICE_WALL_RELOAD') {
            var lockedJob = event.data.lockedJob;
            console.log('[COR3 Helper] ICE Wall stuck — saving locked job and reloading page');
            chrome.storage.local.get('autoJobsLockedJobs', (prev) => {
                var lockedList = prev.autoJobsLockedJobs || [];
                if (lockedJob && lockedJob.jobId) {
                    lockedList = lockedList.filter(j => j.jobId !== lockedJob.jobId);
                    lockedList.push(lockedJob);
                }
                chrome.storage.local.set({ autoJobsLockedJobs: lockedList }, () => {
                    window.location.reload();
                });
            });
        }
        if (event.data && event.data.type === 'COR3_ALL_MARKETS_REFRESHED') {
            setMarketRefreshInProgress(false);
            waitForMarketWrites().then(() => chrome.storage.local.set({ _allMarketsRefreshed: Date.now(),
                marketRefreshResult: { requestId: event.data.requestId, success: event.data.success !== false, completedAt: Date.now(),
                    markets: event.data.markets || [] } }));
        }
        if (event.data && ['COR3_TOKEN_EXPIRED', 'COR3_CONNECTION_LOST'].includes(event.data.type)) {
            setMarketRefreshInProgress(false);
            import('./auto-update-markets.js').then(m => m.setSeqRefreshRunning(false));
            setInitialFetchDone(false);
            chrome.storage.local.remove('initialFetchDoneAt');
            if (autoSendInProgress) {
                console.log('[COR3 Helper] Token expired — aborting in-progress auto-send');
                setAutoSendInProgress(false);
                setAutoSendAwaitingMercenaries(false);
                setAutoSendAwaitingUsolMercs(false);
                setAutoSendDeferredWaiting(false);
                setAutoSendUsolSkipped(false);
                setAutoSendMercRetryCount(0);
                _automationFinish('auto-send');
            }
            console.log('[COR3 Helper] Token expired — cleared market refresh flags, gating automations until initial fetch done');
        }
        if (event.data && event.data.type === 'COR3_INITIAL_FETCH_DONE') {
            setInitialFetchDone(true);
            chrome.storage.local.set({ initialFetchDoneAt: Date.now() });
            console.log('[COR3 Helper] Initial fetch done — automations unblocked');
            chrome.storage.local.get('expeditionsData', (result) => {
                if (result.expeditionsData) {
                    checkAutoSendOnExpeditionData(result.expeditionsData);
                }
            });
        }
        if (event.data && event.data.type === 'COR3_AUTOJOB_SAVE_COMPLETED') {
            chrome.storage.local.get('autoJobsCompletedResults', (result) => {
                const existing = result.autoJobsCompletedResults || [];
                const incoming = event.data.jobs || [];
                const merged = [...existing];
                for (const job of incoming) {
                    const idx = merged.findIndex(j => j.jobId === job.jobId);
                    if (idx >= 0) merged[idx] = job;
                    else merged.push(job);
                }
                chrome.storage.local.set({ autoJobsCompletedResults: merged });
            });
        }
        // --- Auto Valuable Seller: relay log/data/done messages to storage ---
        if (event.data && event.data.type === 'COR3_VALUABLE_LOG') {
            queueValuableLog(event.data.msg, event.data.level);
        }
        if (event.data && event.data.type === 'COR3_VALUABLE_SERVERS_UPDATE') {
            chrome.storage.local.set({ valuableServersData: event.data.data });
        }
        if (event.data && event.data.type === 'COR3_VALUABLE_DOWNLOADS_UPDATE') {
            chrome.storage.local.set({ valuableDownloadsData: event.data.data });
        }
        if (event.data && event.data.type === 'COR3_VALUABLE_MAINTENANCE_UPDATE') {
            chrome.storage.local.set({ valuableMaintenanceData: event.data.data });
        }
        if (event.data && event.data.type === 'COR3_VALUABLE_FORCE_MAINT_BATCH_PROGRESS') {
            chrome.storage.local.get('forceMaintenanceInProgress', function(res) {
                var fm = res.forceMaintenanceInProgress;
                if (fm && fm.batch) {
                    fm.currentServerId = event.data.currentServerId;
                    fm.serverIds = event.data.serverIds;
                    chrome.storage.local.set({ forceMaintenanceInProgress: fm });
                }
            });
        }
        if (event.data && event.data.type === 'COR3_VALUABLE_FORCE_MAINT_SERVER_DONE') {
            chrome.storage.local.set({ valuableForceMaintenanceServerDone: { serverId: event.data.serverId, serverName: event.data.serverName, ts: Date.now() } });
            // Server timings must come from the live map, never a guessed end time.
        }
        if (event.data && event.data.type === 'COR3_VALUABLE_FORCE_MAINT_DONE') {
            var fmDoneData = { done: true };
            if (event.data.error) {
                fmDoneData.error = event.data.error;
                fmDoneData.blockerName = event.data.blockerName || null;
                fmDoneData.remainingMs = event.data.remainingMs || null;
                fmDoneData.targetServer = event.data.targetServer || null;
            }
            chrome.storage.local.set({ valuableForceMaintenanceDone: fmDoneData });
            chrome.storage.local.set({ forceMaintenanceRunning: false });
            chrome.storage.local.remove('forceMaintenanceInProgress');
            _automationFinish('force-maintenance');
        }
        if (event.data && event.data.type === 'COR3_VALUABLE_DONE') {
            (async () => {
                const saved = await chrome.storage.local.get(['valuableDailyRunning', 'dailyValuableState', 'valuableRunProgress']);
                const values = { valuableSearchRunning: false, valuableSellerRunning: false, valuableDailyRunning: false };
                if (saved.valuableDailyRunning && ['queued', 'collecting', 'maintenance'].includes(saved.dailyValuableState?.phase))
                    values.dailyValuableState = { ...saved.dailyValuableState, phase: 'waiting', updatedAt: Date.now(),
                        message: saved.valuableRunProgress?.message || 'Run interrupted. Will recheck before continuing.' };
                await chrome.storage.local.set(values);
            })().catch(() => {}).finally(() => _automationFinish('auto-valuable'));
        }
    });
}
