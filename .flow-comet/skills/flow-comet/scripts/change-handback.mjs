// change-handback.mjs: 树到主仓的收尾交接（归档复制 / 三方增量合并 / 编号续编 / 备份 / 清单 / 删树）
//
// 为什么要有这个脚本：树里的 change 跑完归档后，档案与项目级记录都在树的检出里；主仓在树创建后
// 可能已被另一个会话改过。手工搬回会踩三类坑：整文件覆盖丢掉主仓的更新；档案原样复制时把种子快照
// 一起带进主仓归档；编号续编靠手改，引用与映射对不上。本脚本把机械部分收成一份实现。
//
// 边界（每条都是判据，不是省略）：
//   · 只做机械动作：复制、比较、改写编号、写映射、算校验和、按 journal 重跑、调用删树。
//     冲突怎么合、映射是否接受、删树前确认，都是人与 agent 的裁决，不在脚本里猜。
//   · 不整文件覆盖：每个文件按「种子 / 主仓 / 树」三方增量合并，只有同一行 / 同一条 / 同一个 key
//     被两边改过才停；主仓被改过本身不停。
//   · 不改归档的遗留清单：改号与改写引用都跳过它；它的校验和前后一致写进清单。
//   · 失败即停：不继续、不删树、不删备份；journal 记下已完成的步骤，重跑从断点继续。
//   · 保留行尾：合并结果按主仓文件的既有行尾写回（CRLF 文件仍是 CRLF）。
//   · 落点全在项目内：备份写主仓 .specs/backups/，journal 写树的 .specs/<id>/.handback/。
//
// 命令（--root 缺省 = 当前工作目录）：
//   node change-handback.mjs run <change-id> [--root <dir>] [--tree <dir>] [--branch-prefix <prefix>]
//        [--delete-tree] [--json]
//   node change-handback.mjs remove-tree <change-id> [--root <dir>] [--branch-prefix <prefix>] [--yes] [--json]
//
// 退出码：0 = 完成；2 = 按设计停下（需要处理 / 确认，报文给下一步）；1 = 意外错误。
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { runGitCapture } from './lib/git-capture.mjs';
import { resolveArchiveMergeBase } from './lib/guard-gates.mjs';
import { SHARED_FILE_FACE, isChangeIdShape, readSeedList } from './lib/change-claim.mjs';
import {
  isExcludedSeedPath,
  normalizeBranchPrefix,
  parseWorktreeList,
  removeTree,
  treeBranchName,
} from './change-tree.mjs';
import { RUNTIME_STATE_PATH, writeFileAtomic, writeJsonAtomic } from './state-schema.mjs';
import { nowTimestamp } from './time-utils.mjs';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const DEFAULT_ATTEMPTS = 3;
const BACKUP_DIR_RELATIVE = '.specs/backups';
const ARCHIVE_DIR_RELATIVE = '.specs/archive';
const HANDBACK_DIRNAME = '.handback';
const JOURNAL_FILE_NAME = 'journal.json';
const SEED_DIRNAME = '.seed';
const KNOWN_ISSUES_NAME = 'KNOWN-ISSUES.md';

// 合并单元的种类：按文件性质决定「同一行 / 同一条 / 同一个 key」里的「条」是什么。
const UNIT_KINDS = Object.freeze(['lines', 'context', 'lessons', 'changelog', 'sections']);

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

class HandbackStop extends Error {
  constructor(code, message, recovery = [], detail = {}) {
    super(message);
    this.name = 'HandbackStop';
    this.code = code;
    this.recovery = Array.isArray(recovery) ? recovery : [];
    this.detail = detail;
  }
}

function stop(code, message, recovery = [], detail = {}) {
  return new HandbackStop(code, message, recovery, detail);
}

// ---------- 基础判据 ----------

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

// change id 会进目录名与报告：形态判据与 claim 模块同一处（isChangeIdShape）。
function assertChangeId(value) {
  if (!isChangeIdShape(value)) {
    throw stop(HANDBACK_CODES.CHANGE_ID_INVALID, 'change id 缺失或形态非法（字母数字开头，只含字母数字与 . _ -）：' + String(value), [
      '用法：node change-handback.mjs run <change-id> --root <主仓根>',
    ]);
  }
  return value.trim();
}

function quotePath(value) {
  return /\s/.test(String(value)) ? '"' + String(value) + '"' : String(value);
}

function rerunCommand(args) {
  const parts = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = String(args[index]);
    parts.push(arg);
    if ((arg === '--root' || arg === '--tree') && index + 1 < args.length) {
      parts.push(quotePath(args[index + 1]));
      index += 1;
    }
  }
  return 'node ' + quotePath(SCRIPT_PATH) + ' ' + parts.join(' ');
}

function pathExists(value) {
  try { fs.lstatSync(value); return true; } catch { return false; }
}

function isDirectoryPath(value) {
  try { return fs.statSync(value).isDirectory(); } catch { return false; }
}

function isFile(value) {
  try { return fs.statSync(value).isFile(); } catch { return false; }
}

function toPosix(value) {
  return String(value).split(path.sep).join('/');
}

// 同一处：Windows / macOS 大小写不敏感，同一个目录可能有短名与长名两种写法。
function samePath(left, right) {
  if (!isNonEmptyString(left) || !isNonEmptyString(right)) return false;
  const canonical = (value) => {
    let resolved;
    try { resolved = fs.realpathSync.native(path.resolve(value)); } catch { resolved = path.resolve(value); }
    return process.platform === 'win32' || process.platform === 'darwin' ? resolved.toLowerCase() : resolved;
  };
  return canonical(left) === canonical(right);
}

export function sha256Text(text) {
  return createHash('sha256').update(String(text), 'utf8').digest('hex');
}

function sha256File(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function readTextIfExists(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
}

// 改号只处理可辨认为 UTF-8 文本的文件：二进制 / 含 NUL / 非法 UTF-8 一律跳过，避免解码再写回损坏字节。
function decodeSupportedTextFile(file) {
  let bytes;
  try { bytes = fs.readFileSync(file); } catch { return null; }
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function readBytesIfExists(file) {
  try { return fs.readFileSync(file); } catch { return null; }
}

function countBytesInTree(dir) {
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

// ---------- git 读写（命令与错误形态都在这里归一） ----------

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
      stdout: String(error && error.stdout ? error.stdout : ''),
      stderr: String(error && error.stderr ? error.stderr : (error && error.message ? error.message : error)),
    };
    if (allowFail) return result;
    throw new Error('git ' + args.join(' ') + ' 失败：' + result.stderr.split('\n')[0].trim());
  }
}

function gitText(args, cwd) {
  return callGit(args, { cwd, allowFail: true }).stdout;
}

function isRepositoryRoot(projectRoot) {
  const result = callGit(['rev-parse', '--show-toplevel'], { cwd: projectRoot, allowFail: true });
  if (!result.ok) return false;
  return samePath(result.stdout.trim(), projectRoot);
}

// 种子快照缺某一面时的三方基点：主仓 HEAD 与树 HEAD 的分叉提交（树是从主仓分叉出来的检出，
// 这个提交就是树开始时主仓的那一份，与种子快照同义）。树不是仓库、或两侧没有共同祖先时给 null。
function mergeBaseCommit({ mainRoot, treeRoot, mainHead, treeHead }) {
  if (mainHead === '' || treeHead === '' || !isRepositoryRoot(treeRoot)) return null;
  const result = callGit(['merge-base', mainHead, treeHead], { cwd: mainRoot, allowFail: true });
  if (!result.ok) return null;
  const commit = result.stdout.trim();
  return commit === '' ? null : commit;
}

// 分叉提交里的一个文件：显式区分「在 / 不在 / 查询失败」——缺失与 git 失败不能混成同一个 null
// （单侧缺席的分支依赖这个区别决定是删除生效还是停手）。不在该提交里必须由一条对缺失路径也
// 正常退出的查询确认（ls-tree），cat-file 失败按 error 返回。
export function inspectGitMergeBaseEntry(options = {}) {
  const repoRoot = path.resolve(String(options.repoRoot ?? ''));
  const commit = String(options.commit ?? '').trim();
  const rel = String(options.rel ?? '').trim().replaceAll('\\', '/');
  if (rel === '') return { status: 'error', message: '路径为空' };
  if (commit === '') return { status: 'error', message: '缺少 git 合并基点提交' };
  let listing;
  try {
    listing = runGitCapture(['ls-tree', '-z', '--name-only', commit, '--', rel], {
      cwd: repoRoot,
      encoding: 'utf8',
      timeout: 120000,
    });
  } catch (error) {
    return { status: 'error', message: error && error.message ? String(error.message) : String(error) };
  }
  const names = String(listing).split('\u0000').filter((name) => name !== '');
  if (!names.includes(rel)) return { status: 'absent' };
  try {
    const bytes = runGitCapture(['cat-file', '--filters', commit + ':' + rel], {
      cwd: repoRoot,
      encoding: 'buffer',
      timeout: 120000,
      maxBuffer: 64 * 1024 * 1024,
    });
    return { status: 'present', bytes };
  } catch {
    return { status: 'error', message: '读取分叉提交文件失败：' + rel };
  }
}

// 按「检出形态」读分叉提交里的一个文件（字节），仅供需要字节的调用方；查询失败与缺失都返回 null。
export function readGitMergeBaseBytes(options = {}) {
  const entry = inspectGitMergeBaseEntry(options);
  return entry.status === 'present' ? entry.bytes : null;
}

function listWorktrees(projectRoot) {
  return parseWorktreeList(gitText(['worktree', 'list', '--porcelain'], projectRoot));
}

function listBranches(projectRoot, pattern) {
  const output = gitText(['for-each-ref', '--format=%(refname:short)', pattern], projectRoot);
  return output.split('\n').map((line) => line.trim()).filter((line) => line !== '');
}

function stateFilePath(projectRoot) {
  return path.join(path.resolve(String(projectRoot)), ...RUNTIME_STATE_PATH.split('/'));
}

function readStateAt(projectRoot) {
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

async function readBranchPrefix(mainRoot) {
  const state = readStateAt(mainRoot);
  if (state.state !== null && isNonEmptyString(state.state.branchPrefix)) return state.state.branchPrefix.trim();
  return null;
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

function stepRecord(journal, id, status, detail = {}) {
  const at = nowTimestamp();
  const steps = journal.steps.filter((step) => step.id !== id);
  steps.push({ id, status, at, detail });
  const order = HANDBACK_STEPS;
  steps.sort((left, right) => order.indexOf(left.id) - order.indexOf(right.id));
  const completed = steps.filter((step) => step.status === 'completed').map((step) => step.id);
  const lastCompleted = HANDBACK_STEPS.filter((stepId) => completed.includes(stepId)).slice(-1)[0] ?? null;
  return { ...journal, steps, lastCompleted };
}

function completedStep(journal, id) {
  if (journal === null) return null;
  return journal.steps.find((step) => step.id === id && step.status === 'completed') ?? null;
}

// ---------- 文本单元：按文件性质切「条」，再按条三方合并 ----------
// 粒度是判据的一部分：CONTEXT 按「术语行 / 决策条目」、LESSONS 按「### L-NNN 条目」、CHANGELOG 按行、
// docs 按段、其余文本按行。粒度粗了会把两处无关改动误判成同一处（误停），细了会把两条独立改动
// 当成同一行（合错）。文件行尾与 BOM 在切分时记下，合并结果按主仓的形态写回。

function decodeText(raw) {
  const value = String(raw ?? '');
  const bom = value.charCodeAt(0) === 0xfeff;
  const body = bom ? value.slice(1) : value;
  const crlf = (body.match(/\r\n/g) ?? []).length;
  const lfAll = (body.match(/\n/g) ?? []).length;
  const eol = crlf > 0 && crlf * 2 >= lfAll ? '\r\n' : '\n';
  const finalNewline = /(?:\r\n|\n)$/.test(body);
  const trimmed = finalNewline ? body.replace(/\r\n$|\n$/, '') : body;
  const lines = trimmed === '' && !finalNewline ? [] : trimmed.split(/\r\n|\n/);
  return { bom, eol, finalNewline, lines };
}

function normalizeHeading(line) {
  return String(line).trim().replace(/^#+\s*/, '').replace(/#+\s*$/, '').replace(/\s+/g, ' ').trim();
}

function isTableRow(trimmed) {
  return trimmed.length > 1 && trimmed.startsWith('|') && trimmed.endsWith('|');
}

function isTableSeparator(trimmed) {
  return /^\|[\s:|-]+\|$/.test(trimmed) && trimmed.includes('-');
}

function tableCells(trimmed) {
  return trimmed.slice(1, -1).split('|').map((cell) => cell.trim());
}

function bulletLabel(line) {
  const trimmed = line.trim();
  const bold = /\*\*(.+?)\*\*/.exec(trimmed);
  if (bold) return bold[1].trim();
  const bracket = /^[-*]\s+\[([^\]]+)\]/.exec(trimmed);
  if (bracket) return bracket[1].trim();
  const body = trimmed.replace(/^[-*]\s+/, '');
  const cut = body.search(/[:：]/);
  const label = cut > 0 ? body.slice(0, cut) : body;
  return label.trim().slice(0, 60);
}

function lessonEntryKey(line) {
  const match = /^###\s+(L-\d{3})\b/.exec(String(line).trim());
  return match ? 'entry:' + match[1] : null;
}

function sectionKey(line) {
  const match = /^##\s+(.+?)\s*#*\s*$/.exec(String(line).trim());
  return match ? 'sec:' + normalizeHeading(match[1]) : null;
}

export function unitKey(kind, text) {
  const line = String(text ?? '');
  const trimmed = line.trim();
  if (kind === 'changelog') {
    if (isTableRow(trimmed) && !isTableSeparator(trimmed)) return 'row:' + tableCells(trimmed).slice(0, 2).join('|');
    if (isTableSeparator(trimmed)) return 'sep:' + trimmed;
    return 'line:' + trimmed;
  }
  if (kind === 'context') {
    if (isTableRow(trimmed) && !isTableSeparator(trimmed)) return 'row:' + String(tableCells(trimmed)[0] ?? '');
    if (/^#{1,6}\s/.test(trimmed)) return 'head:' + normalizeHeading(trimmed);
    if (isTableSeparator(trimmed)) return 'sep:' + trimmed;
    if (/^[-*]\s+/.test(trimmed)) return 'bullet:' + bulletLabel(trimmed);
    return 'line:' + trimmed;
  }
  if (kind === 'lessons') {
    const key = lessonEntryKey(trimmed);
    return key === null ? 'line:' + trimmed : key;
  }
  if (kind === 'sections') {
    const key = sectionKey(trimmed);
    return key === null ? 'line:' + trimmed : key;
  }
  return 'line:' + trimmed;
}

// 块状单元（LESSONS 条目 / docs 段）：标题行开启一个块，块内正文归这个块；文件头自由文本归 preamble。
function splitBlockUnits(lines, headingKeyOf) {
  const blocks = [];
  let current = null;
  for (const line of lines) {
    const key = headingKeyOf(line);
    if (key !== null) {
      if (current !== null) blocks.push(current);
      current = { key, lines: [line] };
      continue;
    }
    if (current === null) current = { key: 'preamble', lines: [] };
    current.lines.push(line);
  }
  if (current !== null) blocks.push(current);
  if (blocks.length > 1 && blocks[0].key === 'preamble' && blocks[0].lines.every((line) => line.trim() === '')) blocks.shift();
  return blocks.map((block) => ({ key: block.key, text: block.lines.join('\n') }));
}

export function splitUnits(text, kind = 'lines') {
  const unitKind = UNIT_KINDS.includes(kind) ? kind : 'lines';
  const decoded = decodeText(text);
  let units;
  if (unitKind === 'lessons') units = splitBlockUnits(decoded.lines, lessonEntryKey);
  else if (unitKind === 'sections') units = splitBlockUnits(decoded.lines, sectionKey);
  else units = decoded.lines.map((line) => ({ key: unitKey(unitKind, line), text: line }));
  return {
    kind: unitKind,
    units,
    eol: decoded.eol,
    bom: decoded.bom,
    finalNewline: decoded.finalNewline,
    source: String(text ?? ''),
  };
}

export function joinUnits(parts = {}) {
  const units = Array.isArray(parts.units) ? parts.units : [];
  const eol = parts.eol === '\r\n' ? '\r\n' : '\n';
  const head = parts.bom === true ? '\uFEFF' : '';
  const body = units.map((unit) => String(unit.text).replace(eol === '\r\n' ? /\r?\n/g : /\r\n/g, eol)).join(eol);
  const tail = parts.finalNewline === true && units.length > 0 ? eol : '';
  return head + body + tail;
}

// ---------- 差异与合并：公共段逐个对齐，改动段交由区域判定 ----------

// 对齐公共单元：先剥公共前缀与后缀，中间用最长公共子序列（规模有上限，超限按「整段改动」处理——
// 宁可停在这里让人看，也不在超大段上猜对齐）。
function matchPairs(baseTexts, sideTexts) {
  const pairs = [];
  let start = 0;
  while (start < baseTexts.length && start < sideTexts.length && baseTexts[start] === sideTexts[start]) {
    pairs.push([start, start]);
    start += 1;
  }
  let endA = baseTexts.length;
  let endB = sideTexts.length;
  const tail = [];
  while (endA > start && endB > start && baseTexts[endA - 1] === sideTexts[endB - 1]) {
    endA -= 1;
    endB -= 1;
    tail.unshift([endA, endB]);
  }
  const n = endA - start;
  const m = endB - start;
  if (n > 0 && m > 0 && n * m <= 6000000) {
    const width = m + 1;
    const dp = new Int32Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i -= 1) {
      for (let j = m - 1; j >= 0; j -= 1) {
        dp[i * width + j] = baseTexts[start + i] === sideTexts[start + j]
          ? dp[(i + 1) * width + j + 1] + 1
          : Math.max(dp[(i + 1) * width + j], dp[i * width + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (baseTexts[start + i] === sideTexts[start + j]) {
        pairs.push([start + i, start + j]);
        i += 1;
        j += 1;
      } else if (dp[(i + 1) * width + j] >= dp[i * width + j + 1]) {
        i += 1;
      } else {
        j += 1;
      }
    }
  }
  return pairs.concat(tail);
}

function diffHunks(baseUnits, sideUnits) {
  const baseTexts = baseUnits.map((unit) => unit.text);
  const sideTexts = sideUnits.map((unit) => unit.text);
  const pairs = matchPairs(baseTexts, sideTexts);
  const hunks = [];
  let bi = 0;
  let si = 0;
  for (const pair of pairs) {
    const i = pair[0];
    const j = pair[1];
    if (i > bi || j > si) hunks.push({ bStart: bi, bEnd: i, units: sideUnits.slice(si, j) });
    bi = i + 1;
    si = j + 1;
  }
  if (baseUnits.length > bi || sideUnits.length > si) hunks.push({ bStart: bi, bEnd: baseUnits.length, units: sideUnits.slice(si) });
  return hunks;
}

function unitsEqual(left, right) {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index].text !== right[index].text) return false;
  }
  return true;
}

function keyedText(units) {
  const map = new Map();
  for (const unit of units) if (!map.has(unit.key)) map.set(unit.key, unit.text);
  return map;
}

function changedKeys(baseSlice, replacement) {
  const baseMap = keyedText(baseSlice);
  const replMap = keyedText(replacement);
  const keys = [];
  for (const entry of replMap) {
    if (!baseMap.has(entry[0]) || baseMap.get(entry[0]) !== entry[1]) keys.push(entry[0]);
  }
  for (const key of baseMap.keys()) if (!replMap.has(key)) keys.push(key);
  return unique(keys);
}

function unique(values) {
  const seen = new Set();
  const out = [];
  for (const value of values) {
    if (seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

function renderUnits(units) {
  const text = units.map((unit) => unit.text).join('\n').trim();
  return text.length > 200 ? text.slice(0, 200) + ' ...' : text;
}

function materialize(hunks, region, baseUnits) {
  const out = [];
  let cursor = region.start;
  const ordered = hunks.slice().sort((left, right) => left.bStart - right.bStart);
  for (const hunk of ordered) {
    for (; cursor < hunk.bStart; cursor += 1) out.push(baseUnits[cursor]);
    out.push(...hunk.units);
    cursor = Math.max(cursor, hunk.bEnd);
  }
  for (; cursor < region.end; cursor += 1) out.push(baseUnits[cursor]);
  return out;
}

// 区域判定：只有同一处（同一行 / 同一条 / 同一个 key）被两边都改过才算冲突；一侧没动的直接取另一侧。
// 两边都动了但头部 / 尾部一致时，先摘出已一致的部分再判剩下的——「两边各自补了同样的行、只有一侧多改
// 了一处」不该被当成冲突。
function commonPrefixUnits(left, right) {
  let count = 0;
  while (count < left.length && count < right.length && left[count].text === right[count].text) count += 1;
  return count;
}

function commonSuffixUnits(left, right, prefixLength) {
  let count = 0;
  while (count < left.length - prefixLength && count < right.length - prefixLength
    && left[left.length - 1 - count].text === right[right.length - 1 - count].text) count += 1;
  return count;
}

function resolveRegionInner(baseSlice, mainRepl, treeRepl, depth) {
  if (unitsEqual(mainRepl, treeRepl)) return { units: mainRepl };
  if (unitsEqual(mainRepl, baseSlice)) return { units: treeRepl };
  if (unitsEqual(treeRepl, baseSlice)) return { units: mainRepl };
  if (depth < 8) {
    const prefixLength = commonPrefixUnits(mainRepl, treeRepl);
    const suffixLength = commonSuffixUnits(mainRepl, treeRepl, prefixLength);
    if (prefixLength > 0 || suffixLength > 0) {
      const prefix = mainRepl.slice(0, prefixLength);
      const suffix = suffixLength === 0 ? [] : mainRepl.slice(mainRepl.length - suffixLength);
      const baseStart = Math.min(prefixLength, baseSlice.length);
      const baseEnd = Math.max(baseStart, baseSlice.length - Math.min(suffixLength, baseSlice.length - baseStart));
      const innerBase = baseSlice.slice(baseStart, baseEnd);
      const innerMain = mainRepl.slice(prefixLength, mainRepl.length - suffixLength);
      const innerTree = treeRepl.slice(prefixLength, treeRepl.length - suffixLength);
      const progressed = innerBase.length !== baseSlice.length
        || innerMain.length !== mainRepl.length
        || innerTree.length !== treeRepl.length;
      if (progressed) {
        const inner = resolveRegionInner(innerBase, innerMain, innerTree, depth + 1);
        if (inner.conflict === true) return inner;
        return { units: prefix.concat(inner.units, suffix) };
      }
    }
  }
  const mainKeys = changedKeys(baseSlice, mainRepl);
  const treeKeys = changedKeys(baseSlice, treeRepl);
  const shared = mainKeys.filter((key) => treeKeys.includes(key));
  if (shared.length > 0) return { conflict: true, kind: 'same-unit', keys: shared };
  return { conflict: true, kind: 'region-overlap', keys: unique(mainKeys.concat(treeKeys)) };
}

function resolveRegion(baseSlice, mainRepl, treeRepl) {
  return resolveRegionInner(baseSlice, mainRepl, treeRepl, 0);
}

// 同一锚点上的新增：两边都往同一处插内容时取并集（新增不是冲突）；同一个 key 被两边插成不同内容
// 才是冲突。插入顺序跟文件的既定顺序走：LESSONS 按编号递增排在末尾（先主仓后树），CHANGELOG 新行在最上面
// （先树后主仓）；其余文本先主仓后树——不论哪种，都是「同一个文件的既定顺序」，不是随便挑的。
const FENCE_LINE_SHAPE = /^\s{0,3}(`{3,}|~{3,})(.*)$/;

// 行序列里的代码围栏块按整块参与跨侧去重：围栏行（``` / ~~~）在块首块尾会重复出现，逐行按次数相减会
// 拆掉另一侧块的首尾围栏（两个不同的代码块只剩一个完整块）。非代码围栏行与其它种类仍以单个单元计。
function insertionChunks(units, kind) {
  if (kind !== 'lines' && kind !== 'context' && kind !== 'changelog') return units.map((unit) => [unit]);
  const chunks = [];
  let fence = null;
  for (const unit of units) {
    if (fence === null) {
      const marker = FENCE_LINE_SHAPE.exec(unit.text);
      chunks.push([unit]);
      if (marker !== null) fence = { char: marker[1][0], length: marker[1].length };
      continue;
    }
    chunks[chunks.length - 1].push(unit);
    const marker = FENCE_LINE_SHAPE.exec(unit.text);
    if (marker !== null && marker[1][0] === fence.char
      && marker[1].length >= fence.length && marker[2].trim() === '') fence = null;
  }
  return chunks;
}

function unionInsertions(slot, conflicts, kind) {
  const treeUnits = slot.tree ?? [];
  const mainUnits = slot.main ?? [];
  if (treeUnits.length === 0) return mainUnits;
  if (mainUnits.length === 0) return treeUnits;
  const treeFirst = kind === 'changelog';
  const first = treeFirst ? treeUnits : mainUnits;
  const second = treeFirst ? mainUnits : treeUnits;
  const result = [];
  const seen = new Map();
  const firstCounts = new Map();
  const conflictKeys = [];
  const noteKey = (unit) => {
    if (!seen.has(unit.key)) { seen.set(unit.key, unit.text); return; }
    if (seen.get(unit.key) !== unit.text) conflictKeys.push(unit.key);
  };
  const chunkId = (chunk) => chunk.map((unit) => unit.key + '\u0000' + unit.text).join('\u0001');
  // 先原样保留先一侧的序列（包括同一侧的重复行）；再合并后一侧，只去掉整段等价（同一单元或同一代码块）
  // 的新增——等价新增两边都出现时保留一份，不同块之间不按行相减，避免删掉某一块的围栏/正文行。
  for (const chunk of insertionChunks(first, kind)) {
    for (const unit of chunk) noteKey(unit);
    const id = chunkId(chunk);
    firstCounts.set(id, (firstCounts.get(id) ?? 0) + 1);
    result.push(...chunk);
  }
  for (const chunk of insertionChunks(second, kind)) {
    for (const unit of chunk) noteKey(unit);
    const id = chunkId(chunk);
    const remaining = firstCounts.get(id) ?? 0;
    if (remaining > 0) {
      firstCounts.set(id, remaining - 1);
      continue;
    }
    result.push(...chunk);
  }
  if (conflictKeys.length > 0) {
    conflicts.push({
      kind: 'same-key-added',
      keys: unique(conflictKeys),
      base: '',
      main: renderUnits(mainUnits),
      tree: renderUnits(treeUnits),
    });
  }
  return result;
}

function mergeUnitLists(baseUnits, mainUnits, treeUnits, kind) {
  const conflicts = [];
  const insertions = new Map();
  const replacements = [];
  const addHunks = (side, hunks) => {
    for (const hunk of hunks) {
      if (hunk.bStart === hunk.bEnd) {
        const slot = insertions.get(hunk.bStart) ?? { main: [], tree: [] };
        slot[side] = slot[side].concat(hunk.units);
        insertions.set(hunk.bStart, slot);
      } else {
        replacements.push({ side, bStart: hunk.bStart, bEnd: hunk.bEnd, units: hunk.units });
      }
    }
  };
  addHunks('main', diffHunks(baseUnits, mainUnits));
  addHunks('tree', diffHunks(baseUnits, treeUnits));
  replacements.sort((left, right) => (left.bStart - right.bStart) || (left.bEnd - right.bEnd));
  const regions = [];
  for (const hunk of replacements) {
    const last = regions.length > 0 ? regions[regions.length - 1] : null;
    if (last !== null && hunk.bStart < last.end) {
      last.end = Math.max(last.end, hunk.bEnd);
      last.hunks.push(hunk);
    } else {
      regions.push({ start: hunk.bStart, end: hunk.bEnd, hunks: [hunk] });
    }
  }
  const out = [];
  let pos = 0;
  const flushInsertions = (at) => {
    const slot = insertions.get(at);
    if (slot === undefined) return;
    out.push(...unionInsertions(slot, conflicts, kind));
    insertions.delete(at);
  };
  for (const region of regions) {
    while (pos < region.start) {
      flushInsertions(pos);
      out.push(baseUnits[pos]);
      pos += 1;
    }
    flushInsertions(pos);
    const baseSlice = baseUnits.slice(region.start, region.end);
    // 替换区域内的插入也属于该区域：并入对应一侧的重排结果，由区域判定决定取舍或停手，不得静默丢弃。
    const interiorHunks = [];
    for (const [anchor, slot] of insertions) {
      if (anchor <= region.start || anchor >= region.end) continue;
      if (Array.isArray(slot.main) && slot.main.length > 0) interiorHunks.push({ side: 'main', bStart: anchor, bEnd: anchor, units: slot.main });
      if (Array.isArray(slot.tree) && slot.tree.length > 0) interiorHunks.push({ side: 'tree', bStart: anchor, bEnd: anchor, units: slot.tree });
      insertions.delete(anchor);
    }
    const regionHunks = region.hunks.concat(interiorHunks);
    const mainRepl = materialize(regionHunks.filter((hunk) => hunk.side === 'main'), region, baseUnits);
    const treeRepl = materialize(regionHunks.filter((hunk) => hunk.side === 'tree'), region, baseUnits);
    const resolved = resolveRegion(baseSlice, mainRepl, treeRepl);
    if (resolved.conflict === true) {
      conflicts.push({
        kind: resolved.kind,
        keys: resolved.keys,
        base: renderUnits(baseSlice),
        main: renderUnits(mainRepl),
        tree: renderUnits(treeRepl),
      });
      out.push(...mainRepl);
    } else {
      out.push(...resolved.units);
    }
    pos = region.end;
  }
  while (pos < baseUnits.length) {
    flushInsertions(pos);
    out.push(baseUnits[pos]);
    pos += 1;
  }
  flushInsertions(baseUnits.length);
  return { units: out, conflicts };
}

// 三方增量合并：返回合并后的全文与冲突清单；冲突时 ok=false 且不给出文本（调用方据此停下）。
export function mergeThreeWay(options = {}) {
  const base = String(options.base ?? '');
  const main = String(options.main ?? '');
  const tree = String(options.tree ?? '');
  const kind = UNIT_KINDS.includes(options.kind) ? options.kind : 'lines';
  if (main === tree) return { ok: true, text: main, changed: false, conflicts: [], kind };
  if (main === base) {
    const mainParsed = splitUnits(main, kind);
    const treeParsed = splitUnits(tree, kind);
    const text = joinUnits({
      units: treeParsed.units,
      eol: mainParsed.eol,
      bom: mainParsed.bom,
      finalNewline: mainParsed.finalNewline,
    });
    return { ok: true, text, changed: text !== main, conflicts: [], kind };
  }
  if (tree === base) return { ok: true, text: main, changed: false, conflicts: [], kind };
  const baseParsed = splitUnits(base, kind);
  const mainParsed = splitUnits(main, kind);
  const treeParsed = splitUnits(tree, kind);
  const merged = mergeUnitLists(baseParsed.units, mainParsed.units, treeParsed.units, kind);
  if (merged.conflicts.length > 0) return { ok: false, text: null, changed: true, conflicts: merged.conflicts, kind };
  const text = joinUnits({
    units: merged.units,
    eol: mainParsed.eol,
    bom: mainParsed.bom,
    finalNewline: mainParsed.finalNewline,
  });
  return { ok: true, text, changed: text !== main, conflicts: [], kind };
}

// ---------- LESSONS 续编：按主仓当前最大号续编，并改写树里对旧号的引用 ----------

export function lessonEntryIdentity(heading) {
  return normalizeHeading(String(heading ?? '').replace(/^###\s+/, '').replace(/^L-\d{3}\b/, ''));
}

function pad3(value) {
  return String(value).padStart(3, '0');
}

export function parseLessonEntries(text) {
  const decoded = decodeText(text);
  const entries = [];
  let current = null;
  for (let index = 0; index < decoded.lines.length; index += 1) {
    const match = /^###\s+(L-(\d{3}))\b/.exec(decoded.lines[index].trim());
    if (match) {
      if (current !== null) entries.push(current);
      current = { number: Number(match[2]), label: match[1], heading: decoded.lines[index] };
      continue;
    }
  }
  if (current !== null) entries.push(current);
  return { eol: decoded.eol, bom: decoded.bom, finalNewline: decoded.finalNewline, entries };
}

// 重跑时的映射合成：首跑把树里的条目从旧号改成了中号，本轮会算出中号→新号；真实推进要把整条链
// 留住（旧→中 ∘ 中→新），而不是拿中号→新号把首跑那份覆盖掉。只有同一个条目才接链（两行的
// title 是条目身份；两边都有且不同说明这个号已经换了主人）；同一个 old 以本轮为准——树里现在
// 那个号代表的是现在的条目。
function composeRenumberMappings(priorMapping, nextMapping) {
  const prior = (Array.isArray(priorMapping) ? priorMapping : []).filter((row) => isNonEmptyString(row?.old) && isNonEmptyString(row?.new));
  const next = (Array.isArray(nextMapping) ? nextMapping : []).filter((row) => isNonEmptyString(row?.old) && isNonEmptyString(row?.new));
  if (prior.length === 0) return next.map((row) => ({ ...row }));
  if (next.length === 0) return prior.map((row) => ({ ...row }));
  const key = (value) => String(value).trim().toUpperCase();
  const sameEntry = (left, right) => !isNonEmptyString(left.title) || !isNonEmptyString(right.title) || String(left.title) === String(right.title);
  const nextByOld = new Map(next.map((row) => [key(row.old), row]));
  const nextByTitle = new Map();
  for (const row of next) if (isNonEmptyString(row.title)) nextByTitle.set(String(row.title), row);
  // 顺着本轮映射把中号推到它最终的号（按 title 或 old 接链；带环保护）。
  const forwarded = (row) => {
    let current = row;
    const seen = new Set([key(current.new)]);
    for (;;) {
      const byTitle = isNonEmptyString(current.title) ? nextByTitle.get(String(current.title)) : undefined;
      const byOld = nextByOld.get(key(current.new));
      const step = byTitle !== undefined && sameEntry(current, byTitle) ? byTitle
        : (byOld !== undefined && sameEntry(current, byOld) ? byOld : undefined);
      if (step === undefined) return current.new;
      const target = key(step.new);
      if (seen.has(target)) return step.new;
      seen.add(target);
      current = step;
    }
  };
  const composed = [];
  const seenOld = new Set();
  for (const row of prior) {
    const taken = nextByOld.get(key(row.old));
    // 这个旧号在本轮代表别的条目（同号复用）：首轮那条链不再指向它，交给本轮映射。
    if (taken !== undefined && !sameEntry(row, taken)) continue;
    if (seenOld.has(key(row.old))) continue;
    seenOld.add(key(row.old));
    composed.push({ ...row, new: forwarded(row) });
  }
  for (const row of next) {
    if (seenOld.has(key(row.old))) continue;
    seenOld.add(key(row.old));
    composed.push({ ...row });
  }
  return composed;
}

// 续编计划：树里相对种子新增的条目按主仓当前最大号往后排；已经交回过（重跑）的条目按主仓里的号
// 对齐，不重新分配——重跑不能把号越编越大。既有条目不进映射。
// priorMapping（journal 里已完成的续编步映射；null / 缺省 = 没有既往记录）是重跑时的权威：树里的
// 条目首跑就改过号，本轮计划可能算不出映射——把它并回来而不是报空；两边都有且不同（真实推进）
// 时按链式合成。返回值里 mapping = 有效映射（reused / composed 后的整条链），freshMapping =
// 本轮要落盘的增量（复用时不落盘）。
export function planLessonRenumber(options = {}) {
  const mainParsed = parseLessonEntries(String(options.mainLessons ?? ''));
  const treeParsed = parseLessonEntries(String(options.treeLessons ?? ''));
  const baseParsed = parseLessonEntries(String(options.baseLessons ?? ''));
  const problems = [];
  const addProblem = (message) => { if (!problems.includes(message)) problems.push(message); };
  const seenMain = new Set();
  const mainByIdentity = new Map();
  let maxBefore = 0;
  for (const entry of mainParsed.entries) {
    if (seenMain.has(entry.number)) addProblem('主仓 LESSONS 编号重复：' + entry.label);
    seenMain.add(entry.number);
    maxBefore = Math.max(maxBefore, entry.number);
    const identity = lessonEntryIdentity(entry.heading);
    if (mainByIdentity.has(identity)) {
      addProblem('主仓 LESSONS 条目身份不唯一（无法判断交接归属）：' + (identity || entry.label));
    } else {
      mainByIdentity.set(identity, entry);
    }
  }
  const baseByIdentity = new Map();
  const baseByNumber = new Map();
  for (const entry of baseParsed.entries) {
    const identity = lessonEntryIdentity(entry.heading);
    if (baseByIdentity.has(identity)) {
      addProblem('种子 LESSONS 条目身份不唯一（无法识别改标题）：' + (identity || entry.label));
    } else {
      baseByIdentity.set(identity, entry);
    }
    if (baseByNumber.has(entry.number)) {
      addProblem('种子 LESSONS 编号重复（无法识别续编归属）：' + entry.label);
    } else {
      baseByNumber.set(entry.number, entry);
    }
  }
  const seenTreeIdentities = new Set();
  const seenTreeNumbers = new Set();
  for (const entry of treeParsed.entries) {
    const identity = lessonEntryIdentity(entry.heading);
    if (seenTreeIdentities.has(identity)) addProblem('树里 LESSONS 条目身份重复（无法区分同标题条目）：' + (identity || entry.label));
    seenTreeIdentities.add(identity);
    if (seenTreeNumbers.has(entry.number)) {
      addProblem('树里 LESSONS 编号重复（同号两条无法判断续编归属）：' + entry.label);
    }
    seenTreeNumbers.add(entry.number);
  }
  // 种子里已有的条目按稳定身份认领：标题未改时用身份（去编号的标题）直接认领；标题改过时，
  // 编号仍指向未认领的种子条目且只有唯一改标题候选，才认作既有条目的编辑（不续编）。
  const baseClaimedNumbers = new Set();
  for (const entry of treeParsed.entries) {
    const identity = lessonEntryIdentity(entry.heading);
    if (!baseByIdentity.has(identity)) continue;
    const baseEntry = baseByIdentity.get(identity);
    if (baseEntry.number !== entry.number) {
      addProblem('树里条目与种子同标题条目的编号不一致（身份歧义）：' + entry.label + ' / 种子 ' + baseEntry.label);
      continue;
    }
    baseClaimedNumbers.add(baseEntry.number);
  }
  const editCandidates = new Map();
  for (const entry of treeParsed.entries) {
    const identity = lessonEntryIdentity(entry.heading);
    if (baseByIdentity.has(identity) || mainByIdentity.has(identity)) continue;
    const baseEntry = baseByNumber.get(entry.number);
    if (baseEntry === undefined || baseClaimedNumbers.has(baseEntry.number)) continue;
    editCandidates.set(baseEntry.number, (editCandidates.get(baseEntry.number) ?? 0) + 1);
  }
  for (const [number, count] of editCandidates) {
    if (count > 1) addProblem('种子条目 ' + 'L-' + pad3(number) + ' 对应多条改标题候选（身份歧义）：无法判断哪条是编辑、哪条是新增');
  }
  const plannedMapping = [];
  const assigned = new Map();
  let next = maxBefore;
  for (const entry of treeParsed.entries) {
    const identity = lessonEntryIdentity(entry.heading);
    if (baseByIdentity.has(identity)) continue;
    const existing = mainByIdentity.get(identity);
    if (existing !== undefined) {
      if (existing.number !== entry.number) {
        plannedMapping.push({ old: entry.label, new: 'L-' + pad3(existing.number), title: identity, handedBackBefore: true });
      }
      continue;
    }
    const baseEntry = baseByNumber.get(entry.number);
    if (baseEntry !== undefined && !baseClaimedNumbers.has(baseEntry.number)) {
      if (editCandidates.get(baseEntry.number) === 1) {
        baseClaimedNumbers.add(baseEntry.number);
        continue;
      }
      if (editCandidates.get(baseEntry.number) > 1) continue;
    }
    if (assigned.has(identity)) continue;
    next += 1;
    assigned.set(identity, next);
    if (next !== entry.number) plannedMapping.push({ old: entry.label, new: 'L-' + pad3(next), title: identity });
  }
  const mappedOld = new Map();
  for (const row of plannedMapping) {
    if (mappedOld.has(row.old) && mappedOld.get(row.old) !== row.new) {
      addProblem('树里多个条目共用同一旧编号但映射目标不同（身份歧义）：' + row.old);
    } else {
      mappedOld.set(row.old, row.new);
    }
  }
  const priorMapping = Array.isArray(options.priorMapping) ? options.priorMapping : null;
  const reused = priorMapping !== null
    && (plannedMapping.length === 0 || JSON.stringify(priorMapping) === JSON.stringify(plannedMapping));
  const composed = priorMapping !== null && priorMapping.length > 0 && !reused && plannedMapping.length > 0;
  const mapping = reused ? priorMapping
    : (composed ? composeRenumberMappings(priorMapping, plannedMapping) : plannedMapping);
  return {
    ok: problems.length === 0,
    problems,
    mapping,
    freshMapping: reused ? [] : plannedMapping,
    reused,
    composed,
    maxBefore,
    maxAfter: next,
    treeEntries: treeParsed.entries.length,
    newEntries: assigned.size,
  };
}

// 改写引用：只认完整的 L-NNN 记号（L-0030 这种长编号不动）；一次扫描完成，避免链式替换把一个号
// 改两次（45 先变 47、再被 47 的规则改成 49 这类错位）。
export function rewriteLessonRefs(text, mapping) {
  const map = new Map();
  for (const item of Array.isArray(mapping) ? mapping : []) {
    if (!isNonEmptyString(item.old) || !isNonEmptyString(item.new)) continue;
    map.set(String(item.old).trim().toUpperCase(), String(item.new).trim().toUpperCase());
  }
  if (map.size === 0) return String(text ?? '');
  return String(text ?? '').replace(/(?<![A-Za-z0-9])L-(\d{3})(?!\d)/g, (whole, digits) => {
    const key = 'L-' + digits;
    return map.has(key) ? map.get(key) : whole;
  });
}

function countMappedRefs(text, mapping) {
  const value = String(text ?? '');
  let total = 0;
  for (const item of Array.isArray(mapping) ? mapping : []) {
    if (!isNonEmptyString(item.old)) continue;
    const token = String(item.old).trim().toUpperCase() + '(?![0-9])';
    total += (value.match(new RegExp(token, 'g')) ?? []).length;
  }
  return total;
}

export function validateLessonsNumbering(text) {
  const parsed = parseLessonEntries(String(text ?? ''));
  const problems = [];
  const seen = new Set();
  let previous = 0;
  let max = 0;
  for (const entry of parsed.entries) {
    if (seen.has(entry.number)) problems.push('编号重复：' + entry.label);
    seen.add(entry.number);
    if (entry.number !== previous + 1) problems.push('编号不连续：' + (previous === 0 ? '开头应为 L-001' : 'L-' + pad3(previous) + ' 之后应是 L-' + pad3(previous + 1)) + '，实际 ' + entry.label);
    previous = Math.max(previous, entry.number);
    max = Math.max(max, entry.number);
  }
  return { ok: problems.length === 0, problems, max, numbers: parsed.entries.map((entry) => entry.number) };
}

// 改号的目标面：树里的 .specs/**（含归档副本文档与 CHANGELOG）、根目录的项目级三面与 docs/、
// 以及种子清单「带进并带回」列指向的文件；跳过种子快照、交接日志与归档遗留清单。
export function isRenumberExcluded(relativePath) {
  const rel = String(relativePath ?? '').replaceAll('\\', '/');
  if (rel.split('/').includes(SEED_DIRNAME)) return true;
  if (rel.split('/').includes(HANDBACK_DIRNAME)) return true;
  if (rel.startsWith(ARCHIVE_DIR_RELATIVE + '/') && rel.endsWith('/' + KNOWN_ISSUES_NAME)) return true;
  if (rel === ARCHIVE_DIR_RELATIVE + '/' + KNOWN_ISSUES_NAME) return true;
  return false;
}

export function selectRenumberTargets(treeRoot, options = {}) {
  const root = path.resolve(String(treeRoot));
  const targets = [];
  const seen = new Set();
  const addFile = (rel) => {
    const normalized = String(rel ?? '').replaceAll('\\', '/');
    if (isRenumberExcluded(normalized)) return;
    const full = path.join(root, ...normalized.split('/'));
    if (seen.has(full) || !isFile(full)) return;
    seen.add(full);
    const text = decodeSupportedTextFile(full);
    if (text !== null && /(?<![A-Za-z0-9])L-\d{3}(?!\d)/.test(text)) targets.push(full);
  };
  const walk = (dir, relBase) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      const rel = relBase === '' ? entry.name : relBase + '/' + entry.name;
      if (entry.isDirectory()) {
        if (isRenumberExcluded(rel + '/')) continue;
        walk(full, rel);
        continue;
      }
      if (!entry.isFile()) continue;
      addFile(rel);
    }
  };
  const specs = path.join(root, '.specs');
  if (isDirectoryPath(specs)) walk(specs, '.specs');
  for (const spec of FACE_SPECS) addFile(spec.name + '.md');
  const docs = path.join(root, 'docs');
  if (isDirectoryPath(docs)) walk(docs, 'docs');
  const seedList = options !== null && typeof options === 'object' ? options.seedList : null;
  if (seedList !== null && typeof seedList === 'object' && Array.isArray(seedList['in-and-back'])) {
    for (const entry of seedList['in-and-back']) {
      const raw = String(entry ?? '');
      const rel = raw.replace(/\/+$/, '');
      if (rel === '') continue;
      if (!raw.endsWith('/')) {
        if (!isExcludedSeedPath(rel)) addFile(rel);
        continue;
      }
      const dir = path.join(root, ...rel.split('/'));
      if (!isDirectoryPath(dir)) continue;
      for (const sub of walkFiles(dir)) {
        const fileRel = rel + '/' + sub;
        if (!isExcludedSeedPath(fileRel)) addFile(fileRel);
      }
    }
  }
  return targets;
}

export async function applyLessonRenumber(options = {}) {
  const treeRoot = path.resolve(String(options.treeRoot ?? ''));
  const mapping = Array.isArray(options.mapping) ? options.mapping : [];
  const result = { mapping, files: 0, references: 0, changed: [] };
  if (mapping.length === 0) return result;
  for (const file of selectRenumberTargets(treeRoot, options)) {
    const text = fs.readFileSync(file, 'utf8');
    const next = rewriteLessonRefs(text, mapping);
    if (next === text) continue;
    await writeFileAtomic(file, next);
    result.files += 1;
    result.references += countMappedRefs(text, mapping);
    result.changed.push(toPosix(path.relative(treeRoot, file)));
  }
  return result;
}

// ---------- 备份：主仓原件 + 树的记录面 + 分支与提交 + 映射 + 校验和 ----------
// 备份一次写成，之后不再改写；删除只能由用户显式发起（本模块不提供自动清理）。

function copyTreeExcluding(source, destination, shouldSkip) {
  fs.mkdirSync(destination, { recursive: true });
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name);
    const to = path.join(destination, entry.name);
    if (typeof shouldSkip === 'function' && shouldSkip(from)) continue;
    if (entry.isDirectory()) copyTreeExcluding(from, to, shouldSkip);
    else if (entry.isFile()) fs.copyFileSync(from, to);
    else if (entry.isSymbolicLink()) fs.symlinkSync(fs.readlinkSync(from), to);
  }
}

function collectChecksums(dir) {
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

export function verifyBackup(dir) {
  const root = path.resolve(String(dir ?? ''));
  const file = path.join(root, 'CHECKSUMS.txt');
  const text = readTextIfExists(file);
  if (text === null) return { ok: false, problems: ['缺少校验和文件：' + file], rows: [] };
  if (text.trim() === '') return { ok: false, problems: ['校验和清单为空：' + file], rows: [] };
  const rows = [];
  const problems = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === '') continue;
    const match = /^([0-9a-f]{64})  (.+)$/.exec(line);
    if (!match) { problems.push('校验和行形态非法：' + line); continue; }
    const relative = match[2];
    const target = path.join(root, ...relative.split('/'));
    const bytes = readBytesIfExists(target);
    if (bytes === null) { problems.push('备份文件缺失：' + relative); continue; }
    const actual = createHash('sha256').update(bytes).digest('hex');
    if (actual !== match[1]) problems.push('校验和不符：' + relative);
    rows.push({ rel: relative, sha256: match[1] });
  }
  return { ok: problems.length === 0, problems, rows };
}

export function backupDirFor(mainRoot, changeId, date = new Date()) {
  return path.join(path.resolve(String(mainRoot)), ...BACKUP_DIR_RELATIVE.split('/'), backupDirName(changeId, date));
}

// 备份内容：主仓三份原件 / 树 .specs（含归档与种子快照）/ 树 state / 分支与提交 / 映射 / 说明 / 校验和。
export async function createBackup(options = {}) {
  const mainRoot = path.resolve(String(options.mainRoot ?? ''));
  const treeRoot = path.resolve(String(options.treeRoot ?? ''));
  const changeId = assertChangeId(options.changeId ?? options.change);
  const dir = options.dir ?? backupDirFor(mainRoot, changeId, options.date ?? new Date());
  if (pathExists(dir)) {
    throw stop(HANDBACK_CODES.BACKUP_EXISTS, '备份目录已存在：' + dir, ['换一秒重跑', '或确认既有备份后手工改名/删除（本脚本不自动删备份）']);
  }
  // 同样先在暂存目录里写全，再改名为正式目录：失败不会留下半份备份。
  const staging = dir + '.partial-' + String(process.pid);
  if (pathExists(staging)) fs.rmSync(staging, { recursive: true, force: true });
  fs.mkdirSync(staging, { recursive: true });
  const copiedMain = [];
  for (const item of Array.isArray(options.mainFiles) ? options.mainFiles : []) {
    if (!isFile(item.file)) continue;
    const target = path.join(staging, 'main', ...String(item.rel).split('/'));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(item.file, target);
    copiedMain.push(item.rel);
  }
  const treeSpecs = path.join(treeRoot, '.specs');
  if (isDirectoryPath(treeSpecs)) copyTreeExcluding(treeSpecs, path.join(staging, 'tree', '.specs'), null);
  const treeState = stateFilePath(treeRoot);
  if (isFile(treeState)) {
    const target = path.join(staging, 'tree', '.flow-comet', 'flow-comet-state.json');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(treeState, target);
  }
  const mapping = Array.isArray(options.mapping) ? options.mapping : [];
  const meta = {
    change: changeId,
    mainRoot,
    treeRoot,
    branch: options.branch ?? null,
    branchPrefix: options.branchPrefix ?? null,
    treeHead: options.treeHead ?? null,
    mainHead: options.mainHead ?? null,
    baseBranch: options.baseBranch ?? null,
    createdAt: nowTimestamp(),
    backupKind: 'handback',
    mainFiles: copiedMain,
    seedList: options.seedListFile ?? null,
    mapping,
    note: '合并前的主仓原件 + 改号前的树记录面；本目录不自动删除，删除需用户确认',
  };
  await writeJsonAtomic(path.join(staging, 'meta.json'), meta);
  await writeFileAtomic(path.join(staging, 'mapping.json'), JSON.stringify(mapping, null, 2) + '\n');
  await writeFileAtomic(path.join(staging, 'branch.txt'), String(meta.branch ?? '') + '\n' + String(meta.treeHead ?? '') + '\n');
  const readme = [
    '这是一次 change 收尾交接的备份目录（' + changeId + '）。',
    '',
    '内容：',
    '  main/    主仓三份项目级文件在合并前的原件',
    '  tree/    树的 .specs（含归档与种子快照）与 state，改号与删树之前的形态',
    '  meta.json    分支 / 提交 / 时间 / 映射',
    '  branch.txt   第一行分支名，第二行树当时的提交',
    '  mapping.json 旧号到新号的映射',
    '  CHECKSUMS.txt 每个文件的 sha256（可复算）',
    '',
    '还原：按 branch.txt 的第一行切到该分支，把 tree/.specs 的内容解包回项目对应位置。',
    '本目录不会被自动删除；确认不再需要后由用户自己删。',
    '',
  ].join('\n');
  await writeFileAtomic(path.join(staging, 'README.txt'), readme);
  const rows = collectChecksums(staging);
  await writeFileAtomic(path.join(staging, 'CHECKSUMS.txt'), rows.map((row) => row.sha256 + '  ' + row.rel).join('\n') + '\n');
  const stagingCheck = verifyBackup(staging);
  if (!stagingCheck.ok) {
    fs.rmSync(staging, { recursive: true, force: true });
    throw stop(HANDBACK_CODES.CHECKSUM_MISMATCH, '备份校验和复算不一致：' + String(stagingCheck.problems[0] ?? ''), ['不要继续合并；先检查备份目录与磁盘状态']);
  }
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  try {
    fs.renameSync(staging, dir);
  } catch {
    fs.rmSync(staging, { recursive: true, force: true });
    throw stop(HANDBACK_CODES.BACKUP_EXISTS, '备份落位失败（目录可能在写入期间被创建）：' + dir, ['确认同名目录来源后重跑（本脚本不删既有备份）']);
  }
  const verified = verifyBackup(dir);
  if (!verified.ok) {
    throw stop(HANDBACK_CODES.CHECKSUM_MISMATCH, '备份校验和复算不一致：' + String(verified.problems[0] ?? ''), ['不要继续合并；先检查备份目录与磁盘状态']);
  }
  const checksumsFile = path.join(dir, 'CHECKSUMS.txt');
  const usage = countBytesInTree(dir);
  return {
    dir,
    checksumsFile,
    checksumsSha: sha256File(checksumsFile),
    fileCount: rows.length,
    bytes: usage.bytes,
    verified: true,
    mapping,
    mainFiles: copiedMain,
  };
}

// ---------- 写入：先确认主仓这份文件仍是读到的版本，变了就重读重算（有限次） ----------

// 并发写错误：另一个进程正在写 / 持有主仓目标文件时（典型是 Windows 上写者反复 append），原子写的
// rename（或写）会被系统拒绝（EPERM / EACCES / EBUSY 等）。这类错误说明主仓文件正被并发改，语义上
// 等价于「读到的版本已经不可靠」——与哈希不符走同一条有限次重试 / 重算路径，耗尽后按
// main-file-churning 停手；磁盘错误（EIO / ENOSPC 等）不是并发，原样抛出（意外错误语义不变）。
const CONCURRENT_MAIN_WRITE_CODES = new Set(['EPERM', 'EACCES', 'EBUSY', 'ETXTBSY', 'EAGAIN']);

function isConcurrentMainWriteError(error) {
  return Boolean(error) && typeof error === 'object'
    && CONCURRENT_MAIN_WRITE_CODES.has(String(error.code ?? '').toUpperCase());
}

export async function writeGuardedFile(options = {}) {
  const file = path.resolve(String(options.file ?? ''));
  const attempts = Number.isInteger(options.attempts) && options.attempts > 0 ? options.attempts : DEFAULT_ATTEMPTS;
  const write = typeof options.write === 'function' ? options.write : async (text) => { await writeFileAtomic(file, text); };
  let content = typeof options.content === 'string' ? options.content : null;
  let expected = typeof options.expectedSha === 'string' ? options.expectedSha : (isFile(file) ? sha256File(file) : null);
  if (content === null) {
    const currentText = readTextIfExists(file);
    if (typeof options.compute !== 'function') {
      return { ok: false, code: HANDBACK_CODES.MAIN_CHANGING, attempts: 0, message: '没有可写内容' };
    }
    const next = options.compute(currentText ?? '');
    if (next === null || next.ok !== true) {
      return { ok: false, code: (next && next.code) || HANDBACK_CODES.MERGE_CONFLICT, conflicts: (next && next.conflicts) || [], attempts: 0 };
    }
    content = next.text;
    expected = currentText === null ? null : sha256Text(currentText);
  } else if (content === (readTextIfExists(file) ?? null)) {
    return { ok: true, written: false, attempts: 0, sha: sha256Text(content), recomputed: 0 };
  }
  let recomputed = 0;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const currentText = readTextIfExists(file);
    const currentSha = currentText === null ? null : sha256Text(currentText);
    if (currentSha !== expected) {
      if (typeof options.compute !== 'function') {
        return { ok: false, code: HANDBACK_CODES.MAIN_CHANGING, attempts: attempt, message: '主仓文件在写入前被改过：' + file };
      }
      const next = options.compute(currentText ?? '');
      if (next === null || next.ok !== true) {
        return { ok: false, code: (next && next.code) || HANDBACK_CODES.MERGE_CONFLICT, conflicts: (next && next.conflicts) || [], attempts: attempt };
      }
      content = next.text;
      expected = currentSha;
      recomputed += 1;
    }
    if (content === (currentText ?? null)) return { ok: true, written: false, attempts: attempt, sha: sha256Text(content), recomputed };
    if (typeof options.beforeWrite === 'function') await options.beforeWrite({ file, attempt });
    const afterHookText = readTextIfExists(file);
    const afterHookSha = afterHookText === null ? null : sha256Text(afterHookText);
    if (afterHookSha !== expected) continue;
    try {
      await write(content);
    } catch (error) {
      if (!isConcurrentMainWriteError(error)) throw error;
      // 并发写占用导致写 / rename 失败：writeFileAtomic 的 catch 已尽力清掉同目录临时文件，
      // 这里按「重读重算」继续下一轮（与哈希不符同一条有限次路径）。
      if (attempt < attempts) continue;
      return {
        ok: false,
        code: HANDBACK_CODES.MAIN_CHANGING,
        attempts: attempt,
        message: '主仓文件在写入时反复被并发占用或改写，停下不写：' + file,
      };
    }
    if (readTextIfExists(file) !== content) {
      return { ok: false, code: HANDBACK_CODES.WRITE_VERIFY_FAILED, attempts: attempt };
    }
    return { ok: true, written: true, attempts: attempt, sha: sha256Text(content), recomputed };
  }
  return { ok: false, code: HANDBACK_CODES.MAIN_CHANGING, attempts, message: '主仓文件反复被改，停下不写：' + file };
}

// 删主仓文件：删前复算哈希，且删除只作用于读到的这一份（被改 / 消失即停，不误删别人的更新）；
// 并发占用（Windows 上文件被写者占用时删不掉）沿用有限次重试，耗尽按并发停手。
async function deleteGuardedFile(options = {}) {
  const file = path.resolve(String(options.file ?? ''));
  const rel = String(options.rel ?? path.basename(file));
  const expectedSha = String(options.expectedSha ?? '');
  const attempts = Number.isInteger(options.attempts) && options.attempts > 0 ? options.attempts : DEFAULT_ATTEMPTS;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const bytes = readBytesIfExists(file);
    if (bytes === null || sha256Buffer(bytes) !== expectedSha) {
      return { ok: false, code: HANDBACK_CODES.MERGE_CONFLICT, attempts: attempt, conflicts: [{ rel, kind: 'delete-vs-edit', keys: [rel] }] };
    }
    try {
      await fsp.unlink(file);
    } catch (error) {
      if (!isConcurrentMainWriteError(error)) throw error;
      if (attempt < attempts) continue;
      return { ok: false, code: HANDBACK_CODES.MAIN_CHANGING, attempts: attempt, message: '主仓文件在删除时反复被并发占用，停下不删：' + file };
    }
    if (pathExists(file)) {
      if (attempt < attempts) continue;
      return { ok: false, code: HANDBACK_CODES.WRITE_VERIFY_FAILED, attempts: attempt };
    }
    return { ok: true, deleted: true, attempts: attempt };
  }
  return { ok: false, code: HANDBACK_CODES.MAIN_CHANGING, attempts, message: '主仓文件在删除时反复被并发占用，停下不删：' + file };
}

// 测试钩子（仅测试用途，不是用户功能）：FLOW_COMET_HANDBACK_TEST_MUTATE=once|always 时，让写前护栏的
// beforeWrite 接缝像外部写者一样改主仓目标文件——once 只在每个文件的首次尝试前改一次，always 每次
// 尝试前都改（触发重算耗尽 → main-file-churning）。环境变量未设或取值不是这两个时返回 null，默认行为不变。
function testOnlyMutationHook() {
  const mode = process.env.FLOW_COMET_HANDBACK_TEST_MUTATE;
  if (mode !== 'once' && mode !== 'always') return null;
  let mutations = 0;
  return {
    beforeWrite: ({ file, attempt }) => {
      if (mode === 'once' && attempt !== 1) return;
      mutations += 1;
      fs.appendFileSync(file, '- 外部写者（测试接缝） ' + String(mutations) + '\n');
    },
  };
}

// ---------- 计划：交接前把输入与判据读齐（只读，不写任何文件） ----------

const DEFAULT_BRANCH_PREFIX = 'change/';

// 后续命令（重跑 / 删树 / 恢复建树）是否必须显式带 --branch-prefix：主仓 state 里配的前缀是重跑时的
// 缺省来源；本次生效前缀与它不同时（例如 state 用 feat/、本次显式选了 change/）必须把生效前缀写进命令，
// 否则命令会按 state 的 feat/ 去找另一棵树。自定义前缀照旧始终写出；state 缺失或与缺省一致时省略。
function storedBranchPrefix(mainRoot) {
  if (!isNonEmptyString(mainRoot)) return null;
  const read = readStateAt(mainRoot);
  if (read.state !== null && isNonEmptyString(read.state.branchPrefix)) return read.state.branchPrefix.trim();
  return null;
}

function branchPrefixFlagArgs(mainRoot, branchPrefix) {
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

const FACE_SPECS = Object.freeze([
  { name: 'CONTEXT', kind: 'context' },
  { name: 'LESSONS', kind: 'lessons' },
  { name: 'CHANGELOG', kind: 'changelog' },
]);

function runRetryArgs(changeId, mainRoot, options = {}) {
  const args = ['run', changeId, '--root', mainRoot];
  if (isNonEmptyString(options.tree)) args.push('--tree', options.tree);
  args.push(...branchPrefixFlagArgs(mainRoot, options.branchPrefix));
  return args;
}

function removeTreeCommandArgs(changeId, mainRoot, options = {}) {
  const args = ['remove-tree', changeId, '--root', mainRoot];
  args.push(...branchPrefixFlagArgs(mainRoot, options.branchPrefix));
  args.push('--yes');
  return args;
}

function faceCandidates(name) {
  return ['.specs/' + name + '.md', name + '.md'];
}

// 产品必需面的落点：主仓与树必须是同一种布局（一边 .specs 一边根目录时不猜，停下）。
function resolveFace({ mainRoot, treeRoot, seedDir, name }) {
  const candidates = faceCandidates(name);
  const mainRel = candidates.find((rel) => isFile(path.join(mainRoot, ...rel.split('/')))) ?? null;
  const treeRel = candidates.find((rel) => isFile(path.join(treeRoot, ...rel.split('/')))) ?? null;
  const baseRel = seedDir === null ? null : candidates.find((rel) => isFile(path.join(seedDir, ...rel.split('/')))) ?? null;
  if (mainRel !== null && treeRel !== null && mainRel !== treeRel) {
    return { mismatch: true, mainRel, treeRel, name };
  }
  const rel = mainRel ?? treeRel ?? baseRel;
  if (rel === null) return { mismatch: false, rel: null, name };
  return { mismatch: false, rel, name, baseRel: baseRel === rel ? baseRel : null };
}

function walkFiles(dir) {
  const out = [];
  const walk = (current) => {
    let entries;
    try { entries = fs.readdirSync(current, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) out.push(toPosix(path.relative(dir, full)));
    }
  };
  walk(dir);
  return out;
}

function listDocFiles(mainRoot, treeRoot) {
  const rels = new Set();
  for (const root of [mainRoot, treeRoot]) {
    const dir = path.join(root, 'docs');
    if (!isDirectoryPath(dir)) continue;
    for (const rel of walkFiles(dir)) rels.add('docs/' + rel);
  }
  return [...rels].sort();
}

function expandSeedEntry({ mainRoot, treeRoot, entry }) {
  const raw = String(entry);
  const rel = raw.replace(/\/+$/, '');
  const directoryEntry = raw.endsWith('/');
  const rels = [];
  if (!directoryEntry) {
    for (const root of [mainRoot, treeRoot]) {
      if (isFile(path.join(root, ...rel.split('/')))) { rels.push(rel); break; }
    }
    if (rels.length > 0) return rels;
  }
  for (const root of [mainRoot, treeRoot]) {
    const dir = path.join(root, ...rel.split('/'));
    if (!isDirectoryPath(dir)) continue;
    for (const sub of walkFiles(dir)) rels.push(rel + '/' + sub);
  }
  return [...new Set(rels)];
}

function kindForPath(relativePath) {
  const base = path.posix.basename(relativePath);
  if (base === 'CONTEXT.md') return 'context';
  if (base === 'LESSONS.md') return 'lessons';
  if (base === 'CHANGELOG.md') return 'changelog';
  if (relativePath.startsWith('docs/')) return 'sections';
  return 'lines';
}

// 合并面：产品必需面 + docs + 种子清单「带进并带回」列 + 树里新建的 ADR。
// 每条记下三份来源（种子 / 主仓 / 树）；种子缺面时留给 buildHandbackPlan 用 git 分叉提交补 base：
// 两侧都在的是 base-missing（取不到分叉提交才停），只有一侧在的标出缺 base 交给同一回退分类。
function buildMergePlan({ mainRoot, treeRoot, seedDir, seedList, faces }) {
  const rels = new Map();
  for (const face of faces) rels.set(face.rel, face.kind);
  for (const rel of listDocFiles(mainRoot, treeRoot)) if (!rels.has(rel)) rels.set(rel, 'sections');
  for (const entry of Array.isArray(seedList['in-and-back']) ? seedList['in-and-back'] : []) {
    for (const rel of expandSeedEntry({ mainRoot, treeRoot, entry })) {
      if (isExcludedSeedPath(rel)) continue;
      if (rels.has(rel)) continue;
      rels.set(rel, kindForPath(rel));
    }
  }
  // 树里新建的共享面文件（主仓没有、树有的长期记录）：带回主仓；两份都有的交给 agent 按共享集处理。
  for (const rel of SHARED_FILE_FACE.files) {
    if (rels.has(rel)) continue;
    if (!isFile(path.join(treeRoot, ...rel.split('/')))) continue;
    if (isFile(path.join(mainRoot, ...rel.split('/')))) continue;
    rels.set(rel, kindForPath(rel));
  }
  const adrDir = path.join(treeRoot, '.specs', 'adr');
  if (isDirectoryPath(adrDir)) {
    for (const rel of walkFiles(adrDir)) {
      const target = '.specs/adr/' + rel;
      if (!isFile(path.join(mainRoot, ...target.split('/')))) rels.set(target, 'lines');
    }
  }
  const files = [];
  for (const entry of rels) {
    const rel = entry[0];
    const kind = entry[1];
    const mainFile = path.join(mainRoot, ...rel.split('/'));
    const treeFile = path.join(treeRoot, ...rel.split('/'));
    const baseFile = seedDir === null ? null : path.join(seedDir, ...rel.split('/'));
    const hasMain = isFile(mainFile);
    const hasTree = isFile(treeFile);
    const hasBase = baseFile !== null && isFile(baseFile);
    if (!hasMain && !hasTree) continue;
    if (hasTree && !hasMain) {
      if (!hasBase) {
        files.push({ rel, kind, action: 'tree-only-no-base', mainFile, treeFile, baseFile: null });
        continue;
      }
      files.push({ rel, kind, action: 'main-deleted', mainFile, treeFile, baseFile });
      continue;
    }
    if (hasMain && !hasTree) {
      if (!hasBase) {
        files.push({ rel, kind, action: 'main-only-no-base', mainFile, treeFile, baseFile: null });
        continue;
      }
      files.push({ rel, kind, action: 'tree-deleted', mainFile, treeFile, baseFile });
      continue;
    }
    if (!hasBase) {
      files.push({ rel, kind, action: 'base-missing', mainFile, treeFile, baseFile: null });
      continue;
    }
    files.push({ rel, kind, action: 'merge', mainFile, treeFile, baseFile });
  }
  return files;
}

function treeArchiveCandidates(treeRoot, changeId) {
  const dir = path.join(treeRoot, '.specs', 'archive');
  if (!isDirectoryPath(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((name) => name === changeId || name.endsWith('-' + changeId));
}

function resolveSeedDir(treeRoot, changeId, archiveName) {
  const preArchive = path.join(treeRoot, '.specs', changeId, SEED_DIRNAME);
  if (isDirectoryPath(preArchive)) return preArchive;
  if (isNonEmptyString(archiveName)) {
    const postArchive = path.join(treeRoot, '.specs', 'archive', archiveName, SEED_DIRNAME);
    if (isDirectoryPath(postArchive)) return postArchive;
  }
  return null;
}

function resolveTreeRoot({ mainRoot, branch, explicit, changeId, branchPrefix }) {
  if (isNonEmptyString(explicit)) {
    const root = path.resolve(String(explicit));
    if (!isDirectoryPath(root)) {
      throw stop(HANDBACK_CODES.TREE_MISSING, '指定的树目录不存在：' + root, ['核对 --tree 的路径', '没有树时先按建树命令恢复或重建']);
    }
    return root;
  }
  const worktree = listWorktrees(mainRoot).find((item) => item.branch === branch) ?? null;
  if (worktree === null) {
    const prefixArgs = branchPrefixFlagArgs(mainRoot, branchPrefix).join(' ');
    throw stop(HANDBACK_CODES.TREE_MISSING, '没有登记在分支 ' + branch + ' 上的树', [
      '查看登记：git worktree list',
      '树不存在时先按建树命令恢复：node <技能副本>/scripts/change-tree.mjs create ' + changeId + ' --root ' + quotePath(mainRoot)
        + (prefixArgs === '' ? '' : ' ' + prefixArgs) + ' --resume',
      '已经收尾过（树已删）时不需要再跑交接',
    ]);
  }
  return worktree.path;
}

export async function buildHandbackPlan(options = {}) {
  const mainRoot = path.resolve(String(options.root ?? options.mainRoot ?? process.cwd()));
  const changeId = assertChangeId(options.change ?? options.changeId);
  if (!isRepositoryRoot(mainRoot)) {
    throw stop(HANDBACK_CODES.NOT_A_REPOSITORY, '不是 git 仓库根：' + mainRoot, ['核对 --root 指向主仓仓库根']);
  }
  const prefixSource = isNonEmptyString(options.branchPrefix) ? options.branchPrefix.trim() : ((await readBranchPrefix(mainRoot)) ?? DEFAULT_BRANCH_PREFIX);
  const branchPrefix = normalizeBranchPrefix(prefixSource);
  const branch = treeBranchName(branchPrefix, changeId);
  const treeRoot = resolveTreeRoot({ mainRoot, branch, explicit: options.tree, changeId, branchPrefix });
  const treeState = readStateAt(treeRoot);
  if (treeState.unreadable) {
    throw stop(HANDBACK_CODES.TREE_STATE_UNREADABLE, '树内 state 读不出来：' + stateFilePath(treeRoot), ['先确认该文件内容或从备份恢复，再交接']);
  }
  if (treeState.state === null) {
    throw stop(HANDBACK_CODES.TREE_STATE_MISSING, '树里没有 state：' + stateFilePath(treeRoot), ['这棵树还没有 init 过；建树后先在树里 init，再跑完整个流程']);
  }
  const activeChange = isNonEmptyString(treeState.state.activeChange) ? treeState.state.activeChange.trim() : null;
  // 树根已由分支 + 前缀 + 路径定位，state 只用来核对「这棵树确实是这个 change」。归档出口按设计清空
  // activeChange（flow-comet 回到无活跃状态），所以已跑完并归档的树没有名字可对：认领条件收成
  // 「activeChange 为空 + status=completed + 恰好一份本次 change 的归档目录」三者同时成立——后两项
  // 在下面就位（CHANGE_NOT_FINISHED / ARCHIVE_MISSING / ARCHIVE_AMBIGUOUS），不另造停因。
  const archives = treeArchiveCandidates(treeRoot, changeId);
  if (activeChange !== null && activeChange !== changeId) {
    throw stop(HANDBACK_CODES.TREE_STATE_MISMATCH, '树里 state 的 change 是 ' + String(activeChange) + '，与本次 ' + changeId + ' 不一致——只有 activeChange 为空、status 为 completed 且恰好一份归档目录的树才按同一 change 认领', ['核对这棵树属于哪个 change：node <技能副本>/scripts/workflow-state.mjs status']);
  }
  if (treeState.state.status !== 'completed') {
    throw stop(HANDBACK_CODES.CHANGE_NOT_FINISHED, '树里的 change 还没跑完（status=' + String(treeState.state.status) + '）——先完成归档再交接', ['继续在树里跑到 archive 出口', '归档通过、档案已搬进树的归档目录后再跑交接']);
  }
  if (archives.length === 0) {
    throw stop(HANDBACK_CODES.ARCHIVE_MISSING, '树里找不到归档目录（.specs/archive/<日期>-' + changeId + '）', ['先在树里完成 archive 的搬目录步骤', '归档目录名按日期前缀 + change id']);
  }
  if (archives.length > 1) {
    throw stop(HANDBACK_CODES.ARCHIVE_AMBIGUOUS, '树里有多份归档目录同名匹配：' + archives.join('、'), ['只保留本次 change 的那一份（或手工改名）后重跑', '不猜用哪一份']);
  }
  const archiveName = archives[0];
  const treeArchiveDir = path.join(treeRoot, '.specs', 'archive', archiveName);
  const mainArchiveDir = path.join(mainRoot, '.specs', 'archive', archiveName);
  // 重跑的进度锚在 journal：已完成的续编步带着首跑的映射，归档复制那一步带着已复制的目标。
  // 这里只读（journal 形态问题由执行侧按 JOURNAL_INCOMPLETE 停下，不在计划里猜）。
  const journalRead = await readJournal({ treeRoot, mainRoot, change: changeId });
  const priorRenumber = journalRead.journal === null ? null : completedStep(journalRead.journal, 'renumber');
  const priorMapping = priorRenumber === null ? null : ((priorRenumber.detail ?? {}).mapping ?? null);
  if (pathExists(mainArchiveDir)) {
    // 重跑形态：上一趟已经把归档复制过来（journal 里记着这一份），本次只做复算与复用；
    // 没有这条记录时按「主仓已有同名目录」停下，不覆盖。
    const prior = journalRead.journal === null ? null : completedStep(journalRead.journal, 'archive-copy');
    const priorTarget = prior === null ? '' : String((prior.detail ?? {}).target ?? '');
    if (priorTarget === '' || !samePath(priorTarget, mainArchiveDir)) {
      throw stop(HANDBACK_CODES.ARCHIVE_EXISTS, '主仓已有同名归档目录：' + mainArchiveDir, ['核对主仓里那份是否已经是本次交回的档案', '是别的 change 时改名或另处理，本脚本不覆盖既有归档']);
    }
  }
  const seedDir = resolveSeedDir(treeRoot, changeId, archiveName);
  if (seedDir === null) {
    throw stop(HANDBACK_CODES.SEED_MISSING, '树的归档目录里没有种子快照（.seed）——三方合并没有 base', [
      '种子快照是建树时留下的，随归档搬目录一起进归档目录：' + path.join(treeArchiveDir, SEED_DIRNAME),
      '缺失时无法判断主仓与树各自改了什么；不要手工覆盖主仓文件，先找回快照或改为人工比对',
    ]);
  }
  const seedRead = await readSeedList(mainRoot);
  if (seedRead.problems.length > 0) {
    throw stop(HANDBACK_CODES.SEED_LIST_PROBLEM, '种子清单读不出来：' + String(seedRead.problems[0].message ?? seedRead.problems[0]), [
      '种子清单在主仓 .flow-comet/change-seed-list.json',
      '清单缺失或损坏时不猜共享面：先修好清单（或重建它）再交接',
    ]);
  }
  const faces = [];
  for (const spec of FACE_SPECS) {
    const resolved = resolveFace({ mainRoot, treeRoot, seedDir, name: spec.name });
    if (resolved.mismatch) {
      throw stop(HANDBACK_CODES.LAYOUT_MISMATCH, spec.name + ' 在主仓与树的落点不一致（主仓 ' + resolved.mainRel + ' / 树 ' + resolved.treeRel + '）', [
        '两边的布局必须一致才合并；先对齐落点（移动其中一份）再重跑',
        '不猜哪一份是对的',
      ]);
    }
    if (resolved.rel === null) continue;
    faces.push({
      name: spec.name,
      kind: spec.kind,
      rel: resolved.rel,
      file: path.join(mainRoot, ...resolved.rel.split('/')),
      baseFile: resolved.baseRel === null ? null : path.join(seedDir, ...resolved.baseRel.split('/')),
    });
  }
  const treeHead = gitText(['rev-parse', 'HEAD'], treeRoot).trim();
  const mainHead = gitText(['rev-parse', 'HEAD'], mainRoot).trim();
  const mergePlan = buildMergePlan({ mainRoot, treeRoot, seedDir, seedList: seedRead.list, faces });
  // 种子快照只收主仓被忽略的面：项目跟踪 .specs 时，共享面文件根本不进种子。缺 base 时退到 git 的三方
  // 基点（主仓 HEAD 与树 HEAD 的分叉提交）——它就是树开始时主仓的那一份。两侧都在的取不到才停手；
  // 只有一侧在的先看分叉提交里有没有：有则按分叉提交比较（单侧未改删除生效 / 改过则删除对编辑冲突），
  // 没有则是单侧新建（树侧新建照常带回，主仓单独新增保持原样）。
  let gitBase = null;
  const needsGitBase = mergePlan.some((file) => file.action === 'base-missing'
    || file.action === 'tree-only-no-base' || file.action === 'main-only-no-base');
  if (needsGitBase) {
    const commit = mergeBaseCommit({ mainRoot, treeRoot, mainHead, treeHead });
    const unresolved = [];
    const used = [];
    const inspectBase = (rel) => (commit === null
      ? { status: 'error', message: 'missing merge-base commit' }
      : inspectGitMergeBaseEntry({ repoRoot: mainRoot, commit, rel }));
    for (const file of mergePlan) {
      if (file.action === 'base-missing') {
        const entry = inspectBase(file.rel);
        if (entry.status !== 'present') { unresolved.push(file.rel); continue; }
        file.action = 'merge';
        file.baseBytes = entry.bytes;
        used.push(file.rel);
        continue;
      }
      if (file.action === 'tree-only-no-base') {
        const entry = inspectBase(file.rel);
        if (entry.status === 'error') { unresolved.push(file.rel); continue; }
        if (entry.status === 'absent') { file.action = 'create'; continue; }
        file.action = 'main-deleted';
        file.baseBytes = entry.bytes;
        used.push(file.rel);
        continue;
      }
      if (file.action === 'main-only-no-base') {
        const entry = inspectBase(file.rel);
        if (entry.status === 'error') { unresolved.push(file.rel); continue; }
        if (entry.status === 'absent') { file.action = 'untouched'; continue; }
        file.action = 'tree-deleted';
        file.baseBytes = entry.bytes;
        used.push(file.rel);
      }
    }
    if (unresolved.length > 0) {
      throw stop(HANDBACK_CODES.MERGE_BASE_MISSING, '这些文件缺少可判定的三方基点，无法判断谁改了什么：' + unresolved.join('、') + '；git 的三方基点也取不到（主仓与树不在同一个仓库、分叉提交读取失败，或无法确认文件在该提交里的有无）', [
        '把建树时主仓的该文件版本放进树的种子快照（' + path.join(seedDir, '<相对路径>') + '）后重跑',
        '或人工合并后把主仓文件对齐，再重跑',
      ]);
    }
    for (let index = mergePlan.length - 1; index >= 0; index -= 1) {
      if (mergePlan[index].action === 'untouched') mergePlan.splice(index, 1);
    }
    if (used.length > 0) gitBase = { commit, files: used };
  }
  for (const face of faces) {
    const resolved = mergePlan.find((entry) => entry.rel === face.rel);
    if (resolved !== undefined && Buffer.isBuffer(resolved.baseBytes)) face.baseBytes = resolved.baseBytes;
  }
  const lessonsFace = faces.find((face) => face.kind === 'lessons') ?? null;
  const renumber = planLessonRenumber({
    mainLessons: lessonsFace === null ? '' : (readTextIfExists(lessonsFace.file) ?? ''),
    treeLessons: lessonsFace === null ? '' : (readTextIfExists(path.join(treeRoot, ...lessonsFace.rel.split('/'))) ?? ''),
    // 续编与合共用同一份 base：种子优先，缺面时用上面的 git 基点（两者不同会让「哪些条目是新的」与
    // 三方合并各按一套判据）。
    baseLessons: lessonsFace === null ? ''
      : lessonsFace.baseFile !== null ? (readTextIfExists(lessonsFace.baseFile) ?? '')
        : (Buffer.isBuffer(lessonsFace.baseBytes) ? lessonsFace.baseBytes.toString('utf8') : ''),
    priorMapping: Array.isArray(priorMapping) ? priorMapping : null,
  });
  if (!renumber.ok) {
    throw stop(HANDBACK_CODES.LESSONS_NUMBERING, 'LESSONS 编号不可续编：' + renumber.problems.join('；'), [
      '先修主仓或树里 LESSONS 的编号（连续、无重复），再重跑交接',
      '本脚本不手改编号，也不接受编号重复',
    ]);
  }
  return {
    changeId,
    mainRoot,
    treeRoot,
    branch,
    branchPrefix,
    treeHead,
    mainHead,
    archiveName,
    treeArchiveDir,
    mainArchiveDir,
    seedDir,
    seedList: seedRead.list,
    seedListFile: seedRead.file,
    faces,
    mergePlan,
    renumber,
    gitBase,
  };
}

// ---------- 归档复制：目录名与结构不变；种子快照不进主仓归档 ----------

export async function copyArchive(options = {}) {
  const source = path.resolve(String(options.treeArchiveDir ?? ''));
  const target = path.resolve(String(options.mainArchiveDir ?? ''));
  const name = path.basename(target);
  if (!isDirectoryPath(source)) {
    throw stop(HANDBACK_CODES.ARCHIVE_MISSING, '树的归档目录不存在：' + source, ['先在树里完成 archive 的搬目录步骤']);
  }
  if (pathExists(target)) {
    throw stop(HANDBACK_CODES.ARCHIVE_EXISTS, '主仓已有同名归档目录：' + target, ['核对后由用户决定是否手工处理；本脚本不覆盖既有归档']);
  }
  const files = [];
  let bytes = 0;
  let skippedSeed = 0;
  const walkTo = (stagingDir) => {
    const walk = (current, relBase) => {
      for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
        const from = path.join(current, entry.name);
        const rel = relBase === '' ? entry.name : relBase + '/' + entry.name;
        if (entry.isDirectory()) {
          if (entry.name === SEED_DIRNAME) { skippedSeed += 1; continue; }
          walk(from, rel);
          continue;
        }
        if (!entry.isFile()) continue;
        const to = path.join(stagingDir, ...rel.split('/'));
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.copyFileSync(from, to);
        const size = fs.statSync(from).size;
        bytes += size;
        files.push({ rel, sha256: sha256File(to), bytes: size });
      }
    };
    walk(source, '');
  };
  // 先在暂存目录里铺完，再一次改名为目标：中途失败不会留下半份归档（目标名一旦出现就代表完整）。
  const staging = target + '.partial-' + String(process.pid);
  if (pathExists(staging)) fs.rmSync(staging, { recursive: true, force: true });
  fs.mkdirSync(staging, { recursive: true });
  try {
    walkTo(staging);
  } catch (error) {
    fs.rmSync(staging, { recursive: true, force: true });
    throw error;
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  try {
    fs.renameSync(staging, target);
  } catch {
    fs.rmSync(staging, { recursive: true, force: true });
    throw stop(HANDBACK_CODES.CHECKSUM_MISMATCH, '归档复制落位失败（目标可能在复制期间被创建）：' + target, ['核对主仓里是否已有同名目录', '确认后清理或改名，再重跑']);
  }
  return { name, source, target, files, fileCount: files.length, bytes, skippedSeed };
}

export function verifyCopiedFiles(detail = {}) {
  const problems = [];
  for (const file of Array.isArray(detail.files) ? detail.files : []) {
    const target = path.join(String(detail.target ?? ''), ...String(file.rel).split('/'));
    const bytes = readBytesIfExists(target);
    if (bytes === null) { problems.push('复制的文件不见了：' + file.rel); continue; }
    const actual = createHash('sha256').update(bytes).digest('hex');
    if (actual !== file.sha256) problems.push('复制后内容变了：' + file.rel);
  }
  return { ok: problems.length === 0, problems };
}

// ---------- 合并执行：先全部算完再写（有冲突就一个文件都不写） ----------

function isBinaryBuffer(buffer) {
  if (!Buffer.isBuffer(buffer)) return false;
  const limit = Math.min(buffer.length, 8000);
  for (let index = 0; index < limit; index += 1) if (buffer[index] === 0) return true;
  return false;
}

function sha256Buffer(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

// 单侧删除的基线比较：字节一致即未改；文本文件容忍仅行尾形态不同（与三方合并按行判定的口径一致），
// 二进制文件只认字节一致。
function matchesDeletionBase(surviving, base) {
  if (Buffer.compare(surviving, base) === 0) return true;
  if (isBinaryBuffer(surviving) || isBinaryBuffer(base)) return false;
  const left = decodeText(surviving.toString('utf8'));
  const right = decodeText(base.toString('utf8'));
  return left.bom === right.bom && left.lines.length === right.lines.length
    && left.lines.every((line, index) => line === right.lines[index]);
}

export async function applyMergePlan(options = {}) {
  const plan = options.plan ?? {};
  const files = Array.isArray(plan.mergePlan) ? plan.mergePlan : [];
  const hooks = options.hooks ?? null;
  const results = [];
  const conflicts = [];
  const pending = [];
  for (const file of files) {
    if (file.action === 'create') {
      if (pathExists(file.mainFile)) {
        conflicts.push({ rel: file.rel, kind: 'main-appeared', keys: [file.rel], base: '', main: '<主仓在计划之后出现了这个文件>', tree: '' });
        continue;
      }
      const bytes = fs.readFileSync(file.treeFile);
      pending.push({ file, action: 'create', bytes });
      continue;
    }
    if (file.action === 'main-deleted') {
      // 主仓删了、树里还在：树与基线一致时以主仓删除为准（不重建）；树也改过则删除与编辑冲突。
      const treeBytes = fs.readFileSync(file.treeFile);
      const baseBytes = Buffer.isBuffer(file.baseBytes) ? file.baseBytes : fs.readFileSync(file.baseFile);
      if (!matchesDeletionBase(treeBytes, baseBytes)) {
        conflicts.push({ rel: file.rel, kind: 'delete-vs-edit', keys: [file.rel], base: '<种子基线>', main: '<主仓已删除>', tree: '<树侧已修改>' });
        continue;
      }
      results.push({ rel: file.rel, action: 'unchanged' });
      continue;
    }
    if (file.action === 'tree-deleted') {
      // 树删了、主仓还在：主仓与基线一致时安全删除；主仓也改过则删除与编辑冲突。
      const mainBytes = fs.readFileSync(file.mainFile);
      const baseBytes = Buffer.isBuffer(file.baseBytes) ? file.baseBytes : fs.readFileSync(file.baseFile);
      if (!matchesDeletionBase(mainBytes, baseBytes)) {
        conflicts.push({ rel: file.rel, kind: 'delete-vs-edit', keys: [file.rel], base: '<种子基线>', main: '<主仓已修改>', tree: '<树侧已删除>' });
        continue;
      }
      pending.push({ file, action: 'delete', expectedSha: sha256Buffer(mainBytes) });
      continue;
    }
    const mainBytes = fs.readFileSync(file.mainFile);
    const treeBytes = fs.readFileSync(file.treeFile);
    // base 的两条来路：种子快照里的那份文件，或计划阶段从 git 分叉提交取到的字节（种子缺这一面时）。
    const baseBytes = Buffer.isBuffer(file.baseBytes) ? file.baseBytes : fs.readFileSync(file.baseFile);
    if (isBinaryBuffer(mainBytes) || isBinaryBuffer(treeBytes) || isBinaryBuffer(baseBytes)) {
      if (Buffer.compare(mainBytes, treeBytes) === 0) { results.push({ rel: file.rel, action: 'unchanged', binary: true }); continue; }
      if (Buffer.compare(mainBytes, baseBytes) === 0) { pending.push({ file, action: 'binary-write', bytes: treeBytes, expectedSha: sha256Buffer(mainBytes) }); continue; }
      if (Buffer.compare(treeBytes, baseBytes) === 0) { results.push({ rel: file.rel, action: 'unchanged', binary: true }); continue; }
      conflicts.push({ rel: file.rel, kind: 'binary', keys: [file.rel], base: '<二进制>', main: '<二进制>', tree: '<二进制>' });
      continue;
    }
    const mainText = mainBytes.toString('utf8');
    const treeText = treeBytes.toString('utf8');
    const baseText = baseBytes.toString('utf8');
    const merged = mergeThreeWay({ base: baseText, main: mainText, tree: treeText, kind: file.kind });
    if (!merged.ok) {
      for (const conflict of merged.conflicts) conflicts.push({ rel: file.rel, kind: conflict.kind, keys: conflict.keys, base: conflict.base, main: conflict.main, tree: conflict.tree });
      continue;
    }
    if (!merged.changed) { results.push({ rel: file.rel, action: 'unchanged' }); continue; }
    pending.push({ file, action: 'merge', text: merged.text, expectedSha: sha256Buffer(mainBytes), baseText, treeText });
  }
  if (conflicts.length > 0) return { ok: false, conflicts, files: results, written: [] };
  const writtenRels = () => results.filter((row) => row.action === 'updated' || row.action === 'created' || row.action === 'deleted').map((row) => row.rel);
  for (const item of pending) {
    if (item.action === 'create') {
      fs.mkdirSync(path.dirname(item.file.mainFile), { recursive: true });
      await fsp.writeFile(item.file.mainFile, item.bytes);
      results.push({ rel: item.file.rel, action: 'created', sha256: sha256Buffer(item.bytes), bytes: item.bytes.length });
      continue;
    }
    if (item.action === 'binary-write') {
      const currentSha = isFile(item.file.mainFile) ? sha256File(item.file.mainFile) : null;
      if (currentSha !== item.expectedSha) {
        return { ok: false, conflicts: [{ rel: item.file.rel, kind: 'main-changed', keys: [item.file.rel] }], files: results, written: writtenRels() };
      }
      await fsp.writeFile(item.file.mainFile, item.bytes);
      results.push({ rel: item.file.rel, action: 'updated', sha256: sha256Buffer(item.bytes), binary: true });
      continue;
    }
    if (item.action === 'delete') {
      const removed = await deleteGuardedFile({ file: item.file.mainFile, rel: item.file.rel, expectedSha: item.expectedSha });
      if (!removed.ok) {
        const conflictRows = Array.isArray(removed.conflicts) && removed.conflicts.length > 0
          ? removed.conflicts.map((conflict) => ({ rel: item.file.rel, kind: conflict.kind, keys: conflict.keys }))
          : [{ rel: item.file.rel, kind: 'main-changed', keys: [item.file.rel] }];
        return { ok: false, conflicts: conflictRows, files: results, written: writtenRels(), code: removed.code };
      }
      results.push({ rel: item.file.rel, action: 'deleted', sha256: null });
      continue;
    }
    const guard = await writeGuardedFile({
      file: item.file.mainFile,
      content: item.text,
      expectedSha: item.expectedSha,
      compute: (current) => mergeThreeWay({ base: item.baseText, main: current, tree: item.treeText, kind: item.file.kind }),
      beforeWrite: hooks && typeof hooks.beforeWrite === 'function' ? hooks.beforeWrite : null,
    });
    if (!guard.ok) {
      const keys = guard.conflicts && guard.conflicts.length > 0 ? guard.conflicts[0].keys : [item.file.rel];
      return {
        ok: false,
        conflicts: guard.code === HANDBACK_CODES.MERGE_CONFLICT
          ? guard.conflicts.map((conflict) => ({ rel: item.file.rel, kind: conflict.kind, keys: conflict.keys, base: conflict.base, main: conflict.main, tree: conflict.tree }))
          : [{ rel: item.file.rel, kind: 'main-changed', keys }],
        files: results,
        written: writtenRels(),
        code: guard.code,
      };
    }
    results.push({ rel: item.file.rel, action: guard.written ? 'updated' : 'unchanged', sha256: guard.sha ?? null });
  }
  return { ok: true, conflicts: [], files: results, written: writtenRels() };
}

// ---------- 清单、交付与失败报文 ----------

export function deliveryPlan(options = {}) {
  const mainRoot = path.resolve(String(options.mainRoot ?? ''));
  const branch = String(options.branch ?? '');
  const locals = listBranches(mainRoot, 'refs/heads');
  const remotes = listBranches(mainRoot, 'refs/remotes');
  const originHead = gitText(['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], mainRoot).trim();
  const base = resolveArchiveMergeBase({ originHead, localBranches: locals, remoteBranches: remotes, currentBranch: branch });
  const resolvedBase = base === null ? null : base.base;
  // PR 的目标分支必须与特性分支不同：解析器在判不出默认分支时会回退成当前分支（归档门的
  // 告警抑制语义保持不变，这里只在交付计划里拒收同分支目标，留给用户选目标分支）。
  const baseName = resolvedBase !== null && resolvedBase !== branch ? resolvedBase : null;
  const commands = ['git push -u origin ' + branch];
  if (baseName !== null) {
    commands.push('gh pr create --base ' + baseName + ' --head ' + branch + ' --title "<type>(<scope>): <subject>" --body "<本次 change 的摘要>"');
  }
  return {
    branch,
    base: baseName,
    prTarget: baseName,
    mergeMode: 'squash',
    commands,
    branchKept: true,
    note: baseName === null
      ? '推送与建 PR 是交付动作，由 agent 在用户确认后执行；未能解析出与分支不同的默认分支，请用户选择 PR 目标分支后再建 PR；删树后分支与提交仍保留'
      : '推送与建 PR 是交付动作，由 agent 在用户确认后执行；删树后分支与提交仍保留',
  };
}

function gitStatusLines(root) {
  const result = callGit(['status', '--porcelain'], { cwd: root, allowFail: true });
  if (!result.ok) return ['<git status 不可用>'];
  return result.stdout.split('\n').map((line) => line.replace(/\s+$/, '')).filter((line) => line !== '');
}

// 归档遗留清单没被改的证据：拿备份里那份（合并前的树）与现在的树比；没有备份副本时只记录当前值。
function describeArchiveKi({ plan, backupDir }) {
  const treeFile = path.join(plan.treeArchiveDir, KNOWN_ISSUES_NAME);
  const current = isFile(treeFile) ? sha256File(treeFile) : null;
  const backupFile = backupDir === null || backupDir === undefined
    ? null
    : path.join(backupDir, 'tree', '.specs', 'archive', plan.archiveName, KNOWN_ISSUES_NAME);
  const before = backupFile !== null && isFile(backupFile) ? sha256File(backupFile) : current;
  return {
    rel: ARCHIVE_DIR_RELATIVE + '/' + plan.archiveName + '/' + KNOWN_ISSUES_NAME,
    path: treeFile,
    before,
    after: current,
    compared: backupFile !== null && isFile(backupFile),
    unchanged: before === current,
  };
}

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

// ---------- 执行：六个机械步骤，失败即停、按 journal 重跑 ----------

export async function runHandback(options = {}) {
  const mainRoot = path.resolve(String(options.root ?? options.mainRoot ?? process.cwd()));
  const changeId = assertChangeId(options.change ?? options.changeId);
  const requestedTree = isNonEmptyString(options.tree) ? path.resolve(String(options.tree)) : null;
  let fallbackPrefix = null;
  if (isNonEmptyString(options.branchPrefix)) {
    try { fallbackPrefix = normalizeBranchPrefix(options.branchPrefix); } catch { fallbackPrefix = null; }
  }
  if (fallbackPrefix === null) {
    const storedPrefix = await readBranchPrefix(mainRoot);
    if (isNonEmptyString(storedPrefix)) {
      try { fallbackPrefix = normalizeBranchPrefix(storedPrefix); } catch { fallbackPrefix = null; }
    }
  }
  const result = {
    status: 'stopped',
    code: null,
    message: null,
    recovery: [],
    exitCode: 2,
    changeId,
    mainRoot,
    treeRoot: null,
    branch: null,
    branchPrefix: null,
    treeHead: null,
    backup: null,
    archive: null,
    merge: null,
    renumber: null,
    lessons: null,
    gitBase: null,
    archiveKi: null,
    gitStatus: null,
    delivery: null,
    checklist: null,
    journal: null,
    conflicts: [],
    lastCompleted: null,
    nextCommand: null,
    deleteTree: null,
  };
  let journal = null;
  let treeRoot = null;
  const saveJournal = async (id, status, detail = {}) => {
    journal = stepRecord(journal, id, status, detail);
    const written = await writeJournal({ root: treeRoot ?? mainRoot, journal });
    journal = written.journal;
    result.journal = { journal, file: written.file };
    result.lastCompleted = journal.lastCompleted;
  };
  const finishStop = (error) => {
    const known = error instanceof HandbackStop;
    result.status = 'stopped';
    result.exitCode = known ? 2 : 1;
    result.code = known ? error.code : 'unexpected-error';
    result.message = known ? error.message : String((error && error.message) || error);
    result.recovery = known ? error.recovery : ['这是意外错误（不是判定结果）：先看报文与 journal，再决定下一步'];
    if (!isNonEmptyString(result.branchPrefix) && fallbackPrefix !== null) result.branchPrefix = fallbackPrefix;
    result.nextCommand = rerunCommand(runRetryArgs(changeId, mainRoot, { tree: requestedTree, branchPrefix: result.branchPrefix }));
    result.checklist = buildChecklist(result);
    return result;
  };
  try {
    const plan = await buildHandbackPlan({
      root: mainRoot,
      change: changeId,
      tree: options.tree,
      branchPrefix: options.branchPrefix,
    });
    treeRoot = plan.treeRoot;
    result.treeRoot = treeRoot;
    result.branch = plan.branch;
    result.branchPrefix = plan.branchPrefix;
    result.treeHead = plan.treeHead;
    result.gitBase = plan.gitBase;
    const existing = await readJournal({ treeRoot, mainRoot, change: changeId });
    if (existing.problems.length > 0) {
      throw stop(HANDBACK_CODES.JOURNAL_INCOMPLETE, '交接日志读不出来：' + existing.problems[0], ['把它修成合法 JSON，或删掉后重跑（journal 只是进度锚）']);
    }
    journal = existing.journal ?? createJournal({ change: changeId, mainRoot, treeRoot });
    journal = { ...journal, mainRoot, treeRoot };
    await saveJournal('preflight', 'completed', {
      treeRoot,
      mainRoot,
      archive: plan.archiveName,
      mergeFiles: plan.mergePlan.length,
      mapping: plan.renumber.mapping,
    });

    // 备份：任何机械改写之前的起点；已存在且校验通过就复用，不重复写。
    const priorBackup = completedStep(journal, 'backup');
    const priorBackupDir = priorBackup !== null && priorBackup.detail ? String(priorBackup.detail.dir ?? '') : '';
    if (priorBackup !== null && priorBackupDir !== '' && isDirectoryPath(priorBackupDir)) {
      const verified = verifyBackup(priorBackupDir);
      if (!verified.ok) {
        throw stop(HANDBACK_CODES.CHECKSUM_MISMATCH, '已完成的备份本次复算不一致：' + String(verified.problems[0] ?? ''), [
          '不要继续合并；先检查备份目录与磁盘状态',
          '核对备份文件未被改动后重跑（本脚本不覆盖既有备份）',
        ]);
      }
      const recordedSha = isNonEmptyString(priorBackup.detail.checksumsSha) ? priorBackup.detail.checksumsSha : null;
      const manifestFile = path.join(path.resolve(priorBackupDir), 'CHECKSUMS.txt');
      const manifestSha = isFile(manifestFile) ? sha256File(manifestFile) : null;
      if (recordedSha === null || manifestSha === null || manifestSha !== recordedSha) {
        throw stop(HANDBACK_CODES.CHECKSUM_MISMATCH, recordedSha === null
          ? '已完成备份的 journal 缺校验清单摘要，无法确认可复用：' + priorBackupDir
          : '已完成备份的校验清单摘要与 journal 记录不一致：' + priorBackupDir, [
          '不要继续合并；先检查备份目录与磁盘状态',
          '核对备份未被截断或改动后重跑（本脚本不覆盖既有备份）',
        ]);
      }
      result.backup = { ...priorBackup.detail, verified: true, reused: true };
    } else {
      try {
        const backup = await createBackup({
          mainRoot,
          treeRoot,
          changeId,
          mainFiles: plan.faces.map((face) => ({ rel: face.rel, file: face.file })),
          mapping: plan.renumber.mapping,
          branch: plan.branch,
          branchPrefix: plan.branchPrefix,
          treeHead: plan.treeHead,
          mainHead: plan.mainHead,
          seedListFile: plan.seedListFile,
        });
        await saveJournal('backup', 'completed', backup);
        result.backup = backup;
      } catch (error) {
        await saveJournal('backup', 'failed', {});
        throw error;
      }
    }

    // 改号：先改树（含归档副本与 CHANGELOG 的引用），再复制归档与合并，这样复制出去的档案也带新号。
    // 重跑时树里的条目已经改过号，本轮计划算不出映射——有效映射由 journal 里已完成的续编步给回
    // （plan.renumber.reused）。复用时不重写 journal：否则清单与引擎 CLOSE-OUT 会把已经发生的
    // 改号说成「无编号映射」。真实推进只落盘本轮的增量（旧号已不在树里，链式映射的旧段不再改）。
    const priorRenumber = completedStep(journal, 'renumber');
    if (plan.renumber.reused !== true) {
      try {
        const applied = await applyLessonRenumber({ treeRoot, changeId, mapping: plan.renumber.freshMapping, seedList: plan.seedList });
        await saveJournal('renumber', 'completed', { ...applied, mapping: plan.renumber.mapping });
        result.renumber = { ...plan.renumber, applied };
      } catch (error) {
        await saveJournal('renumber', 'failed', {});
        throw error;
      }
    } else {
      result.renumber = {
        ...plan.renumber,
        applied: priorRenumber === null ? null : (priorRenumber.detail ?? {}),
        reused: true,
      };
    }

    // 归档复制：同名目录先停下；已完成的重跑时复算校验和，对不上就停。
    const priorArchive = completedStep(journal, 'archive-copy');
    if (priorArchive !== null && priorArchive.detail && isDirectoryPath(String(priorArchive.detail.target ?? ''))) {
      const check = verifyCopiedFiles(priorArchive.detail);
      if (!check.ok) {
        throw stop(HANDBACK_CODES.CHECKSUM_MISMATCH, '已复制的归档本次复算不一致：' + check.problems[0], ['把主仓那份归档与树的归档分开处理后重跑；本脚本不覆盖既有归档']);
      }
      result.archive = { ...priorArchive.detail, reused: true };
    } else {
      try {
        const copied = await copyArchive({ treeArchiveDir: plan.treeArchiveDir, mainArchiveDir: plan.mainArchiveDir });
        await saveJournal('archive-copy', 'completed', copied);
        result.archive = copied;
      } catch (error) {
        await saveJournal('archive-copy', 'failed', {});
        throw error;
      }
    }

    // 合并：先全部算完再写；有冲突一个文件都不写。
    const priorMerge = completedStep(journal, 'merge');
    if (priorMerge === null) {
      // 显式传入的 hooks 优先；未传时只有测试专用环境变量会提供 beforeWrite（默认 null）。
      const mergeHooks = options.hooks ?? testOnlyMutationHook();
      const merged = await applyMergePlan({ plan, hooks: mergeHooks });
      if (!merged.ok) {
        result.conflicts = merged.conflicts;
        result.merge = { files: merged.files, written: merged.written, reused: false };
        await saveJournal('merge', 'failed', { conflicts: merged.conflicts, written: merged.written });
        if (merged.code === HANDBACK_CODES.MAIN_CHANGING) {
          const written = Array.isArray(merged.written) ? merged.written : [];
          const partialNote = written.length > 0 ? '（已写入：' + written.join('、') + '）' : '';
          const recovery = [
            '等另一个写者停下来（或确认它已写完）后重跑',
            '重跑会复用已完成的备份与归档复制，不重复做',
          ];
          if (written.length > 0) recovery.push('已写入的面不会被回滚；重跑从断点继续：' + written.join('、'));
          throw stop(HANDBACK_CODES.MAIN_CHANGING, '主仓文件被并发反复改写或占用，停下不写：' + merged.conflicts.map((row) => row.rel).join('、') + partialNote, recovery);
        }
        throw stop(HANDBACK_CODES.MERGE_CONFLICT, '同一行 / 同一条 / 同一个 key 被两边都改过，停下不写：' + merged.conflicts.map((row) => row.rel).join('、'), [
          '先看报文里的冲突文件与 key，把该处对齐（或把树里那份改成主仓的形态）后重跑',
          '重跑会复用已完成的备份与归档复制，不重复做；不要整文件覆盖主仓，也不要跳过校验',
        ]);
      }
      const lessonsFace = plan.faces.find((face) => face.kind === 'lessons') ?? null;
      if (lessonsFace !== null) {
        const check = validateLessonsNumbering(readTextIfExists(lessonsFace.file) ?? '');
        if (!check.ok) {
          await saveJournal('merge', 'failed', { numbering: check.problems });
          throw stop(HANDBACK_CODES.LESSONS_NUMBERING, '合并后主仓 LESSONS 编号不合法：' + check.problems[0], ['按编号规则修复主仓 LESSONS 后重跑', '本脚本不手改编号']);
        }
        result.lessons = { ...plan.renumber, after: check.max };
      }
      await saveJournal('merge', 'completed', { files: merged.files, written: merged.written });
      result.merge = merged;
    } else {
      result.merge = { ...(priorMerge.detail ?? {}), reused: true };
    }

    // 清单：只读聚合（搬回 / 备份 / git status / 映射 / 冲突 / 归档遗留清单）。
    result.gitStatus = { tree: gitStatusLines(treeRoot), main: gitStatusLines(mainRoot) };
    result.archiveKi = describeArchiveKi({ plan, backupDir: result.backup ? result.backup.dir : null });
    result.delivery = deliveryPlan({ mainRoot, branch: plan.branch });
    result.checklist = buildChecklist(result);
    await saveJournal('checklist', 'completed', { mapping: result.renumber.mapping, conflicts: 0 });
    result.status = 'completed';
    result.exitCode = 0;
    result.code = null;
    result.message = '收尾的机械部分已完成；删树需要用户确认';
    result.nextCommand = rerunCommand(removeTreeCommandArgs(changeId, mainRoot, { branchPrefix: plan.branchPrefix }));
    if (options.deleteTree === true) {
      const removed = await removeHandbackTree({ root: mainRoot, change: changeId, branchPrefix: plan.branchPrefix, yes: true });
      result.deleteTree = removed;
      if (removed.status !== 'removed') {
        result.status = 'stopped';
        result.exitCode = 2;
        result.code = removed.code;
        result.message = removed.message;
        result.recovery = removed.recovery ?? [];
      }
    }
    result.checklist = buildChecklist(result);
    return result;
  } catch (error) {
    return finishStop(error);
  }
}

// 删树：必须在收尾清单完成之后，且要显式确认；分支与提交保留（删树只删目录）。
export async function removeHandbackTree(options = {}) {
  const mainRoot = path.resolve(String(options.root ?? options.mainRoot ?? process.cwd()));
  const changeId = assertChangeId(options.change ?? options.changeId);
  const prefixSource = isNonEmptyString(options.branchPrefix) ? options.branchPrefix.trim() : ((await readBranchPrefix(mainRoot)) ?? DEFAULT_BRANCH_PREFIX);
  const branchPrefix = normalizeBranchPrefix(prefixSource);
  const branch = treeBranchName(branchPrefix, changeId);
  const base = {
    status: 'stopped',
    code: null,
    message: null,
    recovery: [],
    projectRoot: mainRoot,
    changeId,
    branch,
    branchPrefix,
    treePath: null,
    branchKept: null,
  };
  if (options.yes !== true) {
    return {
      ...base,
      code: HANDBACK_CODES.CONFIRMATION_REQUIRED,
      message: '删树是不可逆动作：分支与提交保留，树目录与其中未交回的内容会消失',
      recovery: [
        '先确认收尾清单（搬回 / 备份 / git status / 映射 / 冲突 / 归档遗留清单未改）',
        '确认后执行：' + rerunCommand(removeTreeCommandArgs(changeId, mainRoot, { branchPrefix })),
      ],
    };
  }
  const worktree = listWorktrees(mainRoot).find((item) => item.branch === branch) ?? null;
  if (worktree === null) {
    return {
      ...base,
      code: HANDBACK_CODES.TREE_MISSING,
      message: '没有登记在分支 ' + branch + ' 上的树（可能已经删过）',
      recovery: ['查看登记：git worktree list'],
    };
  }
  const journalRead = await readJournal({ treeRoot: worktree.path, mainRoot, change: changeId });
  if (journalRead.problems.length > 0) {
    return { ...base, treePath: worktree.path, code: HANDBACK_CODES.JOURNAL_INCOMPLETE, message: '交接日志读不出来：' + journalRead.problems[0], recovery: ['修好或删掉 journal 后重跑：' + String(journalRead.file ?? '')] };
  }
  const checklistStep = journalRead.journal === null ? null : completedStep(journalRead.journal, 'checklist');
  if (checklistStep === null) {
    return {
      ...base,
      treePath: worktree.path,
      code: HANDBACK_CODES.JOURNAL_INCOMPLETE,
      message: '收尾的机械部分还没完成（journal 里没有清单步骤）——先跑交接再删树',
      recovery: ['执行：' + rerunCommand(runRetryArgs(changeId, mainRoot, { branchPrefix }))],
    };
  }
  const removed = await removeTree({ root: mainRoot, change: changeId, branchPrefix, yes: true });
  if (removed.status !== 'removed') {
    return {
      ...base,
      treePath: removed.treePath ?? worktree.path,
      code: removed.code ?? HANDBACK_CODES.REMOVE_FAILED,
      message: removed.message,
      recovery: Array.isArray(removed.recovery) ? removed.recovery : [],
    };
  }
  return {
    status: 'removed',
    code: null,
    message: '树已删除；分支与提交保留（' + branch + '）',
    recovery: [],
    projectRoot: mainRoot,
    changeId,
    branch,
    branchPrefix,
    treePath: removed.treePath,
    branchKept: removed.branchKept,
  };
}

// ---------- 命令行 ----------

const USAGE = [
  '用法:',
  '  node change-handback.mjs run <change-id> [--root <dir>] [--tree <dir>] [--branch-prefix <prefix>]',
  '       [--delete-tree] [--json]',
  '  node change-handback.mjs remove-tree <change-id> [--root <dir>] [--branch-prefix <prefix>] [--yes] [--json]',
  '',
  '  --root          主仓根（缺省 = 当前工作目录；收尾在主仓执行）',
  '  --tree          树目录（缺省按分支从 git worktree list 里找）',
  '  --branch-prefix 分支前缀（缺省取主仓 state 的 branchPrefix，再缺省 change/）',
  '  --delete-tree   清单完成后删树（等于用户已确认；调用 change-tree 的移除）',
  '  --yes           删树子命令的显式确认',
  '  --json          机器可读输出',
  '',
  '退出码: 0 = 完成；2 = 按设计停下（报文给下一步）；1 = 意外错误',
].join('\n');

function parseArgs(args = []) {
  const options = { positional: [], json: false };
  const valueFlags = {
    '--root': 'root',
    '--tree': 'tree',
    '--branch-prefix': 'branchPrefix',
  };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--json') { options.json = true; continue; }
    if (arg === '--delete-tree') { options.deleteTree = true; continue; }
    if (arg === '--yes') { options.yes = true; continue; }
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

function printRun(result) {
  if (result.status === 'stopped') {
    for (const line of formatStopLines(result)) console.log(line);
    for (const row of Array.isArray(result.conflicts) ? result.conflicts.slice(0, 8) : []) {
      console.log('CONFLICT: ' + row.rel + '（' + String(row.kind) + '）keys=' + (row.keys ?? []).join(','));
    }
    if (result.checklist !== null && result.checklist.backup !== null) console.log('BACKUP: ' + result.checklist.backup.dir);
    if (result.checklist !== null) for (const line of renderChecklistLines(result.checklist)) console.log(line);
    return;
  }
  console.log('HANDBACK: ' + result.changeId + '（' + String(result.status) + '）');
  console.log('MAIN: ' + result.mainRoot);
  console.log('TREE: ' + String(result.treeRoot));
  console.log('BRANCH: ' + String(result.branch) + '（head ' + String(result.treeHead) + '）');
  if (result.backup !== null) {
    console.log('BACKUP: ' + result.backup.dir);
    console.log('BACKUP SHA256: ' + String(result.backup.checksumsSha) + '（' + String(result.backup.fileCount) + ' 个文件，已复算）');
  }
  if (result.archive !== null) {
    console.log('ARCHIVE: ' + String(result.archive.source) + ' -> ' + String(result.archive.target));
    console.log('ARCHIVE FILES: ' + String(result.archive.fileCount) + ' 个 / ' + String(result.archive.bytes) + ' 字节（已排除 .seed ' + String(result.archive.skippedSeed) + ' 处）');
  }
  if (result.gitBase !== null && result.gitBase !== undefined) {
    console.log('BASE: 种子快照缺 ' + result.gitBase.files.length + ' 面，改用 git 分叉提交 ' + String(result.gitBase.commit).slice(0, 12) + '：' + result.gitBase.files.join('、'));
  }
  if (result.merge !== null) {
    const files = Array.isArray(result.merge.files) ? result.merge.files : [];
    const created = files.filter((row) => row.action === 'created').length;
    const updated = files.filter((row) => row.action === 'updated').length;
    const unchanged = files.filter((row) => row.action === 'unchanged').length;
    const deleted = files.filter((row) => row.action === 'deleted').length;
    console.log('MERGE: 新建 ' + created + ' / 修改 ' + updated + ' / 未变 ' + unchanged + (deleted > 0 ? ' / 删除 ' + deleted : ''));
  }
  if (result.renumber !== null) {
    const mapping = Array.isArray(result.renumber.mapping) ? result.renumber.mapping : [];
    console.log('RENUMBER: ' + (mapping.length === 0 ? '无（树里没有新增条目）' : mapping.map((row) => row.old + '->' + row.new).join('、')) + '（主仓最大号 ' + String(result.renumber.maxBefore) + '）');
  }
  console.log('CONFLICTS: ' + (Array.isArray(result.conflicts) && result.conflicts.length > 0 ? result.conflicts.length + ' 处（已停）' : '无'));
  if (result.checklist !== null) for (const line of renderChecklistLines(result.checklist)) console.log(line);
  if (result.delivery !== null) {
    if (result.delivery.prTarget === null) {
      console.log('DELIVERY: ' + String(result.delivery.branch) + ' -> PR 目标分支待选择（' + String(result.delivery.note) + '）');
    } else {
      console.log('DELIVERY: ' + String(result.delivery.branch) + ' -> PR -> ' + String(result.delivery.prTarget) + '（合并方式 ' + String(result.delivery.mergeMode) + '；分支与提交保留）');
    }
    for (const command of result.delivery.commands) console.log('DELIVERY CMD: ' + command);
  }
  if (result.deleteTree !== null) console.log('TREE REMOVED: ' + String(result.deleteTree.treePath));
  else console.log('NEXT: ' + String(result.nextCommand));
}

function printRemoved(result) {
  if (result.status === 'stopped') {
    for (const line of formatStopLines(result)) console.log(line);
    return;
  }
  console.log('REMOVED: ' + result.changeId);
  console.log('TREE: ' + String(result.treePath) + '（目录已删）');
  console.log('BRANCH: ' + String(result.branch) + '（保留：' + String(result.branchKept) + '）');
  console.log('NEXT: 分支与提交仍在；按用户确认的交付方式交付（push / PR / 分支合并）');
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
  if (command === 'run') {
    if (change === null) {
      console.error('ERROR: run 需要 change id');
      return 1;
    }
    const result = await runHandback({
      root: options.root,
      change,
      tree: options.tree,
      branchPrefix: options.branchPrefix,
      deleteTree: options.deleteTree,
    });
    if (options.json) console.log(JSON.stringify(result, null, 2));
    else printRun(result);
    return typeof result.exitCode === 'number' ? result.exitCode : 2;
  }
  if (command === 'remove-tree') {
    if (change === null) {
      console.error('ERROR: remove-tree 需要 change id');
      return 1;
    }
    const result = await removeHandbackTree({
      root: options.root,
      change,
      branchPrefix: options.branchPrefix,
      yes: options.yes,
    });
    if (options.json) console.log(JSON.stringify(result, null, 2));
    else printRemoved(result);
    return result.status === 'removed' ? 0 : 2;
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
      console.error('ERROR: ' + ((error && error.message) ? error.message : String(error)));
      process.exitCode = 1;
    });
}
