// Sanitization is deliberately separate from game state and transport.
// Never pass these replacements back to the game or use them for automation.
const OMITTED = '[removed]';
const SECRET = /token|authorization|authentication|^auth$|password|passwd|secret|credential|cookie|apikey|privatekey|bearer|jwt|csrf|^sid$/;
const PERSONAL = /^(?:user|username|userid|userhandle|displayname|nickname|email|owner|ownerid|account|accountid|player|playerid|profile|profileid|wallet|walletaddress|deviceid|sessionid|clientid|remoteaddress|ipaddress|ip|address|firstname|lastname|fullname|realname|givenname|surname|phone|mobile|birthdate|dateofbirth|dob|streetaddress|postaladdress|zipcode|postcode|macaddress)$/;
const CONTENT = /^(?:content|body|rawbody|text|description|chat|chatmessage|messages|filedata|filecontent|filecontents|document|documentdata|documentcontent|url|uri|headers|requestheaders|responseheaders)$/;
const PUBLIC_NAME = /^(?:RM7[- ][A-Z0-9-]+|Home Server|HOME|D4RK|SOYUZ|USOL)$/i;
const protocolNames = new Set(['sai','network-map','market','desktop','profile','loadout','expeditions','drone','inventory','mail','updater','event','join-room','leave-room']);

export function createLogSanitizer() {
    const names = new Map();
    const keyName = key => String(key).replace(/[^a-z0-9]/gi, '').toLowerCase();
    function learn(value, key = '', path = '', depth = 0, seen = new WeakSet()) {
        if (depth > 28 || value == null) return;
        if (typeof value === 'string') {
            const nameKey = keyName(key);
            if ((SECRET.test(nameKey) || PERSONAL.test(nameKey) || (/^(?:name|handle)$/.test(nameKey) && /\.(?:user|account|owner|player|profile)(?:\.|$)/i.test(path))) && value.length >= 2 && !PUBLIC_NAME.test(value)) names.set(value, OMITTED);
            const parsed = decode(value);
            if (parsed) learn(parsed.value, '', path, depth + 1, seen);
            return;
        }
        if (typeof value !== 'object' || seen.has(value)) return;
        seen.add(value);
        for (const [childKey, child] of Object.entries(value)) learn(child, childKey, path + '.' + childKey, depth + 1, seen);
    }
    function decode(text) {
        let prefix = '', candidate = text.trim();
        const socket = /^(\d{1,2})([\[{][\s\S]*)$/.exec(candidate);
        if (socket) { prefix = socket[1]; candidate = socket[2]; }
        if (!/^[\[{]/.test(candidate)) return null;
        try { return { prefix, value: JSON.parse(candidate) }; } catch { return null; }
    }
    function cleanText(input, depth = 0) {
        let text = String(input);
        if (depth > 28) return '[Nested log omitted]';
        const parsed = decode(text);
        if (parsed) return parsed.prefix + JSON.stringify(clean(parsed.value, '', 'socket-frame', depth + 1));
        // Console lines often contain a JSON object after a readable prefix.
        const first = text.indexOf('{'), last = text.lastIndexOf('}');
        if (first >= 0 && last > first) {
            const nested = decode(text.slice(first, last + 1));
            if (nested) text = cleanText(text.slice(0, first), depth + 1) + JSON.stringify(clean(nested.value, '', '', depth + 1)) + cleanText(text.slice(last + 1), depth + 1);
        }
        text = text.replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9+/_=.:-]+/gi, OMITTED)
            .replace(/\b(?:authorization|proxy-authorization|set-cookie|cookie)\s*:\s*[^\r\n]+/gi, 'sensitive-header=' + OMITTED)
            .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, OMITTED)
            .replace(/\b(?:token|jwtToken|accessToken|refreshToken|password|passwd|authorization|cookie|secret|api[_-]?key)\s*[=:]\s*(?:"[^"]*"|'[^']*'|[^\s,;}]+)/gi, 'credential=' + OMITTED)
            .replace(/\b(?:token|password|secret)\s+(?:is\s+)?["']?[A-Za-z0-9+/_=.:-]{8,}["']?/gi, 'credential=' + OMITTED)
            .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email]')
            .replace(/(?:https?|wss?):\/\/[^\s"'<>]+/gi, '[url]')
            .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '[ip]')
            .replace(/\[?[a-f0-9:]{2,}(?:%[\w.-]+)?\]?/gi, value => {
                const address = value.replace(/^\[|\]$/g, '').split('%')[0];
                const halves = address.split('::'), groups = address.split(':').filter(Boolean);
                const valid = groups.every(group => /^[a-f0-9]{1,4}$/i.test(group));
                return valid && ((halves.length === 2 && groups.length < 8) || (halves.length === 1 && groups.length === 8)) ? '[ip]' : value;
            })
            .replace(/\b[a-f0-9]{2}(?::[a-f0-9]{2}){5}\b/gi, '[device address]')
            .replace(/[A-Z]:[\\/][^\r\n"'<>]+/gi, '[local path]')
            .replace(/\/(?:home|Users)\/[^\s"'<>]+/g, '[local path]');
        for (const [name, replacement] of names) if (text.includes(name)) text = text.split(name).join(replacement);
        return text;
    }
    function clean(value, key = '', parent = '', depth = 0, seen = new WeakSet()) {
        if (depth > 28) return '[Nested log omitted]';
        const normalized = keyName(key);
        if (SECRET.test(normalized) || PERSONAL.test(normalized) || CONTENT.test(normalized)) return OMITTED;
        if (typeof value === 'string') {
            return cleanText(value, depth);
        }
        if (value == null || typeof value !== 'object') return value;
        if (value instanceof Date) return value.toISOString();
        if (seen.has(value)) return '[Circular]';
        seen.add(value);
        if (value instanceof Error) return { name: value.name, message: cleanText(value.message), stack: cleanText(value.stack || '') };
        if (Array.isArray(value)) {
            if (parent === 'socket-frame' && value.length === 2 && typeof value[0] === 'string' && value[1] && typeof value[1] === 'object' && !protocolNames.has(value[0])) return ['[event]', '[Payload omitted]'];
            if (parent === 'socket-frame' && value.length === 2 && value[0] === 'profile' && value[1]?.data) {
                const safe = ['balance', 'amount', 'newBalance', 'renown', 'reputation', 'level', 'xp'];
                const payload = { ...value[1], data: Object.fromEntries(Object.entries(value[1].data).filter(([field]) => safe.includes(field))) };
                return ['profile', clean(payload, '', key, depth + 1, seen)];
            }
            return value.map(child => clean(child, '', key, depth + 1, seen));
        }
        const output = {};
        const dailyRecord = ['dailyValuableState', 'dailyValuableHistory'].some(field => key === field || parent === field) &&
            ['queued', 'waiting', 'collecting', 'maintenance', 'complete', 'paused'].includes(value.phase) &&
            typeof value.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.day) && Number.isFinite(value.updatedAt);
        const logRecord = value.timestamp != null || value.level != null || value.category != null || value.direction != null || dailyRecord;
        const externalPage = value.source === 'page' || value.category === 'page-console' || /^\[page\]/.test(value.message || '');
        for (const [childKey, child] of Object.entries(value)) {
            const safeKey = childKey;
            const omitPageText = externalPage && ['message', 'args'].includes(childKey) && !/\bCOR3\b/i.test(String(child));
            Object.defineProperty(output, safeKey, { value: omitPageText ? '[External page log omitted]' : childKey === 'message' && !logRecord && key !== 'error' && !value.code ? OMITTED : clean(child, childKey, key, depth + 1, seen), enumerable: true });
        }
        return output;
    }
    return value => {
        learn(value);
        const result = clean(value);
        return result;
    };
}

const capture = createLogSanitizer();
export const sanitizeLog = value => capture(value);
export const sanitizeLogText = value => capture(String(value));
export const sanitizeLogExport = value => createLogSanitizer()(value);
