const dialog = document.getElementById('valuableConfirmDialog');
let resolveConfirmation;

dialog.addEventListener('close', () => {
    const resolve = resolveConfirmation;
    resolveConfirmation = null;
    resolve?.(dialog.returnValue === 'confirm');
});
document.getElementById('valuableConfirmCancel').addEventListener('click', () => dialog.close('cancel'));
document.getElementById('valuableConfirmStart').addEventListener('click', () => dialog.close('confirm'));
dialog.addEventListener('cancel', event => { event.preventDefault(); dialog.close('cancel'); });

export function confirmValuableAction({ title, message, warning, confirmLabel, lastRunAt }) {
    if (resolveConfirmation) return Promise.resolve(false);
    document.getElementById('valuableConfirmTitle').textContent = title;
    document.getElementById('valuableConfirmSummary').textContent = message;
    document.getElementById('valuableConfirmWarning').textContent = warning;
    document.getElementById('valuableConfirmStart').textContent = confirmLabel;
    const last = document.getElementById('valuableConfirmLastRun');
    last.hidden = !Number.isFinite(lastRunAt);
    last.textContent = last.hidden ? '' : 'Last collection: ' + new Date(lastRunAt).toLocaleString();
    dialog.returnValue = 'cancel';
    return new Promise((resolve, reject) => {
        resolveConfirmation = resolve;
        try { dialog.showModal(); }
        catch (error) { resolveConfirmation = null; reject(error); }
    });
}
