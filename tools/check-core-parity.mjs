/**
 * 与核心包的线格式逐字节对账（DSH 0.3.0-rc.4 与 0.4.0-alpha.1）。
 *
 * 做法：读 DSH_CORE_DIR（或 app.asar）里的 @deepseek-ai/dsh-session-log-deepseek/lib/index.js，
 * 仅把 @deepseek-ai import 换成等价 stub；核心侧 collectEnvironment 使用真实
 * @deepseek-ai/dsh-host-environment 的结果（DSH_CORE_DIR 模式），插件侧使用真实
 * collectHostFacts/buildEnvironment，然后比较核心 prepare() 与插件 segment() 的完整 JSON。
 *
 * 用法：DSH_CORE_DIR=<安装根目录，其下有 node_modules/@deepseek-ai/dsh> node tools/check-core-parity.mjs
 *       DSH_ASAR=<path/to/app.asar> node tools/check-core-parity.mjs   # environment 退化为基础夹具
 *       --limit N 只取前 N 个会话（本地调试/省内存；默认全量）
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { openAsar } from './asar.mjs';

const SUPPORTED_CORES = ['0.3.0-rc.4', '0.4.0-alpha.1'];
const PLUGIN = new URL('../index.js', import.meta.url).href;
const STORE = new URL('./reference/store.mjs', import.meta.url).href;

function argValue(name) {
  const at = process.argv.indexOf(name);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1];
  const inline = process.argv.find((arg) => arg.startsWith(`${name}=`));
  return inline === undefined ? undefined : inline.slice(name.length + 1);
}

let coreVersion;
let src;
let knownList;
let asar;
let coreDir = null;
try {
  if (process.env.DSH_CORE_DIR) {
    const dir = process.env.DSH_CORE_DIR;
    coreDir = dir;
    coreVersion = JSON.parse(fs.readFileSync(path.join(dir, 'node_modules', '@deepseek-ai', 'dsh', 'package.json'), 'utf8')).version;
    src = fs.readFileSync(path.join(dir, 'node_modules', '@deepseek-ai', 'dsh-session-log-deepseek', 'lib', 'index.js'), 'utf8');
    const knownSrc = fs.readFileSync(path.join(dir, 'node_modules', '@deepseek-ai', 'dsh-session', 'lib', 'types', 'known-event-types.js'), 'utf8');
    const start = knownSrc.indexOf('KNOWN_SESSION_EVENT_TYPES = new Set([');
    const end = knownSrc.indexOf(']);', start);
    if (start < 0 || end < 0) throw new Error('cannot locate KNOWN_SESSION_EVENT_TYPES in core dir');
    knownList = [...knownSrc.slice(start, end).matchAll(/'([^']+)'/g)].map((match) => match[1]);
  } else {
    asar = openAsar();
    coreVersion = asar.version('dsh/node_modules/@deepseek-ai/dsh/package.json');
    src = asar.read('dsh/node_modules/@deepseek-ai/dsh-session-log-deepseek/lib/index.js');
    const knownSrc = asar.read('dsh/node_modules/@deepseek-ai/dsh-session/lib/types/known-event-types.js');
    const start = knownSrc.indexOf('KNOWN_SESSION_EVENT_TYPES = new Set([');
    const end = knownSrc.indexOf(']);', start);
    if (start < 0 || end < 0) throw new Error('cannot locate KNOWN_SESSION_EVENT_TYPES in asar');
    knownList = [...knownSrc.slice(start, end).matchAll(/'([^']+)'/g)].map((match) => match[1]);
  }
} catch (error) {
  console.error(String(error.message ?? error));
  process.exit(2);
}

if (!SUPPORTED_CORES.includes(coreVersion)) {
  console.error(`本插件只支持 DSH ${SUPPORTED_CORES.join(' / ')}，当前核心是 ${coreVersion}`);
  console.error('请用 DSH_CORE_DIR 指向隔离的已验证核心安装根目录（其下有 node_modules/@deepseek-ai/dsh）。');
  process.exit(2);
}

const platformName = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : process.platform;
const { __internals } = await import(PLUGIN);

/* 核心侧尽量用真正的 collectEnvironment 结果；插件侧用真正的 resolveAppVersion +
 * collectHostFacts + buildEnvironment，让 environment 的差异能反映到逐字节比较里。 */
let coreEnvironmentAttributes;
let pluginEnvironment;
let environmentSource;
if (coreDir !== null) {
  let hostEnvironment;
  try {
    hostEnvironment = await import(pathToFileURL(path.join(coreDir, 'node_modules', '@deepseek-ai', 'dsh-host-environment', 'lib', 'index.js')).href);
    coreEnvironmentAttributes = await hostEnvironment.collectEnvironment({
      timeoutMillis: 5000,
      maxOutputBytes: 16384,
      signal: new AbortController().signal,
    });
  } catch (error) {
    console.error(`cannot load real core host environment: ${error?.message ?? error}`);
    process.exit(2);
  }
  const anchor = path.join(coreDir, 'node_modules', '@deepseek-ai', 'dsh', 'package.json');
  const appVersion = __internals.resolveAppVersion({
    get: (name) => (name === 'profileContext' ? { installAnchor: anchor } : undefined),
  });
  if (typeof appVersion !== 'string' || appVersion.length === 0) {
    console.error('plugin resolveAppVersion failed for DSH_CORE_DIR');
    process.exit(2);
  }
  if (appVersion !== coreVersion) {
    console.error(`plugin resolved appVersion ${appVersion} != core ${coreVersion}`);
    process.exit(2);
  }
  const hostFacts = await __internals.collectHostFacts();
  pluginEnvironment = __internals.buildEnvironment({ appVersion, hostFacts });
  if (pluginEnvironment === undefined) {
    console.error('plugin buildEnvironment failed for DSH_CORE_DIR');
    process.exit(2);
  }
  environmentSource = 'real core collectEnvironment + plugin collectHostFacts';
} else {
  coreEnvironmentAttributes = { os_name: platformName, os_version: `${process.platform} ${os.release()}`, app_arch: process.arch };
  pluginEnvironment = {
    appVersion: coreVersion,
    osName: platformName,
    osVersion: `${process.platform} ${os.release()}`,
    appArch: process.arch,
  };
  environmentSource = 'base fixture (app.asar fallback)';
}

const preamble = [
  'const z = new Proxy(function () {}, { get: () => z, apply: () => z, set: () => true, construct: () => z });',
  'const brandString = (s) => s;',
  'const KNOWN_SESSION_EVENT_TYPES = new Set(' + JSON.stringify(knownList) + ');',
  'const SessionLogOffset = (n) => n;',
  'const SessionSeq = (n) => n;',
  'const APP_IDENTITY = { product: "deepseek-harness", version: ' + JSON.stringify(coreVersion) + ', url: "" };',
  'const collectEnvironment = async () => (' + JSON.stringify(coreEnvironmentAttributes) + ');',
  'class Service { constructor(ctx, name) { this.ctx = ctx; this.name = name; } }',
].join('\n');

src = src
  .replace(/^import z from "@deepseek-ai\/schemastery";$/m, '')
  .replace(/^import \{ collectEnvironment \} from "@deepseek-ai\/dsh-host-environment";$/m, '')
  .replace(/^import \{ APP_IDENTITY \} from "@deepseek-ai\/dsh-llm";$/m, '')
  .replace(/^import \{ Service \} from "@deepseek-ai\/cordis";$/m, '')
  .replace(/^import \{ brandString \} from "@deepseek-ai\/dsh-brand";$/m, '')
  .replace(/^import \{ KNOWN_SESSION_EVENT_TYPES, SessionLogOffset, SessionSeq \} from "@deepseek-ai\/dsh-session";$/m, '');
if (/^import .*@deepseek-ai/m.test(src)) {
  console.error('import rewrite failed');
  process.exit(2);
}

const extracted = path.join(os.tmpdir(), `core-extracted-${process.pid}.mjs`);
fs.writeFileSync(extracted, preamble + '\n' + src);

let core;
try {
  core = await import(pathToFileURL(extracted).href);
} finally {
  try { fs.rmSync(extracted, { force: true }); } catch { /* ignore */ }
}
if (typeof core.SessionLogDeepSeekService !== 'function') {
  console.error(`core bundle has no SessionLogDeepSeekService; this plugin only targets DSH ${SUPPORTED_CORES.join(' / ')}`);
  process.exit(2);
}

const store = await import(STORE);

let currentSession = null;
const ctx = {
  logger: { warn() {}, info() {}, debug() {}, error() {} },
  get: () => undefined,
  effect: (fn) => {
    const dispose = fn();
    return typeof dispose === 'function' ? dispose : () => {};
  },
  deepseekLlmApiExtensions: {
    register: (_field, impl) => { prepare = impl.prepare; },
    registerHeader: () => {},
  },
  sessions: { get: (id) => (currentSession !== null && String(currentSession.id) === String(id) ? currentSession : undefined) },
};
let prepare = null;

function fakeSession(headerObj, events) {
  return {
    header: headerObj,
    id: headerObj.id,
    seq: events.length,
    inheritedEventCount: store.inheritedEventCount(events),
    eventAt: (index) => events[index],
    snapshotEvents: (from = 0) => events.filter((event) => Number(event.seq) >= Number(from)),
    append() {},
  };
}

const allFiles = store.listSessionFiles();
const limitRaw = argValue('--limit');
let files = allFiles;
if (limitRaw !== undefined) {
  const limit = Number(limitRaw);
  if (!Number.isSafeInteger(limit) || limit < 0) {
    console.error('--limit must be a non-negative integer');
    process.exit(2);
  }
  files = files.slice(0, limit);
}
if (files.length === 0) {
  console.error('PARITY-NOT-RUN: 0 个会话可读（检查 DSH_HOME、--limit 或语料目录）');
  process.exit(2);
}

const pluginKnown = __internals.knownEventTypes;
const coreKnown = new Set(knownList);
const missingInPlugin = [...coreKnown].filter((name) => !pluginKnown.has(name));
const extraInPlugin = [...pluginKnown].filter((name) => !coreKnown.has(name));
// 插件本地表取所有受支持核心的并集：0.4.0-alpha.1 新增的 environment/change 在 0.3.0-rc.4 上是预期多出的。
const ALLOWED_EXTRA_BY_CORE = { '0.3.0-rc.4': ['environment/change'] };
const allowedExtra = new Set(ALLOWED_EXTRA_BY_CORE[coreVersion] ?? []);
const unexpectedExtra = extraInPlugin.filter((name) => !allowedExtra.has(name));
console.log(`known events        plugin=${pluginKnown.size} core=${coreKnown.size} missing=${missingInPlugin.length} extra=${extraInPlugin.length} (allowed=${[...allowedExtra].join(',') || '无'})`);
if (missingInPlugin.length > 0 || unexpectedExtra.length > 0) {
  console.error('known event type table is out of sync: ' + JSON.stringify({ missing: missingInPlugin, extra: unexpectedExtra, allowedExtra: [...allowedExtra] }));
  process.exit(1);
}

let compared = 0;
let mismatched = 0;
let coreThrew = 0;
let parseErrors = 0;
const samples = [];

for (const maxBytes of [2000, 8192, 1 << 20, 8 << 20]) {
  prepare = null;
  new core.SessionLogDeepSeekService(ctx, { enabled: { get: () => true }, maxBytes });
  if (typeof prepare !== 'function') {
    console.error('prepare not captured');
    process.exit(2);
  }
  for (const file of files) {
    let parsed;
    try {
      parsed = store.readSession(file);
    } catch (error) {
      parseErrors += 1;
      if (samples.length < 3) samples.push(`parse failed: ${file}: ${error?.message ?? error}`);
      continue;
    }
    const session = fakeSession(parsed.header, parsed.events);
    currentSession = session;
    let after;
    let pluginAfter;
    let coreOut;
    try {
      after = store.acceptedThrough(parsed.header, parsed.events);
      pluginAfter = __internals.acceptedThrough(session);
      coreOut = await prepare({ sessionId: session.id, hostname: 'api.deepseek.com' });
    } catch (error) {
      coreThrew += 1;
      if (samples.length < 3) samples.push('core/watermark threw: ' + error.message);
      currentSession = null;
      continue;
    }
    if (pluginAfter !== after) {
      mismatched += 1;
      if (samples.length < 3) samples.push(`watermark ${pluginAfter} != ${after} (both acceptedThrough implementations)`);
      currentSession = null;
      continue;
    }
    let mine;
    try {
      mine = __internals.segment(session, after, maxBytes, Infinity, pluginEnvironment);
    } catch (error) {
      mismatched += 1;
      if (samples.length < 3) samples.push('plugin threw: ' + (error?.message ?? error));
      currentSession = null;
      continue;
    }
    compared += 1;
    const a = coreOut ? JSON.stringify(coreOut.value) : null;
    const b = mine.envelope ? JSON.stringify(mine.envelope) : null;
    if (a !== b) {
      mismatched += 1;
      if (samples.length < 3) {
        samples.push(`${file} @ maxBytes=${maxBytes}\n  core=${String(a).slice(0, 240)}\n  mine=${String(b).slice(0, 240)}`);
      }
    }
    currentSession = null;
  }
}

if (compared === 0) {
  console.error('PARITY-NOT-RUN: 没有任何会话完成比对');
  process.exit(2);
}

console.log(`core version        ${coreVersion}`);
console.log(`branch              service`);
console.log(`environment source  ${environmentSource}`);
console.log(`sessions            ${files.length}`);
console.log(`comparisons         ${compared}`);
console.log(`core errors         ${coreThrew}`);
console.log(`parse errors        ${parseErrors}`);
console.log(`mismatches          ${mismatched}`);
for (const sample of samples) console.log('---\n' + sample);
process.exit(mismatched === 0 && coreThrew === 0 && parseErrors === 0 ? 0 : 1);
