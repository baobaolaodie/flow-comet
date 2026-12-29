// dsh-flow-comet-bridge —— 薄桥接 loader。
//
// 职责（迁移既有 dsh 插件拦截经验）：
//   1. 监听 tools/pre-execute（dsh 官方 waterfall 事件）。
//   2. 工具根定位（本文件的判定基准）：按本次工具的 **args.workdir**（Bash 类）或
//      **文件目标**（Write/Edit/OPS 文件工具）定位工具根——workdir 先做 `/d/...` →
//      `D:/...` 归一（Windows 上 Git-Bash 类 shell 的盘符拼写；不归一会被读成当前盘根
//      下的 `\d\...`），再从该路径向上找**最近含 `.dsh/skills/flow-comet` 的根**；
//      工具证据取不到（无 workdir / 相对路径 / 路径不在 flow-comet 项目里）时按会话根
//      （session.header.cwd 的最近 .git 项目根）兜底。`cd` 不参与解析——不做 shell
//      解析器，`cd` + 相对写是已接受的边界。
//   3. 窄监听：工具根下必须存在 .dsh/skills/flow-comet（安装面）才处理；否则直接
//      next()——「窄监听」硬性契约：非 flow-comet 项目零拦截零开销。
//   4. 参数映射：把 dsh 工具名归一化到 guard CLI 契约名（Write/Edit/Bash），
//      形状不符/缺关键字段 → WARN + fail-closed deny（不静默放行）。
//   5. 包含性校验：Write/Edit 的 file_path 必须解析后位于**工具根**内——
//      realpathSync.native 展开 Windows 8.3 短路径，越界直接
//      deny；通过后传规范化长路径给 guard：
//      避免短路径导致 guard 侧 target=null 跳过白名单判定 = fail-open）。
//   6. 子进程调用**工具根**里的 guard：node <工具根>/.dsh/skills/flow-comet/scripts/
//      comet-hook-guard.mjs before_tool --platform dsh + stdin JSON {tool_name, tool_input}；
//      spawn cwd 必须 = 工具根（相对 file_path 按 cwd 解析——cwd≠工具根会 fail-open；
//      不得以设 env 替代 cwd）。同一次 spawn 里透传根、协议与会话身份：
//        · FLOW_COMET_RUN_ROOT     = 工具根（引擎/守卫的根，不是会话根）；
//        · FLOW_COMET_PROTOCOL     = 工具根内 reference/workflow-protocol.json
//          （协议必须在根内：只改 runRoot 不够）。根内副本缺失时清掉继承值，
//          交给守卫按其包根默认解析——不让陈旧或根外的协议混进判定；
//        · FLOW_COMET_SESSION_ID   = session.header.id（claim 文件的键；拿不到不注入、不伪造）；
//        · FLOW_COMET_SESSION_ROOT = session.header.cwd（会话根；守卫据此找
//          `.flow-comet/claims/<session-id>.json`——claim 放会话根，不在工具根）。
//   7. 流程态门：读**工具根**的 .flow-comet/flow-comet-state.json——
//      无 activeChange / completed = 空闲放行，running = 继续白名单判定，
//      解析失败 / 未知 status = fail-closed（不当空闲放行）。
//   8. 身份信号透传（ADR-014 决策 5）：spawn 时注入 env
//      FLOW_COMET_AGENT_DEPTH = agentDepth(exec) 的数字字符串（0 = 协调者/缺失，
//      正整数 = 子代理）**并同时注入桥接通道标记 FLOW_COMET_AGENT_DEPTH_SOURCE =
//      'dsh-bridge'**（2026-10-07 作用域收紧）：守卫要求标记与深度**同时在场**才接受
//      env 面身份——CC / Codex 生成的 hook 直接调守卫、不经本桥接，即使继承了深度变量
//      也不得据此走子代理路径。标记由本文件唯一注入，守卫侧按同一字面判据读取。
//      身份判定与最小保护集的**整条判据由守卫独占实现**；
//      桥接只搬运信号，不判保护集、不复制白名单逻辑（L-067 单一权威）。
//      子代理因此不在桥接侧短路：一律过守卫（AC-20 豁免收窄）。
//   9. 决策映射：exit 0 → next() 放行；exit 2 → deny（BLOCK 消息 + 恢复指引
//      透传）；其它/异常 → fail-closed deny + WARN。
//
// 0.2.2 / dsh-ops 适配（2026-11-06）：
//   - dsh-ops 0.5.0 用独立工具名暴露写入面（ops_write_file/ops_edit_file/ops_bash），
//     本桥接同样归一化到 Write/Edit/Bash；OPS 单目标（copy/move/remove）映射为 Write，
//     多目标（replace/batch）运行中按组拒绝；
//   - PTC run_code 进程内的 node:fs 写不经过 tools/pre-execute：默认放行（已记录边界），
//     不做隐藏开关，空闲与运行中一致。
//
// 明确不做的：
//   - 不注册 fs/write-intent 槽位（single-slot 守卫瀑布无 deny 面，
//     不 shadow 官方 dsh-fs-observation-policy）；
//   - 不做 fs/observed 审计（v1 极薄）；
//   - 不做技能注册/AGENTS.md 注入（安装器职责）；
//   - 不做身份 / 保护集 / claim 判定（守卫是唯一判定实现——本文件只透传 depth、
//     session id 与会话根）；不写 claim / 交接锁（入口 marker 是唯一写者），
//     也不在本文件拼 claim 目录或字段；
//   - 不做 shell 解析：命令内的绝对路径不用于定位根（那是守卫的写入目标提取面），
//     `cd` + 相对写按已接受边界记录。
//
// 纯 ESM、零第三方依赖，仅使用 Node.js 内置模块。dsh 官方插件形态：
// ESM 模块导出 { name, apply }，ctx 由 dsh 注入。
//
// BRIDGE_VERSION: 1.8.1

import { spawn } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';

// 插件元信息：dsh 官方插件形态（name / apply；ctx 由 dsh 注入）。
// 版本戳（安装器与 bridge-check 的契约锚点）：与文件头 BRIDGE_VERSION 标记行同值——
// 双侧按正则提取，标记行格式不得改动。
// 值语义 = 当前发布版本（随发布同步更新，与技能包 INSTALLED_VERSION 同值——
// bridge-check 的版本一致性检查据此判定 loader 与项目副本同版）。
export const name = 'dsh-flow-comet-bridge';
export const version = '1.8.1';

// guard 与协议在工具根内的相对路径常量（随 skill 包分发；两者同一相对布局）。
const HOOK_GUARD_REL = '.dsh/skills/flow-comet/scripts/comet-hook-guard.mjs';
const PROTOCOL_REL = '.dsh/skills/flow-comet/reference/workflow-protocol.json';

// 模块级幂等标记：同一进程内 apply() 被重复调用（热重载/多会话/插件重入）时
// 跳过已注册的监听，避免重复监听（幂等防重入）。
let applied = false;

// ---------------------------------------------------------------------------
// 工具名归一化：dsh 实际工具名 -> guard CLI 契约名（Write/Edit/Bash）
// ---------------------------------------------------------------------------
export function normalizeToolName(toolName) {
  if (typeof toolName !== 'string') return null;
  const lower = toolName.toLowerCase();
  if (lower === 'write' || lower === 'writefile' || lower === 'file-write') return 'Write';
  if (lower === 'edit' || lower === 'editfile' || lower === 'file-edit') return 'Edit';
  // dsh-ops（0.5.0）用独立工具名暴露写入面：官方 write/edit/bash/pwsh 之外
  // 必须同样归一化，否则在启用 dsh-ops 的桌面（hidePwsh + 动态工具）上
  // 写入绕过白名单 = fail-open。ops_write_file/ops_edit_file 用 `path`，
  // mapToolInput 已接受 args.path；ops_bash 的 command 形态直接映射，
  // script_path 形态在 apply 第 4 步跳过形状映射，由第 4.6 步默认放行
  // （脚本体不在命令文本里，共享解析器非 bash 专用）。
  if (lower === 'ops_write_file') return 'Write';
  if (lower === 'ops_edit_file') return 'Edit';
  if (lower === 'ops_bash') return 'Bash';
  // Bash 写命令拦截必须覆盖 Windows 默认 PowerShell 工具形态——dsh 注册名为
  // 'pwsh'(dsh-tool-pwsh 源码实证),缺失会 canonicalName=null → next() 放行,
  // 模型用 Set-Content 等 PowerShell 写命令即可绕过整链拦截(fail-open 缺口)。
  if (
    lower === 'bash' ||
    lower === 'shell' ||
    lower === 'powershell' ||
    lower === 'pwsh' ||
    lower === 'run_command' ||
    lower === 'run-command'
  ) {
    return 'Bash';
  }
  return null;
}

// dsh-ops 文件类工具：copy/move 的写目标是 `to`、remove 是 `path`，三者按 Write
// 映射（move 的源端 path 另判一次）；replace/batch 才是真多目标，运行态按组拒绝。
// 空闲态由流程态门放行。
const OPS_FILE_OPERATION_TOOLS = new Set([
  'ops_copy',
  'ops_move',
  'ops_remove',
  'ops_replace',
  'ops_batch',
]);

export function isOpsFileOperationTool(toolName) {
  if (typeof toolName !== 'string') return false;
  return OPS_FILE_OPERATION_TOOLS.has(toolName.toLowerCase());
}

// copy/move 的目标是 `to`、remove 的目标是 `path`（schema 已确定）；这三者可按单目标
// 交给 Write 判定，只有 replace/batch 才是真多目标、保留组拒绝。
const OPS_SINGLE_TARGET_TOOLS = new Set(['ops_copy', 'ops_move', 'ops_remove']);

export function isSingleTargetOpsFileTool(toolName) {
  if (typeof toolName !== 'string') return false;
  return OPS_SINGLE_TARGET_TOOLS.has(toolName.toLowerCase());
}

export function mapSingleTargetOpsFileTool(toolName, args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    return { ok: false, reason: '工具参数缺失或非对象' };
  }
  const raw = toolName.toLowerCase() === 'ops_remove' ? args.path : args.to;
  if (typeof raw !== 'string' || raw.trim() === '') {
    return { ok: false, reason: toolName + ' 缺少目标路径' };
  }
  return { ok: true, target: raw, input: { file_path: raw } };
}

// ops_move 有两个写面：源端 path 被 unlink（删除/移动），目的端 to 被写入。
// 单目标映射只拿 to 会漏掉源端（可移走 state/协议/源码），所以源端单独取 path，
// 由调用方按 Write 语义再判一次。
export function mapOpsMoveSource(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    return { ok: false, reason: 'ops_move 参数缺失或非对象' };
  }
  if (typeof args.path !== 'string' || args.path.trim() === '') {
    return { ok: false, reason: 'ops_move 缺少源路径' };
  }
  return { ok: true, target: args.path, input: { file_path: args.path } };
}

// PTC transport：run_code 进程内可直接写文件，桥接只看到外层调用——这是已记录边界。
// 默认放行（PTC 是主要使用方式，拒绝会冻死流程）；host 工具子调用仍逐个经过
// tools/pre-execute 判定。没有隐藏的严格模式开关。
export function isPtcTransport(toolName) {
  return typeof toolName === 'string' && toolName.toLowerCase() === 'run_code';
}

// 参数映射：归一化工具名 + 工具参数 -> guard 契约输入。
// 形状不符/缺关键字段 -> { ok: false, reason }（fail-closed，不静默放行）。
export function mapToolInput(canonicalName, args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    return { ok: false, reason: '工具参数缺失或非对象' };
  }
  if (canonicalName === 'Write' || canonicalName === 'Edit') {
    const filePath = args.file_path ?? args.filePath ?? args.path;
    if (typeof filePath !== 'string' || filePath.trim() === '') {
      return { ok: false, reason: '缺少 file_path（Write/Edit 必须提供写入目标）' };
    }
    return { ok: true, target: filePath, input: { file_path: filePath } };
  }
  if (canonicalName === 'Bash') {
    const command = args.command ?? args.cmd ?? args.script;
    if (typeof command !== 'string' || command.trim() === '') {
      return { ok: false, reason: '缺少 command（Bash 必须提供命令内容）' };
    }
    return { ok: true, target: command, input: { command } };
  }
  return { ok: false, reason: '未支持的归一化工具名' };
}

// ---------------------------------------------------------------------------
// 工具根：这次工具调用按哪个根判定（本次工具证据 → 最近的 flow-comet 安装面根）。
//
// 为什么不让会话根当判定基准：dsh 的会话根（session.header.cwd）在会话建立时固定、
// 切不了；但每条 Bash 类调用可以带 args.workdir，文件工具则带写入目标。「会话根在主仓、
// 工具落在 change 树里」正是主仓会话驱动树内 change 的常规形态——判定基准若仍取会话根，
// 树里的写入会被按主仓（可能是另一个 change）的白名单判。
//
// 根证据只有两类（不做 shell 解析：命令内的绝对路径不参与定位根）：
//   · args.workdir（Bash 类工具；先归一 `/d/...` → `D:/...`）；
//   · 文件目标（Write/Edit/OPS 文件工具；只认绝对路径——相对路径按会话根）。
// 判定两步：① 绝对证据路径向上找最近含 `.dsh/skills/flow-comet` 的目录 = 工具根；
//          ② 找不到 → 会话根兜底（会话根 = 会话 cwd 的最近 .git 项目根）。
// 相对证据不切换根：它按会话根解析（相对写入目标与相对 workdir 都是），与守卫对相对
// 写入目标的处理同向；相对 workdir 越界也不额外判（已接受的边界）。
// ---------------------------------------------------------------------------
// Windows 上 Git-Bash 类 shell 把 `D:\<剩余>` 写作 `/d/<剩余>`（dsh 的 workdir 实测
// 就是这个形态）：不归一会被读成「当前盘根下的 \d\<剩余>」，实测直接 spawn ENOENT。
// 形态严格限定单字母盘符根——放宽会把 /dev、/etc、/tmp 一类 POSIX 绝对路径误读成盘符路径。
const DRIVE_ROOT_SPELLING_RE = /^\/([A-Za-z])(?=\/|$)/;

export function normalizeToolWorkdir(value, { osPlatform = process.platform } = {}) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().replace(/^["']|["']$/g, '');
  if (trimmed === '') return null;
  if (osPlatform !== 'win32') return trimmed;
  const match = DRIVE_ROOT_SPELLING_RE.exec(trimmed);
  if (match === null) return trimmed;
  const drive = match[1].toUpperCase() + ':';
  const rest = trimmed.slice(2);
  return rest === '' ? drive + '/' : drive + rest;
}

// 会话 id：claim 文件的键（dsh 会话 header 的 id）。取值面与 sessionCwd 逐级同源；
// 只认非空字符串（空串 / 缺失 / 非字符串 → null，调用方不注入 env、不伪造）。
export function sessionId(exec) {
  const candidates = [
    exec?.agent?.session?.header?.id,
    exec?.agent?.session?.id,
    exec?.session?.header?.id,
    exec?.session?.id,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim() !== '') return candidate.trim();
  }
  return null;
}

// 从起点向上找最近的 flow-comet 安装面根（本平台的窄监听判据 = 同一个谓词）。
// 起点是文件目标时它自己不是目录，天然从父级开始；找不到 → null（调用方按会话根兜底）。
export function locateFlowCometRoot(startPath) {
  if (typeof startPath !== 'string' || startPath.trim() === '') return null;
  let current = realpathExistingPath(path.resolve(startPath));
  for (;;) {
    if (existsSync(path.join(current, '.dsh', 'skills', 'flow-comet'))) return current;
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

// 本次工具证据（仅写面工具；形状不符不在此抛错——形状由参数映射步骤 fail-closed）。
// Bash 类取 args.workdir；Write/Edit 取文件目标的第一个非空别名；OPS 单目标取 to / path。
function toolEvidenceTarget(canonicalName, toolName, args, singleTargetOps) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return null;
  if (canonicalName === 'Bash') {
    if (typeof args.workdir === 'string' && args.workdir.trim() !== '') {
      return { kind: 'workdir', value: args.workdir };
    }
    return null;
  }
  if (canonicalName === 'Write' || canonicalName === 'Edit') {
    for (const key of ['file_path', 'filePath', 'path']) {
      if (typeof args[key] === 'string' && args[key].trim() !== '') {
        return { kind: 'file-target', value: args[key] };
      }
    }
    return null;
  }
  if (singleTargetOps) {
    const mapped = mapSingleTargetOpsFileTool(toolName, args);
    if (mapped.ok) return { kind: 'file-target', value: mapped.target };
  }
  return null;
}

// 工具根解析（纯函数）：{ root, source, evidence, evidenceKind }。
// source = 'workdir' | 'file-target' | 'session-root'；session-root 即兜底（不切换根）。
export function resolveToolRoot({
  sessionRoot = null,
  canonicalName = null,
  toolName = '',
  args = null,
  singleTargetOps = false,
  osPlatform = process.platform,
} = {}) {
  const fallbackRoot =
    typeof sessionRoot === 'string' && sessionRoot.trim() !== '' ? path.resolve(sessionRoot) : null;
  const sessionFallback = {
    root: fallbackRoot,
    source: 'session-root',
    evidence: null,
    evidenceKind: null,
  };
  const evidence = toolEvidenceTarget(canonicalName, toolName, args, singleTargetOps);
  if (evidence === null) return sessionFallback;
  const normalized = evidence.kind === 'workdir'
    ? normalizeToolWorkdir(evidence.value, { osPlatform })
    : evidence.value.trim();
  if (normalized === null || !path.isAbsolute(normalized)) return sessionFallback;
  const located = locateFlowCometRoot(normalized);
  if (located === null) return sessionFallback;
  return { root: located, source: evidence.kind, evidence: normalized, evidenceKind: evidence.kind };
}

// 工具根内协议副本（守卫按同一相对布局解析；本文件只把根内副本指给它）：存在则返回
// 路径，否则 null（缺失时清掉继承值——交给守卫按其包根默认解析，不让陈旧或根外的
// 协议混进判定）。
export function existingRootProtocol(root) {
  const candidate = path.join(root, PROTOCOL_REL);
  return existsSync(candidate) ? candidate : null;
}

// spawn env（纯函数，便于断言）：在父进程 env 上写根 / 协议 / 会话身份 / 身份深度信号。
// 协议或会话身份缺失时**删掉**继承值：子进程按确定性回退（守卫包根默认协议、无 claim），
// 不会因为父进程残留的陈旧值跑到别的根上判定。
export function guardEnv({
  baseEnv = process.env,
  toolRoot = null,
  protocolPath = null,
  sessionIdValue = null,
  sessionRootValue = null,
  agentDepthValue = 0,
} = {}) {
  const env = {
    ...(baseEnv || {}),
    FLOW_COMET_AGENT_DEPTH: String(agentDepthValue),
    // 通道标记与深度成对注入：标记值与本文件唯一注入点同址——守卫侧按精确等值校验，
    // 标记不在场时维度变量不作数（继承形态不成立）。
    FLOW_COMET_AGENT_DEPTH_SOURCE: 'dsh-bridge',
  };
  const assignOrDelete = (key, value) => {
    if (typeof value === 'string' && value !== '') env[key] = value;
    else delete env[key];
  };
  assignOrDelete('FLOW_COMET_RUN_ROOT', toolRoot);
  assignOrDelete('FLOW_COMET_PROTOCOL', protocolPath);
  assignOrDelete('FLOW_COMET_SESSION_ID', sessionIdValue);
  assignOrDelete('FLOW_COMET_SESSION_ROOT', sessionRootValue);
  return env;
}

// ---------------------------------------------------------------------------
// 包含性：Write/Edit 的 file_path 必须解析后仍位于工具根内。
// 插件侧对越界路径直接 fail-closed deny 是**前置层**（该调用不进 guard 子进程），
// 不再是「补 guard fail-open」：guard 的写入目标解析已收敛为单一实现
// resolveWriteTarget（comet-hook-guard.mjs），越界返回 insideRunRoot=false /
// targetRel=null，「runRoot 外写入关断」与 Bash 分支同判拦截（ADR-014 决策 6）——
// 越界写不再静默放行。
// Windows 8.3 短路径（如 LONGYI~1）与长路径在词法上不同，直接 path.relative
// 会把项目内短路径误判为越界；该词法误判的失败方向现为 fail-closed（误 BLOCK），
// 不再是静默放行，故仍先 realpath 展开已存在部分再执行包含性判断（消误拦）。
// realpathSync.native：Windows 上 fs.realpathSync（libuv）不展开 8.3 短名，
// native 变体才会把 LONGYI~1 规范化为 LongYinHaHa（Windows 实证）。
// ---------------------------------------------------------------------------
export function realpathExistingPath(p) {
  try {
    return realpathSync.native(p);
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
      const parent = path.dirname(p);
      if (parent === p) return p;
      try {
        return path.join(realpathExistingPath(parent), path.basename(p));
      } catch {
        return p;
      }
    }
    return p;
  }
}

export function isPathInsideProjectRoot(projectRoot, filePath) {
  const root = path.resolve(projectRoot);
  const resolved = path.resolve(root, filePath);
  const realRoot = realpathExistingPath(root);
  const realTarget = realpathExistingPath(resolved);
  const relative = path.relative(realRoot, realTarget);
  return (
    relative === '' ||
    (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))
  );
}

// ---------------------------------------------------------------------------
// 流程态门（读**工具根**的状态：空闲态根外写放行、运行态维持现状、解析失败/未知
// 状态 fail-closed）。
//
// 语义锚定守卫的 active-change 门（同一规则，不另造一套）：
//   ① 无 activeChange（无论 status；与「无 state 文件」同语义，覆盖旧 state 归档后）→ 放行
//   ② running（status==='running' || undefined，且有 activeChange，fail-closed 向后兼容）→ 白名单校验
//   ③ completed（归档后）→ 放行；其它 status → fail-closed
//
// 读状态对齐 guard readStateJson（comet-hook-guard.mjs L1682-1694）：
// BOM 容错（外部写入可能带 UTF-8 BOM -> .toString('utf8').replace(/^\uFEFF/,'')）+ JSON.parse。
// 返回 { ok:true, state }；无文件 -> { ok:false, reason:'no-state' }；
// JSON 解析失败 / 其它读失败 -> { ok:false, reason:'parse-error' }（fail-closed 标记，
// 不静默当作无 state 放行）。
// ---------------------------------------------------------------------------
/**
 * Read the flow state of the tool root with UTF-8 BOM tolerance (mirrors guard readStateJson).
 * Returns { ok:false, reason:'no-state' } when the file is absent, or
 * { ok:false, reason:'parse-error' } on read/parse failure or non-object JSON
 * (fail-closed — never treated as idle), else { ok:true, state }.
 */
export function readFlowState(projectRoot) {
  const stateFile = path.join(projectRoot, '.flow-comet', 'flow-comet-state.json');
  let raw;
  try {
    raw = readFileSync(stateFile);
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      // 无 state 文件（无活跃 workflow / 新克隆仓库）——与 guard「(no active workflow)」同语义
      return { ok: false, reason: 'no-state' };
    }
    // 其它读失败（EISDIR 目录等）同样 fail-closed，不当作空闲放行
    return { ok: false, reason: 'parse-error' };
  }
  try {
    // 容忍 UTF-8 BOM（对齐 guard readStateJson L1682-1694 的 BOM strip）
    const parsed = JSON.parse(raw.toString('utf8').replace(/^\uFEFF/, ''));
    // 非对象（null/标量/数组）= 损坏 state：fail-closed，不得当空闲放行
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, reason: 'parse-error' };
    }
    return { ok: true, state: parsed };
  } catch {
    return { ok: false, reason: 'parse-error' };
  }
}

// 判定：复用 guard L1882-1895 规则 -> 'idle' | 'running' | 'error'（fail-closed）。
/**
 * Classify flow state into 'idle' | 'running' | 'error' (fail-closed),
 * mirroring comet-hook-guard.mjs L1882-1895.
 */
export function judgeFlowState(readResult) {
  if (!readResult.ok) {
    // 无 state 文件 = 无活跃 workflow -> idle；JSON 解析失败 -> error（fail-closed 不视为空闲）
    return readResult.reason === 'no-state' ? 'idle' : 'error';
  }
  const state = readResult.state;
  // ① 无 activeChange（无论 status；与「无 state 文件」同语义）-> idle
  if (!state.activeChange) return 'idle';
  // ② running（status==='running' || undefined，且有 activeChange）-> running
  const running = state.status === 'running' || state.status === undefined;
  if (running) return 'running';
  // ③ completed（归档后）-> idle；其它未知 status -> error（fail-closed）
  if (state.status === 'completed') return 'idle';
  return 'error';
}

// 去掉 heredoc 正文（保留命令行本身）后的可见命令文本：heredoc 正文里的 claim/handover 字样只是
// 文档数据，不是入口 marker（守卫的 marker 扫描同样跳过 heredoc 正文；注释仍保留，因为注释里的
// marker 是合法入口声明）。只做最小的词法扫描，不做完整 shell 解析。
function commandWithoutHeredocBodies(command) {
  const lines = String(command).split('\n');
  const out = [];
  let pending = [];
  const openersFor = (line) => {
    const found = [];
    let quote = null;
    for (let index = 0; index < line.length; index += 1) {
      const char = line[index];
      if (quote !== null) {
        if (char === '\\' && quote === '"') { index += 1; continue; }
        if (char === quote) quote = null;
        continue;
      }
      if (char === "'" || char === '"') { quote = char; continue; }
      if (char === '\\') { index += 1; continue; }
      if (char === '#' && (index === 0 || /\s/.test(line[index - 1]))) break;
      if (char !== '<' || line[index + 1] !== '<' || line[index + 2] === '<') continue;
      let cursor = index + 2;
      let stripTabs = false;
      if (line[cursor] === '-') { stripTabs = true; cursor += 1; }
      while (cursor < line.length && /\s/.test(line[cursor])) cursor += 1;
      if (cursor >= line.length) continue;
      let delimiter = '';
      if (line[cursor] === "'" || line[cursor] === '"') {
        const quoteChar = line[cursor];
        cursor += 1;
        while (cursor < line.length && line[cursor] !== quoteChar) { delimiter += line[cursor]; cursor += 1; }
        if (line[cursor] === quoteChar) cursor += 1;
      } else {
        while (cursor < line.length && !/[\s;&|<>()]/.test(line[cursor])) { delimiter += line[cursor]; cursor += 1; }
        if (delimiter.startsWith('\\')) delimiter = delimiter.slice(1);
      }
      if (delimiter !== '') found.push({ delimiter, stripTabs });
      index = cursor - 1;
    }
    return found;
  };
  for (const line of lines) {
    if (pending.length > 0) {
      const current = pending[0];
      const candidate = current.stripTabs ? line.replace(/^\t+/, '') : line;
      if (candidate.replace(/\r$/, '') === current.delimiter) pending.shift();
      continue;
    }
    out.push(line);
    pending = openersFor(line);
  }
  return out.join('\n');
}

// 入口 marker（claim / 交接）的写出口在守卫：空闲态普通调用保持直接放行；命令文本可能携带
// marker 时必须把调用交给守卫处理。桥接不复制 marker 词法，只做保守的触发检测——多调用一次
// 只会走守卫既有的空闲判定，不会引入相位限制。
export function mayCarryEntryMarker(command) {
  if (typeof command !== 'string' || command === '') return false;
  const visible = commandWithoutHeredocBodies(command);
  if (!visible.includes('--root')) return false;
  const claim = /(?:^|[\s;|&(){}'"#`])claim(?=[\s;|&(){}'"#`]|$)/.test(visible);
  const handover = /(?:^|[\s;|&(){}'"#`])handover(?=[\s;|&(){}'"#`]|$)/.test(visible);
  return claim || handover;
}

// ---------------------------------------------------------------------------
// 会话 cwd 与项目判定
// ---------------------------------------------------------------------------
// 从 exec 上下文逐级回退取得会话 cwd。锚定字段 = exec.agent.session.header.cwd
// （dsh 源码核实，rc.6——逐会话）；缺失时逐级回退 exec 上下文其它路径字段。
// 无法确定会话 cwd -> null（监听侧按窄监听语义 fail-open 于非判定场景）。
export function sessionCwd(exec) {
  const candidates = [
    exec?.agent?.session?.header?.cwd,
    exec?.agent?.session?.cwd,
    exec?.agent?.cwd,
    exec?.session?.header?.cwd,
    exec?.session?.cwd,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim() !== '') return candidate;
  }
  return null;
}

// 代理身份读取（dsh 子代理=执行者）：dsh 子代理 spawn/fork provider 的
// childSessionMeta 把 delegationDepth=parentDepth+1 写入子代理 session header
// （dsh-subagent 源码锚定，rc.6）——协调者=0/缺失，子代理>0。从 exec.agent.session
// 读取（与 sessionCwd 同级字段）。本纯函数只负责**取值与归一化**（非法值一律 0，
// fail-closed 语义）；身份语义的判定在守卫侧（经 runGuard 以 env 透传），
// 桥接不自行裁决身份放行（L-067）。
export function agentDepth(exec) {
  const depth = exec?.agent?.session?.header?.delegationDepth;
  return typeof depth === 'number' && Number.isFinite(depth) && depth > 0 ? depth : 0;
}

// 最近 .git 祖先 = 项目根（.git 可为目录或文件——worktree/submodule 形态）。
// 上溯到文件系统根仍未找到 -> cwd 本身。
export function findProjectRoot(cwd) {
  let current = path.resolve(cwd);
  for (;;) {
    if (existsSync(path.join(current, '.git'))) return current;
    const parent = path.dirname(current);
    if (parent === current) return path.resolve(cwd);
    current = parent;
  }
}

// 项目本地 guard 绝对路径。
export function resolveGuardPath(projectRoot) {
  return path.join(projectRoot, HOOK_GUARD_REL);
}

// ---------------------------------------------------------------------------
// 决策映射：guard 子进程 exit code -> 插件决策（可测纯函数）
// exit 0 放行 / exit 2 拦截（BLOCK 消息 + 恢复指引透传）/ 其它 fail-closed。
// ---------------------------------------------------------------------------
export function mapGuardExit(code, stderr, stdout) {
  if (code === 0) return { kind: 'allow' };
  if (code === 2) {
    const detail = (stderr || stdout || '').trim();
    return {
      kind: 'deny',
      reason:
        'dsh-flow-comet-bridge: 写入被 flow-comet 白名单拦截\n' +
        (detail ? detail + '\n' : '') +
        '恢复指引：请将写入目标调整到当前节点允许的路径前缀，或先完成当前节点流程后再写；如认为判定有误，请检查 .flow-comet/flow-comet-state.json 与协议白名单。',
    };
  }
  return {
    kind: 'error',
    message: '判定脚本异常退出（code=' + String(code) + '）: ' + (stderr || stdout || '').trim(),
  };
}

// ---------------------------------------------------------------------------
// 判定核心子进程调用（stdin JSON {tool_name, tool_input} -> exit code）
// guardContext = { toolRoot, protocolPath, sessionIdValue, sessionRootValue,
//                  agentDepthValue, signal }：根 / 协议 / 会话身份与身份深度信号。
// ---------------------------------------------------------------------------
function runGuard(guardContext, canonicalName, toolInput) {
  return new Promise((resolve) => {
    const guardPath = resolveGuardPath(guardContext.toolRoot);
    const child = spawn(
      process.execPath,
      // 平台标记必须显式传 dsh：守卫按 argv 识别平台（缺省回落 claude-code）——
      // 不传会让 dsh 会话的 claim.platform 记错，平台相关解析（根内安装面/恢复命令）也会按错平台找。
      [guardPath, 'before_tool', '--platform', 'dsh'],
      {
        // cwd 必须 = 工具根（硬性）：相对 file_path 按 cwd 解析，cwd≠工具根会 fail-open；
        // 不得以设 env 替代 cwd。工具根同时是 RUN_ROOT 的取值——守卫的相对路径基准一致。
        cwd: guardContext.toolRoot,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        signal: guardContext.signal,
        // 根 / 协议 / 会话身份 / 身份深度信号统一由 guardEnv 构造：环境变量里既有本次
        // 判定的根与根内协议，也有会话身份（claim 的键与会话根）。身份与保护集的整条
        // 判据由守卫独占实现——桥接不复制保护集判定、不复制白名单逻辑（单一权威）。
        // 通道标记与深度**成对**注入：守卫按精确等值校验，标记不在场时深度不作数。
        env: guardEnv({
          baseEnv: process.env,
          toolRoot: guardContext.toolRoot,
          protocolPath: guardContext.protocolPath,
          sessionIdValue: guardContext.sessionIdValue,
          sessionRootValue: guardContext.sessionRootValue,
          agentDepthValue: guardContext.agentDepthValue,
        }),
      },
    );
    let stdout = '';
    let stderr = '';
    // 超时与中止 fail-closed：guard 阻塞 / 调用方取消 → error 决策（不静默、不永久挂起；EPIPE 兜底防宿主崩溃）
    const GUARD_TIMEOUT_MS = 15000;
    let settled = false;
    const finish = (decision) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(decision);
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish({ kind: 'error', message: '判定脚本超时（' + GUARD_TIMEOUT_MS + 'ms）' });
    }, GUARD_TIMEOUT_MS);
    timer.unref?.();
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    // 子进程先退出时 stdin 异步抛 EPIPE——兜底监听，避免未处理流错误
    child.stdin.on('error', () => { /* 写入失败可忽略——close 兜底决策 */ });
    child.on('error', (error) => {
      finish({ kind: 'error', message: error.message });
    });
    child.on('close', (code) => {
      finish(mapGuardExit(code, stderr, stdout));
    });
    child.stdin.end(JSON.stringify({ tool_name: canonicalName, tool_input: toolInput }));
  });
}

// ---------------------------------------------------------------------------
// 插件入口
// ---------------------------------------------------------------------------
export function apply(ctx) {
  if (applied) {
    console.log('[dsh-flow-comet-bridge] apply skipped: already applied in this process');
    return;
  }
  applied = true;

  ctx.on('tools/pre-execute', async (exec, next) => {
    // 整链 try/catch（fail-closed 语义延伸）：从工具根判定到 spawn 决策映射的任何
    // 未预期异常（如 spawn 异常竞态下 child.stdin.end 抛 TypeError）→ WARN + fail-closed
    // deny——不静默、不挂起、不放行（监听器未捕获异常对 dsh 未定义，可能挂起或 fail-open）。
    try {
      // 1. 工具名归一化：非 Write/Edit/Bash 且非受控例外不处理（放行）。
      //    受控例外：
      //    - PTC transport（run_code）：默认放行（进程内直写是已记录边界）；
      //    - OPS 单目标工具（copy/move/remove）：目标确定，映射为 Write 交给 guard；
      //    - OPS 多目标工具（replace/batch）：运行中按组拒绝。
      const toolName = typeof exec?.name === 'string' ? exec.name : '';
      const canonicalName = normalizeToolName(toolName);
      const ptcTransport = isPtcTransport(toolName);
      const opsFileOperation = isOpsFileOperationTool(toolName);
      const singleTargetOps = isSingleTargetOpsFileTool(toolName);
      if (!canonicalName && !ptcTransport && !opsFileOperation && !singleTargetOps) {
        return next();
      }
      // ops_bash 的 script_path 形态：命令体在文件里，mapToolInput 无法静态判定。
      // 空闲态维持原行为（放行），运行态在第 4.6 步拒绝。
      const args = exec?.arguments;
      const scriptPathOnly =
        canonicalName === 'Bash' &&
        args &&
        typeof args === 'object' &&
        !Array.isArray(args) &&
        typeof args.script_path === 'string' &&
        args.script_path.trim() !== '' &&
        !(typeof args.command === 'string' && args.command.trim() !== '') &&
        !(typeof args.cmd === 'string' && args.cmd.trim() !== '') &&
        !(typeof args.script === 'string' && args.script.trim() !== '');

      // 2. 会话根（兜底基准）：会话 cwd 的最近 .git 项目根，形态归一化为长形态
      //    （realpath 展开 8.3 短路径——短形态根 + 长形态 file_path 会让守卫的词法
      //    path.relative 解析出 target=null，白名单跳过 = 协调者写源码 fail-open）。
      //    无法确定会话 cwd -> next()（窄监听 fail-open 于非判定场景）。
      const cwd = sessionCwd(exec);
      if (!cwd) {
        return next();
      }
      const sessionRoot = realpathExistingPath(findProjectRoot(cwd));

      // 2.5 工具根：本次工具证据（Bash 类的 workdir / 写面工具的文件目标）→ 最近的
      //     flow-comet 安装面根；证据取不到时按会话根兜底。会话根只作兜底——dsh 的
      //     会话根切不了，而 workdir / 文件目标才是这次调用的真实落点。
      const resolvedRoot = resolveToolRoot({
        sessionRoot,
        canonicalName,
        toolName,
        args,
        singleTargetOps,
      });
      const toolRoot = resolvedRoot.root === null ? sessionRoot : resolvedRoot.root;
      const rootSourceLabel =
        resolvedRoot.source === 'workdir'
          ? '工具 workdir'
          : resolvedRoot.source === 'file-target'
            ? '工具文件目标'
            : '会话根兜底';

      // 3. 窄监听：工具根下必须存在 .dsh/skills/flow-comet（安装器装的项目级 skill）
      //    才处理；不存在 -> next()（窄监听硬性契约——非 flow-comet 项目零拦截零开销）。
      if (!existsSync(path.join(toolRoot, '.dsh', 'skills', 'flow-comet'))) {
        return next();
      }

      // 3.5 身份信号先于路径判据（ADR-014 决策 2）：下面的 workdir 拒绝与多目标组拒绝
      //     只作用于协调者（agentDepth === 0）。子代理是执行者，这些拒绝若前置于身份判定，
      //     会让运行中的流程失去 ops_replace / ops_batch 等执行工具。
      const agentDepthValue = agentDepth(exec);
      const isCoordinator = agentDepthValue === 0;

      // 3.6 Bash 类工具的绝对 workdir 在工具根外：相对写入的真实落点与守卫按工具根解析的
      //     结果不一致（实测 fail-open）。workdir 先按同一条归一规则（/d/... → D:/...）取
      //     绝对形态，再判是否在根内——按工具语义（有 workdir）判定而不是按别名，避免换
      //     工具名绕过；仅绝对路径、仅协调者、仅运行态（空闲由 4.5 放行）。workdir 自身
      //     是工具根证据时必然在根内；落到会话根兜底时才可能越界。相对 workdir 与命令内
      //     cd 是已记录边界，不在此处误拦。
      const toolWorkdir = canonicalName === 'Bash' ? normalizeToolWorkdir(args?.workdir) : null;
      let workdirOutsideProject = false;
      if (isCoordinator && toolWorkdir !== null && path.isAbsolute(toolWorkdir)) {
        workdirOutsideProject = !isPathInsideProjectRoot(toolRoot, toolWorkdir);
      }

      // 4. 参数映射（仅 canonical 写工具 + OPS 单目标）：形状不符/缺关键字段 ->
      //    WARN + fail-closed deny。形状 fail-closed 在任意态生效（含空闲态）。
      let mapped = null;
      if ((canonicalName && !scriptPathOnly) || singleTargetOps) {
        mapped = canonicalName && !scriptPathOnly
          ? mapToolInput(canonicalName, exec?.arguments)
          : mapSingleTargetOpsFileTool(toolName, exec?.arguments);
        if (!mapped.ok) {
          const reason =
            'dsh-flow-comet-bridge: 工具 ' +
            String(exec?.name) +
            ' 参数形状不符（' +
            mapped.reason +
            '）——fail-closed 拒绝';
          console.warn(reason);
          return { kind: 'deny', reason };
        }
      }

      // 4.5 流程态门（读**工具根**的状态）：空闲态的项目外写入对齐 CC/Codex 的
      //     active-change 门语义放行（旧版无条件包含性校验会误 deny）；只有运行中的活跃
      //     workflow 才参与包含性/guard 拦截；解析失败/未知状态 fail-closed，不视为空闲。
      //     语义锚定守卫的 active-change 门（①无 activeChange 放行 / ② activeChange +
      //     running|undefined 走白名单校验 / ③ completed 放行、其它 fail-closed）——
      //     判定逻辑在 readFlowState/judgeFlowState 中以等价小工具复用，注释锚定防漂移。
      const flowState = judgeFlowState(readFlowState(toolRoot));
      const markerCandidate =
        canonicalName === 'Bash' &&
        mapped !== null &&
        mapped.ok &&
        mayCarryEntryMarker(mapped.input.command);
      if (flowState === 'idle' && !markerCandidate) {
        // 空闲态（无 state / 无 activeChange / completed）：直接放行，跳过包含性 deny 与
        // guard 白名单（与 CC/Codex 一致：空闲态零拦截开销）。带入口 marker 的命令除外：
        // claim / 交接锁的写出口在守卫，必须调用守卫落盘后再按既有空闲规则放行。
        return next();
      }
      if (flowState === 'error') {
        // 解析失败 / 状态异常：fail-closed deny，不得当空闲放行（防异常被静默放行）。
        const reason =
          'dsh-flow-comet-bridge: .flow-comet/flow-comet-state.json 解析失败或状态异常——fail-closed 拒绝';
        console.warn(reason);
        return { kind: 'deny', reason };
      }

      // 4.6 运行态的受控例外：
      //     - run_code：默认放行（进程内直写是已记录边界；host 子调用仍逐个判定）；
      //     - Bash 类的绝对 workdir 在工具根外：拒绝（fail-open 缓解；相对 workdir、
      //       命令内 cd、官方 bash/pwsh 是已记录边界）；
      //     - script_path：默认放行（脚本体不在命令文本里，共享解析器非 bash 专用）；
      //     - replace/batch：真多目标，按组拒绝；copy/move/remove 已在第 4 步映射为 Write。
      if (workdirOutsideProject) {
        const reason =
          'dsh-flow-comet-bridge: Bash 类工具（' +
          toolName +
          '）的 workdir 解析到工具根 "' +
          toolRoot +
          '" 之外（' +
          rootSourceLabel +
          '），运行中无法保证写入目标与白名单判定一致——拒绝；请在目标根内执行（带绝对 workdir），或结束/归档当前流程';
        console.warn(reason);
        return { kind: 'deny', reason };
      }
      if (scriptPathOnly) {
        // 协调者的 script_path 是两步绕过：先把脚本写进白名单目录（.specs/），再执行它
        // 去写源码——脚本体不在命令文本里，共享解析器（codexWriteTargetsFromCommand）
        // 并非 bash 专用，无法判定内容。运行中的协调者拒绝；子代理是执行者，放行。
        if (isCoordinator) {
          const reason =
            'dsh-flow-comet-bridge: 运行中的协调者不能用 ops_bash 的 script_path（脚本体不在命令文本里，写入目标无法判定）——请改用 command 形式，或结束/归档当前流程';
          console.warn(reason);
          return { kind: 'deny', reason };
        }
        return next();
      }
      if (ptcTransport) {
        // PTC 默认放行：它是主要使用方式；进程内直写是已记录边界。
        // 不做隐藏开关；host 工具子调用仍逐个经过 tools/pre-execute 判定。
        return next();
      }
      if (opsFileOperation && !singleTargetOps) {
        // 只有 replace/batch 是真多目标；copy/move/remove 已在第 4 步映射为 Write。
        // 协调者按组拒绝；子代理是执行者，identity 通道放行（最小保护集不覆盖这两个形态，
        // 已在分发参考页记录）。
        if (isCoordinator) {
          const reason =
            'dsh-flow-comet-bridge: OPS 多目标工具 "' +
            toolName +
            '" 在流程运行中的目标无法逐项判定，协调者按组拒绝——请在流程外执行，或结束/归档当前流程';
          console.warn(reason);
          return { kind: 'deny', reason };
        }
        return next();
      }
      // running（activeChange + status running/undefined）：继续走既有第 5 步包含性校验、
      // 5.5 身份信号透传、第 6 步 guard 判定（身份与保护集统一由守卫裁决）。
      // OPS 单目标工具以 Write 的语义进入包含性校验与 guard。
      const guardToolName = canonicalName || (singleTargetOps ? 'Write' : null);

      // 5. 包含性校验（Write/Edit）：越界直接 deny，不进 guard。
      if (guardToolName === 'Write' || guardToolName === 'Edit') {
        if (!isPathInsideProjectRoot(toolRoot, mapped.target)) {
          const reason =
            'dsh-flow-comet-bridge: 写入目标 "' +
            mapped.target +
            '" 不在项目根 "' +
            toolRoot +
            '" 内（工具根来源：' +
            rootSourceLabel +
            '）——越界写入已拒绝，未进入 guard 判定';
          console.warn(reason);
          return { kind: 'deny', reason };
        }
        // 通过后传规范化长路径（realpath 展开 8.3 短路径）——guard 的写入目标解析
        // resolveWriteTarget 只做词法 path.relative：短路径会被判为根外（targetRel=null），
        // 失败方向是「runRoot 外写入关断」下的**误 BLOCK**（fail-closed），不再是
        // target=null 跳过白名单判定的静默放行。
        const normalizedTarget = realpathExistingPath(path.resolve(toolRoot, mapped.target));
        mapped.target = normalizedTarget;
        mapped.input.file_path = normalizedTarget;
      }

      // 5.5 代理身份信号：agentDepth(exec) > 0 = 子代理（执行者，已在 3.5 读出）。桥接**不再短路**——
      //     身份信号随守卫调用透传（env FLOW_COMET_AGENT_DEPTH + 通道标记
      //     FLOW_COMET_AGENT_DEPTH_SOURCE），身份判定与最小保护集
      //     拦截的整条判据由守卫独占实现（ADR-014 决策 5：保护集
      //     判据不得出现第二份实现，L-067）。既有纪律保持：形状 fail-closed 与工具根
      //     包含性校验在上方已执行——子代理也不得越界写工具根外 / 参数形状不符。
      // 5.6 ops_move 的源端：path 会被 unlink，按 Write 语义单独判一次（目的端已在
      //     上方按 to 判过）。先做包含性校验，再在 guard 存在时跑同一 guard。
      let moveSource = null;
      if (toolName.toLowerCase() === 'ops_move') {
        const sourceMapped = mapOpsMoveSource(exec?.arguments);
        if (!sourceMapped.ok) {
          const reason =
            'dsh-flow-comet-bridge: 工具 ops_move 参数形状不符（' +
            sourceMapped.reason +
            '）——fail-closed 拒绝';
          console.warn(reason);
          return { kind: 'deny', reason };
        }
        if (!isPathInsideProjectRoot(toolRoot, sourceMapped.target)) {
          const reason =
            'dsh-flow-comet-bridge: ops_move 的源路径 "' +
            sourceMapped.target +
            '" 不在项目根 "' +
            toolRoot +
            '" 内（工具根来源：' +
            rootSourceLabel +
            '）——越界移动已拒绝，未进入 guard 判定';
          console.warn(reason);
          return { kind: 'deny', reason };
        }
        const normalizedSource = realpathExistingPath(path.resolve(toolRoot, sourceMapped.target));
        sourceMapped.target = normalizedSource;
        sourceMapped.input.file_path = normalizedSource;
        moveSource = sourceMapped;
      }

      // 6. 工具根里的 guard 调用。guard 文件缺失（安装未完成/被删除）-> WARN +
      //    next() 放行（不阻断非 flow-comet 语义）；spawn 异常（ENOENT 等）->
      //    fail-closed deny + WARN（与错误即阻断语义对齐）。
      const guardPath = resolveGuardPath(toolRoot);
      if (!existsSync(guardPath)) {
        console.warn(
          '[dsh-flow-comet-bridge] WARN: 工具根内的 guard 缺失（安装未完成或已被删除）——放行: ' +
            guardPath,
        );
        return next();
      }
      // 根 / 协议 / 会话身份：根 = 工具根；协议 = 工具根内副本（根内缺失则清掉继承值，
      // 交给守卫按其包根默认解析）；会话身份 = header 的 id 与会话根——claim 落在会话根、
      // 键是 session id，守卫据此识别本次调用的会话目标（本文件只透传，不做归属判定）。
      const guardContext = {
        toolRoot,
        protocolPath: existingRootProtocol(toolRoot),
        sessionIdValue: sessionId(exec),
        sessionRootValue: sessionRoot,
        agentDepthValue,
        signal: exec?.signal,
      };

      if (moveSource) {
        const sourceDecision = await runGuard(guardContext, 'Write', moveSource.input);
        if (sourceDecision.kind === 'deny') {
          return { kind: 'deny', reason: sourceDecision.reason };
        }
        if (sourceDecision.kind !== 'allow') {
          const reason =
            'dsh-flow-comet-bridge: ops_move 源端判定失败（fail-closed 拒绝）: ' +
            sourceDecision.message;
          console.warn(reason);
          return { kind: 'deny', reason };
        }
      }

      const decision = await runGuard(guardContext, guardToolName, mapped.input);
      if (decision.kind === 'allow') {
        return next();
      }
      if (decision.kind === 'deny') {
        return { kind: 'deny', reason: decision.reason };
      }

      // 其它错误态：fail-closed deny + WARN。
      const reason =
        'dsh-flow-comet-bridge: 判定核心调用失败（fail-closed 拒绝）: ' + decision.message;
      console.warn(reason);
      return { kind: 'deny', reason };
    } catch (error) {
      const detail = error && error.message ? error.message : String(error);
      console.warn('[dsh-flow-comet-bridge] WARN: 桥接器内部异常: ' + detail);
      return { kind: 'deny', reason: '桥接器内部异常' };
    }
  });
}
