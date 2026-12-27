/**
 * dsh-session-log-upload — 跨渠道会话日志上传（Host 插件）。
 *
 * 内置插件 @deepseek-ai/dsh-session-log-deepseek 只搭官方适配器的便车：它把
 * `dsh_session_log` 挂到 chat 请求上。第三方渠道（ollama-local / pi-ai / OpenAI
 * 兼容）不走那条适配器，日志就永远上不去。本插件自己发一次最小 chat 请求，
 * 把同一个顶层字段送到 api.deepseek.com，并且**用内置插件同一套水位事件**
 * （session-log-deepseek/delivery-accepted）落盘，两条路径不会互相重复。
 *
 * 支持 DSH 0.4 线且 >=0.4.0-rc.1（见 package.json 顶层 engines.dsh）。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import z from '@deepseek-ai/schemastery';

export const name = 'dsh-session-log-upload';

/**
 * 配置 schema。`enabled` 与 `mode` 是 volatile：设置页改完立即生效，不用重启。
 * volatile 字段在运行时是 accessor（`.get()`），普通字段是裸值，readConfig 两种都认。
 */
export const Config = z.object({
  enabled: z.boolean().default(false).volatile(),
  mode: z.union(['manual', 'deferred', 'realtime']).default('deferred').volatile(),
  apiKeyRef: z.string().default('DEEPSEEK_API_KEY'),
  model: z.string().default('deepseek-flash'),
  maxBytes: z.number().step(1).min(1).default(8 * 1024 * 1024),
  idleDelayMs: z.number().step(1).min(0).default(600000),
  includeSeeded: z.boolean().default(false),
  budget: z.object({
    maxRequestsPerHour: z.number().step(1).min(1).default(60),
  }).default({ maxRequestsPerHour: 60 }),
  retry: z.object({
    maxAttempts: z.number().step(1).min(1).default(3),
    baseDelayMs: z.number().step(1).min(0).default(2000),
  }).default({ maxAttempts: 3, baseDelayMs: 2000 }),
});

/** 离线验证用：把纯函数暴露给对照脚本，不影响运行路径。 */
export const __internals = {};

/** 需要 sessions 找会话、credentials 取 key。 */
export const inject = ['sessions', 'credentials'];

/** 内置插件写的水位事件类型，必须与核心包逐字一致。 */
const ACCEPTANCE_EVENT = 'session-log-deepseek/delivery-accepted';

/** 官方适配器 provider id：这一段全是它，就交给内置插件，本插件不插手。 */
const OFFICIAL_PROVIDER = 'deepseek-official';

const ENDPOINT = 'https://api.deepseek.com/chat/completions';

/**
 * 核心 KNOWN_SESSION_EVENT_TYPES 的本地副本（对照 @deepseek-ai/dsh-session 0.4.0-rc.1，66 条）。
 * 只有**未知类型** + ignorable 才透传 surfaceOp/sourceEventSeqs，已知类型一律不带。
 * 核心增删事件类型时同步本表（核心侧是生成文件 known-event-types.js）。
 */
const KNOWN_EVENT_TYPES = new Set([
  'action-cards/decision', 'agent-preset/selected', 'agent/inbox/spliced',
  'approval/asked', 'approval/decided', 'approval/policy',
  'assistant/attempt', 'assistant/message',
  'command/done', 'command/run',
  'compaction/end', 'compaction/prune', 'compaction/start', 'compaction/summary',
  'deliverables/presented', 'developer/message', 'environment/change',
  'feedback/message-delete', 'feedback/message-put', 'feedback/record',
  'goal/change', 'hook/invoked', 'hook/result', 'image/offload',
  'job/registered', 'job/settled',
  'llm/retry', 'llm/retry-started', 'model/selection', 'permission/preset', 'plan/mode',
  'request/context', 'request/header',
  'sandbox/mode', 'schedule/change',
  'session-log-deepseek/delivery-accepted',
  'session/end-seed', 'session/title', 'session/title-llm-request',
  'step/end', 'step/start',
  'subagent/catalog', 'subagent/descriptor', 'subagent/model-selection-policy',
  'system/message',
  'team/member', 'team/message/delivered', 'team/message/queued', 'team/mode', 'team/task',
  'todo/write',
  'tool-workflow/agent-end', 'tool-workflow/agent-start', 'tool-workflow/run-end', 'tool-workflow/run-start',
  'tool/call', 'tool/ptc-dispatch', 'tool/ptc-dispatch-start', 'tool/result',
  'turn/end', 'turn/start', 'user/message',
  'web/deepseek-search-llm-request', 'working-directory/change', 'workspace-root/change', 'workspace/changes',
]);

function readPackageVersion(file) {
  try {
    const pkg = JSON.parse(fs.readFileSync(file, 'utf8'));
    return typeof pkg?.version === 'string' && pkg.version.length > 0 ? pkg.version : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 取启动应用的版本（与核心 APP_IDENTITY.version 同源）。0.3.0 的 profile 由
 * profileContext.installAnchor 标记核心安装位置；拿不到稳定来源时退回 argv 扫描。
 * 返回 undefined 表示无法可靠构造必填的 environment.appVersion，由调用方 fail-closed。
 */
function resolveAppVersion(ctx) {
  let anchor;
  try {
    anchor = ctx?.get?.('profileContext')?.installAnchor;
  } catch {
    anchor = undefined;
  }
  if (typeof anchor === 'string' && anchor.length > 0) {
    const dir = path.dirname(anchor);
    const candidates = [
      path.join(dir, '..', 'dsh-llm', 'package.json'),
      path.join(dir, 'dsh', 'node_modules', '@deepseek-ai', 'dsh-llm', 'package.json'),
      path.join(dir, 'node_modules', '@deepseek-ai', 'dsh-llm', 'package.json'),
      anchor,
    ];
    for (const file of candidates) {
      const version = readPackageVersion(file);
      if (version !== undefined) return version;
    }
  }
  for (const spec of ['@deepseek-ai/dsh-llm/package.json', '@deepseek-ai/dsh/package.json']) {
    try {
      const resolved = import.meta.resolve(spec);
      if (typeof resolved === 'string' && resolved.startsWith('file:')) {
        const version = readPackageVersion(new URL(resolved));
        if (version !== undefined) return version;
      }
    } catch {
      /* 下一个来源 */
    }
  }
  for (const arg of process.argv) {
    if (typeof arg !== 'string') continue;
    const normalized = arg.replace(/\\/g, '/');
    for (const pkg of ['dsh-llm', 'dsh']) {
      const marker = `/@deepseek-ai/${pkg}/`;
      const at = normalized.lastIndexOf(marker);
      if (at < 0) continue;
      const dir = normalized.slice(0, at + `/@deepseek-ai/${pkg}`.length);
      const version = readPackageVersion(path.join(dir, 'package.json'));
      if (version !== undefined) return version;
    }
  }
  return undefined;
}

function platformLabel(platformName) {
  return platformName === 'win32' ? 'windows' : platformName === 'darwin' ? 'macos' : platformName;
}

/** 仅用 Node 自带事实构造 environment 基础字段；可选字段由平台探测补充。 */
function baseHostFacts(platform = process.platform, release = os.release(), arch = process.arch) {
  return {
    osName: platformLabel(platform),
    osVersion: `${platform} ${release}`,
    appArch: arch,
  };
}

function runCommand(file, args, timeoutMs = 5000) {
  return new Promise((resolve) => {
    try {
      execFile(file, args, {
        timeout: timeoutMs,
        windowsHide: true,
        maxBuffer: 64 * 1024,
        encoding: 'utf8',
      }, (error, stdout) => {
        resolve(error ? undefined : String(stdout));
      });
    } catch {
      resolve(undefined);
    }
  });
}

const WINDOWS_VERSION_QUERY = `
$ErrorActionPreference = 'Stop'
$r = Get-Item -LiteralPath 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion'
@{ major = $r.GetValue('CurrentMajorVersionNumber'); minor = $r.GetValue('CurrentMinorVersionNumber'); build = $r.GetValue('CurrentBuildNumber'); revision = $r.GetValue('UBR') } | ConvertTo-Json -Compress
`;

const WINDOWS_CPU_QUERY = `
$ErrorActionPreference = 'Stop'
ConvertTo-Json -Compress -InputObject @(Get-CimInstance -ClassName Win32_Processor -Property NumberOfCores,Architecture | ForEach-Object { @{ cores = $_.NumberOfCores; architecture = $_.Architecture } })
`;

function parseWindowsHostFacts(versionText, cpuText) {
  const out = {};
  try {
    const version = JSON.parse(versionText ?? '');
    if (version !== null && typeof version === 'object') {
      const { major, minor, build, revision } = version;
      if (typeof build === 'string' && /^\d+$/.test(build)) out.osBuild = build;
      const full = Number.isInteger(major) && major >= 0
        && Number.isInteger(minor) && minor >= 0
        && typeof build === 'string' && /^\d+$/.test(build)
        && Number.isInteger(revision) && revision >= 0
        ? `${major}.${minor}.${build}.${revision}` : undefined;
      if (full !== undefined) {
        out.osVersion = full;
        out.osVersionFull = full;
      }
    }
  } catch {
    /* 版本探测失败时省略可选字段 */
  }
  try {
    const cpus = JSON.parse(cpuText ?? '');
    const archMap = { 0: 'ia32', 5: 'arm', 9: 'x64', 12: 'arm64' };
    if (Array.isArray(cpus) && cpus.length > 0) {
      const arch = cpus[0]?.architecture;
      if (arch != null && archMap[arch] !== undefined && cpus.every((cpu) => cpu?.architecture === arch)) {
        out.osArch = archMap[arch];
      }
    }
  } catch {
    /* CPU 探测失败时省略 osArch */
  }
  return out;
}

function parseDarwinHostFacts(swVersText, armText) {
  const out = {};
  if (typeof swVersText === 'string') {
    const values = new Map();
    for (const line of swVersText.trim().split(/\r?\n/)) {
      const at = line.indexOf(':');
      if (at > 0) values.set(line.slice(0, at).trim(), line.slice(at + 1).trim());
    }
    const product = values.get('ProductVersion');
    const extra = values.get('ProductVersionExtra') || undefined;
    const match = typeof product === 'string' ? /^(\d+(?:\.\d+){1,2})(?: (\([a-z]\)))?$/.exec(product) : null;
    const build = values.get('BuildVersion');
    if (match !== null && (extra === undefined || /^\([a-z]\)$/.test(extra))
      && (match[2] === undefined || extra === undefined || match[2] === extra)) {
      const suffix = match[2] ?? extra;
      out.osVersionFull = suffix === undefined ? product : `${match[1]} ${suffix}`;
    }
    if (typeof build === 'string' && /^\d+[A-Za-z]\d+[a-z]?$/.test(build)) out.osBuild = build;
  }
  if (typeof armText === 'string') {
    const match = /hw\.optional\.arm64:\s*([01])/.exec(armText);
    if (match !== null) out.osArch = match[1] === '1' ? 'arm64' : 'x64';
    else if (armText.trim() === '') out.osArch = 'x64';
  }
  return out;
}

/** 每进程只采集一次宿主事实；可选探测失败时相应字段省略。 */
let hostFactsPromise;
function collectHostFacts() {
  if (hostFactsPromise !== undefined) return hostFactsPromise;
  hostFactsPromise = (async () => {
    const facts = baseHostFacts();
    try {
      if (process.platform === 'win32') {
        const root = process.env.SystemRoot;
        if (root === undefined || root === '') return facts;
        const powershell = path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
        const encode = (script) => Buffer.from(script, 'utf16le').toString('base64');
        const [versionText, cpuText] = await Promise.all([
          runCommand(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encode(WINDOWS_VERSION_QUERY)]),
          runCommand(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encode(WINDOWS_CPU_QUERY)]),
        ]);
        Object.assign(facts, parseWindowsHostFacts(versionText, cpuText));
      } else if (process.platform === 'darwin') {
        const [swVersText, armText] = await Promise.all([
          runCommand('/usr/bin/sw_vers', []),
          runCommand('/usr/sbin/sysctl', ['-i', 'hw.optional.arm64']),
        ]);
        Object.assign(facts, parseDarwinHostFacts(swVersText, armText));
      }
    } catch {
      /* 保留基础事实 */
    }
    return facts;
  })().catch(() => baseHostFacts());
  return hostFactsPromise;
}

/** 按核心 DeepSeekSessionLogWireEnvironment 的字段顺序组装 environment。 */
function buildEnvironment({ appVersion, hostFacts, execution } = {}) {
  if (typeof appVersion !== 'string' || appVersion.length === 0) return undefined;
  const facts = hostFacts ?? {};
  const environment = { appVersion, osName: facts.osName };
  if (facts.osVersion !== undefined) environment.osVersion = facts.osVersion;
  if (facts.osVersionFull !== undefined) environment.osVersionFull = facts.osVersionFull;
  if (facts.osBuild !== undefined) environment.osBuild = facts.osBuild;
  if (facts.osArch !== undefined) environment.osArch = facts.osArch;
  environment.appArch = facts.appArch;
  if (execution !== null && typeof execution === 'object') {
    for (const key of ['shellImpl', 'shellVersion', 'sandboxMode', 'sandboxRunner', 'sandboxEnforcement']) {
      if (execution[key] !== undefined) environment[key] = execution[key];
    }
  }
  return environment;
}

/** 单次运行最多连续发几段，防止一个超大历史会话把限流配额一次打光。 */
const MAX_SEGMENTS_PER_RUN = 8;

/** 连续失败超过这个次数就不再自动重排（等下一次 turn/end 或手动点击）。 */
const MAX_AUTO_RETRY_STREAK = 3;

/** 一次触发里最多自动续几轮（每轮 MAX_SEGMENTS_PER_RUN 段）。 */
const MAX_DRAIN_ROUNDS = 4;

const DEFAULTS = {
  enabled: false,
  mode: 'deferred',
  apiKeyRef: 'DEEPSEEK_API_KEY',
  model: 'deepseek-flash',
  maxBytes: 8 * 1024 * 1024,
  idleDelayMs: 600000,
  includeSeeded: false,
  maxRequestsPerHour: 60,
  maxAttempts: 3,
  baseDelayMs: 2000,
};

/** volatile 字段是 accessor，普通字段是裸值；两种都读成裸值。 */
function pick(value, fallback) {
  if (value !== null && typeof value === 'object' && typeof value.get === 'function') {
    try {
      const inner = value.get();
      return inner === undefined ? fallback : inner;
    } catch {
      return fallback;
    }
  }
  return value === undefined ? fallback : value;
}

/** 数字字段：只接受数字或非空数字字符串；null/空串/NaN 一律回落，避免被 Number() 悄悄变成 0。 */
function num(value, fallback, min = -Infinity) {
  const raw = pick(value, undefined);
  let parsed;
  if (typeof raw === 'number') parsed = raw;
  else if (typeof raw === 'string' && raw.trim() !== '') parsed = Number(raw);
  else return fallback;
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, parsed);
}

/** 读一次 config，每次触发都重读：设置页改完（volatile）下一次触发就是新值。 */
function readConfig(raw) {
  const cfg = raw ?? {};
  const budget = cfg.budget ?? {};
  const retry = cfg.retry ?? {};
  const modeRaw = pick(cfg.mode, DEFAULTS.mode);
  const mode = ['manual', 'deferred', 'realtime'].includes(modeRaw) ? modeRaw : DEFAULTS.mode;
  return {
    enabled: Boolean(pick(cfg.enabled, DEFAULTS.enabled)),
    mode,
    apiKeyRef: String(pick(cfg.apiKeyRef, DEFAULTS.apiKeyRef)),
    model: String(pick(cfg.model, DEFAULTS.model)),
    maxBytes: num(cfg.maxBytes, DEFAULTS.maxBytes, 1),
    idleDelayMs: num(cfg.idleDelayMs, DEFAULTS.idleDelayMs, 0),
    includeSeeded: Boolean(pick(cfg.includeSeeded, DEFAULTS.includeSeeded)),
    maxRequestsPerHour: num(budget.maxRequestsPerHour, DEFAULTS.maxRequestsPerHour, 1),
    maxAttempts: Math.max(1, num(retry.maxAttempts, DEFAULTS.maxAttempts, 1)),
    baseDelayMs: num(retry.baseDelayMs, DEFAULTS.baseDelayMs, 0),
  };
}

/* ────────────────────────── 线格式（与核心等价） ────────────────────────── */

function wireHeader(session) {
  const header = session.header;
  const out = {
    version: header.version,
    id: String(header.id),
    createdAt: header.createdAt,
  };
  if (header.cwd !== undefined) out.cwd = header.cwd;
  if (header.parentSession !== undefined) out.parentSession = String(header.parentSession);
  if (header.isSeeded) {
    const seedLength = Number(session.inheritedEventCount);
    if (Number.isFinite(seedLength) && seedLength >= 0) out.seedLength = seedLength;
  }
  if (header.origin !== undefined) out.origin = header.origin;
  if (header.delegationDepth !== undefined) out.delegationDepth = header.delegationDepth;
  if (header.agentPreset !== undefined) out.agentPreset = header.agentPreset;
  return out;
}

function wireSurfaceOp(op) {
  if (op === 'append') return op;
  return { op: 'replace', startSeq: Number(op.startSeq), endSeq: Number(op.endSeq) };
}

function wireEvent(event) {
  const common = {
    seq: Number(event.seq),
    time: event.time,
    data: event.data,
  };
  if (event.ignorable !== undefined) common.ignorable = event.ignorable;

  switch (event.type) {
    case 'developer/message':
    case 'system/message':
    case 'user/message':
    case 'tool/result': {
      const out = { ...common, type: event.type, surfaceOp: wireSurfaceOp(event.surfaceOp) };
      if (event.sourceEventSeqs !== undefined) out.sourceEventSeqs = event.sourceEventSeqs.map(Number);
      return out;
    }
    case 'assistant/message':
      return { ...common, type: event.type, surfaceOp: wireSurfaceOp(event.surfaceOp) };
    default:
      // 只有"未知类型 + ignorable"才原样透传 surfaceOp / sourceEventSeqs（与核心一致）。
      if (!KNOWN_EVENT_TYPES.has(event.type) && event.ignorable === true) {
        const out = { ...common, type: event.type };
        if (event.surfaceOp !== undefined) out.surfaceOp = event.surfaceOp;
        if (event.sourceEventSeqs !== undefined) out.sourceEventSeqs = event.sourceEventSeqs;
        return out;
      }
      return { ...common, type: event.type };
  }
}

function jsonBytes(value) {
  try {
    const text = JSON.stringify(value);
    return text === undefined ? Infinity : Buffer.byteLength(text, 'utf8');
  } catch {
    return Infinity;
  }
}

/* ────────────────────────── 会话读取与判定 ────────────────────────── */

/** 已接受水位折叠缓存：WeakMap 跟着 session 对象走，退出即回收。 */
const folds = new WeakMap();

function corruptWatermark(message) {
  const error = new Error(message);
  error.code = 'CORRUPT_WATERMARK';
  return error;
}

/**
 * 对齐核心的 acceptedThrough：格式版本与水位按安全整数/非负/非 -0 校验，
 * throughSeq 必须小于 acceptance 事件自身 seq，sessionId 必须是非空字符串；
 * 畸形时抛错而不是把它当成更大的水位。
 */
function acceptedThrough(session) {
  const previous = folds.get(session) ?? { scanned: 0, through: -1 };
  let through = previous.through;
  const length = Number(session.seq);
  for (let index = previous.scanned; index < length; index += 1) {
    const event = session.eventAt(index);
    if (event === undefined) {
      throw corruptWatermark(`dsh-session-log-upload: missing event ${index} below captured length ${length}`);
    }
    if (event.type !== ACCEPTANCE_EVENT) continue;
    const data = event.data ?? {};
    const format = data.sessionFormatVersion ?? 0;
    if (!Number.isSafeInteger(format) || format < 0 || Object.is(format, -0)) {
      throw corruptWatermark(`dsh-session-log-upload: malformed acceptance format version at seq ${event.seq}`);
    }
    if (format !== session.header.version) continue;
    const throughSeq = data.throughSeq;
    if (!Number.isSafeInteger(throughSeq) || throughSeq < 0 || Object.is(throughSeq, -0)) {
      throw corruptWatermark(`dsh-session-log-upload: malformed acceptance watermark at seq ${event.seq}`);
    }
    if (typeof data.sessionId !== 'string' || data.sessionId.length === 0 || throughSeq >= Number(event.seq)) {
      throw corruptWatermark(`dsh-session-log-upload: malformed acceptance watermark at seq ${event.seq}`);
    }
    if (data.sessionId !== String(session.id)) continue;
    if (throughSeq > through) through = throughSeq;
  }
  folds.set(session, { scanned: length, through });
  return through;
}

function eventsFrom(session, fromSeq) {
  const length = Number(session.seq);
  if (fromSeq >= length) return [];
  return session.snapshotEvents(fromSeq);
}

/**
 * 实际起始水位。
 * seeded 子会话：默认跳过；includeSeeded 时从继承段之后开始，只传它自己新增的部分。
 * 继承长度缺失/非法时抛 SEEDED_UNKNOWN，由调用方跳过并告警，不能回退到 accepted 重传继承段。
 */
function effectiveAfter(session, cfg) {
  if (session.header.isSeeded && !cfg.includeSeeded) return null;
  const accepted = acceptedThrough(session);
  if (session.header.isSeeded) {
    const inherited = session.inheritedEventCount;
    if (!Number.isSafeInteger(inherited) || inherited < 0) {
      const error = new Error('seeded session has invalid inheritedEventCount');
      error.code = 'SEEDED_UNKNOWN';
      throw error;
    }
    return Math.max(accepted, inherited - 1);
  }
  return accepted;
}

/**
 * 水位之前最近一条 request/header 的 provider：区间内没 header 时靠它判定渠道。
 * 水位只增不减，所以按会话缓存"已扫到哪、最后一个 provider 是谁"，避免每次都倒走全表。
 */
const carryCache = new WeakMap();

function carryProvider(session, afterSeq) {
  const last = Math.min(Number(afterSeq), Number(session.seq) - 1);
  if (!Number.isFinite(last) || last < 0) return undefined;

  let cache = carryCache.get(session);
  if (cache === undefined) {
    cache = { scanned: -1, provider: undefined };
    carryCache.set(session, cache);
  }

  if (last > cache.scanned) {
    for (let index = cache.scanned + 1; index <= last; index += 1) {
      const event = session.eventAt(index);
      if (event?.type !== 'request/header') continue;
      const provider = event.data?.header?.config?.provider;
      if (typeof provider === 'string' && provider.length > 0) cache.provider = provider;
    }
    cache.scanned = last;
    return cache.provider;
  }

  for (let index = last; index >= 0; index -= 1) {
    const event = session.eventAt(index);
    if (event?.type !== 'request/header') continue;
    const provider = event.data?.header?.config?.provider;
    if (typeof provider === 'string' && provider.length > 0) return provider;
  }
  return undefined;
}

/**
 * 管着"水位之后这段事件"的渠道：水位之后第一条 request/header；
 * 如果后面再没有 header，就沿用之前最近的（carry）。
 */
function governingProvider(session, afterSeq) {
  for (const event of eventsFrom(session, afterSeq + 1)) {
    if (event.type !== 'request/header') continue;
    const provider = event.data?.header?.config?.provider;
    if (typeof provider === 'string' && provider.length > 0) return provider;
  }
  return carryProvider(session, afterSeq);
}

/**
 * 当前可上传窗口：从 afterSeq+1 到第一条官方 request/header（不含）之间，
 * 统计非 acceptance 的内容事件数。remaining 只算这一段，不能把官方边界后的内容算进来。
 */
function uploadWindow(session, afterSeq) {
  let contentCount = 0;
  let firstContentSeq = -1;
  let boundary = -1;
  for (const event of eventsFrom(session, afterSeq + 1)) {
    if (event.type === 'request/header' && event.data?.header?.config?.provider === OFFICIAL_PROVIDER) {
      boundary = Number(event.seq);
      break;
    }
    if (event.type === ACCEPTANCE_EVENT) continue;
    contentCount += 1;
    if (firstContentSeq === -1) firstContentSeq = Number(event.seq);
  }
  return { boundary, contentCount, firstContentSeq };
}

/** 一次判定当前窗口归谁：直接决定上传、官方归属、已是最新或等待。 */
function inspectUploadWindow(session, cfg) {
  const startAfter = effectiveAfter(session, cfg);
  if (startAfter === null) return { kind: 'seeded', startAfter };
  if (Number(session.seq) <= startAfter + 1) return { kind: 'up-to-date', startAfter };
  const window = uploadWindow(session, startAfter);
  if (window.contentCount === 0) {
    return { kind: window.boundary !== -1 ? 'official-only' : 'up-to-date', startAfter, window };
  }
  const governing = governingProvider(session, startAfter);
  if (governing === undefined) return { kind: 'no-provider', startAfter, window };
  if (governing === OFFICIAL_PROVIDER) return { kind: 'official-only', startAfter, window };
  return { kind: 'upload', startAfter, window, boundary: window.boundary };
}

/** 待传区间里出现过哪些 provider；只有非官方渠道才归本插件管。 */
function classify(session, afterSeq) {
  const routes = new Map();
  for (const event of eventsFrom(session, afterSeq + 1)) {
    if (event.type !== 'request/header') continue;
    const config = event.data?.header?.config;
    if (!config?.provider) continue;
    const route = `${config.provider}/${config.model ?? '?'}`;
    routes.set(route, (routes.get(route) ?? 0) + 1);
  }
  const entries = [...routes.entries()].map(([route, count]) => ({
    route,
    count,
    official: route.startsWith(`${OFFICIAL_PROVIDER}/`),
  }));
  if (entries.length === 0) {
    const carry = carryProvider(session, afterSeq);
    if (carry !== undefined) {
      entries.push({ route: `${carry}/?`, count: 0, official: carry === OFFICIAL_PROVIDER, carried: true });
    }
  }
  return {
    routes: entries,
    hasNonOfficial: entries.some((entry) => !entry.official),
    hasAny: entries.length > 0,
  };
}

/** 从 afterSeq 之后切出不超过 maxBytes 的最长连续段（记账法与核心一致）。 */
function segment(session, afterSeq, maxBytes, stopBefore = Infinity, environment) {
  if (environment === undefined || environment === null || typeof environment !== 'object') {
    throw new TypeError('dsh-session-log-upload: environment is required');
  }
  const envelope = {
    version: 1,
    sessionFormatVersion: session.header.version,
    session: wireHeader(session),
    environment,
    afterSeq,
  };
  let bytes = jsonBytes({ ...envelope, throughSeq: 0, events: [] }) - 1;
  const chosen = [];
  const pending = eventsFrom(session, afterSeq + 1).filter((event) => Number(event.seq) < stopBefore);
  let blockedSeq = null;

  for (const event of pending) {
    let wire;
    try {
      wire = wireEvent(event);
    } catch {
      blockedSeq = Number(event.seq);
      break;
    }
    const next = bytes + (chosen.length === 0 ? 0 : 1) + jsonBytes(wire);
    if (next + String(event.seq).length > maxBytes) {
      blockedSeq = Number(event.seq);
      break;
    }
    bytes = next;
    chosen.push(wire);
  }

  if (chosen.length === 0) return { envelope: null, bytes: 0, blockedSeq };
  const throughSeq = chosen[chosen.length - 1].seq;
  const full = { ...envelope, throughSeq, events: chosen };
  const actual = jsonBytes(full);
  if (actual > maxBytes) return { envelope: null, bytes: 0, blockedSeq: throughSeq };
  return { envelope: full, bytes: actual, blockedSeq };
}

/* ────────────────────────── 上传 ────────────────────────── */

/**
 * 在途请求的控制器：卸载时要能主动掐断，否则卸载后还会写水位。
 * 集合由调用方持有（每个插件实例一份），卸载不会误伤同进程的其它实例。
 */
async function postOnce(body, apiKey, controllers, timeoutMs = 60000) {
  const controller = new AbortController();
  controllers.add(controller);
  const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs);
  try {
    const response = await fetch(ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await response.text();
    return {
      status: response.status,
      ok: response.ok,
      body: text.slice(0, 200),
      headers: typeof response.headers?.entries === 'function' ? Object.fromEntries(response.headers.entries()) : {},
    };
  } finally {
    clearTimeout(timer);
    controllers.delete(controller);
  }
}

/** 429 的 Retry-After：秒数或 HTTP 日期，解析不出就交给指数退避。 */
function parseRetryAfter(headers, status) {
  if (status !== 429) return undefined;
  const raw = headers?.['retry-after'];
  if (raw === undefined) return undefined;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 600000);
  const date = Date.parse(raw);
  if (!Number.isNaN(date)) return Math.min(Math.max(0, date - Date.now()), 600000);
  return undefined;
}

export function apply(ctx, config) {
  const logger = ctx.logger;
  const log = (level, message) => {
    try {
      logger?.[level]?.(`dsh-session-log-upload: ${message}`);
    } catch {
      /* 日志失败也不能影响会话 */
    }
  };

  /** 每个会话一个待执行定时器。 */
  const timers = new Map();
  /** 已排队/正在执行的自动任务所属会话，防止同一会话叠多条上传链。 */
  const active = new Set();
  /** 上传在途/排队期间又来了新事件：结束后再排一次。 */
  const dirty = new Set();
  /** 全局串行链：自动与手动上传都从这里排队。 */
  let chain = Promise.resolve();
  /** 限流窗口里的请求时间戳。 */
  const requestLog = [];
  /** 官方优先窗口每个会话只提醒一次。 */
  const officialNotified = new WeakSet();
  /** 每个会话连续失败次数：超过上限就不再自动重排，避免永久抢额度。 */
  const failStreak = new Map();
  /** 每个会话连续自动续传的轮数（防止喂自己）。 */
  const drainRounds = new Map();
  /** 阻塞事件只告警一次（WeakMap：会话销毁即回收）。 */
  const blockedWarned = new WeakMap();
  /** 每会话每类告警只打一次。 */
  const warned = new WeakMap();
  /** 计数器，观测用。 */
  const stats = { ok: 0, fail: 0, bytes: 0, skipped: 0 };
  /** 本实例在途请求的控制器。 */
  const activeControllers = new Set();
  /** 卸载时唤醒等待中的退避 sleep。 */
  const lifetime = new AbortController();
  /** 手动上传的冷却与单飞。 */
  let lastManualAt = 0;
  let manualBusy = false;
  const MANUAL_COOLDOWN_MS = 30_000;
  let disposed = false;
  let appVersionCache;

  const warnOnce = (session, key, message) => {
    let keys = warned.get(session);
    if (keys === undefined) {
      keys = new Set();
      warned.set(session, keys);
    }
    if (keys.has(key)) return;
    keys.add(key);
    log('warn', message);
  };

  const clearTimer = (sessionId) => {
    const timer = timers.get(sessionId);
    if (timer !== undefined) {
      clearTimeout(timer);
      timers.delete(sessionId);
    }
  };

  const takeBudget = (cfg) => {
    const now = Date.now();
    const windowMs = 60 * 60 * 1000;
    while (requestLog.length > 0 && now - requestLog[0] > windowMs) requestLog.shift();
    if (requestLog.length >= Math.max(1, cfg.maxRequestsPerHour)) return false;
    requestLog.push(now);
    return true;
  };

  async function resolveKey(cfg) {
    try {
      const resolved = await ctx.credentials.resolve(cfg.apiKeyRef);
      if (resolved?.value) return resolved.value;
    } catch (error) {
      log('warn', `credential lookup failed: ${error?.message ?? error}`);
    }
    const fallback = process.env[cfg.apiKeyRef];
    return fallback || undefined;
  }

  /** 版本与宿主事实每次按当前 ctx 解析；appVersion 取不到时返回 undefined（fail-closed）。 */
  async function environmentFor(session) {
    if (appVersionCache === undefined) appVersionCache = resolveAppVersion(ctx);
    if (typeof appVersionCache !== 'string' || appVersionCache.length === 0) return undefined;
    const facts = await collectHostFacts();
    let execution;
    try {
      const otel = ctx.get?.('otel');
      if (otel && typeof otel.snapshotExecutionEnvironment === 'function') {
        execution = otel.snapshotExecutionEnvironment(session);
      }
    } catch (error) {
      log('warn', `otel execution environment unavailable: ${error?.message ?? error}`);
    }
    return buildEnvironment({ appVersion: appVersionCache, hostFacts: facts, execution });
  }

  /** 退避等待：定时到点或本插件卸载都会结算，不再留下永不 resolve 的 Promise。 */
  function sleep(ms) {
    if (disposed || ms <= 0) return Promise.resolve();
    return new Promise((resolve) => {
      const signal = lifetime.signal;
      let settled = false;
      const timer = setTimeout(finish, ms);
      function finish() {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal.removeEventListener('abort', finish);
        resolve();
      }
      if (signal.aborted) finish();
      else signal.addEventListener('abort', finish, { once: true });
    });
  }

  /** 全局串行队列。 */
  function serialize(task) {
    const run = chain.then(task, task);
    chain = run.then(() => undefined, () => undefined);
    return run;
  }

  /** 一个会话的一次完整上传（必要时连发多段）。 */
  async function uploadSession(session, options = {}) {
    const manual = options.manual === true;
    const sessionId = String(session.id);
    let uploaded = 0;
    let failures = 0;
    let bytes = 0;
    let cfg = readConfig(config);
    const report = (status, extra = {}) => ({ status, requests: uploaded, failures, bytes, ...extra });

    if (disposed) return report('disposed');
    if (!cfg.enabled) return report('disabled');
    if (!manual && cfg.mode === 'manual') return report('mode-off');

    const live = typeof ctx.sessions.get === 'function' ? ctx.sessions.get(session.id) : session;
    if (live === undefined) {
      clearTimer(sessionId);
      log('debug', `session=${sessionId} skipped (session no longer live)`);
      return report('gone');
    }
    session = live;

    const handleWindowError = (error) => {
      if (error?.code === 'SEEDED_UNKNOWN') {
        warnOnce(session, 'seeded-unknown', `session=${sessionId} skipped (seeded session lacks a valid inheritedEventCount)`);
        return report('seeded-unknown');
      }
      warnOnce(session, 'corrupt-watermark', `session=${sessionId} skipped (malformed delivery-accepted watermark: ${error?.message ?? error})`);
      return report('corrupt', { corrupt: 1 });
    };

    const handleClosedState = (state, round) => {
      if (state.kind === 'seeded') {
        if (round === 0) stats.skipped += 1;
        return report('seeded');
      }
      if (state.kind === 'up-to-date') return report('up-to-date');
      if (state.kind === 'no-provider') {
        if (round === 0) {
          stats.skipped += 1;
          log('debug', `session=${sessionId} skipped (no provider record)`);
        }
        return report('no-provider');
      }
      if (state.kind === 'official-only') {
        if (round === 0) {
          stats.skipped += 1;
          if (!officialNotified.has(session)) {
            officialNotified.add(session);
            log('warn', `session=${sessionId} pending window starts with an official request; built-in uploader owns it and has not advanced the watermark (enable the built-in switch if this stalls)`);
          }
        }
        return report('official-only');
      }
      return report(state.kind);
    };

    let state;
    try {
      state = inspectUploadWindow(session, cfg);
    } catch (error) {
      return handleWindowError(error);
    }
    if (state.kind !== 'upload') return handleClosedState(state, 0);

    const apiKey = await resolveKey(cfg);
    if (!apiKey) {
      log('warn', `session=${sessionId} skipped: no credential at ${cfg.apiKeyRef}`);
      return report('no-key');
    }

    const remainingContent = (cfgNow) => {
      try {
        const after = effectiveAfter(session, cfgNow);
        if (after === null) return 0;
        return uploadWindow(session, after).contentCount;
      } catch {
        return 0;
      }
    };

    let previousThrough = -1;
    for (let round = 0; round < MAX_SEGMENTS_PER_RUN; round += 1) {
      if (disposed) return report('disposed');
      cfg = readConfig(config);
      if (!cfg.enabled) return report('disabled');
      if (!manual && cfg.mode === 'manual') return report('mode-off');

      try {
        state = inspectUploadWindow(session, cfg);
      } catch (error) {
        return handleWindowError(error);
      }
      if (state.kind !== 'upload') return handleClosedState(state, round);

      const startAfter = state.startAfter;
      const boundary = state.boundary === -1 ? Infinity : state.boundary;
      let environment;
      try {
        environment = await environmentFor(session);
      } catch (error) {
        log('warn', `environment resolution failed: ${error?.message ?? error}`);
        environment = undefined;
      }
      if (environment === undefined) {
        failures += 1;
        warnOnce(session, 'environment', `session=${sessionId} skipped (environment unavailable: appVersion or host facts missing)`);
        return report('environment-unavailable', { remaining: state.window.contentCount });
      }

      const seg = segment(session, startAfter, cfg.maxBytes, boundary, environment);
      if (!seg.envelope) {
        const blocked = seg.blockedSeq;
        if (blockedWarned.get(session) !== blocked) {
          blockedWarned.set(session, blocked);
          log('warn', `session=${sessionId} event ${blocked} exceeds maxBytes ${cfg.maxBytes}; watermark stays at ${startAfter}`);
        }
        return report('blocked', { blockedSeq: blocked, remaining: state.window.contentCount });
      }
      const envelope = seg.envelope;
      if (!envelope.events.some((event) => event.type !== ACCEPTANCE_EVENT)) {
        const blocked = state.window.firstContentSeq !== -1 ? state.window.firstContentSeq : (seg.blockedSeq ?? null);
        if (blockedWarned.get(session) !== blocked) {
          blockedWarned.set(session, blocked);
          log('warn', `session=${sessionId} event ${blocked} exceeds maxBytes ${cfg.maxBytes}; watermark stays at ${startAfter}`);
        }
        return report('blocked', { blockedSeq: blocked, remaining: state.window.contentCount });
      }

      const body = {
        model: cfg.model,
        messages: [{ role: 'user', content: '.' }],
        max_tokens: 1,
        stream: false,
        dsh_session_log: envelope,
      };

      let lastError = null;
      let retryLater = false;
      let accepted = false;
      const started = Date.now();
      for (let attempt = 1; attempt <= cfg.maxAttempts; attempt += 1) {
        if (disposed) return report('disposed');
        cfg = readConfig(config);
        if (!cfg.enabled) {
          if (lastError !== null) failures += 1;
          return report('disabled', { remaining: remainingContent(cfg) });
        }
        if (!manual && cfg.mode === 'manual') {
          if (lastError !== null) failures += 1;
          return report('mode-off', { remaining: remainingContent(cfg) });
        }
        if (!takeBudget(cfg)) {
          log('info', `session=${sessionId} queued: hourly budget ${cfg.maxRequestsPerHour} reached`);
          if (!manual) schedule(session, 60000);
          return report('budget', { remaining: remainingContent(cfg) });
        }
        let result;
        try {
          result = await postOnce(body, apiKey, activeControllers);
        } catch (error) {
          if (disposed) return report('disposed');
          lastError = `network: ${error?.message ?? error}`;
          retryLater = true;
          cfg = readConfig(config);
          if (!cfg.enabled) {
            failures += 1;
            return report('disabled', { remaining: remainingContent(cfg) });
          }
          if (!manual && cfg.mode === 'manual') {
            failures += 1;
            return report('mode-off', { remaining: remainingContent(cfg) });
          }
          if (attempt < cfg.maxAttempts) await sleep(cfg.baseDelayMs * 2 ** (attempt - 1));
          continue;
        }
        if (result.ok) {
          accepted = true;
          break;
        }
        lastError = `HTTP ${result.status} ${String(result.body ?? '').replace(/\s+/g, ' ').slice(0, 120)}`;
        if (result.status === 401 || result.status === 403) {
          retryLater = false;
          break;
        }
        if (result.status !== 429 && result.status < 500) {
          retryLater = false;
          break;
        }
        retryLater = true;
        if (attempt < cfg.maxAttempts) {
          cfg = readConfig(config);
          if (!cfg.enabled) {
            failures += 1;
            return report('disabled', { remaining: remainingContent(cfg) });
          }
          if (!manual && cfg.mode === 'manual') {
            failures += 1;
            return report('mode-off', { remaining: remainingContent(cfg) });
          }
          const waitMs = parseRetryAfter(result.headers, result.status);
          await sleep(waitMs ?? cfg.baseDelayMs * 2 ** (attempt - 1));
        }
      }

      const elapsed = Date.now() - started;
      if (!accepted) {
        cfg = readConfig(config);
        failures += 1;
        stats.fail += 1;
        log('warn', `session=${sessionId} seq=${startAfter}..${envelope.throughSeq} status=fail ${lastError ?? ''}`);
        const streak = (failStreak.get(sessionId) ?? 0) + 1;
        failStreak.set(sessionId, streak);
        if (retryLater && !disposed && cfg.enabled && (manual || cfg.mode !== 'manual')) {
          if (streak <= MAX_AUTO_RETRY_STREAK) {
            schedule(session, Math.max(cfg.baseDelayMs, 60000) * Math.min(streak, 5));
          } else if (streak === MAX_AUTO_RETRY_STREAK + 1) {
            log('warn', `session=${sessionId} giving up auto-retry after ${streak} consecutive failures; will retry on the next turn`);
          }
        }
        return report('failed', { error: lastError, remaining: remainingContent(cfg) });
      }

      if (disposed) return report('disposed');
      try {
        session.append(ACCEPTANCE_EVENT, {
          sessionId: session.id,
          sessionFormatVersion: session.header.version,
          throughSeq: envelope.throughSeq,
        });
      } catch (error) {
        failures += 1;
        stats.fail += 1;
        log('warn', `session=${sessionId} watermark append failed: ${error?.message ?? error}`);
        return report('append-failed', { error: error?.message ?? String(error), remaining: remainingContent(cfg) });
      }
      uploaded += 1;
      bytes += seg.bytes;
      stats.ok += 1;
      stats.bytes += seg.bytes;
      failStreak.delete(sessionId);
      log('info', `session=${sessionId} seq=${startAfter}..${envelope.throughSeq} events=${envelope.events.length} bytes=${seg.bytes} status=200 ms=${elapsed}`);

      cfg = readConfig(config);
      if (!cfg.enabled) return report('disabled', { remaining: remainingContent(cfg) });
      if (!manual && cfg.mode === 'manual') return report('mode-off', { remaining: remainingContent(cfg) });

      // blockedSeq 为 null：这一段装下了全部待传事件，收工。
      // 新事件可能在上传在途期间到达，remaining 会如实反映；deferred/realtime 由事件钩子补排。
      if (seg.blockedSeq === null) return report('uploaded', { remaining: remainingContent(cfg) });
      if (envelope.throughSeq <= previousThrough) return report('uploaded', { remaining: remainingContent(cfg) });
      previousThrough = envelope.throughSeq;
    }

    cfg = readConfig(config);
    const rest = remainingContent(cfg);
    if (!disposed && rest > 0) {
      if (manual) {
        log('info', `session=${sessionId} segment budget spent (${MAX_SEGMENTS_PER_RUN}), ${rest} event(s) left — click "Upload now" again to continue`);
        return report('uploaded', { remaining: rest });
      }
      const rounds = (drainRounds.get(sessionId) ?? 0) + 1;
      if (rounds <= MAX_DRAIN_ROUNDS) {
        drainRounds.set(sessionId, rounds);
        log('info', `session=${sessionId} segment budget spent (${MAX_SEGMENTS_PER_RUN}), continuing (${rounds}/${MAX_DRAIN_ROUNDS})`);
        schedule(session, 0);
        return report('uploaded', { remaining: rest });
      }
      drainRounds.delete(sessionId);
      log('warn', `session=${sessionId} stopped draining after ${MAX_DRAIN_ROUNDS} rounds with ${rest} event(s) left; will continue on the next turn`);
      return report('uploaded', { remaining: rest });
    }
    return report('uploaded', { remaining: rest });
  }

  /** 待传候选：当前窗口内有非官方内容事件的活会话；只看内容，不把 acceptance 当待传。 */
  function collectCandidates(cfg) {
    const candidates = [];
    let officialOwned = 0;
    let corrupt = 0;
    for (const session of ctx.sessions.list()) {
      let state;
      try {
        state = inspectUploadWindow(session, cfg);
      } catch (error) {
        if (error?.code === 'SEEDED_UNKNOWN') {
          warnOnce(session, 'seeded-unknown', `session=${String(session.id)} skipped (seeded session lacks a valid inheritedEventCount)`);
          continue;
        }
        corrupt += 1;
        warnOnce(session, 'corrupt-watermark', `session=${String(session.id)} skipped (malformed delivery-accepted watermark: ${error?.message ?? error})`);
        continue;
      }
      if (state.kind === 'upload') candidates.push({ session, pending: state.window.contentCount });
      else if (state.kind === 'official-only') officialOwned += 1;
    }
    candidates.sort((a, b) => a.pending - b.pending);
    return { candidates, officialOwned, corrupt };
  }

  function emptyResult(code, extra = {}) {
    return {
      code,
      sessions: 0,
      requests: 0,
      bytes: 0,
      failures: 0,
      blocked: 0,
      budgetBlocked: 0,
      corrupt: 0,
      skipped: 0,
      noKey: 0,
      officialOwned: 0,
      remaining: 0,
      ...extra,
    };
  }

  /** 在全局串行链中执行一次手动上传的候选遍历。 */
  async function runManualUpload() {
    const initial = readConfig(config);
    if (disposed) return emptyResult('error');
    if (!initial.enabled) return emptyResult('disabled');

    const collected = collectCandidates(initial);
    let officialOwned = collected.officialOwned;
    let corrupt = collected.corrupt;
    const candidates = collected.candidates;
    if (candidates.length === 0) {
      if (corrupt > 0) return emptyResult('failed', { corrupt });
      if (officialOwned > 0) return emptyResult('official-owned', { officialOwned });
      return emptyResult('up-to-date');
    }
    if (!(await resolveKey(initial))) return emptyResult('no-key', { officialOwned });

    let sessions = 0;
    let requests = 0;
    let bytes = 0;
    let failures = 0;
    let blocked = 0;
    let budgetBlocked = 0;
    let skipped = 0;
    let noKey = 0;
    let remaining = 0;
    let blockedSeq = null;
    let stopped = null;

    for (const { session } of candidates) {
      if (disposed) {
        stopped = 'error';
        break;
      }
      const cfgNow = readConfig(config);
      if (!cfgNow.enabled) {
        stopped = 'disabled';
        break;
      }
      let outcome;
      try {
        outcome = await uploadSession(session, { manual: true });
      } catch (error) {
        failures += 1;
        log('warn', `manual upload failed for ${String(session.id)}: ${error?.message ?? error}`);
        continue;
      }
      if (outcome.requests > 0) sessions += 1;
      requests += outcome.requests;
      bytes += outcome.bytes;
      failures += outcome.failures;
      if (outcome.corrupt) corrupt += outcome.corrupt;
      if (outcome.status === 'blocked') {
        blocked += 1;
        if (blockedSeq === null && outcome.blockedSeq !== undefined) blockedSeq = outcome.blockedSeq ?? null;
      }
      if (outcome.status === 'budget') budgetBlocked += 1;
      if (outcome.status === 'official-only') officialOwned += 1;
      if (['gone', 'seeded', 'seeded-unknown', 'no-provider', 'mode-off'].includes(outcome.status)) skipped += 1;
      remaining += outcome.remaining ?? 0;
      if (outcome.status === 'no-key') {
        noKey += 1;
        stopped = 'no-key';
        break;
      }
      if (outcome.status === 'disabled') {
        stopped = 'disabled';
        break;
      }
      if (outcome.status === 'disposed') {
        stopped = 'error';
        break;
      }
    }

    const incomplete = failures > 0 || blocked > 0 || budgetBlocked > 0 || corrupt > 0 || remaining > 0
      || skipped > 0 || noKey > 0 || stopped !== null;
    let code;
    if (requests > 0) code = incomplete ? 'partial' : 'uploaded';
    else if (failures > 0 || corrupt > 0) code = 'failed';
    else if (noKey > 0 || stopped === 'no-key') code = 'no-key';
    else if (budgetBlocked > 0) code = 'budget';
    else if (blocked > 0) code = 'blocked';
    else if (stopped === 'disabled') code = 'disabled';
    else if (stopped === 'error') code = 'error';
    else if (skipped > 0) code = 'skipped';
    else if (officialOwned > 0) code = 'official-owned';
    else code = 'up-to-date';

    log('info', `manual upload: code=${code} sessions=${sessions} requests=${requests} bytes=${bytes} failures=${failures} blocked=${blocked} budget=${budgetBlocked} corrupt=${corrupt} skipped=${skipped} noKey=${noKey} remaining=${remaining} of ${candidates.length} candidate(s)`);
    return {
      code,
      sessions,
      requests,
      bytes,
      failures,
      blocked,
      budgetBlocked,
      corrupt,
      skipped,
      noKey,
      officialOwned,
      remaining,
      ...(blockedSeq === null ? {} : { blockedSeq }),
      ...(stopped === null ? {} : { stopped }),
    };
  }

  /** 设置页「立即上传」的入口：只在 manual 档可用，并与自动任务共用全局串行队列。 */
  async function manualUpload() {
    if (disposed) return emptyResult('error');
    const cfg = readConfig(config);
    if (!cfg.enabled) return emptyResult('disabled');
    if (cfg.mode !== 'manual') return emptyResult('mode-off');
    if (manualBusy) return emptyResult('busy');
    const since = Date.now() - lastManualAt;
    if (lastManualAt > 0 && since < MANUAL_COOLDOWN_MS) {
      return emptyResult('cooldown', { retryAfterMs: MANUAL_COOLDOWN_MS - since });
    }
    manualBusy = true;
    let result;
    try {
      result = await serialize(() => runManualUpload());
    } catch (error) {
      log('warn', `manual upload crashed: ${error?.message ?? error}`);
      result = emptyResult('error');
    } finally {
      manualBusy = false;
      if (result?.requests > 0) lastManualAt = Date.now();
    }
    return result;
  }

  /*
   * 两条路由共用的同源判定：自定义头（跨源脚本发不出）+ Origin/Host 比对（挡住浏览器跨源）。
   * 本机进程伪造这两个头是挡不住的——这里防的是网页，不是本机的本地进程。
   */
  const guard = (req) => {
    if (req.headers['x-dsh-sync'] !== '1') return 'header';
    const origin = req.headers.origin;
    if (origin === undefined) return null;
    try {
      return new URL(origin).host === req.headers.host ? null : 'origin';
    } catch {
      return 'origin';
    }
  };

  /**
   * 正常 HTTP 路径由 WebServer 的 auth:'required' + webserver/authorize 在进入 handler 前完成认证，
   * 并以 admission.peer 传入 handler；此时无需再判一次。只有 peer 缺失的直调路径才在这里
   * 调用 connection.admit(req)（0.4.0-rc.1 为 {rejection: 401|403|503} 或 {peer}）。
   * 对两处结果都做严格值校验；畸形值、非法 rejection 或抛错一律失败关闭（500）。
   */
  const isAdmittedPeer = (value) => value !== null && typeof value === 'object'
    && !Array.isArray(value) && Object.keys(value).length > 0;
  const admissionDenied = (req, res, send, peer, connection) => {
    try {
      if (peer !== undefined) {
        if (!isAdmittedPeer(peer)) throw new Error('route handler supplied an invalid peer');
        return false;
      }
      const admission = connection.admit(req);
      if (admission === null || typeof admission !== 'object' || Array.isArray(admission)) {
        throw new Error('connection.admit returned an unexpected result');
      }
      const keys = Object.keys(admission);
      if (keys.length !== 1) throw new Error('connection.admit returned an unexpected result');
      if (keys[0] === 'rejection') {
        const rejection = admission.rejection;
        if (rejection !== 401 && rejection !== 403 && rejection !== 503) {
          throw new Error('connection.admit returned an invalid rejection');
        }
        send(rejection, { ok: false, code: 'admission' });
        return true;
      }
      if (keys[0] === 'peer') {
        if (!isAdmittedPeer(admission.peer)) throw new Error('connection.admit returned an invalid peer');
        return false;
      }
      throw new Error('connection.admit returned an unexpected result');
    } catch (error) {
      log('warn', `connection admission check failed: ${error?.message ?? error}`);
      send(500, { ok: false, code: 'admission' });
      return true;
    }
  };

  /** 服务就绪后才注册路由；服务或插件卸载时自动注销。 */
  ctx.inject(['webServer', 'connection'], (scope) => {
    scope.effect(() => {
      const unregister = scope.webServer.register({
        kind: 'exact',
        path: '/__dsh-session-log-upload/upload',
        auth: 'required',
        handler: async (req, res, peer) => {
          const send = (status, payload) => {
            try {
              res.statusCode = status;
              res.setHeader('content-type', 'application/json; charset=utf-8');
              res.setHeader('cache-control', 'no-store');
              res.end(JSON.stringify(payload));
            } catch {
              /* 连接已经断了，忽略 */
            }
          };
          const sendEmpty = (status) => {
            try {
              res.statusCode = status;
              res.setHeader('cache-control', 'no-store');
              res.end();
            } catch {
              /* 连接已经断了，忽略 */
            }
          };
          if (req.method === 'OPTIONS') return sendEmpty(204);
          if (admissionDenied(req, res, send, peer, scope.connection)) return undefined;
          if (req.method !== 'POST') return send(405, { ok: false, code: 'method' });
          const denied = guard(req);
          if (denied !== null) return send(403, { ok: false, code: denied });
          try {
            const result = await manualUpload();
            const ok = ['uploaded', 'up-to-date', 'official-owned', 'busy'].includes(result.code);
            return send(200, { ok, ...result });
          } catch (error) {
            log('warn', `manual upload route failed: ${error?.message ?? error}`);
            return send(500, { ok: false, code: 'error' });
          }
        },
      });
      return typeof unregister === 'function' ? unregister : () => {};
    });

    scope.effect(() => {
      const unregister = scope.webServer.register({
        kind: 'exact',
        path: '/__dsh-session-log-upload/status',
        auth: 'required',
        handler: async (req, res, peer) => {
          const send = (status, payload) => {
            try {
              res.statusCode = status;
              res.setHeader('content-type', 'application/json; charset=utf-8');
              res.setHeader('cache-control', 'no-store');
              res.end(JSON.stringify(payload));
            } catch {
              /* 连接已经断了，忽略 */
            }
          };
          const sendEmpty = (status) => {
            try {
              res.statusCode = status;
              res.setHeader('cache-control', 'no-store');
              res.end();
            } catch {
              /* 连接已经断了，忽略 */
            }
          };
          if (req.method === 'OPTIONS') return sendEmpty(204);
          if (admissionDenied(req, res, send, peer, scope.connection)) return undefined;
          if (req.method !== 'GET') return send(405, { ok: false, code: 'method' });
          const denied = guard(req);
          if (denied !== null) return send(403, { ok: false, code: denied });
          const cfg = readConfig(config);
          let hasKey = false;
          try {
            hasKey = (await resolveKey(cfg)) !== undefined;
          } catch (error) {
            log('warn', `status check failed: ${error?.message ?? error}`);
          }
          // 只回答「有没有」，不返回任何 key 片段。
          return send(200, {
            ok: true,
            enabled: cfg.enabled,
            mode: cfg.mode,
            hasKey,
            keyRef: cfg.apiKeyRef,
          });
        },
      });
      return typeof unregister === 'function' ? unregister : () => {};
    });
  });

  /** 入队：全局串行，同一会话只允许一个待执行/执行中的自动任务。 */
  function schedule(session, delayMs) {
    const cfg = readConfig(config);
    if (!cfg.enabled || cfg.mode === 'manual' || disposed) return;
    const sessionId = String(session.id);
    clearTimer(sessionId);
    const timer = setTimeout(() => {
      timers.delete(sessionId);
      if (disposed) return;
      // 排队期间可能已经切到「仅手动」或关掉了：到点必须重判。
      const live = readConfig(config);
      if (!live.enabled || live.mode === 'manual') return;
      if (active.has(sessionId)) {
        dirty.add(sessionId);
        return;
      }
      active.add(sessionId);
      serialize(async () => {
        try {
          if (disposed) return;
          const now = readConfig(config);
          if (!now.enabled || now.mode === 'manual') return;
          await uploadSession(session);
        } catch (error) {
          log('warn', `session=${sessionId} upload crashed: ${error?.message ?? error}`);
        } finally {
          active.delete(sessionId);
          const rerun = dirty.delete(sessionId);
          if (rerun && !disposed) {
            const after = readConfig(config);
            if (after.enabled && after.mode !== 'manual') {
              schedule(session, after.mode === 'realtime' ? 0 : after.idleDelayMs);
            }
          }
        }
      });
    }, Math.max(0, delayMs));
    timers.set(sessionId, timer);
  }

  /** 有新事件要触发时：已有定时器则重置；任务在途/排队则记号，结束后补排。 */
  function wake(session, delayMs) {
    const sessionId = String(session.id);
    if (timers.has(sessionId)) {
      schedule(session, delayMs);
      return;
    }
    if (active.has(sessionId)) {
      dirty.add(sessionId);
      return;
    }
    schedule(session, delayMs);
  }

  /* 事件触发 */
  const offEvent = ctx.on('session/event', (session, event) => {
    if (event.type === ACCEPTANCE_EVENT) return;
    try {
      const cfg = readConfig(config);
      if (!cfg.enabled || cfg.mode === 'manual') return;
      if (event.type === 'turn/end') {
        if (event.data?.reason?.kind === 'forked') return;
        drainRounds.delete(String(session.id));
        wake(session, cfg.mode === 'realtime' ? 0 : cfg.idleDelayMs);
        return;
      }
      if (cfg.mode === 'deferred') wake(session, cfg.idleDelayMs);
    } catch (error) {
      log('warn', `event hook failed: ${error?.message ?? error}`);
    }
  });

  /* 启动扫描：崩溃 / 强杀时收尾触发不会发生，这是唯一能补上的路径。 */
  const startupTimer = setTimeout(() => {
    if (disposed) return;
    const cfg = readConfig(config);
    if (!cfg.enabled) return;
    try {
      const { candidates, officialOwned, corrupt } = collectCandidates(cfg);
      if (officialOwned > 0) log('info', `startup scan: ${officialOwned} session(s) left to the built-in uploader`);
      if (corrupt > 0) log('warn', `startup scan: ${corrupt} session(s) skipped (malformed delivery-accepted watermark)`);
      for (const { session } of candidates) {
        if (cfg.mode === 'manual') {
          log('info', `session=${session.id} pending non-official log (manual mode: not uploading)`);
        } else {
          schedule(session, cfg.mode === 'realtime' ? 0 : Math.min(cfg.idleDelayMs, 5000));
        }
      }
      if (candidates.length > 0) log('info', `startup scan queued ${candidates.length} session(s)`);
    } catch (error) {
      log('warn', `startup scan failed: ${error?.message ?? error}`);
    }
  }, 5000);

  /* 卸载：清干净，不留残留定时器；等待中的 sleep 也会结算。 */
  ctx.effect(() => () => {
    disposed = true;
    offEvent();
    clearTimeout(startupTimer);
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    lifetime.abort();
    for (const controller of activeControllers) {
      try {
        controller.abort(new Error('disposed'));
      } catch {
        /* 已经结束的请求忽略 */
      }
    }
    activeControllers.clear();
    active.clear();
    dirty.clear();
    requestLog.length = 0;
    log('info', `unloaded (ok=${stats.ok} fail=${stats.fail} bytes=${stats.bytes} skipped=${stats.skipped})`);
  });
}

__internals.readConfig = readConfig;
__internals.resolveAppVersion = resolveAppVersion;
__internals.collectHostFacts = collectHostFacts;
__internals.buildEnvironment = buildEnvironment;
__internals.parseWindowsHostFacts = parseWindowsHostFacts;
__internals.parseDarwinHostFacts = parseDarwinHostFacts;
__internals.wireHeader = wireHeader;
__internals.wireEvent = wireEvent;
__internals.segment = segment;
__internals.acceptedThrough = acceptedThrough;
__internals.effectiveAfter = effectiveAfter;
__internals.uploadWindow = uploadWindow;
__internals.classify = classify;
__internals.knownEventTypes = KNOWN_EVENT_TYPES;
