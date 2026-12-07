// These actions share game state even when they appear in different windows.
export function commandInteractionScope(name) {
    if (['network-map', 'market', 'sai'].includes(name)) return 'network';
    return ['loadout', 'desktop'].includes(name) ? name : null;
}

export function commandChangesSharedState(command) {
    const action = command?.event?.action;
    if (!commandInteractionScope(command?.event?.name) || typeof action !== 'string') return false;
    return !action.startsWith('get.') && !action.startsWith('list.') && action !== 'open.folder';
}

export function eventInteractionScope(type) {
    if (/LOADOUT/.test(type)) return 'loadout';
    if (/DESKTOP|FOLDER|FILE_ANALYSIS/.test(type)) return 'desktop';
    return 'network';
}
