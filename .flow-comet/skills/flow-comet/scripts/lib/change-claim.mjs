// change-claim.mjs: 会话 claim、交接锁与共享文件集（格式 / 落点 / TTL / 清理）的唯一实现
//
// 为什么这三件事同处一个模块：
//   · claim =「本会话的目标 change + 当前允许写根」，是会话级事实（不是锁，也不进 state）：
//     阶段 1 的根是 change 树、阶段 2 的根是主仓，守卫只比较「写入目标根 是否等于 claim.root」。
//   · 交接锁是互斥资源，落**交接目标根**（阶段 2 = 主仓）而不是会话根：会话根在主仓时两者恰好相同，
//     但会话开在树里时交接仍写主仓——锁跟着交接目标走，并行的另一个会话才看得到。
//   · 共享文件集 = 交接期唯一放行的项目级写面；只由守卫在交接模式消费，**不扩任何节点白名单**
//     （节点白名单照旧按节点判定，两套判据不交叉）。
// 三者共用「目录 / 文件名 / session id 归一 / TTL」这组事实：分散实现时改一处不会让另一处报警，
// 正是本模块要消灭的漂移（与 state-schema 的运行时常量同一纪律）。
//
// 边界：只做文件读写与判定——不改 state、不解析 shell 命令、不决定守卫的放行或拦截。
// 读侧一律返回 { ..., state, problems }（不抛：调用方要据此给可执行的停止指引）；
// 写侧对非法入参抛错（那是调用方的编程错误，写半份状态比停下更糟）。
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { RUNTIME_DIR, writeJsonAtomic } from '../state-schema.mjs';
import { formatLocalTimestamp, isValidTimestamp, parseTimestamp } from '../time-utils.mjs';

// ---------- 落点与格式常量（唯一表达处） ----------
// 运行时目录沿用 state-schema 的 RUNTIME_DIR：运行时文件都在它之下，换目录只改那一处。
export const CLAIMS_DIR = RUNTIME_DIR + '/claims';
export const HANDOVER_LOCK_FILE = RUNTIME_DIR + '/handover.lock';
export const SEED_LIST_FILE = RUNTIME_DIR + '/change-seed-list.json';
// claim 的 phase 只有两种：阶段 1 在树里跑（tree）、阶段 2 回主仓交接（handover）。
export const CLAIM_PHASES = ['tree', 'handover'];
// marker 的用法片段单独成常量：两条「停下来」的报文都要引用它，写法散落会各自漂移。
export const CLAIM_MARKER_USAGE = 'claim <change> --root <绝对根>';
// 交接 marker 的用法片段同理：解析失败与「先声明 claim」两类报文都要引用它。动作只有 begin|end，
// 根写**交接目标根**（阶段 2 = 主仓）——与 claim.root 是两种根，别混。
export const HANDOVER_MARKER_USAGE = 'handover begin|end --root <交接目标根>';

// 两个 TTL 刻意不同值（不是随手取数）：
//   · 交接锁是互斥资源，崩溃的持有者应当被快速接管，按设计取 30 分钟——它是**活动窗口**：
//     持有者每次命中锁由 touchHandoverLock 续期，所以长交接不会自己过期；
//   · claim 不是锁，过期只让跨根判据失去依据（守卫据此停下）；若与锁同值，一场跑几小时的会话
//     会在中途莫名失绑。故取会话量级（12 小时），被杀会话留下的文件最迟一天内被覆盖或清掉。
export const CLAIM_TTL_MS = 12 * 60 * 60 * 1000;
export const HANDOVER_LOCK_TTL_MS = 30 * 60 * 1000;

// session id / change id / 平台 id 的形态白名单：前两个会进文件名，收窄是防路径穿越；
// 平台 id 只校验形态而不枚举取值——平台表的主人是安装器，本模块只记录「哪个平台写的」。
const SESSION_ID_SHAPE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const CHANGE_ID_SHAPE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const PLATFORM_SHAPE = /^[a-z][a-z0-9-]{0,31}$/;

function problem(code, message) {
  return { code, message };
}

function toEpochMs(value, label) {
  if (value === undefined) return Date.now();
  if (value instanceof Date) {
    const milliseconds = value.getTime();
    if (!Number.isFinite(milliseconds)) throw new Error(label + ' 不是合法时刻');
    return milliseconds;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const parsed = parseTimestamp(value);
  if (Number.isNaN(parsed)) {
    throw new Error(label + ' 不是合法时刻（要 epoch 毫秒 / Date / 本地时间 + 显式偏移的时间戳）：' + String(value));
  }
  return parsed;
}

function requireTtl(ttlMs, label) {
  if (typeof ttlMs !== 'number' || !Number.isFinite(ttlMs) || ttlMs <= 0) {
    throw new Error(label + ' 必须是正数毫秒（收到 ' + String(ttlMs) + '）');
  }
  return ttlMs;
}

export function normalizeSessionId(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return SESSION_ID_SHAPE.test(trimmed) ? trimmed : null;
}

function requireSessionId(value) {
  const id = normalizeSessionId(value);
  if (id === null) {
    throw new Error('会话 id 缺失或形态非法（要作 claims/<session-id>.json 的文件名，只允许字母数字与 . _ -）：' + String(value));
  }
  return id;
}

function isChangeId(value) {
  return typeof value === 'string' && CHANGE_ID_SHAPE.test(value.trim());
}

function requireChangeId(value) {
  if (!isChangeId(value)) throw new Error('change id 缺失或形态非法：' + String(value));
  return value.trim();
}

function isAbsoluteRoot(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (trimmed === '' || trimmed.startsWith('~')) return false;
  return path.posix.isAbsolute(trimmed) || path.win32.isAbsolute(trimmed);
}

function requireRoot(value, label) {
  if (!isAbsoluteRoot(value)) {
    throw new Error(label + ' 必须是绝对路径（根的判据不靠会话根或 cwd 猜）：' + String(value));
  }
  return path.resolve(value.trim());
}

async function filePresent(file) {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}

// ---------- 落点（目录 / 文件名只在这里拼） ----------
export function claimFilePath(sessionRoot, sessionId) {
  const id = requireSessionId(sessionId);
  return path.join(path.resolve(sessionRoot), ...CLAIMS_DIR.split('/'), id + '.json');
}

export function handoverLockFilePath(targetRoot) {
  return path.join(path.resolve(targetRoot), ...HANDOVER_LOCK_FILE.split('/'));
}

export function seedListFilePath(projectRoot) {
  return path.join(path.resolve(projectRoot), ...SEED_LIST_FILE.split('/'));
}

// ---------- 根的身份比较 ----------
// 根比较只做「本机风格归一 + 绝对路径 + 大小写归一」：Windows 与 macOS 的文件系统大小写不敏感，
// 同一目录的两种大小写写法必须算同一个根，否则阶段 2 的每次写都会被判成根外。
// 不做 realpath：那需要 I/O、且会跟随符号链接——包含性判定是守卫的职责，不在本模块。
export function sameRootPath(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  if (left.trim() === '' || right.trim() === '') return false;
  const a = path.resolve(left.trim());
  const b = path.resolve(right.trim());
  if (process.platform === 'win32' || process.platform === 'darwin') return a.toLowerCase() === b.toLowerCase();
  return a === b;
}

// claim 是否把「写入目标根」算在本会话的写面内。只比根：TTL 与缺失由 readClaim 的 state 表达，
// 两者分开，调用方才能在「claim 过期」与「写到根外」两种停因上给不同指引。
export function claimCoversRoot(claim, targetRoot) {
  if (!claim || typeof claim !== 'object' || Array.isArray(claim)) return false;
  if (!isAbsoluteRoot(claim.root)) return false;
  return sameRootPath(claim.root, targetRoot);
}

// ---------- claim 文件（字段集固定：change / root / phase / platform / createdAt / expiresAt） ----------
export function createClaim(input = {}) {
  const change = requireChangeId(input.change);
  const root = requireRoot(input.root, 'claim.root');
  const phase = input.phase === undefined ? 'tree' : input.phase;
  if (!CLAIM_PHASES.includes(phase)) {
    throw new Error('claim.phase 必须是 ' + CLAIM_PHASES.join(' | ') + '（收到 ' + String(phase) + '）');
  }
  const platform = input.platform;
  if (typeof platform !== 'string' || !PLATFORM_SHAPE.test(platform.trim())) {
    throw new Error('claim.platform 缺失或形态非法（平台 id，如 claude-code / codex / dsh）：' + String(platform));
  }
  const ttlMs = requireTtl(input.ttlMs === undefined ? CLAIM_TTL_MS : input.ttlMs, 'claim ttlMs');
  const nowMs = toEpochMs(input.now, 'claim now');
  // 交接是「更新」而不是「新建」claim：createdAt 沿用首次声明的时刻，expiresAt 按本次续期。
  const createdMs = input.createdAt === undefined ? nowMs : toEpochMs(input.createdAt, 'claim createdAt');
  return {
    change,
    root,
    phase,
    platform: platform.trim(),
    createdAt: formatLocalTimestamp(createdMs),
    expiresAt: formatLocalTimestamp(nowMs + ttlMs),
  };
}

function claimShapeProblems(claim) {
  if (claim === null || typeof claim !== 'object' || Array.isArray(claim)) {
    return [problem('invalid', 'claim 不是 JSON 对象')];
  }
  const problems = [];
  if (!isChangeId(claim.change)) problems.push(problem('invalid', 'claim.change 缺失或形态非法（change 短 id）'));
  if (!isAbsoluteRoot(claim.root)) problems.push(problem('invalid', 'claim.root 缺失或不是绝对路径'));
  if (!CLAIM_PHASES.includes(claim.phase)) problems.push(problem('invalid', 'claim.phase 必须是 tree 或 handover'));
  if (typeof claim.platform !== 'string' || !PLATFORM_SHAPE.test(claim.platform)) {
    problems.push(problem('invalid', 'claim.platform 缺失或形态非法（平台 id）'));
  }
  if (!isValidTimestamp(claim.createdAt)) {
    problems.push(problem('invalid', 'claim.createdAt 不是合法时间戳（本地时间 + 显式偏移）'));
  }
  if (!isValidTimestamp(claim.expiresAt)) {
    problems.push(problem('invalid', 'claim.expiresAt 不是合法时间戳（本地时间 + 显式偏移）'));
  }
  return problems;
}

// 读 claim：返回 { claim, file, state, problems }。state = absent | unreadable | invalid | expired | valid。
// 四类问题都带可执行的下一步，调用方不需要再拼一句话；「过期」与「缺失」分开，恢复动作不同。
export async function readClaim(sessionRoot, sessionId, options = {}) {
  const file = claimFilePath(sessionRoot, sessionId);
  let text;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      return {
        claim: null,
        file,
        state: 'absent',
        problems: [problem('missing', '本会话没有 claim（' + file + ' 不存在）——入口先声明目标 change：' + CLAIM_MARKER_USAGE)],
      };
    }
    return { claim: null, file, state: 'unreadable', problems: [problem('unreadable', 'claim 读取失败：' + file + '（' + String(error && error.message) + '）')] };
  }
  let parsed;
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    return { claim: null, file, state: 'invalid', problems: [problem('invalid', 'claim 不是合法 JSON：' + file)] };
  }
  const shape = claimShapeProblems(parsed);
  if (shape.length > 0) return { claim: parsed, file, state: 'invalid', problems: shape };
  const nowMs = toEpochMs(options.now, 'now');
  if (parseTimestamp(parsed.expiresAt) <= nowMs) {
    return {
      claim: parsed,
      file,
      state: 'expired',
      problems: [problem('expired', 'claim 已过期（expiresAt=' + parsed.expiresAt + '）——重新执行入口 marker 续期')],
    };
  }
  return { claim: parsed, file, state: 'valid', problems: [] };
}

export async function writeClaim(sessionRoot, sessionId, input = {}) {
  const file = claimFilePath(sessionRoot, sessionId);
  const claim = createClaim(input);
  await writeJsonAtomic(file, claim);
  return claim;
}

// 清理 claim：返回「之前是否存在」。force 只吞 ENOENT，其它写失败照抛（清理失败不能静默）。
export async function clearClaim(sessionRoot, sessionId) {
  const file = claimFilePath(sessionRoot, sessionId);
  const existed = await filePresent(file);
  await fs.rm(file, { force: true });
  return existed;
}

// ---------- 交接锁（字段集固定：sessionId / change / startedAt / pid / host / expiresAt） ----------
// 归属的判据是 **sessionId**，不是 pid。写锁的是平台每次工具调用新起的临时 hook 进程：它写完即退出，
// 用 pid 判活会把持有者的**下一次调用**判成死锁（实测：自己写共享集被拦、别的会话以「可恢复」形态
// 接管），这场交接的归属当场失效。故 pid / host 降为诊断字段（可缺、不参与判活与接管），TTL 改成
// **活动窗口**：持有者每次命中锁续期（见 touchHandoverLock），崩溃的会话 30 分钟无活动后才可被接管。
export function createHandoverLock(input = {}) {
  const sessionId = requireSessionId(input.sessionId);
  const change = requireChangeId(input.change);
  const ttlMs = requireTtl(input.ttlMs === undefined ? HANDOVER_LOCK_TTL_MS : input.ttlMs, '交接锁 ttlMs');
  const nowMs = toEpochMs(input.now, '交接锁 now');
  const pid = input.pid === undefined ? process.pid : input.pid;
  if (!Number.isInteger(pid) || pid <= 0) throw new Error('交接锁 pid 必须是正整数（收到 ' + String(pid) + '）');
  const host = input.host === undefined ? os.hostname() : input.host;
  if (typeof host !== 'string' || host.trim() === '') throw new Error('交接锁 host 必须是非空字符串');
  return {
    sessionId,
    change,
    startedAt: formatLocalTimestamp(nowMs),
    pid,
    host: host.trim(),
    expiresAt: formatLocalTimestamp(nowMs + ttlMs),
  };
}

function lockShapeProblems(lock) {
  if (lock === null || typeof lock !== 'object' || Array.isArray(lock)) {
    return [problem('invalid-lock', '交接锁不是 JSON 对象')];
  }
  const problems = [];
  if (normalizeSessionId(lock.sessionId) === null) problems.push(problem('invalid-lock', '交接锁 sessionId 缺失或形态非法'));
  if (!isChangeId(lock.change)) problems.push(problem('invalid-lock', '交接锁 change 缺失或形态非法'));
  if (!isValidTimestamp(lock.startedAt)) problems.push(problem('invalid-lock', '交接锁 startedAt 不是合法时间戳'));
  // pid / host 是诊断字段：可缺，写了就得是合法形态（形态非法仍算「归属不可判定」，不猜）。
  if (lock.pid !== undefined && lock.pid !== null && (!Number.isInteger(lock.pid) || lock.pid <= 0)) {
    problems.push(problem('invalid-lock', '交接锁 pid 不是正整数'));
  }
  if (lock.host !== undefined && lock.host !== null && (typeof lock.host !== 'string' || lock.host.trim() === '')) {
    problems.push(problem('invalid-lock', '交接锁 host 形态非法'));
  }
  if (!isValidTimestamp(lock.expiresAt)) problems.push(problem('invalid-lock', '交接锁 expiresAt 不是合法时间戳'));
  return problems;
}

// 锁状态：state = invalid | expired | valid。
// expired 是**可恢复**形态（持有者无活动了，任何会话可经 handover begin 接管），但仍是「文件在场且
// 不可用」——守卫据此停下并给指引，不能当成「没有锁」静默放行（否则并发交接会互相覆盖）。
export function handoverLockState(lock, options = {}) {
  const shape = lockShapeProblems(lock);
  if (shape.length > 0) return { state: 'invalid', problems: shape };
  const nowMs = toEpochMs(options.now, 'now');
  if (parseTimestamp(lock.expiresAt) <= nowMs) {
    return {
      state: 'expired',
      problems: [problem('expired', '交接锁已过期（expiresAt=' + lock.expiresAt + '）——重新 handover begin 可接管')],
    };
  }
  return { state: 'valid', problems: [] };
}

// 读锁：state = absent | unreadable | invalid | expired | valid。
export async function readHandoverLock(targetRoot, options = {}) {
  const file = handoverLockFilePath(targetRoot);
  let text;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') return { lock: null, file, state: 'absent', problems: [] };
    return { lock: null, file, state: 'unreadable', problems: [problem('unreadable', '交接锁读取失败：' + file)] };
  }
  let parsed;
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    return {
      lock: null,
      file,
      state: 'invalid',
      problems: [problem('invalid-lock', '交接锁不是合法 JSON：' + file + '——确认没有交接在跑后手工删除该文件')],
    };
  }
  const { state, problems } = handoverLockState(parsed, options);
  return { lock: parsed, file, state, problems };
}

// 排他创建：O_EXCL 是这里唯一的写原语——先读后写的两段式会让两个会话同时「看见没锁」。
// 写坏（进程在 write 中途被杀）落在 invalid 形态上 → 守卫停下，不会静默当成无锁。
async function createLockExclusive(file, lock) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  let handle;
  try {
    handle = await fs.open(file, 'wx');
    await handle.writeFile(JSON.stringify(lock, null, 2) + '\n', 'utf8');
    return true;
  } catch (error) {
    if (error && error.code === 'EEXIST') return false;
    throw error;
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
}

// 取锁：{ ok, lock, file, state, recovered, problems }。
//   · 无锁 → 排他创建；
//   · 同会话有效持有 → 续期（重写，change 必须一致；同一会话重跑 begin 因此是幂等的）；
//   · 别的会话有效持有 → 冲突（fail-closed，报文含持有者会话 id 与到期时刻）；
//   · 过期（不论持有者是谁）→ 接管：清掉后重抢，recovered='expired'（抢输说明别的会话先接管，重读再判）；
//   · 锁文件不可判定 → 冲突（停，给手工清理指引），不猜它是谁的。
// 判活从不参与：持有者是会话，不是进程（见上方锁段的 pid 说明）。
export async function acquireHandoverLock(input = {}) {
  const sessionId = requireSessionId(input.sessionId);
  const change = requireChangeId(input.change);
  const targetRoot = requireRoot(input.targetRoot, '交接锁 targetRoot');
  const file = handoverLockFilePath(targetRoot);
  const nowMs = toEpochMs(input.now, '交接锁 now');
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const current = await readHandoverLock(targetRoot, { ...input, now: nowMs });
    // 文件在场但读不出来 / 形态不合法：归属不可判定。这一支必须先于「有没有 lock 对象」判，
    // 否则解析失败的锁会被当成「没有锁」，落进排他创建分支而报成竞争——停因描述错了，恢复动作也会错。
    if (current.state === 'invalid' || current.state === 'unreadable') {
      return {
        ok: false,
        lock: current.lock,
        file,
        state: current.state,
        recovered: null,
        problems: current.problems.length > 0 ? current.problems : [problem('invalid-lock', '交接锁无法判定：' + file)],
      };
    }
    if (current.lock !== null) {
      const sameSession = normalizeSessionId(current.lock.sessionId) === sessionId;
      if (current.state === 'valid' && !sameSession) {
        return {
          ok: false,
          lock: current.lock,
          file,
          state: current.state,
          recovered: null,
          problems: [problem('held', '交接锁已被会话 ' + current.lock.sessionId + ' 持有（change ' + current.lock.change + '，expiresAt ' + current.lock.expiresAt + '）——等它 handover end，或它 30 分钟无活动过期后重试；不要并发交接')],
        };
      }
      if (current.state === 'valid' && sameSession) {
        if (current.lock.change !== change) {
          return {
            ok: false,
            lock: current.lock,
            file,
            state: current.state,
            recovered: null,
            problems: [problem('conflict', '本会话的交接锁已绑定 change ' + current.lock.change + '，与本次 ' + change + ' 不一致——一个会话只做一个 change')],
          };
        }
        const lock = createHandoverLock({ ...input, sessionId, change, now: nowMs });
        await writeJsonAtomic(file, lock);
        return { ok: true, lock, file, state: 'valid', recovered: null, problems: [] };
      }
      // 走到这里只剩 expired：过期是可恢复形态，清掉后重抢（recovered 记下接管前的形态）。
      const recovered = current.state;
      await fs.rm(file, { force: true });
      const lock = createHandoverLock({ ...input, sessionId, change, now: nowMs });
      if (await createLockExclusive(file, lock)) {
        return { ok: true, lock, file, state: 'valid', recovered, problems: [] };
      }
      continue;
    }
    const lock = createHandoverLock({ ...input, sessionId, change, now: nowMs });
    if (await createLockExclusive(file, lock)) {
      return { ok: true, lock, file, state: 'valid', recovered: null, problems: [] };
    }
  }
  return {
    ok: false,
    lock: null,
    file,
    state: 'racing',
    recovered: null,
    problems: [problem('race', '交接锁在获取过程中被反复改写（' + file + '）——重跑 handover begin；仍失败则确认是否有会话正在交接')],
  };
}

// 放锁：{ ok, released, lock, file, state, problems }。
// 有效锁只有持有者能清；过期锁（持有者无活动了）谁都能清——它是垃圾，不是归属；不可判定的锁拒绝清。
// 「持有者」只按 sessionId 判：过期态下同会话也照清（自己的交接收尾不该被自己的 TTL 挡）。
export async function releaseHandoverLock(targetRoot, options = {}) {
  const sessionId = requireSessionId(options.sessionId);
  const root = requireRoot(targetRoot, '交接锁 targetRoot');
  const file = handoverLockFilePath(root);
  const current = await readHandoverLock(root, options);
  // 不可判定 / 读不出来：拒绝清——删掉它等于替别人做归属决定，归属问题必须交人工。
  if (current.state === 'invalid' || current.state === 'unreadable') {
    return { ok: false, released: false, lock: current.lock, file, state: current.state, problems: current.problems };
  }
  if (current.lock === null) {
    return { ok: true, released: false, lock: null, file, state: 'absent', problems: [] };
  }
  if (current.state === 'valid' && normalizeSessionId(current.lock.sessionId) !== sessionId) {
    return {
      ok: false,
      released: false,
      lock: current.lock,
      file,
      state: current.state,
      problems: [problem('not-holder', '交接锁由会话 ' + current.lock.sessionId + ' 持有，本会话（' + sessionId + '）不能清——等它 handover end')],
    };
  }
  await fs.rm(file, { force: true });
  return { ok: true, released: true, lock: current.lock, file, state: current.state, problems: [] };
}

// 滑动 TTL：持有者在交接相位里每次命中锁就续期（now + ttl）。这把 TTL 从「从 begin 起算的倒计时」变成
// 「活动窗口」——长交接不会自己过期，崩溃的会话才在 30 分钟无活动后被接管。只给持有者续期：
// 非持有者要拿锁只能走 handover begin（接管语义在 acquire 一处表达）。
// 续期保留原有字段（change / startedAt / pid / host 是交接开始时的诊断事实），只推 expiresAt；
// 原子写与 claim 同一条通道（writeJsonAtomic）。
export async function touchHandoverLock(targetRoot, options = {}) {
  const sessionId = requireSessionId(options.sessionId);
  const root = requireRoot(targetRoot, '交接锁 targetRoot');
  const file = handoverLockFilePath(root);
  const nowMs = toEpochMs(options.now, '交接锁 now');
  const current = await readHandoverLock(root, { now: nowMs });
  if (current.state === 'invalid' || current.state === 'unreadable') {
    return { ok: false, refreshed: false, lock: current.lock, file, state: current.state, problems: current.problems };
  }
  if (current.lock === null) return { ok: true, refreshed: false, lock: null, file, state: 'absent', problems: [] };
  const holder = normalizeSessionId(current.lock.sessionId);
  if (holder !== sessionId) {
    return {
      ok: false,
      refreshed: false,
      lock: current.lock,
      file,
      state: current.state,
      problems: [problem('not-holder', '交接锁由会话 ' + String(holder) + ' 持有（本会话 ' + sessionId + '）——只有持有者能续期')],
    };
  }
  const ttlMs = requireTtl(options.ttlMs === undefined ? HANDOVER_LOCK_TTL_MS : options.ttlMs, '交接锁 ttlMs');
  const lock = { ...current.lock, expiresAt: formatLocalTimestamp(nowMs + ttlMs) };
  await writeJsonAtomic(file, lock);
  return { ok: true, refreshed: true, lock, file, state: 'valid', problems: [] };
}

// ---------- 交接生命周期（begin / end） ----------
// begin：claim 更新为 phase=handover / root=交接目标根，锁落在交接目标根。
// 顺序是先锁后 claim：锁是互斥资源，claim 是会话事实；claim 写失败要回滚刚拿到的锁，不留半态。
export async function beginHandover(input = {}) {
  const sessionRoot = requireRoot(input.sessionRoot, '会话根');
  const targetRoot = requireRoot(input.targetRoot, '交接目标根');
  const sessionId = requireSessionId(input.sessionId);
  const change = requireChangeId(input.change);
  const nowMs = toEpochMs(input.now, 'handover now');
  const claimFile = claimFilePath(sessionRoot, sessionId);
  const lockFile = handoverLockFilePath(targetRoot);
  const existing = await readClaim(sessionRoot, sessionId, { now: nowMs });
  if (existing.state === 'invalid' || existing.state === 'unreadable') {
    return { ok: false, claim: existing.claim, lock: null, claimFile, lockFile, problems: existing.problems };
  }
  if (existing.state === 'valid' && existing.claim.change !== change) {
    return {
      ok: false,
      claim: existing.claim,
      lock: null,
      claimFile,
      lockFile,
      problems: [problem('claim-conflict', '本会话的 claim 已绑定 change ' + existing.claim.change + '，与本次 ' + change + ' 不一致——换 change 只能开新会话')],
    };
  }
  if (existing.state === 'valid' && existing.claim.phase === 'handover' && !sameRootPath(existing.claim.root, targetRoot)) {
    return {
      ok: false,
      claim: existing.claim,
      lock: null,
      claimFile,
      lockFile,
      problems: [problem('root-conflict', '本会话已在根 ' + existing.claim.root + ' 做交接，与本次交接目标根 ' + targetRoot + ' 不一致——一次交接只有一个目标根')],
    };
  }
  const acquired = await acquireHandoverLock({
    targetRoot,
    sessionId,
    change,
    now: nowMs,
    ttlMs: input.lockTtlMs,
    pid: input.pid,
    host: input.host,
  });
  if (!acquired.ok) {
    return {
      ok: false,
      claim: existing.state === 'valid' ? existing.claim : null,
      lock: acquired.lock,
      claimFile,
      lockFile,
      problems: acquired.problems,
    };
  }
  let claim;
  try {
    claim = await writeClaim(sessionRoot, sessionId, {
      change,
      root: targetRoot,
      phase: 'handover',
      platform: input.platform,
      now: nowMs,
      ttlMs: input.ttlMs,
      createdAt: existing.state === 'valid' ? existing.claim.createdAt : undefined,
    });
  } catch (error) {
    await releaseHandoverLock(targetRoot, { sessionId, now: nowMs, host: input.host });
    throw error;
  }
  return { ok: true, claim, lock: acquired.lock, claimFile, lockFile, recovered: acquired.recovered, problems: [] };
}

// end：先放锁再清 claim。锁仍有效属于别的会话（或不可判定）时，claim 一个字节都不动——
// 半清会让下一次交接读到矛盾的归属，比整体停下更糟。
export async function endHandover(input = {}) {
  const sessionRoot = requireRoot(input.sessionRoot, '会话根');
  const targetRoot = requireRoot(input.targetRoot, '交接目标根');
  const sessionId = requireSessionId(input.sessionId);
  const nowMs = toEpochMs(input.now, 'handover now');
  const claimFile = claimFilePath(sessionRoot, sessionId);
  const lockFile = handoverLockFilePath(targetRoot);
  const released = await releaseHandoverLock(targetRoot, {
    sessionId,
    now: nowMs,
    host: input.host,
    isAlive: input.isAlive,
  });
  if (!released.ok) {
    return { ok: false, releasedLock: false, claimRemoved: false, claimFile, lockFile, problems: released.problems };
  }
  const claimRemoved = await clearClaim(sessionRoot, sessionId);
  return { ok: true, releasedLock: released.released, claimRemoved, claimFile, lockFile, problems: [] };
}

// ---------- 共享文件集（交接期唯一放行的项目级写面） ----------
// 组成（三个来源，任一命中即共享）：
//   ① 产品必需面的项目级文件：CONTEXT / LESSONS / CHANGELOG（根与 .specs 两种既有布局都收）、
//      archive / adr / backups 目录、docs 目录、STATE 与 ROADMAP（长期记录面）；
//   ② 项目种子清单的「带进并带回」列（in-and-back）——项目自己确认的长期文件；
//   ③ 树里新建的文件——树里新长出来的长期文件在交接时要落回主仓。
// 刻意不含（每条都是判据，不是遗漏）：
//   · `.specs/<change>/` 与 state：各会话自己的 change 工件与状态，交接期也必须让并行的另一个会话
//     继续写自己的 change；交接只经 `.specs/archive/` 落地归档副本；
//   · 源码与技能树：代码经分支 / PR 整合，交接只搬项目级记录；
//   · 平台安装面：可重建、不进备份，也不在交接面。
// 该集合只服务守卫的交接模式，**不扩任何节点白名单**——节点白名单仍按各节点原样判定。
export const SHARED_FILE_FACE = {
  files: [
    'CONTEXT.md',
    '.specs/CONTEXT.md',
    'LESSONS.md',
    '.specs/LESSONS.md',
    'CHANGELOG.md',
    'CHANGELOG-zh.md',
    '.specs/CHANGELOG.md',
    'STATE.md',
    'ROADMAP.md',
  ],
  // 目录条目带末尾 `/`：与种子清单同一种写法，匹配规则只由 sharedEntryMatches 表达一份
  // （否则「文件相等 / 目录前缀」这两条判据会有第二份副本，改一处就会分叉）。
  dirs: ['docs/', '.specs/archive/', '.specs/adr/', '.specs/backups/'],
};

// 共享集判据只吃「项目根相对路径」：绝对路径、~ 缩写、含 .. 的分段一律抛错——
// 不猜根、也不静默放行（宁可让调用方拿到异常，也不要把一次根误判藏进布尔值里）。
// 归一：本机分隔符 → POSIX、去掉 ./、合并重复分隔符；末尾 `/` 保留为「目录条目」标记。
export function normalizeProjectRelativePath(value, label = '路径') {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(label + ' 必须是非空的项目根相对路径：' + String(value));
  }
  let text = value.trim().replaceAll('\\', '/');
  if (text.startsWith('~')) throw new Error(label + ' 不要用 ~ 缩写：' + value);
  if (path.posix.isAbsolute(text) || path.win32.isAbsolute(text)) {
    throw new Error(label + ' 必须是项目根相对路径（收到绝对路径：' + value + '）');
  }
  let isDirectory = false;
  while (text.endsWith('/')) {
    text = text.slice(0, -1);
    isDirectory = true;
  }
  while (text.startsWith('./')) text = text.slice(2);
  const segments = text.split('/').filter((segment) => segment !== '' && segment !== '.');
  if (segments.length === 0 || segments.includes('..')) {
    throw new Error(label + ' 不能为空或含 .. 分段：' + value);
  }
  return segments.join('/') + (isDirectory ? '/' : '');
}

function entryPathOf(entry) {
  if (typeof entry === 'string') return entry;
  if (entry && typeof entry === 'object' && !Array.isArray(entry) && typeof entry.path === 'string') return entry.path;
  return null;
}

function sharedEntryMatches(entry, relativePath) {
  const normalized = normalizeProjectRelativePath(entry, '共享集条目');
  if (normalized.endsWith('/')) {
    const directory = normalized.slice(0, -1);
    return relativePath === directory || relativePath.startsWith(directory + '/');
  }
  return relativePath === normalized;
}

// 判定一处写入是否落在共享文件集里（交接期只有共享集与「自己的 change」可写）。
// 非法 seedList 条目直接抛错：种子清单是生成的，坏条目意味着清单坏了，不能悄悄缩窄共享面。
export function isSharedProjectPath(relativePath, options = {}) {
  const target = normalizeProjectRelativePath(relativePath, '写入目标');
  const face = [...SHARED_FILE_FACE.files, ...SHARED_FILE_FACE.dirs];
  if (face.some((entry) => sharedEntryMatches(entry, target))) return true;
  const seedColumn = options.seedList && Array.isArray(options.seedList['in-and-back']) ? options.seedList['in-and-back'] : [];
  for (const entry of seedColumn) {
    const entryPath = entryPathOf(entry);
    if (entryPath !== null && sharedEntryMatches(entryPath, target)) return true;
  }
  const treeCreated = Array.isArray(options.treeCreated) ? options.treeCreated : [];
  for (const entry of treeCreated) {
    const entryPath = entryPathOf(entry);
    if (entryPath !== null && sharedEntryMatches(entryPath, target)) return true;
  }
  return false;
}

// 种子清单（两列 + 条目只取路径）：清单文件的形态在这里收口，建树侧写、交接侧读共用这一份判定。
// 缺失 / 损坏都返回 problems（不是空数组）：交接期没有清单就无法确认「带进并带回」的写面，
// 调用方应当停下而不是把共享集当成只剩产品必需面（后者的方向对共享写是放行）。
export async function readSeedList(projectRoot) {
  const file = seedListFilePath(projectRoot);
  let text;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      return {
        list: null,
        file,
        problems: [problem('missing-seed-list', '种子清单缺失：' + file + '——交接前先建树（建树时生成两列清单），没有清单无法判定「带进并带回」的共享面')],
      };
    }
    return { list: null, file, problems: [problem('unreadable-seed-list', '种子清单读取失败：' + file)] };
  }
  let parsed;
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    return { list: null, file, problems: [problem('invalid-seed-list', '种子清单不是合法 JSON：' + file)] };
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { list: null, file, problems: [problem('invalid-seed-list', '种子清单必须是 JSON 对象（only-in / in-and-back 两列）：' + file)] };
  }
  const problems = [];
  const list = {
    'only-in': normalizeSeedColumn(parsed['only-in'], 'only-in', problems),
    'in-and-back': normalizeSeedColumn(parsed['in-and-back'], 'in-and-back', problems),
  };
  if (problems.length > 0) return { list: null, file, problems };
  return { list, file, problems: [] };
}

function normalizeSeedColumn(value, column, problems) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    problems.push(problem('invalid-seed-list', '种子清单的 ' + column + ' 必须是数组'));
    return [];
  }
  const entries = [];
  for (const entry of value) {
    const entryPath = entryPathOf(entry);
    if (entryPath === null) {
      problems.push(problem('invalid-seed-list', '种子清单的 ' + column + ' 含有无法识别的条目（要路径字符串，或带 path 字段的对象）'));
      continue;
    }
    try {
      entries.push(normalizeProjectRelativePath(entryPath, '种子清单 ' + column + ' 条目'));
    } catch (error) {
      problems.push(problem('invalid-seed-list', String(error.message)));
    }
  }
  return entries;
}

// ---------- 入口 marker（claim <change> --root <绝对根>） ----------
// marker 是入口声明：那一句话里写出目标 change 与当前允许写根；hook / bridge 用载荷里的
// session id 据此写 claim（引擎不读 claim）。故这里只做「形态与解析」，不在此写任何文件。
// 判定刻意收窄：只有「claim + change 形态的 token + --root + 绝对路径值」齐全才算 marker——
// 命令里偶然出现的 claim 字样（检索 / 日志）不会被误认，只读命令不该被当成声明。
function tokenizeMarkerLine(text) {
  const tokens = [];
  let current = '';
  let hasToken = false;
  let quote = null;
  for (const character of String(text)) {
    if (quote !== null) {
      if (character === quote) {
        quote = null;
        continue;
      }
      current += character;
      hasToken = true;
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      hasToken = true;
      continue;
    }
    if (/\s/.test(character)) {
      if (hasToken) {
        tokens.push(current);
        current = '';
        hasToken = false;
      }
      continue;
    }
    current += character;
    hasToken = true;
  }
  if (hasToken) tokens.push(current);
  return tokens;
}

// 返回 { found, change, root, problems }：found=false 表示这段文本里没有声明（不是错误）。
// 相对根 → found=true 且 problems 非空（声明在，但根不可用，调用方按 fail-closed 处理）。
export function parseClaimMarker(text) {
  const tokens = tokenizeMarkerLine(text);
  for (let index = 0; index < tokens.length; index += 1) {
    if (tokens[index] !== 'claim') continue;
    const change = tokens[index + 1];
    if (!isChangeId(change)) continue;
    let root = null;
    for (let cursor = index + 2; cursor < tokens.length; cursor += 1) {
      if (tokens[cursor] === '--root') {
        root = tokens[cursor + 1] === undefined ? null : tokens[cursor + 1];
        break;
      }
      if (tokens[cursor].startsWith('--root=')) {
        root = tokens[cursor].slice('--root='.length);
        break;
      }
    }
    if (root === null || root.trim() === '') continue;
    const changeId = change.trim();
    if (!isAbsoluteRoot(root)) {
      return {
        found: true,
        change: changeId,
        root: null,
        problems: [problem('marker-root', '入口 marker 的 --root 必须是绝对路径（收到 ' + root + '）——改用 ' + CLAIM_MARKER_USAGE.replace('<change>', changeId))],
      };
    }
    return { found: true, change: changeId, root: path.resolve(root), problems: [] };
  }
  return { found: false, change: null, root: null, problems: [] };
}

// 根参数的渲染（两个 marker 的 formatter 共用）：含空白或单引号的根加双引号——不引号化会让根在
// 词法上裂成多个 token，抄回去的 marker 自己读不回来。含双引号的根直接拒（两种引号规则下无歧义解）。
function renderMarkerRoot(root) {
  if (root.includes('"')) throw new Error('根路径不能包含双引号：' + root);
  return /[\s']/.test(root) ? '"' + root + '"' : root;
}

// 反向：把声明渲染成可照抄的一行（抄进去还能被 parseClaimMarker 读回）。
export function formatClaimMarker(input = {}) {
  const change = requireChangeId(input.change);
  return 'claim ' + change + ' --root ' + renderMarkerRoot(requireRoot(input.root, 'marker root'));
}

// ---------- 交接 marker（handover begin|end --root <交接目标根>） ----------
// 两个动作都靠同一行声明：动作 + 交接目标根。解析**复用** claim marker 的词法（tokenizeMarkerLine）
// 与绝对根判据（isAbsoluteRoot）——第二份 token 化必然在引号 / 换行上与第一份分叉，两个 marker 的
// 写法就会各自漂移。与 claim marker 一样只解析、不写任何文件（写者仍是守卫：只有它拿得到会话 id）。
// 返回 { found, action: 'begin' | 'end' | null, root, problems }：found=false 表示没有声明（不是错误），
// 相对根 → found=true + problems 非空（声明在，但根不可用，调用方按 fail-closed 处理）。
export function parseHandoverMarker(text) {
  const tokens = tokenizeMarkerLine(text);
  for (let index = 0; index < tokens.length; index += 1) {
    if (tokens[index] !== 'handover') continue;
    const action = tokens[index + 1];
    if (action !== 'begin' && action !== 'end') continue;
    let root = null;
    for (let cursor = index + 2; cursor < tokens.length; cursor += 1) {
      if (tokens[cursor] === '--root') {
        root = tokens[cursor + 1] === undefined ? null : tokens[cursor + 1];
        break;
      }
      if (tokens[cursor].startsWith('--root=')) {
        root = tokens[cursor].slice('--root='.length);
        break;
      }
    }
    if (root === null || root.trim() === '') continue;
    if (!isAbsoluteRoot(root)) {
      return {
        found: true,
        action,
        root: null,
        problems: [problem('marker-root', '交接 marker 的 --root 必须是绝对路径（收到 ' + root + '）——改用 ' + HANDOVER_MARKER_USAGE)],
      };
    }
    return { found: true, action, root: path.resolve(root), problems: [] };
  }
  return { found: false, action: null, root: null, problems: [] };
}

// 反向：渲染成可照抄的一行（与 formatClaimMarker 共用引号规则，抄回去能被 parseHandoverMarker 读回）。
export function formatHandoverMarker(input = {}) {
  const action = input.action;
  if (action !== 'begin' && action !== 'end') {
    throw new Error('交接 marker 的动作必须是 begin 或 end（收到 ' + String(action) + '）');
  }
  return 'handover ' + action + ' --root ' + renderMarkerRoot(requireRoot(input.root, '交接 marker root'));
}
