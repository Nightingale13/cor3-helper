import { waitForGameReply } from './expedition-mail.js';
import { requireCreditRoom } from '../shared/credit-cap.js';

let sequence = 0;
export async function checkSellerCredits(proceeds, signal) {
    const requestId = 'seller-credits:' + Date.now() + ':' + (++sequence);
    const reply = await waitForGameReply('COR3_WS_CREDITS', { type: 'COR3_REQUEST_CREDITS' }, signal, () => true,
        { requestId, requireRequestId: true });
    requireCreditRoom(reply.data?.balance, proceeds);
    return { balance: reply.data.balance, proceeds, at: Date.now() };
}
