import { waitForGameReply } from './expedition-mail.js';
import { protectedStashSales, effectiveInventoryRules } from '../shared/inventory-protection.js';
import { DRONE_PROTECTION_KEYS } from '../shared/drone-construction-protection.js';
import { checkSellerCredits } from './seller-credits.js';

export async function freeMailSpace(stash, slots, signal) {
    let freed = 0;
    while (freed < slots) {
        if (signal.aborted) throw new DOMException('Mail collection cancelled', 'AbortError');
        const [settings, saved] = await Promise.all([chrome.storage.sync.get(['autoSellCheapest', 'helperMode']),
            chrome.storage.local.get(['protectedInventoryRules', ...DRONE_PROTECTION_KEYS])]);
        if (settings.autoSellCheapest !== true || settings.helperMode) throw Object.assign(new Error('Stash is full. Clear inventory before claiming reward mail.'), { code: 'stash_full' });
        const sale = protectedStashSales(stash.items, effectiveInventoryRules(saved))[0];
        if (!sale) throw Object.assign(new Error('Stash is full. The remaining items are protected or cannot be sold. Free some space before claiming reward mail.'), { code: 'stash_full' });
        const { item, quantity } = sale;
        const creditSale = await checkSellerCredits(item.sellPrice * quantity, signal);
        // A protection may have been enabled while waiting for the balance reply.
        const latest = await chrome.storage.local.get(['protectedInventoryRules', ...DRONE_PROTECTION_KEYS]);
        if (!protectedStashSales(stash.items, effectiveInventoryRules(latest)).some(sale => sale.item.id === item.id)) continue;
        console.log('[COR3 Helper] Auto-sell for reward mail:', item.name);
        // Wait for confirmed removal before selling another item or retrying the claim.
        const reply = await waitForGameReply('COR3_WS_STASH', {
            type: 'COR3_SELL_ITEM', itemId: item.id, quantity, creditSale
        }, signal, reply => Array.isArray(reply.stash?.items) && !reply.stash.items.some(i => i.id === item.id));
        freed += Number.isFinite(stash.currentUsage) && Number.isFinite(reply.stash.currentUsage)
            ? Math.max(0, stash.currentUsage - reply.stash.currentUsage) : (item.width || 1) * (item.height || 1);
        stash = reply.stash;
    }
}

