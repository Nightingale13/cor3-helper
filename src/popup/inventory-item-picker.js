import { el } from './dom-helpers.js';
import { inventoryName } from '../shared/inventory-protection.js';

export function inventoryItemIcon(name, items) {
    const icon = el('span', { className: 'inventory-choice-icon', 'aria-hidden': 'true' });
    const item = items.find(item => item?.imageUrl && inventoryName(item) === inventoryName({ name }));
    if (item) icon.appendChild(el('img', { src: item.imageUrl, alt: '', loading: 'lazy', decoding: 'async',
        onerror: () => { icon.textContent = '📦'; } }));
    else icon.textContent = '📦';
    return icon;
}

export function createInventoryItemPicker({ picker, input, browse, choices, getItems, onChange = () => {}, emptyText = 'No matching items.' }) {
    let buttons = [];
    let filter = '';

    function close() {
        choices.hidden = true;
        input.setAttribute('aria-expanded', 'false'); browse.setAttribute('aria-expanded', 'false');
    }

    function show(nextFilter = '') {
        if (input.disabled || browse.disabled) { close(); return; }
        filter = nextFilter;
        const items = getItems().filter(item => item && typeof item.name === 'string' && item.name.trim());
        const names = [...new Set(items.map(item => item.name).filter(Boolean))].sort((a, b) => a.localeCompare(b))
            .filter(name => inventoryName({ name }).includes(filter.toLocaleLowerCase()));
        buttons = names.map((name, index) => el('button', { type: 'button', role: 'option',
            'aria-selected': String(name === input.value),
            onclick: () => {
                if (input.disabled) return;
                input.value = name; close(); input.focus(); onChange();
            },
            onkeydown: event => {
                if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                    event.preventDefault(); buttons[(index + (event.key === 'ArrowDown' ? 1 : names.length - 1)) % names.length].focus();
                } else if (event.key === 'Escape') { event.preventDefault(); close(); input.focus(); }
            } }, inventoryItemIcon(name, items), el('span', { className: 'inventory-choice-name' }, name)));
        choices.replaceChildren(...buttons);
        if (!names.length) choices.appendChild(el('div', { className: 'helper-panel-note' }, emptyText));
        choices.hidden = false;
        input.setAttribute('aria-expanded', 'true'); browse.setAttribute('aria-expanded', 'true');
    }

    browse.addEventListener('click', () => { if (choices.hidden || filter) show(); else close(); });
    input.addEventListener('input', () => { show(input.value.trim()); onChange(); });
    input.addEventListener('change', onChange);
    input.addEventListener('keydown', event => {
        if (event.key === 'ArrowDown') { event.preventDefault(); show(); buttons[0]?.focus(); }
        else if (event.key === 'Escape') close();
    });
    document.addEventListener('pointerdown', event => { if (!picker.contains(event.target)) close(); });
    picker.addEventListener('focusout', event => { if (!picker.contains(event.relatedTarget)) close(); });
    close();
    return { close, refresh: () => { if (!choices.hidden) show(filter); } };
}
