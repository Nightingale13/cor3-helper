import { normSpecs, findBestSoftwareLoadout, hardwareMatches, calculateAnalysis } from './loadout-resolver.js';

// Supported roles stay visible before their software is owned. New software
// specs can extend these; a server appearing on the map does not imply support.
const serverRoles = {
    HACK: ['CEDRT public', 'CEDRT private', 'D4RK T4', 'D4RK/B1N', 'SOYUZ public', 'USOL public', 'USOL private', 'EMERMODE'],
    SEARCH: ['CEDRT public', 'CEDRT private', 'D4RK T4', 'D4RK 2IV', 'D4RK/B1N', 'SOYUZ public', 'USOL public', 'EMERMODE']
};
export const SERVER_PRESET_TYPES = [...new Set(Object.values(serverRoles).flat())];
export const DECRYPT_PRESET_TYPES = ['.eb52x', '.ab52p', '.eb54x', '.12vvsh', '.xvct', '.jjqv'];
const abilities = { HACK: 'Hack', SEARCH: 'Search', DECRYPT: 'Decrypt' };
export const presetKey = (ability, target) => JSON.stringify([ability, target]);

export function compareServerTypes(a, b) {
    const families = ['CEDRT', 'D4RK', 'SOYUZ', 'USOL'];
    const family = name => {
        if (name === 'Home') return families.length + 1;
        const index = families.findIndex(prefix => name === prefix || name.startsWith(prefix + ' ') || name.startsWith(prefix + '/'));
        return index < 0 ? families.length : index;
    };
    const access = name => /\bpublic$/i.test(name) ? 0 : /\bprivate$/i.test(name) ? 1 : 2;
    return family(a) - family(b) || access(a) - access(b) || a.localeCompare(b, undefined, { numeric: true });
}

function modules(items) {
    return [...new Map(items.filter(item => item?.id).map(item => [item.id, item])).values()];
}
function ownedLoadout(data) {
    return { ...data,
        ownedHardware: modules([...(data.ownedHardware || []), ...Object.values(data.equippedHardware || {})]).filter(item => item.specs),
        ownedSoftware: modules([...(data.ownedSoftware || []), ...(data.equippedSoftware || [])]) };
}
export function presetInventoryKey(data) {
    if (!data) return '';
    const owned = ownedLoadout(data);
    return JSON.stringify([owned.ownedHardware, owned.ownedSoftware].map(items => items.map(item => ({
        id: item.id, name: item.name, category: item.category, specs: item.specs, consuming: item.consuming
    })).sort((a, b) => a.id.localeCompare(b.id))));
}
export function presetEquipped(preset, data) {
    if (preset.members) return !!preset.available && preset.members.every(member => presetEquipped(member, data));
    const installed = data?.equippedSoftware || [];
    if (!preset.available || installed.length !== 1 || !['cpu', 'gpu', 'ram', 'psu'].every(slot => data?.equippedHardware?.[slot]?.id)) return false;
    const current = ownedLoadout(data), analysis = calculateAnalysis(current, [installed[0].id]);
    const field = preset.ability === 'DECRYPT' ? 'fileTypes' : 'serverTypes';
    return analysis.canBoot && !!analysis.swAnalysis[installed[0].id]?.abilities.some(ability =>
        ability.type === preset.ability && ability[field]?.includes(preset.target) && ability.computedPower >= preset.power);
}
export function presetBlockReason(local) {
    const queue = local.automationQueueStatus || {}, types = [queue.active, ...(queue.queued || [])];
    if (local.autoJobsRunning || types.includes('auto-jobs')) return 'Presets disabled while Auto Jobs is running or queued.';
    if (local.valuableSearchRunning || local.valuableSellerRunning || types.includes('auto-valuable')) return 'Presets disabled while the Valuable Seller is running or queued.';
    if (types.includes('force-maintenance')) return 'Presets disabled while maintenance actions are running.';
    if (types.includes('loadout-preset')) return queue.active === 'loadout-preset' ? 'Applying preset…' : 'Waiting for the current action to finish…';
    return '';
}
function candidates(loadout, ability, target) {
    const field = ability === 'DECRYPT' ? 'fileTypes' : 'serverTypes';
    return loadout.ownedSoftware.flatMap(sw => normSpecs(sw).flatMap((spec, specIndex) =>
        spec?.type === ability && Array.isArray(spec[field]) && spec[field].includes(target) &&
        Array.isArray(spec.power) && spec.power.length === 2 && spec.power.every(Number.isFinite)
            ? [{ sw, spec, specIndex }] : []));
}
function plan(loadout, ability, target, cache) {
    const base = { key: presetKey(ability, target), ability, target, label: abilities[ability] + ' ' + target };
    if (!loadout) return { ...base, reason: 'Refresh Loadout to check your equipment' };
    const options = candidates(loadout, ability, target);
    if (!options.length) return { ...base, reason: 'No compatible ' + ability + ' software owned' };
    let best;
    for (const candidate of options) {
        const key = JSON.stringify([candidate.sw.id, candidate.specIndex, ability]);
        if (!cache.has(key)) cache.set(key, findBestSoftwareLoadout(loadout, [candidate], ability));
        const result = cache.get(key);
        if (result && ['cpu', 'gpu', 'ram', 'psu'].every(slot => result.hardware[slot]?.id) &&
            (!best || result.power > best.power || (result.power === best.power && result.isEquipped && !best.isEquipped))) best = result;
    }
    if (!best) return { ...base, reason: 'Owned hardware cannot run compatible software' };
    const equipped = loadout.equippedSoftware || [];
    return { ...base, ...best, available: true, equipped: equipped.length === 1 && equipped[0].id === best.sw.id &&
        hardwareMatches(loadout.equippedHardware || {}, best.hardware) };
}

export function resolveLoadoutPreset(data, ability, target) {
    if (!Object.hasOwn(abilities, ability) || typeof target !== 'string' || !target.trim() || target.length > 100)
        throw new Error('Invalid loadout preset');
    return plan(data ? ownedLoadout(data) : null, ability, target, new Map());
}

export function loadoutPresets(data, mapData, catalog = []) {
    const targets = { HACK: new Set(serverRoles.HACK), SEARCH: new Set(serverRoles.SEARCH), DECRYPT: new Set(DECRYPT_PRESET_TYPES) };
    const loadout = data ? ownedLoadout(data) : null;
    for (const sw of [...(loadout?.ownedSoftware || []), ...catalog]) for (const spec of normSpecs(sw)) {
        if (!Object.hasOwn(targets, spec?.type)) continue;
        const types = spec.type === 'DECRYPT' ? spec.fileTypes : spec.serverTypes;
        if (!Array.isArray(types)) continue;
        for (const type of types) if (typeof type === 'string' && type.trim() && type.length <= 100) targets[spec.type].add(type);
    }
    const cache = new Map(), result = [];
    for (const ability of ['HACK', 'SEARCH', 'DECRYPT']) {
        for (const target of [...targets[ability]].sort(ability === 'DECRYPT'
            ? (a, b) => a.localeCompare(b, undefined, { numeric: true }) : compareServerTypes))
            result.push(plan(loadout, ability, target, cache));
    }
    return result;
}

const equipmentKey = preset => JSON.stringify([preset.sw.id, ...['cpu', 'gpu', 'ram', 'psu'].map(slot => preset.hardware[slot].id)]);
const serverFamily = target => target.match(/^(CEDRT|D4RK|SOYUZ|USOL)(?:\b|\/)/)?.[1] || target;
function targetLabel(members) {
    const targets = [...new Set(members.map(member => member.target))].sort(compareServerTypes);
    return targets.filter(target => !target.endsWith(' private') || !targets.includes(target.replace(/ private$/, ' public')))
        .map(target => target.endsWith(' public') && targets.includes(target.replace(/ public$/, ' private'))
            ? target.replace(/ public$/, ' public/private') : target).join(' / ');
}
export function presetSummary(preset) {
    return [...new Set((preset.members || [preset]).map(member => abilities[member.ability] + (member.available ? ' ' + member.power : '')))].join(' · ');
}
export function groupLoadoutPresets(plans) {
    const groups = new Map();
    for (const preset of plans) {
        const section = preset.ability === 'DECRYPT' ? 'decryption' : 'servers';
        const key = preset.available ? equipmentKey(preset) : JSON.stringify([preset.ability, serverFamily(preset.target), preset.reason]);
        if (!groups.has(key)) groups.set(key, { ...preset, key, section, members: [] });
        groups.get(key).members.push(preset);
    }
    return [...groups.values()].map(group => ({ ...group, label: targetLabel(group.members) }))
        .sort((a, b) => compareServerTypes(a.members.map(p => p.target).sort(compareServerTypes)[0], b.members.map(p => p.target).sort(compareServerTypes)[0]) ||
            a.label.localeCompare(b.label) || a.ability.localeCompare(b.ability));
}

// Recheck every role advertised on a merged button against fresh inventory.
// Purchases may split a former shared setup into separate best loadouts.
export function resolveLoadoutPresetSelection(data, ability, target, targets) {
    if (targets === undefined) return resolveLoadoutPreset(data, ability, target);
    if (!Array.isArray(targets) || !targets.length || targets.length > 128 ||
        targets.some(item => !item || typeof item !== 'object')) throw new Error('Invalid loadout preset');
    const roles = [...new Map(targets.map(item => {
        const role = resolveLoadoutPreset(data, item.ability, item.target);
        return [role.key, role];
    })).values()];
    if (!roles.some(role => role.ability === ability && role.target === target)) throw new Error('Invalid loadout preset');
    for (const role of roles) if (!role.available) throw new Error(role.reason);
    const options = roles.filter(candidate => roles.every(role => presetEquipped(role, {
        ...data, equippedHardware: candidate.hardware, equippedSoftware: [candidate.sw]
    })));
    const best = options.find(candidate => presetEquipped(candidate, data)) || options[0];
    if (!best) throw new Error('Equipment changed. Select an updated preset.');
    return { ...best, members: roles, label: targetLabel(roles) };
}
