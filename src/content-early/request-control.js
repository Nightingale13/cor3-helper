// Local request IDs cancel only unsent work. They are not server correlation IDs.
const controls = new Map();
function controlFor(id) {
    for (const [key, control] of controls) {
        // A suspended tab may deliver cancellation much later. Keep dispatch
        // history for active seller requests so a sent sale cannot look unsent.
        if (control.expiresAt < Date.now() && (!key.startsWith('inventory-seller:') || control.cancelled)) controls.delete(key);
    }
    if (!controls.has(id)) controls.set(id, { cancelled: false, expiresAt: Date.now() + 120000 });
    return controls.get(id);
}
export function requestOptions(requestId) {
    if (typeof requestId !== 'string' || !requestId) return {};
    const control = controlFor(requestId);
    return { requestId, cancelled: () => control.cancelled, onSent: () => { control.sent = true; },
        onReject: error => window.postMessage({ type: 'COR3_REQUEST_ERROR', requestId, error: { ...error, notSent: true } }, '*') };
}
export function cancelRequest(requestId) {
    if (typeof requestId !== 'string' || !requestId) return;
    const control = controlFor(requestId);
    control.cancelled = true;
    if (requestId.startsWith('inventory-seller:')) window.postMessage({
        type: 'COR3_INVENTORY_SELLER_CANCELLED', requestId, sent: control.sent === true
    }, '*');
}
