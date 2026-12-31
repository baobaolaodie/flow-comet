// 节点门禁（守卫模块）：entry 链 + 出口前置 / 文件纪律 / 节点结构 门禁。
//
// 判据只在本模块一处实现（入口零内联副本）；门禁命中即 BLOCKED + 恢复指引（单轨，无分级旁路）。
// 门禁命中即显式报出原因并按 fail-closed 拒绝（未验证 ≠ 通过）。

import { promises as fs } from 'fs';
import path from 'path';
import { validateStateFields } from '../state-schema.mjs';
import {
  NODE_PROTOCOL_FILES,
  nodeTemplateDeclaration,
  templateKeyFromArtifactName,
  templateKeyOf,
  templatePointerPath,
} from '../protocol-utils.mjs';
import {
  EXECUTE_FAMILY_NODE_IDS,
  TASK_SET_SIGNATURE_ALGO,
  analyzeDependencyGraph,
  applyFixRollbackRound,
  findParallelWriteConflicts,
  parseTaskSetSignature,
  resolveFixRollbackDecision,
  resolveFixRollbackState,
  sameTaskSetSignature,
  taskSetSignature,
  taskSetSignatureVersionSkew,
} from '../route-node.mjs';
import { taskOpeningAttrs, taskBlocks as extractTaskBlocks } from '../task-parsing.mjs';
import { runRoot, fileExists, writeJson } from './guard-state-io.mjs';
import { runGitCapture } from './git-capture.mjs';
import {
  TEMPLATE_FALLBACK_SECTION_PATTERNS,
  buildSkeleton,
  headingPattern,
} from './guard-artifact-skeleton.mjs';
import { frontendCriterion } from './guard-uidesign.mjs';
// 波次段解析与「波次 = 依赖层级的投影」判定（纯判定模块）：plan 出口与 replan 重校段共用同一
// 判定、同一分级出口（waveReviewOutcome / parallelGapOutcome）——波次散文检测与波次投影判据取用
// 同一个 waveSectionBody（段体本身由 lib/section-body.mjs 单点切片）。
import {
  parallelGapOutcome,
  parallelGapReview,
  waveProjectionReview,
  waveReviewOutcome,
  waveSectionBody,
} from './wave-projection.mjs';
import {
  archiveDirNameNotice,
  archivedChangeLocation,
  declaredRequiredArtifacts,
  evidenceFor,
  hasEvidenceField,
  hasNonEmptyHandoffResult,
  missingRequiredArtifacts,
  missingRequiredSchemaEvidence,
  nextNode,
  recoveryActionText,
  templateSectionPatterns,
  unspecifiedPathsNotice,
} from './guard-routing.mjs';
// 结构化预检（exit --preflight）的子集由既有门禁与既有的产物路径判据组成：本节点声明工件的
// 存在性消费出口产物门禁的**同一条判据**（guard-routing 的 declaredRequiredArtifacts——枚举 +
// 路径解析 + 在场判定，预检不另写一份），SUMMARY 关键段来自证据/产物门禁族，骨架判据与 TASK 7
// 字段来自模板保真门禁族——预检自身不复制段形实现，也不新造一份节点→产物映射。
// 声明面两道门共用同一份派生（declare 命令 + 该声明哪些技能）：出口覆盖门与缺证据恢复段的命令必须
// 同集合，否则「照抄报文」会在下一次 exit 上撞上另一套判据。
import {
  declarationSkillNames,
  evidenceRecoveryBlock,
  nodeRecordCommand,
  nodeSkillLoadCommands,
  runAcCoverageGate,
  runSummarySectionsGate,
} from './guard-evidence-gates.mjs';
// 写面元素提取与条目边界（剥注释 → 行切 → 分号容错切 → trim → 滤空）的唯一实现在 lib/lessons-hits.mjs：
// 伪并行启发式只是它的一个消费方（另两个是 handoff 的提交子集校验与 task-graph 的路径解析）。元素名
// 大小写无关（`<WRITE_FILES>` 与 `<write_files>` 是同一种元素）——与 7 字段门的在场判定同口径，本处
// 不另写标签正则（元素名少一个 /i 的副本会让这类任务静默掉出告警面）。
import { taskWriteFilesById, writeFilesEntries } from './lessons-hits.mjs';
import { evaluateArtifact, formatIssueParts, runTaskSevenFieldGate } from './guard-template-fidelity.mjs';
// 协调者禁令的常量落在中立模块（跨族共用的措辞不进任何一族）：本模块只是取用方，状态命令族同理。
import { COORDINATOR_NOTICE } from './state-explain.mjs';
// 声明标记目录的路径规则（活动路径优先、归档兜底）归状态族的路径上下文模块，与 record 前置门同一份
// 实现——guard → state-* 是允许的单向边；规则若留在守卫族，状态 CLI 会为它加载整个守卫图。
import {
  changeLocationFailureMessage,
  findSkillLoadsDir,
  resolveChangeDir,
} from './state-io.mjs';
// 声明标记的协议文件提取（protocols 数组 ∪ protocol 单值的 basename 归一）由状态族单源提供：
// skill-load 写入侧与出口覆盖判据读同一份实现——各写一份时「旧标记里存完整绝对路径」这条口径
// 会在一边生效、另一边判失配。
import { markerProtocolBasenames } from './state-skillmarkers.mjs';
// 段界（同级标题 / 围栏 / 分隔线 / 文末）与围栏行语法取 lib/section-body.mjs 的唯一实现：REVIEW
// 发现区、旧发现段与 LESSONS 模板样例段此前各写一份按行扫标题的实现，围栏代码块里的 `## ` 会把
// 段体截断（发现区的后果是「围栏之后的发现整段消失」）。
import { isFenceLine, scanHeadings, sectionBody } from './section-body.mjs';

// 节点 → 合法 exit 的前置条件（对齐 flow-kit 阶段门 + flowkit.*.v1 evidence）
const NODE_TRANSITION_GATES = {
  open:             { evidence: ['intake-summary'] },
  design:           { evidence: ['design-summary'] },
  plan:             { evidence: ['plan-summary'] },
  execute:          { evidence: ['implementation-summary'] },
  'subagent-execute':{ evidence: ['handoff-result'] },
  review:           { evidence: ['review-summary'] },
  verify:           { evidence: ['verification-result'] },
  archive:          { evidence: ['archive-summary'] },
};

// REVIEW.md 发现区解析——发现的合法位置是模板位置 `### 2.2 …详细发现`（REVIEW 模板的结构子段）；
// 旧形态 `## 发现` 段（历史 REVIEW 的写法）继续按同一套条目口径解析，供迁移提示（位置不对即拦）。
// 发现项有两种合法书写形态：① 列表项（"- **" 无序 / "1. **" 有序，两种列表形态同口径解析）；
// ② 模板范例形态（flow-kit/templates/REVIEW.md 2.2 的书写样例 `### 🔴 R<x> · <名字>：<结论>` +
// 粗体字段行）——模板位置下以严重度 token 起头的 H3 同样是发现，标题行即条目自身的第一行（处置
// 标记按该行判定）。不以严重度 token 起头的 H3（如 `### Major`）仍是严重度分区。旧 `## 发现` 段
// 保持列表项口径（历史写法，避免把分区标题误判成发现）。"无"条目（"- 无" / "无（...）"）表示该
// 级别无发现，豁免。条目块包含其后的非空续行，直到空行 / 下一条目 / 下一个标题。严重度只取该条目
// 自身的标题/行首——所属 "### Major" 分区，或标题（加粗部分 / H3 严重度 token）内带级别信息；
// 条目正文引用他条的 [Major] 字样不改变本条严重度。返回
// { title, scope, lines, isMajor, isMinor, ordinal }——isMinor 只认显式判为 Minor 的形态（### Minor
// 分区 / [Minor] 标签 / 🟢 前缀），未标严重度的条目不假装是 Minor（Minor 判定理由门禁据此不误判）。
const REVIEW_FINDING_ITEM_RE = /^\s*(?:[-*+]|\d+[.)])\s*\*\*(.+?)\*\*/;
const REVIEW_SEVERITY_TOKEN_RE = /^(?:🔴|🟡|🟢|\[\s*(?:critical|major|minor)\s*\])\s*/iu;
const REVIEW_DISPOSITION_RE = /\[已修\]|\[升级\]|\[转待办\]/;
const REVIEW_MAJOR_LABEL_RE = /\[\s*Major\s*\]/i;
const REVIEW_MINOR_LABEL_RE = /\[\s*Minor\s*\]/i;
const REVIEW_ADJUDICATION_RE = /用户裁决\s*[:：]\s*接受延期/;
// Minor 判定理由的固定形态：条目块内以「判 Minor：」开头的一行（后接一句话理由）。只做结构级
// 判定（行首标签存在即视为已自证）——行首的列表记号 / 引用记号是 Markdown 行级噪音，不改变该行
// 的标签身份，故允许出现在标签之前。
const REVIEW_MINOR_JUSTIFICATION_RE = /^\s*(?:(?:[-*+]|\d+[.)])\s+|>\s*)*判\s*Minor\s*[:：]/;
// 旧形态段的「空段」形态：占位词与「无」条目不构成内容（迁移提示只在旧段真有内容时给）。
const REVIEW_FINDINGS_PLACEHOLDER_RE =
  /^(?:[-*+]\s*)?(?:\*\*)?(?:无|不适用|未涉及|无变更|N\/A|—|（无）|\(无\))(?:\*\*)?[。.；;，,]?$/iu;

// 发现区作用域基准从 REVIEW 骨架派生（模板 `### 2.2 6 维诊断 · 详细发现（4 要素…）` → 结构子段
// 「详细发现」）——段名归一是骨架模块的单一实现，此处不另写段名正则。模板缺席 → primary=null，
// 模板位置判据整体跳过（模板派生判据不臆造；旧形态解析与处置校验照常）。同一父段的其它
// 结构子段（2.0 / 2.1 / 2.3）在模板位置作用域内结束该子段；段内其它 H3（如 brooks 输出的
// `### 🔴 R1 …` 分区）是严重度分区，不结束作用域。
async function reviewFindingScope() {
  const skeleton = await buildSkeleton('REVIEW');
  const subsections = skeleton.derived ? skeleton.structureSubsections : [];
  const primary = subsections.find((entry) => entry.norm.includes('详细发现')) ?? null;
  return {
    primary: primary === null ? null : primary.pattern,
    siblings: primary === null
      ? []
      : subsections
        .filter((entry) => entry !== primary && entry.parentNorm === primary.parentNorm)
        .map((entry) => entry.pattern),
    // 模板文件（登记表声明值；模板缺席时也可读）——作用域不可读的报文要点名恢复哪一份模板。
    templateFile: skeleton.file,
  };
}

// 作用域不可读（模板缺席 / 登记表缺结构子段）时，模板位置「### 2.2 …详细发现」下的发现形态行数。
// 只服务「不可读 → BLOCK」方向：识别不到该段时返回 0（退回既有 legacy 解析，不臆造作用域）；
// 识别到就说明解析器确实看不见这些条目——覆盖校验不能把「读不到」当作「没有」。
// 段名片段是登记表 structureSubsections 的「2.2 6 维诊断 · 详细发现（…）」；段名清单的派生权威在
// 骨架模块，本处只在模板缺席（骨架不可派生）时做识别，不参与任何段形校验。
const REVIEW_TEMPLATE_FINDINGS_HEADING_RE = /详细发现/u;
// 兄弟结构子段按**编号形态**识别：`### 2.0` / `### 2.1` / `### 2.3` …（`<数字>.<数字>` 且其后不再是
// 点或数字——`### 2.2.1` 是更深编号，按分区继续）。只有编号且不等于当前 findings 段号的 H3 才结束
// 作用域；`### Security` / `### Major` 等任意非编号 H3 与 findings 解析器同口径按分区继续——正常
// 解析器只把登记表里的兄弟子段当结束，不可读时没有登记表可依，这里用编号形态作为代理（不新增第二份
// 段名表）。严重度 token 的 H3 仍是模板范例形态的发现条目（单独计数）。
const REVIEW_SIBLING_SUBSECTION_RE = /^(\d+\.\d+)(?![.\d])/u;
function reviewSiblingSubsectionNumber(text) {
  const matched = REVIEW_SIBLING_SUBSECTION_RE.exec(String(text).trim());
  return matched === null ? null : matched[1];
}
function reviewUnreadableTemplateFindings(text) {
  const { lines, headings } = scanHeadings(text);
  const findingsHeading = headings.find((heading) => heading.level === 3
    && REVIEW_TEMPLATE_FINDINGS_HEADING_RE.test(heading.text));
  if (findingsHeading === undefined) return 0;
  const findingsNumber = reviewSiblingSubsectionNumber(findingsHeading.text);
  const bodyHeadings = [];
  let end = lines.length;
  for (const candidate of headings) {
    if (candidate.index <= findingsHeading.index) continue;
    if (candidate.level === 2) { end = candidate.index; break; }
    if (candidate.level === 3) {
      // 严重度 token = 发现条目（模板范例形态），单独计数；其余 H3：编号且非本段号 = 兄弟结构子段
      //（结束作用域），任意非编号 H3（### Security / ### Major / ### Critical …）= 分区，继续计数。
      if (REVIEW_SEVERITY_TOKEN_RE.test(candidate.text)) {
        bodyHeadings.push(candidate);
        continue;
      }
      const candidateNumber = reviewSiblingSubsectionNumber(candidate.text);
      if (candidateNumber === null || candidateNumber === findingsNumber) continue;
      end = candidate.index;
      break;
    }
  }
  let count = bodyHeadings.length;
  for (let index = findingsHeading.index + 1; index < end; index += 1) {
    const trimmed = lines[index].trim();
    if (trimmed === '' || /^#{1,6}\s/u.test(trimmed)) continue;
    if (REVIEW_FINDINGS_PLACEHOLDER_RE.test(trimmed)) continue;
    if (REVIEW_FINDING_ITEM_RE.test(lines[index]) || REVIEW_DISPOSITION_RE.test(trimmed)) count += 1;
  }
  return count;
}

// H3 条目形态的严重度从标题前缀的严重度 token 派生（模板范例的 🔴/🟡/🟢；另接受文字标签形态的
// [Critical]/[Major]/[Minor]）——延期裁决门禁对 H3 条目与列表项同口径。
function reviewSubheadingIsMajor(heading) {
  const token = (String(heading).match(REVIEW_SEVERITY_TOKEN_RE) ?? [])[0] ?? '';
  if (/🔴|🟡/u.test(token) || /critical|major/iu.test(token)) return true;
  return REVIEW_MAJOR_LABEL_RE.test(heading);
}

// H3 条目的 Minor 形态（模板范例的 🟢 / 文字标签 [Minor]）——与 reviewSubheadingIsMajor 同一派生面。
function reviewSubheadingIsMinor(heading) {
  const token = (String(heading).match(REVIEW_SEVERITY_TOKEN_RE) ?? [])[0] ?? '';
  if (/🟢/u.test(token) || /minor/iu.test(token)) return true;
  return REVIEW_MINOR_LABEL_RE.test(heading);
}

function reviewFindingsItems(text, scope = { primary: null, siblings: [] }) {
  const items = [];
  let mode = 'none'; // 'none' | 'legacy'（旧 ## 发现）| 'primary'（模板位置 2.2）
  let severity = '';
  let current = null;
  const pushCurrent = () => { if (current) { items.push(current); current = null; } };
  // 段界（哪些标题行真的开 / 闭一段）由 lib/section-body.mjs 的围栏感知扫描给出：围栏代码块里的
  // `## ` / `### ` 是条目正文里的 Markdown 示例，不是段界——旧实现把它们当结构标题，一段代码块
  // 之后 `## ` 会重置发现区，其后的发现条目整段消失（处置标记门禁因此对它们形同虚设）。分区语义
  // 仍在下面：模板位置下的严重度分区是作用域内的分区，兄弟结构子段才结束作用域。
  const { lines, headings } = scanHeadings(text);
  const headingAt = new Map(headings.map((heading) => [heading.index, heading]));
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const heading = headingAt.get(index);
    if (heading !== undefined && heading.level === 2) {
      pushCurrent();
      severity = '';
      mode = /^发现/.test(heading.text) ? 'legacy' : 'none';
      continue;
    }
    if (heading !== undefined && heading.level === 3) {
      pushCurrent();
      if (mode === 'primary') {
        // 兄弟结构子段结束模板位置作用域；其余三级标题只是严重度分区
        if ((scope.siblings ?? []).some((pattern) => pattern.test(line))) {
          mode = 'none';
          severity = '';
          continue;
        }
        // 模板范例形态：严重度 token 起头的 H3 = 发现条目（标题行即条目自身第一行，处置标记
        // 与列表项同口径按该行判定），续行是粗体字段 / 正文，直到空行或下一个标题。
        const headingText = heading.text;
        if (REVIEW_SEVERITY_TOKEN_RE.test(headingText)) {
          current = {
            title: headingText.replace(REVIEW_SEVERITY_TOKEN_RE, '').trim() || headingText,
            scope: 'primary',
            lines: [line],
            isMajor: reviewSubheadingIsMajor(headingText),
            isMinor: reviewSubheadingIsMinor(headingText),
          };
          continue;
        }
        severity = headingText;
        continue;
      }
      if (mode === 'none' && scope.primary !== null && scope.primary.test(line)) {
        mode = 'primary';
        severity = '';
        continue;
      }
      severity = heading.text;
      continue;
    }
    if (mode === 'none') continue;
    const m = line.match(REVIEW_FINDING_ITEM_RE);
    if (m) {
      pushCurrent();
      const title = m[1].trim();
      current = {
        title,
        scope: mode,
        lines: [line],
        isMajor: /^major\b/i.test(severity) || REVIEW_MAJOR_LABEL_RE.test(title),
        isMinor: /^minor\b/i.test(severity) || REVIEW_MINOR_LABEL_RE.test(title),
      };
      continue;
    }
    if (current) {
      if (line.trim() === '') pushCurrent();
      else current.lines.push(line);
    }
  }
  pushCurrent();
  items.forEach((item, i) => { item.ordinal = i + 1; });
  return items;
}

// 旧形态 `## 发现` 段是否有实质内容（占位词 / 子标题 / 空行不计）：写在旧段而模板位置无条目时
// 触发迁移提示——只在旧段真有内容时给，避免空段或只写「无」的旧 REVIEW 被误报。
function reviewLegacyFindingsHasContent(text) {
  // 段界与发现区解析同一来源（scanHeadings）：围栏代码块里的 `## ` 不结束旧段
  const { lines, headings } = scanHeadings(text);
  const legacyAt = new Map(headings.filter((heading) => heading.level === 2)
    .map((heading) => [heading.index, /^发现/.test(heading.text)]));
  let inLegacy = false;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (legacyAt.has(index)) {
      inLegacy = legacyAt.get(index);
      continue;
    }
    if (!inLegacy) continue;
    if (/^#{3,6}\s+/.test(line)) continue;
    const trimmed = line.trim();
    if (trimmed === '' || REVIEW_FINDINGS_PLACEHOLDER_RE.test(trimmed)) continue;
    return true;
  }
  return false;
}

// 四要素字段的**字段标签**（Symptom / Source / Consequence / Remedy，允许尾冒号）：一条发现的字段行
// 不是与它并列的另一条发现。精确匹配完整标签（允许尾冒号）——"Source maps expose paths" 这类以
// Source 开头的真实发现标题不得被前缀匹配误豁免。
const REVIEW_FIELD_TITLE_RE = /^(?:Symptom|Source|Consequence|Remedy)\s*:?\s*$/i;
function reviewIsFieldTitle(title) {
  return REVIEW_FIELD_TITLE_RE.test(String(title).trim());
}

// 发现条目本身（排除不是发现的条目）：
// · "无" 条目（"- 无" / "无（...）"）表示该级别无发现；
// · 四要素字段行：REVIEW 发现条目的 Symptom/Source/Consequence/Remedy 是 brooks 审查输出的字段行
//   （带 ** 加粗），不是与条目并列的发现——不排除会把字段行当成"缺处置的发现"。
// 处置标记 / 延期裁决 / Minor 判定理由 / 裁决段落归属四处门禁共用这一口径：同一豁免清单各写一份
// 必然分叉。
function reviewRealFindings(items) {
  return items
    .filter((item) => !/^无/.test(item.title))
    .filter((item) => !reviewIsFieldTitle(item.title));
}

// 发现区条目处置标记存在性：返回缺处置状态标记（[已修]/[升级]/[转待办]）的条目标题列表——结构级
// 校验（不做语义判断：标记存在即视为已处置）。发现项（含 Minor；无序与有序条目同口径，均不得
// "记录后无声消失"）的处置标记以该条目自身标题/行首为准——正文引用他条标记不参与判定。
function reviewFindingsMissingDisposition(text, scope = { primary: null, siblings: [] }) {
  return reviewRealFindings(reviewFindingsItems(text, scope))
    .filter((item) => !REVIEW_DISPOSITION_RE.test(item.lines[0]))
    .map((item) => item.title);
}

// 记录里的**完整** id token：字母 1..8 + 可选 -/– + 数字 1..4，前后不得再是字母 / 数字 / 下划线 /
// 连字符 / 短破折号。F10 不会命中 F1，F1-2 也不是 F1；归一后比较（F-1 与 F1 是同一个发现——
// 归档来源门用的正是 normalizeKnownIssueId，两处同一口径）。
const REVIEW_ADJUDICATION_ID_TOKEN_RE = /(?<![\p{L}\p{N}_–-])([A-Za-z]{1,8}[-–]?\d{1,4})(?![\p{L}\p{N}_–-])/gu;
function reviewRecordMentionsFindingId(record, id) {
  const wanted = normalizeKnownIssueId(id);
  for (const matched of String(record).matchAll(REVIEW_ADJUDICATION_ID_TOKEN_RE)) {
    if (normalizeKnownIssueId(matched[1]) === wanted) return true;
  }
  return false;
}

// 标题在记录中的出现也是**完整 token**：标题以 ASCII 词字符（字母 / 数字 / 下划线 / 连字符）开头或
// 结尾时，紧邻处不得继续是同类字符——标题「F1」不得命中「F10」的左前缀（中文紧邻不算词延续，
// 与归档来源的 id 归一无关）。逐处扫描而非一次 includes，命中的第一处不成立时继续找下一处。
const REVIEW_TITLE_BOUNDARY_RE = /[A-Za-z0-9_–-]/;
function reviewRecordMentionsTitle(record, title) {
  const needle = String(title).trim();
  if (needle === '') return false;
  const text = String(record);
  let from = 0;
  while (from <= text.length) {
    const index = text.indexOf(needle, from);
    if (index < 0) return false;
    const before = index === 0 ? '' : text[index - 1];
    const after = index + needle.length >= text.length ? '' : text[index + needle.length];
    const beforeOk = before === '' || !REVIEW_TITLE_BOUNDARY_RE.test(before);
    const afterOk = after === '' || !REVIEW_TITLE_BOUNDARY_RE.test(after);
    if (beforeOk && afterOk) return true;
    from = index + 1;
  }
  return false;
}

// 独立裁决段落必须真的独立：段落里若起了一条**别的**发现条目（加粗列表项 / 严重度 H3），这段文字
// 属于那条发现的块（或与它相邻），不是本条目的独立裁决——否则「段落里出现本条的标题」会让邻条的
// 行内裁决被当成本条的独立裁决。
// 四要素字段行（Symptom / Source / Consequence / Remedy）例外：它们与条目行同样命中条目正则，但
// 表示的是**所属发现**的块内字段（与 reviewRealFindings 同一豁免口径），不构成邻条——brooks 输出
// 形态里字段行与同段裁决相连时，段落仍属该条目；真正的邻条加粗条目仍返回 false。
function reviewParagraphIsIndependent(paragraph, item) {
  const ownLines = new Set(item.lines);
  for (const line of String(paragraph).split('\n')) {
    if (ownLines.has(line)) continue;
    const bullet = line.match(REVIEW_FINDING_ITEM_RE);
    if (bullet !== null) {
      if (reviewIsFieldTitle(bullet[1])) continue;
      return false;
    }
    const heading = line.trim().match(/^#{3,6}\s+(.+)$/u);
    if (heading !== null && REVIEW_SEVERITY_TOKEN_RE.test(heading[1])) return false;
  }
  return true;
}

// 裁决记录是否指向某条发现：条目标题（完整 token，标题「F1」不命中「F10」）/ 完整标识 token
//（F1 / F-1 / m-2，F10 不等于 F1）/ 条目序号（发现 N、第 N 项、#N）/ 标题核心前缀任一命中即视为
// 指认。结构级判定，不做语义判断。
function reviewAdjudicationPointsTo(record, item) {
  if (reviewRecordMentionsTitle(record, item.title)) return true;
  const id = reviewFindingId(item.title);
  if (id !== null && reviewRecordMentionsFindingId(record, id)) return true;
  if (new RegExp('(?:发现|条目|第|#)\\s*' + item.ordinal + '(?!\\d)').test(record)) return true;
  const core = item.title.replace(/[\[\]【】]/g, '').replace(/^[A-Za-z]+\s*/, '').trim().slice(0, 12);
  return core.length >= 6 && record.includes(core);
}

// 条目自身的严重度标签（报文里点名用）：Major / Minor 之外是"未标严重度"——延期门禁对任何严重度
// 生效，未标严重度同样要裁决记录，报文得让执行者看清是哪一类。
function reviewItemSeverityLabel(item) {
  if (item.isMajor) return 'Major';
  if (item.isMinor) return 'Minor';
  return '未标严重度';
}

// 延期裁决门禁：发现区任何条目（**任何严重度**，含 Minor）处置为 [转待办] 时，必须同时存在用户裁决
// 记录——同段（条目自身段落）或其它段落（位置不限，须与条目以空行分隔）含「用户裁决：接受延期」且
// 指向该条目，并由 [升级] 承接（条目自身块或裁决记录含 [升级]）。任一缺失 → 返回该条目（调用方
// BLOCK）。只认 [已修]/[升级] 的条目直接放行：它们的处置不是
// 延期，没有用户决策点。条目自身的处置标记（[转待办]）只认该条目标题/行首（无序与有序同口径），
// 正文续行引用他条标记不触发本门禁；[升级] 承接可出现在条目自身块或用户裁决记录中（承接非本条处置）。
// 历史语义：本门禁曾只覆盖 Major——Minor 的自行延期因此长期无门槛，成为延期积压的制度口子。
function reviewDeferredFindingProblems(text, scope = { primary: null, siblings: [] }) {
  const textValue = String(text);
  const items = reviewRealFindings(reviewFindingsItems(textValue, scope));
  const paragraphs = textValue.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const problems = [];
  for (const item of items) {
    const ownLine = item.lines[0];
    if (!/\[转待办\]/.test(ownLine)) continue;
    const block = item.lines.join('\n');
    const escalatedInBlock = /\[升级\]/.test(block);
    const blockTrimmed = block.trim();
    if (REVIEW_ADJUDICATION_RE.test(block) && escalatedInBlock) continue; // 同段裁决 + [升级] 承接
    const matched = paragraphs.some((paragraph) => {
      if (!REVIEW_ADJUDICATION_RE.test(paragraph)) return false;
      if (paragraph === blockTrimmed) return false; // 跳过条目自身段落
      if (!reviewParagraphIsIndependent(paragraph, item)) return false; // 该段属于别的发现的块
      return (escalatedInBlock || /\[升级\]/.test(paragraph)) && reviewAdjudicationPointsTo(paragraph, item);
    });
    if (!matched) problems.push({ title: item.title, severity: reviewItemSeverityLabel(item) });
  }
  return problems;
}

// Minor 判定理由门禁：**每条**判为 Minor 的发现都须在条目块内自证判据——一行以「判 Minor：」开头的
// 一句话理由，**与处置标记无关**（[已修] / [升级] / [转待办] 一律要）。理由必须落在判定发生的那一刻：
// 只对延期条目查，等于允许"先宽判 Minor、要延期时再补票"——Minor 判定过宽正是这条门禁要挡的失效模式
// （举证责任在判 Minor 的一侧，拿不准时默认 Major）。结构级判定（行首标签存在即已自证），不做语义
// 判断：理由写得好不好不是脚本能判的，脚本只保证"判 Minor"这个动作留下可复核的依据。未标严重度的
// 条目不在本门禁内（它的缺口由处置标记门禁与延期裁决门禁负责）。
function reviewMinorJustificationProblems(text, scope = { primary: null, siblings: [] }) {
  return reviewRealFindings(reviewFindingsItems(text, scope))
    .filter((item) => item.isMinor)
    .filter((item) => !item.lines.some((line) => REVIEW_MINOR_JUSTIFICATION_RE.test(line)))
    .map((item) => ({ title: item.title, severity: reviewItemSeverityLabel(item) }));
}

// 条目自身的处置（[转待办] / [升级] / [已修]）：只认条目自身行——续行引用他条的处置不改变本条
// （与处置标记门禁、延期门禁同一口径）。id 门与 [升级] 三结果门的报文点名用它（当前处置）。
function reviewOwnDisposition(item) {
  const ownLine = item.lines[0];
  if (/\[转待办\]/u.test(ownLine)) return '转待办';
  if (/\[升级\]/u.test(ownLine)) return '升级';
  if (/\[已修\]/u.test(ownLine)) return '已修';
  return null;
}

// 首行处置唯一：同一行不允许把 [已修] 与 [升级] / [转待办] 并列——reviewOwnDisposition 按固定顺序
// 取值（转待办 → 升级 → 已修），并列时取到后者，[已修] 的「已修条目不得作为遗留来源」拒绝面永远
// 不执行；既有合法组合只有 [升级] [转待办]（升级后接受延期），不受本判据影响。
function reviewDispositionConflict(item) {
  const ownLine = item.lines[0];
  return /\[已修\]/u.test(ownLine) && /\[(?:升级|转待办)\]/u.test(ownLine);
}

function reviewDispositionConflictProblems(text, scope = { primary: null, siblings: [] }) {
  return reviewRealFindings(reviewFindingsItems(text, scope))
    .filter((item) => reviewDispositionConflict(item))
    .map((item) => item.title);
}

// 前导 id 门：处置为 [转待办] / [升级] 的发现须带**前导 id**——KNOWN-ISSUES 的来源行只能写
// 「REVIEW <id> · [转待办|升级]」，无 id 的发现没有可引用的标识，来源门必然对不上。id = 标题的
// 第一个 token（F1 / F-1 / m-1 / R1），映射与归一由 reviewFindingId 单一实现（与 KNOWN-ISSUES
// 来源门同一口径，不写第二份）；严重度标签写在前面（「[Major] F1 · …」）不算前导 id（id 就是标题首 token），也不做序号回退（序号依赖发现顺序，下一次重排就换人）。[已修] 条目不需要
// id：它不进入遗留项来源面。
// 与既有 [转待办] 延期门是**不同**的问题：缺裁决由延期门报，缺 id 由本门报——两门各自点名自己的
// 缺口，不互相代答（同一形态不重复报）。
function reviewFindingIdProblems(text, scope = { primary: null, siblings: [] }) {
  return reviewRealFindings(reviewFindingsItems(text, scope))
    .filter((item) => /\[(?:转待办|升级)\]/u.test(item.lines[0]))
    .filter((item) => reviewFindingId(item.title) === null)
    .map((item) => ({ title: item.title, disposition: reviewOwnDisposition(item) }));
}

// 归一 id 唯一：归档按 reviewFindingId 建索引、normalizeKnownIssueId 归一后比较（F1 与 F-1 视为
// 同一个发现）。两个**不同**发现用这两种拼写时，归档既拒引用（重复）又要求两者各以来源行出现，
// 执行者无法靠改 KNOWN-ISSUES 修复——必须在 review 出口先拦。发现集与归档同一口径
// （reviewRealFindings(reviewFindingsItems(...))，含带 id 的 [已修] 发现）。
function reviewFindingIdDuplicateProblems(text, scope = { primary: null, siblings: [] }) {
  const groups = new Map();
  for (const item of reviewRealFindings(reviewFindingsItems(text, scope))) {
    const id = reviewFindingId(item.title);
    if (id === null) continue;
    const key = normalizeKnownIssueId(id);
    const group = groups.get(key) ?? [];
    group.push(item.title);
    groups.set(key, group);
  }
  return [...groups.entries()]
    .filter(([, titles]) => titles.length > 1)
    .map(([key, titles]) => ({ key, titles }));
}

// [升级] 三结果门：[升级] 不是终局——它必须对应一条用户裁决，且结果与处置一致：
//   要求修复 → 条目改 [已修]（review 出口时仍 [升级] = 还没修完，不能带着走进归档）；
//   接受延期 → 条目改 [转待办]（随后由既有延期门要求 [升级] 承接 + 接受延期记录）；
//   接受不修 → 条目保留 [升级]。
// 裁决形态：`用户裁决：<结果> — <非空理由>`；结果与理由之间的分隔符与 KNOWN-ISSUES 的已知限制
// 裁决同口径（— / – / - / ，/ ：）。理由只做非空判断（结构级，判不了理由质量——机制只保证裁决
// 留下可追溯的记录，不声称证明它合理）。
// 位置：条目块内（与条目标题之间不留空行），或与条目以空行分隔的独立段落并指认该条目（指认复用
// reviewAdjudicationPointsTo，与延期门同一口径，不写第二份）。
//
// 范围：**要求有裁决**只落在「自身行含 [升级] 且不含 [转待办]」的条目上——[升级] [转待办] 是既有
// 延期形态，由延期门处理，本门不要求它再写一遍裁决（同一形态不重复报）。**一致性**判据则对任何带
// 裁决记录的条目生效：否则「处置与用户裁决互相矛盾」的形态（接受不修 + [已修]、接受延期 + [已修]）
// 既不属于延期门（不是 [转待办]），也不在升级门的要求面上，会整类漏过。非升级条目上的**理由**缺失
// 不报——理由要求随 [升级] 门而来，对既有 [转待办] 形态保持延期门的原语义（只认结果在场）。
const REVIEW_RULING_MARKER_RE = /用户裁决\s*[:：]/u;
// 裁决必须写在**同一行**：结果、分隔符与理由之间的空白只允许空格 / 制表符（[^\S\n]）——用 \s 会
// 跨行把下一行的缩进字段吃成理由（「用户裁决：接受不修 —」+ 下一行「影响：仅测试环境」因此可过）。
// 理由捕获到行尾、不带换行；缺理由时分组为空串，由理由门报「缺非空理由」。
const REVIEW_ESCALATION_RULING_RE = /用户裁决[^\S\n]*[:：][^\S\n]*(要求修复|接受延期|接受不修)(?:[^\S\n]*[—–，：-][^\S\n]*(\S[^\n]*))?/u;
const REVIEW_RULING_EXPECTED_DISPOSITION = { 要求修复: '已修', 接受延期: '转待办', 接受不修: '升级' };

// 裁决记录逐条解析（一行一条：结果与理由写在同一行，不跨行）：同一段落里可以有多条记录——不同
// 发现各占一行是本机制允许的写法，段落级判定只回答「这段里有没有指向本条的裁决」，不回答「是哪一条」。
// 取哪条由 reviewEscalationRuling 决定（指向本条的优先），本函数只负责把每行的结果 / 理由读出来；
// 结果不是三选一的记录保留 result: null（形态不成立，由调用方按既有三类报）。
function reviewRulingRecords(source) {
  const records = [];
  for (const line of String(source).split('\n')) {
    if (!REVIEW_RULING_MARKER_RE.test(line)) continue;
    const matched = line.match(REVIEW_ESCALATION_RULING_RE);
    records.push(matched === null
      ? { line, result: null, reason: '' }
      : { line, result: matched[1], reason: (matched[2] ?? '').trim() });
  }
  return records;
}

// 读出指向该条目的裁决记录（块内优先，其次独立段落）：
//   { hasRecord: false } —— 没有任何「用户裁决：」记录指向它；
//   { hasRecord: true, result: null } —— 记录在场但结果不是三选一（形态不成立）；
//   { hasRecord: true, result, reason } —— 结果合法；reason 为空串表示缺非空理由。
// 同一段落多条记录时取**指向本条**的那条：只取第一条会把先写的邻条结果绑到本条（F1 的「要求修复」
// 被 F10 的「接受不修」覆盖 → 处置与裁决矛盾）。块内没有指向本条的记录时退回第一条——块内记录的
// 归属由位置表达（它与条目标题之间不留空行），与既有语义一致。
function reviewEscalationRuling(text, item) {
  const block = item.lines.join('\n');
  const blockTrimmed = block.trim();
  const read = (source) => {
    const records = reviewRulingRecords(source);
    if (records.length === 0) {
      return { hasRecord: REVIEW_RULING_MARKER_RE.test(source), result: null, reason: '' };
    }
    const picked = records.find((record) => reviewAdjudicationPointsTo(record.line, item)) ?? records[0];
    return { hasRecord: true, result: picked.result, reason: picked.reason };
  };
  if (REVIEW_RULING_MARKER_RE.test(block)) return read(block);
  const paragraphs = String(text).split(/\n\s*\n/u).map((paragraph) => paragraph.trim()).filter(Boolean);
  for (const paragraph of paragraphs) {
    if (paragraph === blockTrimmed) continue;
    if (!reviewParagraphIsIndependent(paragraph, item)) continue; // 该段属于别的发现的块
    if (!REVIEW_RULING_MARKER_RE.test(paragraph)) continue;
    if (!reviewAdjudicationPointsTo(paragraph, item)) continue;
    return read(paragraph);
  }
  return { hasRecord: false, result: null, reason: '' };
}

function reviewEscalationProblems(text, scope = { primary: null, siblings: [] }) {
  const problems = [];
  for (const item of reviewRealFindings(reviewFindingsItems(text, scope))) {
    const ownLine = item.lines[0];
    const escalated = /\[升级\]/u.test(ownLine) && !/\[转待办\]/u.test(ownLine);
    const current = reviewOwnDisposition(item);
    const ruling = reviewEscalationRuling(text, item);
    if (escalated) {
      if (!ruling.hasRecord) {
        problems.push({ title: item.title, current, detail: '缺用户裁决记录', expected: '用户裁决：<要求修复|接受延期|接受不修> — <非空理由>' });
        continue;
      }
      if (ruling.result === null) {
        problems.push({ title: item.title, current, detail: '裁决结果非法（结果须三选一）', expected: '用户裁决：要求修复 / 接受延期 / 接受不修 — <非空理由>' });
        continue;
      }
      if (ruling.reason === '') {
        problems.push({ title: item.title, current, detail: '缺非空理由', expected: '用户裁决：' + ruling.result + ' — <非空理由>' });
        continue;
      }
    } else if (!ruling.hasRecord || ruling.result === null) {
      continue; // 没有要求面（也不是可判的一致性问题）：不替既有形态补新要求
    }
    const expectedDisposition = REVIEW_RULING_EXPECTED_DISPOSITION[ruling.result];
    if (expectedDisposition === current) continue;
    const asked = ruling.result === '接受不修'
      ? '要求条目保留 [升级]'
      : '要求条目处置为 [' + expectedDisposition + ']';
    problems.push({ title: item.title, current, detail: '裁决「' + ruling.result + '」' + asked + '，当前处置是 [' + current + ']', expected: '' });
  }
  return problems;
}

// 节点 entry 链：受控归位 → 归档分支校验 → 委托前并行写冲突 → 委托前工件 commit 提示 →
// 清窗恢复产物提示 → 任务集签名记录 → 协调者禁令 → 进入标记落盘 → 点名节点实现技能。
export async function runEntryGates({ protocol, node, state, file }) {
  const current = state.currentNode ?? (await nextNode(protocol, state))?.id ?? null;
  // Fix 批次受控归位（共享谓词，唯一受控例外）：review/verify 驻留 + TASK 有 pending 修复任务
  // （串行/并行）或有未闭合家族出口签名时，entry 家族节点（execute / subagent-execute）归位工作
  // 归属并写盘；仅当入口节点与共享谓词目标一致才归位。前置 currentNode 校验对该受控例外放行
  // （该例外允许直接 entry）；其余节点/状态行为不变。
  const fixBatchDecision = EXECUTE_FAMILY_NODE_IDS.has(node.id) && state.activeChange
    ? await resolveFixRollbackDecision({
      runRoot,
      changeName: state.activeChange,
      protocol,
      completedNodes: state.completedNodes,
      currentNode: state.currentNode,
      history: state.history,
    })
    : null;
  const fixBatchRollback = !!fixBatchDecision && fixBatchDecision.target === node.id;
  if (current !== node.id && !state.completedNodes.includes(node.id) && !fixBatchRollback) {
    console.error('BLOCKED: current Node is ' + String(current) + ', cannot enter ' + node.id + '.');
    process.exit(1);
  }
  if (fixBatchRollback) {
    const sourceNode = state.currentNode;
    // 轮次计数与阈值/授权判定全部走共享 helper：分支②不计数；第 4 轮先 BLOCK
    // （此处尚未写盘，满足不写 currentNode）。
    const rollbackRound = applyFixRollbackRound({ state, sourceNode, decision: fixBatchDecision });
    if (rollbackRound.blocked) {
      console.error(rollbackRound.blockedMessage);
      process.exit(1);
    }
    if (rollbackRound.warn) console.error(rollbackRound.warnMessage);
    state.currentNode = node.id;
    console.log('FIX-BATCH: 受控归位 ' + node.id + '（源节点 ' + sourceNode + '）' + rollbackRound.auditSuffix);
    const bad = validateStateFields(state);
    if (bad.length) { console.error('BLOCKED: state 字段类型非法: ' + bad[0]); process.exit(1); }
    await writeJson(file, state);
  }
  // entry archive 分支校验（新模式 branchMode=true）——归档必须在 change/<activeChange> 分支上进行；
  // 旧模式（无 branchMode 字段 / 非 git 仓库）跳过，向后兼容；branchMode=true 却拿不到分支时
  // 不再静默跳过，显式 WARN 点名成因（git 调用走 runGitCapture：受限沙箱下自动文件型 stdio 回退）。
  if (node.id === 'archive' && state.branchMode === true && state.activeChange) {
    try {
      const branch = runGitCapture(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: runRoot }).trim();
      // 归档分支前缀用 state.branchPrefix（缺省 'change/'，适配仓库自身规范）
      const archivePrefix = state.branchPrefix ?? 'change/';
      if (branch !== archivePrefix + state.activeChange) {
        console.error('BLOCKED: 归档必须在 ' + archivePrefix + state.activeChange + ' 分支上进行（当前: ' + branch + '）');
        process.exit(1);
      }
    } catch (error) {
      // 读不到分支 → 显式告警（不 BLOCK，保持旧兼容语义；但不能把「读不到」当成「无分支」静默放过）。
      const cause = error && error.message ? String(error.message).split('\n')[0] : String(error);
      console.error('WARN: 归档分支校验跳过——无法读取当前分支（' + cause + '）；请在会话外核对当前分支为 '
        + (state.branchPrefix ?? 'change/') + state.activeChange);
    }
  }
  // 并行冲突检测——subagent-execute 委托前校验 wave 内 parallel 任务 write_files 无交集
  // （第二道写写锚：只取强判组，行为与消息保持既有语义不变）
  if (node.id === 'subagent-execute' && state.activeChange) {
    const { writeConflicts } = await findParallelWriteConflicts(path.join(runRoot, '.specs', state.activeChange));
    if (writeConflicts.length > 0) {
      console.error('BLOCKED: parallel tasks write_files 冲突: ' + writeConflicts.map((c) => `${c.a}×${c.b}(${c.files.join(',')})`).join('; '));
      process.exit(1);
    }
  }
  // 委托前工件 commit 检查——worktree isolation 子代理看不到未提交工件（WARN 不 BLOCKED）
  if (EXECUTE_FAMILY_NODE_IDS.has(node.id) && state.activeChange) {
    try {
      runGitCapture(['rev-parse', '--is-inside-work-tree'], { cwd: runRoot });
      const statusOut = runGitCapture(
        ['status', '--porcelain', '--', path.posix.join('.specs', state.activeChange) + '/'],
        { cwd: runRoot },
      );
      if (String(statusOut).trim() !== '') {
        console.error('WORKTREE WARN: .specs/' + state.activeChange + '/ 有未提交工件，worktree isolation 子代理将看不到它们——建议先 commit 或 prompt 内联上下文');
      }
    } catch (err) {
      // 检测失败可见化——非 git 仓库/路径不可查时提示 SKIP 原因（防静默失效）
      console.error('C4-CHECK SKIP: ' + (err && err.message ? String(err.message).split('\n')[0] : String(err)));
    }
  }
  // PROGRESS.md 存在警告（清窗恢复产物，反重复检查）
  if (node.id === 'execute' && state.activeChange) {
    if (await fileExists(path.join(runRoot, '.specs', state.activeChange, 'PROGRESS.md'))) {
      console.error('WARNING: PROGRESS.md 存在（清窗恢复产物），先读"已排除方案"段（R1.6 反重复）');
    }
  }
  // enter execute / subagent-execute 记录 TASK.md 任务集签名（exit 时比对，防 execute 期间增删任务
  // /改 action/改边界）
  if (EXECUTE_FAMILY_NODE_IDS.has(node.id) && state.activeChange) {
    const taskFile = path.join(runRoot, '.specs', state.activeChange, 'TASK.md');
    if (await fileExists(taskFile)) {
      try {
        state.taskHash = taskSetSignature(await fs.readFile(taskFile, 'utf8'));
        const bad = validateStateFields(state);
        if (bad.length) { console.error('BLOCKED: state 字段类型非法: ' + bad[0]); process.exit(1); }
        await writeJson(file, state);
      } catch {}
    }
  }
  // 协调者禁令：execute / subagent-execute 阶段主会话只能委托，禁止直接写源码。例外：direct 模式
  // execute 是主代理直写（逃生口），不输出协调者禁令。
  const entryExecutionMode = state.executionMode ?? 'subagent';
  if (EXECUTE_FAMILY_NODE_IDS.has(node.id)) {
    if (!(entryExecutionMode === 'direct' && node.id === 'execute')) {
      // 与 next 的 COORDINATOR 行同源（COORDINATOR_NOTICE）：两处输出逐字相同。
      console.log('COORDINATOR: ' + COORDINATOR_NOTICE);
    }
  }
  // enter 证据——entry 记录节点进入标记（enteredNodes），exit 检测未 entry（防跳过 entry 无痕）
  state.enteredNodes = Array.isArray(state.enteredNodes) ? state.enteredNodes : [];
  if (!state.enteredNodes.includes(node.id)) {
    state.enteredNodes.push(node.id);
    const bad = validateStateFields(state);
    if (bad.length) { console.error('BLOCKED: state 字段类型非法: ' + bad[0]); process.exit(1); }
    await writeJson(file, state);
    // 进入已记录提示（执行者可知 entry 有副作用——进入证据写入）
    console.log('ENTER RECORDED: ' + node.id + ' 进入已记录(enteredNodes)');
  }
  // 输出点名（机器点名节点技能）：进入节点时机器点名该节点实现技能必须经 Skill 工具加载——
  // skill 名取节点实现 skill（内置协议 = flow-comet-plan 等，与 SKILL: 行一致）
  const entryImplSkill = node.implementation && typeof node.implementation === 'object' && node.implementation.skill
    ? node.implementation.skill
    : null;
  if (entryImplSkill) {
    console.log('LOAD SKILL: ' + entryImplSkill + '（用 Skill 工具，禁止跳过）');
  }
  console.log('ENTRY OK: ' + node.id);
}

// 出口前置：本节点 evidence 必须在场（缺失时给出补证据指引）。返回该 evidence。
// 异步是为把「缺了什么、下一步跑什么」交给**同一构造函数** evidenceRecoveryBlock（它要读技能加载
// 声明标记）——同一条缺证据的恢复路径只允许有一份编排，两处各拼一份必然分叉。
export async function requireNodeEvidence({ node, state }) {
  const evidence = evidenceFor(state, node.id);
  if (!evidence) {
    console.error('BLOCKED: missing evidence for Node ' + node.id + '.');
    // 恢复段给**可照抄的命令**，且与缺 Output Schema 字段那条**同一构造函数** evidenceRecoveryBlock：
    // 散文式的「用 workflow-state.mjs record …」没有可复制的路径形态、也不带协议上下文，照抄的人得
    // 自己从散文里反推命令、再自己补协议。同一件事拼两份的实证：这条路径曾只给 record，而 record 有
    // 自己的技能加载声明门——照抄第一步就被拦下，第二步的命令还落在另一条报文里（两次往返）。
    // 先点名缺的是这个节点的证据对象（lead），命令与步骤编排归构造函数；状态漂移的两条出路与禁令
    // 照旧保留。
    const recovery = await evidenceRecoveryBlock({
      node,
      state,
      lead: '该节点已完成但缺证据记录（evidence.' + node.id + ' 不在场）',
    });
    // 状态漂移的那一句按目录在哪分两种说法（唯一分叉在 guard-routing 的 recoveryActionText）：
    // 目录已搬进归档时 advance / select 都走不通，只给可执行的那一步（移回活动位置）。
    console.error([
      ...recovery,
      '      ' + recoveryActionText(state.activeChange,
        '状态漂移 → workflow-state.mjs advance（强制推进）或 select（切换 change）；禁止手改 state 机器字段'),
    ].join('\n'));
    process.exit(1);
  }
  return evidence;
}

// 转移前置约束——currentNode 必须等于被 exit 的节点（防跳阶段）。currentNode 已漂移到文件推导
// 位置（resolveNextNode(completedNodes) === currentNode，如 execute 证据/产物齐后路由已指向 review）
// 且本节点 evidence 齐 + 产物齐（执行者确认本节点实际已完成）→ 容错放行 exit（漂移/提前校正态可
// 补欠账；BLOCK 消息/提示标注「漂移态可用容错 exit」——不再只有不可行的 advance/select 指引）。
// 漂移但 evidence/产物不齐 → 仍严格 BLOCK（容错不放开未完成）。
export async function runExitDriftGate({ protocol, node, state, evidence }) {
  if (state.currentNode === node.id) return;
  let tolerable = false;
  if (evidence) {
    const derivedNext = await nextNode(protocol, state);
    const missingDriftArtifacts = await missingRequiredArtifacts(protocol, node, state.activeChange);
    const missingDriftSchemaEvidence = missingRequiredSchemaEvidence(protocol, node, evidence);
    tolerable = !!(
      derivedNext && derivedNext.id === state.currentNode
      && missingDriftArtifacts.length === 0
      && missingDriftSchemaEvidence.length === 0
    );
  }
  if (tolerable) {
    console.log('NOTE: 容错放行——currentNode 已为文件推导下一节点且本节点证据/产物齐（执行者确认本节点实际已完成），exit ' + node.id + ' --apply 补齐欠账（漂移容忍路径）');
  }
  if (!tolerable) {
    console.error('BLOCKED: currentNode is ' + String(state.currentNode) + ', cannot exit ' + node.id + '.');
    // 恢复动作按目录在哪分两种说法（唯一分叉在 guard-routing 的 recoveryActionText）：活动态给
    // advance / select；目录已搬进归档时这两步都走不通，只给可执行的那一步。归档态下「提示」行不再
    // 提 advance/select——那正是它上面一行已经不成立的东西。
    const archivedHint = archivedChangeLocation(state.activeChange) !== null;
    console.error('恢复: ' + recoveryActionText(state.activeChange,
      '若节点状态漂移/卡死 → 用 workflow-state.mjs advance（强制推进，确认节点实际已完成后再用）或 select（切换 change）；禁止手改 state 机器字段'));
    console.error('提示: 若 currentNode 已漂移到文件推导位置且本节点证据/产物齐（执行者确认本节点实际已完成）→ 可用容错 exit ' + node.id + ' --apply 补齐欠账（漂移容忍路径'
      + (archivedHint ? '' : '，不再只有不可行的 advance/select 指引') + '）；漂移但证据/产物不齐则不适用');
    process.exit(1);
  }
}

// Fix 批次越界拦截——源节点（review/verify）驻留，且 TASK 仍有 pending 修复任务，或修复任务已
// done 但本批 execute 家族生命周期未闭合（本 change 最新家族出口签名 ≠ 当前任务集签名）时，直接
// exit 源节点收场会静默跳过 execute 家族生命周期与四类出口（缺陷形态）。排在 entry 证据门之前：
// 该越界路径给 Fix 恢复指引，避免通用 entry 提示覆盖更具体的归位路径。复用共享回退谓词判定：
// 命中即 BLOCKED 并给恢复指引（单轨，无渐进放行）。
export async function runFixBatchExitGate({ protocol, node, state }) {
  if ((node.id !== 'review' && node.id !== 'verify') || !state.activeChange) return;
  const fixBatchUnclosed = await resolveFixRollbackState({
    runRoot,
    changeName: state.activeChange,
    protocol,
    completedNodes: state.completedNodes,
    currentNode: node.id,
    history: state.history,
  });
  if (fixBatchUnclosed) {
    console.error('BLOCKED: 存在未归位/未跑出口的 Fix 批次——' + node.id + ' 驻留且 TASK.md 存在 pending 修复任务，或修复任务已 done 但本批 execute / subagent-execute 生命周期未闭合（最近一次 execute 家族 exit 后任务集仍有变更），不能直接 exit ' + node.id + ' 收场（会静默跳过 execute 家族生命周期与四类出口）');
    console.error('恢复: 运行 workflow-state.mjs next 或 workflow-guard.mjs entry execute / entry subagent-execute 受控归位 execute 家族节点 → 在 execute 家族生命周期内完成修复任务 → record/exit 该节点 --apply 跑完四类出口并回源节点 ' + node.id + ' → 再 exit ' + node.id + ' --apply');
    process.exit(1);
  }
}

// enter 证据检测——未 entry 直接 exit：一律 BLOCKED。
// 跳过 entry 会漏掉进入检查（协调者禁令 / 委托前工件 commit 提示 / PROGRESS 提示 / 签名记录）。
export function runEntryRecordGate({ node, state }) {
  if (!Array.isArray(state.enteredNodes) || !state.enteredNodes.includes(node.id)) {
    console.error('BLOCKED: 节点 ' + node.id + ' 未执行 entry 直接 exit——先 entry(进入检查/协调者禁令/签名记录)');
    console.error('恢复: 先运行 workflow-guard.mjs entry ' + node.id + ' 再重试 exit;'
      + recoveryActionText(state.activeChange, '状态漂移 → advance/select'));
    process.exit(1);
  }
}

// 归档合并基线选择（纯函数）：判定「该分支应当合并到哪个项目默认分支」，优先级固定为
// 集成分支 dev（本仓 feat/ + dev 流程）→ origin/HEAD 指向的远端默认分支 → main → master；都判不出时
// 退回当前分支（自身永远「已合并」，检查因此退化为不告警——宁可不说，也不误报）。
// 取值全部由调用方观测后传入，本函数不做 I/O：返回 { base, ref } | null。base = 报文用的分支名；
// ref = 传给 git 的引用——远端跟踪分支在场时取远端（PR 流程的合并事实在远端，本地集成分支经常
// 落后于 origin）；null = 判不出默认分支，调用方跳过检查、不猜。
function originHeadBranchName(originHead) {
  const ref = String(originHead ?? '').trim().replace(/^refs\/remotes\//u, '');
  if (!ref) return null;
  const slash = ref.indexOf('/');
  return slash === -1 ? ref : ref.slice(slash + 1);
}

// 候选名 → 可用引用：远端跟踪分支（优先 origin/<name>）→ 本地分支 → 判不出
function matchDefaultBranch(name, localBranches, remoteBranches) {
  if (!name) return null;
  const remoteMatches = remoteBranches
    .map((entry) => String(entry))
    .filter((entry) => entry.indexOf('/') !== -1 && entry.slice(entry.indexOf('/') + 1) === name);
  const remote = remoteMatches.find((entry) => entry.startsWith('origin/')) ?? remoteMatches[0];
  if (remote !== undefined) return { base: name, ref: remote };
  if (localBranches.includes(name)) return { base: name, ref: name };
  return null;
}

export function resolveArchiveMergeBase({ originHead, localBranches, remoteBranches, currentBranch } = {}) {
  const locals = Array.isArray(localBranches) ? localBranches : [];
  const remotes = Array.isArray(remoteBranches) ? remoteBranches : [];
  for (const candidate of ['dev', originHeadBranchName(originHead), 'main', 'master']) {
    const matched = matchDefaultBranch(candidate, locals, remotes);
    if (matched) return matched;
  }
  const current = typeof currentBranch === 'string' ? currentBranch.trim() : '';
  return current && current !== 'HEAD' ? { base: current, ref: current } : null;
}

// exit archive 分支合并检查（WARN 不 BLOCK）——分支未合并到**项目默认分支**允许「归档先行、合并后补」；
// 默认分支按 resolveArchiveMergeBase 探测（不再硬编码 main），报文打印实际分支与该探测结果。
export async function runArchiveBranchMergeGate({ node, state }) {
  if (node.id !== 'archive' || state.branchMode !== true || !state.activeChange) return;
  try {
    const git = (args) => runGitCapture(args, { cwd: runRoot });
    const gitOrEmpty = (args) => {
      try { return git(args); } catch { return ''; }
    };
    const branchLines = (text) => String(text).split('\n').map((line) => line.trim()).filter(Boolean);
    const headBranch = git(['rev-parse', '--abbrev-ref', 'HEAD']).trim();
    // 归档分支前缀取 state（缺省 change/，适配仓库自身规范）；detached HEAD 读不出名字时退回 state
    // 推导的期望分支——报文因此始终打印可核对的分支名。
    const expectedBranch = (state.branchPrefix ?? 'change/') + state.activeChange;
    const branch = headBranch === 'HEAD' || headBranch === '' ? expectedBranch : headBranch;
    const base = resolveArchiveMergeBase({
      originHead: gitOrEmpty(['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']),
      localBranches: branchLines(gitOrEmpty(['branch', '--format=%(refname:short)'])),
      remoteBranches: branchLines(gitOrEmpty(['branch', '-r', '--format=%(refname:short)'])),
      currentBranch: branch,
    });
    if (base === null) return; // 判不出项目默认分支 → 跳过合并检查（不猜、不误报）
    const mergedBranches = branchLines(git(['branch', '--merged', base.ref, '--format=%(refname:short)']));
    if (!mergedBranches.includes(branch)) {
      console.error('WARN: 分支 ' + branch + ' 未合并到 ' + base.base + '——归档后请完成 merge + 删除分支');
    }
  } catch (error) {
    // git 不可用 / 分支引用读不出 → 跳过合并检查但显式告警（WARN 语义：不 BLOCK，但不静默失明）。
    const cause = error && error.message ? String(error.message).split('\n')[0] : String(error);
    console.error('WARN: 归档分支合并检查跳过——无法读取分支或项目默认分支（' + cause + '）；请在会话外核对分支是否已合并到项目默认分支');
  }
}

// 特化校验按节点 id 绑定（ADR-002 分层）：内置节点 id 触发 flow-kit 契约校验；自定义协议节点不
// 误触发（通用层防线对其生效）。
// 追加位置结构检测（全部 WARN 不 BLOCK）——防 CONTEXT/LESSONS/STATE/CHANGELOG 文件尾追加破坏
// 插入位置纪律；open 出口另做 CONTEXT 模板段校验（项目级工件不受 C3 节点映射约束，也不要求
// skill-load 声明模板——C17）。
// 条件子段（C21）：`自定义 hooks（前端）` 只在前端 change 要求；其余子段无条件要求（未发现的写
// 「未发现」）。前端判定沿用 CHANGE.md「视觉调性」段的既有判据（单一实现）。
const CONTEXT_FRONTEND_ONLY_SUBSECTION = '自定义 hooks';

// CONTEXT 模板段问题清单：段集合取自骨架（模板 = 内容权威），段标题按段名归一匹配（忽略编号 /
// 括号后缀 / 大小写，AC-9）；父段缺席时不再列其子段（父段已单独报出，避免同一事实重复计数）。
// 模板缺席（derived=false）→ 返回 null：模板派生判据整体跳过，由调用方输出显式「未校验（模板缺失）」
// ——不退回任何内置段名副本。
async function contextTemplateProblems(state, content) {
  const skeleton = await buildSkeleton('CONTEXT');
  if (!skeleton.derived) return null;
  const problems = [];
  for (const section of skeleton.sections) {
    if (!section.pattern.test(content)) problems.push('缺段「## ' + section.name + '」');
  }
  const frontend = await frontendCriterion(state.activeChange);
  for (const sub of skeleton.structureSubsections) {
    if (!frontend.applicable && sub.name.includes(CONTEXT_FRONTEND_ONLY_SUBSECTION)) continue;
    const parent = skeleton.sections.find((section) => section.name === sub.parent);
    if (parent && !parent.pattern.test(content)) continue;
    if (!sub.pattern.test(content)) problems.push('缺子段「### ' + sub.name + '」');
  }
  return problems;
}

export async function runContextAppendGate({ node, state }) {
  if (node.id !== 'open' || !state.activeChange) return;
  const contextFile = path.join(runRoot, '.specs', 'CONTEXT.md');
  if (!(await fileExists(contextFile))) return; // 项目级工件可缺席：文件存在才查
  let content = null;
  try { content = await fs.readFile(contextFile, 'utf8'); } catch { content = null; }
  if (content === null) return;
  const m = content.match(/^## (术语|已锁决策|决策|术语表)[（(][^\n]*(?:追加|update)[^\n]*$/im);
  if (m) {
    console.error('BLOCKED: CONTEXT.md 检测到孤立追加段（内容须插入既有结构段）;恢复: 把内容移入术语表/已锁决策段');
    process.exit(1);
  }
  const problems = await contextTemplateProblems(state, content);
  if (problems === null) {
    // 模板缺席：段形校验跳过但显式声明（未验证 ≠ 通过），修复指引给出取模板的途径
    console.error('CONTEXT 未校验（模板缺失）——flow-kit/templates/CONTEXT.md 不在项目根，段形校验跳过'
      + '（修复: 按安装指引获取 flow-kit 模板后重试）');
    return;
  }
  if (problems.length === 0) return;
  console.error('BLOCKED: CONTEXT.md 有 ' + problems.length + ' 处与模板段形不符（项目上下文须按模板段形书写）:');
  for (const problem of problems) console.error('  - ' + problem);
  console.error('恢复: 按 flow-kit/templates/CONTEXT.md 补齐段标题（未发现的写「未发现」；前端子段按条件段裁剪）后重试 exit open');
  process.exit(1);
}

// LESSONS.md 结构检测（每条判据的作用面逐个交代）：
// ① 旧形态 `## L-NNN`（条目写成二级标题）——open / verify / archive 三处出口都拦（AC-17），
//    BLOCKED 并逐行给「文件:行号 → 改法」；
// ② 条目区外条目（条目区锚点用段名归一，容忍模板标题的括号后缀，如 `## 条目区（夹具）`）与
//    ③ 同段内编号递增——两条保持既有作用面（verify / archive），不随 ① 扩到 open；
// ④ `### L-NNN` 条目的字段键（C20）——键集合从 LESSONS 模板「条目格式」段的书写样例派生；
//    缺任一键 BLOCKED（迁移形态 / 首发指向别的 change 的旧条目仍只告警）；
// ⑤ archive 出口核对 evidence.lessonsNomination：扫描份数 = 该 change 内 SUMMARY 份数、提名编号在
//    LESSONS 中真实存在、无提名时理由非空——归档提名留痕且可核对。
const LESSONS_LEGACY_ENTRY_RE = /^##\s+(L-\d+)\b/u;
const LESSONS_ENTRY_ZONE_NAMES = ['条目区', '活跃条目', '已解决条目'];
// `### L-NNN` 条目块（后接非数字/非字母，避免吞掉更长编号）。模板条目形态 = `### L-NNN · [tag] 标题`
// （「条目格式」段给出的书写样例）；迁移形态（`### L-NNN:` 冒号标题）与裸标题（`### L-NNN`）等
// 历史写法一律按旧条目处置（不足字段只 WARN）——新条目的判定因此只看「模板标题形态 + 字段键」。
const LESSONS_ENTRY_HEADING_RE = /^###\s*(L-\d+)(?![\dA-Za-z])/u;
const LESSONS_TEMPLATE_HEADING_RE = /^###\s*L-\d+\s*·/u;
// 字段键行：`- **<键>**: <值>`（条目正文里的粗体小标题不带列表符，不会命中）。
const LESSONS_FIELD_LINE_RE = /^[-*]\s*\*\*(.+?)\*\*\s*[:：]\s*(.*)$/u;

// 旧形态条目行（行号 1 基）：迁移指引逐行可执行，执行者不必自己数行号。
function lessonsLegacyEntries(content) {
  const hits = [];
  String(content).split(/\r?\n/).forEach((line, index) => {
    const matched = line.match(LESSONS_LEGACY_ENTRY_RE);
    if (matched) hits.push({ line: index + 1, id: matched[1] });
  });
  return hits;
}

// 该 change 的 SUMMARY 份数（C6）。目录定位走**唯一**位置解析器 resolveChangeDir（活动目录优先 →
// 归档 <日期>-<change-id>；同名多份按日期——排除早于该 change createdAt 的候选、取最新、排不出就停
// 并列候选），本函数只保留「份数规则」：数解析到的目录下 *-SUMMARY.md。此前这里自带一份「活动优先 +
// 归档首个命中」的定位：同后缀的别的 change 归档目录会被算进来（份数对账拿别人的归档作证），
// readdir 顺序还会把本 change 的目录挤掉。
// 返回 { count, resolution }：count === null = 无从核对（目录缺失 / 多候选判不出），不当作 0 份——
// 报文按 resolution 的成因分开说（同一句话不得在这里再写一份）。
async function changeSummaryCount(state) {
  const resolution = await resolveChangeDir({
    root: runRoot,
    changeName: state.activeChange,
    createdAt: state.createdAt,
  });
  if (resolution.status !== 'active' && resolution.status !== 'archived') {
    return { count: null, resolution };
  }
  const files = await fs.readdir(resolution.dir).catch(() => []);
  return { count: files.filter((name) => name.endsWith('-SUMMARY.md')).length, resolution };
}

// LESSONS 里已登记的条目编号（旧形态与迁移后的新形态都算「编号存在」——形态由 ① 单独校验，
// 存在性只判编号是否真实登记）。
async function lessonsEntryNumbers() {
  const lessonsFile = path.join(runRoot, '.specs', 'LESSONS.md');
  let content;
  try { content = await fs.readFile(lessonsFile, 'utf8'); } catch { return new Set(); }
  const numbers = new Set();
  for (const matched of String(content).matchAll(/^#{2,3}\s*L-(\d+)/gm)) numbers.add(parseInt(matched[1], 10));
  return numbers;
}

// 归档提名核对（结构级）：evidence.lessonsNomination = { scanned, nominated[], reasonIfNone }。
// 返回 { problems, scanned }：scanned = 本 change 的 SUMMARY 份数（解析不出为 null），恢复命令据此
// 把份数填成可照抄的具体值——让执行者手填一个自己也没数过的数字，等于把「照抄即推进」变成猜谜。
async function lessonsNominationProblems(state) {
  const { count: actual, resolution } = await changeSummaryCount(state);
  const nomination = evidenceFor(state, 'archive')?.lessonsNomination;
  if (!nomination || typeof nomination !== 'object' || Array.isArray(nomination)) {
    return { problems: ['缺 evidence.lessonsNomination（应记录 { scanned, nominated[], reasonIfNone }）'], scanned: actual };
  }
  const problems = [];
  if (actual === null) {
    // 份数无从核对的两种成因分开说（多候选那一句与状态族同一措辞：BLOCKED 前缀在列表里多余，去掉）。
    problems.push(resolution.status === 'ambiguous'
      ? changeLocationFailureMessage(state.activeChange, resolution).replace(/^BLOCKED: /u, '')
      : '该 change 的工件目录缺失（.specs/<change>/ 与 .specs/archive/*-<change>/ 都不存在），无从核对扫描份数');
  } else if (nomination.scanned !== actual) {
    problems.push('扫描份数 ' + JSON.stringify(nomination.scanned ?? null)
      + ' ≠ 该 change 内 *-SUMMARY.md 份数 ' + actual);
  }
  if (!Array.isArray(nomination.nominated)) {
    problems.push('lessonsNomination.nominated 须为数组（无提名写 []）');
  } else if (nomination.nominated.length === 0) {
    if (!(typeof nomination.reasonIfNone === 'string' && nomination.reasonIfNone.trim() !== '')) {
      problems.push('无提名时 lessonsNomination.reasonIfNone 不能为空（写明本轮为何没有条目入库）');
    }
  } else {
    const known = await lessonsEntryNumbers();
    for (const id of nomination.nominated) {
      const matched = typeof id === 'string' ? id.match(/^L-(\d+)$/iu) : null;
      if (matched === null) {
        problems.push('提名编号格式非法: ' + JSON.stringify(id) + '（应为 L-NNN）');
      } else if (!known.has(parseInt(matched[1], 10))) {
        problems.push('提名编号在 LESSONS.md 中不存在: ' + id);
      }
    }
  }
  return { problems, scanned: actual };
}

// ① 旧形态条目（`## L-NNN`）：open / verify / archive 三处出口都拦（AC-17）——报文逐行给「文件:
// 行号 → 改法」，迁移口径 = 改级 + 移入条目区 + 按编号排序。命中即 BLOCKED。
function checkLessonsEntryForm({ content, node, state }) {
  const legacyEntries = lessonsLegacyEntries(content);
  if (legacyEntries.length === 0) return;
  console.error('BLOCKED: LESSONS.md 有 ' + legacyEntries.length + ' 条旧形态条目（## L-NNN）——条目须写成三级标题并置于条目区:');
  for (const entry of legacyEntries) {
    console.error('  - .specs/LESSONS.md:' + entry.line + ' → 改成 "### ' + entry.id + '"（并移入 ## 条目区，按编号升序）');
  }
  console.error('恢复: 逐行按上述改法迁移（改级 + 移入条目区 + 按编号排序）后重试 exit ' + node.id);
  process.exit(1);
}

// ② 条目区外条目 + ③ 同段内编号递增：既有结构判据保持原作用面（verify / archive）——open 出口只
// 新增 ① 的旧形态迁移判据，不顺手把这两条扩张到 open（判据作用面按 AC 逐个交代）。
// 段界与标题识别都走 lib/section-body.mjs 的围栏感知扫描（scanHeadings）：段标题与条目标题一次
// 扫描给出**行下标**，条目归属与「同段」比较都在同一套下标上做。旧实现各写一份——条目用字符
// 偏移的正则 matchAll、段用任意 `^##` 行匹配——围栏示例里的 `## ` 会把一段切成两段（乱序因此
// 被静默放过），围栏示例里的 `### L-NNN` 又会被当成真条目（误报）。
function checkLessonsZoneAndOrder({ content, state }) {
  const { headings: scanned } = scanHeadings(content);
  const zonePatterns = LESSONS_ENTRY_ZONE_NAMES.map((name) => headingPattern(name, 2));
  // 条目区锚点（段名归一：条目区 / 活跃条目 / 已解决条目，容忍括号后缀）——取最早条目段
  const zoneHeading = scanned.find((heading) => heading.level === 2
    && zonePatterns.some((pattern) => pattern.test(heading.line)));
  const zoneIndex = zoneHeading === undefined ? -1 : zoneHeading.index;
  const entryHeadings = scanned
    .filter((heading) => heading.level === 3)
    .map((heading) => ({ index: heading.index, number: (heading.text.match(/^L-(\d+)/u) ?? [])[1] }))
    .filter((entry) => entry.number !== undefined);
  const headings = entryHeadings;
  if (zoneIndex !== -1) {
    const outside = headings.some(h => h.index < zoneIndex);
    if (outside) {
      console.error('BLOCKED: LESSONS.md 有条目在条目区外（条目须插入条目区）;恢复: 移入条目区');
      process.exit(1);
    }
  }
  const nums = headings.map(h => parseInt(h.number, 10));
  // 分段检测：按围栏外的 ## 标题分段，仅同段内比较编号递增（多段 LESSONS 如「活跃条目/已解决条目」
  // 编号体系可独立）——围栏示例里的 `## ` 不开新段。
  const sectionStarts = scanned.filter((heading) => heading.level === 2).map((heading) => heading.index);
  for (let i = 1; i < nums.length; i++) {
    const sameSection = !sectionStarts.some(s => s > headings[i - 1].index && s < headings[i].index);
    if (sameSection && nums[i] <= nums[i - 1]) {
      console.error('BLOCKED: LESSONS.md 条目编号乱序（L-' + String(nums[i]).padStart(3, '0') + ' 应按编号顺序插入条目区）;恢复: 按 L-NNN 顺序插入');
      process.exit(1);
    }
  }
}

// ④ 条目字段键（C20）：键集合从 LESSONS 模板「条目格式」段的书写样例派生（不写字面第二份清单）。
// 模板缺席 / 无「条目格式」段 / 样例无字段行 → null——调用方显式声明「未校验（模板缺失）」，不臆造。
async function lessonsEntryFieldKeys() {
  const skeleton = await buildSkeleton('LESSONS');
  if (!skeleton.derived) return null;
  const formatSection = skeleton.sections.find((section) => section.norm.includes('条目格式'));
  if (!formatSection) return null;
  // 模板按 runRoot 解析：登记表的 file 是项目根相对路径，而 guard 可能在与项目根不同的 cwd
  // 被调起（运行上下文由 FLOW_COMET_RUN_ROOT 给定）。按 cwd 读会在模板在场时也判「模板缺失」，
  // 字段键无从派生 → C20 静默退化为「未校验」。
  let text;
  try { text = await fs.readFile(path.join(runRoot, skeleton.file), 'utf8'); } catch { return null; }
  // 段界由 lib/section-body.mjs 单点决定（围栏代码块里的 `## ` 不结束段体——旧实现先判标题再同步
  // 围栏，示例里出现二级标题就会把字段样例截断）。本判据自己的语义是「只取围栏里的书写样例行」，
  // 故只需围栏行判定（isFenceLine，与单源同一份语法）。
  const body = sectionBody(text, formatSection.pattern, { level: 2, endOnSeparator: false });
  if (body === null) return null;
  const keys = [];
  let inFence = false;
  for (const line of body.split('\n')) {
    if (isFenceLine(line)) {
      inFence = !inFence;
      continue;
    }
    if (!inFence) continue;
    const matched = line.match(LESSONS_FIELD_LINE_RE);
    if (matched) keys.push(matched[1].trim());
  }
  return keys.length > 0 ? keys : null;
}

// `### L-NNN` 条目块：标题行 + 其后各行，直到下一个 H2/H3 标题；围栏内的书写样例不算条目
// （模板的条目格式样例就是 fenced 形态）——与 LESSONS 关键词扫描的围栏口径一致。
function lessonsEntryBlocks(content) {
  const blocks = [];
  let current = null;
  let inFence = false;
  String(content).replace(/^\uFEFF/u, '').replace(/\r\n?/gu, '\n').split('\n').forEach((line, index) => {
    if (isFenceLine(line)) {
      inFence = !inFence;
      if (current) current.lines.push(line);
      return;
    }
    if (inFence) {
      if (current) current.lines.push(line);
      return;
    }
    if (/^#{2,3}\s/u.test(line)) {
      const matched = line.match(LESSONS_ENTRY_HEADING_RE);
      current = matched === null ? null : { id: matched[1], line: index + 1, heading: line, lines: [line] };
      if (current) blocks.push(current);
      return;
    }
    if (current) current.lines.push(line);
  });
  return blocks;
}

// 旧条目判定（结构级，不做语义判断）：非模板标题形态（迁移冒号形态 / 裸标题等历史写法——迁移期
// 保留原标题的条目同样算旧）或「首发」键指向别的 change。其余缺字段条目按「新条目」处置——
// 新条目只有标题与正文（无任何字段键）时同样落在 BLOCK 分支（M-5 的失效模式）。
function lessonsEntryIsOld(block, originKey, state) {
  if (!LESSONS_TEMPLATE_HEADING_RE.test(block.heading)) return true;
  if (originKey === null) return false;
  for (const line of block.lines.slice(1)) {
    const matched = line.match(LESSONS_FIELD_LINE_RE);
    if (matched && matched[1].trim() === originKey) {
      const origin = matched[2].trim();
      return origin !== '' && !origin.includes(state.activeChange);
    }
  }
  return false;
}

// ④ 字段键存在性（C20）：条目缺任一键 → BLOCKED；迁移形态 / 首发指向别的 change 的旧条目只告警。
function checkLessonsEntryFields({ content, node, state, keys }) {
  const originKey = keys.find((key) => key.includes('首发')) ?? null;
  const blocked = [];
  const warned = [];
  for (const block of lessonsEntryBlocks(content)) {
    const present = new Map();
    for (const line of block.lines.slice(1)) {
      const matched = line.match(LESSONS_FIELD_LINE_RE);
      if (matched && !present.has(matched[1].trim())) present.set(matched[1].trim(), matched[2].trim());
    }
    const missing = keys.filter((key) => !present.has(key));
    if (missing.length === 0) continue;
    (lessonsEntryIsOld(block, originKey, state) ? warned : blocked)
      .push({ id: block.id, line: block.line, missing });
  }
  const describe = (entry) => '.specs/LESSONS.md:' + entry.line + ' ' + entry.id
    + '（缺 ' + entry.missing.join('/') + '）';
  if (warned.length > 0) {
    console.error('LESSONS WARN: LESSONS.md 有 ' + warned.length + ' 条旧条目缺字段键（迁移/既有条目渐进不阻断）: '
      + warned.map(describe).join('、'));
  }
  if (blocked.length === 0) return;
  const guide = '恢复: 按 flow-kit/templates/LESSONS.md「条目格式」段补全字段键（' + keys.join(' / ')
    + '；正文块不强制）后重试 exit ' + node.id;
  console.error('BLOCKED: LESSONS.md 有 ' + blocked.length + ' 条条目缺字段键（条目须按模板条目格式书写）:');
  for (const entry of blocked) console.error('  - ' + describe(entry));
  console.error(guide);
  process.exit(1);
}

// ⑤ archive 出口的归档提名核对（对账 SUMMARY 份数 / 提名编号存在性 / 无提名理由）——归档提名
// 留痕且可核对；不成立即 BLOCKED。
async function checkLessonsNomination({ state }) {
  // 归档目录名不合规（AC-6）先于「工件目录缺失」失败：真实归档路径下活动目录已整份搬进 archive，
  // 名字不是 <YYYY-MM-DD>-<change-id> 时定位器解析不到它——这正是「份数无从核对」的一种成因，而
  // 那句只说「两处都没有」，把盘上其实在场的目录报成缺失，还让执行者去补一件存在的东西。报文改用
  // 唯一的 archiveDirNameNotice（期望格式 + 实际名字 + 可照抄的改名命令，与出口产物门 / 结构化预检
  // 同一句措辞，不另写判据也不另写措辞）。
  const archiveNameProblems = archiveDirNameNotice(state.activeChange, 'archive');
  if (archiveNameProblems.length > 0) {
    for (const line of archiveNameProblems) console.error(line);
    process.exit(1);
  }
  const { problems, scanned } = await lessonsNominationProblems(state);
  if (problems.length === 0) return;
  console.error('BLOCKED: archive 出口的 evidence.lessonsNomination 不成立（' + problems.length + ' 项）:');
  for (const problem of problems) console.error('  - ' + problem);
  if (typeof scanned !== 'number') {
    // 份数无从核对（目录缺失 / 多候选）时不给命令：打印一个猜出来的份数只会让 record 落一份错证据。
    console.error('恢复: 先按上面的问题把该 change 的工件目录放到可解析的位置，再重试 exit archive');
    process.exit(1);
  }
  // 恢复命令走唯一的命令装配（state-explain 的 scriptCommand：平台化脚本路径 + 协议上下文）：
  // 裸脚本名的旧形态照抄是 command not found，等于没给命令。scanned 用本门已经算出的事实填好，
  // 照抄即可推进（nominated 按本轮实际提名改，无提名保留 [] 并把 reasonIfNone 写成理由）。
  console.error('恢复: 照抄下面的命令补齐 evidence.lessonsNomination 后重试 exit archive'
    + '（nominated 填本轮实际提名的编号，无提名保留 [] 并把 reasonIfNone 写成理由）:');
  console.error('      ' + nodeRecordCommand('archive', {
    summary: '<归档摘要>',
    lessonsNomination: { scanned, nominated: [], reasonIfNone: '<无提名时的理由>' },
  }));
  process.exit(1);
}

export async function runLessonsZoneGate({ node, state }) {
  if (!['open', 'verify', 'archive'].includes(node.id) || !state.activeChange) return;
  const lessonsFile = path.join(runRoot, '.specs', 'LESSONS.md');
  let content = null;
  try { content = await fs.readFile(lessonsFile, 'utf8'); } catch { content = null; }
  if (content !== null) {
    checkLessonsEntryForm({ content, node, state });
    if (node.id !== 'open') {
      checkLessonsZoneAndOrder({ content, state });
      const fieldKeys = await lessonsEntryFieldKeys();
      if (fieldKeys === null) {
        console.error('LESSONS 条目字段 未校验（模板缺失）——flow-kit/templates/LESSONS.md 或其「条目格式」样例缺席，'
          + '字段键无法派生（修复: 按安装指引获取 flow-kit 模板后重试）');
      } else {
        checkLessonsEntryFields({ content, node, state, keys: fieldKeys });
      }
    }
  }
  if (node.id === 'archive') await checkLessonsNomination({ state });
}

// STATE.md / CHANGELOG.md 倒序检测（archive 出口）：决策日志与表格条目应顶部插入（新→旧）
export async function runArchiveLogOrderGate({ node, state }) {
  if (node.id !== 'archive') return;
  const stateMd = path.join(runRoot, 'STATE.md');
  try {
    const content = await fs.readFile(stateMd, 'utf8');
    const dates = [...content.matchAll(/^- `?\[(\d{4}-\d{2}-\d{2})\]/gm)].map(m => m[1]);
    for (let i = 1; i < dates.length; i++) {
      if (dates[i] > dates[i - 1]) {
        console.error('BLOCKED: STATE.md 决策日志非倒序（决策须顶部插入）;恢复: 顶部插入新决策');
        process.exit(1);
      }
    }
  } catch {}
  const changelogFile = path.join(runRoot, '.specs', 'CHANGELOG.md');
  try {
    const content = await fs.readFile(changelogFile, 'utf8');
    const dates = [...content.matchAll(/^\| (\d{4}-\d{2}-\d{2}) \|/gm)].map(m => m[1]);
    for (let i = 1; i < dates.length; i++) {
      if (dates[i] > dates[i - 1]) {
        console.error('BLOCKED: CHANGELOG.md 表格日期非倒序（新条目须插入表格顶部）;恢复: 表格顶部插入新条目');
        process.exit(1);
      }
    }
    // 归档收尾登记兜底（WARN 渐进，新旧一致）——CHANGELOG 未含本 change 标识（change-id）→ 提示
    // 补登记，防静默遗漏（提交信息声称已登记但实际未改时机制无兜底；检测为存在级——含 change-id
    // 字样即视为已登记）
    if (state.activeChange && !content.includes(state.activeChange)) {
      console.error('WARN: CHANGELOG.md 未登记本 change(' + state.activeChange + ')——归档收尾应在 CHANGELOG 顶部插入本 change 条目(跟随项目既有格式)');
    }
  } catch {}
}

// 每个节点合法 exit 必须满足前置 evidence（对应 flowkit.*.v1 的 evidence）。语义与
// missingRequiredSchemaEvidence 一致：summary 视同满足（record 命令默认只写 summary）。
export function runTransitionEvidenceGate({ node, evidence }) {
  const gate = NODE_TRANSITION_GATES[node.id];
  if (!gate) return;
  for (const ev of gate.evidence) {
    // subagent-execute 的 handoff-result gate 兼容共用证据库——委托结果记录在嵌套 handoffResult
    // （键名契约 handoff-result vs handoffResult 错位），非空即满足（存在性校验；每个委托内容的
    // Return Contract 严格校验由 Return Contract 校验负责）
    const satisfied = hasEvidenceField(evidence, ev) ||
      (typeof evidence.summary === 'string' && evidence.summary.trim() !== '') ||
      (node.id === 'subagent-execute' && ev === 'handoff-result' && hasNonEmptyHandoffResult(evidence));
    if (!satisfied) {
      console.error('BLOCKED: node ' + node.id + ' exit requires evidence: ' + ev);
      process.exit(1);
    }
  }
}

// exit execute / subagent-execute 校验 TASK.md 任务集签名未变（status 标记 done 合法已剥离；
// 增删任务/改 action/改边界 BLOCKED）
export async function runTaskSetSignatureExitGate({ node, state }) {
  if (!EXECUTE_FAMILY_NODE_IDS.has(node.id) || !state.activeChange) return;
  if (!(typeof state.taskHash === 'string' && state.taskHash.length > 0)) return;
  const taskFile = path.join(runRoot, '.specs', state.activeChange, 'TASK.md');
  if (!(await fileExists(taskFile))) return;
  try {
    const currentHash = taskSetSignature(await fs.readFile(taskFile, 'utf8'));
    if (taskSetSignatureVersionSkew(state.taskHash, currentHash)) {
      // 跨算法版本不做一致性比对（值不可比），不误拦任务集；要强制一致需重新 entry 重建签名
      const storedAlgo = parseTaskSetSignature(state.taskHash)?.algo ?? 'unknown';
      console.error('SIGNATURE-ALGO WARN: state.taskHash 算法版本 ' + storedAlgo + ' 与当前任务集签名版本 ' + TASK_SET_SIGNATURE_ALGO + ' 不同——跨版本不做一致性比对，本轮不阻断；如需强制一致请重新 entry execute 家族节点重建签名');
    } else if (!sameTaskSetSignature(state.taskHash, currentHash)) {
      console.error('BLOCKED: TASK.md 任务集被修改（签名不匹配），execute 期间不允许增删任务/改 action/改边界');
      process.exit(1);
    }
  } catch {}
}

// open exit 校验 REQUIREMENT 含 AC 段（段名基准从 REQUIREMENT 模板派生，模板缺失 fallback 内置段名）
export async function runRequirementAcGate({ node, state }) {
  if (node.id !== 'open' || !state.activeChange) return;
  const reqFile = path.join(runRoot, '.specs', state.activeChange, 'REQUIREMENT.md');
  try {
    const content = await fs.readFile(reqFile, 'utf8');
    const acceptance = (await templateSectionPatterns()).pick('requirement', ['验收'], TEMPLATE_FALLBACK_SECTION_PATTERNS.requirementAcceptance);
    if (!acceptance.test(content) && !/Given/i.test(content)) {
      console.error('BLOCKED: REQUIREMENT.md 缺少验收标准/AC 段');
      process.exit(1);
    }
  } catch {}
}

// design exit 校验 DESIGN 含技术栈段
export async function runDesignStackGate({ node, state }) {
  if (node.id !== 'design' || !state.activeChange) return;
  const designFile = path.join(runRoot, '.specs', state.activeChange, 'DESIGN.md');
  const designLite = path.join(runRoot, '.specs', state.activeChange, 'DESIGN-lite.md');
  const target = (await fileExists(designFile)) ? designFile : (await fileExists(designLite)) ? designLite : null;
  if (!target) return;
  try {
    const content = await fs.readFile(target, 'utf8');
    if (!/##\s*0[\s.]/.test(content) && !/##\s*技术栈/.test(content)) {
      console.error('BLOCKED: DESIGN.md 缺少 §0 技术栈段');
      process.exit(1);
    }
  } catch {}
}

// open exit 补必填段校验（结构+存在级，不做语义）——CHANGE.md 含 Why 段；REQUIREMENT.md 含
// 用户故事 段。段名基准从 flow-kit 模板派生（CHANGE 模板 "## Why（为什么做）"、REQUIREMENT 模板
// "## 用户故事"），模板缺失 fallback。
export async function runOpenRequiredSectionsGate({ node, state }) {
  if (node.id !== 'open' || !state.activeChange) return;
  const changeDir = path.join(runRoot, '.specs', state.activeChange);
  const tpl = await templateSectionPatterns();
  const required = [
    ['CHANGE.md', tpl.pick('change', ['Why', '为什么'], TEMPLATE_FALLBACK_SECTION_PATTERNS.changeWhy)],
    ['REQUIREMENT.md', tpl.pick('requirement', ['用户故事'], TEMPLATE_FALLBACK_SECTION_PATTERNS.requirementUserStory)],
  ];
  for (const [file, regex] of required) {
    const p = path.join(changeDir, file);
    if (await fileExists(p)) {
      try {
        const text = await fs.readFile(p, 'utf8');
        if (!regex.test(text)) {
          console.error('BLOCKED: ' + file + ' 缺必填段 ' + regex);
          process.exit(1);
        }
      } catch {}
    }
  }
}

// design exit 补必填段校验——DESIGN.md 含 ## 决策清单（段名基准从 DESIGN 模板派生，"## 1. 决策清单"
// 编号前缀可选）
export async function runDesignDecisionListGate({ node, state }) {
  if (node.id !== 'design' || !state.activeChange) return;
  const designFile = path.join(runRoot, '.specs', state.activeChange, 'DESIGN.md');
  const designLite = path.join(runRoot, '.specs', state.activeChange, 'DESIGN-lite.md');
  const target = (await fileExists(designFile)) ? designFile : (await fileExists(designLite)) ? designLite : null;
  if (!target) return;
  try {
    const text = await fs.readFile(target, 'utf8');
    const decisionList = (await templateSectionPatterns()).pick('design', ['决策清单'], TEMPLATE_FALLBACK_SECTION_PATTERNS.designDecisionList);
    if (!decisionList.test(text)) {
      console.error('BLOCKED: DESIGN.md 缺必填段 ## 决策清单');
      process.exit(1);
    }
  } catch {}
}

// 伪并行候选集（纯判定：无 console / 无 process.exit / 无写盘）：标记为并行、尚未开始、且 write_files
// 全部落在测试面的任务 id。这类任务很可能隐式依赖某个实现类并行任务的产出（测试 import 尚未存在的
// 符号），多趟路由下委托后测试会失败；而「纯测试基础设施改动」也可能合法全测试面，故调用方只 WARN
// 不阻断。判据与输出分离：本函数只回答「哪些任务看起来是伪并行」，分级与报文留在调用方。
export function collectTestOnlyParallelIds({ taskContent = '', blocks = [] } = {}) {
  // 写面元素（键 = 任务 id）取 lib/lessons-hits.mjs 的唯一提取，条目边界取同一模块的 writeFilesEntries：
  // 同一份写面在这里与 7 字段门、task-graph 的路径解析被切成同一组条目（元素名大小写在三处同口径）。
  const writeFaces = taskWriteFilesById(taskContent);
  const ids = [];
  for (const block of blocks) {
    const attrs = taskOpeningAttrs(block);
    if (!attrs || !attrs.parallel || attrs.status !== 'pending') continue;
    const element = writeFaces.get(attrs.id);
    if (element === undefined) continue;
    const filePaths = writeFilesEntries(element);
    if (filePaths.length === 0) continue;
    const prodFiles = filePaths.filter(f => !/(?:^|[\/\\])(?:__tests__\/|test_|tests?\/)|\.(?:test|spec)\.(?:mjs|js|jsx|ts|tsx|cjs)$/.test(f));
    if (prodFiles.length === 0) ids.push(attrs.id || 'unknown');
  }
  return ids;
}

// plan exit 校验 TASK 含 task 块和 verify 字段 + 依赖图/波次散文/伪并行/写写与读写冲突检测
export async function runPlanExitGate({ node, state }) {
  if (node.id !== 'plan' || !state.activeChange) return;
  const taskFile = path.join(runRoot, '.specs', state.activeChange, 'TASK.md');
  // 读文件是唯一需要容错的动作（TASK.md 缺失 → 无内容可判，判据段不适用，保持既有语义）；判据段
  // 独立成层——判据自身抛错不得被空 catch 吞掉：空 catch 会让整段文件依赖门禁（含既有写写强判
  // BLOCK）静默失效，与「未验证 ≠ 通过」相悖。命中即显式报出原因并按 fail-closed 拒绝。
  let content = null;
  try { content = await fs.readFile(taskFile, 'utf8'); } catch { content = null; }
  if (content === null) return;
  try {
    // <task> 块提取与属性解析统一走 task-parsing.mjs（开标签语义，属性序无关）
    const taskList = extractTaskBlocks(content);
    if (taskList.length === 0) {
      console.error('BLOCKED: TASK.md 无 <task> 块');
      process.exit(1);
    }
    const missingVerify = taskList.filter(b => !/<verify>/.test(b));
    if (missingVerify.length > 0) {
      console.error('BLOCKED: TASK.md 中 ' + missingVerify.length + ' 个 task 缺 <verify> 字段');
      process.exit(1);
    }
    // 波次散文一致性检测（WARN 渐进）——## 波次划分 的 Wave 行任务带 [P] 标记（并行语义）但 XML
    // 任务无 parallel="true" → WARN（散文与机器路由依据不一致，以任务标记为准）。容错：无并行语义
    // 的 Wave 行不参与比对；解析不到波次段跳过（不误报）。段体由 wave-projection 的 waveSectionBody
    // 取用、段界（同级标题 / 围栏 / 分隔线 / 文末）由 lib/section-body.mjs 单点切片——本判据消费同一
    // 份段体，不另持第二份正则（两处各写一份段界，演进时必然静默分叉）。
    const waveBody = waveSectionBody(content);
    if (waveBody !== null) {
      const proseParallelIds = [];
      for (const line of waveBody.split('\n')) {
        if (!/(Wave|\d+\s*波|parallel|并行)/i.test(line)) continue; // 无并行语义行跳过
        for (const m of line.matchAll(/([A-Z][A-Z0-9-]*)\[P\]/g)) proseParallelIds.push(m[1]);
      }
      if (proseParallelIds.length > 0) {
        const xmlParallelIds = taskList
          .filter(b => { const a = taskOpeningAttrs(b); return a && a.parallel; })
          .map(b => (taskOpeningAttrs(b) || {}).id)
          .filter(Boolean);
        const missing = proseParallelIds.filter(id => !xmlParallelIds.includes(id));
        if (missing.length > 0) {
          console.error('BLOCKED: 波次散文标记任务为并行（[P]）但任务无 parallel="true"（散文与任务标记须一致）: ' + missing.join(', ') + ';恢复: 对齐散文或任务标记');
          process.exit(1);
        }
      }
    }
    // 波次分组校验重定义（依赖图校验决策 · 混排合法化）：原「并行块必须单个连续且居首/尾」形态约束
    // 废除——串行任务位置不再受限，串→并→串 / 并→串→并 / 多波混合均合法（多趟循环路由按依赖拓扑
    // 分趟）。改为依赖图校验：① 全部任务建依赖图（deps 边）做 Kahn 拓扑排序判环——有环即规划结构性
    // 死锁；② 全部引用的任务 id 必须存在（无环图下「每个 parallel 任务的全部传递依赖存在且非环」
    // ⟺ 直接引用都存在）。违规即 BLOCKED（含「依赖环」/缺失依赖明细 + depends_on 调整恢复指引）。
    // 波次散文一致性检测保留不动（与形态约束正交的既有独立检测，维持不变）。
    const depGraph = analyzeDependencyGraph(taskList);
    if (depGraph.cyclic || depGraph.missing.length > 0) {
      const detail = depGraph.cyclic
        ? '依赖环（拓扑排序无解，涉及任务: ' + depGraph.cycleIds.join(', ') + '）'
        : '依赖不存在的任务: ' + depGraph.missing.map((m) => m.id + '→' + m.dep).join(', ');
      const guide = ';恢复: 调整任务 depends_on——移除成环引用或改为真实存在的任务 id 后重试';
      console.error('BLOCKED: TASK.md ' + detail + '——依赖图不可满足（任务的依赖链必须存在且无环）' + guide);
      process.exit(1);
    }
    // 波次投影判定（波次 = 依赖层级的投影）：`## 波次划分` 声明的波次必须等于任务的依赖层级
    // （无依赖 = 第 1 波，其余 = 1 + 依赖中最晚波次），且任务集里每个非修复族任务都必须被某个
    // Wave 行声明过（未声明记入同一明细，取值「未声明」）。这是「图必须等于依赖」的判据——同波
    // 依赖、排在依赖之前、只需更早波次却排到更后面的保守排法、以及根本没写进波次段的任务都会被
    // 逐条点名（任务 / 依赖 / 当前波 / 应到波）。不一致即 BLOCKED（明细 + 恢复指引）。「判不了」按
    // 成因二分：载体缺席（无段 / 段名无从派生）只打印「未校验」放行——判据没有可判对象；工件内容
    // 不可判（段在场却没有一行 Wave 行能落到真实任务上）按同一先例判红（「该写的没写」不静默）。
    // 位置在依赖图判据之后：环与缺失依赖是更根本的规划错误，先报它们；replan 重校段（ADR-013
    // 不豁免）调用同一判定与同一报文构造，措辞与分级因此不会分叉。
    // 分级 → 输出单源：「哪一支打什么行、要不要拒绝」全在 waveReviewOutcome 一处——与 replan 重校段
    // 共用同一份，改分级只改一处。
    const waveReview = waveProjectionReview({ taskContent: content, blocks: taskList });
    const waveOutcome = waveReviewOutcome(waveReview, { blocking: true });
    for (const line of waveOutcome.lines) console.error(line);
    if (waveOutcome.block) process.exit(1);
    // 同波可并行却漏标 [P]（波次判据之后的第二条波次面判据）：同一波次内彼此无依赖路径、write_files
    // 不重叠的两个任务，只标一个 parallel="true" 不成立——单边标记既不表达「可并行」，机器路由又按
    // 串行跑（白丢一波并行度）。漏标即 BLOCKED（逐对点名 + 两条出路：都标 [P] / 补 depends_on 换波次）。
    // 判据本身（含「写面重叠」与「无依赖路径」两个前提）在 wave-projection 一处实现，本处只分级与
    // 打印；波次分组复用同一份解析结果（waveReview.waves），不重解析波次段。
    const gapOutcome = parallelGapOutcome(
      parallelGapReview({ taskContent: content, blocks: taskList, waves: waveReview.waves }),
      { blocking: true },
    );
    for (const line of gapOutcome.lines) console.error(line);
    if (gapOutcome.block) process.exit(1);
    // 伪并行检测（真实载体验证暴露的设计盲区兜底）——判据（哪些并行任务只写测试产物）在
    // collectTestOnlyParallelIds 一处实现，本处只做分级（WARN 渐进不阻断）与打印：由执行者判断是否
    // 真独立（纯测试基础设施改动可合法全测试面）。
    const testOnlyParallelIds = collectTestOnlyParallelIds({ taskContent: content, blocks: taskList });
    if (testOnlyParallelIds.length > 0) {
      console.error('WARN: 伪并行检测——以下并行任务仅写测试文件而无生产代码文件: '
        + testOnlyParallelIds.join(', ')
        + '。测试通常依赖实现产出的符号，可能存在隐式依赖；建议添加 depends_on 声明或合并为垂直切片');
    }
    // 并行文件依赖检测前移（触发面）：write∩write 写写强判（BLOCKED）+ read∩write 读写弱判（仅无
    // 显式 depends_on 关联的并行对；WARN 提示级，不 BLOCK）+ 同文件跨任务且无依赖路径（未完成任务
    // 写入面重叠而两任务间无依赖路径——BLOCKED；串行拆分同样命中，修复任务族不参与）。与委托前
    // 既有拦截并存（委托前为第二道写写锚，行为与消息保持既有语义不变）。
    const { writeConflicts, readWarnings, crossTaskConflicts } = await findParallelWriteConflicts(path.join(runRoot, '.specs', state.activeChange));
    if (writeConflicts.length > 0) {
      const detail = writeConflicts.map((c) => `${c.a}×${c.b}(${c.files.join(',')})`).join('; ');
      const guide = ';恢复: 补显式 depends_on 或拆为串行任务后重试';
      console.error('BLOCKED: TASK.md 并行任务 write_files 重叠（写写冲突，同波次并行会竞态覆盖）: ' + detail + guide);
      process.exit(1);
    }
    if (crossTaskConflicts.length > 0) {
      const detail = crossTaskConflicts.map((c) => `${c.a}×${c.b}(${c.files.join(',')})`).join('; ');
      const guide = ';恢复: 补显式 depends_on 或合并为一个任务后重试';
      console.error('BLOCKED: TASK.md 同文件跨任务且无依赖路径: ' + detail + guide);
      process.exit(1);
    }
    if (readWarnings.length > 0) {
      console.error('WARN: TASK.md 并行任务 read∩write 隐式依赖嫌疑（一方读取对方写路径，建议补显式 depends_on 声明）: '
        + readWarnings.map((c) => `${c.a}×${c.b}(${c.files.join(',')})`).join('; '));
    }
  } catch (judgeError) {
    console.error('BLOCKED: TASK.md 文件依赖判据未执行: '
      + (judgeError && judgeError.message ? judgeError.message : String(judgeError))
      + '——门禁无法完成校验，按 fail-closed 拒绝通过（未验证 ≠ 通过）');
    process.exit(1);
  }
}

// review exit 校验 REVIEW 含实质内容 + 发现区条目处置状态结构级校验（处置标记 / 发现位置 / 处置唯一 /
// 延期裁决 / Minor 判据 / 归一 id 唯一 / 前导 id / [升级] 三结果：顺序即上面的门序，既有门先 exit，新门在其后）
export async function runReviewExitGate({ node, state }) {
  if (node.id !== 'review' || !state.activeChange) return;
  const reviewFile = path.join(runRoot, '.specs', state.activeChange, 'REVIEW.md');
  try {
    const stat = await fs.stat(reviewFile);
    if (stat.size < 100) {
      console.error('BLOCKED: REVIEW.md 内容不足（' + stat.size + ' 字节，需 ≥ 100）');
      process.exit(1);
    }
    // 发现项（含 Minor）须有处置状态标记——[已修]（对应 fix 任务）/ [升级]（用户决策：接受+理由）/
    // [转待办]（归档时进 KNOWN-ISSUES）。结构级校验，WARN 渐进不 BLOCK：旧 REVIEW 未按新格式写标记
    // 只警告不阻断（防旧 REVIEW 卡死），执行者补标记后可消除。
    const reviewText = await fs.readFile(reviewFile, 'utf8');
    // 发现位置（模板 2.2）：发现写在旧 `## 发现` 而模板位置 `### 2.2 …详细发现` 下无条目——旧段不被
    // 任何出口消费，等于「记录后静默丢弃」。命中即 BLOCKED + 逐条迁移指引。
    // 模板缺席（primary=null）时不判位置：模板派生判据不臆造（C9），旧形态解析与处置校验照常。
    const scope = await reviewFindingScope();
    const findings = reviewFindingsItems(reviewText, scope);
    const misplacedFindings = scope.primary !== null
      && !findings.some((item) => item.scope === 'primary')
      && reviewLegacyFindingsHasContent(reviewText);
    if (misplacedFindings) {
      const templateFile = (await buildSkeleton('REVIEW')).file ?? 'flow-kit/templates/REVIEW.md';
      console.error('BLOCKED: REVIEW.md 的发现写在模板外的段「## 发现」，而模板位置（第二轮下的 2.2 详细发现）无条目——发现须写在模板位置');
      console.error('恢复: 把「## 发现」下的条目逐条移入「### 2.2 …详细发现」段内（模板: ' + templateFile
        + '），删除旧段后重试 exit review');
      process.exit(1);
    }
    const missingDisposition = reviewFindingsMissingDisposition(reviewText, scope);
    if (missingDisposition.length > 0) {
      console.error('BLOCKED: REVIEW.md 发现区 ' + missingDisposition.length + ' 项条目缺处置状态标记（[已修]/[升级]/[转待办]）——每项发现须有处置: ' + missingDisposition.join('、'));
      console.error('恢复: 为发现区条目补处置标记后重试;未处置的发现(含 Minor)不应无声消失');
      process.exit(1);
    }
    // 首行处置唯一：与 [已修] 同行的 [升级] / [转待办] 不得被当成后者放行（归档会据此把「已修」条目
    // 当遗留来源接受）。既有 [升级] [转待办] 延期形态不受影响。
    const conflictingDisposition = reviewDispositionConflictProblems(reviewText, scope);
    if (conflictingDisposition.length > 0) {
      console.error('BLOCKED: REVIEW.md 发现区 ' + conflictingDisposition.length + ' 项条目的首行处置互相矛盾'
        + '（[已修] 不得与 [升级] / [转待办] 同行——每条发现只能有一个处置）: ' + conflictingDisposition.join('、'));
      console.error('恢复: 每条发现首行只保留一个处置标记（[已修] / [升级] / [转待办]；既有的「[升级] [转待办]」延期形态除外）；'
        + '已修的发现不进入 KNOWN-ISSUES 来源面，不要用 [升级] / [转待办] 把它推回遗留清单');
      process.exit(1);
    }
    // 延期裁决门禁：延期是用户决策点——reviewer 不得自行把任何严重度的发现标 [转待办]。结构校验：
    // 条目标 [转待办] 时须同时存在用户裁决记录（同段或其它段落含「用户裁决：接受延期」且指向该条目，
    // 并由 [升级] 承接）；缺失 → BLOCKED。只以 [已修]/[升级] 处置的
    // 条目直接放行（不是延期，没有决策点）。Minor 并入同一门禁：此前只有 Major 受约束，Minor 可自行
    // 延期，延期因此长期无门槛积压。
    //
    // Minor 判定理由门禁：**每条**判为 Minor 的发现都须在条目块内自证判据——一行「判 Minor：<理由>」，
    // 与处置标记无关（[已修]/[升级]/[转待办] 一律要：判据落在判定当时，而不是延期时补票）。结构级校验
    // （理由内容不做语义判断）；缺失 → BLOCKED。报文把「改判 Major」
    // 作为默认出口——写不出理由通常说明这根本够不上 Minor。
    const deferredFindings = reviewDeferredFindingProblems(reviewText, scope);
    const minorUnjustified = reviewMinorJustificationProblems(reviewText, scope);
    if (deferredFindings.length > 0) {
      const named = deferredFindings.map((p) => p.title + '（' + p.severity + '）').join('、');
      const guide = '；恢复: 把该条目补 [升级] 交用户裁决；用户接受延期后，在与该条目以空行分隔的段落写'
        + '「用户裁决：接受延期 —— 发现 <条目标识>：<理由>」，并由 [升级] 承接（条目内或该段落带 [升级]）。'
        + '示例: 「- **F1 · 标题**：[升级] [转待办]」+ 空行 +「用户裁决：接受延期 —— 发现 F1：下一 change 首修」';
      console.error('BLOCKED: REVIEW.md 发现区 ' + deferredFindings.length + ' 项条目为 [转待办] 但缺少用户裁决记录——任何严重度（含 Minor）的延期都不得由 reviewer 自行决定: ' + named + guide);
    }
    if (minorUnjustified.length > 0) {
      const named = minorUnjustified.map((p) => p.title + '（' + p.severity + '）').join('、');
      const guide = '；恢复: 在该条目块内（与条目标题之间不留空行）补一行「判 Minor：<一句话理由>」，'
        + '示例: 条目行「- **F2 · 标题**：[已修]」的下一行写「  判 Minor：仅影响日志措辞，不改变行为与接口」；'
        + '若判断其实够不上 Minor，请改判 Major（拿不准时默认 Major）';
      console.error('BLOCKED: REVIEW.md 发现区 ' + minorUnjustified.length + ' 项条目被判为 Minor 但缺 `判 Minor：` 行'
        + '——判为 Minor 须在判定当时自证判据，与处置标记（[已修]/[升级]/[转待办]）无关: ' + named + guide);
    }
    if (deferredFindings.length > 0 || minorUnjustified.length > 0) process.exit(1);
    // 归一 id 唯一 / 前导 id / [升级] 三结果：三道新门排在既有处置 / 位置 / 延期 / Minor 门之后——
    // 既有门命中时按现状先 exit（同一形态不重复报），新门只在既有缺口都补齐后才发声。三门之间也
    // 各自只报自己的缺口（重复由唯一门报、缺 id 由 id 门报、缺裁决由三结果门报），一次出口把三类问题一起列出。
    const duplicateIdProblems = reviewFindingIdDuplicateProblems(reviewText, scope);
    const idProblems = reviewFindingIdProblems(reviewText, scope);
    const escalationProblems = reviewEscalationProblems(reviewText, scope);
    if (duplicateIdProblems.length > 0) {
      const named = duplicateIdProblems.map((p) => p.key + '（' + p.titles.join(' / ') + '）').join('、');
      console.error('BLOCKED: REVIEW.md 发现区 ' + duplicateIdProblems.length + ' 组前导 id 归一后重复'
        + '（F1 与 F-1 视为同一 id；带 id 的 [已修] 发现同样计入）——归档无法唯一对应 KNOWN-ISSUES 的来源: ' + named);
      console.error('恢复: 为这些发现改用互不相同的 id（形态 F1 / F-1 / m-1 / R1）；'
        + '同一发现用两种拼写引用不受影响——重复的是**不同发现**的 id');
    }
    if (idProblems.length > 0) {
      const named = idProblems.map((p) => p.title + '（[' + p.disposition + ']）').join('、');
      console.error('BLOCKED: REVIEW.md 发现区 ' + idProblems.length + ' 项条目处置为 [转待办] / [升级] 但缺前导 id'
        + '——KNOWN-ISSUES 的来源行只能写 REVIEW <id> · [转待办|升级]，无 id 的发现无法对回: ' + named);
      console.error('恢复: 把发现标题写成「<id> · <标题>」——id 是标题的第一个 token（形态 F1 / F-1 / m-1 / R1），'
        + '严重度标签写在 id 之后（「[Major] F1 · 标题」不算前导 id）；示例: 「- **F1 · 标题**：[升级]」');
    }
    if (escalationProblems.length > 0) {
      const bullets = escalationProblems.map((p) => '  - 「' + p.title + '」（当前处置 [' + p.current + ']）：'
        + p.detail + (p.expected === '' ? '' : '；期望结果: ' + p.expected));
      console.error('BLOCKED: REVIEW.md 发现区 ' + escalationProblems.length + ' 项发现的用户裁决不合格'
        + '——[升级] 不是终局，须由用户裁决三选一结果（要求修复 / 接受延期 / 接受不修）且结果与处置一致:\n'
        + bullets.join('\n'));
      console.error('恢复: 在条目块内（与条目标题之间不留空行）或与条目以空行分隔的段落写「用户裁决：<要求修复|接受延期|接受不修> — <非空理由>」'
        + '（结果与理由之间的分隔符可用 — / – / - / ，/ ：）；结果须与处置一致——要求修复 → 条目改 [已修]；'
        + '接受延期 → 条目改 [转待办]（另需 [升级] 承接）；接受不修 → 条目保留 [升级]；'
        + '示例: 「- **F1 · 标题**：[升级]」+ 空行 +「- 用户裁决：接受不修 — 该问题属外部平台限制，接受现状」');
    }
    if (duplicateIdProblems.length > 0 || idProblems.length > 0 || escalationProblems.length > 0) process.exit(1);
    // AC 覆盖汇总（只提示、不阻断）：TEST.md 在场且其 1.1 测试矩阵漏了 AC → 一条汇总 WARN，退出码不变。
    // 同一判定的强制面在 verify 出口（BLOCKED），两处共用证据/产物门禁族的同一实现——
    // 本出口今天不要求 TEST.md，故只在判得了且真缺时报，不让「判不了」变成噪音。
    await runAcCoverageGate({ node, state });
  } catch {}
}

// 缺声明的恢复句（报文里唯一一处「怎么补」的编排）：补**哪些**由上面的明细决定（逐项点名缺哪份
// 协议文件、哪个必需技能），而命令本身必须**覆盖本节点的全部必需项**——命令形态与缺证据恢复段的
// 第一步同源（nodeSkillLoadCommands）：该节点全部协议文件的多个 --prompt、每个 guarded 必需技能
// 各一条、模板全清单。只补缺项、占位技能名或漏 --templates 的旧形态，照抄后同一 exit 会再被覆盖门
// 或模板门拦一次（「报文各给一半」的实证形态）。缺技能时只给缺的那几条（已声明的不重复刷），缺的
// 只是协议文件时把完整命令全给（重跑同一标记 = 覆写，不新增）。
async function missingDeclarationRecovery({ node, state, missingSkills }) {
  const derived = await nodeSkillLoadCommands({ node, state });
  const targeted = missingSkills.length > 0
    ? derived.filter((entry) => missingSkills.includes(entry.skill))
    : derived;
  const commands = (targeted.length > 0 ? targeted : derived).map((entry) => entry.command);
  return '恢复: 照抄下面的命令补齐上述缺项后重试 exit ' + node.id
    + '（每个必需技能各一条，每条都带该节点全部 --prompt 与模板全清单；同一 node-skill 重跑会覆写该标记；'
    + '声明非物理证明，仅证明执行者声明已加载）:\n'
    + commands.map((command) => '  ' + command).join('\n');
}

// 节点 exit 协议声明**覆盖**校验——扫描 .specs/<change-id>/.skill-loads/ 下该节点标记（<node>-*.json，
// 执行者加载节点 skill 后经 skill-load 写入），要求覆盖本节点全部必需声明：
//   ① 节点该读的每份协议文件（NODE_PROTOCOL_FILES[node.id]——open / review 各两份）都必须被某个标记
//      声明过：标记的 protocols 数组（多 --prompt）与 protocol 单值（收紧前的写入形态、record 自动补
//      写的形态）都算，值一律按 basename 比对；
//   ② 协议声明的必需技能（enforcement='guarded' 且非 handoff scope）各自要有属于该技能的标记。
// 缺任一 → BLOCKED 并**逐项点名**缺哪个协议文件、哪个必需技能。判定从「任一命中即通过」改为
// 「全部覆盖」：旧口径把节点该读的清单当成允许
// 集合，声明一份就能过——另一份协议文件、另一个必需技能从来没有判据。
// 诚实边界：标记是执行者的自我声明——校验只确认「声明覆盖了必需项」，无法证明执行者真的阅读了协议
// （声明非物理证明，仅保证声明可追溯）。**目录整体缺席 = 一项都没声明**（同一道判据的两半——
// 「目录在但没覆盖」与「目录根本不在」不该有两种放行），逐项点名并 BLOCKED。删目录因此不是关掉
// 覆盖判据的写法。节点已 exit 不重验（校验只在当前 exit 时执行）；节点重新 exit（重入后再退）时
// 按同一规则要求，无豁免。
export async function runSkillLoadMarkerGate({ node, state }) {
  if (!state.activeChange) return;
  const requiredFiles = NODE_PROTOCOL_FILES[node.id] ?? [];
  const requiredSkills = await declarationSkillNames(node, state);
  // 零协议文件且零必需技能：本节点没有声明义务（自定义协议节点没有引擎映射，也没有 guarded 绑定）
  if (requiredFiles.length === 0 && requiredSkills.length === 0) return;
  // 标记目录活动/归档双路径解析（规范顺序「记录 → 搬目录 → exit」：搬目录在 exit 前、记录之后，
  // 移动后补记录仅作兼容 / 恢复路径——此时标记只在归档路径；单查活动路径会误报「机制未激活」静默放行）
  const foundDir = await findSkillLoadsDir(runRoot, state.activeChange);
  // 目录缺席按「一项都没声明」继续走下面那条判据（逐项点名 + BLOCKED）——把目录当成空的声明面，
  // 而不是「机制未激活」的放行口。
  // 声明面 = 「找到的目录」或「缺席的空声明面」：一处归一，下面的读目录 / 报文显示 / 缺项判定都只
  // 依赖这个形状（不再各自 `=== null` 判一遍，三处分支各自演进就是三份判据）。
  const surface = foundDir ?? { dir: null, display: '.specs/' + state.activeChange + '/.skill-loads/' };
  const prefix = node.id + '-';
  const names = surface.dir === null
    ? []
    : (await fs.readdir(surface.dir).catch(() => []))
      .filter((f) => f.startsWith(prefix) && f.endsWith('.json'));
  const declaredFiles = new Set();
  const declaredSkills = new Set();
  const malformed = [];
  for (const name of names) {
    let marker;
    try {
      marker = JSON.parse(await fs.readFile(path.join(surface.dir, name), 'utf8'));
    } catch {
      malformed.push(name);
      continue;
    }
    // 非对象标记（null / 数组 / 标量）没有声明语义：与不可解析标记同样处置（不静默计入覆盖）
    if (!marker || typeof marker !== 'object' || Array.isArray(marker)) {
      malformed.push(name);
      continue;
    }
    for (const basename of markerProtocolBasenames(marker)) declaredFiles.add(basename);
    if (typeof marker.skill === 'string' && marker.skill !== '') declaredSkills.add(marker.skill);
  }
  const missingFiles = requiredFiles.filter((file) => !declaredFiles.has(file));
  const missingSkills = requiredSkills.filter((skill) => !declaredSkills.has(skill));
  if (missingFiles.length === 0 && missingSkills.length === 0) return;
  // 缺项明细（逐项点名）：缺哪个协议文件、缺哪个必需技能（后者连标记文件名一起给，可直接对目录核对）
  const details = [];
  if (missingFiles.length > 0) details.push('  - 缺协议文件: ' + missingFiles.join('、'));
  if (missingSkills.length > 0) {
    details.push('  - 缺必需技能声明: ' + missingSkills.join('、')
      + '（标记文件 ' + missingSkills.map((skill) => prefix + skill + '.json').join(' / ') + '）');
  }
  const recovery = (await missingDeclarationRecovery({ node, state, missingSkills }))
    + (malformed.length > 0 ? '；不可解析标记: ' + malformed.join(', ') : '');
  const lead = '节点 ' + node.id + ' exit 缺协议声明标记——' + surface.display
    + (surface.dir === null
      ? '（活动与归档路径）不存在，即一项声明都没有'
      : ' 下的声明未覆盖本节点全部必需项');
  console.error('BLOCKED: ' + lead + '（声明须全部覆盖）:');
  for (const line of details) console.error(line);
  console.error(recovery);
  process.exit(1);
}

// ---------- KNOWN-ISSUES 形状 / 来源门（唯一实现：搬目录前预检与归档出口复核共用） ----------
//
// KNOWN-ISSUES 是归档产物里唯一同时承担「遗留项清单」与「归档封存」两种角色的文件。宽松的形态会让它
// 退化成过程记录（历史归档里几乎没有一条具备四字段），所以判据只认两种**显式**形态，并且每条遗留项
// 的来源必须能对回 REVIEW.md 的发现、处置与用户裁决——引擎只判结构（段 / 字段 / 来源形态 / 裁决串
// 在场），判不了「该不该延期」「是不是真正的已知限制」，那部分由用户裁决 + review 把关。
//
// 判据分三层，全部无 I/O（纯函数；读文件与报文在 runKnownIssuesGate）：
//   ① 形状：非空 / 可选唯一 H1（首个非空行）/ 只允许「## 遗留清单」与其后可选的「## 使用说明」/
//      无遗留只有两种显式写法 / 条目 = 顶层列表项 + 四字段缩进子行（各恰一次、非空、条目内无其它
//      非空行）；记录段、文件头元信息、散文、多余字段一律拒绝。
//   ② 来源：REVIEW <id> · [转待办]（REVIEW 侧处置正确 + [升级] 承接 + 接受延期裁决）/
//      已知限制 · <类别>（仅两种规范形态：待用户裁决；或用户裁决：接受为已知限制 — 非空理由；
//      出处：用户原话+日期 或 确认记录）/ REVIEW <id> · [升级]（REVIEW 侧含「用户裁决：接受不修 — 理由」）。
//      REVIEW 的发现解析与延期裁决复用 reviewFindingsItems / reviewDeferredFindingProblems，不写第二份。
//      待裁决中间态只允许出现在已知限制来源行：预检放行并列出待裁决项，搬后复核（apply）要求清零。
//   ③ 覆盖：REVIEW 的每个 [转待办] 发现都必须以 REVIEW <id> · [转待办] 出现在 KI 里。
//
// 落点：判据留在既有 guard-gates（逻辑层的唯一落点）——预检与出口复核两处消费，第二份解析在
// 「模板缺席按 legacy 解析」这类细节上第一次演进就会分歧。
// 无遗留只有两种**逐字**形态（工件只认这两个串）：不带句号、不做大小写折叠——多加一个「。」或写成小写
// 英文都是另一种说法，判据不替作者猜（变体写进判据就是给下一种变体开门）。
const KI_NO_LEFTOVER_RE = /^(?:无遗留问题|No known leftover issues)$/u;
const KI_SECTION_NAMES = ['遗留清单', '使用说明'];
const KI_ENTRY_FIELDS = ['来源', '延期理由', '再现', '跟进'];
const KI_ENTRY_LINE_RE = /^(?:[-*]|\d+[.)])\s+(\S.*)$/u;
const KI_FIELD_LINE_RE = /^\s+(?:[-*+]\s+)?(来源|延期理由|再现|跟进)\s*[:：]\s*(.*)$/u;
const KI_KNOWN_LIMIT_CATEGORIES = ['范围外', '平台限制', '设计取舍', '环境未覆盖', '其他'];
// 来源行的**形态头**：REVIEW <id> · [转待办|升级] / 已知限制 · <类别>。头之后允许跟人类注解
// （如「（用户裁决：接受延期 — …）」），但头本身必须逐字成立——处置标记写错（[已修]）就没有头。
// 分隔符只认「·」（U+00B7）——工件的来源形态逐字这么写；子弹点「•」等变体是另一种说法，不进判据。
const KI_REVIEW_SOURCE_RE = /^REVIEW\s+([^\s·]+)\s*·\s*\[(转待办|升级)\](?=$|[\s（(，,；;])/u;
// 已知限制来源行只认两种规范形态（全文匹配，括号外注解/旧分隔符/同义字样一律拒绝）：
//   待裁决中间态：已知限制 · <类别>（待用户裁决）
//   已裁决：已知限制 · <类别>（用户裁决：接受为已知限制 — <非空理由>；出处：<出处>）
// 出处只接受「用户原话：「<非空原话>」（<YYYY-MM-DD>）」或「确认记录：<非空引用/路径>」。
const KI_KNOWN_LIMIT_HEAD_RE = /^已知限制\s*·\s*([^\s（(，,；;）)]+)/u;
const KI_KNOWN_LIMIT_PENDING_RE = /^已知限制\s*·\s*([^\s（(，,；;）)]+)（待用户裁决）$/u;
const KI_KNOWN_LIMIT_RESOLVED_RE = /^已知限制\s*·\s*([^\s（(，,；;）)]+)（用户裁决：接受为已知限制\s*—\s*(.*?)\s*；出处：(.*)）$/u;
const KI_KNOWN_LIMIT_QUOTE_PROVENANCE_RE = /^用户原话：「(.*)」（(\d{4}-\d{2}-\d{2})）$/u;
const KI_CANONICAL_KNOWN_LIMIT_TEXT = '「已知限制 · <类别>（待用户裁决）」或「已知限制 · <类别>（用户裁决：接受为已知限制 — <非空理由>；出处：<出处>）」（出处只接受「用户原话：「<非空原话>」（<YYYY-MM-DD>）」或「确认记录：<非空引用/路径>」）';

// 发现的前导 id（映射口径）：标题的首个 token（F1 / F-1 / m-1 / R1），归一时去掉连字符与
// 大小写——KI 写「REVIEW F-1 · [转待办]」与 REVIEW 里的 F1 是同一个发现。无前导 token → null：
// 无 id 的发现不能作为来源（报文要求补 id），不做序号回退（序号依赖发现顺序，下一次排序就换人）。
// 前导 id 必须是一个**完整 token**：id 之后不得紧跟字母 / 数字 / 下划线 / 连字符 / 短破折号。
// `F1-2 · …` 的前导 token 是 `F1-2`（不是合法 id），不得被截成 F1——否则归档可把 F1 指向它，
// 而 KI 的来源行写 REVIEW F1 · … 时对不回真身。
function reviewFindingId(title) {
  const matched = String(title).match(/^([A-Za-z]{1,8}[-–]?\d{1,4})(?![\p{L}\p{N}_–-])/u);
  return matched === null ? null : matched[1];
}
function normalizeKnownIssueId(id) {
  return String(id).toLowerCase().replace(/[-–]/gu, '');
}

// 日期出处须为真实存在的 YYYY-MM-DD 日期（排除 2026-13-01 / 2026-02-30 这类非法值）。
function isValidKnownLimitDate(text) {
  const matched = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(text));
  if (matched === null) return false;
  const year = Number(matched[1]);
  const month = Number(matched[2]);
  const day = Number(matched[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

// 已裁决形态外层括号内允许引用路径出现成对括号，但不得提前闭合或把后续括号后缀并入出处
// （如「...（确认记录：docs/x.md）（备注）」）；按括号平衡判定，保证结尾不是吞掉尾注的假匹配。
function hasBalancedKnownLimitParentheses(text) {
  let depth = 0;
  for (const ch of text) {
    if (ch === '（') depth += 1;
    else if (ch === '）') {
      depth -= 1;
      if (depth < 0) return false;
    }
  }
  return depth === 0;
}

// 已知限制来源行分类（唯一解析；source 判据与 pending 列表共用，不另写第二份）：
//   none / invalid-category / invalid（detail 为可执行指引）/ pending / resolved。
function analyzeKnownLimitSource(source) {
  const text = String(source ?? '').trim();
  if (!text.startsWith('已知限制')) return { kind: 'none' };
  const head = text.match(KI_KNOWN_LIMIT_HEAD_RE);
  if (head === null) {
    return { kind: 'invalid', category: null, detail: '不是合法形态：只接受' + KI_CANONICAL_KNOWN_LIMIT_TEXT };
  }
  const category = head[1];
  if (!KI_KNOWN_LIMIT_CATEGORIES.includes(category)) {
    return { kind: 'invalid-category', category };
  }
  if (KI_KNOWN_LIMIT_PENDING_RE.test(text)) {
    return { kind: 'pending', category };
  }
  const resolved = text.match(KI_KNOWN_LIMIT_RESOLVED_RE);
  if (resolved !== null && !hasBalancedKnownLimitParentheses(resolved[2] + '；出处：' + resolved[3])) {
    return {
      kind: 'invalid',
      category,
      detail: '不是规范形态：只接受' + KI_CANONICAL_KNOWN_LIMIT_TEXT
        + '；括号外注解不被接受（决定后的括号或文字不得并入出处）',
    };
  }
  if (resolved === null) {
    const hints = [];
    if (!/；出处：/u.test(text)) hints.push('缺出处（须写「；出处：<出处>」）');
    if (/用户(?:确认|接受)/u.test(text)) hints.push('「用户确认」/「用户接受」等同义字样不被接受，须逐字写「用户裁决」');
    if (/接受为已知限制\s*[，,：:\-–]/u.test(text)) hints.push('结果与理由之间只认破折号「—」，旧分隔符（逗号/冒号/短横等）不被接受');
    const lastClose = text.lastIndexOf('）');
    const outerAnnotation = lastClose >= 0
      && (text.slice(lastClose + 1).trim() !== '' || /）\s*（/u.test(text));
    if (outerAnnotation) hints.push('括号外注解不被接受');
    const suffix = hints.length > 0 ? '；' + hints.join('；') : '';
    return {
      kind: 'invalid',
      category,
      detail: '不是规范形态：只接受' + KI_CANONICAL_KNOWN_LIMIT_TEXT
        + '；旧分隔符（逗号/冒号/短横等）、括号外注解与「用户确认」/「用户接受」等同义字样一律拒绝' + suffix,
    };
  }
  const reason = resolved[2].trim();
  if (reason === '') {
    return { kind: 'invalid', category, detail: '用户裁决理由为空（须写「接受为已知限制 — <非空理由>」）' };
  }
  const provenanceText = resolved[3].trim();
  if (provenanceText === '') {
    return { kind: 'invalid', category, detail: '出处为空（只接受「用户原话：「<非空原话>」（<YYYY-MM-DD>）」或「确认记录：<非空引用/路径>」）' };
  }
  if (provenanceText.startsWith('确认记录：')) {
    const reference = provenanceText.slice('确认记录：'.length).trim();
    if (reference === '') {
      return { kind: 'invalid', category, detail: '确认记录为空（须写「确认记录：<非空引用/路径>」）' };
    }
    return { kind: 'resolved', category, reason, provenance: '确认记录：' + reference };
  }
  if (provenanceText.startsWith('用户原话：')) {
    const quote = provenanceText.match(KI_KNOWN_LIMIT_QUOTE_PROVENANCE_RE);
    if (quote === null) {
      return { kind: 'invalid', category, detail: '用户原话出处形态不合规（须写「用户原话：「<非空原话>」（<YYYY-MM-DD>）」）' };
    }
    const words = quote[1].trim();
    if (words === '') {
      return { kind: 'invalid', category, detail: '用户原话为空（须写「用户原话：「<非空原话>」（<YYYY-MM-DD>）」）' };
    }
    if (!isValidKnownLimitDate(quote[2])) {
      return { kind: 'invalid', category, detail: '出处日期非法「' + quote[2] + '」（须为真实存在的 YYYY-MM-DD 日期）' };
    }
    return { kind: 'resolved', category, reason, provenance: '用户原话：「' + words + '」（' + quote[2] + '）' };
  }
  return {
    kind: 'invalid',
    category,
    detail: '出处不合规「' + provenanceText + '」（只接受「用户原话：「<非空原话>」（<YYYY-MM-DD>）」或「确认记录：<非空引用/路径>」）',
  };
}

// 形状判据（纯函数）：返回 { problems, entries }。条目只认「顶层列表项 + 四字段缩进子行」——表格 /
// H3 条目 / 记录段都落不进这个形状，一条形状门同时是那几类写法的拒绝（不为它们各写一条判据）。
export function parseKnownIssues(text) {
  const { lines, headings } = scanHeadings(String(text ?? ''));
  const problems = [];
  const entries = [];
  const firstNonEmpty = lines.findIndex((line) => line.trim() !== '');
  if (firstNonEmpty < 0) {
    return { problems: ['文件为空——非空是形状门的第一条（无遗留时写「无遗留问题」/「No known leftover issues」）'], entries };
  }
  const h1s = headings.filter((heading) => heading.level === 1);
  const h2s = headings.filter((heading) => heading.level === 2);
  const deeper = headings.filter((heading) => heading.level >= 3);
  // ① 文件头：可选唯一 H1，且必须是首个非空行（元信息没有位置）
  if (h1s.length > 1) problems.push('文件头只允许一个 H1（实际 ' + h1s.length + ' 个）');
  if (h1s.length === 1 && h1s[0].index !== firstNonEmpty) {
    problems.push('H1 必须是文件的首个非空行（标题之前不得有正文或元信息）');
  }
  if (deeper.length > 0) {
    problems.push('不允许三级及以下标题「' + deeper[0].line.trim() + '」——条目只有标题行与四字段缩进子行');
  }
  // ② 二级段白名单：只有 遗留清单 / 使用说明，各至多一次，使用说明必须在遗留清单之后
  const sectionProblemsBefore = problems.length;
  const kept = [];
  for (const heading of h2s) {
    if (!KI_SECTION_NAMES.includes(heading.text)) {
      problems.push((/记录|过程|归档|历史/u.test(heading.text) ? '记录段' : '不允许的二级段')
        + '「## ' + heading.text + '」——只允许「## 遗留清单」（其后可选「## 使用说明」）');
      continue;
    }
    if (kept.includes(heading.text)) {
      problems.push('二级段「## ' + heading.text + '」重复出现（至多一次）');
      continue;
    }
    kept.push(heading.text);
  }
  if (kept.includes('使用说明') && !kept.includes('遗留清单')) {
    problems.push('「## 使用说明」不得单独存在——它只能跟在「## 遗留清单」之后（两种合法形态二选一）');
  }
  if (kept.includes('使用说明') && kept.includes('遗留清单')) {
    const useIndex = h2s.find((heading) => heading.text === '使用说明').index;
    const listIndex = h2s.find((heading) => heading.text === '遗留清单').index;
    if (useIndex < listIndex) problems.push('「## 使用说明」必须写在「## 遗留清单」之后');
  }
  // ③ 文件头正文：只能是空，或唯一一行显式「无遗留问题」/「No known leftover issues」
  const firstSectionIndex = h2s.length > 0 ? h2s[0].index : lines.length;
  const headerStart = h1s.length === 1 ? Math.min(h1s[0].index + 1, firstSectionIndex) : 0;
  const headerBody = lines
    .slice(headerStart, firstSectionIndex)
    .map((line) => line.trim())
    .filter((line) => line !== '');
  const declaresNoLeftover = headerBody.length === 1 && KI_NO_LEFTOVER_RE.test(headerBody[0]);
  if (headerBody.length > 0 && !declaresNoLeftover) {
    const offenders = headerBody.filter((line) => !KI_NO_LEFTOVER_RE.test(line)).slice(0, 3);
    problems.push('文件头只允许 H1 与显式「无遗留问题」/「No known leftover issues」，发现多余正文或元信息'
      + (offenders.length > 0 ? '：' + offenders.map((line) => '「' + line + '」').join('、') : '')
      + '——Change ID / 归档日期 / 裁决行等元信息不写入 KNOWN-ISSUES');
  }
  if (declaresNoLeftover && h2s.length > 0) {
    problems.push('「无遗留问题」与二级段并存——合法形态二选一（无遗留 → 只写该短语；有遗留 → 只写「## 遗留清单」与可选「## 使用说明」）');
  }
  // ③' 合法形态收口（fail-open 的唯一判据）：既没有「## 遗留清单」段，也没有文件头无遗留短语——此时
  // 文件的全部内容只是一个 H1（或什么都没有），此前没有任何判据命中，预检会放行一份空清单。「没写」
  // 不等于「没有遗留」：无遗留要显式说，有遗留要列全。段级缺陷（记录段 / 重复段 / 使用说明顺序）已
  // 各自报过，这里不叠同义报文。
  if (!kept.includes('遗留清单') && !declaresNoLeftover && problems.length === sectionProblemsBefore) {
    problems.push('缺合法形态：既没有「## 遗留清单」段，也没有显式「无遗留问题」/「No known leftover issues」短语'
      + '——无遗留 → 只写该短语；有遗留 → 只写「## 遗留清单」（其后可选「## 使用说明」）');
  }
  // ④ 遗留清单段体
  const leftoverHeading = h2s.find((heading) => heading.text === '遗留清单' && kept.includes('遗留清单')) ?? null;
  if (leftoverHeading !== null) {
    const nextHeading = headings.find((heading) => heading.index > leftoverHeading.index);
    const bodyEnd = nextHeading === undefined ? lines.length : nextHeading.index;
    const body = lines.slice(leftoverHeading.index + 1, bodyEnd);
    const bodyTexts = body.map((line) => line.trim()).filter((line) => line !== '');
    // 「## 遗留清单」段存在时没有免条目校验的写法：无遗留短语只属于文件头（没有该段的形态）。
    // 段内出现该短语由下方逐行判据点名，不在这里提前跳过整段——否则「清单段 + 一句无遗留」比
    // 「清单段为空」更宽松（后者还报段为空）。
    {
      const blocks = [];
      let current = null;
      let reportedNoLeftoverInSection = false;
      for (const line of body) {
        if (line.trim() === '') { current = null; continue; }
        const entryMatch = line.match(KI_ENTRY_LINE_RE);
        if (entryMatch !== null) {
          current = { title: entryMatch[1].trim(), fieldLines: [], stray: [] };
          blocks.push(current);
          continue;
        }
        const fieldMatch = line.match(KI_FIELD_LINE_RE);
        if (fieldMatch !== null && current !== null) {
          current.fieldLines.push(fieldMatch);
          continue;
        }
        if (current === null) {
          if (KI_NO_LEFTOVER_RE.test(line.trim())) {
            if (!reportedNoLeftoverInSection) {
              problems.push('「## 遗留清单」段存在时必须逐条列四字段条目——「无遗留问题」/「No known leftover issues」只写在文件头（没有该段时）');
              reportedNoLeftoverInSection = true;
            }
            continue;
          }
          problems.push('「## 遗留清单」段内出现不属于任何条目的内容「' + line.trim()
            + '」——条目 = 顶层列表项（列 0 的 - / * / 1.），字段 = 其缩进子行');
        } else {
          current.stray.push(line);
        }
      }
      for (const block of blocks) {
        const fields = {};
        for (const matched of block.fieldLines) {
          if (fields[matched[1]] !== undefined) {
            problems.push('条目「' + block.title + '」的字段「' + matched[1] + '」重复（每条各字段恰一次）');
            continue;
          }
          fields[matched[1]] = matched[2].trim();
        }
        for (const name of KI_ENTRY_FIELDS) {
          if (fields[name] === undefined) {
            problems.push('条目「' + block.title + '」缺字段「' + name + '」（四字段：来源 / 延期理由 / 再现 / 跟进，各一行缩进子行）');
          } else if (fields[name] === '') {
            problems.push('条目「' + block.title + '」的字段「' + name + '」为空');
          }
        }
        if (block.stray.length > 0) {
          problems.push('条目「' + block.title + '」含四字段以外的非空行「' + block.stray[0].trim()
            + '」——条目内除标题与四字段外不得有其它非空行');
        }
        entries.push({ title: block.title, fields });
      }
      if (blocks.length === 0 && bodyTexts.length === 0) {
        problems.push('「## 遗留清单」段为空——无遗留时写「无遗留问题」，有遗留时每条 = 顶层列表项 + 四字段缩进子行');
      }
    }
  }
  return { problems, entries };
}

// 「接受不修」的裁决记录：复用 review 出口的**结构化裁决读取**——结果匹配、理由非空、指认复用
// reviewAdjudicationPointsTo（块内 / 独立段落两处位置由该读取器统一处理）。归档与 review 出口因此
// 对同一记录给出同一结论；此前这里只查前缀，「用户裁决：接受不修 —」（无理由）在 review 出口被拒、
// 在归档却被接受。
function reviewNoFixAdjudicated(text, finding) {
  const ruling = reviewEscalationRuling(text, finding);
  return ruling.hasRecord && ruling.result === '接受不修' && ruling.reason !== '';
}

// 来源判据（纯函数）：REVIEW 侧的发现解析与延期裁决复用既有实现，本函数只加「对回哪个发现、处置
// 是否一致、覆盖是否完整」这三条新判据。
export function knownIssuesSourceProblems(entries, reviewText, reviewScope) {
  const text = String(reviewText ?? '');
  const findings = reviewRealFindings(reviewFindingsItems(text, reviewScope));
  const deferredProblemTitles = new Set(
    reviewDeferredFindingProblems(text, reviewScope).map((problem) => problem.title));
  const byId = new Map();
  const duplicated = new Set();
  for (const finding of findings) {
    const id = reviewFindingId(finding.title);
    if (id === null) continue;
    const key = normalizeKnownIssueId(id);
    if (byId.has(key)) duplicated.add(key);
    else byId.set(key, finding);
  }
  const problems = [];
  // 首行处置矛盾在归档侧同样点名（与 review 出口同一判据函数）：否则「[已修] [升级]」会被按
  // 升级/延期放行，[已修] 拒绝面永远不执行。逐条点名，不按其中一种处置猜测。
  for (const finding of findings) {
    if (reviewDispositionConflict(finding)) {
      problems.push('REVIEW 发现「' + finding.title + '」的首行处置互相矛盾（[已修] 不得与 [升级] / [转待办] 同行）——先修正 REVIEW.md 的处置标记');
    }
  }
  const covered = new Set();
  for (const entry of entries) {
    const source = typeof entry.fields['来源'] === 'string' ? entry.fields['来源'].trim() : '';
    if (source === '') continue; // 缺字段 / 空值由形状门报（同一形态不给两种说法）
    const reviewMatch = source.match(KI_REVIEW_SOURCE_RE);
    if (reviewMatch !== null) {
      const rawId = reviewMatch[1];
      const declared = reviewMatch[2];
      const label = 'REVIEW ' + rawId + ' · [' + declared + ']';
      const key = normalizeKnownIssueId(rawId);
      if (duplicated.has(key)) {
        problems.push('条目「' + entry.title + '」的来源 ' + label + '：REVIEW.md 里前导 id 为「' + rawId + '」的发现不止一条，无法唯一对应');
        continue;
      }
      const finding = byId.get(key);
      if (finding === undefined) {
        problems.push('条目「' + entry.title + '」的来源 ' + label + '：REVIEW.md 找不到前导 id 为「' + rawId + '」的发现（引用不存在 / 无 id 的来源不可追溯）');
        continue;
      }
      const disposition = reviewOwnDisposition(finding);
      if (disposition === null) {
        problems.push('条目「' + entry.title + '」的来源 ' + label + '：REVIEW 发现「' + finding.title + '」没有处置标记（[已修] / [升级] / [转待办]）');
        continue;
      }
      if (disposition === '已修') {
        problems.push('条目「' + entry.title + '」的来源 ' + label + '：REVIEW 发现「' + finding.title + '」已处置为 [已修]——已修条目不得作为遗留项来源');
        continue;
      }
      if (disposition !== declared) {
        problems.push('条目「' + entry.title + '」的来源 ' + label + ' 与 REVIEW 的处置不一致：REVIEW.md 里该发现是 [' + disposition + ']');
        continue;
      }
      if (declared === '转待办') {
        if (deferredProblemTitles.has(finding.title)) {
          problems.push('条目「' + entry.title + '」的来源 ' + label + '：REVIEW 的 [转待办] 缺 [升级] 承接或「用户裁决：接受延期」记录');
          continue;
        }
        covered.add(key);
      } else if (!reviewNoFixAdjudicated(text, finding)) {
        problems.push('条目「' + entry.title + '」的来源 ' + label + '：REVIEW.md 缺「用户裁决：接受不修 — <非空理由>」记录（结果须与条目对得上、理由不得为空；接受不修的 [升级] 才能作为遗留项）');
        continue;
      }
      continue;
    }
    if (source.startsWith('已知限制')) {
      const analysis = analyzeKnownLimitSource(source);
      if (analysis.kind === 'invalid-category') {
        problems.push('条目「' + entry.title + '」的来源「' + source + '」的已知限制类别不合规：「' + analysis.category
          + '」（类别 ∈ 范围外 / 平台限制 / 设计取舍 / 环境未覆盖 / 其他）');
        continue;
      }
      if (analysis.kind === 'invalid') {
        problems.push('条目「' + entry.title + '」的来源「' + source + '」' + analysis.detail);
        continue;
      }
      // pending / resolved：规范来源形态；待裁决项由 knownLimitPendingEntries 交给门禁分层处理。
      continue;
    }
    problems.push('条目「' + entry.title + '」的来源「' + source
      + '」不是合法形态：REVIEW <id> · [转待办] / 已知限制 · <类别>（待用户裁决 | 用户裁决：接受为已知限制 — <非空理由>；出处：<出处>）/ REVIEW <id> · [升级]');
  }
  // 覆盖：REVIEW 的每个 [转待办] 必须出现在 KI——否则「REVIEW 已决议延期」的发现会随归档消失
  for (const finding of findings) {
    if (!/\[转待办\]/u.test(finding.lines[0])) continue;
    const id = reviewFindingId(finding.title);
    if (id === null) {
      problems.push('REVIEW 发现「' + finding.title + '」处置为 [转待办] 但没有前导 id——无法作为 KNOWN-ISSUES 来源，请为发现补前导标识（如 F1）');
      continue;
    }
    if (!covered.has(normalizeKnownIssueId(id))) {
      problems.push('REVIEW 的 [转待办] 发现「' + finding.title + '」没有以「REVIEW ' + id + ' · [转待办]」出现在 KNOWN-ISSUES.md 的遗留清单里');
    }
  }
  return problems;
}

// 待裁决项收集（与来源判据共用 analyzeKnownLimitSource，不写第二份解析）：只收已知限制来源行的
// 规范中间态，供预检列出与搬后复核（apply）阻断使用。
function knownLimitPendingEntries(entries) {
  const pending = [];
  for (const entry of entries) {
    const source = typeof entry.fields['来源'] === 'string' ? entry.fields['来源'].trim() : '';
    if (source === '') continue;
    const analysis = analyzeKnownLimitSource(source);
    if (analysis.kind === 'pending') {
      pending.push({ title: entry.title, category: analysis.category, source });
    }
  }
  return pending;
}

// 合并判据（纯函数）：形状与来源分开返回——报文按类各自点名，恢复指引也因此能给出两条不同的
// 下一步（改形状 / 对回 REVIEW），而不是一句含混的「不合规」。
export function knownIssuesProblems({ text, reviewText, reviewScope }) {
  const parsed = parseKnownIssues(text);
  return {
    shapeProblems: parsed.problems,
    sourceProblems: knownIssuesSourceProblems(parsed.entries, reviewText, reviewScope),
    pendingEntries: knownLimitPendingEntries(parsed.entries),
    entries: parsed.entries,
  };
}

// 读文件的门（唯一一处 I/O）：目录由调用方给定——搬目录前判**活动目录**，归档出口复核判归档目录
// （出口侧复用同一判据，不另写形状 / 来源判定）。REVIEW.md 缺席 fail-closed：来源判不了时放行，
// 等于把「未校验」写成「通过」。
// 恢复终点（recoveryEndpoint）同样由调用方给：预检失败时下一步仍是预检（--preflight）；搬目录后的
// 出口复核失败时活动目录已不在，--preflight 会被预检拦住，只能改归档 KI 后重跑出口（--apply）。三类
// BLOCKED 报文（缺 KI / 缺 REVIEW / 形状+来源）共用这一个终点参数——判据与点名内容不随终点变化。
// 阶段（stage）由调用方声明：preflight 只对仅含合法待裁决项的清单放行并列出待裁决项；apply（搬后复核）
// 对仍待裁决的条目一律阻断。缺出处 / 非法来源形态在两个阶段都由来源判据直接阻断。
export async function runKnownIssuesGate({
  changeDir,
  displayDir,
  nodeId,
  recoveryEndpoint = 'preflight',
  stage = recoveryEndpoint === 'exit' ? 'apply' : 'preflight',
}) {
  const recoveryFlag = recoveryEndpoint === 'exit' ? '--apply' : '--preflight';
  const knownIssuesLabel = displayDir + '/KNOWN-ISSUES.md';
  const reviewLabel = displayDir + '/REVIEW.md';
  let knownIssuesText;
  try {
    knownIssuesText = await fs.readFile(path.join(changeDir, 'KNOWN-ISSUES.md'), 'utf8');
  } catch {
    console.error('BLOCKED: KNOWN-ISSUES.md 不在场（' + knownIssuesLabel + '）——归档搬目录前必须先编好遗留清单；缺 KI 即 BLOCK');
    console.error('恢复: 在 ' + displayDir + '/ 创建 KNOWN-ISSUES.md（可选 H1 + 「## 遗留清单」+ 其后可选「## 使用说明」；'
      + '每条 = 顶层列表项 + 来源 / 延期理由 / 再现 / 跟进 四字段缩进子行；无遗留时只写「无遗留问题」），'
      + '再重试 exit ' + nodeId + ' ' + recoveryFlag);
    process.exit(1);
  }
  let reviewText;
  try {
    reviewText = await fs.readFile(path.join(changeDir, 'REVIEW.md'), 'utf8');
  } catch {
    console.error('BLOCKED: REVIEW.md 不在场（' + reviewLabel
      + '）——KNOWN-ISSUES 的每条来源都要对回 REVIEW.md 的发现、处置与用户裁决，缺 REVIEW 即无法校验（fail-closed）');
    console.error('恢复: 补齐 ' + reviewLabel + '（重跑 review 出口）后重试 exit ' + nodeId + ' ' + recoveryFlag);
    process.exit(1);
  }
  const scope = await reviewFindingScope();
  // 作用域不可读 ≠ 作用域可读但没有发现：模板缺席（或登记表缺「详细发现」结构子段）时，写在模板
  // 位置的发现一条都解析不到，KI 写「无遗留问题」就能让覆盖门空转——不可读时 BLOCK 并给模板恢复指引。
  // 旧形态「## 发现」不依赖模板（作用域可读），不受本门影响。
  const unreadableFindings = reviewUnreadableTemplateFindings(reviewText);
  if (scope.primary === null && unreadableFindings > 0) {
    const templateLabel = typeof scope.templateFile === 'string' && scope.templateFile !== ''
      ? scope.templateFile
      : 'flow-kit/templates/REVIEW.md';
    console.error('BLOCKED: REVIEW.md 的发现区作用域无法建立（模板位置「### 2.2 …详细发现」下有 '
      + unreadableFindings + ' 行发现形态内容，解析器读不到它们）——KNOWN-ISSUES 的覆盖校验不能因此当作通过: ' + reviewLabel);
    console.error('恢复: 恢复上游 REVIEW 模板 ' + templateLabel
      + '（安装器按锁定快照检出 flow-kit；模板缺失或登记表缺「详细发现」结构子段都会让作用域不可读），'
      + '改好后重试 exit ' + nodeId + ' ' + recoveryFlag + '；发现写在旧形态「## 发现」段时无需模板即可读，不受本门影响');
    process.exit(1);
  }
  const { shapeProblems, sourceProblems, pendingEntries } = knownIssuesProblems({
    text: knownIssuesText,
    reviewText,
    reviewScope: scope,
  });
  const pendingBlocked = stage === 'apply' && pendingEntries.length > 0;
  if (shapeProblems.length === 0 && sourceProblems.length === 0 && !pendingBlocked) {
    if (pendingEntries.length > 0) {
      console.log('PENDING: KNOWN-ISSUES.md 含 ' + pendingEntries.length + ' 项「待用户裁决」已知限制'
        + '（预检放行；搬目录前须逐条展示并由用户裁决、改写来源行后重跑 preflight，搬后 --apply 会阻断未裁决项）:');
      for (const entry of pendingEntries) {
        console.log('  - 条目「' + entry.title + '」：来源「' + entry.source + '」');
      }
    }
    return;
  }
  if (shapeProblems.length > 0) {
    console.error('BLOCKED: KNOWN-ISSUES.md 形状不合规（' + shapeProblems.length + ' 项）——' + knownIssuesLabel);
    for (const problem of shapeProblems) console.error('  - ' + problem);
  }
  if (sourceProblems.length > 0) {
    console.error('BLOCKED: KNOWN-ISSUES.md 来源不合规（' + sourceProblems.length + ' 项）——' + knownIssuesLabel + ' + ' + reviewLabel);
    for (const problem of sourceProblems) console.error('  - ' + problem);
  }
  if (pendingBlocked) {
    console.error('BLOCKED: KNOWN-ISSUES.md 仍有 ' + pendingEntries.length
      + ' 项「待用户裁决」已知限制——搬后复核（apply）要求待裁决清零: ' + knownIssuesLabel);
    for (const entry of pendingEntries) {
      console.error('  - 条目「' + entry.title + '」：来源「' + entry.source + '」');
    }
  }
  const recovery = [];
  if (shapeProblems.length > 0) {
    recovery.push('按 reference/KNOWN-ISSUES-template.md 重写形状（可选 H1；只允许「## 遗留清单」+ 其后可选「## 使用说明」；'
      + '每条 = 顶层列表项 + 来源 / 延期理由 / 再现 / 跟进 四字段缩进子行；无遗留只写「无遗留问题」/「No known leftover issues」；'
      + 'Change ID / 归档日期 / 裁决行等元信息与记录段不进 KI）');
  }
  if (sourceProblems.length > 0) {
    recovery.push('逐条对回 REVIEW.md 的前导 id 与处置：来源 ∈ REVIEW <id> · [转待办]（REVIEW 侧须有 [升级] 承接 + '
      + '「用户裁决：接受延期」）/ 已知限制 · <类别>（只认「（待用户裁决）」或「（用户裁决：接受为已知限制 — <非空理由>；出处：<出处>）」'
      + '两种规范形态，出处 ∈ 用户原话：「<非空原话>」（<YYYY-MM-DD>）| 确认记录：<非空引用/路径>；'
      + '旧分隔符/括号外注解/同义字样一律拒绝；'
      + '类别 ∈ 范围外 / 平台限制 / 设计取舍 / 环境未覆盖 / 其他）/ REVIEW <id> · [升级]（REVIEW 侧须有 '
      + '「用户裁决：接受不修 — <理由>」）；REVIEW 的每个 [转待办] 都必须出现在遗留清单里');
  }
  if (pendingBlocked) {
    recovery.push('补裁决：逐条向用户展示待裁决项并取得裁决后，把来源行改为规范形态'
      + '「已知限制 · <类别>（用户裁决：接受为已知限制 — <非空理由>；出处：<出处>）」（出处只接受'
      + '「用户原话：「<非空原话>」（<YYYY-MM-DD>）」或「确认记录：<非空引用/路径>」）；仍无用户裁决时'
      + '只能改本 change 自己的归档 KI（搬后恢复路径），改好后重跑 exit ' + nodeId + ' --apply');
  }
  console.error('恢复: ' + recovery.join('；') + '；改好后重试 exit ' + nodeId + ' ' + recoveryFlag);
  process.exit(1);
}

// 预检侧入口（只有 archive 节点有这份工件）：判**活动目录**的 KI——搬目录前它是输入；归档目录里的
// 同名文件是搬目录的产出，不回落（出口复核才读归档目录）。恢复终点保持默认 preflight（搬目录前的
// 下一步仍是预检）；出口复核在 workflow-guard 里显式传 exit。
export async function runKnownIssuesPreflightGate({ node, state }) {
  if (node.id !== 'archive') return;
  if (!state.activeChange) return; // 无活跃 change 由 runStructuralPreflight 的前置判据报（不在这里给第二种说法）
  // 预检只判**活动目录**：change 已经归档（活动目录整份搬走）时必须先说清这一点——否则缺件恢复句会让
  // 执行者在 .specs/<id>/ 重建活动目录，位置解析活动优先，出口复核随之转成「不适用」，归档清单反而
  // 没人复核。已归档时只给归档清单的修改路径；其它状态（active / missing）保持既有判据与恢复句。
  const location = await resolveChangeDir({
    root: runRoot,
    changeName: state.activeChange,
    createdAt: state.createdAt,
  });
  if (location.status === 'archived') {
    console.error('BLOCKED: 本 change 已归档——预检只判活动目录: ' + location.display);
    console.error('恢复: 归档清单已定稿（冻结件），出口会用同一道门复核它；要改就改 '
      + location.display + '/KNOWN-ISSUES.md 后重跑 exit archive --apply（不要重建 .specs/'
      + state.activeChange + '/ 活动目录——重建会改变位置解析并跳过归档清单复核）');
    process.exit(1);
  }
  await runKnownIssuesGate({
    changeDir: path.join(runRoot, '.specs', state.activeChange),
    displayDir: '.specs/' + state.activeChange,
    nodeId: node.id,
    stage: 'preflight',
  });
}

// ---------- 结构化预检（exit <node> --preflight）----------
//
// **结构性门禁子集**的唯一表达处：入口（workflow-guard）只调用 runStructuralPreflight，不另写「哪些
// 门跑 / 哪些不跑」；每条判据复用既有门禁函数与既有路径判据，不在此复制实现。
// 进 = 结构面（写得对不对）：声明工件的存在性（协议 outputSchemas 的 file 类产物——缺件本身就是
// 结论，**不是**进展判定）、SUMMARY 关键段（段在场 / 6 维实质 / 自检方法 / LESSONS 扫描回应）、
// 模板保真骨架、TASK 7 字段（仅 plan 节点生效；execute 家族该门是 no-op）、KNOWN-ISSUES 形状 / 来源 /
// 覆盖（仅 archive 节点——搬目录前的主判点，判据在 runKnownIssuesGate）。
// 存在性的时点分界（归档产出）：判据只问「此刻该在场却不在场」的工件。归档动作自己的产出位置
// （.specs/archive/）在归档前连上级目录都不存在，落在其中的声明产物属「归档执行后才会生成」——
// 报成缺件并让人照着路径去创建，给的是归档前不可能执行的指令。它们走延后报告面，不阻断预检。
// 不进 = 进展面（做到哪了）：证据在场 / 转移前置 / 任务集签名 / Fix 批次越界 / 串行 pending /
// 可委托并行 / 在飞委托 / verify 命令真实执行 / skill-load 声明 / UA 门控——它们在预检时点必然先
// 命中，正是本模式要绕开的噪声；其余节点自有工件（REVIEW / TEST / UAT / TASK 段形）的骨架归各自
// 出口的模板保真门禁，跨节点代为判定会把「子集」变成「超集」。
// 同轮报告（顺序即反馈优先级）：缺件与结构问题在**同一轮**里报出——先逐项列缺失工件（路径 + 模板
// 指针），再列结构问题，互不因对方而跳过。
// 只读：不写 state，也不写模板提示账本（.template-hints.json）⇒ 骨架报告停在两阶段报文的**首段
// 形态**（模板路径 + 类别计数）：**H2 缺段**只报数量（段名等节点收尾的完整 exit），结构子段与父段
// 写法建议照常点名——它们本身就带定位信息，预检与收尾两种模式一致；判据本身来自 evaluateArtifact
// （骨架 + 模板派生的同一实现），不在此另写段形判定。
// 边界：预检通过 = **结构面**通过，不代表进展门禁会通过——推进仍由完整 exit / --apply 决定。

// 归档产出路径（「归档执行后才会生成」）：`.specs/archive/` 是归档动作自己的产出位置——归档 =
// 把 change 目录移入 `archive/<日期>-<change-id>/`。判据按**路径位置**而非节点身份：任何节点
// 声明归档根下的产物，它的缺席都只能由归档动作解释，而不能是「该节点还没做完」。
const ARCHIVE_ROOT_DIR = 'archive';
function isArchiveProducedPath(pathBase, declaredPath) {
  if (pathBase !== 'specs-root') return false;
  return String(declaredPath).split('/')[0] === ARCHIVE_ROOT_DIR;
}

// 声明工件的路径显示口径（与 explain 的产物行同源语义）：specs-root 加 `.specs/` 前缀，
// project / 缺省原样——缺件报文里的路径因此可直接对着项目根去创建，而不是抽象的 schema 名。
// 通配段（`*`）在报文里换成占位说明：`*` 是**判据语法**（pathPatternExists 逐段按通配匹配），
// 照原样印进「按上述路径创建」的指令里，读起来就是让人去建一个字面 `*` 目录——一条不可执行的
// 指令。占位说明取哪个词由位置决定：归档目录名是「日期前缀 + change-id」（reference 的归档命名
// 约定），这一段的通配就是那个日期，写 `<日期>`；其余通配不臆造语义，只声明这一段由运行期决定。
function declaredArtifactDisplayPath(pathBase, declaredPath) {
  const pathText = String(declaredPath);
  const segments = pathText.split('/');
  const archiveChangeDirWildcard = pathBase === 'specs-root'
    && segments[0] === ARCHIVE_ROOT_DIR
    && (segments[1] ?? '').includes('*');
  return ((pathBase === 'specs-root' ? '.specs/' : '') + pathText)
    .replaceAll('*', archiveChangeDirWildcard ? '<日期>' : '<通配>');
}

// 声明工件 → 模板指针：仅当该工件的模板键落在**本节点声明**的模板集合内才给模板路径（自定义节点
// 未声明模板时不编造路径）。模板键派生与模板保真门禁**同一实现**（protocol-utils 的
// templateKeyFromArtifactName）——本函数只保留「在声明集合里找回该键的名字 + 拼指针」，不再自持
// 一份派生副本（两处副本漂移正是本 change 要收掉的东西）。键为 null（工件名里没有可派生的名字）
// 时不给指针：降级为不打印模板路径，绝不拼一个空名字。
function declaredArtifactTemplatePointer(declaration, declaredPath) {
  const key = templateKeyFromArtifactName(declaredPath);
  if (key === null) return null;
  const name = [...declaration.required, ...declaration.optional]
    .find((item) => templateKeyOf(item) === key);
  return name ? templatePointerPath(name) : null;
}

// 本节点声明的 file 类产物是否在场：判据由 guard-routing 的 declaredRequiredArtifacts **一处产出**
// （枚举 outputSchemas → artifacts + <change-id> 替换 + 在场判定），本函数不再自行遍历协议——
// 只做预检侧的一处**显式过滤**、一处**显式分桶**与归档延后报告：
//   ① kind：只判 file 类产物（未声明 kind 按文件处置——路径判据本就是文件存在性）。其它 kind 的
//      「在场」语义不是文件存在性，不在本判据里冒充（不静默扩面）。出口侧刻意不设这条过滤。
//   ② 未声明 paths（声明不完整）：**仍然阻断**，但走独立的报告桶——报文给的是「修协议」这一条可
//      执行的下一步，不是「按上述路径创建」那种做不到的指令（没有路径可建）。措辞与出口侧同一句
//      （unspecifiedPathsNotice），两侧因此不会再对同一份协议给出两种说法。
//   ③ 归档产出（见 isArchiveProducedPath）：延后报告，归档执行前不可能在场。
// 只读——不写 state、不写提示账本。返回三组（显示路径逐项给出 + 可推导时的模板指针）：
// missing = 此刻该在场却不在场（缺件，阻断）；deferred = 归档产出（归档执行后才会生成，只报告）；
// incomplete = 声明不完整（required 但未声明 paths，阻断，报文指向协议）。
async function missingDeclaredFileArtifacts({ protocol, node, state }) {
  if (!state.activeChange) return { missing: [], deferred: [], incomplete: [] };
  const declaration = nodeTemplateDeclaration(node);
  const missing = [];
  const deferred = [];
  const incomplete = [];
  for (const declared of await declaredRequiredArtifacts(protocol, node, state.activeChange)) {
    if (declared.kind !== undefined && declared.kind !== 'file') continue; // 差异①
    if (declared.unspecifiedPaths) { // 差异②
      incomplete.push(unspecifiedPathsNotice(declared.schemaId, declared.artifact.id));
      continue;
    }
    if (declared.present) continue;
    const displayPaths = declared.resolvedPaths
      .map((declaredPath) => declaredArtifactDisplayPath(declared.artifact.pathBase, declaredPath));
    const template = declared.resolvedPaths
      .map((declaredPath) => declaredArtifactTemplatePointer(declaration, declaredPath))
      .find(Boolean) ?? null;
    const item = { label: displayPaths[0].split('/').pop(), displayPaths, template };
    // 归档产出延后报告（见 isArchiveProducedPath，差异③）：判据要求**全部**备选路径都落在归档根下
    // ——只要有一条此刻该在场的路径，它仍是真正的前置件，不因同组有归档路径而被放过。
    if (declared.resolvedPaths.every(
      (declaredPath) => isArchiveProducedPath(declared.artifact.pathBase, declaredPath),
    )) {
      deferred.push(item);
      continue;
    }
    missing.push(item);
  }
  return { missing, deferred, incomplete };
}

// 声明不完整的报告面：**仍然阻断**（协议本身不完整，放行就等于把 fail-closed 换成静默通过），但
// 报文指向协议要修——与出口侧同一句（措辞的唯一出处是 guard-routing 的 unspecifiedPathsNotice，
// 两侧不各写一份）。恢复指引因此也不给「按上述路径创建」：没有路径可建。
function reportIncompleteDeclarations(node, incomplete) {
  if (incomplete.length === 0) return;
  for (const notice of incomplete) console.error('BLOCKED: ' + notice);
  console.error('恢复: 上面列的是协议声明本身不完整（不是让你去创建某个文件）——给该项补一条 paths，'
    + '或把 required 改成 false，再重试 exit ' + node.id + ' --preflight');
}

// 存在性判据的报错编排（BLOCKED，不分新老 change——与出口的产物门禁同判级：工件是否存在是结构事实，
// 不是「旧 change 的进展宽容」能改写的东西）。返回是否命中，收口退出由 runStructuralPreflight 负责
// （先让同轮的结构门禁也能报完，缺件不被别的报错抢先吞掉顺序）。
async function runDeclaredArtifactExistenceCheck({ protocol, node, state }) {
  // 归档目录名不合规（AC-6）先于在场判定失败：非日期名的归档目录既不是「在场」（产物门与声明门
  // 给不出两种答案），也不许报成「缺件」（那会让人去建一件其实存在的产物）。报文与出口产物门同一句
  // （判据与措辞都在 guard-routing 的 archiveDirNameNotice），预检因此不会给出另一个说法。
  const archiveNameProblems = archiveDirNameNotice(state.activeChange, node.id);
  if (archiveNameProblems.length > 0) {
    for (const line of archiveNameProblems) console.error(line);
    process.exit(1);
  }
  const { missing, deferred, incomplete } = await missingDeclaredFileArtifacts({ protocol, node, state });
  // 归档产出：只报「归档执行后才会生成」这一事实与它的落点，不报缺件、不给「去创建」的指令——
  // 归档前那条指令不可执行（连 .specs/archive/ 都还不存在），预检也不该把归档的输出当它的前提。
  for (const item of deferred) {
    console.error('归档执行后才会生成（预检不要求在场）: ' + item.label + ' → ' + item.displayPaths.join(' | '));
  }
  if (missing.length === 0) {
    reportIncompleteDeclarations(node, incomplete);
    return incomplete.length > 0;
  }
  const items = missing.map((item) => item.label + ' → ' + item.displayPaths.join(' | ')
    + (item.template ? '（模板: ' + item.template + '）' : ''));
  console.error('BLOCKED: 节点 ' + node.id + ' 的声明工件缺失 ' + missing.length + ' 项'
    + '（本节点声明的 file 类产物不在场）: ' + items.join('、'));
  console.error('恢复: 先按上述路径创建缺失工件（段形照模板），再重试 exit ' + node.id + ' --preflight'
    + '——预检只读；缺件是结构性事实，工件不在场就没有可判的结构，也不会给出通过结论');
  reportIncompleteDeclarations(node, incomplete);
  return true;
}

// 预检的骨架目标（只装**在场者**）：① SUMMARY（execute 家族，与 runSummaryTemplateFidelityGate
// 同一作用面：目录下全部 *-SUMMARY.md）；② 入口三件（CHANGE / REQUIREMENT / DESIGN）——变更的结构
// 输入，任何节点的预检都查在场者。这里的「在场才查」只决定**段形**目标：工件缺失不在这里报，
// 由上面的声明工件存在性判据统一报（缺件是结构事实，不是本子集的静默跳过项）；跨节点声明的入口
// 三件不属于本节点的声明产物，其缺失由各自节点出口的产物门禁负责。DESIGN-lite 未登记骨架，其
// 标题形态仍由 design 出口的既有判据负责。
async function preflightSkeletonTargets({ node, state }) {
  const changeDir = path.join(runRoot, '.specs', state.activeChange ?? '');
  const targets = [];
  if (EXECUTE_FAMILY_NODE_IDS.has(node.id)) {
    const summaries = (await fs.readdir(changeDir).catch(() => [])).filter((file) => file.endsWith('-SUMMARY.md'));
    for (const file of summaries) targets.push({ key: 'SUMMARY', file });
  }
  for (const [key, file] of [['CHANGE', 'CHANGE.md'], ['REQUIREMENT', 'REQUIREMENT.md'], ['DESIGN', 'DESIGN.md']]) {
    if (await fileExists(path.join(changeDir, file))) targets.push({ key, file });
  }
  return targets;
}

// 骨架子集：判据 = evaluateArtifact（与模板保真门禁同一实现）；报告 = 首段形态（只读投影）。
// 命中即 BLOCKED（含恢复指引）。
async function runPreflightSkeletonChecks({ node, state }) {
  if (!state.activeChange) return;
  const changeDir = path.join(runRoot, '.specs', state.activeChange);
  const failures = [];
  const templatePaths = new Set();
  for (const target of await preflightSkeletonTargets({ node, state })) {
    let text;
    try {
      text = await fs.readFile(path.join(changeDir, target.file), 'utf8');
    } catch {
      continue; // 读失败与产物在场同属产物面，不在结构子集里重复报（未验证的可见性由产物门禁负责）
    }
    // SUMMARY 的首部四字段与模板保真门禁同口径（键集来自骨架、值非空才算填）；入口三件只查骨架
    // 本身——「Change ID 必填」是入口文档门的硬要求，不是骨架派生判据，这里不扩张。
    const skeleton = await buildSkeleton(target.key);
    const evaluated = await evaluateArtifact(target.key, text, {
      requiredHeaderFields: target.key === 'SUMMARY' ? skeleton.headerFields : [],
    });
    if (!evaluated.derived) {
      // 模板缺席不静默通过：显式声明未校验（与模板权威门禁同一口径），不臆造段名兜底。
      console.error('未校验（模板缺失）: ' + target.file + ' —— 模板或结构登记表不可读，段形校验跳过'
        + '（修复: 按安装指引获取 flow-kit 模板后重试）');
      continue;
    }
    // 首段形态 = 同一格式器在 escalate=false 下的输出：**H2 缺段**只报类别计数（预检不读提示账本，
    // 段名留到再犯），结构子段与父段写法建议照常点名；其余类别本身即定位信息。账本由报告函数写，
    // 格式器是纯函数——复用不会写盘，结构子段缺口的「该怎么写」建议因此在预检与收尾两种模式下一致。
    const parts = formatIssueParts(evaluated.issues, { escalate: false });
    if (parts.length === 0) continue;
    failures.push({ file: target.file, parts, template: evaluated.skeleton.file });
    if (evaluated.skeleton.file) templatePaths.add(evaluated.skeleton.file);
  }
  if (failures.length === 0) return;
  const lines = failures.map((failure) => failure.file + ' 模板结构校验失败: '
    + failure.parts.join('; ') + '（模板: ' + (failure.template ?? '（登记表未登记模板路径）') + '）');
  for (const line of lines) console.error('BLOCKED: ' + line);
  console.error('恢复: 对照 ' + [...templatePaths].join(' / ')
    + ' 修正标题 / 首部字段 / 段序，并按模板补齐缺失的 H2 与结构型 H3 标题'
    + '（条件段与无内容段正文可写 N/A；可选段按模板自述可整段删除）后重试 exit ' + node.id + ' --preflight'
    + '（预检只读、不写提示账本，故 H2 缺段只报类别计数；结构子段与父段写法建议会点名到具体段。'
    + '要知道被计数的那些段名，请等节点收尾的完整 exit（它维护提示账本），或直接按模板逐段对照）');
  process.exit(1);
}

// 结构化预检子集（显式清单，单一表达处）：workflow-guard 的 --preflight 分支只调用本函数。
// 顺序即反馈优先级：先声明工件的存在性（缺件时没有可判的结构，且缺件最致命），再段（SUMMARY 关键段），
// 再骨架（段形 / 结构子段），最后 TASK 字段。存在性命中不提前退出——它先把缺件报出来，同轮的结构
// 门禁照常跑完，最后统一以非零退出收口（同轮报告；结构门禁自己命中时也会非零退出，两者不互相吞掉）。
export async function runStructuralPreflight({ protocol, node, state }) {
  // 无活跃 change = 没有可判的结构面：声明工件 / 骨架 / 段 / TASK 字段全按 change 定位，子判据因此
  // 各自早退，预检会零判据跑完并打印 ALL CHECKS PASSED——「没看」被报成「看过且通过」，与同一 state
  // 的完整 exit（缺证据 BLOCKED）直接矛盾。只读不等于可以给结论：结论必须与「真的判过」等价，
  // 所以此处显式声明未校验并非零退出（不打印通过结论）。
  if (!state.activeChange) {
    console.error('PREFLIGHT: 未校验（无活跃 change，没有可判的结构面）——先 init / select');
    process.exit(1);
  }
  const missingArtifacts = await runDeclaredArtifactExistenceCheck({ protocol, node, state });
  await runSummarySectionsGate({ node, state });
  await runPreflightSkeletonChecks({ node, state });
  await runTaskSevenFieldGate({ node, state });
  // 搬目录前的 KI 门（只有 archive）：形状 / 来源 / 覆盖三项判据的单一实现在上面，这里只按节点
  // 身份接入。排在声明工件存在性之后——缺件时先报缺件（没有可判的结构），再报 KI；排在 missing
  // 收口之前——同轮报告，不让先命中的那一类独吞输出顺序。
  await runKnownIssuesPreflightGate({ node, state });
  if (missingArtifacts) process.exit(1);
}

// 受保护状态落盘（沿用 state-io 的受保护写入通道）
