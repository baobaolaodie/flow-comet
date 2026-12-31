// lifecycle-kernel.mjs — 生命周期 / 路径身份 / change-id 形态 / 状态谓词的唯一实现
//
// 为什么单独立模块：change 根解析、会话 claim、state 视图、建树/交接、守卫与 handoff 都要回答
// 「这两个路径是不是同一处」「这个 state 算在办、运行中还是已完成」「这个 change 名合不合法」。
// 各写一份必然在 realpath / 8.3 短名 / 大小写 / 旧 state 缺 status 上分叉，同一文件在守卫与引擎
// 命令里就会得出相反答案。本模块只放纯判据（读路径身份是唯一的文件系统探针），不读写 state、
// 不解析命令、不决定放行或拦截；调用方只消费，兼容 re-export 留在原模块以保持导出面稳定。
//
// 语义边界（按既有行为分别命名，不抹成单一布尔）：
//   · canonicalPathKey / samePath：已有路径 realpathSync.native 优先（展开 8.3 短名、符号链接/
//     junction 与真实大小写），不存在回退词法 path.resolve；win32/darwin 大小写归一。写入目标的
//     包含性/白名单仍是 protocol-utils 的职责，本模块不复制第二套写目标策略。
//   · isChangeIdShape：change-claim 的短 id 形态（去首尾空白后匹配）；isSingleSegmentChangeName：
//     task-graph/reentry 的 .specs 单段目录名形态（必须与 trim 后逐字相等，拒绝保留名 archive）。
//   · inFlightChangeName：state-io 的在办身份（activeChange 非空字符串 ∧ status ≠ completed）。
//   · rootLifecycleState / isRootRunning：change-root 的根运行/空闲分类（去空白后 activeChange
//     非空 ∧ status ≠ completed；缺 status 也算 running，空 activeChange 或 completed 算空闲）。
//   · classifyGuardWorkflowState：守卫写入口的活跃/未知判定（空 activeChange 优先判空闲；
//     status 缺省/running 算 running；completed 算 completed；其它 status 返回 unknown，调用方
//     fail-closed 拦截）。
//   · isStateCompleted：树/交接的 completed 判定（只有 status === 'completed' 算完成）。
import fs from 'fs';
import path from 'path';

const CASE_INSENSITIVE_PLATFORMS = new Set(['win32', 'darwin']);
const CHANGE_ID_SHAPE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

function isPlainState(state) {
  return state !== null && typeof state === 'object' && !Array.isArray(state);
}

function normalizePlatform(osPlatform) {
  return isNonEmptyString(osPlatform) ? osPlatform : process.platform;
}

// 平台大小写不敏感判据（Windows / macOS 文件系统）：路径归一与协议包含性共用这一处。
export function isCaseInsensitivePlatform(osPlatform = process.platform) {
  return CASE_INSENSITIVE_PLATFORMS.has(normalizePlatform(osPlatform));
}

// ---------- 路径身份 ----------

// 规范路径键：已有路径取真实路径（realpathSync.native），不存在回退词法归一；win32/darwin 折叠
// 大小写。同一处只能有一个键——路径等价、根比较与去重一律比较键，不再各自写一套。
export function canonicalPathKey(value, osPlatform = process.platform) {
  if (!isNonEmptyString(value)) return null;
  const trimmed = value.trim();
  let resolved;
  try {
    resolved = fs.realpathSync.native(path.resolve(trimmed));
  } catch {
    resolved = path.resolve(trimmed);
  }
  return isCaseInsensitivePlatform(osPlatform) ? resolved.toLowerCase() : resolved;
}

export function samePath(left, right, osPlatform = process.platform) {
  if (!isNonEmptyString(left) || !isNonEmptyString(right)) return false;
  return canonicalPathKey(left, osPlatform) === canonicalPathKey(right, osPlatform);
}

// ---------- change-id 形态 ----------

// change 短 id 形态（原 change-claim 定义）：允许首尾空白，去空白后须以字母数字开头、只含字母
// 数字与 . _ -，最长 128 字符。会进文件名/目录名，收窄是防路径穿越。
export function isChangeIdShape(value) {
  return typeof value === 'string' && CHANGE_ID_SHAPE.test(value.trim());
}

// .specs 下的单段 change 目录名（原 task-graph 定义）：拒绝空串、路径分隔符、. / ..、保留目录名
// archive（大小写归一判定），并要求原始值与 trim 后逐字相等（空白变体会让目录名与 activeChange
// 字符串不一致）。只做字符串形态判定；物理包含性由调用方的路径段扫描负责。
export function isSingleSegmentChangeName(value) {
  if (typeof value !== 'string') return false;
  const name = value.trim();
  if (name === '' || name === '.' || name === '..') return false;
  if (value !== name) return false;
  if (name.includes('/') || name.includes('\\')) return false;
  if (name.toLowerCase() === 'archive') return false;
  return true;
}

// ---------- 生命周期状态谓词 ----------

// 在办身份：activeChange 非空字符串且未 completed ⇒ 返回 change 名，否则 null。
export function inFlightChangeName(state) {
  if (!isPlainState(state)) return null;
  if (state.status === 'completed') return null;
  return typeof state.activeChange === 'string' && state.activeChange !== '' ? state.activeChange : null;
}

// 树/交接的完成态：只有 status === 'completed' 算完成（缺 status 不算）。
export function isStateCompleted(state) {
  return isPlainState(state) && state.status === 'completed';
}

// 根状态视图（change-root 的 running/空闲分类）：activeChange 去空白非空才计数；status 非字符串
// 视作缺失；缺 status 或任一非 completed 值都算 running（旧 state 兼容），空 activeChange 或
// completed 算空闲。
export function rootLifecycleState(state) {
  if (!isPlainState(state)) return { activeChange: null, status: null, running: false };
  const activeChange = typeof state.activeChange === 'string' && state.activeChange.trim() !== ''
    ? state.activeChange.trim()
    : null;
  const status = typeof state.status === 'string' ? state.status : null;
  const running = activeChange !== null && status !== 'completed';
  return { activeChange, status, running };
}

export function isRootRunning(state) {
  return rootLifecycleState(state).running;
}

// 守卫写入口的活跃/未知判定（返回 'idle' | 'running' | 'completed' | 'unknown'）：
//   · 空 activeChange（缺失 / null / 空串）优先于 status 判 idle（旧 state 归档后无 activeChange）；
//   · status === 'running' 或缺失（旧 state 缺 status）判 running；
//   · status === 'completed' 判 completed；
//   · 其它形态（未知 status / 非对象 state）判 unknown，调用方必须 fail-closed 拦截。
export function classifyGuardWorkflowState(state) {
  if (!isPlainState(state)) return 'unknown';
  if (!state.activeChange) return 'idle';
  if (state.status === 'running' || state.status === undefined) return 'running';
  if (state.status === 'completed') return 'completed';
  return 'unknown';
}
