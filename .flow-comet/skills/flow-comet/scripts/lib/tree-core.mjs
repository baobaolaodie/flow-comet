// tree-core.mjs — 建树 / 平台 / 安装面 / 种子 / 分支的共享纯函数（change-tree 的中性核心）
//
// 为什么单独立模块：change-tree CLI 与 lib/state-commands-flow、change-handback 都要回答
// 「树落在哪个平台隔离区」「安装面齐不齐」「安装器在哪」「哪些忽略面进种子清单」「分支前缀怎么归一」。
// 这些纯函数集中在核心模块，CLI 保留编排与既有公开导出的 re-export；引擎 lib/* 只经这里取树事实，
// 不再 import 带 main() 的 CLI 入口——否则每条引擎命令都会连同入口整张图一起加载。
// 依赖方向：本模块只依赖既有共享模块（change-root / change-claim / lifecycle-kernel）与 Node 内置。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PLATFORM_SKILL_ROOTS, platformSkillRoot } from './change-root.mjs';
import { isSharedProjectPath } from './change-claim.mjs';
import { isChangeIdShape } from './lifecycle-kernel.mjs';

export const DEFAULT_BRANCH_PREFIX = 'change/';

// 判定结果码：稳定契约（调用方与报文都按它分派，不解析中文措辞）。
export const CHANGE_TREE_CODES = Object.freeze({
  NOT_A_REPOSITORY: 'not-a-repository',
  PLATFORM_UNKNOWN: 'platform-unknown',
  PLATFORM_MISSING: 'platform-missing',
  PLATFORM_AMBIGUOUS: 'platform-ambiguous',
  PATH_OCCUPIED: 'path-occupied',
  BRANCH_EXISTS: 'branch-exists',
  BRANCH_MISMATCH: 'branch-mismatch',
  WORKTREE_NOT_FOUND: 'worktree-not-found',
  MAIN_HAS_CHANGE: 'main-has-change',
  BASE_BRANCH_MISSING: 'base-branch-missing',
  GIT_WORKTREE_FAILED: 'git-worktree-failed',
  INSTALLER_NOT_FOUND: 'installer-not-found',
  INSTALL_FAILED: 'install-failed',
  INSTALL_SURFACE_INCOMPLETE: 'install-surface-incomplete',
  SEED_UNCONFIRMED: 'seed-unconfirmed',
  SEED_LIST_INVALID: 'seed-list-invalid',
  CONFIRMATION_REQUIRED: 'confirmation-required',
  TREE_CHANGE_RUNNING: 'tree-change-running',
  TREE_DIRTY: 'tree-dirty',
  STATE_MISMATCH: 'state-mismatch',
  STATE_UNREADABLE: 'state-unreadable',
  WORKTREE_REMOVE_FAILED: 'worktree-remove-failed',
});

// 安装面必须齐全的模板：节点出口的段形校验按这些文件比对，缺一份就等于「未校验」。
export const REQUIRED_TEMPLATES = Object.freeze([
  'CHANGE.md', 'REQUIREMENT.md', 'DESIGN.md', 'TASK.md', 'SUMMARY.md',
  'TEST.md', 'REVIEW.md', 'CONTEXT.md', 'LESSONS.md',
]);

// 种子候选面刻意排除的路径前缀（先排除再分类，清单只收「该进树的内容」）：
//   · 平台安装面：始终由安装器铺进树，不进清单、不进备份（可重建）；
//   · 运行时目录：state / claim / 清单本身；
//   · flow-kit：模板由安装器获取（同样可重建）；
//   · 依赖与构建产物：进树只占空间，不是流程记录；
//   · 归档与备份：历史与回滚素材，树里不该带着走。
const SEED_EXCLUDED_PREFIXES = Object.freeze([
  '.claude/', '.dsh/', '.agents/', '.codex/',
  '.flow-comet/',
  'flow-kit/',
  'node_modules/', 'dist/', 'build/', 'out/', 'coverage/', '.cache/', 'tmp/', '.tmp/', 'target/', 'vendor/', '.venv/', '__pycache__/',
  '.specs/archive/', '.specs/backups/',
]);
// .specs 下只有长期记录面进清单：其余子目录都是某个 change 自己的工件（树会自己生成）。
const SEED_SPECS_CONTENT_DIRS = Object.freeze(['adr']);

// ---------- 基础判据 ----------

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

// change id 会同时成为目录名与分支名的一段：形态判据与内核同一处（isChangeIdShape）。
export function assertChangeId(value) {
  if (!isChangeIdShape(value)) {
    throw new Error('change id 缺失或形态非法（会进目录名与分支名：字母数字开头，只含字母数字与 . _ -）：' + String(value));
  }
  return value.trim();
}

// ---------- 探针（可注入：判定函数不直接读盘，测试与调用方都能给假世界） ----------

export const defaultProbe = Object.freeze({
  exists(file) {
    try { fs.accessSync(file); return true; } catch { return false; }
  },
  readText(file) {
    try {
      return fs.readFileSync(file, 'utf8');
    } catch (error) {
      // 缺席只认 ENOENT；其余读失败（权限 / 目录等）必须抛出，由调用方按不可读 fail-closed。
      if (error && error.code === 'ENOENT') return null;
      throw error;
    }
  },
  isDirectory(file) {
    try { return fs.statSync(file).isDirectory(); } catch { return false; }
  },
});

// ---------- 平台与树路径 ----------

function platformTopDir(platform) {
  const relative = PLATFORM_SKILL_ROOTS[platform];
  return typeof relative === 'string' ? relative.split('/')[0] : null;
}

export function platformWorktreeRelativePath(platform, changeId) {
  const top = platformTopDir(platform);
  if (top === null) {
    throw new Error('未知平台: ' + String(platform) + '（可用 ' + Object.keys(PLATFORM_SKILL_ROOTS).join(' / ') + '）');
  }
  return top + '/worktrees/' + assertChangeId(changeId);
}

export function worktreePath(projectRoot, platform, changeId) {
  const relative = platformWorktreeRelativePath(platform, changeId);
  return path.join(path.resolve(String(projectRoot)), ...relative.split('/'));
}

// 项目痕迹 → 平台：痕迹不唯一时不替用户挑（挑错会让树落进别的平台的隔离区）。
export function detectPlatformTraces(projectRoot, probe = defaultProbe) {
  const root = path.resolve(String(projectRoot));
  return Object.keys(PLATFORM_SKILL_ROOTS).filter((platform) => probe.exists(path.join(root, platformTopDir(platform))));
}

// ---------- 分支 ----------

export function normalizeBranchPrefix(value = DEFAULT_BRANCH_PREFIX) {
  const raw = String(value ?? '').trim();
  if (raw === '') throw new Error('分支前缀不能为空（缺省 ' + DEFAULT_BRANCH_PREFIX + '）');
  const prefixed = raw.endsWith('/') ? raw : raw + '/';
  if (prefixed.startsWith('/') || prefixed.includes('//') || prefixed.includes('..')) {
    throw new Error('分支前缀形态非法（不能是绝对路径，不能含空分段或 ..）：' + raw);
  }
  if (/\s/.test(prefixed) || prefixed.includes('\\')) {
    throw new Error('分支前缀不能含空白或反斜杠：' + raw);
  }
  return prefixed;
}

// 树分支名的唯一算法：建树、init 命令、移除时的查找都从这里取，避免三处各拼一次。
export function treeBranchName(branchPrefix, changeId) {
  return normalizeBranchPrefix(branchPrefix) + assertChangeId(changeId);
}

// 项目默认分支：远端默认分支（origin/HEAD）优先；没有远端就按约定的候选取第一个；都没有则不猜
// （返回 null，由调用方停下并让用户显式给 --base）。
export function pickDefaultBranch({ remoteHead = null, localBranches = [], order = ['dev', 'main', 'master'] } = {}) {
  const head = isNonEmptyString(remoteHead)
    ? remoteHead.trim().replace(/^refs\/remotes\/origin\//, '').replace(/^origin\//, '')
    : '';
  if (head !== '' && head !== 'HEAD') return { branch: head, source: 'origin-head' };
  for (const name of order) {
    if (localBranches.includes(name)) return { branch: name, source: 'local-default' };
  }
  return { branch: null, source: null };
}

// 起点引用：本地分支优先；本地没有就用远端同名分支（origin/<branch>）；都没有则不猜。
export function pickBaseRef({ branch = null, localBranches = [], remoteBranches = [] } = {}) {
  if (!isNonEmptyString(branch)) return { ref: null, source: null };
  const name = branch.trim();
  if (localBranches.includes(name)) return { ref: name, source: 'local' };
  const remote = 'origin/' + name;
  if (remoteBranches.includes(remote)) return { ref: remote, source: 'remote' };
  return { ref: null, source: null };
}

// ---------- 两列种子：分类 / 条目 / 排除 / 差异 / 合并 ----------

// 排除判据：安装面、运行时、模板来源、依赖产物、归档备份，以及 .specs 下别的 change 的工件。
export function isExcludedSeedPath(relativePath) {
  const normalized = String(relativePath ?? '').split('\\').join('/');
  if (normalized === '') return true;
  for (const prefix of SEED_EXCLUDED_PREFIXES) {
    if (normalized === prefix.slice(0, -1) || normalized.startsWith(prefix)) return true;
  }
  const segments = normalized.split('/');
  if (segments[0] === '.specs' && segments.length >= 3 && !SEED_SPECS_CONTENT_DIRS.includes(segments[1])) {
    return true;
  }
  return false;
}

// 被忽略的文件 → 清单条目：记录面按文件收；长期文档与 ADR 按目录收（逐文件收会让清单变成几百
// 行，用户无法确认；目录条目在建树时整棵复制，语义等价）。
export function seedEntryForPath(relativePath) {
  const normalized = String(relativePath ?? '').split('\\').join('/');
  const segments = normalized.split('/');
  if (segments[0] === '.specs' && segments[1] === 'adr') return '.specs/adr/';
  if (segments[0] === 'docs' && segments.length >= 3) return 'docs/' + segments[1] + '/';
  return normalized;
}

// 列归属 = 该条目是否属于项目级记录面（交接时共享写面同一判据）。属于 → 带进并带回；其余 → 只带进
// （树里读得到，但不参与交回）。归属可在清单文件里手工调整，合并时保留手工结果。
export function classifySeedCandidate(entryPath) {
  return isSharedProjectPath(entryPath) ? 'in-and-back' : 'only-in';
}

export function buildSeedProposal(entries = []) {
  const proposal = { 'only-in': [], 'in-and-back': [] };
  for (const entry of [...new Set(entries.map((item) => String(item)))].sort()) {
    proposal[classifySeedCandidate(entry)].push(entry);
  }
  return proposal;
}

function listedEntries(list) {
  return new Set([...(list?.['only-in'] ?? []), ...(list?.['in-and-back'] ?? [])]);
}

export function diffSeedList(list, entries = []) {
  const listed = listedEntries(list);
  const scanned = new Set(entries.map((item) => String(item)));
  const added = [...scanned].filter((entry) => !listed.has(entry)).sort();
  const removed = [...listed].filter((entry) => !scanned.has(entry)).sort();
  return { added, removed, changed: added.length > 0 || removed.length > 0 };
}

// 合并：既有条目只要仍被扫到就保留它**当前所在的列**（手工调整不被重算覆盖）；新条目按默认归属进列；
// 已不存在的条目丢掉并在 removed 里点名。返回新对象，不改入参。
export function mergeSeedList(list, entries = []) {
  const scanned = new Set(entries.map((item) => String(item)));
  const kept = { 'only-in': [], 'in-and-back': [] };
  const removed = [];
  for (const column of ['only-in', 'in-and-back']) {
    for (const entry of list?.[column] ?? []) {
      if (scanned.has(entry)) kept[column].push(entry); else removed.push(entry);
    }
  }
  const known = new Set([...kept['only-in'], ...kept['in-and-back']]);
  const added = { 'only-in': [], 'in-and-back': [] };
  for (const entry of [...scanned].sort()) {
    if (!known.has(entry)) added[classifySeedCandidate(entry)].push(entry);
  }
  return {
    list: {
      'only-in': [...kept['only-in'], ...added['only-in']].sort(),
      'in-and-back': [...kept['in-and-back'], ...added['in-and-back']].sort(),
    },
    added,
    removed: removed.sort(),
  };
}

export function seedSnapshotDir(treeRoot, changeId) {
  return path.join(path.resolve(String(treeRoot)), '.specs', assertChangeId(changeId), '.seed');
}

// ---------- 安装器与安装面 ----------

export function resolveDshHome({ dshHome = null, env = process.env, homedir = os.homedir() } = {}) {
  if (isNonEmptyString(dshHome)) return path.resolve(dshHome);
  const explicit = isNonEmptyString(env.DSH_HOME) ? env.DSH_HOME.trim() : '';
  return explicit !== '' ? path.resolve(explicit) : path.join(homedir, '.dsh');
}

// 安装器位置：显式给的最优先；其次是项目自己的 scripts/prepare-env.mjs（源仓形态）；再其次是
// npm 依赖形态（<项目>/node_modules/flow-comet）。三者都没有就停——不猜路径、不静默跳过安装。
export function resolveInstallerCommand(options = {}) {
  const projectRoot = path.resolve(String(options.projectRoot ?? process.cwd()));
  const candidates = [
    { file: path.join(projectRoot, 'scripts', 'prepare-env.mjs'), source: 'project' },
    { file: path.join(projectRoot, 'node_modules', 'flow-comet', 'scripts', 'prepare-env.mjs'), source: 'node_modules' },
  ];
  const recovery = [
    '在项目根执行安装器准备环境：node scripts/prepare-env.mjs --target <项目根> --platform <平台>',
    '或用 npm 形态：npx flow-comet init --target <项目根> --platform <平台>',
    '也可以显式指路：create … --installer <prepare-env.mjs 绝对路径>',
  ];
  if (isNonEmptyString(options.installer)) {
    const explicit = path.resolve(projectRoot, options.installer.trim());
    if (defaultProbe.exists(explicit)) return { ok: true, file: explicit, source: 'explicit', candidates: [explicit] };
    return {
      ok: false,
      code: CHANGE_TREE_CODES.INSTALLER_NOT_FOUND,
      message: '--installer 指定的安装器不存在：' + explicit,
      file: explicit,
      candidates: [explicit],
      recovery,
    };
  }
  for (const candidate of candidates) {
    if (defaultProbe.exists(candidate.file)) {
      return { ok: true, file: candidate.file, source: candidate.source, candidates: candidates.map((item) => item.file) };
    }
  }
  return {
    ok: false,
    code: CHANGE_TREE_CODES.INSTALLER_NOT_FOUND,
    message: '找不到 prepare-env.mjs（安装器）：' + projectRoot,
    file: null,
    candidates: candidates.map((item) => item.file),
    recovery,
  };
}

function existsTest(file) {
  return (probe) => probe.exists(file);
}

function safeProbeRead(probe, file) {
  try {
    return probe.readText(file);
  } catch {
    return null;
  }
}

function containsTest(file, token) {
  return (probe) => {
    const text = safeProbeRead(probe, file);
    return text !== null && text.includes(token);
  };
}

// 安装面检查表：技能树（入口 + 引擎副本）、树内协议、模板、hook、rules / AGENTS.md。
// 每项 = 一个可执行判据（不只看「目录在不在」，hook 与 AGENTS.md 要看托管标记/命令在不在）。
export function installSurfaceChecks(options = {}) {
  const treeRoot = path.resolve(String(options.treeRoot ?? ''));
  const platform = String(options.platform ?? '');
  const skillDir = platformSkillRoot(treeRoot, platform);
  if (skillDir === null) throw new Error('未知平台: ' + platform);
  const checks = [
    { id: 'skill:entry', kind: 'skill-tree', path: path.join(skillDir, 'SKILL.md'), test: existsTest(path.join(skillDir, 'SKILL.md')) },
    { id: 'skill:engine', kind: 'skill-tree', path: path.join(skillDir, 'scripts', 'workflow-state.mjs'), test: existsTest(path.join(skillDir, 'scripts', 'workflow-state.mjs')) },
    { id: 'protocol', kind: 'protocol', path: path.join(skillDir, 'reference', 'workflow-protocol.json'), test: existsTest(path.join(skillDir, 'reference', 'workflow-protocol.json')) },
  ];
  for (const name of REQUIRED_TEMPLATES) {
    const file = path.join(treeRoot, 'flow-kit', 'templates', name);
    checks.push({ id: 'template:' + name, kind: 'templates', path: file, test: existsTest(file) });
  }
  if (platform === 'claude-code') {
    const hookFile = path.join(treeRoot, '.claude', 'settings.local.json');
    checks.push({ id: 'hook', kind: 'hook', path: hookFile, test: containsTest(hookFile, 'comet-hook-guard.mjs') });
    const rulesFile = path.join(treeRoot, '.claude', 'rules', 'flow-comet-orchestration.md');
    checks.push({ id: 'rules', kind: 'rules', path: rulesFile, test: existsTest(rulesFile) });
  } else if (platform === 'codex') {
    const hookFile = path.join(treeRoot, '.codex', 'hooks.json');
    checks.push({ id: 'hook', kind: 'hook', path: hookFile, test: containsTest(hookFile, 'comet-hook-guard.mjs') });
    const agentsFile = path.join(treeRoot, 'AGENTS.md');
    checks.push({ id: 'rules', kind: 'rules', path: agentsFile, test: containsTest(agentsFile, 'Managed by flow-comet prepare-env') });
  } else {
    // dsh 的拦截是全局桥接（$DSH_HOME 挂载），树里只装技能与 AGENTS.md 托管区：hook 判据因此
    // 落在全局 loader + 挂载块上，缺任一都等于「树在这个平台没有被拦」。
    const home = resolveDshHome({ dshHome: options.dshHome });
    const loader = path.join(home, 'plugins', 'dsh-flow-comet-bridge.mjs');
    const patch = path.join(home, 'cordis.patch.yml');
    checks.push({
      id: 'hook',
      kind: 'hook',
      path: loader,
      test: (probe) => probe.exists(loader) && String(safeProbeRead(probe, patch) ?? '').includes('dsh-flow-comet-bridge.mjs'),
    });
    const agentsFile = path.join(treeRoot, 'AGENTS.md');
    checks.push({ id: 'rules', kind: 'rules', path: agentsFile, test: containsTest(agentsFile, 'Managed by flow-comet prepare-env') });
  }
  return checks;
}

export function evaluateInstallSurface(options = {}) {
  const probe = options.probe ?? defaultProbe;
  const checks = installSurfaceChecks(options).map((check) => ({
    id: check.id,
    kind: check.kind,
    path: check.path,
    present: Boolean(check.test(probe)),
  }));
  const missing = checks.filter((check) => !check.present);
  return { ok: missing.length === 0, checks, missing };
}

// ---------- worktree 列表解析 ----------

const WORKTREE_PREFIX = 'worktree ';
const BRANCH_PREFIX = 'branch ';

// git worktree list --porcelain 的解析：只取 path / branch（detached 记为 detached），
// 其余行（HEAD / locked / prunable）与生命周期判定无关。
export function parseWorktreeList(text) {
  const entries = [];
  let current = null;
  for (const line of String(text ?? '').split('\n')) {
    if (line.startsWith(WORKTREE_PREFIX)) {
      if (current !== null) entries.push(current);
      current = { path: path.resolve(line.slice(WORKTREE_PREFIX.length).trim()), branch: null };
      continue;
    }
    if (current === null) continue;
    if (line.startsWith(BRANCH_PREFIX)) {
      const ref = line.slice(BRANCH_PREFIX.length).trim();
      current.branch = ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref;
    } else if (line === 'detached') {
      current.branch = 'detached';
    }
  }
  if (current !== null) entries.push(current);
  return entries;
}
