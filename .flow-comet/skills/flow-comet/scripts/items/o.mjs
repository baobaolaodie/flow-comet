// items/o.mjs — O 组条目（变更级工作树 / 会话 claim / 交接锁 / 收尾交接 / 提示面 / 桥接工具根）
//
// 数据层约定：本文件只承载条目数据（`export const ENTRIES = [...]`，计数派生按此聚合，见
// lib/count-derivation.mjs）；夹具一律从 lib/system-fixtures.mjs 取，组文件之间零 import。
//
// 组界：O 组接在 N 组之后（序列继续分区）。这一组是**系统级**条目：每条都跑真实命令序列
// （change-tree / change-handback / workflow-state / workflow-guard / comet-hook-guard），
// 夹具只铺前提（git 仓库与工作树、树内 state 与协议副本、claim / 交接锁文件、备份目录）。
//
// 覆盖面：消费侧（夹具造 claim / 锁 → 真跑守卫、状态命令、备份清理）与写入口（命令里带
// 入口 claim / handover marker → 守卫按平台会话 id 落盘 claim / 抢放交接锁）都在本组条目的
// 真实序列里；交接锁的归属只看会话 id（pid / host 只作诊断），同会话在任何可判态都能继续与
// end 清锁，他人有效持有要停，过期可由本会话 begin 接管——这些语义只在 O3 / O11 断言。

import fs from 'fs';
import path from 'path';
import { createHash } from 'crypto';
import { pathToFileURL } from 'url';
import { assertExit, assertNotOut, assertOut, assertTrue, copyTreePortable, runHook, writeFile, writeState } from '../lib/test-helpers.mjs';
import {
  CHANGE_ID,
  CHANGE_TREE_SCRIPT,
  HANDBACK_CHANGELOG_BASE,
  HANDBACK_CONTEXT_BASE,
  HANDBACK_LESSONS_BASE,
  HANDBACK_SCRIPT,
  REPO_ROOT,
  STATE_SCRIPT,
  applyDistributionSurface,
  claimPathFor,
  claimRecord,
  commitAll,
  createChangeTree,
  fakeInstallerEnv,
  forcedGitEnv,
  gitRun,
  handoverLockPath,
  handoverLockRecord,
  initRepo,
  readStateFile,
  runCli,
  runHookGuard,
  treePathFor,
  treeScriptPath,
  writeBackupDirs,
  writeChangeArtifactDir,
  writeClaimRecord,
  writeFakeInstaller,
  writeGitEpermPreload,
  writeGuardProtocol,
  writeHandoverLock,
  writeHandbackScenario,
  writePlatformProtocol,
  writeTreeProject,
  writeTreeState,
} from '../lib/system-fixtures.mjs';

// 树内命令的环境：运行根由进程 cwd 决定（不继承运行根变量），协议由树内副本决定（不继承外部值）。
const TREE_ENV = { FLOW_COMET_RUN_ROOT: '', FLOW_COMET_PROTOCOL: '' };

// 命令输出的 JSON 块解析（命令行尾巴的提示行不进 JSON：提示行刻意不含花括号）。
function parseCommandJson(res) {
  const start = res.output.indexOf('{');
  const end = res.output.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('命令输出缺少 JSON 块：\n' + res.output);
  return JSON.parse(res.output.slice(start, end + 1));
}

function readText(file) {
  return fs.readFileSync(file, 'utf8');
}

function listTmpFiles(root) {
  const found = [];
  const walk = (current) => {
    let entries;
    try { entries = fs.readdirSync(current, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name.endsWith('.tmp')) found.push(full);
    }
  };
  walk(root);
  return found;
}

// 收尾交接测试预载：让主仓 `.specs/` 直接子文件的原子写 rename 像被并发写者占住一样失败
// （EPERM；eio 模式用 EIO 验证非并发错误不被吞）。只经测试的 NODE_OPTIONS=--require 注入——
// 生产代码不认识这些变量，默认不加载。once 让每个目标文件首次 rename 失败一次，always 每次失败；
// 可选 TARGET 把失败限定到一个文件名（验证「前一面已写、后一面停手」的半合并恢复）。
function writeHandbackRenameFailPreload(dir) {
  const file = path.join(dir, 'handback-rename-fail-preload.cjs');
  fs.writeFileSync(file, [
    "const fs = require('fs');",
    "const path = require('path');",
    "const mode = process.env.FLOW_COMET_HANDBACK_TEST_RENAME_FAIL;",
    "const scopeDir = process.env.FLOW_COMET_HANDBACK_TEST_RENAME_DIR || '';",
    "const targetBase = process.env.FLOW_COMET_HANDBACK_TEST_RENAME_TARGET || '';",
    "const logFile = process.env.FLOW_COMET_HANDBACK_TEST_RENAME_LOG || '';",
    "if (mode === 'once' || mode === 'always' || mode === 'eio') {",
    "  const failed = new Set();",
    "  const originalRename = fs.promises.rename;",
    "  fs.promises.rename = async function (oldPath, newPath) {",
    "    const resolved = path.resolve(String(newPath));",
    "    const base = path.basename(resolved);",
    "    const sameDir = scopeDir === '' || path.dirname(resolved) === path.resolve(scopeDir);",
    "    if (!sameDir || (targetBase !== '' && base !== targetBase)) return originalRename.call(this, oldPath, newPath);",
    "    if (mode === 'once' && failed.has(resolved)) return originalRename.call(this, oldPath, newPath);",
    "    failed.add(resolved);",
    "    if (logFile !== '') fs.appendFileSync(logFile, base + '\\n');",
    "    const code = mode === 'eio' ? 'EIO' : 'EPERM';",
    "    const prefix = mode === 'eio' ? 'EIO: i/o error' : 'EPERM: operation not permitted';",
    "    const error = new Error(prefix + \", rename '\" + String(oldPath) + \"' -> '\" + String(newPath) + \"'\");",
    "    error.code = code;",
    "    error.syscall = 'rename';",
    "    error.path = String(oldPath);",
    "    error.dest = String(newPath);",
    "    throw error;",
    "  };",
    "}",
    "",
  ].join('\n'), 'utf8');
  return file;
}

function handbackRenameFailEnv(preloadFile, extras = {}) {
  return {
    NODE_OPTIONS: '--require ' + JSON.stringify(preloadFile.split('\\').join('/')),
    ...extras,
  };
}

// backup-restore 测试预载：让 staging → 目标 的同步 rename 抛 EIO（验证失败清理 staging、目标不出现、退出码 1）。
function writeRestoreRenameFailPreload(dir) {
  const file = path.join(dir, 'restore-rename-fail-preload.cjs');
  fs.writeFileSync(file, [
    "const fs = require('fs');",
    "const path = require('path');",
    "const { syncBuiltinESMExports } = require('module');",
    "const mode = process.env.FLOW_COMET_RESTORE_TEST_RENAME_FAIL;",
    "const targetBase = process.env.FLOW_COMET_RESTORE_TEST_TARGET || '';",
    "if (mode === 'eio') {",
    "  const original = fs.renameSync;",
    "  fs.renameSync = function (oldPath, newPath) {",
    "    if (targetBase !== '' && path.basename(path.resolve(String(newPath))) === targetBase) {",
    "      const error = new Error('EIO: i/o error, rename ' + String(oldPath) + ' -> ' + String(newPath));",
    "      error.code = 'EIO'; error.syscall = 'rename'; error.path = String(oldPath); error.dest = String(newPath);",
    "      throw error;",
    "    }",
    "    return original.apply(this, arguments);",
    "  };",
    "  syncBuiltinESMExports();",
    "}",
    "",
  ].join('\n'), 'utf8');
  return file;
}

// 建树夹具安装器：铺技能入口 / 引擎副本 / 协议 / hook / rules，不自带 flow-kit——模拟受限或离线会话里
// 安装器的 flow-kit 克隆失败（仅告警、不阻断安装器其余职责），由建树侧决定模板从哪来。
function writeFlowKitCloneFailInstaller(projectRoot) {
  writeFile(projectRoot, 'scripts/prepare-env.mjs', [
    "import fs from 'node:fs';",
    "import path from 'node:path';",
    "import { execFileSync } from 'node:child_process';",
    "const argv = process.argv.slice(2);",
    "const target = argv[argv.indexOf('--target') + 1];",
    "const platform = argv[argv.indexOf('--platform') + 1] || 'claude-code';",
    "if (!target || platform !== 'claude-code') { console.error('夹具安装器缺 --target 或平台不支持'); process.exit(1); }",
    "const skill = path.join(target, '.claude', 'skills', 'flow-comet');",
    "fs.mkdirSync(path.join(skill, 'scripts'), { recursive: true });",
    "fs.mkdirSync(path.join(skill, 'reference'), { recursive: true });",
    "fs.writeFileSync(path.join(skill, 'SKILL.md'), '# flow-comet\\n');",
    "fs.writeFileSync(path.join(skill, 'scripts', 'workflow-state.mjs'), '// engine copy\\n');",
    "fs.writeFileSync(path.join(skill, 'reference', 'workflow-protocol.json'), '{\"schemaVersion\":1,\"nodes\":[{\"id\":\"open\"}]}');",
    "if (!fs.existsSync(path.join(target, 'flow-kit'))) {",
    "  try {",
    "    execFileSync('git', ['clone', path.join(path.dirname(target), 'missing-flow-kit-upstream'), path.join(target, 'flow-kit')], { stdio: 'ignore', timeout: 5000 });",
    "  } catch (err) {",
    "    console.log('warn: flow-kit 自动获取失败（' + String(err.message).split('\\n')[0] + '）');",
    "  }",
    "}",
    "fs.mkdirSync(path.join(target, '.claude', 'rules'), { recursive: true });",
    "fs.writeFileSync(path.join(target, '.claude', 'settings.local.json'), JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: 'node comet-hook-guard.mjs before_tool' }] }] } }));",
    "fs.writeFileSync(path.join(target, '.claude', 'rules', 'flow-comet-orchestration.md'), '# rules\\n');",
  ].join('\n'));
}

// 跟踪 .specs 项目的收尾交接夹具（种子快照只收被忽略面；缺面时用 git 分叉提交取 base）。
function writeTrackedHandbackScenario(baseDir, change, archiveName, baseFiles = {}) {
  const main = path.join(baseDir, 'main');
  const tree = path.join(baseDir, 'tree');
  const contextBase = '# CONTEXT\n\n| 术语 | 定义 |\n|---|---|\n| alpha | one |\n';
  const lessonsBase = '# LESSONS\n\n### L-001 · [proc] 第一条\n第一条正文\n\n### L-002 · [proc] 第二条\n第二条正文\n\n';
  const changelogBase = '# CHANGELOG\n\n| 日期 | 变更 | 摘要 | PR | L-NNN |\n|---|---|---|---|---|\n| 2026-01-01 | 基线 | 基线行 | — | — |\n';
  writeFile(main, '.gitignore', '.flow-comet/\n');
  writeFile(main, '.specs/CONTEXT.md', contextBase);
  writeFile(main, '.specs/LESSONS.md', lessonsBase);
  writeFile(main, '.specs/CHANGELOG.md', changelogBase);
  writeFile(main, '.flow-comet/change-seed-list.json', JSON.stringify({ 'only-in': [], 'in-and-back': [] }, null, 2) + '\n');
  for (const [rel, text] of Object.entries(baseFiles)) writeFile(main, rel, text);
  initRepo(main, 'dev');
  gitRun(main, ['config', 'core.autocrlf', 'false']);
  commitAll(main, 'base');
  gitRun(main, ['worktree', 'add', '-q', '-b', 'change/' + change, tree]);
  writeFile(main, '.specs/CONTEXT.md', contextBase + '| mainterm | 主仓后来加的术语 |\n');
  writeFile(main, '.specs/LESSONS.md', lessonsBase + '### L-003 · [proc] 主仓后来加的条目\n主仓正文\n\n');
  writeFile(main, '.specs/CHANGELOG.md', changelogBase + '| 2026-12-13 | ahead | 主仓行 | — | — |\n');
  commitAll(main, 'main-ahead');
  writeTreeState(tree, { activeChange: null, status: 'completed' });
  writeFile(tree, '.specs/archive/' + archiveName + '/SUMMARY.md', '# SUMMARY\n\n树内交接\n');
  writeFile(tree, '.specs/archive/' + archiveName + '/.seed/docs/local-note.md', '只带进的种子条目\n');
  writeFile(tree, '.specs/CONTEXT.md', contextBase + '| treeterm | 树术语 |\n');
  writeFile(tree, '.specs/LESSONS.md', lessonsBase + '### L-003 · [proc] 树条目\n树正文\n\n');
  writeFile(tree, '.specs/CHANGELOG.md', changelogBase + '| 2026-12-14 | demo | 树行 | — | — |\n');
  return { main, tree };
}

// 自定义分支前缀的收尾交接夹具：树分支按 feat/<id> 建（验证跟进命令带上有效前缀）。
function writePrefixedHandbackScenario(baseDir, change, branchPrefix) {
  const main = path.join(baseDir, 'prefixed-main');
  const tree = path.join(baseDir, 'prefixed-tree');
  const archiveName = '2026-12-14-' + change;
  writeFile(main, '.gitignore', '.specs/\n.flow-comet/\n');
  writeFile(main, '.specs/CONTEXT.md', HANDBACK_CONTEXT_BASE);
  writeFile(main, '.specs/LESSONS.md', HANDBACK_LESSONS_BASE);
  writeFile(main, '.specs/CHANGELOG.md', HANDBACK_CHANGELOG_BASE);
  writeFile(main, '.flow-comet/change-seed-list.json', JSON.stringify({ 'only-in': [], 'in-and-back': [] }, null, 2) + '\n');
  initRepo(main, 'dev');
  commitAll(main, 'base');
  gitRun(main, ['worktree', 'add', '-q', '-b', branchPrefix + change, tree]);
  writeTreeState(tree, { activeChange: null, status: 'completed' });
  const seedDir = path.join(tree, '.specs', 'archive', archiveName, '.seed');
  writeFile(seedDir, '.specs/CONTEXT.md', HANDBACK_CONTEXT_BASE);
  writeFile(seedDir, '.specs/LESSONS.md', HANDBACK_LESSONS_BASE);
  writeFile(seedDir, '.specs/CHANGELOG.md', HANDBACK_CHANGELOG_BASE);
  writeFile(tree, '.specs/archive/' + archiveName + '/SUMMARY.md', '# SUMMARY\n\n树内交接\n');
  writeFile(tree, '.specs/archive/' + archiveName + '/KNOWN-ISSUES.md', '# KNOWN-ISSUES\n\n无\n');
  writeFile(tree, '.specs/CONTEXT.md', HANDBACK_CONTEXT_BASE + '| treeterm | 树术语 |\n');
  writeFile(tree, '.specs/LESSONS.md', HANDBACK_LESSONS_BASE);
  writeFile(tree, '.specs/CHANGELOG.md', HANDBACK_CHANGELOG_BASE);
  return { main, tree, change, archiveName, seedDir };
}

function runStateIn(root, args, env = {}) {
  return runCli(treeScriptPath(root, 'workflow-state.mjs'), args, root, { ...TREE_ENV, ...env });
}

const RAW_ENTRIES = [
  // ---------- O. 变更级工作树 / 收尾交接 / 提示面 ----------

  {
    name: 'O1 树生命周期：建树 → 树内 init/status/next → 删树三态（未跑完 / 未确认 / 确认）',
    run: (dir) => {
      const project = path.join(dir, 'project');
      writeTreeProject(project);
      const created = createChangeTree(project);
      assertExit(created.res, 0);
      assertOut(created.res, 'CREATE: ' + CHANGE_ID + '（created）');
      assertOut(created.res, 'BRANCH: change/' + CHANGE_ID);
      assertOut(created.res, 'INSTALL: ok');
      assertNotOut(created.res, 'INSTALL WARN:');
      assertOut(created.res, 'SEED: 1 带进并带回');
      assertOut(created.res, 'INIT: cwd=' + created.treePath);
      assertTrue(created.res.output.includes('--branch-prefix change/'), '建树输出的 init 命令缺同源分支前缀：\n' + created.res.output);
      assertTrue(created.res.output.includes('CLAIM: claim ' + CHANGE_ID + ' --root'), '建树输出缺可照抄的 claim 声明：\n' + created.res.output);
      assertTrue(fs.existsSync(created.treePath), '树目录未创建');
      assertTrue(!fs.existsSync(path.join(project, '.flow-comet', 'flow-comet-state.json')), '建树不应改主仓 state');

      // 树内命令：树内副本 + 树内协议 + cwd=树（与建树打印的命令形态同源）。
      const init = runStateIn(created.treePath, ['init', CHANGE_ID, '--branch-prefix', 'change/']);
      assertExit(init, 0);
      assertOut(init, 'Initialized: ' + CHANGE_ID);
      assertOut(init, 'BRANCH: change/' + CHANGE_ID);
      assertOut(init, 'NODE: open');
      // 建树后的首跑只有 .seed 种子快照：不是已有进度，不得触发同 id 重跑 WARN，也不打印旧的种子提示。
      assertNotOut(init, 'WARN: change ' + CHANGE_ID + ' 已存在');
      assertNotOut(init, '只有种子快照');
      const rerunInit = runStateIn(created.treePath, ['init', CHANGE_ID, '--branch-prefix', 'change/']);
      assertExit(rerunInit, 0);
      assertOut(rerunInit, 'WARN: change ' + CHANGE_ID + ' 已存在');
      const treeState = readStateFile(created.treePath);
      if (treeState.activeChange !== CHANGE_ID) throw new Error('树内 state 的 activeChange 应为 ' + CHANGE_ID + '：' + JSON.stringify(treeState));
      assertTrue(!fs.existsSync(path.join(project, '.flow-comet', 'flow-comet-state.json')), '树内 init 不应写主仓 state');

      const status = runStateIn(created.treePath, ['status']);
      assertExit(status, 0);
      const parsed = parseCommandJson(status);
      if (parsed.change !== CHANGE_ID) throw new Error('树内 status 的 change 不符：' + JSON.stringify(parsed));
      assertOut(status, 'TARGET: ' + CHANGE_ID);
      assertOut(status, 'TREE: ' + created.treePath + '（claude-code 树 · 主仓根 ' + project + '）');
      assertOut(status, 'SURFACE: claude-code 齐');
      assertOut(status, 'HANDOVER: 无交接锁');
      assertOut(status, '同根');

      // next：节点未 exit 时按既有语义停下，但根提示先于门禁打印。
      const next = runStateIn(created.treePath, ['next']);
      assertExit(next, 1);
      assertOut(next, 'TARGET: ' + CHANGE_ID);
      assertOut(next, 'BLOCKED: 疑似未 exit 节点 open');

      // 删树三态：change 未跑完 → 未确认 → 确认后删（分支保留）。
      const running = runCli(CHANGE_TREE_SCRIPT, ['remove', CHANGE_ID, '--root', project], project);
      assertExit(running, 2);
      assertOut(running, 'STOP: tree-change-running');
      assertTrue(fs.existsSync(created.treePath), '未跑完的 change 被删树');
      const completed = readStateFile(created.treePath);
      completed.status = 'completed';
      completed.currentNode = 'archive';
      writeTreeState(created.treePath, completed);
      // --dry-run 只属于 create：remove 带该参数必须拒绝，树与分支原样保留。
      const dryRunRemove = runCli(CHANGE_TREE_SCRIPT, ['remove', CHANGE_ID, '--root', project, '--dry-run', '--yes'], project);
      assertExit(dryRunRemove, 1);
      assertOut(dryRunRemove, '--dry-run');
      assertOut(dryRunRemove, '只用于 create');
      assertTrue(fs.existsSync(created.treePath), 'remove --dry-run 不得删除树');
      assertTrue(gitRun(project, ['branch', '--list', 'change/' + CHANGE_ID]).includes('change/' + CHANGE_ID), 'remove --dry-run 不得删除分支');
      const unconfirmed = runCli(CHANGE_TREE_SCRIPT, ['remove', CHANGE_ID, '--root', project], project);
      assertExit(unconfirmed, 2);
      assertOut(unconfirmed, 'STOP: confirmation-required');
      assertTrue(fs.existsSync(created.treePath), '未确认时删了树');
      const removed = runCli(CHANGE_TREE_SCRIPT, ['remove', CHANGE_ID, '--root', project, '--yes'], project);
      assertExit(removed, 0);
      assertOut(removed, 'REMOVED: ' + CHANGE_ID);
      assertOut(removed, 'BRANCH: change/' + CHANGE_ID + '（保留：true）');
      assertTrue(!fs.existsSync(created.treePath), '确认后树目录仍在');
      assertTrue(gitRun(project, ['branch', '--list', 'change/' + CHANGE_ID]).includes('change/' + CHANGE_ID), '删树后分支未保留');

      // 第二棵真实 worktree：安装器输出小写 warn 时，建树 CLI 必须真实打印 `INSTALL WARN:` 行
      // （端到端锚 printCreated 的输出，不只停在收集器 collectInstallWarnings）。
      const warnedProject = path.join(dir, 'warned-project');
      writeTreeProject(warnedProject);
      fs.appendFileSync(path.join(warnedProject, 'scripts', 'prepare-env.mjs'), "\nconsole.log('warn: template drift');\n", 'utf8');
      commitAll(warnedProject, 'warn-installer');
      const warnedCreated = createChangeTree(warnedProject);
      assertExit(warnedCreated.res, 0);
      assertOut(warnedCreated.res, 'INSTALL: ok');
      assertOut(warnedCreated.res, 'INSTALL WARN: warn: template drift');
      assertTrue(fs.existsSync(warnedCreated.treePath), '带告警的安装器仍应建出真实工作树');

      // 受限沙箱（强制 EPERM 回退）：建树与删树里的 git 调用和安装器 spawnSync 同样经共享捕获回退，
      // CLI 结果与普通环境一致。
      const forcedProject = path.join(dir, 'forced-project');
      writeTreeProject(forcedProject);
      const treePreload = writeGitEpermPreload(dir);
      const forcedCreated = runCli(CHANGE_TREE_SCRIPT, ['create', CHANGE_ID, '--root', forcedProject, '--platform', 'claude-code', '--confirm-seed'], forcedProject, {
        ...forcedGitEnv(treePreload, fakeInstallerEnv()),
      });
      assertExit(forcedCreated, 0);
      assertOut(forcedCreated, 'CREATE: ' + CHANGE_ID + '（created）');
      assertOut(forcedCreated, 'BRANCH: change/' + CHANGE_ID);
      assertOut(forcedCreated, 'INSTALL: ok');
      assertOut(forcedCreated, 'SEED: 1 带进并带回');
      assertNotOut(forcedCreated, 'install-failed');
      const forcedTree = treePathFor(forcedProject);
      assertTrue(fs.existsSync(forcedTree), '强制 EPERM 回退下建树应创建真实工作树');
      for (const rel of [
        '.claude/skills/flow-comet/SKILL.md',
        '.claude/skills/flow-comet/scripts/workflow-state.mjs',
        '.claude/skills/flow-comet/reference/workflow-protocol.json',
        '.claude/rules/flow-comet-orchestration.md',
        '.claude/settings.local.json',
        'flow-kit/templates/CHANGE.md',
      ]) {
        assertTrue(fs.existsSync(path.join(forcedTree, rel)), '强制 EPERM 回退下安装面应落齐 ' + rel);
      }
      writeTreeState(forcedTree, { activeChange: CHANGE_ID, status: 'completed', currentNode: 'archive' });
      const forcedRemoved = runCli(CHANGE_TREE_SCRIPT, ['remove', CHANGE_ID, '--root', forcedProject, '--yes'], forcedProject, {
        ...forcedGitEnv(treePreload),
      });
      assertExit(forcedRemoved, 0);
      assertOut(forcedRemoved, 'REMOVED: ' + CHANGE_ID);
      assertOut(forcedRemoved, 'BRANCH: change/' + CHANGE_ID + '（保留：true）');
      assertTrue(!fs.existsSync(forcedTree), '强制 EPERM 回退下删树应移除树目录');
      assertTrue(gitRun(forcedProject, ['branch', '--list', 'change/' + CHANGE_ID]).includes('change/' + CHANGE_ID), '强制 EPERM 回退下删树应保留分支');

      // 强制 EPERM 回退不吞真实安装器失败：非零退出与 stderr 首行原样进入 install-failed 停因。
      const failingProject = path.join(dir, 'failing-forced-project');
      writeTreeProject(failingProject);
      fs.appendFileSync(path.join(failingProject, 'scripts', 'prepare-env.mjs'), "\nconsole.error('installer boom');\nprocess.exit(3);\n", 'utf8');
      commitAll(failingProject, 'failing-installer');
      const forcedFailed = runCli(CHANGE_TREE_SCRIPT, ['create', CHANGE_ID, '--root', failingProject, '--platform', 'claude-code', '--confirm-seed'], failingProject, {
        ...forcedGitEnv(treePreload, fakeInstallerEnv()),
      });
      assertExit(forcedFailed, 2);
      assertOut(forcedFailed, 'STOP: install-failed');
      assertOut(forcedFailed, '安装器失败（exit 3）：installer boom');

      // 受限/离线会话的 flow-kit 复用：主仓本地已有 flow-kit，树是 worktree 检出不带忽略面，安装器
      // 的自动克隆在受限会话失败（仅告警）→ 建树在完整性检查前从主仓复制 flow-kit 进树，装面成功。
      const fixtureTemplates = ['CHANGE.md', 'REQUIREMENT.md', 'DESIGN.md', 'TASK.md', 'SUMMARY.md', 'TEST.md', 'REVIEW.md', 'CONTEXT.md', 'LESSONS.md'];
      const seededProject = path.join(dir, 'flowkit-seeded-project');
      writeTreeProject(seededProject);
      writeFlowKitCloneFailInstaller(seededProject);
      commitAll(seededProject, 'clone-fail-installer');
      for (const name of fixtureTemplates) {
        writeFile(seededProject, 'flow-kit/templates/' + name, '# 主仓本地模板 ' + name + '\n');
      }
      // 主仓 flow-kit 通常是带 .git 的克隆目录：带 .git 时整目录复制也不得失败（含 .git 或不含均兼容）。
      writeFile(seededProject, 'flow-kit/.git/config', '[remote "origin"]\n\turl = https://github.com/rihebty/flow-kit.git\n');
      const seededCreated = runCli(CHANGE_TREE_SCRIPT, ['create', CHANGE_ID, '--root', seededProject, '--platform', 'claude-code', '--confirm-seed'], seededProject, {
        ...forcedGitEnv(treePreload, fakeInstallerEnv()),
      });
      assertExit(seededCreated, 0);
      assertOut(seededCreated, 'CREATE: ' + CHANGE_ID + '（created）');
      assertOut(seededCreated, 'INSTALL: ok');
      assertNotOut(seededCreated, 'STOP: install-surface-incomplete');
      const seededTree = treePathFor(seededProject);
      for (const name of fixtureTemplates) {
        const copiedTemplate = path.join(seededTree, 'flow-kit', 'templates', name);
        assertTrue(fs.existsSync(copiedTemplate), '主仓本地 flow-kit 模板应复制进树：' + name);
        assertTrue(readText(copiedTemplate).includes('主仓本地模板 ' + name), '树内模板应保留主仓内容：' + name);
      }

      // 主仓没有本地 flow-kit 且克隆不可用：保留显式 STOP，恢复指引明确给出「网络获取 / 手动复制 flow-kit」。
      const missingFlowKitProject = path.join(dir, 'flowkit-missing-project');
      writeTreeProject(missingFlowKitProject);
      writeFlowKitCloneFailInstaller(missingFlowKitProject);
      commitAll(missingFlowKitProject, 'clone-fail-installer');
      const missingFlowKit = runCli(CHANGE_TREE_SCRIPT, ['create', CHANGE_ID, '--root', missingFlowKitProject, '--platform', 'claude-code', '--confirm-seed'], missingFlowKitProject, {
        ...forcedGitEnv(treePreload, fakeInstallerEnv()),
      });
      assertExit(missingFlowKit, 2);
      assertOut(missingFlowKit, 'STOP: install-surface-incomplete');
      assertOut(missingFlowKit, 'template:CHANGE.md');
      const recoveryText = missingFlowKit.output.split('\n').filter((line) => line.startsWith('RECOVERY:')).join('\n');
      assertTrue(recoveryText.includes('flow-kit'), '无本地 flow-kit 的恢复指引应点名 flow-kit：\n' + recoveryText);
      assertTrue(recoveryText.includes('网络') && recoveryText.includes('复制'), '无本地 flow-kit 的恢复指引应说明网络获取或手动复制：\n' + recoveryText);

      // 标准安装布局（npm i -g flow-comet 后 fcomet init）：主仓有已装安装面，但没有项目本地
      // scripts/prepare-env.mjs，也没有 node_modules/flow-comet → create 应从主仓已装面复制进树，
      // 仍打印 INSTALL: ok · source installed-face，且树内安装面文件齐全。
      const installedFaceProject = path.join(dir, 'installed-face-project');
      writeFile(installedFaceProject, 'README.md', '# 已装项目\n');
      writeFile(installedFaceProject, '.gitignore', ['.specs/', '.claude/', '.flow-comet/', 'flow-kit/', ''].join('\n'));
      initRepo(installedFaceProject, 'dev');
      commitAll(installedFaceProject, 'installed-face-base');
      writeFile(installedFaceProject, '.claude/skills/flow-comet/SKILL.md', '# flow-comet\n');
      writeFile(installedFaceProject, '.claude/skills/flow-comet/scripts/workflow-state.mjs', '// engine copy\n');
      writeFile(installedFaceProject, '.claude/skills/flow-comet/reference/workflow-protocol.json', '{"schemaVersion":1,"nodes":[{"id":"open"}]}');
      writeFile(installedFaceProject, '.claude/skills/flow-comet-open/SKILL.md', '# open\n');
      writeFile(installedFaceProject, '.claude/rules/flow-comet-orchestration.md', '# rules\n');
      writeFile(installedFaceProject, '.claude/settings.local.json', JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: 'node "${CLAUDE_PROJECT_DIR}/.claude/skills/flow-comet/scripts/comet-hook-guard.mjs"' }] }] } }, null, 2) + '\n');
      for (const name of fixtureTemplates) writeFile(installedFaceProject, 'flow-kit/templates/' + name, '# template ' + name + '\n');
      assertTrue(!fs.existsSync(path.join(installedFaceProject, 'scripts', 'prepare-env.mjs')), '标准安装布局不应有项目本地安装器');
      assertTrue(!fs.existsSync(path.join(installedFaceProject, 'node_modules', 'flow-comet')), '标准安装布局不应有 node_modules/flow-comet');
      const installedFaceCreated = runCli(CHANGE_TREE_SCRIPT, ['create', CHANGE_ID, '--root', installedFaceProject, '--platform', 'claude-code', '--confirm-seed'], installedFaceProject);
      assertExit(installedFaceCreated, 0);
      assertOut(installedFaceCreated, 'CREATE: ' + CHANGE_ID + '（created）');
      assertOut(installedFaceCreated, 'INSTALL: ok · source installed-face');
      assertNotOut(installedFaceCreated, 'installer-not-found');
      const installedFaceTree = treePathFor(installedFaceProject);
      for (const rel of [
        '.claude/skills/flow-comet/SKILL.md',
        '.claude/skills/flow-comet/scripts/workflow-state.mjs',
        '.claude/skills/flow-comet/reference/workflow-protocol.json',
        '.claude/skills/flow-comet-open/SKILL.md',
        '.claude/rules/flow-comet-orchestration.md',
        '.claude/settings.local.json',
        'flow-kit/templates/CHANGE.md',
      ]) {
        assertTrue(fs.existsSync(path.join(installedFaceTree, rel)), '标准安装布局建树应复制安装面 ' + rel);
      }
      assertTrue(fs.readFileSync(path.join(installedFaceTree, '.claude', 'settings.local.json'), 'utf8').includes('comet-hook-guard.mjs'), '标准安装布局建树应保留树内 hook 配置');

      // 全跟踪项目（种子两列全空）：建树仍需 .seed 快照目录，否则收尾交接必停 seed-missing。
      const trackedProject = path.join(dir, 'tracked-seed-project');
      writeFile(trackedProject, 'README.md', '# 全跟踪\n');
      writeFile(trackedProject, '.gitignore', ['.flow-comet/', '.claude/', 'flow-kit/', ''].join('\n'));
      writeFile(trackedProject, '.specs/CONTEXT.md', '# CONTEXT\n\n全跟踪。\n');
      writeFakeInstaller(trackedProject);
      initRepo(trackedProject, 'dev');
      commitAll(trackedProject, 'tracked-base');
      const trackedCreated = createChangeTree(trackedProject, { changeId: 'tracked-ch' });
      assertExit(trackedCreated.res, 0);
      assertOut(trackedCreated.res, 'SEED: 0 带进并带回 / 0 只带进');
      const trackedSeedDir = path.join(trackedCreated.treePath, '.specs', 'tracked-ch', '.seed');
      assertTrue(fs.existsSync(trackedSeedDir) && fs.statSync(trackedSeedDir).isDirectory(), '空种子清单也必须创建 .seed 快照目录');
    },
  },

  {
    name: 'O2 会话 claim：树内放行 / 主仓根外拦截 / 别的会话越界 / 过期与形态恢复',
    run: (dir) => {
      const project = path.join(dir, 'claim');
      initRepo(project, 'dev');
      writeFile(project, 'README.md', '# fixture\n');
      commitAll(project);
      writeGuardProtocol(project);
      // 主仓里跑着另一个 change（另一个会话 A）；B 的目标 change 只活在树里。
      writeState(project, {
        activeChange: 'other', currentNode: 'subagent-execute', status: 'running',
        completedNodes: [], enteredNodes: ['subagent-execute'], executionMode: 'subagent',
      });
      const tree = treePathFor(project, CHANGE_ID);
      writeTreeState(tree, {
        activeChange: CHANGE_ID, currentNode: 'execute', executionMode: 'direct', status: 'running',
        completedNodes: [], enteredNodes: ['execute'],
      });
      writePlatformProtocol(tree);
      const declare = (sessionId, record) => writeClaimRecord(project, sessionId, record);
      const treeWrite = path.join(tree, 'src', 'x.mjs');
      declare('session-b', claimRecord({ root: tree, phase: 'tree' }));

      const insideTree = runHookGuard(project, { tool_name: 'Write', tool_input: { file_path: treeWrite }, session_id: 'session-b' });
      assertExit(insideTree, 0);
      assertOut(insideTree, 'workflow-hook-guard-ok');
      assertOut(insideTree, 'NODE: execute');

      const outsideClaimRoot = runHookGuard(project, { tool_name: 'Write', tool_input: { file_path: path.join(project, 'src', 'x.mjs') }, session_id: 'session-b' });
      assertExit(outsideClaimRoot, 2);
      assertOut(outsideClaimRoot, '写入目标不在允许写根内');
      assertOut(outsideClaimRoot, '允许写根 ' + tree);
      assertOut(outsideClaimRoot, '重新声明 claim');

      const foreignTree = runHookGuard(project, { tool_name: 'Write', tool_input: { file_path: path.join(tree, 'src', 'y.mjs') }, session_id: 'session-a' });
      assertExit(foreignTree, 2);
      assertOut(foreignTree, '允许写根 ' + project);
      assertOut(foreignTree, '跨根写先在入口声明目标 change 的 claim');

      // Codex 分支（--platform codex）：Bash 载荷里经 PowerShell 字面量变量传入的目标
      // 同样按当前节点白名单判——主仓源码越权 → decision:"block"；.specs/ 工件 → 放行 JSON
      // （变量展开不是见变量就拦）。
      const codexSource = path.join(project, 'src', 'x.mjs').split(path.sep).join('/');
      const codexBlocked = runHook(['before_tool', '--platform', 'codex'], project, {
        session_id: 'session-codex',
        tool_name: 'Bash',
        tool_input: { command: "$probe = '" + codexSource + "'\nNew-Item -Path $probe -ItemType File -Value 'x'" },
      });
      assertExit(codexBlocked, 0);
      assertOut(codexBlocked, '"decision":"block"');
      assertOut(codexBlocked, 'src/x.mjs');
      assertOut(codexBlocked, '允许范围: .specs/');
      const codexSpecs = path.join(project, '.specs', 'codex-ok.md').split(path.sep).join('/');
      const codexAllowed = runHook(['before_tool', '--platform', 'codex'], project, {
        session_id: 'session-codex',
        tool_name: 'Bash',
        tool_input: { command: "$target = '" + codexSpecs + "'\nNew-Item -Path $target -ItemType File -Value 'x'" },
      });
      assertExit(codexAllowed, 0);
      assertNotOut(codexAllowed, '"decision":"block"');

      // 变量重赋值：同一变量先后赋越权路径与白名单路径，旧实现取最后赋值整条放行；
      // 守卫不按语句位置求值，必须保留全部候选值逐个检查写目标（fail-closed）。
      const reassignEvil = path.join(project, 'src', 'reassign-evil.mjs').split(path.sep).join('/');
      const reassignOk = path.join(project, '.specs', 'reassign-ok.md').split(path.sep).join('/');
      const reassignBlocked = runHook(['before_tool', '--platform', 'codex'], project, {
        session_id: 'session-codex',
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
      assertExit(reassignBlocked, 0);
      assertOut(reassignBlocked, '"decision":"block"');
      assertOut(reassignBlocked, reassignEvil);
      assertOut(reassignBlocked, '允许范围: .specs/');
      // 正对照：重赋值前后两个目标都在白名单内 → 放行。
      const reassignOk2 = path.join(project, '.specs', 'reassign-ok-2.md').split(path.sep).join('/');
      const reassignAllowed = runHook(['before_tool', '--platform', 'codex'], project, {
        session_id: 'session-codex',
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
      assertExit(reassignAllowed, 0);
      assertNotOut(reassignAllowed, '"decision":"block"');
      // 同一行内以未引用的分号分隔语句同样按语句收集候选值（不是只认换行分段）。
      const semicolonBlocked = runHook(['before_tool', '--platform', 'codex'], project, {
        session_id: 'session-codex',
        tool_name: 'Bash',
        tool_input: {
          command: "$probe = '" + reassignEvil + "'; New-Item -Path $probe -ItemType File -Value 'x'; $probe = '" + reassignOk + "'; New-Item -Path $probe -ItemType File -Value 'y'",
        },
      });
      assertExit(semicolonBlocked, 0);
      assertOut(semicolonBlocked, '"decision":"block"');
      assertOut(semicolonBlocked, reassignEvil);
      // 掩码内容里的同名赋值不收集（注释 / heredoc 正文 / 多行字符串）与单引号不展开语义。
      const maskedOk = path.join(project, '.specs', 'masked-ok.md').split(path.sep).join('/');
      const maskedEvil = path.join(project, 'src', 'masked-evil.mjs').split(path.sep).join('/');
      const commentMasked = runHook(['before_tool', '--platform', 'codex'], project, {
        session_id: 'session-codex',
        tool_name: 'Bash',
        tool_input: {
          command: [
            "$probe = '" + maskedOk + "'",
            "# $probe = '" + maskedEvil + "'",
            "New-Item -Path $probe -ItemType File -Value 'x'",
          ].join('\n'),
        },
      });
      assertExit(commentMasked, 0);
      assertNotOut(commentMasked, '"decision":"block"');
      const heredocMasked = runHook(['before_tool', '--platform', 'codex'], project, {
        session_id: 'session-codex',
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
      assertExit(heredocMasked, 0);
      assertNotOut(heredocMasked, '"decision":"block"');
      const multilineMasked = runHook(['before_tool', '--platform', 'codex'], project, {
        session_id: 'session-codex',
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
      assertExit(multilineMasked, 0);
      assertNotOut(multilineMasked, '"decision":"block"');
      const singleQuoted = runHook(['before_tool', '--platform', 'codex'], project, {
        session_id: 'session-codex',
        tool_name: 'Bash',
        tool_input: {
          command: "$probe = '" + maskedOk + "'\nNew-Item -Path '$probe' -ItemType File -Value 'x'",
        },
      });
      assertExit(singleQuoted, 0);
      assertOut(singleQuoted, '"decision":"block"');
      assertOut(singleQuoted, '$probe');
      assertNotOut(singleQuoted, maskedOk);
      // 双引号字面量仍按字面量展开；含 $ 插值 / 反引号转义的双引号赋值不是字面量（fail-closed）。
      const dqLiteral = runHook(['before_tool', '--platform', 'codex'], project, {
        session_id: 'session-codex',
        tool_name: 'Bash',
        tool_input: {
          command: '$target = "' + maskedOk + '"\nNew-Item -Path $target -ItemType File -Value \'x\'',
        },
      });
      assertExit(dqLiteral, 0);
      assertNotOut(dqLiteral, '"decision":"block"');
      const dqInterpolated = runHook(['before_tool', '--platform', 'codex'], project, {
        session_id: 'session-codex',
        tool_name: 'Bash',
        tool_input: {
          command: [
            "$suffix = '../../src/dq-interpolated.mjs'",
            '$probe = ".specs/$suffix"',
            "New-Item -Path $probe -ItemType File -Value 'x'",
          ].join('\n'),
        },
      });
      assertExit(dqInterpolated, 0);
      assertOut(dqInterpolated, '"decision":"block"');
      assertOut(dqInterpolated, '允许范围: .specs/');
      const dqEscaped = runHook(['before_tool', '--platform', 'codex'], project, {
        session_id: 'session-codex',
        tool_name: 'Bash',
        tool_input: {
          command: [
            '$probe = ".specs/`$suffix"',
            "New-Item -Path $probe -ItemType File -Value 'x'",
          ].join('\n'),
        },
      });
      assertExit(dqEscaped, 0);
      assertOut(dqEscaped, '"decision":"block"');
      assertOut(dqEscaped, '允许范围: .specs/');
      // 先字面量后插值重赋值：同名变量旧字面量不得回退成写目标候选（按未解析写目标拦）。
      const reassignedInterpolated = runHook(['before_tool', '--platform', 'codex'], project, {
        session_id: 'session-codex',
        tool_name: 'Bash',
        tool_input: {
          command: "$p = '" + maskedOk + "'; $suffix = '../src/reassigned-interpolated.mjs'; $p = \".specs/$suffix\"; Set-Content -Path $p -Value x",
        },
      });
      assertExit(reassignedInterpolated, 0);
      assertOut(reassignedInterpolated, '"decision":"block"');
      assertOut(reassignedInterpolated, '允许范围: .specs/');
      assertNotOut(reassignedInterpolated, maskedOk);
      const reassignedNonLiteral = runHook(['before_tool', '--platform', 'codex'], project, {
        session_id: 'session-codex',
        tool_name: 'Bash',
        tool_input: {
          command: "$other = '../src/reassigned-nonliteral.mjs'; $p = '" + maskedOk + "'; $p = $other; Set-Content -Path $p -Value x",
        },
      });
      assertExit(reassignedNonLiteral, 0);
      assertOut(reassignedNonLiteral, '"decision":"block"');
      assertOut(reassignedNonLiteral, '允许范围: .specs/');
      assertNotOut(reassignedNonLiteral, maskedOk);
      const envDrive = runHook(['before_tool', '--platform', 'codex'], project, {
        session_id: 'session-codex',
        tool_name: 'Bash',
        tool_input: {
          command: "$env = '" + path.join(project, '.specs', 'env-ok.md').split(path.sep).join('/') + "'\nNew-Item -Path $env:PROBE -ItemType File -Value 'x'",
        },
      });
      assertExit(envDrive, 0);
      assertOut(envDrive, '"decision":"block"');
      assertNotOut(envDrive, 'env-ok.md');

      declare('session-b', claimRecord({ root: tree, phase: 'tree', expiresAt: new Date(Date.now() - 60000).toISOString() }));
      const expired = runHookGuard(project, { tool_name: 'Write', tool_input: { file_path: treeWrite }, session_id: 'session-b' });
      assertExit(expired, 2);
      assertOut(expired, 'claim 不可用');
      assertOut(expired, 'claim 已过期');
      assertOut(expired, '重新声明目标 change（claim <change> --root <绝对根>）');

      declare('session-b', claimRecord({ root: tree, phase: 'weird' }));
      const malformed = runHookGuard(project, { tool_name: 'Write', tool_input: { file_path: treeWrite }, session_id: 'session-b' });
      assertExit(malformed, 2);
      assertOut(malformed, 'claim.phase 必须是 tree 或 handover');

      // 恢复：重新声明后同一个写入回到放行（过期 / 形态问题不会污染后续调用）。
      declare('session-b', claimRecord({ root: tree, phase: 'tree' }));
      const recovered = runHookGuard(project, { tool_name: 'Write', tool_input: { file_path: treeWrite }, session_id: 'session-b' });
      assertExit(recovered, 0);
      assertOut(recovered, 'workflow-hook-guard-ok');
      assertTrue(fs.existsSync(claimPathFor(project, 'session-b')), 'claim 声明文件不在会话根');
    },
  },

  {
    name: 'O3 交接锁：共享集放行与拦截 / 锁过期的停因与恢复 / 锁在场拒删备份',
    run: (dir) => {
      const project = path.join(dir, 'lock');
      initRepo(project, 'dev');
      writeFile(project, 'README.md', '# fixture\n');
      commitAll(project);
      writeGuardProtocol(project);
      writeChangeArtifactDir(project);
      writeState(project, {
        activeChange: CHANGE_ID, currentNode: 'subagent-execute', status: 'running',
        completedNodes: ['open', 'design', 'plan', 'execute'], enteredNodes: ['open', 'design', 'plan', 'execute', 'subagent-execute'],
        executionMode: 'subagent',
      });
      // 树的 change 已跑完（阶段 2 的交接目标根是主仓；树只是记录面）。
      const tree = treePathFor(project, CHANGE_ID);
      writeTreeState(tree, { activeChange: CHANGE_ID, status: 'completed', completedNodes: ['open', 'design', 'plan', 'execute', 'review', 'verify', 'archive'] });
      writeClaimRecord(project, 'session-b', claimRecord({ root: project, phase: 'handover' }));
      const shared = path.join(project, 'CHANGELOG.md');
      const writeShared = (sessionId) => runHookGuard(project, { tool_name: 'Write', tool_input: { file_path: shared }, session_id: sessionId });
      const statusEnv = { FLOW_COMET_RUN_ROOT: project, FLOW_COMET_PROTOCOL: path.join(project, 'reference', 'workflow-protocol.json') };
      const status = () => runCli(STATE_SCRIPT, ['status'], project, statusEnv);

      writeHandoverLock(project, handoverLockRecord({ sessionId: 'session-b' }));
      const holder = writeShared('session-b');
      assertExit(holder, 0);
      assertOut(holder, 'workflow-hook-guard-ok');
      const other = writeShared('session-a');
      assertExit(other, 2);
      assertOut(other, '交接进行中（持有者会话 session-b，change ' + CHANGE_ID);
      assertOut(other, '共享文件 "CHANGELOG.md" 暂由交接方独占');
      assertOut(other, 'handover end');
      const ownArtifact = runHookGuard(project, { tool_name: 'Write', tool_input: { file_path: path.join(project, '.specs', 'other', 'TASK.md') }, session_id: 'session-a' });
      assertExit(ownArtifact, 0);
      assertOut(ownArtifact, 'workflow-hook-guard-ok');
      const ownSource = runHookGuard(project, { tool_name: 'Write', tool_input: { file_path: path.join(project, 'src', 'x.mjs') }, session_id: 'session-a' });
      assertExit(ownSource, 2);
      assertOut(ownSource, 'phase "subagent-execute" 不允许写入 "src/x.mjs"');
      assertOut(ownSource, '允许范围: .specs/');

      const held = status();
      assertExit(held, 0);
      assertOut(held, 'HANDOVER: 交接锁在场——' + CHANGE_ID + ' 由会话 session-b 持有');

      writeHandoverLock(project, handoverLockRecord({ sessionId: 'session-b', expiresAt: new Date(Date.now() - 60000).toISOString() }));
      const expired = writeShared('session-a');
      assertExit(expired, 2);
      assertOut(expired, 'expired');
      assertOut(expired, '共享文件 "CHANGELOG.md"');
      assertOut(expired, 'handover begin');
      const expiredStatus = status();
      assertExit(expiredStatus, 0);
      assertOut(expiredStatus, 'HANDOVER: 交接锁 expired');

      // 锁的归属只看会话 id（pid / host 只作诊断），故这里不按进程存活构造第二种锁形态：
      // 「同会话可在任何可判态继续、他人有效持有要停」由上面的持有者 / 他人两例覆盖。

      // 交接期间的备份要留着供重跑复用：锁在场时连 --yes 也不删。
      writeHandoverLock(project, handoverLockRecord({ sessionId: 'session-b' }));
      writeBackupDirs(project, { count: 3 });
      const prune = runCli(STATE_SCRIPT, ['backup-prune', '--yes'], project, { ...statusEnv, FLOW_COMET_BACKUP_MAX_COUNT: '2' });
      assertExit(prune, 2);
      assertOut(prune, 'BLOCKED: 交接锁在场');
      assertOut(prune, '未删任何目录');
      assertTrue(fs.existsSync(handoverLockPath(project)), '交接锁文件不在交接目标根');
      const backupRoot = path.join(project, '.specs', 'backups');
      if (fs.readdirSync(backupRoot).length !== 3) throw new Error('交接锁在场时备份被删：' + fs.readdirSync(backupRoot).join(', '));
    },
  },

  {
    name: 'O4 收尾交接：归档复制排除种子 / 续编改号 / 备份与清单 / 删树确认与分支保留',
    run: (dir) => {
      const fixture = writeHandbackScenario(path.join(dir, 'handback'));
      // 真实 post-archive 形态：归档出口清空 activeChange；树里提名了新条目 L-004（与主仓当前最大号撞车），归档证据留痕。
      writeTreeState(fixture.tree, {
        activeChange: null,
        currentNode: null,
        status: 'completed',
        completedNodes: ['open', 'design', 'plan', 'execute', 'subagent-execute', 'review', 'verify', 'archive'],
        enteredNodes: ['open', 'design', 'plan', 'execute', 'subagent-execute', 'review', 'verify', 'archive'],
        evidence: { archive: { summary: '归档完成', lessonsNomination: { scanned: 1, nominated: ['L-004'], reasonIfNone: '' } } },
      });
      const run = runCli(HANDBACK_SCRIPT, ['run', fixture.change, '--root', fixture.main], fixture.main);
      assertExit(run, 0);
      assertOut(run, 'HANDBACK: ' + fixture.change + '（completed）');
      assertOut(run, 'BACKUP: ' + path.join(fixture.main, '.specs', 'backups'));
      assertOut(run, 'BACKUP SHA256:');
      assertOut(run, 'ARCHIVE FILES: 2 个');
      assertOut(run, '已排除 .seed 1 处');
      assertOut(run, 'MERGE: 新建 0 / 修改 3');
      assertOut(run, 'RENUMBER: L-004->L-005（主仓最大号 4）');
      assertOut(run, 'CONFLICTS: 无');
      assertOut(run, 'CHECKLIST:');
      assertOut(run, 'MAPPING: L-004 -> L-005');
      assertOut(run, 'ARCHIVE KI: 未改');
      assertOut(run, 'DELIVERY: change/' + fixture.change + ' -> PR -> dev');
      assertOut(run, 'BACKUP KEEP: 不自动删除');

      const copiedArchive = path.join(fixture.main, '.specs', 'archive', fixture.archiveName);
      assertTrue(fs.existsSync(path.join(copiedArchive, 'SUMMARY.md')), '归档目录未复制回主仓');
      assertTrue(!fs.existsSync(path.join(copiedArchive, '.seed')), '主仓归档不应带种子快照');
      assertTrue(fs.existsSync(path.join(fixture.tree, '.specs', 'archive', fixture.archiveName, '.seed')), '树里归档应保留种子快照（供重跑合并）');
      const lessons = readText(path.join(fixture.main, '.specs', 'LESSONS.md'));
      assertTrue(lessons.includes('### L-005 · [proc] 树条目'), '树里的新条目未续编成主仓最大号 + 1：\n' + lessons);
      assertTrue(readText(path.join(fixture.tree, '.specs', 'archive', fixture.archiveName, 'KNOWN-ISSUES.md')).includes('L-004'), '归档遗留清单被改号（不应发生）');
      const backupDirs = fs.readdirSync(path.join(fixture.main, '.specs', 'backups'));
      if (backupDirs.length !== 1) throw new Error('收尾备份应恰好一份，实际：' + backupDirs.join(', '));
      const backupDir = path.join(fixture.main, '.specs', 'backups', backupDirs[0]);
      for (const name of ['CHECKSUMS.txt', 'mapping.json', 'branch.txt', 'meta.json']) {
        assertTrue(fs.existsSync(path.join(backupDir, name)), '收尾备份缺文件：' + name);
      }
      const mergedContext = readText(path.join(fixture.main, '.specs', 'CONTEXT.md'));
      assertTrue(mergedContext.includes('| treeterm | 树术语 |'), '树的新增术语未并入主仓 CONTEXT');
      assertTrue(mergedContext.includes('**树决策**: 树内容'), '树的新增决策条目未并入主仓 CONTEXT');
      assertTrue(!mergedContext.includes('- 外部写者（测试接缝）'),
        '默认（未设测试环境变量）不应触发测试接缝写入：\n' + mergedContext);
      const mergedChangelog = readText(path.join(fixture.main, '.specs', 'CHANGELOG.md'));
      assertTrue(mergedChangelog.includes('| 树行 |'), '树的变更行未并入主仓 CHANGELOG');

      // 改号落盘后重跑（真实 CLI）：计划本身算不出映射，必须复用 journal 里已完成的续编步骤；
      // 非空映射保持 L-004 -> L-005，清单 MAPPING 仍非空，journal 不被覆盖，备份也不重复写。
      const nominatedJournal = path.join(fixture.tree, '.specs', fixture.change, '.handback', 'journal.json');
      const nominatedRenumberBefore = JSON.parse(readText(nominatedJournal)).steps.find((step) => step.id === 'renumber');
      assertTrue(nominatedRenumberBefore !== undefined && nominatedRenumberBefore.status === 'completed'
        && Array.isArray(nominatedRenumberBefore.detail.mapping) && nominatedRenumberBefore.detail.mapping.length === 1
        && nominatedRenumberBefore.detail.mapping[0].old === 'L-004' && nominatedRenumberBefore.detail.mapping[0].new === 'L-005',
        '收尾首跑应把非空映射写进 journal：' + JSON.stringify(nominatedRenumberBefore));
      const renumberRerun = runCli(HANDBACK_SCRIPT, ['run', fixture.change, '--root', fixture.main, '--json'], fixture.main);
      assertExit(renumberRerun, 0);
      const renumberRerunResult = parseCommandJson(renumberRerun);
      assertTrue(renumberRerunResult.status === 'completed', '重跑应完成：' + String(renumberRerunResult.status));
      assertTrue(renumberRerunResult.renumber !== null && renumberRerunResult.renumber.reused === true,
        '重跑应复用 journal 里的映射并标 reused：' + JSON.stringify(renumberRerunResult.renumber));
      assertTrue(JSON.stringify(renumberRerunResult.renumber.mapping) === JSON.stringify(nominatedRenumberBefore.detail.mapping),
        '重跑丢了首跑的非空映射：' + JSON.stringify(renumberRerunResult.renumber.mapping));
      assertTrue(Array.isArray(renumberRerunResult.checklist.mapping) && renumberRerunResult.checklist.mapping.length === 1
        && renumberRerunResult.checklist.mapping[0].old === 'L-004' && renumberRerunResult.checklist.mapping[0].new === 'L-005',
        '重跑清单 MAPPING 应为非空且保持 L-004 -> L-005：' + JSON.stringify(renumberRerunResult.checklist.mapping));
      const nominatedRenumberAfter = JSON.parse(readText(nominatedJournal)).steps.find((step) => step.id === 'renumber');
      assertTrue(JSON.stringify(nominatedRenumberAfter) === JSON.stringify(nominatedRenumberBefore),
        '重跑改写了 journal 的续编步骤（映射被覆盖）');
      if (fs.readdirSync(path.join(fixture.main, '.specs', 'backups')).length !== 1) throw new Error('重跑不应重复写备份');

      const unconfirmed = runCli(HANDBACK_SCRIPT, ['remove-tree', fixture.change, '--root', fixture.main], fixture.main);
      assertExit(unconfirmed, 2);
      assertOut(unconfirmed, 'STOP: confirmation-required');
      assertTrue(fs.existsSync(fixture.tree), '未确认时删了树');
      const removed = runCli(HANDBACK_SCRIPT, ['remove-tree', fixture.change, '--root', fixture.main, '--yes'], fixture.main);
      assertExit(removed, 0);
      assertOut(removed, 'REMOVED: ' + fixture.change);
      assertOut(removed, '（保留：true）');
      assertTrue(!fs.existsSync(fixture.tree), '确认后树目录仍在');

      // AC-11 并发不丢更新（命令行可见面）：另一个写者 A 在 B 合并之前改了主仓的三份项目级文件。
      // 收尾必须把主仓侧当成三方合并的一侧，不能拿树的版本整文件覆盖——A 的术语行 / 教训条目 /
      // 变更行都要留在合并结果里，同时树的改动也要进主仓（编号按主仓当前最大号续编）。
      // 注：A 的这次写在收尾进程启动之前落盘；这里覆盖的是命令行层面「A 的更新不被覆盖」这一半。
      // 写前护栏的「读到写之间被改」窗口由下方测试专用环境接缝在真实命令行序列里覆盖。
      const concurrent = writeHandbackScenario(path.join(dir, 'concurrent'));
      const concurrentContext = path.join(concurrent.main, '.specs', 'CONTEXT.md');
      fs.appendFileSync(concurrentContext, '| aterm | 外部写者术语 |\n- [2026-12-14] **外部决策**: A 的更新\n');
      fs.appendFileSync(path.join(concurrent.main, '.specs', 'LESSONS.md'), '### L-005 · [proc] 外部写者条目\n外部正文\n\n');
      fs.appendFileSync(path.join(concurrent.main, '.specs', 'CHANGELOG.md'), '| 2026-12-14 | 外部 | 外部行 | — | — |\n');
      const concurrentRun = runCli(HANDBACK_SCRIPT, ['run', concurrent.change, '--root', concurrent.main], concurrent.main);
      assertExit(concurrentRun, 0);
      assertOut(concurrentRun, 'RENUMBER: L-004->L-006（主仓最大号 5）');
      const concurrentContextText = readText(concurrentContext);
      assertTrue(concurrentContextText.includes('| aterm | 外部写者术语 |'), '外部写者的术语行被收尾覆盖（丢更新）：\n' + concurrentContextText);
      assertTrue(concurrentContextText.includes('**外部决策**: A 的更新'), '外部写者的决策条目被收尾覆盖（丢更新）：\n' + concurrentContextText);
      assertTrue(concurrentContextText.includes('| treeterm | 树术语 |') && concurrentContextText.includes('**树决策**: 树内容'),
        '树侧改动应写入主仓：\n' + concurrentContextText);
      const concurrentLessonsText = readText(path.join(concurrent.main, '.specs', 'LESSONS.md'));
      assertTrue(concurrentLessonsText.includes('### L-005 · [proc] 外部写者条目'), '外部写者的教训条目被收尾覆盖（丢更新）：\n' + concurrentLessonsText);
      assertTrue(concurrentLessonsText.includes('### L-006 · [proc] 树条目'), '树的条目应按主仓当前最大号续编成 L-006：\n' + concurrentLessonsText);
      const concurrentChangelogText = readText(path.join(concurrent.main, '.specs', 'CHANGELOG.md'));
      assertTrue(concurrentChangelogText.includes('| 2026-12-14 | 外部 | 外部行 | — | — |'), '外部写者的变更行被收尾覆盖（丢更新）：\n' + concurrentChangelogText);
      assertTrue(concurrentChangelogText.includes('| 树行 |'), '树的变更行未并入主仓：\n' + concurrentChangelogText);

      // 合并中途的写前窗口（真实命令行序列）：测试专用环境接缝 FLOW_COMET_HANDBACK_TEST_MUTATE
      // 让写前护栏的 beforeWrite 接缝像外部写者一样改主仓目标文件，默认不设置时零行为变化。
      // ① once：首次尝试前被改一次 → 重读重算，外部改动与收尾改动都在最终文件里。
      const churnOnce = writeHandbackScenario(path.join(dir, 'churn-once'));
      const churnOnceRun = runCli(HANDBACK_SCRIPT, ['run', churnOnce.change, '--root', churnOnce.main], churnOnce.main, {
        FLOW_COMET_HANDBACK_TEST_MUTATE: 'once',
      });
      assertExit(churnOnceRun, 0);
      assertOut(churnOnceRun, 'HANDBACK: ' + churnOnce.change + '（completed）');
      const churnOnceContext = readText(path.join(churnOnce.main, '.specs', 'CONTEXT.md'));
      assertTrue(churnOnceContext.split('- 外部写者（测试接缝）').length - 1 === 1,
        '写前被改一次应只留下一次外部追加：\n' + churnOnceContext);
      assertTrue(churnOnceContext.includes('- 外部写者（测试接缝）')
        && churnOnceContext.includes('| treeterm | 树术语 |')
        && churnOnceContext.includes('**树决策**: 树内容'),
      '写前被改一次应重算，外部改动与收尾改动都落盘：\n' + churnOnceContext);

      // ② always：每次尝试前都被改 → 重试有限次后停在 main-file-churning，报文点名被反复改的文件并给
      // 恢复指引；主仓文件只保留外部写者的追加，不得被收尾写坏或半写。重试预算由生产常量决定，此处
      // 不写死次数：至少两轮尝试（证明写前护栏确有重算重试），每次尝试都留下外部写者追加。
      const churnAlways = writeHandbackScenario(path.join(dir, 'churn-always'));
      const churnAlwaysContextFile = path.join(churnAlways.main, '.specs', 'CONTEXT.md');
      const churnAlwaysRun = runCli(HANDBACK_SCRIPT, ['run', churnAlways.change, '--root', churnAlways.main], churnAlways.main, {
        FLOW_COMET_HANDBACK_TEST_MUTATE: 'always',
      });
      assertExit(churnAlwaysRun, 2);
      assertOut(churnAlwaysRun, 'STOP: main-file-churning');
      assertOut(churnAlwaysRun, '.specs/CONTEXT.md');
      assertOut(churnAlwaysRun, 'RECOVERY: 等另一个写者停下来');
      assertOut(churnAlwaysRun, 'RECOVERY: 重跑会复用已完成的备份与归档复制');
      const churnAlwaysContext = readText(churnAlwaysContextFile);
      const churnAlwaysAppends = churnAlwaysContext.split('- 外部写者（测试接缝）').length - 1;
      assertTrue(churnAlwaysContext.startsWith(HANDBACK_CONTEXT_BASE),
        '停手时主仓 CONTEXT 应保留原始内容（未被写坏）：\n' + churnAlwaysContext);
      assertTrue(churnAlwaysAppends >= 2,
        '反复被改停手前应至少经历两轮重试且每次尝试都留下外部写者追加（实际 ' + String(churnAlwaysAppends) + ' 条）：\n' + churnAlwaysContext);
      assertTrue(!churnAlwaysContext.includes('treeterm') && !churnAlwaysContext.includes('树决策'),
        '停手时不得把树里的内容写进主仓 CONTEXT：\n' + churnAlwaysContext);

      // ③ 清掉环境变量（写者停下来）后重跑：复用已完成的备份与归档复制，完成收尾且两边改动都在。
      const churnRecoveredRun = runCli(HANDBACK_SCRIPT, ['run', churnAlways.change, '--root', churnAlways.main], churnAlways.main, {
        FLOW_COMET_HANDBACK_TEST_MUTATE: '',
      });
      assertExit(churnRecoveredRun, 0);
      assertOut(churnRecoveredRun, 'HANDBACK: ' + churnAlways.change + '（completed）');
      const churnRecoveredContext = readText(churnAlwaysContextFile);
      assertTrue(churnRecoveredContext.split('- 外部写者（测试接缝）').length - 1 === churnAlwaysAppends,
        '清掉环境变量后重跑不应再追加外部写者内容（停手时 ' + String(churnAlwaysAppends) + ' 条）：\n' + churnRecoveredContext);
      assertTrue(churnRecoveredContext.includes('| treeterm | 树术语 |') && churnRecoveredContext.includes('**树决策**: 树内容'),
        '重跑应把树侧改动写入主仓：\n' + churnRecoveredContext);
      const churnRecoveredLessons = readText(path.join(churnAlways.main, '.specs', 'LESSONS.md'));
      assertTrue(churnRecoveredLessons.includes('### L-004 · [proc] 主仓条目') && churnRecoveredLessons.includes('### L-005 · [proc] 树条目'),
        '重跑应保住主仓条目并按主仓最大号续编树条目：\n' + churnRecoveredLessons);

      // 环境接缝只在取值为 once / always 时生效，其它取值等同未设置。
      const churnInvalid = writeHandbackScenario(path.join(dir, 'churn-invalid'));
      const churnInvalidRun = runCli(HANDBACK_SCRIPT, ['run', churnInvalid.change, '--root', churnInvalid.main], churnInvalid.main, {
        FLOW_COMET_HANDBACK_TEST_MUTATE: 'bogus',
      });
      assertExit(churnInvalidRun, 0);
      assertOut(churnInvalidRun, 'HANDBACK: ' + churnInvalid.change + '（completed）');
      const churnInvalidContext = readText(path.join(churnInvalid.main, '.specs', 'CONTEXT.md'));
      assertTrue(!churnInvalidContext.includes('- 外部写者（测试接缝）'),
        '未识别的 FLOW_COMET_HANDBACK_TEST_MUTATE 取值不应激活测试接缝：\n' + churnInvalidContext);

      // 并发写占用原子写 rename（真实命令行 + 测试预载）：另一个写者反复写主仓目标文件时，Windows 上
      // 原子写的 rename 会被系统拒绝（EPERM/EACCES/EBUSY）。这类错误是并发改写，必须按写前护栏的
      // 有限次重试/重算处理——成功时两边改动都在；重试耗尽按 main-file-churning 停手（exit 2），
      // 不得漏成 unexpected-error（exit 1），也不得留下 .tmp 或写坏主仓文件。预载只在测试里经
      // NODE_OPTIONS=--require 注入（默认不加载），生产代码不认识这些测试变量。
      const renamePreload = writeHandbackRenameFailPreload(dir);
      // (a) once：每个主仓文件首次 rename 失败一次 + 写前被外部写者改一次 → 重读重算后成功，
      // 外部写者追加与树侧改动都落盘，.tmp 临时文件被清理。
      const renameOnceLog = path.join(dir, 'rename-once.log');
      const renameOnce = writeHandbackScenario(path.join(dir, 'rename-once'));
      const renameOnceRun = runCli(HANDBACK_SCRIPT, ['run', renameOnce.change, '--root', renameOnce.main], renameOnce.main, handbackRenameFailEnv(renamePreload, {
        FLOW_COMET_HANDBACK_TEST_RENAME_FAIL: 'once',
        FLOW_COMET_HANDBACK_TEST_RENAME_DIR: path.join(renameOnce.main, '.specs'),
        FLOW_COMET_HANDBACK_TEST_RENAME_LOG: renameOnceLog,
        FLOW_COMET_HANDBACK_TEST_MUTATE: 'once',
      }));
      assertExit(renameOnceRun, 0);
      assertOut(renameOnceRun, 'HANDBACK: ' + renameOnce.change + '（completed）');
      const renameOnceFailures = readText(renameOnceLog).trim().split(/\r?\n/).filter((line) => line !== '');
      for (const face of ['CONTEXT.md', 'LESSONS.md', 'CHANGELOG.md']) {
        assertTrue(renameOnceFailures.filter((name) => name === face).length === 1,
          '每个主仓文件第一次 rename 应撞一次 EPERM（预载）：' + face + ' → ' + JSON.stringify(renameOnceFailures));
      }
      const renameOnceContext = readText(path.join(renameOnce.main, '.specs', 'CONTEXT.md'));
      assertTrue(renameOnceContext.includes('- 外部写者（测试接缝）') && renameOnceContext.includes('| treeterm | 树术语 |'),
        'rename 失败重试后应重算并保住外部写者与树侧改动：\n' + renameOnceContext);
      const renameOnceChangelog = readText(path.join(renameOnce.main, '.specs', 'CHANGELOG.md'));
      assertTrue(renameOnceChangelog.includes('- 外部写者（测试接缝）') && renameOnceChangelog.includes('| 树行 |'),
        'CHANGELOG 的 rename 失败重试后两边改动都要在：\n' + renameOnceChangelog);
      const renameOnceLessons = readText(path.join(renameOnce.main, '.specs', 'LESSONS.md'));
      assertTrue(renameOnceLessons.includes('- 外部写者（测试接缝）') && renameOnceLessons.includes('### L-005 · [proc] 树条目'),
        'LESSONS 的 rename 失败重试后外部写者追加与续编树条目都要在：\n' + renameOnceLessons);
      assertTrue(listTmpFiles(path.join(renameOnce.main, '.specs')).length === 0,
        'rename 失败后不得留下 .tmp 临时文件：' + listTmpFiles(path.join(renameOnce.main, '.specs')).join(', '));

      // (b) always：主仓 CHANGELOG 的 rename 始终被并发写占用（EPERM）→ 前两面已写入、第三面停手：
      // 退出码 2 + STOP main-file-churning（不是 unexpected-error），报文 / 清单 / journal 点名停手面
      // 与已写入面，临时文件清理干净；清掉失败后重跑复用备份与归档复制并完成。
      const renameAlwaysLog = path.join(dir, 'rename-always.log');
      const renameAlways = writeHandbackScenario(path.join(dir, 'rename-always'));
      const renameAlwaysSpecs = path.join(renameAlways.main, '.specs');
      const renameAlwaysChangelogFile = path.join(renameAlwaysSpecs, 'CHANGELOG.md');
      const renameAlwaysRun = runCli(HANDBACK_SCRIPT, ['run', renameAlways.change, '--root', renameAlways.main], renameAlways.main, handbackRenameFailEnv(renamePreload, {
        FLOW_COMET_HANDBACK_TEST_RENAME_FAIL: 'always',
        FLOW_COMET_HANDBACK_TEST_RENAME_DIR: renameAlwaysSpecs,
        FLOW_COMET_HANDBACK_TEST_RENAME_TARGET: 'CHANGELOG.md',
        FLOW_COMET_HANDBACK_TEST_RENAME_LOG: renameAlwaysLog,
      }));
      assertExit(renameAlwaysRun, 2);
      assertOut(renameAlwaysRun, 'STOP: main-file-churning');
      assertOut(renameAlwaysRun, '.specs/CHANGELOG.md');
      assertOut(renameAlwaysRun, 'RECOVERY: 等另一个写者停下来');
      assertOut(renameAlwaysRun, 'RECOVERY: 重跑会复用已完成的备份与归档复制');
      assertOut(renameAlwaysRun, 'RECOVERY: 已写入的面不会被回滚');
      assertNotOut(renameAlwaysRun, 'unexpected-error');
      const renameAlwaysStopLine = renameAlwaysRun.output.split(/\r?\n/).find((line) => line.startsWith('STOP: main-file-churning')) ?? '';
      assertTrue(renameAlwaysStopLine.includes('已写入：') && renameAlwaysStopLine.includes('.specs/CONTEXT.md') && renameAlwaysStopLine.includes('.specs/LESSONS.md'),
        '停手报文应点名已写入的面（半合并可见）：\n' + renameAlwaysRun.output);
      assertTrue(renameAlwaysRun.output.split(/\r?\n/).some((line) => line.trim().startsWith('COPY:') && line.includes('.specs/CONTEXT.md') && line.includes('.specs/LESSONS.md')),
        '停手清单应列出已写入的面：\n' + renameAlwaysRun.output);
      const renameAlwaysFailures = readText(renameAlwaysLog).trim().split(/\r?\n/).filter((line) => line !== '');
      assertTrue(renameAlwaysFailures.length >= 2 && renameAlwaysFailures.every((name) => name === 'CHANGELOG.md'),
        'always 应反复撞 CHANGELOG 的 rename EPERM（至少两轮尝试）：' + JSON.stringify(renameAlwaysFailures));
      const renameAlwaysContext = readText(path.join(renameAlwaysSpecs, 'CONTEXT.md'));
      const renameAlwaysLessons = readText(path.join(renameAlwaysSpecs, 'LESSONS.md'));
      const renameAlwaysChangelog = readText(renameAlwaysChangelogFile);
      assertTrue(renameAlwaysContext.includes('| treeterm | 树术语 |'), '停手前已写入的 CONTEXT 应带树侧改动：\n' + renameAlwaysContext);
      assertTrue(renameAlwaysLessons.includes('### L-005 · [proc] 树条目'), '停手前已写入的 LESSONS 应带续编后的树条目：\n' + renameAlwaysLessons);
      assertTrue(renameAlwaysChangelog === HANDBACK_CHANGELOG_BASE, '停手面 CHANGELOG 必须保持原样（不得写坏）：\n' + renameAlwaysChangelog);
      assertTrue(listTmpFiles(renameAlwaysSpecs).length === 0,
        '停手后不得残留 .tmp 临时文件：' + listTmpFiles(renameAlwaysSpecs).join(', '));
      const renameAlwaysJournal = JSON.parse(readText(path.join(renameAlways.tree, '.specs', renameAlways.change, '.handback', 'journal.json')));
      const renameAlwaysMergeStep = renameAlwaysJournal.steps.find((step) => step.id === 'merge');
      assertTrue(renameAlwaysMergeStep !== undefined && renameAlwaysMergeStep.status === 'failed',
        'journal 应记下合并步失败（停手）：' + JSON.stringify(renameAlwaysMergeStep));
      assertTrue(Array.isArray(renameAlwaysMergeStep.detail.written)
        && renameAlwaysMergeStep.detail.written.includes('.specs/CONTEXT.md')
        && renameAlwaysMergeStep.detail.written.includes('.specs/LESSONS.md')
        && !renameAlwaysMergeStep.detail.written.includes('.specs/CHANGELOG.md'),
        'journal 应记下停手前已写入的面：' + JSON.stringify(renameAlwaysMergeStep.detail));
      assertTrue(renameAlwaysJournal.lastCompleted === 'archive-copy',
        '停手应报告最后完成步 archive-copy：' + String(renameAlwaysJournal.lastCompleted));
      const renameAlwaysBackups = fs.readdirSync(path.join(renameAlways.main, '.specs', 'backups'));
      assertTrue(renameAlwaysBackups.length === 1, '停手时备份应恰好一份：' + renameAlwaysBackups.join(', '));
      assertTrue(fs.existsSync(path.join(renameAlways.main, '.specs', 'archive', renameAlways.archiveName, 'SUMMARY.md')),
        '停手时归档复制应仍在（供重跑复用）');
      // 清掉失败（不再注入预载与环境变量）后重跑：复用备份与归档复制，完成收尾，三份文件都带树侧改动。
      const renameRecoveredRun = runCli(HANDBACK_SCRIPT, ['run', renameAlways.change, '--root', renameAlways.main, '--json'], renameAlways.main);
      assertExit(renameRecoveredRun, 0);
      const renameRecovered = parseCommandJson(renameRecoveredRun);
      assertTrue(renameRecovered.status === 'completed',
        '清掉失败后重跑应完成：' + JSON.stringify({ status: renameRecovered.status, code: renameRecovered.code, message: renameRecovered.message }));
      assertTrue(renameRecovered.backup !== null && renameRecovered.backup.reused === true,
        '重跑应复用已完成的备份：' + JSON.stringify(renameRecovered.backup));
      assertTrue(renameRecovered.archive !== null && renameRecovered.archive.reused === true,
        '重跑应复用已完成的归档复制：' + JSON.stringify(renameRecovered.archive));
      assertTrue(fs.readdirSync(path.join(renameAlways.main, '.specs', 'backups')).length === 1, '重跑不应重复写备份');
      const renameRecoveredContext = readText(path.join(renameAlwaysSpecs, 'CONTEXT.md'));
      const renameRecoveredLessons = readText(path.join(renameAlwaysSpecs, 'LESSONS.md'));
      const renameRecoveredChangelog = readText(renameAlwaysChangelogFile);
      assertTrue(renameRecoveredContext.includes('| treeterm | 树术语 |') && renameRecoveredContext.includes('**树决策**: 树内容'),
        '重跑后 CONTEXT 应有树侧改动：\n' + renameRecoveredContext);
      assertTrue(renameRecoveredLessons.includes('### L-005 · [proc] 树条目'), '重跑后 LESSONS 应有续编后的树条目：\n' + renameRecoveredLessons);
      assertTrue(renameRecoveredChangelog.includes('| 树行 |'), '重跑后 CHANGELOG 应写入树行：\n' + renameRecoveredChangelog);
      assertTrue(listTmpFiles(renameAlwaysSpecs).length === 0, '重跑后不得残留 .tmp 临时文件');
      // (c) 非并发错误保持原语义：EIO（磁盘错误）不是并发写占用，不得吞成 main-file-churning，
      // 仍是 unexpected-error exit 1（报文选原错误）。
      const renameEio = writeHandbackScenario(path.join(dir, 'rename-eio'));
      const renameEioSpecs = path.join(renameEio.main, '.specs');
      const renameEioRun = runCli(HANDBACK_SCRIPT, ['run', renameEio.change, '--root', renameEio.main, '--json'], renameEio.main, handbackRenameFailEnv(renamePreload, {
        FLOW_COMET_HANDBACK_TEST_RENAME_FAIL: 'eio',
        FLOW_COMET_HANDBACK_TEST_RENAME_DIR: renameEioSpecs,
        FLOW_COMET_HANDBACK_TEST_RENAME_TARGET: 'CONTEXT.md',
      }));
      assertExit(renameEioRun, 1);
      const renameEioResult = parseCommandJson(renameEioRun);
      assertTrue(renameEioResult.status === 'stopped' && renameEioResult.code === 'unexpected-error',
        '非并发写错误应保持 unexpected-error：' + JSON.stringify({ status: renameEioResult.status, code: renameEioResult.code }));
      assertTrue(String(renameEioResult.message).includes('EIO'), '非并发写错误报文应保留原错误：' + String(renameEioResult.message));
      assertTrue(readText(path.join(renameEioSpecs, 'CONTEXT.md')) === HANDBACK_CONTEXT_BASE, 'EIO 停手时主仓 CONTEXT 应保持原样');
      assertTrue(listTmpFiles(renameEioSpecs).length === 0, 'EIO 后不得残留 .tmp 临时文件');

      // 真实归档路径的端到端：树里先真跑 archive 出口（归档出口按设计清空 activeChange——这正是交接在
      // 真实运行里拿到的树形态），再跑交接。夹具只铺「八个节点跑完、change 目录已搬进归档」的在途前提；
      // 完成态、声明标记与归档形态都由真实命令产生，不手写 state 假装归完。
      const archived = writeHandbackScenario(path.join(dir, 'post-archive'));
      const archivedDir = path.join(archived.tree, '.specs', 'archive', archived.archiveName);
      writeTreeState(archived.tree, {
        activeChange: archived.change,
        currentNode: 'archive',
        completedNodes: ['open', 'design', 'plan', 'execute', 'subagent-execute', 'review', 'verify'],
        enteredNodes: ['open', 'design', 'plan', 'execute', 'subagent-execute', 'review', 'verify', 'archive'],
        evidence: { archive: { summary: '归档完成', lessonsNomination: { scanned: 0, nominated: [], reasonIfNone: '无候选条目' } } },
        status: 'running',
        executionMode: 'subagent',
        directOverride: false,
        verifyFailures: 0,
      });
      // 归档出口的核对面：遗留清单要合规形状，归档 REVIEW 要在场（每条来源都要对得回发现）。
      writeFile(archived.tree, '.specs/archive/' + archived.archiveName + '/KNOWN-ISSUES.md', '# KNOWN-ISSUES\n\n无遗留问题\n');
      writeFile(archived.tree, '.specs/archive/' + archived.archiveName + '/REVIEW.md', '# REVIEW\n\n## 发现\n\n- 无\n');
      const archivedEnv = { FLOW_COMET_RUN_ROOT: archived.tree, FLOW_COMET_PROTOCOL: writeGuardProtocol(archived.tree) };
      const declared = runCli(STATE_SCRIPT, ['skill-load', 'archive', 'flow-comet-integration', '--prompt', 'flow-kit/prompts/7-integration.md'], archived.tree, archivedEnv);
      assertExit(declared, 0);
      const guardScript = path.join(REPO_ROOT, '.flow-comet', 'skills', 'flow-comet', 'scripts', 'workflow-guard.mjs');
      const archiveExit = runCli(guardScript, ['exit', 'archive', '--apply'], archived.tree, archivedEnv);
      assertExit(archiveExit, 0);
      assertOut(archiveExit, 'ALL CHECKS PASSED');
      assertOut(archiveExit, 'POST-ARCHIVE: 归档路径 .specs/archive/' + archived.archiveName);
      const archivedState = readStateFile(archived.tree);
      assertTrue(archivedState.activeChange === null && archivedState.status === 'completed',
        '归档出口 --apply 后树里的 state 应是真实归档形态（activeChange 清空 + completed）：'
        + JSON.stringify({ activeChange: archivedState.activeChange, status: archivedState.status }));
      const sha256Of = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
      const kiShaBefore = sha256Of(path.join(archivedDir, 'KNOWN-ISSUES.md'));
      const postArchiveRun = runCli(HANDBACK_SCRIPT, ['run', archived.change, '--root', archived.main], archived.main);
      assertExit(postArchiveRun, 0);
      assertOut(postArchiveRun, 'HANDBACK: ' + archived.change + '（completed）');
      assertOut(postArchiveRun, 'CHECKLIST:');
      assertOut(postArchiveRun, 'BACKUP SHA256:');
      assertOut(postArchiveRun, 'ARCHIVE KI: 未改');
      const archivedJournal = path.join(archived.tree, '.specs', archived.change, '.handback', 'journal.json');
      assertTrue(fs.existsSync(archivedJournal), '真实归档路径的交接应写 journal（进度锚）：' + archivedJournal);
      const archivedJournalData = JSON.parse(readText(archivedJournal));
      assertTrue(archivedJournalData.lastCompleted === 'checklist', 'journal 应记到清单步：' + String(archivedJournalData.lastCompleted));
      const archivedBackups = fs.readdirSync(path.join(archived.main, '.specs', 'backups'));
      if (archivedBackups.length !== 1) throw new Error('真实归档路径的交接应恰好留一份备份：' + archivedBackups.join(', '));
      assertTrue(fs.existsSync(path.join(archived.main, '.specs', 'backups', archivedBackups[0], 'CHECKSUMS.txt')), '交接备份缺校验和清单');
      const kiShaAfter = sha256Of(path.join(archivedDir, 'KNOWN-ISSUES.md'));
      assertTrue(kiShaAfter === kiShaBefore, '交接不得改动归档遗留清单：' + kiShaBefore + ' -> ' + kiShaAfter);
      assertTrue(sha256Of(path.join(archived.main, '.specs', 'archive', archived.archiveName, 'KNOWN-ISSUES.md')) === kiShaBefore,
        '交回主仓的归档遗留清单应与树里的冻结件逐字节一致（sha256）');

      // 跟踪 .specs 的项目：种子快照只收「被忽略」的面，CONTEXT / LESSONS / CHANGELOG 被跟踪 ⇒ 不在种子里。
      // 这类项目首跑交接必须能退到 git 的分叉提交取 base（否则停 merge-base-missing），且主仓与树两侧
      // 在分叉后各自的改动都要合进来（主仓那一行由另一个会话写、树侧是本次 change 的记录）。
      const trackedChange = 'tracked-demo';
      const trackedArchive = '2026-12-14-' + trackedChange;
      const trackedFixture = writeTrackedHandbackScenario(path.join(dir, 'tracked-specs'), trackedChange, trackedArchive);
      const trackedMain = trackedFixture.main;
      const trackedTree = trackedFixture.tree;
      const trackedRun = runCli(HANDBACK_SCRIPT, ['run', trackedChange, '--root', trackedMain], trackedMain);
      assertExit(trackedRun, 0);
      assertOut(trackedRun, 'HANDBACK: ' + trackedChange + '（completed）');
      assertOut(trackedRun, 'BASE: 种子快照缺 3 面，改用 git 分叉提交');
      assertOut(trackedRun, 'CONFLICTS: 无');
      const trackedContextText = readText(path.join(trackedMain, '.specs', 'CONTEXT.md'));
      assertTrue(trackedContextText.includes('| mainterm | 主仓后来加的术语 |') && trackedContextText.includes('| treeterm | 树术语 |'),
        '种子缺面时两侧改动都要由 git base 合进主仓：\n' + trackedContextText);
      const trackedLessonsText = readText(path.join(trackedMain, '.specs', 'LESSONS.md'));
      assertTrue(trackedLessonsText.includes('### L-003 · [proc] 主仓后来加的条目'), '主仓侧条目应保留：\n' + trackedLessonsText);
      assertTrue(trackedLessonsText.includes('### L-004 · [proc] 树条目'), '树侧条目应按主仓最大号续编成 L-004：\n' + trackedLessonsText);
      const trackedChangelogText = readText(path.join(trackedMain, '.specs', 'CHANGELOG.md'));
      assertTrue(trackedChangelogText.includes('| 主仓行 |') && trackedChangelogText.includes('| 树行 |'), '两侧的变更行都要在：\n' + trackedChangelogText);

      // 受限沙箱（强制 EPERM 回退）：收尾预检 / 树定位 / 分叉提交 base 读取（二进制 cat-file）/ 合并
      // 的 git 调用走共享捕获，CLI 结果与普通环境一致。
      const handbackPreload = writeGitEpermPreload(dir);
      const forcedTrackedChange = 'tracked-forced';
      const forcedTracked = writeTrackedHandbackScenario(path.join(dir, 'tracked-specs-forced'), forcedTrackedChange, '2026-12-14-' + forcedTrackedChange);
      const forcedTrackedRun = runCli(HANDBACK_SCRIPT, ['run', forcedTrackedChange, '--root', forcedTracked.main], forcedTracked.main, forcedGitEnv(handbackPreload));
      assertExit(forcedTrackedRun, 0);
      assertOut(forcedTrackedRun, 'HANDBACK: ' + forcedTrackedChange + '（completed）');
      assertOut(forcedTrackedRun, 'BASE: 种子快照缺 3 面，改用 git 分叉提交');
      assertOut(forcedTrackedRun, 'CONFLICTS: 无');
      const forcedTrackedContext = readText(path.join(forcedTracked.main, '.specs', 'CONTEXT.md'));
      assertTrue(forcedTrackedContext.includes('| mainterm | 主仓后来加的术语 |') && forcedTrackedContext.includes('| treeterm | 树术语 |'),
        '强制 EPERM 回退下收尾应合并主仓与树两侧（git 分叉提交 base）');

      // 跟踪 .specs 的项目：种子快照不带共享面，单侧删除也按 git 分叉提交判定——主仓删除且树未改的
      // 文件不得重建；树删除且主仓未改的文件安全删除；一侧删除一侧改过停下；分叉提交里没有的树侧新文件照常带回。
      const trackedDeleteMainChange = 'tracked-delete-main';
      const trackedDeleteMain = writeTrackedHandbackScenario(
        path.join(dir, 'tracked-delete-main'), trackedDeleteMainChange, '2026-12-14-' + trackedDeleteMainChange,
        { 'docs/old-main.md': '基线内容\n' },
      );
      fs.rmSync(path.join(trackedDeleteMain.main, 'docs', 'old-main.md'));
      writeFile(trackedDeleteMain.main, 'docs/main-only-new.md', '主仓新建内容\n');
      const trackedDeleteMainRun = runCli(HANDBACK_SCRIPT, ['run', trackedDeleteMainChange, '--root', trackedDeleteMain.main, '--json'], trackedDeleteMain.main);
      assertExit(trackedDeleteMainRun, 0);
      const trackedDeleteMainResult = parseCommandJson(trackedDeleteMainRun);
      assertTrue(trackedDeleteMainResult.status === 'completed',
        '跟踪项目主仓删除未改文件应照常完成交接：' + JSON.stringify({ code: trackedDeleteMainResult.code, message: trackedDeleteMainResult.message }));
      assertTrue(!fs.existsSync(path.join(trackedDeleteMain.main, 'docs', 'old-main.md')),
        '跟踪项目主仓已删除且树未改的文件不得被重建');
      assertTrue(Array.isArray(trackedDeleteMainResult.merge.files)
        && trackedDeleteMainResult.merge.files.some((row) => row.rel === 'docs/old-main.md' && row.action === 'unchanged'),
      '跟踪项目主仓删除应由 git 分叉提交判定为未重建（unchanged）：' + JSON.stringify(trackedDeleteMainResult.merge && trackedDeleteMainResult.merge.files));
      assertTrue(readText(path.join(trackedDeleteMain.main, 'docs', 'main-only-new.md')) === '主仓新建内容\n'
        && !fs.existsSync(path.join(trackedDeleteMain.tree, 'docs', 'main-only-new.md')),
      'git 分叉提交里没有的主仓独有新文件应保持原样');

      const trackedDeleteTreeChange = 'tracked-delete-tree';
      const trackedDeleteTree = writeTrackedHandbackScenario(
        path.join(dir, 'tracked-delete-tree'), trackedDeleteTreeChange, '2026-12-14-' + trackedDeleteTreeChange,
        { 'docs/old-tree.md': '基线内容\n' },
      );
      fs.rmSync(path.join(trackedDeleteTree.tree, 'docs', 'old-tree.md'));
      const trackedDeleteTreeRun = runCli(HANDBACK_SCRIPT, ['run', trackedDeleteTreeChange, '--root', trackedDeleteTree.main, '--json'], trackedDeleteTree.main);
      assertExit(trackedDeleteTreeRun, 0);
      const trackedDeleteTreeResult = parseCommandJson(trackedDeleteTreeRun);
      assertTrue(trackedDeleteTreeResult.status === 'completed',
        '跟踪项目树侧删除未改文件应照常完成交接：' + JSON.stringify({ code: trackedDeleteTreeResult.code, message: trackedDeleteTreeResult.message }));
      assertTrue(!fs.existsSync(path.join(trackedDeleteTree.main, 'docs', 'old-tree.md')),
        '跟踪项目树已删除且主仓未改的文件应被安全删除');
      assertTrue(Array.isArray(trackedDeleteTreeResult.merge.files)
        && trackedDeleteTreeResult.merge.files.some((row) => row.rel === 'docs/old-tree.md' && row.action === 'deleted')
        && Array.isArray(trackedDeleteTreeResult.merge.written) && trackedDeleteTreeResult.merge.written.includes('docs/old-tree.md'),
      '跟踪项目树侧删除应由 git 分叉提交判定并记下删除面：' + JSON.stringify(trackedDeleteTreeResult.merge));

      const trackedConflictMainChange = 'tracked-conflict-main';
      const trackedConflictMain = writeTrackedHandbackScenario(
        path.join(dir, 'tracked-conflict-main'), trackedConflictMainChange, '2026-12-14-' + trackedConflictMainChange,
        { 'docs/old-conflict.md': '基线内容\n' },
      );
      fs.rmSync(path.join(trackedConflictMain.main, 'docs', 'old-conflict.md'));
      writeFile(trackedConflictMain.tree, 'docs/old-conflict.md', '树侧改写\n');
      const trackedConflictMainBefore = readText(path.join(trackedConflictMain.main, '.specs', 'CONTEXT.md'));
      const trackedConflictMainRun = runCli(HANDBACK_SCRIPT, ['run', trackedConflictMainChange, '--root', trackedConflictMain.main], trackedConflictMain.main);
      assertExit(trackedConflictMainRun, 2);
      assertOut(trackedConflictMainRun, 'STOP: merge-conflict');
      assertOut(trackedConflictMainRun, 'docs/old-conflict.md');
      assertOut(trackedConflictMainRun, 'delete-vs-edit');
      assertTrue(!fs.existsSync(path.join(trackedConflictMain.main, 'docs', 'old-conflict.md')),
        '跟踪项目主仓删除对树侧编辑冲突不得重建主仓文件');
      assertTrue(readText(path.join(trackedConflictMain.main, '.specs', 'CONTEXT.md')) === trackedConflictMainBefore,
        '跟踪项目删除对编辑冲突停手时不得改写主仓其它共享面');

      const trackedConflictTreeChange = 'tracked-conflict-tree';
      const trackedConflictTree = writeTrackedHandbackScenario(
        path.join(dir, 'tracked-conflict-tree'), trackedConflictTreeChange, '2026-12-14-' + trackedConflictTreeChange,
        { 'docs/old-conflict-tree.md': '基线内容\n' },
      );
      fs.rmSync(path.join(trackedConflictTree.tree, 'docs', 'old-conflict-tree.md'));
      writeFile(trackedConflictTree.main, 'docs/old-conflict-tree.md', '主仓改写\n');
      const trackedConflictTreeBefore = readText(path.join(trackedConflictTree.main, '.specs', 'CONTEXT.md'));
      const trackedConflictTreeRun = runCli(HANDBACK_SCRIPT, ['run', trackedConflictTreeChange, '--root', trackedConflictTree.main], trackedConflictTree.main);
      assertExit(trackedConflictTreeRun, 2);
      assertOut(trackedConflictTreeRun, 'STOP: merge-conflict');
      assertOut(trackedConflictTreeRun, 'docs/old-conflict-tree.md');
      assertOut(trackedConflictTreeRun, 'delete-vs-edit');
      assertTrue(readText(path.join(trackedConflictTree.main, 'docs', 'old-conflict-tree.md')) === '主仓改写\n',
        '跟踪项目树侧删除对主仓编辑冲突不得删除主仓已改写的文件');
      assertTrue(readText(path.join(trackedConflictTree.main, '.specs', 'CONTEXT.md')) === trackedConflictTreeBefore,
        '跟踪项目删除对编辑冲突停手时不得改写主仓其它共享面');

      const trackedNewTreeChange = 'tracked-new-tree';
      const trackedNewTree = writeTrackedHandbackScenario(
        path.join(dir, 'tracked-new-tree'), trackedNewTreeChange, '2026-12-14-' + trackedNewTreeChange,
      );
      writeFile(trackedNewTree.tree, 'docs/new-tree.md', '树侧新建内容\n');
      const trackedNewTreeRun = runCli(HANDBACK_SCRIPT, ['run', trackedNewTreeChange, '--root', trackedNewTree.main, '--json'], trackedNewTree.main);
      assertExit(trackedNewTreeRun, 0);
      const trackedNewTreeResult = parseCommandJson(trackedNewTreeRun);
      assertTrue(trackedNewTreeResult.status === 'completed',
        '跟踪项目树侧新建文件应照常完成交接：' + JSON.stringify({ code: trackedNewTreeResult.code, message: trackedNewTreeResult.message }));
      assertTrue(readText(path.join(trackedNewTree.main, 'docs', 'new-tree.md')) === '树侧新建内容\n',
        'git 分叉提交里没有的树侧新文件应带回主仓');
      assertTrue(Array.isArray(trackedNewTreeResult.merge.files)
        && trackedNewTreeResult.merge.files.some((row) => row.rel === 'docs/new-tree.md' && row.action === 'created'),
      '树侧新文件应记为新建（created）：' + JSON.stringify(trackedNewTreeResult.merge && trackedNewTreeResult.merge.files));

      // 文件缺席语义：主仓删了而树未改的文件不被重建；树删了而主仓未改的文件被安全删除；
      // 主仓独有且基线/树都没有的文件保持原样。
      const mainDeleted = writeHandbackScenario(path.join(dir, 'absence-main-deleted'));
      writeFile(mainDeleted.seedDir, 'docs/old-main.md', '基线内容\n');
      writeFile(mainDeleted.tree, 'docs/old-main.md', '基线内容\n');
      const mainDeletedRun = runCli(HANDBACK_SCRIPT, ['run', mainDeleted.change, '--root', mainDeleted.main, '--json'], mainDeleted.main);
      assertExit(mainDeletedRun, 0);
      const mainDeletedResult = parseCommandJson(mainDeletedRun);
      assertTrue(mainDeletedResult.status === 'completed', '主仓删除未改文件应照常完成其余交接：' + JSON.stringify({ code: mainDeletedResult.code, message: mainDeletedResult.message }));
      assertTrue(!fs.existsSync(path.join(mainDeleted.main, 'docs', 'old-main.md')),
        '主仓已删除且树与基线一致的文件不得被重建');
      assertTrue(Array.isArray(mainDeletedResult.merge.files)
        && mainDeletedResult.merge.files.some((row) => row.rel === 'docs/old-main.md' && row.action === 'unchanged'),
      '主仓删除应记为未重建（unchanged）：' + JSON.stringify(mainDeletedResult.merge && mainDeletedResult.merge.files));

      const treeDeleted = writeHandbackScenario(path.join(dir, 'absence-tree-deleted'));
      writeFile(treeDeleted.main, 'docs/old-tree.md', '基线内容\n');
      writeFile(treeDeleted.seedDir, 'docs/old-tree.md', '基线内容\n');
      writeFile(treeDeleted.main, 'docs/main-only.md', '主仓独有内容\n');
      const treeDeletedRun = runCli(HANDBACK_SCRIPT, ['run', treeDeleted.change, '--root', treeDeleted.main, '--json'], treeDeleted.main);
      assertExit(treeDeletedRun, 0);
      const treeDeletedResult = parseCommandJson(treeDeletedRun);
      assertTrue(treeDeletedResult.status === 'completed', '树侧删除未改文件应照常完成其余交接：' + JSON.stringify({ code: treeDeletedResult.code, message: treeDeletedResult.message }));
      assertTrue(!fs.existsSync(path.join(treeDeleted.main, 'docs', 'old-tree.md')),
        '树已删除且主仓与基线一致的文件应被安全删除');
      assertTrue(Array.isArray(treeDeletedResult.merge.files)
        && treeDeletedResult.merge.files.some((row) => row.rel === 'docs/old-tree.md' && row.action === 'deleted')
        && Array.isArray(treeDeletedResult.merge.written) && treeDeletedResult.merge.written.includes('docs/old-tree.md'),
      '合并不应结果漏记删除面：' + JSON.stringify(treeDeletedResult.merge));
      assertTrue(readText(path.join(treeDeleted.main, 'docs', 'main-only.md')) === '主仓独有内容\n',
        '主仓独有且基线与树都没有的文件应保持原样');
      const treeDeletedJournal = JSON.parse(readText(path.join(treeDeleted.tree, '.specs', treeDeleted.change, '.handback', 'journal.json')));
      assertTrue(treeDeletedJournal.steps.some((step) => step.id === 'merge' && step.status === 'completed'),
        '树侧删除完成后 journal 应记合并步完成：' + JSON.stringify(treeDeletedJournal.steps));

      // 自定义分支前缀的真实交接：后续删树命令（nextCommand 与清单）都必须带上有效前缀。
      const prefixed = writePrefixedHandbackScenario(path.join(dir, 'prefixed'), 'demo', 'feat/');
      const prefixedRun = runCli(HANDBACK_SCRIPT, ['run', 'demo', '--root', prefixed.main, '--branch-prefix', 'feat/', '--json'], prefixed.main);
      assertExit(prefixedRun, 0);
      const prefixedResult = parseCommandJson(prefixedRun);
      assertTrue(prefixedResult.status === 'completed' && prefixedResult.branch === 'feat/demo' && prefixedResult.branchPrefix === 'feat/',
        '自定义分支前缀应按 feat/ 找到并处理树：' + JSON.stringify({ status: prefixedResult.status, code: prefixedResult.code, message: prefixedResult.message, branch: prefixedResult.branch }));
      assertTrue(String(prefixedResult.nextCommand).includes('--branch-prefix feat/'),
        '后续删树命令应保留生效的分支前缀：' + prefixedResult.nextCommand);
      assertTrue(String(prefixedResult.checklist.removeTree.command).includes('--branch-prefix feat/'),
        '清单里的删树命令应保留生效的分支前缀：' + prefixedResult.checklist.removeTree.command);

      // 主仓 state 配 feat/、本次显式选缺省 change/：后续重试/删树命令必须显式保留 --branch-prefix change/，
      // 否则会按 state 的 feat/ 去选另一棵树。
      const prefixedDefault = writePrefixedHandbackScenario(path.join(dir, 'prefixed-default'), 'demo', 'change/');
      writeFile(prefixedDefault.main, '.flow-comet/flow-comet-state.json', JSON.stringify({ branchPrefix: 'feat/' }, null, 2) + '\n');
      const prefixedDefaultRun = runCli(HANDBACK_SCRIPT, ['run', 'demo', '--root', prefixedDefault.main, '--branch-prefix', 'change/', '--json'], prefixedDefault.main);
      assertExit(prefixedDefaultRun, 0);
      const prefixedDefaultResult = parseCommandJson(prefixedDefaultRun);
      assertTrue(prefixedDefaultResult.status === 'completed' && prefixedDefaultResult.branch === 'change/demo' && prefixedDefaultResult.branchPrefix === 'change/',
        '主仓 state 配 feat/ 时显式 change/ 运行应找到 change/ 树：' + JSON.stringify({ status: prefixedDefaultResult.status, code: prefixedDefaultResult.code, message: prefixedDefaultResult.message, branch: prefixedDefaultResult.branch }));
      assertTrue(String(prefixedDefaultResult.nextCommand).includes('--branch-prefix change/'),
        '后续删树命令应显式保留生效的缺省前缀（不被主仓 state 的 feat/ 覆盖）：' + prefixedDefaultResult.nextCommand);
      assertTrue(String(prefixedDefaultResult.checklist.removeTree.command).includes('--branch-prefix change/'),
        '清单里的删树命令应显式保留生效的缺省前缀：' + prefixedDefaultResult.checklist.removeTree.command);

      // 既有条目的标题编辑（主仓未改）应合并成功、不续编、编号合法。
      const editFixture = writeHandbackScenario(path.join(dir, 'lesson-heading-edit'));
      const editBaseText = '# LESSONS\n\n### L-001 Alpha\n\n正文\n\n';
      const editTreeText = '# LESSONS\n\n### L-001 Alpha corrected\n\n正文\n\n';
      writeFile(editFixture.seedDir, '.specs/LESSONS.md', editBaseText);
      writeFile(editFixture.main, '.specs/LESSONS.md', editBaseText);
      writeFile(editFixture.tree, '.specs/LESSONS.md', editTreeText);
      const editRun = runCli(HANDBACK_SCRIPT, ['run', editFixture.change, '--root', editFixture.main, '--json'], editFixture.main);
      assertExit(editRun, 0);
      const editResult = parseCommandJson(editRun);
      assertTrue(editResult.status === 'completed' && Array.isArray(editResult.renumber.mapping) && editResult.renumber.mapping.length === 0,
        '标题编辑不应被续编成新号：' + JSON.stringify({ status: editResult.status, code: editResult.code, message: editResult.message, renumber: editResult.renumber }));
      const editLessonsText = readText(path.join(editFixture.main, '.specs', 'LESSONS.md'));
      assertTrue(editLessonsText.includes('### L-001 Alpha corrected') && editLessonsText.includes('### L-001'),
        '主仓应写入标题编辑且保留 L-001 编号：\n' + editLessonsText);
      assertTrue(editResult.lessons !== null && editResult.lessons.after === 1, '标题编辑后编号校验应通过且最大号为 1：' + JSON.stringify(editResult.lessons));
    },
  },

  {
    name: 'O5 收尾交接停止面：同行冲突停手不写坏 / 主仓已有归档 / 未交接不许删树 / 未跑完停',
    run: (dir) => {
      const conflict = writeHandbackScenario(path.join(dir, 'conflict'), { conflict: true });
      const contextFile = path.join(conflict.main, '.specs', 'CONTEXT.md');
      const before = readText(contextFile);
      const stopped = runCli(HANDBACK_SCRIPT, ['run', conflict.change, '--root', conflict.main], conflict.main);
      assertExit(stopped, 2);
      assertOut(stopped, 'STOP: merge-conflict');
      assertOut(stopped, 'CONFLICT: .specs/CONTEXT.md（same-unit）keys=row:alpha');
      assertOut(stopped, 'LAST-COMPLETED: archive-copy');
      assertOut(stopped, 'NEXT: ');
      assertTrue(readText(contextFile) === before, '冲突停手时主仓 CONTEXT 被改写');
      if (fs.readdirSync(path.join(conflict.main, '.specs', 'backups')).length !== 1) {
        throw new Error('冲突停手前应先写一份可回滚备份');
      }

      // AC-9 失败注入（第 3 步 applyMergePlan 失败后重跑）：树里的条目在首跑就改过号，重跑时计划
      // 算不出映射——journal 里已完成的续编步骤必须被复用：不删树、不删备份、不丢映射。
      const journalFile = path.join(conflict.tree, '.specs', conflict.change, '.handback', 'journal.json');
      const journalBefore = JSON.parse(readText(journalFile));
      const renumberBefore = journalBefore.steps.find((step) => step.id === 'renumber');
      assertTrue(renumberBefore !== undefined && renumberBefore.status === 'completed', '失败注入前续编步应已完成');
      assertTrue(Array.isArray(renumberBefore.detail.mapping) && renumberBefore.detail.mapping.length === 1
        && renumberBefore.detail.mapping[0].old === 'L-004' && renumberBefore.detail.mapping[0].new === 'L-005',
      '首跑应记下 L-004→L-005 映射：' + JSON.stringify(renumberBefore.detail.mapping));
      const backupsBefore = fs.readdirSync(path.join(conflict.main, '.specs', 'backups')).join(',');
      const rerun = runCli(HANDBACK_SCRIPT, ['run', conflict.change, '--root', conflict.main, '--json'], conflict.main);
      assertExit(rerun, 2);
      const rerunResult = parseCommandJson(rerun);
      assertTrue(rerunResult.status === 'stopped' && rerunResult.code === 'merge-conflict', '重跑应停在原处：' + String(rerunResult.code));
      assertTrue(rerunResult.lastCompleted === 'archive-copy', '停因应点名最后完成步：' + String(rerunResult.lastCompleted));
      assertTrue(rerunResult.renumber.reused === true, '重跑应复用 journal 的映射并标 reused：' + JSON.stringify(rerunResult.renumber));
      assertTrue(JSON.stringify(rerunResult.renumber.mapping) === JSON.stringify(renumberBefore.detail.mapping), '重跑丢了编号映射：' + JSON.stringify(rerunResult.renumber.mapping));
      assertTrue(JSON.stringify(rerunResult.checklist.mapping) === JSON.stringify(renumberBefore.detail.mapping), '重跑清单丢了编号映射：' + JSON.stringify(rerunResult.checklist.mapping));
      const renumberAfter = JSON.parse(readText(journalFile)).steps.find((step) => step.id === 'renumber');
      assertTrue(JSON.stringify(renumberAfter) === JSON.stringify(renumberBefore), '重跑改写了 journal 的续编步（映射被覆盖）');
      assertTrue(fs.existsSync(conflict.tree), '重跑停手时删了树');
      assertTrue(fs.readdirSync(path.join(conflict.main, '.specs', 'backups')).join(',') === backupsBefore, '重跑停手时删/加了备份');
      assertTrue(readText(contextFile) === before, '重跑停手时主仓 CONTEXT 被改写');

      const existing = writeHandbackScenario(path.join(dir, 'existing'), { archiveExists: true });
      const archiveStopped = runCli(HANDBACK_SCRIPT, ['run', existing.change, '--root', existing.main], existing.main);
      assertExit(archiveStopped, 2);
      assertOut(archiveStopped, 'STOP: archive-exists');
      assertTrue(!fs.existsSync(path.join(existing.main, '.specs', 'backups')), '主仓已有同名归档时不应开始备份');

      const fresh = writeHandbackScenario(path.join(dir, 'fresh'));
      const premature = runCli(HANDBACK_SCRIPT, ['remove-tree', fresh.change, '--root', fresh.main, '--yes'], fresh.main);
      assertExit(premature, 2);
      assertOut(premature, 'STOP: journal-incomplete');
      assertTrue(fs.existsSync(fresh.tree), '未交接就删了树');

      const running = writeHandbackScenario(path.join(dir, 'running'), { running: true });
      const runningStopped = runCli(HANDBACK_SCRIPT, ['run', running.change, '--root', running.main], running.main);
      assertExit(runningStopped, 2);
      assertOut(runningStopped, 'STOP: change-not-finished');

      // 空 activeChange + status=running 不是已归档（null 与空串同判）：必须落 change-not-finished。
      const emptyRunning = writeHandbackScenario(path.join(dir, 'empty-running'));
      writeTreeState(emptyRunning.tree, { activeChange: null, status: 'running' });
      const emptyRunningStopped = runCli(HANDBACK_SCRIPT, ['run', emptyRunning.change, '--root', emptyRunning.main], emptyRunning.main);
      assertExit(emptyRunningStopped, 2);
      assertOut(emptyRunningStopped, 'STOP: change-not-finished');
      const emptyStringRunning = writeHandbackScenario(path.join(dir, 'empty-string-running'));
      writeTreeState(emptyStringRunning.tree, { activeChange: '', status: 'running' });
      const emptyStringRunningStopped = runCli(HANDBACK_SCRIPT, ['run', emptyStringRunning.change, '--root', emptyStringRunning.main], emptyStringRunning.main);
      assertExit(emptyStringRunningStopped, 2);
      assertOut(emptyStringRunningStopped, 'STOP: change-not-finished');

      // 同 change 的归档目录匹配多于一份：不猜用哪一份，落 archive-ambiguous 且不产生备份。
      const ambiguousArchive = writeHandbackScenario(path.join(dir, 'archive-ambiguous'));
      writeFile(ambiguousArchive.tree, '.specs/archive/2026-12-15-' + ambiguousArchive.change + '/SUMMARY.md', '# SUMMARY\n\n第二份同名归档\n');
      const ambiguousArchiveStopped = runCli(HANDBACK_SCRIPT, ['run', ambiguousArchive.change, '--root', ambiguousArchive.main], ambiguousArchive.main);
      assertExit(ambiguousArchiveStopped, 2);
      assertOut(ambiguousArchiveStopped, 'STOP: archive-ambiguous');
      assertTrue(!fs.existsSync(path.join(ambiguousArchive.main, '.specs', 'backups')), '归档歧义应在备份之前停下');

      // 删除对编辑冲突：一侧删了、另一侧改了同一文件时停手且不写主仓。
      const mainDeleteConflict = writeHandbackScenario(path.join(dir, 'delete-conflict-main'));
      writeFile(mainDeleteConflict.seedDir, 'docs/old-conflict.md', '基线内容\n');
      writeFile(mainDeleteConflict.tree, 'docs/old-conflict.md', '树侧改写\n');
      const mainDeleteStopped = runCli(HANDBACK_SCRIPT, ['run', mainDeleteConflict.change, '--root', mainDeleteConflict.main], mainDeleteConflict.main);
      assertExit(mainDeleteStopped, 2);
      assertOut(mainDeleteStopped, 'STOP: merge-conflict');
      assertOut(mainDeleteStopped, 'docs/old-conflict.md');
      assertOut(mainDeleteStopped, 'delete-vs-edit');
      assertTrue(!fs.existsSync(path.join(mainDeleteConflict.main, 'docs', 'old-conflict.md')), '删除对编辑冲突不得重建主仓文件');
      assertTrue(readText(path.join(mainDeleteConflict.main, '.specs', 'CONTEXT.md')) === HANDBACK_CONTEXT_BASE,
        '删除对编辑冲突停手时主仓 CONTEXT 不得被改写');

      const treeDeleteConflict = writeHandbackScenario(path.join(dir, 'delete-conflict-tree'));
      writeFile(treeDeleteConflict.main, 'docs/old-conflict.md', '主仓改写\n');
      writeFile(treeDeleteConflict.seedDir, 'docs/old-conflict.md', '基线内容\n');
      const treeDeleteStopped = runCli(HANDBACK_SCRIPT, ['run', treeDeleteConflict.change, '--root', treeDeleteConflict.main], treeDeleteConflict.main);
      assertExit(treeDeleteStopped, 2);
      assertOut(treeDeleteStopped, 'STOP: merge-conflict');
      assertOut(treeDeleteStopped, 'docs/old-conflict.md');
      assertOut(treeDeleteStopped, 'delete-vs-edit');
      assertTrue(readText(path.join(treeDeleteConflict.main, 'docs', 'old-conflict.md')) === '主仓改写\n',
        '删除对编辑冲突不得删除主仓已改写的文件');
      assertTrue(readText(path.join(treeDeleteConflict.main, '.specs', 'CONTEXT.md')) === HANDBACK_CONTEXT_BASE,
        '删除对编辑冲突停手时主仓 CONTEXT 不得被改写');

      // 条目身份歧义：在改号/备份写盘前停下，主仓与树的 LESSONS 均保持原样。
      const ambiguous = writeHandbackScenario(path.join(dir, 'lesson-ambiguous'));
      const ambiguousBase = '# LESSONS\n\n### L-001 Alpha\n\n正文\n\n';
      const ambiguousTree = '# LESSONS\n\n### L-001 Alpha corrected\n\n正文\n\n### L-001 Gamma\n\n正文\n\n';
      writeFile(ambiguous.seedDir, '.specs/LESSONS.md', ambiguousBase);
      writeFile(ambiguous.main, '.specs/LESSONS.md', ambiguousBase);
      writeFile(ambiguous.tree, '.specs/LESSONS.md', ambiguousTree);
      const ambiguousRun = runCli(HANDBACK_SCRIPT, ['run', ambiguous.change, '--root', ambiguous.main], ambiguous.main);
      assertExit(ambiguousRun, 2);
      assertOut(ambiguousRun, 'STOP: lessons-numbering');
      assertTrue(readText(path.join(ambiguous.main, '.specs', 'LESSONS.md')) === ambiguousBase,
        '身份歧义停手不得改写主仓 LESSONS');
      assertTrue(readText(path.join(ambiguous.tree, '.specs', 'LESSONS.md')) === ambiguousTree,
        '身份歧义停手不得改写树的 LESSONS');
      assertTrue(!fs.existsSync(path.join(ambiguous.main, '.specs', 'backups')),
        '身份歧义应在任何备份/改写之前停下');

      // 树里新增条目与既有条目同号（两条共用旧编号）：计划阶段判重复并停下，两棵 LESSONS 原样保留，
      // 也不产生备份或归档复制等部分写入。
      const duplicateLessons = writeHandbackScenario(path.join(dir, 'lesson-duplicate-number'));
      const duplicateBaseText = '# LESSONS\n\n### L-001 Alpha\n\n正文\n\n';
      const duplicateTreeText = duplicateBaseText + '### L-001 Beta\n\n正文\n\n';
      writeFile(duplicateLessons.seedDir, '.specs/LESSONS.md', duplicateBaseText);
      writeFile(duplicateLessons.main, '.specs/LESSONS.md', duplicateBaseText);
      writeFile(duplicateLessons.tree, '.specs/LESSONS.md', duplicateTreeText);
      const duplicateRun = runCli(HANDBACK_SCRIPT, ['run', duplicateLessons.change, '--root', duplicateLessons.main], duplicateLessons.main);
      assertExit(duplicateRun, 2);
      assertOut(duplicateRun, 'STOP: lessons-numbering');
      assertOut(duplicateRun, '重复');
      assertTrue(readText(path.join(duplicateLessons.main, '.specs', 'LESSONS.md')) === duplicateBaseText,
        '树里同号重复条目停手不得改写主仓 LESSONS');
      assertTrue(readText(path.join(duplicateLessons.tree, '.specs', 'LESSONS.md')) === duplicateTreeText,
        '树里同号重复条目停手不得改写树的 LESSONS');
      assertTrue(!fs.existsSync(path.join(duplicateLessons.main, '.specs', 'backups')),
        '树里同号重复条目应在任何备份之前停下');
      assertTrue(!fs.existsSync(path.join(duplicateLessons.main, '.specs', 'archive', duplicateLessons.archiveName)),
        '树里同号重复条目应在归档复制之前停下');
    },
  },

  {
    name: 'O6 备份阈值与清理：默认不删 / 超阈值列候选 / --yes 只删候选 / 非法阈值回落并告警',
    run: (dir) => {
      const project = path.join(dir, 'prune');
      initRepo(project, 'dev');
      writeFile(project, 'README.md', '# fixture\n');
      commitAll(project);
      writeChangeArtifactDir(project);
      writeState(project, {
        activeChange: CHANGE_ID, currentNode: 'subagent-execute', status: 'running',
        completedNodes: ['open', 'design', 'plan', 'execute'], enteredNodes: ['open', 'design', 'plan', 'execute', 'subagent-execute'],
        executionMode: 'subagent',
      });
      writeGuardProtocol(project);
      const names = writeBackupDirs(project, { count: 3 });
      const env = { FLOW_COMET_RUN_ROOT: project, FLOW_COMET_PROTOCOL: path.join(project, 'reference', 'workflow-protocol.json') };
      const backupRoot = path.join(project, '.specs', 'backups');

      const statusDefault = runCli(STATE_SCRIPT, ['status'], project, env);
      assertExit(statusDefault, 0);
      assertOut(statusDefault, 'BACKUPS: 3 份 /');
      assertOut(statusDefault, '阈值 5 份 / 200MB');
      assertNotOut(statusDefault, '超过阈值');

      const underThreshold = runCli(STATE_SCRIPT, ['backup-prune'], project, env);
      assertExit(underThreshold, 0);
      assertOut(underThreshold, 'CANDIDATES: 无（未超阈值）');
      assertOut(underThreshold, 'PRUNE: 未删除任何目录');

      const over = runCli(STATE_SCRIPT, ['backup-prune'], project, { ...env, FLOW_COMET_BACKUP_MAX_COUNT: '2' });
      assertExit(over, 2);
      assertOut(over, 'CANDIDATE: ' + names[0]);
      assertOut(over, 'STOP: backup-prune-confirmation-required');
      assertOut(over, 'RECOVERY: ');
      assertOut(over, 'NEXT: ');
      if (fs.readdirSync(backupRoot).length !== 3) throw new Error('未确认时删了备份');

      const confirmed = runCli(STATE_SCRIPT, ['backup-prune', '--yes'], project, { ...env, FLOW_COMET_BACKUP_MAX_COUNT: '2' });
      assertExit(confirmed, 0);
      assertOut(confirmed, 'PRUNED: ' + names[0]);
      assertOut(confirmed, 'PRUNED: 1 份 /');
      assertOut(confirmed, 'BACKUPS: 剩余 2 份');
      const remaining = fs.readdirSync(backupRoot).sort();
      if (remaining.join(',') !== [names[1], names[2]].sort().join(',')) {
        throw new Error('--yes 应只删列出的候选，实际剩余：' + remaining.join(', '));
      }

      const invalidEnv = runCli(STATE_SCRIPT, ['status'], project, { ...env, FLOW_COMET_BACKUP_MAX_COUNT: 'x' });
      assertExit(invalidEnv, 0);
      assertOut(invalidEnv, 'FLOW_COMET_BACKUP_MAX_COUNT 取值 "x" 不是非负整数——按默认 5 处理');
      assertOut(invalidEnv, '阈值 5 份 / 200MB');

      // 严格 verify / 安全 restore CLI（同 workflow-state 入口；固定 JSON 字段与退出码）。
      const validName = '20260101-120000-demo-handback';
      const validBackup = path.join(backupRoot, validName);
      const backupFiles = {
        'meta.json': '{"change":"demo"}\n',
        'mapping.json': '[]\n',
        'branch.txt': 'feat/demo\nabc\n',
        'README.txt': '还原说明\n',
        'main/.specs/CONTEXT.md': '# CONTEXT\n',
        'tree/.specs/demo/CHANGE.md': '# CHANGE\n',
      };
      let manifest = '';
      for (const [rel, text] of Object.entries(backupFiles)) {
        writeFile(validBackup, rel, text);
        manifest += createHash('sha256').update(text, 'utf8').digest('hex') + '  ' + rel + '\n';
      }
      writeFile(validBackup, 'CHECKSUMS.txt', manifest);
      const stateBefore = readText(path.join(project, '.flow-comet', 'flow-comet-state.json'));
      const verifyOk = runCli(STATE_SCRIPT, ['backup-verify', validName, '--root', project], project, env);
      assertExit(verifyOk, 0);
      assertOut(verifyOk, 'VERIFY: ok');
      const verifyJson = runCli(STATE_SCRIPT, ['backup-verify', validName, '--root', project, '--json'], project, env);
      assertExit(verifyJson, 0);
      const verifyPayload = parseCommandJson(verifyJson);
      assertTrue(JSON.stringify(Object.keys(verifyPayload).sort()) === JSON.stringify(['backup', 'ok', 'problems', 'rows']),
        'backup-verify JSON 字段应固定：' + JSON.stringify(Object.keys(verifyPayload)));
      assertTrue(verifyPayload.ok === true && verifyPayload.backup === validBackup && verifyPayload.problems.length === 0
        && verifyPayload.rows.length === Object.keys(backupFiles).length,
      'backup-verify JSON 应回报备份与逐行校验结果：' + JSON.stringify(verifyPayload));
      const extraBackup = path.join(backupRoot, '20260101-130000-demo-handback');
      copyTreePortable(validBackup, extraBackup);
      writeFile(extraBackup, 'extra.txt', '清单外普通文件\n');
      const extraVerify = runCli(STATE_SCRIPT, ['backup-verify', extraBackup, '--root', project], project, env);
      assertExit(extraVerify, 2);
      assertOut(extraVerify, '清单外普通文件');
      const outOfBounds = path.join(backupRoot, '20260101-140000-demo-handback');
      writeFile(outOfBounds, 'CHECKSUMS.txt', createHash('sha256').update('x').digest('hex') + '  ../escape\n');
      const boundsVerify = runCli(STATE_SCRIPT, ['backup-verify', outOfBounds, '--root', project], project, env);
      assertExit(boundsVerify, 2);
      assertOut(boundsVerify, '越界');
      const missingFile = path.join(backupRoot, '20260101-150000-demo-handback');
      writeFile(missingFile, 'CHECKSUMS.txt', createHash('sha256').update('x').digest('hex') + '  main/missing.txt\n');
      const missingFileVerify = runCli(STATE_SCRIPT, ['backup-verify', missingFile, '--root', project], project, env);
      assertExit(missingFileVerify, 2);
      assertOut(missingFileVerify, '备份文件缺失');
      const missingBackupVerify = runCli(STATE_SCRIPT, ['backup-verify', 'no-such-backup', '--root', project, '--json'], project, env);
      assertExit(missingBackupVerify, 2);
      const missingBackupPayload = parseCommandJson(missingBackupVerify);
      assertTrue(missingBackupPayload.ok === false && missingBackupPayload.rows.length === 0 && missingBackupPayload.problems.length > 0,
        '备份不存在应校验失败并给固定字段：' + JSON.stringify(missingBackupPayload));
      const verifyUsage = runCli(STATE_SCRIPT, ['backup-verify', '--root', project], project, env);
      assertExit(verifyUsage, 1);
      assertOut(verifyUsage, 'backup-verify');

      const restoreParent = path.join(project, 'restore-parent');
      fs.mkdirSync(restoreParent, { recursive: true });
      const target = path.join(restoreParent, 'restored');
      const noYes = runCli(STATE_SCRIPT, ['backup-restore', validName, '--target', target, '--root', project], project, env);
      assertExit(noYes, 2);
      assertOut(noYes, 'STOP: confirmation-required');
      assertOut(noYes, 'TARGET: ' + target);
      assertTrue(!fs.existsSync(target) && fs.readdirSync(restoreParent).length === 0, '缺 --yes 不得创建任何路径');
      const noYesJson = runCli(STATE_SCRIPT, ['backup-restore', validName, '--target', target, '--root', project, '--json'], project, env);
      assertExit(noYesJson, 2);
      const noYesPayload = parseCommandJson(noYesJson);
      assertTrue(JSON.stringify(Object.keys(noYesPayload).sort()) === JSON.stringify(['backup', 'files', 'ok', 'problems', 'target']),
        'backup-restore JSON 字段应固定：' + JSON.stringify(Object.keys(noYesPayload)));
      assertTrue(noYesPayload.ok === false && noYesPayload.backup === validBackup && noYesPayload.target === target
        && noYesPayload.files.length === 0 && noYesPayload.problems.length > 0,
      '确认停止也应输出固定字段单对象：' + JSON.stringify(noYesPayload));
      const restored = runCli(STATE_SCRIPT, ['backup-restore', validName, '--target', target, '--root', project, '--yes', '--json'], project, env);
      assertExit(restored, 0);
      const restoredPayload = parseCommandJson(restored);
      assertTrue(restoredPayload.ok === true && restoredPayload.backup === validBackup && restoredPayload.target === target
        && restoredPayload.problems.length === 0, '还原成功 JSON 应回报 ok/backup/target/空 problems：' + JSON.stringify(restoredPayload));
      assertTrue(JSON.stringify(restoredPayload.files.slice().sort()) === JSON.stringify(Object.keys(backupFiles).concat('CHECKSUMS.txt').sort()),
        '还原 files 应列出完整快照布局：' + JSON.stringify(restoredPayload.files));
      const restoredVerify = runCli(STATE_SCRIPT, ['backup-verify', target, '--root', project], project, env);
      assertExit(restoredVerify, 0);
      assertOut(restoredVerify, 'VERIFY: ok');
      assertTrue(fs.readdirSync(restoreParent).join(',') === 'restored', '还原后父目录不得残留 staging');
      assertTrue(readText(path.join(project, '.flow-comet', 'flow-comet-state.json')) === stateBefore, '还原不得改写活项目 state');
      assertTrue(gitRun(project, ['branch', '--show-current']).trim() === 'dev', '还原不得切换分支');

      // 目标已存在（文件 / 空目录 / 断链）与父目录缺失：一律 exit 2、不改写、不创建任何路径。
      writeFile(restoreParent, 'occupied-file', 'keep\n');
      const occupiedFile = path.join(restoreParent, 'occupied-file');
      const existingFileRes = runCli(STATE_SCRIPT, ['backup-restore', validName, '--target', occupiedFile, '--root', project, '--yes'], project, env);
      assertExit(existingFileRes, 2);
      assertOut(existingFileRes, 'STOP: target-exists');
      assertTrue(readText(occupiedFile) === 'keep\n', '拒绝时不得改写已存在文件');
      const occupiedDir = path.join(restoreParent, 'occupied-dir');
      fs.mkdirSync(occupiedDir);
      const existingDirRes = runCli(STATE_SCRIPT, ['backup-restore', validName, '--target', occupiedDir, '--root', project, '--yes'], project, env);
      assertExit(existingDirRes, 2);
      assertOut(existingDirRes, 'STOP: target-exists');
      assertTrue(fs.existsSync(occupiedDir) && fs.readdirSync(occupiedDir).length === 0, '拒绝时不得改写已存在空目录');
      const brokenTarget = path.join(restoreParent, 'broken-link');
      const brokenDest = path.join(restoreParent, 'no-such-dest');
      fs.symlinkSync(brokenDest, brokenTarget, process.platform === 'win32' ? 'junction' : 'file');
      const brokenRes = runCli(STATE_SCRIPT, ['backup-restore', validName, '--target', brokenTarget, '--root', project, '--yes', '--json'], project, env);
      assertExit(brokenRes, 2);
      const brokenPayload = parseCommandJson(brokenRes);
      assertTrue(brokenPayload.ok === false && brokenPayload.problems.some((line) => line.includes('目标已存在')),
        '断链目标应按 lstat 拒绝：' + JSON.stringify(brokenPayload));
      assertTrue(fs.lstatSync(brokenTarget).isSymbolicLink() && !fs.existsSync(brokenDest),
        '断链目标应保持原样且不创建指向路径');
      const missingParentTarget = path.join(restoreParent, 'no-parent', 'restored');
      const missingParentRes = runCli(STATE_SCRIPT, ['backup-restore', validName, '--target', missingParentTarget, '--root', project, '--yes', '--json'], project, env);
      assertExit(missingParentRes, 2);
      const missingParentPayload = parseCommandJson(missingParentRes);
      assertTrue(missingParentPayload.ok === false && missingParentPayload.problems.some((line) => line.includes('父目录')),
        '父目录缺失应拒绝：' + JSON.stringify(missingParentPayload));
      assertTrue(!fs.existsSync(path.join(restoreParent, 'no-parent')), '父目录缺失不得创建任何目录或路径');
      // 父路径含非目录组件（<已存在普通文件>/child）：归 target-parent-missing，保持 exit 2 与固定 JSON。
      const fileParentTarget = path.join(occupiedFile, 'child');
      const fileParentRes = runCli(STATE_SCRIPT, ['backup-restore', validName, '--target', fileParentTarget, '--root', project, '--yes', '--json'], project, env);
      assertExit(fileParentRes, 2);
      const fileParentPayload = parseCommandJson(fileParentRes);
      assertTrue(JSON.stringify(Object.keys(fileParentPayload).sort()) === JSON.stringify(['backup', 'files', 'ok', 'problems', 'target'])
        && fileParentPayload.ok === false && fileParentPayload.target === fileParentTarget
        && fileParentPayload.problems.some((line) => line.includes('父目录')),
      '父路径含普通文件组件应归 target-parent-missing 并输出固定 JSON：' + JSON.stringify(fileParentPayload));
      assertTrue(readText(occupiedFile) === 'keep\n' && !fs.existsSync(fileParentTarget),
        '父路径含普通文件组件被拒时不得改写普通文件或创建子路径');
      // 目标位于备份目录之内：拒绝（exit 2 + 固定 JSON），不在备份源内建目标/staging。
      const backupEntriesBeforeInside = fs.readdirSync(validBackup).sort();
      const insideBackupTarget = path.join(validBackup, 'restored-inside');
      const insideBackupRes = runCli(STATE_SCRIPT, ['backup-restore', validName, '--target', insideBackupTarget, '--root', project, '--yes', '--json'], project, env);
      assertExit(insideBackupRes, 2);
      const insideBackupPayload = parseCommandJson(insideBackupRes);
      assertTrue(JSON.stringify(Object.keys(insideBackupPayload).sort()) === JSON.stringify(['backup', 'files', 'ok', 'problems', 'target'])
        && insideBackupPayload.ok === false && insideBackupPayload.backup === validBackup && insideBackupPayload.target === insideBackupTarget
        && insideBackupPayload.problems.some((line) => line.includes('备份目录之内')),
      '目标位于备份目录之内应拒绝并输出固定 JSON：' + JSON.stringify(insideBackupPayload));
      assertTrue(!fs.existsSync(insideBackupTarget)
        && fs.readdirSync(validBackup).sort().join(',') === backupEntriesBeforeInside.join(','),
      '目标位于备份目录之内被拒时不得创建目标、残留 staging 或改写备份');
      const subInsideBackupTarget = path.join(validBackup, 'main', 'restored-inside-sub');
      const subInsideBackupRes = runCli(STATE_SCRIPT, ['backup-restore', validName, '--target', subInsideBackupTarget, '--root', project, '--yes', '--json'], project, env);
      assertExit(subInsideBackupRes, 2);
      const subInsideBackupPayload = parseCommandJson(subInsideBackupRes);
      assertTrue(subInsideBackupPayload.ok === false && subInsideBackupPayload.problems.some((line) => line.includes('备份目录之内')),
        '备份目录子目录目标应同样拒绝：' + JSON.stringify(subInsideBackupPayload));
      assertTrue(!fs.existsSync(subInsideBackupTarget) && fs.readdirSync(validBackup).sort().join(',') === backupEntriesBeforeInside.join(','),
        '备份子目录目标被拒时不得创建目标、残留 staging 或改写备份');

      // 备份严格校验失败先停；修好备份后重跑成功（恢复用例）。
      const corruptRestoreTarget = path.join(restoreParent, 'from-corrupt');
      const corruptRestore = runCli(STATE_SCRIPT, ['backup-restore', extraBackup, '--target', corruptRestoreTarget, '--root', project, '--yes'], project, env);
      assertExit(corruptRestore, 2);
      assertOut(corruptRestore, '清单外普通文件');
      assertTrue(!fs.existsSync(corruptRestoreTarget), '备份校验失败不得创建目标');
      fs.rmSync(path.join(extraBackup, 'extra.txt'));
      const recoveredRestore = runCli(STATE_SCRIPT, ['backup-restore', extraBackup, '--target', corruptRestoreTarget, '--root', project, '--yes'], project, env);
      assertExit(recoveredRestore, 0);
      assertOut(recoveredRestore, 'RESTORED: ' + corruptRestoreTarget);

      // 意外 IO（staging → 目标 rename 抛 EIO）：清 staging、目标不出现、exit 1；去掉注入后重跑成功（恢复用例）。
      const preload = writeRestoreRenameFailPreload(dir);
      const renameFailTarget = path.join(restoreParent, 'rename-fail-target');
      const entriesBeforeRenameFail = fs.readdirSync(restoreParent).sort();
      const renameFailRes = runCli(STATE_SCRIPT, ['backup-restore', validName, '--target', renameFailTarget, '--root', project, '--yes'], project, {
        ...env,
        NODE_OPTIONS: '--require ' + JSON.stringify(preload.split('\\').join('/')),
        FLOW_COMET_RESTORE_TEST_RENAME_FAIL: 'eio',
        FLOW_COMET_RESTORE_TEST_TARGET: path.basename(renameFailTarget),
      });
      assertExit(renameFailRes, 1);
      assertOut(renameFailRes, 'EIO');
      assertTrue(!fs.existsSync(renameFailTarget), 'rename 失败后目标不得出现');
      assertTrue(fs.readdirSync(restoreParent).sort().join(',') === entriesBeforeRenameFail.join(','),
        'rename 失败后 staging 应被清理：' + fs.readdirSync(restoreParent).join(', '));
      const recoveredAfterIo = runCli(STATE_SCRIPT, ['backup-restore', validName, '--target', renameFailTarget, '--root', project, '--yes'], project, env);
      assertExit(recoveredAfterIo, 0);
      assertOut(recoveredAfterIo, 'RESTORED: ' + renameFailTarget);
      const leftovers = fs.readdirSync(restoreParent).filter((name) => name.startsWith('.flow-comet-restore-'));
      assertTrue(leftovers.length === 0, '不得残留 staging：' + leftovers.join(', '));
      const restoreUsage = runCli(STATE_SCRIPT, ['backup-restore', validName, '--root', project], project, env);
      assertExit(restoreUsage, 1);
      assertOut(restoreUsage, 'backup-restore');
    },
  },

  {
    name: 'O7 归档分支门：feat/ 分支按项目默认分支报实际分支（未合并 WARN / 已合并静默）',
    run: (dir) => {
      const project = path.join(dir, 'branch');
      initRepo(project, 'dev');
      writeFile(project, 'README.md', '# fixture\n');
      writeFile(project, '.gitignore', '.specs/\n.flow-comet/\n');
      commitAll(project);
      gitRun(project, ['checkout', '-q', '-b', 'feat/' + CHANGE_ID]);
      writeFile(project, 'FEAT.txt', '分支上的改动\n');
      commitAll(project, 'feat work');
      writeChangeArtifactDir(project);
      writeFile(project, '.specs/' + CHANGE_ID + '/KNOWN-ISSUES.md', '# KNOWN-ISSUES\n\n- 无\n');
      writeGuardProtocol(project);
      writeState(project, {
        activeChange: CHANGE_ID, currentNode: 'archive', status: 'running', branchMode: true, branchPrefix: 'feat/',
        completedNodes: ['open', 'design', 'plan', 'execute', 'subagent-execute', 'review', 'verify'],
        enteredNodes: ['open', 'design', 'plan', 'execute', 'subagent-execute', 'review', 'verify', 'archive'],
        evidence: { archive: { summary: '归档摘要' } },
      });
      const guard = path.join(REPO_ROOT, '.flow-comet', 'skills', 'flow-comet', 'scripts', 'workflow-guard.mjs');
      const env = { FLOW_COMET_RUN_ROOT: project, FLOW_COMET_PROTOCOL: path.join(project, 'reference', 'workflow-protocol.json') };

      const unmerged = runCli(guard, ['exit', 'archive'], project, env);
      assertExit(unmerged, 1);
      assertOut(unmerged, 'WARN: 分支 feat/' + CHANGE_ID + ' 未合并到 dev');
      assertNotOut(unmerged, 'WARN: 分支 change/' + CHANGE_ID);
      assertOut(unmerged, 'lessonsNomination');

      // 受限沙箱（dsh · Windows ACL 令牌）下 libuv 管道 stdio 触发 spawn EPERM：强制走文件型
      // stdio 回退，分支检测 / 归档分支门仍须产出与普通环境一致的结果（不再 BRANCH none / 静默跳过）。
      const forcedEnv = { ...env, FLOW_COMET_GIT_FORCE_EPERM: '1' };
      const statusForced = runCli(STATE_SCRIPT, ['status'], project, forcedEnv);
      assertExit(statusForced, 0);
      assertOut(statusForced, '"branchMode": true');
      assertOut(statusForced, 'BRANCH: feat/' + CHANGE_ID + ' | 一致性: ok');
      const unmergedForced = runCli(guard, ['exit', 'archive'], project, forcedEnv);
      assertExit(unmergedForced, 1);
      assertOut(unmergedForced, 'WARN: 分支 feat/' + CHANGE_ID + ' 未合并到 dev');
      assertNotOut(unmergedForced, '归档分支合并检查跳过');

      // 拿不到分支（git 不在 PATH）时不得静默：显式 WARN 点名成因（仍保持 WARN 非阻断语义）。
      // 空目录作 PATH：即使 node 与 git 装在同一目录（如 /usr/bin）也确保找不到 git。
      const noGitBin = path.join(dir, 'no-git-bin');
      fs.mkdirSync(noGitBin, { recursive: true });
      try {
        const noGitEnv = { ...env, PATH: noGitBin };
        const noGit = runCli(guard, ['exit', 'archive'], project, noGitEnv);
        assertExit(noGit, 1);
        assertOut(noGit, 'WARN: 归档分支合并检查跳过——无法读取分支或项目默认分支');
        assertOut(noGit, 'ENOENT');
      } finally {
        fs.rmSync(noGitBin, { recursive: true, force: true });
      }

      // 归档入口分支校验也走同一 git 捕获回退：切到 dev 后 entry archive 必须按期望分支拦截。
      gitRun(project, ['checkout', '-q', 'dev']);
      const entryForced = runCli(guard, ['entry', 'archive'], project, forcedEnv);
      assertExit(entryForced, 1);
      assertOut(entryForced, 'BLOCKED: 归档必须在 feat/' + CHANGE_ID + ' 分支上进行（当前: dev）');

      gitRun(project, ['checkout', '-q', 'dev']);
      gitRun(project, ['merge', '-q', '--no-ff', '-m', 'merge feat', 'feat/' + CHANGE_ID]);
      gitRun(project, ['checkout', '-q', 'feat/' + CHANGE_ID]);
      const merged = runCli(guard, ['exit', 'archive'], project, env);
      assertExit(merged, 1);
      assertNotOut(merged, 'WARN: 分支 feat/' + CHANGE_ID + ' 未合并到 dev');
      assertOut(merged, 'lessonsNomination');

      // workflow-handoff 的 git 路径（request 写面资格 / result 提交校验 / status）同样走共享捕获：
      // 强制 EPERM 回退下 request/result/status 与普通环境行为一致。
      const handoffRoot = path.join(dir, 'handoff-forced');
      const handoffPreload = writeGitEpermPreload(dir);
      initRepo(handoffRoot, 'dev');
      writeFile(handoffRoot, '.gitignore', '.specs/\n.flow-comet/\nignored/\n');
      writeFile(handoffRoot, 'src/t1.mjs', 'export const x = 1;\n');
      writeFile(handoffRoot, 'ignored/note.md', 'ignored note\n');
      gitRun(handoffRoot, ['add', 'src/t1.mjs']);
      gitRun(handoffRoot, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'handoff-base']);
      const trackedHash = gitRun(handoffRoot, ['rev-parse', 'HEAD']).trim();
      gitRun(handoffRoot, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--allow-empty', '-qm', 'empty-commit']);
      const emptyHash = gitRun(handoffRoot, ['rev-parse', 'HEAD']).trim();
      writeFile(handoffRoot, '.specs/' + CHANGE_ID + '/TASK.md',
        '# TASK\n\n'
        + '<task id="T01" status="done" parallel="true">\n'
        + '  <action>实现 T01</action>\n  <write_files>ignored/note.md</write_files>\n  <verify>node --check src/t1.mjs</verify>\n</task>\n\n'
        + '<task id="T02" status="done" parallel="true">\n'
        + '  <action>实现 T02</action>\n  <write_files>src/t1.mjs</write_files>\n  <verify>node --check src/t1.mjs</verify>\n</task>\n\n'
        + '<task id="T03" status="done" parallel="true">\n'
        + '  <action>实现 T03</action>\n  <write_files>ignored/note.md</write_files>\n  <verify>node --check src/t1.mjs</verify>\n</task>\n');
      writeState(handoffRoot, {
        activeChange: CHANGE_ID, currentNode: 'execute', completedNodes: [], evidence: {},
        verifyFailures: 0, executionMode: 'subagent', directOverride: false, enteredNodes: ['execute'],
      });
      const handoffProtocol = writeGuardProtocol(handoffRoot);
      const handoffBaseEnv = { FLOW_COMET_RUN_ROOT: handoffRoot, FLOW_COMET_PROTOCOL: handoffProtocol };
      const handoffScript = path.join(path.dirname(STATE_SCRIPT), 'workflow-handoff.mjs');
      const declared = runCli(STATE_SCRIPT, ['skill-load', 'execute', 'flow-comet-dev', '--prompt', 'flow-kit/prompts/4-dev.md', '--templates', 'SUMMARY.md'], handoffRoot, handoffBaseEnv);
      assertExit(declared, 0);
      const forcedHandoffEnv = forcedGitEnv(handoffPreload, handoffBaseEnv);
      const reqT01 = runCli(handoffScript, ['request', 'T01'], handoffRoot, forcedHandoffEnv);
      assertExit(reqT01, 0);
      assertTrue(reqT01.output.includes('HANDOFF 零提交资格: T01'),
        '强制 EPERM 回退下 request 应把可证明 gitignored 的写面记为零提交资格；实际输出:\n' + reqT01.output);
      assertTrue(readStateFile(handoffRoot).evidence['subagent-execute'].handoffRequests.T01.noCommit === true,
        '强制 EPERM 回退下 request 应记录 noCommit=true');
      const resT01 = runCli(handoffScript, ['result', 'T01', JSON.stringify({
        status: 'DONE', taskId: 'T01', commitHash: emptyHash, noCommit: true,
        completedChecks: ['required-skill:subagent-execute.flow-comet-dev'],
        greenEvidence: { command: 'node --check src/t1.mjs', output: 'ok' },
        redEvidence: { command: 'node --check src/t1.mjs' },
      })], handoffRoot, forcedHandoffEnv);
      assertExit(resT01, 0);
      assertOut(resT01, 'HANDOFF RESULT: T01');
      assertNotOut(resT01, '零提交提交对象不可校验');
      assertOut(resT01, '提交为空，校验通过');
      const reqT02 = runCli(handoffScript, ['request', 'T02'], handoffRoot, forcedHandoffEnv);
      assertExit(reqT02, 0);
      assertOut(reqT02, 'HANDOFF REQUEST: T02');
      assertTrue(readStateFile(handoffRoot).evidence['subagent-execute'].handoffRequests.T02.noCommit !== true,
        'tracked write_files 不应被标为零提交');
      const resT02 = runCli(handoffScript, ['result', 'T02', JSON.stringify({
        status: 'DONE', taskId: 'T02', commitHash: trackedHash, changedFiles: ['src/t1.mjs'],
        completedChecks: ['required-skill:subagent-execute.flow-comet-dev'],
        greenEvidence: { command: 'node --check src/t1.mjs', output: 'ok' },
        redEvidence: { command: 'node --check src/t1.mjs' },
      })], handoffRoot, forcedHandoffEnv);
      assertExit(resT02, 0);
      assertOut(resT02, 'HANDOFF RESULT: T02');
      assertNotOut(resT02, 'HANDOFF ERROR');
      const statusHandoff = runCli(handoffScript, ['status'], handoffRoot, forcedHandoffEnv);
      assertExit(statusHandoff, 0);
      assertOut(statusHandoff, '"handoffRequests"');
      assertOut(statusHandoff, '"handoffResult"');
      assertOut(statusHandoff, 'T01');
      const reqT03 = runCli(handoffScript, ['request', 'T03'], handoffRoot, forcedHandoffEnv);
      assertExit(reqT03, 0);
      assertOut(reqT03, 'HANDOFF REQUEST: T03');
      assertTrue(readStateFile(handoffRoot).evidence['subagent-execute'].handoffRequests.T03.noCommit === true,
        '强制 EPERM 回退下 request T03 应记录零提交资格');
      gitRun(handoffRoot, ['add', '-f', 'ignored/note.md']);
      gitRun(handoffRoot, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'track ignored file']);
      const resT03 = runCli(handoffScript, ['result', 'T03', JSON.stringify({
        status: 'DONE', taskId: 'T03', commitHash: trackedHash, changedFiles: ['src/t1.mjs'],
        completedChecks: ['required-skill:subagent-execute.flow-comet-dev'],
        greenEvidence: { command: 'node --check src/t1.mjs', output: 'ok' },
        redEvidence: { command: 'node --check src/t1.mjs' },
      })], handoffRoot, forcedHandoffEnv);
      assertExit(resT03, 1);
      assertOut(resT03, 'revokeReason=became-tracked');
      const t03Request = readStateFile(handoffRoot).evidence['subagent-execute'].handoffRequests.T03;
      assertTrue(t03Request.noCommit === false && t03Request.revokeReason === 'became-tracked',
        '强制 EPERM 回退下 result 重验应把 tracked 路径判为 became-tracked：' + JSON.stringify(t03Request));
    },
  },

  {
    name: 'O8 提示面标签契约：目标/根/cwd、安装面、树、交接锁、备份、收尾清单、编号映射与清理命令',
    run: (dir) => {
      const project = path.join(dir, 'prompt');
      writeTreeProject(project);
      const tree = treePathFor(project);
      gitRun(project, ['worktree', 'add', '-q', '-b', 'feat/' + CHANGE_ID, tree]);
      const install = runCli(path.join(project, 'scripts', 'prepare-env.mjs'), ['--target', tree, '--platform', 'claude-code'], project, fakeInstallerEnv());
      assertExit(install, 0);
      writeChangeArtifactDir(tree);
      writeFile(tree, '.specs/' + CHANGE_ID + '/.handback/journal.json', JSON.stringify({
        change: CHANGE_ID,
        steps: [
          { id: 'preflight', status: 'completed', at: '2026-12-14T12:00:00+08:00', detail: {} },
          { id: 'renumber', status: 'completed', at: '2026-12-14T12:01:00+08:00', detail: { mapping: [{ old: 'L-004', new: 'L-005' }] } },
        ],
        lastCompleted: 'renumber',
      }, null, 2) + '\n');
      writeBackupDirs(tree, { count: 3 });
      writeTreeState(tree, {
        activeChange: CHANGE_ID, currentNode: 'archive', status: 'running',
        branchPrefix: 'feat/',
        completedNodes: ['open', 'design', 'plan', 'execute', 'subagent-execute', 'review', 'verify'],
        enteredNodes: ['open', 'design', 'plan', 'execute', 'subagent-execute', 'review', 'verify', 'archive'],
      });

      const status = runStateIn(tree, ['status'], { FLOW_COMET_BACKUP_MAX_COUNT: '2' });
      assertExit(status, 0);
      const parsed = parseCommandJson(status);
      if (parsed.change !== CHANGE_ID) throw new Error('树内 status 的 change 不符：' + JSON.stringify(parsed));
      assertOut(status, 'TARGET: ' + CHANGE_ID + ' · ROOT: ' + tree);
      assertOut(status, 'SURFACE: claude-code 齐');
      assertOut(status, 'TREE: ' + tree + '（claude-code 树 · 主仓根 ' + project + '）');
      assertOut(status, 'HANDOVER: 无交接锁 · 共享集 13 项');
      assertOut(status, 'BACKUPS: 3 份 /');
      assertOut(status, 'BACKUPS: 超过阈值——最旧候选 1 份：');
      assertNotOut(status, '提示不可用');

      // 节点入口：根提示 + 归档路线的收尾清单与交接日志（提示先于门禁打印，不改门禁结论）。
      const guard = path.join(path.dirname(treeScriptPath(tree, 'workflow-state.mjs')), 'workflow-guard.mjs');
      const entry = runCli(guard, ['entry', 'archive'], tree, TREE_ENV);
      assertOut(entry, 'TARGET: ' + CHANGE_ID);
      assertOut(entry, 'CLOSE-OUT: 收尾清单（在主仓根执行）');
      const entryCloseOut = entry.output.split(/\r?\n/).filter((line) => line.startsWith('CLOSE-OUT: '));
      assertTrue(entryCloseOut.length >= 2 && entryCloseOut.every((line) => line.includes('--branch-prefix feat/')),
        '树分支前缀与主仓不同时两条收尾命令都应带 --branch-prefix feat/：' + JSON.stringify(entryCloseOut));
      assertOut(entry, 'remove-tree ' + CHANGE_ID + ' --root "' + project + '" --branch-prefix feat/ --yes');
      assertOut(entry, 'JOURNAL: 交接进行中——已完成 preflight → renumber');
      assertOut(entry, 'LESSONS: 编号映射 L-004→L-005');

      // 普通单检出归档：没有独立工作树证据，不打印 handback / remove-tree 收尾命令。
      const single = path.join(dir, 'prompt-single');
      writeTreeProject(single);
      const singleInstall = runCli(path.join(single, 'scripts', 'prepare-env.mjs'), ['--target', single, '--platform', 'claude-code'], single, fakeInstallerEnv());
      assertExit(singleInstall, 0);
      writeChangeArtifactDir(single);
      writeTreeState(single, {
        activeChange: CHANGE_ID, currentNode: 'archive', status: 'running',
        completedNodes: ['open', 'design', 'plan', 'execute', 'subagent-execute', 'review', 'verify'],
        enteredNodes: ['open', 'design', 'plan', 'execute', 'subagent-execute', 'review', 'verify', 'archive'],
      });
      const singleGuard = path.join(single, '.claude', 'skills', 'flow-comet', 'scripts', 'workflow-guard.mjs');
      const singleEntry = runCli(singleGuard, ['entry', 'archive'], single, TREE_ENV);
      assertOut(singleEntry, 'TARGET: ' + CHANGE_ID);
      assertNotOut(singleEntry, 'CLOSE-OUT: 收尾清单');
      assertNotOut(singleEntry, 'change-handback.mjs');
      assertNotOut(singleEntry, 'remove-tree');

      // 清理命令：候选与停因同屏（未确认不入删除路径）。
      const prune = runStateIn(tree, ['backup-prune'], { FLOW_COMET_BACKUP_MAX_COUNT: '2' });
      assertExit(prune, 2);
      assertOut(prune, 'CANDIDATE: ');
      assertOut(prune, 'STOP: backup-prune-confirmation-required');
    },
  },

  {
    name: 'O9 dsh 桥接：工具 workdir/文件目标定位树根并按树内 state 判（绝对路径 / POSIX 盘符形态）',
    surface: '桥接 loader 位于仓库根 scripts/ 面，安装副本内不随技能树分发',
    run: async (dir) => {
      const longTmp = fs.realpathSync.native(dir);
      const project = path.join(longTmp, 'bridge');
      initRepo(project, 'dev');
      writeFile(project, 'README.md', '# fixture\n');
      writeFile(project, '.gitignore', '.specs/\n.flow-comet/\n.dsh/\n');
      commitAll(project);
      const tree = path.join(project, '.dsh', 'worktrees', CHANGE_ID);
      // 窄监听与守卫都按工具根找安装面：主仓与树各自的 .dsh 面都要在场。
      const sourceScripts = path.join(REPO_ROOT, '.flow-comet', 'skills', 'flow-comet', 'scripts');
      const sourceProtocol = path.join(REPO_ROOT, '.flow-comet', 'skills', 'flow-comet', 'reference', 'workflow-protocol.json');
      const installRoot = (root) => {
        writeFile(root, '.dsh/skills/flow-comet/SKILL.md', '# entry\n');
        copyTreePortable(sourceScripts, path.join(root, '.dsh/skills/flow-comet/scripts'));
        fs.mkdirSync(path.join(root, '.dsh/skills/flow-comet/reference'), { recursive: true });
        fs.copyFileSync(sourceProtocol, path.join(root, '.dsh/skills/flow-comet/reference/workflow-protocol.json'));
      };
      installRoot(project);
      installRoot(tree);
      writeTreeState(tree, {
        activeChange: CHANGE_ID, currentNode: 'subagent-execute', status: 'running',
        completedNodes: [], enteredNodes: ['subagent-execute'], executionMode: 'subagent',
      });
      // 桥接的 apply 带模块级「已应用」守卫：同一进程里第二次 apply 不会重新注册监听器。
      // 因此按分发形态取一份 loader 副本再 import（副本只依赖 Node 内置模块，自足）。
      const loaderCopy = path.join(longTmp, 'dsh-flow-comet-bridge.mjs');
      fs.copyFileSync(path.join(REPO_ROOT, 'scripts', 'dsh-bridge.mjs'), loaderCopy);
      const bridge = await import(pathToFileURL(loaderCopy).href);
      const events = {};
      bridge.apply({ on: (event, fn) => { events[event] = fn; } });
      const preExec = events['tools/pre-execute'];
      if (typeof preExec !== 'function') throw new Error('桥接未注册 tools/pre-execute 监听器');
      const call = async (toolName, args, depth = 0, sessionId = null) => {
        let usedNext = false;
        const header = { delegationDepth: depth };
        if (sessionId !== null) {
          header.id = sessionId;
          header.cwd = project;
        }
        const res = await preExec({
          name: toolName,
          arguments: args,
          agent: { cwd: bridge.realpathExistingPath(project), session: { header } },
        }, () => { usedNext = true; });
        return { usedNext, reason: res && typeof res.reason === 'string' ? res.reason : '' };
      };

      const treeSource = await call('Write', { file_path: path.join(tree, 'src', 'x.mjs') });
      assertTrue(!treeSource.usedNext, '协调者写树内源码应被树内白名单拦下（工具根未生效时会按主仓判）');
      assertOut({ status: 0, output: treeSource.reason }, 'phase "subagent-execute" 不允许写入 "src/x.mjs"');
      const treeArtifact = await call('Write', { file_path: path.join(tree, '.specs', CHANGE_ID, 'CHANGE.md') });
      assertTrue(treeArtifact.usedNext, '树内 .specs 写入应放行：' + treeArtifact.reason);
      const asSubagent = await call('Write', { file_path: path.join(tree, 'src', 'x.mjs') }, 1);
      assertTrue(asSubagent.usedNext, '子代理写树内源码应放行（身份只透传）：' + asSubagent.reason);

      // POSIX 盘符形态的 workdir：按同一条归一规则还原成树根，而不是读成当前盘根下的目录。
      const posixTree = '/' + tree.replace(/^([A-Za-z]):/, (match, drive) => drive.toLowerCase()).replace(/\\/g, '/');
      const posixWrite = await call('Bash', { workdir: posixTree, command: 'echo x > "' + path.join(tree, 'src', 'y.mjs').replace(/\\/g, '/') + '"' });
      assertTrue(!posixWrite.usedNext, 'POSIX 形态 workdir 未归一到树根（写树内源码被放行）');
      assertOut({ status: 0, output: posixWrite.reason }, '不在当前节点 "subagent-execute" 允许范围');
      const plainCommand = await call('Bash', { workdir: tree, command: 'git status' });
      assertTrue(plainCommand.usedNext, '树根上的纯命令应放行：' + plainCommand.reason);

      // 根外写入：主仓有活跃 change 时按包含性 fail-closed（空闲态按既有的 active-change 门放行）。
      writeState(project, {
        activeChange: 'other', currentNode: 'subagent-execute', status: 'running',
        completedNodes: [], enteredNodes: ['subagent-execute'], executionMode: 'subagent',
      });
      const outside = await call('Write', { file_path: path.join(longTmp, 'outside-note.md') });
      assertTrue(!outside.usedNext, '根外写入应被包含性拦下');
      assertOut({ status: 0, output: outside.reason }, '不在项目根');

      // 入口 marker 经桥接调用守卫：spawn 带 --platform dsh → claim.platform 落盘为 dsh（缺省记成 claude-code）。
      const declared = await call('Bash', { workdir: tree, command: 'claim ' + CHANGE_ID + ' --root "' + tree + '"' }, 0, 'session-dsh');
      assertTrue(declared.usedNext, '带入口 marker 的命令应放行：' + declared.reason);
      const claimFile = claimPathFor(project, 'session-dsh');
      assertTrue(fs.existsSync(claimFile), '入口 marker 应在会话根落盘 claim 文件：' + claimFile);
      const claim = JSON.parse(readText(claimFile));
      assertTrue(claim.platform === 'dsh', 'dsh 桥接调用的 claim.platform 应为 dsh，实际 ' + JSON.stringify(claim.platform));

      // 空闲树（无 state）：普通调用保持直接放行；带入口 claim / 交接 marker 的命令仍须到达守卫落盘。
      fs.rmSync(path.join(tree, '.flow-comet', 'flow-comet-state.json'));
      const idleMarkerSession = 'session-idle-dsh';
      const idlePlain = await call('Bash', { workdir: tree, command: 'git status' });
      assertTrue(idlePlain.usedNext, '空闲普通命令应保持直接放行：' + idlePlain.reason);
      const idleClaimRes = await call('Bash', { workdir: tree, command: 'claim ' + CHANGE_ID + ' --root "' + tree + '"' }, 0, idleMarkerSession);
      assertTrue(idleClaimRes.usedNext, '空闲树带 claim marker 应调用守卫并放行：' + idleClaimRes.reason);
      const idleClaimFile = claimPathFor(project, idleMarkerSession);
      assertTrue(fs.existsSync(idleClaimFile), '空闲树带 claim marker 应落盘 claim 文件：' + idleClaimFile);
      const idleClaimData = JSON.parse(readText(idleClaimFile));
      assertTrue(idleClaimData.change === CHANGE_ID && idleClaimData.platform === 'dsh' && idleClaimData.phase === 'tree',
        '空闲树 marker 落盘的 claim 形态不符：' + JSON.stringify(idleClaimData));
      const idleBegin = await call('Bash', { workdir: tree, command: 'handover begin --root "' + project + '"' }, 0, idleMarkerSession);
      assertTrue(idleBegin.usedNext, '空闲树带 handover begin marker 应调用守卫并放行：' + idleBegin.reason);
      assertTrue(fs.existsSync(handoverLockPath(project)), '空闲树 handover begin marker 应落盘交接锁');
      const idleClaimAfterBegin = JSON.parse(readText(idleClaimFile));
      assertTrue(idleClaimAfterBegin.phase === 'handover', '空闲树 handover begin 后 claim 相位应切到 handover：' + JSON.stringify(idleClaimAfterBegin));
      const idleEnd = await call('Bash', { workdir: tree, command: 'handover end --root "' + project + '"' }, 0, idleMarkerSession);
      assertTrue(idleEnd.usedNext, '空闲树带 handover end marker 应调用守卫并放行：' + idleEnd.reason);
      assertTrue(!fs.existsSync(handoverLockPath(project)) && !fs.existsSync(idleClaimFile), '空闲树 handover end 应清锁并清 claim');
      // heredoc 正文里的 marker 字样只是数据：空闲树仍走空闲直放，不能被守卫误判为主仓 change 的越界写。
      const heredocCommand = [
        'cat > "notes.md" <<\'EOF\'',
        '# claim ' + CHANGE_ID + ' --root " "',
        'EOF',
      ].join('\n');
      assertTrue(bridge.mayCarryEntryMarker(heredocCommand) === false, 'heredoc 正文里的 claim 字样不应触发 marker 路由');
      assertTrue(bridge.mayCarryEntryMarker('claim ' + CHANGE_ID + ' --root "' + tree + '"') === true,
        '命令/注释上的真实 marker 仍应触发路由');
      const heredocResult = await call('Bash', { workdir: tree, command: heredocCommand }, 0, 'session-heredoc-dsh');
      assertTrue(heredocResult.usedNext, '空闲树里只在 heredoc 正文出现 marker 的普通写入应保持空闲直放：' + heredocResult.reason);
      assertTrue(!fs.existsSync(claimPathFor(project, 'session-heredoc-dsh')), 'heredoc 正文里的 marker 不应落盘 claim');
    },
  },
  {
    name: 'O10 入口 claim 声明：命令里带 marker 才落盘 / 无 marker 零写入 / 相对根与会话 id 缺失拦 / 换 change 拦',
    run: (dir) => {
      const project = path.join(dir, 'marker');
      initRepo(project, 'dev');
      writeFile(project, 'README.md', '# fixture\n');
      commitAll(project);
      writeGuardProtocol(project);
      // 主仓里跑着另一个 change；B 的目标 change 只活在树里（claim 就是这条归属的唯一依据）。
      writeState(project, {
        activeChange: 'other', currentNode: 'subagent-execute', status: 'running',
        completedNodes: [], enteredNodes: ['subagent-execute'], executionMode: 'subagent',
      });
      const tree = treePathFor(project, CHANGE_ID);
      writeTreeState(tree, {
        activeChange: CHANGE_ID, currentNode: 'execute', executionMode: 'direct', status: 'running',
        completedNodes: [], enteredNodes: ['execute'],
      });
      writePlatformProtocol(tree);
      const bash = (command, sessionId) => runHookGuard(project, { tool_name: 'Bash', tool_input: { command }, session_id: sessionId });
      const claimFile = claimPathFor(project, 'session-b');

      // 无 marker：零写入、零事实行（判定链与既有行为一致）。
      const plain = bash('git status', 'session-b');
      assertExit(plain, 0);
      assertNotOut(plain, 'CLAIM:');
      assertTrue(!fs.existsSync(claimFile), '没有 marker 的调用不应写 claim');

      // 带 marker：先落盘，再按刚写下的事实判同一行里的写入（主仓源码在 claim 根之外 → 拦）。
      const declared = bash('claim ' + CHANGE_ID + ' --root "' + tree + '" && echo x > "' + path.join(project, 'src', 'bad.mjs') + '"', 'session-b');
      assertExit(declared, 2);
      assertOut(declared, 'CLAIM: 已写会话 claim —— change=' + CHANGE_ID + '，root=' + tree + '，phase=tree');
      assertOut(declared, '写入目标不在允许写根内');
      assertOut(declared, '允许写根 ' + tree);
      const written = JSON.parse(readText(claimFile));
      if (written.change !== CHANGE_ID || written.root !== tree || written.phase !== 'tree') {
        throw new Error('claim 落盘内容不符：' + JSON.stringify(written));
      }

      const relativeRoot = bash('claim ' + CHANGE_ID + ' --root src', 'session-a');
      assertExit(relativeRoot, 2);
      assertOut(relativeRoot, '入口 claim marker 不可用');
      assertOut(relativeRoot, '--root 必须是绝对路径');

      const noSession = runHookGuard(project, { tool_name: 'Bash', tool_input: { command: 'claim ' + CHANGE_ID + ' --root "' + tree + '"' } }, { FLOW_COMET_SESSION_ID: '' });
      assertExit(noSession, 2);
      assertOut(noSession, '拿不到平台会话 id');
      assertOut(noSession, '未落盘');

      const otherChange = bash('claim other --root "' + tree + '"', 'session-b');
      assertExit(otherChange, 2);
      assertOut(otherChange, '已绑定 change ' + CHANGE_ID);
      assertOut(otherChange, '一个会话只做一个 change');
      if (JSON.parse(readText(claimFile)).change !== CHANGE_ID) throw new Error('换 change 的声明改写了既有 claim');

      // 恢复：同一个会话重新声明自己的 change → 落盘成功。
      const recovered = bash('claim ' + CHANGE_ID + ' --root "' + tree + '"', 'session-b');
      assertExit(recovered, 0);
      assertOut(recovered, 'CLAIM: 已写会话 claim');
    },
  },

  {
    name: 'O11 交接相位：begin 抢锁与端到端报文 / 交接中入口声明不许退回 / 他人 begin 被拒 / end 清锁清 claim',
    run: (dir) => {
      const project = path.join(dir, 'handover');
      initRepo(project, 'dev');
      writeFile(project, 'README.md', '# fixture\n');
      commitAll(project);
      writeGuardProtocol(project);
      writeChangeArtifactDir(project);
      writeState(project, {
        activeChange: CHANGE_ID, currentNode: 'subagent-execute', status: 'running',
        completedNodes: ['open', 'design', 'plan', 'execute'], enteredNodes: ['open', 'design', 'plan', 'execute', 'subagent-execute'],
        executionMode: 'subagent',
      });
      const tree = treePathFor(project, CHANGE_ID);
      writeTreeState(tree, { activeChange: CHANGE_ID, status: 'completed', completedNodes: ['open', 'design', 'plan', 'execute', 'review', 'verify', 'archive'] });
      writePlatformProtocol(tree);
      const bash = (command, sessionId) => runHookGuard(project, { tool_name: 'Bash', tool_input: { command }, session_id: sessionId });
      const claimFile = claimPathFor(project, 'session-b');
      const lockFile = handoverLockPath(project);
      const sharedWrite = (sessionId) => runHookGuard(project, { tool_name: 'Write', tool_input: { file_path: path.join(project, 'CHANGELOG.md') }, session_id: sessionId });

      assertExit(bash('claim ' + CHANGE_ID + ' --root "' + tree + '"', 'session-b'), 0);

      // begin：claim 相位切到 handover、锁落在交接目标根（主仓），端到端报文可核对。
      const begin = bash('handover begin --root "' + project + '"', 'session-b');
      assertExit(begin, 0);
      assertOut(begin, 'HANDOVER: 已开始交接 —— change=' + CHANGE_ID + '，root=' + project + '，phase=handover');
      assertOut(begin, '锁 ' + lockFile);
      assertTrue(fs.existsSync(lockFile), '交接锁未落在交接目标根');
      const claim = JSON.parse(readText(claimFile));
      if (claim.phase !== 'handover' || claim.root !== project) throw new Error('begin 后 claim 相位 / 根不符：' + JSON.stringify(claim));

      // 交接中：持有者写共享集放行；别的会话写共享集被锁停；入口声明不能把相位退回 tree。
      const holder = sharedWrite('session-b');
      assertExit(holder, 0);
      assertOut(holder, 'workflow-hook-guard-ok');
      const other = sharedWrite('session-a');
      assertExit(other, 2);
      assertOut(other, '交接进行中（持有者会话 session-b，change ' + CHANGE_ID);
      assertOut(other, '共享文件 "CHANGELOG.md" 暂由交接方独占');
      const backToTree = bash('claim ' + CHANGE_ID + ' --root "' + tree + '"', 'session-b');
      assertExit(backToTree, 2);
      assertOut(backToTree, '不能把相位退回 tree');
      assertOut(backToTree, 'handover end --root ' + project);

      // 别的会话抢锁：先声明自己的 claim，再 begin → 被持有者与到期时刻挡住。
      assertExit(bash('claim ' + CHANGE_ID + ' --root "' + tree + '"', 'session-c'), 0);
      const stolen = bash('handover begin --root "' + project + '"', 'session-c');
      assertExit(stolen, 2);
      assertOut(stolen, '交接 begin 被拒');
      assertOut(stolen, '交接锁已被会话 session-b 持有');
      if (JSON.parse(readText(claimPathFor(project, 'session-c'))).phase !== 'tree') throw new Error('被拒的 begin 改了别人的 claim 相位');

      // end：释放锁、清 claim，状态命令回到「无交接锁」。
      const end = bash('handover end --root "' + project + '"', 'session-b');
      assertExit(end, 0);
      assertOut(end, 'HANDOVER: 已结束交接 —— 释放锁=是，清除 claim=是');
      assertTrue(!fs.existsSync(lockFile), 'end 后交接锁仍在');
      assertTrue(!fs.existsSync(claimFile), 'end 后 claim 仍在');
      const status = runCli(STATE_SCRIPT, ['status'], project, { FLOW_COMET_RUN_ROOT: project, FLOW_COMET_PROTOCOL: path.join(project, 'reference', 'workflow-protocol.json') });
      assertExit(status, 0);
      assertOut(status, 'HANDOVER: 无交接锁');
    },
  },
];

export const ENTRIES = RAW_ENTRIES.map(applyDistributionSurface);
