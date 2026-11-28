import { inventoryName, matchingInventoryRules } from './inventory-protection.js';
import { normalizeItemTier, itemTierLabel } from './item-tier.js';

export const SELLER_MODES = {
    value: 'Sell items under a value',
    'value-keep': 'Sell under a value, keep a total quantity',
    item: 'Sell a specific item',
    'item-keep': 'Sell a specific item, keep a quantity',
    rarity: 'Sell a rarity',
    'rarity-lower': 'Sell a rarity and lower',
    all: 'Sell all items'
};
export const SELLER_RARITIES = ['COMMON', 'RARE', 'SUPER_RARE', 'EPIC', 'LEGENDARY'];

export function sellerQuantity(item) {
    if (item?.quantity === undefined) return 1;
    return Number.isSafeInteger(item.quantity) && item.quantity > 0 ? item.quantity : 0;
}

export function sellerRuleError(rule) {
    if (!rule || !Object.hasOwn(SELLER_MODES, rule.mode)) return 'Choose a selling option.';
    if (rule.enabled !== undefined && typeof rule.enabled !== 'boolean') return 'Choose whether the selling rule is enabled.';
    if (rule.mode.startsWith('value') && (!Number.isFinite(rule.value) || rule.value <= 0)) return 'Enter a value greater than zero.';
    if (rule.mode.startsWith('item') && (typeof rule.name !== 'string' || !inventoryName(rule))) return 'Choose or type an item name.';
    if (rule.mode.endsWith('-keep') && (!Number.isSafeInteger(rule.keep) || rule.keep < 0 || rule.keep > 9999999)) return 'Enter a whole quantity from 0 to 9,999,999.';
    if (rule.mode.startsWith('rarity') && ![...SELLER_RARITIES, ...(rule.mode === 'rarity' ? ['QUEST'] : [])].includes(normalizeItemTier(rule.rarity))) return 'Choose a rarity.';
    return '';
}

export function sellerSettings(value) {
    return { respectProtection: value?.respectProtection !== false,
        rules: Array.isArray(value?.rules) ? value.rules.map((rule, index) => rule && typeof rule === 'object'
            ? rule : { id: 'invalid:' + index, mode: '' }) : [] };
}

export function sellerConfigurationError(settings, protection = []) {
    const cfg = sellerSettings(settings);
    const invalid = cfg.rules.find(rule => rule.enabled !== false && sellerRuleError(rule));
    if (invalid) return 'Check selling rules: ' + sellerRuleError(invalid);
    if (cfg.respectProtection && (!Array.isArray(protection) || protection.some(rule => !rule || typeof rule !== 'object' ||
        (!Object.hasOwn(rule, 'itemId') && !inventoryName(rule))))) return 'Inventory Protection rules could not be read safely.';
    return '';
}

export function sellerInventoryError(items) {
    if (!Array.isArray(items)) return 'Inventory is missing its item list.';
    const ids = new Set();
    let total = 0;
    for (const item of items) {
        if (!item || typeof item.id !== 'string' || !item.id.trim() || ids.has(item.id) ||
            typeof item.name !== 'string' || !item.name.trim() || !sellerQuantity(item)) return 'Inventory has missing, duplicate, or invalid item details.';
        ids.add(item.id); total += sellerQuantity(item);
        if (!Number.isSafeInteger(total)) return 'Inventory quantities could not be read safely.';
    }
    return '';
}

function matches(item, rule) {
    if (rule.mode.startsWith('value')) return Number.isFinite(item.sellPrice) && item.sellPrice >= 0 && item.sellPrice < rule.value;
    if (rule.mode.startsWith('item')) return inventoryName(item) === inventoryName(rule);
    const tier = normalizeItemTier(item.tier);
    if (rule.mode === 'rarity') return tier === normalizeItemTier(rule.rarity);
    if (rule.mode === 'rarity-lower') {
        const rank = SELLER_RARITIES.indexOf(tier);
        return rank >= 0 && rank <= SELLER_RARITIES.indexOf(normalizeItemTier(rule.rarity));
    }
    return rule.mode === 'all';
}

export function sellerMatchingQuantity(items, rule) {
    if (!Array.isArray(items) || sellerRuleError(rule)) return 0;
    return items.filter(item => item && matches(item, rule)).reduce((sum, item) => sum + sellerQuantity(item), 0);
}

// Plan quantities across all stacks. Every keep rule remains a floor even when
// another selling rule also matches, so overlapping rules cannot bypass it.
export function planInventorySales(items = [], settings, protection = []) {
    const cfg = sellerSettings(settings);
    if (sellerConfigurationError(cfg, protection) || sellerInventoryError(items)) return [];
    const rules = cfg.rules.filter(rule => rule.enabled !== false && !sellerRuleError(rule));
    const floors = rules.filter(rule => rule.mode.endsWith('-keep')).map(rule => ({
        rule, remaining: sellerMatchingQuantity(items, rule)
    }));
    const totals = new Map();
    for (const item of items) totals.set(inventoryName(item), (totals.get(inventoryName(item)) || 0) + sellerQuantity(item));
    const sales = [];
    for (const item of [...items].filter(item => item.id && item.canSell === true && sellerQuantity(item) > 0 &&
        Number.isFinite(item.sellPrice) && item.sellPrice >= 0 && rules.some(rule => matches(item, rule)))
        .sort((a, b) => a.sellPrice - b.sellPrice || String(a.id).localeCompare(String(b.id)))) {
        const key = inventoryName(item);
        let count = sellerQuantity(item);
        for (const floor of floors) if (matches(item, floor.rule)) count = Math.min(count, Math.max(0, floor.remaining - floor.rule.keep));
        if (cfg.respectProtection) {
            const protectedRules = matchingInventoryRules(item, protection);
            if (protectedRules.some(rule => !Number.isSafeInteger(rule.minimum) || rule.minimum < 1)) continue;
            const minimum = Math.max(0, ...protectedRules.map(rule => rule.minimum));
            count = Math.min(count, Math.max(0, totals.get(key) - minimum));
        }
        if (!count) continue;
        sales.push({ item, quantity: count });
        totals.set(key, totals.get(key) - count);
        for (const floor of floors) if (matches(item, floor.rule)) floor.remaining -= count;
    }
    return sales;
}

export function sellerRuleLabel(rule) {
    let label = rule.mode.startsWith('value') ? 'Under ' + rule.value.toLocaleString() + ' CR per item'
        : rule.mode.startsWith('item') ? rule.name
        : rule.mode.startsWith('rarity') ? itemTierLabel(rule.rarity) + (rule.mode === 'rarity-lower' ? ' and lower' : ' only')
        : 'All sellable items';
    if (rule.mode.endsWith('-keep')) label += ' · keep ' + rule.keep.toLocaleString() + (rule.mode === 'value-keep' ? ' matching copies total' : ' copies');
    return label;
}
