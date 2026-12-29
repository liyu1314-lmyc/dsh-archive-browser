/**
 * dsh-archive-browser — client half.
 *
 * Design notes (why not React):
 *   The slot registry "abdicates" an entry whose component throws during render,
 *   and an abdicated entry never renders again. Two React-based attempts at the
 *   panel therefore died permanently the first time they threw. v3 removed the
 *   last React from this file as well, for a second reason — the shell counts a
 *   plugin as activated when its apply() returns, and resolving ReactDOM inside
 *   that window made a fresh page boot declare the entry dead (see the
 *   ACTIVATION BUDGET note above apply). So:
 *     - the region entry is a plain DOM icon button
 *     - the panel is plain DOM appended to document.body, created from the click
 *       handler and fully wrapped in try/catch
 *   Nothing here requires a module at all, so activation costs ~no time.
 *
 * v3 — an archive entry in the header row, and the view switch in the panel:
 *   The shell's session list hides archived Sessions behind a three-state view
 *   filter (隐藏已归档 / 全部对话（显示已归档） / 仅显示已归档), reachable only
 *   inside 视图选项. Two things changed here:
 *
 *     1. one 28px icon button (a filing cabinet) sits RIGHT of the search box
 *        and opens this plugin's panel — an entry, not a switch;
 *     2. the 显示已归档 / 隐藏已归档 switch lives INSIDE that panel, where there
 *        is room for the label it needs to be understandable.
 *
 *   The filter state lives in the shell's browser-local snapshot store
 *   (`dsh.workspace.view.v5` in localStorage) and the shell publishes no
 *   companion entry for it, so the switch merges its choice into that blob and
 *   asks the shell for one reload — the write is what persists, the reload is
 *   what makes the live list honour it. The reload is flagged so the panel the
 *   user was reading reopens on the next boot.
 *
 *   The region declares no plugin seat in its header, so the entry is plain DOM
 *   (like the panel), mounted with a MutationObserver that re-attaches it
 *   whenever the shell rebuilds the region.
 */
window.__ModuleLoader__.load({
  id: 'dsh-archive-browser',
  factory: (require) => {
    const exports = {};

    const API = '/archive-browser/api/';

    // ── the shell's archived-session filter ─────────────────────────────
    // Two ways in, best first:
    //
    // 1. LIVE — `@deepseek-ai/dsh-client-ui-workspace` builds its viewing store and
    //    MOUNTS IT ON ITS OWN SLOT REGISTRATION (`store: viewStore` on
    //    `sidebar.workspaces`), and `slots.entries(key)` hands those registrations
    //    back. `store.create()` returns the very instance whose
    //    `actions.setArchivedFilter(...)` the official 视图选项 → 筛选 items call —
    //    so this plugin can call the identical action: no blob editing, no reload,
    //    and the persisted copy is written by the store's own persistence.
    // 2. PERSISTED + RELOAD — the store is not a published service, so on a shell
    //    that does not hand it over the plugin merges its choice into the
    //    browser-local JSON (`dsh.workspace.view.v5`, written by
    //    `defineStore({ persist: … })` with no scope key) and asks for one reload.
    //
    // The shell's three states are 'default' (隐藏已归档), 'show' (全部对话) and
    // 'only' (仅显示已归档); this switch owns the first two and reports 'only' as
    // ON, so it never claims the list is hiding archives while the shell is
    // showing nothing else.
    const OFFICIAL_VIEW_KEY = 'dsh.workspace.view.v5';
    /** The slot whose registration carries the shell's viewing store. */
    const OFFICIAL_VIEW_SLOT = 'sidebar.workspaces';

    /** Set once the shell's live store has been found. */
    let liveFilterInstance = null;
    /** Subscriptions on that store (so the panel follows the official menu). */
    const liveFilterWatchers = new Set();

    /**
     * The shell's live viewing store, or null when this shell does not expose it.
     *
     * Everything is feature-detected and wrapped: the store is an internal detail
     * (not a published service), and a shell that changes shape must degrade to
     * path 2 rather than break the panel.
     */
    function officialFilterStore() {
      if (liveFilterInstance !== null) return liveFilterInstance;
      try {
        const slots = ctxRef.get('slots');
        if (!slots || typeof slots.entries !== 'function') return null;
        for (const entry of slots.entries(OFFICIAL_VIEW_SLOT)) {
          const handle = entry && entry.store;
          if (!handle || typeof handle.create !== 'function') continue;
          const instance = handle.create();
          if (!instance || typeof instance.getSnapshot !== 'function') continue;
          const actions = instance.actions;
          if (!actions || typeof actions.setArchivedFilter !== 'function') continue;
          liveFilterInstance = instance;
          diag('official filter store found (live path; no reload needed)');
          for (const watcher of [...liveFilterWatchers]) {
            try {
              watcher(instance);
            } catch (error) {
              /* a watcher must not break the discovery */
            }
          }
          return liveFilterInstance;
        }
      } catch (error) {
        diag('official filter store lookup failed: ' + (error && error.message ? error.message : String(error)));
      }
      return null;
    }

    /** Run `fn` against the live store, now or as soon as it is found. */
    function withOfficialFilterStore(fn) {
      const instance = officialFilterStore();
      if (instance !== null) {
        try {
          return fn(instance);
        } catch (error) {
          diag('live filter action failed: ' + (error && error.message ? error.message : String(error)));
          return undefined;
        }
      }
      liveFilterWatchers.add(fn);
      return undefined;
    }

    /** Keep the panel's switch in step with the shell, whichever way it changed. */
    function watchOfficialFilter() {
      withOfficialFilterStore((instance) => {
        if (typeof instance.subscribe !== 'function') return;
        if (instance.__abWatched === true) return;
        instance.__abWatched = true;
        instance.subscribe(() => syncVisibilitySwitch());
      });
    }

    /** The shell's current archived filter, live if possible, else persisted. */
    function readOfficialArchivedFilter() {
      const instance = officialFilterStore();
      if (instance !== null) {
        try {
          const snapshot = instance.getSnapshot();
          const filter = snapshot && snapshot.archivedFilter;
          return filter === 'show' || filter === 'only' ? filter : 'default';
        } catch (error) {
          /* fall through to the persisted copy */
        }
      }
      try {
        if (typeof localStorage === 'undefined') return 'default';
        const raw = localStorage.getItem(OFFICIAL_VIEW_KEY);
        if (raw === null || raw === '') return 'default';
        const state = JSON.parse(raw);
        const filter = state && state.archivedFilter;
        return filter === 'show' || filter === 'only' ? filter : 'default';
      } catch (error) {
        return 'default';
      }
    }

    /**
     * Merge one filter choice into the persisted workspace-view blob, preserving
     * the grouping / ordering / expansion members the shell owns.
     * @param filter - 'default' or 'show'.
     * @returns whether the write landed (false = no storage, or it refused).
     */
    function writeOfficialArchivedFilter(filter) {
      try {
        if (typeof localStorage === 'undefined') return false;
        let state = {};
        const raw = localStorage.getItem(OFFICIAL_VIEW_KEY);
        if (raw !== null && raw !== '') {
          const parsed = JSON.parse(raw);
          if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) state = parsed;
        }
        localStorage.setItem(OFFICIAL_VIEW_KEY, JSON.stringify({ ...state, archivedFilter: filter }));
        return true;
      } catch (error) {
        return false;
      }
    }

    /**
     * Ask the shell for one reload, after the switch has painted its new state.
     * The write above is what persists; this is what makes the live session list
     * honour it. Kept behind a helper so tests can fire it deterministically.
     */
    function scheduleShellReload() {
      try {
        setTimeout(() => {
          try {
            if (typeof location !== 'undefined' && location !== null && typeof location.reload === 'function') {
              location.reload();
            }
          } catch (error) {
            /* reload refused -- the choice is already persisted */
          }
        }, 220);
      } catch (error) {
        /* no timers (offline harness) -- the write still landed */
      }
    }

    let ctxRef = { get: () => undefined };

    // ── diagnostics ─────────────────────────────────────────────────────
    let diagSeq = 0;
    function diag(message) {
      diagSeq += 1;
      try {
        fetch(API + 'log', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ message: '#' + diagSeq + ' ' + message }),
        }).catch(() => {});
      } catch {
        /* diagnostics must never break the UI */
      }
    }

    async function call(method, payload) {
      const res = await fetch(API + method, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload ?? {}),
      });
      let json;
      try {
        json = await res.json();
      } catch {
        throw new Error('HTTP ' + res.status);
      }
      if (json === null || json.ok !== true) {
        throw new Error(json && json.error ? json.error.message : 'HTTP ' + res.status);
      }
      return json.value;
    }

    /** Archived rows from the client stores (no host round-trip). */
    function clientArchivedRows() {
      const sessions = ctxRef.get('sessions');
      const workspaces = ctxRef.get('workspaces');
      if (!sessions || !workspaces || !sessions.list || !workspaces.list) return null;
      const ws = workspaces.list.getSnapshot();
      const archived = ws && Array.isArray(ws.archivedSessionIds) ? ws.archivedSessionIds : null;
      if (archived === null) return null;
      const list = sessions.list.getSnapshot() || {};
      const byId = list.byId || {};
      return archived.map((id) => {
        const row = byId[id] || {};
        const titleInput = row.projectionValues && row.projectionValues.titleInput;
        const first = titleInput && titleInput.val ? titleInput.val.first : undefined;
        return {
          id,
          title: row.displayTitle || id,
          cwd: row.cwd || '',
          lastActivity: row.updatedAt,
          firstMessage: first && typeof first.text === 'string' ? first.text : '',
        };
      });
    }

    // ── vanilla DOM panel ───────────────────────────────────────────────
    let panelRoot = null;
    let listHost = null;
    let statusHost = null;
    let titleHost = null;
    let busy = false;
    // The panel's 显示已归档 switch (the one control that is not a session row).
    let visibilitySwitch = null;
    let visibilityText = null;
    // Archived-list ordering. Persisted in localStorage (best-effort) so the
    // choice survives a reload; the panel works fine when storage is absent
    // (the offline harness runs without it).
    let sortMode = loadSortMode();
    let lastSessions = null;
    let sortBtn = null;
    // Date tree state: keys are `y:<year>` / `m:<year>-<month>`. `null` means
    // "not chosen yet" — the first render expands the newest year + month only.
    const TREE_KEY = 'dsh-archive-browser.tree.v1';
    let expandedGroups = loadExpandedGroups();
    let lastOrderedSessions = [];
    // The cheap list omits per-session message counts on purpose (the shell's
    // projection cache measures different things — see archive-core). Opening a
    // session fills its row in from the detail response, so a row gains its
    // counts only after you actually look at that conversation.
    const detailMeta = new Map();

    // ── list ordering ───────────────────────────────────────────────────
    // ONE cycling button in the panel header. Ordering happens client-side: the
    // list already carries every field needed to re-order a row (lastActivity /
    // createdAt / title). The DEFAULT is most-recent-first, so the freshest
    // archived conversation is at the top the moment the panel opens.
    const SORT_MODES = [
      { key: 'recent', label: '最近活动↓', hint: '最近用过的排在前面' },
      { key: 'oldest', label: '最近活动↑', hint: '最早用过的排在前面' },
      { key: 'archive', label: '归档顺序', hint: '按你归档的先后顺序排' },
      { key: 'title', label: '标题', hint: '按标题排序' },
    ];
    // v2: the key changed when the default flipped to most-recent-first, so a
    // choice saved by the previous default cannot pin the old ordering.
    const SORT_KEY = 'dsh-archive-browser.sort.v2';

    function loadSortMode() {
      try {
        if (typeof localStorage === 'undefined') return 'recent';
        const saved = localStorage.getItem(SORT_KEY);
        return SORT_MODES.some((mode) => mode.key === saved) ? saved : 'recent';
      } catch (error) {
        return 'recent';
      }
    }

    function saveSortMode(key) {
      try {
        if (typeof localStorage !== 'undefined') localStorage.setItem(SORT_KEY, key);
      } catch (error) {
        /* persistence is best-effort -- never break the panel over it */
      }
    }

    function sortModeInfo() {
      return SORT_MODES.find((mode) => mode.key === sortMode) || SORT_MODES[0];
    }

    /** A row's activity timestamp, falling back to its creation time. */
    function activityAt(session) {
      if (typeof session.lastActivity === 'number') return session.lastActivity;
      if (typeof session.createdAt === 'number') return session.createdAt;
      return 0;
    }

    /** Order a fetched list per the active mode (archive order = untouched). */
    function orderSessions(sessions) {
      const list = sessions.slice();
      if (sortMode === 'recent') list.sort((a, b) => activityAt(b) - activityAt(a));
      else if (sortMode === 'oldest') list.sort((a, b) => activityAt(a) - activityAt(b));
      else if (sortMode === 'title') {
        list.sort((a, b) => String(a.title || '').localeCompare(String(b.title || ''), 'zh'));
      }
      return list;
    }

    function updateSortButton() {
      if (sortBtn !== null) sortBtn.textContent = '顺序：' + sortModeInfo().label;
    }

    /** Cycle to the next ordering and re-render the list we already fetched. */
    function cycleSort() {
      const at = SORT_MODES.findIndex((mode) => mode.key === sortMode);
      const next = SORT_MODES[(at + 1) % SORT_MODES.length];
      sortMode = next.key;
      saveSortMode(sortMode);
      diag('sort -> ' + sortMode);
      updateSortButton();
      if (lastSessions !== null) {
        renderRows(orderSessions(lastSessions));
        setStatus(listStatus(lastSessions, false), false);
      }
    }

    // ── date tree helpers (年份 → 月份 → 会话) ─────────────────────────────
    function loadExpandedGroups() {
      try {
        if (typeof localStorage === 'undefined') return null;
        const raw = localStorage.getItem(TREE_KEY);
        if (raw === null) return null;
        const arr = JSON.parse(raw);
        if (!Array.isArray(arr)) return null;
        return new Set(arr.filter((x) => typeof x === 'string'));
      } catch (error) {
        return null;
      }
    }

    function saveExpandedGroups() {
      try {
        if (typeof localStorage !== 'undefined' && expandedGroups !== null) {
          localStorage.setItem(TREE_KEY, JSON.stringify([...expandedGroups]));
        }
      } catch (error) {
        /* persistence is best-effort — never break the panel over it */
      }
    }

    /**
     * Bucket sessions into year → month, newest year/month first. Within a
     * month the caller's order is preserved (so the 顺序 button still decides
     * how rows inside the same month read). Unknown timestamps go last.
     */
    function groupSessionsByDate(sessions) {
      const years = new Map();
      for (const session of sessions) {
        const ts = activityAt(session);
        const d = ts > 0 ? new Date(ts) : null;
        const valid = d !== null && !Number.isNaN(d.getTime());
        const year = valid ? String(d.getFullYear()) : '未知';
        const month = valid ? String(d.getMonth() + 1).padStart(2, '0') : '00';
        if (!years.has(year)) years.set(year, { year, count: 0, months: new Map() });
        const y = years.get(year);
        y.count += 1;
        if (!y.months.has(month)) y.months.set(month, { month, sessions: [] });
        y.months.get(month).sessions.push(session);
      }
      const ordered = [...years.values()].sort((a, b) => {
        if (a.year === '未知') return 1;
        if (b.year === '未知') return -1;
        return Number(b.year) - Number(a.year);
      });
      for (const y of ordered) {
        y.months = [...y.months.values()].sort((a, b) => b.month.localeCompare(a.month));
      }
      return ordered;
    }

    function yearLabel(year) {
      return year === '未知' ? '未知日期' : year + ' 年';
    }

    function monthLabel(month) {
      return month === '00' ? '未知月份' : Number(month) + ' 月';
    }

    // ── palette: opaque + high contrast ─────────────────────────────────
    // Translucent themes (e.g. wallpaper-engine plugins) make token-derived
    // backgrounds see-through and kill readability. So the panel resolves its
    // own OPAQUE palette: detect dark/light from the frame's text color, reuse
    // the frame background only when it is already opaque, otherwise fall back
    // to a solid color. All text colors are explicit (no opacity over
    // translucent surfaces).
    function parseColor(input) {
      if (input === undefined || input === null) return null;
      const s = String(input).trim().toLowerCase();
      if (s === 'transparent' || s === 'rgba(0, 0, 0, 0)') return [0, 0, 0, 0];
      let m = /^#([0-9a-f]{3})$/.exec(s);
      if (m) return [parseInt(m[1][0] + m[1][0], 16), parseInt(m[1][1] + m[1][1], 16), parseInt(m[1][2] + m[1][2], 16), 1];
      m = /^#([0-9a-f]{6})$/.exec(s);
      if (m) return [parseInt(m[1].slice(0, 2), 16), parseInt(m[1].slice(2, 4), 16), parseInt(m[1].slice(4, 6), 16), 1];
      m = /^rgba?\(([^)]+)\)$/.exec(s);
      if (m) {
        const parts = m[1].split(/[,\s/]+/).filter((x) => x !== '').map(Number);
        if (parts.length >= 3 && parts.slice(0, 3).every((n) => !Number.isNaN(n))) {
          return [parts[0], parts[1], parts[2], parts.length > 3 ? parts[3] : 1];
        }
      }
      return null;
    }
    function relativeLuminance(rgb) {
      return (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255;
    }

    /** One resolved theme token, or null when the theme does not publish it. */
    function tokenValue(name) {
      try {
        const value = getComputedStyle(document.documentElement).getPropertyValue(name);
        const trimmed = value === undefined || value === null ? '' : String(value).trim();
        return trimmed === '' ? null : trimmed;
      } catch (error) {
        return null;
      }
    }

    /** A colour that is safe to paint a whole surface with — opaque only. */
    function opaqueColor(css, fallback) {
      const parsed = parseColor(css);
      if (parsed === null || parsed[3] < 0.99) return fallback;
      return 'rgb(' + parsed.slice(0, 3).map(Math.round).join(',') + ')';
    }

    function resolvePalette() {
      let dark = true;
      let base = null;
      try {
        const probe = document.querySelector('[data-dsh-frame]') || document.body || document.documentElement;
        const cs = getComputedStyle(probe);
        const text = parseColor(cs.color);
        if (text && text[3] > 0) dark = relativeLuminance(text) > 0.5;
        const bg = parseColor(cs.backgroundColor);
        if (bg && bg[3] >= 0.99) base = [Math.round(bg[0]), Math.round(bg[1]), Math.round(bg[2])];
      } catch {
        /* fall through to defaults */
      }
      const frameBase = base === null
        ? (dark ? 'rgb(22,23,26)' : 'rgb(252,252,254)')
        : 'rgb(' + base.join(',') + ')';
      const fallback = {
        fg: dark ? 'rgb(240,241,244)' : 'rgb(20,22,26)',
        subtle: dark ? 'rgba(240,241,244,0.72)' : 'rgba(20,22,26,0.70)',
        border: dark ? 'rgba(255,255,255,0.16)' : 'rgba(0,0,0,0.16)',
        rowBg: dark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.035)',
        hover: dark ? 'rgba(255,255,255,0.09)' : 'rgba(0,0,0,0.06)',
      };
      // Align with the shell: a dialog sits on `bg-layer-2`, its text and
      // hairlines are the alias tokens, and interactive rows light up with the
      // same hover fill the official buttons use. A translucent (wallpaper)
      // theme makes those surfaces see-through and unreadable, so the CARD keeps
      // the opaque-only rule — text, borders and hovers take the token whenever
      // the theme publishes one, and the computed palette otherwise.
      const card = opaqueColor(tokenValue('--dsw-alias-bg-layer-2'), frameBase);
      const fg = tokenValue('--dsw-alias-label-primary') || fallback.fg;
      const subtle = tokenValue('--dsw-alias-label-secondary') || fallback.subtle;
      const border = tokenValue('--dsw-alias-border-l1') || fallback.border;
      const hover = tokenValue('--dsw-alias-interactive-bg-hover') || fallback.hover;
      return {
        base: card,
        fg,
        subtle,
        border,
        rowBg: fallback.rowBg,
        btnBg: fallback.hover,
        hover,
        dark,
        // Read by the stylesheet: hover and state rules cannot live inline.
        vars:
          '--ab-base:' + card + ';--ab-fg:' + fg + ';--ab-subtle:' + subtle +
          ';--ab-border:' + border + ';--ab-row-bg:' + fallback.rowBg + ';--ab-hover:' + hover,
      };
    }

    /**
     * The panel's style map.
     *
     * Everything here reads a shell token first and only falls back to the
     * resolved palette (`p`) — the panel is a second-level surface of this shell,
     * so its metrics and colours must come from the shell's own vocabulary
     * (Modal / Button / Switch / Tag / CodeCard modules), not from a private
     * palette. The `--ab-*` variables exist for the one case tokens cannot cover:
     * a translucent wallpaper theme, where the card needs an opaque color.
     */
    function makeStyles(p) {
      const mono = 'ui-monospace,SFMono-Regular,Consolas,"Courier New",monospace';
      return {
        overlay:
          'position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;pointer-events:auto;',
        backdrop:
          'position:absolute;inset:0;pointer-events:auto;' +
          'background:var(--dsw-alias-bg-mask-1,rgba(0,0,0,' + (p.dark ? '0.62' : '0.45') + '));' +
          'backdrop-filter:var(--dsw-mask-blur,blur(6px));-webkit-backdrop-filter:var(--dsw-mask-blur,blur(6px));',
        card:
          'position:relative;display:flex;flex-direction:column;gap:12px;padding:20px 22px;' +
          'width:min(760px,calc(100vw - 48px));height:min(72vh,660px);' +
          // official panel geometry (Modal.module.css .dialog)
          'border-radius:var(--dsw-radius-panel,14px);' +
          // fully opaque so no wallpaper bleeds through
          'background-color:var(--ab-base,' + p.base + ');background-image:none;' +
          'color:var(--ab-fg,' + p.fg + ');' +
          'border:0.5px solid var(--dsw-alias-border-l3,' + p.border + ');' +
          'box-shadow:var(--dsw-elevation-prominent,0 24px 70px rgba(0,0,0,0.55));' +
          'font-size:14px;line-height:22px;pointer-events:auto;',
        header: 'display:flex;align-items:center;justify-content:space-between;gap:8px;',
        // Official list row: no box of its own, rounded hover fill (.ab-row).
        row: 'display:flex;flex-direction:column;gap:2px;padding:8px 10px;',
        rowTop: 'display:flex;align-items:baseline;justify-content:space-between;gap:8px;',
        // Official dialog title metrics (Modal.module.css .title).
        title:
          'margin:0;font-size:16px;line-height:24px;font-weight:500;' +
          'color:var(--dsw-alias-label-primary,' + p.fg + ');',
        // Sidebar/list meta scale: 12/17 in the tertiary label colour.
        meta:
          'font-size:12px;line-height:17px;' +
          'color:var(--dsw-alias-label-tertiary,' + p.subtle + ');',
        preview:
          'font-size:13px;line-height:20px;' +
          'color:var(--dsw-alias-label-secondary,' + p.subtle + ');word-break:break-word;',
        actions: 'display:flex;gap:6px;flex-wrap:wrap;margin-top:6px;',
        // Metrics/colours come from .ab-panel-btn (the official Button `.sm`
        // recipe); only the pointer is inline, because `:hover` needs the sheet.
        btn: 'cursor:pointer;',
        // The 显示已归档 group in the panel header (styling lives in the sheet).
        visibility: '',
        visibilityText: '',
        listBody: 'flex:1;overflow:auto;min-height:0;',
        status:
          'font-size:12px;line-height:17px;min-height:17px;' +
          'color:var(--dsw-alias-label-tertiary,' + p.subtle + ');',
        // ── transcript: one voice colour per role, from the shell's state tokens ──
        turnRole:
          'font-size:12px;line-height:17px;margin-bottom:2px;' +
          'color:var(--dsw-alias-label-tertiary,' + p.subtle + ');',
        turnText:
          'font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary,' + p.fg + ');' +
          'white-space:pre-wrap;word-break:break-word;',
        turnCard:
          'border-left:2px solid var(--dsw-alias-border-l2,' + p.border + ');' +
          'padding:2px 0 2px 10px;margin-bottom:10px;',
        turnCardTool:
          'border-left:2px solid var(--dsw-alias-label-tertiary,' + p.border + ');' +
          'background:var(--dsw-alias-markdown-code-block,' + p.rowBg + ');' +
          'border-radius:var(--dsw-radius-md,8px);padding:6px 10px;margin-bottom:8px;',
        barUser: 'border-left-color:var(--dsw-alias-state-business-primary,#4d6bfe);',
        barAssistant: 'border-left-color:var(--dsw-alias-state-success-primary,#2f9e44);',
        barTool: 'border-left-color:var(--dsw-alias-label-tertiary,' + p.subtle + ');',
        roleUser:
          'font-size:12px;line-height:17px;font-weight:500;margin-bottom:2px;' +
          'color:var(--dsw-alias-state-business-primary,#4d6bfe);',
        roleAssistant:
          'font-size:12px;line-height:17px;font-weight:500;margin-bottom:2px;' +
          'color:var(--dsw-alias-state-success-primary,#2f9e44);',
        roleTool:
          'font-size:12px;line-height:17px;font-weight:500;margin-bottom:2px;' +
          'color:var(--dsw-alias-label-tertiary,' + p.subtle + ');',
        toolText:
          'font-family:' + mono + ';font-size:12px;line-height:18px;' +
          'color:var(--dsw-alias-label-secondary,' + p.subtle + ');word-break:break-word;',
        legend:
          'display:flex;flex-wrap:wrap;gap:14px;font-size:12px;line-height:17px;margin-bottom:10px;' +
          'color:var(--dsw-alias-label-tertiary,' + p.subtle + ');',
        ok:
          'font-size:12px;line-height:17px;min-height:17px;' +
          'color:var(--dsw-alias-state-success-primary,#2f9e44);',
        err:
          'font-size:12px;line-height:17px;min-height:17px;' +
          'color:var(--dsw-alias-state-error-primary,#c92a2a);',
        // ── impact view ──
        // Official DisclosureRow scale: a 24px row, 13/24, tertiary.
        sectionTitle:
          'display:flex;align-items:center;gap:6px;height:24px;margin:14px 0 4px;' +
          'font-size:13px;line-height:24px;color:var(--dsw-alias-label-tertiary,' + p.subtle + ');',
        mono: 'font-family:' + mono + ';font-size:12px;line-height:18px;word-break:break-all;',
        rowLine:
          'display:flex;align-items:baseline;gap:8px;padding:6px 0;' +
          'border-bottom:0.5px solid var(--dsw-alias-border-l1,' + p.border + ');',
        // Chip geometry/palette live in .ab-chip (official Tag tones).
        badge: '',
        colorText: 'color:var(--dsw-alias-label-primary,' + p.fg + ');',
        colorMiss: 'color:var(--dsw-alias-state-error-primary,#c92a2a);',
        // Plain-language note: a left-bordered aside under each item.
        explain:
          'font-size:12px;line-height:17px;color:var(--dsw-alias-label-tertiary,' + p.subtle + ');' +
          'border-left:2px solid var(--dsw-alias-border-l1,' + p.border + ');' +
          'padding-left:8px;margin:3px 0 1px;',
      };
    }

    // ── one stylesheet: metrics, hover states, state-driven icons ────────
    // Colours stay in JS (the panel resolves an opaque palette for wallpaper
    // themes) and arrive here as the --ab-* variables; everything the shell's
    // own components define — control metrics, radii, hover fills, focus
    // handling, the on/off icon swap — lives here, because `:hover` and
    // attribute-driven swapping cannot be expressed in inline styles.
    const STYLE_ID = 'dsh-archive-browser-style';
    const PANEL_CSS = [
      // ── the floating wooden-drawer bubble entry (fixed, bottom-right) ──
      // v0.4.0: no longer injected into the shell's search row — it floats over
      // the page like a chat bubble, so it survives sidebar rail/collapse and
      // DSH upgrades that rename the search-slot classes. The drawer artwork is
      // inline SVG (wood-brown, no external assets).
      '[data-archive-browser-entry]{position:fixed;right:22px;bottom:22px;z-index:2147482000;display:block;line-height:0;' +
        'touch-action:none;user-select:none;-webkit-user-select:none}',
      '.ab-bubble{box-sizing:border-box;position:relative;display:inline-flex;align-items:center;justify-content:center;' +
        'width:62px;height:62px;padding:0;border-radius:50%;cursor:grab;' +
        'border:2px solid #5c3a1e;background:radial-gradient(circle at 32% 26%,#d9a066 0%,#a56a35 55%,#7a4b25 100%);' +
        'box-shadow:0 8px 20px rgba(60,36,12,0.38),0 2px 4px rgba(60,36,12,0.28),inset 0 1px 0 rgba(255,255,255,0.25);' +
        'transition:transform 150ms ease,box-shadow 150ms ease}',
      '.ab-bubble:hover{transform:translateY(-3px) scale(1.04);' +
        'box-shadow:0 12px 26px rgba(60,36,12,0.42),0 3px 6px rgba(60,36,12,0.3),inset 0 1px 0 rgba(255,255,255,0.28)}',
      '.ab-bubble:active{cursor:grabbing}',
      '.ab-bubble[data-dragging="true"]{cursor:grabbing;transition:none;transform:scale(1.04)}',
      '.ab-bubble[data-on="true"]{box-shadow:0 0 0 3px rgba(255,224,164,0.75),0 8px 20px rgba(60,36,12,0.4),inset 0 1px 0 rgba(255,255,255,0.25)}',
      '.ab-bubble:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid ' +
        'var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary,#5b8def));outline-offset:3px}',
      '.ab-bubble>svg{width:46px;height:46px;display:block;pointer-events:none;filter:drop-shadow(0 1px 1px rgba(40,20,5,0.35))}',
      '.ab-bubble-tip{position:absolute;right:calc(100% + 10px);top:50%;transform:translateY(-50%);' +
        'white-space:nowrap;padding:4px 10px;border-radius:999px;font-size:12px;line-height:18px;font-weight:500;' +
        'color:#fff7e8;background:rgba(74,45,20,0.94);box-shadow:0 4px 12px rgba(50,28,8,0.3);opacity:0;' +
        'pointer-events:none;transition:opacity 120ms ease,transform 120ms ease}',
      '.ab-bubble:hover .ab-bubble-tip,.ab-bubble:focus-visible .ab-bubble-tip{opacity:1;transform:translateY(-50%) translateX(-2px)}',
      // ── date tree: 年份 → 月份 → 会话行 ──
      '.ab-tree-tools{display:flex;gap:6px;align-items:center;justify-content:flex-end;margin:0 0 4px}',
      '.ab-tree-tool{box-sizing:border-box;display:inline-flex;align-items:center;height:24px;padding:0 8px;' +
        'border:0;border-radius:var(--dsw-radius-sm,6px);background:transparent;cursor:pointer;' +
        'font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary,var(--ab-subtle,currentColor))}',
      '.ab-tree-tool:hover{background:var(--dsw-alias-interactive-bg-hover,var(--ab-hover,transparent));' +
        'color:var(--dsw-alias-label-primary,var(--ab-fg,inherit))}',
      '.ab-tree-tool:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid ' +
        'var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary,currentColor));outline-offset:-2px}',
      '.ab-year{margin-top:4px}',
      '.ab-folder{box-sizing:border-box;display:flex;align-items:center;gap:8px;width:100%;padding:6px 8px;' +
        'border:0;border-radius:var(--dsw-radius-md,8px);background:transparent;text-align:left;cursor:pointer;' +
        'color:var(--dsw-alias-label-primary,var(--ab-fg,inherit));font-size:13px;line-height:20px}',
      '.ab-folder:hover{background:var(--dsw-alias-interactive-bg-hover,var(--ab-hover,transparent))}',
      '.ab-folder:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid ' +
        'var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary,currentColor));outline-offset:-2px}',
      '.ab-folder .ab-arrow{display:inline-block;width:12px;flex:none;text-align:center;font-size:9px;' +
        'color:var(--dsw-alias-label-tertiary,var(--ab-subtle,currentColor));transition:transform 120ms ease}',
      '.ab-folder[aria-expanded="true"] .ab-arrow{transform:rotate(90deg)}',
      '.ab-folder .ab-folder-name{font-weight:600;white-space:nowrap}',
      '.ab-folder .ab-folder-count{font-size:11px;line-height:17px;white-space:nowrap;' +
        'color:var(--dsw-alias-label-tertiary,var(--ab-subtle,currentColor))}',
      '.ab-year-head{background:rgba(165,106,53,0.12);margin-bottom:2px}',
      '.ab-year-children{padding-left:4px}',
      '.ab-month>.ab-folder{padding-left:16px;font-size:12px;line-height:18px}',
      '.ab-month-children{padding-left:10px}',
      // ── the panel's 显示已归档 switch ──
      // A DOM mirror of primitives' Switch.module.css: `aria-checked` drives the
      // look so the visual state can never disagree with what assistive tech reads.
      '.ab-visibility{display:flex;align-items:center;gap:6px;margin-right:4px}',
      '.ab-visibility-text{font-size:12px;line-height:18px;white-space:nowrap;' +
        'color:var(--dsw-alias-label-secondary,var(--ab-subtle,currentColor))}',
      '.ab-switch{box-sizing:border-box;position:relative;flex:0 0 auto;width:36px;height:20px;padding:2px;' +
        'border:0;border-radius:999px;background:var(--dsw-alias-border-l3,var(--ab-border,rgba(128,128,128,0.45)));' +
        'cursor:pointer}',
      '.ab-switch[aria-checked="true"]{background:var(--dsw-alias-brand-primary,#4d6bfe)}',
      '.ab-switch:disabled{cursor:default;opacity:0.5}',
      '.ab-switch:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid ' +
        'var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary,currentColor));outline-offset:2px}',
      '.ab-switch-thumb{display:block;width:16px;height:16px;border-radius:50%;' +
        'background:var(--dsw-alias-switch-thumb,#fff);transition:transform 120ms ease}',
      '.ab-switch[aria-checked="true"] .ab-switch-thumb{transform:translateX(16px);' +
        'background:var(--dsw-alias-label-primary-foreground,#fff)}',
      // ── panel surfaces ──
      // The dialog scrolls with the shell's own scrollbar tokens (the sidebar sets
      // the same pair on its root).
      '.ab-dialog{--dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2);' +
        '--dsh-scrollbar-thumb-hover:var(--dsw-alias-scrollbar-hover-l2)}',
      // One session row: official list-row behaviour — rounded hover fill, a
      // hairline separator, never a box of its own.
      '.ab-row{position:relative;border-bottom:0.5px solid var(--dsw-alias-border-l1,transparent);' +
        'border-radius:var(--dsw-radius-md,8px);transition:background 100ms ease}',
      '.ab-row:hover{background:var(--dsw-alias-interactive-bg-hover,transparent)}',
      '.ab-row:last-child{border-bottom-color:transparent}',
      // ── chips: the official Tag module (11/17, weight 500, capsule, tone tints) ──
      '.ab-chip{display:inline-flex;align-items:center;flex:0 0 auto;border-radius:999px;' +
        'padding:1px 8px;font-size:11px;line-height:17px;font-weight:500;white-space:nowrap;' +
        'color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-module-platform,transparent)}',
      '.ab-chip[data-tone="success"]{background:color-mix(in srgb, var(--dsw-alias-state-success-primary) 10%, transparent);' +
        'color:var(--dsw-alias-state-success-primary)}',
      '.ab-chip[data-tone="info"]{background:color-mix(in srgb, var(--dsw-alias-state-business-primary) 10%, transparent);' +
        'color:var(--dsw-alias-state-business-primary)}',
      '.ab-chip[data-tone="warning"]{background:color-mix(in srgb, var(--dsw-alias-state-warn-primary) 12%, transparent);' +
        'color:var(--dsw-alias-state-warn-primary)}',
      '.ab-chip[data-tone="danger"]{background:color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent);' +
        'color:var(--dsw-alias-state-error-primary)}',
      '.ab-chip[data-tone="neutral"]{background:var(--dsw-alias-bg-module-platform,var(--ab-row-bg));' +
        'color:var(--dsw-alias-label-secondary)}',
      // ── empty state: the official "glyph over text" placeholder ──
      '.ab-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;' +
        'padding:48px 16px;text-align:center;color:var(--dsw-alias-label-tertiary,var(--ab-subtle,currentColor));' +
        'font-size:13px;line-height:20px}',
      '.ab-empty svg{width:24px;height:24px;opacity:0.8}',
      // ── sticky view header: the way back must stay reachable ──
      // Both secondary views (transcript / impact report) put their
      // "← 返回列表" in this bar. It sticks to the top of the scrolling body, so a
      // long transcript never traps you at the bottom with no way out. The
      // background is the card's own opaque --ab-base (walls/glass themes are
      // exactly why it must not be translucent).
      '.ab-view-head{position:sticky;top:0;z-index:5;display:flex;align-items:center;gap:8px;' +
        'flex-wrap:nowrap;margin:0 0 8px;padding:6px 0 8px;' +
        'background:var(--ab-base,var(--dsw-alias-bg-base,Canvas));' +
        'border-bottom:1px solid var(--dsw-alias-border-l3,var(--ab-border,rgba(128,128,128,0.3)))}',
      '.ab-view-head>.ab-panel-btn{flex:none}',
      '.ab-view-head>strong{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.ab-view-head>span{flex:none}',
      // Panel controls: the official Button `.sm` + `.outline` recipe.
      '.ab-panel-btn{box-sizing:border-box;display:inline-flex;align-items:center;gap:4px;' +
        'height:28px;padding:0 10px;border-radius:var(--dsw-radius-sm,6px);' +
        'border:0.5px solid var(--dsw-alias-border-l3,var(--ab-border,rgba(128,128,128,0.4)));' +
        'background:transparent;color:var(--dsw-alias-label-primary,var(--ab-fg,inherit));' +
        'font-size:12px;line-height:18px;white-space:nowrap}',
      '.ab-panel-btn:hover{background:var(--dsw-alias-interactive-bg-hover,var(--ab-hover,transparent))}',
      '.ab-panel-btn:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid ' +
        'var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary,currentColor));outline-offset:2px}',
      // Official Button `.primary`: the filled action of a surface (Button.module.css).
      '.ab-panel-btn[data-variant="primary"]{background:var(--dsw-alias-button-primary-fill,#4d6bfe);' +
        'color:var(--dsw-alias-label-primary-foreground,#fff);border-color:transparent}',
      '.ab-panel-btn[data-variant="primary"]:hover{background:var(--dsw-alias-button-primary-hover,#3f5ce8)}',
    ].join('\n');

    /**
     * Install the stylesheet, or REFRESH it after a hot reload.
     *
     * A hot-reloaded module starts with fresh state while the previous instance's
     * <style> is still in the document — keyed by the same id, so simply skipping
     * when the id exists would leave the OLD rules in force (observed live: the
     * new entry rendered as a bare default button). So the content is replaced
     * whenever it differs, keeping exactly one node.
     */
    function ensureStyleSheet() {
      try {
        const existing = typeof document.getElementById === 'function' ? document.getElementById(STYLE_ID) : null;
        if (existing !== null && existing.textContent === PANEL_CSS) return;
        const style = existing !== null ? existing : document.createElement('style');
        style.setAttribute('id', STYLE_ID);
        style.textContent = PANEL_CSS;
        if (existing === null) {
          const host = document.head || document.body;
          if (host) host.appendChild(style);
        }
      } catch (error) {
        /* unstyled is still usable */
      }
    }

    let S = null;

    function el(tag, style, text) {
      const node = document.createElement(tag);
      if (style) node.setAttribute('style', style);
      if (text !== undefined && text !== null) node.textContent = text;
      return node;
    }

    /** Attach a stylesheet class (inline styles still win where both exist). */
    function cls(node, name) {
      node.className = name;
      return node;
    }

    function button(label, onClick, styles, variant) {
      const b = cls(el('button', (styles || '') + ';' + S.btn, label), 'ab-panel-btn');
      b.setAttribute('type', 'button');
      // Official Button hierarchy: one primary (filled) action per surface, the
      // rest outlined — see .ab-panel-btn[data-variant].
      if (variant !== undefined && variant !== null) b.setAttribute('data-variant', variant);
      b.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        try {
          onClick();
        } catch (error) {
          diag('button handler threw: ' + (error && error.message ? error.message : String(error)));
        }
      });
      return b;
    }

    /**
     * A switch, built as DOM rather than through the shell's React component: the
     * panel is native DOM by design (see the header comment), and this switch has
     * to live inside it. Markup and metrics mirror
     * `@deepseek-ai/dsh-client-ui-primitives`' Switch.module.css exactly — 36×20
     * capsule, 16px thumb, `aria-checked` drives the look — with the styling in
     * `.ab-switch` (stylesheet, so hover/focus work).
     *
     * @param checked - initial state.
     * @param onToggle - called on click; the owner re-syncs the state afterwards.
     * @param label - accessible name + tooltip.
     */
    function domSwitch(checked, onToggle, label) {
      const node = cls(el('button', null, null), 'ab-switch');
      node.setAttribute('type', 'button');
      node.setAttribute('role', 'switch');
      node.setAttribute('aria-checked', checked === true ? 'true' : 'false');
      if (label !== undefined && label !== null) {
        node.setAttribute('aria-label', label);
        node.setAttribute('title', label);
      }
      node.appendChild(cls(el('span', null, null), 'ab-switch-thumb'));
      node.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        try {
          onToggle();
        } catch (error) {
          diag('switch handler threw: ' + (error && error.message ? error.message : String(error)));
        }
      });
      return node;
    }

    /** The shell's archived filter as a short label, in its own vocabulary. */
    function visibilityLabel() {
      const filter = readOfficialArchivedFilter();
      if (filter === 'only') return '仅显示已归档';
      if (filter === 'show') return '显示已归档';
      return '隐藏已归档';
    }

    /** The full sentence the panel's switch carries as its accessible name. */
    function visibilitySentence() {
      // Say what a click actually does on THIS shell: the live store action needs
      // no reload, the persisted fallback does.
      const hint = officialFilterStore() !== null ? '点击切换' : '点击切换，会刷新页面';
      return '已归档会话在左侧列表中的显隐：当前' + visibilityLabel() + '（' + hint + '）';
    }

    /**
     * Flip the shell's archived filter from inside the panel, then re-sync the
     * switch: the write is immediate, the list follows after the reload.
     */
    function toggleVisibility() {
      toggleOfficialFilter();
      syncVisibilitySwitch();
    }

    /** Push the current filter state into the panel's switch and its label. */
    function syncVisibilitySwitch() {
      const on = readOfficialArchivedFilter() !== 'default';
      if (visibilitySwitch !== null) {
        visibilitySwitch.setAttribute('aria-checked', on ? 'true' : 'false');
        visibilitySwitch.setAttribute('aria-label', visibilitySentence());
        visibilitySwitch.setAttribute('title', visibilitySentence());
      }
      if (visibilityText !== null) visibilityText.textContent = visibilityLabel();
    }

    function setStatus(text, isError) {
      if (!statusHost || S === null) return;
      statusHost.textContent = text || '';
      statusHost.setAttribute('style', isError ? S.err : S.ok);
    }

    function setTitle(count) {
      if (!titleHost) return;
      titleHost.textContent = count ? '已归档会话（' + count + '）' : '已归档会话';
    }

    function closePanel() {
      try {
        if (panelRoot && panelRoot.parentNode) panelRoot.parentNode.removeChild(panelRoot);
      } catch {
        /* ignore */
      }
      panelRoot = null;
      sortBtn = null;
      listHost = null;
      statusHost = null;
      titleHost = null;
      visibilitySwitch = null;
      visibilityText = null;
      lastSessions = null;
      busy = false;
      notifyPanelState();
    }

    /** Open the panel when it is closed (the entry button calls this). */
    function openPanel() {
      if (panelRoot === null) buildPanel();
    }

    function togglePanel() {
      if (panelRoot) {
        diag('panel toggle -> close');
        closePanel();
        return;
      }
      diag('panel toggle -> open');
      buildPanel();
    }

    function buildPanel() {
      S = makeStyles(resolvePalette());
      ensureStyleSheet();
      // HMR safety: a hot-reloaded module starts with fresh state (panelRoot === null)
      // while the PREVIOUS instance's panel may still sit in the DOM. Without this,
      // toggling the entry after a reload stacks a second panel on top of the old one.
      try {
        const stale = document.querySelectorAll('[data-archive-browser-panel]');
        for (const node of stale) {
          if (node.parentNode) node.parentNode.removeChild(node);
        }
      } catch (error) {
        /* document stub without querySelectorAll (offline harness) — ignore */
      }
      const root = el('div', S.overlay + ';' + S.vars);
      root.setAttribute('data-archive-browser-panel', '');
      const backdrop = el('div', S.backdrop);
      backdrop.addEventListener('click', () => closePanel());

      const card = cls(el('div', S.card), 'ab-dialog');
      const header = el('div', S.header);
      titleHost = el('strong', S.title, '已归档会话');
      const headerActions = el('div', 'display:flex;gap:8px;align-items:center;');
      // 显示已归档 / 隐藏已归档 — the shell's own view filter, thrown from here.
      // It carries a visible label (this panel has the room the 36px header row
      // does not), and it goes through the shell's own store action.
      const visibility = el('div', S.visibility);
      visibilitySwitch = domSwitch(readOfficialArchivedFilter() !== 'default', () => toggleVisibility());
      visibilitySwitch.setAttribute('aria-label', visibilitySentence());
      visibilitySwitch.setAttribute('title', visibilitySentence());
      visibilityText = el('span', S.visibilityText, visibilityLabel());
      visibility.appendChild(visibilitySwitch);
      visibility.appendChild(visibilityText);
      headerActions.appendChild(visibility);
      sortBtn = button('顺序：' + sortModeInfo().label, () => {
        cycleSort();
      });
      sortBtn.setAttribute('title', '点一下换一种排序方式：归档顺序 → 最近活动↓ → 最近活动↑ → 标题');
      headerActions.appendChild(sortBtn);
      headerActions.appendChild(
        button('刷新', () => {
          refreshList();
        }),
      );
      headerActions.appendChild(
        button('关闭', () => {
          closePanel();
        }),
      );
      header.appendChild(titleHost);
      header.appendChild(headerActions);

      statusHost = el('div', S.status);
      listHost = el('div', S.listBody);

      card.appendChild(header);
      card.appendChild(statusHost);
      card.appendChild(listHost);
      root.appendChild(backdrop);
      root.appendChild(card);
      document.body.appendChild(root);

      panelRoot = root;
      notifyPanelState();
      // Follow the shell: if the user changes the filter from 视图选项 while this
      // panel is open, the switch here must not go stale.
      watchOfficialFilter();
      refreshList();
    }

    async function refreshList() {
      if (!listHost) return;
      if (busy) return;
      busy = true;
      setStatus('正在读取归档…', false);
      listHost.textContent = '';
      let sessions = null;
      let degraded = false;
      try {
        const value = await call('list');
        sessions = (value && value.sessions) || [];
        diag('list ok: ' + sessions.length + ' rows');
      } catch (error) {
        const message = error && error.message ? error.message : String(error);
        diag('list FAILED: ' + message);
        const fallback = clientArchivedRows();
        if (fallback !== null) {
          sessions = fallback;
          degraded = true;
          diag('list degraded to client source: ' + fallback.length + ' rows');
        } else {
          busy = false;
          setStatus('读取失败：' + message, true);
          return;
        }
      }
      lastSessions = sessions;
      renderRows(orderSessions(sessions));
      setTitle(sessions.length);
      updateSortButton();
      setStatus(listStatus(sessions, degraded), false);
      busy = false;
    }

    function renderRows(sessions) {
      if (!listHost) return;
      listHost.textContent = '';
      lastOrderedSessions = sessions;
      if (sessions.length === 0) {
        // Official empty placeholder: a glyph over the text, centred, tertiary.
        const empty = cls(el('div', null, null), 'ab-empty');
        empty.appendChild(cabinetIcon());
        empty.appendChild(el('div', null, '没有已归档的会话。'));
        listHost.appendChild(empty);
        return;
      }

      const groups = groupSessionsByDate(sessions);
      if (expandedGroups === null) {
        // First open: only the newest year + its newest month are open, so the
        // panel opens on the freshest conversations instead of a wall of rows.
        expandedGroups = new Set();
        const newestYear = groups[0];
        if (newestYear !== undefined) {
          expandedGroups.add('y:' + newestYear.year);
          const newestMonth = newestYear.months[0];
          if (newestMonth !== undefined) expandedGroups.add('m:' + newestYear.year + '-' + newestMonth.month);
        }
        saveExpandedGroups();
      }

      const allGroups = groups;
      const tools = cls(el('div', null, null), 'ab-tree-tools');
      const toolButton = (label, onClick) => {
        const b = cls(el('button', null, label), 'ab-tree-tool');
        b.setAttribute('type', 'button');
        b.addEventListener('click', onClick);
        return b;
      };
      tools.appendChild(toolButton('全部展开', () => {
        for (const y of allGroups) {
          expandedGroups.add('y:' + y.year);
          for (const m of y.months) expandedGroups.add('m:' + y.year + '-' + m.month);
        }
        saveExpandedGroups();
        renderRows(lastOrderedSessions);
      }));
      tools.appendChild(toolButton('全部收起', () => {
        expandedGroups = new Set();
        saveExpandedGroups();
        renderRows(lastOrderedSessions);
      }));
      listHost.appendChild(tools);

      const folderButton = (key, label, count, extraClass) => {
        const b = cls(el('button', null, null), 'ab-folder' + (extraClass ? ' ' + extraClass : ''));
        b.setAttribute('type', 'button');
        const open = expandedGroups.has(key);
        b.setAttribute('aria-expanded', open ? 'true' : 'false');
        b.appendChild(cls(el('span', null, '▶'), 'ab-arrow'));
        b.appendChild(cls(el('span', null, label), 'ab-folder-name'));
        b.appendChild(cls(el('span', null, count + ' 个会话'), 'ab-folder-count'));
        b.addEventListener('click', () => {
          if (expandedGroups.has(key)) expandedGroups.delete(key);
          else expandedGroups.add(key);
          saveExpandedGroups();
          renderRows(lastOrderedSessions);
        });
        return b;
      };

      for (const y of groups) {
        const yearKey = 'y:' + y.year;
        const yearOpen = expandedGroups.has(yearKey);
        const yearBox = cls(el('div', null, null), 'ab-year');
        yearBox.appendChild(folderButton(yearKey, yearLabel(y.year), y.count, 'ab-year-head'));
        if (yearOpen) {
          const yearChildren = cls(el('div', null, null), 'ab-year-children');
          for (const m of y.months) {
            const monthKey = 'm:' + y.year + '-' + m.month;
            const monthOpen = expandedGroups.has(monthKey);
            const monthBox = cls(el('div', null, null), 'ab-month');
            monthBox.appendChild(folderButton(monthKey, monthLabel(m.month), m.sessions.length, 'ab-month-head'));
            if (monthOpen) {
              const monthChildren = cls(el('div', null, null), 'ab-month-children');
              for (const session of m.sessions) {
                const known = detailMeta.get(session.id);
                monthChildren.appendChild(buildRow(known === undefined ? session : { ...session, ...known }));
              }
              monthBox.appendChild(monthChildren);
            }
            yearChildren.appendChild(monthBox);
          }
          yearBox.appendChild(yearChildren);
        }
        listHost.appendChild(yearBox);
      }
    }

    /** Keep one session's detail metadata so its row fills in without a re-fetch. */
    function rememberDetail(sessionId, meta) {
      if (meta === undefined || meta === null) return;
      detailMeta.set(sessionId, {
        userCount: meta.userCount,
        assistantCount: meta.assistantCount,
        firstMessage: typeof meta.firstMessage === 'string' && meta.firstMessage !== '' ? meta.firstMessage : undefined,
      });
    }

    /**
     * The list view's status line. Shared by the initial fetch and by re-sorting,
     * so the ordering hint AND the soft-load note stay put when the user cycles
     * the sort button (a stale copy here silently dropped the note).
     */
    function listStatus(sessions, degraded) {
      if (degraded) return '宿主接口不可用，已降级为客户端列表（查看/恢复仍需要宿主）';
      if (sessions.length === 0) return '没有已归档的会话。';
      const countsMissing = sessions.some(
        (session) => session.userCount === undefined && session.assistantCount === undefined,
      );
      return (
        '共 ' + sessions.length + ' 个归档会话 · 顺序：' + sortModeInfo().label +
        '（' + sortModeInfo().hint + '）' +
        (countsMissing ? ' · 轻量载入：点开某个会话才读它的内容' : '')
      );
    }

    function buildRow(session) {
      const row = cls(el('div', S.row), 'ab-row');
      const top = el('div', S.rowTop);
      top.appendChild(el('strong', S.title, session.title || '(untitled)'));
      const time = session.lastActivity || session.createdAt;
      top.appendChild(el('span', S.meta + 'white-space:nowrap;', time ? new Date(time).toLocaleString() : ''));
      row.appendChild(top);

      const parts = [];
      if (session.workspaceTitle || session.cwd) parts.push(session.workspaceTitle || session.cwd);
      if (session.userCount !== undefined || session.assistantCount !== undefined) {
        parts.push((session.userCount || 0) + ' 用户 / ' + (session.assistantCount || 0) + ' 助手');
      }
      if (session.missing) parts.push('⚠ 文件缺失');
      row.appendChild(el('div', S.meta, parts.join(' · ')));

      if (session.firstMessage) row.appendChild(el('div', S.preview, String(session.firstMessage).slice(0, 160)));

      const actions = el('div', S.actions);
      actions.appendChild(button('查看内容', () => showDetail(session.id), undefined, 'primary'));
      actions.appendChild(button('影响面', () => showImpact(session.id)));
      actions.appendChild(button('恢复到侧边栏', () => restore(session.id)));
      actions.appendChild(button('引入当前对话', () => inject(session.id)));
      actions.appendChild(button('岔出继续对话', () => forkSession(session.id)));
      row.appendChild(actions);
      return row;
    }

    async function showDetail(sessionId) {
      if (!listHost) return;
      setStatus('正在读取会话内容…', false);
      try {
        const detail = await call('read', { sessionId });
        diag('read ok: ' + detail.turnCount + ' turns');
        rememberDetail(sessionId, detail.meta);
        listHost.textContent = '';
        const meta = detail.meta || {};
        // Sticky header: "← 返回列表" stays on screen while the transcript scrolls.
        const head = cls(el('div', ''), 'ab-view-head');
        head.appendChild(
          button('← 返回列表', () => {
            refreshList();
          }),
        );
        head.appendChild(el('strong', S.title, meta.title || meta.id));
        head.appendChild(el('span', S.meta, (detail.turnCount || 0) + ' 轮' + (detail.truncated ? '（已截断）' : '')));
        listHost.appendChild(head);
        // Colour key, so the three voices explain themselves.
        const legend = el('div', S.legend);
        legend.appendChild(el('span', S.roleUser, '▎你（你说的）'));
        legend.appendChild(el('span', S.roleAssistant, '▎助手（回复）'));
        legend.appendChild(el('span', S.roleTool, '▎工具（它干的活）'));
        listHost.appendChild(legend);

        for (const turn of detail.turns || []) {
          const isTool = turn.role === 'tool';
          const isUser = turn.role === 'user';
          const card = el(
            'div',
            isTool ? S.turnCardTool + S.barTool : S.turnCard + (isUser ? S.barUser : S.barAssistant),
          );
          const roleLabel = isTool
            ? '🔧 ' + (turn.tool || '工具') + (turn.isError === true ? '（失败）' : '')
            : isUser
              ? '你'
              : '助手';
          card.appendChild(el('div', isTool ? S.roleTool : isUser ? S.roleUser : S.roleAssistant, roleLabel));
          card.appendChild(
            isTool
              ? el('div', S.toolText, turn.detail ? String(turn.detail) : String(turn.text || ''))
              : el('div', S.turnText, turn.text),
          );
          listHost.appendChild(card);
        }
        setStatus('', false);
      } catch (error) {
        const message = error && error.message ? error.message : String(error);
        diag('read FAILED: ' + message);
        setStatus('读取内容失败：' + message, true);
      }
    }

    async function restore(sessionId) {
      setStatus('正在恢复到侧边栏…', false);
      try {
        const result = await call('restore', { sessionId });
        diag('restore ok: ' + JSON.stringify(result));
        setStatus(result && result.changed ? '已恢复到侧边栏，该会话已回到左侧列表。' : '该会话本来就不在归档中。', false);
        await refreshList();
      } catch (error) {
        const message = error && error.message ? error.message : String(error);
        diag('restore FAILED: ' + message);
        setStatus('恢复失败：' + message, true);
      }
    }

    function digestFrom(detail) {
      const meta = detail.meta || {};
      const lines = ['# 归档会话：' + (meta.title || meta.id)];
      if (meta.cwd) lines.push('- 工作区：' + meta.cwd);
      if (meta.createdAt) lines.push('- 创建：' + new Date(meta.createdAt).toLocaleString());
      lines.push('');
      for (const turn of detail.turns || []) {
        if (turn.role === 'tool') continue;
        lines.push((turn.role === 'user' ? '**用户**：' : '**助手**：') + turn.text);
        lines.push('');
      }
      return lines.join('\n');
    }

    async function inject(sessionId) {
      setStatus('正在整理归档内容…', false);
      try {
        const detail = await call('read', { sessionId });
        const digest = digestFrom(detail);
        let how = null;
        try {
          const conversation = ctxRef.get('conversation');
          if (conversation) {
            if (typeof conversation.insertText === 'function') {
              conversation.insertText(digest);
              how = 'input';
            } else if (typeof conversation.setDraft === 'function') {
              conversation.setDraft(digest);
              how = 'input';
            }
          }
        } catch {
          /* fall through */
        }
        if (how === null) {
          try {
            if (typeof ctxRef.emit === 'function') {
              ctxRef.emit('slash/input-insert-text', { text: digest });
              how = 'input';
            }
          } catch {
            /* fall through */
          }
        }
        if (how === null && navigator && navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(digest);
          how = 'clipboard';
        }
        diag('inject -> ' + String(how));
        setStatus(
          how === 'input'
            ? '已把归档内容插入当前输入框。'
            : how === 'clipboard'
              ? '已复制到剪贴板，请用 Ctrl+V 粘贴到输入框。'
              : '无法自动插入，请改用「查看内容」手动复制。',
          false,
        );
      } catch (error) {
        const message = error && error.message ? error.message : String(error);
        diag('inject FAILED: ' + message);
        setStatus('引入失败：' + message, true);
      }
    }

    async function forkSession(sessionId) {
      setStatus('正在岔出新会话…', false);
      try {
        const sessions = ctxRef.get('sessions');
        if (!sessions || typeof sessions.fork !== 'function') {
          setStatus('会话服务不可用，无法岔出。', true);
          return;
        }
        const childId = await sessions.fork({ sessionId, increaseTitle: true });
        // DSH 0.3.0: sessions.open() is gone. Navigation lives on the
        // `uiWorkspace` client service (openSession); keep the old call as
        // the fallback for earlier releases.
        const uiWorkspace = ctxRef.get('uiWorkspace');
        if (uiWorkspace && typeof uiWorkspace.openSession === 'function') uiWorkspace.openSession(childId);
        else if (typeof sessions.open === 'function') sessions.open(childId);
        diag('fork ok -> ' + childId);
        setStatus('已岔出新会话：' + childId, false);
        closePanel();
      } catch (error) {
        const message = error && error.message ? error.message : String(error);
        diag('fork FAILED: ' + message);
        setStatus('岔出失败：' + message, true);
      }
    }

    // ── impact view: read-only "what did this session touch" ────────────
    const KIND_ORDER = ['install', 'clone', 'download', 'other'];
    const KIND_TITLE = { install: '安装依赖', clone: '克隆仓库', download: '下载', other: '其它' };
    // Tag tones for the same categories (official Tag palette: warning / neutral /
    // info), so a chip's meaning rides the shell's status colours.
    const KIND_TONE = { install: 'warning', clone: 'neutral', download: 'info', other: 'neutral' };

    function fmtBytes(bytes) {
      if (typeof bytes !== 'number' || !Number.isFinite(bytes)) return '';
      if (bytes < 1024) return bytes + ' B';
      if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
      return (bytes / 1048576).toFixed(2) + ' MB';
    }

    function fmtTime(ms) {
      if (typeof ms !== 'number' || !Number.isFinite(ms)) return '';
      try {
        return new Date(ms).toLocaleString();
      } catch (error) {
        return '';
      }
    }

    // ── plain-language layer ────────────────────────────────────────────
    // Every item gets a sentence generated from ITS OWN state (new vs changed,
    // still there vs gone, subagent depth) — never one canned line repeated
    // down the list. Wording stays concrete: no "artifact", "dependency",
    // "tool call", "side effect" style jargon.
    function plainFile(file) {
      const gone = file.exists === false;
      if (file.change === 'created') {
        return gone
          ? '这次对话新建的文件，但现在已经不在原来的位置了（后来被删掉或搬走了）。'
          : '这次对话新建的文件，现在还在你的电脑上。';
      }
      if (file.change === 'modified') {
        return gone
          ? '这次对话改过它的内容，但现在已经不在原来的位置了。'
          : '这次对话改过它的内容（它原本就已经存在），现在还在。';
      }
      return '没能确认它是新建还是改动 —— 这次操作没有留下结果，可能当时被中断了。';
    }

    function plainKind(kind) {
      if (kind === 'install') {
        return '这类操作会往电脑里装新的软件包。装完就留在系统里了，别的对话也可能在用，所以这里只列出来、不自动卸载。';
      }
      if (kind === 'clone') {
        return '这类操作会从网上把一个完整的代码仓库复制到本地，比较占磁盘空间。';
      }
      if (kind === 'download') {
        return '这类操作会从网上下载文件存到本地，会占磁盘空间。';
      }
      return '查看、列出、运行之类的操作，一般不会在电脑上留下长期的东西。';
    }

    function plainChild(child) {
      if (child.kind === 'fork') {
        return '这是从这段对话分出去的一条新分支（相当于从这里另开一条线继续聊）。它会正常显示在左侧的会话列表里，' +
          '不属于“看不见”的那一类。';
      }
      const who = child.depth <= 1 ? 'AI 直接派出的“临时小助手”' : '上一级小助手再派出的“下一级小助手”';
      return '这是' + who + '留下的对话记录。界面里看不到它，但它会一直占磁盘。';
    }

    /** A chip in the shell's Tag shape; the tone picks the palette (see .ab-chip). */
    function chip(text, tone) {
      const node = cls(el('span', S.badge, text), 'ab-chip');
      node.setAttribute('data-tone', tone || 'neutral');
      return node;
    }

    function renderImpact(impact) {
      if (!listHost) return;
      listHost.textContent = '';
      const meta = impact.meta || {};
      const stats = impact.stats || {};

      // Sticky header: "← 返回列表" stays on screen while the report scrolls.
      const head = cls(el('div', ''), 'ab-view-head');
      head.appendChild(button('← 返回列表', () => {
        refreshList();
      }));
      head.appendChild(el('strong', S.title, meta.title || meta.id || ''));
      listHost.appendChild(head);
      listHost.appendChild(el('div', S.explain, '这是这段对话的“影响面体检”：它在你的电脑上留下过哪些痕迹。'));
      listHost.appendChild(
        el('div', S.explain,
          '这个页面是只看不改的 —— 不会修改、也不会删除你的任何东西。文件只做三项检查：还在不在、多大、什么时候改的。'),
      );

      // ── files ──
      const files = impact.files || [];
      listHost.appendChild(el('div', S.sectionTitle, '产出 / 修改的文件（' + files.length + '）'));
      listHost.appendChild(el('div', S.explain, '下面是这次对话新建或改过的文件。留不留、要不要删，都由你来定。'));
      if (files.length === 0) listHost.appendChild(el('div', S.meta, '（这次对话没有新建或修改任何文件）'));
      for (const file of files) {
        const row = el('div', S.rowLine);
        if (file.change === 'created') row.appendChild(chip('＋新建', 'success'));
        else if (file.change === 'modified') row.appendChild(chip('～修改', 'info'));
        else row.appendChild(chip('？未知', 'neutral'));
        const body = el('div', 'flex:1;min-width:0;');
        body.appendChild(el('div', S.mono + (file.exists === false ? S.colorMiss : S.colorText), file.path || file.absolute || ''));
        const bits = [];
        if (file.exists === false) bits.push('⚠ 已不存在');
        else if (file.exists === true) bits.push('还在');
        const size = fmtBytes(file.size);
        if (size) bits.push(size);
        const when = fmtTime(file.mtime);
        if (when) bits.push(when);
        if (file.hits > 1) bits.push('本会话动过 ' + file.hits + ' 次');
        if (file.anyError) bits.push('有失败');
        if (bits.length) body.appendChild(el('div', S.meta, bits.join(' · ')));
        body.appendChild(el('div', S.explain, plainFile(file)));
        row.appendChild(body);
        listHost.appendChild(row);
      }

      // ── commands, grouped by kind ──
      const commands = impact.commands || [];
      const totalCommands = stats.commandCalls === undefined ? commands.length : stats.commandCalls;
      listHost.appendChild(el('div', S.sectionTitle, '执行过的命令（' + totalCommands + '）'));
      listHost.appendChild(el('div', S.explain, '下面是这次对话在电脑上运行过的命令行操作，按用途分了类。'));
      if (commands.length === 0) listHost.appendChild(el('div', S.meta, '（这次对话没有运行过命令行）'));
      const byKind = {};
      for (const command of commands) {
        const key = KIND_ORDER.indexOf(command.kind) >= 0 ? command.kind : 'other';
        if (byKind[key] === undefined) byKind[key] = [];
        byKind[key].push(command);
      }
      for (const kind of KIND_ORDER) {
        const list = byKind[kind];
        if (list === undefined || list.length === 0) continue;
        listHost.appendChild(
          el('div', S.meta + 'margin:8px 0 2px;font-weight:600;', KIND_TITLE[kind] + '（' + list.length + '）'),
        );
        listHost.appendChild(el('div', S.explain, plainKind(kind)));
        for (const command of list) {
          const row = el('div', S.rowLine);
          row.appendChild(chip(command.label || KIND_TITLE[kind], KIND_TONE[kind] || 'neutral'));
          const body = el('div', 'flex:1;min-width:0;');
          body.appendChild(el('div', S.mono + S.colorText, command.command || ''));
          const notes = [];
          if (command.description) notes.push('↳ ' + command.description);
          if (command.isError === true) notes.push('⚠ 该命令执行失败');
          if (notes.length) body.appendChild(el('div', S.meta, notes.join('   ')));
          row.appendChild(body);
          listHost.appendChild(row);
        }
      }

      // ── derived sessions: subagent helpers (hidden) and forks (visible) ──
      const children = impact.children || [];
      if (children.length > 0) {
        listHost.appendChild(el('div', S.sectionTitle, '派生出去的会话（' + children.length + '）'));
        listHost.appendChild(
          el('div', S.explain, 'AI 干活时派出的“小助手”，以及从这段对话分出去的“分支”，都会列在这里 —— 两者性质不一样，看下面的说明。'),
        );
        for (const child of children) {
          const row = el('div', S.rowLine);
          const badge =
            child.kind === 'fork' ? '分支' : child.depth > 1 ? '小助手 ' + child.depth + ' 级' : '小助手';
          row.appendChild(chip(badge, child.kind === 'subagent' ? 'info' : 'neutral'));
          const body = el('div', 'flex:1;min-width:0;');
          body.appendChild(el('div', S.mono + S.colorText, child.id));
          const bits = [];
          if (child.records !== undefined) bits.push(child.records + ' 条记录');
          const size = fmtBytes(child.artifactBytes);
          if (size) bits.push(size);
          const when = fmtTime(child.createdAt);
          if (when) bits.push(when);
          if (child.agentPreset) bits.push(child.agentPreset);
          if (bits.length) body.appendChild(el('div', S.meta, bits.join(' · ')));
          body.appendChild(el('div', S.explain, plainChild(child)));
          row.appendChild(body);
          listHost.appendChild(row);
        }
      }

      listHost.appendChild(
        el('div', S.explain + 'margin-top:12px;',
          '最后提醒一句：这个页面只告诉你“这段对话装过什么、下载过什么”，不会替你卸载或删除 —— ' +
          '一个软件包可能别的对话或别的程序正在用，乱删会把其它东西弄坏。'),
      );
    }

    async function showImpact(sessionId) {
      if (!listHost) return;
      setStatus('正在分析影响面（读取转录，只做只读检查）…', false);
      try {
        const impact = await call('impact', { sessionId });
        diag(
          'impact ok: files=' + impact.files.length + ' commands=' + impact.commands.length +
            ' children=' + impact.children.length,
        );
        renderImpact(impact);
        rememberDetail(sessionId, impact.meta);
        const stats = impact.stats || {};
        setStatus(
          '文件 ' + stats.files + '（新建 ' + stats.created + ' / 修改 ' + stats.modified +
            '，已不存在 ' + stats.missing + '） · 命令 ' + stats.commandCalls +
            ' · 子代理会话 ' + stats.children + (stats.truncated ? ' · 结果已截断' : ''),
          false,
        );
      } catch (error) {
        const message = error && error.message ? error.message : String(error);
        diag('impact FAILED: ' + message);
        setStatus('影响面分析失败：' + message, true);
      }
    }

    // ── the archive entry button, right of the shell's search box ───────
    // The shell keeps its workspace region in `sidebar.workspaces`, owned by
    // ui-workspace, and declares NO seat in that region's header — its only child
    // slots are the session-row ones. So the entry is mounted the way the panel
    // already is: plain DOM next to the shell's own controls.
    //
    //   [工作区 …  搜索  [🗄]  视图选项  添加]     ← 28px icon button, inserted
    //                                               right after `_searchSlot`
    //
    // It is an ENTRY, not a switch: one click opens the archived-sessions panel,
    // where the 显示已归档 / 隐藏已归档 switch lives (that switch needs a label,
    // and this 36px row has no room for one). The glyph is a filing cabinet drawn
    // in the shell's line style — the official icon set ships archive boxes but no
    // cabinet, and the 🗄 emoji is full-colour, which would not sit in a row of
    // monochrome 16px strokes.
    //
    // Plain DOM, and deliberately dependency-free: see the ACTIVATION BUDGET note
    // above apply for why nothing here may require a module.
    const ENTRY_MARKER = 'data-archive-browser-entry';
    /** Set before the shell reload; the next boot reopens the panel. */
    const REOPEN_KEY = 'dsh-archive-browser.reopen';
    /** Persisted floating-bubble position ({left,top}, viewport pixels). */
    const BUBBLE_POS_KEY = 'dsh-archive-browser.bubble.pos.v1';
    let bubbleDrag = null;
    let suppressBubbleClick = false;

    /** ui-workspace's search seat, or null while the region is unmounted/railed. */
    function searchSeat() {
      try {
        return document.querySelector('[class*="_searchSlot"]');
      } catch (error) {
        return null;
      }
    }

    /**
     * The panel's open/close state has to reach the entry button. In v3 this was a
     * React subscription; the entry is plain DOM now (see the note above apply),
     * so one hand-written sync is all it takes.
     */
    function notifyPanelState() {
      syncEntryButton();
    }

    /** Whether the last boot asked for the panel to be reopened. */
    function takeReopenFlag() {
      try {
        if (typeof localStorage === 'undefined') return false;
        if (localStorage.getItem(REOPEN_KEY) !== '1') return false;
        localStorage.removeItem(REOPEN_KEY);
        return true;
      } catch (error) {
        return false;
      }
    }

    /**
     * Flip the shell's archived filter between 全部对话（显示已归档）and the
     * default 隐藏已归档.
     *
     * Preferred path — call the shell's OWN store action, exactly what its
     * 视图选项 → 筛选 items call. Instant, and the store's persistence keeps the
     * choice. No reload, so the panel stays open and the session list re-derives
     * in place.
     *
     * Fallback path — merge the choice into the persisted blob and ask for one
     * reload (the write is what persists, the reload is what makes the live list
     * honour it). The panel was open when the switch was thrown, so that reload is
     * flagged to reopen it — otherwise flipping one switch would silently shut the
     * panel.
     * @returns the state the switch should show.
     */
    function toggleOfficialFilter() {
      const next = readOfficialArchivedFilter() === 'default' ? 'show' : 'default';
      const live = officialFilterStore();
      if (live !== null) {
        try {
          live.actions.setArchivedFilter(next);
          diag('official archived filter -> ' + next + ' (live store action; no reload)');
          return next;
        } catch (error) {
          diag('live filter action failed (' + (error && error.message ? error.message : String(error)) + '); falling back');
        }
      }
      const written = writeOfficialArchivedFilter(next);
      diag('official archived filter -> ' + next + ' (persisted write ' + (written ? 'ok' : 'FAILED') + '); reload queued');
      if (written) {
        try {
          if (typeof localStorage !== 'undefined') localStorage.setItem(REOPEN_KEY, '1');
        } catch (error) {
          /* reopening is a nicety, never a requirement */
        }
        scheduleShellReload();
      }
      return next;
    }

    /**
     * The filing cabinet, drawn as an inline SVG in the shell's icon style
     * (16px box, 1.4px stroke, currentColor) because the official icon set has no
     * cabinet and the emoji is full-colour. Built with the DOM API, not React.
     */
    function cabinetIcon() {
      const NS = 'http://www.w3.org/2000/svg';
      const make = (tag, attrs) => {
        let node;
        try {
          node = typeof document.createElementNS === 'function'
            ? document.createElementNS(NS, tag)
            : document.createElement(tag);
        } catch (error) {
          node = document.createElement(tag);
        }
        for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, String(value));
        return node;
      };
      const svg = make('svg', {
        width: 16,
        height: 16,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': 1.4,
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
        'aria-hidden': 'true',
        focusable: 'false',
      });
      svg.appendChild(make('rect', { x: 3.25, y: 1.75, width: 9.5, height: 12.5, rx: 1.5 }));
      svg.appendChild(make('path', { d: 'M3.25 6.5h9.5' }));
      svg.appendChild(make('path', { d: 'M3.25 10.25h9.5' }));
      svg.appendChild(make('path', { d: 'M6.5 4.1h3' }));
      svg.appendChild(make('path', { d: 'M6.5 8.35h3' }));
      return svg;
    }

    /**
     * The floating bubble's artwork: a wooden drawer, drawn as inline SVG.
     * Wood-brown palette; no external image, no gradient ids shared with any
     * other node (HMR swaps this whole host atomically).
     */
    function woodenDrawerIcon() {
      const NS = 'http://www.w3.org/2000/svg';
      const make = (tag, attrs) => {
        let node;
        try {
          node = typeof document.createElementNS === 'function'
            ? document.createElementNS(NS, tag)
            : document.createElement(tag);
        } catch (error) {
          node = document.createElement(tag);
        }
        for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, String(value));
        return node;
      };
      const svg = make('svg', {
        width: 46,
        height: 46,
        viewBox: '0 0 64 64',
        'aria-hidden': 'true',
        focusable: 'false',
      });
      const defs = make('defs', {});
      const gradient = (id, from, to) => {
        const g = make('linearGradient', { id, x1: '0', y1: '0', x2: '0', y2: '1' });
        g.appendChild(make('stop', { offset: '0', 'stop-color': from }));
        g.appendChild(make('stop', { offset: '1', 'stop-color': to }));
        return g;
      };
      defs.appendChild(gradient('ab-drawer-top', '#e3b077', '#b97b42'));
      defs.appendChild(gradient('ab-drawer-body', '#c08a55', '#8a5630'));
      defs.appendChild(gradient('ab-drawer-front', '#c9925c', '#9b6438'));
      defs.appendChild(gradient('ab-drawer-handle', '#f2d28e', '#c99b4e'));
      svg.appendChild(defs);
      // cabinet body + top rim
      svg.appendChild(make('rect', { x: 5, y: 13, width: 54, height: 43, rx: 7, fill: 'url(#ab-drawer-body)', stroke: '#4d2f16', 'stroke-width': 2 }));
      svg.appendChild(make('rect', { x: 5, y: 9, width: 54, height: 13, rx: 6, fill: 'url(#ab-drawer-top)', stroke: '#4d2f16', 'stroke-width': 2 }));
      // drawer front panel
      svg.appendChild(make('rect', { x: 12, y: 25, width: 40, height: 25, rx: 4, fill: 'url(#ab-drawer-front)', stroke: '#5b381c', 'stroke-width': 1.6 }));
      svg.appendChild(make('rect', { x: 15.5, y: 28.5, width: 33, height: 18, rx: 2.5, fill: 'none', stroke: '#e7b985', 'stroke-width': 1, opacity: 0.45 }));
      // wood grain
      svg.appendChild(make('path', { d: 'M19 35 C 26 32.5, 34 37.5, 45 34', fill: 'none', stroke: '#7c4d28', 'stroke-width': 1, opacity: 0.5, 'stroke-linecap': 'round' }));
      svg.appendChild(make('path', { d: 'M19 42 C 28 39.5, 37 44, 45 40.5', fill: 'none', stroke: '#7c4d28', 'stroke-width': 1, opacity: 0.42, 'stroke-linecap': 'round' }));
      // handle + its screws
      svg.appendChild(make('rect', { x: 25, y: 30, width: 14, height: 6, rx: 3, fill: 'url(#ab-drawer-handle)', stroke: '#5b381c', 'stroke-width': 1.4 }));
      svg.appendChild(make('circle', { cx: 28, cy: 33, r: 1, fill: '#5b381c' }));
      svg.appendChild(make('circle', { cx: 36, cy: 33, r: 1, fill: '#5b381c' }));
      return svg;
    }

    // ── floating bubble: drag + persisted viewport position ─────────────
    const BUBBLE_SIZE = 62;
    const BUBBLE_MARGIN = 6;
    const BUBBLE_DRAG_THRESHOLD = 5;

    function viewportSize() {
      let width = 0;
      let height = 0;
      try {
        if (typeof window !== 'undefined') {
          width = Number(window.innerWidth) || 0;
          height = Number(window.innerHeight) || 0;
        }
      } catch (error) {
        /* fall through to document */
      }
      try {
        if ((!width || !height) && typeof document !== 'undefined' && document.documentElement) {
          width = width || Number(document.documentElement.clientWidth) || 0;
          height = height || Number(document.documentElement.clientHeight) || 0;
        }
      } catch (error) {
        /* use fallbacks */
      }
      return { width: width || 1024, height: height || 768 };
    }

    /** Keep the whole bubble inside the viewport, with a small safety margin. */
    function clampBubblePosition(left, top) {
      const view = viewportSize();
      let width = BUBBLE_SIZE;
      let height = BUBBLE_SIZE;
      try {
        if (entryHost && typeof entryHost.getBoundingClientRect === 'function') {
          const r = entryHost.getBoundingClientRect();
          if (r && r.width > 0) width = r.width;
          if (r && r.height > 0) height = r.height;
        }
      } catch (error) {
        /* natural size */
      }
      const maxLeft = Math.max(BUBBLE_MARGIN, view.width - width - BUBBLE_MARGIN);
      const maxTop = Math.max(BUBBLE_MARGIN, view.height - height - BUBBLE_MARGIN);
      return {
        left: Math.min(Math.max(left, BUBBLE_MARGIN), maxLeft),
        top: Math.min(Math.max(top, BUBBLE_MARGIN), maxTop),
      };
    }

    function loadBubblePosition() {
      try {
        if (typeof localStorage === 'undefined') return null;
        const raw = localStorage.getItem(BUBBLE_POS_KEY);
        if (raw === null || raw === '') return null;
        const pos = JSON.parse(raw);
        if (pos && Number.isFinite(pos.left) && Number.isFinite(pos.top)) {
          return { left: pos.left, top: pos.top };
        }
      } catch (error) {
        /* corrupt/absent storage -> default CSS position */
      }
      return null;
    }

    function saveBubblePosition(pos) {
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem(BUBBLE_POS_KEY, JSON.stringify({ left: Math.round(pos.left), top: Math.round(pos.top) }));
        }
      } catch (error) {
        /* persistence is best-effort — drag still works for this session */
      }
    }

    /** Pin the bubble with inline left/top (overriding the CSS right/bottom). */
    function applyBubblePosition(pos) {
      if (!entryHost || !pos) return null;
      const clamped = clampBubblePosition(pos.left, pos.top);
      const left = Math.round(clamped.left);
      const top = Math.round(clamped.top);
      try {
        if (entryHost.style) {
          entryHost.style.left = left + 'px';
          entryHost.style.top = top + 'px';
          entryHost.style.right = 'auto';
          entryHost.style.bottom = 'auto';
        }
      } catch (error) {
        /* style-less DOM stub */
      }
      entryHost.setAttribute('data-bubble-pos', 'custom');
      return { left, top };
    }

    /** The entry button: a draggable floating wooden-drawer bubble; click toggles the panel. */
    function buildEntryButton() {
      const node = cls(el('button', null, null), 'ab-bubble');
      node.setAttribute('type', 'button');
      node.appendChild(woodenDrawerIcon());
      node.appendChild(cls(el('span', null, '归档会话'), 'ab-bubble-tip'));

      // Pointer Events: a press that moves >=5px becomes a drag; a smaller
      // movement still counts as a click. Position is persisted on drop.
      node.addEventListener('pointerdown', (event) => {
        if (event.button !== undefined && event.button !== 0) return;
        if (event.isPrimary === false) return;
        let rect = null;
        try {
          if (typeof node.getBoundingClientRect === 'function') rect = node.getBoundingClientRect();
        } catch (error) {
          rect = null;
        }
        let originLeft = rect && Number.isFinite(rect.left) ? rect.left : NaN;
        let originTop = rect && Number.isFinite(rect.top) ? rect.top : NaN;
        if (!Number.isFinite(originLeft) || !Number.isFinite(originTop)) {
          const view = viewportSize();
          originLeft = Number.parseFloat(entryHost && entryHost.style ? entryHost.style.left : '');
          originTop = Number.parseFloat(entryHost && entryHost.style ? entryHost.style.top : '');
          if (!Number.isFinite(originLeft)) originLeft = view.width - BUBBLE_SIZE - 22;
          if (!Number.isFinite(originTop)) originTop = view.height - BUBBLE_SIZE - 22;
        }
        bubbleDrag = {
          pointerId: event.pointerId,
          startX: event.clientX,
          startY: event.clientY,
          originLeft,
          originTop,
          moved: false,
        };
        try {
          if (typeof node.setPointerCapture === 'function' && event.pointerId !== undefined) {
            node.setPointerCapture(event.pointerId);
          }
        } catch (error) {
          /* capture is an enhancement; body-level pointermove still follows */
        }
      });

      node.addEventListener('pointermove', (event) => {
        if (bubbleDrag === null) return;
        if (bubbleDrag.pointerId !== undefined && event.pointerId !== undefined && event.pointerId !== bubbleDrag.pointerId) return;
        const dx = event.clientX - bubbleDrag.startX;
        const dy = event.clientY - bubbleDrag.startY;
        if (!bubbleDrag.moved && Math.sqrt(dx * dx + dy * dy) < BUBBLE_DRAG_THRESHOLD) return;
        bubbleDrag.moved = true;
        node.setAttribute('data-dragging', 'true');
        if (typeof event.preventDefault === 'function') event.preventDefault();
        applyBubblePosition({ left: bubbleDrag.originLeft + dx, top: bubbleDrag.originTop + dy });
      });

      const endDrag = (event) => {
        if (bubbleDrag === null) return;
        const drag = bubbleDrag;
        bubbleDrag = null;
        try {
          if (typeof node.releasePointerCapture === 'function' && drag.pointerId !== undefined) {
            node.releasePointerCapture(drag.pointerId);
          }
        } catch (error) {
          /* ignore */
        }
        node.setAttribute('data-dragging', 'false');
        if (!drag.moved) return;
        suppressBubbleClick = true;
        const left = Number.parseFloat(entryHost && entryHost.style ? entryHost.style.left : '');
        const top = Number.parseFloat(entryHost && entryHost.style ? entryHost.style.top : '');
        if (Number.isFinite(left) && Number.isFinite(top)) {
          saveBubblePosition({ left, top });
          diag('bubble dragged -> left=' + Math.round(left) + ' top=' + Math.round(top));
        }
        // The click that follows this pointerup belongs to the drag, not to
        // opening the panel. Reset on the next macrotask in case no click fires.
        try {
          setTimeout(() => {
            suppressBubbleClick = false;
          }, 0);
        } catch (error) {
          suppressBubbleClick = false;
        }
      };
      node.addEventListener('pointerup', endDrag);
      node.addEventListener('pointercancel', endDrag);

      node.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (suppressBubbleClick) {
          suppressBubbleClick = false;
          return;
        }
        try {
          togglePanel();
        } catch (error) {
          diag('entry click threw: ' + (error && error.message ? error.message : String(error)));
        }
      });
      return node;
    }

    /** Push the panel's state into the entry button (no React to re-render it). */
    function syncEntryButton() {
      if (entryButton === null) return;
      const open = panelRoot !== null;
      const label = open ? '已归档会话：关闭归档面板' : '已归档会话：打开归档面板';
      entryButton.setAttribute('data-on', open ? 'true' : 'false');
      entryButton.setAttribute('aria-expanded', open ? 'true' : 'false');
      entryButton.setAttribute('aria-label', label);
      entryButton.setAttribute('title', label);
    }

    let entryButton = null;
    let entryHost = null;

    /**
     * Report the entry's measured place, once per attach.
     *
     * The anchors are internal CSS-module suffixes, so the failure mode worth
     * seeing is a silent one: "not mounted", or "mounted but clipped / zero
     * width". Neither throws, and the UI just quietly lacks the button — so the
     * numbers go to the beacon, where they can be read without a devtools console.
     */
    function diagLayout() {
      try {
        const box = (node) => {
          if (!node || typeof node.getBoundingClientRect !== 'function') return 'n/a';
          const r = node.getBoundingClientRect();
          return [r.left, r.top, r.width, r.height].map((n) => Math.round(n)).join(',');
        };
        const display = entryHost && typeof getComputedStyle === 'function' ? getComputedStyle(entryHost).display : '?';
        const buttons = entryHost && typeof entryHost.querySelectorAll === 'function'
          ? entryHost.querySelectorAll('button').length
          : '?';
        diag(
          'layout floating entry=[' + box(entryHost) + ']' +
            ' display=' + display + ' buttons=' + buttons +
            ' position=' + (entryHost && typeof getComputedStyle === 'function'
              ? getComputedStyle(entryHost).position
              : 'fixed') +
            ' parent=' + (entryHost && entryHost.parentNode && entryHost.parentNode.tagName
              ? entryHost.parentNode.tagName
              : 'none'),
        );
      } catch (error) {
        diag('layout probe failed: ' + (error && error.message ? error.message : String(error)));
      }
    }

    /** Mount, or re-attach, the floating bubble on document.body (fixed, bottom-right). */
    function attachEntry() {
      const host = document.body;
      if (!host) return false;
      if (entryHost === null) {
        ensureStyleSheet();
        // HMR safety: a hot-reloaded module starts with fresh state while the
        // PREVIOUS instance's host may still sit in the DOM — without this, a
        // reload would stack a second bubble on top of the first.
        try {
          const stale = document.querySelectorAll('[' + ENTRY_MARKER + ']');
          for (const node of stale) {
            if (node.parentNode) node.parentNode.removeChild(node);
          }
        } catch (error) {
          /* document stub without querySelectorAll (offline harness) — ignore */
        }
        entryHost = document.createElement('div');
        entryHost.setAttribute(ENTRY_MARKER, '');
        entryButton = buildEntryButton();
        entryHost.appendChild(entryButton);
        syncEntryButton();
        diag('floating bubble entry mounted');
      }
      if (entryHost.parentNode !== host) host.appendChild(entryHost);
      // Restore the dragged position (if any) once per host. Without a saved
      // position the CSS right/bottom default keeps it at bottom-right.
      if (entryHost.getAttribute('data-bubble-restored') !== '1') {
        const saved = loadBubblePosition();
        if (saved !== null) applyBubblePosition(saved);
        entryHost.setAttribute('data-bubble-restored', '1');
      }
      // The probe reads layout, so it must run after the shell has laid the row
      // out; it is also what proves the entry is really on screen (beacon).
      try {
        setTimeout(diagLayout, 80);
      } catch (error) {
        diagLayout();
      }
      return true;
    }

    /** Keep the entry attached across shell rebuilds; returns the disposer. */
    function startEntryWatcher() {
      attachEntry();
      const onResize = () => {
        try {
          if (entryHost === null) return;
          const left = Number.parseFloat(entryHost.style ? entryHost.style.left : '');
          const top = Number.parseFloat(entryHost.style ? entryHost.style.top : '');
          if (Number.isFinite(left) && Number.isFinite(top)) applyBubblePosition({ left, top });
          else {
            const saved = loadBubblePosition();
            if (saved !== null) applyBubblePosition(saved);
          }
        } catch (error) {
          /* resizing must never throw into the shell */
        }
      };
      let resizeBound = false;
      try {
        if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
          window.addEventListener('resize', onResize);
          resizeBound = true;
        }
      } catch (error) {
        resizeBound = false;
      }
      let observer = null;
      try {
        const Observer = typeof MutationObserver !== 'undefined' ? MutationObserver : null;
        if (Observer !== null && document.body) {
          observer = new Observer(() => {
            try {
              if (entryHost !== null && entryHost.parentNode !== null) return;
              attachEntry();
            } catch (error) {
              /* the watcher must never throw into the shell */
            }
          });
          observer.observe(document.body, { childList: true, subtree: true });
        }
      } catch (error) {
        observer = null;
      }
      return () => {
        try {
          if (resizeBound && typeof window.removeEventListener === 'function') {
            window.removeEventListener('resize', onResize);
          }
        } catch (error) {
          /* ignore */
        }
        try {
          if (observer !== null) observer.disconnect();
        } catch (error) {
          /* ignore */
        }
        try {
          if (entryHost !== null && entryHost.parentNode !== null) entryHost.parentNode.removeChild(entryHost);
        } catch (error) {
          /* ignore */
        }
        entryHost = null;
        entryButton = null;
      };
    }

    // ── plugin ──────────────────────────────────────────────────────────
    //
    // ACTIVATION BUDGET — read before adding anything here.
    //
    // The shell's web boot waits for every client entry to activate and then
    // reports the ones that did not; a fresh page boot observed in the wild
    // failed with `web boot: 1 entry did not activate / dsh-archive-browser:
    // import failed`, and the timestamps pinned it: the boot's check ran at
    // 14:47:31.089 while this plugin's fiber only came up at .201 — i.e. the
    // entry existed but its fiber was still being created, so the boot counted it
    // as dead. The cause was work INSIDE apply(): resolving
    // `react-dom/client` (hundreds of KB of ReactDOM) plus a ReactDOM root and
    // its first render all happen while the fiber is still "being created".
    //
    // So apply() stays trivial and dependency-free: no `require` of anything, no
    // React, no ReactDOM — just DOM node building and one observer. That is also
    // why the entry button is plain DOM (the panel always was).
    function apply(ctx) {
      ctxRef = ctx;
      diag('apply called; reactDom=none (plain DOM entry)');
      // Warm the live filter lookup: if the shell has already mounted its viewing
      // store on the region registration, the panel's switch can read and set the
      // real thing from the first click. Cheap (one lookup, no module work) and
      // fully guarded — a miss just leaves the persisted+reload fallback in place.
      officialFilterStore();
      ctx.effect(() => {
        const stops = [startEntryWatcher()];
        // The 显示已归档 switch reloads the shell; reopen the panel the user was
        // looking at, so flipping it does not silently close it.
        if (takeReopenFlag()) {
          try {
            setTimeout(() => {
              try {
                openPanel();
              } catch (error) {
                diag('reopen failed: ' + (error && error.message ? error.message : String(error)));
              }
            }, 0);
          } catch (error) {
            openPanel();
          }
        }
        return () => {
          for (const stop of stops) {
            try {
              if (typeof stop === 'function') stop();
            } catch (error) {
              /* ignore */
            }
          }
        };
      }, 'archive-browser: archive entry');
    }

    exports.apply = apply;
    exports.inject = [];
    return exports;
  },
});
