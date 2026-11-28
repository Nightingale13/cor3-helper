// Build activity only from successful sell.items results, never market quotes.
export function valuableSaleActivity(data, requestedItems = []) {
    if (!Array.isArray(data?.items)) return null;
    const idOf = item => item?.itemId || item?.fileId || item?.id;
    const knownMoney = value => Number.isFinite(value) && value >= 0;
    const all = data.items.map(item => {
        const id = idOf(item);
        const requested = requestedItems?.find(candidate => idOf(candidate) === id);
        const type = String(item?.itemType || requested?.itemType || '').toLowerCase();
        const rejected = !!item?.error || item?.success === false ||
            ['failed', 'error', 'rejected', 'unsold', 'pending', 'queued', 'processing'].includes(String(item?.status || '').toLowerCase());
        return { id: id ? 'valuable-item:' + JSON.stringify([type, id]) : null,
            rejected, valuable: ['file', 'log'].includes(type), earnings: knownMoney(item?.price) ? item.price : null };
    }).filter(item => !item.rejected);
    const items = [...new Map(all.filter(item => item.id && item.valuable).map(item => [item.id, { id: item.id, earnings: item.earnings }])).values()];
    if (!items.length) return null;
    return { kind: 'valuableSale', id: 'valuable-sale:' + JSON.stringify(items.map(item => item.id).sort()), items,
        earnings: all.length === items.length && all.every(item => item.valuable) && knownMoney(data.totalPrice) ? data.totalPrice : null };
}
