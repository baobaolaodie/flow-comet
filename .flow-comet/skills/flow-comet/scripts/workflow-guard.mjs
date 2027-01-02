#!/usr/bin/env node
// 节点门禁入口：CLI + 分派 + 编排 + 收口。
//
// 本文件只做三件事——解析命令行参数、按命令分派、按固定顺序调用门禁模块并收口输出与退出码；
// 判据实现一律落 lib/guard-*.mjs（入口零内联副本）。协议路径解析在此完成（state.protocolPath
// 需先读标准运行时状态文件引导，协议决定 statePath 时存在先后次序）。

import { promises as fs } from 'fs';
import path from 'path';
import {
  RUNTIME_STATE_PATH,
  hasProtocolCliArg,
  resolveProtocolPathWithState,
  setVerifyFailuresFor,
  validateStateFields,
} from './state-schema.mjs';
import {
  NODE_CONDITIONAL_PROMPTS,
  nodeTemplateDeclaration,
  promptDeclarationConflict,
  promptPointerLines,
  promptPointerPath,
  readProtocolFile,
  templatePointerLines,
  validateProtocolSchema,
} from './protocol-utils.mjs';
import {
  EXECUTE_FAMILY_NODE_IDS,
  TASK_SET_SIGNATURE_ALGO,
  classifyFixReturnCause,
  resolveFixReturnNode,
  taskSetSignature,
} from './route-node.mjs';
import { taskBlocks as extractTaskBlocks, taskOpeningAttrs } from './task-parsing.mjs';
// 声明标记目录的路径规则（活动路径 + 归档兜底）归状态族的路径上下文模块——入口只取它的活动形态
// （includeArchive: false，理由见 checkPromptDeclarations），不在这里另拼一份 .skill-loads 路径。
import {
  changeLocationFailureMessage,
  findSkillLoadsDir,
  resolveChangeDir,
} from './lib/state-io.mjs';
// 一个标记可能声明多份协议（skill-load 的多个 --prompt 记在 protocols 数组，protocol 只留首个）：
// 逐份取值的单源在状态族（与出口覆盖判据同一实现）——在这里另写一份 basename 提取，入口与出口
// 就会对「这个标记到底声明了哪几份协议」给出两种答案。
import { markerProtocolBasenames } from './lib/state-skillmarkers.mjs';
import {
  fileExists,
  packageRoot,
  readStateJson,
  runRoot,
  setProtocolPath,
  statePath,
  writeJson,
} from './lib/guard-state-io.mjs';
import {
  completedSet,
  derivedFixSectionTitle,
  findNode,
  nextNode,
  printNext,
  route,
} from './lib/guard-routing.mjs';
import { checkUiDesignArtifact, frontendCriterion } from './lib/guard-uidesign.mjs';
import {
  runIntakeDocFidelityGate,
  runSummaryTemplateFidelityGate,
  runTaskSevenFieldGate,
} from './lib/guard-template-fidelity.mjs';
import {
  requireNodeEvidence,
  runArchiveBranchMergeGate,
  runArchiveLogOrderGate,
  runContextAppendGate,
  runDesignDecisionListGate,
  runDesignStackGate,
  runEntryGates,
  runEntryRecordGate,
  runExitDriftGate,
  runFixBatchExitGate,
  runKnownIssuesGate,
  runLessonsZoneGate,
  runOpenRequiredSectionsGate,
  runPlanExitGate,
  runRequirementAcGate,
  runReviewExitGate,
  runSkillLoadMarkerGate,
  runStructuralPreflight,
  runTaskSetSignatureExitGate,
  runTransitionEvidenceGate,
} from './lib/guard-gates.mjs';
import {
  guardDeclarationCommand,
  nodeSkillLoadCommands,
  runArtifactGate,
  runDirectOverrideGate,
  runEvidenceCompletionGate,
  runExecuteExitGate,
  runInFlightHandoffGate,
  runMultiPassCompletionGate,
  runRequiredEvidenceGate,
  runReturnContractGate,
  runSubagentSummaryGate,
  runSummarySectionsGate,
  runVerifyExitGate,
} from './lib/guard-evidence-gates.mjs';
// 引擎提示面（根 / 安装面 / 交接锁 / 备份 / 收尾）与状态命令族共用同一实现：同一份事实若在两族
// 各写一份文案，措辞与判据必然在演进时分叉。本文件只调用，不改退出码、不替代门禁。
import { printCloseOutLines, printRunContextLines } from './lib/state-commands-flow.mjs';

const command = process.argv[2] ?? 'verify';
const nodeId = process.argv[3] ?? null;
const apply = process.argv.includes('--apply');
// 结构化预检（只读）：只跑结构性门禁子集（清单在 guard-gates 的 runStructuralPreflight），
// 含本节点声明工件的存在性（缺件即 BLOCK，不再是「不在场就跳过」的静默通过）。
const preflight = process.argv.includes('--preflight');

// exit 的已知参数（白名单）：--apply（落盘推进）/ --preflight（结构预检）/ --protocol [<path>]
// （全局协议选择，取值由 resolveProtocol 校验）。其余 `--*` 一律用法错误——静默忽略会把「参数
// 写错」变成「命令照跑」：`--bogus` 让一次只读预检被当成通过，`--prefligh`（笔误）既不做预检、
// 也不报错，静默改跑完整出口链。判据取白名单而非黑名单：新增参数必须先在此登记，参数面才不会
// 随实现漂移。
const EXIT_KNOWN_FLAGS = new Set(['--apply', '--preflight']);
function assertKnownExitArgs(argv) {
  const args = argv.slice(3); // 跳过 node 可执行文件、本脚本、command
  const unknown = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (typeof arg !== 'string' || !arg.startsWith('--')) continue;
    if (arg.startsWith('--protocol=')) continue;
    if (arg === '--protocol') {
      index += 1; // 取值：缺失时由 resolveProtocol 报「requires a path argument」，不在解析层抢报
      continue;
    }
    if (!EXIT_KNOWN_FLAGS.has(arg)) unknown.push(arg);
  }
  if (unknown.length > 0) {
    throw new Error('用法错误: exit 收到未知参数 ' + unknown.join(' ')
      + '——exit 只接受 <node> 与 --apply / --preflight / --protocol <path>'
      + '（用法: workflow-guard.mjs exit <node> [--apply] [--preflight]）');
  }
}

// exit 的位置参数面（与上面的旗标白名单同属一道 fail-closed 判定）：argv[3] 是唯一的位置参数
// （节点名），其后不再接受任何裸位置参数；单横线开头的 token（单横线笔误的 -apply、-h、-）不是
// 本仓任何脚本的旗标形态（全局旗标一律双横线），按「疑似旗标写错」判用法错误。修复前这两种形态
// 都被静默忽略：exit execute -apply 既不落盘也不报错，看起来像一次成功的预演；多余的裸词同样
// 无人认领。判据取「节点名 + 已知旗标」的正面形态，不猜意图；--protocol 的取值是旗标的操作数、
// 不是位置参数（两者在同一命令里并存），故解析时随该旗标一起跳过。
const EXIT_SUSPECTED_FLAG_RE = /^-(?!--)/u;
function assertExitOperandSurface(argv) {
  const args = argv.slice(3); // 索引 0 = 节点名（唯一允许的位置参数）
  const suspected = [];
  const extra = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (typeof arg !== 'string' || index === 0) continue;
    if (arg === '--protocol') {
      index += 1; // 取值（缺失时由 resolveProtocol 报 requires a path argument，与白名单判定同口径）
      continue;
    }
    if (arg.startsWith('--')) continue; // 已知 / 未知双横线旗标已由 assertKnownExitArgs 判过，不在此抢报
    if (EXIT_SUSPECTED_FLAG_RE.test(arg)) suspected.push(arg);
    else extra.push(arg);
  }
  if (suspected.length > 0) {
    throw new Error('用法错误: exit 收到疑似旗标 ' + suspected.join(' ')
      + '——本仓旗标一律以 -- 开头；exit 只接受 --apply / --preflight / --protocol <path>'
      + '（用法: workflow-guard.mjs exit <node> [--apply] [--preflight]）');
  }
  if (extra.length > 0) {
    throw new Error('用法错误: exit 只接受一个位置参数（节点名），多余位置参数: ' + extra.join(' ')
      + '——其余一律用已知旗标（--apply / --preflight / --protocol <path>）'
      + '（用法: workflow-guard.mjs exit <node> [--apply] [--preflight]）');
  }
}

// WARN 计数——entry/exit 成功路径末尾输出汇总行（可观测性；追加不改变既有输出）
let __warnCount = 0;
const __origError = console.error;

// 协议绑定引导读取：协议决定 statePath，故协议未解析前只能读标准运行时状态文件，仅取
// state.protocolPath 用于协议选择；文件缺失/旧 state 缺字段/读取失败 → null（未绑定），由统一
// 解析回退 CLI/环境变量/默认协议。不改变后续 statePath 解析与读写语义。
async function readPersistedProtocolBinding() {
  const standardStateFile = path.join(runRoot, ...RUNTIME_STATE_PATH.split('/'));
  try {
    if (!(await fileExists(standardStateFile))) return null;
    const state = await readStateJson(standardStateFile);
    return state && typeof state === 'object' ? state : null;
  } catch {
    return null;
  }
}

// 协议路径选择（单一权威）：显式 --protocol CLI 参数优先；无 CLI 时按 state.protocolPath >
// FLOW_COMET_PROTOCOL 环境变量 > 默认解析。state.protocolPath 存在但不可读时 fail-closed
// （受保护读取/schema 校验抛错由 main().catch 统一处理）——不静默回退到另一份协议造成门禁按错误
// 协议判定。
async function resolveGuardProtocolPath() {
  const cliArgs = process.argv.slice(3);
  if (hasProtocolCliArg(cliArgs)) {
    return resolveProtocolPathWithState({ packageRoot, runRoot, cliArgs });
  }
  const state = await readPersistedProtocolBinding();
  return resolveProtocolPathWithState({ packageRoot, runRoot, state });
}

// skill-load 声明里的 --prompt 与节点协议文件的一致性（入口侧）：扫描本节点已写下的声明标记，
// **逐份**核对每条声明（一个标记可声明多份：protocols 数组 + protocol 单值），任何一份落在该节点
// 协议面之外 → BLOCK。判据单实现在 protocol-utils 的 promptDeclarationConflict；逐份取值的单源在
// state-skillmarkers 的 markerProtocolBasenames（出口覆盖判据读同一份）。本函数只负责读标记目录；
// 出口侧的「该读的每份协议是否都被声明」门落在 guard-gates——两处同源不同层（入口判「每条声明都
// 对」，出口判「必需项都声明了」）。只读 protocol 单值时，多 --prompt 的第二份声明在入口不被核对。
async function checkPromptDeclarations({ node, state }) {
  if (!state.activeChange) return;
  // 只认活动路径（includeArchive: false）：入口核对的是**这一轮**写下的声明，而归档里的声明属于
  // 归档前的执行者——拿它来判当前节点，会把「这一轮没声明」判成「声明过」并放过错路径。入口本就不
  // 追溯归档（声明机制未激活时直接返回，缺失由出口声明门报），故这里不改判据、只把差异写进参数。
  const loadsDir = await findSkillLoadsDir(runRoot, state.activeChange, { includeArchive: false });
  if (loadsDir === null) return; // 声明机制未激活（本节点还没写过声明）：缺失由出口声明门报
  const names = await fs.readdir(loadsDir.dir).catch(() => []);
  const prefix = node.id + '-';
  const conflicts = [];
  for (const name of names.filter((entry) => entry.startsWith(prefix) && entry.endsWith('.json'))) {
    let marker;
    try {
      marker = JSON.parse(await fs.readFile(path.join(loadsDir.dir, name), 'utf8'));
    } catch {
      continue; // 损坏标记由出口声明门报，不在这里抢报（同一缺陷不写两处措辞）
    }
    if (marker?.auto === true) continue; // 引擎代记的标记不是执行者的声明
    const skill = typeof marker?.skill === 'string' && marker.skill !== '' ? marker.skill : null;
    // 逐份核对：多 --prompt 的标记里每一份声明都要过同一判据（单值读法会漏掉第二份）
    for (const declaredProtocol of markerProtocolBasenames(marker)) {
      const conflict = promptDeclarationConflict({ node, declaredProtocol });
      if (conflict) conflicts.push({ name, skill, ...conflict });
    }
  }
  if (conflicts.length === 0) return;
  // 重新声明的命令由协议派生（与出口恢复段、状态命令族同一装配）：旧报文写的是
  // `skill-load <node> <skill> --prompt <上述协议文件>`——占位符落在 --prompt 的值位置（bash 下 `<`
  // 是重定向，照抄直接语法失败），而且只补首份协议；即便换成真实路径，下一次入口仍会点名另一份。
  // 技能取该标记自己声明的那个（重跑即覆写同一份标记，不新增）；标记没有技能名时退回该节点的
  // 必需技能集（一条技能一条命令）。
  const derived = await nodeSkillLoadCommands({ node, state });
  const commands = [];
  for (const conflict of conflicts) {
    if (conflict.skill === null) {
      commands.push(...derived.map((entry) => entry.command));
      continue;
    }
    const declared = derived.find((entry) => entry.skill === conflict.skill);
    commands.push(declared ? declared.command : guardDeclarationCommand({ node, skill: conflict.skill }));
  }
  const unique = commands.filter((command, index) => commands.indexOf(command) === index);
  console.error('BLOCKED: 节点 ' + node.id + ' 的 skill-load 声明 --prompt 与节点协议文件不符——'
    + conflicts.map((conflict) => conflict.name + ' 声明 ' + conflict.declared
      + '（应为 ' + conflict.expected.map(promptPointerPath).join(' / ') + '）').join('；')
    + '；重跑下面的命令重新声明后重试（同一 node-skill 重跑会覆写该标记）：\n'
    + unique.map((command) => '  ' + command).join('\n'));
  process.exit(1);
}

// POST-ARCHIVE 提示：归档路径 + 交接八步要点 + 三条硬边界。文案固定（可断言），措辞与归档册
// 「归档完成后的交接」段、reference/post-archive-handoff.md 同一口径；这里只打印，不做任何判定。
function printPostArchiveNotice(resolution) {
  console.log('POST-ARCHIVE: 归档路径 ' + resolution.display);
  console.log('POST-ARCHIVE: 交接八步 —— 读分支与工作区 / 读归档 KI / 探测载体 / 一次载体询问 / 完整展示 / 选择 / 执行 / 报告');
  console.log('POST-ARCHIVE: 三条硬边界 —— 不做分支操作 / 不修改归档 KI / 不写 state');
}

// PRE-MOVE 提示：`exit archive --preflight` 通过、`ALL CHECKS PASSED` 之后打印——预检只读，
// 搬目录仍是人要先看清单再做的不可逆动作。文案固定（可断言），措辞与归档册「预检 → 展示确认 → 搬目录」
// 同一口径；这里只打印，不做任何判定：不改退出码、不写 state、不是门禁。非 archive 节点不打印（archive
// 专属行，不与 execute 家族的 PREFLIGHT 行混淆）。
function printPreMoveNotice() {
  console.log('PRE-MOVE: 预检通过（只读，未搬目录）—— 逐条展示全部 KI（标题 + 来源 + 跟进）与门结果 → 用户确认 → 搬目录；预检通过后若改动 KI，须重跑 exit archive --preflight 并重新确认');
}

async function main() {
  // 参数解析 fail-closed（先于任何语义校验）：未知 `--*` 不是「忽略即可」的噪音，而是「这条命令
  // 实际跑的不是你以为的那条」。只在 exit 上启用——entry / verify 的参数面由既有校验覆盖，本条
  // 针对的正是预检分支所在的命令。旗标白名单之后紧接着判位置参数面（节点名唯一、单横线疑似旗标
  // 一律用法错误），两者合起来才是「一个节点名 + 已知旗标」的完整参数面。
  if (command === 'exit') {
    assertKnownExitArgs(process.argv);
    assertExitOperandSurface(process.argv);
  }
  // 结构化预检的参数防护（fail-closed）：--preflight 只读、只与 `exit <node>` 搭配。
  // 与 --apply 同时给没有任何合法语义（一个只读、一个落盘）→ 用法错误非零退出，不猜意图；
  // 其它命令（entry / verify / 未知命令）同样拒绝——预检不是第二套入口门禁。
  if (preflight && apply) {
    throw new Error('用法错误: --preflight 只读，不能与 --apply 同时使用（一个只读、一个写盘，组合无合法语义）'
      + '——用法: workflow-guard.mjs exit <node> --preflight（结构预检）或 workflow-guard.mjs exit <node> [--apply]（完整出口）');
  }
  if (preflight && command !== 'exit') {
    throw new Error('用法错误: --preflight 只能与 exit <node> 搭配（当前命令: ' + command + '）'
      + '——用法: workflow-guard.mjs exit <node> --preflight');
  }
  // 包装 console.error 统计 WARN 输出（转发原实现，行为不变）
  console.error = (...args) => {
    if (/WARN/.test(args.join(' '))) __warnCount += 1;
    __origError(...args);
  };
  // 协议路径选择 + 受保护读取 + fail-closed schema 校验（读失败/校验失败沿用 throw →
  // main().catch 统一处理；来源为 state.protocolPath 时补充来源与不回退说明）
  const selectedProtocol = await resolveGuardProtocolPath();
  const protocolPath = selectedProtocol.protocolPath;
  setProtocolPath(protocolPath);
  let protocol;
  try {
    protocol = await readProtocolFile(runRoot, protocolPath);
    validateProtocolSchema(protocol);
  } catch (error) {
    if (selectedProtocol.source === 'state') {
      throw new Error('state.protocolPath 指向的协议不可读（' + protocolPath + '）：'
        + (error && typeof error.message === 'string' ? error.message : String(error))
        + '——不回退环境变量/默认协议（回退会按错误协议判定门禁）；修正 state.protocolPath 或移除绑定后重试');
    }
    throw error;
  }
  if (command === 'verify') {
    console.log('workflow-guard-ok');
    return;
  }
  if (command !== 'entry' && command !== 'exit') throw new Error('Unknown command: ' + command);
  if (!nodeId) throw new Error(command + ' requires a Node id.');
  const node = findNode(protocol, nodeId);
  if (!node) throw new Error('Unknown workflow Node: ' + nodeId);
  const file = await statePath(protocol);
  const state = await readStateJson(file);
  state.completedNodes = Array.isArray(state.completedNodes) ? state.completedNodes : [];
  state.evidence = state.evidence && typeof state.evidence === 'object' ? state.evidence : {};
  // 归档出口会在落盘时清空 activeChange：报文的收尾提示要在清空前拿到这一轮归档的 change 名。
  const archivedChange = typeof state.activeChange === 'string' && state.activeChange !== '' ? state.activeChange : null;
  if (command === 'entry') {
    // 加载链的两条指针：先步骤权威（协议提示词），再段形权威（产出物模板）——顺序即语义：先知道
    // 这一步怎么做，再知道产出长什么样。两者都先于门禁链输出：即使后面的入口校验拦下，执行者也先
    // 看到该读什么。提示词路径由 protocol-utils 的 NODE_PROTOCOL_FILES 单一提供（与出口协议声明
    // 校验同源），零提示词的自定义协议节点不打印。
    //
    // 条件指针（条件提示词 / 条件模板）共用一条前端判据：CHANGE.md「视觉调性」判为前端才追出。判据
    // 归属 guard-uidesign 的 frontendCriterion（单一实现），此处只消费、不写第二份；两类条件指针取
    // 同一个 frontend 值——同一 change 上不可能得出两种结论。任一侧登记了条件文件（模板 optional 或
    // 节点条件提示词）就求值：缺一侧不等于非前端。
    const declaration = nodeTemplateDeclaration(node);
    const hasConditionalPointer = declaration.optional.length > 0
      || (NODE_CONDITIONAL_PROMPTS[node.id] ?? []).length > 0;
    const frontend = hasConditionalPointer
      ? (await frontendCriterion(state.activeChange)).applicable === true
      : false;
    for (const line of promptPointerLines(node, { conditional: frontend })) {
      console.log(line);
    }
    // 产出物模板指针（加载链的第一环）：引擎推导、不依赖纪律——内置节点取 C3 映射（协议副本没写
    // node.templates 也照样打印），自定义协议节点取协议里的 node.templates 声明，零模板节点不打印。
    // 先于门禁链输出：即使后面的入口校验拦下，执行者也能先看到该读哪份模板。
    if (declaration.required.length > 0 || declaration.optional.length > 0) {
      for (const line of templatePointerLines(declaration, { label: 'READ TEMPLATE', conditional: frontend })) {
        console.log(line);
      }
    }
    // 根提示：entry 是执行者进入节点的第一屏——目标 / 根 / cwd、树内安装面、交接锁与共享集、
    // 备份阈值与最旧候选都在这里给出（长上下文会漏读册子）。提示只打印，不改退出码、不写 state、
    // 也不替代下面的门禁链。
    await printRunContextLines({ root: runRoot, changeName: state.activeChange ?? null, script: 'workflow-guard.mjs' });
    if (node.id === 'archive') {
      // 归档是收尾的前一步：收尾清单、编号映射与删树确认放进同一屏（交接在主仓执行）
      await printCloseOutLines({ root: runRoot, changeName: state.activeChange ?? null, archiveRoute: true });
    }
    // 已写下的声明必须与节点协议文件一致（错路径 fail-closed）——把「读哪份提示词」从散文要求变成
    // 入口可核对的判据；未声明 / 自动标记不在此判，缺失仍由出口声明门负责。
    await checkPromptDeclarations({ node, state });
    await runEntryGates({ protocol, node, state, file });
    return;
  }
  // 出口同样先给根提示（提示不改退出码、不改门禁结论）：下面任何一条门禁拦下时，执行者都先
  // 知道自己站在哪个根上、树里的安装面全不全、备份攒到多少份。
  await printRunContextLines({ root: runRoot, changeName: state.activeChange ?? null, script: 'workflow-guard.mjs' });
  if (preflight) {
    // 结构化预检：只跑结构门禁子集（单一清单在 guard-gates 的 runStructuralPreflight），不写 state、
    // 不写模板提示账本——因此也**不打印 --apply 引导**（预检不推进状态，那行会误导：它只说明
    // 「再跑一次就能落盘」，而预检的价值恰恰是在不落盘的前提下反复跑到结构干净）。
    console.log('PREFLIGHT: 结构预检——只跑结构性门禁（含本节点声明工件存在性；不写 state、不写提示账本；完整 exit 不带 --apply 才是全链预演）');
    await runStructuralPreflight({ protocol, node, state });
    console.log('ALL CHECKS PASSED');
    console.log('PREFLIGHT: structural checks only（结构预检通过；推进仍由 exit ' + node.id + ' --apply 负责）');
    // 三处同屏提示之一：预检通过 = 「清单已判过，下一步是展示确认后搬目录」。同样只 console，
    // 预检仍是只读（不写 state），仍不改退出码、不替代门禁；非 archive 节点不打印。
    if (node.id === 'archive') printPreMoveNotice();
    return;
  }
  // —— 出口校验链（顺序即语义：每条门禁命中即按既有分级 BLOCKED / WARN）——
  const evidence = await requireNodeEvidence({ node, state });
  await runExitDriftGate({ protocol, node, state, evidence });
  await runFixBatchExitGate({ protocol, node, state });
  runEntryRecordGate({ node, state });
  await runArchiveBranchMergeGate({ node, state });
  await runContextAppendGate({ node, state });
  await runLessonsZoneGate({ node, state });
  await runArchiveLogOrderGate({ node, state });
  runTransitionEvidenceGate({ node, evidence });
  await runTaskSetSignatureExitGate({ node, state });
  await runRequirementAcGate({ node, state });
  await runDesignStackGate({ node, state });
  await runOpenRequiredSectionsGate({ node, state });
  await runDesignDecisionListGate({ node, state });
  await checkUiDesignArtifact(node, state);
  await runPlanExitGate({ protocol, node, state });
  await runReviewExitGate({ node, state });
  runDirectOverrideGate({ node, state });
  runInFlightHandoffGate({ node, state });
  await runSummarySectionsGate({ node, state });
  // execute 出口空退出豁免（豁免仅适用于「无任何串行任务」的全并行 change；含串行任务
  // （parallel!=="true"，缺省串行——与 task-parsing.mjs 同语义）时豁免不生效，后续产物校验照常
  // 执行——陈旧标记不得静默放行）。判据单一来源：evidence 谓词只在此处求值一次，execute 出口
  // 门禁与产物门禁共用。
  const executeEmptyExitApproved = node.id === 'execute' && !!(state.evidence?.execute?.emptyExitApproved);
  const { exempt: executeEmptyExitExempt } = await runExecuteExitGate({
    protocol,
    node,
    state,
    emptyExitApproved: executeEmptyExitApproved,
  });
  await runVerifyExitGate({ protocol, node, state });
  runReturnContractGate({ node, state });
  await runSubagentSummaryGate({ node, state });
  await runMultiPassCompletionGate({ node, state });
  await runSummaryTemplateFidelityGate({ node, state });
  await runTaskSevenFieldGate({ node, state });
  await runIntakeDocFidelityGate({ node, state });
  await runEvidenceCompletionGate({ protocol, node, state, evidence });
  await runArtifactGate({
    protocol,
    node,
    state,
    emptyExitApproved: executeEmptyExitApproved,
    emptyExitExempt: executeEmptyExitExempt,
  });
  runRequiredEvidenceGate({ node, evidence });
  // 声明覆盖门排在证据族之后：同一个「缺声明」既可能表现为证据清单缺 required-skill（证据门的报文
  // 给出该绑定的补齐命令），也可能表现为声明标记没覆盖必需项（本门的报文逐项点名缺哪个协议文件 /
  // 哪个必需技能）。证据门先说话，本门收口——两者都说同一件事时不会各给一条互相打断的路径。
  await runSkillLoadMarkerGate({ node, state });
  // —— 归档出口复核 ——
  // 搬目录是全程唯一不可逆动作：搬完之后归档目录里的 KNOWN-ISSUES.md 就是**冻结件**，而交接段边界
  // 明确「不修改归档 KI」——坏 KI 一旦被搬走就再也修不回来。所以出口在搬之后用**同一** KI 门复核它
  // （判据单源在 guard-gates 的 runKnownIssuesGate，与搬目录前的预检同一实现；本处只做目录定位与一行
  // 出口专属恢复指引）。目录定位走唯一位置解析器 resolveChangeDir——活动目录优先，真实搬后 = 归档目录；
  // 解析不到 / 多候选判不出 → BLOCK（引擎不猜、也不替人编一条路径）。
  // 失败即 BLOCK，恢复路径只有一条：改**本 change 自己**的归档 KI（archive 相位的 hook 只放行它），
  // 再重跑 exit archive --apply——这一步仍属恢复，不是规范顺序（规范顺序是预检 → 展示确认 → 搬目录）。
  // 搬后复核阶段（stage: apply）还要求待用户裁决清零、已裁决已知限制带规范出处；仍为待用户裁决的
  // 条目在此阻断（预检只放行列待裁决项，不代替裁决）。
  let archiveResolution = null;
  if (node.id === 'archive') {
    if (!state.activeChange) {
      console.error('BLOCKED: archive 出口复核无法定位 change 目录——state.activeChange 为空'
        + '（判不出该复核哪一份 KNOWN-ISSUES.md，引擎不猜路径）');
      console.error('恢复: 先修复状态文件里的 activeChange（或按 .specs/archive/<日期>-<change-id>/ 反查）后重跑 exit archive');
      process.exit(1);
    }
    archiveResolution = await resolveChangeDir({
      root: runRoot,
      changeName: state.activeChange,
      createdAt: state.createdAt,
    });
    if (archiveResolution.status !== 'active' && archiveResolution.status !== 'archived') {
      console.error(changeLocationFailureMessage(state.activeChange, archiveResolution));
      console.error('恢复: 先让 change 目录回到可解析位置（活动目录或 <YYYY-MM-DD>-<change-id> 归档目录）后重跑 exit archive');
      process.exit(1);
    }
    if (archiveResolution.status === 'archived') {
      // 出口按**搬后**的位置复核，恢复终点也按出口给（recoveryEndpoint: 'exit'）——门的最后一行恢复句
      // 因此给 exit archive --apply；搬后活动目录已不在，照 --preflight 执行会被预检拦住。RECHECK 行是
      // 展示层指引（先于门打印），两者在失败时相邻出现属已知 cosmetic 重复：门仍是唯一判据实现。
      console.log('RECHECK: 归档出口用同一 KNOWN-ISSUES 门复核 ' + archiveResolution.display
        + '/KNOWN-ISSUES.md；失败时只改本 change 自己的归档 KI，改好后重跑 exit archive --apply');
      await runKnownIssuesGate({
        changeDir: archiveResolution.dir,
        displayDir: archiveResolution.display,
        nodeId: node.id,
        recoveryEndpoint: 'exit',
        stage: 'apply',
      });
    } else {
      // 活动目录仍在原处 = 还没搬：复核对象是**冻结件**（归档目录里那一份），此刻还没有冻结件，而同一份
      // KI 在搬目录前已由 exit archive --preflight（主判点）判过——出口在同一个文件上再判一遍是重复，
      // 判的也不是出口要保的东西。跳过必须可见：不打印等于把「未校验」写成「通过」。
      console.log('RECHECK: 出口复核不适用——change 目录仍在活动位置 ' + archiveResolution.display
        + '（搬目录前的主判点是 exit archive --preflight；搬完后同一门在出口复核归档 KI）');
    }
  }
  if (apply) {
    const completed = completedSet(state);
    // Fix 二次完成信号：exit 的 execute 家族节点在本次 exit 之前已在 completedNodes（首轮 exit
    // 后再次进入该节点生命周期完成回修）——须在 add 之前捕获，作为回源分支的唯一触发条件。
    const familyAlreadyCompleted = completed.has(node.id);
    completed.add(node.id);
    // verify exit --apply 成功 → 当前 change 的 verifyFailures 清零
    if (node.id === 'verify') setVerifyFailuresFor(state, 0);
    state.completedNodes = route(protocol).filter((item) => completed.has(item.id)).map((item) => item.id);
    // archive 节点完成后 change 已归档 → 清空活跃 change（flow-comet 回到无活跃状态）
    const isArchive = node.id === 'archive';
    if (isArchive) state.activeChange = null;
    let next = isArchive ? null : await nextNode(protocol, state);
    // Fix 批次受控回程——exit execute 家族 --apply：Fix 二次完成（本节点已在 completedNodes）且
    // TASK 全 done 时，回源节点（execute 后第一个未完成节点且 ∈ review/verify）跑其出口；其余情况
    // 维持 resolveNextNode 原判定（正常首轮 exit 与多趟中间 exit 零回归）。
    if (EXECUTE_FAMILY_NODE_IDS.has(node.id) && familyAlreadyCompleted && state.activeChange) {
      const fixReturnSource = await resolveFixReturnNode({
        runRoot,
        changeName: state.activeChange,
        protocol,
        completedNodes: state.completedNodes,
      });
      if (fixReturnSource) {
        next = findNode(protocol, fixReturnSource);
        // 回程行分类——只在写本次 exit-applied 事件之前（下方 state.history.push）用既有字段派生
        // 因果：历史 execute 家族出口签名发散 ∨ TASK 的 Fix 结构标记 → fix；有签名且全等 → normal；
        // 无签名且无标记 / TASK 不可读 → unknown。分类只决定审计行文案；next / currentNode /
        // completedNodes / history 写入仍按既有 resolveFixReturnNode 无条件覆盖（路由与 state 形状
        // 零变化）。协议 TASK 路径与签名记录一致。
        let fixTaskContent = null;
        try {
          fixTaskContent = await fs.readFile(path.join(runRoot, '.specs', state.activeChange, 'TASK.md'), 'utf8');
        } catch {}
        const fixReturnCause = fixTaskContent === null
          ? 'unknown'
          : classifyFixReturnCause({
              history: state.history,
              changeName: state.activeChange,
              taskContent: fixTaskContent,
              fixSectionTitle: await derivedFixSectionTitle(),
            });
        if (fixReturnCause === 'fix') {
          console.log('FIX-BATCH: 回源节点 ' + fixReturnSource + '（' + node.id + ' 出口已完成）');
        } else if (fixReturnCause === 'normal') {
          console.log('RETURN: 回源节点 ' + fixReturnSource + '（' + node.id + ' 出口已完成；正常多趟收尾，非 Fix 回修）');
        } else {
          console.log('RETURN: 回源节点 ' + fixReturnSource + '（' + node.id + ' 出口已完成；旧 state 缺闭合/修复证据，未分类）');
        }
      }
    }
    // 多趟路由诊断保留（展示层，不并入共享判定）：出口推进后下一候选非委托节点时，若任务集存在
    // parallel 标记任务与任一 pending 任务但无 pending parallel 可委托块，输出路由诊断提示。静默
    // 边界：(a) 全部任务 done 时无 pending 不输出（收尾静默锚）；(b) 剩余 pending 全为串行且各
    // parallel 块均带 status（结构正常、P→S 收尾转换）→ 静默（「全 done 静默」扩展为「全串行
    // 剩余」也静默）；(c) 存在「parallel 缺 status」的畸形/旧模板块且仍有 pending → 仍报（结构
    // 校验严格，缺 status 不视为 pending，不因扩展误静音——反过静音锚）。路由决策本身由
    // resolveNextNode 单一实现（不维护第二份并行镜像）。
    if (next && next.id !== 'subagent-execute' && state.activeChange) {
      const taskFile = path.join(runRoot, '.specs', state.activeChange, 'TASK.md');
      try {
        const taskContent = await fs.readFile(taskFile, 'utf8');
        const taskList = extractTaskBlocks(taskContent);
        const hasParallelTag = taskList.some((block) => {
          const a = taskOpeningAttrs(block);
          return a && a.parallel;
        });
        const hasPending = taskList.some((block) => {
          const a = taskOpeningAttrs(block);
          return a && a.status === 'pending';
        });
        const hasParallelPending = taskList.some((block) => {
          const a = taskOpeningAttrs(block);
          return a && a.parallel && a.status === 'pending';
        });
        // 畸形/旧模板信号：parallel 标记但缺 status 属性（无法分类为 done/pending——缺 status 不
        // 视为 pending；这正是诊断要提示的检查点）。taskOpeningAttrs 缺属性时 status 返回 null，
        // 故判 `status == null`（null 或 undefined 双容）。
        const hasParallelMissingStatus = taskList.some((block) => {
          const a = taskOpeningAttrs(block);
          return a && a.parallel && (a.status === null || a.status === undefined);
        });
        if (hasPending && hasParallelTag && !hasParallelPending && hasParallelMissingStatus) {
          console.error('ROUTE WARN: 未找到 parallel="true" status="pending" 的任务块——存在 parallel="true" 但缺 status 属性的任务块（缺 status 不视为 pending、无法参与委托判定），检查 task 开标签的 parallel/status 属性（属性序无关）');
        }
      } catch {}
    }
    state.currentNode = isArchive ? null : (next?.id ?? null);
    state.status = next ? 'running' : 'completed';
    state.history = Array.isArray(state.history) ? state.history : [];
    // 「未闭合 execute 生命周期」信号：exit execute / subagent-execute --apply 把当次 TASK.md 任务集
    // 签名与 change 归属写入 history 事件——源节点直接 exit 时以「本 change 最新家族出口签名 ≠ 当前
    // 签名」识别 done-but-unclosed 修复批次（lazy entry 只刷新 taskHash、不写本事件，因此仍保持未
    // 闭合）。change 字段只在家族节点事件上写（其它节点事件形状不变），state.history 跨 change 保留
    // 时用于隔离判定；TASK.md 缺失/不可读时省略签名字段（旧 state 形态 → 渐进放行）。
    const exitEvent = { event: 'exit-applied', node: node.id, at: new Date().toISOString() };
    if (EXECUTE_FAMILY_NODE_IDS.has(node.id) && state.activeChange) {
      exitEvent.change = state.activeChange;
      const exitTaskFile = path.join(runRoot, '.specs', state.activeChange, 'TASK.md');
      try {
        if (await fileExists(exitTaskFile)) {
          exitEvent.taskSetSignature = taskSetSignature(await fs.readFile(exitTaskFile, 'utf8'));
          exitEvent.signatureAlgo = TASK_SET_SIGNATURE_ALGO;
        }
      } catch {}
    }
    state.history.push(exitEvent);
    const bad = validateStateFields(state);
    if (bad.length) { console.error('BLOCKED: state 字段类型非法: ' + bad[0]); process.exit(1); }
    await writeJson(file, state);
    console.log('ALL CHECKS PASSED');
    printNext(protocol, next);
    // POST-ARCHIVE 提示：exit archive --apply 成功、NEXT: done 已打印之后，把归档路径、交接
    // 八步要点与三条硬边界放到同一屏——否则遗留清单会停在 NEXT: done，而交接段是只读的（不改归档 KI）。
    // 位置在状态落盘之后：提示不改退出码、不写 state、不是门禁；不带 --apply 的预演不打印（交接的前提
    // 是归档真的落盘，预演时还没有冻结件）。
    // 只在位置解析为 archived 时打印：活动目录仍在场（夹具或恢复路径）时 archiveResolution.display 指向
    // 活动路径——那里没有冻结件，交接指引会把读者带到一份不存在的归档清单。活动位置的说明由上方
    // RECHECK 行独立给出，两者不合并。
    if (isArchive && archiveResolution !== null && archiveResolution.status === 'archived') {
      printPostArchiveNotice(archiveResolution);
      // 收尾提示（只打印）：交接在主仓执行，清单与删树都走 change-handback；提示不改退出码、不写 state
      await printCloseOutLines({ root: runRoot, changeName: archivedChange, archiveRoute: true });
    }
    return;
  }
  console.log('ALL CHECKS PASSED');
  console.log('APPLY: rerun with --apply to update workflow state');
}

main().then(() => {
  // 成功路径末尾输出 WARN COUNT 汇总（用未包装的 console.error——避免自增）
  if (__warnCount > 0) __origError('WARN COUNT: ' + __warnCount);
}).catch((error) => {
  console.error(error.message);
  process.exit(1);
});
