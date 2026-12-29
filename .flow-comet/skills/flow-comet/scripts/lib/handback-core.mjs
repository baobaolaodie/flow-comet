// handback-core.mjs — 收尾交接的共享支撑（备份 / 校验和 / journal / 清单 / 停止报文）
//
// 为什么单独立模块：收尾 CLI（change-handback）与状态命令族 / 收尾提示共用同一批事实——备份命名与
// 列举、校验和复算、journal 读写、清单类别与停止报文。集中在本模块后，lib/* 只经核心取收尾事实，
// 不再 import 带 main() 的 CLI 入口（否则每条引擎命令都会连同入口整张图一起加载）。
// 依赖方向：本模块只依赖既有共享模块（state-schema / time-utils / lifecycle-kernel / tree-core）与
// Node 内置；CLI 保留编排与既有公开导出的 re-export。
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { RUNTIME_STATE_PATH, writeJsonAtomic } from '../state-schema.mjs';
import { nowTimestamp } from '../time-utils.mjs';
import { isChangeIdShape } from './lifecycle-kernel.mjs';
import { DEFAULT_BRANCH_PREFIX, normalizeBranchPrefix } from './tree-core.mjs';
import { copyTreePortable } from './fs-portable.mjs';

// 收尾脚本位置（只用于生成可照抄命令的脚本文本，不导入 CLI 入口）：与 CLI 自身的 SCRIPT_PATH 同源。
const HANDBACK_SCRIPT_PATH = fileURLToPath(new URL('../change-handback.mjs', import.meta.url));
const BACKUP_DIR_RELATIVE = '.specs/backups';
export const ARCHIVE_DIR_RELATIVE = '.specs/archive';
export const HANDBACK_DIRNAME = '.handback';
const JOURNAL_FILE_NAME = 'journal.json';

// 步骤顺序即纪律：备份在任何改写之前；归档复制在改号之后（复制出去的档案也带新号）；
// 合并在最后；清单读的是前面几步的结果。
export const HANDBACK_STEPS = Object.freeze(['preflight', 'backup', 'renumber', 'archive-copy', 'merge', 'checklist']);

// 判定结果码：稳定契约（调用方与报文都按它分派，不解析中文措辞）。
export const HANDBACK_CODES = Object.freeze({
  NOT_A_REPOSITORY: 'not-a-repository',
  CHANGE_ID_INVALID: 'change-id-invalid',
  TREE_MISSING: 'tree-missing',
  TREE_STATE_MISSING: 'tree-state-missing',
  TREE_STATE_UNREADABLE: 'tree-state-unreadable',
  TREE_STATE_MISMATCH: 'tree-state-mismatch',
  CHANGE_NOT_FINISHED: 'change-not-finished',
  ARCHIVE_MISSING: 'archive-missing',
  ARCHIVE_AMBIGUOUS: 'archive-ambiguous',
  ARCHIVE_EXISTS: 'archive-exists',
  SEED_MISSING: 'seed-missing',
  SEED_LIST_PROBLEM: 'seed-list-problem',
  LAYOUT_MISMATCH: 'layout-mismatch',
  MERGE_BASE_MISSING: 'merge-base-missing',
  MERGE_CONFLICT: 'merge-conflict',
  BINARY_CONFLICT: 'binary-conflict',
  LESSONS_NUMBERING: 'lessons-numbering',
  RENUMBER_INVALID: 'renumber-invalid',
  MAIN_CHANGING: 'main-file-churning',
  BACKUP_EXISTS: 'backup-exists',
  CHECKSUM_MISMATCH: 'checksum-mismatch',
  JOURNAL_INCOMPLETE: 'journal-incomplete',
  CONFIRMATION_REQUIRED: 'confirmation-required',
  REMOVE_FAILED: 'remove-failed',
  WRITE_VERIFY_FAILED: 'write-verify-failed',
});

export class HandbackStop extends Error {
  constructor(code, message, recovery = [], detail = {}) {
    super(message);
    this.name = 'HandbackStop';
    this.code = code;
    this.recovery = Array.isArray(recovery) ? recovery : [];
    this.detail = detail;
  }
}

export function stop(code, message, recovery = [], detail = {}) {
  return new HandbackStop(code, message, recovery, detail);
}

// ---------- 基础判据 ----------

export function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

// change id 会进目录名与报告：形态判据与内核同一处（isChangeIdShape）。
export function assertChangeId(value) {
  if (!isChangeIdShape(value)) {
    throw stop(HANDBACK_CODES.CHANGE_ID_INVALID, 'change id 缺失或形态非法（字母数字开头，只含字母数字与 . _ -）：' + String(value), [
      '用法：node change-handback.mjs run <change-id> --root <主仓根>',
    ]);
  }
  return value.trim();
}

export function quotePath(value) {
  return /\s/.test(String(value)) ? '"' + String(value) + '"' : String(value);
}

export function rerunCommand(args) {
  const parts = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = String(args[index]);
    parts.push(arg);
    if ((arg === '--root' || arg === '--tree') && index + 1 < args.length) {
      parts.push(quotePath(args[index + 1]));
      index += 1;
    }
  }
  return 'node ' + quotePath(HANDBACK_SCRIPT_PATH) + ' ' + parts.join(' ');
}

export function pathExists(value) {
  try { fs.lstatSync(value); return true; } catch { return false; }
}

export function isDirectoryPath(value) {
  try { return fs.statSync(value).isDirectory(); } catch { return false; }
}

export function isFile(value) {
  try { return fs.statSync(value).isFile(); } catch { return false; }
}

export function toPosix(value) {
  return String(value).split(path.sep).join('/');
}

export function sha256Text(text) {
  return createHash('sha256').update(String(text), 'utf8').digest('hex');
}

export function sha256File(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

export function readTextIfExists(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
}

export function readBytesIfExists(file) {
  try { return fs.readFileSync(file); } catch { return null; }
}

export function countBytesInTree(dir) {
  let bytes = 0;
  let files = 0;
  const walk = (current) => {
    let entries;
    try { entries = fs.readdirSync(current, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) { files += 1; bytes += fs.statSync(full).size; }
      else if (entry.isSymbolicLink()) { files += 1; }
    }
  };
  walk(dir);
  return { files, bytes };
}

// ---------- 备份命名与列举（文件名安全：不含冒号，Windows 可直接落盘） ----------

function pad2(value) {
  return String(value).padStart(2, '0');
}

export function formatBackupStamp(date = new Date()) {
  const value = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(value.getTime())) throw new Error('备份时间戳：非法时间值');
  return String(value.getFullYear()) + pad2(value.getMonth() + 1) + pad2(value.getDate())
    + '-' + pad2(value.getHours()) + pad2(value.getMinutes()) + pad2(value.getSeconds());
}

export function backupDirName(changeId, date = new Date()) {
  return formatBackupStamp(date) + '-' + assertChangeId(changeId) + '-handback';
}

const BACKUP_NAME_SHAPE = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-(.+)-handback$/;

export function parseBackupDirName(name) {
  const match = BACKUP_NAME_SHAPE.exec(String(name ?? '').trim());
  if (!match) return null;
  const [, year, month, day, hour, minute, second, changeId] = match;
  return {
    name: String(name).trim(),
    changeId,
    stamp: year + month + day + '-' + hour + minute + second,
    day: year + '-' + month + '-' + day,
    clock: hour + ':' + minute + ':' + second,
  };
}

// 备份列举：只认本脚本写的命名，别的目录不算（不猜、也不把用户的目录当候选）。
export async function listBackups(projectRoot) {
  const root = path.resolve(String(projectRoot ?? process.cwd()));
  const dir = path.join(root, ...BACKUP_DIR_RELATIVE.split('/'));
  if (!isDirectoryPath(dir)) return [];
  const items = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const parsed = parseBackupDirName(entry.name);
    if (parsed === null) continue;
    const full = path.join(dir, entry.name);
    const usage = countBytesInTree(full);
    items.push({ ...parsed, dir: full, files: usage.files, bytes: usage.bytes });
  }
  items.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
  return items;
}

// 备份用量摘要（阈值与提示的落点在提示面，本函数只报事实）。
export function describeBackupUsage(items = []) {
  const list = Array.isArray(items) ? items : [];
  return {
    count: list.length,
    bytes: list.reduce((total, item) => total + Number(item.bytes ?? 0), 0),
    oldest: list.length > 0 ? list[0].name : null,
  };
}

export function backupDirFor(mainRoot, changeId, date = new Date()) {
  return path.join(path.resolve(String(mainRoot)), ...BACKUP_DIR_RELATIVE.split('/'), backupDirName(changeId, date));
}

// 备份 CLI 的 <backup-name-or-dir> 解析（ADR-031）：path.resolve(root, arg) 已是目录 → 显式目录；
// 否则按备份名解析为 <root>/.specs/backups/<name>；两处都不是目录即拒绝（调用方按校验失败 exit 2）。
export function resolveBackupDirectory(projectRoot, nameOrDir) {
  const root = path.resolve(String(projectRoot ?? process.cwd()));
  const explicit = path.resolve(root, String(nameOrDir));
  if (isDirectoryPath(explicit)) return { ok: true, dir: explicit, backup: explicit, problems: [] };
  const named = path.join(root, ...BACKUP_DIR_RELATIVE.split('/'), String(nameOrDir));
  if (isDirectoryPath(named)) return { ok: true, dir: named, backup: named, problems: [] };
  return {
    ok: false,
    dir: null,
    backup: named,
    problems: ['备份目录不存在：' + explicit + '；按备份名的落点也不是目录：' + named],
  };
}

// ---------- journal（进度锚：失败可重跑，重跑不重复做已完成的步骤） ----------

export function journalPath(treeRoot, changeId) {
  return path.join(path.resolve(String(treeRoot)), '.specs', assertChangeId(changeId), HANDBACK_DIRNAME, JOURNAL_FILE_NAME);
}

export function createJournal(input = {}) {
  const change = assertChangeId(input.change ?? input.changeId);
  const at = nowTimestamp();
  return {
    change,
    mainRoot: path.resolve(String(input.mainRoot ?? '')),
    treeRoot: path.resolve(String(input.treeRoot ?? '')),
    startedAt: at,
    updatedAt: at,
    steps: [],
    lastCompleted: null,
    mapping: [],
  };
}

// 读 journal：树的落点优先（交接还没删树时它是权威），其次主仓（备份里也有一份）；
// 形态读不出来按问题返回，调用方按动手前的状态处理，不猜。
export async function readJournal(options = {}) {
  const change = assertChangeId(options.change ?? options.changeId);
  const roots = [options.treeRoot, options.mainRoot, options.root]
    .filter((value) => isNonEmptyString(value))
    .map((value) => path.resolve(value));
  for (const root of roots) {
    const file = journalPath(root, change);
    const text = readTextIfExists(file);
    if (text === null) continue;
    try {
      const parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed) || !Array.isArray(parsed.steps)) {
        return { journal: null, file, problems: ['journal 形态非法（要带 steps 数组的对象）：' + file] };
      }
      return { journal: parsed, file, problems: [] };
    } catch {
      return { journal: null, file, problems: ['journal 不是合法 JSON：' + file] };
    }
  }
  return { journal: null, file: roots.length > 0 ? journalPath(roots[0], change) : null, problems: [] };
}

export async function writeJournal(options = {}) {
  const root = path.resolve(String(options.root ?? options.treeRoot ?? ''));
  const journal = options.journal;
  const file = journalPath(root, journal.change);
  const next = { ...journal, updatedAt: nowTimestamp() };
  await writeJsonAtomic(file, next);
  return { file, journal: next };
}

export function stepRecord(journal, id, status, detail = {}) {
  const at = nowTimestamp();
  const steps = journal.steps.filter((step) => step.id !== id);
  steps.push({ id, status, at, detail });
  const order = HANDBACK_STEPS;
  steps.sort((left, right) => order.indexOf(left.id) - order.indexOf(right.id));
  const completed = steps.filter((step) => step.status === 'completed').map((step) => step.id);
  const lastCompleted = HANDBACK_STEPS.filter((stepId) => completed.includes(stepId)).slice(-1)[0] ?? null;
  return { ...journal, steps, lastCompleted };
}

export function completedStep(journal, id) {
  if (journal === null) return null;
  return journal.steps.find((step) => step.id === id && step.status === 'completed') ?? null;
}

// ---------- 主仓 state 读取（命令提示里的分支前缀事实） ----------

export function stateFilePath(projectRoot) {
  return path.join(path.resolve(String(projectRoot)), ...RUNTIME_STATE_PATH.split('/'));
}

export function readStateAt(projectRoot) {
  const text = readTextIfExists(stateFilePath(projectRoot));
  if (text === null) return { state: null, unreadable: false };
  try {
    const parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return { state: null, unreadable: true };
    return { state: parsed, unreadable: false };
  } catch {
    return { state: null, unreadable: true };
  }
}

export async function readBranchPrefix(mainRoot) {
  const state = readStateAt(mainRoot);
  if (state.state !== null && isNonEmptyString(state.state.branchPrefix)) return state.state.branchPrefix.trim();
  return null;
}

// ---------- 后续命令（重跑 / 删树）的参数与渲染 ----------

// 后续命令是否必须显式带 --branch-prefix：主仓 state 里配的前缀是重跑时的缺省来源；本次生效前缀
// 与它不同时（例如 state 用 feat/、本次显式选了 change/）必须把生效前缀写进命令，否则命令会按 state
// 的 feat/ 去找另一棵树。自定义前缀照旧始终写出；state 缺失或与缺省一致时省略。
function storedBranchPrefix(mainRoot) {
  if (!isNonEmptyString(mainRoot)) return null;
  const read = readStateAt(mainRoot);
  if (read.state !== null && isNonEmptyString(read.state.branchPrefix)) return read.state.branchPrefix.trim();
  return null;
}

export function branchPrefixFlagArgs(mainRoot, branchPrefix) {
  if (!isNonEmptyString(branchPrefix)) return [];
  let effective;
  try { effective = normalizeBranchPrefix(branchPrefix); } catch { return []; }
  if (effective !== DEFAULT_BRANCH_PREFIX) return ['--branch-prefix', effective];
  const stored = storedBranchPrefix(mainRoot);
  if (stored === null) return [];
  let implied;
  try { implied = normalizeBranchPrefix(stored); } catch { implied = null; }
  return implied === effective ? [] : ['--branch-prefix', effective];
}

export function runRetryArgs(changeId, mainRoot, options = {}) {
  const args = ['run', changeId, '--root', mainRoot];
  if (isNonEmptyString(options.tree)) args.push('--tree', options.tree);
  args.push(...branchPrefixFlagArgs(mainRoot, options.branchPrefix));
  return args;
}

export function removeTreeCommandArgs(changeId, mainRoot, options = {}) {
  const args = ['remove-tree', changeId, '--root', mainRoot];
  args.push(...branchPrefixFlagArgs(mainRoot, options.branchPrefix));
  args.push('--yes');
  return args;
}

// ---------- 校验和复算与校验 ----------

export function collectChecksums(dir) {
  const rows = [];
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) { walk(full); continue; }
      if (!entry.isFile()) continue;
      const rel = toPosix(path.relative(dir, full));
      if (rel === 'CHECKSUMS.txt') continue;
      rows.push({ rel, sha256: sha256File(full), bytes: fs.statSync(full).size });
    }
  };
  walk(dir);
  rows.sort((left, right) => (left.rel < right.rel ? -1 : left.rel > right.rel ? 1 : 0));
  return rows;
}

// 备份目录内普通文件的相对路径清单（POSIX 形态，排序）：严格复算的「清单外普通文件」判据与
// restore 的 files 回报共用这一份遍历，不再各写一份 walk。
export function listBackupFiles(dir) {
  const root = path.resolve(String(dir ?? ''));
  const files = [];
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) { walk(full); continue; }
      if (entry.isFile()) files.push(toPosix(path.relative(root, full)));
    }
  };
  walk(root);
  files.sort();
  return files;
}

const CHECKSUMS_FILE_NAME = 'CHECKSUMS.txt';
const CHECKSUM_LINE = /^([0-9a-f]{64})  (.+)$/;

// 校验和清单里的相对路径必须是备份目录内的 POSIX 相对路径：拒绝绝对路径 / 盘符 / 反斜杠 /
// 空段 / . / ..（在拼接目标前先判定，绝不用越界路径去 stat/读文件）。
function checksumRelativePathProblems(relative) {
  const reasons = [];
  if (relative.includes('\0')) reasons.push('含 NUL');
  if (relative.startsWith('/')) reasons.push('绝对路径');
  if (/^[A-Za-z]:/.test(relative)) reasons.push('含盘符');
  if (relative.includes('\\')) reasons.push('含反斜杠');
  if (relative.split('/').some((segment) => segment === '' || segment === '.' || segment === '..')) reasons.push('含空段/./..');
  return reasons;
}

// 严格复算（只读）：CHECKSUMS 存在且非空、每行 64hex + 两空格 + POSIX 相对路径、无重复、路径不越界、
// 列出路径是普通文件、sha256 一致、备份目录内除 CHECKSUMS.txt 外不得有清单外普通文件。
// 任一失败都收集进 problems 并判 ok=false（out-of-bounds / 重复 / 形态非法的行不会用于读文件）。
export function verifyBackup(dir) {
  const root = path.resolve(String(dir ?? ''));
  let rootStat;
  try { rootStat = fs.lstatSync(root); } catch { return { ok: false, problems: ['备份目录不存在：' + root], rows: [] }; }
  if (!rootStat.isDirectory()) return { ok: false, problems: ['备份目录不是目录：' + root], rows: [] };
  const file = path.join(root, CHECKSUMS_FILE_NAME);
  let manifestStat;
  try { manifestStat = fs.lstatSync(file); } catch { return { ok: false, problems: ['缺少校验和文件：' + file], rows: [] }; }
  if (!manifestStat.isFile()) return { ok: false, problems: ['校验和文件不是普通文件：' + file], rows: [] };
  const text = fs.readFileSync(file, 'utf8');
  if (text.trim() === '') return { ok: false, problems: ['校验和清单为空：' + file], rows: [] };
  const rows = [];
  const problems = [];
  const seen = new Set();
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === '') continue;
    const match = CHECKSUM_LINE.exec(line);
    if (!match) { problems.push('校验和行形态非法：' + line); continue; }
    const relative = match[2];
    const pathProblems = checksumRelativePathProblems(relative);
    if (pathProblems.length > 0) { problems.push('相对路径越界（' + pathProblems.join('；') + '）：' + relative); continue; }
    if (seen.has(relative)) { problems.push('校验和清单重复条目：' + relative); continue; }
    seen.add(relative);
    const target = path.join(root, ...relative.split('/'));
    let entry;
    try { entry = fs.lstatSync(target); } catch (error) {
      if (error !== null && error !== undefined && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
        problems.push('备份文件缺失：' + relative);
        continue;
      }
      throw error;
    }
    if (!entry.isFile()) { problems.push('备份文件不是普通文件：' + relative); continue; }
    const bytes = fs.readFileSync(target);
    const actual = createHash('sha256').update(bytes).digest('hex');
    if (actual !== match[1]) problems.push('校验和不符：' + relative);
    rows.push({ rel: relative, sha256: match[1] });
  }
  for (const rel of listBackupFiles(root)) {
    if (rel === CHECKSUMS_FILE_NAME) continue;
    if (!seen.has(rel)) problems.push('清单外普通文件：' + rel);
  }
  return { ok: problems.length === 0, problems, rows };
}

// restore 的复制原语：完整快照布局逐目录/逐文件复制（生产与测试共用的便携实现，不经 fs.cpSync）。
export function copyBackupSnapshot(sourceDir, targetDir) {
  copyTreePortable(sourceDir, targetDir);
}

// ---------- 收尾清单与停止报文 ----------

export function buildChecklist(result = {}) {
  const copiedBack = [];
  if (result.archive !== null && result.archive !== undefined) {
    for (const file of Array.isArray(result.archive.files) ? result.archive.files : []) {
      copiedBack.push({ rel: ARCHIVE_DIR_RELATIVE + '/' + result.archive.name + '/' + file.rel, sha256: file.sha256, bytes: file.bytes });
    }
  }
  for (const row of result.merge !== null && result.merge !== undefined && Array.isArray(result.merge.files) ? result.merge.files : []) {
    if (row.action === 'created' || row.action === 'updated') copiedBack.push({ rel: row.rel, sha256: row.sha256 ?? null, bytes: null, source: 'merge' });
  }
  const removeCommand = rerunCommand(removeTreeCommandArgs(String(result.changeId ?? ''), String(result.mainRoot ?? ''), {
    branchPrefix: isNonEmptyString(result.branchPrefix) ? result.branchPrefix : null,
  }));
  return {
    copiedBack,
    backup: result.backup === null || result.backup === undefined ? null : {
      dir: result.backup.dir,
      checksumsFile: result.backup.checksumsFile ?? path.join(result.backup.dir, 'CHECKSUMS.txt'),
      checksumsSha: result.backup.checksumsSha ?? null,
      fileCount: result.backup.fileCount ?? null,
      bytes: result.backup.bytes ?? null,
      verified: result.backup.verified === true,
    },
    gitStatus: result.gitStatus ?? { tree: [], main: [] },
    mapping: result.renumber !== null && result.renumber !== undefined && Array.isArray(result.renumber.mapping) ? result.renumber.mapping : [],
    conflicts: Array.isArray(result.conflicts) ? result.conflicts : [],
    archivedKi: result.archiveKi ?? null,
    delivery: result.delivery ?? null,
    lessons: result.lessons ?? null,
    removeTree: { command: removeCommand, requiresConfirmation: true, branchKept: true },
  };
}

// 收尾清单的类别行（唯一顺序源）：key 是 buildChecklist 的字段名，label 是引擎 CLOSE-OUT
// 提示语里那一段，render 产出该行的清单文本。清单渲染与提示语类别都按这张表的行序走——
// 行序只声明一次，重排清单时提示语顺序随之变化，两处不再各自维护一份类别顺序。
const CHECKLIST_CATEGORY_ROWS = [
  {
    key: 'copiedBack',
    label: '搬回',
    render: (checklist) => {
      const copiedBack = Array.isArray(checklist.copiedBack) ? checklist.copiedBack : [];
      return ['  COPY: ' + (copiedBack.length === 0 ? '无' : copiedBack.length + ' 个文件：' + previewList(copiedBack.map((row) => row.rel)))];
    },
  },
  {
    key: 'backup',
    label: '备份与校验和',
    render: (checklist) => {
      if (checklist.backup === null) return ['  BACKUP: 无'];
      return [
        '  BACKUP: ' + checklist.backup.dir,
        '  BACKUP SHA256: ' + String(checklist.backup.checksumsSha) + '（' + String(checklist.backup.fileCount) + ' 个文件校验和，已复算）',
        '  BACKUP KEEP: 不自动删除；确认不再需要后由用户自己删（或按数量 / 体积阈值提示清理）',
      ];
    },
  },
  {
    key: 'gitStatus',
    label: 'git status',
    render: (checklist) => {
      const gitTree = checklist.gitStatus.tree ?? [];
      return ['  GIT STATUS(tree): ' + (gitTree.length === 0 ? 'clean' : previewList(gitTree, 12))];
    },
  },
  {
    key: 'mapping',
    label: '编号映射',
    render: (checklist) => {
      const mapping = Array.isArray(checklist.mapping) ? checklist.mapping : [];
      return ['  MAPPING: ' + (mapping.length === 0 ? '无（树里没有新增条目）' : mapping.map((row) => row.old + ' -> ' + row.new).join('、'))];
    },
  },
  {
    key: 'conflicts',
    label: '冲突处置',
    render: (checklist) => {
      const conflicts = Array.isArray(checklist.conflicts) ? checklist.conflicts : [];
      return ['  CONFLICTS: ' + (conflicts.length === 0 ? '无' : previewList(conflicts.map((row) => row.rel)))];
    },
  },
  {
    key: 'archivedKi',
    label: '归档遗留清单未改',
    render: (checklist) => {
      const ki = checklist.archivedKi;
      return ['  ARCHIVE KI: ' + (ki === null || ki.after === null
        ? '归档目录里没有遗留清单'
        : (ki.unchanged ? '未改（sha256 ' + String(ki.after) + '）' : '已变（不应发生）：' + String(ki.before) + ' -> ' + String(ki.after)))];
    },
  },
];

// 提示语消费的类别标签：键必须仍是清单的字段（改名即抛错，不静默少一段、也不多说一段）。
// 顺序直接取行表，与 renderChecklistLines 的行序同源。
export function checklistCategoryLabels() {
  const known = new Set(Object.keys(buildChecklist()));
  const stale = CHECKLIST_CATEGORY_ROWS.map((row) => row.key).filter((key) => !known.has(key));
  if (stale.length > 0) throw new Error('收尾清单已没有这些类别：' + stale.join('、'));
  return CHECKLIST_CATEGORY_ROWS.map((row) => row.label);
}

function previewList(items, limit = 8) {
  const list = (items ?? []).slice(0, limit);
  const suffix = (items ?? []).length > limit ? ' …（共 ' + items.length + ' 项）' : '';
  return list.join('、') + suffix;
}

export function renderChecklistLines(checklist = {}) {
  const lines = ['CHECKLIST:'];
  for (const row of CHECKLIST_CATEGORY_ROWS) lines.push(...row.render(checklist));
  return lines;
}

export function formatStopLines(result = {}) {
  const lines = ['STOP: ' + String(result.code) + ' — ' + String(result.message)];
  if (isNonEmptyString(result.lastCompleted)) lines.push('LAST-COMPLETED: ' + result.lastCompleted);
  for (const line of Array.isArray(result.recovery) ? result.recovery : []) lines.push('RECOVERY: ' + line);
  if (isNonEmptyString(result.nextCommand)) lines.push('NEXT: ' + result.nextCommand);
  return lines;
}
