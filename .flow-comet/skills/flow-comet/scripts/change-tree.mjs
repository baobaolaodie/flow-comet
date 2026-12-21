// change-tree.mjs: change 级工作树的生命周期（建树 / 装安装面 / 两列种子 / 快照 / 恢复 / 移除）
//
// 为什么要有这个脚本：worktree 只检出被跟踪的内容。平台安装面（技能树、hook 配置、协议、模板、
// rules / AGENTS.md）与被忽略的项目面（流程记录、长期文档）都不在检出里。树要能独立跑完整流程，
// 这两类面就必须在建树时补齐；不脚本化时每个会话都会漏一样，而漏掉的通常是 hook（物理拦截）或
// 模板（结构校验）——这两样失效时流程照样「看起来在跑」，只是既拦不住也校验不了，事后没有红灯。
//
// 边界（每条都是判据，不是省略）：
//   · 只做机械动作：git worktree、调用安装器、按清单复制、原子写清单、git worktree remove。
//     不解释冲突、不改项目配置、不写 state、不迁移已在主仓开始的 change。
//   · 不检查、不强制、不代改 .gitignore：平台目录是否被忽略是项目自己的事，安装器按它自己的
//     契约纳管；本脚本不掺和，也不为它在种子清单里造条目。
//   · 一个树一个 change：树路径由平台隔离区决定，分支名 = 项目前缀 + change id。建树用的前缀与
//     init 命令里的 --branch-prefix 取自同一个算法，所以 init 不会另建第二条分支，归档分支门与
//     PR 前缀也不会跟着漂。
//   · 失败一律停在原地：树不删、分支不动、清单不写，报文给下一步；不静默回退成「不带安装面的
//     裸树」，也不把安装器的降级（模板缺失）当成成功。
//
// 命令（--root 缺省 = 当前工作目录；--platform 缺省探测项目痕迹，痕迹不唯一即停）：
//   node change-tree.mjs create <change-id> [--root <dir>] [--platform <id>]
//        [--branch-prefix <prefix>] [--base <branch>] [--resume] [--confirm-seed]
//        [--installer <prepare-env.mjs>] [--dry-run] [--json]
//   node change-tree.mjs remove <change-id> [--root <dir>] [--branch-prefix <prefix>]
//        [--yes] [--force] [--json]
//
// 退出码：0 = 完成（或 dry-run 给出计划）；2 = 按设计停下（需要确认 / 恢复，报文带下一步）；
//   1 = 意外错误（异常，不是判定结果）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { PLATFORM_SKILL_ROOTS, platformSkillRoot, protocolInsideRoot } from './lib/change-root.mjs';
import { runGitCapture, runProcessCapture } from './lib/git-capture.mjs';
import {
  formatClaimMarker,
  isChangeIdShape,
  isSharedProjectPath,
  normalizeProjectRelativePath,
  readSeedList,
  seedListFilePath,
} from './lib/change-claim.mjs';
import { copyTreePortable } from './lib/test-helpers.mjs';
import { RUNTIME_STATE_PATH, writeJsonAtomic } from './state-schema.mjs';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const DEFAULT_BRANCH_PREFIX = 'change/';
const INSTALL_TIMEOUT_MS = 600000;
const INSTALLED_FACE_SOURCE = 'installed-face';
const GUARD_SCRIPT_NAME = 'comet-hook-guard.mjs';
const MANAGED_AGENTS_START = '<!-- Managed by flow-comet prepare-env -->';
const MANAGED_AGENTS_END = '<!-- /Managed by flow-comet prepare-env -->';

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

// change id 会同时成为目录名与分支名的一段：形态判据与 claim 模块同一处（isChangeIdShape）。
function assertChangeId(value) {
  if (!isChangeIdShape(value)) {
    throw new Error('change id 缺失或形态非法（会进目录名与分支名：字母数字开头，只含字母数字与 . _ -）：' + String(value));
  }
  return value.trim();
}

// 比较两个路径是否同一处：Windows / macOS 大小写不敏感，且同一个目录可能有短名与长名两种写法——
// 能取真实路径就取，取不到退回词法归一（调用点都是既有目录，失败只是兜底）。
function samePath(left, right) {
  if (!isNonEmptyString(left) || !isNonEmptyString(right)) return false;
  const canonical = (value) => {
    let resolved;
    try { resolved = fs.realpathSync.native(path.resolve(value)); } catch { resolved = path.resolve(value); }
    return process.platform === 'win32' || process.platform === 'darwin' ? resolved.toLowerCase() : resolved;
  };
  return canonical(left) === canonical(right);
}

function quotePath(value) {
  return /\s/.test(value) ? '"' + value + '"' : value;
}

function rerunCommand(args) {
  const parts = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = String(args[index]);
    parts.push(arg);
    if ((arg === '--root' || arg === '--installer') && index + 1 < args.length) {
      parts.push(quotePath(args[index + 1]));
      index += 1;
    }
  }
  return 'node ' + quotePath(SCRIPT_PATH) + ' ' + parts.join(' ');
}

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

// ---------- 建树计划（纯函数：只判「新建 / 恢复 / 停」，不做任何写） ----------

export function planTreeCreate(facts = {}) {
  const projectRoot = path.resolve(String(facts.projectRoot ?? process.cwd()));
  const changeId = assertChangeId(facts.changeId);
  const platform = String(facts.platform ?? '');
  const branchPrefix = normalizeBranchPrefix(facts.branchPrefix ?? DEFAULT_BRANCH_PREFIX);
  const treePath = worktreePath(projectRoot, platform, changeId);
  const branch = treeBranchName(branchPrefix, changeId);
  const base = isNonEmptyString(facts.base) ? facts.base.trim() : null;
  const context = { projectRoot, changeId, platform, branchPrefix, treePath, branch, base };
  const stop = (code, message, recovery) => ({ ...context, action: 'stop', code, message, recovery });
  const createArgs = ['create', changeId, '--root', projectRoot, '--platform', platform, '--branch-prefix', branchPrefix];

  if (facts.isRepo !== true) {
    return stop(CHANGE_TREE_CODES.NOT_A_REPOSITORY, '不是 git 仓库根，无法建 worktree：' + projectRoot, [
      '确认 --root 指向仓库根：git -C <目录> rev-parse --show-toplevel',
      '不是仓库时先 git init 或选对检出，再重试',
    ]);
  }

  if (facts.resume === true) {
    if (facts.treeExists !== true || !isNonEmptyString(facts.worktreeBranch)) {
      return stop(CHANGE_TREE_CODES.WORKTREE_NOT_FOUND, '没有可恢复的树（路径不存在或未登记为 worktree）：' + treePath, [
        '改用新建：去掉 --resume 重跑 ' + rerunCommand(createArgs),
        '若路径是残留：先移走该目录，或 git worktree prune 后再试',
      ]);
    }
    if (facts.worktreeBranch !== branch) {
      return stop(CHANGE_TREE_CODES.BRANCH_MISMATCH, '既有树的分支是 ' + facts.worktreeBranch + '，与预期的 ' + branch + ' 不一致（不重建、不硬切）', [
        '核对分支：git -C ' + quotePath(treePath) + ' branch --show-current',
        '确属另一条线时不要复用这棵树：换 change id，或另建树',
      ]);
    }
    return { ...context, action: 'resume', code: null, message: '复用既有树与分支', recovery: [] };
  }

  if (facts.treeExists === true || facts.registered === true) {
    return stop(CHANGE_TREE_CODES.PATH_OCCUPIED, '树路径已存在（不覆盖残留）：' + treePath, [
      '确属该 change 的既有树：加 --resume 复用',
      '属于别的 change 或残留：先确认再移走，不要用新建覆盖',
      '查看登记：git worktree list',
    ]);
  }
  if (facts.branchExists === true) {
    return stop(CHANGE_TREE_CODES.BRANCH_EXISTS, '分支已存在（新建 change 不接管既有分支）：' + branch, [
      '确属该 change 的既有树：加 --resume 复用既有树与分支',
      '否则确认残留分支后删除再重试：git branch -D ' + branch,
    ]);
  }
  if (facts.mainActiveChange === changeId || facts.mainChangeDir === true) {
    return stop(CHANGE_TREE_CODES.MAIN_HAS_CHANGE, 'change ' + changeId + ' 已在主仓开始——不迁移到树（要树请新开 change）', [
      '在主仓继续该 change（不建树）',
      '要树：另起一个 change id，再 create',
    ]);
  }
  if (base === null) {
    return stop(CHANGE_TREE_CODES.BASE_BRANCH_MISSING, '找不到可用的项目默认分支（也没有本地/远端同名分支）', [
      '显式给起点：create … --base <branch>',
      '核对分支：git branch -a',
    ]);
  }
  return { ...context, action: 'create', code: null, message: '新建树：' + treePath, recovery: [] };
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

// 首扫：把主仓里被忽略的面列成候选。用 git 回答「哪些被忽略」（.gitignore 语义只有 git 知道），
// 再用本模块的判据粗筛（安装面 / 运行时 / 依赖 / 归档不进来）。
export function scanIgnoredSurface(options = {}) {
  const projectRoot = path.resolve(String(options.projectRoot ?? process.cwd()));
  const runGit = typeof options.runGit === 'function'
    ? options.runGit
    : (args, gitOptions = {}) => callGit(args, { cwd: gitOptions.cwd ?? projectRoot }).stdout;
  const output = String(runGit(['ls-files', '--others', '--ignored', '--exclude-standard', '-z'], { cwd: projectRoot }) ?? '');
  const files = output.split('\u0000').filter((item) => item !== '');
  const entries = new Set();
  for (const file of files) {
    const relative = file.split('\\').join('/');
    if (isExcludedSeedPath(relative)) continue;
    entries.add(seedEntryForPath(relative));
  }
  return { files, entries: [...entries].sort() };
}

export function seedSnapshotDir(treeRoot, changeId) {
  return path.join(path.resolve(String(treeRoot)), '.specs', assertChangeId(changeId), '.seed');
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

// ---------- git 读写（单一入口：命令与错误形态都在这里归一） ----------

function callGit(args, { cwd, allowFail = false } = {}) {
  try {
    return {
      ok: true,
      stdout: runGitCapture(args, { cwd, encoding: 'utf8', timeout: 120000 }),
      stderr: '',
    };
  } catch (error) {
    const result = {
      ok: false,
      stdout: String(error?.stdout ?? ''),
      stderr: String(error?.stderr ?? error?.message ?? error),
    };
    if (allowFail) return result;
    throw new Error('git ' + args.join(' ') + ' 失败：' + result.stderr.split('\n')[0].trim());
  }
}

function gitText(args, cwd) {
  return callGit(args, { cwd, allowFail: true }).stdout;
}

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

function listWorktrees(projectRoot) {
  return parseWorktreeList(gitText(['worktree', 'list', '--porcelain'], projectRoot));
}

function listBranches(projectRoot, prefix) {
  const output = gitText(['for-each-ref', '--format=%(refname:short)', prefix], projectRoot);
  return output.split('\n').map((line) => line.trim()).filter((line) => line !== '');
}

// 仓库根判定：git 会从 cwd 向上找仓库，嵌套在别人仓库里的目录也能拿到结果——必须比对回自身。
function isRepositoryRoot(projectRoot) {
  const result = callGit(['rev-parse', '--show-toplevel'], { cwd: projectRoot, allowFail: true });
  if (!result.ok) return false;
  return samePath(result.stdout.trim(), projectRoot);
}

function readRemoteHead(projectRoot) {
  const result = callGit(['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], { cwd: projectRoot, allowFail: true });
  return result.ok ? result.stdout.trim() : null;
}

function stateFilePath(projectRoot) {
  return path.join(path.resolve(String(projectRoot)), ...RUNTIME_STATE_PATH.split('/'));
}

function readStateAt(projectRoot, probe = defaultProbe) {
  let text;
  try {
    text = probe.readText(stateFilePath(projectRoot));
  } catch (error) {
    if (error && error.code === 'ENOENT') return { state: null, unreadable: false };
    return { state: null, unreadable: true };
  }
  if (text === null) return { state: null, unreadable: false };
  try {
    const parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return { state: null, unreadable: true };
    return { state: parsed, unreadable: false };
  } catch {
    return { state: null, unreadable: true };
  }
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

// init 命令形态：树内副本 + 树内协议 + cwd=树 + 与建树同源的前缀。四者都出现在返回值里，
// 调用方（提示面 / 文档 / 测试）不需要再拼一次，也就不会各自拼出第二套形态。
export function renderInitCommand(options = {}) {
  const treeRoot = path.resolve(String(options.treeRoot ?? ''));
  const changeId = assertChangeId(options.changeId);
  const branchPrefix = normalizeBranchPrefix(options.branchPrefix ?? DEFAULT_BRANCH_PREFIX);
  const skillDir = platformSkillRoot(treeRoot, options.platform);
  if (skillDir === null) throw new Error('未知平台: ' + String(options.platform));
  const script = path.join(skillDir, 'scripts', 'workflow-state.mjs');
  const protocol = path.join(skillDir, 'reference', 'workflow-protocol.json');
  const args = ['init', changeId, '--branch-prefix', branchPrefix];
  return {
    cwd: treeRoot,
    script,
    protocol,
    protocolInsideTree: protocolInsideRoot(treeRoot, protocol),
    args,
    expectedBranch: treeBranchName(branchPrefix, changeId),
    command: 'node ' + quotePath(script) + ' ' + args.join(' '),
    cdCommand: 'cd ' + quotePath(treeRoot),
    claimMarker: formatClaimMarker({ change: changeId, root: treeRoot }),
  };
}

// ---------- 种子复制与清单写入 ----------

// 复制一律走共享的便携实现（lib/test-helpers 的 copyTreePortable）：平台的目录复制原语在 Windows +
// 源路径含非 ASCII 字符时会让进程静默退出（实测），而种子复制必须能断言完整性。「缺失才补」的判据
// 由本函数自己判——便携实现是整棵写入，直接用在已存在的目录上会覆盖树里已演化的记录。
function copyMissingPath(source, destination) {
  const stats = fs.lstatSync(source);
  if (stats.isDirectory()) {
    if (!pathExists(destination)) {
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      copyTreePortable(source, destination);
      return;
    }
    for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
      copyMissingPath(path.join(source, entry.name), path.join(destination, entry.name));
    }
    return;
  }
  if (pathExists(destination)) return;
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  if (stats.isSymbolicLink()) fs.symlinkSync(fs.readlinkSync(source), destination);
  else fs.copyFileSync(source, destination);
}

function pathExists(value) {
  try { fs.lstatSync(value); return true; } catch { return false; }
}

function copySeedIntoTree(options = {}) {
  const projectRoot = path.resolve(String(options.projectRoot ?? ''));
  const treeRoot = path.resolve(String(options.treeRoot ?? ''));
  const changeId = assertChangeId(options.changeId);
  const snapshotRoot = seedSnapshotDir(treeRoot, changeId);
  const list = options.list ?? { 'only-in': [], 'in-and-back': [] };
  const results = [];
  // 快照目录本身就是交接的 base 标记：种子清单两列全空（全跟踪项目）时也要留下它，
  // 否则归档后收尾交接找不到 .seed。空清单同样建目录。
  fs.mkdirSync(snapshotRoot, { recursive: true });
  for (const column of ['in-and-back', 'only-in']) {
    for (const entry of list[column] ?? []) {
      const segments = String(entry).replace(/\/$/, '').split('/');
      const source = path.join(projectRoot, ...segments);
      const destination = path.join(treeRoot, ...segments);
      const snapshot = path.join(snapshotRoot, ...segments);
      const item = { entry, column, tree: 'source-missing', snapshot: 'source-missing' };
      if (!fs.existsSync(source)) {
        results.push(item);
        continue;
      }
      // 目录条目按「补缺」合并：目标已存在时仍把里面**缺失**的条项补进去（主仓后来新增的 ADR /
      // 记录文件不该因为「目录已存在」就永远进不了树），已存在的文件一律不覆盖。快照是交接合并的
      // base：同样只补缺失项，既有快照字节保持不变（恢复时主仓新增的忽略子文件也要有 base）。
      const destinationExisted = pathExists(destination);
      copyMissingPath(source, destination);
      item.tree = destinationExisted ? 'kept-existing' : 'copied';
      const snapshotExisted = pathExists(snapshot);
      copyMissingPath(source, snapshot);
      item.snapshot = snapshotExisted ? 'kept-existing' : 'copied';
      results.push(item);
    }
  }
  return results;
}

async function writeSeedListFile(projectRoot, list) {
  const normalized = {
    'only-in': (list['only-in'] ?? []).map((entry) => normalizeProjectRelativePath(entry, '种子清单条目')),
    'in-and-back': (list['in-and-back'] ?? []).map((entry) => normalizeProjectRelativePath(entry, '种子清单条目')),
  };
  await writeJsonAtomic(seedListFilePath(projectRoot), normalized);
  const readBack = await readSeedList(projectRoot);
  if (readBack.list === null || readBack.problems.length > 0) {
    throw new Error('种子清单写回校验失败：' + (readBack.problems[0]?.message ?? 'unreadable'));
  }
  return readBack.list;
}

function seedUnconfirmedResult({ projectRoot, changeId, treeRoot, proposal, added, removed, first, file, platform, branchPrefix }) {
  const createArgs = ['create', changeId, '--root', projectRoot];
  if (isNonEmptyString(platform)) createArgs.push('--platform', platform);
  const effectivePrefix = normalizeBranchPrefix(branchPrefix ?? DEFAULT_BRANCH_PREFIX);
  if (effectivePrefix !== DEFAULT_BRANCH_PREFIX) createArgs.push('--branch-prefix', effectivePrefix);
  createArgs.push('--resume', '--confirm-seed');
  const reseed = rerunCommand(createArgs);
  return {
    ok: false,
    code: CHANGE_TREE_CODES.SEED_UNCONFIRMED,
    message: first
      ? '首次建树需要确认两列种子（候选 ' + (proposal['only-in'].length + proposal['in-and-back'].length) + ' 条）'
      : '种子清单与当前被忽略面对不上（新增 ' + added.length + ' / 消失 ' + removed.length + '），需要确认',
    first,
    proposal,
    added,
    removed,
    file,
    snapshotDir: seedSnapshotDir(treeRoot, changeId),
    copy: [],
    recovery: [
      '向用户展示两列候选（only-in / in-and-back）并取得明确确认后重跑（可手工调整清单文件的列）：' + reseed,
      '只想看差异不落地：加 --dry-run',
    ],
  };
}

// 种子现状：读清单 / 首扫 / 分类 / 差异只在这里判一次。执行与预演（dry-run）共用同一份判定——
// 各判一次的话，两处对「有没有清单、差在哪」可能给出不同答案，预演出来的计划就不再是执行会做的事。
async function inspectSeed(projectRoot) {
  const existing = await readSeedList(projectRoot);
  const scan = scanIgnoredSurface({ projectRoot });
  const proposal = buildSeedProposal(scan.entries);
  const missingList = existing.problems.some((item) => item.code === 'missing-seed-list');
  const invalid = existing.problems.length > 0 && !missingList;
  const diff = missingList || invalid
    ? { added: [], removed: [], changed: false }
    : diffSeedList(existing.list, scan.entries);
  return {
    existing,
    scan,
    proposal,
    missingList,
    invalid,
    diff,
    firstAdded: proposal['only-in'].concat(proposal['in-and-back']).sort(),
    file: seedListFilePath(projectRoot),
  };
}

// 种子阶段：首扫 → 两列清单（确认才写）→ 每次差异确认 → 复制进树 + 快照。
// 复制只补缺失项：树里已经演化过的记录不被主仓旧内容覆盖（恢复形态必须保持这一点）。
async function applySeed(options = {}) {
  const projectRoot = path.resolve(String(options.projectRoot ?? ''));
  const treeRoot = path.resolve(String(options.treeRoot ?? ''));
  const changeId = assertChangeId(options.changeId);
  const state = await inspectSeed(projectRoot);
  const snapshotDir = seedSnapshotDir(treeRoot, changeId);
  if (state.invalid) {
    return {
      ok: false,
      code: CHANGE_TREE_CODES.SEED_LIST_INVALID,
      message: '种子清单不可用：' + (state.existing.problems[0]?.message ?? 'invalid'),
      first: false,
      proposal: state.proposal,
      added: [],
      removed: [],
      file: state.file,
      snapshotDir,
      copy: [],
      problems: state.existing.problems,
      recovery: ['先修复或移走清单文件（' + state.file + '），再重跑 create --resume'],
    };
  }
  let list = null;
  let added = [];
  let removed = [];
  if (state.missingList) {
    added = state.firstAdded;
    if (!options.confirm) {
      return seedUnconfirmedResult({ projectRoot, changeId, treeRoot, proposal: state.proposal, added, removed, first: true, file: state.file, platform: options.platform, branchPrefix: options.branchPrefix });
    }
    list = await writeSeedListFile(projectRoot, state.proposal);
  } else {
    added = state.diff.added;
    removed = state.diff.removed;
    if (state.diff.changed) {
      if (!options.confirm) {
        return seedUnconfirmedResult({ projectRoot, changeId, treeRoot, proposal: state.proposal, added, removed, first: false, file: state.file, platform: options.platform, branchPrefix: options.branchPrefix });
      }
      const merged = mergeSeedList(state.existing.list, state.scan.entries);
      list = await writeSeedListFile(projectRoot, merged.list);
    } else {
      list = state.existing.list;
    }
  }
  return {
    ok: true,
    code: null,
    message: null,
    first: state.missingList,
    proposal: state.proposal,
    list,
    added,
    removed,
    file: state.file,
    snapshotDir,
    copy: copySeedIntoTree({ projectRoot, treeRoot, changeId, list }),
    recovery: [],
  };
}

// dry-run 用：只算「会写什么 / 会复制什么」，一个字节都不落。
async function previewSeed(options = {}) {
  const projectRoot = path.resolve(String(options.projectRoot ?? ''));
  const state = await inspectSeed(projectRoot);
  const base = {
    first: state.missingList,
    proposal: state.proposal,
    file: state.file,
    snapshotDir: seedSnapshotDir(options.treeRoot, options.changeId),
    copy: [],
  };
  if (state.invalid) {
    return { ...base, ok: false, code: CHANGE_TREE_CODES.SEED_LIST_INVALID, added: [], removed: [], message: state.existing.problems[0]?.message ?? null };
  }
  if (state.missingList) {
    return { ...base, ok: true, code: null, added: state.firstAdded, removed: [], message: '尚未建清单（确认后按此两列写入）' };
  }
  return {
    ...base,
    ok: true,
    code: null,
    added: state.diff.added,
    removed: state.diff.removed,
    message: state.diff.changed ? '清单与当前被忽略面有差异（确认后合并）' : '清单与当前被忽略面一致',
  };
}

// ---------- 建树：事实收集与执行 ----------

function resolvePlatformForCreate({ projectRoot, platform, probe = defaultProbe }) {
  if (isNonEmptyString(platform)) {
    const name = platform.trim();
    if (!Object.prototype.hasOwnProperty.call(PLATFORM_SKILL_ROOTS, name)) {
      return {
        ok: false,
        code: CHANGE_TREE_CODES.PLATFORM_UNKNOWN,
        message: '未知平台：' + name,
        recovery: ['可用平台：' + Object.keys(PLATFORM_SKILL_ROOTS).join(' / ')],
      };
    }
    return { ok: true, platform: name };
  }
  const traces = detectPlatformTraces(projectRoot, probe);
  if (traces.length === 1) return { ok: true, platform: traces[0] };
  if (traces.length === 0) {
    return {
      ok: false,
      code: CHANGE_TREE_CODES.PLATFORM_MISSING,
      message: '项目里没有平台痕迹（.claude / .agents / .dsh），不确定树该落哪个隔离区',
      recovery: [
        '先装平台环境：node scripts/prepare-env.mjs --target <项目根> --platform <平台>',
        '或显式给：--platform claude-code|codex|dsh',
      ],
    };
  }
  return {
    ok: false,
    code: CHANGE_TREE_CODES.PLATFORM_AMBIGUOUS,
    message: '项目同时有多个平台痕迹：' + traces.join(' / '),
    recovery: ['显式指定树所属平台：--platform ' + traces[0] + '（树落在该平台的隔离区）'],
  };
}

function gatherCreateFacts(options = {}) {
  const { projectRoot, changeId, platform, branchPrefix, resume } = options;
  const probe = options.probe ?? defaultProbe;
  const treePath = worktreePath(projectRoot, platform, changeId);
  const branch = treeBranchName(branchPrefix, changeId);
  const mainState = readStateAt(projectRoot, probe);
  const facts = {
    projectRoot,
    changeId,
    platform,
    branchPrefix,
    resume,
    isRepo: isRepositoryRoot(projectRoot),
    treeExists: probe.exists(treePath),
    registered: false,
    worktreeBranch: null,
    branchExists: false,
    mainActiveChange: isNonEmptyString(mainState.state?.activeChange) ? mainState.state.activeChange.trim() : null,
    mainChangeDir: probe.exists(path.join(projectRoot, '.specs', changeId)),
    localBranches: [],
    remoteBranches: [],
    defaultBranch: null,
  };
  if (!facts.isRepo) return facts;
  const registered = listWorktrees(projectRoot).find((item) => samePath(item.path, treePath)) ?? null;
  facts.registered = registered !== null;
  facts.worktreeBranch = registered === null ? null : registered.branch;
  facts.localBranches = listBranches(projectRoot, 'refs/heads');
  facts.remoteBranches = listBranches(projectRoot, 'refs/remotes');
  facts.branchExists = facts.localBranches.includes(branch);
  facts.defaultBranch = pickDefaultBranch({ remoteHead: readRemoteHead(projectRoot), localBranches: facts.localBranches }).branch;
  return facts;
}

// 本地复用主仓 flow-kit：树是 worktree 检出，被忽略的 flow-kit 不进树；受限/离线会话里安装器的
// 自动克隆会失败（按设计只 WARN）。主仓本地已有可用 flow-kit（至少含 templates/）时先复制进树，
// 安装器的归属判定只需做只读校验，不必重新联网获取；复制失败不阻断，由后续完整性检查兜底。
function seedLocalFlowKitIntoTree({ projectRoot, treeRoot }) {
  const destination = path.join(treeRoot, 'flow-kit');
  if (pathExists(destination)) return { seeded: false, reason: 'tree-has-flow-kit' };
  const source = path.join(projectRoot, 'flow-kit');
  try {
    if (!fs.statSync(source).isDirectory()) return { seeded: false, reason: 'main-flow-kit-not-directory' };
    if (!fs.statSync(path.join(source, 'templates')).isDirectory()) return { seeded: false, reason: 'main-flow-kit-without-templates' };
  } catch {
    return { seeded: false, reason: 'main-missing-flow-kit' };
  }
  try {
    copyTreePortable(source, destination);
    return { seeded: true, reason: null };
  } catch (error) {
    // 半成品不能留在树里冒充可用的 flow-kit：尽力清掉，让安装器仍可走正常获取路径。
    try { fs.rmSync(destination, { recursive: true, force: true }); } catch { /* 清理失败由后续完整性检查兜底 */ }
    return { seeded: false, reason: 'copy-failed', detail: String(error?.message ?? error) };
  }
}

function readInstalledFaceText(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
}

function extractManagedAgentsBlock(text) {
  const start = text.indexOf(MANAGED_AGENTS_START);
  if (start < 0) return null;
  const end = text.indexOf(MANAGED_AGENTS_END, start);
  if (end < 0) return null;
  return text.slice(start, end + MANAGED_AGENTS_END.length);
}

function stripManagedAgentsBlock(text) {
  const start = text.indexOf(MANAGED_AGENTS_START);
  if (start < 0) return text;
  const end = text.indexOf(MANAGED_AGENTS_END, start);
  if (end < 0) return text;
  let after = end + MANAGED_AGENTS_END.length;
  if (text.startsWith('\r\n', after)) after += 2;
  else if (text[after] === '\n') after += 1;
  return text.slice(0, start) + text.slice(after);
}

// Codex hooks.json 的守卫路径是安装时写死的目标根绝对路径，复制进树必须改写到树内的
// 对应安装位置（树的 .agents/skills/flow-comet/scripts/ 下），否则树的钩子仍在守主仓。
function rewriteManagedGuardCommand(command, treeGuardPath) {
  if (typeof command !== 'string' || !command.includes(GUARD_SCRIPT_NAME)) return command;
  const replacement = '"' + treeGuardPath + '"';
  return command.replace(/"([^"]*comet-hook-guard\.mjs)"|'([^']*comet-hook-guard\.mjs)'|([^\s"']*comet-hook-guard\.mjs)/g, () => replacement);
}

function rewriteCodexHookCommands(value, treeGuardPath) {
  if (Array.isArray(value)) return value.map((item) => rewriteCodexHookCommands(item, treeGuardPath));
  if (value === null || typeof value !== 'object') return value;
  const rewritten = {};
  for (const [key, item] of Object.entries(value)) {
    rewritten[key] = (key === 'command' || key === 'command_windows') && typeof item === 'string'
      ? rewriteManagedGuardCommand(item, treeGuardPath)
      : rewriteCodexHookCommands(item, treeGuardPath);
  }
  return rewritten;
}

function seedCodexHooks({ projectRoot, treeRoot, platform, copied, problems }) {
  const source = path.join(projectRoot, '.codex', 'hooks.json');
  const destination = path.join(treeRoot, '.codex', 'hooks.json');
  const relative = path.relative(treeRoot, destination).split(path.sep).join('/');
  const sourceText = readInstalledFaceText(source);
  if (sourceText === null) return;
  let parsed;
  try {
    parsed = JSON.parse(sourceText);
  } catch (error) {
    problems.push(relative + ' 解析失败：' + String(error?.message ?? error));
    return;
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    problems.push(relative + ' 顶层不是 JSON 对象');
    return;
  }
  const treeGuardPath = path.join(platformSkillRoot(treeRoot, platform), 'scripts', GUARD_SCRIPT_NAME);
  try {
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.writeFileSync(destination, JSON.stringify(rewriteCodexHookCommands(parsed, treeGuardPath), null, 2) + '\n', 'utf8');
    copied.push(relative);
  } catch (error) {
    problems.push(relative + ' 写入失败：' + String(error?.message ?? error));
  }
}

function seedAgentsManagedBlock({ projectRoot, treeRoot, copied, problems }) {
  const source = path.join(projectRoot, 'AGENTS.md');
  const destination = path.join(treeRoot, 'AGENTS.md');
  const relative = path.relative(treeRoot, destination).split(path.sep).join('/');
  const sourceText = readInstalledFaceText(source);
  if (sourceText === null) return;
  const destinationText = readInstalledFaceText(destination);
  try {
    if (destinationText === null) {
      fs.copyFileSync(source, destination);
      copied.push(relative);
      return;
    }
    const block = extractManagedAgentsBlock(sourceText);
    if (block === null || destinationText.includes(block)) return;
    const stripped = stripManagedAgentsBlock(destinationText);
    const merged = (stripped.trim() ? stripped.trim() + '\n\n' : '') + block.trim() + '\n';
    fs.writeFileSync(destination, merged, 'utf8');
    copied.push(relative + '（托管区）');
  } catch (error) {
    problems.push(relative + ' 合并失败：' + String(error?.message ?? error));
  }
}

// 标准安装布局（npm i -g flow-comet + fcomet init）没有项目本地安装器，但主仓已有整套平台安装面。
// 建树时把这张面复制进被忽略的树（只复制 flow-comet* 技能目录与各平台必需的具体文件，不搬
// worktrees/依赖/其他技能），再走同一套安装面检查——缺主仓面或复制后仍缺项时仍按停因返回。
function seedInstalledFaceIntoTree({ projectRoot, treeRoot, platform }) {
  const copied = [];
  const problems = [];
  const copyFaceFile = (source, destination) => {
    const relative = path.relative(treeRoot, destination).split(path.sep).join('/');
    try {
      if (!pathExists(source)) return;
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.copyFileSync(source, destination);
      copied.push(relative);
    } catch (error) {
      problems.push(relative + ' 复制失败：' + String(error?.message ?? error));
    }
  };
  const sourceSkillsDir = path.dirname(platformSkillRoot(projectRoot, platform));
  const destinationSkillsDir = path.dirname(platformSkillRoot(treeRoot, platform));
  let skillNames = [];
  try {
    skillNames = fs.readdirSync(sourceSkillsDir, { withFileTypes: true })
      .map((entry) => entry.name)
      .filter((name) => name === 'flow-comet' || name.startsWith('flow-comet-'))
      .filter((name) => { try { return fs.statSync(path.join(sourceSkillsDir, name)).isDirectory(); } catch { return false; } })
      .sort();
  } catch { /* 主仓没有该平台技能目录：按缺少已装面处理 */ }
  const mainSkillPresent = skillNames.includes('flow-comet');
  for (const name of skillNames) {
    const relative = path.relative(treeRoot, path.join(destinationSkillsDir, name)).split(path.sep).join('/');
    try {
      copyTreePortable(path.join(sourceSkillsDir, name), path.join(destinationSkillsDir, name));
      copied.push(relative);
    } catch (error) {
      problems.push(relative + ' 复制失败：' + String(error?.message ?? error));
    }
  }
  if (platform === 'claude-code') {
    copyFaceFile(
      path.join(projectRoot, '.claude', 'rules', 'flow-comet-orchestration.md'),
      path.join(treeRoot, '.claude', 'rules', 'flow-comet-orchestration.md')
    );
    copyFaceFile(
      path.join(projectRoot, '.claude', 'settings.local.json'),
      path.join(treeRoot, '.claude', 'settings.local.json')
    );
  } else if (platform === 'codex') {
    seedCodexHooks({ projectRoot, treeRoot, platform, copied, problems });
    copyFaceFile(path.join(projectRoot, '.codex', 'config.toml'), path.join(treeRoot, '.codex', 'config.toml'));
    seedAgentsManagedBlock({ projectRoot, treeRoot, copied, problems });
  } else {
    seedAgentsManagedBlock({ projectRoot, treeRoot, copied, problems });
  }
  return { mainSkillPresent, copied, problems };
}

function seedInstallSurfaceFromInstalledFace({ projectRoot, treeRoot, platform, resolved }) {
  const seeded = seedInstalledFaceIntoTree({ projectRoot, treeRoot, platform });
  const flowKitSeed = seedLocalFlowKitIntoTree({ projectRoot, treeRoot });
  const after = evaluateInstallSurface({ treeRoot, platform });
  const notes = [
    '未找到安装器（' + resolved.code + '）：改用主仓已装安装面复制（平台 ' + platform + '，复制 ' + seeded.copied.length + ' 项）',
    ...seeded.problems.map((problem) => '复制问题：' + problem),
  ];
  const output = notes.join('\n');
  if (after.ok) {
    return {
      ok: true,
      source: INSTALLED_FACE_SOURCE,
      checks: after.checks,
      missing: [],
      message: '安装面已从主仓已装面复制（' + after.checks.length + ' 项；未找到安装器）',
      output,
    };
  }
  const hostInit = '在主仓先跑安装补齐已装面：fcomet init --target ' + quotePath(projectRoot) + ' --platform ' + platform + '（源仓形态：node scripts/prepare-env.mjs --target ' + quotePath(projectRoot) + ' --platform ' + platform + '）';
  if (!seeded.mainSkillPresent) {
    return {
      ok: false,
      code: resolved.code,
      source: null,
      checks: after.checks,
      missing: after.missing,
      message: resolved.message + '；主仓也没有可复制的已装安装面（缺 ' + PLATFORM_SKILL_ROOTS[platform] + '）',
      recovery: [hostInit, ...resolved.recovery],
      output,
    };
  }
  const missingText = after.missing.map((item) => item.id + '（' + item.path + '）').join('、');
  const recovery = [
    hostInit,
    '或显式指路安装器：create … --installer <prepare-env.mjs 绝对路径>',
    '补好主仓安装面后重跑：create … --resume（复用既有树，不重建）',
  ];
  if (flowKitSeed.reason === 'copy-failed') {
    recovery.push('本地 flow-kit 复制失败（' + flowKitSeed.detail + '）：确认主仓 flow-kit 可读，或手动复制到 ' + path.join(treeRoot, 'flow-kit'));
  }
  return {
    ok: false,
    code: CHANGE_TREE_CODES.INSTALL_SURFACE_INCOMPLETE,
    source: INSTALLED_FACE_SOURCE,
    checks: after.checks,
    missing: after.missing,
    message: '未找到安装器，主仓已装安装面复制后仍缺 ' + after.missing.length + ' 项：' + missingText,
    recovery,
    output,
  };
}

// 安装面：新建时必装；恢复时先看现有安装面——齐了就不重装（不白改一遍已能用的树），不齐才修。
async function ensureInstallSurface(options = {}) {
  const { projectRoot, treeRoot, platform, action } = options;
  const existing = evaluateInstallSurface({ treeRoot, platform });
  if (action === 'resume' && existing.ok) {
    return { ok: true, source: 'existing', checks: existing.checks, missing: [], message: '安装面已齐（未重装）', output: null };
  }
  const resolved = resolveInstallerCommand({ projectRoot, installer: options.installer });
  if (!resolved.ok) {
    if (isNonEmptyString(options.installer)) {
      return { ok: false, code: resolved.code, source: null, checks: existing.checks, missing: existing.missing, message: resolved.message, recovery: resolved.recovery, output: null };
    }
    return seedInstallSurfaceFromInstalledFace({ projectRoot, treeRoot, platform, resolved });
  }
  const installCommand = 'node ' + quotePath(resolved.file) + ' --target ' + quotePath(treeRoot) + ' --platform ' + platform;
  const flowKitSeed = seedLocalFlowKitIntoTree({ projectRoot, treeRoot });
  const run = runProcessCapture(process.execPath, [resolved.file, '--target', treeRoot, '--platform', platform], {
    cwd: projectRoot,
    encoding: 'utf8',
    timeout: INSTALL_TIMEOUT_MS,
  });
  const output = [String(run.stdout ?? ''), String(run.stderr ?? '')].join('').trim();
  const tail = output.split('\n').slice(-20).join('\n');
  if (run.error || run.status !== 0) {
    const firstLine = (String(run.stderr ?? '').trim().split('\n')[0] || String(run.error?.message ?? '')).trim();
    return {
      ok: false,
      code: CHANGE_TREE_CODES.INSTALL_FAILED,
      source: resolved.source,
      checks: [],
      missing: [],
      message: '安装器失败（exit ' + String(run.status) + '）：' + firstLine,
      recovery: ['看安装器输出定位缺项：' + installCommand, '修好后重跑：create … --resume（复用既有树，不重建）'],
      output: tail,
    };
  }
  const after = evaluateInstallSurface({ treeRoot, platform });
  if (!after.ok) {
    const flowKitTarget = path.join(treeRoot, 'flow-kit');
    const recovery = [
      '按缺项补齐后重装：' + installCommand,
      '模板缺失通常是 flow-kit 获取失败（安装器对该步不阻断）：提供网络后重跑让安装器克隆 flow-kit，或手动把主仓 flow-kit 复制到 ' + flowKitTarget + ' 后重跑 create … --resume',
    ];
    if (flowKitSeed.reason === 'copy-failed') {
      recovery.push('本地 flow-kit 复制失败（' + flowKitSeed.detail + '）：确认主仓 flow-kit 可读，或手动复制到 ' + flowKitTarget);
    }
    return {
      ok: false,
      code: CHANGE_TREE_CODES.INSTALL_SURFACE_INCOMPLETE,
      source: resolved.source,
      checks: after.checks,
      missing: after.missing,
      message: '安装面缺 ' + after.missing.length + ' 项：' + after.missing.map((item) => item.id + '（' + item.path + '）').join('、'),
      recovery,
      output: tail,
    };
  }
  return { ok: true, source: resolved.source, checks: after.checks, missing: [], message: '安装面已装齐（' + after.checks.length + ' 项）', output: tail };
}

export async function createTree(options = {}) {
  const projectRoot = path.resolve(String(options.root ?? options.projectRoot ?? process.cwd()));
  const changeId = assertChangeId(options.change ?? options.changeId);
  const resume = options.resume === true;
  const confirmSeed = options.confirmSeed === true;
  const dryRun = options.dryRun === true;
  const probe = options.probe ?? defaultProbe;
  const base = {
    status: 'stopped',
    code: null,
    message: null,
    recovery: [],
    platform: null,
    projectRoot,
    changeId,
    treePath: null,
    branch: null,
    base: null,
    baseBranch: null,
    branchPrefix: null,
    resume,
    install: null,
    seed: null,
    init: null,
  };
  const platformResult = resolvePlatformForCreate({ projectRoot, platform: options.platform ?? null, probe });
  if (!platformResult.ok) {
    return { ...base, code: platformResult.code, message: platformResult.message, recovery: platformResult.recovery };
  }
  const platform = platformResult.platform;
  const branchPrefix = normalizeBranchPrefix(options.branchPrefix ?? DEFAULT_BRANCH_PREFIX);
  const facts = gatherCreateFacts({ projectRoot, changeId, platform, branchPrefix, resume, probe });
  const baseBranch = isNonEmptyString(options.base) ? options.base.trim() : facts.defaultBranch;
  const baseRef = baseBranch === null || baseBranch === undefined
    ? null
    : pickBaseRef({ branch: baseBranch, localBranches: facts.localBranches, remoteBranches: facts.remoteBranches });
  const plan = planTreeCreate({ ...facts, base: baseRef === null ? null : baseRef.ref });
  const result = {
    ...base,
    platform,
    treePath: plan.treePath,
    branch: plan.branch,
    base: plan.base,
    baseBranch,
    branchPrefix,
    message: plan.message,
    recovery: plan.recovery,
  };
  if (plan.action === 'stop') {
    return { ...result, status: 'stopped', code: plan.code };
  }
  if (dryRun) {
    const preview = evaluateInstallSurface({ treeRoot: plan.treePath, platform, probe });
    return {
      ...result,
      status: 'planned',
      code: null,
      install: { ok: preview.ok, source: 'dry-run', checks: preview.checks, missing: preview.missing, message: '未执行安装（dry-run）', output: null },
      seed: await previewSeed({ projectRoot, treeRoot: plan.treePath, changeId }),
      init: renderInitCommand({ treeRoot: plan.treePath, platform, changeId, branchPrefix }),
    };
  }
  if (plan.action === 'create') {
    const created = callGit(['worktree', 'add', '-b', plan.branch, plan.treePath, plan.base], { cwd: projectRoot, allowFail: true });
    if (!created.ok) {
      return {
        ...result,
        status: 'stopped',
        code: CHANGE_TREE_CODES.GIT_WORKTREE_FAILED,
        message: 'git worktree add 失败：' + (created.stderr.split('\n')[0].trim() || 'unknown'),
        recovery: ['核对起点分支是否存在：git branch -a', '路径冲突时先查看登记：git worktree list（必要时 git worktree prune）'],
      };
    }
  }
  const install = await ensureInstallSurface({ projectRoot, treeRoot: plan.treePath, platform, action: plan.action, installer: options.installer ?? null });
  if (!install.ok) {
    return {
      ...result,
      status: 'stopped',
      code: install.code,
      message: install.message,
      recovery: install.recovery,
      install,
      init: renderInitCommand({ treeRoot: plan.treePath, platform, changeId, branchPrefix }),
    };
  }
  const seed = await applySeed({ projectRoot, treeRoot: plan.treePath, changeId, confirm: confirmSeed, platform, branchPrefix });
  if (!seed.ok) {
    return {
      ...result,
      status: 'stopped',
      code: seed.code,
      message: seed.message,
      recovery: seed.recovery,
      install,
      seed,
      init: renderInitCommand({ treeRoot: plan.treePath, platform, changeId, branchPrefix }),
    };
  }
  return {
    ...result,
    status: plan.action === 'create' ? 'created' : 'resumed',
    code: null,
    message: plan.action === 'create' ? '树已建好并装齐安装面' : '既有树已确认（未重建）',
    install,
    seed,
    init: renderInitCommand({ treeRoot: plan.treePath, platform, changeId, branchPrefix }),
  };
}

// ---------- 移除：用户确认后删树（分支与提交保留） ----------

export async function removeTree(options = {}) {
  const projectRoot = path.resolve(String(options.root ?? options.projectRoot ?? process.cwd()));
  const changeId = assertChangeId(options.change ?? options.changeId);
  const branchPrefix = normalizeBranchPrefix(options.branchPrefix ?? DEFAULT_BRANCH_PREFIX);
  const branch = treeBranchName(branchPrefix, changeId);
  const yes = options.yes === true;
  const force = options.force === true;
  const probe = options.probe ?? defaultProbe;
  const base = {
    status: 'stopped',
    code: null,
    message: null,
    recovery: [],
    projectRoot,
    changeId,
    branch,
    branchPrefix,
    treePath: null,
    branchKept: null,
    dirty: [],
  };
  if (!isRepositoryRoot(projectRoot)) {
    return { ...base, code: CHANGE_TREE_CODES.NOT_A_REPOSITORY, message: '不是 git 仓库根：' + projectRoot, recovery: ['确认 --root 指向仓库根'] };
  }
  const worktree = listWorktrees(projectRoot).find((item) => item.branch === branch) ?? null;
  if (worktree === null) {
    return {
      ...base,
      code: CHANGE_TREE_CODES.WORKTREE_NOT_FOUND,
      message: '没有登记在分支 ' + branch + ' 上的树',
      recovery: ['查看登记：git worktree list', '前缀不是缺省值时显式给 --branch-prefix（当前 ' + branchPrefix + '）'],
    };
  }
  const treePath = worktree.path;
  const treeState = readStateAt(treePath, probe);
  if (treeState.unreadable) {
    return {
      ...base,
      treePath,
      code: CHANGE_TREE_CODES.STATE_UNREADABLE,
      message: '树内 state 读不出来：' + stateFilePath(treePath),
      recovery: ['先确认该文件内容或从备份恢复，再删树'],
    };
  }
  const activeChange = isNonEmptyString(treeState.state?.activeChange) ? treeState.state.activeChange.trim() : null;
  if (activeChange !== null && activeChange !== changeId) {
    return {
      ...base,
      treePath,
      code: CHANGE_TREE_CODES.STATE_MISMATCH,
      message: '树内 state 的 change 是 ' + activeChange + '，与本次 ' + changeId + ' 不一致',
      recovery: ['核对这棵树属于哪个 change：node <技能副本>/scripts/workflow-state.mjs status'],
    };
  }
  if (activeChange === changeId && treeState.state?.status !== 'completed') {
    return {
      ...base,
      treePath,
      code: CHANGE_TREE_CODES.TREE_CHANGE_RUNNING,
      message: '树里的 change 还没跑完（status=' + String(treeState.state?.status ?? 'unknown') + '）——先完成归档再删树',
      recovery: ['继续在树里跑到 archive 出口；归档通过、档案交回主仓后再 remove --yes'],
    };
  }
  const dirty = callGit(['status', '--porcelain'], { cwd: treePath, allowFail: true });
  const dirtyLines = dirty.ok ? dirty.stdout.split('\n').filter((line) => line !== '') : [];
  if (dirtyLines.length > 0 && !force) {
    return {
      ...base,
      treePath,
      code: CHANGE_TREE_CODES.TREE_DIRTY,
      dirty: dirtyLines,
      message: '树里有未提交改动（' + dirtyLines.length + ' 项）——确认要丢弃再加 --force',
      recovery: ['先提交或交回改动，再删树', '确要丢弃：remove … --yes --force'],
    };
  }
  if (!yes) {
    return {
      ...base,
      treePath,
      dirty: dirtyLines,
      code: CHANGE_TREE_CODES.CONFIRMATION_REQUIRED,
      message: '删除树是不可逆动作：分支与提交保留，树目录与其中未交回的内容会消失',
      recovery: ['确认归档已交回主仓、备份已完成，再加 --yes 执行'],
    };
  }
  const args = ['worktree', 'remove'];
  if (force) args.push('--force');
  args.push(treePath);
  const removed = callGit(args, { cwd: projectRoot, allowFail: true });
  if (!removed.ok) {
    return {
      ...base,
      treePath,
      dirty: dirtyLines,
      code: CHANGE_TREE_CODES.WORKTREE_REMOVE_FAILED,
      message: 'git worktree remove 失败：' + (removed.stderr.split('\n')[0].trim() || 'unknown'),
      recovery: ['按 git 提示处理（锁定 / 未提交 / 路径占用）后重试'],
    };
  }
  const branchKept = listBranches(projectRoot, 'refs/heads').includes(branch);
  return {
    status: 'removed',
    code: null,
    message: '树已删除；分支与提交保留（' + branch + '）',
    recovery: [],
    projectRoot,
    changeId,
    branch,
    branchPrefix,
    treePath,
    branchKept,
    dirty: dirtyLines,
  };
}

// ---------- 命令行：输出与退出码 ----------

const USAGE = [
  '用法:',
  '  node change-tree.mjs create <change-id> [--root <dir>] [--platform <id>]',
  '       [--branch-prefix <prefix>] [--base <branch>] [--resume] [--confirm-seed]',
  '       [--installer <prepare-env.mjs>] [--dry-run] [--json]',
  '  node change-tree.mjs remove <change-id> [--root <dir>] [--branch-prefix <prefix>]',
  '       [--yes] [--force] [--json]',
  '',
  '  --root          项目根（缺省 = 当前工作目录；建树命令在主仓执行）',
  '  --platform      claude-code / codex / dsh（缺省探测项目痕迹，痕迹不唯一即停）',
  '  --branch-prefix 分支前缀（缺省 ' + DEFAULT_BRANCH_PREFIX + '；与 init 的 --branch-prefix 同源）',
  '  --base          起点分支（缺省 = 项目默认分支：origin/HEAD → dev → main）',
  '  --resume        复用既有树与分支（不重建；安装面齐了就不重装）',
  '  --confirm-seed  确认两列种子清单（首扫写入 / 差异合并）',
  '  --installer     安装器路径（缺省找项目 scripts/prepare-env.mjs 或 node_modules）',
  '  --dry-run       只给 create：只输出计划与差异，不做任何写（remove 拒绝该参数）',
  '  --yes           删除树需要显式确认',
  '  --force         树里有本地改动时也删（确认要丢弃）',
  '  --json          机器可读输出',
  '',
  '退出码: 0 = 完成 / 计划；2 = 按设计停下（报文给下一步）；1 = 意外错误',
].join('\n');

function parseArgs(args = []) {
  const options = { positional: [], json: false };
  const valueFlags = {
    '--root': 'root',
    '--platform': 'platform',
    '--branch-prefix': 'branchPrefix',
    '--base': 'base',
    '--installer': 'installer',
  };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--json') { options.json = true; continue; }
    if (arg === '--resume') { options.resume = true; continue; }
    if (arg === '--confirm-seed') { options.confirmSeed = true; continue; }
    if (arg === '--yes') { options.yes = true; continue; }
    if (arg === '--force') { options.force = true; continue; }
    if (arg === '--dry-run') { options.dryRun = true; continue; }
    if (arg === '--help' || arg === '-h') { options.help = true; continue; }
    if (arg.startsWith('--')) {
      const equalsAt = arg.indexOf('=');
      const name = equalsAt < 0 ? arg : arg.slice(0, equalsAt);
      const key = valueFlags[name];
      if (key === undefined) throw new Error('未知参数: ' + name);
      let value;
      if (equalsAt < 0) {
        value = args[index + 1];
        if (value === undefined || value.startsWith('--')) throw new Error(name + ' 缺少取值');
        index += 1;
      } else {
        value = arg.slice(equalsAt + 1);
      }
      options[key] = value;
      continue;
    }
    options.positional.push(arg);
  }
  return options;
}

function printStopped(result) {
  console.log('STOP: ' + result.code + ' — ' + result.message);
  if (result.treePath) console.log('TREE: ' + result.treePath);
  if (result.branch) console.log('BRANCH: ' + result.branch);
  for (const line of result.recovery ?? []) console.log('RECOVERY: ' + line);
}

// 安装器输出里的告警行（判据只有这一处）：不同平台与版本的安装器前缀写法不统一，
// 过滤只认其中一种会让告警在别的写法下静默消失——那正是「树看起来装好了」的常见来源。
export function collectInstallWarnings(output) {
  return String(output ?? '').split('\n').filter((line) => /警告|warn/i.test(line));
}

function printCreated(result) {
  const label = result.status === 'resumed' ? 'RESUME' : result.status === 'planned' ? 'PLAN' : 'CREATE';
  console.log(label + ': ' + result.changeId + '（' + result.status + '）');
  console.log('PLATFORM: ' + result.platform);
  console.log('ROOT: ' + result.projectRoot);
  console.log('TREE: ' + result.treePath);
  console.log('BRANCH: ' + result.branch + '（起点 ' + String(result.base ?? result.baseBranch ?? '-') + ' · 前缀 ' + result.branchPrefix + '）');
  if (result.install) {
    const parts = [result.install.ok ? 'ok' : 'incomplete'];
    if (result.install.source) parts.push('source ' + result.install.source);
    if ((result.install.missing ?? []).length > 0) parts.push('缺 ' + result.install.missing.map((item) => item.id).join('、'));
    console.log('INSTALL: ' + parts.join(' · '));
    // 安装器的告警不吞：模板版本偏离、hook 未注入一类问题不会让安装失败，却正好是树「看起来装好了」
    // 的常见偏差；只回传不打印等于让用户看不见。
    for (const line of collectInstallWarnings(result.install.output)) console.log('INSTALL WARN: ' + line);
  }
  if (result.seed) {
    const list = result.seed.list ?? result.seed.proposal ?? { 'only-in': [], 'in-and-back': [] };
    const copy = result.seed.copy ?? [];
    const copied = copy.filter((item) => item.tree === 'copied').length;
    const kept = copy.filter((item) => item.tree === 'kept-existing').length;
    console.log('SEED: ' + list['in-and-back'].length + ' 带进并带回 / ' + list['only-in'].length + ' 只带进（' + result.seed.file + '）');
    if (copy.length > 0) console.log('SEED COPY: 复制 ' + copied + ' · 已存在跳过 ' + kept + ' · 快照 ' + result.seed.snapshotDir);
    if ((result.seed.added ?? []).length > 0) console.log('SEED DIFF: 新增 ' + result.seed.added.join('、'));
    if ((result.seed.removed ?? []).length > 0) console.log('SEED DIFF: 消失 ' + result.seed.removed.join('、'));
  }
  if (result.init) {
    console.log('INIT: cwd=' + result.init.cwd + '（树内副本 + 树内协议；前缀与建树同源）');
    console.log('  ' + result.init.cdCommand);
    console.log('  ' + result.init.command);
    console.log('PROTOCOL: ' + result.init.protocol);
    console.log('CLAIM: ' + result.init.claimMarker);
  }
  console.log('NEXT: 阶段 1 在树里跑 open…archive（命令 cwd=树）；归档通过后交回主仓，最后 remove --yes 删树（分支保留）');
}

function printRemoved(result) {
  console.log('REMOVED: ' + result.changeId);
  console.log('TREE: ' + result.treePath + '（目录已删）');
  console.log('BRANCH: ' + result.branch + '（保留：' + String(result.branchKept) + '）');
  console.log('NEXT: 分支与提交仍在；按用户确认的交付方式交付（push / PR / 分支合并）');
}

function emit(result, json) {
  if (json) {
    console.log(JSON.stringify(result, null, 2));
  } else if (result.status === 'stopped') {
    printStopped(result);
  } else if (result.status === 'removed') {
    printRemoved(result);
  } else {
    printCreated(result);
  }
  return result.status === 'stopped' ? 2 : 0;
}

export async function main(argv = process.argv) {
  const [, , command, ...rest] = argv;
  if (!command || command === '--help' || command === '-h') {
    console.log(USAGE);
    return 0;
  }
  let options;
  try {
    options = parseArgs(rest);
  } catch (error) {
    console.error('ERROR: ' + error.message);
    console.error(USAGE);
    return 1;
  }
  if (options.help) {
    console.log(USAGE);
    return 0;
  }
  const change = options.positional[0] ?? null;
  if (command === 'create') {
    if (change === null) {
      console.error('ERROR: create 需要 change id');
      return 1;
    }
    const result = await createTree({
      root: options.root,
      change,
      platform: options.platform,
      branchPrefix: options.branchPrefix,
      base: options.base,
      resume: options.resume,
      confirmSeed: options.confirmSeed,
      installer: options.installer,
      dryRun: options.dryRun,
    });
    return emit(result, options.json);
  }
  if (command === 'remove') {
    if (change === null) {
      console.error('ERROR: remove 需要 change id');
      return 1;
    }
    if (options.dryRun === true) {
      console.error('ERROR: remove 不支持 --dry-run（--dry-run 只用于 create 的计划预览）——未删除任何东西');
      return 1;
    }
    const result = await removeTree({
      root: options.root,
      change,
      branchPrefix: options.branchPrefix,
      yes: options.yes,
      force: options.force,
    });
    return emit(result, options.json);
  }
  console.error('ERROR: 未知子命令: ' + command);
  console.log(USAGE);
  return 1;
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedPath !== '' && samePath(invokedPath, SCRIPT_PATH)) {
  main(process.argv)
    .then((code) => { process.exitCode = code; })
    .catch((error) => {
      console.error('ERROR: ' + (error?.message ?? String(error)));
      process.exitCode = 1;
    });
}
