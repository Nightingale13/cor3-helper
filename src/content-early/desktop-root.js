import { sendJoin } from './ws-send.js';
import { safeTimeout, safeClearTimeout } from '../shared/ws-utils.js';

let cached, pending;
export function captureDesktopRoot(payload) {
    // Current servers send root files/folders directly on room join. Older
    // clients used a get.options-shaped response. Folder contents are not root.
    const root = payload?.event?.action === 'get.options' ? payload.data : !payload?.event ? payload : null;
    if (!Array.isArray(root?.files) || !Array.isArray(root?.folders)) return false;
    cached = { files: root.files, folders: root.folders };
    const downloads = root.folders.find(folder => folder.name === 'Downloads');
    if (downloads?.id) window.__cor3DownloadFolderId = downloads.id;
    if (pending) {
        const current = pending; pending = null; safeClearTimeout(current.timer); current.resolve(cached);
    }
    return true;
}

export function getDesktopRoot() {
    if (cached) return Promise.resolve(cached);
    if (window.__cor3DownloadFolderId) return Promise.resolve({ files: [], folders: [{ id: window.__cor3DownloadFolderId, name: 'Downloads' }] });
    if (pending) return pending.promise;
    let resolve, reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    const current = { promise, resolve, reject };
    pending = current;
    function failed(error) {
        if (pending !== current) return;
        pending = null; safeClearTimeout(current.timer); reject(error instanceof Error ? error : new Error(error.message || 'Desktop is unavailable'));
    }
    current.timer = safeTimeout(() => failed(new Error('Timed out reading the desktop root listing')), 15000, true, 'desktop');
    // A duplicate desktop join requests another root snapshot. It never leaves
    // the room or closes the player's windows; concurrent callers share it.
    sendJoin('desktop', { desktopSnapshot: true, onReject: failed });
    return promise;
}
