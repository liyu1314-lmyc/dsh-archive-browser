/**
 * Client-half integration test with a fake DOM / ModuleLoader / fetch / ReactDOM.
 *
 * Runs the REAL lib/client.js (no browser) and exercises:
 *   load module -> factory -> apply(ctx) -> mount the switch strip into the fake
 *   shell DOM (immediately LEFT of the search seat)
 *   -> flip the panel switch -> panel built in document.body -> list fetched
 *   -> click "恢复到侧边栏" -> restore fetched with the right sessionId
 *   -> click "查看内容" -> read fetched -> transcript rendered
 *   -> flip the 显示已归档 switch -> the shell's own localStorage blob is merged
 *      and exactly one reload is asked for
 *   -> dispose -> strip host removed, React root unmounted
 *
 * Usage: node tests/client_harness.js
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const CLIENT = path.join(import.meta.dirname, '..', 'lib', 'client.js');

let failures = 0;
function check(label, ok, detail) {
  console.log((ok ? '  PASS ' : '  FAIL ') + label + (detail ? ' :: ' + detail : ''));
  if (!ok) failures += 1;
}

// ── fake DOM ────────────────────────────────────────────────────────────
function makeNode(tag) {
  const node = {
    tagName: String(tag).toUpperCase(),
    attributes: {},
    children: [],
    parentNode: null,
    handlers: {},
    style: {},
    setAttribute(name, value) {
      this.attributes[name] = String(value);
    },
    getAttribute(name) {
      return this.attributes[name];
    },
    addEventListener(type, fn) {
      (this.handlers[type] = this.handlers[type] || []).push(fn);
    },
    dispatch(type, event) {
      for (const fn of this.handlers[type] || []) fn(event || { preventDefault() {}, stopPropagation() {} });
    },
    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
      return child;
    },
    insertBefore(child, ref) {
      const at = ref === null || ref === undefined ? this.children.length : this.children.indexOf(ref);
      child.parentNode = this;
      this.children.splice(at < 0 ? this.children.length : at, 0, child);
      return child;
    },
    removeChild(child) {
      const i = this.children.indexOf(child);
      if (i >= 0) this.children.splice(i, 1);
      child.parentNode = null;
      return child;
    },
  };
  // The strip anchors on the shell's search seat and inserts itself before it,
  // so the fake nodes need the sibling/parent accessors the real DOM has.
  Object.defineProperty(node, 'parentElement', {
    get() {
      return node.parentNode;
    },
    enumerable: true,
  });
  Object.defineProperty(node, 'nextSibling', {
    get() {
      const parent = node.parentNode;
      if (parent === null) return null;
      const i = parent.children.indexOf(node);
      return i >= 0 && i + 1 < parent.children.length ? parent.children[i + 1] : null;
    },
    enumerable: true,
  });
  Object.defineProperty(node, 'previousSibling', {
    get() {
      const parent = node.parentNode;
      if (parent === null) return null;
      const i = parent.children.indexOf(node);
      return i > 0 ? parent.children[i - 1] : null;
    },
    enumerable: true,
  });
  // DOM-faithful textContent: assigning REPLACES the node's content, so
  // `parent.textContent = ''` really empties it. A plain property silently kept
  // the old children, which made re-renders accumulate rows here while working
  // fine in a browser (found by the list-sorting test, 2026-09-11).
  let text = '';
  Object.defineProperty(node, 'textContent', {
    get() {
      return text;
    },
    set(value) {
      text = value === undefined || value === null ? '' : String(value);
      node.children.length = 0;
    },
    enumerable: true,
  });
  return node;
}
const body = makeNode('body');
const head = makeNode('head');
// ── fake app shell ──────────────────────────────────────────────────────
// The switches anchor on ui-workspace's own search seat (`_searchSlot`, unique
// to that package) and insert themselves immediately before it, so the harness
// builds the same shape the shell renders:
//   sidebar root (`_footArea` inside) > region root > sectionHeader > searchSlot
// Keeping the shell OUT of `body` leaves `body` reserved for the panel overlay,
// exactly as in the browser — so the panel's body-child assertions still hold.
const shellRoot = makeNode('div');
const shellRegion = makeNode('div');
const sectionHeader = makeNode('div');
const searchSeat = makeNode('div');
const headerActions = makeNode('div');
const listArea = makeNode('div');
sectionHeader.setAttribute('class', '_w_sectionHeader');
searchSeat.setAttribute('class', '_w_searchSlot');
headerActions.setAttribute('class', '_w_headerActions');
sectionHeader.appendChild(searchSeat);
sectionHeader.appendChild(headerActions);
shellRegion.appendChild(sectionHeader);
shellRegion.appendChild(listArea);
const sidebarFoot = makeNode('div');
sidebarFoot.setAttribute('class', '_h_footArea');
sidebarFoot.appendChild(shellRegion);
shellRoot.appendChild(sidebarFoot);

const documentStub = {
  body,
  head,
  createElement: (tag) => makeNode(tag),
  // Enough of a selector engine for the attribute selectors the plugin uses
  // (space-separated simple attribute selectors, `[class*="…"]` included).
  querySelector: (selector) => matchIn(body, selector) || matchIn(shellRoot, selector),
  // Enough for the plugin's stale-node sweeps, which only ever use one simple
  // attribute selector (`[data-archive-browser-entry]` / `[data-archive-browser-panel]`).
  querySelectorAll: (selector) => {
    const parts = splitSelector(selector);
    const last = parts[parts.length - 1];
    return [...walk(body).slice(1), ...walk(shellRoot).slice(1)].filter((n) => matchesSimple(n, last));
  },
  getElementById: (id) => [...walk(head), ...walk(body)].find((n) => n.getAttribute('id') === id) || null,
};

/** The open panel root (the entry bubble now also lives in document.body). */
const panelNow = () =>
  body.children.find((n) => n.getAttribute && n.getAttribute('data-archive-browser-panel') !== undefined) || null;

/** Split `[a] [b="c"]` into its simple attribute selectors. */
function splitSelector(selector) {
  const parts = [];
  let depth = 0;
  let current = '';
  for (const ch of selector) {
    if (ch === '[') depth += 1;
    if (ch === ']') depth -= 1;
    if (ch === ' ' && depth === 0) {
      if (current !== '') parts.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  if (current !== '') parts.push(current);
  return parts;
}
function matchesSimple(node, simple) {
  const m = /^\[([\w-]+)(?:([*^$~|]?=)"([^"]*)")?\]$/.exec(simple);
  if (m === null) return false;
  const value = node.getAttribute(m[1]);
  if (value === undefined) return false;
  if (m[2] === undefined) return true;
  if (m[2] === '*=') return value.includes(m[3]);
  if (m[2] === '^=') return value.startsWith(m[3]);
  if (m[2] === '$=') return value.endsWith(m[3]);
  return value === m[3];
}
function matchIn(root, selector) {
  let scope = [root];
  for (const part of splitSelector(selector)) {
    const next = [];
    for (const node of scope) {
      for (const candidate of walk(node).slice(1)) {
        if (matchesSimple(candidate, part) && !next.includes(candidate)) next.push(candidate);
      }
    }
    scope = next;
    if (scope.length === 0) break;
  }
  return scope[0] === undefined ? null : scope[0];
}

function walk(node, out = []) {
  out.push(node);
  for (const c of node.children) walk(c, out);
  return out;
}
function findAll(root, predicate) {
  return walk(root).filter(predicate);
}
function textOf(node) {
  if (node === null || node === undefined) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (node.tagName === '#TEXT') return node.data;
  return (node.textContent || '') + (node.children || []).map(textOf).join('');
}
function findButton(root, label) {
  return findAll(root, (n) => n.tagName === 'BUTTON' && textOf(n).trim() === label)[0];
}
function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}
/** Run every timer the plugin queued (its DOM work and reload requests). */
function runTimers() {
  let guard = 0;
  while (timers.length > 0 && guard < 20) {
    const batch = timers.splice(0);
    for (const fn of batch) fn();
    guard += 1;
  }
}

// ── fake fetch ──────────────────────────────────────────────────────────
const calls = [];
const SESSIONS = [
  // Faithful to the host's cheap list: title / first message / timestamps only --
  // the message counts are deliberately absent and arrive with the detail view.
  { id: 'session-a', title: '会话A', workspaceTitle: 'ws', firstMessage: '第一句话A', lastActivity: 1789000000000 },
  { id: 'session-b', title: '会话B', workspaceTitle: 'ws', firstMessage: '第一句话B', lastActivity: 1789000001000 },
  // Older sessions for the date tree: different years AND months so the
  // 年份 → 月份 nesting is exercised (they start collapsed and must not leak
  // into the default "newest month" view).
  { id: 'session-old-2024', title: '旧会话2024', workspaceTitle: 'ws', firstMessage: '旧对话', lastActivity: Date.UTC(2024, 11, 15, 4, 0, 0) },
  { id: 'session-old-2025', title: '旧会话2025', workspaceTitle: 'ws', firstMessage: '旧对话', lastActivity: Date.UTC(2025, 0, 10, 4, 0, 0) },
];
const TRANSCRIPT = {
  meta: { id: 'session-a', title: '会话A', cwd: 'D:\\x', createdAt: 1789000000000, userCount: 2, assistantCount: 3 },
  turns: [
    { role: 'user', text: '你好呀' },
    { role: 'assistant', text: '你好！' },
    { role: 'tool', tool: 'pwsh', detail: 'Get-ChildItem -Force', isError: false, text: 'pwsh · Get-ChildItem -Force' },
    { role: 'tool', tool: 'read', detail: 'D:\\x\\a.md', isError: true, text: 'read · D:\\x\\a.md' },
  ],
  turnCount: 2,
  totalChars: 10,
  truncated: false,
};

const IMPACT = {
  meta: { id: 'session-a', title: '会话A', cwd: 'D:\\x' },
  files: [
    { path: 'D:\\x\\made.md', absolute: 'D:\\x\\made.md', change: 'created', tool: 'write', hits: 2, exists: true, size: 1024, mtime: 1789000000000 },
    { path: 'D:\\x\\edited.md', absolute: 'D:\\x\\edited.md', change: 'modified', tool: 'edit', hits: 1, exists: true, size: 2048, mtime: 1789000000000 },
    { path: 'D:\\x\\gone.js', absolute: 'D:\\x\\gone.js', change: 'created', tool: 'write', hits: 1, exists: false },
  ],
  commands: [
    { command: 'pip install numpy', description: '装依赖', kind: 'install', label: '安装依赖', isError: false },
    { command: 'git clone https://example.invalid/x.git', description: '', kind: 'clone', label: '克隆仓库', isError: false },
    { command: 'curl -O https://example.invalid/z.zip', description: '', kind: 'download', label: '下载', isError: false },
    { command: 'Get-ChildItem', description: '', kind: 'other', label: '其它', isError: false },
  ],
  children: [
    { id: 'sub-child-1', kind: 'subagent', depth: 1, records: 42, artifactBytes: 2048, createdAt: 1789000000000, agentPreset: 'standard' },
    { id: 'fork-child-1', kind: 'fork', depth: 1, records: 30, artifactBytes: 1024, createdAt: 1789000000000, agentPreset: 'standard' },
  ],
  stats: { fileCalls: 4, commandCalls: 4, files: 3, created: 2, modified: 1, missing: 1, children: 2, truncated: false },
};

let fetchImpl = async (url, init) => {
  const method = String(url).split('/').pop();
  calls.push({ method, body: init && init.body ? JSON.parse(init.body) : null });
  let value;
  if (method === 'list') value = { count: SESSIONS.length, sessions: SESSIONS };
  else if (method === 'read') value = TRANSCRIPT;
  else if (method === 'impact') value = IMPACT;
  else if (method === 'restore') value = { changed: true, remaining: 1 };
  else value = { logged: true };
  return { status: 200, json: async () => ({ ok: true, value }) };
};

// ── load the real client module ─────────────────────────────────────────
const src = fs.readFileSync(CLIENT, 'utf8');
let loaderDef = null;
const windowStub = {
  __ModuleLoader__: { load: (def) => { loaderDef = def; } },
  innerWidth: 1280,
  innerHeight: 800,
  listeners: {},
  addEventListener(type, fn) {
    (this.listeners[type] = this.listeners[type] || []).push(fn);
  },
  removeEventListener(type, fn) {
    const list = this.listeners[type] || [];
    const at = list.indexOf(fn);
    if (at >= 0) list.splice(at, 1);
  },
};

// ── browser stand-ins the switches touch ────────────────────────────────
// The shell's workspace-view blob exactly as client-store persists it: the
// whole state as JSON under `dsh.workspace.view.v5`.
const storage = new Map([
  ['dsh.workspace.view.v5', JSON.stringify({ groupBy: 'flat', orderBy: 'manual', archivedFilter: 'default' })],
]);
const localStorageStub = {
  getItem: (key) => (storage.has(key) ? storage.get(key) : null),
  setItem: (key, value) => {
    storage.set(key, String(value));
  },
  removeItem: (key) => {
    storage.delete(key);
  },
};
// The filter switch asks the shell for ONE reload; the harness fires it itself.
let reloads = 0;
const timers = [];

const sandbox = {
  window: windowStub,
  document: documentStub,
  fetch: (url, init) => fetchImpl(url, init),
  navigator: { clipboard: { writeText: async () => {} } },
  localStorage: localStorageStub,
  location: { reload: () => { reloads += 1; } },
  console,
  Date,
  JSON,
  Error,
  Object,
  Array,
  String,
  Number,
  Boolean,
  Promise,
  Set,
  Map,
  Math,
  setTimeout: (fn) => {
    timers.push(fn);
    return timers.length;
  },
  setImmediate,
};

vm.createContext(sandbox);
vm.runInContext(src, sandbox, { filename: 'client.js' });

console.log('=== 1) module load ===');
check('module registered via __ModuleLoader__.load', loaderDef !== null);
check('module id matches package name', loaderDef && loaderDef.id === 'dsh-archive-browser', loaderDef && loaderDef.id);

// The client half is dependency-free since v3 (activation budget — see the
// plugin's ACTIVATION BUDGET note): any require at all is a test failure.
const unexpectedRequires = [];
const exportsObj = loaderDef.factory((name) => {
  unexpectedRequires.push(name);
  throw new Error('unexpected require: ' + name);
});
check('exports.apply is a function', typeof exportsObj.apply === 'function');

// ── fake cordis ctx + slots ─────────────────────────────────────────────
let registeredComponent = null;
const slotsStub = {
  inject(_key, cb) {
    cb();
    return () => {};
  },
  register(options, component) {
    registeredComponent = component;
    return () => {};
  },
};
const workspacesStub = {
  list: {
    getSnapshot: () => ({ archivedSessionIds: ['session-a', 'session-b'] }),
    subscribe: () => () => {},
  },
};
const sessionsStub = {
  list: { getSnapshot: () => ({ byId: {}, ids: [] }) },
  fork: async () => 'session-child',
  open: () => {},
};
const ctxEffectCleanups = [];
const ctx = {
  get(name) {
    if (name === 'slots') return slotsStub;
    if (name === 'workspaces') return workspacesStub;
    if (name === 'sessions') return sessionsStub;
    return undefined;
  },
  effect(fn) {
    const cleanup = fn();
    if (typeof cleanup === 'function') ctxEffectCleanups.push(cleanup);
  },
  emit() {},
};

console.log('\n=== 2) apply: one floating wooden-drawer bubble on document.body ===');
exportsObj.apply(ctx);
const entryHost = documentStub.querySelector('[data-archive-browser-entry]');
check('the entry host exists', entryHost !== null);
check('it floats on document.body (not injected into the sidebar header)',
  entryHost !== null && entryHost.parentNode === body,
  entryHost && entryHost.parentNode && entryHost.parentNode.getAttribute('class'));
check('the shell header is left untouched (still search slot + header actions)',
  sectionHeader.children.length === 2 && sectionHeader.children[0] === searchSeat && sectionHeader.children[1] === headerActions);
check('the stylesheet went into <head>, not into the panel host',
  head.children.some((n) => n.getAttribute('id') === 'dsh-archive-browser-style') && panelNow() === null);

const entryButton = findAll(entryHost, (n) => n.tagName === 'BUTTON')[0];
check('the entry is ONE button (an entrance, not a switch)',
  findAll(entryHost, (n) => n.tagName === 'BUTTON').length === 1);
check('it is not a switch', entryButton.getAttribute('role') !== 'switch');
check('it is the round bubble (.ab-bubble) with a wooden drawer artwork',
  String(entryButton.className).includes('ab-bubble')
  && !String(entryButton.className).includes('ab-bubble-tip')
  && textOf(entryButton).includes('归档会话'));
check('the drawer artwork is inline SVG with wood-toned gradients and drawer parts',
  findAll(entryHost, (n) => n.tagName === 'SVG').length === 1
  && findAll(entryHost, (n) => n.tagName === 'RECT').length >= 4
  && findAll(entryHost, (n) => n.tagName === 'CIRCLE').length === 2
  && findAll(entryHost, (n) => n.tagName === 'LINEARGRADIENT').length === 4,
  'svg=' + findAll(entryHost, (n) => n.tagName === 'SVG').length
    + ' rect=' + findAll(entryHost, (n) => n.tagName === 'RECT').length);
check('it names itself and reports the closed state',
  String(entryButton.getAttribute('aria-label')).includes('已归档会话')
  && entryButton.getAttribute('aria-expanded') === 'false'
  && entryButton.getAttribute('data-on') === 'false',
  entryButton.getAttribute('aria-label'));
check('the client half required NOTHING (activation budget)', unexpectedRequires.length === 0,
  unexpectedRequires.join(','));

console.log('\n=== 3) click the entry -> panel built in document.body ===');
entryButton.dispatch('click');
await flush();
await flush();
check('panel attached to document.body', panelNow() !== null, 'body children=' + body.children.length);
check('the entry is a floating bubble on document.body, alongside the panel',
  entryHost.parentNode === body
  && findAll(body, (n) => n.getAttribute('data-archive-browser-entry') !== undefined).length === 1);
check('the entry button now reports the open state',
  entryButton.getAttribute('aria-expanded') === 'true' && entryButton.getAttribute('data-on') === 'true');
const panel = panelNow();
check('panel has data marker', panel.getAttribute('data-archive-browser-panel') === '');
const panelSwitch = findAll(panel, (n) => n.getAttribute('role') === 'switch')[0];
check('the panel header carries the 显示已归档 switch', panelSwitch !== undefined);
check('and it carries a visible label, which the 36px header row had no room for',
  textOf(panel).includes('隐藏已归档'), textOf(panel).slice(0, 80));
check('it starts off (the shell hides archives by default)',
  panelSwitch && panelSwitch.getAttribute('aria-checked') === 'false');
check('it explains the click in its accessible name',
  panelSwitch && String(panelSwitch.getAttribute('aria-label')).includes('会刷新页面'),
  panelSwitch && panelSwitch.getAttribute('aria-label'));
check('list request was sent', calls.some((c) => c.method === 'list'), JSON.stringify(calls.map((c) => c.method)));
check('two session rows rendered', findAll(panel, (n) => n.tagName === 'STRONG').length >= 3,
  'strong count=' + findAll(panel, (n) => n.tagName === 'STRONG').length);
check('row has 5 action buttons', ['查看内容', '影响面', '恢复到侧边栏', '引入当前对话', '岔出继续对话']
  .every((label) => findButton(panel, label) !== undefined));

console.log('\n=== 4) click 恢复到侧边栏 ===');
const restoreBtn = findButton(panel, '恢复到侧边栏');
restoreBtn.dispatch('click');
await flush();
await flush();
const restoreCall = calls.find((c) => c.method === 'restore');
check('restore request sent', restoreCall !== undefined);
check('restore used the first row id (most-recent-first default)', restoreCall && restoreCall.body && restoreCall.body.sessionId === 'session-b',
  restoreCall ? JSON.stringify(restoreCall.body) : 'none');

console.log('\n=== 5) click 查看内容 -> transcript ===');
const panel2 = panelNow();
const viewBtn = findButton(panel2, '查看内容');
viewBtn.dispatch('click');
await flush();
await flush();
const readCall = calls.find((c) => c.method === 'read');
check('read request sent', readCall !== undefined);
check('read used the right id', readCall && readCall.body && readCall.body.sessionId === 'session-b');
const allText = textOf(panelNow());
check('transcript text rendered', allText.includes('你好呀') && allText.includes('你好！'), allText.slice(0, 120));
check('transcript carries a colour legend for the three voices',
  allText.includes('▎你（你说的）') && allText.includes('▎助手（回复）') && allText.includes('▎工具（它干的活）'));
check('transcript labels the user voice as 你', allText.includes('你'));
check('transcript names the tool that ran', allText.includes('🔧 pwsh'));
check('transcript shows what the tool acted on', allText.includes('Get-ChildItem -Force'));
check('transcript marks a failed tool call', allText.includes('🔧 read（失败）'));
check('the impact/detail view keeps 返回列表 reachable',
  findButton(panelNow(), '← 返回列表') !== undefined);

console.log('\n=== 6) back to list, then click 影响面 -> read-only impact view ===');
const backBtn = findButton(panelNow(), '← 返回列表');
check('transcript view offers a back button', backBtn !== undefined);
if (backBtn) backBtn.dispatch('click');
await flush();
await flush();
check('row filled its counts in after being opened (no extra list fetch)',
  textOf(panelNow()).includes('2 用户 / 3 助手'),
  textOf(panelNow()).slice(0, 160));
const impactBtn = findButton(panelNow(), '影响面');
check('impact button exists in the row', impactBtn !== undefined);
if (impactBtn) impactBtn.dispatch('click');
await flush();
await flush();
const impactCall = calls.find((c) => c.method === 'impact');
check('impact request sent', impactCall !== undefined, JSON.stringify(calls.map((c) => c.method)));
check('impact used the right id', impactCall && impactCall.body && impactCall.body.sessionId === 'session-b');
const impactText = textOf(panelNow());
check('impact marks a created file', impactText.includes('＋新建') && impactText.includes('D:\\x\\made.md'), impactText.slice(0, 100));
check('impact marks a modified file', impactText.includes('～修改') && impactText.includes('D:\\x\\edited.md'));
check('impact flags a vanished file', impactText.includes('已不存在') && impactText.includes('D:\\x\\gone.js'));
check('impact shows size and mtime', impactText.includes('1.0 KB') && impactText.includes('2.0 KB'));
check('impact counts repeat touches', impactText.includes('本会话动过 2 次'));
check('impact groups install commands', impactText.includes('安装依赖') && impactText.includes('pip install numpy'));
check('impact groups clone commands', impactText.includes('克隆仓库') && impactText.includes('git clone'));
check('impact groups download commands', impactText.includes('下载') && impactText.includes('curl -O'));
check('impact lists a subagent child', impactText.includes('派生出去的会话') && impactText.includes('sub-child-1') && impactText.includes('小助手'));
check('impact lists a fork child', impactText.includes('分支') && impactText.includes('fork-child-1'));
check('impact states deps are not auto-removed', impactText.includes('不自动卸载') && impactText.includes('不会替你卸载或删除'));

// ── plain-language layer (one sentence per item, generated from its own state) ──
check('impact explains itself in plain words', impactText.includes('影响面体检') && impactText.includes('只看不改的'),
  impactText.slice(0, 80));
check('impact explains each created file', impactText.includes('这次对话新建的文件，现在还在你的电脑上'));
check('impact explains each modified file', impactText.includes('这次对话改过它的内容（它原本就已经存在）'));
check('impact explains each vanished file', impactText.includes('后来被删掉或搬走了'));
check('impact explains install commands', impactText.includes('装完就留在系统里了'));
check('impact explains the subagent plainly', impactText.includes('AI 直接派出的“临时小助手”留下的对话记录'));
check('impact explains the fork plainly and correctly', impactText.includes('分出去的一条新分支') && impactText.includes('正常显示在左侧的会话列表里'));

console.log('  ── rendered impact view (first 900 chars) ──');
console.log('  ' + impactText.slice(0, 900));

console.log('\n=== 7) click 关闭 removes the panel ===');
const closeBtn = findButton(panelNow(), '关闭');
closeBtn.dispatch('click');
check('panel removed from body', panelNow() === null, 'body children=' + body.children.length);
check('closing from the panel syncs the entry button back to closed',
  entryButton.getAttribute('aria-expanded') === 'false' && entryButton.getAttribute('data-on') === 'false');

console.log('\n=== 7b) floating bubble drag: moves, persists, clamps; click still works ===');
entryButton.dispatch('pointerdown', { pointerId: 1, button: 0, clientX: 1200, clientY: 720 });
entryButton.dispatch('pointermove', { pointerId: 1, clientX: 1100, clientY: 660, preventDefault() {} });
check('dragging moves the bubble via inline left/top',
  entryHost.style.left === '1096px' && entryHost.style.top === '656px',
  entryHost.style.left + ',' + entryHost.style.top);
check('dragging clears the CSS right/bottom anchor',
  entryHost.style.right === 'auto' && entryHost.style.bottom === 'auto');
check('the bubble reports dragging state while moving',
  entryButton.getAttribute('data-dragging') === 'true');
entryButton.dispatch('pointerup', { pointerId: 1, clientX: 1100, clientY: 660 });
check('drag ends with data-dragging=false', entryButton.getAttribute('data-dragging') === 'false');
check('drop persists the position to localStorage',
  storage.get('dsh-archive-browser.bubble.pos.v1') === JSON.stringify({ left: 1096, top: 656 }),
  String(storage.get('dsh-archive-browser.bubble.pos.v1')));
entryButton.dispatch('click');
check('the click generated by a drag does not open the panel', panelNow() === null);

// A tiny jitter is below the 5px drag threshold and must still be a click.
entryButton.dispatch('pointerdown', { pointerId: 2, button: 0, clientX: 1100, clientY: 660 });
entryButton.dispatch('pointermove', { pointerId: 2, clientX: 1102, clientY: 661, preventDefault() {} });
entryButton.dispatch('pointerup', { pointerId: 2, clientX: 1102, clientY: 661 });
check('sub-threshold movement leaves the position unchanged',
  entryHost.style.left === '1096px' && entryHost.style.top === '656px');
entryButton.dispatch('click');
await flush();
await flush();
check('a tiny jitter still counts as a click and opens the panel', panelNow() !== null);
findButton(panelNow(), '关闭').dispatch('click');
check('drag-test panel closed again', panelNow() === null);

// Dragging far past the top-left must clamp to the viewport margin.
entryButton.dispatch('pointerdown', { pointerId: 3, button: 0, clientX: 1100, clientY: 660 });
entryButton.dispatch('pointermove', { pointerId: 3, clientX: -500, clientY: -500, preventDefault() {} });
check('dragging past the top-left clamps inside the viewport',
  entryHost.style.left === '6px' && entryHost.style.top === '6px',
  entryHost.style.left + ',' + entryHost.style.top);
entryButton.dispatch('pointerup', { pointerId: 3, clientX: -500, clientY: -500 });
check('clamped position is what gets persisted',
  storage.get('dsh-archive-browser.bubble.pos.v1') === JSON.stringify({ left: 6, top: 6 }),
  String(storage.get('dsh-archive-browser.bubble.pos.v1')));
runTimers();

console.log('\n=== 8) sort toggle (reopen the panel first) ===');
entryButton.dispatch('click');
await flush();
await flush();
const listCallsAfterOpen = calls.filter((c) => c.method === 'list').length;
// Row titles in render order (the header's own <strong> is filtered out).
const titleSeq = () => findAll(panelNow(), (n) => n.tagName === 'STRONG')
  .map(textOf)
  .filter((t) => t === '会话A' || t === '会话B')
  .join(',');
check('default sort label is 最近活动↓', findButton(panelNow(), '顺序：最近活动↓') !== undefined);
check('default order is most-recent-first', titleSeq() === '会话B,会话A', titleSeq());

findButton(panelNow(), '顺序：最近活动↓').dispatch('click');
await flush();
check('1st click -> 最近活动↑', findButton(panelNow(), '顺序：最近活动↑') !== undefined);
check('oldest-first puts A in front', titleSeq() === '会话A,会话B', titleSeq());

findButton(panelNow(), '顺序：最近活动↑').dispatch('click');
await flush();
check('2nd click -> 归档顺序', findButton(panelNow(), '顺序：归档顺序') !== undefined);

findButton(panelNow(), '顺序：归档顺序').dispatch('click');
await flush();
check('3rd click -> 标题', findButton(panelNow(), '顺序：标题') !== undefined);

findButton(panelNow(), '顺序：标题').dispatch('click');
await flush();
check('4th click cycles back to 最近活动↓', findButton(panelNow(), '顺序：最近活动↓') !== undefined);
check('status line reports the order and the soft load',
  textOf(panelNow()).includes('顺序：最近活动↓') && textOf(panelNow()).includes('轻量载入'));
check('re-sorting does not re-fetch the list',
  calls.filter((c) => c.method === 'list').length === listCallsAfterOpen,
  'list calls=' + calls.filter((c) => c.method === 'list').length + ' (after open: ' + listCallsAfterOpen + ')');

console.log('\n=== 8b) date tree: 年份 → 月份 → 会话（可折叠） ===');
const folderByLabel = (label) =>
  findAll(panelNow(), (n) => n.tagName === 'BUTTON' && String(n.className).includes('ab-folder') && textOf(n).includes(label))[0];
const newestDate = new Date(1789000001000);
const newestYearLabel = newestDate.getFullYear() + ' 年';
const newestMonthLabel = (newestDate.getMonth() + 1) + ' 月';
const strongTexts = () => findAll(panelNow(), (n) => n.tagName === 'STRONG').map(textOf);
check('date tree renders year folders for every year (newest first)',
  findAll(panelNow(), (n) => n.tagName === 'BUTTON' && String(n.className).includes('ab-year-head')).map(textOf)
    .join('|').indexOf(newestYearLabel) >= 0
  && folderByLabel('2025 年') !== undefined && folderByLabel('2024 年') !== undefined,
  findAll(panelNow(), (n) => String(n.className).includes('ab-year-head')).map(textOf).join(' / '));
check('only the newest year starts expanded; older years start collapsed',
  folderByLabel(newestYearLabel).getAttribute('aria-expanded') === 'true'
  && folderByLabel('2025 年').getAttribute('aria-expanded') === 'false'
  && folderByLabel('2024 年').getAttribute('aria-expanded') === 'false');
check('only the newest month starts expanded',
  folderByLabel(newestMonthLabel).getAttribute('aria-expanded') === 'true');
check('collapsed older years do not render their session rows',
  strongTexts().filter((t) => t.startsWith('旧会话')).length === 0);
check('sessions inside the open month still follow the active sort', titleSeq() === '会话B,会话A', titleSeq());

findButton(panelNow(), '全部展开').dispatch('click');
check('全部展开 opens every year and month folder',
  findAll(panelNow(), (n) => n.tagName === 'BUTTON' && String(n.className).includes('ab-folder'))
    .every((n) => n.getAttribute('aria-expanded') === 'true'));
check('全部展开 renders all sessions (including older years)',
  ['会话A', '会话B', '旧会话2024', '旧会话2025'].every((t) => strongTexts().includes(t)),
  strongTexts().join(','));

folderByLabel('2025 年').dispatch('click');
check('collapsing one year hides only that year\'s rows',
  !strongTexts().includes('旧会话2025') && strongTexts().includes('旧会话2024') && strongTexts().includes('会话A'));
check('the collapsed year reports aria-expanded=false while other years stay open',
  folderByLabel('2025 年').getAttribute('aria-expanded') === 'false'
  && folderByLabel('2024 年').getAttribute('aria-expanded') === 'true');
folderByLabel('2025 年').dispatch('click');

findButton(panelNow(), '全部收起').dispatch('click');
check('全部收起 hides every session row', strongTexts().length === 1,
  strongTexts().join(','));
check('collapsed state is persisted for the next open', storage.get('dsh-archive-browser.tree.v1') === '[]',
  String(storage.get('dsh-archive-browser.tree.v1')));

folderByLabel(newestYearLabel).dispatch('click');
check('opening a year reveals its month folders, not the rows yet',
  folderByLabel(newestMonthLabel) !== undefined && !strongTexts().includes('会话A'));
folderByLabel(newestMonthLabel).dispatch('click');
check('opening a month reveals that month\'s session rows',
  strongTexts().includes('会话A') && strongTexts().includes('会话B'), strongTexts().join(','));

console.log('\n=== 9) the panel\'s 显示已归档 switch drives the shell\'s view ===');
const panelSwitchNow = () => findAll(panelNow(), (n) => n.getAttribute('role') === 'switch')[0];
const switchState = () => panelSwitchNow().getAttribute('aria-checked');
check('the switch starts off and is named for the hidden state',
  switchState() === 'false' && textOf(panelNow()).includes('隐藏已归档'));
check('the shell blob is the one the shell persists', storage.has('dsh.workspace.view.v5'));

panelSwitchNow().dispatch('click');
await flush();
const afterOn = JSON.parse(storage.get('dsh.workspace.view.v5'));
check('choosing 显示已归档 writes archivedFilter=show', afterOn.archivedFilter === 'show', storage.get('dsh.workspace.view.v5'));
check('the write MERGES into the shell blob (grouping and ordering survive)',
  afterOn.groupBy === 'flat' && afterOn.orderBy === 'manual', JSON.stringify(afterOn));
check('the switch shows ON and its label follows, without a re-render',
  switchState() === 'true' && textOf(panelNow()).includes('显示已归档'),
  textOf(panelNow()).slice(0, 60));
check('the reload is flagged so the panel reopens on the next boot',
  storage.get('dsh-archive-browser.reopen') === '1', String(storage.get('dsh-archive-browser.reopen')));
check('a shell reload was queued', timers.length >= 1, 'timers=' + timers.length);
timers.splice(0).forEach((fn) => fn());
check('the shell was asked to reload exactly once', reloads === 1, 'reloads=' + reloads);

panelSwitchNow().dispatch('click');
await flush();
check('flipping back restores 隐藏已归档',
  JSON.parse(storage.get('dsh.workspace.view.v5')).archivedFilter === 'default', storage.get('dsh.workspace.view.v5'));
check('and the label follows it back', switchState() === 'false' && textOf(panelNow()).includes('隐藏已归档'));
timers.splice(0).forEach((fn) => fn());
check('and one more reload was asked for', reloads === 2, 'reloads=' + reloads);

// The shell may already be sitting on 仅显示已归档 — that is still "showing
// archives", so a freshly built panel must read ON and name that state honestly.
// Rebuild it the way a user would: close and reopen through the entry button.
storage.set('dsh.workspace.view.v5', JSON.stringify({ archivedFilter: 'only', orderBy: 'manual' }));
entryButton.dispatch('click');
await flush();
entryButton.dispatch('click');
await flush();
check('仅显示已归档 reads as ON', switchState() === 'true', switchState());
check('and the label names the third state', textOf(panelNow()).includes('仅显示已归档'),
  textOf(panelNow()).slice(0, 60));
storage.set('dsh.workspace.view.v5', JSON.stringify({ groupBy: 'flat', orderBy: 'manual', archivedFilter: 'default' }));
entryButton.dispatch('click');
await flush();

console.log('\n=== 10) floating entry is independent of the shell search slot ===');
// The bubble no longer anchors on the shell's search slot, so a renamed class
// (or a collapsed rail) must not stop it mounting — and a fresh apply must
// still replace the previous bubble instead of stacking a second one.
searchSeat.setAttribute('class', '_w_somethingElse');
storage.delete('dsh-archive-browser.reopen');
const seatless = loaderDef.factory((name) => {
  throw new Error('unexpected require: ' + name);
});
let seatlessThrew = false;
try {
  seatless.apply(ctx);
} catch (error) {
  seatlessThrew = true;
}
runTimers();
check('apply did not throw without the search slot', seatlessThrew === false);
check('the floating bubble still mounts, replacing the previous one',
  documentStub.querySelectorAll('[data-archive-browser-entry]').length === 1,
  'entries=' + documentStub.querySelectorAll('[data-archive-browser-entry]').length);
check('the bubble is a document.body child, not inside the header',
  documentStub.querySelector('[data-archive-browser-entry]').parentNode === body);
searchSeat.setAttribute('class', '_w_searchSlot');

console.log('\n=== 11) a flagged boot reopens the panel by itself ===');
storage.set('dsh-archive-browser.reopen', '1');
const reopened = loaderDef.factory((name) => {
  throw new Error('unexpected require: ' + name);
});
reopened.apply(ctx);
check('the flag is consumed', storage.has('dsh-archive-browser.reopen') === false);
runTimers();
await flush();
check('the stale host was replaced, not stacked',
  documentStub.querySelectorAll('[data-archive-browser-entry]').length === 1,
  'entries=' + documentStub.querySelectorAll('[data-archive-browser-entry]').length);
check('the fresh entry is mounted on document.body as a floating bubble',
  documentStub.querySelector('[data-archive-browser-entry]').parentNode === body);
check('the dragged position survives a fresh apply (restored from localStorage)',
  documentStub.querySelector('[data-archive-browser-entry]').style.left === '6px'
  && documentStub.querySelector('[data-archive-browser-entry]').style.top === '6px',
  documentStub.querySelector('[data-archive-browser-entry]').style.left + ','
    + documentStub.querySelector('[data-archive-browser-entry]').style.top);
check('and the panel came back on its own', panelNow() !== null, 'body children=' + body.children.length);

console.log('\n=== 12) dispose removes the entry ===');
const lastEntryHost = documentStub.querySelector('[data-archive-browser-entry]');
ctxEffectCleanups[ctxEffectCleanups.length - 1]();
check('the entry host left document.body', lastEntryHost.parentNode === null, String(lastEntryHost.parentNode));
check('no entry is left behind', documentStub.querySelector('[data-archive-browser-entry]') === null);

console.log('\n=== 13) live path: borrow the shell\'s own filter store (no reload) ===');
// Stand in for @deepseek-ai/dsh-client-ui-workspace: it mounts its viewing store on
// the `sidebar.workspaces` registration, and `slots.entries()` hands it back.
while (body.children.length > 0) body.removeChild(body.children[0]);
const liveFilter = { value: 'default', watchers: [] };
const liveStore = {
  actions: {
    setArchivedFilter: (value) => {
      liveFilter.value = value;
      for (const watcher of [...liveFilter.watchers]) watcher();
    },
  },
  getSnapshot: () => ({ archivedFilter: liveFilter.value }),
  subscribe: (fn) => {
    liveFilter.watchers.push(fn);
  },
};
const liveSlots = {
  entries: (key) => (key === 'sidebar.workspaces' ? [{ store: { create: () => liveStore } }] : []),
  inject: (_key, cb) => {
    cb();
    return () => {};
  },
  register: () => () => {},
};
const liveCtx = {
  ...ctx,
  get: (name) => (name === 'slots' ? liveSlots : ctx.get(name)),
};
const reloadsBeforeLive = reloads;
const liveExports = loaderDef.factory((name) => {
  throw new Error('unexpected require: ' + name);
});
liveExports.apply(liveCtx);
const liveButton = findAll(documentStub.querySelector('[data-archive-browser-entry]'), (n) => n.tagName === 'BUTTON')[0];
liveButton.dispatch('click');
await flush();
await flush();
check('the panel opened', panelNow() !== null, 'body children=' + body.children.length);
const liveSwitch = findAll(panelNow(), (n) => n.getAttribute('role') === 'switch')[0];
check('the switch starts off in this instance too', liveSwitch.getAttribute('aria-checked') === 'false');
check('and it does NOT promise a reload (this shell takes the live path)',
  String(liveSwitch.getAttribute('aria-label')).includes('点击切换')
  && !String(liveSwitch.getAttribute('aria-label')).includes('刷新页面'),
  liveSwitch.getAttribute('aria-label'));

liveSwitch.dispatch('click');
await flush();
check('the shell\'s OWN store action was called (same call the official menu makes)',
  liveFilter.value === 'show', liveFilter.value);
check('the switch follows it, live', liveSwitch.getAttribute('aria-checked') === 'true'
  && textOf(panelNow()).includes('显示已归档'));
check('NO reload was asked for', (() => {
  timers.splice(0).forEach((fn) => fn());
  return reloads === reloadsBeforeLive;
})(), 'reloads=' + reloads + ' (before ' + reloadsBeforeLive + ')');
check('and no reopen flag was written (nothing is being reloaded)',
  storage.has('dsh-archive-browser.reopen') === false, String(storage.get('dsh-archive-browser.reopen')));
check('the persisted blob was left to the store\'s own persistence',
  JSON.parse(storage.get('dsh.workspace.view.v5')).archivedFilter === 'default',
  storage.get('dsh.workspace.view.v5'));

// A change made from the official 视图选项 menu must not leave this switch stale.
liveFilter.value = 'only';
for (const watcher of [...liveFilter.watchers]) watcher();
check('the official menu changing the filter updates this switch, live',
  liveSwitch.getAttribute('aria-checked') === 'true' && textOf(panelNow()).includes('仅显示已归档'),
  textOf(panelNow()).slice(0, 60));

console.log('\n' + (failures === 0 ? 'ALL CLIENT-HARNESS CHECKS PASSED' : failures + ' CHECK(S) FAILED'));
process.exit(failures === 0 ? 0 : 1);
