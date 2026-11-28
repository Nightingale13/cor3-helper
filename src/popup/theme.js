// --- Theme Selection ---

const themeToggleBtn = document.getElementById('themeToggleBtn');
const themeDropdown = document.getElementById('themeDropdown');
const themeOptions = themeDropdown.querySelectorAll('.theme-option');
const themes = new Set([...themeOptions].map(option => option.dataset.theme));
let revision = 0;

function applyTheme(themeName) {
    revision++;
    if (!themes.has(themeName)) themeName = 'default';
    [...document.body.classList].filter(cls => cls.startsWith('theme-')).forEach(cls => document.body.classList.remove(cls));
    document.body.classList.add('theme-' + themeName);

    themeOptions.forEach(opt => {
        opt.classList.toggle('active', opt.dataset.theme === themeName);
    });
}

// Load saved theme immediately
const initialRevision = revision;
chrome.storage.sync.get('selectedTheme', (data) => {
    if (revision === initialRevision) applyTheme(data?.selectedTheme);
});
// Side panels can stay open while another popup changes the saved theme.
chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'sync' && changes.selectedTheme) applyTheme(changes.selectedTheme.newValue);
});

themeToggleBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    themeDropdown.classList.toggle('open');
});

themeOptions.forEach(opt => {
    opt.addEventListener('click', async (e) => {
        e.stopPropagation();
        const theme = opt.dataset.theme;
        applyTheme(theme);
        await chrome.storage.sync.set({ selectedTheme: theme });
        themeDropdown.classList.remove('open');
    });
});

// Close dropdown when clicking elsewhere
document.addEventListener('click', () => {
    themeDropdown.classList.remove('open');
});
