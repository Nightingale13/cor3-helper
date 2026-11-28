import { creditSaleError } from '../shared/credit-cap.js';

let latest;
export function observeCreditBalance(name, payload) {
    if (name !== 'profile' || payload?.error) return;
    const action = payload?.event?.action;
    const balance = action === 'get.credits' ? payload.data?.balance : action === 'receive.credits' ? payload.data?.newBalance : null;
    if (Number.isFinite(balance) && balance >= 0) latest = { balance, at: Date.now() };
}
// Recheck at actual dispatch, including after a manual-action pause or queue.
// A stale check must not authorize a delayed sale.
export function queuedSaleCreditError(proof) {
    if (!proof || !Number.isFinite(proof.at) || proof.at > Date.now() || Date.now() - proof.at > 5000)
        return { code: 'credit_balance_changed', message: 'Credit check expired before the sale could be sent.' };
    const error = creditSaleError(proof.balance, proof.proceeds);
    if (error) return error;
    const balance = latest && latest.at >= proof.at ? Math.max(proof.balance, latest.balance) : proof.balance;
    return creditSaleError(balance, proof.proceeds);
}
