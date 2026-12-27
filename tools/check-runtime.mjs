/**
 * 插件运行时验证（支持 DSH 0.4 线且 >=0.4.0-rc.1；当前验证核心 0.4.0-rc.1）：
 * mock fetch + mock ctx，覆盖上传/水位/结果码/串行队列/关闭与卸载/
 * environment/路由准入/配置回落与回归用例。
 *
 *   node tools/check-runtime.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { apply, __internals } from '../index.js';
import { wireEvent as referenceWireEvent } from './reference/envelope.mjs';

const EXPECTED_CORE = '0.4.0-rc.1';
const results = [];
function check(label, pass, detail = '') {
  results.push({ label, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${label}${detail ? `  — ${detail}` : ''}`);
}

// 宿主事实探测（Windows/macOS 上会起一次有界子进程）在每个进程只做一次；
// 先等它完成，避免各用例把首次探测延迟误当成上传逻辑失败。
await __internals.collectHostFacts();

const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-session-log-upload-runtime-'));
const fixtureDshDir = path.join(fixtureRoot, 'node_modules', '@deepseek-ai', 'dsh');
fs.mkdirSync(fixtureDshDir, { recursive: true });
const fixtureAnchor = path.join(fixtureDshDir, 'package.json');
fs.writeFileSync(fixtureAnchor, JSON.stringify({ name: '@deepseek-ai/dsh', version: EXPECTED_CORE }));
process.on('exit', () => fs.rmSync(fixtureRoot, { recursive: true, force: true }));

function makeSessionFromEvents({ id, events, isSeeded = false, inheritedEventCount }) {
  const session = {
    header: { version: 4, id, createdAt: 1, cwd: 'D:\\dsh\\test', isSeeded },
    inheritedEventCount: inheritedEventCount ?? 0,
    id,
    seq: events.length,
    appended: [],
    eventAt: (s) => events[s],
    snapshotEvents: (from = 0) => events.filter((e) => Number(e.seq) >= Number(from)),
    append(type, data) {
      this.appended.push({ type, data });
      events.push({ type, seq: events.length, time: 99, data });
      this.seq = events.length;
    },
  };
  return { session, events };
}

function makeSession({ id, provider = 'ollama-local', isSeeded = false, seedLength = 0, formatV = 4, layout = 'normal' }) {
  const events = layout === 'seeded'
    ? [
        { type: 'user/message', seq: 0, time: 1, data: { message: { role: 'user', content: [] }, turn: 1, step: 1 }, surfaceOp: 'append' },
        { type: 'turn/end', seq: 1, time: 2, data: { turn: 1, reason: { kind: 'completed' } } },
        { type: 'request/header', seq: 2, time: 3, data: { header: { config: { provider, model: 'qwen3:8b' } }, reason: 'initial' } },
        { type: 'turn/end', seq: 3, time: 4, data: { turn: 2, reason: { kind: 'completed' } } },
      ]
    : [
        { type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } },
        { type: 'request/header', seq: 1, time: 2, data: { header: { config: { provider, model: provider === 'deepseek-official' ? 'deepseek-flash' : 'qwen3:8b' } }, reason: 'initial' } },
        { type: 'user/message', seq: 2, time: 3, data: { message: { role: 'user', content: [{ type: 'text', text: 'hi' }] }, turn: 1, step: 1 }, surfaceOp: 'append' },
        { type: 'turn/end', seq: 3, time: 4, data: { turn: 1, reason: { kind: 'completed' } } },
      ];
  const { session } = makeSessionFromEvents({ id, events, isSeeded, inheritedEventCount: seedLength });
  session.header.version = formatV;
  return { session, events };
}

/** 造一个"事件很多、每条都不小"的会话，用来逼出多段续传。 */
function makeBulkSession({ id, count, pad = 200, switchAt = null, provider = 'ollama-local' }) {
  const filler = 'x'.repeat(pad);
  const events = [];
  for (let i = 0; i < count; i += 1) {
    if (i === 0 || (switchAt !== null && i === switchAt)) {
      const p = switchAt !== null && i >= switchAt ? provider : 'ollama-local';
      events.push({
        type: 'request/header',
        seq: i,
        time: i,
        data: { header: { config: { provider: p, model: 'm' } }, reason: 'initial' },
      });
    } else {
      events.push({
        type: 'user/message',
        seq: i,
        time: i,
        data: { message: { role: 'user', content: [{ type: 'text', text: filler }] }, turn: 1, step: 1 },
        surfaceOp: 'append',
      });
    }
  }
  return makeSessionFromEvents({ id, events });
}

async function boot(config, sessions, options = {}) {
  const handlers = [];
  const disposers = [];
  const injectScopes = [];
  const requests = [];
  const routes = [];
  const logs = [];
  globalThis.fetch = async (_url, init) => {
    requests.push(JSON.parse(init.body));
    return { status: 200, ok: true, text: async () => '{"ok":true}', headers: { entries: () => [] } };
  };
  const webServer = options.webServer === false ? null : {
    register: (route) => {
      routes.push(route);
      return () => {
        const index = routes.indexOf(route);
        if (index >= 0) routes.splice(index, 1);
      };
    },
  };
  let connection = null;
  if (options.connection === null) connection = null;
  else if (options.hasConnection === false) connection = null;
  else connection = options.connection ?? { admit: () => ({ peer: { id: 'test-peer' } }) };
  const profileContext = options.profileContext === undefined
    ? { installAnchor: fixtureAnchor }
    : options.profileContext;
  const otel = options.otel;
  const ctx = {
    logger: {
      debug(message) { logs.push(['debug', message]); },
      info(message) { logs.push(['info', message]); },
      warn(message) { logs.push(['warn', message]); },
      error(message) { logs.push(['error', message]); },
    },
    credentials: {
      resolve: async () => {
        if (options.noKey === true) return undefined;
        return { value: 'sk-test-0123456789abcdef' };
      },
    },
    sessions: {
      list: () => sessions.map((item) => item.session),
      get: (id) => sessions.find((item) => String(item.session.id) === String(id))?.session,
    },
    webServer,
    connection,
    get(name) {
      if (name === 'webServer') return webServer ?? undefined;
      if (name === 'connection') return connection ?? undefined;
      if (name === 'profileContext') return profileContext ?? undefined;
      if (name === 'otel') return otel ?? undefined;
      return undefined;
    },
    inject(deps, callback) {
      const ready = deps.every((dep) => (dep === 'webServer' ? webServer !== null : dep === 'connection' ? connection !== null : true));
      if (!ready) return { dispose() {} };
      const scopeDisposers = [];
      const scope = {
        ...ctx,
        effect(fn) {
          const disposer = fn();
          if (typeof disposer === 'function') scopeDisposers.push(disposer);
          return () => {};
        },
      };
      callback(scope);
      const entry = {
        deps,
        dispose() {
          while (scopeDisposers.length > 0) {
            const dispose = scopeDisposers.pop();
            try { dispose(); } catch { /* ignore */ }
          }
        },
      };
      injectScopes.push(entry);
      return { dispose: entry.dispose };
    },
    on(name, fn) {
      handlers.push({ name, fn });
      return () => {
        const index = handlers.findIndex((handler) => handler.fn === fn);
        if (index >= 0) handlers.splice(index, 1);
      };
    },
    effect(fn) {
      const disposer = fn();
      if (typeof disposer === 'function') disposers.push(disposer);
      return () => {};
    },
  };
  apply(ctx, config);
  const emit = (session, event) => handlers.filter((h) => h.name === 'session/event').forEach((h) => h.fn(session, event));
  return {
    requests,
    emit,
    routes,
    logs: () => logs,
    injectScopes,
    dispose: () => {
      while (disposers.length > 0) {
        const dispose = disposers.pop();
        try { dispose(); } catch { /* ignore */ }
      }
      for (const scope of injectScopes) scope.dispose();
    },
  };
}

const base = {
  enabled: true,
  mode: 'realtime',
  idleDelayMs: 0,
  budget: { maxRequestsPerHour: 60 },
  retry: { maxAttempts: 1, baseDelayMs: 0 },
};
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const realNow = Date.now.bind(Date);
let clockOffset = 0;
Date.now = () => realNow() + clockOffset;

function fakeRes() {
  const state = { statusCode: 0, body: '' };
  const res = {
    state,
    setHeader() {},
    end(text) { state.body = text ?? ''; },
  };
  Object.defineProperty(res, 'statusCode', {
    get: () => state.statusCode,
    set: (value) => { state.statusCode = value; },
  });
  return res;
}

/** 通过注册的 HTTP 路由发一次请求（默认同源 POST）。 */
function post(route, options = {}) {
  const res = fakeRes();
  const method = options.method ?? 'POST';
  const headers = options.headers ?? {
    host: '127.0.0.1:3080',
    origin: options.origin ?? 'http://127.0.0.1:3080',
    'x-dsh-sync': '1',
  };
  return Promise.resolve(route.handler({ method, headers }, res, options.peer))
    .then(() => ({
      status: res.statusCode,
      json: res.state.body === '' ? {} : JSON.parse(res.state.body),
      raw: res.state.body,
    }));
}
const uploadRoute = (routes) => routes.find((route) => route.path === '/__dsh-session-log-upload/upload');
const statusRoute = (routes) => routes.find((route) => route.path === '/__dsh-session-log-upload/status');

/* 0) 版本来源与 environment 纯函数 */
{
  const version = __internals.resolveAppVersion({
    get: (name) => (name === 'profileContext' ? { installAnchor: fixtureAnchor } : undefined),
  });
  check('appVersion resolves from profileContext.installAnchor', version === EXPECTED_CORE, String(version));

  const linuxEnv = __internals.buildEnvironment({
    appVersion: EXPECTED_CORE,
    hostFacts: { osName: 'linux', osVersion: 'linux 6.1', appArch: 'x64' },
  });
  check('environment always carries the required core fields',
    JSON.stringify(Object.keys(linuxEnv)) === JSON.stringify(['appVersion', 'osName', 'osVersion', 'appArch'])
      && linuxEnv.appVersion === EXPECTED_CORE && linuxEnv.osName === 'linux',
    JSON.stringify(linuxEnv));
  const winEnv = __internals.buildEnvironment({
    appVersion: EXPECTED_CORE,
    hostFacts: {
      osName: 'windows', osVersion: '10.0.22631.2861', osVersionFull: '10.0.22631.2861',
      osBuild: '22631', osArch: 'x64', appArch: 'x64',
    },
    execution: {
      shellImpl: 'pwsh-7', shellVersion: '7.4', sandboxMode: 'workspace-write',
      sandboxRunner: 'windows-acl', sandboxEnforcement: 'full',
    },
  });
  check('environment matches core field order and optional execution facts',
    JSON.stringify(Object.keys(winEnv)) === JSON.stringify([
      'appVersion', 'osName', 'osVersion', 'osVersionFull', 'osBuild', 'osArch', 'appArch',
      'shellImpl', 'shellVersion', 'sandboxMode', 'sandboxRunner', 'sandboxEnforcement',
    ]),
    JSON.stringify(winEnv));
  check('environment is undefined without an appVersion', __internals.buildEnvironment({ hostFacts: { osName: 'linux' } }) === undefined);
  const darwinExtra = __internals.parseDarwinHostFacts(
    'ProductVersion:\t15.6.1\nBuildVersion:\t24G90\nProductVersionExtra:\t(a)',
    'hw.optional.arm64: 1',
  );
  check('macOS osVersionFull keeps ProductVersionExtra suffix like core',
    darwinExtra.osVersionFull === '15.6.1 (a)' && darwinExtra.osBuild === '24G90' && darwinExtra.osArch === 'arm64',
    JSON.stringify(darwinExtra));
  const darwinInline = __internals.parseDarwinHostFacts(
    'ProductVersion:\t15.6.1 (b)\nBuildVersion:\t24G91',
    'hw.optional.arm64: 0',
  );
  check('macOS inline ProductVersion suffix and Intel architecture match core',
    darwinInline.osVersionFull === '15.6.1 (b)' && darwinInline.osBuild === '24G91' && darwinInline.osArch === 'x64',
    JSON.stringify(darwinInline));
  check('segment rejects missing environment', (() => {
    const { session } = makeSession({ id: 'segment-no-env' });
    try { __internals.segment(session, -1, 1e6, Infinity); return false; } catch (error) { return error instanceof TypeError; }
  })());
}

/* 1) 非官方渠道：上传、完整 environment、水位 */
{
  const { session } = makeSession({ id: 'session-ollama' });
  const otel = {
    snapshotExecutionEnvironment: () => ({
      shellImpl: 'gnu-bash', shellVersion: '5.2', sandboxMode: 'workspace-write',
      sandboxRunner: 'bwrap', sandboxEnforcement: 'full',
    }),
  };
  const { requests, emit, dispose } = await boot({ ...base }, [{ session }], { otel });
  emit(session, { type: 'turn/end', seq: 3, time: 4, data: { turn: 1, reason: { kind: 'completed' } } });
  await wait(120);
  check('non-official session uploads once', requests.length === 1, `requests=${requests.length}`);
  const log = requests[0]?.dsh_session_log;
  check('payload is dsh_session_log v1', log?.version === 1 && log?.sessionFormatVersion === 4, `version=${log?.version}`);
  const env = log?.environment;
  check('real payload carries complete environment + otel execution facts',
    env?.appVersion === EXPECTED_CORE
      && env?.osName === (process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : process.platform)
      && typeof env?.osVersion === 'string'
      && env?.appArch === process.arch
      && env?.shellImpl === 'gnu-bash' && env?.sandboxMode === 'workspace-write' && env?.sandboxRunner === 'bwrap',
    JSON.stringify(env));
  check('payload covers seq -1..3', log?.afterSeq === -1 && log?.throughSeq === 3, `after=${log?.afterSeq} through=${log?.throughSeq}`);
  check('payload carries all 4 events', log?.events?.length === 4, `events=${log?.events?.length}`);
  const accepted = session.appended.filter((a) => a.type === 'session-log-deepseek/delivery-accepted');
  check('watermark appended once', accepted.length === 1, `count=${accepted.length}`);
  check('watermark is sessionId + format + throughSeq',
    accepted[0]?.data.sessionId === 'session-ollama' && accepted[0]?.data.sessionFormatVersion === 4 && accepted[0]?.data.throughSeq === 3,
    JSON.stringify(accepted[0]?.data));
  check('request body is a minimal chat call', requests[0]?.model === 'deepseek-flash' && requests[0]?.max_tokens === 1 && requests[0]?.stream === false);
  dispose();
}

/* 2) 全是官方渠道：本插件不插手 */
{
  const { session } = makeSession({ id: 'session-official', provider: 'deepseek-official' });
  const { requests, emit, dispose } = await boot({ ...base }, [{ session }]);
  emit(session, { type: 'turn/end', seq: 3, time: 4, data: { turn: 1, reason: { kind: 'completed' } } });
  await wait(120);
  check('official-only session sends nothing', requests.length === 0, `requests=${requests.length}`);
  check('official-only session writes no watermark', session.appended.length === 0);
  dispose();
}

/* 3) seeded：默认跳过；includeSeeded 只传尾部；继承长度缺失跳过并告警 */
{
  {
    const { session } = makeSession({ id: 'session-seeded', isSeeded: true, seedLength: 2, layout: 'seeded' });
    const { requests, emit, dispose } = await boot({ ...base }, [{ session }]);
    emit(session, { type: 'turn/end', seq: 3, time: 4, data: { turn: 1, reason: { kind: 'completed' } } });
    await wait(120);
    check('seeded child skipped by default', requests.length === 0, `requests=${requests.length}`);
    dispose();
  }
  {
    const { session } = makeSession({ id: 'session-seeded-2', isSeeded: true, seedLength: 2, layout: 'seeded' });
    const { requests, emit, dispose } = await boot({ ...base, includeSeeded: true }, [{ session }]);
    emit(session, { type: 'turn/end', seq: 3, time: 4, data: { turn: 1, reason: { kind: 'completed' } } });
    await wait(120);
    const log = requests[0]?.dsh_session_log;
    check('seeded child uploads only its own tail', log?.afterSeq === 1 && log?.throughSeq === 3, `after=${log?.afterSeq} through=${log?.throughSeq}`);
    check('seeded payload excludes inherited events', log?.events?.every((e) => e.seq > 1), JSON.stringify(log?.events?.map((e) => e.seq)));
    dispose();
  }
  {
    const { session } = makeSession({ id: 'session-seeded-missing', isSeeded: true, seedLength: Number.NaN, layout: 'seeded' });
    const { requests, emit, logs, dispose } = await boot({ ...base, includeSeeded: true }, [{ session }]);
    emit(session, { type: 'turn/end', seq: 3, time: 4, data: { turn: 1, reason: { kind: 'completed' } } });
    await wait(120);
    check('seeded child with missing inheritedEventCount is skipped, not re-uploaded whole history',
      requests.length === 0 && logs().some(([level, message]) => level === 'warn' && /inheritedEventCount/.test(message)),
      `requests=${requests.length} logs=${JSON.stringify(logs().slice(-2))}`);
    dispose();
  }
}

/* 4) 限流：自动档超限时排队不发 */
{
  const { session, events } = makeSession({ id: 'session-budget' });
  const { requests, emit, dispose } = await boot({ ...base, budget: { maxRequestsPerHour: 1 } }, [{ session }]);
  emit(session, { type: 'turn/end', seq: 3, time: 4, data: { turn: 1, reason: { kind: 'completed' } } });
  await wait(120);
  const first = requests.length;
  events.push({ type: 'user/message', seq: events.length, time: 6, data: { message: { role: 'user', content: [{ type: 'text', text: 'next' }] }, turn: 2, step: 1 }, surfaceOp: 'append' });
  session.seq = events.length;
  emit(session, { type: 'turn/end', seq: session.seq - 1, time: 7, data: { turn: 2, reason: { kind: 'completed' } } });
  await wait(120);
  check('hourly budget blocks the second automatic request', first === 1 && requests.length === 1, `requests=${requests.length}`);
  dispose();
}

/* 5) manual 档：事件触发零网络活动 */
{
  const { session } = makeSession({ id: 'session-manual' });
  const { requests, emit, dispose } = await boot({ ...base, mode: 'manual' }, [{ session }]);
  emit(session, { type: 'turn/end', seq: 3, time: 4, data: { turn: 1, reason: { kind: 'completed' } } });
  await wait(120);
  check('manual mode sends nothing', requests.length === 0, `requests=${requests.length}`);
  dispose();
}

/* 6) 手动端点：基本结果码、冷却、mode-off、busy */
{
  // 手动档 + 有待传内容 → uploaded
  {
    const { session } = makeSession({ id: 'session-manual-upload' });
    const { routes, requests, dispose } = await boot({ ...base, mode: 'manual' }, [{ session }]);
    const route = uploadRoute(routes);
    check('registers the manual upload route', Boolean(route), routes.map((r) => r.path).join(','));
    const first = await post(route);
    check('manual upload reports uploaded', first.json.code === 'uploaded' && first.json.sessions === 1, JSON.stringify(first.json));
    check('manual upload actually sent one request', requests.length === 1, `requests=${requests.length}`);
    const second = await post(route);
    check('second click inside the cooldown is refused', second.json.code === 'cooldown' && second.json.retryAfterMs > 0, JSON.stringify(second.json));
    dispose();
  }

  // 无待传内容 → up-to-date
  {
    const { session } = makeSession({ id: 'session-official-only', provider: 'deepseek-official' });
    const { routes, dispose } = await boot({ ...base, mode: 'manual' }, [{ session }]);
    const result = await post(uploadRoute(routes));
    check('official-only history is reported as owned by the built-in uploader', result.json.code === 'official-owned', JSON.stringify(result.json));
    dispose();
  }

  // 插件关闭 → disabled
  {
    const { session } = makeSession({ id: 'session-off' });
    const { routes, dispose } = await boot({ ...base, mode: 'manual', enabled: false }, [{ session }]);
    const result = await post(uploadRoute(routes));
    check('disabled plugin refuses the manual upload', result.json.code === 'disabled', JSON.stringify(result.json));
    dispose();
  }

  // 非 manual 档 → mode-off
  {
    const { session } = makeSession({ id: 'session-mode-off' });
    const { routes, requests, dispose } = await boot({ ...base, mode: 'deferred' }, [{ session }]);
    const result = await post(uploadRoute(routes));
    check('manual endpoint is refused outside manual mode', result.json.code === 'mode-off' && result.json.ok === false && requests.length === 0, JSON.stringify(result.json));
    dispose();
  }

  // 两个并发手动请求：第二个 → busy
  {
    const { session } = makeSession({ id: 'session-busy' });
    const { routes, requests, dispose } = await boot({ ...base, mode: 'manual' }, [{ session }]);
    globalThis.fetch = async (_url, init) => {
      requests.push(JSON.parse(init.body));
      await wait(120);
      return { status: 200, ok: true, text: async () => '{}', headers: { entries: () => [] } };
    };
    const first = post(uploadRoute(routes));
    await wait(20);
    const second = await post(uploadRoute(routes));
    const firstResult = await first;
    check('concurrent manual click is reported as busy', second.json.code === 'busy' && second.json.ok === true, JSON.stringify(second.json));
    check('the first manual upload still completes once', firstResult.json.code === 'uploaded' && requests.length === 1, JSON.stringify(firstResult.json));
    dispose();
  }
}

/* 7) 结果码：限流/部分失败/部分成功/损坏隔离 */
{
  // 额度耗尽且仍有真实内容 → budget，不是 up-to-date
  {
    const { session, events } = makeSession({ id: 'session-budget-manual' });
    const { routes, requests, dispose } = await boot({ ...base, mode: 'manual', budget: { maxRequestsPerHour: 1 } }, [{ session }]);
    const route = uploadRoute(routes);
    const first = await post(route);
    events.push({ type: 'user/message', seq: events.length, time: 7, data: { message: { role: 'user', content: [{ type: 'text', text: 'new' }] }, turn: 2, step: 1 }, surfaceOp: 'append' });
    session.seq = events.length;
    clockOffset = 31000;
    const second = await post(route);
    check('manual quota exhaustion is reported as budget, not up-to-date',
      first.json.code === 'uploaded' && second.json.code === 'budget' && second.json.budgetBlocked === 1 && requests.length === 1,
      `r1=${JSON.stringify(first.json)} r2=${JSON.stringify(second.json)} requests=${requests.length}`);
    dispose();
    clockOffset = 0;
  }

  // 两个会话一成一败 → partial，计数与 remaining 保留
  {
    const one = makeSession({ id: 'session-partial-a' });
    const two = makeSession({ id: 'session-partial-b' });
    const { routes, requests, dispose } = await boot({ ...base, mode: 'manual' }, [one, two]);
    globalThis.fetch = async (_url, init) => {
      requests.push(JSON.parse(init.body));
      if (requests.length === 1) return { status: 200, ok: true, text: async () => '{}', headers: { entries: () => [] } };
      return { status: 500, ok: false, text: async () => 'boom', headers: { entries: () => [] } };
    };
    const result = await post(uploadRoute(routes));
    check('partial success reports failures and remaining instead of swallowing them',
      result.json.code === 'partial' && result.json.sessions === 1 && result.json.requests === 1
        && result.json.failures === 1 && result.json.remaining >= 1 && result.json.ok === false,
      JSON.stringify(result.json));
    check('partial success only writes the watermark of the accepted segment',
      one.session.appended.length === 1 && two.session.appended.length === 0,
      `a=${one.session.appended.length} b=${two.session.appended.length}`);
    dispose();
  }

  // 同一会话首段成功、次段 500 → partial
  {
    const { session } = makeBulkSession({ id: 'session-partial-seg', count: 40, pad: 220 });
    const { routes, requests, dispose } = await boot({ ...base, mode: 'manual', maxBytes: 900 }, [{ session }]);
    globalThis.fetch = async (_url, init) => {
      requests.push(JSON.parse(init.body));
      if (requests.length === 1) return { status: 200, ok: true, text: async () => '{}', headers: { entries: () => [] } };
      return { status: 500, ok: false, text: async () => 'boom', headers: { entries: () => [] } };
    };
    const result = await post(uploadRoute(routes));
    check('a session that fails after an accepted segment is partial with failures',
      result.json.code === 'partial' && result.json.sessions === 1 && result.json.requests === 1
        && result.json.failures === 1 && session.appended.length === 1,
      `reply=${JSON.stringify(result.json)} append=${session.appended.length}`);
    dispose();
  }

  // 损坏水位单独计数，不阻断正常会话
  {
    const good = makeSession({ id: 'session-good-with-corrupt' });
    const badEvents = [
      { type: 'request/header', seq: 0, time: 0, data: { header: { config: { provider: 'ollama-local', model: 'm' } }, reason: 'initial' } },
      { type: 'session-log-deepseek/delivery-accepted', seq: 1, time: 1, data: { sessionId: 'session-corrupt', sessionFormatVersion: 4, throughSeq: 999999 } },
      { type: 'user/message', seq: 2, time: 2, data: { message: { role: 'user', content: [{ type: 'text', text: 'real' }] }, turn: 1, step: 1 }, surfaceOp: 'append' },
    ];
    const bad = makeSessionFromEvents({ id: 'session-corrupt', events: badEvents });
    const { routes, requests, dispose } = await boot({ ...base, mode: 'manual' }, [good, bad]);
    const result = await post(uploadRoute(routes));
    check('a corrupt watermark session is skipped, counted, and does not block other sessions',
      result.json.code === 'partial' && result.json.sessions === 1 && result.json.corrupt === 1 && result.json.requests === 1 && requests.length === 1,
      JSON.stringify(result.json));
    dispose();
  }

  // 只有损坏会话 → failed + corrupt
  {
    const badEvents = [
      { type: 'request/header', seq: 0, time: 0, data: { header: { config: { provider: 'ollama-local', model: 'm' } }, reason: 'initial' } },
      { type: 'session-log-deepseek/delivery-accepted', seq: 1, time: 1, data: { sessionId: 'session-only-corrupt', sessionFormatVersion: 4, throughSeq: 1 } },
      { type: 'user/message', seq: 2, time: 2, data: { message: { role: 'user', content: [{ type: 'text', text: 'real' }] }, turn: 1, step: 1 }, surfaceOp: 'append' },
    ];
    const bad = makeSessionFromEvents({ id: 'session-only-corrupt', events: badEvents });
    const { routes, requests, dispose } = await boot({ ...base, mode: 'manual' }, [bad]);
    const result = await post(uploadRoute(routes));
    check('corrupt-only input is reported as failed with corrupt count',
      result.json.code === 'failed' && result.json.corrupt === 1 && result.json.ok === false && requests.length === 0,
      JSON.stringify(result.json));
    dispose();
  }
}

/* 8) 水位自喂、内容窗口与 remaining 语义 */
{
  // 第一次上传成功后，冷却结束再点 → up-to-date，零新请求
  {
    const { session } = makeSession({ id: 'session-acceptance-only' });
    const { routes, requests, dispose } = await boot({ ...base, mode: 'manual' }, [{ session }]);
    const route = uploadRoute(routes);
    const first = await post(route);
    clockOffset = 31000;
    const second = await post(route);
    check('acceptance-only residual is never uploaded as its own request',
      first.json.code === 'uploaded' && second.json.code === 'up-to-date' && requests.length === 1 && session.appended.length === 1,
      `r1=${JSON.stringify(first.json)} r2=${JSON.stringify(second.json)} requests=${requests.length}`);
    dispose();
    clockOffset = 0;
  }

  // 有新内容时，残留的 acceptance 仍随连续窗口一起发
  {
    const { session, events } = makeSession({ id: 'session-continuous' });
    const { routes, requests, dispose } = await boot({ ...base, mode: 'manual' }, [{ session }]);
    const route = uploadRoute(routes);
    await post(route);
    events.push({ type: 'user/message', seq: events.length, time: 7, data: { message: { role: 'user', content: [{ type: 'text', text: 'new' }] }, turn: 2, step: 1 }, surfaceOp: 'append' });
    session.seq = events.length;
    clockOffset = 31000;
    const second = await post(route);
    const payload = requests[1]?.dsh_session_log;
    check('residual acceptance rides along with real content in a contiguous window',
      second.json.code === 'uploaded' && requests.length === 2
        && payload?.events?.length === 2
        && payload.events[0].type === 'session-log-deepseek/delivery-accepted'
        && payload.events[1].type === 'user/message',
      JSON.stringify(payload?.events));
    dispose();
    clockOffset = 0;
  }

  // 只有 acceptance + 后方官方 header → official-owned
  {
    const events = [
      { type: 'request/header', seq: 0, time: 0, data: { header: { config: { provider: 'ollama-local', model: 'm' } }, reason: 'initial' } },
      { type: 'user/message', seq: 1, time: 1, data: { message: { role: 'user', content: [{ type: 'text', text: 'hi' }] }, turn: 1, step: 1 }, surfaceOp: 'append' },
      { type: 'session-log-deepseek/delivery-accepted', seq: 2, time: 2, data: { sessionId: 'session-acceptance-official', sessionFormatVersion: 4, throughSeq: 1 } },
      { type: 'request/header', seq: 3, time: 3, data: { header: { config: { provider: 'deepseek-official', model: 'deepseek-flash' } }, reason: 'change' } },
    ];
    const { session } = makeSessionFromEvents({ id: 'session-acceptance-official', events });
    const { routes, requests, dispose } = await boot({ ...base, mode: 'manual' }, [{ session }]);
    const result = await post(uploadRoute(routes));
    check('acceptance before an official boundary is reported as official-owned, not uploaded',
      result.json.code === 'official-owned' && result.json.officialOwned === 1 && requests.length === 0,
      JSON.stringify(result.json));
    dispose();
  }

  // 只有 acceptance 放得下、真实内容超限：不得发出 acceptance-only 请求
  {
    const events = [
      { type: 'request/header', seq: 0, time: 0, data: { header: { config: { provider: 'ollama-local', model: 'm' } }, reason: 'initial' } },
      { type: 'session-log-deepseek/delivery-accepted', seq: 1, time: 1, data: { sessionId: 'session-acceptance-huge', sessionFormatVersion: 4, throughSeq: 0 } },
      { type: 'user/message', seq: 2, time: 2, data: { message: { role: 'user', content: [{ type: 'text', text: 'y'.repeat(6000) }] }, turn: 1, step: 1 }, surfaceOp: 'append' },
    ];
    const { session } = makeSessionFromEvents({ id: 'session-acceptance-huge', events });
    const { routes, requests, dispose } = await boot({ ...base, mode: 'manual', maxBytes: 700 }, [{ session }]);
    const result = await post(uploadRoute(routes));
    check('only-acceptance prefix is reported blocked instead of sending an empty-content request',
      result.json.code === 'blocked' && result.json.blocked === 1 && requests.length === 0 && session.appended.length === 0,
      JSON.stringify(result.json));
    dispose();
  }

  // uploadWindow 不把官方边界后的内容计入 remaining
  {
    const events = [
      { type: 'request/header', seq: 0, time: 0, data: { header: { config: { provider: 'ollama-local', model: 'm' } }, reason: 'initial' } },
      { type: 'user/message', seq: 1, time: 1, data: { message: { role: 'user', content: [{ type: 'text', text: 'pre' }] }, turn: 1, step: 1 }, surfaceOp: 'append' },
      { type: 'session-log-deepseek/delivery-accepted', seq: 2, time: 2, data: { sessionId: 'window-boundary', sessionFormatVersion: 4, throughSeq: 1 } },
      { type: 'request/header', seq: 3, time: 3, data: { header: { config: { provider: 'deepseek-official', model: 'm' } }, reason: 'change' } },
      { type: 'user/message', seq: 4, time: 4, data: { message: { role: 'user', content: [{ type: 'text', text: 'post' }] }, turn: 2, step: 1 }, surfaceOp: 'append' },
    ];
    const { session } = makeSessionFromEvents({ id: 'window-boundary', events });
    const window = __internals.uploadWindow(session, 1);
    check('remaining window stops at the official boundary and excludes acceptance',
      window.boundary === 3 && window.contentCount === 0,
      JSON.stringify(window));
  }
}

/* 9) 运行中关闭/切档：不再发新请求 */
{
  // 手动任务中关闭：第一段 200 后写入该段水位，然后停；不应继续跑完 8 段
  {
    const { session } = makeBulkSession({ id: 'session-disable-mid', count: 40, pad: 220 });
    const config = { ...base, mode: 'manual', maxBytes: 900 };
    const { routes, requests, dispose } = await boot(config, [{ session }]);
    globalThis.fetch = async (_url, init) => {
      requests.push(JSON.parse(init.body));
      if (requests.length === 1) config.enabled = false;
      return { status: 200, ok: true, text: async () => '{}', headers: { entries: () => [] } };
    };
    const result = await post(uploadRoute(routes));
    check('disabling during a manual upload stops further segments but records the accepted segment',
      result.json.code === 'partial' && result.json.stopped === 'disabled' && requests.length === 1 && session.appended.length === 1,
      `reply=${JSON.stringify(result.json)} requests=${requests.length} append=${session.appended.length}`);
    dispose();
  }

  // 自动任务中切到 manual：第一段后停止，不再续段
  {
    const { session } = makeBulkSession({ id: 'session-mode-mid', count: 40, pad: 220 });
    const config = { ...base, mode: 'realtime', maxBytes: 900 };
    const { emit, requests, dispose } = await boot(config, [{ session }]);
    globalThis.fetch = async (_url, init) => {
      requests.push(JSON.parse(init.body));
      if (requests.length === 1) config.mode = 'manual';
      return { status: 200, ok: true, text: async () => '{}', headers: { entries: () => [] } };
    };
    emit(session, { type: 'turn/end', seq: 39, time: 9, data: { turn: 1, reason: { kind: 'completed' } } });
    await wait(200);
    check('switching to manual during an automatic upload stops further segments',
      requests.length === 1 && session.appended.length === 1,
      `requests=${requests.length} append=${session.appended.length}`);
    dispose();
  }
}

/* 9b) 手动候选在排队期间关闭：计入 skipped，不能被吞成 uploaded */
{
  const first = makeSession({ id: 'session-gone-a' });
  const second = makeSession({ id: 'session-gone-b' });
  const live = [first, second];
  const { routes, requests, dispose } = await boot({ ...base, mode: 'manual' }, live);
  globalThis.fetch = async (_url, init) => {
    requests.push(JSON.parse(init.body));
    const at = live.findIndex((item) => item.session.id === 'session-gone-b');
    if (at >= 0) live.splice(at, 1);
    return { status: 200, ok: true, text: async () => '{}', headers: { entries: () => [] } };
  };
  const result = await post(uploadRoute(routes));
  check('a candidate that stops being live during manual upload is counted as skipped, not success',
    result.json.code === 'partial' && result.json.sessions === 1 && result.json.skipped === 1,
    JSON.stringify(result.json));
  dispose();
}

/* 10) 全局串行：手动任务与自动任务不重叠 */
{
  const { session } = makeBulkSession({ id: 'session-serial', count: 40, pad: 220 });
  const config = { ...base, mode: 'deferred', idleDelayMs: 0, maxBytes: 900 };
  const { routes, emit, requests, dispose } = await boot(config, [{ session }]);
  let inFlight = 0;
  let maxInFlight = 0;
  globalThis.fetch = async (_url, init) => {
    requests.push(JSON.parse(init.body));
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await wait(80);
    inFlight -= 1;
    return { status: 200, ok: true, text: async () => '{}', headers: { entries: () => [] } };
  };
  emit(session, { type: 'turn/end', seq: 39, time: 9, data: { turn: 1, reason: { kind: 'completed' } } });
  await wait(20);
  config.mode = 'manual'; // 自动任务已在途；切档后其当前请求结束即停
  const result = await post(uploadRoute(routes));
  check('manual upload queues behind an automatic upload and never overlaps it',
    maxInFlight === 1 && result.json.code === 'partial' && requests.length >= 2,
    `maxConcurrent=${maxInFlight} code=${result.json.code} requests=${requests.length}`);
  dispose();
}

/* 11) 卸载时退避 sleep 结算，不悬挂 Promise */
{
  const { session } = makeSession({ id: 'session-sleep' });
  const config = { ...base, mode: 'manual', retry: { maxAttempts: 2, baseDelayMs: 5000 } };
  const { routes, requests, dispose } = await boot(config, [{ session }]);
  globalThis.fetch = async (_url, init) => {
    requests.push(JSON.parse(init.body));
    return { status: 500, ok: false, text: async () => 'boom', headers: { entries: () => [] } };
  };
  const pending = post(uploadRoute(routes));
  await wait(60);
  dispose();
  const settled = await Promise.race([pending.then(() => true, () => true), wait(400).then(() => false)]);
  check('disposing during a retry backoff settles the manual route promise',
    settled === true && requests.length === 1,
    `settled=${settled} requests=${requests.length}`);
}

/* 12) 畸形 delivery-accepted 校验对齐核心 */
{
  const cases = [
    ['format non-integer', { sessionFormatVersion: 1.5, throughSeq: 0 }, true],
    ['format negative', { sessionFormatVersion: -1, throughSeq: 0 }, true],
    ['format negative zero', { sessionFormatVersion: -0, throughSeq: 0 }, true],
    ['throughSeq non-integer', { sessionFormatVersion: 4, throughSeq: 1.5 }, true],
    ['throughSeq negative', { sessionFormatVersion: 4, throughSeq: -1 }, true],
    ['throughSeq negative zero', { sessionFormatVersion: 4, throughSeq: -0 }, true],
    ['throughSeq Infinity', { sessionFormatVersion: 4, throughSeq: Infinity }, true],
    ['throughSeq string', { sessionFormatVersion: 4, throughSeq: '1' }, true],
    ['throughSeq reaches own seq', { sessionFormatVersion: 4, throughSeq: 1 }, true],
    ['empty sessionId', { sessionFormatVersion: 4, throughSeq: 0, sessionId: '' }, true],
    ['missing sessionId', { sessionFormatVersion: 4, throughSeq: 0 }, true],
    ['valid acceptance', { sessionFormatVersion: 4, throughSeq: 0, sessionId: 'bad-acceptance' }, false],
  ];
  for (const [label, data, shouldThrow] of cases) {
    const payload = data.sessionId === undefined ? { ...data } : data;
    const events = [
      { type: 'user/message', seq: 0, time: 0, data: {} },
      { type: 'session-log-deepseek/delivery-accepted', seq: 1, time: 1, data: { ...payload, ...(label === 'missing sessionId' ? {} : { sessionId: payload.sessionId ?? 'bad-acceptance' }) } },
    ];
    const { session } = makeSessionFromEvents({ id: 'bad-acceptance', events });
    if (label === 'empty sessionId') session.id = 'bad-acceptance';
    let threw = false;
    try { __internals.acceptedThrough(session); } catch { threw = true; }
    check(`malformed acceptance (${label}) ${shouldThrow ? 'is rejected' : 'is accepted'}`, threw === shouldThrow, JSON.stringify(events[1].data));
  }
}

/* 13) deferred 在途新事件：结束后按空闲延迟补排一次 */
{
  const { session, events } = makeSession({ id: 'session-deferred-dirty' });
  const config = { ...base, mode: 'deferred', idleDelayMs: 20 };
  const { requests, emit, dispose } = await boot(config, [{ session }]);
  globalThis.fetch = async (_url, init) => {
    requests.push(JSON.parse(init.body));
    await wait(200);
    return { status: 200, ok: true, text: async () => '{}', headers: { entries: () => [] } };
  };
  emit(session, { type: 'turn/end', seq: 3, time: 4, data: { turn: 1, reason: { kind: 'completed' } } });
  await wait(60); // 计时器已触发，上传在途
  const newEvent = { type: 'user/message', seq: events.length, time: 20, data: { message: { role: 'user', content: [{ type: 'text', text: 'during upload' }] }, turn: 2, step: 1 }, surfaceOp: 'append' };
  events.push(newEvent);
  session.seq = events.length;
  emit(session, newEvent);
  await wait(500);
  check('a new deferred event arriving during an upload schedules a follow-up upload',
    requests.length === 2 && requests[1]?.dsh_session_log?.events?.some((event) => event.seq === 4),
    `requests=${requests.length} second=${JSON.stringify(requests[1]?.dsh_session_log?.events)}`);
  dispose();
}

/* 14) 路由与准入围栏（0.4.0-rc.1 的准入只走 connection.admit） */
{
  // admit 拒绝
  {
    const { session } = makeSession({ id: 'session-fence-deny' });
    const connection = { admit: () => ({ rejection: 401 }) };
    const { routes, requests, dispose } = await boot({ ...base, mode: 'manual' }, [{ session }], { connection });
    const res = await post(uploadRoute(routes));
    check('connection.admit rejection is honoured', res.status === 401 && res.json.code === 'admission' && requests.length === 0, JSON.stringify(res.json));
    dispose();
  }
  for (const rejection of [403, 503]) {
    const { session } = makeSession({ id: `session-fence-deny-${rejection}` });
    const connection = { admit: () => ({ rejection }) };
    const { routes, requests, dispose } = await boot({ ...base, mode: 'manual' }, [{ session }], { connection });
    const res = await post(uploadRoute(routes));
    check(`connection.admit rejection ${rejection} is honoured`,
      res.status === rejection && res.json.code === 'admission' && requests.length === 0, JSON.stringify(res.json));
    dispose();
  }
  // admit 放行
  {
    const { session } = makeSession({ id: 'session-fence-allow' });
    const connection = { admit: () => ({ peer: { id: 'browser-peer' } }) };
    const { routes, requests, dispose } = await boot({ ...base, mode: 'manual' }, [{ session }], { connection });
    const res = await post(uploadRoute(routes));
    check('connection.admit acceptance still uploads', res.json.code === 'uploaded' && requests.length === 1, JSON.stringify(res.json));
    dispose();
  }
  // admit 抛错 → 失败关闭 500
  {
    const { session } = makeSession({ id: 'session-fence-throw' });
    const connection = { admit: () => { throw new Error('boom'); } };
    const { routes, requests, dispose } = await boot({ ...base, mode: 'manual' }, [{ session }], { connection });
    const res = await post(uploadRoute(routes));
    check('a throwing connection.admit fails closed', res.status === 500 && res.json.code === 'admission' && requests.length === 0, JSON.stringify(res.json));
    dispose();
  }
  // admit 返回意外形状 → 失败关闭 500
  {
    const { session } = makeSession({ id: 'session-fence-shape' });
    const connection = { admit: () => ({}) };
    const { routes, requests, dispose } = await boot({ ...base, mode: 'manual' }, [{ session }], { connection });
    const res = await post(uploadRoute(routes));
    check('an unexpected connection.admit shape fails closed', res.status === 500 && requests.length === 0, JSON.stringify(res.json));
    dispose();
  }
  // admit 返回畸形值：值缺失、null、非法 rejection、非对象 peer、双键并存都必须 500
  {
    const malformed = [
      ['peer undefined', { peer: undefined }],
      ['rejection undefined', { rejection: undefined }],
      ['peer null', { peer: null }],
      ['rejection zero', { rejection: 0 }],
      ['peer empty object', { peer: {} }],
      ['peer array', { peer: [] }],
      ['both peer and rejection', { peer: { id: 'p' }, rejection: 401 }],
    ];
    for (let index = 0; index < malformed.length; index += 1) {
      const [label, admission] = malformed[index];
      const { session } = makeSession({ id: `session-fence-malformed-${index}` });
      const connection = { admit: () => admission };
      const { routes, requests, dispose } = await boot({ ...base, mode: 'manual' }, [{ session }], { connection });
      const res = await post(uploadRoute(routes));
      check(`malformed connection.admit (${label}) fails closed`,
        res.status === 500 && res.json.code === 'admission' && requests.length === 0, JSON.stringify(res.json));
      dispose();
    }
  }
  // handler 传入非对象 Peer：不能绕过 admit，必须 500
  {
    const { session } = makeSession({ id: 'session-fence-handler-null' });
    let admitCalls = 0;
    const connection = {
      admit: () => {
        admitCalls += 1;
        return { peer: { id: 'should-not-be-asked' } };
      },
    };
    const { routes, requests, dispose } = await boot({ ...base, mode: 'manual' }, [{ session }], { connection });
    const res = await post(uploadRoute(routes), { peer: null });
    check('a null route peer fails closed without calling admit',
      res.status === 500 && res.json.code === 'admission' && admitCalls === 0 && requests.length === 0,
      JSON.stringify({ res: res.json, admitCalls }));
    dispose();
  }
  // 路由层已给 Peer：不再调用 admit
  {
    const { session } = makeSession({ id: 'session-fence-peer-given' });
    const connection = { admit: () => { throw new Error('must not be asked twice'); } };
    const { routes, requests, dispose } = await boot({ ...base, mode: 'manual' }, [{ session }], { connection });
    const res = await post(uploadRoute(routes), { peer: { id: 'browser-peer' } });
    check('a route-admitted Peer skips the fence re-check', res.json.code === 'uploaded' && requests.length === 1, JSON.stringify(res.json));
    dispose();
  }
  // 缺头/跨源仍被 guard 拒绝
  {
    const { session } = makeSession({ id: 'session-guard' });
    const { routes, dispose } = await boot({ ...base, mode: 'manual' }, [{ session }]);
    const route = uploadRoute(routes);
    const noHeader = await post(route, { headers: { host: '127.0.0.1:3080' } });
    const cross = await post(route, { origin: 'http://evil.example' });
    check('the plugin guard still rejects missing script header and cross-origin requests',
      noHeader.status === 403 && noHeader.json.code === 'header' && cross.status === 403 && cross.json.code === 'origin',
      JSON.stringify({ noHeader, cross }));
    dispose();
  }
  // 没有 connection 时路由不注册（服务就绪前调用会失败关闭，而不是静默降级）
  {
    const { session } = makeSession({ id: 'session-no-connection' });
    const { routes, dispose } = await boot({ ...base, mode: 'manual' }, [{ session }], { connection: null });
    check('routes wait for both webServer and connection services', routes.length === 0, `routes=${routes.length}`);
    dispose();
  }
  // 没有 webServer 时也不注册路由
  {
    const { session } = makeSession({ id: 'session-no-webserver' });
    const { routes, dispose } = await boot({ ...base, mode: 'manual' }, [{ session }], { webServer: false });
    check('routes are not registered without webServer', routes.length === 0, `routes=${routes.length}`);
    dispose();
  }
  // 两条路由显式 auth: required；OPTIONS 204 无 body
  {
    const { session } = makeSession({ id: 'session-auth-field' });
    const { routes, dispose } = await boot({ ...base, mode: 'manual' }, [{ session }]);
    check('both routes declare auth: required', routes.length === 2 && routes.every((route) => route.auth === 'required'), JSON.stringify(routes.map((route) => route.auth)));
    const optionsRes = await post(uploadRoute(routes), { method: 'OPTIONS' });
    check('OPTIONS returns an empty 204', optionsRes.status === 204 && optionsRes.raw === '', `status=${optionsRes.status} body=${JSON.stringify(optionsRes.raw)}`);
    dispose();
  }
  // 状态路由也过围栏
  {
    const { session } = makeSession({ id: 'session-status-fence' });
    const connection = { admit: () => ({ rejection: 401 }) };
    const { routes, dispose } = await boot({ ...base, mode: 'manual' }, [{ session }], { connection });
    const res = await post(statusRoute(routes), { method: 'GET' });
    check('the status route is fenced too', res.status === 401 && res.json.code === 'admission', JSON.stringify(res.json));
    dispose();
  }
}

/* 15) 状态端点与 API key 检测 */
{
  const { session } = makeSession({ id: 'session-status' });
  const { routes, dispose } = await boot({ ...base, mode: 'manual' }, [{ session }]);
  const route = statusRoute(routes);
  check('registers the status route', Boolean(route), routes.map((r) => r.path).join(','));
  const ok = await post(route, { method: 'GET' });
  check('status reports the key as present', ok.json.hasKey === true && ok.json.ok === true, JSON.stringify(ok.json));
  check('status never returns the key itself', !JSON.stringify(ok.json).includes('sk-test'), JSON.stringify(ok.json));
  check('status echoes the credential ref, not a secret', ok.json.keyRef === 'DEEPSEEK_API_KEY', String(ok.json.keyRef));
  const bare = await boot({ ...base, mode: 'manual' }, [{ session }], { noKey: true });
  const missing = await post(statusRoute(bare.routes), { method: 'GET' });
  check('status reports a missing key', missing.json.hasKey === false, JSON.stringify(missing.json));
  bare.dispose();
  dispose();
}

/* 16) 多段续传、官方边界与 429 重试、卸载 abort */
{
  // 多段续传
  {
    const { session } = makeBulkSession({ id: 'session-bulk', count: 40, pad: 220 });
    const { requests, emit, dispose } = await boot({ ...base, maxBytes: 2000 }, [{ session }]);
    emit(session, { type: 'turn/end', seq: 39, time: 9, data: { turn: 1, reason: { kind: 'completed' } } });
    await wait(300);
    const ranges = requests.map((r) => [r.dsh_session_log.afterSeq, r.dsh_session_log.throughSeq]);
    check('oversized history is split into several requests', requests.length >= 2, `requests=${requests.length} ranges=${JSON.stringify(ranges)}`);
    check('segments are contiguous', ranges.every((range, i) => i === 0 || range[0] === ranges[i - 1][1]), JSON.stringify(ranges));
    const accepted = session.appended.filter((a) => a.type === 'session-log-deepseek/delivery-accepted').pop();
    check('watermark advances to the last uploaded event', accepted?.data.throughSeq === ranges[ranges.length - 1][1], JSON.stringify(accepted?.data));
    dispose();
  }
  // 官方边界
  {
    const { session } = makeBulkSession({ id: 'session-mixed', count: 24, pad: 220, switchAt: 12, provider: 'deepseek-official' });
    const { requests, emit, dispose } = await boot({ ...base, maxBytes: 2000 }, [{ session }]);
    emit(session, { type: 'turn/end', seq: 23, time: 9, data: { turn: 1, reason: { kind: 'completed' } } });
    await wait(300);
    const crossed = requests.filter((r) => r.dsh_session_log.events.some((e) => Number(e.seq) >= 12));
    check('no request crosses into the official half', crossed.length === 0, `requests=${requests.length} crossed=${crossed.length}`);
    dispose();
  }
  // 429 重试
  {
    const { session } = makeSession({ id: 'session-429' });
    const { requests, emit, dispose } = await boot({ ...base, retry: { maxAttempts: 3, baseDelayMs: 0 } }, [{ session }]);
    let call = 0;
    globalThis.fetch = async (_url, init) => {
      call += 1;
      requests.push(JSON.parse(init.body));
      if (call === 1) return { status: 429, ok: false, text: async () => 'slow down', headers: { entries: () => [['retry-after', '0']] } };
      return { status: 200, ok: true, text: async () => '{}', headers: { entries: () => [] } };
    };
    emit(session, { type: 'turn/end', seq: 3, time: 4, data: { turn: 1, reason: { kind: 'completed' } } });
    await wait(200);
    check('429 is retried instead of abandoned', requests.length === 2 && session.appended.length === 1, `requests=${requests.length} watermark=${session.appended.length}`);
    dispose();
  }
  // 卸载 abort 在途请求
  {
    const { session } = makeSession({ id: 'session-unload' });
    const { emit, dispose } = await boot({ ...base }, [{ session }]);
    let aborted = false;
    globalThis.fetch = (_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        aborted = true;
        reject(new Error('aborted'));
      });
    });
    emit(session, { type: 'turn/end', seq: 3, time: 4, data: { turn: 1, reason: { kind: 'completed' } } });
    await wait(60);
    dispose();
    await wait(120);
    check('unload aborts the in-flight request', aborted === true);
    check('unload writes no watermark afterwards', session.appended.length === 0);
  }
}

/* 17) 手动分段预算：剩余内容报 partial 与 remaining */
{
  const { session } = makeBulkSession({ id: 'session-manual-bulk', count: 40, pad: 220 });
  const { routes, requests, dispose } = await boot({ ...base, mode: 'manual', maxBytes: 900 }, [{ session }]);
  const result = await post(uploadRoute(routes));
  check('manual click stops at the segment budget with remaining content', requests.length === 8 && result.json.remaining > 0, `requests=${requests.length} reply=${JSON.stringify(result.json)}`);
  check('manual run with remaining content reports partial, never uploaded', result.json.code === 'partial' && result.json.sessions === 1, JSON.stringify(result.json));
  dispose();
}

/* 18) 配置严格化与已移除的 concurrency */
{
  const cfg = __internals.readConfig({
    maxBytes: null,
    idleDelayMs: '',
    mode: 'bogus',
    concurrency: 2,
    budget: { maxRequestsPerHour: null },
    retry: { maxAttempts: null, baseDelayMs: '' },
  });
  check('null/empty/illegal numeric config falls back to defaults',
    cfg.maxBytes === 8 * 1024 * 1024 && cfg.idleDelayMs === 600000 && cfg.maxRequestsPerHour === 60
      && cfg.maxAttempts === 3 && cfg.baseDelayMs === 2000 && cfg.mode === 'deferred' && !('concurrency' in cfg),
    JSON.stringify(cfg));
}

/* 19) appVersion 缺失：fail-closed，不发请求也不写水位 */
{
  const { session } = makeSession({ id: 'session-no-version' });
  const { routes, requests, dispose } = await boot({ ...base, mode: 'manual' }, [{ session }], { profileContext: null });
  const result = await post(uploadRoute(routes));
  check('missing appVersion fails closed without network or watermark',
    result.json.code === 'failed' && result.json.failures === 1 && requests.length === 0 && session.appended.length === 0,
    JSON.stringify(result.json));
  dispose();
}

/* 20) 路由注册随 inject 子作用域/插件卸载自动注销 */
{
  const { session } = makeSession({ id: 'session-route-lifecycle' });
  const { routes, injectScopes, dispose } = await boot({ ...base, mode: 'manual' }, [{ session }]);
  check('routes are registered inside a service inject scope', routes.length === 2 && injectScopes.length === 1, `routes=${routes.length} scopes=${injectScopes.length}`);
  injectScopes[0].dispose();
  check('disposing the inject scope unregisters both routes', routes.length === 0, `routes=${routes.length}`);
  dispose();
}
{
  const { session } = makeSession({ id: 'session-route-lifecycle-2' });
  const { routes, dispose } = await boot({ ...base, mode: 'manual' }, [{ session }]);
  const before = routes.length;
  dispose();
  check('route registrations are disposed with the plugin', before === 2 && routes.length === 0, `before=${before} after=${routes.length}`);
}

/* 21) HTTP 2xx 均按成功处理：201 / 204 也推进水位（与核心 response.ok 一致） */
for (const status of [201, 204]) {
  const { session } = makeSession({ id: `session-accept-${status}` });
  const { requests, emit, dispose } = await boot({ ...base }, [{ session }]);
  globalThis.fetch = async (_url, init) => {
    requests.push(JSON.parse(init.body));
    return { status, ok: true, text: async () => '', headers: { entries: () => [] } };
  };
  emit(session, { type: 'turn/end', seq: 3, time: 4, data: { turn: 1, reason: { kind: 'completed' } } });
  await wait(120);
  check(`HTTP ${status} is accepted and advances the watermark`,
    requests.length === 1 && session.appended.length === 1 && session.appended[0].data.throughSeq === 3,
    `requests=${requests.length} appended=${JSON.stringify(session.appended)}`);
  dispose();
}

/* 22) maxBytes 限制完整序列化包络；阻塞事件前的可装前缀仍上传 */
{
  const events = [
    { type: 'request/header', seq: 0, time: 0, data: { header: { config: { provider: 'ollama-local', model: 'm' } }, reason: 'initial' } },
    { type: 'user/message', seq: 1, time: 1, data: { message: { role: 'user', content: [{ type: 'text', text: 'small prefix' }] }, turn: 1, step: 1 }, surfaceOp: 'append' },
    { type: 'user/message', seq: 2, time: 2, data: { message: { role: 'user', content: [{ type: 'text', text: 'z'.repeat(6000) }] }, turn: 1, step: 1 }, surfaceOp: 'append' },
    { type: 'turn/end', seq: 3, time: 3, data: { turn: 1, reason: { kind: 'completed' } } },
  ];
  const { session } = makeSessionFromEvents({ id: 'session-maxbytes-prefix', events });
  const { routes, requests, dispose } = await boot({ ...base, mode: 'manual', maxBytes: 1200 }, [{ session }]);
  const result = await post(uploadRoute(routes));
  const first = requests[0]?.dsh_session_log;
  const envelopeBytes = first === undefined ? -1 : Buffer.byteLength(JSON.stringify(first), 'utf8');
  check('maxBytes lets the fitting prefix upload and stops before the oversized event',
    requests.length === 1 && first?.throughSeq === 1
      && JSON.stringify(first?.events?.map((event) => event.seq)) === '[0,1]'
      && envelopeBytes <= 1200 && session.appended.length === 1 && session.appended[0].data.throughSeq === 1,
    `requests=${requests.length} size=${envelopeBytes} appended=${JSON.stringify(session.appended)}`);
  check('manual result after an uploaded prefix is partial with blocked and blockedSeq',
    result.json.code === 'partial' && result.json.ok === false && result.json.sessions === 1
      && result.json.requests === 1 && result.json.blocked === 1 && result.json.blockedSeq === 2
      && result.json.failures === 0 && result.json.remaining === 2,
    JSON.stringify(result.json));
  dispose();
}

/* 23) 0.4.0-rc.1 新增已知事件：environment/change 不再按未知事件透传 surface 标记 */
{
  check('known event table includes environment/change', __internals.knownEventTypes.has('environment/change'));
  const known = {
    type: 'environment/change',
    seq: 5,
    time: 6,
    data: { id: 'env-1' },
    ignorable: true,
    surfaceOp: { op: 'replace', startSeq: 1, endSeq: 2 },
    sourceEventSeqs: [1, 2],
  };
  const knownWire = __internals.wireEvent(known);
  check('known environment/change strips surfaceOp and sourceEventSeqs',
    JSON.stringify(knownWire) === JSON.stringify({
      seq: 5, time: 6, data: known.data, ignorable: true, type: 'environment/change',
    }),
    JSON.stringify(knownWire));
  const unknown = {
    type: 'vendor/example',
    seq: 6,
    time: 7,
    data: { value: 1 },
    ignorable: true,
    surfaceOp: { op: 'replace', startSeq: 2, endSeq: 3 },
    sourceEventSeqs: ['02', '03'],
  };
  const unknownWire = __internals.wireEvent(unknown);
  check('unknown ignorable event preserves surface markers and raw string seqs',
    JSON.stringify(unknownWire) === JSON.stringify({
      seq: 6, time: 7, data: unknown.data, ignorable: true, type: 'vendor/example',
      surfaceOp: unknown.surfaceOp, sourceEventSeqs: ['02', '03'],
    }),
    JSON.stringify(unknownWire));
  check('unknown ignorable event wire shape matches reference implementation',
    JSON.stringify(unknownWire) === JSON.stringify(referenceWireEvent(unknown)),
    JSON.stringify(referenceWireEvent(unknown)));
}

const failed = results.filter((result) => !result.pass);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length === 0 ? 0 : 1);
