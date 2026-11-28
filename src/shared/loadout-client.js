import { orderHardwareChanges } from './loadout-resolver.js';

export function validLoadoutSnapshot(data) {
    return !!data && Array.isArray(data.ownedSoftware) && Array.isArray(data.equippedSoftware) &&
        !!data.equippedHardware && typeof data.equippedHardware === 'object' && !Array.isArray(data.equippedHardware);
}

function responseError(response, operation) {
    if (response.error) throw Object.assign(new Error('Loadout ' + operation + ' failed: ' +
        (response.error.message || 'Request rejected')), { code: response.error.code });
}

export async function requestLoadout(send, wait, timeoutMs = 10000) {
    // Register first: a synchronous bridge or a fast reply must not outrun us.
    const response = wait('COR3_AUTOJOB_LOADOUT', timeoutMs, message => message.action === 'get.options');
    send('loadout.get', {});
    const snapshot = await response;
    responseError(snapshot, 'fetch');
    if (!validLoadoutSnapshot(snapshot.data)) throw Object.assign(new Error('Loadout response was incomplete'), { code: 'game_reply_timeout' });
    return snapshot.data;
}

export async function applyLoadoutChanges(loadout, targetHardware, targetSoftwareIds, { send, wait, delay, log }) {
    const hardware = orderHardwareChanges(loadout.equippedHardware || {}, targetHardware);
    const current = loadout.equippedSoftware || [];
    const retained = hardware.length ? [] : current.filter(module => targetSoftwareIds.includes(module.id));
    const software = [...(loadout.ownedSoftware || []), ...current];
    const steps = [
        ...current.filter(module => !retained.some(kept => kept.id === module.id)).map(module => ({ action: 'unequip.software', module })),
        ...hardware.map(change => ({ action: 'equip.hardware', slot: change.slot, module: change.module })),
        ...targetSoftwareIds.filter(id => !retained.some(module => module.id === id)).map(id => ({ action: 'equip.software',
            module: software.find(module => module.id === id) || { id, name: 'Unknown software' } }))
    ];
    let latest = loadout;
    for (const step of steps) {
        // The caller's abort-aware delay checks Stop before dispatch as well.
        await delay(0);
        const name = step.module.name || 'Unknown software';
        log('Loadout: ' + (step.action === 'equip.hardware' ? 'equipping ' + step.slot.toUpperCase() + ': '
            : step.action === 'equip.software' ? 'equipping software: ' : 'unequipping software: ') + name);
        const response = wait('COR3_AUTOJOB_LOADOUT', 8000, message => {
            if (message.action !== step.action) return false;
            if (message.error) return true;
            if (!validLoadoutSnapshot(message.data)) return false;
            if (step.slot) return message.data.equippedHardware[step.slot]?.id === step.module.id;
            const installed = message.data.equippedSoftware.some(module => module.id === step.module.id);
            return step.action === 'equip.software' ? installed : !installed;
        });
        send('loadout.' + step.action, { moduleConfigId: step.module.id });
        const result = await response;
        responseError(result, 'change');
        latest = result.data;
        await delay(500);
    }
    const installed = latest.equippedSoftware || [];
    if (!Object.entries(targetHardware).every(([slot, module]) => !module || latest.equippedHardware?.[slot]?.id === module.id) ||
        installed.length !== targetSoftwareIds.length || !targetSoftwareIds.every(id => installed.some(module => module.id === id))) {
        throw Object.assign(new Error('Loadout changed before the target configuration was confirmed'), { code: 'game_reply_timeout' });
    }
    return latest;
}
