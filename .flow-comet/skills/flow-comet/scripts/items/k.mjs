// items/k.mjs — 条目分区：K 组条目（安装器与平台）
//
// 数据层约定：同 items/a.mjs 头注（只承载 ENTRIES；夹具从 lib/system-fixtures.mjs 取；组文件之间零 import）。
// 组界：K 组尾部三项（状态迁移 / 分发面 / 契约核对）落在 items/l.mjs 头部——见 items/a.mjs 头注。
// 分发面标记契约的实现（标记表 / 三态映射 / 条目录入 / 运行器校验）在 `lib/system-fixtures.mjs`；
// 套件运行器的取用面（`from './items/k.mjs'`）保持不变——本文件按转出枢纽转出这三个符号，
// 不是第二份实现。

import fs from 'fs';
import path from 'path';
import os from 'os';
import { execFileSync, spawnSync } from 'child_process';
import { pathToFileURL } from 'url';
import { assertExit, assertNotOut, assertOut, assertTrue, baseState, runHook, runState, writeFile, writeState } from '../lib/test-helpers.mjs';
import { SCRIPTS_DIR, collectTreeFiles, resolvePackageContext, K14_COPY_DETAIL, copyDistributionOutcome, assertDistributionOutcomeContract, readBridgeSourceVersion, stampBridgeLoader, assertInstalledCopyBridgeVersionSemantics, seedForeignFlowKit, isManagedHookCommand, hasProjectRootRef, assertManagedHookEntry, collectManagedHookCommands, CHANGE_ID, gitInit, DISTRIBUTION_MARKERS, applyDistributionSurface, writeFakePackageCarrier, writeGitEpermPreload, forcedGitEnv, preloadNodeOptions } from '../lib/system-fixtures.mjs';

const RAW_ENTRIES = [
  // ---------- K. 安装器 ----------

  {
    name: 'K1 安装器：版本标识由安装器生成且精确反映源仓库状态',
    surface: '版本标识解析（包内直跑 + git describe 信任边界）仅权威源侧可判',
    run: (dir) => {
      const repoRoot = path.resolve(SCRIPTS_DIR, '..', '..', '..', '..');
      const installer = path.join(repoRoot, 'scripts', 'prepare-env.mjs');
      if (!fs.existsSync(installer)) throw new Error('缺少 prepare-env.mjs');
      const target = path.join(dir, 'j3-target');
      fs.mkdirSync(target, { recursive: true });
      const res = spawnSync(process.execPath, [installer, '--target', target], { cwd: repoRoot, encoding: 'utf8', timeout: 120000 });
      if (res.status !== 0) throw new Error('prepare-env 失败: ' + (res.stderr || JSON.stringify(res.output)));
      // 分发主干:权威源随技能包分发的静态文件(手动复制也有效,不依赖安装脚本)
      const srcVersionFile = path.join(repoRoot, '.flow-comet', 'skills', 'flow-comet', 'INSTALLED_VERSION');
      if (!fs.existsSync(srcVersionFile)) throw new Error('缺少权威源 INSTALLED_VERSION(随技能包分发)');
      const srcVersion = fs.readFileSync(srcVersionFile, 'utf8').trim();
      if (!srcVersion) throw new Error('权威源版本标识为空');
      // 权威源须与 CHANGELOG 首个版本段一致(发布批次更新;CI release-consistency 同规则);
      // 版本段可带 prerelease 后缀(如 -rc.1 / -beta-1)
      const changelog = fs.readFileSync(path.join(repoRoot, 'CHANGELOG.md'), 'utf8');
      const m = changelog.match(/^## \[(\d+\.\d+\.\d+(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?)\]/m);
      const expected = m ? m[1] : 'unreleased';
      if (srcVersion !== expected) throw new Error('权威源版本标识不符: ' + srcVersion + ' ≠ CHANGELOG 版本 ' + expected);
      const versionFile = path.join(target, '.claude', 'skills', 'flow-comet', 'INSTALLED_VERSION');
      if (!fs.existsSync(versionFile)) throw new Error('缺少 INSTALLED_VERSION(版本标识文件)');
      const installed = fs.readFileSync(versionFile, 'utf8').trim();
      if (!installed) throw new Error('版本标识为空');
      // 格式:发布版本号(1.3.1) / prerelease(1.5.0-rc.1 或 1.5.0-beta-1) / git describe 开发态(1.3.1-N-g<hash>) / unreleased(无 tag 兜底)
      const ok = /^\d+\.\d+\.\d+(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?(-\d+-g[0-9a-f]+)?$/.test(installed) || installed === 'unreleased';
      if (!ok) throw new Error('版本标识格式异常: ' + installed);
      // 信任边界：安装器目录**不是仓库根**时（包被装在别人的仓库里——本地安装进项目即是此形态），
      // 不得采信 git describe：它会向上找到宿主仓库，把**宿主 tag** 当成流工具版本。
      // 该解析值是单一来源——`--version` 输出它，`init` 写进目标项目的版本标识也是它，
      // 故此处断言它即覆盖两条路径。修复前实测：输出宿主 tag（9.9.9），且 init 把它写进项目。
      const host = path.join(dir, 'trust-host');
      // 假包载体**按真实包形态落位**：scripts/ 面照 `package.json` 的 `files` 白名单搬运
      // （目录级条目递归），不照仓库 scripts/ 目录整搬；技能包只铺安装器静态需要的叶模块
      // （lib/git-capture.mjs）与版本标记，不再复制整棵技能树——若安装器链又牵连引擎模块图，
      // 包内直跑会在加载期 ERR_MODULE_NOT_FOUND 当场暴露。
      const { pkg, skillFiles: carriedSkillFiles } = writeFakePackageCarrier(host, { repoRoot });
      const expectedCarriedSkills = ['flow-comet/INSTALLED_VERSION', 'flow-comet/scripts/lib/git-capture.mjs'];
      if (JSON.stringify(carriedSkillFiles) !== JSON.stringify(expectedCarriedSkills)) {
        throw new Error('假包载体应只铺安装器所需叶模块与版本标记（不得复制整棵技能树）：' + JSON.stringify(carriedSkillFiles));
      }
      execFileSync('git', ['init', '-q'], { cwd: host, stdio: 'ignore' });
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: host, stdio: 'ignore' });
      execFileSync('git', ['tag', 'v9.9.9'], { cwd: host, stdio: 'ignore' });
      const nested = spawnSync(process.execPath, [path.join(pkg, 'scripts', 'prepare-env.mjs'), '--version'], { cwd: host, encoding: 'utf8', timeout: 60000 });
      const printed = String(nested.stdout || '').trim();
      if (nested.status !== 0) throw new Error('包内直跑 --version 应退 0，实际 ' + nested.status + '\n' + nested.stderr);
      if (printed === '9.9.9' || printed.startsWith('9.9.9')) {
        throw new Error('版本解析越过了信任边界：安装器目录不是仓库根，却采信了宿主仓库的 tag（输出 ' + printed + '）');
      }
      if (printed !== srcVersion) {
        throw new Error('越界情形应回退随包分发的权威源标识 ' + srcVersion + '，实际 ' + printed);
      }
      if (/fatal:/.test(String(nested.stderr || ''))) {
        throw new Error('版本解析不应把 git 的 fatal 输出漏给用户：\n' + nested.stderr);
      }
      // 受限沙箱（管道 stdio 被拒 EPERM）：版本探测同样经共享安全捕获回退文件型 stdio，
      // 真仓库根 + tag 的 git describe 结果可预期，不得因 EPERM 静默退回随包版本。
      execFileSync('git', ['init', '-q'], { cwd: pkg, stdio: 'ignore' });
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: pkg, stdio: 'ignore' });
      execFileSync('git', ['tag', 'v7.7.7'], { cwd: pkg, stdio: 'ignore' });
      const forcedPreload = writeGitEpermPreload(dir);
      // 规范路径来自 git：Windows 临时目录短名（8.3）与 git 输出的长路径可能不同，
      // 直接用短名调用会让仓库根比较误判。
      const canonicalPkg = path.normalize(execFileSync('git', ['-C', pkg, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim());
      const forcedVersion = spawnSync(process.execPath, [path.join(canonicalPkg, 'scripts', 'prepare-env.mjs'), '--version'], {
        cwd: canonicalPkg, encoding: 'utf8', timeout: 60000,
        env: { ...process.env, ...forcedGitEnv(forcedPreload) },
      });
      if (forcedVersion.status !== 0) throw new Error('受限沙箱下 --version 应退 0，实际 ' + forcedVersion.status + '\n' + forcedVersion.stderr);
      const forcedPrinted = String(forcedVersion.stdout || '').trim();
      if (forcedPrinted !== '7.7.7') {
        throw new Error('受限沙箱下版本探测应经共享安全捕获取得 git describe 结果 7.7.7，实际 ' + forcedPrinted + '（静默回退随包版本即未走共享安全捕获）');
      }
      if (/fatal:/.test(String(forcedVersion.stderr || ''))) {
        throw new Error('受限沙箱下版本解析不应把 git 的 fatal 输出漏给用户：\n' + forcedVersion.stderr);
      }
      console.log('  版本标识 = ' + installed + '(git describe 或权威源兜底——多人协作精确检测)✓');
      console.log('  信任边界: 包装在他人仓库内 → 取随包标识 ' + srcVersion + '（不采信宿主 tag）✓');
      console.log('  受限沙箱: 版本探测经共享 EPERM 安全捕获 → ' + forcedPrinted + ' ✓');
    },
  },

  // ---------- K 扩展：多平台安装器框架 ----------

  // K2: codex 平台安装冒烟——技能落 .agents/skills/ + SKILL 路径平台化替换 + .codex/hooks.json 注入
  // (含 --platform codex 托管命令)+ AGENTS.md 托管区内联 + 纯 codex 不生成 .claude/ + 版本标识
  {
    name: 'K2 安装器:codex 平台安装(技能/路径替换/hooks.json/AGENTS 托管区)',
    surface: 'codex 平台安装产物断言仅权威源侧可判（副本内无安装器源码面）',
    run: (dir) => {
      const repoRoot = path.resolve(SCRIPTS_DIR, '..', '..', '..', '..');
      const installer = path.join(repoRoot, 'scripts', 'prepare-env.mjs');
      const target = path.join(dir, 'k2-target');
      fs.mkdirSync(target, { recursive: true });
      const res = spawnSync(process.execPath, [installer, '--target', target, '--platform', 'codex'], { cwd: repoRoot, encoding: 'utf8', timeout: 120000 });
      if (res.status !== 0) throw new Error('prepare-env --platform codex 失败: ' + (res.stderr || JSON.stringify(res.output)));
      // ① 技能落 .agents/skills/(Codex 自动发现位置)
      const skillMd = path.join(target, '.agents', 'skills', 'flow-comet', 'SKILL.md');
      if (!fs.existsSync(skillMd)) throw new Error('codex 平台技能未安装到 .agents/skills/');
      // ② SKILL 路径平台化替换生效(命令路径 .claude/skills → .agents/skills)
      const text = fs.readFileSync(skillMd, 'utf8');
      if (!text.includes('.agents/skills/flow-comet/scripts/')) throw new Error('SKILL 命令路径未替换为 .agents/skills/');
      if (text.includes('.claude/skills/flow-comet/scripts/')) throw new Error('SKILL 仍含 .claude/skills/flow-comet/scripts/ 命令路径');
      // ③ .codex/hooks.json 注入托管 hook(顶层 hooks 包裹层 + matcher * + 平台标记)
      const hooksFile = path.join(target, '.codex', 'hooks.json');
      if (!fs.existsSync(hooksFile)) throw new Error('缺少 .codex/hooks.json');
      const hooksParsed = JSON.parse(fs.readFileSync(hooksFile, 'utf8'));
      const preToolUse = hooksParsed.hooks && hooksParsed.hooks.PreToolUse;
      if (!Array.isArray(preToolUse) || preToolUse.length === 0) throw new Error('hooks.json 缺 hooks.PreToolUse 包裹层');
      // 托管条目断言形态无关化(断言放宽决策——意图为托管条目在场且指向本项目脚本):脚本 basename 在位 + 项目根引用特征二选一——
      // 兼容新旧两种托管形态,注入命令实测微调(%VAR% 引号/变量词形)不再破坏断言
      const managedCmds = collectManagedHookCommands(hooksParsed);
      if (managedCmds.length === 0) throw new Error('hooks.json 未注入托管 hook 命令');
      for (const c of managedCmds) assertManagedHookEntry(c, 'codex hooks.json 托管命令');
      if (!JSON.stringify(hooksParsed).includes('--platform codex')) throw new Error('hooks.json hook 命令缺平台标记');
      if (preToolUse[0].matcher !== '*') throw new Error('hooks.json matcher 应为 * (Codex PreToolUse 只拦截 Bash 工具): ' + JSON.stringify(preToolUse[0]));
      // ③b .codex/config.toml hooks 启用(features——Codex hooks 默认关闭)
      const configFile = path.join(target, '.codex', 'config.toml');
      if (!fs.existsSync(configFile)) throw new Error('缺少 .codex/config.toml');
      const configText = fs.readFileSync(configFile, 'utf8');
      if (!/\[features\]/.test(configText) || !/hooks\s*=\s*true/.test(configText)) throw new Error('config.toml 未启用 hooks(features)');
      // ④ AGENTS.md 托管区(内联 orchestration 全文——Codex 指令唯一自动加载路径)
      const agentsFile = path.join(target, 'AGENTS.md');
      if (!fs.existsSync(agentsFile)) throw new Error('缺少 AGENTS.md');
      const agents = fs.readFileSync(agentsFile, 'utf8');
      if (!agents.includes('Managed by flow-comet')) throw new Error('AGENTS.md 无托管标记');
      if (!agents.includes('flow-comet Orchestration')) throw new Error('AGENTS.md 未内联 orchestration 内容');
      // ④b 分发词面锁：orchestration 是**每个项目自动加载**的文本（CC 走 .claude/rules/、Codex/dsh 走
      //     AGENTS.md 托管区，三者同源），其用词必须与工具当下的自称一致——不得残留 Comet 时代词汇
      //     （本仓早已移除 bundles/ 双目录、权威源路径也从 bundle-drafts/ 迁走），也不得把**只有两行的
      //     兼容别名壳**列进脚本清单（它不是任何流程的入口，列出来只会让读者去找错文件）。
      for (const banned of ['Bundle', 'control plane']) {
        if (agents.includes(banned)) throw new Error('内联的 orchestration 含 Comet 时代词汇（' + banned + '）——分发文本须与工具当下的自称一致');
      }
      if (agents.includes('comet-plan.mjs')) throw new Error('内联的 orchestration 仍列兼容别名壳 comet-plan.mjs（它不是流程入口）');
      // ⑤ 纯 codex 平台不生成 .claude/
      if (fs.existsSync(path.join(target, '.claude'))) throw new Error('codex 平台不应生成 .claude/');
      // ⑥ 版本标识随技能包分发(平台化路径)
      const verFile = path.join(target, '.agents', 'skills', 'flow-comet', 'INSTALLED_VERSION');
      if (!fs.existsSync(verFile)) throw new Error('缺少 INSTALLED_VERSION(版本标识文件)');
      const installed = fs.readFileSync(verFile, 'utf8').trim();
      if (!installed) throw new Error('版本标识为空');
      // ⑦ .codex/hooks.json 非法 JSON → fail-safe(不覆盖用户配置,报错退出)
      const badTarget = path.join(dir, 'k2-bad-hooks');
      fs.mkdirSync(path.join(badTarget, '.codex'), { recursive: true });
      fs.writeFileSync(path.join(badTarget, '.codex', 'hooks.json'), '{ not json', 'utf8');
      const badRes = spawnSync(process.execPath, [installer, '--target', badTarget, '--platform', 'codex'], { cwd: repoRoot, encoding: 'utf8', timeout: 120000 });
      if (badRes.status === 0) throw new Error('非法 hooks.json 应导致安装失败(fail-safe)');
      const badOut = String(badRes.stderr || '') + String(badRes.stdout || '');
      if (!badOut.includes('已存在但内容非法')) throw new Error('非法 hooks.json 应输出 fail-safe 提示: ' + badOut);
    },
  },

  // K3: hook 平台分支输出契约——codex 分支 stdout 为合法 JSON(拦截含 decision:"block";放行可解析非 block);
  // claude-code 分支(无平台标记)输出与现状一致(文本 workflow-hook-guard-ok)
  {
    name: 'K3 hook:codex 平台分支 JSON 契约(拦截/放行)+ CC 分支不变',
    run: (dir) => {
      // ① codex 分支:写越权路径(源码)→ stdout 合法 JSON + decision block
      const st = baseState('open');
      st.status = 'running';
      writeState(dir, st);
      fs.mkdirSync(path.join(dir, '.specs', CHANGE_ID), { recursive: true });
      const block = runHook(['before_tool', '--platform', 'codex'], dir,
        { tool_name: 'Write', tool_input: { file_path: path.join(dir, 'src', 'evil.py') } });
      assertExit(block, 0);
      const blockParsed = JSON.parse(block.output.trim()); // stdout 非 JSON → throw(RED)
      if (blockParsed.decision !== 'block') throw new Error('codex 拦截输出应含 decision:"block": ' + JSON.stringify(blockParsed));
      // ② codex 分支:写 .specs/ 工件 → 放行(输出可解析、非 block)
      const ok = runHook(['before_tool', '--platform', 'codex'], dir,
        { tool_name: 'Write', tool_input: { file_path: path.join(dir, '.specs', CHANGE_ID, 'CHANGE.md') } });
      assertExit(ok, 0);
      const okParsed = JSON.parse(ok.output.trim()); // 放行输出须为合法 JSON(空串解析失败 → RED)
      if (okParsed.decision === 'block') throw new Error('codex 放行输出不应含 decision block');
      // ③ codex 分支:无活跃 workflow → 放行(JSON 可解析)
      fs.rmSync(path.join(dir, '.flow-comet'), { recursive: true, force: true });
      const noActive = runHook(['before_tool', '--platform', 'codex'], dir,
        { tool_name: 'Write', tool_input: { file_path: path.join(dir, 'src', 'x.py') } });
      assertExit(noActive, 0);
      JSON.parse(noActive.output.trim());
      // ④ claude-code 分支(无平台标记):输出与现状一致(文本 workflow-hook-guard-ok)
      writeState(dir, { ...baseState('open'), status: 'running' });
      const cc = runHook(['before_tool'], dir,
        { tool_name: 'Write', tool_input: { file_path: path.join(dir, '.specs', CHANGE_ID, 'CHANGE.md') } });
      assertExit(cc, 0);
      assertOut(cc, 'workflow-hook-guard-ok');
      assertNotOut(cc, 'decision');
      // ⑤ codex 分支:Bash 写入检测(PowerShell 命令字符串——Codex 写路径经 Bash 工具,无 file_path)
      const bashBlock = runHook(['before_tool', '--platform', 'codex'], dir,
        { tool_name: 'Bash', tool_input: { command: 'Set-Content -LiteralPath "src/evil.py" -Value "x=1"' } });
      assertExit(bashBlock, 0);
      const bashBlockParsed = JSON.parse(bashBlock.output.trim());
      if (bashBlockParsed.decision !== 'block') throw new Error('codex Bash 越权写入应输出 decision block: ' + JSON.stringify(bashBlockParsed));
      // ⑥ codex 分支:Bash 合法写 .specs → 放行
      const bashOk = runHook(['before_tool', '--platform', 'codex'], dir,
        { tool_name: 'Bash', tool_input: { command: 'Set-Content -LiteralPath ".specs/ch/CHANGE.md" -Value "# CHANGE"' } });
      assertExit(bashOk, 0);
      const bashOkParsed = JSON.parse(bashOk.output.trim());
      if (bashOkParsed.decision === 'block') throw new Error('codex Bash 合法写入不应 block');
      // ⑦ codex 分支:Bash 无写入模式(纯命令)→ 放行
      const bashNone = runHook(['before_tool', '--platform', 'codex'], dir,
        { tool_name: 'Bash', tool_input: { command: 'python -m pytest test_calculator.py -q' } });
      assertExit(bashNone, 0);
      JSON.parse(bashNone.output.trim());
      // ⑧ codex 分支:读类 cmdlet(Get-Content -Path)→ 无写入语义,放行
      const bashRead = runHook(['before_tool', '--platform', 'codex'], dir,
        { tool_name: 'Bash', tool_input: { command: 'Get-Content -Path "src/readme.md"' } });
      assertExit(bashRead, 0);
      const bashReadParsed = JSON.parse(bashRead.output.trim());
      if (bashReadParsed.decision === 'block') throw new Error('codex 读类 cmdlet(Get-Content)不应 block');
      // ⑨ codex 分支:.NET File.Copy 目标 = 第二参数(越权目标 → block;合法目标 → 放行)
      const copyBlock = runHook(['before_tool', '--platform', 'codex'], dir,
        { tool_name: 'Bash', tool_input: { command: '[System.IO.File]::Copy("src/a.txt", "src/b.txt")' } });
      assertExit(copyBlock, 0);
      const copyParsed = JSON.parse(copyBlock.output.trim());
      if (copyParsed.decision !== 'block') throw new Error('codex File.Copy 越权目标(第二参数)应 block');
      const copyOk = runHook(['before_tool', '--platform', 'codex'], dir,
        { tool_name: 'Bash', tool_input: { command: '[System.IO.File]::Copy("src/a.txt", ".specs/ch/b.txt")' } });
      assertExit(copyOk, 0);
      const copyOkParsed = JSON.parse(copyOk.output.trim());
      if (copyOkParsed.decision === 'block') throw new Error('codex File.Copy 合法目标不应 block');
      // ⑩ PowerShell ③ 静态求值 / fail-closed / 恢复矩阵（Codex 通道 JSON 输出同判）：
      //    · 保留基线语句级字面量赋值/重赋值多候选；
      //    · 安全字面量拼接与全字面量 Join-Path 静态求值放行白名单目标、拦越权目标；
      //    · 仍含未解析变量/子表达式的写目标（含词法前缀看似白名单内的 .specs/$p）一律
      //      fail-closed：decision:"block" + 可照抄的改用字面量恢复指引。
      const psSpecsDir = '.specs/' + CHANGE_ID;
      const codexPs = (command) => runHook(['before_tool', '--platform', 'codex'], dir, {
        tool_name: 'Bash',
        tool_input: { command },
        session_id: 'sess-k3-ps',
      });
      const expectCodexPsAllowed = (label, command) => {
        const res = codexPs(command);
        assertExit(res, 0);
        let parsed;
        try {
          parsed = JSON.parse(res.output.trim());
        } catch {
          throw new Error(label + '：codex 输出不是合法 JSON: ' + JSON.stringify(res.output));
        }
        if (parsed.decision === 'block') throw new Error(label + '：期望放行，实际 block: ' + JSON.stringify(parsed));
      };
      const expectCodexPsBlocked = (label, command, target, requireRecovery = false) => {
        const res = codexPs(command);
        assertExit(res, 0);
        let parsed;
        try {
          parsed = JSON.parse(res.output.trim());
        } catch {
          throw new Error(label + '：codex 输出不是合法 JSON: ' + JSON.stringify(res.output));
        }
        if (parsed.decision !== 'block') throw new Error(label + '：期望 decision:"block"，实际: ' + JSON.stringify(parsed));
        const reason = String(parsed.reason || '');
        if (target !== null && !reason.includes(target)) {
          throw new Error(label + '：拦截理由未点名写目标 ' + target + '：' + reason);
        }
        if (requireRecovery) {
          for (const keyword of ['恢复:', '字面量']) {
            if (!reason.includes(keyword)) throw new Error(label + '：拦截理由缺恢复指引关键词 ' + keyword + '：' + reason);
          }
        }
        return reason;
      };
      expectCodexPsAllowed('PS 字面量赋值（多候选）', [
        "$p = '" + psSpecsDir + "/codex-lit-a.md'",
        "$p = '" + psSpecsDir + "/codex-lit-b.md'",
        'Set-Content -Path $p -Value x',
      ].join('\n'));
      expectCodexPsAllowed('PS 字面量拼接静态求值', "$p = '.specs/' + '" + CHANGE_ID + "/codex-concat.md'; Set-Content -Path $p -Value x");
      expectCodexPsAllowed('PS 全字面量 Join-Path 位置参数', "$p = Join-Path '.specs' '" + CHANGE_ID + "/codex-join.md'; Set-Content -Path $p -Value x");
      expectCodexPsAllowed('PS 全字面量 Join-Path 命名参数', "$p = Join-Path -Path '" + psSpecsDir + "' -ChildPath 'codex-join-named.md'; Set-Content -Path $p -Value x");
      expectCodexPsAllowed('PS 普通字面量命令', "Set-Content -Path '" + psSpecsDir + "/codex-direct.md' -Value x");
      expectCodexPsAllowed('PS 内联全字面量 Join-Path 静态求值', "Set-Content -Path (Join-Path '.specs' '" + CHANGE_ID + "/codex-inline-join.md') -Value x");
      expectCodexPsAllowed('PS 内联字面量拼接静态求值', "Set-Content -Path ('.specs/' + '" + CHANGE_ID + "/codex-inline-concat.md') -Value x");
      // 已解析的字面量含 $ / 反引号只是普通文件名：单引号 / 静态拼接 / Join-Path / 字面量赋值后放行。
      const psTick = String.fromCharCode(96);
      expectCodexPsAllowed('PS 单引号字面量含 $ 不误拦', "Set-Content -Path '" + psSpecsDir + "/codex-lit-$p.md' -Value x");
      expectCodexPsAllowed('PS 单引号字面量含反引号不误拦', "Set-Content -Path '" + psSpecsDir + "/codex-lit" + psTick + "tick.md' -Value x");
      expectCodexPsAllowed('PS 字面量赋值变量含 $ 放行', "$lit = '" + psSpecsDir + "/codex-var-$p.md'; Set-Content -Path $lit -Value x");
      expectCodexPsAllowed('PS 纯字面量拼接含 $ 放行', "$p = '.specs/' + '" + CHANGE_ID + "/codex-concat-$p.md'; Set-Content -Path $p -Value x");
      expectCodexPsAllowed('PS 全字面量 Join-Path 含反引号放行', "$p = Join-Path '.specs' '" + CHANGE_ID + "/codex-join" + psTick + "tick.md'; Set-Content -Path $p -Value x");
      expectCodexPsAllowed('PS 内联全字面量 Join-Path 含 $ 放行', "Set-Content -Path (Join-Path '.specs' '" + CHANGE_ID + "/codex-inline-$p.md') -Value x");
      const concatEvilReason = expectCodexPsBlocked('PS 拼接越权目标', "$p = 'src/' + 'codex-concat-evil.mjs'; Set-Content -Path $p -Value x", 'src/codex-concat-evil.mjs');
      if (!concatEvilReason.includes('允许范围: .specs/')) throw new Error('PS 拼接越权拦截理由应保留既有允许范围报文: ' + concatEvilReason);
      const joinEvilReason = expectCodexPsBlocked('PS Join-Path 越权目标', "$p = Join-Path 'src' 'codex-join-evil.mjs'; Set-Content -Path $p -Value x", 'src/codex-join-evil.mjs');
      if (!joinEvilReason.includes('允许范围: .specs/')) throw new Error('PS Join-Path 越权拦截理由应保留既有允许范围报文: ' + joinEvilReason);
      const unresolvedPrefixReason = expectCodexPsBlocked('PS 未解析变量目标 .specs/$p', 'Set-Content -Path .specs/$p -Value x', '.specs/$p', true);
      if (!unresolvedPrefixReason.includes('允许范围: .specs/')) throw new Error('PS 未解析目标拦截理由应保留既有允许范围报文: ' + unresolvedPrefixReason);
      expectCodexPsBlocked('PS 非字面量重赋值后未解析 .specs/$p', "$other = 'evil.md'; $p = $other; Set-Content -Path .specs/$p -Value x", '.specs/$p', true);
      expectCodexPsBlocked('PS 拼接含变量未解析', "$suffix = 'x.md'; $p = '.specs/' + $suffix; Set-Content -Path $p -Value x", '$p', true);
      expectCodexPsBlocked('PS Join-Path 含变量未解析', "$name = 'x.md'; $p = Join-Path '.specs' $name; Set-Content -Path $p -Value x", '$p', true);
      expectCodexPsBlocked('PS 双引号插值目标 .specs/$p', 'Set-Content -Path ".specs/$p" -Value x', '.specs/$p', true);
      expectCodexPsBlocked('PS 双引号插值变量已知仍拦截', "$p = '" + psSpecsDir + "/codex-known.md'; Set-Content -Path \"$p\" -Value x", '$p', true);
      expectCodexPsBlocked('PS 带冒号环境变量目标', 'Set-Content -Path .specs/$env:TEMP/x.md -Value x', '.specs/$env:TEMP/x.md', true);
      expectCodexPsBlocked('PS 子表达式目标', 'Set-Content -Path ".specs/$(Get-Date -Format yyyy).md" -Value x', '.specs/$(Get-Date -Format yyyy).md', true);
      expectCodexPsBlocked('PS 内联表达式含未解析变量', "Set-Content -Path (Join-Path '.specs' $p) -Value x", "(Join-Path '.specs' $p)", true);
      const commaJoinReason = expectCodexPsBlocked('PS Join-Path 裸逗号数组参数', 'Set-Content -Path (Join-Path -Path .specs/a,..\\outside -ChildPath pwn) -Value x', '(Join-Path -Path .specs/a,..\\outside -ChildPath pwn)', true);
      if (!commaJoinReason.includes('允许范围: .specs/')) throw new Error('PS Join-Path 裸逗号拦截理由应保留既有允许范围报文: ' + commaJoinReason);
      expectCodexPsBlocked('PS Join-Path 赋值裸逗号数组参数', '$p = Join-Path -Path .specs/a,..\\outside -ChildPath pwn; Set-Content -Path $p -Value x', '$p', true);
      expectCodexPsBlocked('PS Join-Path 数组子表达式参数', "Set-Content -Path (Join-Path -Path @('.specs/" + CHANGE_ID + "') -ChildPath x) -Value x", null, true);
      expectCodexPsBlocked('PS Join-Path 赋值数组子表达式参数', "$p = Join-Path -Path @('.specs/" + CHANGE_ID + "') -ChildPath x; Set-Content -Path $p -Value x", '$p', true);
      expectCodexPsBlocked('PS Join-Path 逗号分隔字面量参数', "Set-Content -Path (Join-Path '.specs' 'a','b') -Value x", "(Join-Path '.specs' 'a','b')", true);
      expectCodexPsBlocked('PS Join-Path 根路径父参数', "Set-Content -Path (Join-Path '/' '" + psSpecsDir + "/codex-root.md') -Value x", "(Join-Path '/' '" + psSpecsDir + "/codex-root.md')", true);
      expectCodexPsBlocked('PS Join-Path 反斜杠根父参数', "Set-Content -Path (Join-Path '" + String.fromCharCode(92) + "' '" + psSpecsDir + "/codex-root.md') -Value x", "(Join-Path '" + String.fromCharCode(92) + "' '" + psSpecsDir + "/codex-root.md')", true);
      expectCodexPsBlocked('PS 路径裸逗号数组参数', 'Set-Content -Path .specs/a,..\\outside -Value x', '.specs/a,..\\outside', true);
      expectCodexPsBlocked('PS 路径内联表达式后逗号数组', "Set-Content -Path (Join-Path '.specs' '" + CHANGE_ID + "/ok.md'),src/evil.mjs -Value x", "(Join-Path '.specs' '" + CHANGE_ID + "/ok.md')", true);
      // 目的地型命令同样消费静态求值结果：Join-Path 目标在白名单内放行、越权拦。
      expectCodexPsAllowed('PS 目的地型 Join-Path 白名单', "$dst = Join-Path '.specs' '" + CHANGE_ID + "/codex-dest.md'; Copy-Item '.specs/" + CHANGE_ID + "/codex-lit-a.md' -Destination $dst");
      expectCodexPsBlocked('PS 目的地型 Join-Path 越权', "$dst = Join-Path 'src' 'codex-dest-evil.mjs'; Copy-Item '.specs/" + CHANGE_ID + "/codex-lit-a.md' -Destination $dst", 'src/codex-dest-evil.mjs');
    },
  },

  // K4: 平台选择链——--platform 显式(两平台互不串扰)/ 无 TTY 探测(项目已有 .codex/ 或 .claude/)/ 两者皆无默认
  {
    name: 'K4 安装器:平台选择链(显式/无 TTY 探测/默认)',
    surface: '平台选择链断言仅权威源侧可判（需真实安装器与探测环境）',
    run: (dir) => {
      const repoRoot = path.resolve(SCRIPTS_DIR, '..', '..', '..', '..');
      const installer = path.join(repoRoot, 'scripts', 'prepare-env.mjs');
      const run = (target, envOverrides = {}) => spawnSync(process.execPath, [installer, '--target', target], { cwd: repoRoot, encoding: 'utf8', timeout: 120000, env: { ...process.env, ...envOverrides } });
      // ① --platform claude-code 显式 → .claude/skills 生成,.agents 不生成
      const t1 = path.join(dir, 'k4-cc');
      fs.mkdirSync(t1, { recursive: true });
      const r1 = spawnSync(process.execPath, [installer, '--target', t1, '--platform', 'claude-code'], { cwd: repoRoot, encoding: 'utf8', timeout: 120000 });
      if (r1.status !== 0) throw new Error('--platform claude-code 失败: ' + (r1.stderr || JSON.stringify(r1.output)));
      if (!fs.existsSync(path.join(t1, '.claude', 'skills', 'flow-comet', 'SKILL.md'))) throw new Error('claude-code 平台未生成 .claude/skills/');
      if (fs.existsSync(path.join(t1, '.agents'))) throw new Error('claude-code 平台不应生成 .agents/');
      // ② --platform codex 显式 → .agents/skills 生成,.claude 不生成
      const t2 = path.join(dir, 'k4-codex');
      fs.mkdirSync(t2, { recursive: true });
      const r2 = spawnSync(process.execPath, [installer, '--target', t2, '--platform', 'codex'], { cwd: repoRoot, encoding: 'utf8', timeout: 120000 });
      if (r2.status !== 0) throw new Error('--platform codex 失败: ' + (r2.stderr || JSON.stringify(r2.output)));
      if (!fs.existsSync(path.join(t2, '.agents', 'skills', 'flow-comet', 'SKILL.md'))) throw new Error('codex 平台未生成 .agents/skills/');
      if (fs.existsSync(path.join(t2, '.claude'))) throw new Error('codex 平台不应生成 .claude/');
      // ③ 无 --platform(spawnSync 无 TTY)+ 目标已有 .codex/ → 探测为 codex
      const t3 = path.join(dir, 'k4-probe-codex');
      fs.mkdirSync(path.join(t3, '.codex'), { recursive: true });
      const r3 = run(t3);
      if (r3.status !== 0) throw new Error('探测 codex 安装失败: ' + (r3.stderr || JSON.stringify(r3.output)));
      if (!fs.existsSync(path.join(t3, '.agents', 'skills', 'flow-comet', 'SKILL.md'))) throw new Error('已有 .codex/ 的项目应探测为 codex 平台');
      // ④ 无 --platform + 目标已有 .claude/ → 探测为 claude-code
      const t4 = path.join(dir, 'k4-probe-cc');
      fs.mkdirSync(path.join(t4, '.claude'), { recursive: true });
      const r4 = run(t4);
      if (r4.status !== 0) throw new Error('探测 claude-code 安装失败: ' + (r4.stderr || JSON.stringify(r4.output)));
      if (!fs.existsSync(path.join(t4, '.claude', 'skills', 'flow-comet', 'SKILL.md'))) throw new Error('已有 .claude/ 的项目应探测为 claude-code 平台');
      if (fs.existsSync(path.join(t4, '.agents'))) throw new Error('探测为 claude-code 时不应生成 .agents/');
      // ⑤ 无 --platform + 两者皆无 → 默认 claude-code
      const t5 = path.join(dir, 'k4-default');
      fs.mkdirSync(t5, { recursive: true });
      const r5 = run(t5);
      if (r5.status !== 0) throw new Error('默认平台安装失败: ' + (r5.stderr || JSON.stringify(r5.output)));
      if (!fs.existsSync(path.join(t5, '.claude', 'skills', 'flow-comet', 'SKILL.md'))) throw new Error('两者皆无应默认 claude-code');
      // ⑥ --platform 未知平台 → 报错拒绝(不静默回退)
      const t6 = path.join(dir, 'k4-unknown');
      fs.mkdirSync(t6, { recursive: true });
      const r6 = spawnSync(process.execPath, [installer, '--target', t6, '--platform', 'bogus'], { cwd: repoRoot, encoding: 'utf8', timeout: 120000 });
      if (r6.status === 0) throw new Error('未知平台应报错拒绝');
      const out6 = String(r6.stderr || '') + String(r6.stdout || '');
      if (!out6.includes('未知平台')) throw new Error('未知平台错误信息应含"未知平台": ' + out6);
      // ⑦ 无 --platform + 目标同时有 .claude/ 与 .codex/ 痕迹 → 不武断二选一:
      //    默认 claude-code(主平台)+ 输出多痕迹提示(修复前探测 .codex/ 优先会武断只装 codex)
      const t7 = path.join(dir, 'k4-dual-trace');
      fs.mkdirSync(path.join(t7, '.claude'), { recursive: true });
      fs.mkdirSync(path.join(t7, '.codex'), { recursive: true });
      const r7 = run(t7);
      if (r7.status !== 0) throw new Error('双痕迹项目安装失败: ' + (r7.stderr || JSON.stringify(r7.output)));
      if (!fs.existsSync(path.join(t7, '.claude', 'skills', 'flow-comet', 'SKILL.md'))) {
        throw new Error('双痕迹项目应默认安装 claude-code(主平台),而非武断只装 codex');
      }
      if (fs.existsSync(path.join(t7, '.agents'))) throw new Error('双痕迹项目默认 claude-code 时不应生成 .agents/');
      const out7 = String(r7.stdout || '') + String(r7.stderr || '');
      if (!out7.includes('同时有 .claude/、.codex/ 或 .dsh/ 中的多个痕迹')) throw new Error('多痕迹无 TTY 应输出多痕迹提示: ' + out7);
      // ⑧ TTY 多选(交互模拟——平台选择链缺省路径):覆盖 stdin.isTTY + 管道喂入 '1,3'
      //    (Claude Code + dsh——三平台选项,旧 both 已移除)→ 双平台产物同时生成;
      //    dsh 副本命令路径平台化(.dsh 形态,不含 .claude 路径);DSH_HOME 指向临时目录
      //    (断言全程不写真实 ~/.dsh)
      const t8 = path.join(dir, 'k4-multiselect');
      fs.mkdirSync(t8, { recursive: true });
      const dshHome8 = path.join(dir, 'k4-dsh-home');
      const installerUrl = pathToFileURL(installer).href;
      const selectScript =
        `Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });` +
        `process.argv = ['node', 'prepare-env', '--target', ${JSON.stringify(t8)}];` +
        `await import(${JSON.stringify(installerUrl)});`;
      const r8 = spawnSync(process.execPath, ['--input-type=module', '-e', selectScript], { cwd: repoRoot, encoding: 'utf8', input: '1,3\n', timeout: 120000, env: { ...process.env, DSH_HOME: dshHome8 } });
      if (r8.status !== 0) throw new Error('TTY 多选安装失败: ' + (r8.stderr || JSON.stringify(r8.output)));
      if (!fs.existsSync(path.join(t8, '.claude', 'skills', 'flow-comet', 'SKILL.md'))) throw new Error('TTY 多选后 .claude/skills 应生成');
      if (!fs.existsSync(path.join(t8, '.dsh', 'skills', 'flow-comet', 'SKILL.md'))) throw new Error('TTY 多选后 .dsh/skills 应生成');
      if (fs.existsSync(path.join(t8, '.agents'))) throw new Error('TTY 多选(1,3)不应生成 .agents/(未选 codex)');
      const dshSkillText8 = fs.readFileSync(path.join(t8, '.dsh', 'skills', 'flow-comet', 'SKILL.md'), 'utf8');
      if (dshSkillText8.includes('.claude/skills/flow-comet/scripts/')) {
        throw new Error('TTY 多选后 dsh 副本命令路径应为 .dsh 形态');
      }
      if (!fs.existsSync(path.join(dshHome8, 'plugins', 'dsh-flow-comet-bridge.mjs'))) {
        throw new Error('TTY 多选后桥接 loader 应复制到临时 DSH_HOME(不写真实 ~/.dsh)');
      }
      // ⑨ 仅 .dsh/ 痕迹 → 无 TTY 探测为 dsh(三痕迹探测语义)
      const t9 = path.join(dir, 'k4-probe-dsh');
      fs.mkdirSync(path.join(t9, '.dsh'), { recursive: true });
      const r9 = run(t9, { DSH_HOME: path.join(dir, 'k4-probe-dsh-home') });
      if (r9.status !== 0) throw new Error('探测 dsh 安装失败: ' + (r9.stderr || JSON.stringify(r9.output)));
      if (!fs.existsSync(path.join(t9, '.dsh', 'skills', 'flow-comet', 'SKILL.md'))) throw new Error('已有 .dsh/ 的项目应探测为 dsh 平台');
      // ⑩ 显式逗号多平台:--platform claude-code,dsh → 两平台产物同时生成(CI/无 TTY 路径)
      const t10 = path.join(dir, 'k4-comma');
      fs.mkdirSync(t10, { recursive: true });
      const r10 = spawnSync(process.execPath, [installer, '--target', t10, '--platform', 'claude-code,dsh'], { cwd: repoRoot, encoding: 'utf8', timeout: 120000, env: { ...process.env, DSH_HOME: path.join(dir, 'k4-comma-home') } });
      if (r10.status !== 0) throw new Error('--platform claude-code,dsh 失败: ' + (r10.stderr || JSON.stringify(r10.output)));
      if (!fs.existsSync(path.join(t10, '.claude', 'skills', 'flow-comet', 'SKILL.md'))) throw new Error('逗号多平台应生成 .claude/skills');
      if (!fs.existsSync(path.join(t10, '.dsh', 'skills', 'flow-comet', 'SKILL.md'))) throw new Error('逗号多平台应生成 .dsh/skills');
      if (fs.existsSync(path.join(t10, '.agents'))) throw new Error('逗号多平台(claude-code,dsh)不应生成 .agents/');
    },
  },

  // K5: purge 语义——缺 --yes 拒绝(不破坏)/ --purge --yes 清理重建 / 用户内容(生成物外)保留
  {
    name: 'K5 安装器:purge 语义(缺 --yes 拒绝/重建/用户内容保留)',
    surface: 'purge 语义断言仅权威源侧可判（需真实安装器命令序列）',
    run: (dir) => {
      const repoRoot = path.resolve(SCRIPTS_DIR, '..', '..', '..', '..');
      const installer = path.join(repoRoot, 'scripts', 'prepare-env.mjs');
      const run = (target, extra) => spawnSync(process.execPath, [installer, '--target', target, ...extra], { cwd: repoRoot, encoding: 'utf8', timeout: 120000 });
      // ① codex 平台:首次安装 + 用户内容(项目根,非生成物)
      const target = path.join(dir, 'k5-codex');
      fs.mkdirSync(target, { recursive: true });
      const first = run(target, ['--platform', 'codex']);
      if (first.status !== 0) throw new Error('codex 首次安装失败: ' + (first.stderr || JSON.stringify(first.output)));
      fs.writeFileSync(path.join(target, 'USER_KEEP.md'), '# 用户内容(保留)\n', 'utf8');
      // ② 缺 --yes → 拒绝且不破坏(错误提示含 --yes;生成物与用户内容仍在)
      const dry = run(target, ['--platform', 'codex', '--purge']);
      if (dry.status === 0) throw new Error('--purge 缺 --yes 应失败');
      const dryOut = String(dry.stderr || '') + String(dry.stdout || '');
      if (!dryOut.includes('--yes')) throw new Error('--purge 缺 --yes 错误信息应提示 --yes: ' + dryOut);
      if (!fs.existsSync(path.join(target, '.agents', 'skills', 'flow-comet', 'SKILL.md'))) throw new Error('--purge 拒绝后生成物不应被删除');
      if (!fs.existsSync(path.join(target, 'USER_KEEP.md'))) throw new Error('--purge 拒绝后用户内容不应被删除');
      // ②b 写入用户自有资产(.agents/skills/ 用户技能 + hooks.json 用户条目)——purge 后须保留
      fs.mkdirSync(path.join(target, '.agents', 'skills', 'user-own-skill'), { recursive: true });
      fs.writeFileSync(path.join(target, '.agents', 'skills', 'user-own-skill', 'SKILL.md'), '# user skill\n', 'utf8');
      const userHooksPath = path.join(target, '.codex', 'hooks.json');
      const userHooks = JSON.parse(fs.readFileSync(userHooksPath, 'utf8'));
      userHooks.hooks.PreToolUse.push({ matcher: 'UserOwn', hooks: [{ type: 'command', command: 'node user-own-hook.mjs' }] });
      fs.writeFileSync(userHooksPath, JSON.stringify(userHooks, null, 2) + '\n', 'utf8');
      // ③ --purge --yes → 清理重建(仅 flow-comet 技能,用户资产保留)
      const ok = run(target, ['--platform', 'codex', '--purge', '--yes']);
      if (ok.status !== 0) throw new Error('--purge --yes 失败: ' + (ok.stderr || JSON.stringify(ok.output)));
      if (!fs.existsSync(path.join(target, '.agents', 'skills', 'flow-comet', 'SKILL.md'))) throw new Error('--purge --yes 后 flow-comet 技能应重新生成');
      if (!fs.existsSync(path.join(target, '.agents', 'skills', 'user-own-skill', 'SKILL.md'))) throw new Error('--purge --yes 后用户技能应保留(.agents/ 为共享目录)');
      if (!fs.existsSync(path.join(target, 'USER_KEEP.md'))) throw new Error('--purge --yes 后用户内容应保留');
      const hooksText = fs.readFileSync(path.join(target, '.codex', 'hooks.json'), 'utf8');
      if ((hooksText.match(/comet-hook-guard\.mjs/g) || []).length !== 1) throw new Error('--purge --yes 后 hooks.json 应含 1 条重建托管条目: ' + hooksText);
      if (!hooksText.includes('user-own-hook.mjs')) throw new Error('--purge --yes 后用户 hook 条目应保留: ' + hooksText);
      const agents = fs.readFileSync(path.join(target, 'AGENTS.md'), 'utf8');
      if (!agents.includes('Managed by flow-comet')) throw new Error('--purge --yes 后 AGENTS.md 托管区应重建');
      // ④ claude-code 平台同样:缺 --yes 拒绝 + --purge --yes 重建 + 用户内容保留
      const tcc = path.join(dir, 'k5-cc');
      fs.mkdirSync(tcc, { recursive: true });
      const ccFirst = run(tcc, []);
      if (ccFirst.status !== 0) throw new Error('claude-code 首次安装失败: ' + (ccFirst.stderr || JSON.stringify(ccFirst.output)));
      fs.writeFileSync(path.join(tcc, 'USER_KEEP.md'), '# 用户内容(保留)\n', 'utf8');
      // ⑤ matcher 演进幂等:把托管组 matcher 改为旧形态(Write|Edit——模拟历史版本注入),
      //    重装(非 purge)后旧托管组应被清理——settings 仅剩当前 matcher 组、无空 hooks 组
      const settingsPath = path.join(tcc, '.claude', 'settings.local.json');
      const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
      for (const g of settings.hooks.PreToolUse) {
        if (g.matcher === 'Write|Edit|Bash') g.matcher = 'Write|Edit';
      }
      fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + '\n', 'utf8');
      const reinstall = run(tcc, []);
      if (reinstall.status !== 0) throw new Error('matcher 演进重装失败: ' + (reinstall.stderr || JSON.stringify(reinstall.output)));
      const after = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
      const groups = after.hooks.PreToolUse;
      if (groups.some((g) => Array.isArray(g.hooks) && g.hooks.length === 0)) {
        throw new Error('重装后存在空 hooks 组(matcher 演进残留): ' + JSON.stringify(groups));
      }
      if (!groups.some((g) => g.matcher === 'Write|Edit|Bash' && Array.isArray(g.hooks) && g.hooks.length > 0)) {
        throw new Error('重装后缺当前 matcher 组(Write|Edit|Bash)');
      }
      // ⑥ 历史残留空组清理:手动把当前组 hooks 清空(模拟历史版本残留的空组),
      //    再次重装后空组应被删除,settings 仅剩有效组
      const settings2 = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
      for (const g of settings2.hooks.PreToolUse) g.hooks = [];
      fs.writeFileSync(settingsPath, JSON.stringify(settings2, null, 2) + '\n', 'utf8');
      const reinstall2 = run(tcc, []);
      if (reinstall2.status !== 0) throw new Error('空组清理重装失败: ' + (reinstall2.stderr || JSON.stringify(reinstall2.output)));
      const after2 = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
      const groups2 = after2.hooks.PreToolUse;
      if (groups2.some((g) => Array.isArray(g.hooks) && g.hooks.length === 0)) {
        throw new Error('重装后仍存在空 hooks 组(历史残留未清理): ' + JSON.stringify(groups2));
      }
      if (!groups2.some((g) => g.matcher === 'Write|Edit|Bash' && Array.isArray(g.hooks) && g.hooks.length > 0)) {
        throw new Error('空组清理后缺当前 matcher 组(Write|Edit|Bash)');
      }
      const ccDry = run(tcc, ['--purge']);
      if (ccDry.status === 0) throw new Error('claude-code --purge 缺 --yes 应失败');
      if (!fs.existsSync(path.join(tcc, '.claude', 'skills', 'flow-comet', 'SKILL.md'))) throw new Error('claude-code --purge 拒绝后生成物不应被删除');
      if (!fs.existsSync(path.join(tcc, 'USER_KEEP.md'))) throw new Error('claude-code --purge 拒绝后用户内容不应被删除');
      const ccOk = run(tcc, ['--purge', '--yes']);
      if (ccOk.status !== 0) throw new Error('claude-code --purge --yes 失败: ' + (ccOk.stderr || JSON.stringify(ccOk.output)));
      if (!fs.existsSync(path.join(tcc, '.claude', 'skills', 'flow-comet', 'SKILL.md'))) throw new Error('claude-code --purge --yes 后技能应重新生成');
      if (!fs.existsSync(path.join(tcc, 'USER_KEEP.md'))) throw new Error('claude-code --purge --yes 后用户内容应保留');
    },
  },

  // K6: 平台描述符驱动防回归——PLATFORMS 每平台条目含安装/清理函数(installHooks/installRules/
  // purge/overwriteDescription);main 统一调度(源码无平台分支标识——新增平台 = 描述符条目,
  // main 零改动);对源码提取的全部平台逐一真实安装冒烟(未来新增平台自动纳入测试)
  {
    name: 'K6 安装器:平台描述符驱动(全平台安装冒烟 + main 统一调度)',
    surface: '平台描述符与全平台安装冒烟仅权威源侧可判（需安装器模块树）',
    run: (dir) => {
      const repoRoot = path.resolve(SCRIPTS_DIR, '..', '..', '..', '..');
      const installer = path.join(repoRoot, 'scripts', 'prepare-env.mjs');
      // ① main 统一调度:平台分支标识已消除(新增平台 = 描述符条目,main 零改动)。
      // 受检面 = 入口 + scripts/lib 模块树——平台分支若以同形标识长回模块里,只扫入口会静默失明。
      const libDir = path.join(path.dirname(installer), 'lib');
      const branchSurface = [
        ['入口', installer],
        ...fs.readdirSync(libDir).filter((f) => f.endsWith('.mjs')).sort()
          .map((f) => ['lib/' + f, path.join(libDir, f)]),
      ];
      for (const [label, file] of branchSurface) {
        if (fs.readFileSync(file, 'utf8').includes('isClaudeCode')) {
          throw new Error('安装器 ' + label + ' 仍含平台分支标识 isClaudeCode(应迁入描述符)');
        }
      }
      // ② 描述符完整性:平台 id 从描述符块提取(防块外误匹配);聚合块须含 4 个平台函数
      // (installHooks/installRules/purge/overwriteDescription——未来新增平台缺任一函数时,
      // 下方逐平台 purge 冒烟会因 platform.purge 未定义而真实失败)
      // 描述符随安装器分模块:按**模块身份**读 lib/installer-platforms.mjs(描述符职责的归属模块,
      // 见设计模块图),不再平铺扫描模块树——扫到谁由目录顺序决定,模块搬家即静默失明。
      const descriptorModule = path.join(libDir, 'installer-platforms.mjs');
      if (!fs.existsSync(descriptorModule)) {
        throw new Error('缺少平台描述符模块(安装器模块图的描述符归属文件): ' + descriptorModule);
      }
      const platformBlock = fs.readFileSync(descriptorModule, 'utf8').match(/const PLATFORMS = \{[\s\S]*?\n\};/);
      if (!platformBlock) throw new Error('平台描述符模块未找到 PLATFORMS 描述符表: ' + descriptorModule);
      const ids = [...platformBlock[0].matchAll(/^\s{2}'([a-z-]+)':\s*\{/gm)].map((m) => m[1]);
      if (!ids.includes('claude-code') || !ids.includes('codex')) {
        throw new Error('PLATFORMS 应含 claude-code/codex: ' + ids.join(', '));
      }
      for (const fn of ['installHooks', 'installRules', 'purge', 'overwriteDescription']) {
        if (!platformBlock[0].includes(fn)) throw new Error('描述符缺平台函数: ' + fn);
      }
      // ③ 全平台逐一安装 + purge 冒烟(从描述符块提取 id——未来新增平台自动纳入;
      // purge 冒烟验证清理函数真实可用,缺函数/清理失败即红);
      // DSH_HOME 指向临时目录——dsh 平台 installHooks 写 $DSH_HOME(plugins/loader +
      // cordis.patch.yml 托管块),断言全程不污染真实 ~/.dsh
      const dshHome = path.join(dir, 'k6-dsh-home');
      for (const id of ids) {
        const target = path.join(dir, 'k6-' + id);
        fs.mkdirSync(target, { recursive: true });
        const env = { ...process.env, DSH_HOME: dshHome };
        const res = spawnSync(process.execPath, [installer, '--target', target, '--platform', id], { cwd: repoRoot, encoding: 'utf8', timeout: 120000, env });
        if (res.status !== 0) throw new Error('平台 ' + id + ' 安装失败: ' + (res.stderr || JSON.stringify(res.output)));
        const purgeRes = spawnSync(process.execPath, [installer, '--target', target, '--platform', id, '--purge', '--yes'], { cwd: repoRoot, encoding: 'utf8', timeout: 120000, env });
        if (purgeRes.status !== 0) throw new Error('平台 ' + id + ' purge 失败: ' + (purgeRes.stderr || JSON.stringify(purgeRes.output)));
      }
      console.log('  描述符驱动: ' + ids.length + ' 个平台逐一安装 + purge 冒烟通过✓');
    },
  },
// ---------- K 扩展：dsh 平台断言（安装器多平台） ----------
// 以下断言覆盖 prepare-env --platform dsh 的项目级安装 / AGENTS.md 托管区 / 桥接 loader /
// purge 清理恢复；断言全程 DSH_HOME=临时目录环境变量，禁止污染真实 ~/.dsh。

  // K7: dsh 描述符安装产物——--platform dsh 项目级安装(.dsh/skills rank 100 自动发现) +
  // pathReplacements 平台化(.dsh/skills/flow-comet/scripts/ 形态) + INSTALLED_VERSION +
  // 安装树清单与权威源一致;全程 DSH_HOME=临时目录(AC-1)
  {
    name: 'K7 安装器:dsh 平台安装(技能/pathReplacements/版本标识/树一致)',
    surface: 'dsh 平台安装产物与树一致断言仅权威源侧可判',
    run: (dir) => {
      const repoRoot = path.resolve(SCRIPTS_DIR, '..', '..', '..', '..');
      const installer = path.join(repoRoot, 'scripts', 'prepare-env.mjs');
      const dshHome = path.join(dir, 'k7-dsh-home');
      const target = path.join(dir, 'k7-target');
      fs.mkdirSync(target, { recursive: true });
      const res = spawnSync(process.execPath, [installer, '--target', target, '--platform', 'dsh'], {
        cwd: repoRoot, encoding: 'utf8', timeout: 120000, env: { ...process.env, DSH_HOME: dshHome },
      });
      if (res.status !== 0) throw new Error('prepare-env --platform dsh 失败: ' + (res.stderr || JSON.stringify(res.output)));
      // ① 技能安装到 <项目>/.dsh/skills/flow-comet/(dsh rank 100 项目级发现位置)
      const skillMd = path.join(target, '.dsh', 'skills', 'flow-comet', 'SKILL.md');
      if (!fs.existsSync(skillMd)) throw new Error('dsh 平台技能未安装到 .dsh/skills/flow-comet/');
      // ② guard 判定核心随技能分发(comet-hook-guard 平台无关 CLI,一行不动)
      if (!fs.existsSync(path.join(target, '.dsh', 'skills', 'flow-comet', 'scripts', 'comet-hook-guard.mjs'))) {
        throw new Error('comet-hook-guard.mjs 未随技能分发到 .dsh/skills/flow-comet/scripts/');
      }
      // ③ 版本标识写入(随技能包分发)
      const verFile = path.join(target, '.dsh', 'skills', 'flow-comet', 'INSTALLED_VERSION');
      if (!fs.existsSync(verFile)) throw new Error('缺少 INSTALLED_VERSION(版本标识文件)');
      if (!fs.readFileSync(verFile, 'utf8').trim()) throw new Error('版本标识为空');
      // ④ pathReplacements 生效:SKILL 命令路径为 .dsh 形态,无 .claude 残留
      const text = fs.readFileSync(skillMd, 'utf8');
      if (!text.includes('.dsh/skills/flow-comet/scripts/')) throw new Error('SKILL 命令路径未替换为 .dsh/skills/flow-comet/scripts/');
      if (text.includes('.claude/skills/flow-comet/scripts/')) throw new Error('SKILL 仍含 .claude/skills/flow-comet/scripts/ 命令路径');
      // ⑤ 安装树文件清单与权威源一致(pathReplacements 只改内容不改清单)
      const authoritative = path.join(repoRoot, '.flow-comet', 'skills', 'flow-comet');
      const installedTree = collectTreeFiles(path.join(target, '.dsh', 'skills', 'flow-comet'));
      const srcTree = collectTreeFiles(authoritative);
      if (installedTree.length === 0) throw new Error('安装技能树为空');
      if (JSON.stringify(installedTree) !== JSON.stringify(srcTree)) {
        throw new Error('安装树清单与权威源不一致\n权威源: ' + srcTree.join(', ') + '\n安装: ' + installedTree.join(', '));
      }
      console.log('  .dsh/skills/flow-comet 安装树 = ' + installedTree.length + ' files 与权威源一致 ✓');
    },
  },

  // K8: AGENTS.md 托管区注入——托管区存在 + 托管区外用户内容保留 + 幂等重装不重复
  // (codex/dsh 共用注入函数与托管区标记——AC-4)
  {
    name: 'K8 安装器:dsh AGENTS.md 托管区(用户内容保留 + 幂等重装)',
    surface: 'AGENTS.md 托管区注入与幂等断言仅权威源侧可判',
    run: (dir) => {
      const repoRoot = path.resolve(SCRIPTS_DIR, '..', '..', '..', '..');
      const installer = path.join(repoRoot, 'scripts', 'prepare-env.mjs');
      const dshHome = path.join(dir, 'k8-dsh-home');
      const target = path.join(dir, 'k8-target');
      fs.mkdirSync(target, { recursive: true });
      // 预置用户内容(托管区外,安装不得覆盖)
      fs.writeFileSync(path.join(target, 'AGENTS.md'), '# 用户自定义指令\n\n保留这段内容。\n', 'utf8');
      const run = () => spawnSync(process.execPath, [installer, '--target', target, '--platform', 'dsh'], {
        cwd: repoRoot, encoding: 'utf8', timeout: 120000, env: { ...process.env, DSH_HOME: dshHome },
      });
      // ① 首次安装:托管区注入(内联 orchestration 全文)+ 用户内容保留
      const first = run();
      if (first.status !== 0) throw new Error('dsh 安装失败: ' + (first.stderr || JSON.stringify(first.output)));
      let agents = fs.readFileSync(path.join(target, 'AGENTS.md'), 'utf8');
      if (!agents.includes('<!-- Managed by flow-comet prepare-env -->')) throw new Error('AGENTS.md 无托管区标记');
      if (!agents.includes('flow-comet Orchestration')) throw new Error('AGENTS.md 未内联 orchestration 内容');
      if (!agents.includes('用户自定义指令') || !agents.includes('保留这段内容。')) throw new Error('托管区外用户内容被覆盖');
      // ② 幂等重装:托管区不重复注入(start+end 标记合计 2 处 = 1 个托管区)
      const second = run();
      if (second.status !== 0) throw new Error('dsh 重装失败: ' + (second.stderr || JSON.stringify(second.output)));
      agents = fs.readFileSync(path.join(target, 'AGENTS.md'), 'utf8');
      if (!agents.includes('保留这段内容。')) throw new Error('重装后用户内容丢失');
      const markerCount = (agents.match(/Managed by flow-comet prepare-env/g) || []).length;
      if (markerCount !== 2) throw new Error('幂等重装后托管区应只有 1 组标记(实际 ' + markerCount + ' 个)——重复注入');
      console.log('  AGENTS.md 托管区注入 + 幂等重装不重复 ✓');
    },
  },

  // K9: 桥接 loader 就位——权威源文件存在 + node --check 语法 + 安装时复制到
  // $DSH_HOME/plugins/ + cordis.patch.yml 托管块注入(insert 形态 + file:// 引用 loader 路径,
  // 读-合并-写保留既有块;insert 形态是 home patch 追加新插件的唯一正确形态——patch 形态
  // id-targeted 对不存在的 id 报 entry not found 跳过,loader 不加载,拦截整链静默失效;
  // $DSH_HOME 解析 = 显式 DSH_HOME > ~/.dsh——测试隔离到临时目录)
  {
    name: 'K9 桥接 loader:源文件/语法/复制与托管块注入(读-合并-写)',
    surface: '桥接 loader 就位与托管块注入断言仅权威源侧可判',
    run: (dir) => {
      const repoRoot = path.resolve(SCRIPTS_DIR, '..', '..', '..', '..');
      // ① 权威源 loader 存在 + 语法检查
      const loader = path.join(repoRoot, 'scripts', 'dsh-bridge.mjs');
      if (!fs.existsSync(loader)) throw new Error('缺少 scripts/dsh-bridge.mjs');
      const check = spawnSync(process.execPath, ['--check', loader], { encoding: 'utf8', timeout: 60000 });
      if (check.status !== 0) throw new Error('dsh-bridge.mjs 语法检查失败: ' + (check.stderr || ''));
      // ② 安装后:loader 复制到 $DSH_HOME/plugins/dsh-flow-comet-bridge.mjs + 托管块注入
      const dshHome = path.join(dir, 'k9-dsh-home');
      const target = path.join(dir, 'k9-target');
      fs.mkdirSync(target, { recursive: true });
      const installer = path.join(repoRoot, 'scripts', 'prepare-env.mjs');
      const res = spawnSync(process.execPath, [installer, '--target', target, '--platform', 'dsh'], {
        cwd: repoRoot, encoding: 'utf8', timeout: 120000, env: { ...process.env, DSH_HOME: dshHome },
      });
      if (res.status !== 0) throw new Error('dsh 安装失败: ' + (res.stderr || JSON.stringify(res.output)));
      if (!fs.existsSync(path.join(dshHome, 'plugins', 'dsh-flow-comet-bridge.mjs'))) {
        throw new Error('loader 未复制到 $DSH_HOME/plugins/');
      }
      const patchPath = path.join(dshHome, 'cordis.patch.yml');
      if (!fs.existsSync(patchPath)) throw new Error('缺少 $DSH_HOME/cordis.patch.yml');
      const patch = fs.readFileSync(patchPath, 'utf8');
      if (!patch.includes('# --- flow-comet managed ---') || !patch.includes('# --- end flow-comet managed ---')) {
        throw new Error('cordis.patch.yml 无托管块标记');
      }
      // insert 形态断言（套件全绿 ≠ 真实 dsh 生效——patch 形态 id-targeted 语义对
      // 不存在的 id 输出 entry not found 并跳过，loader 从不加载；insert 形态才追加新插件行）
      if (!patch.includes('- insert:')) throw new Error('cordis.patch.yml 托管块应为 insert 形态(- insert: 顶层条目)');
      if (!patch.includes('dsh-flow-comet-bridge')) throw new Error('cordis.patch.yml 缺 loader 条目');
      const loaderUrl = pathToFileURL(path.join(dshHome, 'plugins', 'dsh-flow-comet-bridge.mjs')).href;
      if (!patch.includes(loaderUrl)) throw new Error('cordis.patch.yml 托管块应 file:// 引用 loader 路径: ' + loaderUrl);
      // ③ 读-合并-写非破坏:预置 dsh-skin 既有块 → 重装后保留(托管块幂等唯一)
      fs.writeFileSync(patchPath, '# --- dsh-skin managed ---\n- id: dsh-skin\n  name: file:///skin\n# --- end dsh-skin managed ---\n' + patch, 'utf8');
      const re = spawnSync(process.execPath, [installer, '--target', target, '--platform', 'dsh'], {
        cwd: repoRoot, encoding: 'utf8', timeout: 120000, env: { ...process.env, DSH_HOME: dshHome },
      });
      if (re.status !== 0) throw new Error('dsh 重装失败: ' + (re.stderr || JSON.stringify(re.output)));
      const after = fs.readFileSync(patchPath, 'utf8');
      if (!after.includes('dsh-skin managed')) throw new Error('重装后 dsh-skin 既有块丢失(读-合并-写非破坏)');
      if ((after.match(/flow-comet managed/g) || []).length !== 2) {
        throw new Error('重装后 flow-comet 托管块应幂等唯一: ' + after);
      }
      console.log('  loader 复制 + cordis.patch.yml 托管块(读-合并-写保留既有块)✓');
    },
  },

  // K10: dsh purge 清理恢复——缺 --yes 拒绝(不破坏)/ --purge --yes 删除后重新生成
  // (既有 main 语义:purge 后重新生成到最终态)/ 用户内容保留 / 空 .dsh 目录清理
  // (唯一 flow-comet 技能移除后 .dsh/skills 与 .dsh 变空 → 一并清理)
  {
    name: 'K10 安装器:dsh purge 清理恢复(缺 --yes 拒绝/删除后重建/用户内容保留/空目录清理)',
    surface: 'dsh purge 清理恢复断言仅权威源侧可判',
    run: (dir) => {
      const repoRoot = path.resolve(SCRIPTS_DIR, '..', '..', '..', '..');
      const installer = path.join(repoRoot, 'scripts', 'prepare-env.mjs');
      const dshHome = path.join(dir, 'k10-dsh-home');
      const run = (target, extra) => spawnSync(process.execPath, [installer, '--target', target, '--platform', 'dsh', ...extra], {
        cwd: repoRoot, encoding: 'utf8', timeout: 120000, env: { ...process.env, DSH_HOME: dshHome },
      });
      // ① 首次安装 + 用户内容(项目根,非生成物)
      const target = path.join(dir, 'k10-target');
      fs.mkdirSync(target, { recursive: true });
      const first = run(target, []);
      if (first.status !== 0) throw new Error('dsh 首次安装失败: ' + (first.stderr || JSON.stringify(first.output)));
      fs.writeFileSync(path.join(target, 'USER_KEEP.md'), '# 用户内容(保留)\n', 'utf8');
      // ② 缺 --yes → 拒绝且不破坏(错误提示含 --yes;生成物与用户内容仍在)
      const dry = run(target, ['--purge']);
      if (dry.status === 0) throw new Error('--purge 缺 --yes 应失败');
      const dryOut = String(dry.stderr || '') + String(dry.stdout || '');
      if (!dryOut.includes('--yes')) throw new Error('--purge 缺 --yes 错误信息应提示 --yes: ' + dryOut);
      if (!fs.existsSync(path.join(target, '.dsh', 'skills', 'flow-comet', 'SKILL.md'))) throw new Error('--purge 拒绝后生成物不应被删除');
      if (!fs.existsSync(path.join(target, 'USER_KEEP.md'))) throw new Error('--purge 拒绝后用户内容不应被删除');
      // ③ --purge --yes → 删除后重新生成(最终态 = 重新生成的安装态);移除清单含空 .dsh 目录
      //    清理条目(.dsh/skills 移除后 .dsh 变空——行尾锚定防与 skillRoot 打印行混淆)
      const ok = run(target, ['--purge', '--yes']);
      if (ok.status !== 0) throw new Error('--purge --yes 失败: ' + (ok.stderr || JSON.stringify(ok.output)));
      const okOut = String(ok.stderr || '') + String(ok.stdout || '');
      const dshDirLine = '- ' + path.join(target, '.dsh');
      if (!okOut.includes(dshDirLine + '\r\n') && !okOut.includes(dshDirLine + '\n')) {
        throw new Error('purge 移除清单应含空 .dsh 目录清理条目: ' + okOut);
      }
      if (!fs.existsSync(path.join(target, '.dsh', 'skills', 'flow-comet', 'SKILL.md'))) throw new Error('--purge --yes 后技能应重新生成(删除后重新生成语义)');
      if (!fs.existsSync(path.join(target, 'USER_KEEP.md'))) throw new Error('--purge --yes 后用户内容应保留');
      const agents = fs.readFileSync(path.join(target, 'AGENTS.md'), 'utf8');
      if (!agents.includes('<!-- Managed by flow-comet prepare-env -->')) throw new Error('--purge --yes 后 AGENTS.md 托管区应重建');
      if (!fs.existsSync(path.join(dshHome, 'plugins', 'dsh-flow-comet-bridge.mjs'))) throw new Error('--purge --yes 后桥接 loader 应重建');
      // ④ 共享位置边界:.dsh/skills 用户技能(purge 只清 flow-comet*,其余保留)
      fs.mkdirSync(path.join(target, '.dsh', 'skills', 'user-own-skill'), { recursive: true });
      fs.writeFileSync(path.join(target, '.dsh', 'skills', 'user-own-skill', 'SKILL.md'), '# user skill\n', 'utf8');
      const ok2 = run(target, ['--purge', '--yes']);
      if (ok2.status !== 0) throw new Error('--purge --yes(第二次) 失败: ' + (ok2.stderr || JSON.stringify(ok2.output)));
      if (!fs.existsSync(path.join(target, '.dsh', 'skills', 'user-own-skill', 'SKILL.md'))) throw new Error('--purge --yes 后用户技能应保留(.dsh/skills 共享位置)');
      if (!fs.existsSync(path.join(target, '.dsh', 'skills', 'flow-comet', 'SKILL.md'))) throw new Error('--purge --yes(第二次) 后 flow-comet 技能应重新生成');
      console.log('  dsh purge 缺 --yes 拒绝 + 删除后重建 + 用户内容保留 + 空目录清理 ✓');
    },
  },

  // K11: 桥接 loader 行为断言（dsh-bridge.mjs export 直测——参数映射别名矩阵/
  // 形状不符 fail-closed/项目根包含性含 8.3 短路径/退出码映射/guard 路径存在漂移防护；
  // apply 集成：tools/pre-execute 监听器分派——子代理放行/协调者走 guard/越界·形状 deny 不受身份）
  {
    name: 'K11 桥接 loader:纯函数与 apply 分派断言(映射/包含性/退出映射/身份分派/最小保护集)',
    surface: '桥接 loader 纯函数与 pre-execute 分派断言仅权威源侧可判',
    run: async (dir, outcomes) => {
      const repoRoot = path.resolve(SCRIPTS_DIR, '..', '..', '..', '..');
      // 动态 import(套件运行器逐项 await)——dsh-bridge.mjs 仅在权威源仓库根 scripts/,
      // 安装副本缺失时整体跳过(与 K 组其余项同语义);静态 import 会让安装副本套件整体崩
      const loader = path.join(repoRoot, 'scripts', 'dsh-bridge.mjs');
      if (!fs.existsSync(loader)) throw new Error('缺少 scripts/dsh-bridge.mjs');
      const bridge = await import(pathToFileURL(loader).href);
      // ① 工具名归一化别名矩阵:write/edit/bash 全部别名 → Write/Edit/Bash
      for (const alias of ['write', 'Write', 'WRITE', 'writefile', 'file-write']) {
        if (bridge.normalizeToolName(alias) !== 'Write') throw new Error('normalizeToolName 别名未归一化: ' + alias);
      }
      for (const alias of ['edit', 'Edit', 'editfile', 'file-edit']) {
        if (bridge.normalizeToolName(alias) !== 'Edit') throw new Error('normalizeToolName 别名未归一化: ' + alias);
      }
      // dsh-ops 0.5.0 写入面别名：桌面（hidePwsh + 动态工具）与 PTC host 派发均用这些名字；
      // 不归一化即 next() 放行 = 白名单被 OPS 写入面绕过。
      for (const alias of ['ops_write_file', 'OPS_WRITE_FILE']) {
        if (bridge.normalizeToolName(alias) !== 'Write') throw new Error('dsh-ops Write 别名未归一化: ' + alias);
      }
      for (const alias of ['ops_edit_file', 'OPS_EDIT_FILE']) {
        if (bridge.normalizeToolName(alias) !== 'Edit') throw new Error('dsh-ops Edit 别名未归一化: ' + alias);
      }
      for (const alias of ['ops_bash', 'OPS_BASH']) {
        if (bridge.normalizeToolName(alias) !== 'Bash') throw new Error('dsh-ops Bash 别名未归一化: ' + alias);
      }
      for (const alias of ['bash', 'Bash', 'shell', 'powershell', 'pwsh', 'Pwsh', 'PWSH', 'run_command', 'run-command']) {
        if (bridge.normalizeToolName(alias) !== 'Bash') throw new Error('normalizeToolName 别名未归一化: ' + alias);
      }
      // 非 Write/Edit/Bash 或非字符串 → null(监听侧按放行语义跳过)
      for (const v of ['read', 'grep', 'run_code', 'ops_remove', 'ops_copy', '', null, undefined, 123, {}]) {
        if (bridge.normalizeToolName(v) !== null) throw new Error('非写工具应归一化为 null: ' + JSON.stringify(v));
      }
      // 受控例外纯函数：run_code（PTC transport）与 OPS 文件类工具没有 canonical 名，
      // 但运行态必须拒绝；两者不得互相误判（write 不是 PTC，ops_write_file 不是文件类工具）。
      if (!bridge.isPtcTransport('run_code') || !bridge.isPtcTransport('RUN_CODE')) {
        throw new Error('isPtcTransport 应识别 run_code（大小写不敏感）');
      }
      if (bridge.isPtcTransport('write') || bridge.isPtcTransport('ops_bash')) {
        throw new Error('isPtcTransport 不得误判普通写工具');
      }
      for (const t of ['ops_copy', 'ops_move', 'ops_remove', 'ops_replace', 'ops_batch', 'OPS_REMOVE']) {
        if (!bridge.isOpsFileOperationTool(t)) throw new Error('isOpsFileOperationTool 应识别: ' + t);
      }
      if (bridge.isOpsFileOperationTool('ops_write_file') || bridge.isOpsFileOperationTool('write')) {
        throw new Error('isOpsFileOperationTool 不得误判单目标写工具');
      }
      // 单目标 OPS 的字段选择：copy/move 取 to（写目标），remove 取 path；move 的源端另取 path。
      for (const t of ['ops_copy', 'ops_move', 'ops_remove', 'OPS_COPY']) {
        if (!bridge.isSingleTargetOpsFileTool(t)) throw new Error('isSingleTargetOpsFileTool 应识别: ' + t);
      }
      if (bridge.isSingleTargetOpsFileTool('ops_replace') || bridge.isSingleTargetOpsFileTool('ops_batch')) {
        throw new Error('isSingleTargetOpsFileTool 不得误判多目标工具');
      }
      const copyTarget = bridge.mapSingleTargetOpsFileTool('ops_copy', { path: 'src/a', to: '.specs/b' });
      if (!copyTarget.ok || copyTarget.target !== '.specs/b') {
        throw new Error('ops_copy 应取 to 为写目标: ' + JSON.stringify(copyTarget));
      }
      const moveTarget = bridge.mapSingleTargetOpsFileTool('ops_move', { path: 'src/a', to: '.specs/b' });
      if (!moveTarget.ok || moveTarget.target !== '.specs/b') {
        throw new Error('ops_move 应取 to 为写目标: ' + JSON.stringify(moveTarget));
      }
      const removeTarget = bridge.mapSingleTargetOpsFileTool('ops_remove', { path: 'src/a' });
      if (!removeTarget.ok || removeTarget.target !== 'src/a') {
        throw new Error('ops_remove 应取 path 为写目标: ' + JSON.stringify(removeTarget));
      }
      const moveSource = bridge.mapOpsMoveSource({ path: 'src/a', to: '.specs/b' });
      if (!moveSource.ok || moveSource.target !== 'src/a') {
        throw new Error('ops_move 源端应取 path: ' + JSON.stringify(moveSource));
      }
      // ② 参数映射别名提取:Write/Edit 的 file_path/filePath/path;Bash 的 command/cmd/script
      const m1 = bridge.mapToolInput('Write', { file_path: 'a.md' });
      if (!m1.ok || m1.target !== 'a.md' || m1.input.file_path !== 'a.md') throw new Error('Write file_path 映射失败: ' + JSON.stringify(m1));
      const m2 = bridge.mapToolInput('Edit', { filePath: 'b.md' });
      if (!m2.ok || m2.target !== 'b.md') throw new Error('Edit filePath 别名映射失败: ' + JSON.stringify(m2));
      const m3 = bridge.mapToolInput('Write', { path: 'c.md' });
      if (!m3.ok || m3.target !== 'c.md') throw new Error('Write path 别名映射失败: ' + JSON.stringify(m3));
      const mPrec = bridge.mapToolInput('Write', { file_path: 'a.md', filePath: 'b.md', path: 'c.md' });
      if (!mPrec.ok || mPrec.target !== 'a.md') throw new Error('file_path 应优先于 filePath/path: ' + JSON.stringify(mPrec));
      for (const alias of ['command', 'cmd', 'script']) {
        const mb = bridge.mapToolInput('Bash', { [alias]: 'npm test' });
        if (!mb.ok || mb.target !== 'npm test' || mb.input.command !== 'npm test') {
          throw new Error('Bash ' + alias + ' 映射失败: ' + JSON.stringify(mb));
        }
      }
      // ②b 形状不符/缺关键字段 → ok:false 可识别(fail-closed 前置,不静默放行)
      const bad1 = bridge.mapToolInput('Write', {});
      if (bad1.ok || !bad1.reason.includes('缺少 file_path')) throw new Error('Write 缺 file_path 应 fail-closed 且原因可识别: ' + JSON.stringify(bad1));
      const bad2 = bridge.mapToolInput('Bash', {});
      if (bad2.ok || !bad2.reason.includes('缺少 command')) throw new Error('Bash 缺 command 应 fail-closed 且原因可识别: ' + JSON.stringify(bad2));
      if (bridge.mapToolInput('Write', { file_path: '   ' }).ok) throw new Error('空白 file_path 应 fail-closed');
      if (bridge.mapToolInput('Bash', null).ok) throw new Error('null 参数应 fail-closed');
      if (bridge.mapToolInput('Bash', ['x']).ok) throw new Error('数组参数应 fail-closed');
      if (bridge.mapToolInput('Read', { file_path: 'a.md' }).ok) throw new Error('未支持工具名应 fail-closed');
      // ③ isPathInsideProjectRoot:项目内长路径 true / 项目外 false(含 .. 越界)
      const projRoot = path.join(dir, 'k11-proj');
      fs.mkdirSync(projRoot, { recursive: true });
      if (!bridge.isPathInsideProjectRoot(projRoot, path.join(projRoot, 'src', 'a.md'))) throw new Error('项目内长路径应判定为 true');
      if (!bridge.isPathInsideProjectRoot(projRoot, 'src/a.md')) throw new Error('项目内相对路径应判定为 true');
      const outside = path.join(dir, 'k11-out');
      fs.mkdirSync(outside, { recursive: true });
      if (bridge.isPathInsideProjectRoot(projRoot, path.join(outside, 'x.md'))) throw new Error('项目外绝对路径应判定为 false');
      if (bridge.isPathInsideProjectRoot(projRoot, path.join(projRoot, '..', 'k11-out', 'x.md'))) throw new Error('.. 越界路径应判定为 false');
      // ③b 8.3 短路径别名(Windows 8dot3name):os.tmpdir() 本机为 C:\Users\LONGYI~1
      //    短形态,realpathSync.native 归一化为长形态——词法不同但实路径相同;
      //    短形态不可解析的平台(禁用 8dot3name/POSIX)显式跳过
      const realRoot = bridge.realpathExistingPath(projRoot);
      if (realRoot !== projRoot) {
        const longFormTarget = path.join(realRoot, 'src', 'a.md');
        if (!bridge.isPathInsideProjectRoot(projRoot, longFormTarget)) {
          throw new Error('8.3 短路径别名(长形态目标)应归一化后判定为 true');
        }
        const normalized = bridge.realpathExistingPath(path.join(projRoot, 'src'));
        if (normalized !== path.join(realRoot, 'src')) {
          throw new Error('realpathExistingPath 应返回规范化长路径: ' + normalized + ' ≠ ' + path.join(realRoot, 'src'));
        }
        console.log('  8.3 短路径别名经 realpath 归一化为长形态判定 ✓');
      } else {
        outcomes.notApplicablePlatform('K11 ③b 8.3 短路径别名归一化断言',
          '本载体的临时目录不产生 8.3 短形态（POSIX / 已禁用 8dot3name）');
      }
      // ④ mapGuardExit:exit 0 → allow / exit 2 → deny(恢复指引 + detail 透传)/ 其它 → fail-closed
      if (bridge.mapGuardExit(0, '', '').kind !== 'allow') throw new Error('exit 0 应 allow');
      const d2 = bridge.mapGuardExit(2, 'BLOCKED detail', '');
      if (d2.kind !== 'deny') throw new Error('exit 2 应 deny');
      if (!d2.reason.includes('白名单拦截') || !d2.reason.includes('BLOCKED detail')) {
        throw new Error('exit 2 deny 应透传恢复指引与 detail: ' + JSON.stringify(d2));
      }
      for (const code of [1, 3, null, '0']) {
        const err = bridge.mapGuardExit(code, 'boom', '');
        if (err.kind !== 'error') throw new Error('其它退出码应 fail-closed error: code=' + String(code));
        if (!err.message.includes('code=' + String(code))) throw new Error('error 消息应含退出码: ' + JSON.stringify(err));
      }
      // ⑤ guard 路径存在断言(M4 漂移防护):HOOK_GUARD_REL('.dsh/skills/flow-comet/scripts/
      //    comet-hook-guard.mjs')与安装器独立维护同一知识——任一侧漂移(常量改/安装布局改)
      //    → 此断言失败,拦截层即失效(guard 缺失 → 桥接 WARN + 放行 fail-open)
      const installer = path.join(repoRoot, 'scripts', 'prepare-env.mjs');
      const dshHome = path.join(dir, 'k11-dsh-home');
      const target = path.join(dir, 'k11-target');
      fs.mkdirSync(target, { recursive: true });
      const res = spawnSync(process.execPath, [installer, '--target', target, '--platform', 'dsh'], {
        cwd: repoRoot, encoding: 'utf8', timeout: 120000, env: { ...process.env, DSH_HOME: dshHome },
      });
      if (res.status !== 0) throw new Error('dsh 安装失败: ' + (res.stderr || JSON.stringify(res.output)));
      const guardRel = '.dsh/skills/flow-comet/scripts/comet-hook-guard.mjs';
      if (!fs.existsSync(path.join(target, guardRel))) {
        throw new Error('HOOK_GUARD_REL 相对项目根解析的 guard 不存在(安装布局漂移): ' + path.join(target, guardRel));
      }
      console.log('  HOOK_GUARD_REL guard 安装后存在(与安装产物绑定)✓');
      // ⑥ delegationDepth 代理身份分派（B1——dsh 子代理=执行者）：dsh 子代理 spawn
      //    provider 的 childSessionMeta 把 delegationDepth=parentDepth+1 写入子代理 session
      //    header —— 协调者=0/缺失，子代理>0。桥接层据此分派：子代理写源码=执行者职责
      //    （对应 CC worktree 物理隔离），协调者走 guard 白名单拦截。旧桥接对所有工具
      //    一视同仁送 guard → subagent 模式子代理写源码被 .specs/ 白名单误拦 = B1 根因。
      //    本断言锚定 agentDepth 纯函数（守 exec 结构读取语义——header.delegationDepth）。
      if (typeof bridge.agentDepth !== 'function') {
        throw new Error('bridge.agentDepth 未导出（B1 修复应新增代理身份读取纯函数）');
      }
      // ① 子代理（depth=1）→ 识别为执行者（返回 1）
      if (bridge.agentDepth({ agent: { session: { header: { delegationDepth: 1 } } } }) !== 1) {
        throw new Error('子代理 delegationDepth=1 应识别为执行者: ' + String(bridge.agentDepth({ agent: { session: { header: { delegationDepth: 1 } } } })));
      }
      // ② 深层子代理（depth=2）→ 识别为执行者
      if (bridge.agentDepth({ agent: { session: { header: { delegationDepth: 2 } } } }) !== 2) {
        throw new Error('子代理 delegationDepth=2 应识别为执行者');
      }
      // ③ 协调者（depth=0）→ 协调者（非执行者）
      if (bridge.agentDepth({ agent: { session: { header: { delegationDepth: 0 } } } }) !== 0) {
        throw new Error('协调者 delegationDepth=0 应返回 0');
      }
      // ④ 缺省（undefined/缺字段）→ 协调者（旧语义兼容——协调者 depth 缺失按 0）
      if (bridge.agentDepth({ agent: { session: { header: {} } } }) !== 0) {
        throw new Error('缺 delegationDepth 应按协调者处理(0)');
      }
      if (bridge.agentDepth({}) !== 0) {
        throw new Error('空 exec 应按协调者处理(0)');
      }
      if (bridge.agentDepth(undefined) !== 0) {
        throw new Error('undefined exec 应按协调者处理(0)');
      }
      // ⑤ 非数字/负数/非法值 → 0（fail-closed 协调者语义，防 NaN/字符串穿透）
      for (const bad of [null, '1', -1, NaN, Infinity, {}, 'abc']) {
        if (bridge.agentDepth({ agent: { session: { header: { delegationDepth: bad } } } }) !== 0) {
          throw new Error('非法 delegationDepth 应按协调者处理(0): ' + JSON.stringify(bad));
        }
      }
      console.log('  delegationDepth 代理身份分派(子代理=执行者/协调者原链)✓');
      // ⑦ apply 集成喂测（5.5 分派分支自动化回归——此前仅有真实会话人工覆盖）：
      //   mock ctx 捕获 tools/pre-execute 监听器，构造 exec 断言插件级行为、
      //   子代理(agentDepth>0)写源码放行 / 协调者走 guard 白名单 / 越界·形状 deny 不受身份、
      //   非 flow-comet 项目窄监听放行。复用 ⑤ 安装产物(target 为真实 dsh flow-comet 项目)：
      //   写活跃 execute 态 state → 协调者写源码被真实 guard 子进程拦（BLOCK 链真实执行）。
      const applyEvents = {};
      bridge.apply({ on: (event, fn) => { applyEvents[event] = fn; } });
      const preExec = applyEvents['tools/pre-execute'];
      if (typeof preExec !== 'function') throw new Error('bridge.apply 应注册 tools/pre-execute 监听器');
      gitInit(target);
      fs.mkdirSync(path.join(target, 'src'), { recursive: true });
      writeState(target, {
        activeChange: 'apply-lock',
        currentNode: 'execute',
        completedNodes: [],
        evidence: {},
        verifyFailures: 0,
        status: 'running',
        executionMode: 'subagent',
        directOverride: false,
      });
      // 项目根常规用长形态（与桥接对 file_path 的规范化一致，对应真实会话规范 cwd）；
      // 短形态 cwd 的场景由桥接的项目根规范化修复，⑦f 断言锁死（fail-open 已封闭）。
      const longTarget = bridge.realpathExistingPath(target); // realpathSync.native——展开 8.3 短名
      // ⑦a 子代理（depth=1）写项目内源码 → next() 被调（守卫按身份分派放行——桥接不短路，
      //     身份深度随 env 透传，判定与最小保护集统一由守卫拥有）
      {
        let usedNext = false;
        const res = await preExec(
          { name: 'Write', arguments: { file_path: path.join(longTarget, 'src', 'a.mjs') }, agent: { cwd: longTarget, session: { header: { delegationDepth: 1 } } } },
          () => { usedNext = true; },
        );
        if (!usedNext) throw new Error('子代理写源码应放行(next 被调)——身份分派分支缺失');
        if (res) throw new Error('子代理写源码不应返回 deny: ' + JSON.stringify(res));
      }
      // ⑦b 协调者（delegationDepth 缺失=0）同目标写 → 走真实 guard 白名单 → BLOCK deny
      {
        let usedNext = false;
        const res = await preExec(
          { name: 'Write', arguments: { file_path: path.join(longTarget, 'src', 'a.mjs') }, agent: { cwd: longTarget, session: { header: {} } } },
          () => { usedNext = true; },
        );
        if (usedNext) throw new Error('协调者写源码不应 next——协调者禁令物理拦截保留');
        if (!res || res.kind !== 'deny') throw new Error('协调者写源码应走 guard 白名单拦截(deny): ' + JSON.stringify(res));
        if (!res.reason.includes('白名单拦截')) throw new Error('协调者 deny 应含白名单拦截语义: ' + JSON.stringify(res));
      }
      // ⑦c 非 flow-comet 项目(无 .dsh/skills/flow-comet) → 窄监听放行(不分身份)
      {
        const plain = path.join(dir, 'k11-plain');
        fs.mkdirSync(plain, { recursive: true });
        let usedNext = false;
        const res = await preExec(
          { name: 'Write', arguments: { file_path: path.join(plain, 'x.md') }, agent: { cwd: plain, session: { header: { delegationDepth: 1 } } } },
          () => { usedNext = true; },
        );
        if (!usedNext) throw new Error('非 flow-comet 项目应窄监听放行(next)');
        usedNext = false;
        const resRun = await preExec(
          { name: 'run_code', arguments: { code: '1' }, agent: { cwd: plain, session: { header: { delegationDepth: 1 } } } },
          () => { usedNext = true; },
        );
        if (!usedNext) throw new Error('非 flow-comet 项目的 run_code 应窄监听放行(next): ' + JSON.stringify(resRun));
      }
      // ⑦d 越界写不受身份影响：子代理(depth=1)写项目根外 → 包含性 fail-closed deny
      {
        const outside = path.join(dir, 'k11-out2');
        fs.mkdirSync(outside, { recursive: true });
        let usedNext = false;
        const res = await preExec(
          { name: 'Write', arguments: { file_path: path.join(outside, 'evil.md') }, agent: { cwd: longTarget, session: { header: { delegationDepth: 1 } } } },
          () => { usedNext = true; },
        );
        if (usedNext) throw new Error('子代理越界写不应 next——包含性不因身份放宽');
        if (!res || res.kind !== 'deny' || !res.reason.includes('不在项目根')) {
          throw new Error('子代理越界写应 fail-closed deny(含越界语义): ' + JSON.stringify(res));
        }
      }
      // ⑦e 形状不符不受身份影响：子代理(depth=1)参数形状不符 → fail-closed deny
      {
        let usedNext = false;
        const res = await preExec(
          { name: 'Write', arguments: {}, agent: { cwd: longTarget, session: { header: { delegationDepth: 1 } } } },
          () => { usedNext = true; },
        );
        if (usedNext) throw new Error('子代理形状不符不应 next——形状校验不因身份放宽');
        if (!res || res.kind !== 'deny' || !res.reason.includes('参数形状不符')) {
          throw new Error('子代理形状不符应 fail-closed deny(含形状语义): ' + JSON.stringify(res));
        }
      }
      // ⑦f 短形态项目根不得 fail-open：会话 cwd 为 8.3 短路径时，桥接须把项目根
      //    归一化为长形态再送 guard——否则 guard 词法 path.relative 得 target=null
      //    跳过白名单（协调者写源码被放行）。本断言在短形态 TMP 机器上即回归锁死。
      {
        let usedNext = false;
        const res = await preExec(
          { name: 'Write', arguments: { file_path: path.join(target, 'src', 'b.mjs') }, agent: { cwd: target, session: { header: {} } } },
          () => { usedNext = true; },
        );
        if (usedNext) throw new Error('短形态 cwd 协调者写源码不应 next——8.3 短路径不得绕过白名单(fail-open 已封闭)');
        if (!res || res.kind !== 'deny' || !res.reason.includes('白名单拦截')) {
          throw new Error('短形态 cwd 协调者写源码应走 guard 白名单拦截(deny): ' + JSON.stringify(res));
        }
      }
      // ⑦g 最小保护集在桥接侧真实生效（身份放行不放行机器面）：子代理（depth=1）写项目内
      //    机器状态文件 → 桥接透传身份深度、守卫保护集 BLOCK → deny；对照 = ⑦a 同身份写源码
      //    放行。反向构造：桥接恢复「身份短路直接 next」⇒ 本断言必红（保护集形同虚设）。
      {
        let usedNext = false;
        const res = await preExec(
          { name: 'Write', arguments: { file_path: path.join(longTarget, '.flow-comet', 'flow-comet-state.json') }, agent: { cwd: longTarget, session: { header: { delegationDepth: 1 } } } },
          () => { usedNext = true; },
        );
        if (usedNext) throw new Error('子代理写机器状态文件不应 next——身份放行不得放行最小保护集');
        if (!res || res.kind !== 'deny' || !res.reason.includes('state 文件')) {
          throw new Error('子代理写机器状态文件应 deny(含 state 文件语义): ' + JSON.stringify(res));
        }
      }
      // ⑦h 最小保护集的协议目标同判：子代理（depth=1）写本次运行实际生效的协议文件
      //    （守卫按自身 packageRoot 解析——安装副本内的 reference/workflow-protocol.json）
      //    → deny；该路径在项目根内，故本断言与 ⑦d 的越界 deny 相互独立（保护集非越界判定）。
      {
        const protocolInTarget = path.join(longTarget, '.dsh', 'skills', 'flow-comet', 'reference', 'workflow-protocol.json');
        let usedNext = false;
        const res = await preExec(
          { name: 'Write', arguments: { file_path: protocolInTarget }, agent: { cwd: longTarget, session: { header: { delegationDepth: 1 } } } },
          () => { usedNext = true; },
        );
        if (usedNext) throw new Error('子代理写协议保护路径不应 next——身份放行不得放行协议面');
        if (!res || res.kind !== 'deny' || !res.reason.includes('协议文件')) {
          throw new Error('子代理写协议保护路径应 deny(含协议文件语义): ' + JSON.stringify(res));
        }
      }
      // ⑦i 最小保护集对盘符根拼写（Windows 上 Git-Bash 类 shell 的 `/d/<剩余>` 形态）同样成立：
      //    Bash 命令级写入的目标经既有提取器抽出后按写入目标解析的字面归一处理 ⇒ 与盘符拼写
      //    同判 deny。归一前该拼写被错解到「当前盘根之下」⇒ 保护集两道判据同时空转（身份放行
      //    下静默 next = fail-open）。对照 = 同一身份的盘符根拼写源码仍放行（保护集不扩大）。
      //    该拼写是 Windows 上 Git-Bash 类 shell 的自然产物；非 win32 载体上它是普通 POSIX 绝对
      //    路径，语义不同 ⇒ 显式不适用（不静默跳过——未验证 ≠ 通过）。
      const hasDriveRoot = /^[A-Za-z]:[\\/]/.test(longTarget);
      if (process.platform === 'win32' && hasDriveRoot) {
        const driveRootSpelling = (p) => '/' + p[0].toLowerCase() + p.slice(2).replaceAll('\\', '/');
        const spellingCases = [
          ['机器状态文件', driveRootSpelling(path.join(longTarget, '.flow-comet', 'flow-comet-state.json')), 'state 文件'],
          ['项目内源码', driveRootSpelling(path.join(longTarget, 'src', 'a.mjs')), null],
        ];
        for (const [label, spelled, denyMarker] of spellingCases) {
          let usedNext = false;
          const res = await preExec(
            { name: 'Bash', arguments: { command: 'cp "' + spelled + '" "' + spelled + '"' }, agent: { cwd: longTarget, session: { header: { delegationDepth: 1 } } } },
            () => { usedNext = true; },
          );
          if (denyMarker === null) {
            if (!usedNext) throw new Error(label + '的盘符根拼写应放行(next)——保护集不得扩大: ' + JSON.stringify(res));
            continue;
          }
          if (usedNext) throw new Error(label + '的盘符根拼写不应 next——身份放行不得放行最小保护集');
          if (!res || res.kind !== 'deny' || !res.reason.includes(denyMarker)) {
            throw new Error(label + '的盘符根拼写应 deny(含 ' + denyMarker + ' 语义): ' + JSON.stringify(res));
          }
        }
        console.log('  盘符根拼写与盘符拼写同判(机器面 deny / 源码放行)✓');
      } else {
        outcomes.notApplicablePlatform('K11 ⑦i 最小保护集盘符根拼写断言',
          '非 win32 载体上 `/d/<剩余>` 是普通 POSIX 绝对路径，保护集语义不同');
      }
      // ⑦j 桥接通道标记的作用域收紧（同型真实链路格）：CC / Codex 生成的 hook **直接**调用守卫、
      //    不经桥接——同一目标、同一深度值，经桥接 ⇒ 放行（⑦a 已覆盖），绕过桥接直接调守卫
      //    ⇒ 深度变量虽在场也不作数：守卫按协调者语义走白名单 ⇒ deny；同一调用补上通道标记
      //    ⇒ 按键控的身份通道放行（证明判据键在标记上，不是「直接调用一律拦」）。
      //    反向构造：守卫去掉标记要求 ⇒ 继承形态必红（继承来的深度变量被当成子代理身份 ⇒ 源码写入放行）。
      {
        const guardAbs = path.join(longTarget, guardRel);
        const probeInput = JSON.stringify({
          tool_name: 'Write',
          tool_input: { file_path: path.join(longTarget, 'src', 'c.mjs') },
        });
        const directEnvs = [
          ['继承形态（无通道标记）', { FLOW_COMET_AGENT_DEPTH: '1' }, 2],
          ['通道标记在场', { FLOW_COMET_AGENT_DEPTH: '1', FLOW_COMET_AGENT_DEPTH_SOURCE: 'dsh-bridge' }, 0],
          ['标记值不符（近形状）', { FLOW_COMET_AGENT_DEPTH: '1', FLOW_COMET_AGENT_DEPTH_SOURCE: 'dsh' }, 2],
        ];
        for (const [label, overrides, expected] of directEnvs) {
          const res = spawnSync(process.execPath, [guardAbs, 'before_tool'], {
            cwd: longTarget,
            input: probeInput,
            env: { ...process.env, ...overrides },
            encoding: 'utf8',
            timeout: 60000,
          });
          const out = String(res.stdout || '') + String(res.stderr || '');
          if ((res.status ?? 1) !== expected) {
            throw new Error('桥接通道标记直接调用格「' + label + '」预期 exit ' + expected
              + '，实际 exit ' + String(res.status) + ': ' + out.trim().slice(0, 160));
          }
          if (expected === 2 && !out.includes('BLOCKED')) {
            throw new Error('桥接通道标记直接调用格「' + label + '」拦截报文缺 BLOCKED: ' + out.trim().slice(0, 160));
          }
          if (expected === 0 && !out.includes('(subagent identity)')) {
            throw new Error('桥接通道标记直接调用格「' + label + '」应走身份通道放行: ' + out.trim().slice(0, 160));
          }
        }
        console.log('  桥接通道标记：继承形态按协调者拦 / 标记在场走身份放行 / 近形状标记不认 ✓');
      }
      // ⑦k dsh-ops ops_bash 归一化为 Bash：运行态协调者写 src/ 源码 → 真实 guard 白名单 deny。
      //    反向构造：去掉 ops_bash 别名 ⇒ canonicalName=null → next() 放行（dsh-ops 桌面
      //    hidePwsh 后 shell 只剩 ops_bash，等于 shell 写整链绕过）。
      {
        let usedNext = false;
        const res = await preExec(
          { name: 'ops_bash', arguments: { command: "printf 'x' > src/ops-shell.txt", description: 'probe' }, agent: { cwd: longTarget, session: { header: {} } } },
          () => { usedNext = true; },
        );
        if (usedNext) throw new Error('ops_bash 写源码不应 next——OPS shell 别名缺失(fail-open)');
        if (!res || res.kind !== 'deny' || !res.reason.includes('白名单拦截')) {
          throw new Error('ops_bash 写源码应走 guard 白名单拦截(deny): ' + JSON.stringify(res));
        }
      }
      // ⑦l dsh-ops ops_write_file 归一化为 Write：运行态写 src/ → deny
      {
        let usedNext = false;
        const res = await preExec(
          { name: 'ops_write_file', arguments: { path: path.join(longTarget, 'src', 'ops-write.md'), content: 'x', expectedRevision: 'absent' }, agent: { cwd: longTarget, session: { header: {} } } },
          () => { usedNext = true; },
        );
        if (usedNext) throw new Error('ops_write_file 写源码不应 next——OPS 文件别名缺失(fail-open)');
        if (!res || res.kind !== 'deny' || !res.reason.includes('白名单拦截')) {
          throw new Error('ops_write_file 写源码应走 guard 白名单拦截(deny): ' + JSON.stringify(res));
        }
      }
      // ⑦m 同工具写 .specs/ → 放行（别名不误伤白名单内写入）
      {
        let usedNext = false;
        const res = await preExec(
          { name: 'ops_write_file', arguments: { path: path.join(longTarget, '.specs', 'ops-ok.md'), content: 'ok', expectedRevision: 'absent' }, agent: { cwd: longTarget, session: { header: {} } } },
          () => { usedNext = true; },
        );
        if (!usedNext) throw new Error('ops_write_file 写 .specs 应放行(next): ' + JSON.stringify(res));
        if (res) throw new Error('ops_write_file 写 .specs 不应返回 deny: ' + JSON.stringify(res));
      }
      // ⑦n PTC run_code 运行态默认放行（PTC 是主要使用方式；进程内直写是已记录边界）
      {
        let usedNext = false;
        const res = await preExec(
          { name: 'run_code', arguments: { code: 'const fs = await import("node:fs"); fs.writeFileSync("x","y")', description: 'ptc probe' }, agent: { cwd: longTarget, session: { header: {} } } },
          () => { usedNext = true; },
        );
        if (!usedNext) throw new Error('PTC 默认放行时 run_code 应 next: ' + JSON.stringify(res));
        if (res) throw new Error('PTC 默认放行时 run_code 不应返回 deny: ' + JSON.stringify(res));
      }
      const opsRev = 'a'.repeat(64); // dsh-ops copy/move/remove/edit 的 existingRevision 是 64-hex（write_file 才接受 absent）
      // ⑦o ops_remove 单目标：映射为 Write，走 guard 白名单（写 src deny、写 .specs 放行）
      {
        let usedNext = false;
        const res = await preExec(
          { name: 'ops_remove', arguments: { path: path.join(longTarget, 'src', 'x.md'), expectedRevision: opsRev }, agent: { cwd: longTarget, session: { header: {} } } },
          () => { usedNext = true; },
        );
        if (usedNext) throw new Error('ops_remove 写源码不应 next——单目标未走 guard');
        if (!res || res.kind !== 'deny' || !res.reason.includes('白名单拦截')) {
          throw new Error('ops_remove 写源码应走 guard 白名单拦截(deny): ' + JSON.stringify(res));
        }
        usedNext = false;
        const res2 = await preExec(
          { name: 'ops_remove', arguments: { path: path.join(longTarget, '.specs', 'x.md'), expectedRevision: opsRev }, agent: { cwd: longTarget, session: { header: {} } } },
          () => { usedNext = true; },
        );
        if (!usedNext) throw new Error('ops_remove 写 .specs 应放行(next): ' + JSON.stringify(res2));
      }
      // ⑦p ops_bash 的 script_path 形态：运行中的协调者拒绝（两步绕过：先写 .specs 脚本
      //    再执行）；子代理是执行者，放行。
      {
        let usedNext = false;
        const res = await preExec(
          { name: 'ops_bash', arguments: { script_path: 'probe.sh', description: 'probe' }, agent: { cwd: longTarget, session: { header: {} } } },
          () => { usedNext = true; },
        );
        if (usedNext) throw new Error('协调者运行态 ops_bash script_path 不应 next——两步绕过');
        if (!res || res.kind !== 'deny' || !res.reason.includes('script_path')) {
          throw new Error('协调者运行态 ops_bash script_path 应 deny(含 script_path 语义): ' + JSON.stringify(res));
        }
        usedNext = false;
        const sub = await preExec(
          { name: 'ops_bash', arguments: { script_path: 'probe.sh', description: 'probe' }, agent: { cwd: longTarget, session: { header: { delegationDepth: 1 } } } },
          () => { usedNext = true; },
        );
        if (!usedNext) throw new Error('子代理 ops_bash script_path 应放行(next): ' + JSON.stringify(sub));
      }
      // ⑦q ops_edit_file 归一化为 Edit：运行态写 src/ deny、写 .specs/ 放行
      {
        let usedNext = false;
        const res = await preExec(
          { name: 'ops_edit_file', arguments: { path: path.join(longTarget, 'src', 'ops-edit.md'), expectedRevision: opsRev, edits: [{ oldText: 'a', newText: 'b' }] }, agent: { cwd: longTarget, session: { header: {} } } },
          () => { usedNext = true; },
        );
        if (usedNext) throw new Error('ops_edit_file 写源码不应 next——OPS 编辑别名缺失');
        if (!res || res.kind !== 'deny' || !res.reason.includes('白名单拦截')) {
          throw new Error('ops_edit_file 写源码应走 guard 白名单拦截(deny): ' + JSON.stringify(res));
        }
        usedNext = false;
        const res2 = await preExec(
          { name: 'ops_edit_file', arguments: { path: path.join(longTarget, '.specs', 'ops-edit.md'), expectedRevision: opsRev, edits: [{ oldText: 'a', newText: 'b' }] }, agent: { cwd: longTarget, session: { header: {} } } },
          () => { usedNext = true; },
        );
        if (!usedNext) throw new Error('ops_edit_file 写 .specs 应放行(next): ' + JSON.stringify(res2));
      }
      // ⑦r ops_copy 单目标：to 是写目标，走 guard 白名单（写 src deny、写 .specs 放行）
      {
        let usedNext = false;
        const res = await preExec(
          { name: 'ops_copy', arguments: { path: path.join(longTarget, 'src', 'a.md'), to: path.join(longTarget, 'src', 'b.md'), expectedRevision: opsRev }, agent: { cwd: longTarget, session: { header: {} } } },
          () => { usedNext = true; },
        );
        if (usedNext) throw new Error('ops_copy 写源码不应 next——单目标未走 guard');
        if (!res || res.kind !== 'deny' || !res.reason.includes('白名单拦截')) {
          throw new Error('ops_copy 写源码应走 guard 白名单拦截(deny): ' + JSON.stringify(res));
        }
        usedNext = false;
        const res2 = await preExec(
          { name: 'ops_copy', arguments: { path: path.join(longTarget, '.specs', 'a.md'), to: path.join(longTarget, '.specs', 'b.md'), expectedRevision: opsRev }, agent: { cwd: longTarget, session: { header: {} } } },
          () => { usedNext = true; },
        );
        if (!usedNext) throw new Error('ops_copy 写 .specs 应放行(next): ' + JSON.stringify(res2));
      }
      // ⑦r2 ops_replace 是真多目标：运行中的协调者按组拒绝；子代理（执行者）放行
      {
        let usedNext = false;
        const res = await preExec(
          { name: 'ops_replace', arguments: { path: longTarget, pattern: 'a', replacement: 'b' }, agent: { cwd: longTarget, session: { header: {} } } },
          () => { usedNext = true; },
        );
        if (usedNext) throw new Error('协调者 ops_replace 运行态不应 next——多目标未按组拒绝');
        if (!res || res.kind !== 'deny' || !res.reason.includes('多目标')) {
          throw new Error('协调者 ops_replace 运行态应 deny(含多目标语义): ' + JSON.stringify(res));
        }
        usedNext = false;
        const subReplace = await preExec(
          { name: 'ops_replace', arguments: { path: longTarget, pattern: 'a', replacement: 'b' }, agent: { cwd: longTarget, session: { header: { delegationDepth: 1 } } } },
          () => { usedNext = true; },
        );
        if (!usedNext) throw new Error('子代理 ops_replace 应放行(next，执行者身份): ' + JSON.stringify(subReplace));
        usedNext = false;
        const subBatch = await preExec(
          { name: 'ops_batch', arguments: { action: 'plan', ops: [] }, agent: { cwd: longTarget, session: { header: { delegationDepth: 1 } } } },
          () => { usedNext = true; },
        );
        if (!usedNext) throw new Error('子代理 ops_batch 应放行(next，执行者身份): ' + JSON.stringify(subBatch));
      }
      // ⑦r3 ops_copy 跨侧：目的 .specs -> src 必须 deny；源 src 只读、目的 .specs 放行
      {
        let usedNext = false;
        const res = await preExec(
          { name: 'ops_copy', arguments: { path: path.join(longTarget, '.specs', 'a.md'), to: path.join(longTarget, 'src', 'b.md'), expectedRevision: opsRev }, agent: { cwd: longTarget, session: { header: {} } } },
          () => { usedNext = true; },
        );
        if (usedNext) throw new Error('ops_copy .specs -> src 不应 next——目的端未走 guard');
        if (!res || res.kind !== 'deny' || !res.reason.includes('白名单拦截')) {
          throw new Error('ops_copy .specs -> src 应走 guard 白名单拦截(deny): ' + JSON.stringify(res));
        }
        usedNext = false;
        const res2 = await preExec(
          { name: 'ops_copy', arguments: { path: path.join(longTarget, 'src', 'a.md'), to: path.join(longTarget, '.specs', 'b.md'), expectedRevision: opsRev }, agent: { cwd: longTarget, session: { header: {} } } },
          () => { usedNext = true; },
        );
        if (!usedNext) throw new Error('ops_copy src -> .specs 应放行(next，源只读): ' + JSON.stringify(res2));
      }
      // ⑦r4 ops_move 双端：源 src/state/outside 与目的 src 都必须 deny；双 .specs 放行
      {
        let usedNext = false;
        const srcToSpecs = await preExec(
          { name: 'ops_move', arguments: { path: path.join(longTarget, 'src', 'a.md'), to: path.join(longTarget, '.specs', 'a.md'), expectedRevision: opsRev }, agent: { cwd: longTarget, session: { header: {} } } },
          () => { usedNext = true; },
        );
        if (usedNext) throw new Error('ops_move src -> .specs 不应 next——源端 unlink 未判');
        if (!srcToSpecs || srcToSpecs.kind !== 'deny' || !srcToSpecs.reason.includes('白名单拦截')) {
          throw new Error('ops_move src -> .specs 应因源端白名单 deny: ' + JSON.stringify(srcToSpecs));
        }
        usedNext = false;
        const specsToSrc = await preExec(
          { name: 'ops_move', arguments: { path: path.join(longTarget, '.specs', 'a.md'), to: path.join(longTarget, 'src', 'a.md'), expectedRevision: opsRev }, agent: { cwd: longTarget, session: { header: {} } } },
          () => { usedNext = true; },
        );
        if (usedNext) throw new Error('ops_move .specs -> src 不应 next——目的端未走 guard');
        if (!specsToSrc || specsToSrc.kind !== 'deny' || !specsToSrc.reason.includes('白名单拦截')) {
          throw new Error('ops_move .specs -> src 应因目的端白名单 deny: ' + JSON.stringify(specsToSrc));
        }
        usedNext = false;
        const stateToSpecs = await preExec(
          { name: 'ops_move', arguments: { path: path.join(longTarget, '.flow-comet', 'flow-comet-state.json'), to: path.join(longTarget, '.specs', 'state.json'), expectedRevision: opsRev }, agent: { cwd: longTarget, session: { header: {} } } },
          () => { usedNext = true; },
        );
        if (usedNext) throw new Error('ops_move state -> .specs 不应 next——源端最小保护集未判');
        if (!stateToSpecs || stateToSpecs.kind !== 'deny') {
          throw new Error('ops_move state -> .specs 应因源端保护集 deny: ' + JSON.stringify(stateToSpecs));
        }
        usedNext = false;
        const outsideToSpecs = await preExec(
          { name: 'ops_move', arguments: { path: path.join(dir, 'k11-move-outside', 'a.md'), to: path.join(longTarget, '.specs', 'a.md'), expectedRevision: opsRev }, agent: { cwd: longTarget, session: { header: {} } } },
          () => { usedNext = true; },
        );
        if (usedNext) throw new Error('ops_move outside -> .specs 不应 next——源端越界未判');
        if (!outsideToSpecs || outsideToSpecs.kind !== 'deny' || !outsideToSpecs.reason.includes('越界移动')) {
          throw new Error('ops_move outside -> .specs 应因源端越界 deny: ' + JSON.stringify(outsideToSpecs));
        }
        usedNext = false;
        const specsToSpecs = await preExec(
          { name: 'ops_move', arguments: { path: path.join(longTarget, '.specs', 'a.md'), to: path.join(longTarget, '.specs', 'b.md'), expectedRevision: opsRev }, agent: { cwd: longTarget, session: { header: {} } } },
          () => { usedNext = true; },
        );
        if (!usedNext) throw new Error('ops_move .specs -> .specs 应放行(next): ' + JSON.stringify(specsToSpecs));
      }
      // ⑦s ops_bash 的 workdir 在项目外：运行态拒绝（相对写入的真实落点与 guard 判定不一致）
      {
        const outsideWorkdir = path.join(dir, 'k11-workdir-out');
        fs.mkdirSync(outsideWorkdir, { recursive: true });
        let usedNext = false;
        const res = await preExec(
          { name: 'ops_bash', arguments: { command: "printf 'x' > .specs/evil", workdir: outsideWorkdir, description: 'probe' }, agent: { cwd: longTarget, session: { header: {} } } },
          () => { usedNext = true; },
        );
        if (usedNext) throw new Error('ops_bash workdir 在项目外不应 next——路径基准 fail-open');
        if (!res || res.kind !== 'deny' || !res.reason.includes('workdir')) {
          throw new Error('ops_bash workdir 在项目外应 deny(含 workdir 语义): ' + JSON.stringify(res));
        }
        // 子代理是执行者：同一 workdir 不应被这条协调者专属检查拦住
        usedNext = false;
        const subWorkdir = await preExec(
          { name: 'ops_bash', arguments: { command: 'printf x > y', workdir: outsideWorkdir }, agent: { cwd: longTarget, session: { header: { delegationDepth: 1 } } } },
          () => { usedNext = true; },
        );
        if (!usedNext) throw new Error('子代理 ops_bash workdir 应放行(next，执行者身份): ' + JSON.stringify(subWorkdir));
        // 官方 bash 同形（绝对 workdir 在项目外）同样被拒，避免换工具名绕过
        usedNext = false;
        const officialBash = await preExec(
          { name: 'bash', arguments: { command: 'printf x > .specs/e.md', workdir: outsideWorkdir }, agent: { cwd: longTarget, session: { header: {} } } },
          () => { usedNext = true; },
        );
        if (usedNext) throw new Error('官方 bash 绝对 workdir 在项目外不应 next——同形 fail-open');
        if (!officialBash || officialBash.kind !== 'deny') {
          throw new Error('官方 bash 绝对 workdir 在项目外应 deny: ' + JSON.stringify(officialBash));
        }
      }
      // ⑦s2 相对 workdir 不在检查范围（只查绝对路径）：项目内子目录的相对 workdir 不误拦
      {
        let usedNext = false;
        const res = await preExec(
          { name: 'ops_bash', arguments: { command: 'git status', workdir: 'src' }, agent: { cwd: longTarget, session: { header: {} } } },
          () => { usedNext = true; },
        );
        if (!usedNext) throw new Error('项目内相对 workdir 不应被误拦: ' + JSON.stringify(res));
      }
      console.log('  bridge.apply 分派集成(子代理放行/协调者拦/越界·形状 deny 不受身份/保护集拦/OPS 别名·单目标映射·多目标组拒绝/script_path/workdir/PTC 默认放行)✓');
    },
  },

  // K12: 桥接 loader 流程态门断言（B 方案 TDD RED 载体——空闲/异常态行为面，与 K11 运行态分开）：
  //   AC-1 无 state 文件 / AC-2 activeChange 缺失 / AC-3 status completed → 项目外 Write 应
  //   next() 放行（空闲放行语义由流程态门实现）；AC-7 非法 JSON / AC-8 未知 status →
  //   fail-closed deny（reason 含拒绝语义；解析失败/未知状态不得当空闲放行）。
  //   复用 K11 安装产物形态：target 为真实 dsh flow-comet 项目（.dsh/skills/flow-comet 就位，
  //   窄监听不跳过——保证当前实现走到包含性 deny 而非被窄监听放行）；mock exec 取协调者身份
  //   （delegationDepth 缺失=0，与 K11 ⑦b 同语义）。import 用 ?query 缓存破除——K11 已在本进程
  //   apply 过，模块级幂等标记会让二次 apply 跳过（applied=true），必须全新模块实例才能捕获监听器。
  {
    name: 'K12 桥接 loader:流程态门断言(无state/无activeChange/completed放行·非法JSON/未知status deny)',
    surface: '桥接流程态门（active-change 门与 fail-closed 分支）断言仅权威源侧可判',
    run: async (dir) => {
      const repoRoot = path.resolve(SCRIPTS_DIR, '..', '..', '..', '..');
      const loader = path.join(repoRoot, 'scripts', 'dsh-bridge.mjs');
      if (!fs.existsSync(loader)) throw new Error('缺少 scripts/dsh-bridge.mjs');
      const bridge = await import(pathToFileURL(loader).href + '?k12=' + Date.now()); // 全新模块实例(applied=false)
      const installer = path.join(repoRoot, 'scripts', 'prepare-env.mjs');
      const dshHome = path.join(dir, 'k12-dsh-home');
      const target = path.join(dir, 'k12-target');
      fs.mkdirSync(target, { recursive: true });
      const res = spawnSync(process.execPath, [installer, '--target', target, '--platform', 'dsh'], {
        cwd: repoRoot, encoding: 'utf8', timeout: 120000, env: { ...process.env, DSH_HOME: dshHome },
      });
      if (res.status !== 0) throw new Error('dsh 安装失败: ' + (res.stderr || JSON.stringify(res.output)));
      // 窄监听不跳过前置：目标项目必须真的装有 .dsh/skills/flow-comet——否则当前实现会因窄监听
      // 直接 next()，空闲态断言假绿，RED 失真
      if (!fs.existsSync(path.join(target, '.dsh', 'skills', 'flow-comet', 'SKILL.md'))) {
        throw new Error('dsh flow-comet 项目安装缺失(.dsh/skills/flow-comet/SKILL.md 不存在)');
      }
      gitInit(target);
      const longTarget = bridge.realpathExistingPath(target); // 8.3 短形态归一为长形态(与 K11 一致)
      const outside = path.join(dir, 'k12-out');
      fs.mkdirSync(outside, { recursive: true });
      // 项目外 Write（协调者身份——delegationDepth 缺失=0）
      const mkOutsideWrite = () => ({
        name: 'Write',
        arguments: { file_path: path.join(outside, 'idle-leak.md') },
        agent: { cwd: longTarget, session: { header: {} } },
      });
      const ctxEvents = {};
      bridge.apply({ on: (event, fn) => { ctxEvents[event] = fn; } });
      const preExec = ctxEvents['tools/pre-execute'];
      if (typeof preExec !== 'function') throw new Error('bridge.apply 应注册 tools/pre-execute 监听器');
      const statePath = path.join(target, '.flow-comet', 'flow-comet-state.json');
      // AC-1 无 state：无 .flow-comet/flow-comet-state.json + 项目外 Write → next() 放行（空闲放行已生效）
      {
        if (fs.existsSync(statePath)) throw new Error('AC-1 前置:目标项目不应有 state 文件');
        let usedNext = false;
        const r = await preExec(mkOutsideWrite(), () => { usedNext = true; });
        if (!usedNext) throw new Error('AC-1 无 state 应放行(next 被调): ' + JSON.stringify(r));
        if (r) throw new Error('AC-1 无 state 不应返回 deny: ' + JSON.stringify(r));
      }
      // AC-2 无 activeChange：writeState { activeChange:null, status:'running' } + 项目外 Write → next()（空闲放行已生效）
      {
        writeState(target, { activeChange: null, status: 'running' });
        let usedNext = false;
        const r = await preExec(mkOutsideWrite(), () => { usedNext = true; });
        if (!usedNext) throw new Error('AC-2 activeChange 为空应放行(next 被调): ' + JSON.stringify(r));
        if (r) throw new Error('AC-2 无 activeChange 不应返回 deny: ' + JSON.stringify(r));
      }
      // AC-3 completed：writeState { activeChange:'x', status:'completed' } + 项目外 Write → next()（空闲放行已生效）
      {
        writeState(target, { activeChange: 'x', status: 'completed' });
        let usedNext = false;
        const r = await preExec(mkOutsideWrite(), () => { usedNext = true; });
        if (!usedNext) throw new Error('AC-3 status completed 应放行(next 被调): ' + JSON.stringify(r));
        if (r) throw new Error('AC-3 completed 不应返回 deny: ' + JSON.stringify(r));
      }
      // AC-3c 空闲态不得误伤 PTC/OPS：completed 态下 run_code 与 ops_bash 均 next()
      //      （运行态才拦——PTC 与 OPS 文件类工具的保守策略只在 active workflow 生效）
      {
        let usedNext = false;
        const r = await preExec(
          { name: 'run_code', arguments: { code: '1' }, agent: { cwd: longTarget, session: { header: {} } } },
          () => { usedNext = true; },
        );
        if (!usedNext) throw new Error('空闲态 run_code 应放行(next): ' + JSON.stringify(r));
        usedNext = false;
        const r2 = await preExec(
          { name: 'ops_bash', arguments: { command: 'printf x > y' }, agent: { cwd: longTarget, session: { header: {} } } },
          () => { usedNext = true; },
        );
        if (!usedNext) throw new Error('空闲态 ops_bash 应放行(next): ' + JSON.stringify(r2));
        usedNext = false;
        const r3 = await preExec(
          { name: 'ops_bash', arguments: { script_path: 'probe.sh', description: 'probe' }, agent: { cwd: longTarget, session: { header: {} } } },
          () => { usedNext = true; },
        );
        if (!usedNext) throw new Error('空闲态 ops_bash script_path 应放行(next): ' + JSON.stringify(r3));
        usedNext = false;
        const r4 = await preExec(
          { name: 'ops_write_file', arguments: { path: path.join(longTarget, 'src', 'idle-ops.md'), content: 'x', expectedRevision: 'absent' }, agent: { cwd: longTarget, session: { header: {} } } },
          () => { usedNext = true; },
        );
        if (!usedNext) throw new Error('空闲态 ops_write_file 应放行(next): ' + JSON.stringify(r4));
        usedNext = false;
        const outsideWorkdir = path.join(dir, 'k12-workdir-out');
        fs.mkdirSync(outsideWorkdir, { recursive: true });
        const r5 = await preExec(
          { name: 'ops_bash', arguments: { command: 'printf x > y', workdir: outsideWorkdir }, agent: { cwd: longTarget, session: { header: {} } } },
          () => { usedNext = true; },
        );
        if (!usedNext) throw new Error('空闲态 ops_bash workdir 在项目外应放行(next): ' + JSON.stringify(r5));
        usedNext = false;
        const r6 = await preExec(
          { name: 'run_code', arguments: { code: 'const fs = await import("node:fs"); fs.writeFileSync("x","y");', description: 'ptc idle' }, agent: { cwd: longTarget, session: { header: {} } } },
          () => { usedNext = true; },
        );
        if (!usedNext) throw new Error('空闲态 run_code 直写应放行(next): ' + JSON.stringify(r6));
      }
      // AC-7 解析失败：state 写成非法 JSON + 项目外 Write → deny（reason 含 fail-closed 拒绝语义；
      //   当前无条件 deny 已通过、T02 流程态门落地后必须保持 deny，不得当空闲放行）
      {
        writeFile(target, '.flow-comet/flow-comet-state.json', '{ not-valid-json ');
        let usedNext = false;
        const r = await preExec(mkOutsideWrite(), () => { usedNext = true; });
        if (usedNext) throw new Error('AC-7 非法 JSON 不应 next——解析失败必须 fail-closed deny');
        if (!r || r.kind !== 'deny') throw new Error('AC-7 非法 JSON 应 deny: ' + JSON.stringify(r));
        if (!r.reason.includes('拒绝')) throw new Error('AC-7 deny 应含 fail-closed(拒绝)语义: ' + JSON.stringify(r.reason));
      }
      // AC-7c 解析失败 + run_code：即使 PTC 默认放行，状态损坏也必须 fail-closed deny
      {
        writeFile(target, '.flow-comet/flow-comet-state.json', '{ not-valid-json ');
        let usedNext = false;
        const r = await preExec(
          { name: 'run_code', arguments: { code: '1', description: 'ptc parse-error' }, agent: { cwd: longTarget, session: { header: {} } } },
          () => { usedNext = true; },
        );
        if (usedNext) throw new Error('AC-7c 非法 JSON 下 run_code 不应 next——必须 fail-closed deny');
        if (!r || r.kind !== 'deny') throw new Error('AC-7c 非法 JSON 下 run_code 应 deny: ' + JSON.stringify(r));
      }
      // AC-8 未知 status：writeState { activeChange:'x', status:'weird' } + 项目外 Write → deny
      //   （当前通过、T02 流程态门落地后必须保持 deny，不得当空闲放行）
      {
        writeState(target, { activeChange: 'x', status: 'weird' });
        let usedNext = false;
        const r = await preExec(mkOutsideWrite(), () => { usedNext = true; });
        if (usedNext) throw new Error('AC-8 未知 status 不应 next——未知 status 必须 fail-closed deny');
        if (!r || r.kind !== 'deny') throw new Error('AC-8 未知 status 应 deny: ' + JSON.stringify(r));
        if (!r.reason.includes('拒绝')) throw new Error('AC-8 deny 应含 fail-closed(拒绝)语义: ' + JSON.stringify(r.reason));
      }
      // AC-7b 非对象 JSON（null/标量/数组/字符串）：合法 JSON 但非对象 = 损坏 state → deny（fail-closed）
      for (const bad of [null, 123, ['x'], 'str']) {
        writeFile(target, '.flow-comet/flow-comet-state.json',JSON.stringify(bad));
        let usedNext = false;
        const r = await preExec(mkOutsideWrite(), () => { usedNext = true; });
        if (usedNext) throw new Error('AC-7b 非对象 state(' + JSON.stringify(bad) + ') 不应 next——必须 fail-closed deny');
        if (!r || r.kind !== 'deny') throw new Error('AC-7b 非对象 state 应 deny: ' + JSON.stringify(r));
        if (!r.reason.includes('拒绝')) throw new Error('AC-7b deny 应含 fail-closed(拒绝)语义: ' + JSON.stringify(r.reason));
      }
      // AC-3b BOM 前缀 + completed：BOM 容错断言——应被解析并视为空闲放行
      {
        writeFile(target, '.flow-comet/flow-comet-state.json', '\uFEFF' + JSON.stringify({ activeChange: 'x', status: 'completed' }));
        let usedNext = false;
        const r = await preExec(mkOutsideWrite(), () => { usedNext = true; });
        if (!usedNext) throw new Error('AC-3b BOM+completed 应放行(next 被调)——BOM 容错: ' + JSON.stringify(r));
        if (r) throw new Error('AC-3b BOM+completed 不应返回 deny: ' + JSON.stringify(r));
      }
      console.log('  流程态门断言:AC-1/2/3 空闲放行·AC-3b BOM 容错·AC-7/7c/8/7b 异常态 fail-closed deny✓');
    },
  },

  // hook 注入形态无关断言 + 旧条目幂等升级(AC-5/AC-7;安装产物根引用特征用例 + 升级替换用例)——
  // 安装产物托管条目满足「脚本 basename 在位 + 项目根引用特征(CLAUDE_PROJECT_DIR 或绝对路径)
  // 二选一」;新旧托管形态识别兼容(basename 同源 isManagedHookCommand 语义);把托管命令改回
  // 旧相对路径形态后重跑安装器 → 被识别替换(恰余 1 条,不重复不残留)且新条目形态达标。
  // 断言不锁定 %VAR% 引号/变量词形——注入命令实测微调不再破坏套件。
  {
    name: 'K13 安装器:hook 注入形态无关断言(basename+项目根引用)+旧条目幂等升级',
    surface: 'hook 注入形态与幂等升级断言仅权威源侧可判',
    run: (dir) => {
      const repoRoot = path.resolve(SCRIPTS_DIR, '..', '..', '..', '..');
      const installer = path.join(repoRoot, 'scripts', 'prepare-env.mjs');
      // ① 形态分类器:新旧托管形态均被 basename 识别;项目根引用特征仅根引用形态命中
      for (const legacy of [
        'node .claude/skills/flow-comet/scripts/comet-hook-guard.mjs',
        'node .agents/skills/flow-comet/scripts/comet-hook-guard.mjs before_tool --platform codex',
      ]) {
        if (!isManagedHookCommand(legacy)) throw new Error('旧托管形态应被 basename 识别(幂等升级识别面): ' + legacy);
        if (hasProjectRootRef(legacy)) throw new Error('旧相对路径形态不应命中项目根引用特征: ' + legacy);
      }
      for (const modern of [
        'node "%CLAUDE_PROJECT_DIR%/.claude/skills/flow-comet/scripts/comet-hook-guard.mjs"',
        'node "$env:CLAUDE_PROJECT_DIR/.claude/skills/flow-comet/scripts/comet-hook-guard.mjs"',
        'node "${CLAUDE_PROJECT_DIR}/.claude/skills/flow-comet/scripts/comet-hook-guard.mjs"',
      ]) {
        assertManagedHookEntry(modern, '变量引用形态');
      }
      assertManagedHookEntry(path.join(dir, 'k13-abs', '.claude', 'skills', 'flow-comet', 'scripts', 'comet-hook-guard.mjs'), '绝对路径形态');
      // ② claude-code 安装产物:托管条目在场且指向本项目脚本(项目根引用特征在位)
      const ccTarget = path.join(dir, 'k13-cc');
      fs.mkdirSync(ccTarget, { recursive: true });
      const rcc = spawnSync(process.execPath, [installer, '--target', ccTarget, '--platform', 'claude-code'], { cwd: repoRoot, encoding: 'utf8', timeout: 120000 });
      if (rcc.status !== 0) throw new Error('claude-code 安装失败: ' + (rcc.stderr || JSON.stringify(rcc.output)));
      const ccSettingsPath = path.join(ccTarget, '.claude', 'settings.local.json');
      const ccSettings = JSON.parse(fs.readFileSync(ccSettingsPath, 'utf8'));
      const ccManaged = collectManagedHookCommands(ccSettings);
      if (ccManaged.length === 0) throw new Error('.claude/settings.local.json 未注入托管 hook 条目');
      for (const c of ccManaged) assertManagedHookEntry(c, 'claude-code 托管命令');
      // ③ 可执行性（补「形态可识别但不可执行」盲区）：识别层与执行层是两个维度——
      //    前者只要求 basename 可辨,后者要求命令在 CC 的真实执行语义下可达。CC 全平台以
      //    /bin/bash -c 执行 hook 命令(含 Windows),并注入 CLAUDE_PROJECT_DIR 环境变量;
      //    cmd 变量语法 %VAR% 在 bash 下既不展开、路径反斜杠还会被转义吞掉 → node 静默
      //    找不到脚本(fail-open,仅报 non-blocking hook error)。
      //    (a) 形态约束(全平台可判):托管命令不得含 %VAR% cmd 语法;
      //    (b) 端到端(需 bash):以 bash -c + 注入 CLAUDE_PROJECT_DIR 跑完整命令,验证可达;
      //    无 bash 环境 → 显式失败(未验证不等于通过——宿主本身以 bash 语义执行 hook,
      //    不具备 bash 的环境无法完成本验证)。
      for (const c of ccManaged) {
        if (/%[A-Za-z_][A-Za-z0-9_]*%/.test(c)) {
          throw new Error('claude-code 托管命令含 cmd 变量语法(%VAR%)——bash 执行语义下不可用: ' + c);
        }
      }
      const hasBash = (() => {
        try {
          return spawnSync('bash', ['--version'], { encoding: 'utf8', timeout: 30000 }).status === 0;
        } catch {
          return false;
        }
      })();
      if (hasBash) {
        for (const c of ccManaged) {
          const execRes = spawnSync('bash', ['-c', c], {
            cwd: ccTarget,
            encoding: 'utf8',
            timeout: 60000,
            env: { ...process.env, CLAUDE_PROJECT_DIR: ccTarget },
            input: JSON.stringify({ tool_name: 'Write', tool_input: { file_path: path.join(ccTarget, 'k13-probe.txt') } }),
          });
          if (execRes.status !== 0 || /Cannot find module/.test(String(execRes.stderr || ''))) {
            throw new Error(
              'claude-code 托管命令在 CC 执行语义(bash -c + CLAUDE_PROJECT_DIR)下不可执行: ' +
                c + ' —— ' + String(execRes.stderr || '').split('\n').slice(0, 3).join(' | ')
            );
          }
        }
      } else {
        throw new Error(
          'K13 端到端执行探针需要 bash(宿主以 bash 语义执行 hook 命令),当前环境 PATH 中不可用——' +
            '无法验证生成命令可执行;请在具备 bash 的环境运行套件(Windows 请确认 Git Bash 在 PATH 中)'
        );
      }
      // ③b 含空格项目根路径:同一端到端验证——未加引号的命令在变量展开后的空格处被词法分词
      //     切断(静默失效,与反斜杠转义同类);含引号形态须可执行,且仍被幂等识别(识别层去引号)。
      const ccSpaceTarget = path.join(dir, 'k13 cc space');
      fs.mkdirSync(ccSpaceTarget, { recursive: true });
      const rccSpace = spawnSync(process.execPath, [installer, '--target', ccSpaceTarget, '--platform', 'claude-code'], { cwd: repoRoot, encoding: 'utf8', timeout: 120000 });
      if (rccSpace.status !== 0) throw new Error('claude-code 含空格路径安装失败: ' + (rccSpace.stderr || ''));
      const ccSpaceManaged = collectManagedHookCommands(JSON.parse(fs.readFileSync(path.join(ccSpaceTarget, '.claude', 'settings.local.json'), 'utf8')));
      if (ccSpaceManaged.length === 0) throw new Error('含空格路径下未注入托管 hook 条目');
      for (const c of ccSpaceManaged) {
        assertManagedHookEntry(c, '含空格路径托管命令');
        const execRes = spawnSync('bash', ['-c', c], {
          cwd: ccSpaceTarget,
          encoding: 'utf8',
          timeout: 60000,
          env: { ...process.env, CLAUDE_PROJECT_DIR: ccSpaceTarget },
          input: JSON.stringify({ tool_name: 'Write', tool_input: { file_path: path.join(ccSpaceTarget, 'k13-space-probe.txt') } }),
        });
        if (execRes.status !== 0 || /Cannot find module/.test(String(execRes.stderr || ''))) {
          throw new Error(
            '含空格路径托管命令在 CC 执行语义下不可执行: ' + c +
              ' —— ' + String(execRes.stderr || '').split('\n').slice(0, 3).join(' | ')
          );
        }
      }
      // ④ 幂等升级(claude-code):托管命令改回旧相对路径形态 → 重跑安装器 → 识别替换:
      // 恰余 1 条托管条目(无重复无残留)且形态达标(项目根引用特征在位)
      for (const g of ccSettings.hooks.PreToolUse) {
        for (const h of (Array.isArray(g.hooks) ? g.hooks : [])) {
          if (isManagedHookCommand(h.command)) h.command = 'node .claude/skills/flow-comet/scripts/comet-hook-guard.mjs';
        }
      }
      fs.writeFileSync(ccSettingsPath, JSON.stringify(ccSettings, null, 2) + '\n', 'utf8');
      const rccUp = spawnSync(process.execPath, [installer, '--target', ccTarget, '--platform', 'claude-code'], { cwd: repoRoot, encoding: 'utf8', timeout: 120000 });
      if (rccUp.status !== 0) throw new Error('claude-code 升级重装失败: ' + (rccUp.stderr || JSON.stringify(rccUp.output)));
      const ccAfter = collectManagedHookCommands(JSON.parse(fs.readFileSync(ccSettingsPath, 'utf8')));
      if (ccAfter.length !== 1) throw new Error('claude-code 升级后应恰余 1 条托管条目(旧条目被替换): ' + JSON.stringify(ccAfter));
      assertManagedHookEntry(ccAfter[0], 'claude-code 升级后托管命令');
      // ⑤ codex 平台同断言:安装产物形态达标 + 旧条目幂等升级
      const cxTarget = path.join(dir, 'k13-codex');
      fs.mkdirSync(cxTarget, { recursive: true });
      const rcx = spawnSync(process.execPath, [installer, '--target', cxTarget, '--platform', 'codex'], { cwd: repoRoot, encoding: 'utf8', timeout: 120000 });
      if (rcx.status !== 0) throw new Error('codex 安装失败: ' + (rcx.stderr || JSON.stringify(rcx.output)));
      const cxHooksPath = path.join(cxTarget, '.codex', 'hooks.json');
      const cxHooks = JSON.parse(fs.readFileSync(cxHooksPath, 'utf8'));
      const cxManaged = collectManagedHookCommands(cxHooks);
      if (cxManaged.length === 0) throw new Error('.codex/hooks.json 未注入托管 hook 条目');
      for (const c of cxManaged) assertManagedHookEntry(c, 'codex 托管命令');
      for (const g of cxHooks.hooks.PreToolUse) {
        for (const h of (Array.isArray(g.hooks) ? g.hooks : [])) {
          if (isManagedHookCommand(h.command)) h.command = 'node .agents/skills/flow-comet/scripts/comet-hook-guard.mjs before_tool --platform codex';
        }
      }
      fs.writeFileSync(cxHooksPath, JSON.stringify(cxHooks, null, 2) + '\n', 'utf8');
      const rcxUp = spawnSync(process.execPath, [installer, '--target', cxTarget, '--platform', 'codex'], { cwd: repoRoot, encoding: 'utf8', timeout: 120000 });
      if (rcxUp.status !== 0) throw new Error('codex 升级重装失败: ' + (rcxUp.stderr || JSON.stringify(rcxUp.output)));
      const cxAfter = collectManagedHookCommands(JSON.parse(fs.readFileSync(cxHooksPath, 'utf8')));
      if (cxAfter.length !== 1) throw new Error('codex 升级后应恰余 1 条托管条目(旧条目被替换): ' + JSON.stringify(cxAfter));
      assertManagedHookEntry(cxAfter[0], 'codex 升级后托管命令');
      // ⑥ 含空格项目根：Codex 绝对路径命令须加引号，否则 cmd.exe /C 在空格处分词切断（静默 fail-open）；
      //    经 cmd.exe /C 真实执行到守卫输出可解析 JSON 判定，且重复安装/旧无引号条目升级都恰保留 1 条托管条目。
      const cxSpaceTarget = path.join(dir, 'k13 codex flow com et space');
      fs.mkdirSync(cxSpaceTarget, { recursive: true });
      const runSpaceInstall = () => spawnSync(process.execPath, [installer, '--target', cxSpaceTarget, '--platform', 'codex'], { cwd: repoRoot, encoding: 'utf8', timeout: 120000 });
      const rcxSpace = runSpaceInstall();
      if (rcxSpace.status !== 0) throw new Error('codex 含空格路径安装失败: ' + (rcxSpace.stderr || JSON.stringify(rcxSpace.output)));
      const cxSpaceHooksPath = path.join(cxSpaceTarget, '.codex', 'hooks.json');
      const spaceGuardPath = path.join(cxSpaceTarget, '.agents', 'skills', 'flow-comet', 'scripts', 'comet-hook-guard.mjs');
      const quotedSpaceCmd = `node "${spaceGuardPath}" before_tool --platform codex`;
      const oldUnquotedSpaceCmd = `node ${spaceGuardPath} before_tool --platform codex`;
      const spaceManaged = collectManagedHookCommands(JSON.parse(fs.readFileSync(cxSpaceHooksPath, 'utf8')));
      if (spaceManaged.length !== 1) throw new Error('含空格项目根安装后应恰有 1 条托管条目: ' + JSON.stringify(spaceManaged));
      // 真实执行：cwd = 含空格项目根，载荷走 Codex PreToolUse JSON（stdin 管道）；清掉 FLOW_COMET_*/
      // CLAUDE_PROJECT_DIR 环境变量让根按载荷 cwd/安装面锚定（与 Codex 宿主调用同形）。
      writeState(cxSpaceTarget, { ...baseState('review'), status: 'running' });
      const spacePayload = {
        session_id: 'sess-k13-space',
        cwd: cxSpaceTarget,
        hook_event_name: 'PreToolUse',
        tool_name: 'Bash',
        tool_input: {
          command: 'Set-Content -LiteralPath "' + path.join(cxSpaceTarget, 'src', 'evil.mjs') + '" -Value "x=1"',
        },
      };
      const spaceHookEnv = { ...process.env };
      for (const key of ['FLOW_COMET_RUN_ROOT', 'FLOW_COMET_PROTOCOL', 'FLOW_COMET_SESSION_ROOT', 'FLOW_COMET_SESSION_ID', 'FLOW_COMET_AGENT_DEPTH', 'FLOW_COMET_AGENT_DEPTH_SOURCE', 'CLAUDE_PROJECT_DIR']) {
        delete spaceHookEnv[key];
      }
      const isWindows = process.platform === 'win32';
      const spaceExec = spawnSync(
        isWindows ? (process.env.ComSpec || 'cmd.exe') : '/bin/sh',
        isWindows ? ['/C', spaceManaged[0]] : ['-c', spaceManaged[0]],
        {
          cwd: cxSpaceTarget,
          input: JSON.stringify(spacePayload),
          encoding: 'utf8',
          timeout: 60000,
          env: spaceHookEnv,
          ...(isWindows ? { windowsVerbatimArguments: true } : {}),
        }
      );
      const spaceExecErr = String(spaceExec.stderr || '');
      if (spaceExec.status !== 0 || /Cannot find module/.test(spaceExecErr)) {
        throw new Error(
          '含空格项目根 Codex 托管命令经 ' + (isWindows ? 'cmd.exe /C' : 'sh -c') + ' 执行失败: ' + spaceManaged[0] +
            ' —— ' + spaceExecErr.split('\n').slice(0, 3).join(' | ')
        );
      }
      let spaceDecision;
      try {
        spaceDecision = JSON.parse(String(spaceExec.stdout || '').trim());
      } catch {
        throw new Error('含空格项目根 Codex 托管命令输出不是合法 JSON: ' + JSON.stringify(String(spaceExec.stdout || '')) + ' stderr=' + spaceExecErr);
      }
      if (spaceDecision.decision !== 'block') throw new Error('含空格项目根 Codex 托管命令应输出 decision:"block": ' + JSON.stringify(spaceDecision));
      if (spaceManaged[0] !== quotedSpaceCmd) {
        throw new Error('codex 含空格项目根托管命令应为带引号绝对路径形态: ' + JSON.stringify(spaceManaged[0]) + '，期望 ' + JSON.stringify(quotedSpaceCmd));
      }
      // 重复安装：识别新带引号形态并保持恰 1 条。
      const rcxSpaceAgain = runSpaceInstall();
      if (rcxSpaceAgain.status !== 0) throw new Error('codex 含空格路径重复安装失败: ' + (rcxSpaceAgain.stderr || JSON.stringify(rcxSpaceAgain.output)));
      const spaceAgain = collectManagedHookCommands(JSON.parse(fs.readFileSync(cxSpaceHooksPath, 'utf8')));
      if (spaceAgain.length !== 1 || spaceAgain[0] !== quotedSpaceCmd) {
        throw new Error('含空格项目根重复安装应保持 1 条带引号托管条目: ' + JSON.stringify(spaceAgain));
      }
      // 旧无引号形态（旧安装器在含空格根生成）：被识别并替换成带引号形态，不产生重复条目。
      const spaceHooks = JSON.parse(fs.readFileSync(cxSpaceHooksPath, 'utf8'));
      for (const g of spaceHooks.hooks.PreToolUse) {
        for (const h of (Array.isArray(g.hooks) ? g.hooks : [])) {
          if (isManagedHookCommand(h.command)) h.command = oldUnquotedSpaceCmd;
        }
      }
      fs.writeFileSync(cxSpaceHooksPath, JSON.stringify(spaceHooks, null, 2) + '\n', 'utf8');
      const rcxSpaceUp = runSpaceInstall();
      if (rcxSpaceUp.status !== 0) throw new Error('codex 含空格路径旧条目升级失败: ' + (rcxSpaceUp.stderr || JSON.stringify(rcxSpaceUp.output)));
      const spaceUp = collectManagedHookCommands(JSON.parse(fs.readFileSync(cxSpaceHooksPath, 'utf8')));
      if (spaceUp.length !== 1 || spaceUp[0] !== quotedSpaceCmd) {
        throw new Error('含空格项目根旧无引号托管条目应被识别替换为 1 条带引号条目: ' + JSON.stringify(spaceUp));
      }
      // ⑦ 含单引号的项目根/守卫路径：安装产物托管命令仍被 basename 识别 →
      //    重复安装幂等（恰 1 条）；无空白环境下还验证旧无引号绝对形态被识别并替换为带引号形态；
      //    真实 Codex hook 执行下 PowerShell 静态求值放行与未解析目标 fail-closed 同判。
      const qTarget = path.join(dir, "k13'quote");
      const qHasWhitespace = /\s/.test(qTarget);
      fs.mkdirSync(qTarget, { recursive: true });
      const qGuardPath = path.join(qTarget, '.agents', 'skills', 'flow-comet', 'scripts', 'comet-hook-guard.mjs');
      const qQuotedCmd = `node "${qGuardPath}" before_tool --platform codex`;
      const runQuoteInstall = () => spawnSync(process.execPath, [installer, '--target', qTarget, '--platform', 'codex'], { cwd: repoRoot, encoding: 'utf8', timeout: 120000 });
      const qInstall1 = runQuoteInstall();
      if (qInstall1.status !== 0) throw new Error('codex 单引号路径安装失败: ' + (qInstall1.stderr || JSON.stringify(qInstall1.output)));
      const qHooksPath = path.join(qTarget, '.codex', 'hooks.json');
      const qManaged1 = collectManagedHookCommands(JSON.parse(fs.readFileSync(qHooksPath, 'utf8')));
      if (qManaged1.length !== 1 || qManaged1[0] !== qQuotedCmd) {
        throw new Error('单引号项目根安装后应恰有 1 条带引号托管条目: ' + JSON.stringify(qManaged1) + '，期望 ' + JSON.stringify(qQuotedCmd));
      }
      // 重复安装：现有命令含单引号（双引号包裹）→ 仍须被 isManagedHookCommand 识别，不得产生重复条目。
      const qInstall2 = runQuoteInstall();
      if (qInstall2.status !== 0) throw new Error('codex 单引号路径重复安装失败: ' + (qInstall2.stderr || JSON.stringify(qInstall2.output)));
      const qManaged2 = collectManagedHookCommands(JSON.parse(fs.readFileSync(qHooksPath, 'utf8')));
      if (qManaged2.length !== 1 || qManaged2[0] !== qQuotedCmd) {
        throw new Error('单引号项目根重复安装应保持 1 条托管条目（幂等）: ' + JSON.stringify(qManaged2));
      }
      // 旧无引号绝对形态（路径仍含单引号）：识别并替换为带引号形态，不产生重复条目；
      // 同时放入用户自有 hook（含单引号路径但非托管脚本 basename）作反例：不得被误删/误替换。
      const qHooks = JSON.parse(fs.readFileSync(qHooksPath, 'utf8'));
      const qUserHookCmd = "node \"./tools/user's-hook/custom.mjs\"";
      qHooks.hooks.PreToolUse.push({ matcher: 'Write', hooks: [{ type: 'command', command: qUserHookCmd }] });
      const qOldUnquotedCmd = `node ${qGuardPath} before_tool --platform codex`;
      for (const g of qHooks.hooks.PreToolUse) {
        for (const h of (Array.isArray(g.hooks) ? g.hooks : [])) {
          // 继承的临时根含空白时，未加引号绝对路径在 shell 语义下本身不成立，跳过该旧形态替换子断言；
          // 仍验证重装幂等与用户 hook 保留（无空白环境继续完整覆盖旧形态替换）。
          if (!qHasWhitespace && isManagedHookCommand(h.command)) h.command = qOldUnquotedCmd;
        }
      }
      fs.writeFileSync(qHooksPath, JSON.stringify(qHooks, null, 2) + '\n', 'utf8');
      const qInstall3 = runQuoteInstall();
      if (qInstall3.status !== 0) throw new Error('codex 单引号路径旧条目升级失败: ' + (qInstall3.stderr || JSON.stringify(qInstall3.output)));
      const qHooksAfter = JSON.parse(fs.readFileSync(qHooksPath, 'utf8'));
      const qManaged3 = collectManagedHookCommands(qHooksAfter);
      if (qManaged3.length !== 1 || qManaged3[0] !== qQuotedCmd) {
        throw new Error('单引号项目根旧无引号托管条目应被识别替换为 1 条带引号条目: ' + JSON.stringify(qManaged3));
      }
      const qUserHookPreserved = (Array.isArray(qHooksAfter.hooks?.PreToolUse) ? qHooksAfter.hooks.PreToolUse : [])
        .some((g) => (Array.isArray(g.hooks) ? g.hooks : []).some((h) => h.command === qUserHookCmd));
      if (!qUserHookPreserved) {
        throw new Error('单引号路径重装误删/误改用户自有 hook 条目: ' + JSON.stringify(qHooksAfter));
      }
      // 真实执行：cwd = 单引号项目根，经宿主 shell（Windows cmd.exe /C，POSIX sh -c）跑托管命令；
      // 载荷走 Codex PreToolUse JSON（stdin 管道），清掉 FLOW_COMET_*/CLAUDE_PROJECT_DIR 让根按载荷 cwd 锚定。
      writeState(qTarget, { ...baseState('review'), status: 'running' });
      const qHookEnv = { ...process.env };
      for (const key of ['FLOW_COMET_RUN_ROOT', 'FLOW_COMET_PROTOCOL', 'FLOW_COMET_SESSION_ROOT', 'FLOW_COMET_SESSION_ID', 'FLOW_COMET_AGENT_DEPTH', 'FLOW_COMET_AGENT_DEPTH_SOURCE', 'CLAUDE_PROJECT_DIR']) {
        delete qHookEnv[key];
      }
      const runQuoteHook = (command) => {
        const payload = {
          session_id: 'sess-k13-quote',
          cwd: qTarget,
          hook_event_name: 'PreToolUse',
          tool_name: 'Bash',
          tool_input: { command },
        };
        return spawnSync(
          isWindows ? (process.env.ComSpec || 'cmd.exe') : '/bin/sh',
          isWindows ? ['/C', qManaged3[0]] : ['-c', qManaged3[0]],
          {
            cwd: qTarget,
            input: JSON.stringify(payload),
            encoding: 'utf8',
            timeout: 60000,
            env: qHookEnv,
            ...(isWindows ? { windowsVerbatimArguments: true } : {}),
          }
        );
      };
      const qAllowedExec = runQuoteHook("$p = Join-Path '.specs' '" + CHANGE_ID + "/quote-join.md'; Set-Content -Path $p -Value x");
      const qAllowedErr = String(qAllowedExec.stderr || '');
      if (qAllowedExec.status !== 0 || /Cannot find module/.test(qAllowedErr)) {
        throw new Error('单引号项目根 Codex 托管命令执行失败: ' + qManaged3[0] + ' —— ' + qAllowedErr.split('\n').slice(0, 3).join(' | '));
      }
      let qAllowedDecision;
      try {
        qAllowedDecision = JSON.parse(String(qAllowedExec.stdout || '').trim());
      } catch {
        throw new Error('单引号项目根 Codex 托管命令输出不是合法 JSON: ' + JSON.stringify(String(qAllowedExec.stdout || '')) + ' stderr=' + qAllowedErr);
      }
      if (qAllowedDecision.decision === 'block') {
        throw new Error('单引号项目根 Codex PowerShell 静态 Join-Path 白名单目标应放行: ' + JSON.stringify(qAllowedDecision));
      }
      const qBlockedExec = runQuoteHook('Set-Content -Path .specs/$p -Value x');
      const qBlockedErr = String(qBlockedExec.stderr || '');
      if (qBlockedExec.status !== 0 || /Cannot find module/.test(qBlockedErr)) {
        throw new Error('单引号项目根 Codex 托管命令(拦截态)执行失败: ' + qManaged3[0] + ' —— ' + qBlockedErr.split('\n').slice(0, 3).join(' | '));
      }
      let qBlockedDecision;
      try {
        qBlockedDecision = JSON.parse(String(qBlockedExec.stdout || '').trim());
      } catch {
        throw new Error('单引号项目根 Codex 托管命令(拦截态)输出不是合法 JSON: ' + JSON.stringify(String(qBlockedExec.stdout || '')) + ' stderr=' + qBlockedErr);
      }
      if (qBlockedDecision.decision !== 'block') {
        throw new Error('单引号项目根 Codex PowerShell 未解析目标 .specs/$p 应 fail-closed block: ' + JSON.stringify(qBlockedDecision));
      }
      for (const keyword of ['恢复:', '字面量']) {
        if (!String(qBlockedDecision.reason || '').includes(keyword)) {
          throw new Error('单引号项目根 Codex PowerShell 未解析目标拦截理由缺 ' + keyword + ': ' + JSON.stringify(qBlockedDecision));
        }
      }
      // claude-code 侧旧绝对路径命令（含单引号守卫路径、双引号包裹）同样被识别替换且幂等。
      const qCcTarget = path.join(dir, "k13'quote-cc");
      fs.mkdirSync(qCcTarget, { recursive: true });
      const runQuoteCcInstall = () => spawnSync(process.execPath, [installer, '--target', qCcTarget, '--platform', 'claude-code'], { cwd: repoRoot, encoding: 'utf8', timeout: 120000 });
      const qCcInstall1 = runQuoteCcInstall();
      if (qCcInstall1.status !== 0) throw new Error('claude-code 单引号路径安装失败: ' + (qCcInstall1.stderr || JSON.stringify(qCcInstall1.output)));
      const qCcSettingsPath = path.join(qCcTarget, '.claude', 'settings.local.json');
      const qCcSettings = JSON.parse(fs.readFileSync(qCcSettingsPath, 'utf8'));
      const qCcGuardPath = path.join(qCcTarget, '.claude', 'skills', 'flow-comet', 'scripts', 'comet-hook-guard.mjs');
      for (const g of qCcSettings.hooks.PreToolUse) {
        for (const h of (Array.isArray(g.hooks) ? g.hooks : [])) {
          if (isManagedHookCommand(h.command)) h.command = `node "${qCcGuardPath}" before_tool`;
        }
      }
      fs.writeFileSync(qCcSettingsPath, JSON.stringify(qCcSettings, null, 2) + '\n', 'utf8');
      const qCcInstall2 = runQuoteCcInstall();
      if (qCcInstall2.status !== 0) throw new Error('claude-code 单引号路径升级重装失败: ' + (qCcInstall2.stderr || JSON.stringify(qCcInstall2.output)));
      const qCcAfter = collectManagedHookCommands(JSON.parse(fs.readFileSync(qCcSettingsPath, 'utf8')));
      if (qCcAfter.length !== 1 || qCcAfter[0] === `node "${qCcGuardPath}" before_tool`) {
        throw new Error('claude-code 单引号旧绝对路径命令应被识别替换为 1 条新托管条目: ' + JSON.stringify(qCcAfter));
      }
      assertManagedHookEntry(qCcAfter[0], 'claude-code 单引号路径升级后托管命令');
      console.log('  hook 注入形态无关断言(basename+项目根引用特征)+ 新旧幂等升级 + 单引号路径幂等/替换/真实执行 ✓');
    },
  },

  // K14~K16: 桥接 loader 版本戳重装断言（安装器覆盖前版本比对明示的系统级锚定）——
  // 临时 DSH_HOME 预置不同版本戳 loader，真实安装器重装断言方向措辞（升级/降级/版本一致）、
  // 覆盖后磁盘为源新戳、同源重装收敛、purge 清除重建后路径回归。
  {
    name: 'K14 桥接 loader:版本戳重装断言(升级/降级方向与覆盖后新戳)',
    distributionSurface: true,
    run: (dir) => {
      const repoRoot = path.resolve(SCRIPTS_DIR, '..', '..', '..', '..');
      const pkgCtx = resolvePackageContext();
      // 分发面回传契约夹具先跑（环境无关）：在副本 early-return 之前由夹具驱动断言——
      // copy 文案/marker 与三类失败路径负例在权威源与安装副本两侧都真跑，不依赖「装到副本才验证」。
      assertDistributionOutcomeContract(dir);
      const marker = DISTRIBUTION_MARKERS[pkgCtx.kind];
      if (pkgCtx.kind === 'copy') {
        const outcome = copyDistributionOutcome(pkgCtx, K14_COPY_DETAIL);
        console.log(outcome.message);
        return outcome.marker;
      }
      const installer = path.join(repoRoot, 'scripts', 'prepare-env.mjs');
      const loader = path.join(repoRoot, 'scripts', 'dsh-bridge.mjs');
      if (!fs.existsSync(loader)) throw new Error('缺少 scripts/dsh-bridge.mjs');
      const srcVersion = readBridgeSourceVersion(loader);
      // 权威基准 = INSTALLED_VERSION：loader 标记行须与其同值——跨文件分叉时安装副本的
      // bridge-check 会报版本偏斜（本守卫让系统测试独立捕获分叉，不依赖另一套件）。夹具派生以该基准为准。
      const installedVersion = fs.readFileSync(path.join(SCRIPTS_DIR, '..', 'INSTALLED_VERSION'), 'utf8').trim();
      if (srcVersion !== installedVersion) {
        throw new Error(
          'loader 版本戳(' + srcVersion + ')与 INSTALLED_VERSION(' + installedVersion +
          ')不一致——发布同步遗漏（bridge-check 会在安装副本报版本偏斜）'
        );
      }
      // 旧戳/新戳从基准动态派生（固定值会随发布线演进失效——预发布语义下同主版本比较
      // 可能反转，如 1.5.0-rc.2 < 1.5.0）：
      //   旧戳 = 主版本低一位 → 恒定「升级」方向；
      //   新戳 = 同主版本、次版本 +5 → 数值序高于源而字典序低于源（保持「数值序比较」护栏：
      //         字典序会误判为升级，断言「降级」即语义正确；与实现侧冒烟同口径）
      const [srcMajor, srcMinor] = installedVersion.split('.').map((p) => parseInt(p, 10));
      const OLD_STAMP = (srcMajor - 1) + '.0.0';
      const NEWER_STAMP = srcMajor + '.' + (srcMinor + 5) + '.0';
      const dshHome = path.join(dir, 'k14-dsh-home');
      const target = path.join(dir, 'k14-target');
      fs.mkdirSync(target, { recursive: true });
      seedForeignFlowKit(target);
      const pluginPath = path.join(dshHome, 'plugins', 'dsh-flow-comet-bridge.mjs');
      const runInstall = () => {
        const res = spawnSync(process.execPath, [installer, '--target', target, '--platform', 'dsh'], {
          cwd: repoRoot, encoding: 'utf8', timeout: 120000, env: { ...process.env, DSH_HOME: dshHome },
        });
        // 统一包装为 { status, output }（与 runState 等助手同形态——assertOut 期望字符串 output）
        return { status: res.status ?? 1, output: String(res.stdout || '') + String(res.stderr || '') };
      };
      // ① 已装旧戳 loader → 重装输出「升级 A → B」逐字措辞 + 覆盖后磁盘为源新戳
      fs.mkdirSync(path.dirname(pluginPath), { recursive: true });
      fs.writeFileSync(pluginPath, stampBridgeLoader(loader, OLD_STAMP), 'utf8');
      const upgrade = runInstall();
      assertExit(upgrade, 0);
      assertOut(upgrade, '桥接 loader 升级 ' + OLD_STAMP + ' → ' + srcVersion);
      if (!fs.readFileSync(pluginPath, 'utf8').includes('// BRIDGE_VERSION: ' + srcVersion)) {
        throw new Error('升级重装后已装 loader 应被覆盖为源新戳');
      }
      // ② 已装新戳 loader（数值序高于源）→ 重装输出「降级 A → B」+ 覆盖后仍为源戳
      fs.writeFileSync(pluginPath, stampBridgeLoader(loader, NEWER_STAMP), 'utf8');
      const downgrade = runInstall();
      assertExit(downgrade, 0);
      assertOut(downgrade, '桥接 loader 降级 ' + NEWER_STAMP + ' → ' + srcVersion);
      if (!fs.readFileSync(pluginPath, 'utf8').includes('// BRIDGE_VERSION: ' + srcVersion)) {
        throw new Error('降级重装后已装 loader 应为源戳');
      }
      // ③ 已装 loader 形态非法（无版本戳标记）→ 告警 + 仍覆盖为源内容（不得误判为同版跳过）
      fs.writeFileSync(pluginPath, '// malformed loader without version stamp\n', 'utf8');
      const invalid = runInstall();
      assertExit(invalid, 0);
      assertOut(invalid, '版本戳提取失败');
      if (!fs.readFileSync(pluginPath, 'utf8').includes('// BRIDGE_VERSION: ' + srcVersion)) {
        throw new Error('非法/不可识别 loader 应被覆盖为权威源内容');
      }
      // ③b 同版本戳但正文不同（改正文未同步 bump 版本戳）→ 不得误判同版跳过，必须覆盖为权威源内容
      const sameStampStale = stampBridgeLoader(loader, srcVersion) + '\n// stale body: same version stamp, different content\n';
      fs.writeFileSync(pluginPath, sameStampStale, 'utf8');
      if (fs.readFileSync(pluginPath, 'utf8') === fs.readFileSync(loader, 'utf8')) {
        throw new Error('夹具错误：同戳异正文 loader 不应与权威源内容一致');
      }
      const sameStamp = runInstall();
      assertExit(sameStamp, 0);
      assertOut(sameStamp, '版本戳一致（' + srcVersion + '）但内容与权威源不同');
      assertOut(sameStamp, '桥接 loader 已复制到 $DSH_HOME/plugins/dsh-flow-comet-bridge.mjs');
      assertNotOut(sameStamp, '跳过写入');
      if (fs.readFileSync(pluginPath, 'utf8') !== fs.readFileSync(loader, 'utf8')) {
        throw new Error('同版本戳但正文不同的 loader 应被覆盖为权威源内容');
      }
      // ③④ 安装副本载体版本比较语义（dev 态同基础健康 / 基础失配仍 FAIL）——助手单点实现
      assertInstalledCopyBridgeVersionSemantics(target, dshHome, srcVersion);
      console.log('  版本戳重装断言:升级/降级方向措辞与覆盖后新戳 + 同戳异正文覆盖 ✓');
      console.log('  dev 态载体版本比较:同基础健康 + 基础失配仍 FAIL ✓');
      console.log('  source 形态:既有断言全跑 → ' + marker + '（copy 文案/marker 与失败路径负例已由分发面回传契约夹具断言）✓');
      return marker;
    },
  },

  {
    name: 'K15 桥接 loader:同源重装断言(首次安装后版本一致)',
    surface: '同源重装后的 loader 版本一致断言仅权威源侧可判',
    run: (dir) => {
      const repoRoot = path.resolve(SCRIPTS_DIR, '..', '..', '..', '..');
      const installer = path.join(repoRoot, 'scripts', 'prepare-env.mjs');
      const loader = path.join(repoRoot, 'scripts', 'dsh-bridge.mjs');
      if (!fs.existsSync(loader)) throw new Error('缺少 scripts/dsh-bridge.mjs');
      const srcVersion = readBridgeSourceVersion(loader);
      const dshHome = path.join(dir, 'k15-dsh-home');
      const target = path.join(dir, 'k15-target');
      fs.mkdirSync(target, { recursive: true });
      seedForeignFlowKit(target);
      const pluginPath = path.join(dshHome, 'plugins', 'dsh-flow-comet-bridge.mjs');
      const runInstall = () => {
        const res = spawnSync(process.execPath, [installer, '--target', target, '--platform', 'dsh'], {
          cwd: repoRoot, encoding: 'utf8', timeout: 120000, env: { ...process.env, DSH_HOME: dshHome },
        });
        return { status: res.status ?? 1, output: String(res.stdout || '') + String(res.stderr || '') };
      };
      // ① 无已装 loader → 首次安装措辞（比对的空态前提）
      const first = runInstall();
      assertExit(first, 0);
      assertOut(first, '桥接 loader 首次安装');
      if (!fs.existsSync(pluginPath)) throw new Error('首次安装后 loader 应就位');
      // ② 同源重装（已装 = 源版本）→ 「版本一致（A）」逐字措辞 + 磁盘保持源戳
      // 同版已装 loader 应零写入跳过（不复制、不 mtime 变更、不重写 cordis.patch.yml）
      const patchPath = path.join(dshHome, 'cordis.patch.yml');
      const installedBefore = fs.readFileSync(pluginPath, 'utf8');
      const fixedTime = new Date('2020-01-01T00:00:00.000Z');
      fs.utimesSync(pluginPath, fixedTime, fixedTime);
      fs.utimesSync(patchPath, fixedTime, fixedTime);
      const mtimeBefore = fs.statSync(pluginPath).mtimeMs;
      const patchMtimeBefore = fs.statSync(patchPath).mtimeMs;
      const re = runInstall();
      assertExit(re, 0);
      assertOut(re, '桥接 loader 版本一致（' + srcVersion + '）');
      assertOut(re, '跳过写入');
      if (!fs.readFileSync(pluginPath, 'utf8').includes('// BRIDGE_VERSION: ' + srcVersion)) {
        throw new Error('同源重装后 loader 应保持源戳');
      }
      if (fs.readFileSync(pluginPath, 'utf8') !== installedBefore) {
        throw new Error('同源重装不应改写已装 loader 内容');
      }
      if (fs.statSync(pluginPath).mtimeMs !== mtimeBefore) {
        throw new Error('同源重装不应写入已装 loader（mtime 被改写）');
      }
      if (fs.statSync(patchPath).mtimeMs !== patchMtimeBefore) {
        throw new Error('同源重装不应重写 cordis.patch.yml（mtime 被改写）');
      }
      // ③ 同源 loader 但 cordis.patch.yml 托管块缺失 → 不得整体跳过：loader 零写入，仅补注入托管块
      const userOnlyPatch = '# 用户既有块（保留）\n- id: user-skin\n  name: file:///user-skin\n';
      fs.writeFileSync(patchPath, userOnlyPatch, 'utf8');
      const loaderBytesBeforeRepair = fs.readFileSync(pluginPath);
      const loaderMtimeBeforeRepair = fs.statSync(pluginPath).mtimeMs;
      const repair = runInstall();
      assertExit(repair, 0);
      assertOut(repair, '桥接 loader 版本一致（' + srcVersion + '）');
      assertOut(repair, '托管块注入完成');
      assertNotOut(repair, '跳过写入');
      if (!fs.readFileSync(pluginPath).equals(loaderBytesBeforeRepair) ||
          fs.statSync(pluginPath).mtimeMs !== loaderMtimeBeforeRepair) {
        throw new Error('同源 loader 补注入托管块不应改写 loader（bytes/mtime 应不变）');
      }
      const repairedPatch = fs.readFileSync(patchPath, 'utf8');
      if (!repairedPatch.includes('# --- flow-comet managed ---') || !repairedPatch.includes('dsh-flow-comet-bridge')) {
        throw new Error('托管块缺失时应补注入 cordis.patch.yml 托管块: ' + repairedPatch);
      }
      const repairedLoaderUrl = pathToFileURL(pluginPath).href;
      if (!repairedPatch.includes(repairedLoaderUrl)) {
        throw new Error('补注入的托管块应引用 loader 路径: ' + repairedLoaderUrl);
      }
      if (!repairedPatch.includes('user-skin')) {
        throw new Error('补注入托管块应保留既有用户块: ' + repairedPatch);
      }
      // ③b 托管块在场但引用不是当前 loader → 仍判定需补注入（不得只看块标记在场就跳过）
      const staleRefPatch =
        '# 用户既有块（保留）\n- id: user-skin\n  name: file:///user-skin\n\n' +
        '# --- flow-comet managed ---\n- insert:\n    - id: dsh-flow-comet-bridge\n' +
        "      name: 'file:///stale/other-loader.mjs'\n# --- end flow-comet managed ---\n";
      fs.writeFileSync(patchPath, staleRefPatch, 'utf8');
      const loaderMtimeBeforeRefRepair = fs.statSync(pluginPath).mtimeMs;
      const refRepair = runInstall();
      assertExit(refRepair, 0);
      assertOut(refRepair, '托管块注入完成');
      assertNotOut(refRepair, '跳过写入');
      if (fs.statSync(pluginPath).mtimeMs !== loaderMtimeBeforeRefRepair) {
        throw new Error('托管块引用 loader 不匹配时补注入不应改写 loader（mtime 应不变）');
      }
      const refRepairedPatch = fs.readFileSync(patchPath, 'utf8');
      if (!refRepairedPatch.includes(repairedLoaderUrl)) {
        throw new Error('托管块引用不匹配时应重写为当前 loader 路径: ' + refRepairedPatch);
      }
      if (refRepairedPatch.includes('stale/other-loader.mjs')) {
        throw new Error('托管块旧引用应被替换: ' + refRepairedPatch);
      }
      if ((refRepairedPatch.match(/# --- flow-comet managed ---/g) || []).length !== 1) {
        throw new Error('托管块引用不匹配时重写后应仅 1 个托管块: ' + refRepairedPatch);
      }
      // ③ $DSH_HOME 不可写（受限会话模拟）：写入抛 EPERM 时降级为 WARN 且项目级安装照常完成
      const dshUnwritablePreload = path.join(dir, 'k15-dsh-unwritable-preload.cjs');
      fs.writeFileSync(dshUnwritablePreload, [
        "const fs = require('fs');",
        "const path = require('path');",
        "const home = process.env.FLOW_COMET_TEST_UNWRITABLE_DSH;",
        "if (home) {",
        "  const root = path.resolve(home).toLowerCase();",
        "  const inside = (p) => { if (typeof p !== 'string') return false; const n = path.resolve(p).toLowerCase(); return n === root || n.startsWith(root + path.sep); };",
        "  const eperm = (op, p) => { const e = new Error('EPERM: operation not permitted, ' + op + \" '\" + p + \"'\"); e.code = 'EPERM'; e.errno = -4048; return e; };",
        "  const mkdirSync = fs.mkdirSync;",
        "  fs.mkdirSync = function (p, ...rest) { if (inside(p)) throw eperm('mkdir', p); return mkdirSync.call(this, p, ...rest); };",
        "  const copyFileSync = fs.copyFileSync;",
        "  fs.copyFileSync = function (src, dest, ...rest) { if (inside(dest) || inside(src)) throw eperm('copyfile', String(dest)); return copyFileSync.call(this, src, dest, ...rest); };",
        "  const writeFileSync = fs.writeFileSync;",
        "  fs.writeFileSync = function (p, ...rest) { if (inside(p)) throw eperm('open', p); return writeFileSync.call(this, p, ...rest); };",
        "  const rmSync = fs.rmSync;",
        "  fs.rmSync = function (p, ...rest) { if (inside(p)) throw eperm('unlink', p); return rmSync.call(this, p, ...rest); };",
        "  require('module').syncBuiltinESMExports();",
        "}",
        "",
      ].join('\n'), 'utf8');
      const unwritableTarget = path.join(dir, 'k15-dsh-unwritable-target');
      fs.mkdirSync(unwritableTarget, { recursive: true });
      seedForeignFlowKit(unwritableTarget);
      const unwritableHome = path.join(dir, 'k15-dsh-unwritable-home');
      const unwritable = spawnSync(process.execPath, [installer, '--target', unwritableTarget, '--platform', 'dsh'], {
        cwd: repoRoot, encoding: 'utf8', timeout: 120000,
        env: {
          ...process.env,
          DSH_HOME: unwritableHome,
          FLOW_COMET_TEST_UNWRITABLE_DSH: unwritableHome,
          NODE_OPTIONS: '--require ' + JSON.stringify(dshUnwritablePreload.split('\\').join('/')),
        },
      });
      if (unwritable.status !== 0) {
        throw new Error('$DSH_HOME 不可写时安装器应降级仍 exit 0，实际 ' + unwritable.status + '\n' + (unwritable.stderr || unwritable.stdout));
      }
      const unwritableOut = String(unwritable.stdout || '') + String(unwritable.stderr || '');
      for (const token of ['警告', '$DSH_HOME', '--add-dir']) {
        if (!unwritableOut.includes(token)) throw new Error('$DSH_HOME 不可写降级输出应含 ' + token + '：\n' + unwritableOut);
      }
      assertTrue(unwritableOut.includes('跳过桥接 loader 复制'),
        '$DSH_HOME 不可写告警应点名 loader 复制步骤被跳过：\n' + unwritableOut);
      assertTrue(unwritableOut.includes('跳过 cordis.patch.yml 托管块注入'),
        '$DSH_HOME 不可写告警应点名 cordis.patch.yml 托管块注入步骤被跳过（避免以偏概全）：\n' + unwritableOut);
      assertTrue(!unwritableOut.includes('跳过桥接 loader 复制与 cordis.patch.yml 注入'),
        '$DSH_HOME 不可写告警不应沿用合并步骤的笼统措辞：\n' + unwritableOut);
      assertTrue(fs.existsSync(path.join(unwritableTarget, '.dsh', 'skills', 'flow-comet', 'SKILL.md')),
        '$DSH_HOME 不可写时项目级 .dsh/skills 仍应安装完成');
      assertTrue(fs.readFileSync(path.join(unwritableTarget, 'AGENTS.md'), 'utf8').includes('<!-- Managed by flow-comet prepare-env -->'),
        '$DSH_HOME 不可写时 AGENTS.md 托管区仍应安装完成');
      assertTrue(!fs.existsSync(path.join(unwritableHome, 'plugins', 'dsh-flow-comet-bridge.mjs')),
        '预载应阻止写入 $DSH_HOME/plugins loader');
      // ④ 部分写入失败：loader 复制成功而 cordis.patch.yml 写入被拒（EACCES）→ exit 0 + 告警准确指向 patch 步骤；
      //    权限恢复后重跑仍补注入（loader 已一致不阻断 patch 恢复）
      const patchErrorPreload = path.join(dir, 'k15-patch-write-error-preload.cjs');
      fs.writeFileSync(patchErrorPreload, [
        "const fs = require('fs');",
        "const path = require('path');",
        "const { syncBuiltinESMExports } = require('module');",
        "const code = process.env.FLOW_COMET_TEST_PATCH_WRITE_ERROR;",
        "const target = process.env.FLOW_COMET_TEST_PATCH_PATH;",
        "if (code && target) {",
        "  const resolvedTarget = path.resolve(target).toLowerCase();",
        "  const isTarget = (p) => typeof p === 'string' && path.resolve(p).toLowerCase() === resolvedTarget;",
        "  const makeErr = (op, p) => {",
        "    const detail = code === 'EIO' ? 'i/o error' : 'permission denied';",
        "    const errno = code === 'EIO' ? -5 : (code === 'EACCES' ? -13 : -4048);",
        "    const e = new Error(code + ': ' + detail + ', ' + op + \" '\" + p + \"'\");",
        "    e.code = code; e.errno = errno; return e;",
        "  };",
        "  const writeFileSync = fs.writeFileSync;",
        "  fs.writeFileSync = function (p, ...rest) { if (isTarget(p)) throw makeErr('open', p); return writeFileSync.call(this, p, ...rest); };",
        "  syncBuiltinESMExports();",
        "}",
        "",
      ].join('\n'), 'utf8');
      const partialHome = path.join(dir, 'k15-partial-home');
      const partialTarget = path.join(dir, 'k15-partial-target');
      fs.mkdirSync(partialTarget, { recursive: true });
      seedForeignFlowKit(partialTarget);
      const partialPatchPath = path.join(partialHome, 'cordis.patch.yml');
      const partialPluginPath = path.join(partialHome, 'plugins', 'dsh-flow-comet-bridge.mjs');
      const runPartial = (extraEnv) => spawnSync(process.execPath, [installer, '--target', partialTarget, '--platform', 'dsh'], {
        cwd: repoRoot, encoding: 'utf8', timeout: 120000,
        env: { ...process.env, DSH_HOME: partialHome, ...(extraEnv || {}) },
      });
      const partial = runPartial({
        FLOW_COMET_TEST_PATCH_WRITE_ERROR: 'EACCES',
        FLOW_COMET_TEST_PATCH_PATH: partialPatchPath,
        NODE_OPTIONS: '--require ' + JSON.stringify(patchErrorPreload.split('\\').join('/')),
      });
      if (partial.status !== 0) {
        throw new Error('patch 写入权限失败应降级 exit 0，实际 ' + partial.status + '\n' + (partial.stderr || partial.stdout));
      }
      const partialOut = String(partial.stdout || '') + String(partial.stderr || '');
      assertTrue(partialOut.includes('桥接 loader 已复制'),
        '部分失败时 loader 复制已完成应如实输出：\n' + partialOut);
      assertTrue(partialOut.includes('警告') && partialOut.includes('cordis.patch.yml') && partialOut.includes('跳过 cordis.patch.yml 托管块注入'),
        '部分失败告警应准确指向 cordis.patch.yml 托管块注入步骤：\n' + partialOut);
      assertTrue(!partialOut.includes('跳过桥接 loader 复制'),
        'loader 已复制成功，告警不得误称 loader 复制被跳过：\n' + partialOut);
      assertTrue(fs.existsSync(partialPluginPath) && fs.readFileSync(partialPluginPath, 'utf8') === fs.readFileSync(loader, 'utf8'),
        '部分失败时 loader 应已复制为权威源内容');
      assertTrue(!fs.existsSync(partialPatchPath), '预载应阻止 cordis.patch.yml 写入');
      assertTrue(fs.existsSync(path.join(partialTarget, '.dsh', 'skills', 'flow-comet', 'SKILL.md')),
        '部分失败时项目级 .dsh/skills 仍应安装完成');
      assertTrue(fs.readFileSync(path.join(partialTarget, 'AGENTS.md'), 'utf8').includes('<!-- Managed by flow-comet prepare-env -->'),
        '部分失败时 AGENTS.md 托管区仍应安装完成');
      const partialLoaderBytes = fs.readFileSync(partialPluginPath);
      const partialLoaderMtime = fs.statSync(partialPluginPath).mtimeMs;
      const recovered = runPartial();
      const recoveredOut = String(recovered.stdout || '') + String(recovered.stderr || '');
      if (recovered.status !== 0) throw new Error('权限恢复后重跑应成功 exit 0：\n' + recoveredOut);
      assertTrue(recoveredOut.includes('托管块注入完成'),
        '权限恢复后重跑应补注入 cordis.patch.yml 托管块：\n' + recoveredOut);
      assertTrue(fs.existsSync(partialPatchPath), '权限恢复后重跑应写出 cordis.patch.yml');
      const recoveredPatch = fs.readFileSync(partialPatchPath, 'utf8');
      if (!recoveredPatch.includes('# --- flow-comet managed ---') ||
          !recoveredPatch.includes(pathToFileURL(partialPluginPath).href)) {
        throw new Error('权限恢复后补注入的托管块应引用 loader: ' + recoveredPatch);
      }
      if (!fs.readFileSync(partialPluginPath).equals(partialLoaderBytes) ||
          fs.statSync(partialPluginPath).mtimeMs !== partialLoaderMtime) {
        throw new Error('权限恢复重跑时 loader 已一致不应重复写入（bytes/mtime 应不变）');
      }
      // ⑤ 非权限错误仍致命：patch 写入 EIO → exit 1 + 错误行；既有畸形 cordis.patch.yml → fail-safe 中止注入
      const eioHome = path.join(dir, 'k15-eio-home');
      const eioTarget = path.join(dir, 'k15-eio-target');
      fs.mkdirSync(eioTarget, { recursive: true });
      seedForeignFlowKit(eioTarget);
      const eioPatchPath = path.join(eioHome, 'cordis.patch.yml');
      const eio = spawnSync(process.execPath, [installer, '--target', eioTarget, '--platform', 'dsh'], {
        cwd: repoRoot, encoding: 'utf8', timeout: 120000,
        env: {
          ...process.env,
          DSH_HOME: eioHome,
          FLOW_COMET_TEST_PATCH_WRITE_ERROR: 'EIO',
          FLOW_COMET_TEST_PATCH_PATH: eioPatchPath,
          NODE_OPTIONS: '--require ' + JSON.stringify(patchErrorPreload.split('\\').join('/')),
        },
      });
      const eioOut = String(eio.stdout || '') + String(eio.stderr || '');
      if (eio.status === 0) throw new Error('非权限写入错误（EIO）应致命 exit 1，实际 exit 0：\n' + eioOut);
      assertTrue(eioOut.includes('[flow-comet] 错误') && eioOut.includes('EIO'),
        '非权限写入错误应输出错误行且含 EIO：\n' + eioOut);
      assertTrue(fs.existsSync(path.join(eioHome, 'plugins', 'dsh-flow-comet-bridge.mjs')),
        'EIO 前 loader 复制应已完成（部分写入状态）');
      assertTrue(!fs.existsSync(eioPatchPath), 'EIO 应阻止 cordis.patch.yml 写入');
      const badYamlHome = path.join(dir, 'k15-bad-yaml-home');
      const badYamlTarget = path.join(dir, 'k15-bad-yaml-target');
      fs.mkdirSync(badYamlTarget, { recursive: true });
      seedForeignFlowKit(badYamlTarget);
      fs.mkdirSync(badYamlHome, { recursive: true });
      const badYamlPatch = path.join(badYamlHome, 'cordis.patch.yml');
      const badYamlContent = 'not: a-top-level-list\n';
      fs.writeFileSync(badYamlPatch, badYamlContent, 'utf8');
      const badYaml = spawnSync(process.execPath, [installer, '--target', badYamlTarget, '--platform', 'dsh'], {
        cwd: repoRoot, encoding: 'utf8', timeout: 120000,
        env: { ...process.env, DSH_HOME: badYamlHome },
      });
      const badYamlOut = String(badYaml.stdout || '') + String(badYaml.stderr || '');
      if (badYaml.status === 0) throw new Error('畸形 cordis.patch.yml 应致命 exit 1，实际 exit 0：\n' + badYamlOut);
      assertTrue(badYamlOut.includes('[flow-comet] 错误') && badYamlOut.includes('cordis.patch.yml 已存在但内容无法解析为 YAML'),
        '畸形 cordis.patch.yml 应 fail-safe 中止注入并给出错误行：\n' + badYamlOut);
      if (fs.readFileSync(badYamlPatch, 'utf8') !== badYamlContent) {
        throw new Error('畸形 cordis.patch.yml 不应被覆盖改写');
      }
      // ⑥ flow-kit 的 git 调用在管道 stdio 强制 EPERM 下走共享捕获（文件型 stdio 回退），不冒原始 EPERM
      const gitPipePreload = writeGitEpermPreload(dir, 'k15-git-pipe-eperm-preload.cjs');
      const epermEnv = {
        ...process.env,
        FLOW_COMET_TEST_GIT_PIPE_EPERM: '1',
        NODE_OPTIONS: preloadNodeOptions(gitPipePreload),
      };
      const fkTarget = path.join(dir, 'k15-flowkit-eperm-existing-target');
      fs.mkdirSync(fkTarget, { recursive: true });
      const fkDir = path.join(fkTarget, 'flow-kit');
      fs.mkdirSync(fkDir, { recursive: true });
      const fkGit = (args) => execFileSync('git', args, { encoding: 'utf8', timeout: 60000 });
      fkGit(['-C', fkDir, 'init', '-q']);
      fs.writeFileSync(path.join(fkDir, 'fixture.txt'), 'fixture\n', 'utf8');
      fkGit(['-C', fkDir, 'add', 'fixture.txt']);
      fkGit(['-C', fkDir, '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.com', 'commit', '-q', '-m', 'fixture']);
      fkGit(['-C', fkDir, 'remote', 'add', 'origin', 'https://github.com/rihebty/flow-kit.git']);
      const fkHead = fkGit(['-C', fkDir, 'rev-parse', 'HEAD']).trim();
      const existingFk = spawnSync(process.execPath, [installer, '--target', fkTarget, '--platform', 'dsh'], {
        cwd: repoRoot, encoding: 'utf8', timeout: 120000,
        env: { ...epermEnv, DSH_HOME: path.join(dir, 'k15-flowkit-eperm-home') },
      });
      const existingFkOut = String(existingFk.stdout || '') + String(existingFk.stderr || '');
      if (existingFk.status !== 0) throw new Error('强制 EPERM 下已有 flow-kit 安装应 exit 0：\n' + existingFkOut);
      assertTrue(existingFkOut.includes('已有 flow-kit（HEAD=' + fkHead.slice(0, 7)),
        '强制 EPERM 下 flow-kit 已有克隆的 origin/HEAD 读取应经共享捕获成功：\n' + existingFkOut);
      assertNotOut({ status: 0, output: existingFkOut }, 'origin remote 读取失败');
      assertNotOut({ status: 0, output: existingFkOut }, 'spawnSync git EPERM');
      // 确定性 clone/checkout 成功与失败分支（不依赖本地 flow-kit/.git 或外网）：预载接缝模拟 git 返回
      const cloneSuccessTarget = path.join(dir, 'k15-flowkit-clone-success-target');
      fs.mkdirSync(cloneSuccessTarget, { recursive: true });
      const cloneSuccess = spawnSync(process.execPath, [installer, '--target', cloneSuccessTarget, '--platform', 'dsh'], {
        cwd: repoRoot, encoding: 'utf8', timeout: 120000,
        env: {
          ...epermEnv,
          FLOW_COMET_TEST_FAKE_FLOWKIT_CLONE: '1',
          DSH_HOME: path.join(dir, 'k15-flowkit-clone-success-home'),
        },
      });
      const cloneSuccessOut = String(cloneSuccess.stdout || '') + String(cloneSuccess.stderr || '');
      if (cloneSuccess.status !== 0) throw new Error('强制 EPERM 下 flow-kit clone 成功分支应 exit 0：\n' + cloneSuccessOut);
      assertOut({ status: 0, output: cloneSuccessOut }, '已获取 flow-kit（锁定 9b5dda7）');
      assertNotOut({ status: 0, output: cloneSuccessOut }, 'spawnSync git EPERM');
      assertNotOut({ status: 0, output: cloneSuccessOut }, 'flow-kit 自动获取失败');
      assertTrue(fs.existsSync(path.join(cloneSuccessTarget, 'flow-kit', 'templates')),
        '强制 EPERM 下 flow-kit clone/checkout 成功分支应经共享捕获落盘（文件型 stdio 回退）');
      const cloneFailTarget = path.join(dir, 'k15-flowkit-clone-fail-target');
      fs.mkdirSync(cloneFailTarget, { recursive: true });
      const cloneFail = spawnSync(process.execPath, [installer, '--target', cloneFailTarget, '--platform', 'dsh'], {
        cwd: repoRoot, encoding: 'utf8', timeout: 120000,
        env: {
          ...epermEnv,
          FLOW_COMET_TEST_FAKE_FLOWKIT_CLONE: 'fail',
          DSH_HOME: path.join(dir, 'k15-flowkit-clone-fail-home'),
        },
      });
      const cloneFailOut = String(cloneFail.stdout || '') + String(cloneFail.stderr || '');
      if (cloneFail.status !== 0) throw new Error('强制 EPERM 下 flow-kit clone 失败应降级 exit 0：\n' + cloneFailOut);
      assertOut({ status: 0, output: cloneFailOut }, '[flow-comet] 警告: flow-kit 自动获取失败');
      assertNotOut({ status: 0, output: cloneFailOut }, '已获取 flow-kit');
      assertNotOut({ status: 0, output: cloneFailOut }, 'spawnSync git EPERM');
      assertTrue(!fs.existsSync(path.join(cloneFailTarget, 'flow-kit')),
        'flow-kit clone 失败分支不应残留 flow-kit 目录');
      console.log('  同源重装断言:首次安装 → 版本一致零写入跳过 + 托管块补注入/部分失败恢复/非权限仍致命 + 共享捕获 ✓');
    },
  },

  {
    name: 'K16 桥接 loader:purge 后重建路径回归(loader 恢复与再装收敛)',
    surface: 'purge 后 loader 重建路径回归断言仅权威源侧可判',
    run: (dir) => {
      const repoRoot = path.resolve(SCRIPTS_DIR, '..', '..', '..', '..');
      const installer = path.join(repoRoot, 'scripts', 'prepare-env.mjs');
      const loader = path.join(repoRoot, 'scripts', 'dsh-bridge.mjs');
      if (!fs.existsSync(loader)) throw new Error('缺少 scripts/dsh-bridge.mjs');
      const srcVersion = readBridgeSourceVersion(loader);
      const dshHome = path.join(dir, 'k16-dsh-home');
      const target = path.join(dir, 'k16-target');
      fs.mkdirSync(target, { recursive: true });
      seedForeignFlowKit(target);
      const pluginPath = path.join(dshHome, 'plugins', 'dsh-flow-comet-bridge.mjs');
      const patchPath = path.join(dshHome, 'cordis.patch.yml');
      const runInstall = (extra) => {
        const res = spawnSync(process.execPath, [installer, '--target', target, '--platform', 'dsh', ...(extra || [])], {
          cwd: repoRoot, encoding: 'utf8', timeout: 120000, env: { ...process.env, DSH_HOME: dshHome },
        });
        return { status: res.status ?? 1, output: String(res.stdout || '') + String(res.stderr || '') };
      };
      // ① 首次安装：loader 与 cordis.patch.yml 托管块就位
      const first = runInstall();
      assertExit(first, 0);
      if (!fs.existsSync(pluginPath)) throw new Error('首次安装后 loader 应就位');
      if (!fs.existsSync(patchPath)) throw new Error('首次安装后 cordis.patch.yml 应就位');
      // ② purge --yes：dsh 平台生成物清除后删除并重建——loader/托管块恢复为源形态
      const purgeRes = runInstall(['--purge', '--yes']);
      assertExit(purgeRes, 0);
      if (!fs.existsSync(pluginPath)) throw new Error('purge 后 loader 应重建恢复');
      if (!fs.readFileSync(pluginPath, 'utf8').includes('// BRIDGE_VERSION: ' + srcVersion)) {
        throw new Error('purge 后 loader 应为源戳');
      }
      if (!fs.existsSync(patchPath)) throw new Error('purge 后 cordis.patch.yml 托管块应重建');
      // ③ 清除后再重装：成功且「版本一致」收敛（重建成果可复装、版本比对路径回归）
      const re = runInstall();
      assertExit(re, 0);
      assertOut(re, '桥接 loader 版本一致（' + srcVersion + '）');
      if (!fs.readFileSync(pluginPath, 'utf8').includes('// BRIDGE_VERSION: ' + srcVersion)) {
        throw new Error('purge 后再装后 loader 应为源戳');
      }
      console.log('  purge 后重建路径回归:loader/托管块恢复 + 再装版本一致收敛 ✓');
    },
  },
];

export const ENTRIES = RAW_ENTRIES.map(applyDistributionSurface);

// 套件运行器从本文件取用的三个符号：转出 lib 的单源实现（转出枢纽；定义处只有一处）。
export { assertDistributionOutcome, createOutcomeRecorder, distributionState } from '../lib/system-fixtures.mjs';
