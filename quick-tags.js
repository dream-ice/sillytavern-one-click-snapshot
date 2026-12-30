/** Attach to the quick menu only. Its two native pages remain owned by the script. */
export function installQuickTagsBridge({ setAvailable, favorites, lastApplied, apply }) {
    let menu = null;
    let wand = null;
    let selected = false;
    let busy = false;
    let mounted = null;

    function showSnapshots(show) {
        selected = show;
        if (!mounted) return;
        const { tab, panel, native, content } = mounted;
        native?.classList.toggle('active', !show);
        content.classList.toggle('ocs-quick-tags-away', show);
        tab.classList.toggle('active', show);
        tab.setAttribute('aria-pressed', String(show));
        panel.hidden = !show;
    }

    function unmount() {
        showSnapshots(false);
        if (!mounted) return;
        mounted.bar.removeEventListener('click', onTab);
        mounted.tab.remove();
        mounted.panel.remove();
        mounted = null;
    }

    function onTab(event) {
        const target = event.target.closest('.quick-tab-btn');
        if (!target) return;
        if (target === mounted.tab) {
            // The host treats every unknown tab as a worldbook tab.
            event.stopPropagation();
            showSnapshots(true);
        } else {
            // Its handler does nothing when returning to the same native tab.
            showSnapshots(false);
        }
    }

    async function choose(event) {
        const row = event.target.closest('button[data-snapshot-id]');
        if (!row || busy) return;
        const host = menu;
        busy = true;
        row.setAttribute('aria-busy', 'true');
        try {
            const applied = await apply(row.dataset.snapshotId);
            if (applied && host === menu && selected) {
                refresh();
                // Let the script release its own scroll lock and overlay.
                host.closest('.preset-tagger-quick-overlay')?.click();
            }
        } finally {
            row.removeAttribute('aria-busy');
            busy = false;
        }
    }

    function refresh() {
        if (!menu) return;
        const bar = menu.querySelector(':scope > .quick-tab-bar');
        const content = menu.querySelector(':scope > .quick-tab-content');
        const choices = favorites();
        if (!bar || !content || !choices.length || !bar.querySelector('[data-tab="preset"]') || !bar.querySelector('[data-tab="worldbook"]')) {
            unmount();
            return;
        }

        // Menu opens and async worldbook loads both replace the entire tab bar.
        if (!mounted || mounted.bar !== bar || mounted.content !== content || !mounted.tab.isConnected) {
            const wasSelected = selected;
            unmount();
            const native = bar.querySelector('.quick-tab-btn.active');
            const tab = document.createElement('button');
            tab.type = 'button';
            tab.className = 'quick-tab-btn';
            tab.textContent = '快照';
            const panel = document.createElement('section');
            panel.className = 'ocs-quick-tags-list';
            panel.setAttribute('aria-label', '常用快照');
            panel.addEventListener('click', choose);
            bar.addEventListener('click', onTab);
            bar.append(tab);
            menu.append(panel);
            mounted = { bar, content, native, tab, panel };
            showSnapshots(wasSelected);
        }
        const recent = lastApplied();
        const rows = choices.map(snapshot => {
            const row = document.createElement('button');
            row.type = 'button';
            row.dataset.snapshotId = snapshot.id;
            const name = document.createElement('span');
            name.textContent = snapshot.name;
            row.append(name);
            if (snapshot.group) {
                const group = document.createElement('small');
                group.textContent = snapshot.group;
                row.append(group);
            }
            if (recent === snapshot.id) {
                const mark = document.createElement('i');
                mark.className = 'fa-solid fa-check';
                mark.title = '最近应用';
                row.append(mark);
            }
            return row;
        });
        mounted.panel.replaceChildren(...rows);
    }

    const menuObserver = new MutationObserver(() => {
        if (mounted?.bar.parentElement !== menu || mounted?.content.parentElement !== menu) refresh();
    });
    const wandObserver = new MutationObserver(detect);
    function detect() {
        const nextWand = document.getElementById('extensionsMenu');
        if (wand !== nextWand) {
            wandObserver.disconnect();
            wand = nextWand;
            if (wand) wandObserver.observe(wand, { childList: true });
        }
        const next = document.getElementById('preset-tagger-quick-menu');
        setAvailable(Boolean(next || document.getElementById('preset-tagger-ext-button')));
        if (next === menu) return;
        menuObserver.disconnect();
        unmount();
        menu = next;
        if (menu) {
            menuObserver.observe(menu, { childList: true });
            refresh();
        }
    }
    // Both containers are appended directly to body, sometimes after APP_READY.
    new MutationObserver(detect).observe(document.body, { childList: true });
    detect();
    return refresh;
}
