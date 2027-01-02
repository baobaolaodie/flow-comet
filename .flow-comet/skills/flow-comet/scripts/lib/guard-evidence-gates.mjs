// 证据与产物门禁（守卫模块）：直显授权约束、在飞委托、SUMMARY 必填段与自检方法、LESSONS 扫描段
// 与命中核对、execute 出口、
// verify 出口（真实执行验证命令并记录失败计数）、AC 覆盖（verify 出口 BLOCK / review 出口汇总 WARN）、
// Return Contract、subagent-execute 摘要与多趟完成
// 判定、required-skill / schema / 产物 存在性门禁——即「完成声明必须有证据与产物」这一族判据。
//
// 判级：单一判级——违反即 BLOCKED + 恢复指引（新旧双轨已退役，同一形态不再有渐进 WARN 侧）。

import { promises as fs } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  validateStateFields,
  verifyFailuresFor,
  setVerifyFailuresFor,
} from '../state-schema.mjs';
import { EXECUTE_FAMILY_NODE_IDS, analyzeDependencyGraph, normalizeHeading } from '../route-node.mjs';
import { taskOpeningAttrs, taskBlocks as extractTaskBlocks } from '../task-parsing.mjs';
// 声明面的事实与命令装配各归一处：协议面事实（该节点该声明哪些技能、没有必需技能时退到哪个名字）
// 取 protocol-utils；条件提示词（判前端时才是必读面）取 NODE_CONDITIONAL_PROMPTS；命令文本与
// 「全部 --prompt + 模板全清单」的拼装取 state-explain 的 declarationCommands——本模块不再各拼一半。
import {
  NODE_CONDITIONAL_PROMPTS,
  declarationSkillFallback,
  guardedDeclarationSkills,
} from '../protocol-utils.mjs';
import { runRoot, packageRoot, fileExists, statePath, writeJson, protocolPath } from './guard-state-io.mjs';
import {
  archiveDirNameNotice,
  eligibleParallelBlocks,
  inFlightHandoffRequests,
  isArchivedChange,
  missingAugmentationChecks,
  missingRequiredArtifacts,
  missingRequiredSchemaEvidence,
  missingRequiredSkillChecks,
  recoveryActionText,
  taskDependsOn,
  verifySummaries,
} from './guard-routing.mjs';
import { applicabilityGatedBinding, frontendCriterion } from './guard-uidesign.mjs';
import { buildSkeleton, headingPattern, LESSONS_SCAN_SECTION } from './guard-artifact-skeleton.mjs';
// 段界（同级标题 / 围栏 / 分隔线 / 文末）取 lib/section-body.mjs 的唯一实现：LESSONS 扫描段此前自带一份
// 同名语义的按行扫描（只认反引号围栏），波浪号围栏里的 `## ` 会把它截断。
import { sectionBody } from './section-body.mjs';
// AC 覆盖判定（纯判定模块）：verify 出口的 BLOCK / review 出口的汇总 WARN 共用同一份判定与报文，
// 分级只在下方门禁函数一处表达。
import {
  acCoverageReportLines,
  acCoverageReview,
  acCoverageSummaryLine,
  acCoverageUnjudgeableLines,
} from './ac-coverage.mjs';
// LESSONS 命中集（路径词元 × 条目关键词）的单一实现：与 handoff request 的开工前打印共用，执行者
// 看到的集合必须就是出口验收的集合。
import { lessonsEntries, lessonsHits, lessonsPathTokens, taskWriteFilesById } from './lessons-hits.mjs';
// 命令文本的唯一实现（平台化脚本根 + 整条路径加引号）：运行期恢复指引与 explain 的 COMMAND 行
// 同源；本模块不再自拼路径（L-067：同一推导两处表达必然分叉）。
import { declarationCommand, declarationCommands, protocolContextArgs, scriptCommand } from './state-explain.mjs';
// 声明标记目录的路径规则（活动路径优先、归档兜底）归状态族的路径上下文模块：本模块只按守卫运行根
// 取用（guard → state-* 是允许的单向边），不在此另写一份扫描。
import { findSkillLoadsDir } from './state-io.mjs';

// 本模块位于 <技能包>/scripts/lib：脚本目录由自身位置推导一次——「自己在哪」与运行根是本模块提供
// 的两个事实，平台化与引号形态本身在 state-explain。
const scriptsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// directOverride 授权约束（direct 是用户决策点，不可自决——机制约束）——execute / subagent-execute
// 出口校验：executionMode=direct 且 directOverride=true（显式直显授权态）须存在授权审计记录
// （directOverrideAt/来源，由 workflow-state execution-mode 命令在协调者显式授权时写入）——否则
// BLOCKED + 恢复指引（协调者显式授权 / 回 subagent）。旧 state 缺省（directOverride=false / 缺字段）
// 放行（前向兼容——未处于显式 direct 不受影响）。
export function runDirectOverrideGate({ node, state }) {
  if (!EXECUTE_FAMILY_NODE_IDS.has(node.id) || !state.activeChange) return;
  const directMode = state.executionMode ?? 'subagent';
  if (directMode === 'direct' && state.directOverride === true) {
    const hasAuditRecord = typeof state.directOverrideAt === 'string'
      && state.directOverrideAt.trim() !== '';
    if (!hasAuditRecord) {
      console.error('BLOCKED: executionMode=direct 且 directOverride=true 但无授权审计记录（direct 是用户决策点，不可自决——须存在授权留痕 directOverrideAt/来源，由协调者显式 execution-mode direct 写入）');
      console.error('恢复: 由协调者执行 workflow-state.mjs execution-mode direct 显式授权（写入授权审计记录）后重试 exit；或 execution-mode subagent 切回（清除 directOverride）后重试 exit；禁止手改 state 机器字段');
      process.exit(1);
    }
  }
}

// 验证隔离「同一时刻只有一个写者」出口校验——读 state.evidence['subagent-execute'].handoffRequests：
// 存在条目且**至少一个无对应 handoffResult** ⇒ 在飞委托（写者未收工，跑全量判据会被未提交中间态
// 污染）：一律 BLOCKED（含恢复指引「待写入者收工后重跑 / 已作废则撤回」）；
// 全部有对应 result ⇒ 放行；已撤回（withdrawnAt + withdrawnBy 齐备）的 request 不构成在飞委托 ⇒
// 放行；无该证据对象 ⇒ 零输出。落点 = 出口校验流（与其余 violations / WARN 同风格，不新增独立命令
// 面）；判据经 inFlightHandoffRequests 单处求值（与 Return Contract 的 result 侧契约校验正交，不
// 重复判定）。
export function runInFlightHandoffGate({ node, state }) {
  if (!EXECUTE_FAMILY_NODE_IDS.has(node.id)) return;
  const inFlight = inFlightHandoffRequests(state.evidence?.['subagent-execute']);
  if (inFlight.length > 0) {
    const inFlightDetail = '存在在飞委托（handoffRequests 有 request 无对应 handoffResult）: '
      + inFlight.join(', ') + '——验证隔离要求同一时刻只有一个写者（写者未收工）';
    console.error('BLOCKED: ' + inFlightDetail);
    console.error('恢复: 待写入者收工后重跑——子代理回传后用 workflow-handoff.mjs result <task-id> <Return Contract> 记录结果再重试 exit；若该委托已作废（零提交复验失败 / 写边界被拒后遗弃），用 workflow-handoff.mjs withdraw <task-id> --by <来源> [--reason <原因>] 撤回后再重试 exit（撤回留痕 withdrawnAt/withdrawnBy，已撤回 = 终态，历史不删）');
    process.exit(1);
  }
}

// ---------- LESSONS 扫描（R1.8 · AC-18：开工前扫描可核对）----------
//
// 两条判据：① 每份 *-SUMMARY.md 含 `## LESSONS 扫描` 增量段；② 按任务 write_files 的路径段与该
// 段内应回应的条目编号（关键词求交、取前 5）必须逐条出现在该段里。段名 / 必填 / 位置三件事都来自
// 登记表（reference/artifact-templates.json 的 SUMMARY.increments）——位置语义由模板保真门禁按同一
// 条目执行，本门禁只判「在场 + 命中回应」，不写第二份位置判据（L-067）。
//
// 命中集算法（路径词元 → 条目关键词求交、取前 5）与 handoff request 的开工前打印**共用同一实现**
// （lib/lessons-hits.mjs）：执行者看到的集合必须就是出口验收的集合，两处各算一套必然分叉。

// 段名 / 必填来自登记表；登记表或模板缺席时退回段名常量并保持必填——扫描段由 AC-18 要求，不因模板
// 派生失败而免检（「模板缺失」只让模板派生判据跳过，不让扫描声明消失）。
async function lessonsScanRule() {
  const skeleton = await buildSkeleton('summary');
  const wanted = normalizeHeading(LESSONS_SCAN_SECTION);
  const entry = (skeleton.increments ?? []).find((item) => item.norm === wanted);
  if (entry && entry.kind === 'section') {
    return {
      name: entry.section,
      required: entry.required,
      pattern: entry.pattern ?? headingPattern(entry.section, 2),
      registered: true,
    };
  }
  return { name: LESSONS_SCAN_SECTION, required: true, pattern: headingPattern(LESSONS_SCAN_SECTION, 2), registered: false };
}

// write_files 原文（键 = 任务 id）：块提取与开标签解析在 lib/lessons-hits.mjs 的同一实现里，本处
// 只负责读 TASK.md——出口与开工前打印共用同一个提取，两侧的写面输入不会分叉。
async function taskWriteFiles(changeDir) {
  let text = '';
  try {
    text = await fs.readFile(path.join(changeDir, 'TASK.md'), 'utf8');
  } catch {
    return new Map();
  }
  return taskWriteFilesById(text);
}

// 编号在段内出现的判定：两侧非数字边界（L-501 不算命中 L-5012），大小写不敏感（执行者常写小写
// `l-501`）。转义集不含 `-`——字符类外的连字符本就是字面量，而在 `u` 标志下 `\-` 是非法转义
// （会抛 Invalid regular expression）。
function mentionsLessonsId(body, id) {
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  return new RegExp('(^|[^0-9])' + escaped + '(?![0-9])', 'iu').test(body);
}

// 每份 SUMMARY 的两条判据 → 问题描述数组（命中即由调用方计入 violations → BLOCKED）。
// TASK.md 或 .specs/LESSONS.md 缺席时对应输入为空：段在场判据照常，命中计算自然为空集（无条目可命中）。
async function lessonsScanProblems(changeDir, summaryFiles) {
  if (summaryFiles.length === 0) return [];
  const rule = await lessonsScanRule();
  const lessonsText = await fs.readFile(path.join(runRoot, '.specs', 'LESSONS.md'), 'utf8').catch(() => '');
  const entries = lessonsEntries(lessonsText);
  const writeFilesById = await taskWriteFiles(changeDir);
  const problems = [];
  for (const file of summaryFiles) {
    let content = '';
    try {
      content = await fs.readFile(path.join(changeDir, file), 'utf8');
    } catch (error) {
      // 读失败不得静默跳过（L-079：依赖解析失败必须可见）——判据无法求值本身就是问题，按同一分级上报。
      problems.push(file + ' 无法读取（' + String(error?.message ?? error) + '）——LESSONS 扫描判据无法求值');
      continue;
    }
    // 段界由 lib/section-body.mjs 单点决定（围栏内的 `## ` / `---` 是正文示例，不结束段体）。
    // 段缺席 → null（缺声明），与「段在场但正文为空」区分（后者由正文判据另行处理）。
    const body = sectionBody(content, rule.pattern, { level: 2, endOnSeparator: true });
    if (body === null) {
      if (rule.required) {
        problems.push(file + ' 缺 ## ' + rule.name + ' 段（SUMMARY 增量段须声明扫描结果与命中回应'
          + (rule.registered ? '；位置按登记表登记：自检方法之后' : '') + '）');
      }
      continue;
    }
    const taskId = file.replace(/-SUMMARY\.md$/iu, '');
    const hits = lessonsHits(lessonsPathTokens(writeFilesById.get(taskId) ?? ''), entries);
    const unanswered = hits.filter((hit) => !mentionsLessonsId(body, hit.id));
    if (unanswered.length > 0) {
      problems.push(file + ' 的 ## ' + rule.name + ' 段未回应命中条目 '
        + unanswered.map((hit) => hit.id + '（关键词: ' + hit.shared.join('、') + '）').join('、')
        + '——R1.8 要求逐条声明「仍适用 / 差异是 X」');
    }
  }
  return problems;
}

// SUMMARY 两段的**段头识别**（正则只表达「如何识别段」，段界交给 lib/section-body.mjs 单源）：
//   · 「6 维自查」允许模板标题的括注后缀（`## 6 维自查（生产代码改动必填 …）`）；
//   · 「自检方法」允许括号后缀——括号是说明不是段名，执行者常按模板标题原样书写。
// 行锚定（`^`）是必须的：段内正文里引用段名不是段头。
const SIX_DIM_HEADING_PATTERN = /^##\s*6\s*维自查/u;
const SELF_CHECK_METHOD_HEADING_PATTERN = /^##\s*自检方法(?:[（(][^）)\n]*[）)])?\s*$/u;

// 段体：围栏代码块里的 `## ` / `---` 是正文示例，不结束段体；围栏外的同级标题与分隔线照常结束。
function summarySixDimBody(content) {
  return sectionBody(content, SIX_DIM_HEADING_PATTERN, { level: 2, endOnSeparator: true });
}

function summarySelfCheckMethodBody(content) {
  return sectionBody(content, SELF_CHECK_METHOD_HEADING_PATTERN, { level: 2, endOnSeparator: true });
}

// execute / subagent-execute 出口校验每份 SUMMARY 含三个必填段 + 6 维自查非空 + 自检方法声明
// （brooks-review / cache-brooks / builtin-quickcheck 三级降级路径）+ LESSONS 扫描段与命中核对
export async function runSummarySectionsGate({ node, state }) {
  if (!EXECUTE_FAMILY_NODE_IDS.has(node.id)) return;
  const changeDir = path.join(runRoot, '.specs', state.activeChange ?? '');
  const violations = await verifySummaries(changeDir);
  // brooks-lint 自检方法审计：检查 6 维自查段是否声明了自检方法
  const summaryFiles = (await fs.readdir(changeDir).catch(() => [])).filter(f => f.endsWith('-SUMMARY.md'));
  for (const f of summaryFiles) {
    try {
      const content = await fs.readFile(path.join(changeDir, f), 'utf8');
      // 段界由 lib/section-body.mjs 单点决定（围栏代码块里的 `## ` 是正文示例，不结束段体；围栏外的
      // 同级标题与分隔线照常结束；`###` 级子标题如 "### 🟢 R1" 属段内内容——级别由 level 表达）。
      const sixDimBody = summarySixDimBody(content);
      // 6 维自查段非空——去掉所有标题行后剩余实质内容 ≥ 10 字符。按行过滤标题（/^\s*#/）比正则
      // 替换稳健：任何标题格式（emoji 🟢/中英文/数字）都不计入内容
      const dimBody = sixDimBody === null ? '' : sixDimBody.split('\n').filter(l => !/^\s*#/.test(l)).join('').trim();
      if (sixDimBody !== null && dimBody.length < 10) {
        violations.push(f + ' 的 6 维自查段无实质内容');
      }
      // 生产代码任务必填 ## 自检方法，声明 brooks-review 或 builtin-quickcheck。格式兼容：方法名行
      // 允许中文前缀/括号说明（如 "方法：brooks-review"），按关键词搜索而非 [a-z-]+ 硬匹配。段名
      // 允许带括号后缀（如 "## 自检方法（声明 brooks-review 或 builtin-quickcheck）"——括号为说明非
      // 段名部分，执行者常按模板标题原样书写导致旧正则不匹配落入"旧格式 WARN"；括号后缀与段名等价）。
      // 分隔符用 .?（任意字符）而非 \.?（字面点）：canonical 名 "brooks-review"/"builtin-quickcheck"
      // 是连字符，与既有 /brooks.?review/ 约定一致。真实项目端到端验证实证：方法名可能在段内后续行
      // （子代理列表写法）——段内全文搜索而非仅第一行。段界同样由单源决定（围栏内的示例标题不截断）
      const methodSection = summarySelfCheckMethodBody(content);
      const method = methodSection === null ? null
        : /brooks.?review|cache.?brooks|builtin.?quickcheck/i.exec(methodSection);
      if (!method) {
        // 旧格式 SUMMARY 无 ## 自检方法 段——若全文已声明 brooks-review/cache-brooks/builtin
        // （旧模板行为）按「段缺席」计入 violations（标题必须在场）；无任何自检声明同样 BLOCKED。
        if (/brooks.?review|cache.?brooks|builtin.?quickcheck/i.test(content)) {
          violations.push(f + ' 缺 ## 自检方法 段（须声明自检方法）');
        } else {
          violations.push(f + ' 缺 ## 自检方法 字段（必须声明 brooks-review 或 builtin-quickcheck）');
        }
      } else if (/builtin/i.test(method[0])) {
        // builtin 降级两级校验——① 必须声明不可用原因；② 必须含缓存尝试证据（已尝试 Read 插件缓存
        // 协议文件手动执行仍不可行——两级降级路径第 2 级；防「未尝试读缓存」的偷懒降级）。关键词
        // 声明级校验（设计边界：不做语义判断）；缺失 → BLOCKED
        if (!/brooks-lint 不可用|插件不可用|unavailable|N\/A/i.test(content)) {
          console.error('BLOCKED: SUMMARY 使用 builtin-quickcheck 未声明 brooks-lint 不可用原因;恢复: 在 ## 自检方法 段补原因（声明级校验——须含关键词: brooks-lint 不可用 / 插件不可用 / unavailable / N/A,如「brooks-lint 不可用(Skill 仅返回占位,插件执行体未加载)」）');
          process.exit(1);
        } else if (!/插件缓存|缓存协议|协议文件|plugins\/cache/i.test(content)) {
          console.error('BLOCKED: SUMMARY 使用 builtin-quickcheck 未声明缓存尝试证据（须先 Read 插件缓存协议文件）;恢复: 在 ## 自检方法 段声明缓存尝试（须含关键词: 插件缓存 / 缓存协议 / 协议文件 / plugins/cache,如「已 Read 插件缓存协议文件(~/.claude/plugins/cache/...)手动执行仍不可行」）');
          process.exit(1);
        }
      }
      if (sixDimBody !== null && !/brooks.?review|cache.?brooks/i.test(sixDimBody)) {
        console.error('BLOCKED: SUMMARY 的 6 维自查未声明使用 /brooks-review;恢复: 在 6 维自查段声明 /brooks-review 或理由');
        process.exit(1);
      }
    } catch {}
  }
  // LESSONS 扫描（AC-18）：每份 SUMMARY 的扫描段在场 + 命中条目逐条回应；缺失即计入 violations。
  const lessonsProblems = await lessonsScanProblems(changeDir, summaryFiles);
  if (lessonsProblems.length > 0) violations.push(...lessonsProblems);
  if (violations.length > 0) {
    console.error('BLOCKED: SUMMARY 关键段校验失败: ' + violations.join('; '));
    if (lessonsProblems.length > 0) {
      console.error('恢复: 按 flow-kit/templates/SUMMARY.md 在 ## 自检方法 之后补 ## LESSONS 扫描 段，并逐条写出命中条目编号与差异声明（无命中写「无 active 条目命中」）；命中来源 = TASK.md 该任务 write_files 的路径段 × .specs/LESSONS.md 条目的关键词行');
    }
    process.exit(1);
  }
}

// 重入重置后的委托满足判据（KI-10 双出口共用）：completedNodes 缺 subagent-execute 时，仅当
// ① evidence['subagent-execute'] 在场（真委托过）、② history 含本 change 更早的 subagent-execute
// exit-applied 事件、③ 该事件之后有本 change 的 reentry-applied 事件（证明 completedNodes 被重入
// 重置为前驱交集）三者同时成立才豁免。正常流程（handoff 在场但节点未 exit）或缺少任一审计事件
// 仍按越权委托拦截；takeoverApproved / direct 豁免与本判据无关、保持原样。
function reentryResetDelegationSatisfied(state) {
  if (!state.evidence || state.evidence['subagent-execute'] == null) return false;
  const activeChange = state.activeChange;
  if (typeof activeChange !== 'string' || activeChange === '') return false;
  const history = Array.isArray(state.history) ? state.history : [];
  let sawSubagentExit = false;
  for (const event of history) {
    if (!event || event.change !== activeChange) continue;
    if (event.event === 'exit-applied' && event.node === 'subagent-execute') {
      sawSubagentExit = true;
    } else if (event.event === 'reentry-applied' && sawSubagentExit) {
      return true;
    }
  }
  return false;
}

// execute 出口门禁：空退出豁免活性（收窄）+ 串行 pending 拦截 + done 任务 SUMMARY 完整性 +
// 越俎代庖检测 + 越权委托检测。返回 { exempt }——豁免活性（仅全并行 change 且显式豁免时成立），
// 由产物门禁消费（含串行任务时豁免不生效，产物/摘要校验照常执行）。
export async function runExecuteExitGate({ protocol, node, state, emptyExitApproved }) {
  if (node.id !== 'execute' || !state.activeChange) return { exempt: false };
  let exempt = false;
  const taskFile = path.join(runRoot, '.specs', state.activeChange, 'TASK.md');
  try {
    const taskContent = await fs.readFile(taskFile, 'utf8');
    // 解析 TASK.md 全部 task 的 {id, status, parallel}——开标签属性解析共享 task-parsing.mjs
    // （属性序无关、不读块内文本；与 workflow-state 路由同语义）
    const taskList = extractTaskBlocks(taskContent);
    const tasks = taskList.map(block => {
      const a = taskOpeningAttrs(block) || {};
      return { id: a.id, status: a.status, parallel: a.parallel };
    }).filter(t => t.id);

    // 串行 pending → BLOCKED（execute 任务没做完）——emptyExitApproved 不豁免串行 pending：豁免语义
    // 是"全 parallel 无串行可做时空退出"；存在未完成串行任务时豁免不应生效（防规划错误被豁免掩盖；
    // 豁免仅作用于后续产物校验跳过，审计提示保留）
    if (emptyExitApproved) {
      // 豁免前置条件（收窄）：TASK 存在任一串行任务块（parallel!=="true"，含缺省）时豁免不生效，
      // 无论该串行任务 pending 还是 done——陈旧标记不得跳过产物/摘要校验。
      if (tasks.some(t => !t.parallel)) {
        console.error('EMPTY-EXIT 未生效：本 change 含串行任务，豁免仅适用于全并行 change');
      } else {
        exempt = true;
        console.error('EMPTY-EXIT: execute 空退出豁免已生效(evidence.execute.emptyExitApproved)——审计记录:该 change 在无串行任务时显式豁免空退出');
      }
    }
    // serialPending 收窄为「可运行串行」（出口拦截集合收窄）：仅 deps ⊆ doneIds 的未完成串行计入
    // 拦截——deps 未满足的串行 pending 是等后续波次的合法中间态，放行由多趟路由按依赖拓扑分趟驱动。
    // doneIds 就地派生；deps 提取复用 taskDependsOn（<depends_on> 内容按 [,\s]+ 切分，与路由谓词
    // 同一解析口径），不新增状态。
    const doneIds = new Set(tasks.filter(t => t.status === 'done').map(t => t.id));
    const blockById = new Map();
    for (const block of taskList) {
      const a = taskOpeningAttrs(block);
      if (a && a.id) blockById.set(a.id, block);
    }
    const serialRunnable = tasks.filter(t =>
      !t.parallel && t.status === 'pending'
      && taskDependsOn(blockById.get(t.id) || '').every(d => doneIds.has(d)));
    if (serialRunnable.length > 0) {
      console.error('BLOCKED: execute 出口仍有串行 pending 任务: ' + serialRunnable.map(t => t.id).join(', ')
        + '——空退出豁免不适用于存在未完成可运行串行任务的情况(先完成该串行任务,或修正任务标记)');
      // 恢复动作按目录在哪分两种说法（唯一分叉在 guard-routing 的 recoveryActionText）：活动态给
      // advance 逃生口；目录已搬进归档时那一步走不通（advance 的产物推导读活动路径），只给可执行的
      // 那一步——把目录移回活动位置。
      console.error('恢复: ' + recoveryActionText(state.activeChange,
        '无可执行的常规恢复动作时，可用 workflow-state.mjs advance 渡过结构性死结（逃生口：使用后本节点须重新 entry 并重做交付记录）；常规缺产物/缺证据情形不适用'));
      process.exit(1);
    }

    // done 任务 ↔ SUMMARY 完整性：done 任务 ↔ <id>-SUMMARY.md 存在（结构级校验与 TASK 签名同源：
    // 任务完成声明须有对应产物）。缺失即 BLOCKED——执行遗漏（声称完成但无产物）不静默进归档。
    const ki8ChangeDir = path.join(runRoot, '.specs', state.activeChange ?? '');
    for (const tid of tasks.filter(t => t.status === 'done').map(t => t.id)) {
      if (!(await fileExists(path.join(ki8ChangeDir, tid + '-SUMMARY.md')))) {
        console.error('BLOCKED: done 任务 ' + tid + ' 缺少 ' + tid + '-SUMMARY.md——execute 产物不完整（任务完成须有对应 SUMMARY）');
        console.error('恢复: 补写 ' + tid + '-SUMMARY.md 后重试 exit;任务完成后补产物即可');
        process.exit(1);
      }
    }

    // 豁免机制：evidence（当前节点 execute）含 parallelTakeoverApproved: true 时跳过越俎代庖检测
    // （只保留串行 pending 检测）
    const executeEvidence = state.evidence['execute'];
    const takeoverApproved = !!(executeEvidence && executeEvidence.parallelTakeoverApproved);

    if (!takeoverApproved) {
      // 越俎代庖检测按 executionMode 分支：
      // - direct（逃生口）：串行任务主代理直写，不需 handoff；parallel 仍必须委托（防 execute 吞 parallel 回归）
      // - subagent（默认）：所有 done 任务需 handoff（统一委托下只能由子代理完成）
      const executionMode = state.executionMode ?? 'subagent';
      const he = state.evidence['subagent-execute'];
      const results = he && he.handoffResult ? he.handoffResult : {};
      let unauthorized;
      if (executionMode === 'direct') {
        unauthorized = tasks.filter(t => t.parallel && t.status === 'done' && !results[t.id]);
      } else {
        unauthorized = tasks.filter(t => t.status === 'done' && !results[t.id]);
      }
      if (unauthorized.length > 0) {
        console.error('BLOCKED: 任务被主代理直接标记 done（越俎代庖）' + (executionMode === 'direct' ? '，direct 模式下 parallel 任务仍必须委托子代理' : '，统一委托下只能由子代理完成并记录 handoff') + ': ' + unauthorized.map(t => t.id).join(', '));
        console.error('解决: 回退这些任务的 done 标记，重新委托子代理；或用 workflow-state.mjs record execute \'{"parallelTakeoverApproved":true}\' 显式豁免');
        process.exit(1);
      }
      // parallel 仍 pending → 合法（下一步 determineNode 路由到 subagent-execute）
    }

    // 越权委托检测（execute 出口第一道）——TASK 有 parallel done 任务 + completedNodes 无
    // subagent-execute + 非 direct 模式 + 协议含 subagent-execute 节点 → BLOCKED（[P] 任务应由
    // subagent-execute 节点委托——execute 阶段完成 [P] 是越权委托痕迹；handoff 记录存在但节点未
    // exit——真实项目端到端验证实证）。受控重入（archive → execute）会把 completedNodes 重置为
    // 前驱交集，而 subagent-execute 是 execute 的 sibling、不在交集里；仅当证据在场且历史证明本
    // change 曾 exit subagent-execute 且其后发生过 reentry-applied（重置由重入造成）时豁免。
    const ki10ParallelDone = tasks.filter(t => t.parallel && t.status === 'done').map(t => t.id);
    const ki10ProtocolHasSubagent = (protocol.nodes ?? []).some(n => n.id === 'subagent-execute');
    if (ki10ParallelDone.length > 0
        && !(state.completedNodes ?? []).includes('subagent-execute')
        && (state.executionMode ?? 'subagent') !== 'direct'
        && !takeoverApproved
        && ki10ProtocolHasSubagent
        && !reentryResetDelegationSatisfied(state)) {
      console.error('BLOCKED: TASK 有 parallel done 任务（' + ki10ParallelDone.join(', ')
        + '）但 subagent-execute 节点未 exit——[P] 任务须由 subagent-execute 节点委托（execute 阶段越权委托）');
      console.error('恢复: 经 subagent-execute 节点完成委托后再 exit;或说明越权委托原因');
      process.exit(1);
    }
  } catch {}
  return { exempt };
}

// AC 覆盖出口校验（verify 出口 BLOCKED / review 出口只汇总 WARN）——判据（纯判定）在
// lib/ac-coverage.mjs，本处只负责分级与打印：同一份判定两处消费，分支纪律因此只有一处表达。
//   · 判不了的两支按成因分开（与波次判据同口径，见 ac-coverage 文件头）：
//     ① **模板缺席**（段名无从派生）→ verify 出口打印「未校验（…）」且**不改变退出码**（判据没有
//        可判对象；未验证既不冒充通过也不冒充失败）。这是本出口唯一还会放行的「判不了」；
//     ② **工件内容不可判**——**change 自己的载体文件被删**（REQUIREMENT.md / TEST.md 不在）与承载段 /
//        清单读不出（REQUIREMENT 定位不到验收准则段 / TEST.md 定位不到第 1 轮段 / 没有 AC 编号 /
//        第 1 轮整段 N/A 而没有 1.1 矩阵）同属这一支 → 不是「判过且通过」：BLOCKED——删文件、
//        删段都不能换到放行。
//   · 真判过且缺覆盖：verify 出口 BLOCKED（点名缺失编号 + 「在 1.1 矩阵补行」的恢复指引）。
//   · review 出口：一条汇总 WARN（列缺失编号），不阻断、不影响退出码——review 出口今天不要求
//     TEST.md，权威判定在 verify 出口；两支「判不了」都不打印（不制造噪音）。
// 归档 change 与 verify 出口的既有豁免同源（历史归档不重判）。
export async function runAcCoverageGate({ node, state }) {
  if (node.id !== 'verify' && node.id !== 'review') return;
  if (!state.activeChange) return;
  if (await isArchivedChange(state.activeChange)) return;
  const coverage = await acCoverageReview(path.join(runRoot, '.specs', state.activeChange));
  if (coverage.unverified !== null) {
    if (node.id === 'verify') console.error(coverage.unverified.notice);
    return;
  }
  if (coverage.unjudgeable !== null) {
    if (node.id === 'review') return;
    for (const line of acCoverageUnjudgeableLines({ coverage, level: 'BLOCKED' })) {
      console.error(line);
    }
    process.exit(1);
  }
  if (coverage.missing.length === 0) return;
  if (node.id === 'review') {
    console.error(acCoverageSummaryLine({ coverage }));
    return;
  }
  for (const line of acCoverageReportLines({ coverage, level: 'BLOCKED' })) {
    console.error(line);
  }
  process.exit(1);
}

// verify 命令的等待预算默认值（毫秒）：15 分钟 = 文档化的两级基线实测约 8 分钟 + 近一倍余量。
// 默认值只此一处——纯函数的回落、环境变量缺省、超时支放宽建议的下限全部消费它（同一个事实两处表达
// 必然分叉：改一处漏一处时，上限与建议值会各说各话）。
const DEFAULT_VERIFY_TIMEOUT_MS = 900000;

// 等待预算解析：FLOW_COMET_VERIFY_TIMEOUT_MS 优先，非数字 / 0 / 负数一律回落默认（0 不是「不限时」：
// 按 0 去 spawn 等于每次 verify 都当场超时）。纯函数——只吃传入的 env、不读 process.env 全局，因此
// 「默认 / 覆盖 / 非数字 / 0」四种形态都能被场景直接断言。执行路径的唯一消费点在下方 runVerifyExitGate：
// 报文回显的预算就是真实生效的上限。
export function resolveVerifyTimeoutBudget(env = process.env) {
  const raw = env?.FLOW_COMET_VERIFY_TIMEOUT_MS ?? String(DEFAULT_VERIFY_TIMEOUT_MS);
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_VERIFY_TIMEOUT_MS;
}

// 「子进程被掐断」与「命令自己非零退出」是两种事实：恢复动作不同（等更久 / 去改命令），因此不能合成
// 一句报文。有退出码就是命令自己的结论。只认错误码：输出超过捕获上限（ENOBUFS）这类 spawn 错误同样
// 带 signal 且没有退出码，拿 signal 判超时会把它们一并说成超时——而加预算治不了缓冲上限。
// 两次 spawn 尝试（管道 / inherit 重试）共用这一份判定——分类口径不分叉。
function isTimeoutResult(r) {
  return r != null && r.error != null && r.error.code === 'ETIMEDOUT';
}

// verify 出口必须真实跑命令（严格版）——历史归档 change 豁免（过渡规则）。命令来源三级：TEST.md 的
// ## 验证命令 段 → state 的 verifyCommand → 项目探测回退。失败按 change 隔离计数（≥4 次要求用户
// 决策）。二段式执行（受限沙箱兼容）：首选管道式捕获，仅当 spawn 层被拒（EPERM）时以继承 stdio
// 重试同一命令（真实执行保持、退出码判定不变）。
export async function runVerifyExitGate({ protocol, node, state }) {
  if (node.id !== 'verify') return;
  if (await isArchivedChange(state.activeChange)) return;
  // AC 覆盖：结构判据先于命令执行——缺覆盖时不白跑一遍验证命令；「载体缺席」（文件 / 模板根本不在）
  // 只打印不判红（下面的「## 验证命令 / 产物」判据照常），「工件内容不可判」（含承载段被删掉）按
  // change 新旧分级（见 runAcCoverageGate）。
  await runAcCoverageGate({ node, state });
  // 越权委托兜底检测（verify 出口）——同 execute 出口的判定（TASK parallel done + completedNodes
  // 无 subagent-execute + 非 direct + 协议含 subagent-execute 节点 + 非重入重置豁免），verify 时
  // 仍未 exit → BLOCKED 兜底（execute 出口未拦截的提示）
  try {
    const ki9TaskText = await fs.readFile(path.join(runRoot, '.specs', state.activeChange ?? '', 'TASK.md'), 'utf8');
    const ki9TaskBlocks = extractTaskBlocks(ki9TaskText);
    const ki9Tasks = ki9TaskBlocks.map(block => {
      const a = taskOpeningAttrs(block) || {};
      return { id: a.id, status: a.status, parallel: a.parallel };
    }).filter(t => t.id);
    const ki9ParallelDone = ki9Tasks.filter(t => t.parallel && t.status === 'done').map(t => t.id);
    const ki9ProtocolHasSubagent = (protocol.nodes ?? []).some(n => n.id === 'subagent-execute');
    const ki9TakeoverApproved = !!(state.evidence?.execute && state.evidence.execute.parallelTakeoverApproved);
    if (ki9ParallelDone.length > 0
        && !(state.completedNodes ?? []).includes('subagent-execute')
        && (state.executionMode ?? 'subagent') !== 'direct'
        && !ki9TakeoverApproved
        && ki9ProtocolHasSubagent
        && !reentryResetDelegationSatisfied(state)) {
      console.error('BLOCKED: TASK 有 parallel done 任务（' + ki9ParallelDone.join(', ')
        + '）但 subagent-execute 节点未 exit——[P] 任务须由 subagent-execute 节点委托（verify 兜底拦截）');
      console.error('恢复: 经 subagent-execute 节点完成委托后再 exit;或说明越权委托原因');
      process.exit(1);
    }
  } catch {}
  const { spawnSync } = await import('child_process');
  let verifyCommand = null;
  // 1) TEST.md 的 ## 验证命令 段（首行代码块首行）
  const testDoc = path.join(runRoot, '.specs', state.activeChange ?? '', 'TEST.md');
  if (await fileExists(testDoc)) {
    const text = await fs.readFile(testDoc, 'utf8');
    // 段名允许括号后缀（与 ## 自检方法 段的括号后缀兼容风格一致——执行者按模板标题原样书写或补充
    // 说明时不被误 BLOCKED）
    const m = text.match(/##\s*验证命令(?:[（(][^）)\n]*[）)])?\s*\n\s*```[^\n]*\n([\s\S]*?)```/);
    if (m) verifyCommand = m[1].trim().split('\n').filter(l => l.trim() && !l.trim().startsWith('#')).join(' && ');
  }
  // 2) state 的 verifyCommand
  if (!verifyCommand && state.verifyCommand) verifyCommand = state.verifyCommand;
  // 3) 项目探测回退
  if (!verifyCommand) {
    if (await fileExists(path.join(runRoot, 'pingpong-tournament', 'pyproject.toml'))) verifyCommand = 'cd pingpong-tournament && python -m pytest tests/ -q';
    else if (await fileExists(path.join(runRoot, 'frontend', 'package.json'))) verifyCommand = 'cd frontend && npm test';
  }
  if (!verifyCommand) {
    console.error('BLOCKED: TEST.md 需声明 ## 验证命令 段（严格版要求）');
    process.exit(1);
  }
  // 等待预算的唯一消费点（解析在 resolveVerifyTimeoutBudget）：两次 spawn 尝试共用一个开始时间——
  // 报文里的「实际耗时」覆盖真实等待过的全部时间，而不只是最后一次尝试。
  const verifyTimeoutMs = resolveVerifyTimeoutBudget();
  const startedAt = Date.now();
  try {
    // 测试钩子（仅测试用途）：FLOW_COMET_VERIFY_FORCE_EPERM=1 使首次管道执行模拟 EPERM 拒绝——
    // 真实受限会话中命令在管道阶段不会启动，故跳过管道阶段直接产生 EPERM 结果，让降级路径可确定性
    // 自动化断言（生产触发条件是真实 spawn 层 EPERM，不经此钩子）
    const forceEperm = process.env.FLOW_COMET_VERIFY_FORCE_EPERM === '1';
    const first = forceEperm
      ? { status: null, error: Object.assign(new Error('spawn verify EPERM（FLOW_COMET_VERIFY_FORCE_EPERM=1 模拟受限沙箱拒绝）'), { code: 'EPERM' }), stdout: '', stderr: '' }
      : spawnSync(verifyCommand, { cwd: runRoot, shell: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: verifyTimeoutMs });
    const firstFailed = first.error != null || first.status !== 0;
    const epermDenied = first.error != null && (first.error.code === 'EPERM' || String(first.error.message ?? '').includes('EPERM'));
    if (firstFailed && epermDenied) {
      console.error('VERIFY-DEGRADED: ' + verifyCommand + '（沙箱管道受限，以 inherit 重试）');
      const r2 = spawnSync(verifyCommand, { cwd: runRoot, shell: true, stdio: 'inherit', timeout: verifyTimeoutMs });
      if (!(r2.error == null && r2.status === 0)) {
        // 降级重试同样要分两支：分类与退出码随失败对象带到 catch（stdout 语义不动）
        const e = new Error(r2.error != null ? String(r2.error.message) : ('exit code ' + r2.status));
        e.verifyTimeout = isTimeoutResult(r2);
        e.verifyExitCode = r2.status;
        e.verifyErrorCode = r2.error ? r2.error.code : null;
        throw e;
      }
    } else if (firstFailed) {
      // 非 EPERM 失败维持现状路径——抛出与既有 execSync 形态兼容的错误对象（stdout 优先展示）
      const e = new Error('Command failed: ' + verifyCommand + '\n' + String(first.stderr ?? ''));
      e.stdout = first.stdout;
      e.verifyTimeout = isTimeoutResult(first);
      e.verifyExitCode = first.status;
      e.verifyErrorCode = first.error ? first.error.code : null;
      throw e;
    }
  } catch (e) {
    // 实测耗时在计数落盘之前取（紧接着 spawn 返回，不含 state 写入的毫秒级开销）
    const elapsed = Date.now() - startedAt;
    // verify-fail 自动递增（无需 LLM 主动调用）——计数按当前 change 存储（verifyFailuresByChange，
    // 切换 change 不串扰；旧顶层字段迁移并入）
    const count = verifyFailuresFor(state) + 1;
    setVerifyFailuresFor(state, count);
    const file = await statePath(protocol);
    const bad = validateStateFields(state);
    if (bad.length) { console.error('BLOCKED: state 字段类型非法: ' + bad[0]); process.exit(1); }
    await writeJson(file, state);
    // 诊断先于决策（第 4 次失败也一样）：先按实际跑过的那次结果说清「是时间不够还是命令自己报错」
    // ——两支的恢复动作不同（放宽预算重跑 / 去改命令），再把「继续修 / 停止」的选择摆出来。
    // 判定用 e.verifyTimeout（isTimeoutResult 对实际结果分类）；退出码缺失时不编造（如重试没起来）。
    const detail = (e.stdout && e.stdout.length) ? e.stdout : e.message;
    // 退出码缺席时说清是哪一类 spawn 层错误（如 ENOBUFS）——「unknown」不该吞掉有名字的成因。
    const failReason = e.verifyExitCode != null
      ? 'exit ' + e.verifyExitCode
      : (e.verifyErrorCode ? 'spawn ' + e.verifyErrorCode : 'unknown');
    if (e.verifyTimeout) {
      console.error('BLOCKED: verify 超时（预算 ' + verifyTimeoutMs + 'ms，实际耗时 ' + elapsed + 'ms；已停止等待，但子进程可能仍在运行）: ' + verifyCommand);
      const suggested = verifyTimeoutMs < DEFAULT_VERIFY_TIMEOUT_MS
        ? DEFAULT_VERIFY_TIMEOUT_MS : verifyTimeoutMs * 2;
      console.error('恢复: 需要更长等待时设置 FLOW_COMET_VERIFY_TIMEOUT_MS=' + suggested + '（当前生效上限 ' + verifyTimeoutMs + 'ms）后重跑同一命令；重跑前先确认上一次的子进程已退出');
    } else {
      // 失败支全文不得出现 timeout 字样：「命令自己非零退出」的时间预算与结论无关，写进去只会把两种
      // 事实搅成一种。只说退出码（没有退出码时说明 spawn 层错误码）——detail 取自命令自己的输出，
      // 没有输出时才是错误消息。
      console.error('BLOCKED: verify 命令失败（' + failReason + '）: ' + verifyCommand);
    }
    if (detail) console.error(String(detail).slice(0, 500));
    if (count >= 4) {
      console.error('BLOCKED: verify 已失败 ' + count + ' 次，需用户决策（继续修 / 停止）。');
    } else {
      console.error('VERIFY-FAIL: ' + count + '/3');
    }
    process.exit(1);
  }
}

// Return Contract 校验——每个 delegated task 的 result 必须含 commitHash + greenEvidence；handoff
// guarded 落实——每个 result 的 completedChecks 必须包含 required-skill:subagent-execute.<skill>
// （skill 名从协议 requiredSkillCalls 读）。严格模式：旧格式非 JSON result（无 completedChecks
// 载体）同样 BLOCKED，无旧 change 豁免——补录/重录必须回传完整契约（含 completedChecks），不允许
// 历史格式绕过委托证明。
export function runReturnContractGate({ node, state }) {
  if (node.id !== 'subagent-execute') return;
  const he = state.evidence['subagent-execute'];
  const results = he && he.handoffResult ? he.handoffResult : {};
  const requiredChecks = (node.requiredSkillCalls ?? [])
    .map((binding) => 'required-skill:' + node.id + '.' + binding.skill);
  const violations = [];
  for (const [taskId, rec] of Object.entries(results)) {
    const r = typeof rec.result === 'object' && rec.result !== null ? rec.result : null;
    if (!r) { violations.push(taskId + ' 非 Return Contract（旧格式，缺 completedChecks）'); continue; }
    // 零提交语义对齐：request 记录 noCommit（write_files 为空，或全部字面路径可证明被 gitignore）的
    // 任务无提交可回传，豁免 commitHash 缺失断言（其余契约校验不变）——与 workflow-handoff 零提交
    // 跳过同构
    const taskReq = he.handoffRequests ? he.handoffRequests[taskId] : null;
    const noCommitTask = !!(taskReq && taskReq.noCommit === true);
    if (!r.commitHash && !noCommitTask) violations.push(taskId + ' 缺 commitHash');
    if (!r.greenEvidence || !r.greenEvidence.command) violations.push(taskId + ' 缺 greenEvidence');
    // redEvidence 缺失 = 违反 TDD RED 证据要求（BLOCKED）
    if (r && !r.redEvidence) {
      violations.push(taskId + ' 缺 redEvidence（须回传 TDD RED 证据）');
    }
    // completedChecks 严格校验（无旧 change 豁免）
    if (requiredChecks.length > 0) {
      const checks = Array.isArray(r.completedChecks) ? r.completedChecks : [];
      const missing = requiredChecks.filter((check) => !checks.includes(check));
      if (missing.length > 0) {
        violations.push(taskId + ' 缺 completedChecks: ' + missing.join(', '));
      }
    }
  }
  if (violations.length > 0) {
    console.error('BLOCKED: Return Contract 校验失败: ' + violations.join('; '));
    console.error('恢复: 子代理回传完整契约(含缺失字段)后用 workflow-handoff.mjs result 重录——本判据强制 TDD RED/GREEN 证据与 completedChecks;注意:若已记录 greenEvidence 而缺 redEvidence,时序防护会拦截事后补录(防掩盖缺 RED)——确认子代理真实执行过 TDD RED 且证据在对应 SUMMARY 中时,用 workflow-state.mjs record subagent-execute 合并写入真实 redEvidence(证据可溯源),或重新委托任务获取完整契约');
    process.exit(1);
  }
}

// subagent-execute 出口——done 任务缺 SUMMARY（新 change BLOCKED；旧 change 渐进 WARN）。已知边界：
// SUMMARY 段内容校验只查已存在的 SUMMARY；执行遗漏（声称完成无产物）不应静默进归档。
export async function runSubagentSummaryGate({ node, state }) {
  if (node.id !== 'subagent-execute' || !state.activeChange) return;
  const saTaskFile = path.join(runRoot, '.specs', state.activeChange, 'TASK.md');
  try {
    const saContent = await fs.readFile(saTaskFile, 'utf8');
    const saTasks = (saContent.match(/<task[^>]*>[\s\S]*?<\/task>/g) || [])
      .map(block => ({ id: (block.match(/id="([^"]+)"/) || [])[1] || null, status: (block.match(/status="([^"]+)"/) || [])[1] || null }))
      .filter(t => t.id);
    const saDir = path.join(runRoot, '.specs', state.activeChange ?? '');
    for (const t of saTasks.filter(t => t.status === 'done')) {
      if (!(await fileExists(path.join(saDir, t.id + '-SUMMARY.md')))) {
        console.error('BLOCKED: done 任务 ' + t.id + ' 缺少 ' + t.id + '-SUMMARY.md——subagent-execute 产物不完整（任务完成须有对应 SUMMARY）');
        console.error('恢复: 补写 ' + t.id + '-SUMMARY.md' + ' 后重试 exit;任务完成后补产物即可');
        process.exit(1);
      }
    }
  } catch {}
}

// 多趟完成判定（完成判定谓词决策·合取语义）——subagent-execute 每趟出口校验：
// ① 可委托集合必须为空：仍存在 p（parallel ∧ pending ∧ deps⊆done）→ 本趟未委派完即退 → BLOCK
//    「尚有可委托并行任务（继续委托）」（每趟须委托全部依赖已满足的并行任务）；
// ② 孤儿并行单独区分文案：parallel ∧ pending 且依赖链无法满足（直接依赖缺失，或陷入依赖环/被环
//    传递拖累）→ BLOCK「孤儿并行任务依赖无法满足（检查 depends_on）」——数据异常 fail-closed，
//    防静默跳过（三重防呆决策之二）。
// serial pending 不阻断：合法趟间态（回 execute 消化串行）——最终完成的另一支「无 serial pending」
// 由 execute 出口的串行 pending 校验把关，两支在流程推进中自然合取。
export async function runMultiPassCompletionGate({ node, state }) {
  if (node.id !== 'subagent-execute' || !state.activeChange) return;
  try {
    const mpContent = await fs.readFile(path.join(runRoot, '.specs', state.activeChange, 'TASK.md'), 'utf8');
    const mpBlocks = extractTaskBlocks(mpContent);
    const mpDoneIds = new Set(mpBlocks
      .map(taskOpeningAttrs)
      .filter((a) => a && a.status === 'done' && a.id)
      .map((a) => a.id));
    const delegable = eligibleParallelBlocks(mpBlocks, mpDoneIds);
    if (delegable.length > 0) {
      console.error('BLOCKED: 尚有可委托并行任务（继续委托）: ' + delegable
        .map((b) => (taskOpeningAttrs(b) || {}).id).join(', ') +
        '——多趟语义下每趟须委派全部依赖已满足的并行任务后才能退出');
      console.error('恢复: 继续委托上述任务（子代理回传 Return Contract 后再 exit）；若确需提前收尾，先调整其 depends_on 使其脱离可委派状态');
      process.exit(1);
    }
    const mpGraph = analyzeDependencyGraph(mpBlocks);
    const parallelPending = mpBlocks.filter((b) => {
      const a = taskOpeningAttrs(b);
      return a && a.parallel && a.status === 'pending';
    });
    let orphans = [];
    if (mpGraph.cyclic || mpGraph.missing.length > 0) {
      // doomed 闭包：直接依赖缺失的任务 ∪ 环上/被环拖累的任务，再传递扩散到一切（传递）依赖它们的
      // 任务——这些任务永远进不了可委派状态，一并视为孤儿。
      const doomed = new Set(mpGraph.cycleIds);
      for (const m of mpGraph.missing) doomed.add(m.id);
      let changed = true;
      while (changed) {
        changed = false;
        for (const [id, deps] of mpGraph.depsById) {
          if (doomed.has(id)) continue;
          if (deps.some((d) => doomed.has(d))) { doomed.add(id); changed = true; }
        }
      }
      orphans = parallelPending.filter((b) => {
        const a = taskOpeningAttrs(b);
        return a && a.id && doomed.has(a.id);
      });
    }
    if (orphans.length > 0) {
      console.error('BLOCKED: 孤儿并行任务依赖无法满足（检查 depends_on）: ' + orphans
        .map((b) => (taskOpeningAttrs(b) || {}).id).join(', ') +
        '——依赖引用了不存在的任务或陷入依赖环，永远无法进入可委派状态');
      console.error('恢复: 调整这些任务的 depends_on——指向真实存在且无环的任务 id 后重试；依赖环应在 plan 出口被前置拦截，执行期出现请核对 TASK.md 是否被手改');
      process.exit(1);
    }
  } catch {}
}

// ---------- 缺证据恢复指引的前置条件（record 自己的技能加载声明门） ----------
//
// record 除了写证据，还有一道前置门：节点技能加载声明标记（.specs/<change>/.skill-loads/<node>-*.json）
// 不在场时 BLOCKED。于是「照抄 record」在缺声明时走不通，而那道门的报文又把执行者推回 exit——恢复
// 路径被拆成两条报文里的两步。故缺声明时把前置条件与它的命令写进**同一段「恢复:」**（编排在
// evidenceRecoveryBlock），执行者按一条报文即可走完；已有声明时不加步骤。
//
// 判据与 record 前置门同形（<node>-*.json 任一在场即算已声明），但落点不同：state 命令族按状态入口
// 初始化的运行上下文解析 .specs/，守卫进程没有该上下文，只能按 runRoot 解析——目录解析（活动路径优先、
// 归档路径兜底）取状态族路径上下文模块（state-io）的同一实现 findSkillLoadsDir，不在此另写一份：本函数
// 只提供「声明在不在场」这一个判据，路径规则归它。
async function nodeSkillDeclared(nodeId, changeName) {
  if (!nodeId || !changeName) return false;
  const loadsDir = await findSkillLoadsDir(runRoot, changeName);
  if (loadsDir === null) return false;
  const prefix = nodeId + '-';
  return (await fs.readdir(loadsDir.dir).catch(() => []))
    .some((name) => name.startsWith(prefix) && name.endsWith('.json'));
}

// 守卫族的命令运行上下文（形状与状态命令族的 commandContext 相同）：脚本目录由本模块位置推导，
// 运行根 / 包根 / 协议路径取守卫运行上下文——协议路径是本次 guard 实际解析到的那一份（含 state 绑定），
// 命令自带的协议上下文因此与本次运行一致。导出给同族门禁（guard-gates）取用：守卫侧的命令装配
// 只有这一份上下文，各模块自行推一份必然在「架构化路径 / 协议绑定」上分叉。
export function guardCommandContext() {
  return { scriptsDir, runRoot, packageRoot, protocolPath };
}

// 本节点该声明哪些技能（单一实现：出口声明覆盖门的「要求覆盖」与恢复段的「照抄哪几条命令」共用
// 同一份判据）：协议 requiredSkillCalls 中 enforcement==='guarded' 且**非 handoff scope** 的条目
// ——handoff scope 的技能由子代理加载，协调者不加载也无法诚实声明（与 record 侧同一口径）；
// 适用性门控的绑定（design 的 ui-design）在判据不成立时不要求声明（非前端本就不加载它，「没声明」
// 不是缺陷），判据成立时与其它 guarded 技能同权。两处若各判一套，恢复段给出的命令会在下一次 exit
// 上被另一套判据点名——那正是「照抄走不通」的成因。过滤条件本身取自 protocol-utils（协议面事实）。
export async function declarationSkillNames(node, state) {
  const skills = guardedDeclarationSkills(node);
  if (skills.length === 0) return [];
  if (!skills.some((skill) => applicabilityGatedBinding(node, skill) !== null)) return skills;
  const frontend = await frontendCriterion(state?.activeChange);
  return skills
    .filter((skill) => applicabilityGatedBinding(node, skill) === null || frontend.applicable === true);
}

// 「怎么重新声明技能加载」的完整形态（命令文本的单一来源：缺证据恢复段的第一步、出口声明覆盖门的补齐
// 命令、门控绑定缺证据的补证据步骤三处都从这里取，与状态命令族同一装配 state-explain 的
// declarationCommands）——三面同时给全，缺一照抄后必被另一道门拦一次：
//   · 该节点**全部**协议文件 → 多个 --prompt（open / review 各两份：只给首份，覆盖门会点名另一份）；
//     前端 change 上还要并上该节点的条件提示词（design 的 2a-ui-design.md——入口会打印那一行，声明
//     却漏掉它，ui-design 的命令就与它该读的协议对不上）；
//   · 该节点的模板全清单 → --templates（零模板节点省略，省略即空集；漏了会被模板门拦下）；
//   · 技能按 declarationSkillNames 逐个展开——一条命令只写一个技能标记，故每个必需技能各一条。
// 没有任何 guarded 必需技能（自定义协议节点 / 只有 handoff 绑定的 subagent-execute）时退回协议面
// 已有的技能名（protocol-utils 的 declarationSkillFallback：实现技能 → 非 handoff 既有条目 → 占位符）。
//
// 返回命令条目 { skill, command }（命令文本的构造在 state-explain，本函数只决定「哪些技能」）。
function skillLoadDeclarationCommands({ node, skills, frontend }) {
  return declarationCommands({ node, skills, frontend, context: guardCommandContext() });
}

export async function nodeSkillLoadCommands({ node, state }) {
  const required = await declarationSkillNames(node, state);
  const targets = required.length > 0 ? required : [declarationSkillFallback(node)];
  const frontend = (NODE_CONDITIONAL_PROMPTS[node.id] ?? []).length > 0
    && (await frontendCriterion(state?.activeChange)).applicable === true;
  return skillLoadDeclarationCommands({ node, skills: targets, frontend });
}

// 单个技能的声明命令（入口 --prompt 冲突的兜底：标记声明的技能不在本节点目标集里时，仍要给一条
// 覆写该标记的命令）。与上面同一装配，不另拼一份文本。
export function guardDeclarationCommand({ node, skill, frontend = false }) {
  return declarationCommand({ node, skill, frontend, context: guardCommandContext() });
}

// record 命令与「这条命令怎么执行」的说明分行给出（两处恢复段共用）：命令单独成行才是可整行照抄的
// 片段——说明接在命令行尾时，整行丢给 shell 会把说明当成参数（载荷因此被拼成不合法 JSON：命令看起来
// 在场，照抄即失败）。说明行以「说明:」开头，与命令行的判别只靠行首（断言据此把两者分开）。
const RECORD_RETRY_NOTE = '说明: bash / PowerShell 可直接执行；cmd.exe 请把单引号换成双引号，'
  + '并转义载荷里原有的双引号';

// 任意节点 + 任意载荷的 record 命令（命令文本的唯一装配：脚本路径平台化 + 整条加引号 + 协议上下文）。
// 缺证据恢复段、门控补证据段、归档提名的补录命令三处都从这里取——各自拼一段，就只有在其中一条上
// 补得到协议上下文/引号形态，另外两条照抄即失败。
export function nodeRecordCommand(nodeId, payload) {
  return scriptCommand({
    scriptsDir,
    runRoot,
    script: 'workflow-state.mjs',
    args: ['record', nodeId, "'" + JSON.stringify(payload) + "'", ...protocolContextArgs(guardCommandContext())],
  });
}

function recordRecoveryCommand(node, completedChecks = []) {
  const payload = { summary: '<本节点完成摘要>' };
  if (completedChecks.length > 0) payload.completedChecks = completedChecks;
  return nodeRecordCommand(node.id, payload);
}

// 「补证据」恢复段（单一实现）：两个门禁点打印同一段——缺 Output Schema 字段
// （runEvidenceCompletionGate）与完全没有证据对象（guard-gates 的 requireNodeEvidence）。两处说的
// 是同一件事（节点已完成、证据不在），各自拼一份必然分叉：一条带协议上下文与前置声明步骤、另一条
// 只剩 record，照抄的人在半路撞上 record 自己的声明门，还要回头去另一条报文里找第二步的命令。
//
// 形态只由「本节点技能声明在不在场」决定，与哪道门命中无关：
//   · 声明已在场 → 一步：record 补证据；
//   · 缺声明     → 两步，按**执行顺序**（第一步声明技能加载、第二步 record）——record 有自己的前置
//                  门，照抄它之前必须先声明；步骤标注跟着各自的命令走（从上往下抄一遍就通）。
// lead 是**本门禁**对「它看到缺了什么」的点名（不同的门看到的缺项不同，恢复段的其余部分不随之分叉）；
// 命令文本、参数段、尾部重试提示与步骤编排都只在这里产出（返回值 = 该段按序打印的各行）。
// 异步只为读声明标记：两个调用点都在可 await 的位置（缺证据门在出口链上，调用位随之声明 async）。
export async function evidenceRecoveryBlock({ node, state, lead = null }) {
  const recordCommand = recordRecoveryCommand(node);
  const leadPrefix = lead === null ? '' : lead + '——';
  if (!state.activeChange || (await nodeSkillDeclared(node.id, state.activeChange))) {
    return [
      '恢复: ' + leadPrefix + '照抄下面的命令补齐它后重试 exit：',
      '      ' + recordCommand,
      '      ' + RECORD_RETRY_NOTE,
    ];
  }
  // 第一步的命令由协议派生（nodeSkillLoadCommands）：该节点全部协议文件（多个 --prompt）、每个
  // guarded 必需技能各一条（含该节点的模板全清单）。三面正是出口声明覆盖门与模板门核对的东西
  // ——旧形态只声明实现技能 + 首份协议、且不带模板清单时，照抄完同一 exit 仍会被拦（恢复步骤自己
  // 走不通）。单声明节点（只有一个必需技能）因此仍是一条命令，不因派生多出步骤。
  const declarations = await nodeSkillLoadCommands({ node, state });
  const placeholder = declarations.some((entry) => entry.skill === '<skill>');
  return [
    '恢复: ' + leadPrefix + '本节点还缺技能加载声明（.skill-loads/' + node.id + '-*.json，'
      + '新 change 下 record 会先被它拦下）'
      + (lead === null ? '——按下面的顺序走完两步后重试 exit：' : '；按下面的顺序走完两步后重试 exit：'),
    '      第一步 声明本节点技能加载'
      + (placeholder ? '（技能名按 entry 的 LOAD SKILL 行填，下面用 <skill> 占位）：' : '：'),
    ...declarations.map((entry) => '      ' + entry.command),
    '      第二步 补证据并重试 exit：',
    '      ' + recordCommand,
    '      ' + RECORD_RETRY_NOTE,
  ];
}

// 自动补 required-skill completedChecks——节点被完成即视为其实现 skill 已加载。分派（ui-design 门）：
// 仅「guarded 且适用性判据成立（判前端）」的登记绑定在**新 change** 上停止自动补——该绑定须真实
// skill-load 声明，由后续 missingRequiredSkillChecks 拦截；判据不成立（非前端）、旧 change（渐进
// 兼容——自动补写保持原语义，工件门照常 WARN）或未登记的绑定 → 逐字保持原自动补语义（其它节点/
// 绑定不受影响）。随后校验 Output Schema evidence 存在性。
export async function runEvidenceCompletionGate({ protocol, node, state, evidence }) {
  if ((node.requiredSkillCalls ?? []).length > 0) {
    const checks = Array.isArray(evidence.completedChecks) ? evidence.completedChecks : [];
    for (const binding of node.requiredSkillCalls ?? []) {
      const check = 'required-skill:' + node.id + '.' + binding.skill;
      const applicabilityGated = applicabilityGatedBinding(node, binding.skill) !== null;
      if (applicabilityGated && (await frontendCriterion(state.activeChange)).applicable) continue;
      if (!checks.includes(check)) checks.push(check);
    }
    evidence.completedChecks = checks;
  }
  const missingSchemaEvidence = missingRequiredSchemaEvidence(protocol, node, evidence);
  if (missingSchemaEvidence.length > 0) {
    console.error('BLOCKED: missing Output Schema evidence: ' + missingSchemaEvidence.join(', '));
    // 阻塞消息给可照抄的下一步：record 只写 summary 即视为产出证据（与判据同一口径），照抄执行后同一
    // exit 即可通过——不再让执行者从字段清单反推该跑什么命令。恢复段取单一实现（guard-gates 的前置
    // 门打印同一段）：缺声明时两步、声明在场时一步，两处同形（顺序、命令、协议上下文都同源）。
    console.error((await evidenceRecoveryBlock({ node, state })).join('\n'));
    process.exit(1);
  }
}

// 产物门禁 + 空退出豁免跳过面：仅当豁免活性成立（显式豁免且 TASK 无任何串行任务）时跳过产物校验
// （全 parallel 无 SUMMARY 属预期）；含串行任务的 change 豁免不生效，照常校验，不得静默放行。生效
// 时追加被跳过项清单（EMPTY-EXIT-SKIPPED）。
export async function runArtifactGate({ protocol, node, state, emptyExitApproved, emptyExitExempt }) {
  // 归档目录名不合规（AC-6）：本 change 的归档目录在盘上但名字不是 <YYYY-MM-DD>-<change-id> —— 这条
  // 规则先于在场判定失败，报文给期望格式 + 实际目录名 + 可照抄的改名命令。放在缺件之前：错名目录不是
  // 「某件产物不在场」，报成缺件会让人去补一件其实存在的产物（同一事实两种说法）。
  const archiveNameProblems = archiveDirNameNotice(state.activeChange, node.id);
  if (archiveNameProblems.length > 0) {
    for (const line of archiveNameProblems) console.error(line);
    process.exit(1);
  }
  const checkedArtifacts = await missingRequiredArtifacts(protocol, node, state.activeChange);
  let missingArtifacts = checkedArtifacts;
  if (emptyExitApproved && emptyExitExempt) {
    console.error('EMPTY-EXIT-SKIPPED: ' + (checkedArtifacts.length > 0 ? checkedArtifacts.join(', ') : '（无缺失产物项）'));
    missingArtifacts = [];
  }
  if (missingArtifacts.length > 0) {
    console.error('BLOCKED: missing Output Schema artifacts: ' + missingArtifacts.join(', '));
    process.exit(1);
  }
}

// 受适用性门控的绑定缺证据时的「怎么补」——两件事必须同一段给全，缺一照抄完都还会撞同一道门：
//   ① 真实 skill-load 声明：命令与缺证据恢复段同源（skillLoadDeclarationCommands——每个 guarded 必需
//      技能各一条，每条带该节点全部 --prompt（前端含条件提示词）与模板全清单）；
//   ② 带该 required-skill 的 record：出口只对**非**门控绑定自动补写，声明了却不把这条写进证据，同
//      一个 exit 仍会点名同一条（旧报文正是这个形态：占位提示词 + 不提 record = 死循环）。
// 前端判据在此不必再问一次：这条检查还能缺，前提就是本 change 为新 change 且判前端——判据不成立或
// 旧 change 时出口会把它自动补进证据（那里没有缺口），故条件提示词按适用计入。
function requiredSkillEvidenceRecovery({ node, evidence, missingChecks }) {
  // 声明目标与覆盖门同一份判据（guarded ∧ 非 handoff）：一次把该技能组全声明掉，下一步的覆盖门
  // 因此不会再点名任何一条。
  const gated = guardedDeclarationSkills(node);
  const declarations = skillLoadDeclarationCommands({
    node,
    skills: gated.length > 0 ? gated : [declarationSkillFallback(node)],
    frontend: true,
  });
  // 载荷写回**完整**清单（既有 ∪ 缺的）：只写缺的那条，会把另一条已成立的 gated 声明抹掉——下一次
  // exit 反过来点名它（同一个死循环的镜像形态）。
  const checks = Array.isArray(evidence?.completedChecks) ? [...evidence.completedChecks] : [];
  for (const check of missingChecks) if (!checks.includes(check)) checks.push(check);
  return [
    '恢复: ' + missingChecks.join('、') + ' 不再由出口自动补写（guarded + 适用性判据成立）'
      + '——按下面的顺序走完两步后重试 exit：',
    '      第一步 声明本节点技能加载：',
    ...declarations.map((entry) => '      ' + entry.command),
    '      第二步 补证据（record 载荷带上 ' + missingChecks.join('、') + '）：',
    '      ' + recordRecoveryCommand(node, checks),
    '      ' + RECORD_RETRY_NOTE,
  ].join('\n');
}

// required-skill / augmentation 声明门禁：适用性门控绑定缺的是「真实 skill-load 声明 + 带上该条的
// 证据」（出口对该绑定不再自动补写）——恢复段两件事同一段给全（判据与该门同源：applicabilityGatedBinding
// 查询，不另写键表；命令装配与缺证据恢复段同源 skillLoadDeclarationCommands，不手拼半边命令）。
export function runRequiredEvidenceGate({ node, evidence }) {
  const missingRequired = missingRequiredSkillChecks(node, evidence);
  if (missingRequired.length > 0) {
    console.error('BLOCKED: missing required Skill evidence: ' + missingRequired.join(', '));
    const gatedMissing = missingRequired.filter((check) => (node.requiredSkillCalls ?? []).some((binding) => binding
      && 'required-skill:' + node.id + '.' + binding.skill === check
      && applicabilityGatedBinding(node, binding.skill) !== null));
    if (gatedMissing.length > 0) {
      console.error(requiredSkillEvidenceRecovery({ node, evidence, missingChecks: gatedMissing }));
    }
    process.exit(1);
  }
  const missingAugmentations = missingAugmentationChecks(node, evidence);
  if (missingAugmentations.length > 0) {
    console.error('BLOCKED: missing augmentation evidence: ' + missingAugmentations.join(', '));
    process.exit(1);
  }
}
