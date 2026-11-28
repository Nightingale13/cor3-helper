// The game accepts sales even when their proceeds would be lost at this limit.
export const CREDIT_CAP = 350000;
export function creditSaleError(balance, proceeds) {
    if (!Number.isFinite(balance) || balance < 0 || !Number.isFinite(proceeds) || proceeds < 0)
        return { code: 'credit_balance_unavailable', message: 'Stopped selling: the credit balance or sale price could not be confirmed.' };
    if (balance >= CREDIT_CAP || proceeds > CREDIT_CAP - balance)
        return { code: 'credit_cap_reached', message: 'Stopped selling: not enough room below the 350,000 CR limit. Spend some credits before running the seller again.' };
    return null;
}
export function requireCreditRoom(balance, proceeds) {
    const error = creditSaleError(balance, proceeds);
    if (error) throw Object.assign(new Error(error.message), error, { notSent: true });
}
export const isCreditSaleError = error => ['credit_cap_reached', 'credit_balance_unavailable', 'credit_balance_changed'].includes(error?.code);
