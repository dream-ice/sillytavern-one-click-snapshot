import { POPUP_RESULT, POPUP_TYPE, Popup, callGenericPopup } from '../../../popup.js';

const $ = window.jQuery;

// Chats Manager assigns a whole branch tree to the root chat's folder.
function chatSections(chats, library) {
    const folders = new Map((library?.folders ?? []).map(folder => [String(folder.id), { title: folder.name, rows: [] }]));
    const other = { title: folders.size ? '未分组' : '聊天', rows: [] };
    const byId = new Map(chats.map(row => [row.id, row]));
    const children = new Map();
    function parentOf(row) {
        let id = String(row.parent ?? '').replace(/\.jsonl$/i, '');
        const seen = new Set([row.id]);
        let match;
        while (id && !seen.has(id)) {
            seen.add(id);
            const candidate = byId.get(id);
            if (candidate) match = candidate;
            if (!Object.hasOwn(library?.chatAliases ?? {}, id)) break;
            id = library.chatAliases[id];
        }
        return match;
    }
    const roots = [];
    for (const row of chats) {
        const parent = parentOf(row);
        if (!parent) roots.push(row);
        else {
            if (!children.has(parent)) children.set(parent, []);
            children.get(parent).push(row);
        }
    }
    const visited = new Set();
    for (const root of [...roots, ...chats]) {
        if (visited.has(root)) continue;
        const folder = folders.get(String(library?.chatFolders?.[root.id])) ?? other;
        const stack = [{ row: root, parent: null }];
        while (stack.length) {
            const { row, parent } = stack.pop();
            if (visited.has(row)) continue;
            visited.add(row);
            row.parentRow = parent;
            row.depth = parent ? parent.depth + 1 : 0;
            folder.rows.push(row);
            for (const child of [...(children.get(row) ?? [])].reverse()) stack.push({ row: child, parent: row });
        }
    }
    return [...folders.values(), other].filter(folder => folder.rows.length);
}

function bindRecord(row, id) {
    const record = { snapshotId: id, enabled: true };
    if (row.kind === 'chat') return { ...record, compatibleOnly: true };
    record.userMode = 'compatible';
    if (row.kind === 'greeting') Object.assign(record, {
        label: row.label, characterName: row.group, fingerprint: row.entry.fingerprint,
    });
    return record;
}

function icon(symbol, title, handler) {
    return $('<button type="button" class="ocs-button ocs-icon-button"></button>')
        .attr({ title, 'aria-label': title }).append($('<i aria-hidden="true"></i>').addClass('fa-solid fa-' + symbol))
        .on('click', handler);
}

function pickOwner(root, owners, active, onSelect) {
    const trigger = root.find('.ocs-owner-trigger');
    if (trigger.attr('aria-expanded') === 'true') {
        root.find('.ocs-owner-picker').remove();
        trigger.attr('aria-expanded', 'false');
        return;
    }
    trigger.attr('aria-expanded', 'true');
    const pane = $(`<div class="ocs-owner-picker">
        <label><i class="fa-solid fa-magnifying-glass"></i><input type="search" placeholder="搜索角色或群聊" aria-label="搜索角色或群聊"></label>
        <div class="ocs-owner-options"></div>
    </div>`).insertAfter(trigger);
    const input = pane.find('input');
    const list = pane.find('.ocs-owner-options');
    function close() {
        pane.remove();
        trigger.attr('aria-expanded', 'false').trigger('focus');
    }
    function render() {
        list.empty();
        const term = input.val().trim().toLowerCase();
        for (const item of owners) {
            if (!item.name.toLowerCase().includes(term)) continue;
            const option = $('<button type="button"></button>').attr('aria-pressed', String(item === active));
            option.append($('<i></i>').addClass(item.avatar ? 'fa-regular fa-user' : 'fa-solid fa-users'), $('<span></span>').text(item.name));
            if (item.count) option.append($('<small></small>').text(item.count));
            if (item === active) option.append('<i class="fa-solid fa-check"></i>');
            option.on('click', () => {
                close();
                if (active !== item) onSelect(item);
            });
            list.append(option);
        }
        if (!list.children().length) list.append('<p>没有匹配的角色或群聊</p>');
        list.scrollTop(0);
    }
    input.on('input', render).on('keydown', event => {
        if (event.key === 'Enter' && !event.originalEvent?.isComposing) {
            event.preventDefault();
            list.find('button').first().trigger('click');
        }
    });
    pane.on('keydown', event => event.stopPropagation());
    render();
}

export async function openBindingManager(snapshot, api) {
    if (!api.owners.length) {
        toastr.info('暂无可绑定的角色或群聊。', '一键快照');
        return false;
    }
    const root = $(`<div class="ocs-bind">
        <header><div><small class="ocs-kicker">管理绑定</small><h3></h3></div><span class="ocs-bind-count"></span></header>
        <div class="ocs-owner-anchor">
            <button class="ocs-owner-trigger" type="button" aria-expanded="false"><span></span><i class="fa-solid fa-chevron-down"></i></button>
        </div>
        <div class="ocs-bind-default"></div>
        <div class="ocs-bind-tabs">
            <button type="button" data-kind="chat">聊天 <small></small></button>
            <button type="button" data-kind="greeting">开场白 <small></small></button>
        </div>
        <div class="ocs-bind-fields">
            <input type="search" class="text_pole" aria-label="筛选绑定对象">
            <button type="button" class="ocs-button ocs-bound-only" aria-pressed="false">只看已绑定</button>
        </div>
        <div class="ocs-bind-tags"></div>
        <div class="ocs-bind-batch" hidden><span>0</span></div>
        <div class="ocs-bind-list"></div>
        <footer hidden><span></span><button type="button" class="ocs-button">撤销更改</button></footer>
    </div>`);
    root.find('h3').text(snapshot.name);
    const search = root.find('input');
    const only = root.find('.ocs-bound-only');
    const list = root.find('.ocs-bind-list');
    const tabs = root.find('[data-kind]');
    const tags = root.find('.ocs-bind-tags');
    const role = root.find('.ocs-bind-default');
    const batch = root.find('.ocs-bind-batch');
    const cache = new Map();
    const changes = new Map();
    const automatic = new Set();
    const picked = new Set();
    const filters = new Set();
    const queries = { chat: '', greeting: '' };
    let owner = api.owners[0];
    let page = 'chat';
    let visible = [];
    let controller;
    let untagged = false;
    let boundOnly = false;
    let committed = false;
    let bulk = false;

    const original = row => row.record?.snapshotId === snapshot.id ? row.record : null;
    const pending = row => changes.has(row) ? changes.get(row) : original(row);
    const enabled = row => !!pending(row) && pending(row).enabled !== false;
    const allowed = (row, action) => {
        if (action === 'bind') return !pending(row) && (!row.problem || !!original(row));
        if (!pending(row)) return false;
        if (action === 'enable') return !enabled(row) && !row.problem && !row.stale;
        if (action === 'disable') return enabled(row);
        return true;
    };
    // Recompute descendants from the manual edits, in parent-first order.
    // Undoing a parent edit must also undo its preview, never a child's own edit.
    function inheritChanges() {
        if (!api.inheritBranch) return;
        for (const row of automatic) changes.delete(row);
        automatic.clear();
        for (const item of api.owners) {
            if (!cache.has(item.owner)) continue;
            for (const row of item.chatTree) {
                const parent = row.parentRow;
                if (!parent || !changes.has(parent) || changes.has(row) || row.independent) continue;
                const next = changes.get(parent);
                if (next && row.problem) continue;
                const initial = original(row);
                if (!next && !initial) continue;
                if (next && initial && (next.enabled !== false) === (initial.enabled !== false)
                    && parent.record?.snapshotId === snapshot.id) continue;
                changes.set(row, next ? { ...bindRecord(row, snapshot.id), enabled: next.enabled !== false } : null);
                automatic.add(row);
            }
        }
    }

    function change(rows, action) {
        for (const row of rows) {
            if (!allowed(row, action)) continue;
            const initial = original(row);
            let record = null;
            if (action === 'bind') record = initial ?? bindRecord(row, snapshot.id);
            if (action === 'enable' || action === 'disable') record = { ...pending(row), enabled: action === 'enable' };
            const same = record === initial || (record && initial && (record.enabled !== false) === (initial.enabled !== false));
            if (same && !automatic.has(row)) changes.delete(row);
            else changes.set(row, record);
            automatic.delete(row);
        }
        inheritChanges();
        picked.clear();
        render();
    }

    function updateCounts() {
        const rows = cache.get(owner.owner);
        if (rows) owner.count = rows.filter(pending).length;
        root.find('.ocs-bind-count').text('已绑定 ' + owner.count);
        tabs.each((_, button) => {
            const kind = $(button).attr('data-kind');
            const items = rows?.filter(row => row.kind === kind) ?? [];
            $(button).attr('aria-pressed', String(page === kind)).prop('hidden', !owner.avatar && kind === 'greeting')
                .find('small').text(items.filter(pending).length + ' / ' + items.length);
        });
        root.find('footer span').text('已修改 ' + changes.size + ' 项');
        root.find('footer').prop('hidden', !changes.size);
    }

    function pickAll(items) {
        const all = items.every(row => picked.has(row));
        for (const row of items) {
            if (all) picked.delete(row);
            else picked.add(row);
        }
        render();
    }

    const bulkButton = icon('list-check', '批量操作', () => {
        bulk = !bulk;
        picked.clear();
        render();
    }).appendTo(root.find('.ocs-bind-fields'));
    const selectAll = icon('check-double', '全选 / 取消全选', () => pickAll(visible)).appendTo(batch);
    const operations = { bind: '绑定', clear: '解绑', enable: '启用', disable: '停用' };
    for (const [key, label] of Object.entries(operations)) {
        $('<button type="button" class="ocs-button"></button>').attr('data-action', key).text(label)
            .on('click', () => change([...picked], key)).appendTo(batch);
    }

    function syncBatch() {
        bulkButton.attr('aria-pressed', String(bulk));
        batch.prop('hidden', !bulk);
        batch.find('span').text(picked.size);
        selectAll.prop('disabled', !visible.length).attr('aria-pressed', String(!!visible.length && picked.size === visible.length));
        batch.find('[data-action]').each((_, button) => {
            const action = $(button).attr('data-action');
            $(button).prop('disabled', ![...picked].some(row => allowed(row, action)));
        });
    }

    function line(row) {
        const multi = bulk && row.kind !== 'character';
        const el = $(multi ? '<label></label>' : '<div></div>').addClass('ocs-bind-line');
        const record = pending(row);
        const other = !original(row) && api.snapshots.get(row.record?.snapshotId);
        const name = $('<span class="ocs-bind-name"></span>');
        const title = $('<span></span>').text(row.label).attr('title', row.label);
        if (row.parent) {
            if (row.depth) el.addClass('ocs-bind-branch').attr('style', '--ocs-depth:' + Math.min(row.depth, 4));
            title.prepend($('<span class="ocs-branch-badge"><i class="fa-solid fa-code-branch"></i>分支</span>')
                .attr('title', '父聊天 · ' + (row.parentRow?.label ?? row.parent)));
        }
        name.append(title);
        const note = row.stale ? '开场白已变更' : row.problem || (other ? (record ? '换绑自 ' : '已绑定 · ') + other.name : '')
            || (row.current ? '当前聊天' : '');
        if (note) name.append($('<small></small>').text(note));
        if (row.entry) {
            if (row.entry.tags?.length) name.append($('<small class="ocs-bind-caption"></small>').text(row.entry.tags.join(' · ')));
            name.append($('<small></small>').text(row.entry.text.trim().slice(0, 120)));
        }
        if (multi) {
            const tick = $('<input type="checkbox">').prop('checked', picked.has(row));
            tick.on('change', () => {
                if (tick.prop('checked')) picked.add(row);
                else picked.delete(row);
                syncBatch();
            });
            el.append(tick);
        }
        el.append(name);
        if (multi) {
            el.append($('<small></small>').text(record ? (enabled(row) ? '已启用' : '已停用') : ''));
        } else {
            const action = record ? 'clear' : 'bind';
            const toggle = enabled(row) ? 'disable' : 'enable';
            el.append(icon(record ? 'link' : 'link-slash', operations[action], () => change([row], action))
                .addClass('ocs-bind-action').prop('disabled', !allowed(row, action)));
            el.append(icon(enabled(row) ? 'toggle-on' : 'toggle-off', operations[toggle], () => change([row], toggle))
                .attr('aria-pressed', String(enabled(row))).prop('disabled', !allowed(row, toggle)));
        }
        return el;
    }

    function section(title, items, key) {
        const expanded = owner.expanded;
        const open = search.val().trim() || expanded.has(key);
        const box = $('<details></details>').prop('open', !!open);
        const head = $('<summary><i class="fa-regular fa-folder"></i></summary>');
        head.append($('<strong></strong>').text(title), $('<small></small>').text(items.filter(pending).length + ' / ' + items.length));
        if (bulk) head.append(icon('check-double', '全选此分组 / 取消全选', event => {
            event.preventDefault();
            event.stopPropagation();
            pickAll(items);
        }));
        head.append('<i class="fa-solid fa-chevron-down"></i>');
        const body = $('<div></div>');
        function fill() {
            if (!body.children().length) for (const row of items) body.append(line(row));
        }
        if (open) fill();
        box.on('toggle', () => {
            if (!box[0].isConnected) return;
            if (box.prop('open')) {
                if (!search.val().trim()) expanded.add(key);
                fill();
            } else if (!search.val().trim()) expanded.delete(key);
        });
        list.append(box.append(head, body));
    }

    function renderTags(rows) {
        tags.empty();
        if (page !== 'greeting') return;
        const labels = [...new Set(rows.flatMap(row => row.entry?.tags ?? []))].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
        if (!labels.length) return;
        function chip(label, active, handler) {
            tags.append($('<button type="button"></button>').text(label).attr('aria-pressed', String(active)).on('click', () => {
                handler();
                list.scrollTop(0);
                render();
            }));
        }
        chip('全部', !filters.size && !untagged, () => { filters.clear(); untagged = false; });
        if (rows.some(row => !row.entry?.tags?.length)) chip('无标签', untagged, () => { filters.clear(); untagged = !untagged; });
        for (const tag of labels) chip(tag, filters.has(tag), () => {
            untagged = false;
            if (filters.has(tag)) filters.delete(tag);
            else filters.add(tag);
        });
    }

    function render() {
        updateCounts();
        const rows = cache.get(owner.owner);
        if (!rows) return;
        const top = list.scrollTop();
        list.empty();
        const card = rows.find(row => row.kind === 'character');
        role.empty();
        if (card) role.append(line(card));
        const candidates = rows.filter(row => row.kind === page);
        renderTags(candidates);
        const query = search.val().trim().toLowerCase();
        const matches = (row, title = '') => {
            if (boundOnly && !pending(row)) return false;
            const labels = row.entry?.tags ?? [];
            if (page === 'greeting' && (untagged ? labels.length : ![...filters].every(tag => labels.includes(tag)))) return false;
            return !query || [row.label, title, ...labels, row.entry?.text].some(text => text?.toLowerCase().includes(query));
        };
        visible = [];
        if (page === 'greeting') {
            visible = candidates.filter(row => matches(row));
        } else {
            for (const [index, folder] of owner.folders.entries()) {
                const items = folder.rows.filter(row => matches(row, folder.title));
                if (!items.length) continue;
                visible.push(...items);
                if (owner.grouped) section(folder.title, items, index);
            }
        }
        if (page === 'greeting' || !owner.grouped) for (const row of visible) list.append(line(row));
        const shown = new Set(visible);
        for (const row of picked) if (!shown.has(row)) picked.delete(row);
        syncBatch();
        if (!visible.length) list.append($('<p></p>').text(query || (page === 'greeting' && (filters.size || untagged)) ? '暂无匹配项' :
            (boundOnly ? '暂无已绑定的' : '暂无') + (page === 'chat' ? '聊天' : '开场白')));
        list.scrollTop(top);
    }

    function showPage(kind) {
        page = owner.avatar ? kind : 'chat';
        search.val(queries[page]).attr('placeholder', page === 'chat' ? '搜索聊天或分组' : '搜索开场白名称、标签或内容');
        list.scrollTop(0);
        picked.clear();
        render();
    }

    async function load() {
        controller?.abort();
        controller = new AbortController();
        const { signal } = controller;
        root.find('.ocs-owner-trigger span').text(owner.name);
        list.empty().scrollTop(0);
        role.empty();
        tags.empty();
        picked.clear();
        filters.clear();
        untagged = false;
        visible = [];
        syncBatch();
        if (!owner.avatar) page = 'chat';
        updateCounts();
        if (!cache.has(owner.owner)) {
            list.append('<p>正在读取…</p>');
            try {
                const rows = await api.load(owner, signal);
                if (signal.aborted) return;
                for (const row of rows) {
                    row.ownerName = owner.name;
                    row.problem = api.problem(row);
                }
                const library = owner.avatar ? api.library(owner.avatar) : null;
                owner.folders = chatSections(rows.filter(row => row.kind === 'chat'), library);
                owner.chatTree = owner.folders.flatMap(folder => folder.rows);
                owner.grouped = !!library?.folders?.length;
                owner.expanded = new Set();
                cache.set(owner.owner, rows);
            } catch (error) {
                if (signal.aborted) return;
                console.warn('[One-click Snapshot] Binding list', error);
                list.empty().append($('<button type="button" class="ocs-button">读取失败，重新加载</button>').on('click', load));
                return;
            }
        }
        showPage(page);
    }

    root.find('.ocs-owner-trigger').on('click', () => pickOwner(root, api.owners, owner, item => {
        owner = item;
        queries.chat = queries.greeting = '';
        search.val('');
        load();
    }));
    tabs.on('click', event => showPage($(event.currentTarget).attr('data-kind')));
    search.on('input', () => {
        queries[page] = search.val();
        list.scrollTop(0);
        render();
    });
    only.on('click', () => {
        boundOnly = !boundOnly;
        only.attr('aria-pressed', String(boundOnly));
        render();
    });
    root.find('footer button').on('click', () => {
        changes.clear();
        automatic.clear();
        picked.clear();
        for (const item of api.owners) {
            const rows = cache.get(item.owner);
            if (rows) item.count = rows.filter(original).length;
        }
        render();
    });
    const popup = new Popup(root[0], POPUP_TYPE.CONFIRM, '', {
        okButton: '保存', cancelButton: '取消', leftAlign: true,
        onClosing: async dialog => {
            if (dialog.result !== POPUP_RESULT.AFFIRMATIVE || !changes.size) return true;
            const updates = [];
            const review = $('<div class="ocs-bind-review"></div>');
            for (const [row, record] of changes) {
                const previous = api.snapshots.get(row.record?.snapshotId);
                if (!record && previous && previous.id !== snapshot.id) continue;
                if (record && previous && previous.id !== snapshot.id) {
                    review.append($('<p></p>').text([row.ownerName, row.label, '原绑定「' + previous.name + '」'].join(' · ')));
                }
                updates.push({ row, record, inherited: automatic.has(row) });
            }
            if (review.children().length) {
                review.prepend($('<h3></h3>').text('将以下绑定换成「' + snapshot.name + '」？'));
                const result = await callGenericPopup(review, POPUP_TYPE.CONFIRM, '', { okButton: '换绑', cancelButton: '返回' });
                if (result !== POPUP_RESULT.AFFIRMATIVE) return false;
            }
            api.save(updates);
            committed = true;
            return true;
        },
    });
    popup.dlg.classList.add('ocs-dialog');
    const anchor = root.find('.ocs-owner-anchor')[0];
    function dismissPicker(event) {
        if (event.type !== 'keydown' && anchor.contains(event.target)) return;
        const pane = root.find('.ocs-owner-picker');
        if (!pane.length) return;
        if (event.type === 'keydown') {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            root.find('.ocs-owner-trigger').trigger('focus');
        }
        pane.remove();
        root.find('.ocs-owner-trigger').attr('aria-expanded', 'false');
    }
    const dismissEvents = ['pointerdown', 'focusin', 'keydown'];
    for (const type of dismissEvents) popup.dlg.addEventListener(type, dismissPicker, true);
    void load();
    try {
        await popup.show();
        return committed;
    } finally {
        controller.abort();
        for (const type of dismissEvents) popup.dlg.removeEventListener(type, dismissPicker, true);
    }
}
