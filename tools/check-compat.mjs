/**
 * 兼容性守卫：拿**装机的**核心，核两件会静默失效的事。
 *
 * 1. `engines.dsh` 是否真的匹配装机核心版本（F14）
 *    核心用 `semver.satisfies(version, range, { includePrerelease: true })` 判断。
 *    这个模式下，`>=0.4.0` 仍不匹配 `0.4.0-rc.1`（预发布低于同版本正式版），所以兼容
 *    0.4.0-rc.1 时下界必须写成 `>=0.4.0-rc.1`。范围放宽后还要防止误收低于 rc.1 的
 *    0.4.0 预发布；同时用 `<0.5.0-0` 封住 0.5.0 及以后版本，避免对未验证的固定线格式
 *    与本地已知事件表作未来兼容承诺。
 *    这里用真 semver（不是自己写一个近似实现——那正是这个 bug 的来源）对着装机版本算一次。
 *
 * 2. 客户端契约串是否还在，以及它们各自落在**哪个包**（F15）
 *    `settings.general.group.data.item` / `configForms` 不在 `dsh-web-frontend` 的 shell bundle 里，
 *    而在运行时分发的客户端插件包里。只扫 shell 会得到假阴性。所以这里打印归属包。
 *
 * 用法：node tools/check-compat.mjs
 *      DSH_ASAR=<path>      指定其他安装位置
 *      DSH_PROFILE_DIR=...  指定 profile 目录（找 semver 用）
 *      DSH_SEMVER=<path>    直接指定 semver 包目录
 *
 * 退出码：0 通过 / 1 不兼容 / 2 没跑成（找不到 asar 或 semver —— 不能静默当绿）
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { openAsar } from './asar.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');

/** 契约串：本插件依赖的宿主/客户端接口。加一项，表里的数字跟着变。 */
const CONTRACTS = [
  { needle: 'settings.general.group.data.item', why: '设置页插槽（0.3.0 数据管理组）' },
  { needle: 'configForms', why: '设置行的读写服务' },
  { needle: '__ModuleLoader__', why: '客户端插件加载入口' },
  { needle: 'dsh_session_log', why: '线格式的顶层字段名' },
  { needle: 'deepseekLlmApiExtensions', why: '内置上传器挂载的扩展点' },
  { needle: 'session-log-deepseek/delivery-accepted', why: '与内置共用的水位事件' },
];

/** 找真的 semver：先看本地依赖，再顺着 DSH profile 找。找不到就红，不自己实现。 */
function loadSemver() {
  const requireHere = createRequire(path.join(ROOT, 'package.json'));
  try {
    return requireHere('semver');
  } catch {
    /* 本地没有，往下走 */
  }
  const profileDir = process.env.DSH_PROFILE_DIR
    ?? path.join(process.env.DSH_HOME ?? path.join(os.homedir(), '.dsh'), 'profiles', process.env.DSH_PROFILE ?? 'desktop');
  const candidates = [process.env.DSH_SEMVER, path.join(profileDir, 'node_modules', 'semver')].filter(Boolean);
  for (const candidate of candidates) {
    try {
      return createRequire(path.join(candidate, 'package.json'))('semver');
    } catch {
      try {
        return createRequire(path.join(candidate, 'noop.js'))(candidate);
      } catch {
        /* 下一个 */
      }
    }
  }
  try {
    return createRequire(path.join(profileDir, 'package.json'))('semver');
  } catch {
    return null;
  }
}

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
// 核心与插件市场读的是顶层 engines.dsh（不是 dsh.engines.dsh）。
const range = pkg.engines?.dsh;
if (typeof range !== 'string') {
  console.error('package.json 里没有顶层 engines.dsh');
  process.exit(1);
}

/** 目录形态的核心（隔离环境里的 node_modules 安装）：读版本，按包统计契约串。 */
function openCoreDir(dir) {
  const pkgPath = path.join(dir, 'node_modules', '@deepseek-ai', 'dsh', 'package.json');
  const version = JSON.parse(fs.readFileSync(pkgPath, 'utf8')).version;
  const root = path.join(dir, 'node_modules', '@deepseek-ai');
  const cache = new Map();
  const scanAll = () => {
    if (cache.size > 0) return cache;
    const counts = new Map();
    const walk = (d) => {
      let entries;
      try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const entry of entries) {
        const full = path.join(d, entry.name);
        if (entry.isDirectory()) { walk(full); continue; }
        if (!entry.name.endsWith('.js') && !entry.name.endsWith('.d.ts')) continue;
        let text;
        try { text = fs.readFileSync(full, 'utf8'); } catch { continue; }
        const rel = path.relative(root, full).replace(/\\/g, '/');
        for (const contract of CONTRACTS) {
          for (const needle of contract.needles ?? [contract.needle]) {
            let n = 0;
            let at = text.indexOf(needle);
            while (at >= 0) { n += 1; at = text.indexOf(needle, at + 1); }
            if (n === 0) continue;
            if (!counts.has(needle)) counts.set(needle, new Map());
            const byPkg = counts.get(needle);
            if (!byPkg.has(rel)) byPkg.set(rel, n);
          }
        }
      }
    };
    walk(root);
    for (const [needle, files] of counts) {
      const groups = new Map();
      for (const [rel, count] of files) {
        const parts = rel.split('/');
        const pkgName = parts[0].startsWith('@') ? `${parts[0]}/${parts[1]}` : parts[0];
        if (!groups.has(pkgName)) groups.set(pkgName, []);
        groups.get(pkgName).push({ path: `node_modules/@deepseek-ai/${rel}`, count });
      }
      cache.set(needle, [...groups].map(([name, list]) => ({ package: name, files: list })));
    }
    return cache;
  };
  return {
    version,
    find: (needle) => scanAll().get(needle) ?? [],
    close: () => {},
  };
}

let asar;
try {
  asar = process.env.DSH_CORE_DIR ? openCoreDir(process.env.DSH_CORE_DIR) : openAsar();
} catch (error) {
  console.error(String(error.message ?? error));
  process.exit(2);
}

const CORE_PKG = 'dsh/node_modules/@deepseek-ai/dsh/package.json';
const coreVersion = process.env.DSH_CORE_DIR ? asar.version : asar.version(CORE_PKG);
if (coreVersion === null || coreVersion === undefined) {
  console.error(`读不到装机核心版本：${process.env.DSH_CORE_DIR ?? CORE_PKG}`);
  process.exit(2);
}

const semver = loadSemver();
if (semver === null) {
  console.error('ENGINES-NOT-RUN: 找不到 semver（本地依赖与 DSH profile 都没有）。');
  console.error('用 DSH_SEMVER=<semver 包目录> 指定，或 npm i -D semver。不能靠手写近似实现——那正是本检查要防的 bug。');
  process.exit(2);
}

let bad = 0;
let checks_declared = false;

/* ── 1a. 范围边界自检：只匹配 0.4 线且不低于 0.4.0-rc.1；低于 rc.1 的预发布与 0.5.0+ 都不匹配。
 * 改下界或收紧范围时，同时改这张表，让兼容边界变化被显式审查。 */
const BOUNDARIES = [
  ['0.2.1-rc.3', false],
  ['0.2.2-rc.5', false],
  ['0.2.2', false],
  ['0.3.0-rc.1', false],
  ['0.3.0-rc.2', false],
  ['0.3.0-rc.3', false],
  ['0.3.0-rc.4', false],
  ['0.3.0-rc.5', false],
  ['0.3.0', false],
  ['0.3.1-rc.1', false],
  ['0.4.0-alpha.1', false],
  ['0.4.0-alpha.3', false],
  ['0.4.0-beta.1', false],
  ['0.4.0-rc.0', false],
  ['0.4.0-rc.1', true],
  ['0.4.0-rc.2', true],
  ['0.4.0', true],
  ['0.4.1-rc.1', true],
  ['0.4.1', true],
  ['0.5.0-alpha.1', false],
  ['0.5.0-rc.1', false],
  ['0.5.0', false],
  ['1.0.0', false],
];
const boundaries = BOUNDARIES.map(([version, expected]) => ({
  version,
  expected,
  actual: semver.satisfies(version, range, { includePrerelease: true }),
}));
const boundariesOk = boundaries.filter((item) => item.actual === item.expected).length;
if (boundariesOk !== boundaries.length) {
  bad += 1;
  console.error(`FAIL  engines.dsh 范围边界与声明不符 ${boundariesOk}/${boundaries.length}`);
  for (const item of boundaries.filter((x) => x.actual !== x.expected)) {
    console.error(`      ${item.version} 应为${item.expected ? '匹配' : '不匹配'}，实际${item.actual ? '匹配' : '不匹配'}`);
  }
} else {
  console.log(`范围边界          ${boundariesOk}/${boundaries.length} 符合（仅 0.4 线且 >=0.4.0-rc.1；早期预发布与 0.5.0+ 不匹配）`);
}

/* 边界样例不能代替对声明字符串本身的检查：避免误写成不含 rc.1 的 >=0.4.0，或漏掉上界，
 * 或在范围前后夹带不可审查内容。 */
const LITERAL_RANGE = '>=0.4.0-rc.1 <0.5.0-0';
const VERIFIED_CORE = '0.4.0-rc.1';
const literalOk = range.trim() === LITERAL_RANGE;
if (!literalOk) {
  bad += 1;
  console.error(`FAIL  engines.dsh 不是 ${LITERAL_RANGE}：${JSON.stringify(range)}`);
} else {
  console.log(`范围声明          engines.dsh 字面为 ${LITERAL_RANGE}`);
}

/* ── 1. engines.dsh 对装机核心（核心用 includePrerelease: true） ── */
const matches = semver.satisfies(coreVersion, range, { includePrerelease: true });
if (!matches) {
  bad += 1;
  console.error(`FAIL  engines.dsh 不匹配核心 ${coreVersion}`);
  console.error(`      当前范围: ${range}`);
  console.error(`      本插件要求 DSH ${LITERAL_RANGE}；当前验证核心是 ${VERIFIED_CORE}。`);
  console.error(`      桌面安装若不满足该范围，用 DSH_CORE_DIR 指向隔离的 ${VERIFIED_CORE} 核心。`);
}

/* ── 1b. 记录在案的核心版本必须包含当前核心（Release 标题用 verifiedCoreVersion） ── */
const declared = pkg.dsh?.verifiedCoreVersion;
const declaredList = Array.isArray(pkg.dsh?.verifiedCoreVersions) ? pkg.dsh.verifiedCoreVersions : [];
if (typeof declared !== 'string' || declared.length === 0) {
  bad += 1;
  console.error('FAIL  package.json 缺 dsh.verifiedCoreVersion');
  console.error('      这个字段决定 Release 标题里的「验证过的核心版本」，不能靠记忆。');
} else if (declared !== coreVersion || declaredList.length !== 1 || declaredList[0] !== coreVersion) {
  bad += 1;
  console.error(`FAIL  已验证核心必须且只能是当前核心 ${coreVersion}（verifiedCoreVersion=${declared}, verifiedCoreVersions=${JSON.stringify(declaredList)}）`);
  console.error('      核心升级后要重跑套件，然后更新 package.json 与 README 的已验证核心版本；两个字段不能只对一个。');
} else {
  checks_declared = true;
}

/* ── 2. 契约串 ── */
const missing = [];
const owners = [];
for (const contract of CONTRACTS) {
  const needles = contract.needles ?? [contract.needle];
  let hits = [];
  let chosen = needles[0];
  for (const needle of needles) {
    const found = asar.find(needle);
    if (found.length > 0) { hits = found; chosen = needle; break; }
  }
  if (hits.length === 0) {
    missing.push({ ...contract, needle: needles.join(' | ') });
    continue;
  }
  // 只报「几个包 + 前三个」，全量列表会长到没法看，而且归属本身才是重点。
  const ranked = hits
    .map((group) => `${group.package}(${group.files.reduce((sum, file) => sum + file.count, 0)})`)
    .sort((a, b) => Number(b.split('(')[1].slice(0, -1)) - Number(a.split('(')[1].slice(0, -1)));
  const where = hits.length <= 3 ? ranked.join(' ') : `${ranked.slice(0, 3).join(' ')} … 共 ${hits.length} 个包`;
  owners.push({ needle: chosen, where });
}
asar.close();

const contractsOk = CONTRACTS.length - missing.length;
if (missing.length > 0) {
  bad += 1;
  console.error(`FAIL  契约串缺失 ${missing.length}/${CONTRACTS.length}`);
  for (const contract of missing) console.error(`      ${contract.needle} — ${contract.why}`);
} else {
  console.log(`契约串            ${contractsOk}/${CONTRACTS.length} 全在`);
  for (const owner of owners) console.log(`    ${owner.needle.padEnd(40)} ${owner.where}`);
}

console.log(`engines           ${coreVersion} ${matches ? '匹配' : '不匹配'} ${range}`);
const declaredLabel = [declared, ...declaredList.filter((v) => v !== declared)].filter(Boolean).join(' / ') || '(缺失)';
console.log(`core version      已验证 ${declaredLabel} · 当前核心 ${coreVersion} ${checks_declared ? '一致' : '不一致'}`);
console.log(`compat            ${contractsOk + (matches ? 1 : 0) + (checks_declared ? 1 : 0) + boundariesOk + (literalOk ? 1 : 0)}/${CONTRACTS.length + 2 + boundaries.length + 1} passed`);
process.exit(bad === 0 ? 0 : 1);
