// 场景组 a — 节点门禁 · 分支模式 · 归档与上下文警告 · 自定义协议
// 元素形态：`{ name, run }`；计数由 `lib/count-derivation.mjs` 从本目录聚合，不手抄数字。
// 组界按场景名前缀与文件内既有分段划，与入口 `SCENARIOS` 的拼接顺序一致。

import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import {
  assertEqual,
  assertExit,
  assertNotOut,
  assertOut,
  assertTrue,
  baseState,
  runGuard,
  runHandoff,
  runHook,
  runState,
  writeFile,
  writeState,
} from '../lib/test-helpers.mjs';
import {
  CHANGE_ID,
  REPO_ROOT,
  SCRIPTS_DIR,
  TASK_DONE,
  TASK_P1,
  TASK_P2,
  composeState,
  engineCodeText,
  engineScriptFiles,
  engineScriptTexts,
  handoffFor,
  intakeChangeText,
  intakeDesignText,
  intakeRequirementText,
  strictSummary,
  summaryContent,
  timeUtilsModule,
  writeCustomProtocol,
  writeNodeDeclarationMarkers,
} from '../lib/test-fixtures.mjs';
import {
  assertStateBytesUnchanged,
  fixBatchTaskText,
  readStateBytes,
  scenarioProtocolPath,
} from '../lib/test-assertions.mjs';
// 命令文本的唯一实现（平台化脚本根 + 整条路径加引号）：期望值只能从这里取，断言运行期
// 输出与 handoff 的 PREFLIGHT 同源同形——不是「看起来都像命令」。
import { scriptCommand } from '../lib/state-explain.mjs';
// 单一来源静态锁（COORDINATOR 常量的落点与取用面）：与套件其它单源锚共用同一判据实现。
import { singleSourceImportProblems } from '../lib/text-anchor-checks.mjs';

// 声明工件枚举面的静态锁数据（判据见场景 08）：outputSchemas → artifacts 的枚举只许在**唯一权威**
// 处（表内第一项）出现——出口的产物门禁与结构预检都只消费它，任一侧再自行遍历就是第二份实现，
// 两份副本可以逐字相同地并存、下一次演进才分叉。其余落点逐一登记并写明它为什么不是**同一条判据**；
// 登记面与实际枚举面双向对账（新增落点必须显式登记，被收编的落点必须从表里移除），第二份副本
// 因此既无法静默长出来，也不会在判据失去判别力时（连权威处都看不见）悄无声息。
const DECLARED_ARTIFACT_ENUMERATION_SITES = [
  { file: 'lib/guard-routing.mjs', why: '唯一权威 declaredRequiredArtifacts（枚举 + <change-id> 替换 + 在场判定）' },
  { file: 'route-node.mjs', why: '节点完成判定（状态机的完成标志集），另一条机制，不属于本判据的消费面' },
  { file: 'lib/guard-template-fidelity.mjs', why: '工件 → 模板键映射：决定校验哪份工件，不做在场判定' },
  { file: 'lib/state-explain.mjs', why: 'explain 的展示面：打印声明的产物路径，不做在场判定' },
];

export const ENTRIES = [
  // 1: open exit 通过（模板段名 CHANGE "## Why（为什么做）" + REQUIREMENT "## 用户故事（User Story）" + 验收段）——带模板验证 C2 派生
  {
    name: '01 open exit 通过（模板段名）',
    run: (dir) => {
      writeFile(dir, 'flow-kit/templates/CHANGE.md', '# CHANGE 模板\n\n## Why（为什么做）\n## 范围（Scope）\n');
      writeFile(dir, 'flow-kit/templates/REQUIREMENT.md', '# REQUIREMENT 模板\n\n## 用户故事（User Story）\n## 验收准则（AC）\n## 非目标（Non-Goals）\n');
      const st = baseState('open');
      st.evidence.open = { summary: 'intake complete' };
      writeState(dir, st);
      writeNodeDeclarationMarkers(dir, 'open');
      // 单轨：模板保真对一切 change 生效 → 夹具给出标题形态 + 首部字段 + 非空正文
      writeFile(dir, '.specs/' + CHANGE_ID + '/CHANGE.md',
        '# CHANGE: 夹具\n\n- **Change ID**: ' + CHANGE_ID + '\n\n## Why（为什么做）\n\n夹具。\n\n## 范围（Scope）\n\n夹具。\n');
      writeFile(dir, '.specs/' + CHANGE_ID + '/REQUIREMENT.md',
        '# REQUIREMENT: 夹具\n\n- **Change ID**: ' + CHANGE_ID + '\n\n## 用户故事（User Story）\n\n- US-1\n\n## 验收准则（AC）\n\n- Given a When b Then c\n\n## 非目标（Non-Goals）\n\n- 无\n');
      const res = runGuard(['exit', 'open'], dir);
      assertExit(res, 0);
      assertOut(res, 'ALL CHECKS PASSED');
    },
  },

  // 2: open exit 模板缺席——CHANGE.md 缺 Why 段：命名段判据跳过，但跳过必须可见（C9）
  // 模板整份缺席（夹具没有 flow-kit/templates/）时 pick 不再回落到命名段兜底正则 ⇒ 「缺必填段」
  // 判据不生效；但「不阻断」不等于「静默通过」——产出物结构门禁必须逐工件报到「未校验（模板缺失）」，
  // 跳过因此自证（L-079）。模板在场但该段名缺席时 fallback 仍生效，见 TA-21 的反向构造。
  {
    name: '02 open exit 模板缺席：CHANGE 缺 Why 段不阻断，但显式报到「未校验（模板缺失）」',
    run: (dir) => {
      const st = baseState('open');
      st.evidence.open = { summary: 'intake complete' };
      writeState(dir, st);
      writeNodeDeclarationMarkers(dir, 'open');
      // 标题形态与首部字段来自登记表（不依赖模板），夹具按合规形态给；缺的是模板段名（Why）
      writeFile(dir, '.specs/' + CHANGE_ID + '/CHANGE.md',
        '# CHANGE: 夹具\n\n- **Change ID**: ' + CHANGE_ID + '\n\n## 变更目标\n\n夹具。\n\n## 方案\n\n夹具。\n');
      writeFile(dir, '.specs/' + CHANGE_ID + '/REQUIREMENT.md',
        '# REQUIREMENT: 夹具\n\n- **Change ID**: ' + CHANGE_ID + '\n\n## 用户故事\n\n- US-1\n\n## 验收准则（AC）\n\n- Given a When b Then c\n');
      const res = runGuard(['exit', 'open'], dir);
      assertExit(res, 0);
      assertOut(res, '未校验（模板缺失）: CHANGE.md');
      assertNotOut(res, '缺必填段');
      assertNotOut(res, 'BLOCKED');
    },
  },

  // 3: open exit BLOCKED——REQUIREMENT.md 缺验收段（且无 Given 豁免）
  // 判据面是模板派生的段名表，故夹具带 REQUIREMENT 模板：模板缺席时该判据按 C9 跳过（见第 2 例），
  // 这里测的是「模板在场」的真实路径。
  {
    name: '03 open exit BLOCKED：REQUIREMENT 缺验收段',
    run: (dir) => {
      writeFile(dir, 'flow-kit/templates/REQUIREMENT.md',
        '# REQUIREMENT 模板\n\n## 用户故事（User Story）\n## 验收准则（Acceptance Criteria）\n');
      const st = baseState('open');
      st.evidence.open = { summary: 'intake complete' };
      writeState(dir, st);
      writeNodeDeclarationMarkers(dir, 'open');
      writeFile(dir, '.specs/' + CHANGE_ID + '/CHANGE.md', '# CHANGE\n\n## Why\n');
      writeFile(dir, '.specs/' + CHANGE_ID + '/REQUIREMENT.md', '# REQUIREMENT\n\n## 用户故事\n\n## 需求分析\n');
      const res = runGuard(['exit', 'open'], dir);
      assertExit(res, 1);
      assertOut(res, 'BLOCKED');
      assertOut(res, '缺少验收标准');
    },
  },

  // 4: design exit 通过（## 0. + ## 1. 决策清单）——带模板，段名 "## 1. 技术决策清单" 只有模板派生能匹配（fallback 不匹配）
  {
    name: '04 design exit 通过（模板派生 技术决策清单）',
    run: (dir) => {
      writeFile(dir, 'flow-kit/templates/DESIGN.md', '# DESIGN 模板\n\n## 0. 技术栈选型\n## 1. 技术决策清单\n## 2. 数据流\n');
      const st = baseState('design');
      st.evidence.design = { summary: 'design done' };
      writeState(dir, st);
      writeNodeDeclarationMarkers(dir, 'design');
      writeFile(dir, '.specs/' + CHANGE_ID + '/DESIGN.md',
        '# DESIGN: 夹具\n\n- **Change ID**: ' + CHANGE_ID + '\n\n## 0. 技术栈选型\n\nNode.js（ESM）\n\n## 1. 技术决策清单\n\n- D1 夹具决策\n\n## 2. 数据流\n\n夹具：无数据流。\n');
      const res = runGuard(['exit', 'design'], dir);
      assertExit(res, 0);
      assertOut(res, 'ALL CHECKS PASSED');
    },
  },

  // 5: design exit BLOCKED——缺 ## 决策清单 段
  // 同第 3 例：判据面是模板派生的段名表，夹具带 DESIGN 模板（模板缺席时该判据按 C9 跳过）。
  {
    name: '05 design exit BLOCKED：缺决策清单',
    run: (dir) => {
      writeFile(dir, 'flow-kit/templates/DESIGN.md', '# DESIGN 模板\n\n## 0. 技术栈选型\n## 1. 技术决策清单\n');
      const st = baseState('design');
      st.evidence.design = { summary: 'design done' };
      writeState(dir, st);
      writeFile(dir, '.specs/' + CHANGE_ID + '/DESIGN.md', '# DESIGN\n\n## 0. 技术栈\n');
      const res = runGuard(['exit', 'design'], dir);
      assertExit(res, 1);
      assertOut(res, '决策清单');
    },
  },

  // 6: plan exit 通过（task 块 + verify 字段）
  // 结构预检在 plan 节点的覆盖：七字段分支只在 plan 生效，缺字段时预检即拦且只读，字段齐时通过。
  // 七字段门禁的阻断分支只对新 change 生效（旧 change 渐进 WARN），故预检这一段用新 change 夹具。
  {
    name: '06 plan exit 通过（task 块 + verify）',
    run: (dir) => {
      const st = baseState('plan');
      st.evidence.plan = { summary: 'plan done' };
      writeState(dir, st);
      const newChangeState = { ...baseState('plan'), enteredNodes: ['plan'] };
      newChangeState.evidence.plan = { summary: 'plan done' };
      writeState(dir, newChangeState);
      writeNodeDeclarationMarkers(dir, 'plan');
      // ① 缺 write_files → 预检 BLOCKED，且 state 字节零改写
      const missingFieldTask =
        '<task id="T01" status="pending"><name>任务一</name><read_files>src/*</read_files>'
        + '<action>实现 T01</action><verify>node --check src/t1.mjs</verify><done>AC-1</done>'
        + '<depends_on></depends_on></task>\n';
      writeFile(dir, '.specs/' + CHANGE_ID + '/TASK.md', '# TASK\n\n' + missingFieldTask);
      const missingBytes = readStateBytes(dir);
      const missingPre = runGuard(['exit', 'plan', '--preflight'], dir);
      assertExit(missingPre, 1);
      assertOut(missingPre, 'BLOCKED');
      assertOut(missingPre, '缺 7 字段');
      assertOut(missingPre, '缺 write_files');
      assertStateBytesUnchanged(dir, missingBytes, '预检的七字段门禁同样只读：不得写 state');
      // ② 七字段齐 → 预检通过（只读面不越权放行推进，完整 exit 仍由原夹具证明）
      const completeTask =
        '<task id="T01" status="pending"><name>任务一</name><read_files>src/*</read_files>'
        + '<write_files>src/t1.mjs</write_files><action>实现 T01</action>'
        + '<verify>node --check src/t1.mjs</verify><done>AC-1</done><depends_on></depends_on></task>\n';
      writeFile(dir, '.specs/' + CHANGE_ID + '/TASK.md', '# TASK\n\n' + completeTask);
      const completePre = runGuard(['exit', 'plan', '--preflight'], dir);
      assertExit(completePre, 0);
      assertOut(completePre, 'ALL CHECKS PASSED');
      writeState(dir, st);
      writeFile(dir, '.specs/' + CHANGE_ID + '/TASK.md', '# TASK\n\n' + TASK_DONE);
      const res = runGuard(['exit', 'plan'], dir);
      assertExit(res, 0);
      assertOut(res, 'ALL CHECKS PASSED');
    },
  },

  // 7: plan exit BLOCKED——无 <task> 块
  {
    name: '07 plan exit BLOCKED：无 task 块',
    run: (dir) => {
      const st = baseState('plan');
      st.evidence.plan = { summary: 'plan done' };
      writeState(dir, st);
      writeFile(dir, '.specs/' + CHANGE_ID + '/TASK.md', '# TASK\n\n（无任务块）\n');
      const res = runGuard(['exit', 'plan'], dir);
      assertExit(res, 1);
      assertOut(res, 'BLOCKED');
      assertOut(res, '无 <task> 块');
    },
  },

  // 8: execute exit 通过（enter 记录 taskHash + SUMMARY 六段 + 6 维实质 + 自检方法 + handoff 齐 + TASK 全 done）
  {
    name: '08 execute exit 通过（enter 后未改 TASK，签名匹配）+ 未 exit 时 status/next 共用节点视图（含 coordinatorMode 同源与协调者行）',
    run: (dir) => {
      const st = baseState('execute');
      st.evidence.execute = { summary: 'executed' };
      writeState(dir, st);
      writeNodeDeclarationMarkers(dir, 'execute');
      writeFile(dir, '.specs/' + CHANGE_ID + '/TASK.md', '# TASK\n\n' + TASK_DONE);
      // enter 时脚本自动记录 taskHash（写回 state）
      const entryView = runGuard(['entry', 'execute'], dir);
      assertExit(entryView, 0);
      // 跨输出面锚：entry 与 next 打印的是**同一句**协调者纪律（单一来源）。入口侧先独立断言
      // 口径 token 与旧句零残留；与 next 的逐字相等在下方 nextView 之后比对。
      const entryCoordinatorLine = entryView.output.split('\n').find((line) => line.startsWith('COORDINATOR: '));
      if (!entryCoordinatorLine) {
        throw new Error('entry execute 缺 COORDINATOR 行\n实际输出:\n' + entryView.output);
      }
      for (const token of ['按平台的身份通道委托子代理', '同一身份判据', '不要求隔离区', '「写权限」的一种实现', '共享工作区同样受支持']) {
        if (!entryCoordinatorLine.includes(token)) {
          throw new Error('entry execute 的 COORDINATOR 行缺现行口径 ' + token + '：' + entryCoordinatorLine);
        }
      }
      assertNotOut(entryView, '只能通过 Agent 工具 worktree isolation 委托子代理');
      // exit 前补 SUMMARY + handoff（不碰 TASK.md）
      writeFile(dir, '.specs/' + CHANGE_ID + '/T01-SUMMARY.md', strictSummary('T01'));
      const st2 = JSON.parse(fs.readFileSync(path.join(dir, '.flow-comet', 'flow-comet-state.json'), 'utf8'));
      st2.evidence['subagent-execute'] = { handoffResult: handoffFor(['T01']) };
      writeState(dir, st2);
      // AC-2 正向锚：裸 exit（不带 --apply）是节点收尾的全链预演——跑完整门禁但不落盘，并显式
      // 提示 --apply 才推进。反向对照在场景 14（--preflight 通过路径不得打印 --apply 引导）：
      // 两个只读面各守一侧，preflight 只跑结构子集、裸 exit 必须真跑到「可落盘」这一步。
      const bareExitBytes = readStateBytes(dir);
      const res = runGuard(['exit', 'execute'], dir);
      assertExit(res, 0);
      assertOut(res, 'ALL CHECKS PASSED');
      assertOut(res, 'APPLY: rerun with --apply');
      assertStateBytesUnchanged(dir, bareExitBytes, '裸 exit（不带 --apply）是全链预演：门禁全过后也不得改写 state');
      // 变体:自检方法段名带括号后缀(执行者按模板标题原样书写,如 "## 自检方法（声明 brooks-review 或 builtin-quickcheck）")
      // → 段名识别放宽后通过,无"旧格式"兼容 WARN
      writeFile(dir, '.specs/' + CHANGE_ID + '/T01-SUMMARY.md', summaryContent({
        method: '## 自检方法（声明 brooks-review 或 builtin-quickcheck）\n\nbrooks-review',
      }));
      const resVariant = runGuard(['exit', 'execute'], dir);
      assertExit(resVariant, 0);
      assertOut(resVariant, 'ALL CHECKS PASSED');
      assertNotOut(resVariant, 'BROOKS-LINT WARN');
      // 变体负例:段名匹配(含括号后缀,但括号说明不含方法词)且段内无自检方法声明
      // → 缺自检方法 BLOCKED(六维自查也须不含方法词——全文兼容检测会命中)
      writeFile(dir, '.specs/' + CHANGE_ID + '/T01-SUMMARY.md', summaryContent({
        method: '## 自检方法（声明自检方法）\n\n（未声明任何方法）',
        sixDim: '## 6 维自查\n\n- 功能: 通过\n- 性能: 无影响\n- 安全: 无影响\n- 兼容: 通过\n- 可观测: 通过\n- 可维护: 通过',
      }));
      const resVariantNeg = runGuard(['exit', 'execute'], dir);
      assertExit(resVariantNeg, 1);
      // 单轨下方法门对一切 change 生效：「段内无方法声明」由 6 维自查段的同一判据先报出
      // （措辞与旧口径不同，判据相同——都是「没有声明自检方法」）
      assertOut(resVariantNeg, '6 维自查未声明使用 /brooks-review');

      // ---------- 节点视图收敛（in-place 扩展） ----------
      // 构造「execute 已 entry 未 exit、产物推导已指向其后继 review」的态：此前 status 只报
      // 推导节点 review、next 的进行中保护报 execute——同一事实两处说法。收敛后 status 增
      // routeNode（= next 的 NODE）与 ROUTE: 三视图对账行；next 增 WHY: 停留原因与 execute
      // 家族的 PREFLIGHT: 预检提示；既有 currentNode（产物推导）/ stateCurrentNode（state
      // 原值）语义逐字不变，且两条命令都不写 state。
      // 说明：不新增场景条目是本仓「场景数 = 受检面计数」约束下的 in-place 扩展形态（同场景 15）。
      writeFile(dir, '.specs/' + CHANGE_ID + '/CHANGE.md', '# CHANGE\n');
      writeFile(dir, '.specs/' + CHANGE_ID + '/REQUIREMENT.md', '# REQUIREMENT\n');
      writeFile(dir, '.specs/' + CHANGE_ID + '/DESIGN.md', '# DESIGN\n');
      const viewState = JSON.parse(readStateBytes(dir));
      viewState.completedNodes = ['open', 'design', 'plan'];
      viewState.enteredNodes = ['open', 'design', 'plan', 'execute'];
      viewState.evidence = {
        ...viewState.evidence,
        open: { summary: 'open complete' },
        design: { summary: 'design complete' },
        plan: { summary: 'plan complete' },
      };
      writeState(dir, viewState);
      const viewBytes = readStateBytes(dir);
      const statusView = runState(['status'], dir);
      assertExit(statusView, 0);
      const statusRouteNode = (statusView.output.match(/"routeNode":\s*"([^"]+)"/) ?? [])[1];
      if (statusRouteNode !== 'execute') {
        throw new Error('status.routeNode 应为进行中节点 execute（= next 的 NODE），实际: '
          + JSON.stringify(statusRouteNode) + '\n实际输出:\n' + statusView.output);
      }
      assertOut(statusView, '"currentNode": "review"'); // 产物推导语义不变（SUMMARY 已齐 → review）
      assertOut(statusView, '"stateCurrentNode": "execute"'); // state 原值语义不变
      // coordinatorMode 与 routeNode 同源（One predicate）——进行中态下 routeNode=execute 而
      // 产物推导是 review；旧口径（按 detectedNode 计算）会在同一响应里给出 false，即两个「当前
      // 节点」口径并存。断言取其在 route 视图上的取值，锁住二者不再分叉。
      assertOut(statusView, '"coordinatorMode": true');
      const routeLine = statusView.output.split('\n').find((line) => line.startsWith('ROUTE: '));
      if (!routeLine) throw new Error('status 缺少 ROUTE: 诊断行\n实际输出:\n' + statusView.output);
      for (const token of ['derived=review', 'state=execute', 'route=execute', '先 exit execute']) {
        if (!routeLine.includes(token)) throw new Error('ROUTE: 行缺少 ' + token + '：' + routeLine);
      }
      assertStateBytesUnchanged(dir, viewBytes, 'status 是只读视图（ROUTE 诊断不得写 state）');
      const nextView = runState(['next'], dir);
      assertExit(nextView, 0);
      const nextNode = (nextView.output.match(/^NODE: (.+)$/m) ?? [])[1];
      if (nextNode !== statusRouteNode) {
        throw new Error('status.routeNode 与 next 的 NODE 不一致（同一事实两处说法）：'
          + JSON.stringify(statusRouteNode) + ' vs ' + JSON.stringify(nextNode));
      }
      const whyLine = nextView.output.split('\n').find((line) => line.startsWith('WHY: '));
      if (!whyLine) throw new Error('next 缺少 WHY: 停留原因行\n实际输出:\n' + nextView.output);
      if (!whyLine.includes('已 entry 未 exit')) {
        throw new Error('WHY: 行应说明进行中原因（已 entry 未 exit）：' + whyLine);
      }
      assertOut(nextView, 'PREFLIGHT: ');
      // 平台化形态：脚本路径整条加引号，命令在引号之后接 exit <节点> --preflight（裸脚本名的旧
      // 形态由下文的解析断言与反向锚共同排除）。预检节点取路由视图（= NODE 行），且必须与
      // 「完整 exit（不带 --apply）才是全链预演」的说明句同行——同一个 PREFLIGHT 不再指两条命令。
      assertOut(nextView, 'workflow-guard.mjs" exit execute --preflight');
      assertOut(nextView, '做结构预检（只跑结构性门禁，不写 state、不推进状态）');
      assertOut(nextView, '完整 exit（不带 --apply）是节点收尾的全链预演');
      assertNotOut(nextView, '（不带 --apply）预检——跑完整出口门禁');
      assertStateBytesUnchanged(dir, viewBytes, 'next 进行中保护不得写 state（routeNode 与 NODE 同源）');

      // next 的 PREFLIGHT 行必须与 handoff result 的平台化形态同源——命令从输出解析后，
      // 逐字等于脚本命令单一实现的产物（同一 scriptsDir / runRoot），而不是裸脚本名。
      const preflightCommand = (nextView.output.match(/PREFLIGHT: 可运行 (node .+?) 做结构预检/) ?? [])[1];
      if (!preflightCommand) {
        throw new Error('next 的 PREFLIGHT 行缺可解析的平台化命令（应为 node "<脚本路径>" exit <节点> --preflight）：\n'
          + nextView.output);
      }
      const expectedPreflightCommand = scriptCommand({
        scriptsDir: SCRIPTS_DIR, runRoot: dir, script: 'workflow-guard.mjs', args: ['exit', 'execute', '--preflight'],
      });
      if (preflightCommand !== expectedPreflightCommand) {
        throw new Error('next 的 PREFLIGHT 命令未走平台化单一实现：'
          + JSON.stringify(preflightCommand) + '（期望 ' + JSON.stringify(expectedPreflightCommand) + '）');
      }
      // 反向锚：裸脚本名形态（旧输出）不得残留——它正是「照抄到非 .claude 安装会落空」的形态。
      assertNotOut(nextView, 'PREFLIGHT: 可运行 workflow-guard.mjs');
      // 两个输出面同形：同一节点下 handoff result 打印的同一条命令必须逐字相同（不是各写一份）。
      // handoff 侧的路由视图要解析协议（与 next 同一判定），而 runHandoff 默认不注入协议副本——
      // 显式传入场景协议路径（与 runState 的默认注入同源）。
      assertExit(runHandoff(['request', 'T01', 'delegate T01'], dir, { FLOW_COMET_PROTOCOL: scenarioProtocolPath(dir) }), 0);
      const handoffPre = runHandoff(['result', 'T01', '{"greenEvidence":{"command":"node --check src/t1.mjs"},"redEvidence":{"command":"node --check src/t1.mjs"}}'], dir, {
        FLOW_COMET_PROTOCOL: scenarioProtocolPath(dir),
      });
      assertExit(handoffPre, 0);
      const handoffPreflightCommand = (handoffPre.output.match(/PREFLIGHT: SUMMARY 结构尚未校验——可运行 (node .+?) 做结构预检/) ?? [])[1];
      if (!handoffPreflightCommand) {
        throw new Error('handoff result 的 PREFLIGHT 行缺可解析的平台化命令：\n' + handoffPre.output);
      }
      if (handoffPreflightCommand !== preflightCommand) {
        throw new Error('两处 PREFLIGHT 命令形态不一致（next vs handoff result）：'
          + JSON.stringify(preflightCommand) + ' vs ' + JSON.stringify(handoffPreflightCommand));
      }

      // COORDINATOR 行按现行架构口径——三平台按身份通道委托、worktree 只是「写权限」的
      // 一种实现、不要求隔离区。旧句（只能 worktree isolation）写回即红。
      assertOut(nextView, 'COORDINATOR: ');
      assertOut(nextView, '按平台的身份通道委托子代理');
      assertOut(nextView, '同一身份判据');
      assertOut(nextView, '不要求隔离区');
      assertOut(nextView, '「写权限」的一种实现');
      assertOut(nextView, '共享工作区同样受支持');
      assertNotOut(nextView, '只能通过 Agent 工具 worktree isolation 委托子代理');
      // 跨输出面：entry 与 next 的 COORDINATOR 行必须逐字相同（同一常量/同一措辞）——写回任一处
      // 的旧句都会同时破坏 token 断言与这条逐字相等锚。
      const nextCoordinatorLine = nextView.output.split('\n').find((line) => line.startsWith('COORDINATOR: '));
      if (!nextCoordinatorLine) {
        throw new Error('next 缺 COORDINATOR 行\n实际输出:\n' + nextView.output);
      }
      if (entryCoordinatorLine !== nextCoordinatorLine) {
        throw new Error('entry 与 next 的 COORDINATOR 行不一致（同一纪律两个输出面必须逐字相同）：'
          + '\nentry: ' + entryCoordinatorLine + '\nnext : ' + nextCoordinatorLine);
      }
      // 常量落点与取用面（单一来源的静态锁）：协调者禁令是**一个知识**，实现只许一处、取用面只许
      // 具名 import。两处各写一份在措辞演进时必然分叉，而
      // 上面的运行期相等锚只在两处恰好同值时成立——**落点错了它看不见**（两份副本可以逐字相同）。
      // 故另锚这一层：① 定义面唯一且落在中立模块（状态命令族与门禁族都只是取用方）；② 消费方不得
      // 自带第二份定义、不得绕过单源取用。反向边（状态命令族 → 门禁族）随迁位消失——套件里直接
      // 断言它没有回来：状态命令族的**代码层**不得再出现门禁模块的名字。
      const engineTexts = engineScriptTexts();
      const singleSourceProblems = singleSourceImportProblems({
        symbol: 'COORDINATOR_NOTICE',
        sourceRel: 'lib/state-explain.mjs',
        texts: engineTexts,
      });
      if (singleSourceProblems.length > 0) {
        throw new Error('协调者禁令的单一来源被破坏（' + singleSourceProblems.join('; ') + '）');
      }
      const flowCode = engineCodeText(engineTexts.get('lib/state-commands-flow.mjs') ?? '');
      if (flowCode.includes('guard-gates')) {
        throw new Error('状态命令族不得依赖门禁族（反向边）：lib/state-commands-flow.mjs 的代码层仍引用 guard-gates');
      }
      // 声明工件的**枚举**单一来源锁（与上一条同族：守的事都落在「落点」这一层，不靠运行期相等）：
      // 枚举只许在 lib/guard-routing.mjs 的 declaredRequiredArtifacts 一处，出口产物门禁与结构预检
      // 都只消费它。运行期断言守不住这件事——两份枚举可以逐字相同地并存，下次演进才分叉；故按
      // 代码层形态对账（注释里提到 outputSchemas / artifacts 是说明，不是实现）。判据形态 = 同一
      // 模块的代码层既遍历 outputSchemas、又迭代 .artifacts（两侧各自遍历正是被收掉的第二份实现）。
      const declaredArtifactEnumerationSites = [...engineTexts.entries()]
        .filter(([, text]) => {
          const code = engineCodeText(text);
          return /\boutputSchemas\b/u.test(code) && /\bof\s+[\w$.?]+\.artifacts\b/u.test(code);
        })
        .map(([rel]) => rel)
        .sort();
      const registeredEnumerationSites = DECLARED_ARTIFACT_ENUMERATION_SITES.map((site) => site.file).sort();
      const unregisteredEnumerationSites = declaredArtifactEnumerationSites
        .filter((rel) => !registeredEnumerationSites.includes(rel));
      const vanishedEnumerationSites = registeredEnumerationSites
        .filter((rel) => !declaredArtifactEnumerationSites.includes(rel));
      if (unregisteredEnumerationSites.length > 0 || vanishedEnumerationSites.length > 0) {
        throw new Error('声明工件的枚举面不再是单一来源（枚举只许在 lib/guard-routing.mjs 的 '
          + 'declaredRequiredArtifacts 一处，出口与预检都只消费它）：'
          + (unregisteredEnumerationSites.length > 0
            ? '\n未登记的枚举落点: ' + unregisteredEnumerationSites.join('、')
              + '——若它确实是另一条机制（不是「声明工件的存在性」判据），在套件的 '
              + 'DECLARED_ARTIFACT_ENUMERATION_SITES 里登记并写明理由；否则改从单一来源取用'
            : '')
          + (vanishedEnumerationSites.length > 0
            ? '\n登记了却已不再枚举: ' + vanishedEnumerationSites.join('、')
              + '——登记面与实际枚举面对不上：该文件的枚举已消失或改了形态，'
              + '要么同步登记面，要么这条锁已失去判别力'
            : ''));
      }

      // ---------- record 的节点视图同源（in-place 扩展） ----------
      // 缺陷形态：runRecord 写证据后用 determineNode（产物推导）打印 NEXT/NODE，未走共享视图——
      // 就在上面这个「currentNode=execute 已 entry 未 exit、产物推导已指向 review」的态里，
      // record execute 报 review，而 next 报 execute、status.routeNode 报 execute：每完成一个节点
      // 都会看到与两条命令相反的「下一节点」，正是本 change 要消灭的同一事实两处说法（L-067）。
      // record 是**第三个**节点视图输出面，故判据取「三面同一节点」而不是各自断言节点名。
      writeFile(dir, '.specs/' + CHANGE_ID + '/.skill-loads/execute-flow-comet-execute.json',
        JSON.stringify({
          node: 'execute',
          skill: 'flow-comet-execute',
          protocol: '3-execute.md',
          templates: ['SUMMARY'],
          at: '2026-08-01T00:00:00.000Z',
        }, null, 2) + '\n');
      const recordView = runState(['record', 'execute', '{"summary":"execute recorded while in progress"}'], dir);
      assertExit(recordView, 0);
      const recordNode = (recordView.output.match(/^NODE: (.+)$/m) ?? [])[1];
      if (recordNode !== 'execute') {
        throw new Error('record 处于进行中态：NODE 应为路由视图 execute（不是产物推导的 review），实际: '
          + JSON.stringify(recordNode) + '\nrecord 输出:\n' + recordView.output);
      }
      // 正常态不受影响：非边界态的 record 照常给出节点与 NEXT: auto，边界态那句不得漏到这里。
      assertOut(recordView, 'NEXT: auto');
      assertNotOut(recordView, 'NEXT: blocked');
      if (recordNode !== nextNode || recordNode !== statusRouteNode) {
        throw new Error('record 的 NODE 与 next / status.routeNode 不同源（同一事实三处说法）：'
          + JSON.stringify({ record: recordNode, next: nextNode, statusRouteNode })
          + '\nrecord 输出:\n' + recordView.output + '\nnext 输出:\n' + nextView.output);
      }
      // record 也会经 printNext 打出 COORDINATOR 行（execute 家族）——它是同一常量的第三个输出面，
      // 一并锁进「逐字相等」：任一处另写一份措辞都会在这里红。
      const recordCoordinatorLine = recordView.output.split('\n').find((line) => line.startsWith('COORDINATOR: '));
      if (recordCoordinatorLine !== nextCoordinatorLine) {
        throw new Error('record 的 COORDINATOR 行与 entry / next 不一致（同一常量、同一 printNext 实现）：'
          + '\nnext  : ' + nextCoordinatorLine + '\nrecord: ' + recordCoordinatorLine);
      }

      // ---------- record 载荷必须是对象（in-place 扩展） ----------
      // 形状校验只判「对象各字段的类型」（state-schema 的 evidencePayloadProblems 对非对象载荷
      // 直接放行），于是载荷本身不是对象时旧实现两条路都错：null 一路走到读 `parsed.completedChecks`
      // 时抛 TypeError——报文是堆栈，既不说哪一步错了、也不说载荷该长什么样；数组/字符串/数字则被
      // 静默改写成 { summary: String(...) }，替调用方编了一份它没说过的载荷。两类都在入口拦下：
      // 非零退出、报文点名当前类型、state 字节零改写。判定放在 runRecord 入口而不是共享形状表——
      // 它判的是「载荷本身是不是对象」，与「对象各字段的类型」是两件事，各自守自己边界内的事实。
      const payloadBytes = readStateBytes(dir);
      for (const [label, payload, typeName] of [
        ['null', 'null', 'null'],
        ['数组', '[1,2]', 'array'],
        ['字符串', '"just a summary string"', 'string'],
        ['数字', '42', 'number'],
      ]) {
        const badPayload = runState(['record', 'execute', payload], dir);
        assertExit(badPayload, 1);
        assertOut(badPayload, 'record 载荷必须是对象（当前是 ' + typeName + '）');
        if (badPayload.output.includes('TypeError')) {
          throw new Error(label + ' 载荷应被可读报文拒绝，不得抛 TypeError：\n' + badPayload.output);
        }
        assertStateBytesUnchanged(dir, payloadBytes, label + ' 载荷在写入前被拒绝（state 字节零改写）');
      }

      // ---------- Fix 归位态的节点视图（in-place 扩展） ----------
      // 缺陷复现：currentNode=review、REVIEW.md 在场、TASK 有 pending 修复任务时，next 的
      // FIX-BATCH 分支先于共享视图返回并打印 NODE: execute，status 只走共享视图——它按「进行中
      // 保护」报 routeNode=review，ROUTE: 行还叫人「先 exit review」，真去 exit 会被
      // 「存在未归位/未跑出口的 Fix 批次」拦下。修复后 status 只读消费同一归位决策
      // （resolveFixRollbackDecision 是纯读：不写盘、不计轮次），routeNode 与指引都指向归位目标。
      const fixTaskPath = '.specs/' + CHANGE_ID + '/TASK.md';
      const fixState = {
        activeChange: CHANGE_ID,
        currentNode: 'review',
        completedNodes: ['open', 'design', 'plan', 'execute', 'subagent-execute'],
        enteredNodes: ['open', 'design', 'plan', 'execute', 'subagent-execute', 'review'],
        evidence: {
          open: { summary: 'open complete' },
          design: { summary: 'design complete' },
          plan: { summary: 'plan complete' },
          execute: { summary: 'first pass executed' },
          review: { summary: 'review in progress' },
        },
        verifyFailures: 0,
        executionMode: 'subagent',
        directOverride: false,
      };
      writeFile(dir, fixTaskPath, fixBatchTaskText('pending'));
      writeFile(dir, '.specs/' + CHANGE_ID + '/REVIEW.md', '# REVIEW\n\n## 结论\n\n修复任务已追加，待归位 execute 跑完其出口。\n');
      writeState(dir, fixState);
      const fixBytes = readStateBytes(dir);
      const fixStatus = runState(['status'], dir);
      assertExit(fixStatus, 0);
      assertStateBytesUnchanged(dir, fixBytes, 'Fix 归位态下 status 是只读视图（归位决策只读消费，不写盘）');
      const fixRouteNode = (fixStatus.output.match(/"routeNode":\s*"([^"]+)"/) ?? [])[1];
      const fixRouteLine = fixStatus.output.split('\n').find((line) => line.startsWith('ROUTE: '));
      if (!fixRouteLine) throw new Error('status 缺少 ROUTE: 诊断行\n实际输出:\n' + fixStatus.output);
      const fixNext = runState(['next'], dir);
      assertExit(fixNext, 0);
      assertOut(fixNext, 'FIX-BATCH: 归位 execute（源节点 review）');
      const fixNextNode = (fixNext.output.match(/^NODE: (.+)$/m) ?? [])[1];
      if (fixNextNode !== 'execute') {
        throw new Error('Fix 归位态下 next 应打印 NODE: execute，实际: ' + JSON.stringify(fixNextNode)
          + '\n实际输出:\n' + fixNext.output);
      }
      if (fixRouteNode !== fixNextNode) {
        throw new Error('Fix 归位态下 status.routeNode 与 next 的 NODE 不一致（status 把执行者指向了会被 FIX-BATCH 拦下的节点）：'
          + JSON.stringify(fixRouteNode) + ' vs ' + JSON.stringify(fixNextNode)
          + '\nstatus 输出:\n' + fixStatus.output + '\nnext 输出:\n' + fixNext.output);
      }
      if (fixRouteLine.includes('先 exit review')) {
        throw new Error('Fix 归位态下 ROUTE: 不得让用户先去 exit 会被 FIX-BATCH 拦下的源节点：' + fixRouteLine);
      }
      for (const token of ['Fix 批次', '归位 execute']) {
        if (!fixRouteLine.includes(token)) throw new Error('ROUTE: 行缺少归位指引 ' + token + '：' + fixRouteLine);
      }
      // 同源不只在 NODE 上：next 的 FIX-BATCH 分支也要有一行 WHY（与共享视图同一段文案实现），
      // 且该行点名的节点与 status.routeNode 相同——否则两边节点相同、解释却各自一份。
      const fixWhyLine = fixNext.output.split('\n').find((line) => line.startsWith('WHY: '));
      if (!fixWhyLine) {
        throw new Error('Fix 归位态下 next 缺少 WHY: 解释行（应与共享视图同源）\n实际输出:\n' + fixNext.output);
      }
      if (!fixWhyLine.includes(fixRouteNode)) {
        throw new Error('WHY: 行点名的节点应与 status.routeNode 一致（' + JSON.stringify(fixRouteNode) + '）：' + fixWhyLine);
      }
      if (!fixWhyLine.includes('Fix 批次')) {
        throw new Error('WHY: 行应说明这是 Fix 批次归位（而不是产物推导/进行中保护）：' + fixWhyLine);
      }
      // 归位写盘仍只属于 next 的 FIX-BATCH 分支（既有契约：受控归位改写 currentNode，见场景 253a）；
      // 视图路径本身不得写 state——归位后重跑 next 走共享视图，字节零变化。
      const stateAfterRollback = JSON.parse(readStateBytes(dir));
      if (stateAfterRollback.currentNode !== 'execute') {
        throw new Error('Fix 归位态下 next 应把 currentNode 归位 execute，实际 '
          + JSON.stringify(stateAfterRollback.currentNode));
      }
      const bytesAfterRollback = readStateBytes(dir);
      const nextAfterRollback = runState(['next'], dir);
      assertExit(nextAfterRollback, 0);
      assertOut(nextAfterRollback, 'NODE: execute');
      assertStateBytesUnchanged(dir, bytesAfterRollback, '归位后的共享视图路径不得改写 state');

      // handoff result 侧同源（缺陷复现）：Fix 归位态下 state.currentNode=review，取原值会打印
      // exit review——该节点此刻正被 Fix 批次门禁拦着；路由视图是 execute。两处提示（next /
      // handoff result）必须同一节点，且都带结构预检与全链预演两句。
      // T02 的 result 必须对上一条 request（缺 request 的 result 在写盘前被拦）——本段只验证
      // PREFLIGHT 节点同源，故补一条最小 request（noCommit：零提交请求，不引入提交子集校验噪声），
      // 归位态其余字段原样保留。
      writeState(dir, {
        ...fixState,
        evidence: {
          ...fixState.evidence,
          'subagent-execute': { handoffRequests: { T02: { description: 'fix handoff', noCommit: true } } },
        },
      });
      const fixHandoff = runHandoff(['result', 'T02',
        '{"greenEvidence":{"command":"node --check src/t2.mjs"},"redEvidence":{"command":"node --check src/t2.mjs"}}'], dir, {
        FLOW_COMET_PROTOCOL: scenarioProtocolPath(dir),
      });
      assertExit(fixHandoff, 0);
      const fixHandoffCommand = (fixHandoff.output.match(/PREFLIGHT: SUMMARY 结构尚未校验——可运行 (node .+?) 做结构预检/) ?? [])[1];
      if (!fixHandoffCommand) {
        throw new Error('Fix 归位态下 handoff result 的 PREFLIGHT 行缺可解析命令：\n' + fixHandoff.output);
      }
      const expectedFixHandoffCommand = scriptCommand({
        scriptsDir: SCRIPTS_DIR, runRoot: dir, script: 'workflow-guard.mjs', args: ['exit', 'execute', '--preflight'],
      });
      if (fixHandoffCommand !== expectedFixHandoffCommand) {
        throw new Error('Fix 归位态下 handoff result 的预检节点应取路由视图 execute（不是 state.currentNode 原值 review）：'
          + JSON.stringify(fixHandoffCommand) + '（期望 ' + JSON.stringify(expectedFixHandoffCommand) + '）');
      }

      // 保护谓词的路由序号条件（反过度保护）：verify 驻留但 REVIEW.md 缺失 → 产物推导回退
      // review（derived 在 currentNode 之前，不是路由后继），进行中保护不得把路由钉在 verify 上；
      // status 与 next 都必须报产物推导的 review，next 的漂移校正随之落盘。
      writeFile(dir, fixTaskPath, fixBatchTaskText('done'));
      fs.rmSync(path.join(dir, '.specs/' + CHANGE_ID, 'REVIEW.md'));
      writeState(dir, {
        ...fixState,
        currentNode: 'verify',
        completedNodes: [...fixState.completedNodes, 'review'],
        enteredNodes: [...fixState.enteredNodes, 'verify'],
        evidence: { ...fixState.evidence, verify: { summary: 'verify in progress' } },
      });
      const driftStatus = runState(['status'], dir);
      assertExit(driftStatus, 0);
      const driftRouteNode = (driftStatus.output.match(/"routeNode":\s*"([^"]+)"/) ?? [])[1];
      if (driftRouteNode !== 'review') {
        throw new Error('derived 不在 currentNode 之后时不得套用进行中保护（routeNode 应为产物推导的 review），实际: '
          + JSON.stringify(driftRouteNode) + '\nstatus 输出:\n' + driftStatus.output);
      }
      // 另一侧取值：非进行中态 routeNode 不是 execute 家族 → coordinatorMode=false
      // （与「同源」一起锁住取值域，不能只在一个方向上成立）。
      assertOut(driftStatus, '"coordinatorMode": false');
      const driftNext = runState(['next'], dir);
      assertExit(driftNext, 0);
      assertOut(driftNext, 'NODE: review');
      if (JSON.parse(readStateBytes(dir)).currentNode !== 'review') {
        throw new Error('非后继形态应被产物权威校正回 review，实际 state.currentNode: '
          + JSON.stringify(JSON.parse(readStateBytes(dir)).currentNode) + '\nnext 输出:\n' + driftNext.output);
      }

      // 序号条件的边界（反过度收窄）：execute 家族是同一个多趟**循环**，execute ⇄ subagent-execute
      // 在 route 里的一前一后不是先后关系。波次收齐后只剩串行 pending 时（派生回到 execute 的
      // 趟间回边），保护必须继续生效——否则 next 会把 currentNode 推回 execute，波次的出口再也
      // 无法重跑（L-060 型死结）。
      writeFile(dir, fixTaskPath, fixBatchTaskText('pending'));
      writeState(dir, {
        ...fixState,
        currentNode: 'subagent-execute',
        completedNodes: ['open', 'design', 'plan', 'execute'],
        enteredNodes: ['open', 'design', 'plan', 'execute', 'subagent-execute'],
        evidence: { ...fixState.evidence, 'subagent-execute': { summary: 'wave delegated' } },
      });
      const waveBytes = readStateBytes(dir);
      const waveStatus = runState(['status'], dir);
      assertExit(waveStatus, 0);
      const waveRouteNode = (waveStatus.output.match(/"routeNode":\s*"([^"]+)"/) ?? [])[1];
      if (waveRouteNode !== 'subagent-execute') {
        throw new Error('执行家族内的趟间回边不得套用路由序号条件（routeNode 应为进行中的 subagent-execute），实际: '
          + JSON.stringify(waveRouteNode) + '\nstatus 输出:\n' + waveStatus.output);
      }
      const waveNext = runState(['next'], dir);
      assertExit(waveNext, 0);
      assertOut(waveNext, 'NODE: subagent-execute');
      assertStateBytesUnchanged(dir, waveBytes, '执行家族回边仍属进行中保护：next 不得把 currentNode 推回 execute');

      // 序号条件的第三枚构造（正向守护，in-place 扩展）：derived 落在 currentNode **之前不止一步**。
      // 既有两枚反向构造里 derived 都是 currentNode 的直接前驱（verify→review 回退 / 执行家族的趟间
      // 回边），故「只豁免直接前驱、更早的一律按进行中保护」这种收窄它们照样全绿。此处让派生的
      // execute 与驻留的 review 隔着一整个执行家族，且保护链条上的其余前提**全部成立**——currentNode
      // 已 entry 未 exit、路由后继推导（把 currentNode 视为已完成再求值）恰等于 derivedNode——只有
      // 序号条件为假：路由必须跟随产物推导回到 execute，不得被保护钉在更晚的 review 上。
      writeFile(dir, fixTaskPath, fixBatchTaskText('done'));
      fs.rmSync(path.join(dir, '.specs/' + CHANGE_ID, 'T01-SUMMARY.md'), { force: true });
      writeState(dir, {
        activeChange: CHANGE_ID,
        currentNode: 'review',
        completedNodes: ['open', 'design', 'plan', 'execute', 'subagent-execute'],
        enteredNodes: ['open', 'design', 'plan', 'execute', 'subagent-execute', 'review'],
        evidence: {
          open: { summary: 'open complete' },
          design: { summary: 'design complete' },
          plan: { summary: 'plan complete' },
          execute: { summary: 'executed' },
          review: { summary: 'review in progress — SUMMARY 在此后被移除' },
        },
        verifyFailures: 0,
        executionMode: 'subagent',
        directOverride: false,
      });
      const behindBytes = readStateBytes(dir);
      const behindStatus = runState(['status'], dir);
      assertExit(behindStatus, 0);
      assertOut(behindStatus, '"currentNode": "execute"');      // 产物推导：SUMMARY 缺席 → 回到 execute
      assertOut(behindStatus, '"stateCurrentNode": "review"');  // state 原值语义不变
      assertOut(behindStatus, '"routeNode": "execute"');        // 路由视图跟随产物推导
      assertNotOut(behindStatus, '"routeNode": "review"');      // 不得被进行中保护钉在更晚的 currentNode
      const behindRouteLine = behindStatus.output.split('\n').find((line) => line.startsWith('ROUTE: '));
      if (!behindRouteLine) throw new Error('status 缺少 ROUTE: 诊断行\n实际输出:\n' + behindStatus.output);
      for (const token of ['derived=execute', 'state=review', 'route=execute']) {
        if (!behindRouteLine.includes(token)) {
          throw new Error('derived 早于 currentNode 时 ROUTE: 行缺少 ' + token + '：' + behindRouteLine);
        }
      }
      if (behindRouteLine.includes('进行中')) {
        throw new Error('derived 早于 currentNode 时 ROUTE: 行不得声明进行中（保护不成立）：' + behindRouteLine);
      }
      assertStateBytesUnchanged(dir, behindBytes, 'status 是只读视图（早于 currentNode 的 derived 不改写 state）');
      const behindNext = runState(['next'], dir);
      assertExit(behindNext, 0);
      assertOut(behindNext, 'NODE: execute');
      const behindWhy = behindNext.output.split('\n').find((line) => line.startsWith('WHY: '));
      if (!behindWhy) throw new Error('next 缺少 WHY: 解释行\n实际输出:\n' + behindNext.output);
      if (!behindWhy.includes('产物推导')) {
        throw new Error('早于 currentNode 的 derived 应报产物推导（不是进行中保护）：' + behindWhy);
      }
      if (behindWhy.includes('进行中保护')) {
        throw new Error('早于 currentNode 的 derived 不得套用进行中保护：' + behindWhy);
      }
      // 非进行中 → 漂移校正照常落盘：state.currentNode 回到产物推导的 execute
      if (JSON.parse(readStateBytes(dir)).currentNode !== 'execute') {
        throw new Error('derived 早于 currentNode 时应被产物权威校正回 execute，实际 state.currentNode: '
          + JSON.stringify(JSON.parse(readStateBytes(dir)).currentNode) + '\nnext 输出:\n' + behindNext.output);
      }

      // ---------- 边界态：next 会 BLOCKED 时 status 不得给节点（in-place 扩展） ----------
      // 缺陷复现：next 有两条**不打印 NODE**、直接 BLOCKED 的分支（Fix 受控归位第 4 轮无授权 /
      // 单趟零进展），status 却照常经 resolveNodeView 给一个 routeNode——执行者按 status 行动必然
      // 撞 BLOCKED，「同一状态同一答案」在这两种态上不成立。修复后 status 输出 routeNode=null 且
      // ROUTE: 行写明「next 将 BLOCKED：<原因>」，与 next 的实际行为一致；判定是 state 副本上的
      // 只读预演（真实字节零改写、不计轮次）。
      writeFile(dir, '.specs/' + CHANGE_ID + '/T01-SUMMARY.md', strictSummary('T01'));
      writeFile(dir, fixTaskPath, fixBatchTaskText('pending'));
      writeState(dir, { ...fixState, fixRoundsByChange: { [CHANGE_ID]: 3 } });
      const blockedFixBytes = readStateBytes(dir);
      const blockedFixStatus = runState(['status'], dir);
      assertExit(blockedFixStatus, 0);
      if (!/"routeNode":\s*null/.test(blockedFixStatus.output)) {
        throw new Error('Fix 归位第 4 轮无授权态：next 会 BLOCKED 且不打印 NODE，status.routeNode 必须是 null，实际输出:\n'
          + blockedFixStatus.output);
      }
      const blockedFixRouteLine = blockedFixStatus.output.split('\n').find((line) => line.startsWith('ROUTE: '));
      if (!blockedFixRouteLine) throw new Error('status 缺少 ROUTE: 诊断行\n实际输出:\n' + blockedFixStatus.output);
      for (const token of ['route=null', 'next 将 BLOCKED', 'Fix 批次受控归位已达 3 轮上限', '先按恢复指引处理']) {
        if (!blockedFixRouteLine.includes(token)) {
          throw new Error('边界态 ROUTE: 行缺少 ' + token + '：' + blockedFixRouteLine);
        }
      }
      assertStateBytesUnchanged(dir, blockedFixBytes, 'status 的「next 将 BLOCKED」判定是只读预演（不得写 state）');
      const blockedFixRounds = JSON.parse(readStateBytes(dir)).fixRoundsByChange?.[CHANGE_ID];
      if (blockedFixRounds !== 3) {
        throw new Error('status 不得计轮次（Fix 计数应保持 3），实际 ' + JSON.stringify(blockedFixRounds));
      }
      const blockedFixNext = runState(['next'], dir);
      assertExit(blockedFixNext, 1);
      assertOut(blockedFixNext, 'BLOCKED: Fix 批次受控归位已达 3 轮上限');
      if (/^NODE: /m.test(blockedFixNext.output)) {
        throw new Error('Fix 归位第 4 轮无授权态：next 必须 BLOCKED、不得打印 NODE\n实际输出:\n' + blockedFixNext.output);
      }
      assertStateBytesUnchanged(dir, blockedFixBytes, 'next 的 BLOCK 分支在任何写盘之前（state 字节零改写）');

      // record 是这条事实的**第四个说法**（in-place 扩展）：边界态下它的尾巴仍按旧路径打印
      // NEXT: done——同一 state 上 next 已 BLOCKED、status.routeNode 已是 null，record 却说
      // 「没有下一节点了」。record 走共享节点视图，边界态命中时同样不得给出下一节点（next 此刻
      // 不打印 NODE），改用与 ROUTE: 行同源的一句；判定本身零写盘——轮次与 currentNode 不动，
      // record 的写面仍只是它自己的证据（录证据是它的职责，不是判定副作用）。
      const recordBlockedFix = runState(['record', 'execute', '{"summary":"execute recorded while the fix batch is blocked"}'], dir);
      assertExit(recordBlockedFix, 0);
      assertOut(recordBlockedFix, 'EVIDENCE: execute');
      assertNotOut(recordBlockedFix, 'NEXT: done');
      if (/^NODE: /m.test(recordBlockedFix.output)) {
        throw new Error('边界态下 record 不得给出下一节点（next 此刻不打印 NODE）\n实际输出:\n' + recordBlockedFix.output);
      }
      assertOut(recordBlockedFix, 'NEXT: blocked（Fix 批次受控归位已达 3 轮上限');
      assertOut(recordBlockedFix, '先按恢复指引处理');
      const recordBlockedFixState = JSON.parse(readStateBytes(dir));
      if (recordBlockedFixState.fixRoundsByChange?.[CHANGE_ID] !== 3) {
        throw new Error('record 的边界态判定不得计轮次（Fix 计数应保持 3），实际: '
          + JSON.stringify(recordBlockedFixState.fixRoundsByChange) + '\nrecord 输出:\n' + recordBlockedFix.output);
      }
      if (recordBlockedFixState.currentNode !== 'review') {
        throw new Error('record 的边界态判定不得改写 currentNode（应保持 review），实际: '
          + JSON.stringify(recordBlockedFixState.currentNode));
      }

      // 零进展态（孤儿并行任务：depends_on 指向不存在的任务 id）——同样「next BLOCKED / status 无节点」
      writeFile(dir, fixTaskPath, '# TASK\n\n'
        + '<task id="P01" parallel="true" status="pending"><action>实现 P01</action><write_files>src/p01.mjs</write_files><verify>node --check src/p01.mjs</verify><depends_on>NOPE</depends_on></task>\n');
      writeState(dir, {
        ...fixState,
        currentNode: 'execute',
        completedNodes: ['open', 'design', 'plan'],
        enteredNodes: ['open', 'design', 'plan', 'execute'],
        evidence: {
          open: { summary: 'open complete' },
          design: { summary: 'design complete' },
          plan: { summary: 'plan complete' },
          execute: { summary: 'execute in progress' },
        },
      });
      const zeroProgressBytes = readStateBytes(dir);
      const zeroProgressStatus = runState(['status'], dir);
      assertExit(zeroProgressStatus, 0);
      if (!/"routeNode":\s*null/.test(zeroProgressStatus.output)) {
        throw new Error('零进展态：next 会 BLOCKED 且不打印 NODE，status.routeNode 必须是 null，实际输出:\n'
          + zeroProgressStatus.output);
      }
      const zeroProgressRouteLine = zeroProgressStatus.output.split('\n').find((line) => line.startsWith('ROUTE: '));
      if (!zeroProgressRouteLine) throw new Error('status 缺少 ROUTE: 诊断行\n实际输出:\n' + zeroProgressStatus.output);
      for (const token of ['route=null', 'next 将 BLOCKED', '路由零进展', '先按恢复指引处理']) {
        if (!zeroProgressRouteLine.includes(token)) {
          throw new Error('零进展态 ROUTE: 行缺少 ' + token + '：' + zeroProgressRouteLine);
        }
      }
      assertStateBytesUnchanged(dir, zeroProgressBytes, '零进展态下 status 仍是只读视图（不得写 state）');
      const zeroProgressNext = runState(['next'], dir);
      assertExit(zeroProgressNext, 1);
      assertOut(zeroProgressNext, 'BLOCKED: 路由零进展');
      if (/^NODE: /m.test(zeroProgressNext.output)) {
        throw new Error('零进展态：next 必须 BLOCKED、不得打印 NODE\n实际输出:\n' + zeroProgressNext.output);
      }
      assertStateBytesUnchanged(dir, zeroProgressBytes, '零进展态下 next 的 BLOCK 分支不得写 state');

      // 零进展态同样：record 不得把「没有下一节点」说成 NEXT: done，原因与 ROUTE: 行同源。
      const recordZeroProgress = runState(['record', 'execute', '{"summary":"execute recorded while routing is stuck"}'], dir);
      assertExit(recordZeroProgress, 0);
      assertOut(recordZeroProgress, 'EVIDENCE: execute');
      assertNotOut(recordZeroProgress, 'NEXT: done');
      if (/^NODE: /m.test(recordZeroProgress.output)) {
        throw new Error('零进展态下 record 不得给出下一节点（next 此刻不打印 NODE）\n实际输出:\n' + recordZeroProgress.output);
      }
      assertOut(recordZeroProgress, 'NEXT: blocked（路由零进展');
      assertOut(recordZeroProgress, '先按恢复指引处理');

      // RETURN 回程构造态（源节点未 entry、无 evidence）：产物已把路由推到源节点之后 → next 保留
      // 源节点跑出口。NODE 必须与 status.routeNode 同一值（旧实现直接打印 state.currentNode，status
      // 报产物后继 verify——同一 state 两个答案），并给出 WHY: 说明回程原因。
      writeFile(dir, fixTaskPath, fixBatchTaskText('done'));
      writeFile(dir, '.specs/' + CHANGE_ID + '/REVIEW.md',
        '# REVIEW\n\n## 结论\n\n回程态构造：execute 已完成，等待 review 出口。\n');
      writeState(dir, {
        ...fixState,
        enteredNodes: ['open', 'design', 'plan', 'execute', 'subagent-execute'],
        evidence: {
          open: { summary: 'open complete' },
          design: { summary: 'design complete' },
          plan: { summary: 'plan complete' },
          execute: { summary: 'fix batch executed' },
          'subagent-execute': { summary: 'delegated' },
        },
      });
      const returnBytes = readStateBytes(dir);
      const returnStatus = runState(['status'], dir);
      assertExit(returnStatus, 0);
      const returnRouteNode = (returnStatus.output.match(/"routeNode":\s*"([^"]+)"/) ?? [])[1];
      // 回程态的解释面同源：next 的 WHY: 说「回程源节点 review…」，ROUTE: 行也必须给出同一原因——
      // 否则 derived=verify 与 route=review 并排却不说明为什么，读起来就像产物推导指向 review
      // （缺这条分支时正好如此）。同一停留原因有四个输出面，少一个就分叉一个。
      const returnRouteLine = returnStatus.output.split('\n').find((line) => line.startsWith('ROUTE: '));
      if (!returnRouteLine) throw new Error('status 缺少 ROUTE: 诊断行\n实际输出:\n' + returnStatus.output);
      for (const token of ['route=review', '回程', '产物在场且未出口', '保留源节点 review 跑出口']) {
        if (!returnRouteLine.includes(token)) {
          throw new Error('回程态 ROUTE: 行缺少 ' + token + '：' + returnRouteLine);
        }
      }
      const returnNext = runState(['next'], dir);
      assertExit(returnNext, 0);
      assertOut(returnNext, 'RETURN: 回程源节点 review');
      const returnNextNode = (returnNext.output.match(/^NODE: (.+)$/m) ?? [])[1];
      if (returnRouteNode !== returnNextNode) {
        throw new Error('RETURN 回程态下 status.routeNode 与 next 的 NODE 不一致（同一事实两处说法）：'
          + JSON.stringify(returnRouteNode) + ' vs ' + JSON.stringify(returnNextNode)
          + '\nstatus 输出:\n' + returnStatus.output + '\nnext 输出:\n' + returnNext.output);
      }
      if (returnNextNode !== 'review') {
        throw new Error('RETURN 回程态：源节点未出口时 next 应保留源节点 review 跑出口，实际: '
          + JSON.stringify(returnNextNode) + '\nnext 输出:\n' + returnNext.output);
      }
      const returnWhyLine = returnNext.output.split('\n').find((line) => line.startsWith('WHY: '));
      if (!returnWhyLine) throw new Error('RETURN 回程态下 next 缺少 WHY: 解释行\n实际输出:\n' + returnNext.output);
      for (const token of ['回程源节点 review', '产物在场且未出口', '保留源节点跑出口']) {
        if (!returnWhyLine.includes(token)) {
          throw new Error('RETURN 的 WHY: 行缺少 ' + token + '：' + returnWhyLine);
        }
      }
      assertStateBytesUnchanged(dir, returnBytes, 'RETURN 回程分支是只读放行（不得改写 state）');
    },
  },

  // 9: execute exit BLOCKED——6 维自查段内无方法声明（单轨：方法门对一切 change 生效；
  // 旧口径下这一格先被「无实质内容」拦，现在由同一族的方法声明判据先报出——判据相同、措辞不同）
  {
    name: '09 execute exit BLOCKED：6 维自查无方法声明',
    run: (dir) => {
      const st = baseState('execute');
      st.evidence.execute = { summary: 'executed' };
      st.evidence['subagent-execute'] = { handoffResult: handoffFor(['T01']) };
      writeState(dir, st);
      writeFile(dir, '.specs/' + CHANGE_ID + '/TASK.md', '# TASK\n\n' + TASK_DONE);
      writeFile(dir, '.specs/' + CHANGE_ID + '/T01-SUMMARY.md', summaryContent({
        sixDim: '## 6 维自查\n\n### 🟢 R1\n### 🟢 R2',
      }));
      const res = runGuard(['exit', 'execute'], dir);
      assertExit(res, 1);
      assertOut(res, '6 维自查未声明使用 /brooks-review');
    },
  },

  // 10: execute exit BLOCKED——缺 ## 自检方法 且全文无 brooks-review/builtin 声明
  {
    name: '10 execute exit BLOCKED：缺自检方法且全文无声明',
    run: (dir) => {
      const st = baseState('execute');
      st.evidence.execute = { summary: 'executed' };
      st.evidence['subagent-execute'] = { handoffResult: handoffFor(['T01']) };
      writeState(dir, st);
      writeFile(dir, '.specs/' + CHANGE_ID + '/TASK.md', '# TASK\n\n' + TASK_DONE);
      writeFile(dir, '.specs/' + CHANGE_ID + '/T01-SUMMARY.md', summaryContent({
        sixDim: '## 6 维自查\n\n- 功能: 通过（brooks-review 已跑）\n- 性能: 无影响\n- 安全: 无影响\n- 兼容: 通过\n- 可观测: 通过\n- 可维护: 通过',
        method: '',
      }));
      const res = runGuard(['exit', 'execute'], dir);
      assertExit(res, 1);
      // 6 维段声明了方法（方法门通过）→ 由「## 自检方法 段必须在场」这一判据拦下
      assertOut(res, '自检方法');
    },
  },

  // 11: execute exit——旧格式无 ## 自检方法 段但 6 维含 brooks-review → 段标题必须在场（BLOCKED）
  {
    name: '11 execute exit BLOCKED：旧格式缺 ## 自检方法 段',
    run: (dir) => {
      const st = baseState('execute');
      st.evidence.execute = { summary: 'executed' };
      st.evidence['subagent-execute'] = { handoffResult: handoffFor(['T01']) };
      writeState(dir, st);
      writeFile(dir, '.specs/' + CHANGE_ID + '/TASK.md', '# TASK\n\n' + TASK_DONE);
      writeFile(dir, '.specs/' + CHANGE_ID + '/T01-SUMMARY.md', summaryContent({ method: '' }));
      const res = runGuard(['exit', 'execute'], dir);
      assertExit(res, 1);
      assertOut(res, '自检方法');
    },
  },

  // 12: execute exit BLOCKED——TASK 签名哈希不匹配（enter 后改 action）
  {
    name: '12 execute exit BLOCKED：TASK 签名不匹配（enter 后改 action）',
    run: (dir) => {
      const st = baseState('execute');
      st.evidence.execute = { summary: 'executed' };
      writeState(dir, st);
      writeFile(dir, '.specs/' + CHANGE_ID + '/TASK.md', '# TASK\n\n' + TASK_DONE);
      // enter 记录 taskHash
      assertExit(runGuard(['entry', 'execute'], dir), 0);
      // enter 后改 action → 任务集签名变化
      writeFile(dir, '.specs/' + CHANGE_ID + '/TASK.md', '# TASK\n\n' + TASK_DONE.replace('实现 T01', '实现 T01（改）'));
      const res = runGuard(['exit', 'execute'], dir);
      assertExit(res, 1);
      assertOut(res, '签名不匹配');
    },
  },

  // 13: 越俎代庖——parallel done 无 handoffResult → BLOCKED
  {
    name: '13 execute exit BLOCKED：parallel done 无 handoffResult（越俎代庖）',
    run: (dir) => {
      writeNodeDeclarationMarkers(dir, 'execute');
      writeFile(dir, '.specs/' + CHANGE_ID + '/P02-SUMMARY.md', strictSummary('P02'));
      const st = baseState('execute');
      st.evidence.execute = { summary: 'executed' };
      st.evidence['subagent-execute'] = { handoffResult: handoffFor(['T01']) }; // P02 无 handoff
      writeState(dir, st);
      writeFile(dir, '.specs/' + CHANGE_ID + '/TASK.md', '# TASK\n\n' + TASK_DONE + TASK_P2);
      writeFile(dir, '.specs/' + CHANGE_ID + '/T01-SUMMARY.md', strictSummary('T01'));
      const res = runGuard(['exit', 'execute'], dir);
      assertExit(res, 1);
      assertOut(res, '越俎代庖');
    },
  },

  // 14: 串行 pending 未完成 → BLOCKED；in-place 扩展：结构化预检（exit --preflight）
  // 缺陷形态：每任务预检被设想的时点（result 已记、尚未标 done）在完整出口链里必先撞更早的
  // 进展类门禁——串行 pending 排在模板保真门之前，结构问题根本报不出来。本例用同一夹具证明：
  // ① 完整 exit（不带 --apply）仍报进展类问题（对照锚），且此刻还没到结构门；
  // ② --preflight 首报结构问题、不报串行 pending，且只读（state 字节零改写 + 不写提示账本）；
  // ③ 旧 change 只 WARN 不阻断；④ 参数防护 fail-closed（--preflight+--apply / 非 exit 命令 /
  // 未知节点）；⑤ 通过时提示不误导（不打印 --apply 引导），结构干净也不放行推进（完整 exit 照旧拦）。
  // 同缺陷的第二形态（⑥⑦⑧，in-place 追加）：空 open 节点曾因「入口三件只查在场者」一件都没查、
  // 直接打印 ALL CHECKS PASSED——⑥ 要求缺件必须 BLOCK 且逐项给路径 + 模板指针；⑦ 要求缺件与结构
  // 问题同轮报告（先列缺失件、再列结构问题）；⑧ 要求工件齐但缺段时仍回到既有两阶段结构报文
  // （首段只报类别计数）。三者都断言 state 字节零改写（预检仍只读）。
  // 反向构造：把预检实现改回「跑全链」⇒ ② 的旧 change 分支落进完整出口链、被串行 pending 拦下
  // （期望 exit 0 实际 1，断言红）；让预检写 state ⇒ ②/⑥⑦⑧ 的字节断言红；写提示账本 ⇒ ① 的账本
  // 断言红；去掉声明工件存在性判据 ⇒ ⑥ 的 BLOCK 断言红（回到打印 ALL CHECKS PASSED 的假绿）。
  {
    name: '14 execute exit BLOCKED：串行 pending 未完成 + --preflight 结构化预检（结构先报/只读/分级/参数防护）',
    run: (dir) => {
      // SUMMARY 模板（夹具自带：两种检出形态下都确定，不依赖 vendored 模板在场）。H2 段集 = 登记表
      // 登记的全部 SUMMARY 段（含条件段）——坏 SUMMARY 的缺陷因此只暴露在「段形」这一层。
      writeFile(dir, 'flow-kit/templates/SUMMARY.md', [
        '# SUMMARY 模板',
        '',
        '## 做了什么（一段话）',
        '## 改动文件',
        '## verify 输出（必填）',
        '## 6 维自查（生产代码改动必填 · 来自 4-dev 步骤 4）',
        '## 数据库迁移（涉及 schema 变更必填 · 来自 4-dev 步骤 1.7 / R4.5）',
        '## 越界检查（必填 · 来自 4-dev 步骤 5 / R6.5 / B3 老项目护栏）',
        '## 破坏性变更（涉及破坏性改动必填 · 来自 4-dev 步骤 1.8 / R4.6 / B4 老项目护栏）',
        '## 决策与偏离（如有）',
        '## 是否触发新工作',
        '## 完成判定',
        '',
      ].join('\n'));
      const st = baseState('execute');
      st.enteredNodes = ['execute'];
      st.evidence.execute = { summary: 'executed' };
      st.evidence['subagent-execute'] = { handoffResult: handoffFor(['P02']) };
      writeState(dir, st);
      writeFile(dir, '.specs/' + CHANGE_ID + '/TASK.md', '# TASK\n\n' +
        '<task id="T01" parallel="false" status="pending"><action>实现 T01</action><write_files>src/t1.mjs</write_files><verify>node --check src/t1.mjs</verify></task>\n' + TASK_P2);
      // 坏 SUMMARY：关键段齐（关键段门能过），但段形不合模板——标题缺 `# SUMMARY:`
      // 前缀、首部四字段缺席、段序偏离、缺「是否触发新工作」「完成判定」。这正是只有模板保真门
      // 才判、因而被更早的进展门挡住的结构问题。
      writeFile(dir, '.specs/' + CHANGE_ID + '/T01-SUMMARY.md', [
        '# T01-SUMMARY',
        '',
        '## 做了什么（一段话）', '', '实现 T01。',
        '## 改动文件', '', '- src/t1.mjs',
        '## verify 输出（必填）', '', '```', 'node --check src/t1.mjs', '```',
        '## 6 维自查（生产代码改动必填 · 来自 4-dev 步骤 4）', '', '- 功能: 通过（brooks-review 已跑）',
        '### 已知接受 + 理由（🟡 Major 项不修的）', '', '- 无。',
        '### 已知小问题（🟢 Minor 项可省的）', '', '- 无。',
        '## 数据库迁移（涉及 schema 变更必填 · 来自 4-dev 步骤 1.7 / R4.5）', '', 'N/A',
        '## 越界检查（必填 · 来自 4-dev 步骤 5 / R6.5 / B3 老项目护栏）', '', '无越界。',
        '## 破坏性变更（涉及破坏性改动必填 · 来自 4-dev 步骤 1.8 / R4.6 / B4 老项目护栏）', '', 'N/A',
        '## 决策与偏离（如有）', '', '无。',
        '## 自检方法', '', 'brooks-review',
        '## LESSONS 扫描', '', '无 active 条目命中（夹具）。',
      ].join('\n'));
      const serialExit = runGuard(['exit', 'execute'], dir);
      assertExit(serialExit, 1);
      assertOut(serialExit, '串行 pending');
      assertNotOut(serialExit, '模板结构校验失败');

      // ① 结构化预检：同一夹具下首报结构问题（不得报进展类）；且只读（state 字节与账本零改写）
      const preflightBytes = readStateBytes(dir);
      const pre = runGuard(['exit', 'execute', '--preflight'], dir);
      assertExit(pre, 1);
      assertOut(pre, 'PREFLIGHT: ');
      assertOut(pre, 'T01-SUMMARY.md 模板结构校验失败');
      assertOut(pre, '（模板: flow-kit/templates/SUMMARY.md）');
      assertOut(pre, '缺段 2 项'); // 首段形态：类别计数（缺段不列段名）
      assertNotOut(pre, '缺段 2 项:');
      assertNotOut(pre, '串行 pending');
      assertNotOut(pre, 'ALL CHECKS PASSED');
      assertStateBytesUnchanged(dir, preflightBytes, '--preflight 只读：不得写 state');
      assertTrue(!fs.existsSync(path.join(dir, '.specs', CHANGE_ID, '.template-hints.json')),
        '--preflight 不得写模板提示账本（.template-hints.json）');

      // ② 分级不变：同一坏 SUMMARY 在旧 change 只 WARN 不阻断（预检不得把旧 change 升级成 BLOCK）
      writeState(dir, { ...st });
      const oldChangeBytes = readStateBytes(dir);
      const oldChangePre = runGuard(['exit', 'execute', '--preflight'], dir);
      // 单轨：段形不符一律 BLOCKED（不再有旧 change 渐进 WARN 这一侧）
      assertExit(oldChangePre, 1);
      assertOut(oldChangePre, 'BLOCKED');
      assertOut(oldChangePre, 'T01-SUMMARY.md 模板结构校验失败');
      assertStateBytesUnchanged(dir, oldChangeBytes, '旧 change 预检同样只读');
      writeState(dir, st);
      const restoredBytes = readStateBytes(dir);

      // ③ 参数防护 fail-closed：--preflight 与 --apply 同时给 ⇒ 用法错误（只读/写盘无合法语义）
      const conflict = runGuard(['exit', 'execute', '--preflight', '--apply'], dir);
      assertExit(conflict, 1);
      assertOut(conflict, '用法错误');
      assertOut(conflict, '--apply');
      assertStateBytesUnchanged(dir, restoredBytes, '用法错误路径不得写 state');
      const wrongCommand = runGuard(['entry', 'execute', '--preflight'], dir);
      assertExit(wrongCommand, 1);
      assertOut(wrongCommand, '用法错误');
      assertOut(wrongCommand, '只能与 exit');

      // ③b 未知参数 fail-closed：exit 的参数解析只认 --apply / --preflight 两个**已知** token——
      // 其余若静默忽略，「参数说错了但仍然跑」的两种形态就会漏过：
      //   · `--bogus` 被静默忽略 ⇒ 一次看起来成功的预演（只读面被误当成通过）；
      //   · `--prefligh`（笔误）既不是预检、也不报错 ⇒ 静默走**完整出口链**，预检被当成全链预演。
      // 判据：未知 `--*` 一律用法错误（非零退出），且**不得**进入任何门禁链（不打印进展类报错）。
      // 正对照紧随其后（④：合法 `--preflight` 仍 exit 0 + ALL CHECKS PASSED）——同一夹具、单变量。
      const typo = runGuard(['exit', 'execute', '--prefligh'], dir);
      assertExit(typo, 1);
      assertOut(typo, '用法错误');
      assertOut(typo, '--prefligh');
      assertNotOut(typo, '串行 pending');
      assertStateBytesUnchanged(dir, restoredBytes, '笔误参数的用法错误路径不得写 state');
      const unknownPair = runGuard(['exit', 'execute', '--prefilter', '--bogus'], dir);
      assertExit(unknownPair, 1);
      assertOut(unknownPair, '用法错误');
      assertOut(unknownPair, '--prefilter');
      assertOut(unknownPair, '--bogus');
      assertNotOut(unknownPair, '串行 pending');
      assertStateBytesUnchanged(dir, restoredBytes, '未知参数的用法错误路径不得写 state');

      // ④ 结构干净 ⇒ 预检通过，且不打印 --apply 引导（预检不落盘，那行会误导）
      writeFile(dir, '.specs/' + CHANGE_ID + '/T01-SUMMARY.md', strictSummary('T01'));
      const okBytes = readStateBytes(dir);
      const ok = runGuard(['exit', 'execute', '--preflight'], dir);
      assertExit(ok, 0);
      assertOut(ok, 'ALL CHECKS PASSED');
      assertOut(ok, 'PREFLIGHT: structural checks only');
      assertNotOut(ok, 'APPLY: rerun with --apply');
      assertStateBytesUnchanged(dir, okBytes, '预检通过路径不得写 state');
      // 结构干净 ≠ 进展完成：串行 pending 仍在，完整 exit 照旧拦（预检不越权放行推进）
      const stillBlocked = runGuard(['exit', 'execute'], dir);
      assertExit(stillBlocked, 1);
      assertOut(stillBlocked, '串行 pending');

      // ⑤ 未知节点照既有报错（--preflight 不得把未知节点变成静默通过）
      const unknown = runGuard(['exit', 'no-such-node', '--preflight'], dir);
      assertExit(unknown, 1);
      assertOut(unknown, 'Unknown workflow Node: no-such-node');

      // 预检与完整出口共用同一结构报告器：父段正文留下 N/A 意图痕迹、却写不进白名单时，
      // 「该怎么写」属结构面反馈，预检必须一并带出——自持一份只读副本的实现会丢掉这一段，
      // 于是同一条结构问题在预检里只说「缺子段」、在收尾时却还给写法，两种模式的反馈不一致。
      // 夹具：6 维自查段写成「见 N/A …」（剥掉包裹后开头是实词，不算整段不适用），两条结构子段
      // 因此仍要求；该段保留 brooks-review 字样，关键段门照常通过。
      const adviceSummary = strictSummary('T01')
        .replace('- 功能: 通过（brooks-review 已跑）\n- 性能: 无影响\n- 安全: 无影响\n- 兼容: 通过\n- 可观测: 通过\n- 可维护: 通过',
          '见 N/A（六维由 brooks-review 覆盖）')
        .replace('### 已知接受 + 理由\n\n- 无（夹具）。\n\n### 已知小问题\n\n- 无（夹具）。\n\n', '');
      writeFile(dir, '.specs/' + CHANGE_ID + '/T01-SUMMARY.md', adviceSummary);
      const adviceBytes = readStateBytes(dir);
      const advice = runGuard(['exit', 'execute', '--preflight'], dir);
      assertExit(advice, 1);
      assertOut(advice, '缺结构子段 2 项');
      assertOut(advice, '若要整段不适用');
      assertOut(advice, '包裹符号本身就被接受');
      assertStateBytesUnchanged(dir, adviceBytes, '预检的写法建议路径同样只读');

      // ⑥ 空 open 节点（本缺陷的原始形态）：全新 change 的 `.specs/<id>/` 空目录、无 CHANGE.md /
      // REQUIREMENT.md。改前结构子集只查「在场者」⇒ 一件都没查、打印 ALL CHECKS PASSED（假绿）。
      // 本节点声明的 file 类工件（open: CHANGE.md + REQUIREMENT.md）是否在场是**结构事实**，不是
      // 进展判定：缺失必须 BLOCK，逐项给路径，并给一句「先创建该工件（按模板路径）」的指引。
      const openState = { ...baseState('open'), enteredNodes: ['open'] };
      fs.rmSync(path.join(dir, '.specs', CHANGE_ID), { recursive: true, force: true });
      writeState(dir, openState);
      const emptyOpenBytes = readStateBytes(dir);
      const emptyOpen = runGuard(['exit', 'open', '--preflight'], dir);
      assertExit(emptyOpen, 1);
      assertOut(emptyOpen, 'BLOCKED');
      assertOut(emptyOpen, '.specs/' + CHANGE_ID + '/CHANGE.md');
      assertOut(emptyOpen, '.specs/' + CHANGE_ID + '/REQUIREMENT.md');
      assertOut(emptyOpen, '模板: flow-kit/templates/CHANGE.md');
      assertNotOut(emptyOpen, 'ALL CHECKS PASSED');
      assertStateBytesUnchanged(dir, emptyOpenBytes, '缺件预检同样只读：不得写 state');
      assertTrue(!fs.existsSync(path.join(dir, '.specs', CHANGE_ID, '.template-hints.json')),
        '缺件预检不得写模板提示账本（.template-hints.json）');

      // 上面那条模板指针（`模板: flow-kit/templates/CHANGE.md`）由「声明工件名 → 模板键」的派生得来。
      // 同一份派生只许有一个实现：结构预检（缺件报文的模板指针）与模板保真门禁（该工件用哪份骨架
      // 校验）是两个消费面，各自持有一份等价副本在口径演进时必然分叉，同一份工件就会得到两套说法。
      // 取用面由真实引用派生（不写文件名清单），静态锁因此对新增消费方同样生效——把副本写回任一
      // 消费方，本断言即红。
      const templateKeyProblems = singleSourceImportProblems({
        symbol: 'templateKeyFromArtifactName',
        sourceRel: 'protocol-utils.mjs',
        texts: engineScriptTexts(),
      });
      if (templateKeyProblems.length > 0) {
        throw new Error('模板键派生的单一来源被破坏（' + templateKeyProblems.join('; ') + '）');
      }

      // ⑦ 缺件与结构问题同轮报告（先列缺失件，再列结构问题）：CHANGE.md 在场但缺模板段、
      // REQUIREMENT.md 仍缺席 ⇒ 两类都要报——存在性不再被「在场才查」吞掉结构报告的时机。
      writeFile(dir, 'flow-kit/templates/CHANGE.md',
        '# CHANGE 模板\n\n## Why（为什么做）\n## What（做什么）\n## 影响面\n');
      writeFile(dir, '.specs/' + CHANGE_ID + '/CHANGE.md',
        '# CHANGE: 夹具\n\n## Why（为什么做）\n\n理由。\n\n## 影响面\n\n夹具。\n');
      const mixedBytes = readStateBytes(dir);
      const mixed = runGuard(['exit', 'open', '--preflight'], dir);
      assertExit(mixed, 1);
      assertOut(mixed, 'BLOCKED');
      assertOut(mixed, '.specs/' + CHANGE_ID + '/REQUIREMENT.md');
      assertOut(mixed, 'CHANGE.md 模板结构校验失败');
      assertOut(mixed, '缺段 1 项'); // 首段形态：类别计数（缺段不列段名）
      assertNotOut(mixed, '缺段 1 项:');
      assertNotOut(mixed, 'ALL CHECKS PASSED');
      assertTrue(mixed.output.indexOf('.specs/' + CHANGE_ID + '/REQUIREMENT.md')
        < mixed.output.indexOf('CHANGE.md 模板结构校验失败'),
      '同轮报告应先列缺失工件、再列结构问题\n实际输出:\n' + mixed.output);
      assertStateBytesUnchanged(dir, mixedBytes, '缺件 + 结构问题同轮的预检只读');

      // ⑧ 工件齐但缺段（本缺陷修复后不得倒退的既有语义）：补上结构完整的 REQUIREMENT.md，
      // CHANGE.md 仍缺一段 ⇒ 只剩两阶段结构报文，且首段只报类别计数、不列段名。
      writeFile(dir, 'flow-kit/templates/REQUIREMENT.md',
        '# REQUIREMENT 模板\n\n## 用户故事（User Story）\n## 验收准则（AC）\n## 范围切分\n');
      writeFile(dir, '.specs/' + CHANGE_ID + '/REQUIREMENT.md', [
        '# REQUIREMENT: 夹具',
        '',
        '## 用户故事（User Story）',
        '',
        '夹具故事。',
        '',
        '## 验收准则（AC）',
        '',
        '- AC-1: 夹具。',
        '',
        '## 范围切分',
        '',
        '### v1（本次必做）',
        '',
        '- 夹具。',
        '',
        '### v2（下一轮考虑，不本次）',
        '',
        '- 无。',
        '',
        '### out（永远不做）',
        '',
        '- 无。',
        '',
      ].join('\n'));
      const structureOnlyBytes = readStateBytes(dir);
      const structureOnly = runGuard(['exit', 'open', '--preflight'], dir);
      assertExit(structureOnly, 1);
      assertOut(structureOnly, 'BLOCKED: CHANGE.md 模板结构校验失败');
      assertOut(structureOnly, '缺段 1 项');
      assertNotOut(structureOnly, '缺段 1 项:');
      assertNotOut(structureOnly, '声明工件缺失');
      assertNotOut(structureOnly, 'ALL CHECKS PASSED');
      assertStateBytesUnchanged(dir, structureOnlyBytes, '两阶段结构报文路径同样只读');
    },
  },

  // 15: subagent-execute exit 通过（parallel 全 done + handoff 齐 + Return Contract 完整）
  // in-place 扩展（验证隔离三态 + 派遣留痕）：① 全部收工 ⇒ 放行（原断言）；② 有 request 无对应
  // result（写者未收工的既有可判形态）⇒ 新 change BLOCKED + 恢复指引 / 旧 change 渐进 WARN；
  // ③ 无该证据对象 ⇒ 零输出（不制造噪音）；④ 派遣留痕落在既有嵌套字段（零新增 state 顶层字段）
  // 的静态锚。反向构造：把出口校验的判据从「有 request 无 result」放宽成恒空 ⇒ ② 必红。
  {
    name: '15 subagent-execute exit 三态（在飞委托 BLOCK·全部收工放行·无证据零输出）+ 留痕嵌套锚',
    run: (dir) => {
      writeFile(dir, '.specs/' + CHANGE_ID + '/P02-SUMMARY.md', strictSummary('P02'));
      writeNodeDeclarationMarkers(dir, 'subagent-execute');
      writeFile(dir, '.specs/' + CHANGE_ID + '/P01-SUMMARY.md', strictSummary('P01'));
      const st = baseState('subagent-execute');
      st.evidence['subagent-execute'] = {
        summary: 'delegated and collected',
        handoffResult: handoffFor(['P01', 'P02']),
      };
      writeState(dir, st);
      writeFile(dir, '.specs/' + CHANGE_ID + '/TASK.md', '# TASK\n\n' + TASK_P1 + TASK_P2);
      const res = runGuard(['exit', 'subagent-execute'], dir);
      assertExit(res, 0);
      assertOut(res, 'ALL CHECKS PASSED');
      assertNotOut(res, '在飞委托');

      // ①b 并行 × 零提交通过出口（AC-9）：parallel done 任务的留痕为「request 记 noCommit:true +
      //     result 回传无 commitHash 的零提交契约」⇒ 出口按该资格豁免缺 commitHash，不因并行维度
      //     而拦。判别力内建对照：同一并行任务去掉 request 的 noCommit 资格 ⇒ 必按缺 commitHash
      //     拦截——证明豁免由资格驱动，不是并行维度的恒真形态。
      const zeroParallelTask = '<task id="P01" status="done" parallel="true"><action>并行零提交</action>'
        + '<write_files>.specs/' + CHANGE_ID + '/P01-SUMMARY.md</write_files><verify>echo ok</verify></task>\n';
      const zeroParallelResult = (taskId) => ({
        result: {
          status: 'DONE', taskId, noCommit: true,
          completedChecks: ['required-skill:subagent-execute.flow-comet-dev'],
          redEvidence: { command: 'echo ok' },
          greenEvidence: { command: 'echo ok', output: 'ok' },
        },
      });
      const zeroParallel = { ...baseState('subagent-execute') };
      zeroParallel.evidence['subagent-execute'] = {
        summary: 'parallel zero-commit task collected',
        handoffRequests: { P01: { writeFiles: ['.specs/' + CHANGE_ID + '/P01-SUMMARY.md'], noCommit: true } },
        handoffResult: { P01: zeroParallelResult('P01') },
      };
      writeState(dir, zeroParallel);
      writeFile(dir, '.specs/' + CHANGE_ID + '/TASK.md', '# TASK\n\n' + zeroParallelTask);
      const zeroParallelExit = runGuard(['exit', 'subagent-execute'], dir);
      assertExit(zeroParallelExit, 0);
      assertNotOut(zeroParallelExit, '缺 commitHash');
      const unqualifiedParallel = JSON.parse(JSON.stringify(zeroParallel));
      delete unqualifiedParallel.evidence['subagent-execute'].handoffRequests.P01.noCommit;
      writeState(dir, unqualifiedParallel);
      const unqualifiedExit = runGuard(['exit', 'subagent-execute'], dir);
      assertExit(unqualifiedExit, 1);
      assertOut(unqualifiedExit, '缺 commitHash');

      // ② 在飞委托（有 request 无对应 result）⇒ 新 change BLOCKED，报文点名未收工任务并给恢复指引
      const inFlight = { ...baseState('subagent-execute') };
      inFlight.enteredNodes = ['subagent-execute'];
      inFlight.evidence['subagent-execute'] = {
        summary: 'delegated, one writer still running',
        handoffRequests: {
          P01: { writeFiles: ['src/p1.mjs'] },
          P03: { writeFiles: ['src/p3.mjs'] },
        },
        handoffResult: handoffFor(['P01']),
      };
      writeState(dir, inFlight);
      // 新 change 的声明标记：真实流程里协调者声明 / record 自动补写；夹具直接写 state，须补同一份事实
      // （否则先撞声明覆盖门，被测的「在飞委托」判据根本轮不到说话）。
      writeNodeDeclarationMarkers(dir, 'subagent-execute');
      const blocked = runGuard(['exit', 'subagent-execute'], dir);
      assertExit(blocked, 1);
      assertOut(blocked, '在飞委托');
      assertOut(blocked, '待写入者收工后重跑');
      assertOut(blocked, 'P03');
      assertNotOut(blocked, 'P01（');
      // ②b 同一形态（无任何新旧标记字段）⇒ 同判 BLOCKED（单轨，无渐进侧），指引仍在
      const inFlightOld = { ...inFlight };
      writeState(dir, inFlightOld);
      const warned = runGuard(['exit', 'subagent-execute'], dir);
      assertExit(warned, 1);
      assertOut(warned, 'BLOCKED');
      assertOut(warned, '在飞委托');
      assertOut(warned, '待写入者收工后重跑');
      // ③ 无该证据对象（从未进入委托节点）⇒ 零输出：判据不得在无证据形态下制造噪音
      const noEvidence = { ...baseState('subagent-execute') };
      noEvidence.evidence = {};
      writeState(dir, noEvidence);
      const silent = runGuard(['exit', 'subagent-execute'], dir);
      assertNotOut(silent, '在飞委托');
      assertNotOut(silent, '待写入者收工后重跑');

      // ②c 撤回通道（在飞委托族的 in-place 扩展）：被遗弃的 request 可经受支持接口撤回——撤回在
      //     **原记录**上加法式落留痕（withdrawnAt 时间戳 + withdrawnBy 来源），守卫按同一判据把已撤回
      //     的 request 移出在飞集合 ⇒ 出口放行；记录本身不删除（历史留痕），重新委托时撤回落痕转入
      //     previousWithdrawals 而非被静默丢弃。已撤回 = **终态**：重复撤回被拒、撤回后 result 被拒。
      //     判据要求留痕**两字段齐备**才成立（只写时间戳的手改形态仍按在飞处理——fail-closed）。
      //     反向构造：守卫不忽略已撤回的 request ⇒ ②c-3 必红；判据只看单一字段 ⇒ ②c-6 必红。
      const withdrawRequests = () => ({
        P01: { writeFiles: ['src/p1.mjs'] },
        P02: { writeFiles: ['src/p2.mjs'], requestedAt: '2026-10-07T00:00:00.000Z' },
      });
      const withdrawCase = { ...baseState('subagent-execute') };
      withdrawCase.enteredNodes = ['subagent-execute'];
      withdrawCase.evidence['subagent-execute'] = {
        summary: 'delegated, one request abandoned',
        handoffRequests: withdrawRequests(),
        handoffResult: handoffFor(['P01']),
      };
      writeState(dir, withdrawCase);
      writeNodeDeclarationMarkers(dir, 'subagent-execute');
      writeFile(dir, '.specs/' + CHANGE_ID + '/TASK.md', '# TASK\n\n' + TASK_P1 + TASK_P2);
      // 严格形态（newChange:true）下 done 任务须有对应 SUMMARY——补两份，使「撤回 ⇒ 出口放行」
      // 的断言落在**唯一**阻塞点（在飞委托）上，而不是被无关门禁干扰。
      writeFile(dir, '.specs/' + CHANGE_ID + '/P01-SUMMARY.md', strictSummary('P01'));
      writeFile(dir, '.specs/' + CHANGE_ID + '/P02-SUMMARY.md', strictSummary('P02'));
      // ②c-0 撤回前：P02 在飞 ⇒ 出口拦（撤回通道的必要性前提 + 恢复指引点名该命令）
      const beforeWithdraw = runGuard(['exit', 'subagent-execute'], dir);
      assertExit(beforeWithdraw, 1);
      assertOut(beforeWithdraw, 'P02');
      assertOut(beforeWithdraw, 'workflow-handoff.mjs withdraw');
      // ②c-0b 前置拒绝（适用面自洽）：P01 已收工（handoffResult 在场）⇒ 撤回被拒（非零退出 + 报文
      //       写清为何拒 + 恢复指引），且 state 字节零改写（不落留痕、不动既有 request / result——
      //       撤回的适用面是「在飞且被遗弃的 request」，与动作自述一致）。
      //       反向构造：把该前置拒绝去掉 ⇒「撤回已收工的委托」又变 exit 0，本格必红。
      const bytesBeforeCompletedWithdraw = readStateBytes(dir);
      const completedWithdraw = runHandoff(['withdraw', 'P01', '--by', 'user'], dir);
      assertExit(completedWithdraw, 1);
      assertOut(completedWithdraw, '已收工');
      assertOut(completedWithdraw, 'handoffResult 在场');
      assertOut(completedWithdraw, '撤回只适用于被遗弃的 request');
      assertOut(completedWithdraw, '恢复:');
      // ②c-0c 恢复句的可照抄性：命令是这条恢复路径唯一的可执行面，没有形态断言时退回裸脚本名 /
      //       <description> 占位（占位在 bash 里是输入重定向）不会被发现。期望值取命令文本的唯一
      //       装配，不另写一份字面路径——运行期换了装配，这里随之变红。
      assertOut(completedWithdraw, scriptCommand({
        scriptsDir: SCRIPTS_DIR, runRoot: dir, script: 'workflow-handoff.mjs', args: ['request', 'P01'],
      }));
      assertNotOut(completedWithdraw, '<description>');
      assertNotOut(completedWithdraw, 'HANDOFF WITHDRAW');
      assertStateBytesUnchanged(dir, bytesBeforeCompletedWithdraw, '撤回已收工的委托被拒');
      // ②c-1 真实 CLI 撤回：缺 --by 先被拒（留痕来源不可缺省）⇒ 补齐后撤回成功
      const noBy = runHandoff(['withdraw', 'P02'], dir);
      assertExit(noBy, 1);
      assertOut(noBy, '--by');
      const withdrawn = runHandoff(['withdraw', 'P02', '--by', 'coordinator', '--reason', '零提交复验失败后作废'], dir);
      assertExit(withdrawn, 0);
      assertOut(withdrawn, 'HANDOFF WITHDRAW: P02');
      assertOut(withdrawn, 'withdrawnAt=');
      // ②c-2 留痕在场且历史不删：撤回两字段齐备，原 request 字段（writeFiles / requestedAt）原样保留
      const stWithdrawn = JSON.parse(readStateBytes(dir));
      const p02Withdrawn = stWithdrawn.evidence['subagent-execute'].handoffRequests.P02;
      if (typeof p02Withdrawn.withdrawnAt !== 'string' || p02Withdrawn.withdrawnAt.trim() === '') {
        throw new Error('撤回应落 withdrawnAt 时间戳: ' + JSON.stringify(p02Withdrawn));
      }
      // 时间纪律：新写入路径走 time-utils 单一权威 ⇒ 标准形态为本地时间 + 显式偏移；裸 Z 形态
      // （自行拼接的产物）在此必红，且 298 的白名单代数会同时漂移（两条判据互相印证）。
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/.test(p02Withdrawn.withdrawnAt)) {
        throw new Error('withdrawnAt 应为标准形态（本地时间 + 显式偏移，走 time-utils 的 nowTimestamp）: '
          + JSON.stringify(p02Withdrawn.withdrawnAt));
      }
      if (Number.isNaN(timeUtilsModule.parseTimestamp(p02Withdrawn.withdrawnAt))) {
        throw new Error('withdrawnAt 应可被时间单一权威解析: ' + JSON.stringify(p02Withdrawn.withdrawnAt));
      }
      if (p02Withdrawn.withdrawnBy !== 'coordinator') {
        throw new Error('撤回应落 withdrawnBy 来源: ' + JSON.stringify(p02Withdrawn));
      }
      if (p02Withdrawn.withdrawReason !== '零提交复验失败后作废') {
        throw new Error('撤回原因应留痕: ' + JSON.stringify(p02Withdrawn));
      }
      if (!Array.isArray(p02Withdrawn.writeFiles) || p02Withdrawn.writeFiles[0] !== 'src/p2.mjs'
        || p02Withdrawn.requestedAt !== '2026-10-07T00:00:00.000Z') {
        throw new Error('撤回不得删除原 request 字段（writeFiles / requestedAt 应原样保留）: ' + JSON.stringify(p02Withdrawn));
      }
      // ②c-3 撤回后 ⇒ 出口放行（守卫忽略已撤回的 request；同一出口、同一 state 其余字段不变）
      const afterWithdraw = runGuard(['exit', 'subagent-execute'], dir);
      assertExit(afterWithdraw, 0);
      assertOut(afterWithdraw, 'ALL CHECKS PASSED');
      assertNotOut(afterWithdraw, '在飞委托');
      // ②c-4 终态之一：重复撤回被拒，且不改写既有留痕
      const withdrawAgain = runHandoff(['withdraw', 'P02', '--by', 'coordinator'], dir);
      assertExit(withdrawAgain, 1);
      assertOut(withdrawAgain, '终态');
      const stAfterAgain = JSON.parse(readStateBytes(dir));
      if (stAfterAgain.evidence['subagent-execute'].handoffRequests.P02.withdrawnAt !== p02Withdrawn.withdrawnAt) {
        throw new Error('重复撤回不得改写既有撤回留痕');
      }
      // ②c-5 终态之二：已撤回的 request 不再接受 result（撤回语义不被事后「复活」绕过）
      const resultAfterWithdraw = runHandoff(['result', 'P02', '{"commitHash":"deadbee","completedChecks":[]}'], dir);
      assertExit(resultAfterWithdraw, 1);
      assertOut(resultAfterWithdraw, '已撤回（终态）');
      // ②c-5b 同一恢复句的形态（与 ②c-0c 同一装配）：命令带真实脚本路径与任务号，无占位符。
      assertOut(resultAfterWithdraw, scriptCommand({
        scriptsDir: SCRIPTS_DIR, runRoot: dir, script: 'workflow-handoff.mjs', args: ['request', 'P02'],
      }));
      assertNotOut(resultAfterWithdraw, '<description>');
      // ②c-6 判据要求留痕两字段齐备：抽掉 withdrawnBy（手改形态）⇒ 重新计为在飞委托 ⇒ 出口回收
      const strippedWithdraw = JSON.parse(readStateBytes(dir));
      delete strippedWithdraw.evidence['subagent-execute'].handoffRequests.P02.withdrawnBy;
      writeState(dir, strippedWithdraw);
      const restripped = runGuard(['exit', 'subagent-execute'], dir);
      assertExit(restripped, 1);
      assertOut(restripped, '在飞委托');
      // ②c-7 撤回 → 重新委托：撤回落痕转入 previousWithdrawals，不被静默丢弃
      //     （先补回 ②c-6 抽掉的来源字段——那一抽是为验证判据要求两字段齐备，不是状态终态）
      strippedWithdraw.evidence['subagent-execute'].handoffRequests.P02.withdrawnBy = 'coordinator';
      writeState(dir, strippedWithdraw);
      writeFile(dir, '.specs/' + CHANGE_ID + '/.skill-loads/subagent-execute-flow-comet-dev.json',
        JSON.stringify({ node: 'subagent-execute', skill: 'flow-comet-dev', at: '2026-10-07T00:00:00.000Z' }, null, 2) + '\n');
      assertExit(runHandoff(['request', 'P02', '重新委托 P02', '--write-files', 'src/p2.mjs'], dir), 0);
      const stReRequest = JSON.parse(readStateBytes(dir));
      const p02ReRequested = stReRequest.evidence['subagent-execute'].handoffRequests.P02;
      if (p02ReRequested.withdrawnAt !== undefined) {
        throw new Error('重新委托应重置当前态（withdrawnAt 不得残留在当前字段）: ' + JSON.stringify(p02ReRequested));
      }
      if (!Array.isArray(p02ReRequested.previousWithdrawals) || p02ReRequested.previousWithdrawals.length !== 1
        || p02ReRequested.previousWithdrawals[0].withdrawnBy !== 'coordinator') {
        throw new Error('重新委托不得静默丢弃撤回落痕（应转入 previousWithdrawals）: ' + JSON.stringify(p02ReRequested));
      }
      // ②c-8 撤回只作用于已记录的 request：未知任务被拒、不新建记录
      const withdrawUnknown = runHandoff(['withdraw', 'P99', '--by', 'coordinator'], dir);
      assertExit(withdrawUnknown, 1);
      assertOut(withdrawUnknown, '无对应 request 记录');
      // ②c-9 前置拒绝的边界（与守卫同一把尺子）：handoffResult 的**显式 null 占位**读作未收工——
      //       守卫的两处消费方（在飞判据按 undefined / null，越俎代庖检测按 falsy）都把它读作
      //       「无结果」，故撤回仍可用，不给「出口拦 + 撤回拒」留下无出口的死角
      //       （真实链路：先 request，再落空占位，再撤回）。
      assertExit(runHandoff(['request', 'P03', '遗弃的在飞委托', '--write-files', 'src/p3.mjs'], dir), 0);
      const nullPlaceholderState = JSON.parse(readStateBytes(dir));
      nullPlaceholderState.evidence['subagent-execute'].handoffResult.P03 = null;
      writeState(dir, nullPlaceholderState);
      const nullPlaceholderWithdraw = runHandoff(['withdraw', 'P03', '--by', 'coordinator'], dir);
      assertExit(nullPlaceholderWithdraw, 0);
      assertOut(nullPlaceholderWithdraw, 'HANDOFF WITHDRAW: P03');

      // ④ 派遣留痕的静态锚（零新增 state 顶层字段）：留痕只允许落在既有嵌套字段
      //    evidence['subagent-execute'] 下——引擎脚本不得出现顶层留痕键赋值；受检面 = **引擎实现面**
      //（入口 ∪ `lib/**`，递归，由模块图派生——迁移到 `lib/` 的写盘路径不再掉出受检面）；
      //    顶层字段清单以状态字段校验器为单一来源（新增顶层字段必须先过校验器，否则本锚即红）。
      const engineSources = Object.fromEntries(engineScriptFiles()
        .map((script) => [script, fs.readFileSync(path.join(SCRIPTS_DIR, script), 'utf8')]));
      const traceShapeProblems = ({ scripts, handoff, schema }) => {
        const out = [];
        const topLevelTraceWriteRe = /\bstate\.(handoffRequests|handoffResult|delegationTrace|dispatchTrace|delegations)\b/;
        for (const [script, src] of Object.entries(scripts)) {
          const hit = src.match(topLevelTraceWriteRe);
          if (hit) {
            out.push(script + ' 出现留痕键的顶层形态「' + hit[0] + '」——留痕必须落在 evidence 嵌套字段（零新增 state 顶层字段）');
          }
        }
        if (!handoff.includes("state.evidence['subagent-execute'].handoffRequests")) {
          out.push('留痕未落在嵌套证据字段（既有同族形态）——顶层字段禁令的正面锚缺失');
        }
        const declaredFields = [...schema.matchAll(/\{ field: '([A-Za-z_$][\w$]*)'/g)].map((m) => m[1]);
        for (const traceKey of ['handoffRequests', 'handoffResult', 'delegationTrace', 'dispatchTrace']) {
          if (declaredFields.includes(traceKey)) {
            out.push('状态字段校验器声明了留痕顶层字段「' + traceKey + '」（应保持嵌套、零新增顶层字段）');
          }
        }
        const writtenTopLevel = [...handoff.matchAll(/\bstate\.([A-Za-z_$][\w$]*)\s*=/g)].map((m) => m[1]);
        const undeclared = [...new Set(writtenTopLevel)].filter((key) => !declaredFields.includes(key));
        if (undeclared.length > 0) {
          out.push('workflow-handoff.mjs 写入了未在状态字段校验器声明的顶层字段: ' + undeclared.join(', '));
        }
        return out;
      };
      const handoffSource = engineSources['workflow-handoff.mjs'];
      const schemaSource = engineSources['state-schema.mjs'];
      const traceSources = { scripts: engineSources, handoff: handoffSource, schema: schemaSource };
      for (const problem of traceShapeProblems(traceSources)) throw new Error(problem);
      // 反向构造（同一判据驱动）：逐项注入退化形态 ⇒ 必报（判据不恒真空过）。
      const traceProbes = [
        ['留痕键顶层赋值注入', {
          scripts: { ...engineSources, 'workflow-handoff.mjs': handoffSource + '\nstate.delegationTrace = {};\n' },
          handoff: handoffSource + '\nstate.delegationTrace = {};\n',
        }, '顶层形态'],
        ['嵌套落点改顶层', { handoff: handoffSource.replaceAll("state.evidence['subagent-execute'].handoffRequests", 'state.handoffRequests') }, '留痕未落在嵌套证据字段'],
        ['校验器声明留痕顶层字段', { schema: schemaSource.replace('export const STATE_FIELD_VALIDATORS = [', "export const STATE_FIELD_VALIDATORS = [\n  { field: 'delegationTrace', check: () => true },") }, '声明了留痕顶层字段'],
        ['未声明顶层字段写入', { handoff: handoffSource + '\nstate.undeclaredProbe = 1;\n' }, '未在状态字段校验器声明'],
      ];
      for (const [probeLabel, override, expected] of traceProbes) {
        const probed = { ...traceSources, ...override };
        if (!traceShapeProblems(probed).some((p) => p.includes(expected))) {
          throw new Error('反向构造判别力缺失（' + probeLabel + ' 未被判违规）');
        }
      }
    },
  },

  // 16: entry execute——未 commit 工件存在（git 仓库）→ WORKTREE WARN 不 BLOCK
  {
    name: '16 entry execute：未 commit 工件 → WORKTREE WARN',
    run: (dir) => {
      execFileSync('git', ['init', '-q'], { cwd: dir, stdio: 'ignore' });
      const st = baseState('execute');
      writeState(dir, st);
      writeFile(dir, '.specs/' + CHANGE_ID + '/CHANGE.md', '# CHANGE\n\n## Why\n');
      const res = runGuard(['entry', 'execute'], dir);
      assertExit(res, 0);
      assertOut(res, 'WORKTREE WARN');
    },
  },

  // 17: entry execute——PROGRESS.md 存在 → WARNING（清窗恢复产物）
  {
    name: '17 entry execute：PROGRESS.md 存在 → WARNING',
    run: (dir) => {
      const st = baseState('execute');
      writeState(dir, st);
      writeFile(dir, '.specs/' + CHANGE_ID + '/PROGRESS.md', '# PROGRESS\n\n已排除方案: 无\n');
      const res = runGuard(['entry', 'execute'], dir);
      assertExit(res, 0);
      assertOut(res, 'PROGRESS.md 存在');
    },
  },

  // ---------- 分组场景（分支校验 + 追加位置检测） ----------

  // 18: entry archive 分支校验 BLOCKED（branchMode=true + activeChange + 当前分支非 change/<id>）
  // 注意：需初始 commit——unborn HEAD 下 git rev-parse --abbrev-ref HEAD 失败（按规格"失败跳过"不触发校验）
  {
    name: '18 entry archive BLOCKED：分支不是 change/<id>（branchMode）',
    run: (dir) => {
      execFileSync('git', ['init', '-q'], { cwd: dir, stdio: 'ignore' });
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--allow-empty', '-m', 'init'], { cwd: dir, stdio: 'ignore' });
      const st = baseState('archive');
      st.branchMode = true;
      writeState(dir, st);
      const res = runGuard(['entry', 'archive'], dir);
      assertExit(res, 1);
      assertOut(res, 'BLOCKED');
      assertOut(res, '归档必须在 change/' + CHANGE_ID + ' 分支上进行');
    },
  },

  // 19: entry archive 通过（当前分支 change/<id>）
  {
    name: '19 entry archive 通过：当前分支 change/<id>',
    run: (dir) => {
      execFileSync('git', ['init', '-q'], { cwd: dir, stdio: 'ignore' });
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--allow-empty', '-m', 'init'], { cwd: dir, stdio: 'ignore' });
      execFileSync('git', ['checkout', '-b', 'change/' + CHANGE_ID], { cwd: dir, stdio: 'ignore' });
      const st = baseState('archive');
      st.branchMode = true;
      writeState(dir, st);
      const res = runGuard(['entry', 'archive'], dir);
      assertExit(res, 0);
      assertOut(res, 'ENTRY OK: archive');
    },
  },

  // 20: exit open——CONTEXT.md 孤立追加段 → BLOCKED（结构段必须在场，单一等级）
  {
    name: '20 exit open BLOCKED：CONTEXT.md 孤立追加段',
    run: (dir) => {
      const st = baseState('open');
      st.evidence.open = { summary: 'intake complete' };
      writeState(dir, st);
      writeFile(dir, '.specs/' + CHANGE_ID + '/CHANGE.md', intakeChangeText());
      writeFile(dir, '.specs/' + CHANGE_ID + '/REQUIREMENT.md', intakeRequirementText());
      writeFile(dir, '.specs/CONTEXT.md', '# CONTEXT\n\n## 术语（test-change 追加）\n\n某术语\n');
      const res = runGuard(['exit', 'open'], dir);
      assertExit(res, 1);
      assertOut(res, 'BLOCKED: CONTEXT.md 检测到孤立追加段');
    },
  },

  // 21: exit verify——LESSONS.md 条目编号乱序 → WARN 不 BLOCK；verify 命令 timeout 可配置：
  // ① 缺省 timeout（无 env）下耗时命令通过（缺省保持大值）；② env
  // FLOW_COMET_VERIFY_TIMEOUT_MS 覆盖生效——设小值后同耗时命令超时 BLOCK；预算解析本身是纯函数，
  // 四形态（缺省 / env 覆盖 / 非数字 / 0）逐个对返回值断言。超时支与失败支是两种报文：超时说明
  // 实际预算与 env 名，失败说明实际退出码，两支互不混用措辞。同一 change 第 4 次失败必须先打印
  // 诊断再打印决策行（先给事实、再给选择）。同场景 in-place 扩展
  // AC 覆盖判据（verify 出口）：全覆盖通过 / 漏一条点名 BLOCK / 多条全点名 / 旧 change 只 WARN /
  // 两种书写形态与编号后缀归并 / 模板段名不含关键词时回落到与入口同一份基准 / 「判不了」按成因二分
  // （载体缺席 = 文件 / 模板根本不在 → 显式未校验且不改退出码；工件内容不可判 = 承载段被删掉或清单
  // 读不出 → 新 change BLOCKED、旧 change WARN 计数）。
  {
    name: '21 exit verify WARN：LESSONS.md 编号乱序 + verify timeout env 覆盖 + AC 覆盖（新 change BLOCK / 旧 change WARN / 判不了按成因二分）',
    run: async (dir) => {
      writeFile(dir, '.specs/' + CHANGE_ID + '/REQUIREMENT.md', intakeRequirementText());
      writeNodeDeclarationMarkers(dir, 'verify');
      const st = baseState('verify');
      st.evidence.verify = { summary: 'verified' };
      writeState(dir, st);
      writeFile(dir, '.specs/' + CHANGE_ID + '/TEST.md', '# TEST\n\n## 验证命令\n\n```bash\nnode -e "1"\n```\n');
      writeFile(dir, '.specs/' + CHANGE_ID + '/UAT.md', '# UAT\n\n通过\n');
      writeFile(dir, '.specs/LESSONS.md', '# LESSONS\n\n## 条目区\n\n### L-002: b\n### L-001: a\n');
      const res = runGuard(['exit', 'verify'], dir);
      assertExit(res, 1);
      assertOut(res, 'BLOCKED: LESSONS.md 条目编号乱序');
      // 子断言:无区外条目时不得打印"条目在条目区外"WARN(误报修复——修复前
      // console.error 在 if(outside) 之外无条件执行,每次 exit 都刷一条空 WARN)
      assertNotOut(res, '条目在条目区外');
      // 子断言（围栏分段）：两个乱序条目之间隔着**围栏示例里的** `## ` 标题——围栏里的标题不开
      // 新段，两个条目因此仍在同一段，乱序必须照样判出。旧实现按任意 `^##` 行分段：示例行把
      // 一段切成两段，「同段内递增」这条判据的同段条件不成立，乱序被静默放过（假绿）。
      writeFile(dir, '.specs/LESSONS.md', '# LESSONS\n\n## 条目区\n\n### L-002: b\n\n'
        + '```md\n## 写法样例（围栏内的标题不结束条目区）\n```\n\n### L-001: a\n');
      const resFencedOrder = runGuard(['exit', 'verify'], dir);
      assertExit(resFencedOrder, 1);
      assertOut(resFencedOrder, 'BLOCKED: LESSONS.md 条目编号乱序');
      // 复位：后续子断言要求出口通过 → LESSONS 回到有序形态（编号升序）
      writeFile(dir, '.specs/LESSONS.md', '# LESSONS\n\n## 条目区\n\n### L-001: a\n### L-002: b\n');
      // 子断言:## 验证命令 段标题带括号后缀(与 ## 自检方法 段括号后缀兼容风格一致)不误 BLOCK
      writeFile(dir, '.specs/' + CHANGE_ID + '/TEST.md', '# TEST\n\n## 验证命令（必填 · exit verify 真实执行）\n\n```bash\nnode -e "1"\n```\n');
      const resBracket = runGuard(['exit', 'verify'], dir);
      assertExit(resBracket, 0);
      assertOut(resBracket, 'ALL CHECKS PASSED');
      // 子断言:归档判定按 <日期>-<本 change> 精确形态。诱饵 = 名字以 -<本 change> 结尾的别的 change
      // 归档目录：本 change 并未归档，复核命令必须真实执行（副作用文件即执行证据）。修复前后缀匹配
      // 把本 change 判成「已归档」，整个验证命令被跳过——那是放行口，不是显示问题。
      const ranByDecoy = path.join(dir, 'archive-decoy-ran.txt');
      writeFile(dir, '.specs/' + CHANGE_ID + '/TEST.md', '# TEST\n\n## 验证命令\n\n' +
        '```bash\nnode -e "require(\'fs\').writeFileSync(\'archive-decoy-ran.txt\',\'RAN\')"\n```\n');
      writeFile(dir, '.specs/archive/2026-10-20-other-' + CHANGE_ID + '/CHANGE.md', '# CHANGE\n\n## Why\n\n诱饵。\n');
      fs.rmSync(ranByDecoy, { force: true });
      const resDecoyArchive = runGuard(['exit', 'verify'], dir);
      assertExit(resDecoyArchive, 0);
      if (!fs.existsSync(ranByDecoy)) {
        throw new Error('同后缀诱饵归档不得把本 change 判成已归档：验证命令必须真实执行（副作用文件缺失）');
      }
      // 反向构造（同一判据 + 单变量）：真正的归档目录（<日期>-<本 change>）在场时豁免仍生效——命令
      // 一旦被执行就会以 3 退出。精确化不得把「归档 change 免跑验证命令」一并收紧掉。
      const ranByArchive = path.join(dir, 'archive-real-ran.txt');
      fs.rmSync(path.join(dir, '.specs', 'archive', '2026-10-20-other-' + CHANGE_ID), { recursive: true, force: true });
      writeFile(dir, '.specs/archive/2026-10-20-' + CHANGE_ID + '/CHANGE.md', '# CHANGE\n\n## Why\n\n已归档。\n');
      writeFile(dir, '.specs/' + CHANGE_ID + '/TEST.md', '# TEST\n\n## 验证命令\n\n' +
        '```bash\nnode -e "require(\'fs\').writeFileSync(\'archive-real-ran.txt\',\'RAN\'); process.exit(3)"\n```\n');
      fs.rmSync(ranByArchive, { force: true });
      const resRealArchive = runGuard(['exit', 'verify'], dir);
      assertExit(resRealArchive, 0);
      if (fs.existsSync(ranByArchive)) {
        throw new Error('真正的归档 change 仍须豁免真实跑验证命令（反向构造：豁免被误收紧）');
      }
      // 复位：归档目录撤掉、TEST.md 回到快速通过的形态，后续 timeout 断言按原样执行
      fs.rmSync(path.join(dir, '.specs', 'archive'), { recursive: true, force: true });
      // 预算解析是纯函数（返回毫秒数），四形态直接对返回值断言：缺省 900000 / env 覆盖 / 非数字
      // 回落缺省 / '0' 也回落缺省（0 不是「不限时」——按 0 去 spawn 等于每次 verify 都当场超时）。
      // 同一个数既是超时门的上限，也是超时支报文里回显的那个预算。
      const { resolveVerifyTimeoutBudget } = await import('../lib/guard-evidence-gates.mjs');
      assertEqual(resolveVerifyTimeoutBudget({}), 900000, '默认预算应为 900000ms');
      assertEqual(resolveVerifyTimeoutBudget({ FLOW_COMET_VERIFY_TIMEOUT_MS: '500' }), 500, '环境变量应覆盖默认预算');
      assertEqual(resolveVerifyTimeoutBudget({ FLOW_COMET_VERIFY_TIMEOUT_MS: 'abc' }), 900000, '非数字应回落默认预算');
      assertEqual(resolveVerifyTimeoutBudget({ FLOW_COMET_VERIFY_TIMEOUT_MS: '0' }), 900000, '0 应回落默认预算');
      // ① 缺省 timeout（未设 env）保持大值：1.5s 耗时命令通过（若缺省被误改小 → 超时 RED）
      writeFile(dir, '.specs/' + CHANGE_ID + '/TEST.md', '# TEST\n\n## 验证命令\n\n```bash\nnode -e "setTimeout(()=>{}, 1500)"\n```\n');
      const resDefault = runGuard(['exit', 'verify'], dir);
      assertExit(resDefault, 0);
      assertOut(resDefault, 'ALL CHECKS PASSED');
      // ② env 覆盖生效：FLOW_COMET_VERIFY_TIMEOUT_MS=500 时 1.5s 命令超时 → BLOCKED
      // （不设 env 时同命令走缺省大值会通过——env 覆盖被忽略即 RED）
      writeFile(dir, '.specs/' + CHANGE_ID + '/TEST.md', '# TEST\n\n## 验证命令\n\n```bash\nnode -e "setTimeout(()=>{}, 1500)"\n```\n');
      const resEnv = runGuard(['exit', 'verify'], dir, { FLOW_COMET_VERIFY_TIMEOUT_MS: '500' });
      // 超时 kill 的 cmd 孙进程（node）孤儿化后短暂存活，其 cwd 锁定场景目录
      // （Windows：父 cmd 被杀、孙进程继续跑完自身定时器）——在断言前同步等待其
      // 自然退出，避免场景收尾 rmSync 因目录被占用而失败（EPERM/EBUSY）
      execFileSync(process.execPath, ['-e', 'setTimeout(()=>{}, 2000)']);
      assertExit(resEnv, 1);
      assertOut(resEnv, 'verify 超时');
      assertOut(resEnv, '500ms');
      assertOut(resEnv, 'FLOW_COMET_VERIFY_TIMEOUT_MS=');
      assertOut(resEnv, '子进程可能仍在运行');
      assertNotOut(resEnv, 'verify 命令失败');
      // 子断言:失败计数按 change 写入(guard 侧递增语义)
      const stFail = JSON.parse(fs.readFileSync(path.join(dir, '.flow-comet', 'flow-comet-state.json'), 'utf8'));
      if (!stFail.verifyFailuresByChange || stFail.verifyFailuresByChange[CHANGE_ID] !== 1) {
        throw new Error('exit verify 失败计数未按 change 写入: ' + JSON.stringify(stFail.verifyFailuresByChange));
      }
      // 子断言:再次失败递增(2/3);随后同一 change 连跑到第 4 次（失败支报文 + 先诊断后决策），
      // 最后由快速命令 exit --apply 成功清零当前 change
      const resEnv2 = runGuard(['exit', 'verify'], dir, { FLOW_COMET_VERIFY_TIMEOUT_MS: '500' });
      execFileSync(process.execPath, ['-e', 'setTimeout(()=>{}, 2000)']);
      assertExit(resEnv2, 1);
      const stFail2 = JSON.parse(fs.readFileSync(path.join(dir, '.flow-comet', 'flow-comet-state.json'), 'utf8'));
      if (!stFail2.verifyFailuresByChange || stFail2.verifyFailuresByChange[CHANGE_ID] !== 2) {
        throw new Error('exit verify 失败计数未递增: ' + JSON.stringify(stFail2.verifyFailuresByChange));
      }
      // ③ 失败支报文：命令自身非零退出（不是超时）时，报文说「失败」+ 实际退出码；两支措辞互不
      //    混用——失败支里出现 timeout 词面就是把两种事实搅成一种。显式给大预算，避免误判成超时。
      writeFile(dir, '.specs/' + CHANGE_ID + '/TEST.md', '# TEST\n\n## 验证命令\n\n```bash\nnode -e "process.exit(3)"\n```\n');
      const resFail = runGuard(['exit', 'verify'], dir, { FLOW_COMET_VERIFY_TIMEOUT_MS: '900000' });
      assertExit(resFail, 1);
      assertOut(resFail, 'verify 命令失败');
      assertOut(resFail, 'exit 3');
      assertNotOut(resFail, 'timeout');
      assertNotOut(resFail, 'Timeout');
      // ④ 第 4 次失败（计数此时为 3）：诊断与决策行都在场，且诊断在前——先给事实、再给选择。
      const res4 = runGuard(['exit', 'verify'], dir, { FLOW_COMET_VERIFY_TIMEOUT_MS: '900000' });
      assertExit(res4, 1);
      assertOut(res4, 'verify 命令失败'); // 诊断必须在场
      assertOut(res4, '已失败 4 次'); // 决策行仍在
      const iDiag = res4.output.indexOf('verify 命令失败');
      const iDecide = res4.output.indexOf('已失败 4 次');
      assertTrue(iDiag >= 0 && iDecide >= 0 && iDiag < iDecide, '第 4 次失败必须先打印诊断再打印决策行');
      // ENOBUFS：输出超过捕获上限的 spawn 错误不得被当成超时（加预算治不了缓冲上限）
      writeFile(dir, '.specs/' + CHANGE_ID + '/TEST.md', '# TEST\n\n## 验证命令\n\n' +
        '```bash\nnode -e "process.stdout.write(Buffer.alloc(2*1024*1024, 97))"\n```\n');
      const resBuf = runGuard(['exit', 'verify'], dir, { FLOW_COMET_VERIFY_TIMEOUT_MS: '900000' });
      assertExit(resBuf, 1);
      assertOut(resBuf, 'ENOBUFS');
      assertNotOut(resBuf, 'verify 超时');
      writeFile(dir, '.specs/' + CHANGE_ID + '/TEST.md', '# TEST\n\n## 验证命令\n\n```bash\nnode -e "1"\n```\n');
      // AC-5 隔离：verify 成功只清 verify 计数，不得清 Fix 归位轮次（预置计数，成功出口后核对）
      const stBeforePass = JSON.parse(fs.readFileSync(path.join(dir, '.flow-comet', 'flow-comet-state.json'), 'utf8'));
      stBeforePass.fixRoundsByChange = { ...(stBeforePass.fixRoundsByChange || {}), [CHANGE_ID]: 2 };
      fs.writeFileSync(path.join(dir, '.flow-comet', 'flow-comet-state.json'), JSON.stringify(stBeforePass, null, 2) + '\n');
      const resPass = runGuard(['exit', 'verify', '--apply'], dir);
      assertExit(resPass, 0);
      const stPass = JSON.parse(fs.readFileSync(path.join(dir, '.flow-comet', 'flow-comet-state.json'), 'utf8'));
      if (!stPass.verifyFailuresByChange || stPass.verifyFailuresByChange[CHANGE_ID] !== 0) {
        throw new Error('exit verify 成功未清零当前 change 计数: ' + JSON.stringify(stPass.verifyFailuresByChange));
      }
      if (stPass.fixRoundsByChange?.[CHANGE_ID] !== 2) {
        throw new Error('exit verify 成功不得清 Fix 归位轮次（计数隔离）: '
          + JSON.stringify(stPass.fixRoundsByChange));
      }
      // ===== AC 覆盖（verify 出口）：判据在 lib/ac-coverage.mjs（纯判定），此处只验分级与报文 =====
      // 夹具自带 REQUIREMENT / TEST 模板（段名由骨架派生）；新 change BLOCKED / 旧 change WARN。
      // 反向构造：把该判据从 verify 出口链里摘掉 ⇒ ②③ 回到 exit 0（缺覆盖被静默放过），① 的
      // 「无缺覆盖输出」也失去判别力（它只证明「不误报」，负例才证明「报得出」）。
      writeFile(dir, 'flow-kit/templates/REQUIREMENT.md',
        '# REQUIREMENT 模板\n\n## 用户故事（User Story）\n## 验收准则（AC）\n## 非功能性需求\n');
      writeFile(dir, 'flow-kit/templates/TEST.md', '# TEST 模板\n\n## 第 1 轮 · 功能测试\n');
      // 本块用 newChange 夹具（AC-6 要求新 change 必拦），故 LESSONS 必须回到有序形态——编号乱序的
      // 新 change 会被 LESSONS 区门禁先拦（该判据由本场景前半段覆盖，不是本块被测面）。
      writeFile(dir, '.specs/LESSONS.md', '# LESSONS\n\n## 条目区\n\n### L-001: a\n### L-002: b\n');
      const acCriteria = (ids) => ids
        .map((id) => '### ' + id + ' · 夹具准则\n\n- **Given** 夹具前置\n- **When** 夹具动作\n- **Then** 夹具结果')
        .join('\n\n');
      // acceptanceBody = 「验收准则（AC）」段的正文（两种书写形态与同行多编号都由它构造）
      const acRequirement = (acceptanceBody) => [
        '# REQUIREMENT: AC 覆盖夹具',
        '',
        '- **Change ID**: ' + CHANGE_ID,
        '- **关联**: `@.specs/' + CHANGE_ID + '/REQUIREMENT.md`',
        '',
        '## 用户故事',
        '',
        '- **US-1**：作为执行者，我想让 AC 覆盖判据有夹具。',
        '',
        '## 验收准则（AC）',
        '',
        acceptanceBody,
        '',
        '## 非功能性需求',
        '',
        '- **性能**: 无',
        '',
      ].join('\n');
      const acTest = (coveredIds) => [
        '# TEST: AC 覆盖夹具',
        '',
        '- **Change ID**: ' + CHANGE_ID,
        '- **关联**: `@.specs/' + CHANGE_ID + '/REQUIREMENT.md`',
        '- **项目类型**: CLI',
        '',
        '## 第 1 轮 · 功能测试',
        '',
        '### 1.1 测试矩阵（AC → 用例）',
        '',
        '| AC | 类型 | 用例文件 / UAT | 状态 |',
        '|---|---|---|---|',
        coveredIds.length > 0
          ? coveredIds.map((id) => '| ' + id + ' | unit | guard-self-test.mjs | ✅ |').join('\n')
          : '| — | — | 夹具无覆盖行 | — |',
        '',
        // 「第 1 轮」段的其余结构子段按登记表登记名在场（父段在场时子段必须在场——本判据不是被测面，
        // 故夹具按段形补齐，只让 1.1 的行数变化。）
        '### 1.2 UAT 脚本',
        '',
        '- 夹具：见 UAT.md。',
        '',
        '### 1.3 覆盖率',
        '',
        '- 夹具：不适用。',
        '',
        '### 1.4 边界 / 错误路径用例',
        '',
        '- 夹具：不适用。',
        '',
        '### 1.5 测试质量自检（6 维测试衰退风险）',
        '',
        '- 夹具：不适用。',
        '',
        '### 1.6 测试质量记事（backlog）',
        '',
        '- 夹具：无。',
        '',
        '## 验证命令',
        '',
        '```bash',
        'node -e "1"',
        '```',
        '',
      ].join('\n');
      const acState = (isNew) => {
        const st = { ...baseState('verify'), evidence: { verify: { summary: 'verified' } } };
        if (isNew) {
          st.enteredNodes = ['verify'];
        }
        return st;
      };
      const acWrite = (acceptanceBody, coveredIds, isNew) => {
        writeFile(dir, '.specs/' + CHANGE_ID + '/REQUIREMENT.md', acRequirement(acceptanceBody));
        writeFile(dir, '.specs/' + CHANGE_ID + '/TEST.md', acTest(coveredIds));
        writeState(dir, acState(isNew));
        // 声明标记（单轨：任何 change 出口都要求声明；夹具直接写 state，故由夹具补同一份事实）
        writeNodeDeclarationMarkers(dir, 'verify');
      };
      // 缺覆盖报文的首行（明细只在这一行，断言按它取编号清单——正文别处的编号不算点名）
      const acMissingLine = (res) => (res.output.match(/缺 AC 覆盖[^\n]*/u) ?? [''])[0];
      // ① 全量覆盖 → 通过（判据不产生输出：缺覆盖报文与「未校验」都不出现）
      acWrite(acCriteria(['AC-1', 'AC-2']), ['AC-1', 'AC-2'], true);
      const acCovered = runGuard(['exit', 'verify'], dir);
      assertExit(acCovered, 0);
      assertOut(acCovered, 'ALL CHECKS PASSED');
      assertNotOut(acCovered, '缺 AC 覆盖');
      assertNotOut(acCovered, 'AC 覆盖判据无法执行');
      // 「判据真的判过」= AC 覆盖自己那两行一句都不出现（其它门禁的「未校验（模板缺失）」是别的事实，
      // 按 AC 判据的专有措辞断言，不拿泛化的「未校验」当判据）
      assertNotOut(acCovered, 'AC 覆盖判据跳过');
      // ② 漏一条 → verify 出口 BLOCKED：报文点名该编号 + 「在 1.1 矩阵补行」的恢复指引
      acWrite(acCriteria(['AC-1', 'AC-2', 'AC-3']), ['AC-1', 'AC-2'], true);
      const acBlocked = runGuard(['exit', 'verify'], dir);
      assertExit(acBlocked, 1);
      assertOut(acBlocked, 'BLOCKED');
      assertOut(acBlocked, '缺 AC 覆盖');
      assertTrue(acMissingLine(acBlocked).includes('AC-3'),
        '缺失清单应点名 AC-3，实际: ' + acMissingLine(acBlocked));
      assertTrue(!/AC-1|AC-2/u.test(acMissingLine(acBlocked)),
        '缺失清单不得点名已覆盖的 AC-1 / AC-2，实际: ' + acMissingLine(acBlocked));
      assertOut(acBlocked, '在 TEST.md 的 1.1 测试矩阵为这些 AC 补行');
      // ②b 补齐后通过（单变量反向构造：只有矩阵行变了）
      acWrite(acCriteria(['AC-1', 'AC-2', 'AC-3']), ['AC-1', 'AC-2', 'AC-3'], true);
      const acFixed = runGuard(['exit', 'verify'], dir);
      assertExit(acFixed, 0);
      assertNotOut(acFixed, '缺 AC 覆盖');
      // ③ 多条缺失 → 全部点名（按 REQUIREMENT 出现顺序，报告稳定可对照）
      acWrite(acCriteria(['AC-1', 'AC-2', 'AC-3', 'AC-4']), ['AC-1'], true);
      const acMulti = runGuard(['exit', 'verify'], dir);
      assertExit(acMulti, 1);
      assertTrue(acMissingLine(acMulti).includes('AC-2、AC-3、AC-4'),
        '多条缺失应全部点名（按 REQUIREMENT 顺序），实际: ' + acMissingLine(acMulti));
      // ④ 「不可判」按成因二分之一——**工件内容不可判**：REQUIREMENT 有验收准则却没有任何 AC 编号。
      //    验收段在场（载体不缺席）而清单读不出来，不是「判过且通过」：新 change BLOCKED，恢复指引是
      //    「给编号」（没有编号就没有可对账的清单，补矩阵行不是这一支的出路）。
      acWrite('- 本段只写散文、不含任何编号（构造「有验收准则却没 AC 编号」形态）。', ['AC-1'], true);
      const acNoIds = runGuard(['exit', 'verify'], dir);
      assertExit(acNoIds, 1);
      assertOut(acNoIds, 'BLOCKED: AC 覆盖判据无法执行');
      assertOut(acNoIds, '没有 AC-N 编号');
      assertOut(acNoIds, '给验收准则的每条准则编号');
      assertNotOut(acNoIds, '缺 AC 覆盖');
      assertNotOut(acNoIds, '未校验（REQUIREMENT 无 AC 编号）');
      // ④b 旧状态带 newChange 字段：同一形态同判 BLOCKED（字段只被忽略，无「旧 change 渐进」侧）
      acWrite('- 本段只写散文、不含任何编号。', ['AC-1'], false);
      const acNoIdsOld = runGuard(['exit', 'verify'], dir);
      assertExit(acNoIdsOld, 1);
      assertOut(acNoIdsOld, 'BLOCKED: AC 覆盖判据无法执行');
      assertOut(acNoIdsOld, '没有 AC-N 编号');
      // ⑤ TEST.md 缺席 → 与 REQUIREMENT 缺席同口径：**内容不可判**（载体文件被删，新 change
      //    BLOCKED），不是「未校验」放行。链序同源：AC 覆盖判据排在「## 验证命令」门之前，
      //    它一旦拦下，命令门就不会在本次出口说话——「没有清单」是更靠前的那一环。
      acWrite(acCriteria(['AC-1']), ['AC-1'], true);
      fs.rmSync(path.join(dir, '.specs', CHANGE_ID, 'TEST.md'), { force: true });
      const acNoTest = runGuard(['exit', 'verify'], dir);
      assertExit(acNoTest, 1);
      assertOut(acNoTest, 'BLOCKED: AC 覆盖判据无法执行');
      assertOut(acNoTest, '没有 TEST.md');
      assertOut(acNoTest, '恢复: 补回 TEST.md');
      assertNotOut(acNoTest, '未校验（TEST.md 缺席）');
      assertNotOut(acNoTest, '缺 AC 覆盖');
      // 命令门自身另有断言（系统测试集 H6 的缺段格）；此处钉的是链序：AC 判据在它之前发言。
      assertNotOut(acNoTest, 'BLOCKED: TEST.md 需声明 ## 验证命令 段');
      // ⑥ 无字段状态同输入 → 同判 BLOCKED（单轨：缺覆盖一律拦，报文点名缺失编号）
      acWrite(acCriteria(['AC-1', 'AC-2']), ['AC-1'], false);
      const acOldChange = runGuard(['exit', 'verify'], dir);
      assertExit(acOldChange, 1);
      assertOut(acOldChange, 'BLOCKED');
      assertOut(acOldChange, '缺 AC 覆盖');
      assertTrue(acMissingLine(acOldChange).includes('AC-2'),
        '缺覆盖清单应点名缺失编号，实际: ' + acMissingLine(acOldChange));
      // ⑦ 书写形态与编号词法：'### AC-N · 标题' 与 '- AC-N: 说明' 两种写法同样解析，同一行的多个编号
      // 全部收集；'AC-2a' 这类后缀没有自己的编号，归并到 AC-2（不因后缀漏判）。夹具里 AC-4 只在
      // REQUIREMENT 出现、矩阵无对应行 → 只有它缺。段内围栏里的 '## …' 示例不结束本段（围栏内标题
      // 若被当成段边界，段被截断 → AC-2..AC-4 读不到 → 判据静默变绿）。
      acWrite([
        '### AC-1 · 标题形态',
        '',
        '- **Given** 前置',
        '- **When** 动作',
        '- **Then** 结果',
        '',
        '```markdown',
        '## 示例：围栏内的二级标题不结束本段',
        '```',
        '',
        '- AC-2: 列表形态（与标题形态同段混排）',
        '- AC-3、AC-4: 同一行两个编号',
      ].join('\n'), ['AC-1', 'AC-2a'], true);
      const acMixed = runGuard(['exit', 'verify'], dir);
      assertExit(acMixed, 1);
      assertTrue(acMissingLine(acMixed).includes('AC-3、AC-4'),
        '混排写法 + 同行多编号应被解析（后缀归并后只剩 AC-3 / AC-4 缺），实际: ' + acMissingLine(acMixed));
      assertTrue(!/AC-1|AC-2/u.test(acMissingLine(acMixed)),
        'AC-1（标题写法）与 AC-2a（后缀归并到 AC-2）都算已覆盖，实际: ' + acMissingLine(acMixed));
      // ⑧ 「不可判」按成因二分之二——**工件内容不可判**：第 1 轮整段写 N/A（1.1 矩阵段随之不在）而
      //    AC 存在。TEST.md 在场、模板在场，缺的是清单本身 → 新 change BLOCKED，恢复指引是「补 1.1
      //    矩阵段」；旧实现把它当「未校验」放行（把一段 N/A 读成「无从判断」）。
      acWrite(acCriteria(['AC-1', 'AC-2']), ['AC-1'], true);
      writeFile(dir, '.specs/' + CHANGE_ID + '/TEST.md',
        acTest(['AC-1']).replace(/### 1\.1[\s\S]*?(?=## 验证命令)/u, 'N/A\n\n'));
      const acRoundNa = runGuard(['exit', 'verify'], dir);
      assertExit(acRoundNa, 1);
      assertOut(acRoundNa, 'BLOCKED: AC 覆盖判据无法执行');
      assertOut(acRoundNa, '整段写 N/A 就是这一形态');
      assertOut(acRoundNa, '补 1.1 测试矩阵段');
      assertNotOut(acRoundNa, '未校验（TEST.md 无 1.1 测试矩阵段）');
      // ⑨ 「不可判」的另一半——**载体缺席**（模板整份不在）：段名无从派生，判据没有可判对象 → 打印
      //    「未校验」并放行，退出码不因该判据改变（其余判据照常，此处全绿）。
      fs.rmSync(path.join(dir, 'flow-kit', 'templates', 'REQUIREMENT.md'), { force: true });
      fs.rmSync(path.join(dir, 'flow-kit', 'templates', 'TEST.md'), { force: true });
      acWrite(acCriteria(['AC-1']), ['AC-1'], true);
      const acNoTemplate = runGuard(['exit', 'verify'], dir);
      assertExit(acNoTemplate, 0);
      assertOut(acNoTemplate, '未校验（模板缺席（段名无从派生））');
      assertNotOut(acNoTemplate, 'AC 覆盖判据无法执行');
      assertOut(acNoTemplate, 'ALL CHECKS PASSED');
      // ⑩ 承载段缺席（**文件与模板都在场**，只有验收准则段被删掉）→ 内容不可判，不是「载体缺席」：
      //    「未校验」只对文件 / 模板根本不在的形态开放，作者自己能删掉的段不能换到放行口。新 change
      //    BLOCKED，且恢复指引必须能照做（补回 `## 验收准则（AC）` 段并给每条 AC 编号）。
      writeFile(dir, 'flow-kit/templates/REQUIREMENT.md',
        '# REQUIREMENT 模板\n\n## 用户故事（User Story）\n## 验收准则（AC）\n## 非功能性需求\n');
      writeFile(dir, 'flow-kit/templates/TEST.md', '# TEST 模板\n\n## 第 1 轮 · 功能测试\n');
      const requirementWithoutAcceptance = () => [
        '# REQUIREMENT: AC 覆盖夹具',
        '',
        '- **Change ID**: ' + CHANGE_ID,
        '',
        '## 用户故事',
        '',
        '- **US-1**：作为执行者，我想让 AC 覆盖判据有夹具。',
        '',
        '## 非功能性需求',
        '',
        '- **性能**: 无',
        '',
      ].join('\n');
      writeFile(dir, '.specs/' + CHANGE_ID + '/REQUIREMENT.md', requirementWithoutAcceptance());
      const acNoAcceptanceSection = runGuard(['exit', 'verify'], dir);
      assertExit(acNoAcceptanceSection, 1);
      assertOut(acNoAcceptanceSection, 'BLOCKED: AC 覆盖判据无法执行');
      assertOut(acNoAcceptanceSection, '定位不到验收准则段');
      assertOut(acNoAcceptanceSection, '在 REQUIREMENT.md 里补「## 验收准则（AC）」段');
      assertOut(acNoAcceptanceSection, '形如 AC-1');
      assertNotOut(acNoAcceptanceSection, '未校验（REQUIREMENT 无验收准则段）');
      assertNotOut(acNoAcceptanceSection, '缺 AC 覆盖');
      // ⑩b 无字段状态走同一份夹具 → 同判 BLOCKED（单轨：承载段缺席一律拦）
      writeState(dir, acState(false));
      const acNoAcceptanceOld = runGuard(['exit', 'verify'], dir);
      assertExit(acNoAcceptanceOld, 1);
      assertOut(acNoAcceptanceOld, 'BLOCKED: AC 覆盖判据无法执行');
      assertOut(acNoAcceptanceOld, '定位不到验收准则段');
      // ⑪ **与入口同一份选段基准**（AC-4 的判别锚）：把模板的验收段改名成不含关键词的标题，模板仍在场 ——
      //    选段只能回落到与 open 出口**同一份**回退基准（TEMPLATE_FALLBACK_SECTION_PATTERNS
      //    的 requirementAcceptance），于是 verify 出口按入口口径定位到工件的「## 验收准则（AC）」
      //    段、覆盖判据照常生效。模块内自写一份关键词查找时，这里会得到「未校验」放行——入口按
      //    回退正则拦、出口按关键词找不到段放行，同一事实两处两判且没有断言能抓到。
      writeFile(dir, 'flow-kit/templates/REQUIREMENT.md',
        '# REQUIREMENT 模板\n\n## 用户故事（User Story）\n## 用户可接受条件\n## 非功能性需求\n');
      acWrite(acCriteria(['AC-1', 'AC-2']), ['AC-1'], true);
      const acRenamedTemplate = runGuard(['exit', 'verify'], dir);
      assertExit(acRenamedTemplate, 1);
      assertOut(acRenamedTemplate, 'BLOCKED');
      assertOut(acRenamedTemplate, '缺 AC 覆盖');
      assertTrue(acMissingLine(acRenamedTemplate).includes('AC-2'),
        '模板段名不含关键词时应回落到与入口同一份回退基准并照常点名 AC-2，实际: '
        + acMissingLine(acRenamedTemplate));
      assertNotOut(acRenamedTemplate, 'AC 覆盖判据跳过');
      // ⑫ 选段规则只有一份实现：pickTemplateSection（新入口）与既有的 templateSectionPatterns().pick
      //    在**同一候选集**上必须给出同一个判据——三件事逐一验证：关键词命中 / 模板在场而关键词不命中
      //    （回退）/ 模板整份缺席（跳过）。任一入口自带一份选段逻辑，三态里至少一态当场分叉。
      const routing = await import('../lib/guard-routing.mjs');
      const acceptanceArgs = {
        keywords: ['验收'],
        fallback: routing.TEMPLATE_FALLBACK_SECTION_PATTERNS.requirementAcceptance,
      };
      const patternShape = (pattern) => (pattern === routing.TEMPLATE_SECTION_SKIP
        ? 'SKIP'
        : String(pattern?.source) + '/' + String(pattern?.flags));
      const pickVersusEntry = async (root, label) => {
        const viaPick = patternShape((await routing.templateSectionPatterns({ runRoot: root }))
          .pick('requirement', acceptanceArgs.keywords, acceptanceArgs.fallback));
        const viaEntry = patternShape(await routing.pickTemplateSection('requirement', { ...acceptanceArgs, runRoot: root }));
        assertEqual(viaEntry, viaPick, label + '：选段入口与 pick 对同一候选集应给出同一判据');
        return viaPick;
      };
      // (a) 关键词命中（标准模板在场）
      const hitShape = await pickVersusEntry(dir, '关键词命中');
      assertTrue(hitShape !== 'SKIP', '模板在场且段名含关键词时应选出真实判据，实际: ' + hitShape);
      // (b) 回退（模板在场，段名不含关键词）
      writeFile(dir, 'flow-kit/templates/REQUIREMENT.md',
        '# REQUIREMENT 模板\n\n## 用户故事（User Story）\n## 用户可接受条件\n## 非功能性需求\n');
      const fallbackShape = await pickVersusEntry(dir, '关键词不命中→回退');
      assertTrue(fallbackShape === patternShape(acceptanceArgs.fallback),
        '模板在场而关键词不命中时应回落到与入口同一份回退基准，实际: ' + fallbackShape);
      // (c) 跳过（模板整份缺席）：两个入口都必须返回**同一个**跳过判据
      const bareRoot = path.join(dir, 'bare-root');
      fs.mkdirSync(bareRoot, { recursive: true });
      const skipShape = await pickVersusEntry(bareRoot, '模板整份缺席→跳过');
      assertTrue(skipShape === 'SKIP', '模板整份缺席时两个入口都应返回同一个跳过判据，实际: ' + skipShape);
      // 复位模板段名，后续若再扩展本块仍按标准夹具
      writeFile(dir, 'flow-kit/templates/REQUIREMENT.md',
        '# REQUIREMENT 模板\n\n## 用户故事（User Story）\n## 验收准则（AC）\n## 非功能性需求\n');
      // ⑬ **载体文件被删**不是「没有可判对象」：REQUIREMENT.md / TEST.md 是这个 change 自己的
      //    载体，作者抬手就能删——把它读成「未校验、放行」正是「删文件换到关掉判据」的写法。
      //    新 change 必须拦（内容不可判那一支），旧 change 只 WARN 且该行进既有 WARN COUNT。
      //    载体缺席因此只剩模板缺席一支：模板不是这个 change 的文件，删不掉 change 里的东西来造它。
      acWrite(acCriteria(['AC-1']), ['AC-1'], true);
      fs.rmSync(path.join(dir, '.specs', CHANGE_ID, 'REQUIREMENT.md'), { force: true });
      const acNoRequirement = runGuard(['exit', 'verify'], dir);
      assertExit(acNoRequirement, 1);
      assertOut(acNoRequirement, 'BLOCKED: AC 覆盖判据无法执行');
      assertOut(acNoRequirement, '没有 REQUIREMENT.md');
      assertOut(acNoRequirement, '恢复: 补回 REQUIREMENT.md');
      assertNotOut(acNoRequirement, '未校验（REQUIREMENT 缺席）');
      assertNotOut(acNoRequirement, '缺 AC 覆盖');
      // ⑬b 无字段状态同形态：同判 BLOCKED（单轨——删承载文件不能换到「关掉判据」）
      writeFile(dir, 'flow-kit/templates/REQUIREMENT.md',
        '# REQUIREMENT 模板\n\n## 用户故事（User Story）\n## 验收准则（AC）\n## 范围切分\n'
        + '## 非功能性需求\n## 依赖与假设\n');
      writeState(dir, acState(false));
      const acNoRequirementOld = runGuard(['exit', 'verify'], dir);
      assertExit(acNoRequirementOld, 1);
      assertOut(acNoRequirementOld, 'BLOCKED: AC 覆盖判据无法执行');
      assertOut(acNoRequirementOld, '没有 REQUIREMENT.md');
      // ⑭ **围栏里的示例行不算覆盖**：1.1 矩阵段保留围栏内容（段界要跨围栏），但示例行只是书写
      //    样例——把 AC-2 / AC-3 写在围栏示例里而真实矩阵只有 AC-1 时，判据必须仍点名缺
      //    AC-2、AC-3（旧实现全段扫编号，示例行把它读成「覆盖了」= 假绿）。
      acWrite(acCriteria(['AC-1', 'AC-2', 'AC-3']), ['AC-1'], true);
      writeFile(dir, '.specs/' + CHANGE_ID + '/TEST.md', acTest(['AC-1']).replace(
        '| AC-1 | unit | guard-self-test.mjs | ✅ |',
        '| AC-1 | unit | guard-self-test.mjs | ✅ |\n\n'
        + '```md\n| AC-2 | unit | 示例行（书写样例，不是覆盖） | ✅ |\n'
        + '| AC-3 | unit | 示例行（书写样例，不是覆盖） | ✅ |\n```',
      ));
      const acFencedExample = runGuard(['exit', 'verify'], dir);
      assertExit(acFencedExample, 1);
      assertTrue(acMissingLine(acFencedExample).includes('AC-2、AC-3'),
        '围栏示例行不得算作覆盖（AC-2 / AC-3 只在示例块里），实际: ' + acMissingLine(acFencedExample));
      assertOut(acFencedExample, '在 TEST.md 的 1.1 测试矩阵为这些 AC 补行');
      // ⑭b 声明侧同口径：验收段里只在围栏示例中出现编号 ≠ 声明了准则——围栏里的是示例，
      //    「有验收准则却没有任何编号」照旧属内容不可判（假绿的另一面）。
      acWrite([
        '```md',
        '### AC-1 · 示例写法（不是本 change 的准则）',
        '```',
        '',
        '- 本段只有书写样例，真实准则一条都没编号。',
      ].join('\n'), ['AC-1'], true);
      const acFencedDeclaration = runGuard(['exit', 'verify'], dir);
      assertExit(acFencedDeclaration, 1);
      assertOut(acFencedDeclaration, 'BLOCKED: AC 覆盖判据无法执行');
      assertOut(acFencedDeclaration, '没有 AC-N 编号');
      assertNotOut(acFencedDeclaration, '缺 AC 覆盖');
    },
  },

  // 22: exit archive——CHANGELOG.md 表格日期非倒序 → WARN 不 BLOCK;
  // 子断言:归档缺 KNOWN-ISSUES.md(遗留清单,协议 required 产物)→ BLOCKED
  {
    name: '22 exit archive WARN：CHANGELOG.md 表格日期非倒序',
    run: async (dir) => {
      const limitQuoteSource = '已知限制 · 平台限制（用户裁决：接受为已知限制 — 仅 Windows 上不适用；'
        + '出处：用户原话：「仅 Windows 上不适用，接受为已知限制」（2026-12-29））';
      const limitRecordSource = '已知限制 · 平台限制（用户裁决：接受为已知限制 — 仅 Windows 上不适用；'
        + '出处：确认记录：docs/confirmations/ki-platform.md）';
      const pendingSource = '已知限制 · 平台限制（待用户裁决）';
      writeFile(dir, '.specs/' + CHANGE_ID + '/CHANGE.md', intakeChangeText());
      writeNodeDeclarationMarkers(dir, 'archive');
      const st = baseState('archive');
      st.evidence.archive = { summary: 'archived', lessonsNomination: { scanned: 0, nominated: [], reasonIfNone: '夹具无候选条目' } };
      writeState(dir, st);
      // 归档目录名 = <日期>-<change-id>（运行路径唯一的归档命名规则）——通过的路径必须用合规名，
      // 非日期名的形态另由本场景末尾的负例断言守住。
      writeFile(dir, '.specs/archive/2026-10-20-' + CHANGE_ID + '/CHANGE.md', '# CHANGE\n\n## Why\n');
      writeFile(dir, '.specs/archive/2026-10-20-' + CHANGE_ID + '/KNOWN-ISSUES.md', '# KNOWN-ISSUES\n\n无遗留问题\n');
      // 子断言:登记（日期倒序、含 change-id）→ 通过且无未登记告警
      writeFile(dir, '.specs/CHANGELOG.md', '# CHANGELOG\n\n| 日期 | 说明 |\n|------|------|\n| 2026-08-15 | ' + CHANGE_ID + ' | 归档登记 |\n');
      const resRegistered = runGuard(['exit', 'archive'], dir);
      assertExit(resRegistered, 0);
      assertNotOut(resRegistered, '未登记本 change');
      // 子断言:表格日期非倒序 → BLOCKED（单一等级）
      writeFile(dir, '.specs/CHANGELOG.md', '# CHANGELOG\n\n| 日期 | 说明 |\n|------|------|\n| 2026-08-03 | a |\n| 2026-08-04 | b |\n');
      const resOrder = runGuard(['exit', 'archive'], dir);
      assertExit(resOrder, 1);
      assertOut(resOrder, 'BLOCKED: CHANGELOG.md 表格日期非倒序');
      // 子断言:CHANGELOG 未登记本 change → WARN（归档收尾登记兜底——提示级，不阻断）
      writeFile(dir, '.specs/CHANGELOG.md', '# CHANGELOG\n\n| 日期 | 说明 |\n|------|------|\n| 2026-08-15 | 其它条目 | 登记 |\n');
      const resUnregistered = runGuard(['exit', 'archive'], dir);
      assertExit(resUnregistered, 0);
      assertOut(resUnregistered, '未登记本 change');
      // 子断言:归档缺 KNOWN-ISSUES.md(遗留清单为强制产物)→ BLOCKED
      fs.rmSync(path.join(dir, '.specs/archive/2026-10-20-' + CHANGE_ID, 'KNOWN-ISSUES.md'));
      const resMissing = runGuard(['exit', 'archive'], dir);
      assertExit(resMissing, 1);
      assertOut(resMissing, 'missing Output Schema artifacts');

      // 子断言（归档目录一条规则 · in-place 扩展）：协议通配 `archive/*-<change-id>` 只匹配**合规
      // 名字**的目录——`<YYYY-MM-DD>-<change-id>`（判据单源 isArchivedChangeDirName）。非日期名
      // （foo-<id>）既不算「在场」，也不许报成「缺件」：出口当场失败，报文给期望格式 + 实际目录名 +
      // 可整行照抄的改名命令（路径用与其余报文一致的 .specs/ 相对形态）。
      writeFile(dir, '.specs/archive/2026-10-20-' + CHANGE_ID + '/KNOWN-ISSUES.md', '# KNOWN-ISSUES\n\n无遗留问题\n');
      fs.rmSync(path.join(dir, '.specs/archive/2026-10-20-' + CHANGE_ID), { recursive: true, force: true });
      writeFile(dir, '.specs/archive/foo-' + CHANGE_ID + '/KNOWN-ISSUES.md', '# KNOWN-ISSUES\n\n无遗留问题\n');
      const resBadName = runGuard(['exit', 'archive'], dir);
      assertExit(resBadName, 1);
      assertOut(resBadName, '归档目录名不合规');
      assertOut(resBadName, 'foo-' + CHANGE_ID);
      assertOut(resBadName, '<YYYY-MM-DD>-' + CHANGE_ID);
      assertOut(resBadName, 'mv ".specs/archive/foo-' + CHANGE_ID + '" ".specs/archive/'
        + timeUtilsModule.formatLocalDate(new Date()) + '-' + CHANGE_ID + '"');
      assertNotOut(resBadName, 'missing Output Schema artifacts');
      // 预检侧同一句（in-place 扩展）：结构化预检与出口产物门共用同一条判据与同一句措辞——两个入口
      // 对同一份盘上事实给出两种说法（一个说缺件、一个说改名）正是本 change 要收掉的分叉。
      const preflightBadName = runGuard(['exit', 'archive', '--preflight'], dir);
      assertExit(preflightBadName, 1);
      assertOut(preflightBadName, '归档目录名不合规');
      assertOut(preflightBadName, 'mv ".specs/archive/foo-' + CHANGE_ID + '" ".specs/archive/'
        + timeUtilsModule.formatLocalDate(new Date()) + '-' + CHANGE_ID + '"');
      // 子断言（多份错名目录）：两份错名目录会拼出同一个目标名——第一条 mv 之后第二条会把源目录
      // 搬进那个目录之下（不是改名），因此此时只给「先保留一份」的指引，不打印会改变目录结构的命令。
      writeFile(dir, '.specs/archive/bar-' + CHANGE_ID + '/KNOWN-ISSUES.md', '# KNOWN-ISSUES\n\n无遗留问题\n');
      const resTwoBadNames = runGuard(['exit', 'archive'], dir);
      assertExit(resTwoBadNames, 1);
      assertOut(resTwoBadNames, '归档目录名不合规（2 处）');
      assertOut(resTwoBadNames, '改名目标相同');
      assertOut(resTwoBadNames, '按上面的指引处理后');
      assertNotOut(resTwoBadNames, '改名: mv');
      fs.rmSync(path.join(dir, '.specs/archive', 'bar-' + CHANGE_ID), { recursive: true, force: true });
      // 反向构造（单变量 = 只改名）：同一目录改成合规名字后同一 exit 通过——判据不是「见归档目录就拦」。
      fs.renameSync(path.join(dir, '.specs/archive', 'foo-' + CHANGE_ID),
        path.join(dir, '.specs/archive', '2026-11-11-' + CHANGE_ID));
      const resRenamed = runGuard(['exit', 'archive'], dir);
      assertExit(resRenamed, 0);

      // 子断言（真实归档路径 · in-place 扩展）：**活动目录已整体搬走** + 归档目录名不合规。上一段的
      // 夹具里活动目录还在场，提名门按活动目录里的 SUMMARY 份数对账，因而从不触发——真实归档动作
      // 之后活动目录已不在（整份搬进 archive），此时完整 exit 的首个失败门必须是「归档目录名不合规」
      // 并给可整行照抄的改名命令，而不是提名门的「工件目录缺失…无从核对扫描份数」（只说没有，不说
      // 怎么有：同一事实的两种说法，后者不可执行）。
      const todayPrefix = timeUtilsModule.formatLocalDate(new Date());
      fs.rmSync(path.join(dir, '.specs/archive/2026-11-11-' + CHANGE_ID), { recursive: true, force: true });
      fs.renameSync(path.join(dir, '.specs', CHANGE_ID), path.join(dir, '.specs/archive', 'foo-' + CHANGE_ID));
      writeFile(dir, '.specs/archive/foo-' + CHANGE_ID + '/KNOWN-ISSUES.md', '# KNOWN-ISSUES\n\n无遗留问题\n');
      const resArchivedBadName = runGuard(['exit', 'archive'], dir);
      assertExit(resArchivedBadName, 1);
      assertOut(resArchivedBadName, '归档目录名不合规');
      assertOut(resArchivedBadName, '.specs/archive/foo-' + CHANGE_ID);
      assertOut(resArchivedBadName, '<YYYY-MM-DD>-' + CHANGE_ID);
      assertOut(resArchivedBadName, 'mv ".specs/archive/foo-' + CHANGE_ID + '" ".specs/archive/'
        + todayPrefix + '-' + CHANGE_ID + '"');
      assertNotOut(resArchivedBadName, '工件目录缺失');
      assertNotOut(resArchivedBadName, '无从核对扫描份数');
      // 反向构造（单变量 = 只改名）：照抄上面的改名命令后同一 exit 通过——恢复动作真的可执行。
      fs.renameSync(path.join(dir, '.specs/archive', 'foo-' + CHANGE_ID),
        path.join(dir, '.specs/archive', todayPrefix + '-' + CHANGE_ID));
      // 子断言（搬后出口复核 · in-place 扩展）：真实搬目录之后，归档目录就是**冻结件**，
      // exit 用同一 KI 门复核它（同一判据、不同位置——不另写形状 / 来源判定）。四类各一：
      //   负（来源面判不了：归档 REVIEW 缺席 → fail-closed）→ 补上即通过；
      //   负（形状）/ 负（来源）→ 每条 BLOCK 且 state 字节零改写（门禁不写盘、不替人 apply）；
      //   恢复（只改这一处）→ 同一 exit 通过；正 + 提示（--apply 成功 → POST-ARCHIVE；预演不打印）。
      const archivedDirRel = '.specs/archive/' + todayPrefix + '-' + CHANGE_ID;
      const archivedKnownIssuesRel = archivedDirRel + '/KNOWN-ISSUES.md';
      const goodArchivedKnownIssues = '# KNOWN-ISSUES\n\n无遗留问题\n';
      // 任意非编号 H3 分区（这里是 ### Security）下的模板位置发现：作用域结束判据只认**编号**兄弟子段
      //（2.0 / 2.1 / 2.3 …），### Security / ### Major 等非编号 H3 与 findings 解析器同口径按分区继续。
      const securityPartitionReview = '# REVIEW\n\n## 第二轮 · 代码质量审查（6 维衰退风险）\n\n'
        + '### 2.2 6 维诊断 · 详细发现（4 要素 · 来自 brooks-lint 输出 / 内置回退）\n\n'
        + '### Security\n\n'
        + '- **F1 · 分区下的延期**：[升级] [转待办]\n'
        + '  用户裁决：接受延期 —— 发现 F1：下一 change 首修\n';
      // F3（出口恢复终点）：搬目录后活动目录已不在，恢复的最后一行必须是**出口**的下一步。门自身的恢复句
      // 此前写死 --preflight——执行者照最后一行执行会被预检拦住（多一轮往返）。这里把「最后一行给 --apply、
      // 且全输出不出现 exit archive --preflight」钉在出口 BLOCK 上；预检侧另断言仍给 --preflight
      // （同一判据、两个终点：终点由调用方给，判据不复制）。
      const lastLineOf = (view) => view.output.split('\n').filter((line) => line.trim() !== '').pop() ?? '';
      const assertExitRecoveryUsesApply = (view, label) => {
        const lastLine = lastLineOf(view);
        assertTrue(lastLine.includes('exit archive --apply'),
          label + '：最后一行恢复应给 exit archive --apply，实际: ' + lastLine);
        assertNotOut(view, 'exit archive --preflight');
      };
      const missingArchiveReview = runGuard(['exit', 'archive'], dir);
      assertExit(missingArchiveReview, 1);
      assertOut(missingArchiveReview, 'REVIEW.md 不在场');
      assertExitRecoveryUsesApply(missingArchiveReview, '归档 REVIEW 缺席的出口 BLOCK');
      writeFile(dir, archivedDirRel + '/REVIEW.md', '# REVIEW\n\n## 发现\n\n- 无\n');
      const resArchivedRenamed = runGuard(['exit', 'archive'], dir);
      assertExit(resArchivedRenamed, 0);
      // 出口专属恢复行：复核失败时的下一步是「改本 change 自己的归档 KI，重跑 exit archive --apply」。
      // 门自身的通用恢复随后出现（始终写 --preflight）——cosmetic 重复，属已知取舍（恢复句由门与出口各写一次）。
      assertOut(resArchivedRenamed, 'RECHECK:');
      assertOut(resArchivedRenamed, '重跑 exit archive --apply');
      // 预演不推销交接：不带 --apply 时 POST-ARCHIVE 提示不在场。
      assertNotOut(resArchivedRenamed, 'POST-ARCHIVE');
      // 已归档 + 只预检（活动目录已不在）：预检只判活动目录——不得给「在 .specs/<id>/ 创建」的恢复句
      //（照做会重建活动目录，位置解析活动优先，出口复核转成「不适用」而跳过归档清单复核）；应指向归档
      // 清单与 exit archive --apply。
      const archivedPreflight = runGuard(['exit', 'archive', '--preflight'], dir);
      assertExit(archivedPreflight, 1);
      assertOut(archivedPreflight, '已归档');
      assertOut(archivedPreflight, 'exit archive --apply');
      assertNotOut(archivedPreflight, '在 .specs/' + CHANGE_ID + '/ 创建');
      // 负例①：归档 KI 形状坏（记录式无遗留）→ BLOCK，state 未 apply（字节零改写 + 身份 / 状态不动）
      const archivedStateBefore = readStateBytes(dir);
      writeFile(dir, archivedKnownIssuesRel, '# 遗留问题\n\n无。\n');
      const archivedShapeBlocked = runGuard(['exit', 'archive', '--apply'], dir);
      assertExit(archivedShapeBlocked, 1);
      assertOut(archivedShapeBlocked, '形状不合规');
      assertOut(archivedShapeBlocked, 'RECHECK:');
      assertExitRecoveryUsesApply(archivedShapeBlocked, '归档 KI 形状坏的出口 BLOCK');
      assertStateBytesUnchanged(dir, archivedStateBefore, '出口复核 BLOCK 不得写 state');
      const archivedBlockedState = JSON.parse(readStateBytes(dir));
      assertTrue(archivedBlockedState.activeChange === CHANGE_ID,
        '出口复核 BLOCK 后 activeChange 应保持原值: ' + JSON.stringify(archivedBlockedState.activeChange));
      assertTrue(archivedBlockedState.status !== 'completed',
        '出口复核 BLOCK 后不得进入完成态: ' + String(archivedBlockedState.status));
      // 恢复（单变量 = 只改这一处）：同一 exit 通过
      writeFile(dir, archivedKnownIssuesRel, goodArchivedKnownIssues);
      const archivedRestored = runGuard(['exit', 'archive'], dir);
      assertExit(archivedRestored, 0);
      // 归档侧共用 review 出口的同一份发现 / 裁决读取器：四要素字段行（Symptom / Source /
      // Consequence / Remedy）是所属发现的块内字段，同段裁决仍属于该条目——字段行不得被当成邻条
      // 发现，否则「REVIEW 的 [转待办] 缺 [升级] 承接或接受延期记录」会把一条合规来源判坏。
      writeFile(dir, archivedDirRel + '/REVIEW.md',
        '# REVIEW\n\n## 发现\n\n### Major\n\n'
        + '- **F1 · 四要素字段的延期**：某处问题 [升级] [转待办]\n'
        + '  - **Symptom**: 具体现象\n'
        + '  - **Source**: 某书某节\n'
        + '  - **Consequence**: 若不修会怎样\n'
        + '  - **Remedy**: 怎么改\n'
        + '  用户裁决：接受延期 — 发现 F1：下一 change 首修\n');
      writeFile(dir, archivedKnownIssuesRel, '# KNOWN-ISSUES\n\n## 遗留清单\n\n- **夹具遗留项**\n'
        + '  - 来源：REVIEW F1 · [转待办]\n'
        + '  - 延期理由：夹具延期理由\n'
        + '  - 再现：夹具再现步骤\n'
        + '  - 跟进：夹具跟进动作\n');
      const archivedFieldRuling = runGuard(['exit', 'archive'], dir);
      assertExit(archivedFieldRuling, 0);
      // 还原两份夹具（本场景余下段落按原形态跑——负例②起逐条改坏单一变量）
      writeFile(dir, archivedDirRel + '/REVIEW.md', '# REVIEW\n\n## 发现\n\n- 无\n');
      writeFile(dir, archivedKnownIssuesRel, goodArchivedKnownIssues);
      // 负例②：归档 KI 来源坏（引用 REVIEW 里不存在的 id）→ 出口侧同一门边界同样拦
      writeFile(dir, archivedKnownIssuesRel, '# KNOWN-ISSUES\n\n## 遗留清单\n\n- **夹具遗留项**\n'
        + '  - 来源：REVIEW F9 · [转待办]\n'
        + '  - 延期理由：夹具延期理由\n'
        + '  - 再现：夹具再现步骤\n'
        + '  - 跟进：夹具跟进动作\n');
      const archivedSourceBlocked = runGuard(['exit', 'archive'], dir);
      assertExit(archivedSourceBlocked, 1);
      assertOut(archivedSourceBlocked, '来源不合规');
      assertOut(archivedSourceBlocked, 'F9');
      assertExitRecoveryUsesApply(archivedSourceBlocked, '归档 KI 来源坏的出口 BLOCK');
      writeFile(dir, archivedKnownIssuesRel, goodArchivedKnownIssues);
      // 搬后 exit 的同一道门也必须看见「### 2.2 详细发现」下严重度分区（### Major）里的发现：模板缺席时
      // 把分区当结构子段会让 deferred F1 整段消失，KI 写「无遗留问题」就能过覆盖门。
      writeFile(dir, archivedDirRel + '/REVIEW.md',
        '# REVIEW\n\n## 第二轮 · 代码质量审查（6 维衰退风险）\n\n'
        + '### 2.2 6 维诊断 · 详细发现（4 要素 · 来自 brooks-lint 输出 / 内置回退）\n\n'
        + '### Major\n\n'
        + '- **F1 · 分区下的延期**：[升级] [转待办]\n'
        + '  用户裁决：接受延期 —— 发现 F1：下一 change 首修\n');
      const archivedSeverityScopeBlocked = runGuard(['exit', 'archive'], dir);
      assertExit(archivedSeverityScopeBlocked, 1);
      assertOut(archivedSeverityScopeBlocked, '发现区');
      assertOut(archivedSeverityScopeBlocked, '模板');
      assertExitRecoveryUsesApply(archivedSeverityScopeBlocked, '归档发现区不可读的出口 BLOCK');
      writeFile(dir, archivedDirRel + '/REVIEW.md', '# REVIEW\n\n## 发现\n\n- 无\n');
      // 同一道门对**非编号**分区标题（### Security）同判：作用域只在编号兄弟子段处结束，任意分区标题
      // 下的 deferred F1 都必须被看见——否则换个分区名（Major → Security）即可逃逸。
      writeFile(dir, archivedDirRel + '/REVIEW.md', securityPartitionReview);
      const archivedSecurityScopeBlocked = runGuard(['exit', 'archive'], dir);
      assertExit(archivedSecurityScopeBlocked, 1);
      assertOut(archivedSecurityScopeBlocked, '发现区');
      assertOut(archivedSecurityScopeBlocked, '模板');
      assertExitRecoveryUsesApply(archivedSecurityScopeBlocked, '归档非编号分区作用域不可读的出口 BLOCK');
      writeFile(dir, archivedDirRel + '/REVIEW.md', '# REVIEW\n\n## 发现\n\n- 无\n');
      // 搬后复核（apply）：仍为「待用户裁决」一律 BLOCK 并给补裁决/规范形态/出处/恢复指引；
      // 规范出处（用户原话+日期 / 确认记录）放行；state 字节零改写。
      writeFile(dir, archivedKnownIssuesRel,
        '# KNOWN-ISSUES\n\n## 遗留清单\n\n- **待裁决遗留项**\n'
        + '  - 来源：已知限制 · 平台限制（待用户裁决）\n'
        + '  - 延期理由：夹具延期理由\n  - 再现：夹具再现步骤\n  - 跟进：夹具跟进动作\n');
      const archivedPendingBefore = readStateBytes(dir);
      const archivedPendingBlocked = runGuard(['exit', 'archive', '--apply'], dir);
      assertExit(archivedPendingBlocked, 1);
      assertOut(archivedPendingBlocked, '待用户裁决');
      assertOut(archivedPendingBlocked, '待裁决遗留项');
      assertOut(archivedPendingBlocked, '补裁决');
      assertOut(archivedPendingBlocked, '规范形态');
      assertOut(archivedPendingBlocked, '出处');
      assertExitRecoveryUsesApply(archivedPendingBlocked, '归档 KI 待裁决的搬后复核 BLOCK');
      assertStateBytesUnchanged(dir, archivedPendingBefore, '搬后复核阻断待裁决不得写 state');
      // 缺出处 / 非法形态在搬后复核同样 BLOCK（与预检同一判据）
      writeFile(dir, archivedKnownIssuesRel,
        '# KNOWN-ISSUES\n\n## 遗留清单\n\n- **缺出处遗留项**\n'
        + '  - 来源：已知限制 · 平台限制（用户裁决：接受为已知限制 — 夹具）\n'
        + '  - 延期理由：夹具延期理由\n  - 再现：夹具再现步骤\n  - 跟进：夹具跟进动作\n');
      const archivedNoProvenance = runGuard(['exit', 'archive'], dir);
      assertExit(archivedNoProvenance, 1);
      assertOut(archivedNoProvenance, '来源不合规');
      assertOut(archivedNoProvenance, '出处');
      assertExitRecoveryUsesApply(archivedNoProvenance, '归档 KI 缺出处的搬后复核 BLOCK');
      // 正例：规范已裁决来源行（用户原话+日期 / 确认记录 两种出处）通过搬后复核（预演不写 state）
      for (const sourceLine of [limitQuoteSource, limitRecordSource]) {
        writeFile(dir, archivedKnownIssuesRel,
          '# KNOWN-ISSUES\n\n## 遗留清单\n\n- **已裁决遗留项**\n'
          + '  - 来源：' + sourceLine + '\n'
          + '  - 延期理由：夹具延期理由\n  - 再现：夹具再现步骤\n  - 跟进：夹具跟进动作\n');
        const archivedResolved = runGuard(['exit', 'archive'], dir);
        assertExit(archivedResolved, 0);
        assertOut(archivedResolved, 'ALL CHECKS PASSED');
      }
      writeFile(dir, archivedKnownIssuesRel, goodArchivedKnownIssues);
      // 正例 + 提示：--apply 成功 → 归档路径 + 八步要点 + 三条硬边界全部在场，归档照旧收口
      const archivedApplied = runGuard(['exit', 'archive', '--apply'], dir);
      assertExit(archivedApplied, 0);
      assertOut(archivedApplied, 'ALL CHECKS PASSED');
      assertOut(archivedApplied, 'NEXT: done');
      assertOut(archivedApplied, 'POST-ARCHIVE: 归档路径 ' + archivedDirRel);
      assertOut(archivedApplied, '读分支与工作区');
      assertOut(archivedApplied, '一次载体询问');
      assertOut(archivedApplied, '不做分支操作');
      assertOut(archivedApplied, '不修改归档 KI');
      assertOut(archivedApplied, '不写 state');
      const archivedAppliedState = JSON.parse(readStateBytes(dir));
      assertTrue(archivedAppliedState.activeChange === null,
        '归档出口 --apply 后 activeChange 应为 null: ' + JSON.stringify(archivedAppliedState.activeChange));
      assertTrue(archivedAppliedState.status === 'completed',
        '归档出口 --apply 后 status 应为 completed: ' + String(archivedAppliedState.status));
      // 还原 state：本场景余下段落仍按「归档节点在办」形态跑（预检 / 协议恢复等既有子断言）
      writeState(dir, st);

      // 子断言:结构化预检的**时点分界**。归档产出（.specs/archive/<日期>-<change-id>/）是归档动作
      // 自己的产出位置——归档前连 .specs/archive/ 都不存在，把它报成缺件、还让人「先按上述路径创建」，
      // 给的是归档前不可能执行的指令（完整出口照旧要求它：那是归档动作做完后的判据，由上面的
      // resMissing 守住）。预检只报「归档执行后才会生成」，且报文里的通配符（路径判据语法）必须换成
      // 占位说明——照字面去建带 `*` 的目录同样不可执行。
      fs.rmSync(path.join(dir, '.specs/archive'), { recursive: true, force: true });
      // 分层：归档产出延后报告与 KI 门是**两件事**。KI 是搬目录前必须在场且合规的**活动目录**输入
      // （缺它 / 形状坏 / 来源坏 → 搬目录前就 BLOCK），而归档产物是搬目录后的产出（预检只报延后）。
      // 活动目录里 KI + REVIEW 合规时预检通过且仍打印延后报告；每种坏形态都必须在搬目录前 BLOCK，
      // 且只修那一处后**同一预检**通过（判据不是「见 KI 就拦」）。
      const knownIssuesFile = path.join(dir, '.specs', CHANGE_ID, 'KNOWN-ISSUES.md');
      const goodKnownIssues = '# KNOWN-ISSUES\n\n无遗留问题\n';
      // 来源门 fail-closed 要求 REVIEW 同时在场；这里给一份「无 [转待办]」的合规 REVIEW
      // （模板缺席时按既有 legacy 段解析——与 review 出口同一份解析，本场景不另造一份）。
      const cleanReview = '# REVIEW: 夹具\n\n## 发现\n\n- **F1 · 夹具发现**：[已修]\n';
      writeFile(dir, '.specs/' + CHANGE_ID + '/KNOWN-ISSUES.md', goodKnownIssues);
      writeFile(dir, '.specs/' + CHANGE_ID + '/REVIEW.md', cleanReview);
      const preflightBytes = readStateBytes(dir);
      const preflightArchive = runGuard(['exit', 'archive', '--preflight'], dir);
      assertExit(preflightArchive, 0);
      // 三处同屏提示之一：预检通过后把「展示全部 KI + 门结果 → 用户确认 → 搬目录」放到同一屏。
      // 只多打一行：预检仍是只读（state 字节零改写），仍不改退出码、不替代门禁。
      assertOut(preflightArchive, 'PRE-MOVE: ');
      assertOut(preflightArchive, '未搬目录');
      assertOut(preflightArchive, '用户确认');
      assertStateBytesUnchanged(dir, preflightBytes, 'exit archive --preflight 通过只多打一行提示（state 字节零改写）');
      assertOut(preflightArchive, '归档执行后才会生成');
      assertOut(preflightArchive, '.specs/archive/<日期>-' + CHANGE_ID + '/KNOWN-ISSUES.md');
      assertNotOut(preflightArchive, 'BLOCKED');
      assertNotOut(preflightArchive, '先按上述路径创建缺失工件');
      const wildcardLines = preflightArchive.output.split('\n').filter((line) => line.includes('*'));
      assertTrue(wildcardLines.length === 0,
        '预检报文不得打印含通配符的路径（判据语法漏进了给人读的路径）:\n' + wildcardLines.join('\n'));
      // 子断言（三处同屏提示 · in-place 扩展）：next 路由到 archive、record archive 成功、
      // exit archive --preflight 通过，各打印一行把下一步说清的提示（PREFLIGHT: / PRE-MOVE:）。三条命令都
      // 只多打一行：退出码不变（0）、不写 state（字节断言与上面的预检同形）、不替代门禁。
      // 路由到 archive 需要「前序节点全部完成」的产物面，故只在本次子断言内临时补上、用完即删——本场景
      // 后面按活动目录里的 SUMMARY 份数核对归档提名，多一份就会改变那条判定。
      const promptFixture = {
        'CHANGE.md': '# CHANGE\n\n## Why（为什么做）\n\n夹具\n',
        'REQUIREMENT.md': '# REQUIREMENT\n\n## 验收准则（AC）\n\n- 夹具\n',
        'DESIGN.md': '# DESIGN\n',
        'TASK.md': '# TASK\n\n<task id="T01" parallel="false" status="done"><action>夹具</action>'
          + '<write_files>src/a.mjs</write_files><verify>node --check src/a.mjs</verify><done>夹具</done></task>\n',
        'T01-SUMMARY.md': '# SUMMARY: T01 - 夹具\n',
        'TEST.md': '# TEST\n',
        'UAT.md': '# UAT\n',
      };
      const removePromptFixture = () => {
        for (const name of Object.keys(promptFixture)) {
          fs.rmSync(path.join(dir, '.specs', CHANGE_ID, name), { force: true });
        }
      };
      for (const [name, content] of Object.entries(promptFixture)) {
        writeFile(dir, '.specs/' + CHANGE_ID + '/' + name, content);
      }
      // 提示把「先编 KI → 预检（主判点，只读）→ 展示 + 用户确认 → 搬目录」说在同一行；命令文本与 next
      // 的其余输出同源（scriptCommand 单一实现），不是手拼的裸脚本名。
      const nextBytes = readStateBytes(dir);
      const nextArchive = runState(['next'], dir);
      assertExit(nextArchive, 0);
      assertOut(nextArchive, 'NODE: archive');
      assertOut(nextArchive, 'PREFLIGHT: 归档流程');
      assertOut(nextArchive, '先编 KNOWN-ISSUES.md');
      assertOut(nextArchive, '用户确认');
      const archivePreflightCommand = (nextArchive.output.match(/PREFLIGHT: .*?运行 (node .+?) 做主判点/) ?? [])[1];
      assertTrue(typeof archivePreflightCommand === 'string',
        'next 的 archive PREFLIGHT 行缺可解析的平台化命令:\n' + nextArchive.output);
      assertEqual(archivePreflightCommand, scriptCommand({
        scriptsDir: SCRIPTS_DIR, runRoot: dir, script: 'workflow-guard.mjs', args: ['exit', 'archive', '--preflight'],
      }), 'archive 的 PREFLIGHT 命令须走 scriptCommand 单一实现');
      // execute 家族的既有 PREFLIGHT 行语义不变：归档行不是它的另一种说法。
      assertNotOut(nextArchive, '做结构预检（只跑结构性门禁');
      assertStateBytesUnchanged(dir, nextBytes, 'next 的归档路由提示是只读输出面（不得写 state）');
      // 负向①：非 archive 路由不出现这两类 archive 专属行——去掉 UAT 后路由落到 verify（同一夹具、单变量）。
      const routedState = readStateBytes(dir);
      fs.rmSync(path.join(dir, '.specs', CHANGE_ID, 'UAT.md'));
      const nextNonArchive = runState(['next'], dir);
      assertExit(nextNonArchive, 0);
      assertOut(nextNonArchive, 'NODE: verify');
      assertNotOut(nextNonArchive, 'PREFLIGHT: ');
      assertNotOut(nextNonArchive, 'PRE-MOVE: ');
      // 产物推导会把 state.currentNode 校正到 verify（next 的既有行为，不是提示的副作用）——还原夹具态。
      writeState(dir, JSON.parse(routedState));
      writeFile(dir, '.specs/' + CHANGE_ID + '/UAT.md', promptFixture['UAT.md']);
      // 负向②：非 archive 的 record 成功（尾部视图真的打印 NEXT:）不出现 PRE-MOVE——把 state 切到 review
      // 态并声明它的技能标记，否则节点顺序门禁会在尾部视图之前拦下，测到的就不是那条路径。
      const reviewSkillTargets = writeNodeDeclarationMarkers(dir, 'review');
      const reviewNoticeState = JSON.parse(readStateBytes(dir));
      reviewNoticeState.currentNode = 'review';
      reviewNoticeState.enteredNodes = ['review'];
      reviewNoticeState.evidence = {};
      writeState(dir, reviewNoticeState);
      const recordReview = runState(['record', 'review', '{"summary":"夹具评审"}'], dir);
      assertExit(recordReview, 0);
      assertOut(recordReview, 'EVIDENCE: review');
      assertNotOut(recordReview, 'PRE-MOVE: ');
      for (const skill of reviewSkillTargets) {
        fs.rmSync(path.join(dir, '.specs', CHANGE_ID, '.skill-loads', 'review-' + skill + '.json'), { force: true });
      }
      // 正例②：record archive 成功 → PRE-MOVE（追加在既有尾部视图之后；退出码仍 0）。本场景早先把
      // 活动目录搬进归档再删掉，声明标记随之消失——record 的前置门要求本节点声明，故这里重写一份，
      // 用完删除（余下段落按「无标记」的基线形态跑）。
      const archiveSkillTargets = writeNodeDeclarationMarkers(dir, 'archive');
      const archiveNoticeState = JSON.parse(readStateBytes(dir));
      archiveNoticeState.currentNode = 'archive';
      archiveNoticeState.enteredNodes = ['archive'];
      writeState(dir, archiveNoticeState);
      const recordArchive = runState(['record', 'archive', '{"summary":"夹具归档"}'], dir);
      assertExit(recordArchive, 0);
      assertOut(recordArchive, 'EVIDENCE: archive');
      assertOut(recordArchive, 'PRE-MOVE: ');
      assertOut(recordArchive, '展示全部 KI');
      assertOut(recordArchive, '用户确认');
      assertOut(recordArchive, '重跑预检');
      for (const skill of archiveSkillTargets) {
        fs.rmSync(path.join(dir, '.specs', CHANGE_ID, '.skill-loads', 'archive-' + skill + '.json'), { force: true });
      }
      // 负向③：非 archive 的预检通过不出现 PRE-MOVE（archive 专属行）
      const preflightReview = runGuard(['exit', 'review', '--preflight'], dir);
      assertExit(preflightReview, 0);
      assertOut(preflightReview, 'ALL CHECKS PASSED');
      assertNotOut(preflightReview, 'PRE-MOVE: ');
      // 还原：临时产物与 state 都不留在场景夹具里（余下段落仍按「归档节点在办」形态跑）。
      removePromptFixture();
      writeState(dir, st);
      // 正例（来源三形态真的可放行）：REVIEW 的 [转待办] + 裁决 → KI 的 REVIEW <id> · [转待办]；已知限制
      // 规范已裁决形态（用户原话+日期 / 确认记录两种出处）→ 通过。两条正例同时是下面负例的对照形态。
      const deferredReview = '# REVIEW: 夹具\n\n## 发现\n\n'
        + '- **G1 · 夹具延期发现**：[升级] [转待办]\n'
        + '  用户裁决：接受延期 —— 发现 G1：下一 change 首修\n';
      const knownIssuesWithSource = (sourceLine) => '# KNOWN-ISSUES\n\n## 遗留清单\n\n- **夹具遗留项**\n'
        + '  - 来源：' + sourceLine + '\n'
        + '  - 延期理由：夹具延期理由\n'
        + '  - 再现：夹具再现步骤\n'
        + '  - 跟进：夹具跟进动作\n';
      const deferredKnownIssues = knownIssuesWithSource('REVIEW G1 · [转待办]');
      const limitKnownIssues = knownIssuesWithSource(limitQuoteSource);
      writeFile(dir, '.specs/' + CHANGE_ID + '/KNOWN-ISSUES.md', deferredKnownIssues);
      writeFile(dir, '.specs/' + CHANGE_ID + '/REVIEW.md', deferredReview);
      const deferredKnownIssuesPre = runGuard(['exit', 'archive', '--preflight'], dir);
      assertExit(deferredKnownIssuesPre, 0);
      assertOut(deferredKnownIssuesPre, 'ALL CHECKS PASSED');
      writeFile(dir, '.specs/' + CHANGE_ID + '/KNOWN-ISSUES.md', limitKnownIssues);
      writeFile(dir, '.specs/' + CHANGE_ID + '/REVIEW.md', cleanReview);
      const limitKnownIssuesPre = runGuard(['exit', 'archive', '--preflight'], dir);
      assertExit(limitKnownIssuesPre, 0);
      assertOut(limitKnownIssuesPre, 'ALL CHECKS PASSED');
      writeFile(dir, '.specs/' + CHANGE_ID + '/KNOWN-ISSUES.md', knownIssuesWithSource(limitRecordSource));
      const limitRecordPre = runGuard(['exit', 'archive', '--preflight'], dir);
      assertExit(limitRecordPre, 0);
      assertOut(limitRecordPre, 'ALL CHECKS PASSED');
      // 用户原话可含引号；确认记录路径可含成对括号：规范形态按最终闭合定界，不误拒。
      const limitQuoteInner = '已知限制 · 平台限制（用户裁决：接受为已知限制 — 仅 Windows 上不适用；'
        + '出处：用户原话：「接受「平台限制」这个分类」（2026-12-29））';
      writeFile(dir, '.specs/' + CHANGE_ID + '/KNOWN-ISSUES.md', knownIssuesWithSource(limitQuoteInner));
      const limitQuoteInnerPre = runGuard(['exit', 'archive', '--preflight'], dir);
      assertExit(limitQuoteInnerPre, 0);
      assertOut(limitQuoteInnerPre, 'ALL CHECKS PASSED');
      const limitRecordParen = '已知限制 · 平台限制（用户裁决：接受为已知限制 — 仅 Windows 上不适用；'
        + '出处：确认记录：docs/confirm（copy）.md）';
      writeFile(dir, '.specs/' + CHANGE_ID + '/KNOWN-ISSUES.md', knownIssuesWithSource(limitRecordParen));
      const limitRecordParenPre = runGuard(['exit', 'archive', '--preflight'], dir);
      assertExit(limitRecordParenPre, 0);
      assertOut(limitRecordParenPre, 'ALL CHECKS PASSED');
      // 待裁决中间态：预检放行并列出待裁决项（合规中间态，不冒充已裁决）；只读不写 state。
      writeFile(dir, '.specs/' + CHANGE_ID + '/KNOWN-ISSUES.md', knownIssuesWithSource(pendingSource));
      const pendingBytes = readStateBytes(dir);
      const pendingPre = runGuard(['exit', 'archive', '--preflight'], dir);
      assertExit(pendingPre, 0);
      assertOut(pendingPre, 'ALL CHECKS PASSED');
      assertOut(pendingPre, 'PENDING:');
      assertOut(pendingPre, '待用户裁决');
      assertOut(pendingPre, '夹具遗留项');
      assertOut(pendingPre, '已知限制 · 平台限制（待用户裁决）');
      assertStateBytesUnchanged(dir, pendingBytes, '待裁决预检只读（state 字节零改写）');
      // 每条坏形态：写 → 预检 BLOCK（点名文件 / 段 / 字段 / 来源）→ 反向构造（只修这一处）→ 同一预检
      // 通过。单变量对照因此落在「同一夹具、同一命令、只改 KI / REVIEW 内容」上，而不是换一套夹具。
      const expectKnownIssuesBlocked = ({ ki = goodKnownIssues, review = cleanReview, keywords }) => {
        writeFile(dir, '.specs/' + CHANGE_ID + '/KNOWN-ISSUES.md', ki);
        writeFile(dir, '.specs/' + CHANGE_ID + '/REVIEW.md', review);
        const blocked = runGuard(['exit', 'archive', '--preflight'], dir);
        assertExit(blocked, 1);
        for (const keyword of keywords) assertOut(blocked, keyword);
        // 反向对照：同一条恢复句在搬目录前（预检侧）仍给 --preflight——终点按调用方给，不是全局改词。
        assertTrue(lastLineOf(blocked).includes('exit archive --preflight'),
          '预检 BLOCK 的最后一行恢复应仍给 exit archive --preflight，实际: ' + lastLineOf(blocked));
        writeFile(dir, '.specs/' + CHANGE_ID + '/KNOWN-ISSUES.md', goodKnownIssues);
        writeFile(dir, '.specs/' + CHANGE_ID + '/REVIEW.md', cleanReview);
        const restored = runGuard(['exit', 'archive', '--preflight'], dir);
        assertExit(restored, 0);
        assertOut(restored, 'ALL CHECKS PASSED');
      };
      // ① 缺 KI：搬目录前必须先编好（缺 KI 即 BLOCK）
      fs.rmSync(knownIssuesFile);
      const missingKnownIssues = runGuard(['exit', 'archive', '--preflight'], dir);
      assertExit(missingKnownIssues, 1);
      assertOut(missingKnownIssues, 'KNOWN-ISSUES.md 不在场');
      assertTrue(lastLineOf(missingKnownIssues).includes('exit archive --preflight'),
        '缺 KI 的预检 BLOCK 最后一行仍应给 exit archive --preflight，实际: ' + lastLineOf(missingKnownIssues));
      writeFile(dir, '.specs/' + CHANGE_ID + '/KNOWN-ISSUES.md', goodKnownIssues);
      assertExit(runGuard(['exit', 'archive', '--preflight'], dir), 0);
      // ② 空文件 ③ 记录式无遗留（# 遗留问题 + 无。）④ 记录段 ⑤ 文件头元信息 ⑥ 条目缺字段
      // ⑦ 使用说明 在遗留清单之前
      expectKnownIssuesBlocked({ ki: '', keywords: ['形状不合规', '文件为空'] });
      expectKnownIssuesBlocked({ ki: '# 遗留问题\n\n无。\n', keywords: ['形状不合规', '文件头只允许 H1'] });
      expectKnownIssuesBlocked({
        ki: '# KNOWN-ISSUES\n\n## 记录\n\n- 2026-08-01 把本 change 搬进归档\n',
        keywords: ['形状不合规', '记录段', '## 记录'],
      });
      expectKnownIssuesBlocked({
        ki: '# KNOWN-ISSUES\n\n- **Change ID**: ' + CHANGE_ID
          + '\n- **归档日期**: 2026-08-01\n\n## 遗留清单\n\n无遗留问题\n',
        keywords: ['形状不合规', '文件头只允许 H1', 'Change ID'],
      });
      expectKnownIssuesBlocked({
        ki: '# KNOWN-ISSUES\n\n## 遗留清单\n\n- **夹具遗留项**\n'
          + '  - 来源：已知限制 · 平台限制（待用户裁决）\n'
          + '  - 延期理由：夹具\n  - 再现：夹具\n',
        keywords: ['形状不合规', '缺字段「跟进」'],
      });
      expectKnownIssuesBlocked({
        ki: '# KNOWN-ISSUES\n\n## 使用说明\n\n- 先把遗留清单定稿\n\n## 遗留清单\n\n无遗留问题\n',
        keywords: ['形状不合规', '使用说明', '之后'],
      });
      // ⑧ 来源：不存在的 id / 已修的 id / 缺 [升级] 承接与裁决 / 已知限制类别不合规 /
      //    已知限制无裁决 / REVIEW 的 [转待办] 未覆盖到 KI
      expectKnownIssuesBlocked({
        ki: knownIssuesWithSource('REVIEW F9 · [转待办]'),
        keywords: ['来源不合规', '找不到前导 id', 'F9'],
      });
      expectKnownIssuesBlocked({
        ki: knownIssuesWithSource('REVIEW F1 · [转待办]'),
        keywords: ['来源不合规', '[已修]'],
      });
      expectKnownIssuesBlocked({
        ki: deferredKnownIssues,
        review: '# REVIEW: 夹具\n\n## 发现\n\n- **G1 · 夹具延期发现**：[转待办]\n',
        keywords: ['来源不合规', '接受延期'],
      });
      expectKnownIssuesBlocked({
        ki: knownIssuesWithSource('已知限制 · 性能问题（待用户裁决）'),
        keywords: ['来源不合规', '类别不合规'],
      });
      expectKnownIssuesBlocked({
        ki: knownIssuesWithSource('已知限制 · 平台限制'),
        keywords: ['来源不合规', '规范形态', '接受为已知限制', '出处'],
      });
      expectKnownIssuesBlocked({
        ki: goodKnownIssues,
        review: deferredReview,
        keywords: ['来源不合规', '没有以', 'G1'],
      });
      // ⑨ 收紧形态（协调者复核出的 fail-open）：只写 H1（无短语、无遗留清单）此前会放行——「没写」不等于
      //    「没有遗留」；无遗留短语只认两种逐字形态（句号变体 / 英文小写都不算）；来源分隔符只认 ·。
      expectKnownIssuesBlocked({ ki: '# KNOWN-ISSUES\n', keywords: ['形状不合规', '缺合法形态'] });
      expectKnownIssuesBlocked({ ki: '# KNOWN-ISSUES\n\n\n', keywords: ['形状不合规', '缺合法形态'] });
      expectKnownIssuesBlocked({
        ki: '# KNOWN-ISSUES\n\n无遗留问题。\n',
        keywords: ['形状不合规', '文件头只允许 H1', '无遗留问题。'],
      });
      expectKnownIssuesBlocked({
        ki: '# KNOWN-ISSUES\n\nno known leftover issues\n',
        keywords: ['形状不合规', '文件头只允许 H1'],
      });
      expectKnownIssuesBlocked({
        ki: knownIssuesWithSource('REVIEW F1 • [转待办]'),
        keywords: ['来源不合规', '不是合法形态'],
      });
      expectKnownIssuesBlocked({
        ki: knownIssuesWithSource('已知限制 • 平台限制（待用户裁决）'),
        keywords: ['来源不合规', '不是合法形态'],
      });
      // 正例（无遗留英文逐字形态）：
      writeFile(dir, '.specs/' + CHANGE_ID + '/KNOWN-ISSUES.md', '# KNOWN-ISSUES\n\nNo known leftover issues\n');
      writeFile(dir, '.specs/' + CHANGE_ID + '/REVIEW.md', cleanReview);
      const englishKnownIssuesPre = runGuard(['exit', 'archive', '--preflight'], dir);
      assertExit(englishKnownIssuesPre, 0);
      assertOut(englishKnownIssuesPre, 'ALL CHECKS PASSED');
      // 已知限制来源行只认两种规范形态：旧分隔符（逗号/冒号/短横等）、括号外注解、同义字样
      // （用户确认/用户接受）、缺出处、空理由、非法日期与空出处一律按来源不合规拒绝。
      expectKnownIssuesBlocked({
        ki: knownIssuesWithSource('已知限制 · 平台限制，用户裁决：接受为已知限制，仅 Windows 上不适用'),
        keywords: ['来源不合规', '规范形态', '旧分隔符'],
      });
      expectKnownIssuesBlocked({
        ki: knownIssuesWithSource('已知限制 · 平台限制（用户裁决：接受为已知限制：仅本机适用；出处：确认记录：docs/x.md）'),
        keywords: ['来源不合规', '规范形态', '旧分隔符'],
      });
      expectKnownIssuesBlocked({
        ki: knownIssuesWithSource('已知限制 · 平台限制（用户裁决：接受为已知限制 - 仅本机适用；出处：确认记录：docs/x.md）'),
        keywords: ['来源不合规', '规范形态', '旧分隔符'],
      });
      expectKnownIssuesBlocked({
        ki: knownIssuesWithSource('已知限制 · 平台限制（待用户裁决）备注'),
        keywords: ['来源不合规', '规范形态', '括号外注解'],
      });
      expectKnownIssuesBlocked({
        ki: knownIssuesWithSource('已知限制 · 平台限制（用户裁决：接受为已知限制 — 仅本机适用；出处：确认记录：docs/x.md）备注'),
        keywords: ['来源不合规', '规范形态', '括号外注解'],
      });
      expectKnownIssuesBlocked({
        ki: knownIssuesWithSource('已知限制 · 平台限制（用户裁决：接受为已知限制 — 仅本机适用；出处：确认记录：docs/x.md）（备注）'),
        keywords: ['来源不合规', '括号外注解'],
      });
      expectKnownIssuesBlocked({
        ki: knownIssuesWithSource('已知限制 · 平台限制（用户确认：接受为已知限制 — 仅本机适用；出处：确认记录：docs/x.md）'),
        keywords: ['来源不合规', '用户确认'],
      });
      expectKnownIssuesBlocked({
        ki: knownIssuesWithSource('已知限制 · 平台限制（用户接受：接受为已知限制 — 仅本机适用；出处：确认记录：docs/x.md）'),
        keywords: ['来源不合规', '用户接受'],
      });
      expectKnownIssuesBlocked({
        ki: knownIssuesWithSource('已知限制 · 平台限制（用户裁决：接受为已知限制 — 仅本机适用）'),
        keywords: ['来源不合规', '出处'],
      });
      expectKnownIssuesBlocked({
        ki: knownIssuesWithSource('已知限制 · 平台限制（用户裁决：接受为已知限制 — ；出处：确认记录：docs/x.md）'),
        keywords: ['来源不合规', '理由为空'],
      });
      expectKnownIssuesBlocked({
        ki: knownIssuesWithSource('已知限制 · 平台限制（用户裁决：接受为已知限制 — 仅本机适用；出处：用户原话：「仅本机适用」（2026-13-01））'),
        keywords: ['来源不合规', '日期非法'],
      });
      expectKnownIssuesBlocked({
        ki: knownIssuesWithSource('已知限制 · 平台限制（用户裁决：接受为已知限制 — 仅本机适用；出处：确认记录：）'),
        keywords: ['来源不合规', '确认记录为空'],
      });
      expectKnownIssuesBlocked({
        ki: knownIssuesWithSource('已知限制 · 平台限制（用户裁决：接受为已知限制 — 仅本机适用；出处：用户原话：「」（2026-12-29））'),
        keywords: ['来源不合规', '原话为空'],
      });
      // 只含合法待裁决项的清单才放行：待裁决项与非法来源/形态混在一起仍按来源不合规阻断。
      const mixedPendingAndInvalidKi = '# KNOWN-ISSUES\n\n## 遗留清单\n\n'
        + '- **待裁决项**\n'
        + '  - 来源：已知限制 · 平台限制（待用户裁决）\n'
        + '  - 延期理由：夹具\n  - 再现：夹具\n  - 跟进：夹具\n\n'
        + '- **同义字样坏项**\n'
        + '  - 来源：已知限制 · 平台限制（用户确认：接受为已知限制 — 夹具；出处：确认记录：docs/x.md）\n'
        + '  - 延期理由：夹具\n  - 再现：夹具\n  - 跟进：夹具\n';
      expectKnownIssuesBlocked({
        ki: mixedPendingAndInvalidKi,
        keywords: ['来源不合规', '用户确认'],
      });
      // ---------- 归档门收紧口径（in-place 扩展）----------
      // ⑩ 清单段存在时必须逐条四字段：「无遗留问题」只写在文件头（没有清单段的形态）——段内写它不得
      // 跳过条目校验（否则「清单段 + 一句无遗留」比「清单段为空」更宽松）。
      expectKnownIssuesBlocked({
        ki: '# KNOWN-ISSUES\n\n## 遗留清单\n\n无遗留问题\n',
        keywords: ['形状不合规', '遗留清单', '无遗留问题'],
      });
      expectKnownIssuesBlocked({
        ki: '# KNOWN-ISSUES\n\n## 遗留清单\n\n无遗留问题\nNo known leftover issues\n',
        keywords: ['形状不合规', '遗留清单'],
      });
      // ⑪ 已知限制裁决的分隔符只认真破折号：旧的无分隔符 / 冒号形态一律拒绝（旧分隔符不容错）。
      expectKnownIssuesBlocked({
        ki: knownIssuesWithSource('已知限制 · 平台限制（用户裁决：接受为已知限制无需跟进）'),
        keywords: ['来源不合规', '规范形态'],
      });
      expectKnownIssuesBlocked({
        ki: knownIssuesWithSource('已知限制 · 平台限制（用户裁决：接受为已知限制：仅本机适用）'),
        keywords: ['来源不合规', '规范形态'],
      });
      // ⑫ 归档侧「接受不修」与 review 出口同一判据：结果匹配 + 非空理由（块内 / 独立段落两处都支持）；
      // 只有前缀、没有理由的裁决不得放行（review 出口拒绝同一记录，归档此前只看前缀）。
      expectKnownIssuesBlocked({
        ki: knownIssuesWithSource('REVIEW N1 · [升级]'),
        review: '# REVIEW: 夹具\n\n## 发现\n\n### Major\n\n- **N1 · 接受不修的升级项**：[升级]\n'
          + '  用户裁决：接受不修 —\n',
        keywords: ['来源不合规', '接受不修', '理由'],
      });
      writeFile(dir, '.specs/' + CHANGE_ID + '/KNOWN-ISSUES.md', knownIssuesWithSource('REVIEW N1 · [升级]'));
      writeFile(dir, '.specs/' + CHANGE_ID + '/REVIEW.md',
        '# REVIEW: 夹具\n\n## 发现\n\n### Major\n\n- **N1 · 接受不修的升级项**：[升级]\n'
        + '  用户裁决：接受不修 — 该问题属外部平台限制，接受现状\n');
      const noFixInlinePre = runGuard(['exit', 'archive', '--preflight'], dir);
      assertExit(noFixInlinePre, 0);
      assertOut(noFixInlinePre, 'ALL CHECKS PASSED');
      writeFile(dir, '.specs/' + CHANGE_ID + '/KNOWN-ISSUES.md', knownIssuesWithSource('REVIEW N2 · [升级]'));
      writeFile(dir, '.specs/' + CHANGE_ID + '/REVIEW.md',
        '# REVIEW: 夹具\n\n## 发现\n\n### Major\n\n- **N2 · 独立段落裁决的升级项**：[升级]\n\n'
        + '- 用户裁决：接受不修 — 发现 N2：该问题属外部平台限制，接受现状\n');
      const noFixParagraphPre = runGuard(['exit', 'archive', '--preflight'], dir);
      assertExit(noFixParagraphPre, 0);
      assertOut(noFixParagraphPre, 'ALL CHECKS PASSED');
      // ⑬ 归档索引与 review 出口同一 id 口径：F1-2 不是前导 id → 引用 F1 的来源找不到发现
      expectKnownIssuesBlocked({
        ki: knownIssuesWithSource('REVIEW F1 · [升级]'),
        review: '# REVIEW: 夹具\n\n## 发现\n\n### Major\n\n- **F1-2 · 带后缀的非法 id**：[升级]\n'
          + '  用户裁决：接受不修 — 该问题属外部平台限制，接受现状\n',
        keywords: ['来源不合规', '找不到前导 id', 'F1'],
      });
      // ⑭ 处置标记互相矛盾（[已修] 与 [升级]/[转待办] 同行）→ 归档点名该发现，不得按其中一种处置放行
      expectKnownIssuesBlocked({
        ki: knownIssuesWithSource('REVIEW F1 · [升级]'),
        review: '# REVIEW: 夹具\n\n## 发现\n\n### Major\n\n- **F1 · 同行双处置项**：[已修] [升级]\n'
          + '  用户裁决：接受不修 — 该问题属外部平台限制，接受现状\n',
        keywords: ['来源不合规', '处置', 'F1 · 同行双处置项'],
      });
      // ⑭b 标题只含 id 时按完整 token 绑定：标题 "F1" 是 "F10" 的子串，裸 includes 会让只点名 F10
      // 的裁决顺带清掉 F1 的缺裁决（归档侧与 review 出口共用同一判据）。
      expectKnownIssuesBlocked({
        ki: knownIssuesWithSource('REVIEW F1 · [升级]'),
        review: '# REVIEW: 夹具\n\n## 发现\n\n### Major\n\n- **F1**：[升级]\n- **F10**：[升级]\n\n'
          + '- 用户裁决：接受不修 — 发现 F10：可接受\n',
        keywords: ['来源不合规', '接受不修'],
      });
      writeFile(dir, '.specs/' + CHANGE_ID + '/KNOWN-ISSUES.md', knownIssuesWithSource('REVIEW F1 · [升级]'));
      writeFile(dir, '.specs/' + CHANGE_ID + '/REVIEW.md',
        '# REVIEW: 夹具\n\n## 发现\n\n### Major\n\n- **F1**：[升级]\n- **F10**：[升级]\n\n'
        + '- 用户裁决：接受不修 — 发现 F10：可接受\n\n- 用户裁决：接受不修 — 发现 F1：可接受\n');
      const bareIdAdjudicatedPre = runGuard(['exit', 'archive', '--preflight'], dir);
      assertExit(bareIdAdjudicatedPre, 0);
      assertOut(bareIdAdjudicatedPre, 'ALL CHECKS PASSED');
      // ⑮ 发现区作用域不可读（上游 REVIEW 模板缺席）而发现写在模板位置 → 覆盖判不了：BLOCK 并给
      // 模板恢复指引。三种形态：列表项直属 2.2 / 严重度分区（### Major）/ 任意非编号分区（### Security）
      // ——后两者与正常 findings 解析器的分区语义一致；作用域结束判据只认**编号**兄弟子段
      //（2.0 / 2.1 / 2.3 …），其它非编号 H3 一律按分区继续计数。作用域可读时同一 REVIEW 走来源门报
      // 覆盖缺口，补齐 KI 后放行（模板在场时真解析）。
      const templatePositionReview = '# REVIEW: 夹具\n\n## 第二轮 · 代码质量审查（6 维衰退风险）\n\n'
        + '### 2.2 6 维诊断 · 详细发现（4 要素 · 来自 brooks-lint 输出 / 内置回退）\n\n'
        + '- **F1 · 模板位置的延期**：[升级] [转待办]\n'
        + '  用户裁决：接受延期 —— 发现 F1：下一 change 首修\n';
      const severityPartitionReview = '# REVIEW: 夹具\n\n## 第二轮 · 代码质量审查（6 维衰退风险）\n\n'
        + '### 2.2 6 维诊断 · 详细发现（4 要素 · 来自 brooks-lint 输出 / 内置回退）\n\n'
        + '### Major\n\n'
        + '- **F1 · 分区内的延期**：[升级] [转待办]\n'
        + '  用户裁决：接受延期 —— 发现 F1：下一 change 首修\n';
      writeFile(dir, '.specs/' + CHANGE_ID + '/KNOWN-ISSUES.md', goodKnownIssues);
      writeFile(dir, '.specs/' + CHANGE_ID + '/REVIEW.md', templatePositionReview);
      const unreadableScopePre = runGuard(['exit', 'archive', '--preflight'], dir);
      assertExit(unreadableScopePre, 1);
      assertOut(unreadableScopePre, '发现区');
      assertOut(unreadableScopePre, '模板');
      assertOut(unreadableScopePre, 'flow-kit/templates/REVIEW.md');
      writeFile(dir, '.specs/' + CHANGE_ID + '/REVIEW.md', severityPartitionReview);
      const severityScopePre = runGuard(['exit', 'archive', '--preflight'], dir);
      assertExit(severityScopePre, 1);
      assertOut(severityScopePre, '发现区');
      assertOut(severityScopePre, '模板');
      writeFile(dir, '.specs/' + CHANGE_ID + '/REVIEW.md', securityPartitionReview);
      const securityScopePre = runGuard(['exit', 'archive', '--preflight'], dir);
      assertExit(securityScopePre, 1);
      assertOut(securityScopePre, '发现区');
      assertOut(securityScopePre, '模板');
      // 反方向（判别力）：编号兄弟子段（### 2.3）结束作用域——其下的加粗条目不属于发现区，不得因
      // 「永不出作用域」的过度修复而被计入并误拦。
      writeFile(dir, '.specs/' + CHANGE_ID + '/REVIEW.md',
        '# REVIEW: 夹具\n\n## 第二轮 · 代码质量审查（6 维衰退风险）\n\n'
        + '### 2.2 6 维诊断 · 详细发现（4 要素 · 来自 brooks-lint 输出 / 内置回退）\n\n'
        + '### 2.3 架构依赖图（大型 change · 来自 /brooks-audit）\n\n'
        + '- **F9 · 其它段落的条目**：[已修]\n');
      const siblingEndsScopePre = runGuard(['exit', 'archive', '--preflight'], dir);
      assertExit(siblingEndsScopePre, 0);
      assertOut(siblingEndsScopePre, 'ALL CHECKS PASSED');
      const repoReviewTemplate = path.join(REPO_ROOT, 'flow-kit', 'templates', 'REVIEW.md');
      if (!fs.existsSync(repoReviewTemplate)) {
        // 安装副本 / 非权威源检出没有 vendored 模板：可读作用域分支结构性缺席，显式可见（未验证 ≠ 通过）。
        console.log('SKIP: 22 的可读作用域子断言（' + repoReviewTemplate + ' 缺席——本检出无 vendored REVIEW 模板）');
      } else {
        writeFile(dir, 'flow-kit/templates/REVIEW.md', fs.readFileSync(repoReviewTemplate, 'utf8'));
        // 可读作用域 · ### Major 分区
        writeFile(dir, '.specs/' + CHANGE_ID + '/KNOWN-ISSUES.md', goodKnownIssues);
        writeFile(dir, '.specs/' + CHANGE_ID + '/REVIEW.md', severityPartitionReview);
        const readableScopePre = runGuard(['exit', 'archive', '--preflight'], dir);
        assertExit(readableScopePre, 1);
        assertOut(readableScopePre, '来源不合规');
        assertOut(readableScopePre, 'F1');
        writeFile(dir, '.specs/' + CHANGE_ID + '/KNOWN-ISSUES.md',
          knownIssuesWithSource('REVIEW F1 · [转待办]'));
        const readableScopeCoveredPre = runGuard(['exit', 'archive', '--preflight'], dir);
        assertExit(readableScopeCoveredPre, 0);
        assertOut(readableScopeCoveredPre, 'ALL CHECKS PASSED');
        // 可读作用域 · ### Security 非编号分区（同一判据，不因分区标题不同而异）
        writeFile(dir, '.specs/' + CHANGE_ID + '/KNOWN-ISSUES.md', goodKnownIssues);
        writeFile(dir, '.specs/' + CHANGE_ID + '/REVIEW.md', securityPartitionReview);
        const readableSecurityPre = runGuard(['exit', 'archive', '--preflight'], dir);
        assertExit(readableSecurityPre, 1);
        assertOut(readableSecurityPre, '来源不合规');
        assertOut(readableSecurityPre, 'F1');
        writeFile(dir, '.specs/' + CHANGE_ID + '/KNOWN-ISSUES.md',
          knownIssuesWithSource('REVIEW F1 · [转待办]'));
        const readableSecurityCoveredPre = runGuard(['exit', 'archive', '--preflight'], dir);
        assertExit(readableSecurityCoveredPre, 0);
        assertOut(readableSecurityCoveredPre, 'ALL CHECKS PASSED');
        fs.rmSync(path.join(dir, 'flow-kit'), { recursive: true, force: true });
      }
      // 全部修好（最后一次反向构造）：同一预检通过
      writeFile(dir, '.specs/' + CHANGE_ID + '/KNOWN-ISSUES.md', goodKnownIssues);
      writeFile(dir, '.specs/' + CHANGE_ID + '/REVIEW.md', cleanReview);
      const knownIssuesRecovered = runGuard(['exit', 'archive', '--preflight'], dir);
      assertExit(knownIssuesRecovered, 0);
      assertOut(knownIssuesRecovered, 'ALL CHECKS PASSED');
      // 历史归档不重判：别的归档目录里的旧格式 KI 不影响本 change 的活动 KI 预检（判据只看当前 change 的 KI）。
      writeFile(dir, '.specs/archive/2020-01-01-legacy-change/KNOWN-ISSUES.md',
        '# KNOWN-ISSUES\n\n## 遗留清单\n\n- **旧格式遗留项**\n'
        + '  - 来源：已知限制 · 平台限制（用户裁决：接受为已知限制，旧理由）\n'
        + '  - 延期理由：旧\n  - 再现：旧\n  - 跟进：旧\n');
      const legacyArchivePreflight = runGuard(['exit', 'archive', '--preflight'], dir);
      assertExit(legacyArchivePreflight, 0);
      assertOut(legacyArchivePreflight, 'ALL CHECKS PASSED');
      fs.rmSync(path.join(dir, '.specs/archive/2020-01-01-legacy-change'), { recursive: true, force: true });
      // 反过度修复锚:同一夹具下空 change 的 open 预检照旧 BLOCK——放宽只落在「归档产出」这一类路径上，
      // 其他节点声明的缺件判据一字不动。
      const preflightOpen = runGuard(['exit', 'open', '--preflight'], dir);
      assertExit(preflightOpen, 1);
      assertOut(preflightOpen, 'BLOCKED: 节点 open 的声明工件缺失');

      // 子断言:声明不完整（required 但未声明 paths）——同一份协议，**两侧都阻断且说同一句**。
      // 这种声明的特殊处：没有路径可判存在性，也没有可创建的落点，所以报文只能是「修协议」这一条
      // 可执行的下一步；修复前两侧对同一份协议给出两种说法（预检跳过、出口永久算缺件），正是这里
      // 要钉死的东西。期望措辞从唯一出处取（guard-routing 的 unspecifiedPathsNotice），不在测试里
      // 另写一份。
      const { unspecifiedPathsNotice } = await import('../lib/guard-routing.mjs');
      const incompleteSchema = 'fixture.unspecified-paths.v1';
      const incompleteArtifact = 'no-paths';
      const builtinForIncomplete = JSON.parse(
        fs.readFileSync(path.join(SCRIPTS_DIR, '..', 'reference', 'workflow-protocol.json'), 'utf8'));
      writeFile(dir, 'reference/custom-unspecified-paths.json', JSON.stringify({
        ...builtinForIncomplete,
        nodes: builtinForIncomplete.nodes.map((node) => (node.id === 'archive'
          ? { ...node, outputSchemas: [...node.outputSchemas, incompleteSchema] }
          : node)),
        outputSchemas: [...builtinForIncomplete.outputSchemas, {
          id: incompleteSchema,
          description: '声明不完整的必需产物（required 但未声明 paths）',
          artifacts: [{ id: incompleteArtifact, kind: 'file', required: true, pathBase: 'specs-root' }],
          evidence: [],
        }],
      }, null, 2) + '\n');
      const incompleteProtocolPath = path.join(dir, 'reference', 'custom-unspecified-paths.json');
      // 归档自身的两件必需产物先补齐（归档目录名按唯一规则用 <日期>-<change-id>）：单变量 = 唯一
      // 缺陷就是那件「声明不完整」的产物。
      writeFile(dir, '.specs/archive/2026-10-20-' + CHANGE_ID + '/KNOWN-ISSUES.md', '# KNOWN-ISSUES\n\n无遗留问题\n');
      const exitIncomplete = runGuard(['exit', 'archive', '--protocol', incompleteProtocolPath], dir);
      assertExit(exitIncomplete, 1);
      const preflightIncomplete = runGuard(
        ['exit', 'archive', '--preflight', '--protocol', incompleteProtocolPath], dir);
      assertExit(preflightIncomplete, 1);
      const expectedNotice = unspecifiedPathsNotice(incompleteSchema, incompleteArtifact);
      const noticeLineOf = (view) => view.output.split('\n')
        .find((line) => line.includes('协议声明不完整：')) ?? null;
      const exitNotice = noticeLineOf(exitIncomplete);
      const preflightNotice = noticeLineOf(preflightIncomplete);
      assertTrue(exitNotice !== null && exitNotice.endsWith(expectedNotice),
        '出口侧应给「声明不完整」那一句（指向修协议，而不是让人去创建一个没有路径的文件）:\n'
        + String(exitNotice) + '\n期望以: ' + expectedNotice + ' 结尾');
      assertTrue(preflightNotice !== null && preflightNotice.endsWith(expectedNotice),
        '预检侧应与出口侧同一句（两侧各写一份措辞正是本次要消灭的分叉）:\n'
        + String(preflightNotice) + '\n期望以: ' + expectedNotice + ' 结尾');
      // 两侧都不给做不到的指令：没有路径可建，就不许出现「按上述路径创建」。
      assertNotOut(preflightIncomplete, '先按上述路径创建缺失工件');
      assertNotOut(exitIncomplete, '按上述路径创建');
    },
  },

  // 23: 旧 state 兼容（无 branchMode 字段 + 无分支）entry archive → exit 0（不触发分支校验）
  {
    name: '23 旧 state 兼容：无 branchMode 无分支 entry archive',
    run: (dir) => {
      const st = baseState('archive'); // 无 branchMode 字段（旧 state 形状）
      writeState(dir, st);
      const res = runGuard(['entry', 'archive'], dir);
      assertExit(res, 0);
      assertOut(res, 'ENTRY OK: archive');
    },
  },

  // ---------- 分组场景（自定义协议加载路由 + 通用层防线 + 特化校验绑定 + hook 白名单缺省） ----------

  // 24: 自定义协议加载路由（AC-2/3）——--protocol CLI 指向 <dir>/custom-protocol.json；
  // workflow-state status 按协议 outputSchemas 推导 currentNode：全部产物缺失 → 第 1 节点
  {
    name: '24 自定义协议加载路由：无产物 → 第 1 节点（brainstorm）',
    run: (dir) => {
      const custom = writeCustomProtocol(dir);
      writeState(dir, composeState());
      fs.mkdirSync(path.join(dir, '.specs', 'compose-demo'), { recursive: true });
      const res = runState(['status', '--protocol', custom], dir);
      assertExit(res, 0);
      assertOut(res, '"currentNode": "brainstorm"');
    },
  },

  // 25: 自定义协议加载路由（AC-2/3）——仅第 1 节点产物 notes.md 存在 → 推第 2 节点
  {
    name: '25 自定义协议加载路由：仅 notes.md → 第 2 节点（tdd）',
    run: (dir) => {
      const custom = writeCustomProtocol(dir);
      writeState(dir, composeState());
      writeFile(dir, '.specs/compose-demo/notes.md', '# notes\n');
      const res = runState(['status', '--protocol', custom], dir);
      assertExit(res, 0);
      assertOut(res, '"currentNode": "tdd"');
    },
  },

  // 26: 自定义协议加载路由（AC-2/3）——全部产物存在 → 最后节点
  {
    name: '26 自定义协议加载路由：产物齐全 → 最后节点（codereview）',
    run: (dir) => {
      const custom = writeCustomProtocol(dir);
      writeState(dir, composeState());
      writeFile(dir, '.specs/compose-demo/notes.md', '# notes\n');
      writeFile(dir, '.specs/compose-demo/T01-SUMMARY.md', '# T01-SUMMARY\n');
      writeFile(dir, '.specs/compose-demo/verdict.md', '# verdict\n');
      const viewBytes = readStateBytes(dir);
      const res = runState(['status', '--protocol', custom], dir);
      assertExit(res, 0);
      assertOut(res, '"currentNode": "codereview"');
      // 当前节点 brainstorm 从未 exit（completedNodes 空、evidence 空，只是产物齐全）→ next 的节点
      // 顺序门禁会 BLOCKED 且不打印 NODE。共享视图必须报同一事实：routeNode=null，并在 ROUTE: 行
      // 写明原因——修复前这里报产物推导的 codereview，正是「status 叫人去一个 next 不会去的地方」。
      assertOut(res, '"routeNode": null');
      const routeLine = res.output.split('\n').find((line) => line.startsWith('ROUTE: '));
      if (!routeLine) throw new Error('status 缺少 ROUTE: 诊断行\n实际输出:\n' + res.output);
      for (const token of ['route=null', 'next 将 BLOCKED', '疑似未 exit 节点 brainstorm']) {
        if (!routeLine.includes(token)) {
          throw new Error('节点顺序门禁态 ROUTE: 行缺少 ' + token + '：' + routeLine);
        }
      }
      assertStateBytesUnchanged(dir, viewBytes, 'status 的「next 将 BLOCKED」判定是只读视图（不得写 state）');
      // 同一 state 下 next 的实际行为——视图给出的节点必须是 next 会打印的那个：BLOCKED、不打印 NODE。
      const nextView = runState(['next', '--protocol', custom], dir);
      assertExit(nextView, 1);
      assertOut(nextView, 'BLOCKED: 疑似未 exit 节点 brainstorm');
      assertNotOut(nextView, 'NODE: ');
      assertStateBytesUnchanged(dir, viewBytes, 'next 的顺序门禁 BLOCK 在任何写盘之前');
    },
  },

  // 27: 通用层防线对自定义协议生效（AC-4）——自定义节点 exit 缺 evidence → BLOCKED（missing evidence）
  {
    name: '27 通用层防线（AC-4）：exit brainstorm 无 evidence → BLOCKED',
    run: (dir) => {
      const custom = writeCustomProtocol(dir);
      writeState(dir, composeState({ currentNode: 'brainstorm', evidence: {} }));
      fs.mkdirSync(path.join(dir, '.specs', 'compose-demo'), { recursive: true });
      const res = runGuard(['exit', 'brainstorm', '--protocol', custom], dir);
      assertExit(res, 1);
      assertOut(res, 'BLOCKED');
      assertOut(res, 'missing evidence for Node brainstorm');
    },
  },

  // 28: 特化校验绑定反例（AC-5）——自定义节点 id（brainstorm）exit 不误触发内置 open 特化校验：
  // 场景内置 open 特化校验的诱饵（CHANGE.md 缺 Why + REQUIREMENT 缺验收段），若误触发必 BLOCKED
  {
    name: '28 特化校验绑定反例（AC-5b）：brainstorm exit 不误触发内置特化校验',
    run: (dir) => {
      const custom = writeCustomProtocol(dir);
      writeState(dir, composeState({
        currentNode: 'brainstorm',
        evidence: { brainstorm: { summary: 'brainstorm done' } },
        enteredNodes: ['brainstorm'],
      }));
      writeFile(dir, '.specs/compose-demo/notes.md', '# notes\n'); // brainstorm 产物（artifact 门控）
      writeFile(dir, '.specs/compose-demo/CHANGE.md', '# CHANGE\n\n## 变更目标\n\n## 方案\n');
      writeFile(dir, '.specs/compose-demo/REQUIREMENT.md', '# REQUIREMENT\n\n## 用户故事\n\n## 需求分析\n');
      const res = runGuard(['exit', 'brainstorm', '--protocol', custom], dir);
      assertExit(res, 0);
      assertOut(res, 'ALL CHECKS PASSED');
      assertNotOut(res, '缺必填段');
      assertNotOut(res, '缺少验收标准');
    },
  },

  // 29: 协议 env 加载（AC-2/3）——FLOW_COMET_PROTOCOL 指向场景内自定义协议（无 --protocol CLI）
  // guard 从 env 加载自定义协议：若 env 被忽略（回退 packageRoot 内置 8 节点协议）→ Unknown Node 报错
  {
    name: '29 自定义协议 env 加载：FLOW_COMET_PROTOCOL 生效',
    run: (dir) => {
      const custom = writeCustomProtocol(dir);
      writeState(dir, composeState({
        currentNode: 'brainstorm',
        evidence: { brainstorm: { summary: 'brainstorm done' } },
        enteredNodes: ['brainstorm'],
      }));
      writeFile(dir, '.specs/compose-demo/notes.md', '# notes\n');
      const res = runGuard(['exit', 'brainstorm'], dir, { FLOW_COMET_PROTOCOL: custom });
      assertExit(res, 0);
      assertOut(res, 'ALL CHECKS PASSED');
      assertNotOut(res, 'Unknown workflow Node');
      // ③ state.protocolPath 持久化绑定优先于 FLOW_COMET_PROTOCOL env：env 指向内置协议
      // （无 brainstorm 节点），state 绑定自定义协议 → 仍按自定义协议通过。修复前 guard 只看
      // CLI/env → 走内置协议报 Unknown Node（RED）。
      const bound = composeState({
        currentNode: 'brainstorm',
        evidence: { brainstorm: { summary: 'brainstorm done' } },
        protocolPath: 'custom-protocol.json',
      });
      bound.enteredNodes = ['brainstorm'];
      writeState(dir, bound);
      const resBound = runGuard(['exit', 'brainstorm'], dir); // runGuard 默认 env=内置协议副本
      assertExit(resBound, 0);
      assertOut(resBound, 'ALL CHECKS PASSED');
      assertNotOut(resBound, 'Unknown workflow Node');
      // ④ state.protocolPath 绑定不可读 → fail-closed 不回退 env/默认协议，错误说明来源与
      // 不回退语义（归属门禁可跳过校验，节点门禁没有等价降级路径）。
      writeState(dir, composeState({ protocolPath: 'missing-protocol.json' }));
      const resBoundMissing = runGuard(['exit', 'brainstorm'], dir);
      assertExit(resBoundMissing, 1);
      assertOut(resBoundMissing, 'state.protocolPath');
      assertOut(resBoundMissing, '不回退');
      assertNotOut(resBoundMissing, 'Unknown workflow Node');
    },
  },

  // 30: hook 白名单缺省（AC-6）——自定义协议无 writeWhitelist → hook 回退内置缺省表。
  // a) 无活跃 state → 放行（不阻断）；b) 自定义节点 + 写 .specs/ → 放行；c) 内置 open + .specs/ → 放行；
  // d) 内置 open + 写源码 → BLOCKED（缺省表 open 仅允许 .specs/）
  {
    name: '30 hook 白名单缺省（AC-6）：协议无 writeWhitelist → 内置缺省表',
    run: (dir) => {
      const custom = writeCustomProtocol(dir);
      // a) 无 state 文件 → 无活跃 workflow 放行
      const resA = runHook(['before_tool'], dir,
        { tool_name: 'Write', tool_input: { file_path: path.join(dir, 'src', 'index.ts') } },
        { FLOW_COMET_PROTOCOL: custom });
      assertExit(resA, 0);
      assertOut(resA, 'no active workflow');
      // b) 自定义协议 + 活跃 state（brainstorm）写 .specs/ 内文件 → 放行
      writeState(dir, composeState({ status: 'running' }));
      const resB = runHook(['before_tool'], dir,
        { tool_name: 'Write', tool_input: { file_path: path.join(dir, '.specs', 'compose-demo', 'notes.md') } },
        { FLOW_COMET_PROTOCOL: custom });
      assertExit(resB, 0);
      assertOut(resB, 'NODE: brainstorm');
      // c) 内置协议副本（同样无 writeWhitelist）+ open 写 .specs/ 内文件 → 缺省表放行
      const stC = baseState('open');
      stC.status = 'running';
      writeState(dir, stC);
      const resC = runHook(['before_tool'], dir,
        { tool_name: 'Write', tool_input: { file_path: path.join(dir, '.specs', 'compose-demo', 'CHANGE.md') } });
      assertExit(resC, 0);
      assertOut(resC, 'NODE: open');
      // d) 内置协议副本 + open 写源码 → 缺省表拦截（BLOCKED exit 2）
      const resD = runHook(['before_tool'], dir,
        { tool_name: 'Write', tool_input: { file_path: path.join(dir, 'src', 'index.ts') } });
      assertExit(resD, 2);
      assertOut(resD, 'BLOCKED: phase "open" 不允许写入');
    },
  },

  // 31: --protocol CLI 优先于 env（AC-2）——env 指向内置副本（若 CLI 被忽略 → 内置协议无
  // brainstorm 节点 → Unknown Node 报错），CLI 指向自定义协议 → 走自定义协议通过
  {
    name: '31 --protocol CLI 优先于 FLOW_COMET_PROTOCOL env',
    run: (dir) => {
      const custom = writeCustomProtocol(dir);
      writeState(dir, composeState({
        currentNode: 'brainstorm',
        evidence: { brainstorm: { summary: 'brainstorm done' } },
        enteredNodes: ['brainstorm'],
      }));
      writeFile(dir, '.specs/compose-demo/notes.md', '# notes\n');
      const res = runGuard(['exit', 'brainstorm', '--protocol', custom], dir);
      assertExit(res, 0);
      assertOut(res, 'ALL CHECKS PASSED');
      assertNotOut(res, 'Unknown workflow Node');
    },
  },

  // ----------  场景（自定义协议全部完成 → NEXT: done；部分完成仍走产物推导） ----------

  // 32: 自定义协议无 archive 节点，3 节点全部 exit 完成（completedNodes 含 brainstorm/tdd/codereview）
  // → next 输出 NEXT: done（修复前缺陷：determineNode 只按产物推导，全部完成仍输出 NODE: codereview）
  {
    name: '32 自定义协议全节点完成：next → NEXT: done',
    run: (dir) => {
      const custom = writeCustomProtocol(dir);
      writeState(dir, composeState({
        currentNode: 'codereview',
        completedNodes: ['brainstorm', 'tdd', 'codereview'],
      }));
      writeFile(dir, '.specs/compose-demo/notes.md', '# notes\n');
      writeFile(dir, '.specs/compose-demo/T01-SUMMARY.md', '# T01-SUMMARY\n');
      writeFile(dir, '.specs/compose-demo/verdict.md', '# verdict\n');
      const res = runState(['next', '--protocol', custom], dir);
      assertExit(res, 0);
      assertOut(res, 'NEXT: done');
      assertNotOut(res, 'NODE: codereview');
    },
  },

  // 33: 反例（防过度修复）——completedNodes 为空（部分完成）但产物全齐 → next 仍输出最后节点
  // codereview：产物推导继续生效，不因"全部完成 → done"判定误伤最后节点路由
  //  适配：currentNode=brainstorm 已记录 evidence（节点已工作）→ 不触发节点顺序 BLOCK；
  // completedNodes 仍为空，"部分完成但产物全齐 → 仍 NODE: codereview"断言保持不变
  {
    name: '33 反例：completedNodes 空但产物全齐 → 仍 NODE: codereview',
    run: (dir) => {
      const custom = writeCustomProtocol(dir);
      writeState(dir, composeState({
        currentNode: 'brainstorm',
        evidence: { brainstorm: { summary: 'brainstorm done' } },
        enteredNodes: ['brainstorm'],
      }));
      writeFile(dir, '.specs/compose-demo/notes.md', '# notes\n');
      writeFile(dir, '.specs/compose-demo/T01-SUMMARY.md', '# T01-SUMMARY\n');
      writeFile(dir, '.specs/compose-demo/verdict.md', '# verdict\n');
      const res = runState(['next', '--protocol', custom], dir);
      assertExit(res, 0);
      assertOut(res, 'NODE: codereview');
      assertNotOut(res, 'NEXT: done');
    },
  },
];
