// Stash materials from the drone construction guide. Credit payments and the
// forged-license server file are not stash items.
export const DRONE_CONSTRUCTION_ITEMS = Object.freeze([
    'FARLINE Universal Crimper',
    'Old Abibas beanie',
    'CCS "Kaloshi" Utility boots',
    'Soylent green bar',
    'Kosmonavt Energy Bar',
    'High-load auxiliary cable',
    'Nergalium-79-B slab',
    'Core tech NIC "Nano" package',
    'Water vial',
    'Artificial milk',
    'Californium-252 slab',
    'Holocene Holographic cable',
    'Scissors (CCS Field Surgeon Kit Mk2)',
    'Scalpel (CCS Field Surgeon Kit Mk2)',
    'NPO "Platforma" universal straps with backpack connector slot',
    'Circuit components',
    'CCS Painkiller inhaler',
    'CCS small oxygen inhaler tank',
    'METALIFE medical components',
    'Holocene Holographic processor',
    'CCS Hydrogel Burn kit',
    'SPI "Smartwrench" Powered adjustable wrench'
]);

export const DRONE_PROTECTION_KEYS = Object.freeze(['protectDroneConstructionItems', 'droneData']);

export function hasUnlockedDrone(saved = {}) {
    const id = saved.droneData?.drone?.id;
    return typeof id === 'string' && id.trim().length > 0;
}

export function droneConstructionProtectionActive(saved = {}) {
    return saved.protectDroneConstructionItems === true && !hasUnlockedDrone(saved);
}

export function droneConstructionRules(saved = {}) {
    return droneConstructionProtectionActive(saved)
        ? DRONE_CONSTRUCTION_ITEMS.map(name => ({ name, minimum: null, source: 'drone-construction' })) : [];
}
