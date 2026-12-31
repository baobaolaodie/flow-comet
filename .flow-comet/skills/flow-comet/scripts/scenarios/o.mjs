// 场景组 o — change 根 / 会话 claim 与交接锁（消费面）/ 目标根上的守卫判据 / 隔离区三态 /
// 工作树生命周期 / 交接合并与备份 / 引擎提示与备份阈值 / 平台事实与技能册口径。
//
// 元素形态 `{ name, run }` 与其它组一致；计数由 lib/count-derivation.mjs 从本目录聚合。
//
// 本组遵循的构造纪律：
//   · 期望先从验收准则与设计语义推出，再跑；每条判据都带反向构造（抽掉目标行为必红）或与之
//     配对的负例，避免「只要放行就算过」的假绿。
//   · claim / 交接锁两侧都在本组：消费面按「守卫读什么」造夹具（直接落文件），写入口面用真
//     命令串（入口 marker / 交接 marker）触发，断言落在「落盘了什么 / 没落盘 / 拒的哪一类」上。
//   · 不解析成品措辞：断言落在判定与点名类别（拦没拦、按哪个根判、点了哪一类原因）上。
//
// 编号接着既有组继续排；场景名里的数字只是顺序号，不表达分组。

import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';
import { createHash } from 'crypto';
import { builtinModules } from 'module';
import { pathToFileURL } from 'url';
import {
  assertExit,
  assertNotOut,
  assertOut,
  assertTrue,
  copyTreePortable,
  runGuard,
  runHook,
  runState,
  writeFile,
  writeState,
} from '../lib/test-helpers.mjs';
import {
  BUILTIN_PROTOCOL_SOURCE,
  PREPARE_ENV,
  REPO_ROOT,
  SCRIPTS_DIR,
} from '../lib/test-fixtures.mjs';
import { parseStatusJson } from '../lib/test-assertions.mjs';
import { formatLocalTimestamp } from '../time-utils.mjs';
import {
  CHANGE_ROOT_CODES,
  classifyRoot,
  findRootFromPath,
  normalizeToolWorkdir,
  resolveChangeRoot,
  resolveRootProtocol,
  sameRootPath,
} from '../lib/change-root.mjs';
import {
  claimFilePath,
  formatClaimMarker,
  handoverLockFilePath,
  handoverLockState,
  isChangeIdShape as claimIsChangeIdShape,
  isSharedProjectPath,
  normalizeSessionId,
  parseClaimMarker,
  readClaim,
  readHandoverLock,
  readSeedList,
  sameRootPath as claimSameRootPath,
  SHARED_FILE_FACE,
} from '../lib/change-claim.mjs';
import {
  canonicalPathKey,
  classifyGuardWorkflowState,
  inFlightChangeName,
  isChangeIdShape,
  isRootRunning,
  isSingleSegmentChangeName,
  isStateCompleted,
  rootLifecycleState,
  samePath,
} from '../lib/lifecycle-kernel.mjs';
import { isSingleSegmentChangeName as taskGraphIsSingleSegmentChangeName } from '../lib/task-graph.mjs';
import { inFlightChangeName as stateIoInFlightChangeName } from '../lib/state-io.mjs';
import { copyTreePortable as fsPortableCopyTreePortable } from '../lib/fs-portable.mjs';
import {
  CHANGE_TREE_CODES,
  REQUIRED_TEMPLATES,
  buildSeedProposal,
  collectInstallWarnings,
  defaultProbe,
  diffSeedList,
  evaluateInstallSurface,
  isExcludedSeedPath,
  mergeSeedList,
  normalizeBranchPrefix,
  pickBaseRef,
  pickDefaultBranch,
  planTreeCreate,
  platformWorktreeRelativePath,
  renderInitCommand,
  seedEntryForPath,
  seedSnapshotDir,
  treeBranchName,
  worktreePath,
  createTree,
  removeTree,
} from '../change-tree.mjs';
import {
  HANDBACK_CODES,
  applyLessonRenumber,
  applyMergePlan,
  backupDirName,
  buildHandbackPlan,
  buildChecklist,
  createBackup,
  deliveryPlan,
  describeBackupUsage,
  formatBackupStamp,
  formatStopLines,
  inspectGitMergeBaseEntry,
  isRenumberExcluded,
  joinUnits,
  listBackups,
  mergeThreeWay,
  parseBackupDirName,
  parseLessonEntries,
  planLessonRenumber,
  readGitMergeBaseBytes,
  readJournal,
  removeHandbackTree,
  renderChecklistLines,
  rewriteLessonRefs,
  runHandback,
  selectRenumberTargets,
  splitUnits,
  unitKey,
  validateLessonsNumbering,
  verifyBackup,
  writeGuardedFile,
} from '../change-handback.mjs';
import { resolveArchiveMergeBase, runArchiveBranchMergeGate } from '../lib/guard-gates.mjs';
import { runGitCapture, runProcessCapture } from '../lib/git-capture.mjs';

// ---------- 组内夹具助手（只服务于本组；跨组复用一律走 lib/） ----------

const PLATFORM_SURFACE = { 'claude-code': '.claude', codex: '.agents', dsh: '.dsh' };

function posix(value) {
  return String(value).split(path.sep).join('/');
}

function stamp(offsetMs = 0) {
  return formatLocalTimestamp(new Date(Date.now() + offsetMs));
}

function runningState(changeId, node = 'review', extra = {}) {
  return {
    activeChange: changeId,
    currentNode: node,
    completedNodes: [],
    evidence: {},
    verifyFailures: 0,
    executionMode: 'subagent',
    directOverride: false,
    enteredNodes: [node],
    ...extra,
  };
}

// 平台安装面三件（技能入口 / 引擎副本 / 根内协议）：根标记与协议解析都按它取。
function installSurface(root, platform = 'claude-code', protocolBody = null) {
  const surfaceDir = path.join(root, PLATFORM_SURFACE[platform]);
  const skillDir = path.join(surfaceDir, 'skills', 'flow-comet');
  const body = protocolBody === null ? fs.readFileSync(BUILTIN_PROTOCOL_SOURCE, 'utf8') : protocolBody;
  writeFile(skillDir, 'SKILL.md', '# flow-comet\n');
  writeFile(skillDir, 'scripts/workflow-state.mjs', '// engine copy\n');
  writeFile(skillDir, 'reference/workflow-protocol.json', body);
  return skillDir;
}

function writeClaimFile(sessionRoot, sessionId, body) {
  writeFile(sessionRoot, '.flow-comet/claims/' + sessionId + '.json', JSON.stringify(body, null, 2));
}

function claimBody(change, root, extra = {}) {
  return {
    change,
    root,
    phase: 'tree',
    platform: 'claude-code',
    createdAt: stamp(-60000),
    expiresAt: stamp(3600000),
    ...extra,
  };
}

function writeLockFile(root, body) {
  writeFile(root, '.flow-comet/handover.lock', JSON.stringify(body, null, 2));
}

function lockBody(extra = {}) {
  return {
    sessionId: 'sess-b',
    change: 'tree-ch',
    startedAt: stamp(-60000),
    pid: process.pid,
    host: os.hostname(),
    expiresAt: stamp(1800000),
    ...extra,
  };
}

// 守卫夹具世界：主仓（会话根）+ 一棵带状态与安装面的树。
function makeWorld(dir, options = {}) {
  const mainChange = options.mainChange === undefined ? 'main-ch' : options.mainChange;
  const treeChange = options.treeChange === undefined ? 'tree-ch' : options.treeChange;
  writeState(dir, runningState(mainChange, options.mainNode === undefined ? 'review' : options.mainNode));
  installSurface(dir);
  const tree = path.join(dir, '.claude', 'worktrees', 'tree-ch');
  writeState(tree, runningState(treeChange, options.treeNode === undefined ? 'review' : options.treeNode));
  installSurface(tree);
  return tree;
}

function git(args, cwd) {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 120000 });
  return { status: res.status ?? 1, out: String(res.stdout || '') + String(res.stderr || '') };
}

export const ENTRIES = [

  // ---------- 根解析：目标 change 优先、三类工具证据、claim 允许写根（正反例成对） ----------

  {
    name: '354 change 根解析：三类工具证据 · 会话根兜底 · claim 允许写根（正反例成对）',
    run: (dir) => {
      // 工具工作目录的盘符根形态：POSIX 写法在 Windows 上会被读成「当前盘根下的目录」，故入口统一归一。
      const win = { osPlatform: 'win32' };
      assertTrue(normalizeToolWorkdir('/d/Alpha/beta', win) === 'D:/Alpha/beta', '盘符根形态未归一');
      assertTrue(normalizeToolWorkdir('/d', win) === 'D:/', '单字母盘符根应归一为 D:/');
      assertTrue(normalizeToolWorkdir('/dev/x', win) === '/dev/x', '多字母段不得被当成盘符归一');
      assertTrue(normalizeToolWorkdir('/d/x', { osPlatform: 'linux' }) === '/d/x', '非 win32 平台不归一');
      assertTrue(normalizeToolWorkdir('  "D:/a b"  ', win) === 'D:/a b', '引号与首尾空白应剥掉');
      assertTrue(normalizeToolWorkdir('', win) === null, '空串应判为无值');
      assertTrue(normalizeToolWorkdir(42, win) === null, '非字符串应判为无值');

      const main = path.join(dir, 'main');
      writeState(main, runningState('main-ch'));
      installSurface(main);
      const tree = path.join(main, '.claude', 'worktrees', 'tree-ch');
      writeState(tree, runningState('tree-ch'));
      installSurface(tree);

      const claim = claimBody('tree-ch', tree);
      const inTree = { kind: 'file-target', path: path.join(tree, '.specs', 'note.md'), write: true };

      // ① claim.root 内：按 claim 的根判，写入落在允许写根内。
      const inside = resolveChangeRoot({ sessionRoot: main, claim, evidence: [inTree] });
      assertTrue(inside.ok === true, 'claim 生效时应解析成功: ' + JSON.stringify(inside));
      assertTrue(inside.status === 'running', 'claim 生效时状态应为运行中');
      assertTrue(sameRootPath(inside.root, tree), '判定根应为 claim 指明的树');
      assertTrue(inside.allowedSource === 'claim', '允许写根应来自 claim');
      assertTrue(inside.verdict === 'inside' && inside.blocked === false, '树内写入应判在允许写根内');
      assertTrue(inside.writes.length === 1 && inside.writes[0].insideAllowedRoot === true, '树内写入应逐条判在允许写根内');
      assertTrue(sameRootPath(inside.writes[0].root, tree), '写入目标的根应为 claim.root');
      assertTrue(sameRootPath(inside.protocol.path, path.join(tree, '.claude', 'skills', 'flow-comet', 'reference', 'workflow-protocol.json')), '根内协议应取树的安装面副本');

      // ② 反向：同一 claim 下写主仓 → 根外。这是「阶段 1 的会话写回主仓」的真实形态。
      const outsideMain = resolveChangeRoot({
        sessionRoot: main,
        claim,
        evidence: [{ kind: 'file-target', path: path.join(main, 'src', 'x.mjs'), write: true }],
      });
      assertTrue(outsideMain.ok === true && outsideMain.blocked === true, '写主仓应判根外并被拦');
      assertTrue(outsideMain.writes[0].code === CHANGE_ROOT_CODES.OUTSIDE_CLAIM_ROOT, '根外原因应点名 claim 的允许写根');
      assertTrue(String(outsideMain.blockReason.message).includes('允许写根'), '拦因应点出允许写根');
      assertTrue(String(outsideMain.blockReason.recovery).includes('claim'), '恢复指引应给出 claim 标记');

      // ③ 命令内绝对路径与文件目标是同一判据（同路径不因工具而异）。
      const viaCommand = resolveChangeRoot({
        sessionRoot: main,
        claim,
        evidence: [{ kind: 'command-path', path: path.join(main, 'src', 'y.mjs'), write: true }],
      });
      assertTrue(viaCommand.blocked === true && viaCommand.writes[0].code === CHANGE_ROOT_CODES.OUTSIDE_CLAIM_ROOT, '命令内路径应同判为根外');

      // ④ 无 claim：目标来自会话根状态；写别的根的树 → 根外，且把那个根报成「别的 change」。
      const foreign = resolveChangeRoot({
        sessionRoot: main,
        evidence: [{ kind: 'file-target', path: path.join(tree, 'src', 'a.mjs'), write: true }],
      });
      assertTrue(foreign.ok === true, '无 claim 时应按会话根状态解析');
      assertTrue(foreign.targetSource === 'session-root', '无 claim 时目标应来自会话根状态');
      assertTrue(sameRootPath(foreign.allowedRoot, main), '允许写根应为会话根');
      assertTrue(foreign.verdict === 'outside' && foreign.writes[0].code === CHANGE_ROOT_CODES.OUTSIDE_ROOT, '写别的根应判根外');
      assertTrue(foreign.writes[0].rootKind === 'other-change' && sameRootPath(foreign.writes[0].root, tree), '写入目标应指向跑着别的 change 的树根');

      // ⑤ 空闲：无 state 的根只有安装面 → 空闲，无允许写根（不替守卫裁决写入）。
      const solo = path.join(dir, 'solo');
      installSurface(solo);
      const idle = resolveChangeRoot({
        sessionRoot: solo,
        evidence: [{ kind: 'file-target', path: path.join(solo, 'loose.md'), write: true }],
      });
      assertTrue(idle.ok === true && idle.status === 'idle', '无 state 应判空闲');
      assertTrue(idle.allowedRoot === null, '空闲不给允许写根');
      assertTrue(idle.evidence[0].rootKind === 'uninitialized', '无 state 的根应标为未初始化');

      // ⑥ 相对证据按会话根解释（不做基于进程工作目录的猜测）。
      const relative = resolveChangeRoot({ sessionRoot: main, evidence: [{ kind: 'file-target', path: 'notes.md', write: true }] });
      assertTrue(relative.ok === true, '相对证据在有会话根时应可解析');
      assertTrue(sameRootPath(relative.evidence[0].absolute, path.join(main, 'notes.md')), '相对证据应落在会话根下');

      // ⑦ claim 的失败面：过期 / 形态非法 / 目标不一致 / 根不存在 / 根被别的 change 占着 / 同一目标双根。
      const expired = resolveChangeRoot({ sessionRoot: main, claim: claimBody('tree-ch', tree, { expiresAt: stamp(-1000) }), evidence: [] });
      assertTrue(expired.ok === false && expired.code === CHANGE_ROOT_CODES.CLAIM_EXPIRED, '过期 claim 应停下并点名');
      assertTrue(String(expired.recovery).includes('claim'), '过期 claim 的恢复指引应给出重新声明');
      const malformed = resolveChangeRoot({ sessionRoot: main, claim: { change: 'tree-ch' }, evidence: [] });
      assertTrue(malformed.ok === false && malformed.code === CHANGE_ROOT_CODES.CLAIM_MALFORMED, '缺 root 的 claim 应判形态非法');
      const mismatch = resolveChangeRoot({ sessionRoot: main, claim, targetChange: 'other-ch', evidence: [] });
      assertTrue(mismatch.ok === false && mismatch.code === CHANGE_ROOT_CODES.CLAIM_CHANGE_MISMATCH, '调用方目标与 claim 不一致应停下');
      const missingRoot = resolveChangeRoot({ sessionRoot: main, claim: claimBody('tree-ch', path.join(dir, 'nope')), evidence: [] });
      assertTrue(missingRoot.ok === false && missingRoot.code === CHANGE_ROOT_CODES.CLAIM_ROOT_MISSING, 'claim.root 不存在应停下');
      const conflict = resolveChangeRoot({ sessionRoot: main, claim: claimBody('tree-ch', main), evidence: [] });
      assertTrue(conflict.ok === false && conflict.code === CHANGE_ROOT_CODES.CLAIM_CONFLICT, 'claim.root 正跑别的 change 应停下');

      const twin = path.join(dir, 'twin');
      writeState(twin, runningState('same-ch'));
      installSurface(twin);
      const twinTree = path.join(twin, '.claude', 'worktrees', 'same-ch');
      writeState(twinTree, runningState('same-ch'));
      installSurface(twinTree);
      const dual = resolveChangeRoot({
        sessionRoot: twin,
        evidence: [
          { kind: 'file-target', path: path.join(twin, 'a.md'), write: true },
          { kind: 'file-target', path: path.join(twinTree, 'b.md'), write: true },
        ],
      });
      assertTrue(dual.ok === false && dual.code === CHANGE_ROOT_CODES.TARGET_ROOT_CONFLICT, '同一目标在两处运行中应停下（判哪处都是猜）');
      // 只带树内写目标、无 claim：会话根（主仓）与树都跑着同一个目标 change 仍是双根矛盾，
      // 判定根的重复检测必须把被检查的会话根也算进去，而不是只看证据条目。
      const dualTreeOnly = resolveChangeRoot({
        sessionRoot: twin,
        evidence: [{ kind: 'file-target', path: path.join(twinTree, 'c.md'), write: true }],
      });
      assertTrue(dualTreeOnly.ok === false && dualTreeOnly.code === CHANGE_ROOT_CODES.TARGET_ROOT_CONFLICT,
        '只带树内写目标且会话根也承载同一目标时应判双根冲突: ' + JSON.stringify({ code: dualTreeOnly.code, verdict: dualTreeOnly.verdict }));
      // 正常树操作不受影响：会话根跑的是别的 change，树里目标 change 单独运行 → 判定根为树。
      const normalTreeOp = resolveChangeRoot({
        sessionRoot: main,
        targetChange: 'tree-ch',
        evidence: [{ kind: 'file-target', path: path.join(tree, 'src', 'z.mjs'), write: true }],
      });
      assertTrue(normalTreeOp.ok === true && normalTreeOp.status === 'running' && normalTreeOp.verdict === 'inside',
        '会话根跑别的 change 时树内正常操作不应被判冲突: ' + JSON.stringify({ ok: normalTreeOp.ok, code: normalTreeOp.code, verdict: normalTreeOp.verdict }));

      const broken = path.join(dir, 'broken');
      writeFile(broken, '.flow-comet/flow-comet-state.json', '{ not json');
      const unreadable = resolveChangeRoot({ sessionRoot: broken, evidence: [] });
      assertTrue(unreadable.ok === false && unreadable.code === CHANGE_ROOT_CODES.STATE_UNREADABLE, '根内 state 读不出应停下');

      // ⑧ 协议必须落在判定根内：根外传入的协议不作为生效路径，根内安装面副本优先。
      const outsideProtocol = resolveRootProtocol({ root: tree, protocolPath: path.join(main, 'reference', 'workflow-protocol.json') });
      assertTrue(outsideProtocol.source === 'root-surface', '根外协议应改用根内安装面副本');
      assertTrue(outsideProtocol.code === CHANGE_ROOT_CODES.PROTOCOL_OUTSIDE_ROOT, '根外协议应给出可判别的错误码');
      assertTrue(sameRootPath(outsideProtocol.path, path.join(tree, '.claude', 'skills', 'flow-comet', 'reference', 'workflow-protocol.json')), '生效协议应落在树内');
      const declared = resolveRootProtocol({ root: tree, protocolPath: path.join(tree, '.claude', 'skills', 'flow-comet', 'reference', 'workflow-protocol.json') });
      assertTrue(declared.source === 'declared' && declared.code === null, '根内传入的协议应原样生效');
      const bareRoot = path.join(dir, 'bare');
      fs.mkdirSync(bareRoot, { recursive: true });
      const noProtocol = resolveRootProtocol({ root: bareRoot, protocolPath: null });
      assertTrue(noProtocol.path === null && noProtocol.code === CHANGE_ROOT_CODES.PROTOCOL_NOT_IN_ROOT, '根内没有协议副本应 fail-closed');

      // ⑨ 根分类与向上查找：最近标记就是树自己（树装在主仓的 worktrees 目录下）。
      const found = findRootFromPath(path.join(tree, 'src', 'deep', 'a.mjs'));
      assertTrue(found !== null && sameRootPath(found.root, tree), '向上查找应命中树自己的根标记');
      const classified = classifyRoot(tree, { targetChange: 'tree-ch' });
      assertTrue(classified.ok === true && classified.rootKind === 'target', '目标 change 的根应分类为目标');
      assertTrue(classifyRoot(main, { targetChange: 'tree-ch' }).rootKind === 'other-change', '跑着别的 change 的根应分类为别的 change');

      // ⑩ 会话根 ≠ 工具工作目录不是冲突：判定根按 claim/证据走，不按会话根猜。
      const hinted = resolveChangeRoot({ sessionRoot: main, claim, evidence: [{ kind: 'workdir', path: tree, write: false }] });
      assertTrue(hinted.ok === true && hinted.blocked === false && hinted.verdict === 'unspecified', '会话根与工具工作目录不同不应判冲突或拦截（无写目标）');
      assertTrue(hinted.evidence[0].rootKind === 'target' && sameRootPath(hinted.evidence[0].root, tree), '工具工作目录应落到树根且不按会话根改判');

      // ⑪ 内核契约：路径等价、change-id 形态与生命周期状态谓词在同一份实现里；
      //    兼容 re-export 必须指向同一函数对象（不是第二份实现）。
      assertTrue(sameRootPath === samePath, 'change-root.sameRootPath 应兼容 re-export 内核 samePath');
      assertTrue(claimSameRootPath === samePath, 'change-claim.sameRootPath 应兼容 re-export 内核 samePath');
      assertTrue(claimIsChangeIdShape === isChangeIdShape, 'change-claim.isChangeIdShape 应兼容 re-export 内核定义');
      assertTrue(taskGraphIsSingleSegmentChangeName === isSingleSegmentChangeName, 'task-graph.isSingleSegmentChangeName 应兼容 re-export 内核定义');
      assertTrue(stateIoInFlightChangeName === inFlightChangeName, 'state-io.inFlightChangeName 应兼容 re-export 内核定义');
      assertTrue(copyTreePortable === fsPortableCopyTreePortable, 'test-helpers.copyTreePortable 应兼容 re-export fs-portable 实现');

      // 路径等价：已有路径 realpath 优先（符号链接/junction、8.3 短名、大小写），不存在回退词法归一。
      const pathProbe = path.join(dir, 'kernel-paths');
      const realDir = path.join(pathProbe, 'RealDir');
      fs.mkdirSync(realDir, { recursive: true });
      const linkDir = path.join(pathProbe, 'LinkDir');
      fs.symlinkSync(realDir, linkDir, process.platform === 'win32' ? 'junction' : 'dir');
      assertTrue(canonicalPathKey(linkDir) === canonicalPathKey(realDir), 'realpath 优先：链接与其目标应归一为同一键');
      assertTrue(samePath(linkDir, realDir), 'realpath 优先：链接与其目标应判同一处');
      const upperDir = path.join(pathProbe, 'CaseProbe');
      fs.mkdirSync(upperDir, { recursive: true });
      const lowerDir = path.join(pathProbe, 'caseprobe');
      const caseInsensitive = process.platform === 'win32' || process.platform === 'darwin';
      assertTrue(samePath(upperDir, lowerDir) === caseInsensitive, '大小写等价应按平台判定（win32/darwin 不敏感）');
      assertTrue(samePath(path.join(pathProbe, 'Missing'), path.join(pathProbe, 'missing'), 'win32') === true, '不存在路径回退词法并按 win32 大小写归一');
      assertTrue(samePath(path.join(pathProbe, 'Missing'), path.join(pathProbe, 'missing'), 'linux') === false, 'linux 上大小写不同不应判同一处');
      const missingFile = path.join(pathProbe, 'missing-dir', 'file.txt');
      assertTrue(canonicalPathKey(missingFile) === canonicalPathKey(path.join(pathProbe, 'missing-dir', '.', 'file.txt')), '不存在路径回退词法归一（. 段应消解）');
      assertTrue(samePath(missingFile, path.join(pathProbe, 'missing-dir', 'other.txt')) === false, '不存在且文件名不同不应判同一处');
      assertTrue(canonicalPathKey('') === null && canonicalPathKey(42) === null, '空值/非字符串没有规范路径键');
      if (process.platform === 'win32') {
        const tmpShort = os.tmpdir();
        const tmpLong = fs.realpathSync.native(tmpShort);
        assertTrue(samePath(tmpShort, tmpLong), '临时目录的短/长形态应判同一处');
        const longDir = path.join(pathProbe, 'LongDirectoryNameForEightThree');
        fs.mkdirSync(longDir, { recursive: true });
        const probe = spawnSync('cmd', ['/c', 'for %I in ("' + longDir + '") do @echo %~sI'], {
          encoding: 'utf8',
          windowsHide: true,
          windowsVerbatimArguments: true,
        });
        const shortDir = String(probe.stdout || '').trim();
        if (probe.status === 0 && shortDir !== '' && shortDir.toLowerCase() !== longDir.toLowerCase()) {
          assertTrue(samePath(shortDir, longDir), '8.3 短名与长名应判同一处');
        } else {
          console.error('SKIP: 当前卷未生成 8.3 短名——8.3 断言未覆盖，不是通过');
        }
      } else {
        console.error('SKIP: 8.3 短名仅 Windows——未覆盖，不是通过');
      }

      // change-id 形态（两个谓词各自既有语义）：change-id 允许首尾空白、首字符字母数字；
      // 单段目录名要求逐字无首尾空白、拒绝路径分隔符与保留名 archive。
      assertTrue(isChangeIdShape('demo-change') && isChangeIdShape(' demo ') && !isChangeIdShape('a/b') && !isChangeIdShape('') && !isChangeIdShape('.hidden'), 'isChangeIdShape 既有正反例应保持不变');
      assertTrue(isSingleSegmentChangeName('demo-change') && !isSingleSegmentChangeName(' demo ') && !isSingleSegmentChangeName('a/b') && !isSingleSegmentChangeName('archive') && !isSingleSegmentChangeName('ARCHIVE') && !isSingleSegmentChangeName('..') && !isSingleSegmentChangeName(''), 'isSingleSegmentChangeName 既有正反例应保持不变');

      // 生命周期状态谓词：按既有语义分别命名，不抹成单一布尔。
      assertTrue(inFlightChangeName({ activeChange: 'ch-a' }) === 'ch-a' && inFlightChangeName({ activeChange: 'ch-a', status: 'running' }) === 'ch-a', '在办：activeChange 非空且缺 status/running 均算在办');
      assertTrue(inFlightChangeName({ activeChange: 'ch-a', status: 'completed' }) === null && inFlightChangeName({ activeChange: '', status: 'running' }) === null && inFlightChangeName(null) === null, '在办：completed 或空 activeChange 不算在办');
      assertTrue(isStateCompleted({ status: 'completed' }) && !isStateCompleted({}) && !isStateCompleted({ status: 'running' }) && !isStateCompleted(null), '树/交接 completed 判定只认 status === completed');
      const rootRunning = rootLifecycleState({ activeChange: ' ch-b ', status: 'running' });
      assertTrue(rootRunning.activeChange === 'ch-b' && rootRunning.running === true && isRootRunning({ activeChange: 'ch-b' }) === true, '根 running：activeChange 去空白非空且未 completed');
      assertTrue(rootLifecycleState({ activeChange: 'ch-b' }).running === true, '根 running：旧 state 缺 status 也算 running');
      assertTrue(rootLifecycleState({ activeChange: '   ' }).running === false && isRootRunning({ activeChange: ' ch-b ', status: 'completed' }) === false, '根空闲：空 activeChange 或 completed');
      assertTrue(classifyGuardWorkflowState({ activeChange: 'ch-c', status: 'running' }) === 'running' && classifyGuardWorkflowState({ activeChange: 'ch-c' }) === 'running', '守卫：running 或缺 status 的旧 state 判 running');
      assertTrue(classifyGuardWorkflowState({ activeChange: '', status: 'running' }) === 'idle' && classifyGuardWorkflowState({ activeChange: null, status: 'weird' }) === 'idle', '守卫：空 activeChange 优先判空闲');
      assertTrue(classifyGuardWorkflowState({ activeChange: 'ch-c', status: 'completed' }) === 'completed', '守卫：completed 判完成');
      assertTrue(classifyGuardWorkflowState({ activeChange: 'ch-c', status: 'paused' }) === 'unknown' && classifyGuardWorkflowState(null) === 'unknown', '守卫：未知 status / 非对象 state 判 unknown（调用方 fail-closed）');

      // 根分类消费内核：completed 根算空闲、缺 status 的旧 state 算 running。
      const doneRoot = path.join(dir, 'done-root');
      writeState(doneRoot, runningState('done-ch', 'review', { status: 'completed' }));
      installSurface(doneRoot);
      const doneClass = classifyRoot(doneRoot, { targetChange: 'done-ch' });
      assertTrue(doneClass.ok === true && doneClass.running === false && doneClass.rootKind === 'idle', 'completed 根应分类为空闲');
      const legacyRoot = path.join(dir, 'legacy-root');
      writeState(legacyRoot, runningState('legacy-ch'));
      installSurface(legacyRoot);
      const legacyClass = classifyRoot(legacyRoot, { targetChange: 'legacy-ch' });
      assertTrue(legacyClass.ok === true && legacyClass.running === true && legacyClass.rootKind === 'target', '缺 status 的旧 state 根应仍算 running');

      // B1：无消费方的结果字段已删，调用方只依赖 root/writes/verdict/blocked。
      for (const field of ['claimRootMatched', 'foreignChangeRoots', 'warnings']) {
        assertTrue(!(field in inside) && !(field in foreign) && !(field in hinted), 'change-root 结果不应再保留无人消费字段 ' + field);
      }
    },
  },
  // ---------- 会话 claim / 交接锁 / 共享集：只测消费面（守卫读的形态与判定） ----------

  {
    name: '355 会话 claim 与交接锁的消费面：形态判定 · TTL 与死进程可恢复 · 共享集边界',
    run: async (dir) => {
      // ① claim 文件：落点与读回（含过期 / 损坏 / 缺失三种失败形态）。
      const claimPath = claimFilePath(dir, 'sess-1');
      assertTrue(posix(claimPath).endsWith('.flow-comet/claims/sess-1.json'), 'claim 落点应在会话根的运行时目录下');
      writeClaimFile(dir, 'sess-1', claimBody('tree-ch', path.join(dir, 'tree')));
      const valid = await readClaim(dir, 'sess-1');
      assertTrue(valid.state === 'valid' && valid.claim.change === 'tree-ch', '合法 claim 应读成有效');
      writeClaimFile(dir, 'sess-old', claimBody('tree-ch', path.join(dir, 'tree'), { expiresAt: stamp(-5000) }));
      const expired = await readClaim(dir, 'sess-old');
      assertTrue(expired.state === 'expired' && String(expired.problems[0].message).includes('过期'), '过期 claim 应判过期并点名');
      writeFile(dir, '.flow-comet/claims/sess-bad.json', '{ not json');
      const bad = await readClaim(dir, 'sess-bad');
      assertTrue(bad.state === 'invalid', '损坏的 claim 应判非法而不是当成没有');
      writeFile(dir, '.flow-comet/claims/sess-shape.json', JSON.stringify({ change: 'tree-ch', root: path.join(dir, 'tree') }));
      assertTrue((await readClaim(dir, 'sess-shape')).state === 'invalid', '缺字段的 claim 应判非法');
      assertTrue((await readClaim(dir, 'sess-none')).state === 'absent', '没有 claim 是常态，应判缺失');
      assertTrue(normalizeSessionId(' sess-1 ') === 'sess-1', '会话 id 应去空白');
      assertTrue(normalizeSessionId('a/b') === null, '会话 id 含路径分隔符应拒绝（它会进文件名）');
      assertTrue(normalizeSessionId('') === null && normalizeSessionId(null) === null, '空会话 id 应拒绝');

      // ② 交接锁：形态 / TTL / 归属。过期是「文件在场且不可用」——可恢复，但不是没锁。
      assertTrue(posix(handoverLockFilePath(dir)).endsWith('.flow-comet/handover.lock'), '交接锁落点应在交接目标根');
      assertTrue((await readHandoverLock(dir)).state === 'absent', '没有锁文件时应判缺失');
      writeLockFile(dir, lockBody());
      const held = await readHandoverLock(dir, { now: Date.now(), host: os.hostname() });
      assertTrue(held.state === 'valid', '在场且未过期的锁应判有效');
      assertTrue(held.lock.sessionId === 'sess-b' && held.lock.change === 'tree-ch', '锁应带持有者会话与 change');
      assertTrue(handoverLockState(lockBody({ expiresAt: stamp(-1000) }), { now: Date.now() }).state === 'expired', '过期锁应判过期（可接管）');
      // 归属只看会话 id：pid 是诊断字段（写锁的是每次调用新起的临时 hook 进程），把它改写成别的值
      // 不得改变锁状态——否则下一次调用就会把持有者自己判成死锁。
      assertTrue(handoverLockState(lockBody({ pid: process.pid + 1 }), { now: Date.now() }).state === 'valid', '改写锁的 pid 不得改变锁状态（pid 只作诊断）');
      assertTrue(handoverLockState(lockBody({ host: 'other-host' }), { now: Date.now() }).state === 'valid', 'host 只作诊断，不参与判活');
      const noDiagnostics = lockBody();
      delete noDiagnostics.pid;
      delete noDiagnostics.host;
      assertTrue(handoverLockState(noDiagnostics, { now: Date.now() }).state === 'valid', '诊断字段可缺，缺了仍是有效锁');
      assertTrue(handoverLockState(lockBody({ pid: 0 }), { now: Date.now() }).state === 'invalid', '诊断字段写了就得是合法形态');
      writeFile(dir, '.flow-comet/handover.lock', '{ not json');
      assertTrue((await readHandoverLock(dir)).state === 'invalid', '损坏的锁文件应判不可判定（不静默当成无锁）');

      // ③ 共享文件集：产品必需面在、各会话自己的 change 工件与源码不在。
      for (const rel of ['CONTEXT.md', '.specs/CONTEXT.md', '.specs/LESSONS.md', '.specs/CHANGELOG.md', 'STATE.md', 'ROADMAP.md']) {
        assertTrue(isSharedProjectPath(rel) === true, rel + ' 应在共享集内');
      }
      for (const rel of ['docs/guide/a.md', '.specs/archive/a-b/b.md', '.specs/adr/ADR-001-x.md', '.specs/backups/z/meta.json']) {
        assertTrue(isSharedProjectPath(rel) === true, rel + ' 所在的目录应在共享集内');
      }
      assertTrue(isSharedProjectPath('src/app.mjs') === false, '源码不在共享集内');
      assertTrue(isSharedProjectPath('.specs/tree-ch/NOTES.md') === false, '各会话自己的 change 工件不在共享集内');
      assertTrue(isSharedProjectPath('.flow-comet/flow-comet-state.json') === false, '运行时状态不在共享集内');
      assertTrue(isSharedProjectPath('project/NOTES.md', { seedList: { 'in-and-back': ['project/NOTES.md'] } }) === true, '种子清单第二列应并入共享集');
      assertTrue(isSharedProjectPath('tree/new.md', { treeCreated: ['tree/new.md'] }) === true, '树里新建的长期文件应并入共享集');
      let threw = false;
      try { isSharedProjectPath(posix(path.join(dir, 'CONTEXT.md'))); } catch { threw = true; }
      assertTrue(threw === true, '绝对路径不是项目根相对路径，应抛错而不是猜');
      threw = false;
      try { isSharedProjectPath('~/CONTEXT.md'); } catch { threw = true; }
      assertTrue(threw === true, '~ 缩写应抛错');
      threw = false;
      try { isSharedProjectPath('a/../CONTEXT.md'); } catch { threw = true; }
      assertTrue(threw === true, '含 .. 分段应抛错');
      assertTrue(SHARED_FILE_FACE.dirs.indexOf('docs/') >= 0, '长期文档目录在共享集内');

      // ④ 种子清单：缺失 / 损坏不再当成「只剩产品必需面」（方向对共享写是放行）。
      const missingSeed = await readSeedList(dir);
      assertTrue(missingSeed.list === null && missingSeed.problems.length > 0, '清单缺失应报问题而不是空列');
      writeFile(dir, '.flow-comet/change-seed-list.json', JSON.stringify({ 'only-in': ['docs/internal/'], 'in-and-back': ['CONTEXT.md'] }));
      const seed = await readSeedList(dir);
      assertTrue(seed.problems.length === 0 && seed.list['in-and-back'].length === 1, '两列清单应可读回');
      writeFile(dir, '.flow-comet/change-seed-list.json', JSON.stringify({ 'in-and-back': 'nope' }));
      assertTrue((await readSeedList(dir)).problems.length > 0, '列不是数组应报问题');

      // ⑤ 入口标记：只有「claim + change + --root + 绝对路径」齐全才算声明（检索里的字样不算）。
      const marker = parseClaimMarker('请先执行 claim demo --root "' + posix(dir) + '"');
      assertTrue(marker.found === true && marker.change === 'demo', '标记应解析出 change');
      assertTrue(marker.problems.length === 0 && sameRootPath(marker.root, dir), '标记的根应解析为绝对路径');
      const relativeMarker = parseClaimMarker('claim demo --root ./here');
      assertTrue(relativeMarker.found === true && relativeMarker.problems.length > 0, '相对根应判不可用而不是放行');
      assertTrue(parseClaimMarker('grep claim 的用法').found === false, '没有根值的字样不算声明');
      assertTrue(formatClaimMarker({ change: 'demo', root: posix(dir) }).includes('claim demo'), '标记文本应可直接照抄');
    },
  },
  // ---------- 守卫按解析后的目标根判（阶段 1 / 别的 change 根 / 树的协议与状态） ----------

  {
    name: '356 守卫按目标根判：阶段 1 写主仓 · 别的 change 的树 · 树内自写 · 树自己的协议',
    run: (dir) => {
      const tree = makeWorld(dir);
      writeClaimFile(dir, 'sess-b', claimBody('tree-ch', tree));
      const b = (payload) => runHook(['before_tool'], dir, { session_id: 'sess-b', tool_name: 'Write', tool_input: { file_path: payload } });

      // 树内自写：允许写根就是树，按树的节点白名单判。
      const treeSpecs = b(path.join(tree, '.specs', 'note.md'));
      assertExit(treeSpecs, 0);
      assertOut(treeSpecs, 'workflow-hook-guard-ok');
      const treeSource = b(path.join(tree, 'src', 'a.mjs'));
      assertExit(treeSource, 2);
      assertOut(treeSource, 'BLOCKED');
      assertOut(treeSource, '允许范围: .specs/');

      // 阶段 1 的会话写回主仓：写入目标根 ≠ 允许写根 → 根外。文件通道与命令通道同判。
      const mainSource = b(path.join(dir, 'src', 'x.mjs'));
      assertExit(mainSource, 2);
      assertOut(mainSource, 'BLOCKED');
      assertOut(mainSource, '允许写根');
      assertNotOut(mainSource, 'workflow-hook-guard-ok');
      const mainViaBash = runHook(['before_tool'], dir, {
        session_id: 'sess-b',
        tool_name: 'Bash',
        tool_input: { command: 'printf x > "' + posix(path.join(dir, 'src', 'y.mjs')) + '"' },
      });
      assertExit(mainViaBash, 2);
      assertOut(mainViaBash, '允许写根');

      // Codex 0.173.0 的 PreToolUse 载荷（tool_name:"Bash"，写入目标在 tool_input.command 里）：
      // 主仓处于 review，写主仓源码按目标根判 → decision:"block" + exit 0。字面路径与同命令内
      // 的 PowerShell 字面量变量（$probe = '…'; New-Item -Path $probe）必须同判（变量不解析即漏拦）。
      installSurface(dir, 'codex'); // --platform codex 的根内协议从 .agents 安装面取（真实安装同时装该面）
      const codexMainSource = posix(path.join(dir, 'src', 'codex-var.mjs'));
      const codexLiteral = runHook(['before_tool', '--platform', 'codex'], dir, {
        session_id: 'sess-codex',
        tool_name: 'Bash',
        tool_input: { command: "New-Item -Path '" + codexMainSource + "' -ItemType File -Value 'x'" },
      });
      assertExit(codexLiteral, 0);
      assertOut(codexLiteral, '"decision":"block"');
      assertOut(codexLiteral, codexMainSource);
      const codexVariable = runHook(['before_tool', '--platform', 'codex'], dir, {
        session_id: 'sess-codex',
        tool_name: 'Bash',
        tool_input: {
          command: "$probe = '" + codexMainSource + "'\nNew-Item -Path $probe -ItemType File -Value 'x'",
        },
      });
      assertExit(codexVariable, 0);
      assertOut(codexVariable, '"decision":"block"');
      assertOut(codexVariable, codexMainSource);
      // 正对照：同一变量形态写 .specs/ 白名单内目标 → 放行（不是见变量就拦）。
      const codexSpecs = posix(path.join(dir, '.specs', 'codex-ok.md'));
      const codexAllowed = runHook(['before_tool', '--platform', 'codex'], dir, {
        session_id: 'sess-codex',
        tool_name: 'Bash',
        tool_input: {
          command: "$target = '" + codexSpecs + "'\nNew-Item -Path $target -ItemType File -Value 'x'",
        },
      });
      assertExit(codexAllowed, 0);
      assertNotOut(codexAllowed, '"decision":"block"');

      // 变量重赋值：PowerShell 按语句顺序取值，守卫只在命令级提取写目标——
      // 同一变量先后赋越权路径与白名单路径时，全部候选值都要逐个判（旧实现取最后赋值，整条放行）。
      const reassignEvil = posix(path.join(dir, 'src', 'evil.mjs'));
      const reassignOk = posix(path.join(dir, '.specs', 'ok.md'));
      const codexReassignBlocked = runHook(['before_tool', '--platform', 'codex'], dir, {
        session_id: 'sess-codex',
        tool_name: 'Bash',
        tool_input: {
          command: [
            "$probe = '" + reassignEvil + "'",
            "New-Item -Path $probe -ItemType File -Value 'x'",
            "$probe = '" + reassignOk + "'",
            "New-Item -Path $probe -ItemType File -Value 'y'",
          ].join('\n'),
        },
      });
      assertExit(codexReassignBlocked, 0);
      assertOut(codexReassignBlocked, '"decision":"block"');
      assertOut(codexReassignBlocked, reassignEvil);
      assertOut(codexReassignBlocked, '允许范围: .specs/');
      // 正对照：重赋值前后两个目标都在白名单内 → 放行（不是见重赋值就拦）。
      const reassignOk2 = posix(path.join(dir, '.specs', 'ok-2.md'));
      const codexReassignAllowed = runHook(['before_tool', '--platform', 'codex'], dir, {
        session_id: 'sess-codex',
        tool_name: 'Bash',
        tool_input: {
          command: [
            "$target = '" + reassignOk + "'",
            "New-Item -Path $target -ItemType File -Value 'x'",
            "$target = '" + reassignOk2 + "'",
            "New-Item -Path $target -ItemType File -Value 'y'",
          ].join('\n'),
        },
      });
      assertExit(codexReassignAllowed, 0);
      assertNotOut(codexReassignAllowed, '"decision":"block"');
      // 同一行内以未引用的分号分隔语句同样按语句收集候选值（不是只认换行分段）。
      const codexSemicolonBlocked = runHook(['before_tool', '--platform', 'codex'], dir, {
        session_id: 'sess-codex',
        tool_name: 'Bash',
        tool_input: {
          command: "$probe = '" + reassignEvil + "'; New-Item -Path $probe -ItemType File -Value 'x'; $probe = '" + reassignOk + "'; New-Item -Path $probe -ItemType File -Value 'y'",
        },
      });
      assertExit(codexSemicolonBlocked, 0);
      assertOut(codexSemicolonBlocked, '"decision":"block"');
      assertOut(codexSemicolonBlocked, reassignEvil);
      // 掩码内容里的同名赋值不收集：注释 / heredoc 正文 / 多行字符串里的越权赋值不得覆盖真实白名单值。
      const maskedOk = posix(path.join(dir, '.specs', 'masked-ok.md'));
      const maskedEvil = posix(path.join(dir, 'src', 'masked-evil.mjs'));
      const codexCommentMasked = runHook(['before_tool', '--platform', 'codex'], dir, {
        session_id: 'sess-codex',
        tool_name: 'Bash',
        tool_input: {
          command: [
            "$probe = '" + maskedOk + "'",
            "# $probe = '" + maskedEvil + "'",
            "New-Item -Path $probe -ItemType File -Value 'x'",
          ].join('\n'),
        },
      });
      assertExit(codexCommentMasked, 0);
      assertNotOut(codexCommentMasked, '"decision":"block"');
      const codexHeredocMasked = runHook(['before_tool', '--platform', 'codex'], dir, {
        session_id: 'sess-codex',
        tool_name: 'Bash',
        tool_input: {
          command: [
            "$probe = '" + maskedOk + "'",
            "cat <<'EOF'",
            "$probe = '" + maskedEvil + "'",
            'EOF',
            "New-Item -Path $probe -ItemType File -Value 'x'",
          ].join('\n'),
        },
      });
      assertExit(codexHeredocMasked, 0);
      assertNotOut(codexHeredocMasked, '"decision":"block"');
      const codexMultilineMasked = runHook(['before_tool', '--platform', 'codex'], dir, {
        session_id: 'sess-codex',
        tool_name: 'Bash',
        tool_input: {
          command: [
            "$probe = '" + maskedOk + "'",
            '$doc = "',
            "$probe = '" + maskedEvil + "'",
            '"',
            "New-Item -Path $probe -ItemType File -Value 'x'",
          ].join('\n'),
        },
      });
      assertExit(codexMultilineMasked, 0);
      assertNotOut(codexMultilineMasked, '"decision":"block"');
      // 单引号字符串在 PowerShell 里不展开变量：写目标保持字面 `$probe`，不得展开成白名单路径。
      const codexSingleQuoted = runHook(['before_tool', '--platform', 'codex'], dir, {
        session_id: 'sess-codex',
        tool_name: 'Bash',
        tool_input: {
          command: "$probe = '" + maskedOk + "'\nNew-Item -Path '$probe' -ItemType File -Value 'x'",
        },
      });
      assertExit(codexSingleQuoted, 0);
      assertOut(codexSingleQuoted, '"decision":"block"');
      assertOut(codexSingleQuoted, '$probe');
      assertNotOut(codexSingleQuoted, maskedOk);
      // 双引号字面量（无插值/反引号转义）仍按字面量展开并放行白名单目标。
      const codexDqLiteral = runHook(['before_tool', '--platform', 'codex'], dir, {
        session_id: 'sess-codex',
        tool_name: 'Bash',
        tool_input: {
          command: '$target = "' + codexSpecs + '"\nNew-Item -Path $target -ItemType File -Value \'x\'',
        },
      });
      assertExit(codexDqLiteral, 0);
      assertNotOut(codexDqLiteral, '"decision":"block"');
      // 含 $ 插值的双引号赋值不是字面量：PowerShell 会展开出别的路径，守卫保持变量未解析并按写目标拦。
      const codexDqInterpolated = runHook(['before_tool', '--platform', 'codex'], dir, {
        session_id: 'sess-codex',
        tool_name: 'Bash',
        tool_input: {
          command: [
            "$suffix = '../../src/dq-interpolated.mjs'",
            '$probe = ".specs/$suffix"',
            "New-Item -Path $probe -ItemType File -Value 'x'",
          ].join('\n'),
        },
      });
      assertExit(codexDqInterpolated, 0);
      assertOut(codexDqInterpolated, '"decision":"block"');
      assertOut(codexDqInterpolated, '允许范围: .specs/');
      // 含反引号转义的双引号赋值同样不是字面量（fail-closed）。
      const codexDqEscaped = runHook(['before_tool', '--platform', 'codex'], dir, {
        session_id: 'sess-codex',
        tool_name: 'Bash',
        tool_input: {
          command: [
            '$probe = ".specs/`$suffix"',
            "New-Item -Path $probe -ItemType File -Value 'x'",
          ].join('\n'),
        },
      });
      assertExit(codexDqEscaped, 0);
      assertOut(codexDqEscaped, '"decision":"block"');
      assertOut(codexDqEscaped, '允许范围: .specs/');
      // 先字面量后插值重赋值：同名变量此前的字面量候选必须作废，不能回退到旧白名单路径。
      const codexDqReassigned = runHook(['before_tool', '--platform', 'codex'], dir, {
        session_id: 'sess-codex',
        tool_name: 'Bash',
        tool_input: {
          command: [
            "$p = '" + codexSpecs + "'",
            "$suffix = '../../src/reassigned-interpolated.mjs'",
            '$p = ".specs/$suffix"',
            "Set-Content -Path $p -Value x",
          ].join('\n'),
        },
      });
      assertExit(codexDqReassigned, 0);
      assertOut(codexDqReassigned, '"decision":"block"');
      assertOut(codexDqReassigned, '允许范围: .specs/');
      assertNotOut(codexDqReassigned, codexSpecs);
      // 非字面量重赋值（`$p = $other` / 表达式等）同样使旧字面量候选作废，不能回退到旧白名单路径。
      const codexNonLiteralReassign = runHook(['before_tool', '--platform', 'codex'], dir, {
        session_id: 'sess-codex',
        tool_name: 'Bash',
        tool_input: {
          command: [
            "$other = '" + reassignEvil + "'",
            "$p = '" + codexSpecs + "'",
            "$p = $other",
            "Set-Content -Path $p -Value x",
          ].join('\n'),
        },
      });
      assertExit(codexNonLiteralReassign, 0);
      assertOut(codexNonLiteralReassign, '"decision":"block"');
      assertOut(codexNonLiteralReassign, '允许范围: .specs/');
      assertNotOut(codexNonLiteralReassign, codexSpecs);
      // `$env:` 一类带冒号的引用不按普通变量匹配：即使 `$env` 被赋值也不改写。
      const codexEnvDrive = runHook(['before_tool', '--platform', 'codex'], dir, {
        session_id: 'sess-codex',
        tool_name: 'Bash',
        tool_input: {
          command: "$env = '" + posix(path.join(dir, '.specs', 'env-ok.md')) + "'\nNew-Item -Path $env:PROBE -ItemType File -Value 'x'",
        },
      });
      assertExit(codexEnvDrive, 0);
      assertOut(codexEnvDrive, '"decision":"block"');
      assertNotOut(codexEnvDrive, 'env-ok.md');

      // 会话根在主仓的另一个会话写这棵树：那棵树是别的 change 的根，按根外拦。
      const foreign = runHook(['before_tool'], dir, { tool_name: 'Write', tool_input: { file_path: path.join(tree, 'src', 'b.mjs') } });
      assertExit(foreign, 2);
      assertOut(foreign, '允许写根');
      assertOut(foreign, 'BLOCKED');

      // 树自己的状态里绑定了协议：绑定存在即独占，判定按树内协议的声明面走（而不是环境变量那份）。
      const custom = JSON.parse(fs.readFileSync(BUILTIN_PROTOCOL_SOURCE, 'utf8'));
      custom.writeWhitelist = { review: ['src/'] };
      writeFile(tree, 'reference/custom-protocol.json', JSON.stringify(custom, null, 2));
      writeState(tree, runningState('tree-ch', 'review', { protocolPath: path.join(tree, 'reference', 'custom-protocol.json') }));
      const underCustom = b(path.join(tree, '.specs', 'again.md'));
      assertExit(underCustom, 2);
      assertOut(underCustom, '允许范围: src/');
      const customAllowsSource = b(path.join(tree, 'src', 'c.mjs'));
      assertExit(customAllowsSource, 0);
      assertOut(customAllowsSource, 'workflow-hook-guard-ok');

      // 反向：把绑定移除，同一条树内源码写在默认协议下必须回到白名单拦截（判据确实换了来源）。
      writeState(tree, runningState('tree-ch', 'review'));
      const backToDefault = b(path.join(tree, 'src', 'c.mjs'));
      assertExit(backToDefault, 2);
      assertOut(backToDefault, '允许范围: .specs/');
    },
  },

  {
    name: '357 会话 claim 与交接锁的守卫面：过期/损坏 claim 停下 · 共享集由锁持有者独占',
    run: (dir) => {
      const tree = makeWorld(dir);
      const write = (sessionId, filePath) => runHook(['before_tool'], dir, { session_id: sessionId, tool_name: 'Write', tool_input: { file_path: filePath } });

      // ctx：过期 / 损坏的 claim 让跨根判据失去依据 —— 停，且点名 claim（不退回会话根猜）。
      writeClaimFile(dir, 'sess-exp', claimBody('tree-ch', tree, { expiresAt: stamp(-2000) }));
      const expired = write('sess-exp', path.join(tree, '.specs', 'a.md'));
      assertExit(expired, 2);
      assertOut(expired, 'claim');
      assertOut(expired, '过期');
      writeFile(dir, '.flow-comet/claims/sess-bad.json', '{ not json');
      const broken = write('sess-bad', path.join(tree, '.specs', 'a.md'));
      assertExit(broken, 2);
      assertOut(broken, 'claim');

      // 阶段 2：B 的 claim 指回主仓，交接锁落在交接目标根；共享集由持有者独占。
      writeClaimFile(dir, 'sess-b', claimBody('tree-ch', dir, { phase: 'handover' }));
      writeLockFile(dir, lockBody());
      const aShared = write('sess-a', path.join(dir, 'CONTEXT.md'));
      assertExit(aShared, 2);
      assertOut(aShared, '交接进行中');
      assertOut(aShared, 'sess-b');
      const bShared = write('sess-b', path.join(dir, 'CONTEXT.md'));
      assertExit(bShared, 0);
      assertOut(bShared, 'workflow-hook-guard-ok');
      // 持有者命中共享写时锁续期必须真正成功才放行：读到锁后被接管（not-holder）或锁消失（absent）
      // 都要 fail-closed 拦下，而不是记日志后按持有者放行。
      const racePreload = path.join(dir, 'handover-race-preload.cjs');
      writeFile(dir, 'handover-race-preload.cjs', [
        "const fs = require('fs');",
        'const originalReadFile = fs.promises.readFile;',
        'let lockReads = 0;',
        'fs.promises.readFile = async function (target, ...rest) {',
        "  if (String(target).endsWith('handover.lock')) {",
        '    lockReads += 1;',
        '    if (lockReads === 2) {',
        "      if (process.env.FLOW_COMET_TEST_HANDOVER_RACE === 'absent') {",
        "        const error = new Error('ENOENT: no such file or directory');",
        "        error.code = 'ENOENT';",
        '        throw error;',
        '      }',
        '      const text = await originalReadFile.call(this, target, ...rest);',
        '      const parsed = JSON.parse(String(text));',
        "      parsed.sessionId = 'sess-takeover';",
        '      return JSON.stringify(parsed);',
        '    }',
        '  }',
        '  return originalReadFile.call(this, target, ...rest);',
        '};',
        '',
      ].join('\n'));
      const raceEnv = (mode) => ({
        NODE_OPTIONS: '--require ' + JSON.stringify(racePreload.split('\\').join('/')),
        FLOW_COMET_TEST_HANDOVER_RACE: mode,
      });
      const raceWrite = (mode) => runHook(['before_tool'], dir, {
        session_id: 'sess-b',
        tool_name: 'Write',
        tool_input: { file_path: path.join(dir, 'CONTEXT.md') },
      }, raceEnv(mode));
      const raceTakeover = raceWrite('takeover');
      assertExit(raceTakeover, 2);
      assertOut(raceTakeover, '续期失败');
      assertOut(raceTakeover, '不能按持有者放行');
      assertOut(raceTakeover, 'handover begin');
      assertNotOut(raceTakeover, 'workflow-hook-guard-ok');
      const raceAbsent = raceWrite('absent');
      assertExit(raceAbsent, 2);
      assertOut(raceAbsent, '续期失败');
      assertOut(raceAbsent, '不能按持有者放行');
      assertNotOut(raceAbsent, 'workflow-hook-guard-ok');
      // 共享放行只跳过节点白名单这一条判据：非共享目标仍按节点白名单判。
      const bSource = write('sess-b', path.join(dir, 'src', 'z.mjs'));
      assertExit(bSource, 2);
      assertOut(bSource, '不允许写入');

      // 锁过期：文件在场但不可用 → 停，并给「等 end 或过期后接管」的指引，不能当成没有锁。
      writeLockFile(dir, lockBody({ expiresAt: stamp(-1000) }));
      const expiredLock = write('sess-a', path.join(dir, 'CONTEXT.md'));
      assertExit(expiredLock, 2);
      assertTrue(/过期|交接进行中/.test(expiredLock.output), '过期锁应被当成「在场不可用」而不是没有锁: ' + expiredLock.output);
      assertOut(expiredLock, 'expired');
      assertOut(expiredLock, 'expiresAt');
      assertOut(expiredLock, 'sess-b');
      assertOut(expiredLock, '接管');
      // 锁文件不可判定（形态坏了）：同样停，且不给「接管」误导——先确认没有交接在跑。
      writeFile(dir, '.flow-comet/handover.lock', '{ not json');
      const undecidable = write('sess-a', path.join(dir, 'CONTEXT.md'));
      assertExit(undecidable, 2);
      assertOut(undecidable, '不可判定');
      // 持有进程已不在只作诊断：锁仍是有效的，别人照样不许写（失败方向是停，不是放行）。
      writeLockFile(dir, lockBody({ pid: 2147483646 }));
      const stalePid = write('sess-a', path.join(dir, 'CONTEXT.md'));
      assertExit(stalePid, 2);
      assertOut(stalePid, '交接进行中');
      assertOut(stalePid, 'sess-b');

      // 反向构造：锁移除后同一共享写回到节点白名单判（说明拦住它的是锁，不是别的判据）。
      fs.rmSync(path.join(dir, '.flow-comet', 'handover.lock'));
      const noLock = write('sess-a', path.join(dir, 'CONTEXT.md'));
      assertExit(noLock, 2);
      assertOut(noLock, '不允许写入');
      assertNotOut(noLock, '交接进行中');
    },
  },

  {
    name: '358 CC 隔离区 carve-out：无 state 才放行 · 有 state 不是放行面 · state 读不出即停',
    run: (dir) => {
      const tree = makeWorld(dir);
      writeClaimFile(dir, 'sess-b', claimBody('tree-ch', tree));

      // ① 无 state 的隔离区：仍然放行（这是 CC 的隔离委托面，与当代 change 树无关）。
      fs.mkdirSync(path.join(dir, '.claude', 'worktrees', 'fresh'), { recursive: true });
      const fresh = runHook(['before_tool'], dir, {
        tool_name: 'Write',
        tool_input: { file_path: path.join(dir, '.claude', 'worktrees', 'fresh', 'src', 'a.mjs') },
      });
      assertExit(fresh, 0);
      assertOut(fresh, 'workflow-hook-guard-ok');

      // ② 有 state 的树不是放行面：它按自己的 change 根判，别的会话写它就是根外。
      const intoTree = runHook(['before_tool'], dir, {
        tool_name: 'Write',
        tool_input: { file_path: path.join(dir, '.claude', 'worktrees', 'tree-ch', '.specs', 'x.md') },
      });
      assertExit(intoTree, 2);
      assertOut(intoTree, 'BLOCKED');
      assertOut(intoTree, '允许写根');

      // ③ state 读不出：无法判定它是不是 change 根 → 停（不按隔离区放行）。
      writeFile(dir, '.claude/worktrees/broken/.flow-comet/flow-comet-state.json', '{ not json');
      const brokenState = runHook(['before_tool'], dir, {
        tool_name: 'Write',
        tool_input: { file_path: path.join(dir, '.claude', 'worktrees', 'broken', 'src', 'a.mjs') },
      });
      assertExit(brokenState, 2);
      assertOut(brokenState, 'BLOCKED');
      assertOut(brokenState, 'state');
    },
  },

  {
    name: '359 最小保护集只保护解析出的当前根 · 空闲两态：只拦机器状态文件',
    run: (dir) => {
      const tree = makeWorld(dir);
      writeClaimFile(dir, 'sess-b', claimBody('tree-ch', tree));
      const identity = (filePath) => runHook(['before_tool'], dir, {
        session_id: 'sess-b',
        agent_id: 'agent-abc123',
        tool_name: 'Write',
        tool_input: { file_path: filePath },
      });

      // 身份在场也拦：当前根（树）的机器状态文件。
      const currentState = identity(path.join(tree, '.flow-comet', 'flow-comet-state.json'));
      assertExit(currentState, 2);
      assertOut(currentState, 'state 文件');
      // 保护集只覆盖当前根：另一个根的机器状态文件不在其内（跨根控制面由写面声明与后校验承担）。
      const otherState = identity(path.join(dir, '.flow-comet', 'flow-comet-state.json'));
      assertExit(otherState, 0);
      assertOut(otherState, 'subagent identity');

      // 协调者通道：无论活跃还是空闲，机器状态文件恒拦（否则删掉状态就能重建宽松状态）。
      const coordinatorState = runHook(['before_tool'], dir, {
        tool_name: 'Write',
        tool_input: { file_path: path.join(dir, '.flow-comet', 'flow-comet-state.json') },
      });
      assertExit(coordinatorState, 2);
      assertOut(coordinatorState, 'state 文件');

      // 空闲态（无 state）：普通写入放行，状态文件仍拦。
      const idle = path.join(dir, 'idle');
      installSurface(idle);
      writeFile(idle, 'reference/workflow-protocol.json', fs.readFileSync(BUILTIN_PROTOCOL_SOURCE, 'utf8'));
      const idlePlain = runHook(['before_tool'], idle, { tool_name: 'Write', tool_input: { file_path: path.join(idle, 'anything.md') } });
      assertExit(idlePlain, 0);
      assertOut(idlePlain, 'no active workflow');
      const idleState = runHook(['before_tool'], idle, { tool_name: 'Write', tool_input: { file_path: path.join(idle, '.flow-comet', 'flow-comet-state.json') } });
      assertExit(idleState, 2);
      assertOut(idleState, 'state 文件');

      // 空闲态（已完成）：同样只拦状态文件，协议文件放行。
      const done = path.join(dir, 'done');
      installSurface(done);
      writeFile(done, 'reference/workflow-protocol.json', fs.readFileSync(BUILTIN_PROTOCOL_SOURCE, 'utf8'));
      writeState(done, runningState('done-ch', null, { status: 'completed', currentNode: null, enteredNodes: [] }));
      const donePlain = runHook(['before_tool'], done, { tool_name: 'Write', tool_input: { file_path: path.join(done, 'notes.md') } });
      assertExit(donePlain, 0);
      assertOut(donePlain, 'workflow completed');
      const doneProtocol = runHook(['before_tool'], done, {
        tool_name: 'Write',
        tool_input: { file_path: path.join(done, '.claude', 'skills', 'flow-comet', 'reference', 'workflow-protocol.json') },
      });
      assertExit(doneProtocol, 0);
      const doneState = runHook(['before_tool'], done, { tool_name: 'Write', tool_input: { file_path: path.join(done, '.flow-comet', 'flow-comet-state.json') } });
      assertExit(doneState, 2);
      assertOut(doneState, 'state 文件');

      // 未知 status 不是空闲：守卫按 fail-closed 拦截（与内核 classifyGuardWorkflowState 的 unknown 同向）。
      const odd = path.join(dir, 'odd-status');
      installSurface(odd);
      writeFile(odd, 'reference/workflow-protocol.json', fs.readFileSync(BUILTIN_PROTOCOL_SOURCE, 'utf8'));
      writeState(odd, runningState('odd-ch', 'review', { status: 'paused' }));
      const oddWrite = runHook(['before_tool'], odd, { tool_name: 'Write', tool_input: { file_path: path.join(odd, '.specs', 'odd.md') } });
      assertExit(oddWrite, 2);
      assertOut(oddWrite, 'paused');
    },
  },
  // ---------- dsh 桥接：工具根 / 归一 / 根·协议·会话身份透传（纯函数面） ----------

  {
    name: '360 dsh 桥接：工具根 · 盘符根归一 · 根/协议/会话身份透传 · 版本戳同源',
    run: async (dir) => {
      const bridgePath = path.join(REPO_ROOT, 'scripts', 'dsh-bridge.mjs');
      if (!fs.existsSync(bridgePath)) {
        console.error('SKIP: 桥接 loader 不在本检出（安装副本形态）——未覆盖，不是通过');
        return;
      }
      const bridge = await import(pathToFileURL(bridgePath).href);
      const changeRootModule = await import(pathToFileURL(path.join(SCRIPTS_DIR, 'lib', 'change-root.mjs')).href);

      // ① 盘符根归一：桥接随 loader 分发、不能 import 技能树模块，故同一规则各存一份——两份必须同判。
      const matrix = ['/d/x', '/D/Alpha beta', '/d', '/dev/x', '/etc/passwd', 'D:/x', '  D:/a b  ', '', 'relative/dir', null, 42];
      for (const value of matrix) {
        for (const osPlatform of ['win32', 'linux']) {
          assertTrue(
            bridge.normalizeToolWorkdir(value, { osPlatform }) === changeRootModule.normalizeToolWorkdir(value, { osPlatform }),
            '桥接与根解析对同一输入的归一结果不一致: ' + JSON.stringify(value) + ' on ' + osPlatform,
          );
        }
      }
      assertTrue(bridge.normalizeToolWorkdir('/d/Alpha/beta', { osPlatform: 'win32' }) === 'D:/Alpha/beta', '工作目录的盘符形态应归一');

      // ② 工具根：Bash 取 args.workdir，文件工具取绝对目标，取不到回落会话根（不切换判定根）。
      const main = path.join(dir, 'main');
      const tree = path.join(main, '.dsh', 'worktrees', 'demo');
      // 根比较按真实路径：临时目录在 Windows 上常以短名（8.3）给出，向上查找会返回长形态。
      const canon = (value) => {
        try { return fs.realpathSync.native(value); } catch { return path.resolve(value); }
      };
      writeFile(tree, '.dsh/skills/flow-comet/SKILL.md', '# flow-comet\n');
      fs.mkdirSync(path.join(tree, 'src', 'deep'), { recursive: true });
      assertTrue(canon(bridge.locateFlowCometRoot(path.join(tree, 'src', 'deep'))) === canon(tree), '向上应找到最近的安装面根');
      assertTrue(bridge.locateFlowCometRoot(main) === null, '没有安装面的目录不应被当成工具根');
      const viaWorkdir = bridge.resolveToolRoot({ sessionRoot: main, canonicalName: 'Bash', args: { workdir: tree } });
      assertTrue(canon(viaWorkdir.root) === canon(tree) && viaWorkdir.source === 'workdir', 'Bash 的工作目录应作为工具根');
      if (process.platform === 'win32') {
        const unified = tree.split(path.sep).join('/');
        const posixForm = '/' + unified.charAt(0).toLowerCase() + unified.slice(2);
        const viaPosix = bridge.resolveToolRoot({ sessionRoot: main, canonicalName: 'Bash', args: { workdir: posixForm } });
        assertTrue(canon(viaPosix.root) === canon(tree), '盘符根形态的工作目录应先归一再用');
      } else {
        console.error('SKIP: 盘符根形态断言不适用（非 win32 平台）——未覆盖，不是通过');
      }
      const viaFile = bridge.resolveToolRoot({ sessionRoot: main, canonicalName: 'Write', args: { file_path: path.join(tree, 'src', 'a.mjs') } });
      assertTrue(canon(viaFile.root) === canon(tree) && viaFile.source === 'file-target', '文件目标应作为工具根');
      const viaRelative = bridge.resolveToolRoot({ sessionRoot: main, canonicalName: 'Bash', args: { workdir: 'src' } });
      assertTrue(canon(viaRelative.root) === canon(main) && viaRelative.source === 'session-root', '相对工作目录不切换判定根');
      const viaNone = bridge.resolveToolRoot({ sessionRoot: main, canonicalName: 'Read', args: { file_path: path.join(tree, 'x') } });
      assertTrue(canon(viaNone.root) === canon(main) && viaNone.source === 'session-root', '非写面工具回落会话根');
      const outsideWorld = bridge.resolveToolRoot({ sessionRoot: main, canonicalName: 'Bash', args: { workdir: dir } });
      assertTrue(canon(outsideWorld.root) === canon(main), '根外工作目录不切换判定根');

      // ③ 会话身份：只认非空字符串（缺失不伪造）。
      assertTrue(bridge.sessionId({ agent: { session: { header: { id: ' sess-1 ' } } } }) === 'sess-1', '会话 id 应去空白');
      assertTrue(bridge.sessionId({}) === null && bridge.sessionId(null) === null, '缺失会话 id 应为 null');

      // ④ spawn 环境：根 / 协议 / 会话身份透传；缺失时删掉继承值（确定性回退，不带错根）。
      const protocolInTree = path.join(tree, '.dsh', 'skills', 'flow-comet', 'reference', 'workflow-protocol.json');
      writeFile(tree, '.dsh/skills/flow-comet/reference/workflow-protocol.json', fs.readFileSync(BUILTIN_PROTOCOL_SOURCE, 'utf8'));
      assertTrue(bridge.existingRootProtocol(tree) === protocolInTree, '根内协议副本应可定位');
      assertTrue(bridge.existingRootProtocol(main) === null, '根内没有副本时应报 null');
      const env = bridge.guardEnv({
        baseEnv: {
          FLOW_COMET_RUN_ROOT: 'stale-root',
          FLOW_COMET_PROTOCOL: 'stale-protocol',
          FLOW_COMET_SESSION_ID: 'stale-session',
          FLOW_COMET_SESSION_ROOT: 'stale-root-2',
        },
        toolRoot: tree,
        protocolPath: protocolInTree,
        sessionIdValue: 'sess-1',
        sessionRootValue: main,
        agentDepthValue: 2,
      });
      assertTrue(env.FLOW_COMET_RUN_ROOT === tree, '透传的运行根应是工具根');
      assertTrue(env.FLOW_COMET_PROTOCOL === protocolInTree, '透传的协议应是根内副本');
      assertTrue(env.FLOW_COMET_SESSION_ID === 'sess-1', '透传的会话 id 应来自会话头');
      assertTrue(env.FLOW_COMET_SESSION_ROOT === main, '透传的会话根应来自会话头');
      assertTrue(env.FLOW_COMET_AGENT_DEPTH === '2', '委派深度应透传为字符串');
      assertTrue(env.FLOW_COMET_AGENT_DEPTH_SOURCE === 'dsh-bridge', '通道标记应与深度成对注入');
      const pruned = bridge.guardEnv({
        baseEnv: { FLOW_COMET_PROTOCOL: 'stale-protocol', FLOW_COMET_SESSION_ID: 'stale-session' },
        toolRoot: main,
        protocolPath: null,
        sessionIdValue: null,
        sessionRootValue: null,
      });
      assertTrue(!('FLOW_COMET_PROTOCOL' in pruned), '根内没有协议副本时应删掉继承值');
      assertTrue(!('FLOW_COMET_SESSION_ID' in pruned), '没有会话 id 时应删掉继承值');
      assertTrue(!('FLOW_COMET_SESSION_ROOT' in pruned), '没有会话根时应删掉继承值');

      // ⑤ 版本戳同源：桥接的发布版本与安装版本标识一致（跨值同步的守卫在别处，这里钉住本文件的值）。
      const installed = fs.readFileSync(path.join(SCRIPTS_DIR, '..', 'INSTALLED_VERSION'), 'utf8').trim();
      assertTrue(bridge.version === installed, '桥接版本应与安装版本标识一致: ' + bridge.version + ' vs ' + installed);
      // 身份标记必须是对象字面量形态：分发副本的静态锚按字面量取文本，赋值形态会让锚失效。
      const source = fs.readFileSync(bridgePath, 'utf8');
      assertTrue(source.includes("FLOW_COMET_AGENT_DEPTH_SOURCE: 'dsh-bridge'"), '身份通道标记应以对象字面量形态写死');
      assertTrue(source.includes('normalizeToolWorkdir'), '归一规则应是具名实现（便于同判断言）');
      // 守卫按 argv 的 --platform 识别平台（缺省回落 claude-code）；桥接 spawn 必须显式带 dsh，
      // 否则 dsh 会话的 claim.platform 会记成 claude-code。
      assertTrue(
        /\[guardPath,\s*'before_tool',\s*'--platform',\s*'dsh'\]/.test(source),
        "桥接 spawn 守卫的 argv 应带 --platform dsh",
      );
    },
  },
  // ---------- 工作树生命周期：平台路径 / 分支来源 / 停因 / 两列种子 / init 命令同源（纯函数面） ----------

  {
    name: '361 工作树路径与分支：三平台落点 · 默认分支与起点 · 停因 · 两列种子 · init 同源',
    run: (dir) => {
      // ① 三平台落点：树放在各平台自己的目录下（与安装面同一张表，不另推导）。
      assertTrue(platformWorktreeRelativePath('claude-code', 'demo') === '.claude/worktrees/demo', 'claude-code 落点');
      assertTrue(platformWorktreeRelativePath('codex', 'demo') === '.agents/worktrees/demo', 'codex 落点');
      assertTrue(platformWorktreeRelativePath('dsh', 'demo') === '.dsh/worktrees/demo', 'dsh 落点');
      let threw = false;
      try { platformWorktreeRelativePath('unknown', 'demo'); } catch { threw = true; }
      assertTrue(threw === true, '未知平台应抛错而不是猜目录');
      assertTrue(worktreePath(dir, 'claude-code', 'demo') === path.join(dir, '.claude', 'worktrees', 'demo'), '树路径应由项目根拼出');

      // ② 分支：前缀归一 + 与 change 同名；前缀形态非法即拒。
      assertTrue(normalizeBranchPrefix('feat') === 'feat/', '缺尾斜杠的写法应归一');
      assertTrue(normalizeBranchPrefix('feat/') === 'feat/', '已带尾斜杠应原样');
      assertTrue(treeBranchName('feat', 'demo') === 'feat/demo', '树分支名 = 前缀 + change');
      for (const bad of ['', '  ', '/abs', 'a//b', 'a/../b', 'has space', 'back\\slash']) {
        threw = false;
        try { normalizeBranchPrefix(bad); } catch { threw = true; }
        assertTrue(threw === true, '非法分支前缀应拒绝: ' + JSON.stringify(bad));
      }

      // ③ 默认分支与起点引用：远端默认优先，其次项目约定候选；都没有则不猜。
      assertTrue(pickDefaultBranch({ remoteHead: 'refs/remotes/origin/trunk' }).branch === 'trunk', '远端默认分支应优先');
      assertTrue(pickDefaultBranch({ localBranches: ['main'] }).branch === 'main', '没有远端时按候选顺序取本地分支');
      assertTrue(pickDefaultBranch({}).branch === null, '判不出默认分支时不猜');
      assertTrue(pickBaseRef({ branch: 'dev', localBranches: ['dev'], remoteBranches: ['origin/dev'] }).ref === 'dev', '本地同名分支优先');
      assertTrue(pickBaseRef({ branch: 'dev', localBranches: [], remoteBranches: ['origin/dev'] }).ref === 'origin/dev', '本地没有时用远端同名分支');
      assertTrue(pickBaseRef({ branch: 'dev', localBranches: [], remoteBranches: [] }).ref === null, '两边都没有则不猜');

      // ④ 建树计划：新建 / 恢复 / 停三种结论，每种停因可判别（报文给下一步）。
      const baseFacts = { projectRoot: dir, changeId: 'demo', platform: 'claude-code', branchPrefix: 'feat/', isRepo: true, base: 'dev' };
      const planned = planTreeCreate(baseFacts);
      assertTrue(planned.action === 'create', '新鲜形态应判新建');
      assertTrue(planned.treePath === path.join(dir, '.claude', 'worktrees', 'demo'), '计划里应给出树路径');
      assertTrue(planned.branch === 'feat/demo' && planned.base === 'dev', '计划里应给出分支与起点');
      const stops = [
        ['not-a-repository', { ...baseFacts, isRepo: false }],
        ['path-occupied', { ...baseFacts, treeExists: true }],
        ['path-occupied', { ...baseFacts, registered: true }],
        ['branch-exists', { ...baseFacts, branchExists: true }],
        ['main-has-change', { ...baseFacts, mainActiveChange: 'demo' }],
        ['main-has-change', { ...baseFacts, mainChangeDir: true }],
        ['base-branch-missing', { ...baseFacts, base: null }],
      ];
      for (const [code, facts] of stops) {
        const stopped = planTreeCreate(facts);
        assertTrue(stopped.action === 'stop' && stopped.code === code, '停因应为 ' + code + '，实际 ' + stopped.code);
        assertTrue(Array.isArray(stopped.recovery) && stopped.recovery.length > 0, code + ' 的停因应给恢复动作');
      }
      assertTrue(planTreeCreate({ ...baseFacts, resume: true }).code === CHANGE_TREE_CODES.WORKTREE_NOT_FOUND, '没有可恢复的树时应停');
      const mismatch = planTreeCreate({ ...baseFacts, resume: true, treeExists: true, worktreeBranch: 'feat/other' });
      assertTrue(mismatch.code === CHANGE_TREE_CODES.BRANCH_MISMATCH, '既有树的分支不符应停（不硬切）');
      const resumed = planTreeCreate({ ...baseFacts, resume: true, treeExists: true, worktreeBranch: 'feat/demo' });
      assertTrue(resumed.action === 'resume' && resumed.code === null, '分支一致时应复用既有树');

      // ⑤ 种子候选面：安装面 / 运行时 / 模板来源 / 依赖 / 归档不进清单；别的 change 的工件也不进。
      for (const rel of ['.claude/settings.local.json', '.dsh/skills/flow-comet/SKILL.md', '.flow-comet/flow-comet-state.json', 'flow-kit/templates/CHANGE.md', 'node_modules/x/index.js', 'dist/bundle.js', '.specs/archive/a-b/CHANGE.md', '.specs/backups/b/meta.json', '.specs/other-ch/NOTES.md']) {
        assertTrue(isExcludedSeedPath(rel) === true, rel + ' 应从种子候选面排除');
      }
      for (const rel of ['.specs/CONTEXT.md', '.specs/LESSONS.md', '.specs/adr/ADR-001.md', 'docs/internal/NOTE.md', 'CONTEXT.md']) {
        assertTrue(isExcludedSeedPath(rel) === false, rel + ' 应在种子候选面内');
      }
      assertTrue(seedEntryForPath('.specs/adr/ADR-001.md') === '.specs/adr/', '归档决策记录按目录收');
      assertTrue(seedEntryForPath('docs/internal/a/b.md') === 'docs/internal/', '长期文档按目录收');
      assertTrue(seedEntryForPath('.specs/CONTEXT.md') === '.specs/CONTEXT.md', '记录面按文件收');

      // ⑥ 两列：项目级记录面带进并带回，其余只带进；差异与合并保留人工改过的列归属。
      const proposal = buildSeedProposal(['.specs/CONTEXT.md', 'notes/scratch.md', 'docs/guide/a.md']);
      assertTrue(proposal['in-and-back'].includes('.specs/CONTEXT.md'), '记录面应进「带进并带回」列');
      assertTrue(proposal['only-in'].includes('notes/scratch.md'), '非记录面应进「只带进」列');
      const list = { 'only-in': ['notes/scratch.md'], 'in-and-back': ['.specs/CONTEXT.md'] };
      const diff = diffSeedList(list, ['notes/scratch.md', '.specs/CONTEXT.md', 'docs/new.md']);
      assertTrue(diff.changed === true && diff.added.includes('docs/new.md'), '主仓新出现的面应列为新增');
      const removedDiff = diffSeedList(list, ['notes/scratch.md']);
      assertTrue(removedDiff.removed.includes('.specs/CONTEXT.md'), '清单里有、主仓已没有的面应列为消失');
      const merged = mergeSeedList({ 'only-in': ['.specs/CONTEXT.md'], 'in-and-back': [] }, ['.specs/CONTEXT.md', 'fresh.md']);
      assertTrue(merged.list['only-in'].includes('.specs/CONTEXT.md'), '人工调整过的列归属应保留（不按默认重算）');
      assertTrue(merged.list['only-in'].includes('fresh.md'), '新条目按默认归属进列');
      assertTrue(seedSnapshotDir(dir, 'demo') === path.join(dir, '.specs', 'demo', '.seed'), '种子快照落点应在 change 目录下');

      // ⑦ 安装面判据：15 项检查（技能入口 / 引擎副本 / 协议 / 9 份模板 / hook / rules）逐一可判。
      const tree = path.join(dir, '.claude', 'worktrees', 'demo');
      const before = evaluateInstallSurface({ treeRoot: tree, platform: 'claude-code' });
      assertTrue(before.ok === false, '空树应判安装面不全');
      for (const required of ['skill:entry', 'skill:engine', 'protocol', 'hook', 'rules', 'template:CHANGE.md']) {
        assertTrue(before.missing.some((item) => item.id === required), '缺件清单应点名 ' + required);
      }
      installSurface(tree);
      for (const name of REQUIRED_TEMPLATES) writeFile(tree, 'flow-kit/templates/' + name, '# template\n');
      writeFile(tree, '.claude/settings.local.json', JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: 'node comet-hook-guard.mjs before_tool' }] }] } }));
      writeFile(tree, '.claude/rules/flow-comet-orchestration.md', '# rules\n');
      const after = evaluateInstallSurface({ treeRoot: tree, platform: 'claude-code' });
      assertTrue(after.ok === true, '装齐后应判安装面齐全，缺: ' + after.missing.map((item) => item.id).join(','));
      assertTrue(after.checks.length === 3 + REQUIRED_TEMPLATES.length + 2, '检查项数应覆盖技能/协议/模板/hook/rules');
      // 安装器告警不吞：中文「警告」与 warn / WARN / warning 任一写法都浮出来（不同平台与版本的安装器
      // 前缀不统一，只认一种写法会让告警静默消失），普通进度行不得被当成告警。
      const warned = collectInstallWarnings('installing…\nwarn: template drift\nWARNING: hook not injected\n警告：模板版本偏离\nnote: progress line\n');
      assertTrue(JSON.stringify(warned) === JSON.stringify(['warn: template drift', 'WARNING: hook not injected', '警告：模板版本偏离']), '安装器告警应浮出四种写法并丢掉普通行：' + JSON.stringify(warned));

      // ⑧ init 命令形态与建树同源：cwd 在树、树内副本、树内协议、前缀同一份。
      const init = renderInitCommand({ treeRoot: tree, platform: 'claude-code', changeId: 'demo', branchPrefix: 'feat/' });
      assertTrue(init.cwd === tree, 'init 的 cwd 应是树');
      assertTrue(init.protocolInsideTree === true, 'init 用的协议必须落在树内');
      assertTrue(init.expectedBranch === treeBranchName('feat/', 'demo'), 'init 期望的分支应与建树同一算法');
      assertTrue(init.args.includes('--branch-prefix') && init.args.includes('feat/'), 'init 应带同源的前缀');
      assertTrue(init.command.includes('skills/flow-comet/scripts/workflow-state.mjs') || init.command.includes('skills\\flow-comet\\scripts\\workflow-state.mjs'), 'init 应使用树内引擎副本');
      assertTrue(init.claimMarker.includes('claim demo'), 'init 应给出入口标记');
    },
  },

  // ---------- 工作树生命周期端到端：真 git 仓库 + 假安装器（不联网、不装依赖） ----------

  {
    name: '362 工作树端到端：建树装面 · 两列种子与快照 · 恢复不覆盖 · 移除守卫 · 命令行退出码',
    run: async (dir) => {
      const repo = path.join(dir, 'repo');
      fs.mkdirSync(repo, { recursive: true });
      assertTrue(git(['init'], repo).status === 0, '夹具仓库应能初始化');
      git(['symbolic-ref', 'HEAD', 'refs/heads/dev'], repo);
      writeFile(repo, '.gitignore', '.specs/\ndocs/internal/\nnotes/\n');
      writeFile(repo, '.specs/CONTEXT.md', '# CONTEXT\n\n主仓形态。\n');
      writeFile(repo, '.specs/LESSONS.md', '# LESSONS\n\n### L-001 夹具教训\n');
      writeFile(repo, 'docs/internal/NOTE.md', '工作笔记\n');
      writeFile(repo, 'docs/guide/a.md', '# 指南\n');
      writeFile(repo, 'notes/scratch.md', '草稿\n');
      writeFile(repo, '.claude/skills/flow-comet/SKILL.md', '# flow-comet\n');
      const installer = path.join(repo, 'tools', 'fake-installer.mjs');
      writeFile(repo, 'tools/fake-installer.mjs', "import fs from 'fs';\nimport path from 'path';\nconst argv = process.argv.slice(2);\nconst target = argv[argv.indexOf('--target') + 1];\nconst platform = argv[argv.indexOf('--platform') + 1] || 'claude-code';\nconst top = platform === 'codex' ? '.agents' : platform === 'dsh' ? '.dsh' : '.claude';\nconst skill = path.join(target, top, 'skills', 'flow-comet');\nfs.mkdirSync(path.join(skill, 'scripts'), { recursive: true });\nfs.mkdirSync(path.join(skill, 'reference'), { recursive: true });\nfs.writeFileSync(path.join(skill, 'SKILL.md'), '# flow-comet\\n');\nfs.writeFileSync(path.join(skill, 'scripts', 'workflow-state.mjs'), '// engine copy\\n');\nfs.writeFileSync(path.join(skill, 'reference', 'workflow-protocol.json'), '{\"schemaVersion\":1,\"nodes\":[{\"id\":\"open\"}]}');\nfor (const name of ['CHANGE.md', 'REQUIREMENT.md', 'DESIGN.md', 'TASK.md', 'SUMMARY.md', 'TEST.md', 'REVIEW.md', 'CONTEXT.md', 'LESSONS.md']) {\n  const file = path.join(target, 'flow-kit', 'templates', name);\n  fs.mkdirSync(path.dirname(file), { recursive: true });\n  fs.writeFileSync(file, '# template\\n');\n}\nfs.mkdirSync(path.join(target, '.claude', 'rules'), { recursive: true });\nfs.writeFileSync(path.join(target, '.claude', 'settings.local.json'), JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: 'node comet-hook-guard.mjs before_tool' }] }] } }));\nfs.writeFileSync(path.join(target, '.claude', 'rules', 'flow-comet-orchestration.md'), '# rules\\n');\n");
      const staged = git(['add', '.gitignore', 'docs/guide', 'tools', '.claude'], repo);
      assertTrue(staged.status === 0, '夹具应能暂存: ' + staged.out);
      const commit = git(['-c', 'user.email=fixture@example.com', '-c', 'user.name=fixture', 'commit', '-m', 'fixture'], repo);
      assertTrue(commit.status === 0, '夹具应能提交: ' + commit.out);

      const createOptions = { root: repo, change: 'demo', platform: 'claude-code', branchPrefix: 'feat/', installer, confirmSeed: true };
      const created = await createTree(createOptions);
      assertTrue(created.status === 'created', '建树应成功: ' + JSON.stringify({ code: created.code, message: created.message }));
      assertTrue(created.install?.source === 'explicit', '显式安装器建树的 source 应保持 explicit: ' + String(created.install?.source));
      const tree = path.join(repo, '.claude', 'worktrees', 'demo');
      assertTrue(fs.existsSync(tree), '树目录应存在');
      assertTrue(fs.existsSync(path.join(tree, '.claude', 'skills', 'flow-comet', 'SKILL.md')), '树里应有安装面');
      assertTrue(git(['branch', '--list', 'feat/demo'], repo).out.includes('feat/demo'), '树分支应已创建');
      assertTrue(created.init.expectedBranch === 'feat/demo' && created.init.cwd === tree, '建树结果应给出同源的 init 形态');

      // 两列种子：项目级记录面「带进并带回」，其余「只带进」；快照留下建树时的主仓原样。
      const seedFile = path.join(repo, '.flow-comet', 'change-seed-list.json');
      assertTrue(fs.existsSync(seedFile), '确认后应写两列清单');
      const seedList = JSON.parse(fs.readFileSync(seedFile, 'utf8'));
      assertTrue(seedList['in-and-back'].includes('.specs/CONTEXT.md'), '记录面应在「带进并带回」列');
      assertTrue(seedList['only-in'].includes('notes/scratch.md'), '非记录面应在「只带进」列');
      assertTrue(fs.readFileSync(path.join(tree, '.specs', 'CONTEXT.md'), 'utf8').includes('主仓形态'), '种子应复制进树');
      const snapshot = path.join(tree, '.specs', 'demo', '.seed', '.specs', 'CONTEXT.md');
      assertTrue(fs.existsSync(snapshot), '建树应留种子快照（交接三方合并的 base）');

      // 恢复：复用既有树与分支；树里演化过的记录与快照不被主仓内容覆盖。
      fs.writeFileSync(snapshot, '# CONTEXT\n\n树里演化后的形态。\n', 'utf8');
      writeFile(repo, 'docs/internal/NEW.md', '主仓后来新增的忽略子文件\n');
      const resumed = await createTree({ ...createOptions, resume: true });
      assertTrue(resumed.status === 'resumed', '已有树应走恢复而不是重建: ' + JSON.stringify({ code: resumed.code, message: resumed.message }));
      assertTrue(fs.readFileSync(snapshot, 'utf8').includes('树里演化后的形态'), '恢复不得覆盖已存在的种子快照');
      // 恢复时主仓新增的忽略子文件：既补进树，也补进已有快照（保留既有 base 字节）。
      assertTrue(fs.existsSync(path.join(tree, 'docs', 'internal', 'NEW.md'))
        && fs.readFileSync(path.join(tree, 'docs', 'internal', 'NEW.md'), 'utf8') === '主仓后来新增的忽略子文件\n',
      '恢复应把主仓新增的忽略子文件补进树');
      const snapshotChild = path.join(tree, '.specs', 'demo', '.seed', 'docs', 'internal', 'NEW.md');
      assertTrue(fs.existsSync(snapshotChild) && fs.readFileSync(snapshotChild, 'utf8') === '主仓后来新增的忽略子文件\n',
        '恢复应把新增忽略子文件补进已有种子快照（交接 base）');
      assertTrue(fs.readFileSync(snapshot, 'utf8').includes('树里演化后的形态'), '补缺失快照项不得覆盖既有快照文件');

      // 移除守卫：脏树 / 未确认 / change 未跑完 / 状态不符 / 状态读不出，都先停。
      const dirty = await removeTree({ root: repo, change: 'demo', branchPrefix: 'feat/' });
      assertTrue(dirty.code === 'tree-dirty', '树里有未提交改动应先停: ' + dirty.code);
      const unconfirmed = await removeTree({ root: repo, change: 'demo', branchPrefix: 'feat/', force: true });
      assertTrue(unconfirmed.code === 'confirmation-required', '删除必须有显式确认: ' + unconfirmed.code);
      writeState(tree, runningState('demo', 'execute', { status: 'running' }));
      const running = await removeTree({ root: repo, change: 'demo', branchPrefix: 'feat/', force: true, yes: true });
      assertTrue(running.code === 'tree-change-running', 'change 未跑完不得删树: ' + running.code);
      writeState(tree, runningState('other', 'execute', { status: 'running' }));
      const mismatched = await removeTree({ root: repo, change: 'demo', branchPrefix: 'feat/', force: true, yes: true });
      assertTrue(mismatched.code === 'state-mismatch', '树里是别的 change 时应停: ' + mismatched.code);
      writeFile(tree, '.flow-comet/flow-comet-state.json', '{ not json');
      const unreadable = await removeTree({ root: repo, change: 'demo', branchPrefix: 'feat/', force: true, yes: true });
      assertTrue(unreadable.code === 'state-unreadable', '树内 state 读不出应停: ' + unreadable.code);
      writeState(tree, runningState('demo', 'archive', { status: 'completed' }));
      // 读失败（EACCES 等）不是缺席：state 读不出必须判不可读并让删树 fail-closed 停下。
      const eaccesProbe = {
        exists: () => true,
        isDirectory: () => true,
        readText: () => {
          const error = new Error('EACCES: permission denied');
          error.code = 'EACCES';
          throw error;
        },
      };
      const unreadableProbe = await removeTree({ root: repo, change: 'demo', branchPrefix: 'feat/', force: true, yes: true, probe: eaccesProbe });
      assertTrue(unreadableProbe.code === 'state-unreadable', 'state 读取报 EACCES 时应判不可读而不是缺席: ' + unreadableProbe.code);
      assertTrue(fs.existsSync(tree), 'state 不可读时删树必须 fail-closed，不得删除树');
      assertTrue(defaultProbe.readText(path.join(repo, '.flow-comet', 'missing-state.json')) === null, 'ENOENT 才按缺席（null）返回');
      let defaultProbeThrew = false;
      try { defaultProbe.readText(repo); } catch { defaultProbeThrew = true; }
      assertTrue(defaultProbeThrew === true, 'defaultProbe.readText 对非 ENOENT 读失败应抛出，交给调用方判不可读');
      const removed = await removeTree({ root: repo, change: 'demo', branchPrefix: 'feat/', force: true, yes: true });
      assertTrue(removed.status === 'removed', '确认后应删树: ' + JSON.stringify({ code: removed.code, message: removed.message }));
      assertTrue(!fs.existsSync(tree), '树目录应已删除');
      assertTrue(removed.branchKept === true, '删树后分支与提交应保留');

      // 命令行：退出码按「完成 0 / 按设计停下 2 / 意外 1」分派。
      const cli = path.join(SCRIPTS_DIR, 'change-tree.mjs');
      const notRepo = spawnSync(process.execPath, [cli, 'create', 'demo9', '--root', dir, '--platform', 'claude-code'], { cwd: dir, encoding: 'utf8', timeout: 120000 });
      assertTrue(notRepo.status === 2, '不是仓库时应按设计停下（exit 2），实际 ' + notRepo.status);
      assertTrue(String(notRepo.stdout).includes('STOP: not-a-repository'), '停因应可判别');
      const help = spawnSync(process.execPath, [cli, '--help'], { cwd: dir, encoding: 'utf8', timeout: 120000 });
      assertTrue(help.status === 0 && String(help.stdout).includes('用法'), '帮助应按完成退出');

      // 标准安装布局（npm i -g flow-comet 后 fcomet init）：主仓有已装安装面，但没有项目本地
      // scripts/prepare-env.mjs，也没有 node_modules/flow-comet。无安装器时应从主仓已装面复制进树，
      // 而不是停在 installer-not-found；codex 的绝对守卫路径要改写到树，dsh/AGENTS 托管区要保留既有内容。
      const faceRepo = path.join(dir, 'installed-face-repo');
      fs.mkdirSync(faceRepo, { recursive: true });
      assertTrue(git(['init'], faceRepo).status === 0, '安装面夹具仓库应能初始化');
      git(['symbolic-ref', 'HEAD', 'refs/heads/dev'], faceRepo);
      writeFile(faceRepo, '.gitignore', '.specs/\n.claude/\n.agents/\n.dsh/\n.codex/\n.flow-comet/\nflow-kit/\n');
      writeFile(faceRepo, 'README.md', '# 已装项目\n');
      const plainAgents = '# 项目自有说明\n\n保留用户内容。\n';
      writeFile(faceRepo, 'AGENTS.md', plainAgents);
      assertTrue(git(['add', '.gitignore', 'README.md', 'AGENTS.md'], faceRepo).status === 0, '安装面夹具基座应能暂存');
      assertTrue(git(['-c', 'user.email=fixture@example.com', '-c', 'user.name=fixture', 'commit', '-m', 'base'], faceRepo).status === 0, '安装面夹具基座应能提交');
      assertTrue(!fs.existsSync(path.join(faceRepo, 'scripts', 'prepare-env.mjs')), '标准安装布局不应有项目本地安装器');
      assertTrue(!fs.existsSync(path.join(faceRepo, 'node_modules', 'flow-comet')), '标准安装布局不应有 node_modules/flow-comet');
      for (const name of REQUIRED_TEMPLATES) writeFile(faceRepo, 'flow-kit/templates/' + name, '# template ' + name + '\n');
      for (const top of ['.claude', '.agents', '.dsh']) {
        writeFile(faceRepo, top + '/skills/flow-comet/SKILL.md', '# flow-comet\n');
        writeFile(faceRepo, top + '/skills/flow-comet/scripts/workflow-state.mjs', '// engine copy\n');
        writeFile(faceRepo, top + '/skills/flow-comet/reference/workflow-protocol.json', '{"schemaVersion":1,"nodes":[{"id":"open"}]}');
        writeFile(faceRepo, top + '/skills/flow-comet-open/SKILL.md', '# open\n');
      }
      const faceRules = '# flow-comet Orchestration\n\n- Entry Skill: `skills/flow-comet/SKILL.md`\n';
      writeFile(faceRepo, '.claude/rules/flow-comet-orchestration.md', faceRules);
      writeFile(faceRepo, '.claude/settings.local.json', JSON.stringify({
        permissions: { allow: ['Read'] },
        hooks: { PreToolUse: [{ matcher: 'Write|Edit|Bash', hooks: [{ type: 'command', command: 'node "${CLAUDE_PROJECT_DIR}/.claude/skills/flow-comet/scripts/comet-hook-guard.mjs"' }] }] },
      }, null, 2) + '\n');
      const mainCodexGuard = path.join(faceRepo, '.agents', 'skills', 'flow-comet', 'scripts', 'comet-hook-guard.mjs');
      writeFile(faceRepo, '.codex/hooks.json', JSON.stringify({
        hooks: { PreToolUse: [
          { matcher: '*', hooks: [{ type: 'command', command: 'node "' + mainCodexGuard + '" before_tool --platform codex' }] },
          { matcher: '*', hooks: [{ type: 'command', command: 'echo user-hook' }] },
        ] },
      }, null, 2) + '\n');
      writeFile(faceRepo, '.codex/config.toml', '[features]\nhooks = true\ncodex_hooks = true\n');
      const managedStart = '<!-- Managed by flow-comet prepare-env -->';
      const managedEnd = '<!-- /Managed by flow-comet prepare-env -->';
      writeFile(faceRepo, 'AGENTS.md', plainAgents + '\n' + managedStart + '\n' + faceRules + managedEnd + '\n');

      const installedClaude = await createTree({ root: faceRepo, change: 'installed-cc', platform: 'claude-code', branchPrefix: 'feat/', confirmSeed: true });
      assertTrue(installedClaude.status === 'created' && installedClaude.install?.ok === true && installedClaude.install.source === 'installed-face', 'claude-code 标准安装布局应从已装面建树: ' + JSON.stringify({ code: installedClaude.code, message: installedClaude.message, install: installedClaude.install && { ok: installedClaude.install.ok, source: installedClaude.install.source } }));
      const ccTree = path.join(faceRepo, '.claude', 'worktrees', 'installed-cc');
      assertTrue(evaluateInstallSurface({ treeRoot: ccTree, platform: 'claude-code' }).ok === true, '从已装面复制后树内 claude-code 安装面应齐全');
      for (const rel of ['.claude/skills/flow-comet/SKILL.md', '.claude/skills/flow-comet/scripts/workflow-state.mjs', '.claude/skills/flow-comet/reference/workflow-protocol.json', '.claude/skills/flow-comet-open/SKILL.md', '.claude/rules/flow-comet-orchestration.md', '.claude/settings.local.json', 'flow-kit/templates/CHANGE.md']) {
        assertTrue(fs.existsSync(path.join(ccTree, rel)), '树内应有已装面复制件 ' + rel);
      }
      assertTrue(fs.readFileSync(path.join(ccTree, '.claude', 'settings.local.json'), 'utf8').includes('comet-hook-guard.mjs'), '树内 settings 应保留 comet hook');
      const resumedFace = await createTree({ root: faceRepo, change: 'installed-cc', platform: 'claude-code', branchPrefix: 'feat/', confirmSeed: true, resume: true });
      assertTrue(resumedFace.status === 'resumed' && resumedFace.install?.ok === true && resumedFace.install.source === 'existing', '已齐安装面的树恢复应复用现有面: ' + JSON.stringify({ status: resumedFace.status, install: resumedFace.install && { ok: resumedFace.install.ok, source: resumedFace.install.source } }));

      const installedCodex = await createTree({ root: faceRepo, change: 'installed-codex', platform: 'codex', branchPrefix: 'feat/', confirmSeed: true });
      assertTrue(installedCodex.status === 'created' && installedCodex.install?.ok === true && installedCodex.install.source === 'installed-face', 'codex 标准安装布局应从已装面建树: ' + JSON.stringify({ code: installedCodex.code, message: installedCodex.message }));
      const codexTree = path.join(faceRepo, '.agents', 'worktrees', 'installed-codex');
      assertTrue(evaluateInstallSurface({ treeRoot: codexTree, platform: 'codex' }).ok === true, '从已装面复制后树内 codex 安装面应齐全');
      const codexHooks = JSON.parse(fs.readFileSync(path.join(codexTree, '.codex', 'hooks.json'), 'utf8'));
      const codexCommands = (codexHooks.hooks?.PreToolUse ?? []).flatMap((group) => (group.hooks ?? []).map((hook) => String(hook.command)));
      const treeCodexGuard = path.join(codexTree, '.agents', 'skills', 'flow-comet', 'scripts', 'comet-hook-guard.mjs');
      assertTrue(codexCommands.some((command) => command.includes(treeCodexGuard)), 'codex hooks 命令应改写到树内守卫路径: ' + codexCommands.join(' | '));
      assertTrue(codexCommands.every((command) => !command.includes(mainCodexGuard)), 'codex hooks 不得仍指向主仓守卫路径: ' + codexCommands.join(' | '));
      assertTrue(codexCommands.includes('echo user-hook'), 'codex hooks 应保留用户条目');
      const codexAgents = fs.readFileSync(path.join(codexTree, 'AGENTS.md'), 'utf8');
      assertTrue(codexAgents.includes('Managed by flow-comet prepare-env') && codexAgents.includes('保留用户内容'), 'codex 树内 AGENTS.md 应合并托管区并保留既有内容');
      assertTrue(fs.existsSync(path.join(codexTree, '.agents', 'skills', 'flow-comet-open', 'SKILL.md')), 'codex 同族技能应复制进树');

      const dshHome = path.join(dir, 'installed-face-dsh-home');
      writeFile(dshHome, 'plugins/dsh-flow-comet-bridge.mjs', '// bridge\n');
      writeFile(dshHome, 'cordis.patch.yml', '# flow-comet managed\n- file://' + path.join(dshHome, 'plugins', 'dsh-flow-comet-bridge.mjs') + '\n');
      const previousDshHome = process.env.DSH_HOME;
      process.env.DSH_HOME = dshHome;
      try {
        const installedDsh = await createTree({ root: faceRepo, change: 'installed-dsh', platform: 'dsh', branchPrefix: 'feat/', confirmSeed: true });
        assertTrue(installedDsh.status === 'created' && installedDsh.install?.ok === true && installedDsh.install.source === 'installed-face', 'dsh 标准安装布局应从已装面建树: ' + JSON.stringify({ code: installedDsh.code, message: installedDsh.message }));
        const dshTree = path.join(faceRepo, '.dsh', 'worktrees', 'installed-dsh');
        assertTrue(evaluateInstallSurface({ treeRoot: dshTree, platform: 'dsh', dshHome }).ok === true, '从已装面复制后树内 dsh 安装面应齐全');
        assertTrue(fs.existsSync(path.join(dshTree, '.dsh', 'skills', 'flow-comet', 'SKILL.md')) && fs.existsSync(path.join(dshTree, '.dsh', 'skills', 'flow-comet-open', 'SKILL.md')), 'dsh 技能面应复制进树');
        const dshAgents = fs.readFileSync(path.join(dshTree, 'AGENTS.md'), 'utf8');
        assertTrue(dshAgents.includes('Managed by flow-comet prepare-env') && dshAgents.includes('保留用户内容'), 'dsh 树内 AGENTS.md 应合并托管区并保留既有内容');
      } finally {
        if (previousDshHome === undefined) delete process.env.DSH_HOME;
        else process.env.DSH_HOME = previousDshHome;
      }

      const noFaceRepo = path.join(dir, 'installed-face-missing');
      fs.mkdirSync(noFaceRepo, { recursive: true });
      git(['init'], noFaceRepo);
      git(['symbolic-ref', 'HEAD', 'refs/heads/dev'], noFaceRepo);
      writeFile(noFaceRepo, '.gitignore', '.specs/\n');
      writeFile(noFaceRepo, 'README.md', '# 无安装面\n');
      git(['add', '.gitignore', 'README.md'], noFaceRepo);
      git(['-c', 'user.email=fixture@example.com', '-c', 'user.name=fixture', 'commit', '-m', 'base'], noFaceRepo);
      const noFace = await createTree({ root: noFaceRepo, change: 'demo', platform: 'claude-code', branchPrefix: 'feat/', confirmSeed: true });
      assertTrue(noFace.status === 'stopped' && noFace.code === 'installer-not-found', '无安装器且主仓无已装面应停 installer-not-found: ' + noFace.code);
      assertTrue((noFace.recovery ?? []).some((line) => line.includes('fcomet init')), '无已装面恢复指引应给出主机 fcomet init: ' + JSON.stringify(noFace.recovery));
      assertTrue((noFace.recovery ?? []).some((line) => line.includes('--installer')), '无已装面恢复指引应给出 --installer: ' + JSON.stringify(noFace.recovery));

      const partialRepo = path.join(dir, 'installed-face-partial');
      fs.mkdirSync(partialRepo, { recursive: true });
      git(['init'], partialRepo);
      git(['symbolic-ref', 'HEAD', 'refs/heads/dev'], partialRepo);
      writeFile(partialRepo, '.gitignore', '.specs/\n.claude/\nflow-kit/\n');
      writeFile(partialRepo, 'README.md', '# 不完整安装面\n');
      git(['add', '.gitignore', 'README.md'], partialRepo);
      git(['-c', 'user.email=fixture@example.com', '-c', 'user.name=fixture', 'commit', '-m', 'base'], partialRepo);
      writeFile(partialRepo, '.claude/skills/flow-comet/SKILL.md', '# flow-comet\n');
      writeFile(partialRepo, '.claude/skills/flow-comet/scripts/workflow-state.mjs', '// engine copy\n');
      writeFile(partialRepo, '.claude/skills/flow-comet/reference/workflow-protocol.json', '{"schemaVersion":1,"nodes":[{"id":"open"}]}');
      for (const name of REQUIRED_TEMPLATES) writeFile(partialRepo, 'flow-kit/templates/' + name, '# template ' + name + '\n');
      const partial = await createTree({ root: partialRepo, change: 'demo', platform: 'claude-code', branchPrefix: 'feat/', confirmSeed: true });
      assertTrue(partial.status === 'stopped' && partial.code === 'install-surface-incomplete', '主仓已装面不完整应停 install-surface-incomplete: ' + partial.code);
      assertTrue((partial.install?.missing ?? []).some((item) => item.id === 'hook') && (partial.install?.missing ?? []).some((item) => item.id === 'rules'), '缺项应点名 hook 与 rules: ' + JSON.stringify((partial.install?.missing ?? []).map((item) => item.id)));
      assertTrue((partial.recovery ?? []).some((line) => line.includes('fcomet init')) && (partial.recovery ?? []).some((line) => line.includes('--installer')), '不完整停因恢复指引应给出 fcomet init 与 --installer');

      // 全跟踪项目（种子两列全空）：建树仍创建 .seed 目录，收尾交接预检能找到 base。
      const trackedRepo = path.join(dir, 'tracked-seed-repo');
      fs.mkdirSync(trackedRepo, { recursive: true });
      assertTrue(git(['init'], trackedRepo).status === 0, '全跟踪夹具仓库应能初始化');
      git(['symbolic-ref', 'HEAD', 'refs/heads/dev'], trackedRepo);
      writeFile(trackedRepo, '.gitignore', '.flow-comet/\n.claude/\n');
      writeFile(trackedRepo, 'README.md', '# 全跟踪项目\n');
      writeFile(trackedRepo, '.specs/CONTEXT.md', '# CONTEXT\n\n全跟踪。\n');
      assertTrue(git(['add', '.gitignore', 'README.md', '.specs/CONTEXT.md'], trackedRepo).status === 0, '全跟踪夹具应能暂存');
      assertTrue(git(['-c', 'user.email=fixture@example.com', '-c', 'user.name=fixture', 'commit', '-m', 'tracked base'], trackedRepo).status === 0, '全跟踪夹具应能提交');
      const trackedCreated = await createTree({ root: trackedRepo, change: 'tracked-demo', platform: 'claude-code', branchPrefix: 'feat/', installer, confirmSeed: true });
      assertTrue(trackedCreated.status === 'created', '全跟踪项目建树应成功: ' + JSON.stringify({ code: trackedCreated.code, message: trackedCreated.message }));
      assertTrue((trackedCreated.seed?.list?.['only-in']?.length ?? -1) === 0 && (trackedCreated.seed?.list?.['in-and-back']?.length ?? -1) === 0, '全跟踪项目种子两列应为空');
      const trackedTree = path.join(trackedRepo, '.claude', 'worktrees', 'tracked-demo');
      const trackedSeedDir = path.join(trackedTree, '.specs', 'tracked-demo', '.seed');
      assertTrue(fs.existsSync(trackedSeedDir) && fs.statSync(trackedSeedDir).isDirectory(), '空种子清单也必须创建 .seed 快照目录');
      writeFile(trackedTree, '.specs/archive/2026-12-14-tracked-demo/KNOWN-ISSUES.md', '# KNOWN-ISSUES\n\n- 无\n');
      writeState(trackedTree, runningState('tracked-demo', 'archive', { status: 'completed' }));
      let trackedPlanError = null;
      try { await buildHandbackPlan({ root: trackedRepo, change: 'tracked-demo', branchPrefix: 'feat/' }); } catch (error) { trackedPlanError = error; }
      assertTrue(trackedPlanError === null, '空种子快照应通过收尾交接预检（不停 seed-missing）: ' + String(trackedPlanError && trackedPlanError.message));

      // 自定义分支前缀 + 含空白的根：未确认种子的恢复命令必须带回有效前缀并引用含空格路径。
      const spacedRepo = path.join(dir, 'spaced seed repo');
      fs.mkdirSync(spacedRepo, { recursive: true });
      assertTrue(git(['init'], spacedRepo).status === 0, '含空格路径仓库应能初始化');
      git(['symbolic-ref', 'HEAD', 'refs/heads/dev'], spacedRepo);
      writeFile(spacedRepo, '.gitignore', '.flow-comet/\n.claude/\ndocs/internal/\n');
      writeFile(spacedRepo, 'README.md', '# 含空格根\n');
      writeFile(spacedRepo, 'docs/internal/note.md', '忽略记录\n');
      assertTrue(git(['add', '.gitignore', 'README.md'], spacedRepo).status === 0, '含空格夹具应能暂存');
      assertTrue(git(['-c', 'user.email=fixture@example.com', '-c', 'user.name=fixture', 'commit', '-m', 'spaced base'], spacedRepo).status === 0, '含空格夹具应能提交');
      const unconfirmedPrefix = await createTree({ root: spacedRepo, change: 'prefix-demo', platform: 'claude-code', branchPrefix: 'feat/', installer, confirmSeed: false });
      assertTrue(unconfirmedPrefix.code === 'seed-unconfirmed', '缺确认时应停 seed-unconfirmed: ' + unconfirmedPrefix.code);
      const prefixRecovery = (unconfirmedPrefix.recovery ?? []).join('\n');
      assertTrue(prefixRecovery.includes('--branch-prefix feat/'), '恢复命令应带回有效分支前缀: ' + prefixRecovery);
      assertTrue(prefixRecovery.includes('--root "' + spacedRepo + '"'), '恢复命令应引用含空格的根路径: ' + prefixRecovery);
      assertTrue(prefixRecovery.includes('--resume') && prefixRecovery.includes('--confirm-seed'), '恢复命令应保留确认种子参数');
      const unconfirmedDefault = await createTree({ root: spacedRepo, change: 'default-demo', platform: 'claude-code', installer, confirmSeed: false });
      assertTrue(unconfirmedDefault.code === 'seed-unconfirmed', '缺省前缀缺确认也应停 seed-unconfirmed');
      const defaultRecovery = (unconfirmedDefault.recovery ?? []).join('\n');
      assertTrue(!defaultRecovery.includes('--branch-prefix'), '缺省前缀的恢复命令保持原样（不追加 --branch-prefix）: ' + defaultRecovery);

      // 树里第一次 init：.specs/<id>/ 只有种子快照（.seed）不是已有进度，同 id 判据应排除它，不得误报 WARN。
      const seedOnlyRoot = path.join(dir, 'seed-only-init-root');
      writeFile(seedOnlyRoot, '.specs/seed-only/.seed/.specs/CONTEXT.md', '# CONTEXT\n');
      writeFile(seedOnlyRoot, 'reference/workflow-protocol.json', fs.readFileSync(BUILTIN_PROTOCOL_SOURCE, 'utf8'));
      const seedOnlyInit = runState(['init', 'seed-only'], seedOnlyRoot);
      assertExit(seedOnlyInit, 0);
      assertOut(seedOnlyInit, 'Initialized: seed-only');
      assertNotOut(seedOnlyInit, 'WARN: change seed-only 已存在');
      assertNotOut(seedOnlyInit, '只有种子快照');
      // 反向：真实工件目录仍触发同 id 重跑 WARN（防护不削弱）。
      const artifactRoot = path.join(dir, 'artifact-init-root');
      writeFile(artifactRoot, '.specs/existing-ch/CHANGE.md', '# CHANGE\n');
      writeFile(artifactRoot, 'reference/workflow-protocol.json', fs.readFileSync(BUILTIN_PROTOCOL_SOURCE, 'utf8'));
      const artifactInit = runState(['init', 'existing-ch'], artifactRoot);
      assertExit(artifactInit, 0);
      assertOut(artifactInit, 'WARN: change existing-ch 已存在');
    },
  },

  // ---------- 交接：三方增量合并 / 续编与引用改写（同一条才停、归档清单与种子快照不改）/ 写前护栏（被改重算、反复被改即停） ----------

  {
    name: '363 交接三方合并与编号：增量自动合 · 同条冲突停 · 续编映射 · 改号后重跑复用映射 · 写前被改重算 / 反复被改即停 · 跳过种子快照与归档清单',
    run: async (dir) => {
      // ① 三方合并的正例与反例。
      const base = '# 记录\n\n- 一\n- 二\n';
      const mainOnly = '# 记录\n\n- 一\n- 二\n- 主仓新增\n';
      const treeOnly = '# 记录\n\n- 一\n- 二\n- 树新增\n';
      const both = mergeThreeWay({ base, main: mainOnly, tree: treeOnly, kind: 'lines' });
      assertTrue(both.ok === true, '两侧各加不同行应自动合并');
      assertTrue(both.text.includes('主仓新增') && both.text.includes('树新增'), '两侧新增都应保留');
      const treeChanged = mergeThreeWay({ base, main: base, tree: treeOnly, kind: 'lines' });
      assertTrue(treeChanged.ok === true && treeChanged.text.includes('树新增'), '主仓未改时树侧改动应生效');
      const mainChanged = mergeThreeWay({ base, main: mainOnly, tree: base, kind: 'lines' });
      assertTrue(mainChanged.ok === true && mainChanged.changed === false && mainChanged.text === mainOnly, '树侧未改时应保留主仓（不算冲突）');
      const sameLine = mergeThreeWay({
        base: '- 一\n- 二\n',
        main: '- 一（主仓改写）\n- 二\n',
        tree: '- 一（树改写）\n- 二\n',
        kind: 'lines',
      });
      assertTrue(sameLine.ok === false, '同一行被两边改成不同内容应停下');
      assertTrue(sameLine.conflicts.length > 0 && sameLine.text === null, '冲突时不得给出写回文本');
      // 记录面按「条」：同一条目被两边改 → 停在条上，而不是整文件。
      const lessonBase = '# LESSONS\n\n### L-001 夹具教训\n\n- 原样\n\n### L-002 另一条\n\n- 原样\n';
      const lessonConflict = mergeThreeWay({
        base: lessonBase,
        main: lessonBase.replace('- 原样\n\n### L-002', '- 主仓改过\n\n### L-002'),
        tree: lessonBase.replace('### L-001 夹具教训\n\n- 原样', '### L-001 夹具教训\n\n- 树改过'),
        kind: 'lessons',
      });
      assertTrue(lessonConflict.ok === false, '同一条目被两边改应停下');
      assertTrue(String(lessonConflict.conflicts[0].keys.join(',')).includes('entry:L-001'), '冲突应点名到条目');
      // 同一侧重复的相同行必须保留：两处代码围栏共用的结束围栏 \`\`\` 不能被跨侧去重吞掉。
      const fenceBase = '# 记录\n\n正文\n';
      const fenceMerged = mergeThreeWay({
        base: fenceBase,
        main: fenceBase + '```js\nconsole.log(1);\n```\n',
        tree: fenceBase + '- 树新增\n',
        kind: 'lines',
      });
      assertTrue(fenceMerged.ok === true && fenceMerged.text.includes('- 树新增'), '两侧同锚点新增应自动合并');
      assertTrue(fenceMerged.text.split('```').length - 1 === 2, '同一侧插入的重复围栏行必须保留两次：\n' + fenceMerged.text);
      // 两侧各加不同代码块（块首/块尾围栏行相同）：两个块都必须完整保留，不能按行相减拆掉后一块的围栏。
      const twoBlocks = mergeThreeWay({
        base: fenceBase,
        main: fenceBase + '```\nconsole.log(1);\n```\n',
        tree: fenceBase + '```\nconsole.log(2);\n```\n',
        kind: 'lines',
      });
      assertTrue(twoBlocks.ok === true, '两侧各加不同代码块应能合并：' + JSON.stringify({ ok: twoBlocks.ok, conflicts: twoBlocks.conflicts }));
      assertTrue(twoBlocks.text.includes('```\nconsole.log(1);\n```') && twoBlocks.text.includes('```\nconsole.log(2);\n```'),
        '两侧不同代码块都必须完整保留：\n' + String(twoBlocks.text));
      assertTrue((twoBlocks.text.match(/^```$/gm) ?? []).length === 4,
        '两个代码块各自的围栏行应保留四条：\n' + String(twoBlocks.text));
      const twoLangBlocks = mergeThreeWay({
        base: fenceBase,
        main: fenceBase + '```js\nconsole.log(1);\n```\n',
        tree: fenceBase + '```js\nconsole.log(2);\n```\n',
        kind: 'lines',
      });
      assertTrue(twoLangBlocks.ok === true
        && twoLangBlocks.text.includes('```js\nconsole.log(1);\n```')
        && twoLangBlocks.text.includes('```js\nconsole.log(2);\n```'),
      '两侧带语言标记的不同代码块也必须完整保留：\n' + String(twoLangBlocks.text));
      // 一侧重复围栏行（裸围栏开/闭）同样完整；两侧加相同单行仍去重为一次。
      const repeatedOneSide = mergeThreeWay({
        base: fenceBase,
        main: fenceBase + '```\nconsole.log(1);\n```\n',
        tree: fenceBase + '- 树新增\n',
        kind: 'lines',
      });
      assertTrue(repeatedOneSide.ok === true && repeatedOneSide.text.includes('```\nconsole.log(1);\n```')
        && repeatedOneSide.text.split('```').length - 1 === 2,
      '同一侧插入的裸围栏块必须完整保留：\n' + String(repeatedOneSide.text));
      const sameAddition = mergeThreeWay({
        base: fenceBase,
        main: fenceBase + '- 共同新增\n',
        tree: fenceBase + '- 共同新增\n',
        kind: 'lines',
      });
      assertTrue(sameAddition.ok === true && sameAddition.text.split('- 共同新增').length - 1 === 1,
        '两侧添加相同单行应去重保留一次：\n' + String(sameAddition.text));
      // 替换区域内的插入不得被跳过：base A/B/C，主仓以 X 替换 A/B，树在 A/B 之间插入 note。
      const interiorInsertion = mergeThreeWay({
        base: 'A\nB\nC\n',
        main: 'X\nC\n',
        tree: 'A\nnote\nB\nC\n',
        kind: 'lines',
      });
      assertTrue(interiorInsertion.ok === false || String(interiorInsertion.text ?? '').includes('note'),
        '替换区域内的插入不得静默丢失（应冲突或带 note）：' + JSON.stringify(interiorInsertion));
      // 行尾：按主仓形态写回（主仓 CRLF 时结果保持 CRLF）。
      const crlfBase = '# 记录\r\n\r\n- 一\r\n';
      const crlfMerged = mergeThreeWay({ base: crlfBase, main: crlfBase + '- 主仓\r\n', tree: crlfBase + '- 树\r\n', kind: 'lines' });
      assertTrue(crlfMerged.ok === true && crlfMerged.text.includes('主仓') && crlfMerged.text.includes('树'), 'CRLF 主仓应能合并');
      assertTrue(crlfMerged.text.split('\n').length - 1 === crlfMerged.text.split('\r\n').length - 1, '合并结果不得混入裸 LF');
      const roundTrip = joinUnits(splitUnits(crlfBase, 'lines'));
      assertTrue(roundTrip === crlfBase, '按单元切分再拼回应逐字节一致（含行尾与末尾换行）');
      // 块状单元（LESSONS 条目 / docs 段）块内的换行也按选定行尾序列化：CRLF 不进裸 LF，LF 保持 LF。
      const crlfLessonsRound = '# LESSONS\r\n\r\n### L-001 · [proc] 甲\r\n第一行\r\n第二行\r\n\r\n### L-002 · [proc] 乙\r\n正文\r\n';
      const crlfDocRound = '## 段一\r\n第一行\r\n第二行\r\n\r\n## 段二\r\n正文\r\n';
      const lfDoc = '## 段一\n第一行\n第二行\n\n## 段二\n正文\n';
      const hasBareLf = (text) => /(^|[^\r])\n/.test(text);
      assertTrue(joinUnits(splitUnits(crlfLessonsRound, 'lessons')) === crlfLessonsRound, 'CRLF LESSONS 块切分后应逐字节复原');
      assertTrue(joinUnits(splitUnits(crlfDocRound, 'sections')) === crlfDocRound, 'CRLF docs 段切分后应逐字节复原');
      assertTrue(joinUnits(splitUnits(lfDoc, 'sections')) === lfDoc, 'LF docs 段序列化保持 LF');
      const crlfLessonsMerged = mergeThreeWay({
        base: crlfLessonsRound,
        main: crlfLessonsRound,
        tree: crlfLessonsRound + '### L-003 · [proc] 丙\r\n正文\r\n',
        kind: 'lessons',
      });
      const crlfDocMerged = mergeThreeWay({
        base: crlfDocRound,
        main: crlfDocRound + '## 段三\r\n主仓段\r\n',
        tree: crlfDocRound + '## 段四\r\n树段\r\n',
        kind: 'sections',
      });
      assertTrue(crlfLessonsMerged.ok === true && !hasBareLf(crlfLessonsMerged.text) && crlfLessonsMerged.text.includes('### L-003'),
        'CRLF LESSONS 合并结果块内不得混入裸 LF：\n' + crlfLessonsMerged.text);
      assertTrue(crlfDocMerged.ok === true && !hasBareLf(crlfDocMerged.text) && crlfDocMerged.text.includes('主仓段') && crlfDocMerged.text.includes('树段'),
        'CRLF docs 段合并结果块内不得混入裸 LF：\n' + crlfDocMerged.text);
      assertTrue(unitKey('lessons', '### L-007 题目') === 'entry:L-007', '教训条目按编号取 key');
      assertTrue(unitKey('context', '| 术语 | 说明 |').startsWith('row:术语'), '决策/术语表按首列取 key');

      // ② 续编：树里新增条目按主仓当前最大号往后排，并留旧号到新号的映射。
      const mainLessons = '# LESSONS\n\n### L-001 甲\n\n### L-002 乙\n\n### L-003 丙\n';
      const treeLessons = '# LESSONS\n\n### L-001 甲\n\n### L-002 乙\n\n### L-003 丙\n\n### L-006 树里新条目\n';
      const plan = planLessonRenumber({ mainLessons, treeLessons, baseLessons: mainLessons });
      assertTrue(plan.ok === true, '编号连续的主仓应可续编');
      assertTrue(plan.maxBefore === 3 && plan.maxAfter === 4, '续编应从主仓最大号往后一位');
      assertTrue(plan.mapping.length === 1 && plan.mapping[0].old === 'L-006' && plan.mapping[0].new === 'L-004', '映射应为旧号到新号');
      // 已经交回过的条目：种子快照里没有、主仓里已有同一条（上一趟交回的），对齐主仓号而不是再占新号。
      const handedBack = planLessonRenumber({
        mainLessons,
        treeLessons: mainLessons.replace('### L-002 乙', '### L-009 乙'),
        baseLessons: '# LESSONS\n\n### L-001 甲\n\n### L-003 丙\n',
      });
      assertTrue(handedBack.mapping.some((row) => row.handedBackBefore === true), '已经交回过的条目应对齐主仓号而不是重新分配');
      const duplicated = planLessonRenumber({ mainLessons: '# LESSONS\n\n### L-001 甲\n\n### L-001 甲二号\n', treeLessons: '', baseLessons: '' });
      assertTrue(duplicated.ok === false && String(duplicated.problems[0]).includes('重复'), '主仓编号重复应判不可续编');
      assertTrue(rewriteLessonRefs('见 L-002 与 L-0020、XL-002。', [{ old: 'L-002', new: 'L-004' }]) === '见 L-004 与 L-0020、XL-002。', '只改写完整的 L-NNN 记号');
      assertTrue(validateLessonsNumbering('### L-001 甲\n\n### L-003 丙\n').ok === false, '编号不连续应判不合法');
      assertTrue(validateLessonsNumbering('### L-001 甲\n\n### L-002 乙\n').ok === true, '连续编号应判合法');
      assertTrue(parseLessonEntries(treeLessons).entries.length === 4, '条目解析应数得清');
      // 改标题的既有种子条目按稳定身份（种子编号/标题身份）识别为编辑，不当成新条目续编；
      // 真正新增的条目照旧按主仓最大号续编；身份有歧义时在写盘前停下。
      const editedBase = '# LESSONS\n\n### L-001 Alpha\n\n正文\n\n### L-002 Beta\n\n正文\n\n';
      const editedTree = '# LESSONS\n\n### L-001 Alpha corrected\n\n正文\n\n### L-002 Beta\n\n正文\n\n';
      const editedPlan = planLessonRenumber({ mainLessons: editedBase, treeLessons: editedTree, baseLessons: editedBase });
      assertTrue(editedPlan.ok === true && editedPlan.mapping.length === 0, '既有条目的标题编辑不应被续编成新号：' + JSON.stringify(editedPlan));
      const editedMerged = mergeThreeWay({ base: editedBase, main: editedBase, tree: editedTree, kind: 'lessons' });
      assertTrue(editedMerged.ok === true && editedMerged.text.includes('### L-001 Alpha corrected')
        && validateLessonsNumbering(editedMerged.text).ok === true,
      '标题编辑在主仓未改时应合并成功且编号合法：\n' + String(editedMerged.text));
      const appendedTree = editedTree + '### L-004 Gamma\n\n正文\n\n';
      const appendedPlan = planLessonRenumber({ mainLessons: editedBase, treeLessons: appendedTree, baseLessons: editedBase });
      assertTrue(appendedPlan.ok === true && JSON.stringify(appendedPlan.mapping) === JSON.stringify([{ old: 'L-004', new: 'L-003', title: 'Gamma' }]),
        '真正新增条目仍按主仓最大号续编：' + JSON.stringify(appendedPlan));
      const ambiguousTree = editedBase.replace('### L-001 Alpha\n\n正文\n\n', '### L-001 Alpha corrected\n\n正文\n\n### L-001 Gamma\n\n正文\n\n');
      const ambiguousPlan = planLessonRenumber({ mainLessons: editedBase, treeLessons: ambiguousTree, baseLessons: editedBase });
      assertTrue(ambiguousPlan.ok === false && ambiguousPlan.problems.some((line) => String(line).includes('歧义')),
        '多条候选共享同一被改条目身份时应判歧义并拒绝续编：' + JSON.stringify(ambiguousPlan.problems));
      // 树里新增条目复用既有种子条目的编号（同号两条）：计划阶段判重复并拒绝，避免把既有条目一起改号。
      const duplicateNumberBase = '# LESSONS\n\n### L-001 Alpha\n\n正文\n\n';
      const duplicateNumberTree = duplicateNumberBase + '### L-001 Beta\n\n正文\n\n';
      const duplicateNumberPlan = planLessonRenumber({ mainLessons: duplicateNumberBase, treeLessons: duplicateNumberTree, baseLessons: duplicateNumberBase });
      assertTrue(duplicateNumberPlan.ok === false && duplicateNumberPlan.problems.some((line) => String(line).includes('重复')),
        '树里新增条目与既有条目同号应判重复并拒绝续编：' + JSON.stringify(duplicateNumberPlan.problems));

      // ③ 改号面：树里的 .specs 记录与变更日志要改，种子快照与归档遗留清单不改。
      assertTrue(isRenumberExcluded('.specs/demo/.seed/.specs/LESSONS.md') === true, '种子快照不得改号');
      assertTrue(isRenumberExcluded('.specs/demo/.handback/journal.json') === true, '交接日志不得改号');
      assertTrue(isRenumberExcluded('.specs/archive/a-b/KNOWN-ISSUES.md') === true, '归档遗留清单不得改号');
      assertTrue(isRenumberExcluded('.specs/archive/a-b/CHANGE.md') === false, '归档正文参与改号');
      const tree = path.join(dir, 'tree');
      writeFile(tree, '.specs/demo/NOTES.md', '见 L-002 的处置。\n');
      writeFile(tree, '.specs/CHANGELOG.md', '- 记 L-002 的教训\n');
      writeFile(tree, '.specs/demo/.seed/.specs/NOTES.md', '见 L-002 的处置。\n');
      writeFile(tree, '.specs/archive/2026-01-01-demo/KNOWN-ISSUES.md', '见 L-002 的遗留项。\n');
      writeFile(tree, '.specs/demo/.handback/journal.json', '{"mapping":[{"old":"L-002","new":"L-004"}]}\n');
      writeFile(tree, 'CHANGELOG.md', '见 L-002 的根变更日志。\n');
      writeFile(tree, 'LESSONS.md', '# LESSONS\n\n### L-002 根条目\n\n正文\n');
      writeFile(tree, 'docs/guide.md', '见 L-002 的文档引用。\n');
      writeFile(tree, 'notes/extra.md', '见 L-002 的带进并带回条目。\n');
      writeFile(tree, 'src/other.txt', '见 L-002 的非合并面。\n');
      const binaryBytes = Buffer.from('00ff4c2d303032fe', 'hex');
      fs.mkdirSync(path.join(tree, 'docs'), { recursive: true });
      fs.writeFileSync(path.join(tree, 'docs', 'asset.bin'), binaryBytes);
      fs.mkdirSync(path.join(tree, 'notes'), { recursive: true });
      fs.writeFileSync(path.join(tree, 'notes', 'asset.bin'), binaryBytes);
      const targets = selectRenumberTargets(tree).map((file) => posix(path.relative(tree, file)));
      assertTrue(targets.includes('.specs/demo/NOTES.md') && targets.includes('.specs/CHANGELOG.md'), '改号目标应包含记录面与变更日志');
      assertTrue(targets.includes('.specs/archive/2026-01-01-demo/CHANGE.md') === false, '不存在的文件不应进目标');
      for (const rel of ['CHANGELOG.md', 'LESSONS.md', 'docs/guide.md']) {
        assertTrue(targets.includes(rel), '改号目标应包含根级/文档合并面：' + rel);
      }
      assertTrue(targets.includes('notes/extra.md') === false && targets.includes('src/other.txt') === false,
        '未声明的带进并带回与非合并面不应进默认目标：' + JSON.stringify(targets));
      const seedListForRenumber = { 'in-and-back': ['notes/extra.md', 'notes/asset.bin'] };
      const targetsWithSeed = selectRenumberTargets(tree, { seedList: seedListForRenumber }).map((file) => posix(path.relative(tree, file)));
      assertTrue(targetsWithSeed.includes('notes/extra.md'), '带进并带回清单里的文件应参与改号：' + JSON.stringify(targetsWithSeed));
      assertTrue(!targets.includes('docs/asset.bin') && !targetsWithSeed.includes('notes/asset.bin'),
        '二进制文件不得进入改号目标：' + JSON.stringify({ targets, targetsWithSeed }));
      const applied = await applyLessonRenumber({ treeRoot: tree, mapping: [{ old: 'L-002', new: 'L-004' }], seedList: seedListForRenumber });
      assertTrue(applied.files === 6, '应改六个文件（根级面/文档/带进并带回，种子/日志/归档清单跳过），实际 ' + applied.files);
      assertTrue(fs.readFileSync(path.join(tree, '.specs', 'demo', 'NOTES.md'), 'utf8').includes('L-004'), '树内记录引用应改写');
      assertTrue(fs.readFileSync(path.join(tree, '.specs', 'CHANGELOG.md'), 'utf8').includes('L-004'), '变更日志里的编号应同步');
      assertTrue(fs.readFileSync(path.join(tree, 'CHANGELOG.md'), 'utf8').includes('L-004') && fs.readFileSync(path.join(tree, 'docs', 'guide.md'), 'utf8').includes('L-004')
        && fs.readFileSync(path.join(tree, 'notes', 'extra.md'), 'utf8').includes('L-004'), '根变更日志/文档/带进并带回引用应改写');
      assertTrue(fs.readFileSync(path.join(tree, 'LESSONS.md'), 'utf8').includes('### L-004 根条目'), '根 LESSONS 标题编号应改写');
      assertTrue(fs.readFileSync(path.join(tree, '.specs', 'demo', '.seed', '.specs', 'NOTES.md'), 'utf8').includes('L-002'), '种子快照引用不得改写');
      assertTrue(fs.readFileSync(path.join(tree, '.specs', 'archive', '2026-01-01-demo', 'KNOWN-ISSUES.md'), 'utf8').includes('L-002'), '归档遗留清单不得改写');
      assertTrue(fs.readFileSync(path.join(tree, '.specs', 'demo', '.handback', 'journal.json'), 'utf8').includes('L-002'), '交接日志不得改写');
      assertTrue(fs.readFileSync(path.join(tree, 'src', 'other.txt'), 'utf8').includes('L-002'), '非合并面不应被改号');
      assertTrue(fs.readFileSync(path.join(tree, 'docs', 'asset.bin')).equals(binaryBytes)
        && fs.readFileSync(path.join(tree, 'notes', 'asset.bin')).equals(binaryBytes),
      '文档与带进并带回里的二进制文件字节必须保持不变');

      // ④ 重跑不丢映射：首跑把树里撞车的 L-045 续编成 L-047；改号落盘后重跑，计划本身算不出映射
      //    （新旧号已经相同）——journal 里已完成的续编步骤是权威，映射要复用而不是被空数组覆盖。
      const lessonBlock = (count) => '# LESSONS\n\n' + Array.from({ length: count }, (_, index) => {
        const label = 'L-' + String(index + 1).padStart(3, '0');
        return '### ' + label + ' · [proc] 主仓' + String(index + 1) + '\n\n主仓' + String(index + 1) + '正文\n\n';
      }).join('');
      const rerunMain = lessonBlock(46);
      const rerunBase = lessonBlock(44);
      const rerunTree = rerunBase + '### L-045 · [proc] 树新条目\n\n树新条目正文\n\n';
      const firstPlan = planLessonRenumber({ mainLessons: rerunMain, treeLessons: rerunTree, baseLessons: rerunBase });
      assertTrue(firstPlan.mapping.length === 1 && firstPlan.mapping[0].old === 'L-045' && firstPlan.mapping[0].new === 'L-047', '首跑应把树里撞车的 L-045 续编成 L-047：' + JSON.stringify(firstPlan.mapping));
      const rerunTreeDir = path.join(dir, 'rerun');
      writeFile(rerunTreeDir, '.specs/demo/NOTES.md', '见 L-045 的处置。\n');
      writeFile(rerunTreeDir, '.specs/LESSONS.md', rerunTree);
      await applyLessonRenumber({ treeRoot: rerunTreeDir, mapping: firstPlan.mapping });
      const renumberedTree = fs.readFileSync(path.join(rerunTreeDir, '.specs', 'LESSONS.md'), 'utf8');
      assertTrue(renumberedTree.includes('### L-047 · [proc] 树新条目'), '首跑应把树里的条目改成新号');
      assertTrue(fs.readFileSync(path.join(rerunTreeDir, '.specs', 'demo', 'NOTES.md'), 'utf8').includes('L-047'), '首跑应把树里的引用改成新号');
      const rerunMainAfter = rerunMain + '### L-047 · [proc] 树新条目\n\n树新条目正文\n\n';
      const rerunPlan = planLessonRenumber({ mainLessons: rerunMainAfter, treeLessons: renumberedTree, baseLessons: rerunBase });
      assertTrue(rerunPlan.mapping.length === 0, '改号后重跑的计划本身算不出映射（新旧号已相同）');
      const reusedPlan = planLessonRenumber({ mainLessons: rerunMainAfter, treeLessons: renumberedTree, baseLessons: rerunBase, priorMapping: firstPlan.mapping });
      assertTrue(reusedPlan.reused === true, '重跑应复用 journal 里已完成的续编步骤（reused）');
      assertTrue(JSON.stringify(reusedPlan.mapping) === JSON.stringify(firstPlan.mapping), '重跑应仍报首跑的映射 L-045→L-047，实际：' + JSON.stringify(reusedPlan.mapping));
      assertTrue(reusedPlan.freshMapping.length === 0, '复用时不改树、也不重写 journal 的映射');
      const reusedChecklist = renderChecklistLines(buildChecklist({ changeId: 'demo', mainRoot: rerunTreeDir, renumber: reusedPlan })).join('\n');
      assertTrue(reusedChecklist.includes('L-045 -> L-047'), '重跑清单应仍给 L-045 -> L-047 映射');
      // 真实推进：树里的条目要从中号再挪一号（两次交接之间主仓又前进了）——链式合成保留整条链。
      const advanceBase = lessonBlock(43);
      const advanceMain = advanceBase + '### L-044 · [proc] 主仓补甲\n\n甲正文\n\n### L-045 · [proc] 主仓补乙\n\n乙正文\n\n### L-046 · [proc] 树新条目\n\n树新条目正文\n\n';
      const advanceTree = advanceBase + '### L-045 · [proc] 树新条目\n\n树新条目正文\n\n';
      const advancePlan = planLessonRenumber({
        mainLessons: advanceMain,
        treeLessons: advanceTree,
        baseLessons: advanceBase,
        priorMapping: [{ old: 'L-044', new: 'L-045', title: '· [proc] 树新条目' }],
      });
      assertTrue(JSON.stringify(advancePlan.mapping) === JSON.stringify([
        { old: 'L-044', new: 'L-046', title: '· [proc] 树新条目' },
        { old: 'L-045', new: 'L-046', title: '· [proc] 树新条目', handedBackBefore: true },
      ]), '真实推进应按链式合成（old→mid→new），不是替换：' + JSON.stringify(advancePlan.mapping));
      assertTrue(JSON.stringify(advancePlan.freshMapping) === JSON.stringify([
        { old: 'L-045', new: 'L-046', title: '· [proc] 树新条目', handedBackBefore: true },
      ]), '落盘只改本轮算出的中号→新号（旧号已不在树里）：' + JSON.stringify(advancePlan.freshMapping));
      // 同号换了主人：本轮树里的 L-044 是另一条条目，首轮那条链不能接到它头上（报告不给错的衔接）。
      const reusedLabelPlan = planLessonRenumber({
        mainLessons: advanceBase + '### L-044 · [proc] 主仓补甲\n\n甲正文\n\n### L-045 · [proc] 主仓补乙\n\n乙正文\n\n',
        treeLessons: advanceBase + '### L-044 · [proc] 别的新条目\n\n别的新条目正文\n\n',
        baseLessons: advanceBase,
        priorMapping: [{ old: 'L-044', new: 'L-045', title: '· [proc] 树新条目' }],
      });
      assertTrue(JSON.stringify(reusedLabelPlan.mapping) === JSON.stringify([
        { old: 'L-044', new: 'L-046', title: '· [proc] 别的新条目' },
      ]), '旧号换了主人时只认本轮那条（不能接出错链）：' + JSON.stringify(reusedLabelPlan.mapping));
      // ⑤ 写前护栏（AC-11「不丢更新」）：每个项目级文件写之前，先确认主仓这份仍是读到的版本——
      //    没变才写；变了就重读、重算、再写（有限次）；反复被改就停、不写坏、给恢复指引。
      //    L1 直接 import 模块，用 beforeWrite 接缝扮演「另一个写者」：形态确定，不与真实进程竞速，
      //    也不需要动生产代码。断言落在最终文件内容上，不只看返回码。
      const guardRoot = path.join(dir, 'guard');
      const guardBase = '# 记录\n\n- 一\n- 二\n';
      const guardTree = guardBase + '- 树新增\n';
      // 被改一次：重读重算后落盘，外部改动与收尾改动都在。
      const oneShot = path.join(guardRoot, 'one-shot', 'NOTES.md');
      writeFile(path.join(guardRoot, 'one-shot'), 'NOTES.md', guardBase + '- 主仓原有\n');
      const recomputed = await writeGuardedFile({
        file: oneShot,
        compute: (current) => mergeThreeWay({ base: guardBase, main: current, tree: guardTree, kind: 'lines' }),
        beforeWrite: ({ file, attempt }) => {
          if (attempt !== 1) return;
          fs.appendFileSync(file, '- 外部写者\n');
        },
      });
      assertTrue(recomputed.ok === true && recomputed.written === true, '写前被改一次应重算后写入：' + JSON.stringify(recomputed));
      assertTrue(recomputed.recomputed === 1, '「已变 → 重读重算」应发生一次，实际 ' + String(recomputed.recomputed));
      assertTrue(recomputed.attempts === 2, '应在第二次尝试写成功（第一次被挡下），实际第 ' + String(recomputed.attempts) + ' 次');
      const oneShotText = fs.readFileSync(oneShot, 'utf8');
      assertTrue(oneShotText.includes('- 主仓原有') && oneShotText.includes('- 外部写者') && oneShotText.includes('- 树新增'),
        '主仓原有 / 外部写者的改动 / 收尾的改动都要在文件里：\n' + oneShotText);
      // 同一个接缝在收尾真正走的入口上：applyMergePlan 把 hooks.beforeWrite 透传给写前护栏。
      const planRoot = path.join(guardRoot, 'plan');
      const planMain = path.join(planRoot, 'NOTES.md');
      const planTree = path.join(planRoot, 'tree-NOTES.md');
      const planBase = path.join(planRoot, 'seed-NOTES.md');
      writeFile(planRoot, 'NOTES.md', guardBase + '- 主仓原有\n');
      writeFile(planRoot, 'tree-NOTES.md', guardTree);
      writeFile(planRoot, 'seed-NOTES.md', guardBase);
      const planned = await applyMergePlan({
        plan: { mergePlan: [{ rel: '.specs/NOTES.md', kind: 'lines', action: 'merge', mainFile: planMain, treeFile: planTree, baseFile: planBase }] },
        hooks: {
          beforeWrite: ({ file, attempt }) => {
            if (attempt !== 1) return;
            fs.appendFileSync(file, '- 外部写者\n');
          },
        },
      });
      assertTrue(planned.ok === true && JSON.stringify(planned.written) === JSON.stringify(['.specs/NOTES.md']),
        '合并计划应经写前护栏写入：' + JSON.stringify(planned));
      const plannedText = fs.readFileSync(planMain, 'utf8');
      assertTrue(plannedText.includes('- 主仓原有') && plannedText.includes('- 外部写者') && plannedText.includes('- 树新增'),
        '经合并计划写入时也要保住外部写者的改动：\n' + plannedText);
      // 每次尝试前都被改：停下、点名文件、主仓文件不被写坏（负例：只保留外部写者的追加）。
      // 「有限次」的重试预算由写前护栏自己报（applyMergePlan 只负责把它映射成停因，不透传 attempts）。
      const churnMain = path.join(planRoot, 'CHURN.md');
      writeFile(planRoot, 'CHURN.md', guardBase);
      let churnTicks = 0;
      const churned = await writeGuardedFile({
        file: churnMain,
        compute: (current) => mergeThreeWay({ base: guardBase, main: current, tree: guardTree, kind: 'lines' }),
        beforeWrite: ({ file }) => {
          churnTicks += 1;
          fs.appendFileSync(file, '- 写入前又被改 ' + String(churnTicks) + '\n');
        },
      });
      assertTrue(churned.ok === false && churned.code === HANDBACK_CODES.MAIN_CHANGING,
        '反复被改应停在 main-file-churning：' + JSON.stringify(churned));
      assertTrue(String(churned.message).includes('CHURN.md'), '停下时应点名被反复改的文件：' + String(churned.message));
      assertTrue(churned.attempts === churnTicks && churnTicks >= 2,
        '有限次重试后必须停下（尝试 ' + String(churned.attempts) + ' 次 / 被改 ' + String(churnTicks) + ' 次）');
      const churnText = fs.readFileSync(churnMain, 'utf8');
      const churnExpected = guardBase + Array.from({ length: churnTicks }, (_, index) => '- 写入前又被改 ' + String(index + 1) + '\n').join('');
      assertTrue(churnText === churnExpected, '停下时不得写坏主仓文件（只应有外部写者的追加）：\n' + churnText);
      // 并发写占用（EPERM/EACCES/EBUSY）：写 / rename 被另一个写者挡住不是意外错误，按并发改写走同一
      // 有限次重试 / 重算路径；耗尽后返回 main-file-churning；非并发错误（EIO）原样抛出（不吞成停因）。
      const fsErrRoot = path.join(guardRoot, 'fs-errors');
      writeFile(fsErrRoot, 'NOTES.md', guardBase + '- 主仓原有\n');
      const fsErrFile = path.join(fsErrRoot, 'NOTES.md');
      let epermTries = 0;
      const epermOnce = await writeGuardedFile({
        file: fsErrFile,
        compute: (current) => mergeThreeWay({ base: guardBase, main: current, tree: guardTree, kind: 'lines' }),
        write: async (text) => {
          epermTries += 1;
          if (epermTries === 1) {
            const error = new Error("EPERM: operation not permitted, rename '" + fsErrFile + ".tmp' -> '" + fsErrFile + "'");
            error.code = 'EPERM';
            throw error;
          }
          fs.writeFileSync(fsErrFile, text, 'utf8');
        },
      });
      assertTrue(epermOnce.ok === true && epermOnce.written === true && epermOnce.attempts === 2,
        '写 / rename 撞并发占用（EPERM）一次应重试成功：' + JSON.stringify(epermOnce));
      const epermOnceText = fs.readFileSync(fsErrFile, 'utf8');
      assertTrue(epermOnceText.includes('- 主仓原有') && epermOnceText.includes('- 树新增'),
        'EPERM 重试成功后合并结果应落盘：\n' + epermOnceText);
      writeFile(fsErrRoot, 'CHURN-EPERM.md', guardBase);
      const epermChurnFile = path.join(fsErrRoot, 'CHURN-EPERM.md');
      let epermChurnTries = 0;
      const epermChurned = await writeGuardedFile({
        file: epermChurnFile,
        compute: (current) => mergeThreeWay({ base: guardBase, main: current, tree: guardTree, kind: 'lines' }),
        write: async () => {
          epermChurnTries += 1;
          const error = new Error("EBUSY: resource busy or locked, rename '" + epermChurnFile + ".tmp' -> '" + epermChurnFile + "'");
          error.code = 'EBUSY';
          throw error;
        },
      });
      assertTrue(epermChurned.ok === false && epermChurned.code === HANDBACK_CODES.MAIN_CHANGING,
        '反复并发占用（EBUSY）应归入 main-file-churning：' + JSON.stringify(epermChurned));
      assertTrue(epermChurned.attempts === epermChurnTries && epermChurnTries >= 2,
        '并发占用应走有限次重试（尝试 ' + String(epermChurned.attempts) + ' / 写入 ' + String(epermChurnTries) + '）');
      assertTrue(String(epermChurned.message).includes('CHURN-EPERM.md'), '归入并发停手应点名文件：' + String(epermChurned.message));
      assertTrue(fs.readFileSync(epermChurnFile, 'utf8') === guardBase, '并发占用停手不得写坏主仓文件');
      let eioError = null;
      try {
        await writeGuardedFile({
          file: epermChurnFile,
          compute: (current) => mergeThreeWay({ base: guardBase, main: current, tree: guardTree, kind: 'lines' }),
          write: async () => {
            const error = new Error('EIO: i/o error, write');
            error.code = 'EIO';
            throw error;
          },
        });
      } catch (error) {
        eioError = error;
      }
      assertTrue(eioError !== null && eioError.code === 'EIO', '非并发写错误（EIO）应原样抛出：' + String(eioError && eioError.message));
      // 运行级（真收尾入口）：停因点名文件、命令行报文打出恢复指引；停下时主仓项目级文件一个都没坏，
      // 树与备份也都还在。随后「另一个写者停下来」再重跑——恢复指引给的那一步真能收口，两边改动同时在。
      const hbMain = path.join(dir, 'hb', 'main');
      const hbTree = path.join(dir, 'hb', 'tree');
      const hbContext = path.join(hbMain, '.specs', 'CONTEXT.md');
      const hbContextBase = [
        '# CONTEXT', '', '## 域语言（术语表）', '', '| 术语 | 定义 |', '|---|---|', '| alpha | one |', '',
        '## 已锁决策', '', '- [2026-01-01] **基线决策**: 旧内容', '',
      ].join('\n');
      const hbLessonsBase = [
        '# LESSONS', '', '### L-001 · [proc] 第一条', '第一条正文', '',
        '### L-002 · [proc] 第二条', '第二条正文', '',
        '### L-003 · [proc] 第三条', '第三条正文', '',
      ].join('\n');
      const hbChangelogBase = [
        '# CHANGELOG', '', '| 日期 | 变更 | 摘要 | PR | L-NNN |', '|---|---|---|---|---|',
        '| 2026-01-01 | 基线 | 基线行 | — | — |', '',
      ].join('\n');
      writeFile(hbMain, '.gitignore', '.specs/\n.flow-comet/\n');
      writeFile(hbMain, '.specs/CONTEXT.md', hbContextBase);
      writeFile(hbMain, '.specs/LESSONS.md', hbLessonsBase + '### L-004 · [proc] 主仓条目\n主仓正文\n\n');
      writeFile(hbMain, '.specs/CHANGELOG.md', hbChangelogBase);
      writeFile(hbMain, '.flow-comet/change-seed-list.json', JSON.stringify({ 'only-in': [], 'in-and-back': [] }, null, 2) + '\n');
      assertTrue(git(['init', '-q'], hbMain).status === 0, '交接夹具应能初始化仓库');
      git(['symbolic-ref', 'HEAD', 'refs/heads/dev'], hbMain);
      git(['add', '.gitignore'], hbMain);
      assertTrue(git(['-c', 'user.email=fixture@example.com', '-c', 'user.name=fixture', 'commit', '-q', '-m', 'fixture'], hbMain).status === 0, '交接夹具应能提交');
      const hbAdded = git(['worktree', 'add', '-q', '-b', 'change/demo', hbTree, 'dev'], hbMain);
      assertTrue(hbAdded.status === 0, '交接夹具应能登记工作树：' + hbAdded.out);
      // 真实归档后的树形态：archive 出口会清空 activeChange（设计如此），树靠「已完成 + 恰好一份归档目录」
      // 认领自己。夹具照搬这一形态——否则交接只在夹具的便利形态上被测，真实路径根本没走。
      const archivedTreeState = { activeChange: null, status: 'completed' };
      writeFile(hbTree, '.flow-comet/flow-comet-state.json', JSON.stringify(archivedTreeState, null, 2) + '\n');
      writeFile(hbTree, '.specs/archive/2026-12-14-demo/SUMMARY.md', '# SUMMARY\n\n树内交接\n');
      writeFile(hbTree, '.specs/archive/2026-12-14-demo/.seed/.specs/CONTEXT.md', hbContextBase);
      writeFile(hbTree, '.specs/archive/2026-12-14-demo/.seed/.specs/LESSONS.md', hbLessonsBase);
      writeFile(hbTree, '.specs/archive/2026-12-14-demo/.seed/.specs/CHANGELOG.md', hbChangelogBase);
      writeFile(hbTree, '.specs/CONTEXT.md', hbContextBase + '| treeterm | 树术语 |\n');
      writeFile(hbTree, '.specs/LESSONS.md', hbLessonsBase + '### L-004 · [proc] 树条目\n树正文\n\n');
      writeFile(hbTree, '.specs/CHANGELOG.md', hbChangelogBase.replace('|---|---|---|---|---|\n',
        '|---|---|---|---|---|\n| 2026-12-14 | demo | 树行 | — | L-004 |\n'));
      // 反向约束：activeChange 仍是别的 change 时照旧停 tree-state-mismatch——放宽只针对「空 + 已完成 +
      // 恰好一份归档」这一种已归档形态，不是把变更核对整体删掉。
      writeFile(hbTree, '.flow-comet/flow-comet-state.json', JSON.stringify({ activeChange: 'other', status: 'completed' }, null, 2) + '\n');
      const mismatched = await runHandback({ root: hbMain, change: 'demo' });
      assertTrue(mismatched.status === 'stopped' && mismatched.code === HANDBACK_CODES.TREE_STATE_MISMATCH,
        '树里登记的是别的 change 时应停 tree-state-mismatch：' + JSON.stringify({ code: mismatched.code, message: mismatched.message }));
      writeFile(hbTree, '.flow-comet/flow-comet-state.json', JSON.stringify(archivedTreeState, null, 2) + '\n');
      // 反向约束②：activeChange 为空但归档目录不在场时不算「已归档」——必须停在 archive-missing，
      // 而不是让计划拿着空归档往下走（那一步会在拼路径时抛异常，给不出停因与恢复指引）。
      const treeArchiveDir = path.join(hbTree, '.specs', 'archive', '2026-12-14-demo');
      fs.renameSync(treeArchiveDir, path.join(hbTree, '.specs', 'held-archive'));
      const noArchive = await runHandback({ root: hbMain, change: 'demo' });
      assertTrue(noArchive.status === 'stopped' && noArchive.code === HANDBACK_CODES.ARCHIVE_MISSING,
        '归档目录不在场时应停 archive-missing：' + JSON.stringify({ code: noArchive.code, message: noArchive.message }));
      fs.renameSync(path.join(hbTree, '.specs', 'held-archive'), treeArchiveDir);
      // 反向约束③：activeChange 为空但 status 仍是 running → change-not-finished（空 activeChange 不等于已归档）。
      writeFile(hbTree, '.flow-comet/flow-comet-state.json', JSON.stringify({ activeChange: null, status: 'running' }, null, 2) + '\n');
      const notFinished = await runHandback({ root: hbMain, change: 'demo' });
      assertTrue(notFinished.status === 'stopped' && notFinished.code === HANDBACK_CODES.CHANGE_NOT_FINISHED,
        '空 activeChange + running 应停 change-not-finished：' + JSON.stringify({ code: notFinished.code, message: notFinished.message }));
      writeFile(hbTree, '.flow-comet/flow-comet-state.json', JSON.stringify({ activeChange: '', status: 'running' }, null, 2) + '\n');
      const emptyStringNotFinished = await runHandback({ root: hbMain, change: 'demo' });
      assertTrue(emptyStringNotFinished.status === 'stopped' && emptyStringNotFinished.code === HANDBACK_CODES.CHANGE_NOT_FINISHED,
        '空字符串 activeChange + running 应停 change-not-finished：' + JSON.stringify({ code: emptyStringNotFinished.code }));
      writeFile(hbTree, '.flow-comet/flow-comet-state.json', JSON.stringify(archivedTreeState, null, 2) + '\n');
      // 反向约束④：同 change 的归档目录匹配多于一份 → archive-ambiguous（不猜用哪一份）。
      const duplicateArchiveDir = path.join(hbTree, '.specs', 'archive', '2026-12-15-demo');
      fs.mkdirSync(duplicateArchiveDir, { recursive: true });
      const ambiguousArchive = await runHandback({ root: hbMain, change: 'demo' });
      assertTrue(ambiguousArchive.status === 'stopped' && ambiguousArchive.code === HANDBACK_CODES.ARCHIVE_AMBIGUOUS,
        '多份同名归档应停 archive-ambiguous：' + JSON.stringify({ code: ambiguousArchive.code, message: ambiguousArchive.message }));
      fs.rmSync(duplicateArchiveDir, { recursive: true, force: true });
      // 写者 A（外部）：只改主仓 CONTEXT，每次写尝试前改一次；limit 用来模拟「A 停下来」。
      // 计数跨两趟单调递增——同一行文本在合并里按 key 去重，重复行会被当成同一条。
      let writerTick = 0;
      const contextWriter = (limit) => {
        let ticks = 0;
        const hooks = {
          beforeWrite: ({ file }) => {
            if (path.resolve(file) !== hbContext) return;
            if (limit !== null && ticks >= limit) return;
            ticks += 1;
            writerTick += 1;
            fs.appendFileSync(file, '- 外部写者 ' + String(writerTick) + '\n');
          },
        };
        return { hooks, count: () => ticks };
      };
      const firstWriter = contextWriter(null);
      const runChurned = await runHandback({ root: hbMain, change: 'demo', hooks: firstWriter.hooks });
      assertTrue(runChurned.status === 'stopped' && runChurned.code === HANDBACK_CODES.MAIN_CHANGING,
        '反复被改时整趟收尾应停：' + JSON.stringify({ code: runChurned.code, message: runChurned.message }));
      assertTrue(String(runChurned.message).includes('.specs/CONTEXT.md'), '停因应点名被反复改的文件：' + String(runChurned.message));
      assertTrue(Array.isArray(runChurned.recovery) && runChurned.recovery.some((line) => String(line).includes('重跑')),
        '应给恢复指引（重跑）：' + JSON.stringify(runChurned.recovery));
      const printedStop = formatStopLines(runChurned).join('\n');
      assertTrue(printedStop.includes('STOP: ' + HANDBACK_CODES.MAIN_CHANGING), '命令行报文应给停因码：\n' + printedStop);
      assertTrue(printedStop.split('\n').some((line) => line.startsWith('RECOVERY:')), '命令行报文应打出恢复指引：\n' + printedStop);
      assertTrue(runChurned.lastCompleted === 'archive-copy', '停手应报告最后完成步，实际 ' + String(runChurned.lastCompleted));
      const stoppedContext = fs.readFileSync(hbContext, 'utf8');
      assertTrue(stoppedContext.startsWith(hbContextBase) && stoppedContext.split('- 外部写者 ').length - 1 === firstWriter.count(),
        '停下时主仓 CONTEXT 只应有外部写者的追加（未被写坏）：\n' + stoppedContext);
      assertTrue(!stoppedContext.includes('treeterm'), '停下时不得把树里的内容写进主仓 CONTEXT');
      assertTrue(fs.existsSync(hbTree), '停下时不删树');
      // 重跑复用已完成备份前必须核对校验清单摘要：重排成仍可严格复算通过、但内容摘要不同的清单
      // 与 journal 记录的摘要不一致时不得复用，也不得继续合并写主仓。
      const hbBackupRoot = path.join(hbMain, '.specs', 'backups');
      const hbBackupDirs = fs.readdirSync(hbBackupRoot);
      assertTrue(hbBackupDirs.length === 1, '停手时应恰好留一份备份：' + hbBackupDirs.join(', '));
      const hbBackupDir = path.join(hbBackupRoot, hbBackupDirs[0]);
      const hbChecksumsFile = path.join(hbBackupDir, 'CHECKSUMS.txt');
      const hbChecksumsOriginal = fs.readFileSync(hbChecksumsFile, 'utf8');
      const hbManifestRows = hbChecksumsOriginal.split(/\r?\n/).filter((line) => line.trim() !== '');
      assertTrue(hbManifestRows.length > 1, '夹具备份清单应有多行（重排才能改变摘要）');
      fs.writeFileSync(hbChecksumsFile, hbManifestRows.slice().reverse().join('\n') + '\n');
      assertTrue(verifyBackup(hbBackupDir).ok === true, '重排校验清单本身仍可严格复算通过（夹具前提）');
      const tamperedReuse = await runHandback({ root: hbMain, change: 'demo' });
      assertTrue(tamperedReuse.status === 'stopped' && tamperedReuse.code === HANDBACK_CODES.CHECKSUM_MISMATCH,
        '备份清单摘要与 journal 不一致时不得复用或继续合并：' + JSON.stringify({ code: tamperedReuse.code, message: tamperedReuse.message }));
      assertTrue(fs.readFileSync(hbContext, 'utf8') === stoppedContext, '摘要不符停手时不得改写主仓 CONTEXT');
      assertTrue(fs.readdirSync(hbBackupRoot).length === 1, '摘要不符停手时不得另写或删除备份');
      fs.writeFileSync(hbChecksumsFile, hbChecksumsOriginal);
      const secondWriter = contextWriter(1);
      const runRecovered = await runHandback({ root: hbMain, change: 'demo', hooks: secondWriter.hooks });
      assertTrue(runRecovered.status === 'completed' && runRecovered.exitCode === 0,
        '另一个写者停下来后重跑应完成收尾：' + JSON.stringify({ status: runRecovered.status, code: runRecovered.code, message: runRecovered.message }));
      const recoveredContext = fs.readFileSync(hbContext, 'utf8');
      assertTrue(recoveredContext.includes('| treeterm | 树术语 |'), '重跑应写入树侧改动：\n' + recoveredContext);
      assertTrue(recoveredContext.split('- 外部写者 ').length - 1 === firstWriter.count() + secondWriter.count(),
        '重跑应保住外部写者的全部改动（首跑 ' + String(firstWriter.count()) + ' 次 + 重跑前 ' + String(secondWriter.count()) + ' 次）：\n' + recoveredContext);
      // ⑥ 种子快照只收主仓「被忽略」的面：项目跟踪 .specs 时，归档里的种子没有共享面文件（CONTEXT /
      //    LESSONS / CHANGELOG 被跟踪，不进种子）。这类项目首跑交接不能因此停手——三方基点退到 git 的
      //    分叉提交（主仓 HEAD 与树 HEAD 的 merge-base），并按检出形态取字节（仓库里是 LF blob，检出是
      //    CRLF；git show 给的是前者，与两侧不是同一种形态）。
      const gbEol = '\r\n';
      const gbText = (items) => items.join(gbEol) + gbEol;
      const gbMain = path.join(dir, 'gitbase', 'main');
      const gbTree = path.join(dir, 'gitbase', 'tree');
      const gbContextBase = gbText(['# CONTEXT', '', '| 术语 | 定义 |', '|---|---|', '| alpha | one |']);
      const gbLessonsBase = gbText(['# LESSONS', '', '### L-001 · [proc] 第一条', '第一条正文', '', '### L-002 · [proc] 第二条', '第二条正文', '']);
      const gbChangelogBase = gbText(['# CHANGELOG', '', '| 日期 | 变更 | 摘要 | PR | L-NNN |', '|---|---|---|---|---|', '| 2026-01-01 | 基线 | 基线行 | — | — |']);
      writeFile(gbMain, '.gitignore', gbText(['.flow-comet/']));
      writeFile(gbMain, '.specs/CONTEXT.md', gbContextBase);
      writeFile(gbMain, '.specs/LESSONS.md', gbLessonsBase);
      writeFile(gbMain, '.specs/CHANGELOG.md', gbChangelogBase);
      writeFile(gbMain, '.flow-comet/change-seed-list.json', JSON.stringify({ 'only-in': [], 'in-and-back': [] }, null, 2) + '\n');
      assertTrue(git(['init', '-q'], gbMain).status === 0, 'git 基点夹具应能初始化仓库');
      // 基点形态：仓库开着自动换行 → blob 存 LF、检出是 CRLF。base 取错形态时与两侧不是同一种形态。
      git(['config', 'core.autocrlf', 'true'], gbMain);
      git(['symbolic-ref', 'HEAD', 'refs/heads/dev'], gbMain);
      git(['add', '-A'], gbMain);
      const gbCommit = (root, message) => git(['-c', 'user.email=fixture@example.com', '-c', 'user.name=fixture', 'commit', '-q', '-m', message], root);
      assertTrue(gbCommit(gbMain, 'base').status === 0, 'git 基点夹具应能提交');
      const gbBaseCommit = git(['rev-parse', 'HEAD'], gbMain).out.trim();
      const gbCheckoutBytes = fs.readFileSync(path.join(gbMain, '.specs', 'CONTEXT.md'));
      const gbAdded = git(['worktree', 'add', '-q', '-b', 'change/demo', gbTree, 'dev'], gbMain);
      assertTrue(gbAdded.status === 0, 'git 基点夹具应能登记工作树：' + gbAdded.out);
      // 树分叉之后主仓又前进了一步（另一个会话写的）：三方基点是分叉提交，不是主仓 HEAD。
      writeFile(gbMain, '.specs/CONTEXT.md', gbContextBase + '| mainterm | 主仓后来加的术语 |' + gbEol);
      writeFile(gbMain, '.specs/LESSONS.md', gbLessonsBase + '### L-003 · [proc] 主仓后来加的条目' + gbEol + '主仓正文' + gbEol + gbEol);
      writeFile(gbMain, '.specs/CHANGELOG.md', gbChangelogBase + '| 2026-12-13 | ahead | 主仓行 | — | — |' + gbEol);
      git(['add', '-A'], gbMain);
      assertTrue(gbCommit(gbMain, 'main-ahead').status === 0, 'git 基点夹具应能在主仓前进');
      // 树的在途形态：已归档（activeChange 清空）+ 种子只含「只带进」条目（共享面不在种子）。
      writeFile(gbTree, '.flow-comet/flow-comet-state.json', JSON.stringify({ activeChange: null, status: 'completed' }, null, 2) + '\n');
      writeFile(gbTree, '.specs/archive/2026-12-14-demo/SUMMARY.md', '# SUMMARY\n\n树内交接\n');
      writeFile(gbTree, '.specs/archive/2026-12-14-demo/.seed/docs/local-note.md', '只带进的种子条目\n');
      writeFile(gbTree, '.specs/CONTEXT.md', gbContextBase + '| treeterm | 树术语 |' + gbEol);
      writeFile(gbTree, '.specs/LESSONS.md', gbLessonsBase + '### L-003 · [proc] 树条目' + gbEol + '树正文' + gbEol + gbEol);
      writeFile(gbTree, '.specs/CHANGELOG.md', gbChangelogBase + '| 2026-12-14 | demo | 树行 | — | — |' + gbEol);
      const gbRun = await runHandback({ root: gbMain, change: 'demo' });
      assertTrue(gbRun.status === 'completed' && gbRun.exitCode === 0,
        '跟踪 .specs 的项目种子缺共享面时，交接应改用 git 分叉提交的 base 完成：' + JSON.stringify({ code: gbRun.code, message: gbRun.message }));
      assertTrue(gbRun.gitBase !== null && gbRun.gitBase.commit === gbBaseCommit && gbRun.gitBase.files.length === 3,
        '交接应记下 git 基点与用到它的面：' + JSON.stringify(gbRun.gitBase));
      const gbContextMerged = fs.readFileSync(path.join(gbMain, '.specs', 'CONTEXT.md'), 'utf8');
      assertTrue(gbContextMerged.includes('| mainterm | 主仓后来加的术语 |') && gbContextMerged.includes('| treeterm | 树术语 |'),
        '主仓前进的那一行与树侧术语都要在：\n' + gbContextMerged);
      assertTrue((gbContextMerged.match(/\r\n/g) ?? []).length === (gbContextMerged.match(/\n/g) ?? []).length,
        '合并结果应保持主仓的 CRLF 行尾（不得混入裸 LF）：\n' + gbContextMerged);
      const gbLessonsMerged = fs.readFileSync(path.join(gbMain, '.specs', 'LESSONS.md'), 'utf8');
      assertTrue(gbLessonsMerged.includes('### L-003 · [proc] 主仓后来加的条目') && gbLessonsMerged.includes('### L-004 · [proc] 树条目'),
        '主仓条目保留、树条目按主仓最大号续编：\n' + gbLessonsMerged);
      const gbChangelogMerged = fs.readFileSync(path.join(gbMain, '.specs', 'CHANGELOG.md'), 'utf8');
      assertTrue(gbChangelogMerged.includes('| 主仓行 |') && gbChangelogMerged.includes('| 树行 |'), '两侧的变更行都要在：\n' + gbChangelogMerged);
      // 形态判据（抽掉目标行为必红）：分叉提交里的 blob 是 LF、检出是 CRLF——两者确实不同，才测得出取错。
      const gbBlob = git(['show', gbBaseCommit + ':.specs/CONTEXT.md'], gbMain).out;
      assertTrue(gbBlob.includes('\r') === false && gbCheckoutBytes.includes('\r') === true, '夹具应让仓库形态（LF）与检出形态（CRLF）不同');
      const gbBaseBytes = readGitMergeBaseBytes({ repoRoot: gbMain, commit: gbBaseCommit, rel: '.specs/CONTEXT.md' });
      assertTrue(Buffer.isBuffer(gbBaseBytes) && gbBaseBytes.equals(gbCheckoutBytes),
        'git 基点应取检出形态的字节（cat-file --filters），与分叉提交的检出逐字节一致');
      const gbPresent = inspectGitMergeBaseEntry({ repoRoot: gbMain, commit: gbBaseCommit, rel: '.specs/CONTEXT.md' });
      assertTrue(gbPresent.status === 'present' && gbPresent.bytes.equals(gbCheckoutBytes), 'lookup 应显式返回 present 与字节');
      const gbAbsentEntry = inspectGitMergeBaseEntry({ repoRoot: gbMain, commit: gbBaseCommit, rel: 'docs/not-in-base.md' });
      assertTrue(gbAbsentEntry.status === 'absent', '分叉提交里没有该文件时应显式返回 absent');
      const gbErrorEntry = inspectGitMergeBaseEntry({ repoRoot: gbMain, commit: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef', rel: '.specs/CONTEXT.md' });
      assertTrue(gbErrorEntry.status === 'error', 'git 查询失败应显式返回 error，不能当成 absent');
      // ⑦ 反向：种子缺面 + 树不是 git 仓库（回退也不可用）时，照旧停 merge-base-missing（同一个码）。
      const gbPlainMain = path.join(dir, 'gitbase-absent', 'main');
      const gbPlainTree = path.join(dir, 'gitbase-absent', 'tree');
      writeFile(gbPlainMain, '.specs/CONTEXT.md', gbContextBase);
      writeFile(gbPlainMain, '.specs/LESSONS.md', gbLessonsBase);
      writeFile(gbPlainMain, '.specs/CHANGELOG.md', gbChangelogBase);
      writeFile(gbPlainMain, '.flow-comet/change-seed-list.json', JSON.stringify({ 'only-in': [], 'in-and-back': [] }, null, 2) + '\n');
      assertTrue(git(['init', '-q'], gbPlainMain).status === 0, '反向夹具应能初始化主仓仓库');
      git(['symbolic-ref', 'HEAD', 'refs/heads/dev'], gbPlainMain);
      git(['add', '-A'], gbPlainMain);
      assertTrue(gbCommit(gbPlainMain, 'base').status === 0, '反向夹具应能提交');
      writeFile(gbPlainTree, '.flow-comet/flow-comet-state.json', JSON.stringify({ activeChange: null, status: 'completed' }, null, 2) + '\n');
      writeFile(gbPlainTree, '.specs/archive/2026-12-14-demo/SUMMARY.md', '# SUMMARY\n\n树内交接\n');
      writeFile(gbPlainTree, '.specs/archive/2026-12-14-demo/.seed/docs/local-note.md', '只带进的种子条目\n');
      writeFile(gbPlainTree, '.specs/CONTEXT.md', gbContextBase + '| treeterm | 树术语 |' + gbEol);
      writeFile(gbPlainTree, '.specs/LESSONS.md', gbLessonsBase);
      writeFile(gbPlainTree, '.specs/CHANGELOG.md', gbChangelogBase);
      const gbNoRepo = await runHandback({ root: gbPlainMain, change: 'demo', tree: gbPlainTree });
      assertTrue(gbNoRepo.status === 'stopped' && gbNoRepo.code === HANDBACK_CODES.MERGE_BASE_MISSING,
        '种子缺面且树不是仓库时应照旧停 merge-base-missing：' + JSON.stringify({ code: gbNoRepo.code, message: gbNoRepo.message }));
      assertTrue(String(gbNoRepo.message).includes('git 的三方基点'), '停因应指出 git 回退也不可用：' + String(gbNoRepo.message));
      // 单侧缺席也必须区分「基点里确实没有（genuinely new）」与「基点查不到/读取失败」：
      // 后者不能当作不存在去创建文件（树不是 git 仓库 → 无 merge-base 提交 → 停手，不写主仓）。
      const gbLookupMain = path.join(dir, 'gitbase-lookup', 'main');
      const gbLookupTree = path.join(dir, 'gitbase-lookup', 'tree');
      writeFile(gbLookupMain, 'README.md', '# lookup error fixture\n');
      writeFile(gbLookupMain, '.flow-comet/change-seed-list.json', JSON.stringify({ 'only-in': [], 'in-and-back': [] }, null, 2) + '\n');
      assertTrue(git(['init', '-q'], gbLookupMain).status === 0, '缺失基点查找夹具应能初始化主仓');
      git(['symbolic-ref', 'HEAD', 'refs/heads/dev'], gbLookupMain);
      git(['add', '-A'], gbLookupMain);
      assertTrue(gbCommit(gbLookupMain, 'base').status === 0, '缺失基点查找夹具应能提交主仓');
      writeFile(gbLookupTree, '.flow-comet/flow-comet-state.json', JSON.stringify({ activeChange: null, status: 'completed' }, null, 2) + '\n');
      writeFile(gbLookupTree, '.specs/archive/2026-12-14-lost/SUMMARY.md', '# SUMMARY\n\n树内交接\n');
      fs.mkdirSync(path.join(gbLookupTree, '.specs', 'archive', '2026-12-14-lost', '.seed'), { recursive: true });
      writeFile(gbLookupTree, 'docs/new.md', '树侧新建的文档\n');
      const gbLookup = await runHandback({ root: gbLookupMain, change: 'lost', tree: gbLookupTree });
      assertTrue(gbLookup.status === 'stopped' && gbLookup.code === HANDBACK_CODES.MERGE_BASE_MISSING,
        '单侧缺席且拿不到分叉提交时应停 merge-base-missing，而不是当作新建：' + JSON.stringify({ code: gbLookup.code, message: gbLookup.message }));
      assertTrue(!fs.existsSync(path.join(gbLookupMain, 'docs', 'new.md')), '查找失败时不得把树侧文件创建回主仓');
      assertTrue(!fs.existsSync(path.join(gbLookupMain, '.specs', 'backups')), '查找失败应停在计划阶段，尚未开始备份');
      // ⑧ 反向：两侧都有这一面、但分叉提交里没有（分叉之后才建的）时取不到 base——照旧停回同一个码，
      //    并只点名取不到的那一面（能取到的面不误报；停在计划阶段，一个文件都还没写）。
      const gbLateMain = path.join(dir, 'gitbase-late', 'main');
      const gbLateTree = path.join(dir, 'gitbase-late', 'tree');
      writeFile(gbLateMain, '.specs/LESSONS.md', gbLessonsBase);
      writeFile(gbLateMain, '.specs/CHANGELOG.md', gbChangelogBase);
      writeFile(gbLateMain, '.flow-comet/change-seed-list.json', JSON.stringify({ 'only-in': [], 'in-and-back': [] }, null, 2) + '\n');
      assertTrue(git(['init', '-q'], gbLateMain).status === 0, '分叉后新建面的夹具应能初始化仓库');
      git(['symbolic-ref', 'HEAD', 'refs/heads/dev'], gbLateMain);
      git(['add', '-A'], gbLateMain);
      assertTrue(gbCommit(gbLateMain, 'base').status === 0, '分叉后新建面的夹具应能提交');
      assertTrue(git(['worktree', 'add', '-q', '-b', 'change/late', gbLateTree, 'dev'], gbLateMain).status === 0, '分叉后新建面的夹具应能登记工作树');
      // 分叉之后两侧都新建了 CONTEXT（主仓提交一份、树里一份）——分叉提交里没有它。
      writeFile(gbLateMain, '.specs/CONTEXT.md', gbContextBase);
      git(['add', '-A'], gbLateMain);
      assertTrue(gbCommit(gbLateMain, 'context-after-fork').status === 0, '分叉后新建面的夹具应能提交主仓那一份');
      writeFile(gbLateTree, '.flow-comet/flow-comet-state.json', JSON.stringify({ activeChange: null, status: 'completed' }, null, 2) + '\n');
      writeFile(gbLateTree, '.specs/archive/2026-12-14-late/SUMMARY.md', '# SUMMARY\n\n树内交接\n');
      writeFile(gbLateTree, '.specs/archive/2026-12-14-late/.seed/docs/local-note.md', '只带进的种子条目\n');
      writeFile(gbLateTree, '.specs/CONTEXT.md', gbContextBase + '| treeterm | 树术语 |' + gbEol);
      const gbLate = await runHandback({ root: gbLateMain, change: 'late' });
      assertTrue(gbLate.status === 'stopped' && gbLate.code === HANDBACK_CODES.MERGE_BASE_MISSING,
        '分叉提交里没有这一面时应照旧停 merge-base-missing：' + JSON.stringify({ code: gbLate.code, message: gbLate.message }));
      assertTrue(String(gbLate.message).includes('.specs/CONTEXT.md') && !String(gbLate.message).includes('.specs/LESSONS.md'),
        '停因只点名取不到 base 的那一面（能取到的面不误报）：' + String(gbLate.message));
      assertTrue(!fs.existsSync(path.join(gbLateMain, '.specs', 'backups')), '停在计划阶段时还不该开始备份');
      // ⑨ 非空编号映射的真实交接路径：树里提名的 LESSONS 新条目与主仓当前编号撞车（主仓在树分叉后
      //    又加了同号的另一批条目）。首跑要产出非空 old→new 映射、改写树归档产物里的引用、清单给
      //    MAPPING 行、journal 存下映射；改号落盘后重跑必须复用同一份映射（reused），不覆盖 journal。
      const rnRoot = path.join(dir, 'renumber-flow', 'main');
      const rnTree = path.join(dir, 'renumber-flow', 'tree');
      const rnChange = 'demo';
      const rnArchive = '2026-12-14-demo';
      const rnContextBase = [
        '# CONTEXT', '', '## 域语言（术语表）', '', '| 术语 | 定义 |', '|---|---|', '| alpha | one |', '',
        '## 已锁决策', '', '- [2026-01-01] **基线决策**: 旧内容', '',
      ].join('\n');
      const rnLessonsBase = [
        '# LESSONS', '', '### L-001 · [proc] 第一条', '第一条正文', '',
        '### L-002 · [proc] 第二条', '第二条正文', '',
        '### L-003 · [proc] 第三条', '第三条正文', '',
      ].join('\n');
      const rnChangelogBase = [
        '# CHANGELOG', '', '| 日期 | 变更 | 摘要 | PR | L-NNN |', '|---|---|---|---|---|',
        '| 2026-01-01 | 基线 | 基线行 | — | — |', '',
      ].join('\n');
      writeFile(rnRoot, '.gitignore', '.specs/\n.flow-comet/\n');
      writeFile(rnRoot, '.specs/CONTEXT.md', rnContextBase);
      writeFile(rnRoot, '.specs/LESSONS.md', rnLessonsBase
        + '### L-004 · [proc] 主仓条目甲\n主仓甲正文\n\n### L-005 · [proc] 主仓条目乙\n主仓乙正文\n\n');
      writeFile(rnRoot, '.specs/CHANGELOG.md', rnChangelogBase);
      writeFile(rnRoot, '.flow-comet/change-seed-list.json', JSON.stringify({ 'only-in': [], 'in-and-back': [] }, null, 2) + '\n');
      assertTrue(git(['init', '-q'], rnRoot).status === 0, '编号映射夹具应能初始化仓库');
      git(['symbolic-ref', 'HEAD', 'refs/heads/dev'], rnRoot);
      git(['add', '.gitignore'], rnRoot);
      assertTrue(git(['-c', 'user.email=fixture@example.com', '-c', 'user.name=fixture', 'commit', '-q', '-m', 'fixture'], rnRoot).status === 0, '编号映射夹具应能提交');
      assertTrue(git(['worktree', 'add', '-q', '-b', 'change/' + rnChange, rnTree, 'dev'], rnRoot).status === 0, '编号映射夹具应能登记工作树');
      writeFile(rnTree, '.flow-comet/flow-comet-state.json', JSON.stringify({
        activeChange: null,
        status: 'completed',
        currentNode: null,
        completedNodes: ['open', 'design', 'plan', 'execute', 'subagent-execute', 'review', 'verify', 'archive'],
        enteredNodes: ['open', 'design', 'plan', 'execute', 'subagent-execute', 'review', 'verify', 'archive'],
        evidence: { archive: { summary: '归档完成', lessonsNomination: { scanned: 2, nominated: ['L-004', 'L-005'], reasonIfNone: '' } } },
      }, null, 2) + '\n');
      writeFile(rnTree, '.specs/archive/' + rnArchive + '/SUMMARY.md', '# SUMMARY\n\n归档回顾：树里新增 L-004 与 L-005 两条教训。\n');
      writeFile(rnTree, '.specs/archive/' + rnArchive + '/KNOWN-ISSUES.md', '# KNOWN-ISSUES\n\n遗留项引用 L-004。\n');
      writeFile(rnTree, '.specs/archive/' + rnArchive + '/.seed/.specs/CONTEXT.md', rnContextBase);
      writeFile(rnTree, '.specs/archive/' + rnArchive + '/.seed/.specs/LESSONS.md', rnLessonsBase);
      writeFile(rnTree, '.specs/archive/' + rnArchive + '/.seed/.specs/CHANGELOG.md', rnChangelogBase);
      writeFile(rnTree, '.specs/archive/' + rnArchive + '/.seed/docs/seed-note.md', '种子里的引用 L-004\n');
      writeFile(rnTree, '.specs/CONTEXT.md', rnContextBase + '| treeterm | 树术语 |\n');
      writeFile(rnTree, '.specs/LESSONS.md', rnLessonsBase
        + '### L-004 · [proc] 树条目甲\n树甲正文\n\n### L-005 · [proc] 树条目乙\n树乙正文\n\n');
      writeFile(rnTree, '.specs/CHANGELOG.md', rnChangelogBase.replace('|---|---|---|---|---|\n',
        '|---|---|---|---|---|\n| 2026-12-14 | ' + rnChange + ' | 树行 | — | L-004、L-005 |\n'));
      // 夹具前置判据：树里提名的新条目与主仓当前编号确实撞车（同号不同条目）。
      assertTrue(fs.readFileSync(path.join(rnRoot, '.specs', 'LESSONS.md'), 'utf8').includes('### L-004 · [proc] 主仓条目甲')
        && fs.readFileSync(path.join(rnTree, '.specs', 'LESSONS.md'), 'utf8').includes('### L-004 · [proc] 树条目甲'),
        '夹具应让树里提名的条目与主仓当前编号撞车');
      const rnFirst = await runHandback({ root: rnRoot, change: rnChange });
      assertTrue(rnFirst.status === 'completed' && rnFirst.exitCode === 0,
        '非空编号映射的真实交接应完成：' + JSON.stringify({ status: rnFirst.status, code: rnFirst.code, message: rnFirst.message }));
      const rnExpectedMapping = [
        { old: 'L-004', new: 'L-006', title: '· [proc] 树条目甲' },
        { old: 'L-005', new: 'L-007', title: '· [proc] 树条目乙' },
      ];
      assertTrue(rnFirst.renumber !== null && Array.isArray(rnFirst.renumber.mapping) && rnFirst.renumber.mapping.length === 2,
        '首跑应产出非空编号映射：' + JSON.stringify(rnFirst.renumber && rnFirst.renumber.mapping));
      assertTrue(JSON.stringify(rnFirst.renumber.mapping) === JSON.stringify(rnExpectedMapping),
        '映射应为旧号→新号（按主仓当前最大号续编）：' + JSON.stringify(rnFirst.renumber.mapping));
      // 树里归档产物与记录面的引用都要改成新号；种子快照与归档遗留清单是冻结面，保持旧号。
      const rnTreeSummary = fs.readFileSync(path.join(rnTree, '.specs', 'archive', rnArchive, 'SUMMARY.md'), 'utf8');
      assertTrue(rnTreeSummary.includes('L-006') && rnTreeSummary.includes('L-007') && !/(?<![A-Za-z0-9])L-00[45](?!\d)/.test(rnTreeSummary),
        '树归档产物里的旧号引用应改写为新号：\n' + rnTreeSummary);
      const rnMainSummary = fs.readFileSync(path.join(rnRoot, '.specs', 'archive', rnArchive, 'SUMMARY.md'), 'utf8');
      assertTrue(rnMainSummary.includes('L-006') && rnMainSummary.includes('L-007'), '复制回主仓的归档应带新号：\n' + rnMainSummary);
      const rnTreeLessons = fs.readFileSync(path.join(rnTree, '.specs', 'LESSONS.md'), 'utf8');
      assertTrue(rnTreeLessons.includes('### L-006 · [proc] 树条目甲') && rnTreeLessons.includes('### L-007 · [proc] 树条目乙'),
        '树 LESSONS 条目编号应续编到新号：\n' + rnTreeLessons);
      const rnTreeChangelog = fs.readFileSync(path.join(rnTree, '.specs', 'CHANGELOG.md'), 'utf8');
      assertTrue(rnTreeChangelog.includes('L-006') && rnTreeChangelog.includes('L-007'), '树变更日志引用应同步新号：\n' + rnTreeChangelog);
      assertTrue(fs.readFileSync(path.join(rnTree, '.specs', 'archive', rnArchive, 'KNOWN-ISSUES.md'), 'utf8').includes('L-004'),
        '归档遗留清单不应被改号');
      assertTrue(fs.readFileSync(path.join(rnTree, '.specs', 'archive', rnArchive, '.seed/docs/seed-note.md'), 'utf8').includes('L-004'),
        '种子快照不应被改号');
      const rnMainLessons = fs.readFileSync(path.join(rnRoot, '.specs', 'LESSONS.md'), 'utf8');
      assertTrue(rnMainLessons.includes('### L-004 · [proc] 主仓条目甲') && rnMainLessons.includes('### L-005 · [proc] 主仓条目乙')
        && rnMainLessons.includes('### L-006 · [proc] 树条目甲') && rnMainLessons.includes('### L-007 · [proc] 树条目乙'),
        '主仓既有条目保留、树条目按新号并入：\n' + rnMainLessons);
      const rnMappingLine = renderChecklistLines(rnFirst.checklist).find((line) => line.trim().startsWith('MAPPING:')) ?? '';
      assertTrue(rnMappingLine.includes('L-004 -> L-006') && rnMappingLine.includes('L-005 -> L-007'),
        '清单 MAPPING 行应打印 old->new 映射：' + rnMappingLine);
      const rnJournalRead = await readJournal({ treeRoot: rnTree, mainRoot: rnRoot, change: rnChange });
      assertTrue(rnJournalRead.problems.length === 0 && rnJournalRead.journal !== null, '交接应写出可读 journal');
      const rnRenumberStep = rnJournalRead.journal.steps.find((step) => step.id === 'renumber');
      assertTrue(rnRenumberStep !== undefined && rnRenumberStep.status === 'completed'
        && JSON.stringify(rnRenumberStep.detail.mapping) === JSON.stringify(rnFirst.renumber.mapping),
        'journal 的续编步骤应存下完整映射：' + JSON.stringify(rnRenumberStep));
      const rnRenumberBefore = JSON.stringify(rnRenumberStep);
      const rnRerun = await runHandback({ root: rnRoot, change: rnChange });
      assertTrue(rnRerun.status === 'completed' && rnRerun.exitCode === 0,
        '改号后重跑应完成：' + JSON.stringify({ status: rnRerun.status, code: rnRerun.code, message: rnRerun.message }));
      assertTrue(rnRerun.renumber !== null && rnRerun.renumber.reused === true,
        '改号后重跑应复用 journal 映射（reused）：' + JSON.stringify(rnRerun.renumber));
      assertTrue(JSON.stringify(rnRerun.renumber.mapping) === JSON.stringify(rnFirst.renumber.mapping),
        '重跑应保留首跑映射：' + JSON.stringify(rnRerun.renumber.mapping));
      assertTrue(Array.isArray(rnRerun.renumber.freshMapping) && rnRerun.renumber.freshMapping.length === 0,
        '复用时不产生本轮增量映射：' + JSON.stringify(rnRerun.renumber.freshMapping));
      const rnRerunMappingLine = renderChecklistLines(rnRerun.checklist).find((line) => line.trim().startsWith('MAPPING:')) ?? '';
      assertTrue(rnRerunMappingLine.includes('L-004 -> L-006') && rnRerunMappingLine.includes('L-005 -> L-007'),
        '重跑清单 MAPPING 行应保留首跑映射：' + rnRerunMappingLine);
      const rnJournalAfter = await readJournal({ treeRoot: rnTree, mainRoot: rnRoot, change: rnChange });
      const rnRenumberAfter = rnJournalAfter.journal.steps.find((step) => step.id === 'renumber');
      assertTrue(JSON.stringify(rnRenumberAfter) === rnRenumberBefore,
        '重跑不应改写 journal 里的续编步骤（映射不得被覆盖）：\n前 ' + rnRenumberBefore + '\n后 ' + JSON.stringify(rnRenumberAfter));
    },
  },
  // ---------- 交接：备份（命名 / 校验和 / 不自动删）· 清单段 · 删树前置 ----------

  {
    name: '364 交接备份与清单：命名可复原 · 校验和可复算 · 清单六段 · 删树必须先完成收尾',
    run: async (dir) => {
      // ① 备份命名：文件名安全（不含冒号），且能从目录名复原出 change 与时间。
      const fixed = new Date(2026, 0, 2, 3, 4, 5);
      assertTrue(formatBackupStamp(fixed) === '20260102-030405', '备份时间戳应是文件名安全形态');
      const name = backupDirName('demo', fixed);
      assertTrue(name === '20260102-030405-demo-handback', '备份目录名应可复原');
      assertTrue(!name.includes(':'), '备份目录名不得含冒号（Windows 落盘会失败）');
      const parsed = parseBackupDirName(name);
      assertTrue(parsed !== null && parsed.changeId === 'demo' && parsed.stamp === '20260102-030405', '备份目录名应能解析回 change 与时刻');
      assertTrue(parseBackupDirName('random-dir') === null, '不是本脚本写的目录不应当候选');

      // ② 备份内容：主仓原件 + 树的记录面与 state + 分支/提交 + 映射 + 校验和；校验和可复算。
      const main = path.join(dir, 'main');
      const tree = path.join(dir, 'tree');
      writeFile(main, '.specs/CONTEXT.md', '# CONTEXT\n');
      writeFile(main, '.specs/LESSONS.md', '# LESSONS\n');
      writeFile(main, '.specs/CHANGELOG.md', '# CHANGELOG\n');
      writeFile(tree, '.specs/demo/CHANGE.md', '# CHANGE\n');
      writeState(tree, runningState('demo', 'archive', { status: 'completed' }));
      const mapping = [{ old: 'L-002', new: 'L-004' }];
      const backup = await createBackup({
        mainRoot: main,
        treeRoot: tree,
        changeId: 'demo',
        mainFiles: [
          { rel: '.specs/CONTEXT.md', file: path.join(main, '.specs', 'CONTEXT.md') },
          { rel: '.specs/LESSONS.md', file: path.join(main, '.specs', 'LESSONS.md') },
          { rel: '.specs/CHANGELOG.md', file: path.join(main, '.specs', 'CHANGELOG.md') },
        ],
        mapping,
        branch: 'feat/demo',
        treeHead: 'abc123',
        mainHead: 'def456',
      });
      assertTrue(backup.verified === true, '备份写完应立即复算通过');
      assertTrue(posix(backup.dir).includes('.specs/backups/'), '备份应落在主仓的备份目录下');
      for (const rel of ['meta.json', 'mapping.json', 'branch.txt', 'README.txt', 'CHECKSUMS.txt', 'main/.specs/CONTEXT.md', 'tree/.specs/demo/CHANGE.md', 'tree/.flow-comet/flow-comet-state.json']) {
        assertTrue(fs.existsSync(path.join(backup.dir, ...rel.split('/'))), '备份应包含 ' + rel);
      }
      assertTrue(JSON.parse(fs.readFileSync(path.join(backup.dir, 'mapping.json'), 'utf8'))[0].new === 'L-004', '映射应写进备份');
      const branchText = fs.readFileSync(path.join(backup.dir, 'branch.txt'), 'utf8').split('\n');
      assertTrue(branchText[0] === 'feat/demo' && branchText[1] === 'abc123', '分支与提交应写进备份（可据以还原）');
      assertTrue(verifyBackup(backup.dir).ok === true, '校验和应可复算');
      fs.appendFileSync(path.join(backup.dir, 'main', '.specs', 'CONTEXT.md'), '被改过\n');
      const tampered = verifyBackup(backup.dir);
      assertTrue(tampered.ok === false && String(tampered.problems[0]).includes('校验和不符'), '内容变了应判校验和不符');
      const emptyBackup = path.join(dir, 'empty-checksums-backup');
      writeFile(emptyBackup, 'CHECKSUMS.txt', '');
      const emptyVerify = verifyBackup(emptyBackup);
      assertTrue(emptyVerify.ok === false && String(emptyVerify.problems[0]).includes('空'), '空校验和清单不得判通过：' + JSON.stringify(emptyVerify));

      // ②b 严格复算：缺失/行非法/重复/越界相对路径/列出文件缺失或非普通文件/清单外普通文件均失败，且只读。
      const sha = (text) => createHash('sha256').update(text, 'utf8').digest('hex');
      const strictMissingManifest = path.join(dir, 'strict-missing-manifest');
      fs.mkdirSync(strictMissingManifest, { recursive: true });
      const strictMissingManifestVerify = verifyBackup(strictMissingManifest);
      assertTrue(strictMissingManifestVerify.ok === false && String(strictMissingManifestVerify.problems[0]).includes('缺少校验和文件'),
        '缺 CHECKSUMS.txt 应失败：' + JSON.stringify(strictMissingManifestVerify));
      const strictBadLine = path.join(dir, 'strict-bad-line');
      writeFile(strictBadLine, 'CHECKSUMS.txt', 'not-a-checksum-line\n');
      const strictBadLineVerify = verifyBackup(strictBadLine);
      assertTrue(strictBadLineVerify.ok === false && strictBadLineVerify.problems.some((line) => line.includes('形态非法')),
        '非法校验和行应失败：' + JSON.stringify(strictBadLineVerify));
      const strictDuplicate = path.join(dir, 'strict-duplicate');
      writeFile(strictDuplicate, 'main/a.txt', 'a');
      writeFile(strictDuplicate, 'CHECKSUMS.txt', sha('a') + '  main/a.txt\n' + sha('a') + '  main/a.txt\n');
      const strictDuplicateVerify = verifyBackup(strictDuplicate);
      assertTrue(strictDuplicateVerify.ok === false && strictDuplicateVerify.problems.some((line) => line.includes('重复')),
        '重复校验和行应失败：' + JSON.stringify(strictDuplicateVerify));
      const strictOutOfBounds = path.join(dir, 'strict-out-of-bounds');
      writeFile(strictOutOfBounds, 'CHECKSUMS.txt', [
        sha('x') + '  ../escape',
        sha('x') + '  main/../escape',
        sha('x') + '  ./dot-file',
        sha('x') + '  /absolute/path',
        sha('x') + '  C:/drive/path',
        sha('x') + '  main\\backslash.txt',
      ].join('\n') + '\n');
      const strictOutOfBoundsVerify = verifyBackup(strictOutOfBounds);
      assertTrue(strictOutOfBoundsVerify.ok === false && strictOutOfBoundsVerify.problems.filter((line) => line.includes('越界')).length === 6,
        '越界相对路径（.. / . / 绝对 / 盘符 / 反斜杠）应逐条失败：' + JSON.stringify(strictOutOfBoundsVerify));
      const strictMissingFile = path.join(dir, 'strict-missing-file');
      writeFile(strictMissingFile, 'CHECKSUMS.txt', sha('x') + '  main/missing.txt\n');
      const strictMissingFileVerify = verifyBackup(strictMissingFile);
      assertTrue(strictMissingFileVerify.ok === false && strictMissingFileVerify.problems.some((line) => line.includes('备份文件缺失')),
        '列出文件缺失应失败：' + JSON.stringify(strictMissingFileVerify));
      const strictNonRegular = path.join(dir, 'strict-non-regular');
      fs.mkdirSync(path.join(strictNonRegular, 'main', 'dir-entry'), { recursive: true });
      writeFile(strictNonRegular, 'CHECKSUMS.txt', sha('x') + '  main/dir-entry\n');
      const strictNonRegularVerify = verifyBackup(strictNonRegular);
      assertTrue(strictNonRegularVerify.ok === false && strictNonRegularVerify.problems.some((line) => line.includes('不是普通文件')),
        '列出路径非普通文件应失败：' + JSON.stringify(strictNonRegularVerify));
      const strictExtraFile = path.join(dir, 'strict-extra-file');
      writeFile(strictExtraFile, 'main/a.txt', 'a');
      writeFile(strictExtraFile, 'main/extra.txt', 'extra');
      writeFile(strictExtraFile, 'CHECKSUMS.txt', sha('a') + '  main/a.txt\n');
      const strictExtraVerify = verifyBackup(strictExtraFile);
      assertTrue(strictExtraVerify.ok === false && strictExtraVerify.problems.some((line) => line.includes('清单外') && line.includes('main/extra.txt')),
        '清单外普通文件应失败：' + JSON.stringify(strictExtraVerify));
      const readonlyBefore = fs.readFileSync(path.join(backup.dir, 'CHECKSUMS.txt'), 'utf8');
      verifyBackup(backup.dir);
      assertTrue(fs.readFileSync(path.join(backup.dir, 'CHECKSUMS.txt'), 'utf8') === readonlyBefore, '严格复算必须只读');

      // ③ 列举与用量：只认本脚本的命名；备份不自动删（同名再写一次应停下，不覆盖）。
      const items = await listBackups(main);
      assertTrue(items.length === 1 && items[0].changeId === 'demo', '列举应只认本脚本写的目录');
      const usage = describeBackupUsage(items);
      assertTrue(usage.count === 1 && usage.bytes > 0 && usage.oldest === items[0].name, '用量摘要应报份数、体积与最旧一份');
      let backupStop = null;
      try {
        await createBackup({ mainRoot: main, treeRoot: tree, changeId: 'demo', dir: backup.dir, mainFiles: [] });
      } catch (error) { backupStop = error; }
      assertTrue(backupStop !== null && backupStop.code === HANDBACK_CODES.BACKUP_EXISTS, '同名备份已存在应停下而不是覆盖');

      // ④ 清单六段：搬回 / 备份与校验和 / 树内 git status / 编号映射 / 冲突处置 / 归档遗留清单未改。
      const checklist = buildChecklist({
        changeId: 'demo',
        mainRoot: main,
        archive: { name: '2026-01-01-demo', files: [{ rel: 'CHANGE.md', sha256: 'aaa', bytes: 3 }] },
        merge: { files: [{ action: 'created', rel: 'CONTEXT.md', sha256: 'bbb' }] },
        backup: { dir: backup.dir, checksumsSha: 'ccc', fileCount: 2, bytes: 10, verified: true },
        gitStatus: { tree: ['?? .specs/demo/x.md'], main: [] },
        renumber: { mapping },
        conflicts: [],
        archiveKi: { unchanged: true, after: 'ki-sha' },
        delivery: { branch: 'feat/demo', prTarget: 'dev', mergeMode: 'squash' },
      });
      const lines = renderChecklistLines(checklist).join('\n');
      for (const label of ['CHECKLIST:', 'COPY:', 'BACKUP:', 'BACKUP SHA256:', 'GIT STATUS(tree):', 'MAPPING:', 'CONFLICTS:', 'ARCHIVE KI:']) {
        assertTrue(lines.includes(label), '清单应含段 ' + label);
      }
      assertTrue(lines.includes('L-002 -> L-004'), '清单应给编号映射');
      assertTrue(lines.includes('未改'), '清单应报告归档遗留清单未改');
      assertTrue(lines.includes('不自动删除'), '清单应提示备份不自动删');
      const changedKi = renderChecklistLines(buildChecklist({ changeId: 'demo', mainRoot: main, archiveKi: { unchanged: false, before: 'a', after: 'b' } })).join('\n');
      assertTrue(changedKi.includes('已变'), '遗留清单被改时必须报出来（不应发生）');
      assertTrue(checklist.removeTree.requiresConfirmation === true && checklist.removeTree.command.includes('--yes'), '清单应给出需确认的删树命令');
      assertTrue(checklist.removeTree.branchKept === true, '删树命令应说明分支保留');
      const spacedRoot = path.join(dir, 'My Project');
      fs.mkdirSync(spacedRoot, { recursive: true });
      const spacedChecklist = buildChecklist({ changeId: 'demo', mainRoot: spacedRoot });
      assertTrue(spacedChecklist.removeTree.command.includes('--root "' + spacedRoot + '" --yes'),
        '含空白的主仓根路径在清单删树命令里应加引号：' + spacedChecklist.removeTree.command);
      const spacedTree = path.join(dir, 'My Tree Dir');
      const spacedStop = await runHandback({ root: spacedRoot, change: 'demo', branchPrefix: 'feat/', tree: spacedTree });
      assertTrue(spacedStop.status === 'stopped', '非仓库根应停下');
      assertTrue(spacedStop.nextCommand.includes('--root "' + spacedRoot + '"')
        && spacedStop.nextCommand.includes('--tree "' + spacedTree + '"')
        && spacedStop.nextCommand.includes('--branch-prefix feat/'),
      '失败重试命令应保留原树选择与分支前缀，并对含空白路径加引号：' + spacedStop.nextCommand);

      // ⑤ 删树前置：先确认、再要求收尾清单完成；完成后才删（分支保留）。
      const unconfirmed = await removeHandbackTree({ root: main, change: 'demo' });
      assertTrue(unconfirmed.code === HANDBACK_CODES.CONFIRMATION_REQUIRED, '删树必须先显式确认: ' + unconfirmed.code);
      const flat = path.join(dir, 'flat');
      fs.mkdirSync(flat, { recursive: true });
      const noTree = await removeHandbackTree({ root: flat, change: 'demo', yes: true });
      assertTrue(noTree.code === HANDBACK_CODES.TREE_MISSING, '没有登记的树时应停: ' + noTree.code);

      const repo = path.join(dir, 'repo');
      fs.mkdirSync(repo, { recursive: true });
      git(['init'], repo);
      git(['symbolic-ref', 'HEAD', 'refs/heads/dev'], repo);
      writeFile(repo, '.gitignore', '.specs/\n');
      writeFile(repo, 'README.md', '# fixture\n');
      git(['add', '.gitignore', 'README.md'], repo);
      git(['-c', 'user.email=fixture@example.com', '-c', 'user.name=fixture', 'commit', '-m', 'fixture'], repo);
      const worktree = path.join(repo, '.claude', 'worktrees', 'demo');
      const added = git(['worktree', 'add', '-b', 'feat/demo', worktree, 'dev'], repo);
      assertTrue(added.status === 0, '夹具应能登记工作树: ' + added.out);
      const customChecklist = buildChecklist({ changeId: 'demo', mainRoot: repo, branchPrefix: 'feat/' });
      assertTrue(customChecklist.removeTree.command.includes('--branch-prefix feat/'),
        '自定义分支前缀应带进清单删树命令：' + customChecklist.removeTree.command);
      const unconfirmedPrefix = await removeHandbackTree({ root: repo, change: 'demo', branchPrefix: 'feat/' });
      assertTrue(unconfirmedPrefix.code === HANDBACK_CODES.CONFIRMATION_REQUIRED
        && unconfirmedPrefix.recovery.some((line) => String(line).includes('--branch-prefix feat/')),
      '自定义分支前缀应带进删树确认命令：' + JSON.stringify(unconfirmedPrefix.recovery));
      writeFile(worktree, '.specs/demo/.handback/journal.json', JSON.stringify({ change: 'demo', steps: [], lastCompleted: null }, null, 2));
      const noChecklist = await removeHandbackTree({ root: repo, change: 'demo', branchPrefix: 'feat/', yes: true });
      assertTrue(noChecklist.code === HANDBACK_CODES.JOURNAL_INCOMPLETE, '收尾清单没完成不得删树: ' + noChecklist.code);
      assertTrue(noChecklist.recovery.some((line) => String(line).includes('--branch-prefix feat/')),
        '自定义分支前缀应带进未完成重跑命令：' + JSON.stringify(noChecklist.recovery));
      assertTrue(fs.existsSync(worktree), '停下时树必须还在');
      writeFile(worktree, '.specs/demo/.handback/journal.json', JSON.stringify({
        change: 'demo',
        steps: [{ id: 'checklist', status: 'completed', at: stamp(), detail: { mapping: [] } }],
        lastCompleted: 'checklist',
      }, null, 2));
      const removed = await removeHandbackTree({ root: repo, change: 'demo', branchPrefix: 'feat/', yes: true });
      assertTrue(removed.status === 'removed', '收尾完成后应删树: ' + JSON.stringify({ code: removed.code, message: removed.message }));
      assertTrue(!fs.existsSync(worktree), '树目录应已删除');
      assertTrue(removed.branchKept === true, '删树后分支与提交应保留');

      // 主仓 state 配的是 feat/，本次显式选缺省 change/ 处理 change/demo 树：后续命令必须显式保留
      // --branch-prefix change/，否则会按 state 里的 feat/ 去找另一棵树。
      writeFile(repo, '.flow-comet/flow-comet-state.json', JSON.stringify({ branchPrefix: 'feat/' }, null, 2) + '\n');
      const defaultChecklist = buildChecklist({ changeId: 'demo', mainRoot: repo, branchPrefix: 'change/' });
      assertTrue(defaultChecklist.removeTree.command.includes('--branch-prefix change/'),
        '显式缺省前缀与主仓 state 不同时清单删树命令应保留生效前缀：' + defaultChecklist.removeTree.command);
      const defaultTree = path.join(repo, '.claude', 'worktrees', 'demo-change');
      const defaultAdded = git(['worktree', 'add', '-q', '-b', 'change/demo', defaultTree, 'dev'], repo);
      assertTrue(defaultAdded.status === 0, '缺省前缀树夹具应能登记工作树: ' + defaultAdded.out);
      const defaultUnconfirmed = await removeHandbackTree({ root: repo, change: 'demo', branchPrefix: 'change/' });
      assertTrue(defaultUnconfirmed.code === HANDBACK_CODES.CONFIRMATION_REQUIRED
        && defaultUnconfirmed.recovery.some((line) => String(line).includes('--branch-prefix change/')),
      '显式缺省前缀应带进删树确认命令：' + JSON.stringify(defaultUnconfirmed.recovery));
      const defaultIncomplete = await removeHandbackTree({ root: repo, change: 'demo', branchPrefix: 'change/', yes: true });
      assertTrue(defaultIncomplete.code === HANDBACK_CODES.JOURNAL_INCOMPLETE
        && defaultIncomplete.recovery.some((line) => String(line).includes('--branch-prefix change/')),
      '显式缺省前缀应带进未完成重跑命令：' + JSON.stringify(defaultIncomplete.recovery));

      // ⑥ 交付计划：自定义默认分支且没有 origin/HEAD 时解析器回退到当前分支，PR 目标不能与分支同名。
      const deliveryRepo = path.join(dir, 'delivery-repo');
      fs.mkdirSync(deliveryRepo, { recursive: true });
      assertTrue(git(['init', '-q'], deliveryRepo).status === 0, '交付夹具应能初始化仓库');
      git(['symbolic-ref', 'HEAD', 'refs/heads/trunk'], deliveryRepo);
      writeFile(deliveryRepo, 'README.md', '# delivery\n');
      git(['add', 'README.md'], deliveryRepo);
      assertTrue(git(['-c', 'user.email=fixture@example.com', '-c', 'user.name=fixture', 'commit', '-q', '-m', 'base'], deliveryRepo).status === 0, '交付夹具应能提交');
      const customDelivery = deliveryPlan({ mainRoot: deliveryRepo, branch: 'change/demo' });
      assertTrue(customDelivery.base === null && customDelivery.prTarget === null,
        '目标分支与特性分支同名时应拒收 PR 目标：' + JSON.stringify(customDelivery));
      assertTrue(JSON.stringify(customDelivery.commands) === JSON.stringify(['git push -u origin change/demo']),
        '拒收 PR 目标时只保留 push 命令：' + JSON.stringify(customDelivery.commands));
      assertTrue(String(customDelivery.note).includes('目标分支'), '应在交付提示里请用户选择目标分支：' + customDelivery.note);
    },
  },
  // ---------- 引擎提示面：目标/根/cwd · 安装面 · 交接锁 · 备份阈值与候选 · 收尾提示 ----------

  {
    name: '365 引擎提示：目标与根同屏 · 安装面缺件点名 · 交接锁与共享集 · 备份阈值（默认/env/非法回退）· 提示不改门禁',
    run: (dir) => {
      writeState(dir, runningState('main-ch', 'review'));
      writeFile(dir, '.specs/main-ch/CHANGE.md', '# CHANGE\n');
      writeFile(dir, '.specs/main-ch/REQUIREMENT.md', '# REQUIREMENT\n');
      writeFile(dir, '.specs/main-ch/DESIGN.md', '# DESIGN\n');
      installSurface(dir);

      // ① 目标 / 根 / cwd 同屏，安装面与交接面各一行；状态 JSON 仍可解析（提示行不破坏机器读）。
      const status = runState(['status'], dir);
      assertExit(status, 0);
      const lines = status.output.split('\n');
      const targetLine = lines.find((line) => line.startsWith('TARGET: '));
      assertTrue(targetLine !== undefined, 'status 应打印 TARGET 行');
      for (const token of ['main-ch', 'ROOT: ' + dir, 'CWD: ', '同根']) {
        assertTrue(targetLine.includes(token), 'TARGET 行缺少 ' + token + '：' + targetLine);
      }
      const surfaceLine = lines.find((line) => line.startsWith('SURFACE: '));
      assertTrue(surfaceLine !== undefined && surfaceLine.includes('缺'), '安装面缺件应被点名: ' + surfaceLine);
      const handoverLine = lines.find((line) => line.startsWith('HANDOVER: '));
      assertTrue(handoverLine !== undefined && handoverLine.includes('无交接锁') && handoverLine.includes('共享集'), '应打印交接锁与共享集: ' + handoverLine);
      const parsed = parseStatusJson(status);
      assertTrue(parsed !== null && parsed.change === 'main-ch', '提示行不得破坏 status 的机器可读块');

      // ② 备份阈值：默认 5 份；超阈值才提示候选与删除命令（引擎只说，不删）。
      for (let index = 1; index <= 6; index += 1) {
        const day = String(index).padStart(2, '0');
        writeFile(dir, '.specs/backups/202601' + day + '-000000-demo-handback/meta.json', '{}');
      }
      const over = runState(['status'], dir);
      assertExit(over, 0);
      assertOut(over, 'BACKUPS: 6 份');
      assertOut(over, '最旧候选 1 份');
      assertOut(over, 'backup-prune');
      assertOut(over, '引擎不自动删');

      // ③ 阈值可用环境变量覆盖；非法值回落默认并在 stderr 点名（提示不改退出码）。
      const two = runState(['status'], dir, { FLOW_COMET_BACKUP_MAX_COUNT: '2' });
      assertExit(two, 0);
      assertOut(two, '最旧候选 4 份');
      const invalid = runState(['status'], dir, { FLOW_COMET_BACKUP_MAX_COUNT: 'abc' });
      assertExit(invalid, 0);
      assertOut(invalid, 'FLOW_COMET_BACKUP_MAX_COUNT');
      assertOut(invalid, '按默认 5');
      const tiny = runState(['status'], dir, { FLOW_COMET_BACKUP_MAX_BYTES: '1' });
      assertExit(tiny, 0);
      assertOut(tiny, '最旧候选');
      assertTrue(/最旧候选 [1-6] 份/.test(tiny.output), '体积超阈值应列出候选: ' + tiny.output);

      // ④ 交接锁在场时点出持有者与到期时刻（读的不是自己的 claim，而是共享的锁）。
      writeLockFile(dir, lockBody());
      const held = runState(['status'], dir);
      assertExit(held, 0);
      assertOut(held, '交接锁在场');
      assertOut(held, 'sess-b');
      fs.rmSync(path.join(dir, '.flow-comet', 'handover.lock'));

      // ⑤ 树根：提示要能说清「这是某平台的树、主仓在哪、树内命令怎么照抄」。
      const tree = path.join(dir, '.claude', 'worktrees', 'demo');
      writeState(tree, runningState('demo', 'archive', {
        branchPrefix: 'feat/',
        completedNodes: ['open', 'design', 'plan', 'execute', 'subagent-execute', 'review', 'verify'],
        enteredNodes: ['open', 'design', 'plan', 'execute', 'subagent-execute', 'review', 'verify', 'archive'],
      }));
      writeFile(tree, '.specs/demo/CHANGE.md', '# CHANGE\n');
      writeFile(tree, '.specs/demo/REVIEW.md', '# REVIEW\n');
      writeFile(tree, '.specs/demo/TEST.md', '# TEST\n');
      writeFile(tree, '.specs/demo/UAT.md', '# UAT\n');
      writeFile(tree, 'reference/workflow-protocol.json', fs.readFileSync(BUILTIN_PROTOCOL_SOURCE, 'utf8'));
      installSurface(tree);
      const treeEnv = { FLOW_COMET_PROTOCOL: path.join(tree, 'reference', 'workflow-protocol.json') };
      const treeStatus = runState(['status'], tree, treeEnv);
      assertTrue(treeStatus.output.includes('TREE: ' + tree), '树根应点明自己是树: ' + treeStatus.output);
      assertTrue(treeStatus.output.includes('主仓根 ' + dir), '树根提示应给出主仓根');
      assertTrue(treeStatus.output.includes('树内副本 + 树内协议'), '树内命令形态应可照抄');
      // 节点入口（归档）把收尾清单与删树确认放进同一屏；收尾在主仓执行，命令里必须写明 cwd。
      const entryArchive = runGuard(['entry', 'archive'], tree, treeEnv);
      assertTrue(entryArchive.output.includes('CLOSE-OUT: 收尾清单（在主仓根执行）'), '树里给的收尾命令必须写明在主仓根执行: ' + entryArchive.output.slice(-800));
      assertTrue(entryArchive.output.includes('change-handback.mjs'), '收尾提示应给出交接脚本');
      assertTrue(entryArchive.output.includes('删树要你确认后执行'), '收尾提示应要求删树前确认');
      assertTrue(entryArchive.output.includes('--yes'), '删树命令应带显式确认');
      const prefixedCloseOut = entryArchive.output.split(/\r?\n/).filter((line) => line.startsWith('CLOSE-OUT: '));
      assertTrue(prefixedCloseOut.length >= 2 && prefixedCloseOut.every((line) => line.includes('--branch-prefix feat/')),
        '树分支前缀与主仓不同时 run 与 remove-tree 两条收尾命令都应带 --branch-prefix feat/：' + JSON.stringify(prefixedCloseOut));
      // 收尾提示的类目顺序必须由清单行序派生（单一来源）：从真实守卫输出取提示里的类别列表，
      // 再按 renderChecklistLines 实际渲染的行序推出期望顺序——任何一侧单独重排都会在这里露出不一致。
      const closeOutLine = entryArchive.output.split(/\r?\n/).find((line) => line.startsWith('CLOSE-OUT: 收尾清单')) ?? '';
      const closeOutAt = closeOutLine.lastIndexOf('输出（');
      const closeOutCategories = closeOutAt < 0 ? [] : closeOutLine.slice(closeOutAt + '输出（'.length, -1).split(' / ');
      const categoryRowLabels = [
        ['COPY:', '搬回'],
        ['BACKUP:', '备份与校验和'],
        ['GIT STATUS(tree):', 'git status'],
        ['MAPPING:', '编号映射'],
        ['CONFLICTS:', '冲突处置'],
        ['ARCHIVE KI:', '归档遗留清单未改'],
      ];
      const renderedChecklist = renderChecklistLines(buildChecklist({ changeId: 'demo', mainRoot: dir }));
      const checklistRows = categoryRowLabels.map(([prefix, label]) => ({
        index: renderedChecklist.findIndex((line) => line.trim().startsWith(prefix)),
        label,
      }));
      assertTrue(checklistRows.every((row) => row.index >= 0), '收尾清单应含全部类别行：' + JSON.stringify(renderedChecklist));
      const checklistRowOrder = checklistRows.sort((left, right) => left.index - right.index).map((row) => row.label);
      assertTrue(JSON.stringify(closeOutCategories) === JSON.stringify(checklistRowOrder),
        'CLOSE-OUT 提示的类目顺序应与收尾清单行序一致：提示 ' + closeOutCategories.join(' / ') + '；清单 ' + checklistRowOrder.join(' / '));
      // 提示不改门禁结论：加备份与阈值环境变量后，同一入口的退出码不变。
      for (let index = 7; index <= 9; index += 1) {
        writeFile(tree, '.specs/backups/2026020' + (index - 6) + '-000000-demo-handback/meta.json', '{}');
      }
      const entryArchiveAgain = runGuard(['entry', 'archive'], tree, { ...treeEnv, FLOW_COMET_BACKUP_MAX_COUNT: '1' });
      assertTrue(entryArchiveAgain.status === entryArchive.status, '提示面的事实不得改变入口门禁的退出码');
      // 反向：主仓 state 用 feat/、树显式用 change/ 时，收尾命令必须显式带出 change/（不能沿用主仓前缀）。
      writeState(dir, runningState('main-ch', 'review', { branchPrefix: 'feat/' }));
      writeState(tree, runningState('demo', 'archive', {
        branchPrefix: 'change/',
        completedNodes: ['open', 'design', 'plan', 'execute', 'subagent-execute', 'review', 'verify'],
        enteredNodes: ['open', 'design', 'plan', 'execute', 'subagent-execute', 'review', 'verify', 'archive'],
      }));
      const entryArchiveExplicit = runGuard(['entry', 'archive'], tree, treeEnv);
      const explicitCloseOut = entryArchiveExplicit.output.split(/\r?\n/).filter((line) => line.startsWith('CLOSE-OUT: '));
      assertTrue(explicitCloseOut.length >= 2 && explicitCloseOut.every((line) => line.includes('--branch-prefix change/')),
        '主仓自定义前缀时树显式 change/ 也应在两条收尾命令里带出：' + JSON.stringify(explicitCloseOut));

      // 普通单检出归档：没有独立工作树证据，不打印会因无树 / 无 .seed 必然失败的 handback 与 remove-tree 命令。
      const single = path.join(dir, 'single-checkout');
      fs.mkdirSync(single, { recursive: true });
      writeFile(single, 'reference/workflow-protocol.json', fs.readFileSync(BUILTIN_PROTOCOL_SOURCE, 'utf8'));
      installSurface(single);
      writeState(single, runningState('main-ch', 'archive', {
        completedNodes: ['open', 'design', 'plan', 'execute', 'subagent-execute', 'review', 'verify'],
        enteredNodes: ['open', 'design', 'plan', 'execute', 'subagent-execute', 'review', 'verify', 'archive'],
      }));
      const singleEntry = runGuard(['entry', 'archive'], single);
      assertTrue(singleEntry.output.includes('TARGET: main-ch'), '单检出归档入口应先打印根提示: ' + singleEntry.output.slice(0, 300));
      assertNotOut(singleEntry, 'CLOSE-OUT: 收尾清单');
      assertNotOut(singleEntry, 'change-handback.mjs');
      assertNotOut(singleEntry, 'remove-tree');
    },
  },
  // ---------- 备份删除面：默认只列候选、确认后才删、交接期间一律不删 ----------

  {
    name: '366 备份清理与复算还原：默认只列候选 · 确认后只删候选 · 交接锁在场拒删 · 参数误用 · 严格 verify 与安全 restore',
    run: async (dir) => {
      const backups = [];
      for (let index = 1; index <= 6; index += 1) {
        const day = String(index).padStart(2, '0');
        const name = '202601' + day + '-000000-demo-handback';
        writeFile(dir, '.specs/backups/' + name + '/meta.json', '{"pad":"' + 'x'.repeat(20) + '"}');
        backups.push(path.join(dir, '.specs', 'backups', name));
      }
      const alive = () => backups.filter((item) => fs.existsSync(item)).length;

      // ① 没有确认：只列候选，一个目录都不删（删除不可逆，默认不删是判据不是建议）。
      const listed = runState(['backup-prune'], dir);
      assertExit(listed, 2);
      assertOut(listed, 'CANDIDATE: 20260101-000000-demo-handback');
      assertOut(listed, '未删任何目录');
      assertTrue(alive() === 6, '没有确认时不得删除任何备份，实际剩 ' + alive());

      // ② 确认后只删列出的候选（默认阈值 5 份 → 只删最旧一份），其余原样。
      const pruned = runState(['backup-prune', '--yes'], dir);
      assertExit(pruned, 0);
      assertOut(pruned, 'PRUNED: 20260101-000000-demo-handback');
      assertOut(pruned, 'BACKUPS: 剩余 5 份');
      assertTrue(!fs.existsSync(backups[0]), '最旧一份应被删除');
      assertTrue(alive() === 5, '只删候选，实际剩 ' + alive());

      // ③ 阈值可由环境变量收紧：候选数随阈值变化，默认设置下不删。
      const tightened = runState(['backup-prune'], dir, { FLOW_COMET_BACKUP_MAX_COUNT: '2' });
      assertExit(tightened, 2);
      assertTrue((tightened.output.match(/^CANDIDATE: /gm) ?? []).length === 3, '收紧阈值后候选应为 3 份');
      assertTrue(alive() === 5, '列候选阶段不得删除');

      // ④ 交接锁在场：一律拒删（交接期间的备份要留着供重跑复用），且不删任何目录。
      writeLockFile(dir, lockBody());
      const blocked = runState(['backup-prune', '--yes'], dir, { FLOW_COMET_BACKUP_MAX_COUNT: '1' });
      assertExit(blocked, 2);
      assertOut(blocked, '交接锁');
      assertOut(blocked, '未删任何目录');
      assertTrue(alive() === 5, '交接期间不得删除任何备份，实际剩 ' + alive());
      fs.rmSync(path.join(dir, '.flow-comet', 'handover.lock'));

      // ⑤ 参数误用：拒绝而不是静默当成确认。
      const misuse = runState(['backup-prune', '--force'], dir);
      assertExit(misuse, 1);
      assertOut(misuse, 'backup-prune');

      // ⑥ backup-verify：严格复算契约（只读 / 固定 JSON / 退出码）。夹具用生产 createBackup 产出的真实备份形态。
      const backupMain = path.join(dir, 'backup-cli-root');
      const backupMainState = '{"activeChange":"sentinel"}\n';
      writeFile(backupMain, '.flow-comet/flow-comet-state.json', backupMainState);
      writeFile(backupMain, '.specs/CONTEXT.md', '# CONTEXT\n');
      writeFile(backupMain, 'tree-demo/.specs/demo/CHANGE.md', '# CHANGE\n');
      writeFile(backupMain, 'tree-demo/.flow-comet/flow-comet-state.json', JSON.stringify({ activeChange: 'demo', status: 'completed' }) + '\n');
      const validName = '20260101-120000-demo-handback';
      const validDir = path.join(backupMain, '.specs', 'backups', validName);
      const createdBackup = await createBackup({
        mainRoot: backupMain,
        treeRoot: path.join(backupMain, 'tree-demo'),
        changeId: 'demo',
        dir: validDir,
        mainFiles: [{ rel: '.specs/CONTEXT.md', file: path.join(backupMain, '.specs', 'CONTEXT.md') }],
        mapping: [],
        branch: 'feat/demo',
        treeHead: 'abc123',
      });
      assertTrue(createdBackup.verified === true, 'CLI 夹具备份应通过严格复算');
      const expectedFiles = [
        'CHECKSUMS.txt',
        'README.txt',
        'branch.txt',
        'main/.specs/CONTEXT.md',
        'mapping.json',
        'meta.json',
        'tree/.flow-comet/flow-comet-state.json',
        'tree/.specs/demo/CHANGE.md',
      ];
      const manifestText = fs.readFileSync(path.join(validDir, 'CHECKSUMS.txt'), 'utf8');
      const expectedRows = manifestText.split(/\r?\n/).filter((line) => line.trim() !== '').length;
      const verifyByName = runState(['backup-verify', validName], backupMain);
      assertExit(verifyByName, 0);
      assertOut(verifyByName, 'VERIFY: ok');
      assertTrue(fs.readFileSync(path.join(validDir, 'CHECKSUMS.txt'), 'utf8') === manifestText, 'backup-verify 必须只读，不得改写备份');
      const verifyByExplicit = runState(['backup-verify', '.specs/backups/' + validName, '--json'], backupMain);
      assertExit(verifyByExplicit, 0);
      const verifyPayload = JSON.parse(verifyByExplicit.output);
      assertTrue(JSON.stringify(Object.keys(verifyPayload).sort()) === JSON.stringify(['backup', 'ok', 'problems', 'rows']),
        'backup-verify --json 字段应固定为 {ok,backup,rows,problems}：' + JSON.stringify(Object.keys(verifyPayload)));
      assertTrue(verifyPayload.ok === true && verifyPayload.backup === validDir && verifyPayload.problems.length === 0,
        '成功校验应回报 ok/backup/空 problems：' + JSON.stringify(verifyPayload));
      assertTrue(verifyPayload.rows.length === expectedRows
        && verifyPayload.rows.every((row) => typeof row.rel === 'string' && typeof row.sha256 === 'string'),
      'rows 应逐行列出校验和行：' + JSON.stringify(verifyPayload.rows));
      const verifyByRoot = runState(['backup-verify', validName, '--root', backupMain], dir);
      assertExit(verifyByRoot, 0);
      assertOut(verifyByRoot, 'VERIFY: ok');
      const missingBackup = runState(['backup-verify', 'no-such-backup', '--json'], backupMain);
      assertExit(missingBackup, 2);
      const missingBackupPayload = JSON.parse(missingBackup.output);
      assertTrue(missingBackupPayload.ok === false && missingBackupPayload.rows.length === 0 && missingBackupPayload.problems.length > 0,
        '备份名与显式目录都不存在应校验失败并输出单对象：' + JSON.stringify(missingBackupPayload));

      // 严格失败面：校验和不符 / 清单外普通文件 / 越界相对路径 / 列出文件缺失 / 非普通文件 / 清单非法/重复。
      const sha = (text) => createHash('sha256').update(text, 'utf8').digest('hex');
      const corruptTamper = path.join(dir, 'verify-tamper');
      copyTreePortable(validDir, corruptTamper);
      fs.appendFileSync(path.join(corruptTamper, 'main', '.specs', 'CONTEXT.md'), '被改过\n');
      const tamperRes = runState(['backup-verify', corruptTamper, '--json'], backupMain);
      assertExit(tamperRes, 2);
      const tamperPayload = JSON.parse(tamperRes.output);
      assertTrue(tamperPayload.ok === false && tamperPayload.problems.some((line) => line.includes('校验和不符')),
        '内容被改应判校验和不符：' + JSON.stringify(tamperPayload));
      assertTrue(JSON.stringify(Object.keys(tamperPayload).sort()) === JSON.stringify(['backup', 'ok', 'problems', 'rows']),
        '校验失败也应输出固定字段单对象');
      const corruptExtra = path.join(dir, 'verify-extra');
      copyTreePortable(validDir, corruptExtra);
      writeFile(corruptExtra, 'extra.txt', '清单外普通文件\n');
      const extraRes = runState(['backup-verify', corruptExtra], backupMain);
      assertExit(extraRes, 2);
      assertOut(extraRes, '清单外普通文件');
      assertOut(extraRes, 'RECOVERY:');
      const outOfBoundsDir = path.join(dir, 'verify-out-of-bounds');
      writeFile(outOfBoundsDir, 'CHECKSUMS.txt', [
        sha('x') + '  ../escape',
        sha('x') + '  main/../escape',
        sha('x') + '  /abs/path',
        sha('x') + '  C:/windows/path',
        sha('x') + '  main\\backslash.txt',
      ].join('\n') + '\n');
      const boundsRes = runState(['backup-verify', outOfBoundsDir], backupMain);
      assertExit(boundsRes, 2);
      assertOut(boundsRes, '越界');
      const missingFileDir = path.join(dir, 'verify-missing-file');
      writeFile(missingFileDir, 'CHECKSUMS.txt', sha('x') + '  main/missing.txt\n');
      const missingFileRes = runState(['backup-verify', missingFileDir], backupMain);
      assertExit(missingFileRes, 2);
      assertOut(missingFileRes, '备份文件缺失');
      const nonRegularDir = path.join(dir, 'verify-non-regular');
      fs.mkdirSync(path.join(nonRegularDir, 'main', 'dir-entry'), { recursive: true });
      writeFile(nonRegularDir, 'CHECKSUMS.txt', sha('x') + '  main/dir-entry\n');
      const nonRegularRes = runState(['backup-verify', nonRegularDir], backupMain);
      assertExit(nonRegularRes, 2);
      assertOut(nonRegularRes, '不是普通文件');
      const badLineDir = path.join(dir, 'verify-bad-line');
      writeFile(badLineDir, 'CHECKSUMS.txt', 'not-a-checksum-line\n');
      const badLineRes = runState(['backup-verify', badLineDir], backupMain);
      assertExit(badLineRes, 2);
      assertOut(badLineRes, '形态非法');
      const duplicateDir = path.join(dir, 'verify-duplicate');
      writeFile(duplicateDir, 'main/a.txt', 'a');
      writeFile(duplicateDir, 'CHECKSUMS.txt', sha('a') + '  main/a.txt\n' + sha('a') + '  main/a.txt\n');
      const duplicateRes = runState(['backup-verify', duplicateDir], backupMain);
      assertExit(duplicateRes, 2);
      assertOut(duplicateRes, '重复');
      const missingManifestDir = path.join(dir, 'verify-missing-manifest');
      fs.mkdirSync(missingManifestDir, { recursive: true });
      const missingManifestRes = runState(['backup-verify', missingManifestDir], backupMain);
      assertExit(missingManifestRes, 2);
      assertOut(missingManifestRes, '缺少校验和文件');
      const verifyUsage = runState(['backup-verify'], backupMain);
      assertExit(verifyUsage, 1);
      assertOut(verifyUsage, 'backup-verify');
      const verifyBadFlag = runState(['backup-verify', validName, '--bogus'], backupMain);
      assertExit(verifyBadFlag, 1);
      assertOut(verifyBadFlag, 'backup-verify');

      // ⑦ backup-restore：先严格 verify；目标按 lstat 必须不存在；父目录必须存在；缺 --yes 只列计划；
      // 成功经同父级 staging 严格复算后原子落位，不切分支/不改 state。
      const restoreParent = path.join(backupMain, 'restore-sink');
      fs.mkdirSync(restoreParent, { recursive: true });
      const target = path.join(restoreParent, 'restored');
      const noYes = runState(['backup-restore', validName, '--target', target], backupMain);
      assertExit(noYes, 2);
      assertOut(noYes, 'STOP: confirmation-required');
      assertOut(noYes, 'BACKUP: ' + validDir);
      assertOut(noYes, 'TARGET: ' + target);
      assertTrue(!fs.existsSync(target) && fs.readdirSync(restoreParent).length === 0, '缺 --yes 不得创建任何路径');
      const noYesJson = runState(['backup-restore', validName, '--target', target, '--json'], backupMain);
      assertExit(noYesJson, 2);
      const noYesPayload = JSON.parse(noYesJson.output);
      assertTrue(JSON.stringify(Object.keys(noYesPayload).sort()) === JSON.stringify(['backup', 'files', 'ok', 'problems', 'target']),
        'backup-restore --json 字段应固定为 {ok,backup,target,files,problems}：' + JSON.stringify(Object.keys(noYesPayload)));
      assertTrue(noYesPayload.ok === false && noYesPayload.backup === validDir && noYesPayload.target === target
        && Array.isArray(noYesPayload.files) && noYesPayload.files.length === 0 && noYesPayload.problems.length > 0,
      '确认停止也应输出固定字段单对象：' + JSON.stringify(noYesPayload));
      assertTrue(!fs.existsSync(target) && fs.readdirSync(restoreParent).length === 0, '确认停止不得创建任何路径');
      // 恢复用例：补上确认后重跑同一命令即可完成。
      const restored = runState(['backup-restore', validName, '--target', target, '--yes', '--json'], backupMain);
      assertExit(restored, 0);
      const restoredPayload = JSON.parse(restored.output);
      assertTrue(JSON.stringify(Object.keys(restoredPayload).sort()) === JSON.stringify(['backup', 'files', 'ok', 'problems', 'target']),
        '还原成功 JSON 字段固定');
      assertTrue(restoredPayload.ok === true && restoredPayload.backup === validDir && restoredPayload.target === target
        && restoredPayload.problems.length === 0, '还原成功应回报路径与空 problems：' + JSON.stringify(restoredPayload));
      assertTrue(JSON.stringify(restoredPayload.files.slice().sort()) === JSON.stringify(expectedFiles),
        '还原 files 应列出完整快照布局：' + JSON.stringify(restoredPayload.files));
      const restoredVerify = verifyBackup(target);
      assertTrue(restoredVerify.ok === true, '还原目标应可通过同一严格复算：' + JSON.stringify(restoredVerify));
      assertTrue(fs.readFileSync(path.join(target, 'main', '.specs', 'CONTEXT.md'), 'utf8') === '# CONTEXT\n',
        '还原内容应与备份快照一致');
      assertTrue(fs.readdirSync(restoreParent).join(',') === 'restored',
        '还原后父目录只应多出目标、不得残留 staging：' + fs.readdirSync(restoreParent).join(', '));
      assertTrue(fs.readFileSync(path.join(validDir, 'CHECKSUMS.txt'), 'utf8') === manifestText, '还原不得改写备份源');
      assertTrue(fs.readFileSync(path.join(backupMain, '.flow-comet', 'flow-comet-state.json'), 'utf8') === backupMainState,
        '还原不得改写活项目 state');

      // 目标已存在（文件 / 目录含空目录 / 符号链接 / 断链）一律拒绝且不改写，也不留 staging。
      writeFile(restoreParent, 'occupied-file', 'keep\n');
      const occupiedFile = path.join(restoreParent, 'occupied-file');
      const existingFileRes = runState(['backup-restore', validName, '--target', occupiedFile, '--yes', '--json'], backupMain);
      assertExit(existingFileRes, 2);
      const existingFilePayload = JSON.parse(existingFileRes.output);
      assertTrue(existingFilePayload.ok === false && existingFilePayload.problems.some((line) => line.includes('目标已存在')),
        '已存在文件应拒绝：' + JSON.stringify(existingFilePayload));
      assertTrue(fs.readFileSync(occupiedFile, 'utf8') === 'keep\n', '拒绝时不得改写已存在文件');
      const occupiedEmptyDir = path.join(restoreParent, 'occupied-empty-dir');
      fs.mkdirSync(occupiedEmptyDir);
      const existingDirRes = runState(['backup-restore', validName, '--target', occupiedEmptyDir, '--yes'], backupMain);
      assertExit(existingDirRes, 2);
      assertOut(existingDirRes, 'STOP: target-exists');
      assertTrue(fs.existsSync(occupiedEmptyDir) && fs.readdirSync(occupiedEmptyDir).length === 0,
        '拒绝时不得改写已存在空目录（Windows rename 会 EPERM）');
      const linkDest = path.join(restoreParent, 'link-dest');
      fs.mkdirSync(linkDest);
      const occupiedLink = path.join(restoreParent, 'occupied-link');
      fs.symlinkSync(linkDest, occupiedLink, process.platform === 'win32' ? 'junction' : 'dir');
      const existingLinkRes = runState(['backup-restore', validName, '--target', occupiedLink, '--yes'], backupMain);
      assertExit(existingLinkRes, 2);
      assertOut(existingLinkRes, 'STOP: target-exists');
      assertTrue(fs.lstatSync(occupiedLink).isSymbolicLink() && fs.readdirSync(linkDest).length === 0,
        '拒绝时不得改写符号链接目标');
      const brokenLink = path.join(restoreParent, 'broken-link');
      const brokenDest = path.join(restoreParent, 'missing-link-dest');
      fs.symlinkSync(brokenDest, brokenLink, process.platform === 'win32' ? 'junction' : 'file');
      const brokenRes = runState(['backup-restore', validName, '--target', brokenLink, '--yes', '--json'], backupMain);
      assertExit(brokenRes, 2);
      const brokenPayload = JSON.parse(brokenRes.output);
      assertTrue(brokenPayload.ok === false && brokenPayload.problems.some((line) => line.includes('目标已存在')),
        '断链目标应按 lstat 拒绝：' + JSON.stringify(brokenPayload));
      assertTrue(fs.lstatSync(brokenLink).isSymbolicLink() && !fs.existsSync(brokenDest),
        '断链目标应保持原样且不创建指向路径');

      // 父目录必须已存在（缺失拒绝且不创建任何目录/路径）。
      const missingParentTarget = path.join(restoreParent, 'missing-parent', 'nested', 'restored');
      const missingParentRes = runState(['backup-restore', validName, '--target', missingParentTarget, '--yes', '--json'], backupMain);
      assertExit(missingParentRes, 2);
      const missingParentPayload = JSON.parse(missingParentRes.output);
      assertTrue(missingParentPayload.ok === false && missingParentPayload.problems.some((line) => line.includes('父目录')),
        '父目录缺失应拒绝：' + JSON.stringify(missingParentPayload));
      assertTrue(!fs.existsSync(path.join(restoreParent, 'missing-parent')), '父目录缺失时不得创建任何目录或路径');
      // 父路径含非目录组件（<已存在普通文件>/child）：归 target-parent-missing，保持 exit 2 与固定 JSON。
      const fileParentTarget = path.join(occupiedFile, 'child');
      const fileParentRes = runState(['backup-restore', validName, '--target', fileParentTarget, '--yes', '--json'], backupMain);
      assertExit(fileParentRes, 2);
      const fileParentPayload = JSON.parse(fileParentRes.output);
      assertTrue(JSON.stringify(Object.keys(fileParentPayload).sort()) === JSON.stringify(['backup', 'files', 'ok', 'problems', 'target'])
        && fileParentPayload.ok === false && fileParentPayload.backup === validDir && fileParentPayload.target === fileParentTarget
        && fileParentPayload.problems.some((line) => line.includes('父目录')),
      '父路径含普通文件组件应归 target-parent-missing 并输出固定 JSON：' + JSON.stringify(fileParentPayload));
      assertTrue(fs.readFileSync(occupiedFile, 'utf8') === 'keep\n' && !fs.existsSync(fileParentTarget),
        '父路径含普通文件组件被拒时不得改写普通文件或创建子路径');
      // 目标位于备份目录之内：拒绝（exit 2 + 固定 JSON），不在备份源内建目标/staging。
      const backupEntriesBeforeInside = fs.readdirSync(validDir).sort();
      const insideBackupTarget = path.join(validDir, 'restored-inside');
      const insideBackupRes = runState(['backup-restore', validName, '--target', insideBackupTarget, '--yes', '--json'], backupMain);
      assertExit(insideBackupRes, 2);
      const insideBackupPayload = JSON.parse(insideBackupRes.output);
      assertTrue(JSON.stringify(Object.keys(insideBackupPayload).sort()) === JSON.stringify(['backup', 'files', 'ok', 'problems', 'target'])
        && insideBackupPayload.ok === false && insideBackupPayload.backup === validDir && insideBackupPayload.target === insideBackupTarget
        && insideBackupPayload.problems.some((line) => line.includes('备份目录之内')),
      '目标位于备份目录之内应拒绝并输出固定 JSON：' + JSON.stringify(insideBackupPayload));
      assertTrue(!fs.existsSync(insideBackupTarget) && verifyBackup(validDir).ok === true
        && fs.readdirSync(validDir).sort().join(',') === backupEntriesBeforeInside.join(','),
      '目标位于备份目录之内被拒时不得创建目标、残留 staging 或改写备份');
      const subInsideBackupTarget = path.join(validDir, 'main', 'restored-inside-sub');
      const subInsideBackupRes = runState(['backup-restore', validName, '--target', subInsideBackupTarget, '--yes', '--json'], backupMain);
      assertExit(subInsideBackupRes, 2);
      const subInsideBackupPayload = JSON.parse(subInsideBackupRes.output);
      assertTrue(subInsideBackupPayload.ok === false && subInsideBackupPayload.problems.some((line) => line.includes('备份目录之内')),
        '备份目录子目录目标应同样拒绝：' + JSON.stringify(subInsideBackupPayload));
      assertTrue(!fs.existsSync(subInsideBackupTarget) && fs.readdirSync(validDir).sort().join(',') === backupEntriesBeforeInside.join(','),
        '备份子目录目标被拒时不得创建目标、残留 staging 或改写备份');

      // 备份严格校验失败时先停（不建目标）；修好备份后重跑成功（恢复用例）。
      const corruptRestoreTarget = path.join(restoreParent, 'from-corrupt');
      const corruptRestore = runState(['backup-restore', corruptExtra, '--target', corruptRestoreTarget, '--yes', '--json'], backupMain);
      assertExit(corruptRestore, 2);
      const corruptRestorePayload = JSON.parse(corruptRestore.output);
      assertTrue(corruptRestorePayload.ok === false && corruptRestorePayload.problems.some((line) => line.includes('清单外')),
        '备份校验失败时还原应停下并报问题：' + JSON.stringify(corruptRestorePayload));
      assertTrue(!fs.existsSync(corruptRestoreTarget), '备份校验失败不得创建目标');
      fs.rmSync(path.join(corruptExtra, 'extra.txt'));
      const recoveredRestore = runState(['backup-restore', corruptExtra, '--target', corruptRestoreTarget, '--yes'], backupMain);
      assertExit(recoveredRestore, 0);
      assertOut(recoveredRestore, 'RESTORED: ' + corruptRestoreTarget);
      assertTrue(verifyBackup(corruptRestoreTarget).ok === true, '修复备份后重跑还原应成功且可复算');
      const leftoverStaging = fs.readdirSync(restoreParent).filter((name) => name.startsWith('.flow-comet-restore-'));
      assertTrue(leftoverStaging.length === 0, '失败/拒绝路径不得残留 staging：' + leftoverStaging.join(', '));
      const restoreUsage = runState(['backup-restore', validName], backupMain);
      assertExit(restoreUsage, 1);
      assertOut(restoreUsage, 'backup-restore');
    },
  },

  // ---------- 归档分支门：默认分支探测 + 实际分支（不再硬编码集成分支） ----------

  {
    name: '367 归档分支门：默认分支按远端与项目约定探测 · 本地/远端引用择优 · 判不出不猜',
    run: async (dir) => {
      const repoShape = resolveArchiveMergeBase({
        originHead: 'refs/remotes/origin/main',
        localBranches: ['dev', 'main'],
        remoteBranches: ['origin/dev', 'origin/main'],
        currentBranch: 'feat/demo',
      });
      assertTrue(repoShape.base === 'dev' && repoShape.ref === 'origin/dev', '集成分支优先取 dev，且用远端引用判合并');
      const noDev = resolveArchiveMergeBase({ originHead: 'refs/remotes/origin/main', localBranches: ['main'], remoteBranches: ['origin/main'] });
      assertTrue(noDev.base === 'main' && noDev.ref === 'origin/main', '没有 dev 时用远端默认分支');
      const noRemote = resolveArchiveMergeBase({ localBranches: ['dev'], remoteBranches: [] });
      assertTrue(noRemote.base === 'dev' && noRemote.ref === 'dev', '没有远端时用本地同名分支');
      const master = resolveArchiveMergeBase({ localBranches: ['master'], remoteBranches: [] });
      assertTrue(master.base === 'master', '老仓库的 master 也应被认成默认分支');
      const develop = resolveArchiveMergeBase({ originHead: 'origin/develop', localBranches: [], remoteBranches: ['origin/develop'] });
      assertTrue(develop.base === 'develop', '远端默认分支不是 main/dev 时按它判');
      const arbitrary = resolveArchiveMergeBase({ localBranches: ['feat/x'], currentBranch: 'feat/x' });
      assertTrue(arbitrary.base === 'feat/x', '判不出标准分支时退回当前分支（不误报）');
      assertTrue(resolveArchiveMergeBase({}) === null, '完全没有分支信息时不猜');
      assertTrue(resolveArchiveMergeBase({ currentBranch: 'HEAD' }) === null, 'detached 且无分支信息时应跳过');

      // 门只在归档节点且分支模式开启时介入：其余形态直接返回（不产生 WARN、不阻断）。
      const before = process.exitCode;
      const result = await runArchiveBranchMergeGate({ node: { id: 'open' }, state: { branchMode: true, activeChange: 'demo' } });
      const result2 = await runArchiveBranchMergeGate({ node: { id: 'archive' }, state: { branchMode: false, activeChange: 'demo' } });
      assertTrue(result === undefined && result2 === undefined, '非归档节点 / 未开分支模式时门应直接返回');
      assertTrue(process.exitCode === before, '分支门的 WARN 语义不得改退出码');
      // entry archive 分支校验拿不到分支（git 不在 PATH）时不得静默跳过：显式 WARN 点名成因
      // （ENOENT）与会话外核对指引，且保持非阻断语义（entry 照常通过）。
      writeState(dir, {
        activeChange: 'ch',
        currentNode: 'archive',
        completedNodes: [],
        evidence: {},
        verifyFailures: 0,
        executionMode: 'subagent',
        directOverride: false,
        enteredNodes: ['archive'],
        branchMode: true,
      });
      // 空目录作 PATH：即使 node 与 git 装在同一目录（如 /usr/bin）也确保找不到 git。
      const noGitBin = path.join(dir, 'no-git-bin');
      fs.mkdirSync(noGitBin, { recursive: true });
      try {
        const entryNoGit = runGuard(['entry', 'archive'], dir, { PATH: noGitBin });
        assertExit(entryNoGit, 0);
        assertOut(entryNoGit, 'WARN: 归档分支校验跳过——无法读取当前分支');
        assertOut(entryNoGit, 'ENOENT');
        assertOut(entryNoGit, '请在会话外核对当前分支为 change/ch');
        assertOut(entryNoGit, 'ENTRY OK: archive');
      } finally {
        fs.rmSync(noGitBin, { recursive: true, force: true });
      }
      // 受限沙箱（Windows ACL 令牌下 libuv 管道 stdio 被拒 EPERM）→ 文件型 stdio 回退：输出与普通调用一致。
      const repo = path.join(dir, 'git-capture');
      fs.mkdirSync(repo, { recursive: true });
      spawnSync('git', ['init', '-q'], { cwd: repo, stdio: 'ignore' });
      spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--allow-empty', '-m', 'init'], { cwd: repo, stdio: 'ignore' });
      const directBranch = runGitCapture(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: repo }).trim();
      const previousForce = process.env.FLOW_COMET_GIT_FORCE_EPERM;
      process.env.FLOW_COMET_GIT_FORCE_EPERM = '1';
      let fallbackBranch;
      try {
        fallbackBranch = runGitCapture(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: repo }).trim();
      } finally {
        if (previousForce === undefined) delete process.env.FLOW_COMET_GIT_FORCE_EPERM;
        else process.env.FLOW_COMET_GIT_FORCE_EPERM = previousForce;
      }
      assertTrue(directBranch !== '' && fallbackBranch === directBranch,
        'pipe 调用 EPERM 时应自动回退到文件型 stdio 并得到同一分支名（直接=' + directBranch + ' 回退=' + fallbackBranch + '）');
      // 共享捕获的二进制输出与非零退出语义：handback 的分叉提交文件读取走同一入口（buffer 编码），
      // check-ignore 类非零退出保留 error.status，强制 EPERM 回退与普通调用一致。
      fs.writeFileSync(path.join(repo, 'base.txt'), 'base-line\n', 'utf8');
      spawnSync('git', ['add', 'base.txt'], { cwd: repo, stdio: 'ignore' });
      spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'add base'], { cwd: repo, stdio: 'ignore' });
      const headCommit = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).stdout.trim();
      const directBytes = runGitCapture(['cat-file', '--filters', headCommit + ':base.txt'], { cwd: repo, encoding: 'buffer' });
      assertTrue(Buffer.isBuffer(directBytes) && directBytes.toString('utf8').includes('base-line'),
        '普通调用（encoding=buffer）应返回文件字节 Buffer');
      const previousForce2 = process.env.FLOW_COMET_GIT_FORCE_EPERM;
      let fallbackBytes;
      let fallbackFailureStatus;
      process.env.FLOW_COMET_GIT_FORCE_EPERM = '1';
      try {
        fallbackBytes = runGitCapture(['cat-file', '--filters', headCommit + ':base.txt'], { cwd: repo, encoding: 'buffer' });
        try {
          runGitCapture(['check-ignore', '-q', '--', 'not-ignored.txt'], { cwd: repo });
          fallbackFailureStatus = 0;
        } catch (error) {
          fallbackFailureStatus = error && error.status;
        }
      } finally {
        if (previousForce2 === undefined) delete process.env.FLOW_COMET_GIT_FORCE_EPERM;
        else process.env.FLOW_COMET_GIT_FORCE_EPERM = previousForce2;
      }
      assertTrue(Buffer.isBuffer(fallbackBytes) && fallbackBytes.equals(directBytes),
        '强制 EPERM 回退下二进制捕获应返回与普通调用逐字节一致的 Buffer（实际=' + String(fallbackBytes) + '）');
      assertTrue(fallbackFailureStatus === 1,
        '强制 EPERM 回退下非零退出应保留 error.status（期望 1，实际=' + String(fallbackFailureStatus) + '）');
      // 共享进程捕获（安装器等非 git 子进程）：普通环境保留 stdout/stderr/退出码；pipe EPERM 时
      // 文件型 stdio 回退得到同一结果，真实失败（非零退出）不被吞。
      const probeScript = "process.stdout.write('out-line\\n'); process.stderr.write('err-line\\n'); process.exit(3);";
      const directProcess = runProcessCapture(process.execPath, ['-e', probeScript], { encoding: 'utf8', timeout: 120000 });
      assertTrue(
        directProcess.status === 3 && directProcess.stdout === 'out-line\n' && directProcess.stderr === 'err-line\n' && !directProcess.error,
        '普通进程捕获应保留退出码与输出（实际 status=' + String(directProcess.status) + ' stdout=' + JSON.stringify(directProcess.stdout) + ' stderr=' + JSON.stringify(directProcess.stderr) + '）'
      );
      const previousPipeForce = process.env.FLOW_COMET_PIPE_FORCE_EPERM;
      process.env.FLOW_COMET_PIPE_FORCE_EPERM = '1';
      let fallbackProcess;
      try {
        fallbackProcess = runProcessCapture(process.execPath, ['-e', probeScript], { encoding: 'utf8', timeout: 120000 });
      } finally {
        if (previousPipeForce === undefined) delete process.env.FLOW_COMET_PIPE_FORCE_EPERM;
        else process.env.FLOW_COMET_PIPE_FORCE_EPERM = previousPipeForce;
      }
      assertTrue(
        fallbackProcess.status === 3 && fallbackProcess.stdout === 'out-line\n' && fallbackProcess.stderr === 'err-line\n' && !fallbackProcess.error,
        '强制 EPERM 回退下进程捕获应保留退出码与输出（实际 status=' + String(fallbackProcess.status) + ' stdout=' + JSON.stringify(fallbackProcess.stdout) + ' stderr=' + JSON.stringify(fallbackProcess.stderr) + '）'
      );
      // 默认 cwd 三来源：显式 cwd > FLOW_COMET_RUN_ROOT > process.cwd()（git-capture 只依赖 Node 内置，
      // 不再经 state-io 的运行根）。三条各造一个 git 工作目录与唯一标记，调用不带 cwd 时按来源命中。
      const cwdCaseRoots = {
        explicit: path.join(dir, 'capture-cwd-explicit'),
        env: path.join(dir, 'capture-cwd-env'),
        fallback: path.join(dir, 'capture-cwd-fallback'),
      };
      for (const [kind, root] of Object.entries(cwdCaseRoots)) {
        fs.mkdirSync(root, { recursive: true });
        spawnSync('git', ['init', '-q'], { cwd: root, stdio: 'ignore' });
        spawnSync('git', ['config', 'fixture.cwd', kind], { cwd: root, stdio: 'ignore' });
        fs.writeFileSync(path.join(root, 'marker.txt'), kind, 'utf8');
      }
      const processCwdProbe = "process.stdout.write(require('fs').readFileSync('marker.txt','utf8'))";
      const captureCwd = (opts) => ({
        git: runGitCapture(['config', '--get', 'fixture.cwd'], opts).trim(),
        process: runProcessCapture(process.execPath, ['-e', processCwdProbe], { encoding: 'utf8', timeout: 120000, ...opts }).stdout,
      });
      const prevRunRoot = process.env.FLOW_COMET_RUN_ROOT;
      const prevProcessCwd = process.cwd();
      let cwdResults;
      try {
        process.env.FLOW_COMET_RUN_ROOT = cwdCaseRoots.env;
        const explicitResult = captureCwd({ cwd: cwdCaseRoots.explicit });
        const envResult = captureCwd({});
        delete process.env.FLOW_COMET_RUN_ROOT;
        process.chdir(cwdCaseRoots.fallback);
        const fallbackResult = captureCwd({});
        cwdResults = { explicit: explicitResult, env: envResult, fallback: fallbackResult };
      } finally {
        process.chdir(prevProcessCwd);
        if (prevRunRoot === undefined) delete process.env.FLOW_COMET_RUN_ROOT;
        else process.env.FLOW_COMET_RUN_ROOT = prevRunRoot;
      }
      assertTrue(cwdResults.explicit.git === 'explicit' && cwdResults.explicit.process === 'explicit',
        '显式 cwd 应同时决定 runGitCapture/runProcessCapture 目录：' + JSON.stringify(cwdResults.explicit));
      assertTrue(cwdResults.env.git === 'env' && cwdResults.env.process === 'env',
        '未传 cwd 时应回退 FLOW_COMET_RUN_ROOT（runGitCapture/runProcessCapture）：' + JSON.stringify(cwdResults.env));
      assertTrue(cwdResults.fallback.git === 'fallback' && cwdResults.fallback.process === 'fallback',
        'FLOW_COMET_RUN_ROOT 缺席时默认 cwd 应回退 process.cwd()：' + JSON.stringify(cwdResults.fallback));

      // 依赖方向静态断言：生产脚本不 import test-helpers.mjs；引擎 lib 不 import 带 main() 的 CLI 入口
      // （测试夹具按显式清单排除）；git-capture.mjs 仅 Node 内置依赖；安装器静态链不加载引擎模块图。
      const readImportSpecifiers = (file) => {
        const text = fs.readFileSync(file, 'utf8');
        const specs = [];
        const stat = /^\s*(?:import|export)\s+(?:[^;]*?\s+from\s+)?['"]([^'"]+)['"]/gm;
        let match;
        while ((match = stat.exec(text)) !== null) specs.push(match[1]);
        const dyn = /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g;
        while ((match = dyn.exec(text)) !== null) specs.push(match[1]);
        return specs;
      };
      const listScriptFiles = (root) => {
        const files = [];
        const walk = (current) => {
          for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
            const full = path.join(current, entry.name);
            if (entry.isDirectory()) walk(full);
            else if (entry.isFile() && entry.name.endsWith('.mjs')) files.push(full);
          }
        };
        walk(root);
        return files;
      };
      const scriptsRoot = SCRIPTS_DIR;
      const relScript = (file) => path.relative(scriptsRoot, file).split(path.sep).join('/');
      // 测试面显式清单：依赖方向规则只约束生产面；夹具/套件是例外，集中列在这里。
      const testFaceExplicit = new Set([
        'guard-self-test.mjs',
        'system-test.mjs',
        'lib/test-helpers.mjs',
        'lib/test-fixtures.mjs',
        'lib/test-assertions.mjs',
        'lib/system-fixtures.mjs',
        'lib/text-anchor-checks.mjs',
      ]);
      const isTestFace = (rel) => testFaceExplicit.has(rel) || rel.startsWith('scenarios/') || rel.startsWith('items/');
      const scriptFiles = listScriptFiles(scriptsRoot);
      const testHelpersFile = path.join(scriptsRoot, 'lib', 'test-helpers.mjs');
      for (const file of scriptFiles) {
        const rel = relScript(file);
        if (isTestFace(rel)) continue;
        for (const spec of readImportSpecifiers(file)) {
          if (!spec.startsWith('.')) continue;
          assertTrue(path.resolve(path.dirname(file), spec) !== testHelpersFile,
            '生产脚本不得 import test-helpers.mjs：' + rel + ' → ' + spec);
        }
      }
      const cliEntryFiles = new Set();
      for (const file of scriptFiles) {
        const rel = relScript(file);
        if (rel.startsWith('lib/') || rel.startsWith('scenarios/') || rel.startsWith('items/') || isTestFace(rel)) continue;
        if (/\b(?:async\s+)?function\s+main\s*\(/.test(fs.readFileSync(file, 'utf8'))) cliEntryFiles.add(file);
      }
      assertTrue(cliEntryFiles.has(path.join(scriptsRoot, 'change-tree.mjs')) && cliEntryFiles.has(path.join(scriptsRoot, 'change-handback.mjs')),
        '依赖方向断言应识别带 main() 的 CLI 入口：' + [...cliEntryFiles].map(relScript).join(', '));
      for (const file of scriptFiles) {
        const rel = relScript(file);
        if (!rel.startsWith('lib/') || isTestFace(rel)) continue;
        for (const spec of readImportSpecifiers(file)) {
          if (!spec.startsWith('.')) continue;
          const target = path.resolve(path.dirname(file), spec);
          assertTrue(!cliEntryFiles.has(target), '引擎 lib 不得 import 带 main() 的 CLI 入口：' + rel + ' → ' + relScript(target));
        }
      }
      const gitCaptureFile = path.join(scriptsRoot, 'lib', 'git-capture.mjs');
      const gitCaptureSpecs = readImportSpecifiers(gitCaptureFile);
      const builtinSet = new Set(builtinModules);
      const nonBuiltin = gitCaptureSpecs.filter((spec) => !(spec.startsWith('node:') || builtinSet.has(spec)));
      assertTrue(gitCaptureSpecs.length > 0, 'git-capture.mjs 应含内置模块 import（断言非空防失明）');
      assertTrue(nonBuiltin.length === 0, 'git-capture.mjs 只允许 Node 内置依赖（实际非内置=' + nonBuiltin.join(', ') + '）');
      // 安装器静态链不加载引擎模块图：从 prepare-env 出发的本地闭包只允许技能包叶模块 git-capture.mjs；
      // 安装副本无仓库安装器脚本时显式出声跳过（未验证 ≠ 通过）。
      if (fs.existsSync(PREPARE_ENV)) {
        const skillRootPrefix = path.join(REPO_ROOT, '.flow-comet', 'skills') + path.sep;
        const visited = new Set();
        const installerSkillFiles = new Set();
        const pending = [PREPARE_ENV];
        while (pending.length > 0) {
          const current = pending.pop();
          if (visited.has(current)) continue;
          visited.add(current);
          for (const spec of readImportSpecifiers(current)) {
            if (!spec.startsWith('.')) continue;
            const target = path.resolve(path.dirname(current), spec);
            assertTrue(fs.existsSync(target), '安装器静态 import 目标应存在：' + current + ' → ' + spec);
            if (target.startsWith(skillRootPrefix)) installerSkillFiles.add(target);
            if (target.endsWith('.mjs')) pending.push(target);
          }
        }
        const expectedLeaf = path.join(REPO_ROOT, '.flow-comet', 'skills', 'flow-comet', 'scripts', 'lib', 'git-capture.mjs');
        const loadedRel = [...installerSkillFiles].sort().map((file) => path.relative(REPO_ROOT, file).split(path.sep).join('/'));
        assertTrue(installerSkillFiles.size === 1 && installerSkillFiles.has(expectedLeaf),
          '安装器静态链只允许加载技能包叶模块 git-capture.mjs（不加载引擎模块图），实际: ' + JSON.stringify(loadedRel));
      } else {
        console.log('SKIP: 安装器静态链断言（当前为安装副本，仓库根无 scripts/prepare-env.mjs）');
      }
    },
  },
  // ---------- 平台事实与技能册：版本 / surface 三态 / cwd 语义对照 / 节点纪律 ----------

  {
    name: '368 平台事实双锚：三平台版本与 surface 三态 · 载荷 cwd 语义对照表 · 等价面与可选面说明',
    run: () => {
      const file = path.join(SCRIPTS_DIR, '..', 'reference', 'platform-facts.md');
      const text = fs.readFileSync(file, 'utf8');
      for (const version of ['2.1.177', '0.173.0', '0.3.0-rc.1', '26.1123.92249']) {
        assertTrue(text.includes(version), '平台事实应写明实测版本 ' + version);
      }
      // 工具根证据面：dsh 的工作目录与盘符根形态是「为什么必须归一」的事实地基。
      for (const token of ['args.workdir', 'session.header.id', '/d/...', 'ENOENT', '未覆盖']) {
        assertTrue(text.includes(token), '平台事实应包含 ' + token);
      }
      // dsh 会话内 git EPERM 的归因与处置实测（受限令牌沙箱的管道 stdio 限制 + 引擎文件型 stdio 回退）。
      for (const token of ['spawnSync git EPERM', '文件型 stdio', '分支门']) {
        assertTrue(text.includes(token), '平台事实应包含 dsh git EPERM 实测事实 ' + token);
      }
      // Codex hook 通道实测事实（0.173.0）：code-mode exec 路径 / 宿主拦截报文 / 信任开关 /
      // 更正后的可触发探针形态必须保持可查。
      for (const token of ['tools.exec_command', 'Command blocked by PreToolUse hook', '--dangerously-bypass-hook-trust', '$probe']) {
        assertTrue(text.includes(token), '平台事实应包含 Codex hook 实测事实 ' + token);
      }
      // PowerShell 写探针支持面与守卫静态求值 / fail-closed 行为同源：字面量赋值（含同行分号）、
      // 安全字面量拼接与全字面量 Join-Path 可用；未解析变量/子表达式目标 fail-closed 并给字面量指引。
      for (const token of ['写探针可触发形态', '字面量赋值', '同行分号', '安全字面量拼接', '全字面量 `Join-Path`', '未解析变量', 'fail-closed', '改用字面量']) {
        assertTrue(text.includes(token), '平台事实应同步 PowerShell 写探针支持面 ' + token);
      }
      assertTrue(!text.includes('不要用 `Join-Path`/表达式等动态拼接'), '平台事实不得保留已过时的 PowerShell 动态拼接禁令表述');
      const lines = text.split('\n');
      for (const [label, expected] of [
        ['Codex 桌面端', '等价 Codex CLI 交互会话'],
        ['dsh 实验 worktree', '未启用'],
        ['Claude Code 主仓交互会话', '载荷 `cwd` 是会话/事件 cwd'],
      ]) {
        const row = lines.find((line) => line.includes(label));
        assertTrue(row !== undefined, '平台事实应有一行描述 ' + label);
        assertTrue(row.includes(expected), label + ' 的判级/事实应含 ' + expected + '：' + row);
      }
      // cwd 语义对照：三行各自独立（正确 / 恒错 / 无），缺一行口径就残缺。
      const ccRow = lines.find((line) => line.startsWith('| **Claude Code** |') && line.includes('子代理的工作目录'));
      const codexRow = lines.find((line) => line.startsWith('| **Codex** |') && line.includes('恒等于会话根'));
      const dshRow = lines.find((line) => line.startsWith('| **dsh** |') && line.includes('无'));
      assertTrue(ccRow !== undefined && ccRow.includes('正确'), 'Claude Code 的 cwd 语义应判「路径判定正确」');
      assertTrue(codexRow !== undefined && codexRow.includes('必错'), 'Codex 的 cwd 语义应判「路径判定必错」');
      assertTrue(dshRow !== undefined, 'dsh 的 cwd 语义行应在场');
      assertTrue(text.includes('身份先于路径') || text.includes('身份判据'), '应保留「身份先于路径」的口径');
      // 未覆盖项不得以「已支持」的措辞出现（三态口径的实质）。
      const desktopRow = lines.find((line) => line.includes('Codex 桌面端'));
      assertTrue(!desktopRow.includes('已支持'), '未探测的 surface 不得写成已支持');
    },
  },

  {
    name: '369 技能册口径：入口三分支与 claim 标记 · 执行册的绝对路径与共享集 · 归档册的交接边界',
    run: () => {
      const entry = fs.readFileSync(path.join(SCRIPTS_DIR, '..', 'SKILL.md'), 'utf8');
      for (const token of ['使用worktree', 'claim <change', '--root', '.claude/worktrees/<change-id>', 'handover', 'handover end']) {
        assertTrue(entry.includes(token), '入口册应写明 ' + token);
      }
      assertTrue(entry.includes('建树用脚本') || entry.includes('change-tree.mjs'), '入口册应要求用脚本建树而不是手工 git worktree add');
      assertTrue(entry.includes('先定根') || entry.includes('根'), '入口册应把定根放在执行之前');

      // 树内会话的入口分支：先判会话是否在树里，再按树自己的 state 收口（三子句各自取到它那一行再断判据——
      // 抽掉任一句，或把「空 / 已完成」写成照跑，这里就红）。
      const entryLines = entry.split(/\r?\n/);
      const entryBullet = (...tokens) => entryLines.find(
        (line) => line.startsWith('- **') && tokens.every((token) => line.includes(token)),
      );

      const treeWithState = entryBullet('树里已有 state');
      assertTrue(treeWithState !== undefined, '入口册应写明树内会话已有 state 时怎么定目标 change');
      assertTrue(treeWithState.includes('activeChange'), '树里已有 state 应用其 activeChange 定目标 change');
      assertTrue(!treeWithState.includes('停'), '已有 state 时不该停——树自己就能定出目标 change');

      const treeStaleState = entryBullet('activeChange', '为空');
      assertTrue(treeStaleState !== undefined, '入口册应写明 activeChange 为空或已完成时怎么办');
      assertTrue(treeStaleState.includes('已完成'), '该子句应覆盖「已完成」而不只是「为空」');
      assertTrue(treeStaleState.includes('停') && treeStaleState.includes('问'), 'activeChange 为空或已完成应停 / 问一次，不当成有 change');

      const treeNoState = entryBullet('树里还没有 state');
      assertTrue(treeNoState !== undefined, '入口册应写明树里还没有 state（建树后、init 前）时怎么办');
      assertTrue(treeNoState.includes('停'), '树里还没有 state 应停，不猜一个 change 接着跑');
      assertTrue(treeNoState.includes('主仓'), '该子句应指明由主仓会话完成 init');
      assertTrue(treeNoState.includes('不在树里从头 init'), '该子句应明说不在树里从头 init');

      // 三子句是入口节的判据，不能散到别处（Decision Core 之前）。
      const decisionCore = entryLines.indexOf('## Decision Core');
      assertTrue(decisionCore > 0, '入口册应有 Decision Core 一节（树内分支要落在入口节里）');
      const beforeCore = [treeWithState, treeStaleState, treeNoState].every((line) => entryLines.indexOf(line) < decisionCore);
      assertTrue(beforeCore, '树内会话的三子句应落在入口节里');

      // 定根这一步先判会话是否在树里；否则「未带 + 空闲 → 主仓」会把树内会话吞掉。
      const stepZero = entryLines.find((line) => line.startsWith('0. **先定根**'));
      assertTrue(stepZero !== undefined, '入口册的自动节点检测应有「先定根」这一步');
      assertTrue(
        stepZero.includes('树里还没有 state') && stepZero.includes('activeChange'),
        '定根要带树内 state 判据，否则未带 + 空闲会被判成在主仓跑',
      );

      // 未点名目标 change（如裸 /flow-comet）：问一次，问不到就停；绝不默认主仓正在跑的 activeChange；
      // 非交互会话把该决策报告为未决并停下。这条规则须在入口节、且定根的 Step 0 同口径。
      const bareInvocationRule = entryLines.find(
        (line) => line.startsWith('- **未点名目标 change') && line.includes('裸 `/flow-comet`'),
      );
      assertTrue(bareInvocationRule !== undefined, '入口册应写明未点名目标 change（如裸 /flow-comet）时怎么办');
      for (const token of ['上下文', '问一次', '问不到就停', '绝不默认主仓正在跑的 `activeChange`', '非交互', '未决']) {
        assertTrue(bareInvocationRule.includes(token), '未点名目标 change 规则应写明「' + token + '」');
      }
      assertTrue(
        entryLines.indexOf(bareInvocationRule) < decisionCore,
        '未点名目标 change 规则应落在入口节里（Decision Core 之前）',
      );
      assertTrue(
        stepZero.includes('未点名目标 change') && stepZero.includes('绝不默认'),
        '定根要带「未点名目标 change」的停止判据（绝不默认主仓正在跑的 change）',
      );

      // 建树遇到 seed-unconfirmed：先展示两列候选（only-in / in-and-back；差异形态另列新增 / 消失），
      // 取得用户明确确认后才可 --resume --confirm-seed；不得自行确认，非交互会话报告未决并停下。
      const seedConfirmRule = entryLines.find(
        (line) => line.includes('STOP: seed-unconfirmed') && line.includes('必须先向用户确认'),
      );
      assertTrue(seedConfirmRule !== undefined, '入口册应写明 STOP: seed-unconfirmed 停下时先向用户确认种子清单');
      for (const token of ['only-in', 'in-and-back', '新增', '消失', '明确确认', '--resume --confirm-seed', '不得自行加 `--confirm-seed`', '非交互', '未决']) {
        assertTrue(seedConfirmRule.includes(token), '种子确认规则应写明「' + token + '」');
      }
      const stageOneLine = entryLines.findIndex((line) => line.startsWith('**阶段 1（cwd = 树'));
      assertTrue(
        stageOneLine > 0 && entryLines.indexOf(seedConfirmRule) < stageOneLine,
        '种子确认规则应落在建树小节里（阶段 1 之前）',
      );
      const changeTreeText = fs.readFileSync(path.join(SCRIPTS_DIR, 'change-tree.mjs'), 'utf8');
      assertTrue(
        changeTreeText.includes('向用户展示两列候选') && changeTreeText.includes('明确确认'),
        '建树脚本的 seed-unconfirmed 恢复指引应要求向用户展示两列候选并取得明确确认',
      );

      const execute = fs.readFileSync(path.join(SCRIPTS_DIR, '..', '..', 'flow-comet-execute', 'SKILL.md'), 'utf8');
      for (const token of ['绝对路径', '树内引擎副本', 'write_files', '不扩节点白名单']) {
        assertTrue(execute.includes(token), '执行册应写明 ' + token);
      }
      assertTrue(execute.includes('多根与工作树'), '执行册应有「多根与工作树」一节');

      // B2 多根规则唯一权威 = 入口册：入口补全绝对路径/目标根、write_files 互斥与 noCommit 覆盖链；
      // execute / subagent-execute 只留短指针（保留标题与既有 token），不得再整段复述。
      for (const token of ['绝对路径 + 目标根', '`write_files` 互斥是并行趟的硬前置', '原生子代理不自动建树', '零提交资格（`noCommit`）']) {
        assertTrue(entry.includes(token), '入口册应承载多根规则权威判据: ' + token);
      }
      assertTrue(execute.includes('入口册「入口三分支与工作树」为唯一权威'), '执行册的多根段应指向入口册唯一权威');
      assertTrue(!execute.includes('同一趟里任意两个 pending 任务的 `write_files` 不得重叠'), '执行册不得整段复述 write_files 互斥规则');

      const subagent = fs.readFileSync(path.join(SCRIPTS_DIR, '..', '..', 'flow-comet-subagent-execute', 'SKILL.md'), 'utf8');
      for (const token of ['workdir', '树内引擎副本', 'write_files']) {
        assertTrue(subagent.includes(token), '并行执行册应写明 ' + token);
      }
      assertTrue(subagent.includes('多根与工作树'), '并行执行册应有「多根与工作树」一节');
      assertTrue(subagent.includes('入口册「入口三分支与工作树」为唯一权威'), '并行执行册的多根段应指向入口册唯一权威');
      assertTrue(!subagent.includes('同一趟里任意两个并行任务的 `write_files` 不得重叠'), '并行执行册不得整段复述 write_files 互斥规则');

      const archive = fs.readFileSync(path.join(SCRIPTS_DIR, '..', '..', 'flow-comet-archive', 'SKILL.md'), 'utf8');
      for (const token of ['handback', '.seed/', 'KNOWN-ISSUES.md', 'change-handback.mjs', 'remove-tree']) {
        assertTrue(archive.includes(token), '归档册应写明 ' + token);
      }
      assertTrue(archive.includes('排除 .seed') || archive.includes('排除 `.seed/`'), '归档册应写明交接复制排除种子快照');
    },
  },

  {
    name: '370 公开文档双语锚：根/树/交接在行为页、排障页、节点页与首页两侧同源',
    run: () => {
      const pairs = [
        ['docs/USAGE.md', 'Change roots and worktrees'],
        ['docs/USAGE-zh.md', 'change 根与工作树'],
        ['docs/MECHANISM.md', 'Change roots and worktrees'],
        ['docs/MECHANISM-zh.md', 'change 根与工作树'],
        ['docs/TROUBLESHOOTING.md', 'Worktrees and handover'],
        ['docs/TROUBLESHOOTING-zh.md', '工作树与交接'],
        ['docs/NODES.md', 'The change root'],
        ['docs/NODES-zh.md', 'change 根'],
      ];
      // 公开文档面整组缺席（安装副本形态：副本只带技能树，不带仓库的 docs/ 页）——与 371 同口径：
      // 跳过并把「未覆盖」说清楚，不把缺席判成失败，也不静默通过。
      const present = pairs.filter(([rel]) => fs.existsSync(path.join(REPO_ROOT, ...rel.split('/'))));
      if (present.length === 0) {
        console.error('SKIP: 公开文档整组缺席（安装副本形态：本检出无 docs/ 页）——未覆盖，不是通过');
        return;
      }
      for (const [rel, heading] of pairs) {
        const file = path.join(REPO_ROOT, ...rel.split('/'));
        assertTrue(fs.existsSync(file), '公开文档应在场: ' + rel);
        const text = fs.readFileSync(file, 'utf8');
        assertTrue(text.includes(heading), rel + ' 应含小节「' + heading + '」');
      }
      const zhTrouble = fs.readFileSync(path.join(REPO_ROOT, 'docs', 'TROUBLESHOOTING-zh.md'), 'utf8');
      for (const token of ['claim <change> --root', 'backup-prune', 'FLOW_COMET_BACKUP_MAX_COUNT', 'change-tree.mjs']) {
        assertTrue(zhTrouble.includes(token), '排障页应可照着处理：缺 ' + token);
      }
      const enTrouble = fs.readFileSync(path.join(REPO_ROOT, 'docs', 'TROUBLESHOOTING.md'), 'utf8');
      for (const token of ['claim <change> --root', 'backup-prune', 'change-tree.mjs']) {
        assertTrue(enTrouble.includes(token), '英文排障页应与中文同源：缺 ' + token);
      }
      // marker 的教法语义锚（两侧同源取同一判据）：声明是「随真实 Bash 调用携带的一行注释」，
      // 不是写进回复文本——正面写法必须在场，且凡把 claim 与「回复」写在同一行的表述都必须带着
      // 否定判据（抽掉「不算」/「does not count」，或改教成写进回复即声明，这里就红）。
      const claimTeaching = [
        ['docs/TROUBLESHOOTING-zh.md', zhTrouble, ['Bash 调用里的一行注释', '随真实工具调用携带'], '写进回复文本不算'],
        ['docs/TROUBLESHOOTING.md', enTrouble, ['as a comment line inside a Bash call', 'carried by a real tool call'], 'writing it into the reply does not count'],
      ];
      for (const [rel, text, carriedByBash, replyDisavowal] of claimTeaching) {
        for (const token of carriedByBash) {
          assertTrue(text.includes(token), rel + ' 应教「声明是随真实 Bash 调用携带的一行注释」：缺「' + token + '」');
        }
        const replyLines = text.split('\n').filter(
          (line) => line.includes('claim <change>') && (line.includes('回复') || line.includes('reply')),
        );
        assertTrue(replyLines.length > 0, rel + ' 的 claim 说明应点明「写进回复不算」这一反例');
        for (const line of replyLines) {
          assertTrue(line.includes(replyDisavowal), rel + ' 不得把 claim 教成写进回复即声明：涉及回复的那句应写明「' + replyDisavowal + '」');
        }
      }
      for (const [rel, tokens] of [
        ['README.md', ['in the entry line that it should run in a worktree', 'same request in plain words']],
        ['README-zh.md', ['使用worktree']],
      ]) {
        const text = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
        for (const token of tokens) {
          assertTrue(text.includes(token), rel + ' 应给出用树的入口写法：缺 ' + token);
        }
      }
    },
  },

  {
    name: '371 维护记录面：多根形态与「每根单活动」的边界在维护文档里可查（维护者检出）',
    run: () => {
      const files = ['docs/internal/WORKING-METHOD.md', 'docs/internal/ARCHITECTURE.md'];
      const present = files.filter((rel) => fs.existsSync(path.join(REPO_ROOT, ...rel.split('/'))));
      if (present.length === 0) {
        console.error('SKIP: 维护者文档整组缺席（CI 全新检出 / 安装副本形态）——未覆盖，不是通过');
        return;
      }
      for (const rel of present) {
        const text = fs.readFileSync(path.join(REPO_ROOT, ...rel.split('/')), 'utf8');
        assertTrue(text.includes('每根单活动'), rel + ' 应写清单活动的作用域是每个根');
        assertTrue(text.includes('#123'), rel + ' 应把并行 change 政策指回待定项');
      }
    },
  },
  // ---------- 入口 marker 的写出口：声明才落盘，声明不了就停（claim 的键是会话 id） ----------

  {
    name: '372 入口 marker 写出口：声明才落盘 · 无声明零写入 · 缺会话 id 与相对根拦 · 换 change 与交接相位拦',
    run: (dir) => {
      const tree = makeWorld(dir);
      const claimsDir = path.join(dir, '.flow-comet', 'claims');
      const claimFileFor = (id) => path.join(claimsDir, id + '.json');
      const bash = (command, sessionId) => runHook(['before_tool'], dir, {
        ...(sessionId === null || sessionId === undefined ? {} : { session_id: sessionId }),
        tool_name: 'Bash',
        tool_input: { command },
      });

      // ① 声明在场：claim 落到会话根的运行时目录，内容是本会话的目标 change 与允许写根。
      const declared = bash('claim tree-ch --root "' + tree + '"', 'sess-new');
      assertExit(declared, 0);
      assertOut(declared, 'CLAIM:');
      assertTrue(fs.existsSync(claimFileFor('sess-new')), '声明之后应有 claim 文件');
      const stored = JSON.parse(fs.readFileSync(claimFileFor('sess-new'), 'utf8'));
      assertTrue(stored.change === 'tree-ch', 'claim 应记下目标 change');
      assertTrue(sameRootPath(stored.root, tree), 'claim 应记下允许写根');
      assertTrue(stored.phase === 'tree', '入口声明写的是阶段 1 的相位');

      // ② 没有声明：零写入、零输出（说明书里出现 marker 字样不等于声明）。
      const plain = bash('printf x > "' + posix(path.join(dir, 'notes.md')) + '"', 'sess-plain');
      assertTrue(!fs.existsSync(claimFileFor('sess-plain')), '没有 marker 的调用不得写 claim');
      assertNotOut(plain, 'CLAIM:');
      const looked = bash('grep -n claim .specs/LESSONS.md', 'sess-look');
      assertTrue(!fs.existsSync(claimFileFor('sess-look')), '只读命令里的字样不得被当成声明');

      // ③ 拿不到会话 id：claim 以它作文件名，写不出来就停并点名。
      const noSession = bash('claim tree-ch --root "' + tree + '"', null);
      assertExit(noSession, 2);
      assertOut(noSession, 'BLOCKED');
      assertOut(noSession, '会话 id');

      // ④ 根不是绝对路径：不允许按会话根或 cwd 猜。
      const relativeRoot = bash('claim tree-ch --root ./here', 'sess-rel');
      assertExit(relativeRoot, 2);
      assertOut(relativeRoot, '绝对路径');

      // ⑤ 一个会话只做一个 change：已绑定别的 change 时停下并给出继续用哪个。
      const otherChange = bash('claim other-ch --root "' + tree + '"', 'sess-new');
      assertExit(otherChange, 2);
      assertOut(otherChange, '已绑定 change');
      assertOut(otherChange, 'tree-ch');

      // ⑥ 交接相位不得被入口声明退回阶段 1：先结束交接，再重新声明。
      writeClaimFile(dir, 'sess-hand', claimBody('tree-ch', dir, { phase: 'handover' }));
      const phaseBack = bash('claim tree-ch --root "' + tree + '"', 'sess-hand');
      assertExit(phaseBack, 2);
      assertOut(phaseBack, '交接相位');
      assertOut(phaseBack, 'handover end');
    },
  },

  {
    name: '373 交接 marker 端到端：begin 抢锁并切相位 · 持有者共享集放行/非共享拦 · 他人被拦 · 过期锁可接管 · end 清锁清 claim',
    run: (dir) => {
      const tree = makeWorld(dir);
      const lockFile = path.join(dir, '.flow-comet', 'handover.lock');
      const claimFile = path.join(dir, '.flow-comet', 'claims', 'sess-b.json');
      const write = (sessionId, target) => runHook(['before_tool'], dir, { session_id: sessionId, tool_name: 'Write', tool_input: { file_path: target } });
      const bash = (command, sessionId) => runHook(['before_tool'], dir, { session_id: sessionId, tool_name: 'Bash', tool_input: { command } });

      // ① 交接未开始时：共享文件仍按节点白名单判（交接口不是常开放行）。
      writeClaimFile(dir, 'sess-b', claimBody('tree-ch', tree));
      const aBefore = write('sess-a', path.join(dir, 'CONTEXT.md'));
      assertExit(aBefore, 2);
      assertOut(aBefore, '不允许写入');
      assertNotOut(aBefore, '交接进行中');
      // 阶段 1 的会话写主仓是根外（与共享集无关）：交接口只在交接模式里存在。
      const bBefore = write('sess-b', path.join(dir, 'CONTEXT.md'));
      assertExit(bBefore, 2);
      assertOut(bBefore, '允许写根');

      // ② begin：锁落交接目标根、claim 相位切到 handover；两项事实都要在输出里可见。
      const begun = bash('handover begin --root "' + dir + '"', 'sess-b');
      assertExit(begun, 0);
      assertOut(begun, '已开始交接');
      assertTrue(fs.existsSync(lockFile), '交接锁应落在交接目标根');
      const lock = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
      assertTrue(lock.sessionId === 'sess-b' && lock.change === 'tree-ch', '锁应记下持有者与 change');
      const claim = JSON.parse(fs.readFileSync(claimFile, 'utf8'));
      assertTrue(claim.phase === 'handover', '交接中 claim 的相位应切换');
      assertTrue(sameRootPath(claim.root, dir), '交接中允许写根应是交接目标根');

      // ③ 锁在场：持有者写共享集放行（这是交接模式判据的放行面，不是白名单放宽），非共享写仍按节点白名单拦；
      // 归属由会话 id 判，别的会话写共享集被拦且报文点名持有者与到期时刻。
      const holderShared = write('sess-b', path.join(dir, '.specs', 'LESSONS.md'));
      assertExit(holderShared, 0);
      assertOut(holderShared, 'workflow-hook-guard-ok');
      const holderSource = write('sess-b', path.join(dir, 'src', 'z.mjs'));
      assertExit(holderSource, 2);
      assertOut(holderSource, '不允许写入');
      const otherShared = write('sess-a', path.join(dir, '.specs', 'LESSONS.md'));
      assertExit(otherShared, 2);
      assertOut(otherShared, '交接进行中');
      assertOut(otherShared, 'sess-b');
      assertOut(otherShared, 'expiresAt');
      assertOut(otherShared, '接管');
      // 持有者命中共享写之后锁仍有效（活动窗口按命中续期），没有被自己判成死锁。
      const renewed = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
      assertTrue(renewed.sessionId === 'sess-b', '持有人自己的共享写不得改变锁的归属');

      // ④ 过期锁可被接管：另一个会话 begin 后锁记新持有者（不静默丢归属、也不并发覆盖）。
      writeLockFile(dir, { ...JSON.parse(fs.readFileSync(lockFile, 'utf8')), expiresAt: stamp(-1000) });
      writeClaimFile(dir, 'sess-c', claimBody('other-ch', dir));
      const contend = bash('handover begin --root "' + dir + '"', 'sess-c');
      assertExit(contend, 0);
      assertOut(contend, '已开始交接');
      const takenOver = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
      assertTrue(takenOver.sessionId === 'sess-c', '接管后锁应记新持有者，实际 ' + takenOver.sessionId);
      assertTrue(takenOver.change === 'other-ch', '接管后锁应记新持有者的 change');

      // ⑤ end：清锁清 claim；之后共享写回到节点白名单判（不再有人独占）。
      const ended = bash('handover end --root "' + dir + '"', 'sess-c');
      assertExit(ended, 0);
      assertOut(ended, '已结束交接');
      assertTrue(!fs.existsSync(lockFile), '结束时锁应被清掉');
      assertTrue(!fs.existsSync(path.join(dir, '.flow-comet', 'claims', 'sess-c.json')), '结束时本会话的 claim 应被清掉');
      assertTrue(fs.existsSync(claimFile), '别的会话的 claim 不归本会话清理（各清各的）');
      const afterEnd = write('sess-a', path.join(dir, 'CONTEXT.md'));
      assertExit(afterEnd, 2);
      assertOut(afterEnd, '不允许写入');
      assertNotOut(afterEnd, '交接进行中');

      // ⑥ 没有 claim 的会话不能开始交接（归属无从谈起）。
      const noClaim = bash('handover begin --root "' + dir + '"', 'sess-z');
      assertExit(noClaim, 2);
      assertOut(noClaim, 'claim');
      assertTrue(!fs.existsSync(path.join(dir, '.flow-comet', 'claims', 'sess-z.json')), '交接 marker 不得替会话创建 claim');
    },
  },
  // ---------- marker 只认命令行文本：写文档的 heredoc 正文不是声明 ----------

  {
    name: '374 marker 只认命令行文本：heredoc 文档正文里的 marker 不算声明 · 命令行注释里的 marker 仍算',
    run: (dir) => {
      const tree = makeWorld(dir);
      const claimsDir = path.join(dir, '.flow-comet', 'claims');
      const lockFile = path.join(dir, '.flow-comet', 'handover.lock');
      const bash = (command, sessionId) => runHook(['before_tool'], dir, { session_id: sessionId, tool_name: 'Bash', tool_input: { command } });

      // ① 反例：heredoc 正文里出现未加引号的 marker 行（写交接文档的常见形态）。
      //    正文是**被写入的文本**，不是这次调用的声明——按它写 claim / 建锁等于让一份说明书改会话归属。
      const heredoc = [
        "cat > docs/handoff.md <<'EOF'",
        '# claim doc-ch --root "' + tree + '"',
        'handover begin --root "' + dir + '"',
        'EOF',
      ].join('\n');
      const innocent = bash(heredoc, 'sess-doc');
      assertTrue(!fs.existsSync(path.join(claimsDir, 'sess-doc.json')), 'heredoc 正文里的 marker 不得写 claim');
      assertTrue(!fs.existsSync(lockFile), 'heredoc 正文里的 marker 不得建交接锁');
      assertNotOut(innocent, 'CLAIM:');
      assertNotOut(innocent, '已开始交接');

      // ② 正例：命令行注释里的 marker 仍算声明（入口回复里照抄进来的形态）。
      const commented = bash('echo ok # claim tree-ch --root "' + tree + '"', 'sess-note');
      assertExit(commented, 0);
      assertOut(commented, 'CLAIM:');
      const noteClaim = JSON.parse(fs.readFileSync(path.join(claimsDir, 'sess-note.json'), 'utf8'));
      assertTrue(noteClaim.change === 'tree-ch', '注释行里的 marker 应声明正确的 change');
      assertTrue(sameRootPath(noteClaim.root, tree), '注释行里的 marker 应声明正确的根');
    },
  },
];
