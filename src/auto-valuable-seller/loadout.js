// Loadout orchestration for auto-valuable-seller.
// Uses shared pure-computation from loadout-resolver.js,
// combined with async WS interactions from state.js wired utilities.

import {
    sendCmd, delay, waitForEvent, log, humanDelay,
    _cachedLoadout, _cachedLoadoutAt, _lastLoadoutFetchAt,
    LOADOUT_COOLDOWN_MS,
    setCachedLoadout, setLastLoadoutFetchAt, invalidateLoadoutCache,
    getServerName
} from './state.js';

import {
    findBestSoftwareLoadout, hardwareMatches,
    findHackSoftwareForServerType, findSearchSoftwareForServerType,
    getServerTypeName
} from '../shared/loadout-resolver.js';
import { requestLoadout, applyLoadoutChanges } from '../shared/loadout-client.js';

// ---- Loadout data fetching ----

export async function getLoadoutData(forceRefresh) {
    await delay(0);
    if (!forceRefresh && _cachedLoadout && (Date.now() - _cachedLoadoutAt < 60000)) {
        return _cachedLoadout;
    }
    var sinceLastFetch = Date.now() - _lastLoadoutFetchAt;
    if (sinceLastFetch < LOADOUT_COOLDOWN_MS) await delay(LOADOUT_COOLDOWN_MS - sinceLastFetch);
    log('Loadout: requesting fresh data via WS...');
    setLastLoadoutFetchAt(Date.now());
    try {
        const data = await requestLoadout(sendCmd, waitForEvent, 15000);
        setCachedLoadout(data);
        return data;
    } catch (e) {
        invalidateLoadoutCache();
        if (e.message === 'Aborted') throw e;
        log('Loadout: fetch failed — ' + e.message, 'warn');
        throw e;
    }
}

// ---- Apply loadout change (unequip/equip hardware+software) ----

export async function applyLoadoutChange(loadout, targetHw, targetSwIds) {
    invalidateLoadoutCache();
    const confirmed = await applyLoadoutChanges(loadout, targetHw, targetSwIds, { send: sendCmd, wait: waitForEvent, delay, log });
    setCachedLoadout(confirmed);
    return confirmed;
}

// ---- Ensure hack-only loadout for a server ----

export async function ensureHackOnlyLoadout(serverId, getLoginStatusFn) {
    var serverTypeName = getServerTypeName(serverId);
    if (!serverTypeName) {
        log('Loadout: cannot determine server type for ' + getServerName(serverId) + ' \u2014 skipping hack loadout');
        return { ok: false, reason: 'unknown-server-type' };
    }

    var serverDefenceRate = 0;
    try {
        var preLoginData = await getLoginStatusFn(serverId);
        if (preLoginData && preLoginData.serverDefenceRate) {
            serverDefenceRate = preLoginData.serverDefenceRate;
        }
    } catch (e) { }

    invalidateLoadoutCache();
    var loadout = await getLoadoutData(true);
    if (!loadout) {
        log('Loadout: could not fetch loadout data \u2014 proceeding without hack loadout', 'warn');
        return { ok: false, reason: 'no-loadout-data' };
    }

    var allSw = loadout.ownedSoftware || [];
    var equippedSwIds = (loadout.equippedSoftware || []).map(function (s) { return s.id; });
    var hackCandidates = findHackSoftwareForServerType(allSw, serverTypeName);
    if (hackCandidates.length === 0) {
        log('Loadout: no HACK software available for ' + serverTypeName, 'warn');
        return { ok: false, reason: 'no-hack-software' };
    }

    var bestHack = findBestSoftwareLoadout(loadout, hackCandidates, 'HACK');
    if (!bestHack) {
        log('Loadout: no bootable hack software available for ' + serverTypeName, 'warn');
        return { ok: false, reason: 'cannot-boot' };
    }
    log('Loadout: found ' + hackCandidates.length + ' hack candidate(s) for ' + serverTypeName + ' \u2014 best: ' + bestHack.sw.name + ' (power ' + bestHack.power + '/' + bestHack.spec.power[1] + ')');

    var targetSwIds = [bestHack.sw.id];
    var currentHw = loadout.equippedHardware || {};
    var alreadyBest = equippedSwIds.length === 1 && equippedSwIds[0] === bestHack.sw.id &&
        hardwareMatches(currentHw, bestHack.hardware);

    if (alreadyBest) {
        log('Loadout: best HACK software "' + bestHack.sw.name + '" already equipped alone (power ' + bestHack.power + ')');
    }
    if (serverDefenceRate > 0) {
        log('Loadout: hack power comparison \u2014 hackPower: ' + bestHack.power + ' vs serverDefenceRate: ' + serverDefenceRate + (bestHack.power >= serverDefenceRate ? ' \u2713' : ' \u2717 INSUFFICIENT'));
    } else {
        log('Loadout: computed hack power: ' + bestHack.power + ' (serverDefenceRate unknown)');
    }

    if (serverDefenceRate > 0 && bestHack.power < serverDefenceRate) {
        log('Loadout: cannot reach required hack power (' + serverDefenceRate + ') \u2014 best achievable: ' + bestHack.power, 'error');
        return { ok: false, reason: 'insufficient-power', hackPower: bestHack.power, defenceRate: serverDefenceRate };
    }

    if (!alreadyBest) {
        log('Loadout: equipping HACK software "' + bestHack.sw.name + '" (power ' + bestHack.power + '/' + bestHack.spec.power[1] + ') for ' + serverTypeName);
        await applyLoadoutChange(loadout, bestHack.hardware, targetSwIds);
    }
    return { ok: true, hackPower: bestHack.power, defenceRate: serverDefenceRate };
}

// ---- Ensure search-only loadout for a server ----

export async function ensureSearchOnlyLoadout(serverId) {
    var serverTypeName = getServerTypeName(serverId);
    if (!serverTypeName) {
        log('Loadout: cannot determine server type for ' + getServerName(serverId) + ' \u2014 skipping search loadout');
        return;
    }

    invalidateLoadoutCache();
    var loadout = await getLoadoutData(true);
    if (!loadout) {
        log('Loadout: could not fetch loadout data \u2014 proceeding without search loadout', 'warn');
        return;
    }

    var allSw = loadout.ownedSoftware || [];
    var equippedSwIds = (loadout.equippedSoftware || []).map(function (s) { return s.id; });
    var searchCandidates = findSearchSoftwareForServerType(allSw, serverTypeName);
    if (searchCandidates.length === 0) {
        log('Loadout: no SEARCH software available for ' + serverTypeName);
        return;
    }

    var bestSearch = findBestSoftwareLoadout(loadout, searchCandidates, 'SEARCH');
    if (!bestSearch) {
        log('Loadout: no bootable search software available for ' + serverTypeName, 'warn');
        return;
    }

    var targetSwIds = [bestSearch.sw.id];
    var swAlreadyOk = equippedSwIds.length === 1 && equippedSwIds[0] === bestSearch.sw.id;
    var curHw = loadout.equippedHardware || {};
    var hwAlreadyOk = hardwareMatches(curHw, bestSearch.hardware);
    if (swAlreadyOk && hwAlreadyOk) {
        log('Loadout: best SEARCH software "' + bestSearch.sw.name + '" already equipped with optimal hardware (power: ' + bestSearch.power + '/' + bestSearch.spec.power[1] + ')');
        return bestSearch.power;
    }

    log('Loadout: equipping SEARCH software "' + bestSearch.sw.name + '" (computed power: ' + bestSearch.power + '/' + bestSearch.spec.power[1] + ') for ' + serverTypeName);
    await applyLoadoutChange(loadout, bestSearch.hardware, targetSwIds);
    return bestSearch.power;
}

// ---- Try hack loadout swap after sai-hack-impossible ----

export async function tryHackLoadoutSwap(serverId, getLoginStatusFn) {
    invalidateLoadoutCache();
    var loadout = await getLoadoutData(true);
    if (!loadout) {
        log('Loadout: cannot retry \u2014 no loadout data available', 'warn');
        return false;
    }

    var serverTypeName = getServerTypeName(serverId);
    if (!serverTypeName) {
        log('Loadout: cannot determine server type for ' + getServerName(serverId), 'warn');
        return false;
    }

    var allSw = loadout.ownedSoftware || [];
    var equippedSwIds = (loadout.equippedSoftware || []).map(function (s) { return s.id; });
    var hackCandidates = findHackSoftwareForServerType(allSw, serverTypeName);
    if (hackCandidates.length === 0) {
        log('Loadout: no hack software available for ' + serverTypeName, 'warn');
        return false;
    }

    var serverDefenceRate = 0;
    try {
        var loginStatus = await getLoginStatusFn(serverId, true);
        if (loginStatus && loginStatus.serverDefenceRate) {
            serverDefenceRate = loginStatus.serverDefenceRate;
        }
    } catch (e) { }

    var bestHack = findBestSoftwareLoadout(loadout, hackCandidates, 'HACK');
    if (!bestHack) {
        log('Loadout: no bootable hack software available for ' + serverTypeName, 'warn');
        return false;
    }
    if (serverDefenceRate > 0 && bestHack.power < serverDefenceRate) {
        log('Loadout: cannot reach required hack power (' + serverDefenceRate + ') \u2014 best achievable: ' + bestHack.power, 'error');
        return false;
    }

    var targetSwIds = [bestHack.sw.id];
    var currentHw = loadout.equippedHardware || {};
    var alreadyBest = equippedSwIds.length === 1 && equippedSwIds[0] === bestHack.sw.id &&
        hardwareMatches(currentHw, bestHack.hardware);
    if (alreadyBest) {
        log('Loadout: best hack loadout already equipped \u2014 cannot improve beyond power ' + bestHack.power, 'warn');
        return false;
    }

    log('Loadout: equipping HACK-only "' + bestHack.sw.name + '" for retry (power ' + bestHack.power + ')');
    await applyLoadoutChange(loadout, bestHack.hardware, targetSwIds);
    return true;
}
