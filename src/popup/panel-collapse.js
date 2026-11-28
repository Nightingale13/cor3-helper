// One preference per panel avoids overwriting another open view's layout.
const panels = new Map();
const bound = new WeakSet();

chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    for (const [key, panel] of panels) {
        if (!changes[key]) continue;
        panel.revision++;
        panel.expanded = typeof changes[key].newValue === 'boolean' ? changes[key].newValue : panel.defaultExpanded;
        panel.apply(panel.expanded);
    }
});

export function rememberExpansion(id, { read, apply, listen }, storageKey = `panelExpanded:${id}`) {
    let panel = panels.get(storageKey);
    if (!panel) {
        panel = { expanded: read(), defaultExpanded: read(), revision: 0, apply };
        panels.set(storageKey, panel);
        chrome.storage.local.get(storageKey).then(saved => {
            // A click or a change from another view takes priority over this read.
            if (panel.revision) return;
            if (typeof saved[storageKey] === 'boolean') panel.expanded = saved[storageKey];
            panel.apply(panel.expanded);
        });
    }
    // Rendered sections replace their previous DOM nodes without losing state.
    panel.apply = apply;
    apply(panel.expanded);
    listen(expanded => {
        panel.revision++;
        panel.expanded = expanded;
        panel.apply(expanded);
        chrome.storage.local.set({ [storageKey]: expanded });
    }, () => { panel.revision++; }, () => panel.expanded);
}

export function rememberDetails(element, storageKey) {
    if (!element || bound.has(element)) return;
    bound.add(element);
    rememberExpansion(element.id, {
        read: () => element.open,
        apply: expanded => { element.open = expanded; },
        listen: (save, touch, current) => {
            let clicked = false;
            element.querySelector?.(':scope > summary')?.addEventListener('click', event => {
                if (event.defaultPrevented || event.target.closest('button, a, input, select, textarea')) return;
                clicked = true;
                touch();
            });
            element.addEventListener('toggle', () => {
                // Restoring a native details element also emits a toggle event.
                if (clicked || element.open !== current()) save(element.open);
                clicked = false;
            });
        }
    }, storageKey);
}

export function rememberDisclosure(header, body, { id = header?.id, headerClass = 'open', bodyClass = 'open' } = {}) {
    if (!header || !body || !id || bound.has(header)) return;
    bound.add(header);
    rememberExpansion(id, {
        read: () => header.classList.contains(headerClass),
        apply: expanded => {
            header.classList.toggle(headerClass, expanded);
            body.classList.toggle(bodyClass, expanded);
            header.setAttribute('aria-expanded', String(expanded));
        },
        listen: save => header.addEventListener('click', () => save(!header.classList.contains(headerClass)))
    });
}
