// change 根解析（单一入口）：这次工具调用按哪个 change 根判定，只在这里回答一次。
//
// 为什么单独立模块：change 的状态与工件可以在它自己的 git worktree 里，而会话根（平台给会话的
// 项目根）仍在主检出——CC / Codex 的载荷 `cwd` 就是会话根，不是工具 cwd；dsh 的会话根切不了、
// 但每次 Bash 调用带 `args.workdir`。根证据只有三类：文件目标的绝对路径、dsh `args.workdir`、
// 命令内的绝对路径。把三类证据、claim（会话目标 change 及其当前允许写根）与会话根状态收进一处，
// 守卫 / 桥接 / 引擎提示才可能给出同一个答案；各写一份推导必然在「证据承载谁」「claim.root 算
// 不算根外」上分叉。
//
// 边界（与 DESIGN 的根解析 / 会话 claim / 引擎协议随根切换 / 平台隔离区放行、ADR-028 一一对应）：
//   · 不做 shell `cd` 解析：CC / Codex 主仓会话的 `cd` + 相对路径写是已接受的边界（见 ADR-028）。命令串
//     由调用方（守卫的写入目标提取器）解析，本模块只消费「命令内绝对路径」。
//   · 不新增 state 字段、不写 state：只读 `activeChange` / `status`；会话目标由独立 claim 文件承载
//     （change-claim.mjs），运行时状态仍是单文件 JSON。
//   · 不写第二份根链：运行根（FLOW_COMET_RUN_ROOT / cwd）由 run-root.mjs 回答；本模块只回答
//     「change 根」，并复用 protocol-utils 的路径包含判据与 state-schema 的状态文件常量。
//   · 协议必须在解析后的根内：外部传入的协议路径若落在根外，不作为生效路径（根内安装面的
//     reference/workflow-protocol.json 优先），由调用方按 `protocol.code` fail-closed。
//
// 判据（AC-4 ①~⑤ 与 F1）：
//   目标 change 优先：claim.change > 会话根 state.activeChange（运行中才算；completed / 空 = 空闲）。
//   根承载目标 ⇔ 该根 state.activeChange === 目标 且 status !== 'completed'。
//   判定根（running）：claim.root 优先（= 会话目标 change 的当前允许写根：阶段 1=树、阶段 2=主仓）；
//     无 claim 时取证据里承载目标的根；否则取承载目标的会话根；都无 → 停。
//   写入目标根 ≠ 允许写根 → 根外（OUTSIDE_CLAIM_ROOT / OUTSIDE_ROOT）。有 claim 时运行中拦；
//     空闲不替守卫裁决（本模块只给 status / 分类 / foreignChangeRoots）。
//   文件目标向上找含 state 或平台安装面的最近根；相对路径按会话根（CC / Codex 主仓 Bash 的
//     接受边界）。dsh `args.workdir` 先归一 `/d/...` → `D:/...`（实测：POSIX 形态直接 spawn ENOENT）。
//   拿不到根 / claim 失效 / 状态读不出 / 同一目标在两个根 → fail-closed，错误码 + 可照抄恢复。
//
// 返回值（调用方按 status / code 分派，不解析报文文本）：
//   ok:false → { code, message, detail, recovery, commands, context }（直接 BLOCKED / 停）
//   ok:true  → { status: 'running'|'idle', targetChange, root, rootSource, allowedRoot, allowedSource,
//                claim, claimRootMatched, evidence[], writes[], verdict: 'inside'|'outside'|'unspecified',
//                blocked, blockReason, foreignChangeRoots[], protocol, warnings[] }
// 守卫用法：ok:false → 停；status:'idle' → 按既有空闲规则（只拦 state），foreignChangeRoots 供
// CC 隔离区 carve-out；status:'running' → 用 root 读 state / 协议并算 targetRel，blocked → 根外拦截。
// 注意：CC `.claude/worktrees/**` 下**无 state** 的隔离区按既有隔离区规则放行——本模块会把它
// 报告为 rootKind='uninitialized' / rootMarker='install-surface'（而不是替守卫裁决），调用方须先判
// 该前缀与无 state 再决定 blocked 是否生效；有 state 时按本模块的分类（activeChange 是否=目标）判。
import { existsSync, readFileSync, statSync } from 'fs';
import path from 'path';
import { workflowPathInside } from '../protocol-utils.mjs';
import { RUNTIME_DIR, RUNTIME_STATE_FILE_NAME } from '../state-schema.mjs';

// ---------- 可测错误码与证据类型（稳定契约，不随报文措辞漂移） ----------
export const CHANGE_ROOT_CODES = Object.freeze({
  EVIDENCE_INVALID: 'tool-evidence-invalid',
  EVIDENCE_UNRESOLVED: 'tool-evidence-unresolved',
  ROOT_NOT_FOUND: 'change-root-not-found',
  STATE_UNREADABLE: 'state-unreadable',
  CLAIM_MALFORMED: 'claim-malformed',
  CLAIM_EXPIRED: 'claim-expired',
  CLAIM_CHANGE_MISMATCH: 'claim-change-mismatch',
  CLAIM_CONFLICT: 'claim-root-hosts-other-change',
  CLAIM_ROOT_MISSING: 'claim-root-missing',
  TARGET_ROOT_CONFLICT: 'target-root-conflict',
  OUTSIDE_CLAIM_ROOT: 'outside-claim-root',
  OUTSIDE_ROOT: 'outside-change-root',
  PROTOCOL_OUTSIDE_ROOT: 'protocol-outside-root',
  PROTOCOL_NOT_IN_ROOT: 'protocol-not-in-root',
});

export const CHANGE_ROOT_EVIDENCE_KINDS = Object.freeze(['file-target', 'workdir', 'command-path']);

// 平台安装面（相对项目根）：根标记与根内协议副本都按这张表取——新增平台 = 加一行，不另写第二份判据。
export const PLATFORM_SKILL_ROOTS = Object.freeze({
  'claude-code': '.claude/skills/flow-comet',
  codex: '.agents/skills/flow-comet',
  dsh: '.dsh/skills/flow-comet',
});
const PLATFORM_ORDER = Object.freeze(['claude-code', 'codex', 'dsh']);
const PROTOCOL_REFERENCE_FILE = Object.freeze(['reference', 'workflow-protocol.json']);

// ---------- 路径拼写归一（dsh workdir 的 POSIX 盘符形态） ----------
// Windows 上 Git-Bash 类 shell 把 `D:\<剩余>` 写作 `/d/<剩余>`（同 comet-hook-guard 的写入目标归一
// 规则）。dsh 的 `args.workdir` 实测就是这个形态，不归一会被读成「当前盘根下的 \d\<剩余>」；
// 实测 POSIX 形态直接 spawn ENOENT。形态严格限定单字母盘符根：放宽会把 /dev、/etc、/tmp 一类
// POSIX 绝对路径误读成 <盘符>:\...。非 win32 平台不归一（那里它就是货真价实的绝对路径）。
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

// ---------- 平台安装面与根内协议 ----------
export function platformSkillRoot(root, platform) {
  if (!isNonEmptyString(root) || !isNonEmptyString(platform)) return null;
  const relative = PLATFORM_SKILL_ROOTS[platform];
  return relative === undefined ? null : path.join(root, ...relative.split('/'));
}

export function platformSkillRootCandidates(root, platform = null) {
  if (!isNonEmptyString(root)) return [];
  const ordered = isNonEmptyString(platform) && PLATFORM_SKILL_ROOTS[platform] !== undefined
    ? [platform]
    : PLATFORM_ORDER;
  return ordered.map((id) => ({
    platform: id,
    relative: PLATFORM_SKILL_ROOTS[id],
    absolute: platformSkillRoot(root, id),
  }));
}

// 协议是否落在根内（词法包含 + 大小写折叠，与守卫对同一文件的判定同口径）。单一判据来源是
// protocol-utils 的 workflowPathInside——本模块不写第二份路径包含规则。
export function protocolInsideRoot(root, protocolPath, { osPlatform = process.platform } = {}) {
  if (!isNonEmptyString(root) || !isNonEmptyString(protocolPath)) return false;
  const absoluteRoot = path.resolve(root);
  const absoluteProtocol = path.resolve(absoluteRoot, protocolPath);
  const fold = (value) => (isCaseInsensitivePlatform(osPlatform) ? value.toLowerCase() : value);
  return workflowPathInside(fold(absoluteRoot), fold(absoluteProtocol));
}

// 根内生效协议：传入协议在根内 → 用它；在根外 → 改用根内安装面的 reference/workflow-protocol.json
// （ADR-028：根=树时读树内协议）。根内没有副本时 path=null 并给错误码，由调用方 fail-closed。
export function resolveRootProtocol({ root, protocolPath = null, platform = null, osPlatform = process.platform, probe = defaultProbe } = {}) {
  if (!isNonEmptyString(root)) {
    return { path: null, source: null, insideRoot: false, suppliedPath: null, suppliedInsideRoot: null, exists: false, code: CHANGE_ROOT_CODES.PROTOCOL_NOT_IN_ROOT };
  }
  const suppliedRaw = isNonEmptyString(protocolPath) ? protocolPath.trim() : null;
  const suppliedPath = suppliedRaw === null ? null : path.resolve(root, suppliedRaw);
  const suppliedInsideRoot = suppliedPath === null ? null : protocolInsideRoot(root, suppliedPath, { osPlatform });
  if (suppliedPath !== null && suppliedInsideRoot) {
    return {
      path: suppliedPath,
      source: 'declared',
      insideRoot: true,
      suppliedPath,
      suppliedInsideRoot: true,
      exists: probe.exists(suppliedPath),
      code: null,
    };
  }
  const surface = platformSkillRootCandidates(root, platform)
    .map((candidate) => ({ ...candidate, protocol: path.join(candidate.absolute, ...PROTOCOL_REFERENCE_FILE) }))
    .find((candidate) => probe.exists(candidate.protocol));
  if (surface !== undefined) {
    return {
      path: surface.protocol,
      source: 'root-surface',
      insideRoot: true,
      suppliedPath,
      suppliedInsideRoot,
      exists: true,
      code: suppliedPath !== null ? CHANGE_ROOT_CODES.PROTOCOL_OUTSIDE_ROOT : null,
    };
  }
  return {
    path: null,
    source: null,
    insideRoot: false,
    suppliedPath,
    suppliedInsideRoot,
    exists: false,
    code: CHANGE_ROOT_CODES.PROTOCOL_NOT_IN_ROOT,
  };
}

// ---------- 默认探针（可注入：测试用假世界，生产读真实文件系统） ----------
// probe.readState 只在 probe.exists(statePath) 为真时调用；读不出 / 形态非法必须抛错（fail-closed）。
export const defaultProbe = Object.freeze({
  exists(file) {
    try { return existsSync(file); } catch { return false; }
  },
  isDirectory(file) {
    try { return statSync(file).isDirectory(); } catch { return false; }
  },
  readState(statePath) {
    const text = readFileSync(statePath, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(text);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('state 内容不是对象');
    }
    return parsed;
  },
});

// ---------- 根标记与向上查找 ----------
// 根标记 = 状态文件或平台安装面。向上找「最近」的标记：树挂在主仓的 .claude/worktrees /
// .dsh|.agents/worktrees 下时，最近的标记就是树自己（装了安装面），不会落到主仓。
export function rootMarkerAt(root, probe = defaultProbe) {
  if (!isNonEmptyString(root)) return null;
  const statePath = statePathAt(root);
  if (probe.exists(statePath)) return { kind: 'state', statePath };
  for (const candidate of platformSkillRootCandidates(root)) {
    if (probe.exists(candidate.absolute)) {
      return { kind: 'install-surface', platform: candidate.platform, skillRoot: candidate.absolute };
    }
  }
  return null;
}

export function findRootFromPath(startPath, probe = defaultProbe) {
  if (!isNonEmptyString(startPath)) return null;
  let current = path.resolve(startPath);
  for (;;) {
    const marker = rootMarkerAt(current, probe);
    if (marker !== null) return { root: current, marker };
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

// 状态与根的同一性分类：目标 / 别的 change / 空闲（completed 或空 activeChange）/ 未初始化（无 state）。
// `rootKind` 供 CC 隔离区 carve-out 使用：只有无 state（agent 隔离区或未初始化树）才走原隔离区放行。
export function classifyRoot(root, { targetChange = null, probe = defaultProbe } = {}) {
  if (!isNonEmptyString(root)) {
    return { ok: false, code: CHANGE_ROOT_CODES.ROOT_NOT_FOUND, detail: '根路径为空' };
  }
  const resolvedRoot = path.resolve(root);
  const marker = rootMarkerAt(resolvedRoot, probe);
  if (marker === null) {
    return { ok: false, code: CHANGE_ROOT_CODES.ROOT_NOT_FOUND, detail: '无 state 与平台安装面', root: resolvedRoot };
  }
  const read = readStateAt(resolvedRoot, probe);
  if (!read.ok) {
    return { ok: false, code: CHANGE_ROOT_CODES.STATE_UNREADABLE, detail: read.detail, root: resolvedRoot, statePath: read.statePath, marker };
  }
  if (!read.exists) {
    return {
      ok: true,
      root: resolvedRoot,
      marker,
      statePath: read.statePath,
      state: null,
      activeChange: null,
      status: null,
      running: false,
      carriesTarget: false,
      rootKind: marker.kind === 'install-surface' ? 'uninitialized' : 'idle',
    };
  }
  const state = read.state;
  const activeChange = isNonEmptyString(state.activeChange) ? state.activeChange.trim() : null;
  const status = typeof state.status === 'string' ? state.status : null;
  const running = activeChange !== null && status !== 'completed';
  const carriesTarget = targetChange !== null && activeChange === targetChange && running;
  const rootKind = carriesTarget ? 'target' : running ? 'other-change' : 'idle';
  return { ok: true, root: resolvedRoot, marker, statePath: read.statePath, state, activeChange, status, running, carriesTarget, rootKind };
}

// claim 形态校验（change-claim.mjs 落盘格式的唯一消费面）：change / root 必填；phase 只能取
// tree|handover；expiresAt 支持 epoch 毫秒或 ISO 字符串，过期即失效。缺 root 的相对形态按会话根解析。
export function normalizeClaim(claim, { sessionRoot = null, now = Date.now(), osPlatform = process.platform } = {}) {
  if (claim === null || claim === undefined) return { ok: true, claim: null };
  if (typeof claim !== 'object' || Array.isArray(claim)) {
    return { ok: false, code: CHANGE_ROOT_CODES.CLAIM_MALFORMED, detail: 'claim 不是对象' };
  }
  const change = isNonEmptyString(claim.change) ? claim.change.trim() : '';
  if (change === '') return { ok: false, code: CHANGE_ROOT_CODES.CLAIM_MALFORMED, detail: 'claim.change 缺失' };
  const rootRaw = isNonEmptyString(claim.root) ? claim.root.trim() : '';
  if (rootRaw === '') return { ok: false, code: CHANGE_ROOT_CODES.CLAIM_MALFORMED, detail: 'claim.root 缺失' };
  // claim.root 与 dsh workdir 同源风险：入口若按 POSIX 盘符形态写（/d/...），Windows 上先归一再判绝对。
  const rootNormalized = normalizeToolWorkdir(rootRaw, { osPlatform });
  if (rootNormalized === null) {
    return { ok: false, code: CHANGE_ROOT_CODES.CLAIM_MALFORMED, detail: 'claim.root 无法归一' };
  }
  if (!path.isAbsolute(rootNormalized) && !isNonEmptyString(sessionRoot)) {
    return { ok: false, code: CHANGE_ROOT_CODES.CLAIM_MALFORMED, detail: 'claim.root 是相对路径且没有会话根可解析' };
  }
  const root = path.isAbsolute(rootNormalized) ? path.resolve(rootNormalized) : path.resolve(sessionRoot, rootNormalized);
  const phase = claim.phase === undefined ? null : claim.phase;
  if (phase !== null && phase !== 'tree' && phase !== 'handover') {
    return { ok: false, code: CHANGE_ROOT_CODES.CLAIM_MALFORMED, detail: 'claim.phase 只能是 tree / handover' };
  }
  let expiresAt = null;
  if (claim.expiresAt !== undefined && claim.expiresAt !== null) {
    if (typeof claim.expiresAt === 'number' && Number.isFinite(claim.expiresAt)) {
      expiresAt = claim.expiresAt;
    } else if (typeof claim.expiresAt === 'string') {
      expiresAt = Date.parse(claim.expiresAt);
      if (Number.isNaN(expiresAt)) {
        return { ok: false, code: CHANGE_ROOT_CODES.CLAIM_MALFORMED, detail: 'claim.expiresAt 无法解析' };
      }
    } else {
      return { ok: false, code: CHANGE_ROOT_CODES.CLAIM_MALFORMED, detail: 'claim.expiresAt 形态非法' };
    }
  }
  if (expiresAt !== null && expiresAt <= now) {
    return { ok: false, code: CHANGE_ROOT_CODES.CLAIM_EXPIRED, detail: 'claim 已过期（expiresAt=' + String(claim.expiresAt) + '）' };
  }
  return { ok: true, claim: { change, root, phase, expiresAt } };
}

// 根比较（大小写折叠与守卫对同一文件对象的策略一致；路径归一由 path.resolve 承担）。
export function sameRootPath(left, right, osPlatform = process.platform) {
  if (!isNonEmptyString(left) || !isNonEmptyString(right)) return false;
  const fold = (value) => {
    const resolved = path.resolve(value);
    return isCaseInsensitivePlatform(osPlatform) ? resolved.toLowerCase() : resolved;
  };
  return fold(left) === fold(right);
}

// ---------- 主入口 ----------
export function resolveChangeRoot(options = {}) {
  const settings = normalizeSettings(options);
  const baseContext = buildContext(settings);
  if (!Array.isArray(settings.evidence)) {
    return failure(CHANGE_ROOT_CODES.EVIDENCE_INVALID, 'evidence 必须是数组', baseContext);
  }
  const claimResult = normalizeClaim(settings.claim, { sessionRoot: settings.sessionRoot, now: settings.now, osPlatform: settings.osPlatform });
  if (!claimResult.ok) return failure(claimResult.code, claimResult.detail, baseContext);
  const claim = claimResult.claim;
  const context = buildContext(settings, { claimRoot: claim === null ? null : claim.root });
  // 有 claim 时不读会话根状态：会话证据只负责定位根，claim 才是目标 change 的会话事实
  //（否则主仓 A 的 state 损坏会连带挡住在树里跑 B 的会话）。
  const session = claim === null ? inspectSessionRoot(settings, context) : { ok: true, classification: null };
  if (!session.ok) return session.failure;
  const target = determineTarget(settings, claim, session);
  if (!target.ok) return target.failure;
  const targetContext = buildContext(settings, { claimRoot: claim === null ? null : claim.root, targetChange: target.change });
  const evidence = resolveEvidenceList(settings, target.change, targetContext);
  if (!evidence.ok) return evidence.failure;
  const claimRootClass = validateClaimRoot(settings, claim, target.change, targetContext);
  if (!claimRootClass.ok) return claimRootClass.failure;
  const decision = chooseRoot({
    settings,
    claim,
    target,
    entries: evidence.entries,
    claimRootClass,
    session,
    context: targetContext,
  });
  if (!decision.ok) return decision.failure;
  const writeResult = evaluateWrites(evidence.entries, decision, settings.osPlatform);
  const protocol = resolveRootProtocol({
    root: decision.root,
    protocolPath: settings.protocolPath,
    platform: settings.platform,
    osPlatform: settings.osPlatform,
    probe: settings.probe,
  });
  const claimRootMatched = claim !== null && decision.status === 'running' && writeResult.writes.length > 0
    ? writeResult.writes.every((write) => write.insideAllowedRoot === true)
    : null;
  const blockReason = writeResult.blocked
    ? buildBlockReason(writeResult.writes, decision, settings, claim, target)
    : null;
  return {
    ok: true,
    status: decision.status,
    targetChange: target.change,
    targetSource: target.source,
    sessionRoot: settings.sessionRoot,
    root: decision.root,
    rootSource: decision.rootSource,
    allowedRoot: decision.allowedRoot,
    allowedSource: decision.allowedSource,
    claim: claim === null ? null : { change: claim.change, root: claim.root, phase: claim.phase, expiresAt: claim.expiresAt },
    claimRootMatched,
    evidence: evidence.entries,
    writes: writeResult.writes,
    verdict: writeResult.verdict,
    blocked: writeResult.blocked,
    blockReason,
    foreignChangeRoots: collectForeignChangeRoots(evidence.entries, settings.osPlatform),
    protocol,
    warnings: collectWarnings(settings, evidence.entries),
  };
}

function normalizeSettings(options) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError('resolveChangeRoot options 必须是对象');
  }
  const probe = options.probe === undefined || options.probe === null ? defaultProbe : options.probe;
  if (typeof probe !== 'object' || typeof probe.exists !== 'function' || typeof probe.isDirectory !== 'function' || typeof probe.readState !== 'function') {
    throw new TypeError('probe 必须提供 exists / isDirectory / readState');
  }
  return {
    sessionRoot: isNonEmptyString(options.sessionRoot) ? path.resolve(options.sessionRoot.trim()) : null,
    claim: options.claim === undefined ? null : options.claim,
    evidence: options.evidence === undefined || options.evidence === null ? [] : options.evidence,
    targetChange: isNonEmptyString(options.targetChange) ? options.targetChange.trim() : null,
    protocolPath: isNonEmptyString(options.protocolPath) ? options.protocolPath.trim() : null,
    platform: isNonEmptyString(options.platform) ? options.platform : null,
    osPlatform: isNonEmptyString(options.osPlatform) ? options.osPlatform : process.platform,
    now: typeof options.now === 'number' && Number.isFinite(options.now) ? options.now : Date.now(),
    probe,
  };
}

function inspectSessionRoot(settings, context) {
  if (settings.sessionRoot === null || rootMarkerAt(settings.sessionRoot, settings.probe) === null) {
    return { ok: true, classification: null };
  }
  const classification = classifyRoot(settings.sessionRoot, { probe: settings.probe });
  if (!classification.ok) {
    return {
      ok: false,
      failure: failure(classification.code, classification.detail, {
        ...context,
        root: settings.sessionRoot,
        statePath: classification.statePath,
      }),
    };
  }
  return { ok: true, classification };
}

function determineTarget(settings, claim, session) {
  if (claim !== null) {
    if (settings.targetChange !== null && settings.targetChange !== claim.change) {
      return {
        ok: false,
        failure: failure(
          CHANGE_ROOT_CODES.CLAIM_CHANGE_MISMATCH,
          '调用方目标 ' + settings.targetChange + ' ≠ claim.change ' + claim.change,
          buildContext(settings, { targetChange: settings.targetChange, claimRoot: claim.root }),
        ),
      };
    }
    return { ok: true, change: claim.change, source: 'claim' };
  }
  if (settings.targetChange !== null) return { ok: true, change: settings.targetChange, source: 'explicit' };
  const classification = session.classification;
  if (classification !== null && classification.activeChange !== null && classification.status !== 'completed') {
    return { ok: true, change: classification.activeChange, source: 'session-root' };
  }
  return { ok: true, change: null, source: null };
}

function validateClaimRoot(settings, claim, targetChange, context) {
  if (claim === null) return { ok: true, classification: null };
  if (!settings.probe.isDirectory(claim.root)) {
    return { ok: false, failure: failure(CHANGE_ROOT_CODES.CLAIM_ROOT_MISSING, 'claim.root 目录不存在: ' + claim.root, context) };
  }
  if (rootMarkerAt(claim.root, settings.probe) === null) {
    return {
      ok: false,
      failure: failure(CHANGE_ROOT_CODES.ROOT_NOT_FOUND, 'claim.root 不是 change 根（无 state / 安装面）: ' + claim.root, { ...context, root: claim.root }),
    };
  }
  const classification = classifyRoot(claim.root, { targetChange, probe: settings.probe });
  if (!classification.ok) {
    return {
      ok: false,
      failure: failure(classification.code, classification.detail, { ...context, root: claim.root, statePath: classification.statePath }),
    };
  }
  // phase=tree 的 claim.root 必须就是目标 change 的根；它若是另一个运行中 change 的根，写入会按
  // 别人的节点白名单判（claim 冲突 → 停）。phase=handover 例外：阶段 2 的 claim.root 是主仓，
  // 主仓上跑着另一个 change 是正常形态，归属由 handover 锁 / 共享集裁决。
  if (
    claim.phase === 'tree'
    && classification.activeChange !== null
    && classification.activeChange !== targetChange
    && classification.status !== 'completed'
  ) {
    return {
      ok: false,
      failure: failure(
        CHANGE_ROOT_CODES.CLAIM_CONFLICT,
        'claim.root ' + claim.root + ' 正在跑 ' + classification.activeChange + '（≠ 目标 ' + targetChange + '）',
        { ...context, root: claim.root },
      ),
    };
  }
  return { ok: true, classification };
}

function chooseRoot({ settings, claim, target, entries, claimRootClass, session, context }) {
  // 承载目标的根 = 证据里承载的根 + claim.root 自身 + 会话根（claim.root 承载目标时它也计入；
  // 无 claim 时会话根是同样被检查过的根，若它也运行着目标 change，与证据里的树同时承载即残留矛盾，
  // 判哪一处都是在猜）。运行别的 change 或已完成的会话根不计数，树正常操作不受影响。
  const sessionCarriesTarget = claim === null
    && target.change !== null
    && session.classification !== null
    && session.classification.activeChange === target.change
    && session.classification.status !== 'completed';
  const carryingRoots = uniqueRoots([
    ...entries.filter((entry) => entry.carriesTarget).map((entry) => entry.root),
    ...(claimRootClass.classification !== null && claimRootClass.classification.rootKind === 'target'
      ? [claimRootClass.classification.root]
      : []),
    ...(sessionCarriesTarget ? [session.classification.root] : []),
  ], settings.osPlatform);
  // 同一目标 change 的 state 只能有一处「运行中」：两个根都承载它，说明状态/树残留互相矛盾，
  // 判哪一处都是在猜（fail-closed）。
  if (target.change !== null && carryingRoots.length > 1) {
    return {
      ok: false,
      failure: failure(
        CHANGE_ROOT_CODES.TARGET_ROOT_CONFLICT,
        '目标 change ' + target.change + ' 在多个根都有运行中 state: ' + carryingRoots.join('、'),
        context,
      ),
    };
  }
  if (target.change === null) {
    // 空闲：没有允许写根；判定根取唯一写入目标根（供 CC 隔离区 carve-out 读该根 state），否则会话根。
    const writeRoots = uniqueRoots(
      entries.filter((entry) => entry.write && entry.root !== null).map((entry) => entry.root),
      settings.osPlatform,
    );
    const single = writeRoots.length === 1 ? writeRoots[0] : null;
    const root = single !== null ? single : settings.sessionRoot;
    return {
      ok: true,
      status: 'idle',
      root,
      rootSource: single !== null ? 'evidence' : root === null ? null : 'session-root',
      allowedRoot: null,
      allowedSource: null,
      carryingRoots,
    };
  }
  let allowedRoot = null;
  let allowedSource = null;
  if (claim !== null) {
    allowedRoot = claimRootClass.classification.root;
    allowedSource = 'claim';
  } else if (carryingRoots.length === 1) {
    allowedRoot = carryingRoots[0];
    allowedSource = 'evidence';
  } else if (
    session.classification !== null
    && session.classification.activeChange === target.change
    && session.classification.status !== 'completed'
  ) {
    allowedRoot = settings.sessionRoot;
    allowedSource = 'session-root';
  }
  if (allowedRoot === null) {
    return {
      ok: false,
      failure: failure(
        CHANGE_ROOT_CODES.ROOT_NOT_FOUND,
        '目标 change ' + target.change + ' 没有承载根（工具证据不承载、无 claim、会话根不承载）',
        context,
      ),
    };
  }
  return { ok: true, status: 'running', root: allowedRoot, rootSource: allowedSource, allowedRoot, allowedSource, carryingRoots };
}

function resolveEvidenceList(settings, targetChange, context) {
  const entries = [];
  for (let index = 0; index < settings.evidence.length; index += 1) {
    const resolved = resolveEvidenceEntry(settings.evidence[index], { settings, targetChange, index, context });
    if (!resolved.ok) return { ok: false, failure: resolved.failure };
    entries.push(resolved.entry);
  }
  return { ok: true, entries };
}

function resolveEvidenceEntry(entry, { settings, targetChange, index, context }) {
  const label = '第 ' + (index + 1) + ' 条证据';
  const invalid = (detail) => ({
    ok: false,
    failure: failure(CHANGE_ROOT_CODES.EVIDENCE_INVALID, label + '：' + detail, context),
  });
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return invalid('条目必须是对象');
  const kind = entry.kind;
  if (!CHANGE_ROOT_EVIDENCE_KINDS.includes(kind)) return invalid('kind 必须是 ' + CHANGE_ROOT_EVIDENCE_KINDS.join(' / '));
  const raw = isNonEmptyString(entry.path) ? entry.path.trim() : '';
  if (raw === '') return invalid('path 必须是非空字符串');
  const normalized = normalizeToolWorkdir(raw, { osPlatform: settings.osPlatform });
  if (normalized === null) return invalid('path 无法归一');
  const absolute = toAbsoluteEvidencePath(normalized, settings.sessionRoot);
  if (absolute === null) {
    return {
      ok: false,
      failure: failure(CHANGE_ROOT_CODES.EVIDENCE_UNRESOLVED, label + '是相对路径但没有会话根: ' + raw, context),
    };
  }
  const start = evidenceStartPath(kind, absolute, settings.probe);
  const found = findRootFromPath(start, settings.probe);
  if (found === null) {
    return {
      ok: true,
      entry: {
        kind, raw, absolute, start, write: entry.write === true,
        root: null, rootMarker: null, rootKind: 'unresolved', activeChange: null, status: null, carriesTarget: false,
      },
    };
  }
  const classification = classifyRoot(found.root, { targetChange, probe: settings.probe });
  if (!classification.ok) {
    return {
      ok: false,
      failure: failure(classification.code, classification.detail, {
        ...context,
        root: classification.root === undefined ? found.root : classification.root,
        statePath: classification.statePath,
      }),
    };
  }
  return {
    ok: true,
    entry: {
      kind, raw, absolute, start, write: entry.write === true,
      root: classification.root,
      rootMarker: classification.marker === null ? null : classification.marker.kind,
      rootKind: classification.rootKind,
      activeChange: classification.activeChange,
      status: classification.status,
      carriesTarget: classification.carriesTarget,
    },
  };
}

function evaluateWrites(entries, decision, osPlatform) {
  const writes = [];
  for (const entry of entries) {
    if (entry.write !== true) continue;
    let insideAllowedRoot = null;
    let code = null;
    if (decision.status === 'running') {
      insideAllowedRoot = entry.root !== null && sameRootPath(entry.root, decision.allowedRoot, osPlatform);
      if (!insideAllowedRoot) {
        code = decision.allowedSource === 'claim'
          ? CHANGE_ROOT_CODES.OUTSIDE_CLAIM_ROOT
          : CHANGE_ROOT_CODES.OUTSIDE_ROOT;
      }
    }
    writes.push({
      kind: entry.kind,
      raw: entry.raw,
      absolute: entry.absolute,
      root: entry.root,
      rootKind: entry.rootKind,
      insideAllowedRoot,
      code,
    });
  }
  let verdict = 'unspecified';
  if (decision.status === 'running' && writes.length > 0) {
    verdict = writes.every((write) => write.insideAllowedRoot === true) ? 'inside' : 'outside';
  }
  return { writes, verdict, blocked: verdict === 'outside' };
}

function buildBlockReason(writes, decision, settings, claim, target) {
  const outside = writes.find((write) => write.code !== null);
  const context = buildContext(settings, {
    claimRoot: claim === null ? null : claim.root,
    targetChange: target.change,
    root: decision.allowedRoot,
  });
  const recovery = recoveryText(outside.code, context);
  const rootText = outside.root === null ? '未解析到根' : outside.root;
  return {
    code: outside.code,
    message: '写入目标不在允许写根内：目标 ' + outside.raw + ' → ' + rootText + '；允许写根 ' + decision.allowedRoot,
    recovery: recovery.text,
    commands: recovery.commands,
  };
}

function collectForeignChangeRoots(entries, osPlatform) {
  const foreign = [];
  for (const entry of entries) {
    if (entry.rootKind !== 'other-change' || entry.root === null) continue;
    if (foreign.some((item) => sameRootPath(item.root, entry.root, osPlatform))) continue;
    foreign.push({ root: entry.root, change: entry.activeChange });
  }
  return foreign;
}

function collectWarnings(settings, entries) {
  const warnings = [];
  const workdirs = entries.filter((entry) => entry.kind === 'workdir');
  if (
    settings.sessionRoot !== null
    && workdirs.some((entry) => !sameRootPath(entry.absolute, settings.sessionRoot, settings.osPlatform))
  ) {
    // 会话根 ≠ 工具 cwd 不是冲突，只是提示（AC-4 ⑤）：判定根按工具证据/claim 走，不按会话根猜。
    warnings.push('session-root-differs-from-tool-cwd');
  }
  return warnings;
}

function buildContext(settings, extra = {}) {
  return {
    sessionRoot: settings.sessionRoot,
    platform: settings.platform,
    probe: settings.probe,
    targetChange: null,
    claimRoot: null,
    root: null,
    statePath: null,
    ...extra,
  };
}

function failure(code, detail, context) {
  const normalized = context === undefined || context === null ? {} : context;
  const recovery = recoveryText(code, normalized);
  return {
    ok: false,
    code,
    message: failureMessage(code, detail),
    detail: typeof detail === 'string' ? detail : null,
    recovery: recovery.text,
    commands: recovery.commands,
    context: {
      sessionRoot: normalized.sessionRoot === undefined ? null : normalized.sessionRoot,
      targetChange: normalized.targetChange === undefined ? null : normalized.targetChange,
      claimRoot: normalized.claimRoot === undefined ? null : normalized.claimRoot,
      root: normalized.root === undefined ? null : normalized.root,
      platform: normalized.platform === undefined ? null : normalized.platform,
    },
  };
}

function failureMessage(code, detail) {
  const suffix = isNonEmptyString(detail) ? '（' + detail + '）' : '';
  switch (code) {
    case CHANGE_ROOT_CODES.EVIDENCE_INVALID: return '工具证据形态非法' + suffix;
    case CHANGE_ROOT_CODES.EVIDENCE_UNRESOLVED: return '工具证据无法落到绝对路径' + suffix;
    case CHANGE_ROOT_CODES.ROOT_NOT_FOUND: return 'change 根解析不到' + suffix;
    case CHANGE_ROOT_CODES.STATE_UNREADABLE: return '根内 state 读不出' + suffix;
    case CHANGE_ROOT_CODES.CLAIM_MALFORMED: return 'claim 形态非法' + suffix;
    case CHANGE_ROOT_CODES.CLAIM_EXPIRED: return 'claim 已过期' + suffix;
    case CHANGE_ROOT_CODES.CLAIM_CHANGE_MISMATCH: return 'claim 的 change 与调用方目标不一致' + suffix;
    case CHANGE_ROOT_CODES.CLAIM_CONFLICT: return 'claim.root 正被另一个 change 使用' + suffix;
    case CHANGE_ROOT_CODES.CLAIM_ROOT_MISSING: return 'claim.root 目录不存在' + suffix;
    case CHANGE_ROOT_CODES.TARGET_ROOT_CONFLICT: return '目标 change 在多个根都有运行中 state' + suffix;
    default: return 'change 根解析失败' + suffix;
  }
}

// 恢复指引（可照抄）：每条都给「先做什么」+ 根内引擎 status 命令（存在时）。刻意不写 `cd`——
// 用户不需要 cd，agent 用绝对路径执行。
function recoveryText(code, context) {
  const statusRoot = context.root !== null && context.root !== undefined
    ? context.root
    : context.claimRoot !== null && context.claimRoot !== undefined
      ? context.claimRoot
      : context.sessionRoot;
  const statusCommand = engineStatusCommand(statusRoot, context.platform, context.probe === undefined || context.probe === null ? defaultProbe : context.probe);
  const statusHint = statusCommand === null ? '' : '；可照抄：' + statusCommand;
  const claimRootText = isNonEmptyString(context.claimRoot) ? context.claimRoot : '<claim.root>';
  const allowedRootText = isNonEmptyString(context.root) ? context.root : '<目标根>';
  const commands = statusCommand === null ? [] : [statusCommand];
  let text;
  switch (code) {
    case CHANGE_ROOT_CODES.EVIDENCE_INVALID:
      text = '恢复: 证据条目须为 { kind: ' + CHANGE_ROOT_EVIDENCE_KINDS.join(' / ') + ', path, write? }；命令串只把解析出的绝对路径作为 command-path 传入' + statusHint;
      break;
    case CHANGE_ROOT_CODES.EVIDENCE_UNRESOLVED:
      text = '恢复: 相对证据按会话根解析——先确认平台给会话的项目根，或把证据改成绝对路径；不要按进程 cwd 猜根' + statusHint;
      break;
    case CHANGE_ROOT_CODES.ROOT_NOT_FOUND:
      text = '恢复: 确认目标根存在且含 .flow-comet/flow-comet-state.json 或平台安装面（.claude / .dsh / .agents/skills/flow-comet）；树被删或挪走时重建树，或把 claim.root 指到现有根' + statusHint;
      break;
    case CHANGE_ROOT_CODES.STATE_UNREADABLE:
      text = '恢复: 先备份根内 state，再用引擎命令修复或从 .specs/backups 恢复；不要手改机器字段，也不要删掉 state 当成放行' + statusHint;
      break;
    case CHANGE_ROOT_CODES.CLAIM_MALFORMED:
      text = '恢复: claim 须含 change 与 root，phase 只能是 tree / handover；入口重新声明 claim <change> --root <root> 后重试' + statusHint;
      break;
    case CHANGE_ROOT_CODES.CLAIM_EXPIRED:
      text = '恢复: 入口重新声明 claim <change> --root <root> 后重试；不要在过期 claim 上继续写' + statusHint;
      break;
    case CHANGE_ROOT_CODES.CLAIM_CHANGE_MISMATCH:
      text = '恢复: 一个会话只围绕一个目标 change——以入口声明的目标为准，删除旧 claim 后重新声明；不要在会话里换 change' + statusHint;
      break;
    case CHANGE_ROOT_CODES.CLAIM_CONFLICT:
      text = '恢复: claim.root ' + claimRootText + ' 正被另一个 change 使用——把 claim.root 指到目标 change 自己的根（树）后重新声明' + statusHint;
      break;
    case CHANGE_ROOT_CODES.CLAIM_ROOT_MISSING:
      text = '恢复: claim.root 目录 ' + claimRootText + ' 不存在——确认树是否被删或挪走；重建树后重新声明 claim，或把 root 指到现有根' + statusHint;
      break;
    case CHANGE_ROOT_CODES.TARGET_ROOT_CONFLICT:
      text = '恢复: 同一目标 change 在多个根都有运行中 state——只保留一处（删掉残留树或旧 state），再重试' + statusHint;
      break;
    case CHANGE_ROOT_CODES.OUTSIDE_CLAIM_ROOT:
      text = '恢复: 改用允许写根 ' + allowedRootText + ' 内的路径；确需切换目标根时在入口重新声明 claim <change> --root <root>' + statusHint;
      break;
    case CHANGE_ROOT_CODES.OUTSIDE_ROOT:
      text = '恢复: 改用目标 change 根 ' + allowedRootText + ' 内的路径；跨根写先在入口声明目标 change 的 claim' + statusHint;
      break;
    case CHANGE_ROOT_CODES.PROTOCOL_OUTSIDE_ROOT:
      text = '恢复: 传入的协议在根外，已改用根内安装面的 reference/workflow-protocol.json；不要用别的根的协议判当前根' + statusHint;
      break;
    case CHANGE_ROOT_CODES.PROTOCOL_NOT_IN_ROOT:
      text = '恢复: 根内没有协议副本——重跑安装器把安装面装进该根，或把 FLOW_COMET_PROTOCOL 指到根内副本' + statusHint;
      break;
    default:
      text = '恢复: 检查会话根、目标 change 的 claim 与根内 state/安装面后重试' + statusHint;
  }
  return { text, commands };
}

function engineStatusCommand(root, platform, probe) {
  if (!isNonEmptyString(root)) return null;
  for (const candidate of platformSkillRootCandidates(root, platform)) {
    const script = path.join(candidate.absolute, 'scripts', 'workflow-state.mjs');
    if (probe.exists(script)) return 'node "' + script + '" status';
  }
  return null;
}

// ---------- 小工具（判据只写一份） ----------
function readStateAt(root, probe) {
  const statePath = statePathAt(root);
  if (!probe.exists(statePath)) return { ok: true, exists: false, state: null, statePath };
  let state;
  try {
    state = probe.readState(statePath);
  } catch (error) {
    return { ok: false, detail: error !== null && typeof error === 'object' && typeof error.message === 'string' ? error.message : String(error), statePath };
  }
  if (state === undefined || state === null || typeof state !== 'object' || Array.isArray(state)) {
    return { ok: false, detail: 'state 内容不是对象', statePath };
  }
  return { ok: true, exists: true, state, statePath };
}

function toAbsoluteEvidencePath(value, sessionRoot) {
  if (path.isAbsolute(value)) return path.resolve(value);
  return isNonEmptyString(sessionRoot) ? path.resolve(sessionRoot, value) : null;
}

function evidenceStartPath(kind, absolute, probe) {
  if (kind === 'workdir') return absolute;
  return probe.isDirectory(absolute) ? absolute : path.dirname(absolute);
}

function uniqueRoots(roots, osPlatform = process.platform) {
  const unique = [];
  for (const root of roots) {
    if (root === null || root === undefined) continue;
    if (unique.some((item) => sameRootPath(item, root, osPlatform))) continue;
    unique.push(root);
  }
  return unique;
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

function statePathAt(root) {
  return path.join(root, RUNTIME_DIR, RUNTIME_STATE_FILE_NAME);
}

function isCaseInsensitivePlatform(platform) {
  return platform === 'win32' || platform === 'darwin';
}
