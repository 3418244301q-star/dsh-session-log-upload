/**
 * Client 半场离线验证（DSH 0.4.0-rc.1 的 settings.general.group.data.item 插槽）：
 * 不打开浏览器，把 client.js 塞进假的 __ModuleLoader__ 与极简 React 里跑。
 *
 *   node tools/check-client.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SOURCE = fs.readFileSync(path.join(HERE, '..', 'client.js'), 'utf8');

const results = [];
function check(label, pass, detail = '') {
  results.push({ label, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${label}${detail ? `  — ${detail}` : ''}`);
}

/* ── 极简 React：持久 hook 槽 + 不执行副作用（只记录依赖与清理函数） ── */
let hookSlots = [];
let hookIndex = 0;
let dirty = false;
let rendered = null;
let stateValue = { enabled: false, mode: 'deferred' };
let stateWritable = true;

const React = {
  createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
  useState(initial) {
    const slot = hookIndex++;
    if (!(slot in hookSlots)) hookSlots[slot] = initial;
    return [hookSlots[slot], (next) => {
      const value = typeof next === 'function' ? next(hookSlots[slot]) : next;
      hookSlots[slot] = value;
      dirty = true;
    }];
  },
  useRef(initial) {
    const slot = hookIndex++;
    if (!(slot in hookSlots)) hookSlots[slot] = { current: initial };
    return hookSlots[slot];
  },
  useEffect(effect, deps) {
    const slot = hookIndex++;
    hookSlots[slot] = { effect, deps };
  },
  Fragment: Symbol.for('react.fragment'),
};

/** 从 client.js 里取出真实 zh 文案表，保证断言的文案与实现一致。 */
const ZH = (() => {
  const head = SOURCE.indexOf('const zh = {');
  const open = SOURCE.indexOf('{', head);
  const close = SOURCE.indexOf('\n    };', open);
  return new Function('return {' + SOURCE.slice(open + 1, close) + '};')();
})();
const EN = (() => {
  const head = SOURCE.indexOf('const en = {');
  const open = SOURCE.indexOf('{', head);
  const close = SOURCE.indexOf('\n    };', open);
  return new Function('return {' + SOURCE.slice(open + 1, close) + '};')();
})();

let spec = null;
const requiredNames = new Set();
globalThis.window = {
  __ModuleLoader__: {
    load(value) { spec = value; },
  },
};
const headWrites = [];
globalThis.document = {
  head: { appendChild() { headWrites.push('append'); } },
  querySelector() { return null; },
  createElement() { return {}; },
  addEventListener() {},
  removeEventListener() {},
};
new Function('window', SOURCE)(globalThis.window);

check('module loader id equals package name', spec?.id === 'dsh-session-log-upload', spec?.id);

function flatText(node, out = []) {
  if (typeof node === 'string') out.push(node);
  else if (Array.isArray(node)) node.forEach((child) => flatText(child, out));
  else if (node && typeof node === 'object') flatText(node.children ?? [], out);
  return out;
}

/** 把函数型节点展开成可检查的树，同时模拟重渲染。 */
function expand(node, depth = 0) {
  if (!node || typeof node !== 'object') return node;
  if (typeof node.type === 'function' && depth < 10) {
    return expand(node.type({ ...node.props, children: node.children }), depth + 1);
  }
  return { ...node, children: expandChildren(node.children, depth) };
}
function expandChildren(list, depth) {
  const out = [];
  for (const child of list ?? []) {
    if (Array.isArray(child)) out.push(...expandChildren(child, depth));
    else out.push(expand(child, depth));
  }
  return out;
}
function findBy(node, predicate, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (predicate(node)) out.push(node);
  for (const child of node.children ?? []) findBy(child, predicate, out);
  return out;
}
function collectText(node, out = []) {
  if (node === null || node === undefined || typeof node === 'boolean') return out;
  if (typeof node === 'string' || typeof node === 'number') {
    out.push(String(node));
    return out;
  }
  for (const child of node.children ?? []) collectText(child, out);
  return out;
}

const PERMISSIONS = ['slots', 'locale', 'configForms'];
check('client injects slots/locale/configForms', JSON.stringify(mod().inject) === JSON.stringify(PERMISSIONS), JSON.stringify(mod().inject));
function mod() {
  return spec.factory((name) => {
    requiredNames.add(name);
    if (name === 'react') return React;
    throw new Error(`unexpected require: ${name}`);
  });
}

let writes = [];
let failOn = null;
let denyOn = null;
const form = {
  set: async (key, value) => {
    if (failOn === key) throw new Error(`refused: ${key}`);
    if (denyOn === key) return false;
    writes.push([key, value]);
    return true;
  },
};

const SLOT = 'settings.general.group.data.item';
const bySlot = new Map();
const injectedInto = [];
let servedFor = null;
let registered = mod().apply;
const moduleApi = mod();

const ctx = {
  effect(fn) {
    const dispose = fn();
    return typeof dispose === 'function' ? dispose : () => {};
  },
  locale: { register: () => () => {} },
  configForms: {
    get: () => form,
    whileServed: (namespaces, provide) => {
      servedFor = namespaces;
      return provide() ?? (() => {});
    },
  },
  slots: {
    inject: (name, register) => {
      injectedInto.push(name);
      const dispose = register();
      return typeof dispose === 'function' ? dispose : () => {};
    },
    register: (options, component) => {
      bySlot.set(options.name, { options, component });
      if (options.name === SLOT) registered = { options, component };
      return () => {};
    },
  },
};

moduleApi.apply(ctx);
check('factory requires only react (no Harness Client package)', requiredNames.size === 1 && requiredNames.has('react'), JSON.stringify([...requiredNames]));
check('waits for the Host config to be served', servedFor?.[0] === 'dsh-session-log-upload', JSON.stringify(servedFor));
check('registers only the 0.3 data-group slot', JSON.stringify(injectedInto) === JSON.stringify([SLOT]) && bySlot.size === 1, JSON.stringify(injectedInto));
check('row id is the package namespace', registered?.options.id === 'dsh-session-log-upload', registered?.options.id);
check('row sits right below the official row (order 91)', registered?.options.order === 91, String(registered?.options.order));

const face = registered.options.inject();
check('face exposes hooks.config bound to the Host form', face.hooks?.config === form, JSON.stringify(Object.keys(face.hooks ?? {})));

function propsFor() {
  return {
    useConfig: (selector) => selector({ value: stateValue, status: 'ready', writable: stateWritable }),
    setMode: face.setMode,
    setEnabled: face.setEnabled,
    t: (key) => ZH[key] ?? key,
  };
}
function renderTree() {
  for (let pass = 0; pass < 12; pass += 1) {
    hookIndex = 0;
    dirty = false;
    rendered = expand(registered.component(propsFor()));
    if (!dirty) return rendered;
  }
  throw new Error('render did not settle');
}
function mount(nextState = {}, options = {}) {
  hookSlots = [];
  stateValue = { enabled: false, mode: 'deferred', ...nextState };
  stateWritable = options.writable !== false;
  return renderTree();
}
function rerender(nextState, options = {}) {
  if (nextState !== undefined) stateValue = { ...stateValue, ...nextState };
  if (options.writable !== undefined) stateWritable = options.writable;
  return renderTree();
}
function nodeByClass(tree, className) {
  return findBy(tree, (node) => node.props?.className === className)[0];
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/* 关闭状态渲染 */
{
  const tree = mount({ enabled: true, mode: 'deferred' });
  const texts = collectText(tree);
  check('renders the title', texts.includes(ZH.title), texts.join('|'));
  const expectedDesc = ZH.descDeferred.replace('{idle}', ZH.idleMinutes.replace('{n}', '10'));
  check('renders the dynamic deferred description', texts.includes(expectedDesc), texts.join('|'));
  const natives = findBy(tree, (n) => n.type === 'select' || (n.type === 'input' && n.props?.type === 'checkbox'));
  check('no native select/checkbox in the row', natives.length === 0, `found=${natives.length}`);
  const trigger = findBy(tree, (n) => n.type === 'button' && n.props?.['aria-haspopup'] === 'listbox')[0];
  check('renders the themed dropdown trigger', Boolean(trigger));
  check('trigger shows the current mode', collectText(trigger).includes(ZH.modeDeferred), collectText(trigger).join('|'));
  check('trigger is wired to its listbox', trigger?.props?.['aria-controls'] === 'dsh-session-log-upload-mode-list');
  const toggle = findBy(tree, (n) => n.type === 'button' && n.props?.role === 'switch')[0];
  check('renders the themed switch', Boolean(toggle));
  check('switch reflects the enabled state', toggle?.props?.['aria-checked'] === true);
  const style = findBy(tree, (n) => n.type === 'style')[0];
  check('style is rendered inside the component tree, not document.head',
    style?.props?.['data-plugin-css'] === 'dsh-session-log-upload/SettingsRow.module.css'
      && /\.sla-row/.test(style?.props?.dangerouslySetInnerHTML?.__html ?? '') && headWrites.length === 0,
    `headWrites=${headWrites.length}`);
}

/* idleDelayMs 动态文案 */
{
  const twoMinutes = mount({ enabled: true, mode: 'deferred', idleDelayMs: 120000 });
  check('deferred description follows configured idleDelayMs (minutes)',
    collectText(twoMinutes).includes(ZH.descDeferred.replace('{idle}', ZH.idleMinutes.replace('{n}', '2'))),
    collectText(twoMinutes).join('|'));
  const seconds = mount({ enabled: true, mode: 'deferred', idleDelayMs: 45000 });
  check('deferred description follows configured idleDelayMs (seconds)',
    collectText(seconds).includes(ZH.descDeferred.replace('{idle}', ZH.idleSeconds.replace('{n}', '45'))),
    collectText(seconds).join('|'));
}

/* 展开下拉：无障碍属性 + 切档写配置 */
{
  const tree = mount({ enabled: true, mode: 'deferred' });
  findBy(tree, (n) => n.type === 'button' && n.props?.['aria-haspopup'] === 'listbox')[0].props.onClick();
  const opened = rerender();
  const menu = findBy(opened, (n) => n.type === 'ul' && n.props?.role === 'listbox')[0];
  check('opens a themed popup instead of a native menu', Boolean(menu));
  const options = findBy(menu ?? { children: [] }, (n) => n.props?.role === 'option');
  check('popup offers all three modes', options.length === 3, options.map((o) => o.props?.key).join(','));
  check('current mode is ticked', options.filter((o) => o.props?.['aria-selected'] === true).length === 1);
  check('options carry the localized labels', collectText(menu).join('|').includes(ZH.modeManual), collectText(menu).join('|'));
  const activeOption = options.find((option) => option.props?.key === 'deferred');
  const openTrigger = findBy(opened, (n) => n.type === 'button' && n.props?.role === 'combobox')[0];
  check('combobox trigger owns aria-activedescendant and stable option ids',
    openTrigger?.props?.['aria-controls'] === menu?.props?.id
      && openTrigger?.props?.['aria-activedescendant'] === activeOption?.props?.id
      && menu?.props?.['aria-activedescendant'] === undefined
      && options.every((option) => typeof option.props?.id === 'string'),
    JSON.stringify({ active: openTrigger?.props?.['aria-activedescendant'], id: activeOption?.props?.id, listboxActive: menu?.props?.['aria-activedescendant'] }));
  const writesBefore = writes.length;
  options[0].props.onClick();
  await tick();
  rerender();
  check('choosing a mode writes through form.set', JSON.stringify(writes.slice(writesBefore)) === JSON.stringify([['mode', 'manual']]), JSON.stringify(writes.slice(writesBefore)));
}

/* 写入返回 false / 抛错时绝不静默 */
{
  mount({ enabled: true, mode: 'deferred' });
  denyOn = 'mode';
  const tree = rerender();
  findBy(tree, (n) => n.type === 'button' && n.props?.['aria-haspopup'] === 'listbox')[0].props.onClick();
  const opened = rerender();
  const options = findBy(opened, (n) => n.props?.role === 'option');
  options[0].props.onClick();
  await tick();
  denyOn = null;
  const after = rerender();
  const notice = nodeByClass(after, 'sla-notice');
  check('mode write returning false shows noticeModeFailed',
    notice?.props?.['data-tone'] === 'error' && collectText(after).includes(ZH.noticeModeFailed),
    collectText(after).join('|'));

  // 失败提示出现后，成功的切档必须把它清掉
  const retryTree = rerender();
  findBy(retryTree, (n) => n.type === 'button' && n.props?.['aria-haspopup'] === 'listbox')[0].props.onClick();
  const openedRetry = rerender();
  findBy(openedRetry, (n) => n.props?.role === 'option')[0].props.onClick();
  await tick();
  const cleared = rerender();
  check('a successful mode write clears the stale failure notice', nodeByClass(cleared, 'sla-notice') === undefined, collectText(cleared).join('|'));
}

/* 切档抛错同样不静默 */
{
  mount({ enabled: true, mode: 'deferred' });
  failOn = 'mode';
  const tree = rerender();
  findBy(tree, (n) => n.type === 'button' && n.props?.['aria-haspopup'] === 'listbox')[0].props.onClick();
  const opened = rerender();
  findBy(opened, (n) => n.props?.role === 'option')[0].props.onClick();
  await tick();
  failOn = null;
  const after = rerender();
  const notice = nodeByClass(after, 'sla-notice');
  check('mode write throwing shows noticeModeFailed',
    notice?.props?.['data-tone'] === 'error' && collectText(after).includes(ZH.noticeModeFailed),
    collectText(after).join('|'));
}

/* 上传按钮 */
{
  const deferredTree = mount({ enabled: true, mode: 'deferred' });
  const uploadBtn = nodeByClass(deferredTree, 'sla-upload');
  check('renders the upload button', Boolean(uploadBtn));
  check('button is dimmed unless the mode is manual', uploadBtn?.props?.disabled === true);
  check('button explains why it is dimmed', uploadBtn?.props?.title === ZH.uploadHintManual, String(uploadBtn?.props?.title));
  const manualTree = mount({ enabled: true, mode: 'manual' });
  check('button becomes active in manual mode', nodeByClass(manualTree, 'sla-upload')?.props?.disabled === false);
  check('button is disabled while the plugin is off', nodeByClass(mount({ enabled: false, mode: 'manual' }), 'sla-upload')?.props?.disabled === true);
}

/* 手动上传：正常、无超时、中断提示 */
let statusHasKey = true;
let statusMode = 'ok';
let uploadPayload = { ok: true, code: 'uploaded', sessions: 2, bytes: 20480 };
let uploadReject = false;
const uploadCalls = [];
globalThis.fetch = async (url, init) => {
  uploadCalls.push({ url: String(url), init });
  if (String(url).includes('/status')) {
    if (statusMode === 'error') return { ok: false, status: 500, json: async () => ({ ok: false, code: 'boom' }) };
    return { ok: true, json: async () => ({ ok: true, hasKey: statusHasKey, keyRef: 'DEEPSEEK_API_KEY' }) };
  }
  if (uploadReject) throw new Error('network down');
  return { ok: true, json: async () => uploadPayload };
};

let abortConstructions = 0;
const RealAbortController = globalThis.AbortController;
globalThis.AbortController = class {
  constructor() { abortConstructions += 1; }
};
{
  const tree = mount({ enabled: true, mode: 'manual' });
  const before = uploadCalls.length;
  await nodeByClass(tree, 'sla-upload').props.onClick();
  const after = rerender();
  const call = uploadCalls[before];
  check('clicking posts to the host endpoint', call?.url === '/__dsh-session-log-upload/upload' && call?.init?.method === 'POST', JSON.stringify({ url: call?.url, method: call?.init?.method }));
  check('manual upload does not attach an artificial abort timeout', call?.init?.signal === undefined && abortConstructions === 0, `signal=${String(call?.init?.signal)} abortControllers=${abortConstructions}`);
  check('successful upload renders the uploaded summary', collectText(after).includes(ZH.noticeUploaded.replace('{sessions}', '2').replace('{kb}', '20')), collectText(after).join('|'));
}

/* 各种结果码的界面文案 */
async function noticeFor(payload) {
  uploadPayload = payload;
  uploadReject = false;
  const tree = mount({ enabled: true, mode: 'manual' });
  await nodeByClass(tree, 'sla-upload').props.onClick();
  const after = rerender();
  const node = nodeByClass(after, 'sla-notice');
  return { tone: node?.props?.['data-tone'], text: collectText(after).join('|') };
}
{
  const partial = await noticeFor({
    ok: false, code: 'partial', sessions: 1, bytes: 4096, failures: 2, blocked: 3,
    budgetBlocked: 4, corrupt: 5, skipped: 7, noKey: 8, remaining: 6,
  });
  const expectedDetail = ZH.noticePartialDetail
    .replace('{failures}', '2').replace('{blocked}', '3').replace('{budget}', '4')
    .replace('{corrupt}', '5').replace('{skipped}', '7').replace('{noKey}', '8')
    .replace('{remaining}', '6');
  check('partial result shows uploaded summary plus every incomplete count',
    partial.tone === 'error' && partial.text.includes(expectedDetail) && !partial.text.includes('{'), JSON.stringify(partial));

  const stoppedDisabled = await noticeFor({ ok: false, code: 'partial', sessions: 1, requests: 1, bytes: 4096, stopped: 'disabled' });
  check('partial stopped with all-zero counters shows the dedicated turned-off notice',
    stoppedDisabled.tone === 'error' && stoppedDisabled.text.includes(ZH.noticeStoppedDisabled)
      && !stoppedDisabled.text.includes(ZH.noticePartialDetail.split('{')[0]),
    JSON.stringify(stoppedDisabled));

  const skipped = await noticeFor({ ok: false, code: 'skipped', skipped: 4 });
  check('skipped result shows its own notice',
    skipped.tone === 'error' && skipped.text.includes(ZH.noticeSkipped.replace('{n}', '4')), JSON.stringify(skipped));

  const budget = await noticeFor({ ok: false, code: 'budget', budgetBlocked: 2 });
  check('quota result shows its own budget notice',
    budget.tone === 'error' && budget.text.includes(ZH.noticeBudget.replace('{n}', '2')), JSON.stringify(budget));

  const modeOff = await noticeFor({ ok: false, code: 'mode-off' });
  check('mode-off result shows its own notice', modeOff.tone === 'error' && modeOff.text.includes(ZH.noticeModeOff), JSON.stringify(modeOff));

  const blocked = await noticeFor({ ok: false, code: 'blocked', blocked: 2 });
  check('blocked result shows an error notice', blocked.tone === 'error' && blocked.text.includes(ZH.noticeBlocked.replace('{n}', '2')), JSON.stringify(blocked));

  const busy = await noticeFor({ ok: true, code: 'busy' });
  check('busy result shows an info notice', busy.tone === 'info' && busy.text.includes(ZH.noticeBusy), JSON.stringify(busy));

  const owned = await noticeFor({ ok: true, code: 'official-owned', officialOwned: 3 });
  check('official-owned result shows its own notice', owned.tone === 'info' && owned.text.includes(ZH.noticeOfficialOwned.replace('{n}', '3')), JSON.stringify(owned));

  const failed = await noticeFor({ ok: false, code: 'failed', failures: 1, corrupt: 2 });
  check('failed result counts both failures and corrupt watermarks', failed.tone === 'error' && failed.text.includes(ZH.noticeFailed.replace('{n}', '3')), JSON.stringify(failed));

  const failedMixed = await noticeFor({
    ok: false, code: 'failed', failures: 1, corrupt: 0, blocked: 3, budgetBlocked: 4, remaining: 5,
  });
  const mixedDetail = ZH.noticePartialDetail
    .replace('{failures}', '1').replace('{blocked}', '3').replace('{budget}', '4')
    .replace('{corrupt}', '0').replace('{skipped}', '0').replace('{noKey}', '0').replace('{remaining}', '5');
  check('failed result with blocked/quota/pending candidates includes the full incomplete summary',
    failedMixed.tone === 'error' && failedMixed.text.includes(ZH.noticeFailed.replace('{n}', '1'))
      && failedMixed.text.includes(mixedDetail), JSON.stringify(failedMixed));

  uploadReject = true;
  const tree = mount({ enabled: true, mode: 'manual' });
  await nodeByClass(tree, 'sla-upload').props.onClick();
  const interrupted = rerender();
  check('network interruption shows the background-may-continue notice',
    nodeByClass(interrupted, 'sla-notice')?.props?.['data-tone'] === 'error' && collectText(interrupted).includes(ZH.noticeInterrupted),
    collectText(interrupted).join('|'));
  uploadReject = false;
}
globalThis.AbortController = RealAbortController;

/* 通知计时依赖整个 notice 对象：相同文案的新对象也必须换依赖 */
{
  uploadPayload = { ok: true, code: 'up-to-date' };
  const before = mount({ enabled: true, mode: 'manual' });
  await nodeByClass(before, 'sla-upload').props.onClick();
  const first = rerender();
  const firstEffect = hookSlots.find((slot) => slot?.deps?.length === 1 && slot.deps[0] && typeof slot.deps[0] === 'object' && slot.deps[0].text === ZH.noticeUpToDate);
  const firstNotice = firstEffect?.deps?.[0];
  await nodeByClass(first, 'sla-upload').props.onClick();
  rerender();
  const secondEffect = hookSlots.find((slot) => slot?.deps?.length === 1 && slot.deps[0] && typeof slot.deps[0] === 'object' && slot.deps[0].text === ZH.noticeUpToDate);
  const secondNotice = secondEffect?.deps?.[0];
  check('same-text notice is a new object so the 6s timer restarts',
    Boolean(firstNotice && secondNotice) && firstNotice !== secondNotice,
    `same=${firstNotice === secondNotice}`);
}

/* 通知 effect 本身：真的安排 6 秒 timer、cleanup 清除、到期清掉 notice */
{
  uploadPayload = { ok: true, code: 'up-to-date' };
  const tree = mount({ enabled: true, mode: 'manual' });
  await nodeByClass(tree, 'sla-upload').props.onClick();
  rerender();
  const slot = hookSlots.find((entry) => entry?.deps?.length === 1 && entry.deps[0] && typeof entry.deps[0] === 'object' && entry.deps[0].text === ZH.noticeUpToDate);
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  const scheduled = [];
  const cleared = [];
  globalThis.setTimeout = (fn, ms) => { scheduled.push({ fn, ms }); return scheduled.length; };
  globalThis.clearTimeout = (id) => { cleared.push(id); };
  try {
    slot?.effect?.();
  } finally {
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
  }
  check('notice effect schedules a 6s timer', scheduled.length === 1 && scheduled[0].ms === 6000, JSON.stringify(scheduled.map((entry) => entry.ms)));

  globalThis.setTimeout = (fn, ms) => { scheduled.push({ fn, ms }); return scheduled.length; };
  globalThis.clearTimeout = (id) => { cleared.push(id); };
  try {
    const cleanup = slot?.effect?.();
    cleanup?.();
  } finally {
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
  }
  check('notice effect cleanup clears its scheduled timer', typeof slot?.effect === 'function' && cleared.length === 1, JSON.stringify(cleared));

  scheduled[scheduled.length - 1]?.fn?.();
  const afterExpiry = rerender();
  check('notice auto-clear timer removes the notice', nodeByClass(afterExpiry, 'sla-notice') === undefined, collectText(afterExpiry).join('|'));
}

/* 风险确认：自绘面板，每次开启都询问，写失败/返回 false 不静默 */
{
  statusHasKey = true;
  statusMode = 'ok';
  const beforeWrites = writes.length;
  const fresh = mount({ enabled: false, mode: 'deferred' });
  findBy(fresh, (n) => n.type === 'button' && n.props?.role === 'switch')[0].props.onClick();
  let tree = rerender();
  let risk = nodeByClass(tree, 'sla-risk');
  check('enabling always opens the inline confirmation panel', Boolean(risk), collectText(tree).join('|'));
  check('confirmation is titled as an enable action', collectText(risk).includes(ZH.riskTitle), collectText(risk).join('|'));
  check('confirmation spells out all three risk lines',
    findBy(risk, (n) => n.props?.className === 'sla-risk-line').length === 3, collectText(risk).join('|'));
  check('confirm stays disabled until acknowledged', findBy(risk, (n) => n.props?.className === 'sla-primary')[0]?.props?.disabled === true);
  check('nothing was written just by opening the confirmation', writes.length === beforeWrites, JSON.stringify(writes.slice(beforeWrites)));
  check('switch is still off while the confirmation is open', findBy(tree, (n) => n.type === 'button' && n.props?.role === 'switch')[0]?.props?.['aria-checked'] === false);

  findBy(risk, (n) => n.props?.className === 'sla-check')[0].props.onClick();
  tree = rerender();
  risk = nodeByClass(tree, 'sla-risk');
  check('the acknowledgement is reflected back into the panel', findBy(risk, (n) => n.props?.className === 'sla-check')[0]?.props?.['aria-checked'] === true);
  await findBy(risk, (n) => n.props?.className === 'sla-primary')[0].props.onClick();
  check('confirming writes exactly one key', JSON.stringify(writes.slice(beforeWrites)) === JSON.stringify([['enabled', true]]), JSON.stringify(writes.slice(beforeWrites)));
  tree = rerender();
  check('confirmation panel closes after an accepted enable write', nodeByClass(tree, 'sla-risk') === undefined);

  // 再次开启还要问
  const againWrites = writes.length;
  const offAgain = mount({ enabled: false, mode: 'deferred' });
  findBy(offAgain, (n) => n.type === 'button' && n.props?.role === 'switch')[0].props.onClick();
  check('every enable asks again', nodeByClass(rerender(), 'sla-risk') !== undefined && writes.length === againWrites, '');
}

/* 写入返回 false 的启用/关闭 */
{
  const before = writes.length;
  denyOn = 'enabled';
  const off = mount({ enabled: false, mode: 'deferred' });
  findBy(off, (n) => n.type === 'button' && n.props?.role === 'switch')[0].props.onClick();
  let tree = rerender();
  findBy(nodeByClass(tree, 'sla-risk'), (n) => n.props?.className === 'sla-check')[0].props.onClick();
  tree = rerender();
  await findBy(nodeByClass(tree, 'sla-risk'), (n) => n.props?.className === 'sla-primary')[0].props.onClick();
  tree = rerender();
  check('enable write returning false reports noticeConfirmFailed',
    writes.length === before && nodeByClass(tree, 'sla-notice')?.props?.['data-tone'] === 'error' && collectText(tree).includes(ZH.noticeConfirmFailed),
    collectText(tree).join('|'));

  const on = mount({ enabled: true, mode: 'deferred' });
  await findBy(on, (n) => n.type === 'button' && n.props?.role === 'switch')[0].props.onClick();
  tree = rerender();
  check('disable write returning false reports noticeDisableFailed',
    writes.length === before && nodeByClass(tree, 'sla-notice')?.props?.['data-tone'] === 'error' && collectText(tree).includes(ZH.noticeDisableFailed),
    collectText(tree).join('|'));
  denyOn = null;
}

/* 启用前 key 检测与状态读取失败 fail-open */
{
  statusHasKey = false;
  const before = writes.length;
  const fresh = mount({ enabled: false, mode: 'deferred' });
  findBy(fresh, (n) => n.type === 'button' && n.props?.role === 'switch')[0].props.onClick();
  let tree = rerender();
  findBy(nodeByClass(tree, 'sla-risk'), (n) => n.props?.className === 'sla-check')[0].props.onClick();
  tree = rerender();
  await findBy(nodeByClass(tree, 'sla-risk'), (n) => n.props?.className === 'sla-primary')[0].props.onClick();
  tree = rerender();
  check('a missing api key blocks enabling and explains why',
    writes.length === before && collectText(tree).includes(ZH.noticeNoKeyOnEnable)
      && nodeByClass(tree, 'sla-notice')?.props?.['data-tone'] === 'error',
    collectText(tree).join('|'));
  check('the row keeps warning while no key is configured',
    collectText(nodeByClass(tree, 'sla-warn') ?? { children: [] }).includes(ZH.keyMissing),
    collectText(tree).join('|'));
  statusHasKey = true;

  statusMode = 'error';
  const beforeFailOpen = writes.length;
  const fresh2 = mount({ enabled: false, mode: 'deferred' });
  findBy(fresh2, (n) => n.type === 'button' && n.props?.role === 'switch')[0].props.onClick();
  tree = rerender();
  findBy(nodeByClass(tree, 'sla-risk'), (n) => n.props?.className === 'sla-check')[0].props.onClick();
  tree = rerender();
  await findBy(nodeByClass(tree, 'sla-risk'), (n) => n.props?.className === 'sla-primary')[0].props.onClick();
  statusMode = 'ok';
  check('an unreadable status response does not block enabling',
    JSON.stringify(writes.slice(beforeFailOpen)) === JSON.stringify([['enabled', true]]), JSON.stringify(writes.slice(beforeFailOpen)));
}

/* 只读配置：开关禁用，点击不会进入确认 */
{
  const tree = mount({ enabled: false, mode: 'deferred' }, { writable: false });
  check('a read-only config blocks the switch', findBy(tree, (n) => n.type === 'button' && n.props?.role === 'switch')[0]?.props?.disabled === true);
  findBy(tree, (n) => n.type === 'button' && n.props?.role === 'switch')[0].props.onClick();
  check('a read-only switch cannot open the confirmation', nodeByClass(rerender(undefined, { writable: false }), 'sla-risk') === undefined);
}

/* 抛错路径：启用与关闭同样不静默 */
{
  const before = writes.length;
  failOn = 'enabled';
  const fresh = mount({ enabled: false, mode: 'deferred' });
  findBy(fresh, (n) => n.type === 'button' && n.props?.role === 'switch')[0].props.onClick();
  let tree = rerender();
  findBy(nodeByClass(tree, 'sla-risk'), (n) => n.props?.className === 'sla-check')[0].props.onClick();
  tree = rerender();
  await findBy(nodeByClass(tree, 'sla-risk'), (n) => n.props?.className === 'sla-primary')[0].props.onClick();
  tree = rerender();
  check('a thrown enable write reports failure and writes nothing',
    writes.length === before && collectText(tree).includes(ZH.noticeConfirmFailed), collectText(tree).join('|'));
  const on = mount({ enabled: true, mode: 'deferred' });
  await findBy(on, (n) => n.type === 'button' && n.props?.role === 'switch')[0].props.onClick();
  tree = rerender();
  check('a thrown disable write reports noticeDisableFailed',
    writes.length === before && collectText(tree).includes(ZH.noticeDisableFailed), collectText(tree).join('|'));
  failOn = null;
}

check('English and Chinese locale tables carry matching keys',
  JSON.stringify(Object.keys(EN).sort()) === JSON.stringify(Object.keys(ZH).sort()),
  JSON.stringify(Object.keys(EN).filter((key) => !(key in ZH)).concat(Object.keys(ZH).filter((key) => !(key in EN)))));
check('no styles were appended to document.head', headWrites.length === 0, JSON.stringify(headWrites));

const failed = results.filter((result) => !result.pass);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length === 0 ? 0 : 1);
