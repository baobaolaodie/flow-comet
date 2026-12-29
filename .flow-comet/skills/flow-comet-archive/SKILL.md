---
name: flow-comet-archive
description: "Use only when explicitly invoked as /flow-comet-archive or routed by the flow-comet entry/runtime to the archive Node; complete Archive for flow-comet. Do not use for ordinary standalone tasks or as the workflow entry."
---

# Archive

## Node Goal

Complete the `archive` Node for `flow-comet`.

Responsibility: LESSONS 提名 + 归档到 .specs/archive/ + CHANGELOG 更新。

This node finalizes a completed change by extracting reusable lessons from the development process, archiving the change artifacts, and updating the project changelog. It ensures that hard-won knowledge (debugging > 30min, cross-task applicability, 6-month retry probability) is preserved in the project-level LESSONS.md, while change-specific artifacts are moved to the archive for future reference. This is the final node in the flow-comet workflow.

## Guidance

> **模板权威**：本节点产出工件的段形 = **上游模板 + 本仓登记的增量段**——唯一权威 = `flow-kit/templates/**`（段与正文），条件段 / 结构子段 / 增量段与指纹由 `../flow-comet/reference/artifact-templates.json` 登记；`.specs/archive/**` 是历史证据、**不是模板来源**——不得以「上一轮就是这么写的」对齐段形。

本节点零模板：只有 `READ PROMPT:`（`7-integration`），没有 `READ TEMPLATE:`。

### Prerequisites

- `.specs/<change-id>/UAT.md` must exist with all items passed (from verify node).
- All `*-SUMMARY.md` files must exist for completed tasks.
- `.specs/<change-id>/REVIEW.md` must exist with all Critical resolved.
- The archive operation is irreversible (file move) — requires user confirmation before execution.

### Steps

> **硬规则（先于任何动作）**：进入本节点后，**先用 Skill 工具加载** `flow-comet-integration`，并**立即**运行下节 Required Skill Calls 的 `skill-load` 命令写下声明标记——**技能加载声明必须先于任何动作，尤其先于搬目录**。移动目录之后补声明 / 补记录仍可完成（引擎按状态判身份、按解析到的目录读写标记），但那只是**兼容 / 恢复路径**；规范顺序永远是**先记录、后搬目录**。

1. **Scan SUMMARY.md files for lessons**: Read all `<task-id>-SUMMARY.md` files in `.specs/<change-id>/`. Focus on "decisions and deviations" sections. Also check any remaining `<task-id>-PROGRESS.md` "excluded solutions" sections.

2. **Apply nomination criteria**: 三条判据（含「其余一律不提名」兜底）见 `flow-comet-integration` 册的「LESSONS 提名」段——该段是判据的**单一权威**，本册不复述、以该册为准。

3. **Add qualifying lessons to LESSONS.md**: For each nominated lesson:
   - Fill required fields: label, keywords, applicable tech stack, status (active).
   - 写回 `.specs/LESSONS.md`；编号、插入位置与「不随 change 归档」的判定**以 `flow-comet-integration` 册「LESSONS 提名」段为准**（本册不复述）。

4. **Check existing lessons for superseded/deprecated**: 扫描 `.specs/LESSONS.md` 的 active 条目，被本次结论取代 / 废弃的更新其状态——判定口径以 `flow-comet-integration` 册「LESSONS 提名」段为准（本册不复述）。

5. **Compile the leftover issues list (problem-handling principle)**: Before the move, collect everything that remains open or known-limited in this change:
   - REVIEW.md findings marked `[转待办]` (deferred — recorded but not fixed) plus any known limitations captured during the change.
   - **需要模板时**读 `../flow-comet/reference/KNOWN-ISSUES-template.md`（当你归档时要编遗留清单、需要模板时读它）——含「遗留清单」段骨架、四字段示例与待用户裁决示例、无遗留写法与「使用说明」（模板本身是分发产物：零过程代号；归档实例不受此限）。
   - Write `.specs/<change-id>/KNOWN-ISSUES.md`——每条 = 一个顶层列表项 + 四字段：来源 / 延期理由 / 再现 / 跟进（四行缩进子行，各恰一次、非空；条目内除标题与这四行外不写别的正文，过程叙述不属于本文件）。
   - **来源只有三种形态**（分隔符只写中点「·」）：`REVIEW <id> · [转待办]`（REVIEW.md 侧该发现须有 `[升级]` 承接 + 「用户裁决：接受延期」）· `已知限制 · <类别>`（类别写在来源行，不新增第五字段）· `REVIEW <id> · [升级]`（REVIEW.md 侧须有「用户裁决：接受不修 — 理由」）。REVIEW.md 的每个 `[转待办]` 都必须出现在本文件里；引用已修 / 不存在 / 无裁决的条目一律不合规。
   - **已知限制来源行只认两种规范形态**（全文匹配；旧分隔符变体、括号外注解、`用户确认`/`用户接受` 等同义字样、缺出处、空理由或非法日期/引用一律按来源不合规拒绝）：
     - 待裁决中间态：`已知限制 · <类别>（待用户裁决）`——尚无用户逐字原话或确认记录时使用，不得代写用户裁决；
     - 已裁决：`已知限制 · <类别>（用户裁决：接受为已知限制 — <非空理由>；出处：<出处>）`，出处只接受 `用户原话：「<非空原话>」（<YYYY-MM-DD>）` 或 `确认记录：<非空引用/路径>`；校验只做形态核验（不能证明出处真实），真实出处仍靠逐条向用户取得。
   - **已知限制的类别** ∈ 范围外 / 平台限制 / 设计取舍 / 环境未覆盖；第五类「其他」须逐条向用户取得例外裁决。类别写在来源行（不新增第五字段）；范围内的可复现缺陷不得走这一形态——只能修掉，或走 REVIEW `[转待办]` + 用户裁决。
   - **形状**：可以有一行 H1；正文只允许 `## 遗留清单`（其后可选 `## 使用说明`）；**文件头不写元信息**（change 标识 / 归档日期 / 裁决摘要都不写进本文件）；**不写记录段**；多余的段与多余的字段一律不写。
   - **无遗留**：只写 `无遗留问题` 或 `No known leftover issues`——两种形态逐字二选一（不加句号、不做大小写变体），此时不写 `## 遗留清单`。
   - The file moves with the change into `.specs/archive/<YYYY-MM-DD>-<change-id>/` (archived alongside the other artifacts), so the leftover issues never silently vanish after archive.
   - **本步必须在搬目录之前完成**：工件随目录一起归档，搬完再补只是恢复路径（与上方硬规则的「先记录、后搬目录」同一条顺序纪律）。

6. **Record evidence**: Run `node .claude/skills/flow-comet/scripts/workflow-state.mjs record archive '<evidence JSON>'` to record archive completion——**记录是搬目录之前的最后一件证据动作**（LESSONS 提名与遗留清单都已就位）；搬目录之后补记录只是兼容 / 恢复路径，不是规范顺序。

7. **Run the pre-move KNOWN-ISSUES preflight**: `node .claude/skills/flow-comet/scripts/workflow-guard.mjs exit archive --preflight`——**搬目录前的主判点**（只读：不搬目录、不写 state、不产生证据），判的还是活动目录里那份 `KNOWN-ISSUES.md`：
   - **形状**：文件在场且非空；只允许 `## 遗留清单`（其后可选 `## 使用说明`）；文件头只允许一行 H1；记录段与文件头元信息一律拒绝；每条四字段齐全（见上一步）。
   - **来源**：只能是上一步的三种形态；已知限制来源行只认两种规范形态（`（待用户裁决）` 或带规范出处的已裁决形态），旧分隔符、括号外注解、`用户确认`/`用户接受` 等同义字样、缺出处/空理由/非法日期一律按来源不合规拒绝；REVIEW.md 的每个 `[转待办]` 都必须出现；引用已修 / 不存在 / 无裁决的条目一律拒绝。
   - **待裁决中间态**：清单只含合法待裁决项时预检放行并逐条列出待裁决项（`PENDING:` 清单）；其余形状/来源错误照旧阻断。待裁决项须在搬目录前由第 8 步逐条展示并取得用户裁决、改写为带出处的规范形态（再重跑预检）；搬后 `exit archive --apply` 会阻断任何仍未裁决的条目。
   - **覆盖**：缺遗留清单即 BLOCK——它是本节点的必选产物；没有遗留也要显式写 `无遗留问题` 或 `No known leftover issues`。
   - 任一不合规 → BLOCK 并点名文件 / 条目 / 字段；缺件同样 BLOCK，**不得搬目录**（引擎只拒绝，不替你挡住 `mv`）。

8. **Display the full list and get user confirmation**: 预检通过后、搬目录之前，把**全部**条目逐条列给用户——标题 + 来源 + 跟进（不截断、不用摘要代替），并给出预检的门结果：
   - **待裁决项须在搬目录前收口**：有 `PENDING:` 待裁决项时把待裁决项一并列出并说明影响面；逐条请用户裁决后，按用户逐字原话写 `用户原话：「<非空原话>」（<YYYY-MM-DD>）`、按确认记录写 `确认记录：<非空引用/路径>`，改写为规范已裁决形态；不得替用户编造裁决或出处。改写后重跑预检并重新确认，再搬目录。
   - 用户确认之后才搬目录；用户不确认就不搬（改条目后回到上一步重跑）。
   - **预检之后改过遗留清单**（补条目、改来源行、改类别）→ 必须重跑预检并重新确认，再搬目录——预检结论只对当时那份文件成立。
   - 搬目录前未收口的待裁决项，搬后会在 `exit archive --apply` 的搬后复核被阻断（届时只能按恢复路径改本 change 自己的归档 KI）。
   - 用户可以显式说「不用列，直接归档」——这只免去逐条展示这一步，**不豁免门**（预检仍须通过，缺件仍即 BLOCK）。

9. **Move change to archive**: After user confirmation——**搬目录是本节点唯一的不可逆动作，声明与记录都已就位后才执行**：
   - Move `.specs/<change-id>/` to `.specs/archive/<YYYY-MM-DD>-<change-id>/`.
   - Date format: YYYY-MM-DD of the archive date.
   - Verify the move completed successfully (source no longer exists, destination has all files).
   - **git 索引同步**:移动含 `.skill-loads/` 等隐藏目录时,用 `git mv` 逐项移动或移动后用 `git add -A .specs/` 同步索引——文件系统 `mv` 后 git 索引不同步,`git checkout` 会从树恢复残留文件(实测:归档后 checkout 恢复 9 个 .skill-loads 源路径文件)。

10. **Update CHANGELOG.md**: 在 `.specs/CHANGELOG.md` **顶部**按日期倒序插入新条目（倒序约定：新条目永远在最新日期行之上；文件不存在则从模板创建）。若项目既有 CHANGELOG 采用其他格式（如 `## 日期 + 列表`），**跟随项目既有格式**在顶部插入（不强制转表格——保持仓库一致性；guard 的倒序检测只针对表格格式行）:
   - 表格格式: `| YYYY-MM-DD | <change-id> | one-line summary | PR link | new L-NNN entries |`

11. **Update STATE.md（可选决策日志）**: 若项目维护 `STATE.md`，新决策日志条目**顶部**插入（倒序约定，**禁止文件尾追加**）。flow-comet 的活动 change 状态由 `.flow-comet/flow-comet-state.json` 管理——STATE.md 无 active change 字段，不需要也不应手动清除。

12. **Notify user of architecture sedimentation + leftover issues**: Check DESIGN.md section 9 for sedimentation suggestions. If N > 0 suggestions exist, tell user — and always explicitly enumerate the leftover issues from KNOWN-ISSUES.md in the archive notification (they must not silently disappear after archive):
   ```
   Archived to .specs/archive/<YYYY-MM-DD>-<change-id>/
   遗留问题清单（KNOWN-ISSUES.md，随工件归档）: <each leftover issue, or 无>
   This change's DESIGN section 9 has N architecture sedimentation candidates, deferred for batch sync.
   Recommended: run A-evolve workflow after >= 5 个带 `§9` 的归档 change，或距上次沉淀 > 60 天（阈值与入口册 `EVOLVE-DUE` 提示同口径）——批量 review 后 patch CONTEXT.md。
   ```

13. **Exit check**: Run exit check——搬目录仍是 `exit` 的前置：归档目录不在场时出口的产物门会直接拦下；登记与通知的措辞也一律按归档后的位置写。

### 归档后发现缺陷（受控重入）

归档已 entry 但归档移动尚未发生（`.specs/<change-id>/` 仍在原位、`status !== 'completed'`）时，review / verify / 执行阶段发现的新缺陷**不得**在归档阶段就地修完——工作归属须先受控归位回既有生命周期，再按修复回路收口。要点：

- **未移动** → 受控重入：由用户显式授权后运行 `node .claude/skills/flow-comet/scripts/workflow-state.mjs reenter <target> --authorized-by <source> --reason <text>`——目标限 `execute` / `subagent-execute` / `review` / `verify` 之一；每次调用都需要用户显式授权，每 change 上限 3 轮（达上限后凭显式续轮授权 `--continue-round <n>`，n ≥ 已用轮次 + 1）；命令先自动落 state 备份快照（`.specs/<change-id>/.reentry-backups/`），再转移工作归属；缺授权、目标越界、超上限或归档移动已发生一律 BLOCKED（state 字节零改写），不会静默跳过。
- **已移动 / 已合并** → 人工处置或另开 change：归档移动已发生（`.specs/archive/<日期>-<change-id>/`）或 change 已 `completed` / 已合并时，受控重入不适用（不承诺把文件搬回原位）；走人工处置，或把修复放进另一个 change / hotfix，并在遗留清单里登记指针。
- **写权限顺序（先转移后写 TASK）**：先跑 `reenter` 完成转移（写入权限随即跟随目标节点），再在目标节点权限内追加 Fix 任务 / 修改工件；archive 阶段 hook 对 change 目录只放行 `KNOWN-ISSUES.md` 这一个精确文件（另有 `.specs/archive/`、`.specs/CHANGELOG.md`、`.specs/LESSONS.md`、`STATE.md`），**不要试图在归档阶段先写 TASK.md**。
- **回源路径不因归档而放宽**：修复回路本身不变——回到 `execute` 生命周期时照样跑完四类出口，随后**回源节点跑出口**（`entry <源节点>` → `exit <源节点> --apply`）；受控重入只改工作归属，不写任何闭合标记，也**禁止绕过**目标节点入口 / 出口与源节点出口门禁。

**何时读完整规格**：要核对完整边界——命令全形与三态审计行（`REENTRY:` / `FIX-BATCH: 归位` / `RETURN:`）的区分、备份快照与 sha256 指纹、续轮授权形态与轮次记账、重复调用同一目标的空操作语义、「已移动 / 已合并」的处置面——读 `../flow-comet/reference/fix-loop.md`（**当你归档后发现缺陷、要把工作归属受控归位回既有生命周期时读它**）。

### 归档提交（R4.1 交付闭环）

1. 用显式路径 stage：只 stage 本 change 可归属路径（原活动路径、实际归档路径、改过的主 spec）
2. `git diff --cached --stat` 检查后，单一 commit：`chore: archive <change-id>`
3. 按用户确认的交付方式 push / 建 PR（如用 git 流水线）
4. 归档操作（移动文件）必须用户确认后才执行（不可逆）

### 分支收尾（branchMode=true 时）

分支模式下（`branchMode=true`，git 仓库 + init 已建 `change/<id>` 分支）在完成上述归档提交后执行收尾：

1. 确认当前分支 = `change/<id>`（`git branch --show-current`；entry archive 已校验，异常先切回）
2. `git checkout <默认分支> && git merge change/<id>`——冲突时**提示用户处理，禁止自动解决冲突**。默认分支不一定是 `main`（如 e2e 项目是 `master`）——先探测：`git symbolic-ref refs/remotes/origin/HEAD`（取 `origin/xxx` 的 xxx；无远端时 `git symbolic-ref --short HEAD` 的默认分支或 `git branch` 列第一个非 change 分支）
3. `git branch -d change/<id>` 删除已合并分支
4. `.specs/archive/` 归档照旧——分支合并是收尾动作，不是新节点

**`enablePrReview=true` 时**（用户已开启 PR 审查）：**先推送分支 + 创建 PR，PR approve 后再走合并**——

1. `git push -u origin change/<id>` 推送分支
2. 创建 PR：`gh pr create` 或提示用户手动在 GitHub 创建
3. PR approve 后回到第 2 步的合并流程（`git checkout <默认分支> && git merge change/<id>`——默认分支按第 2 步探测逻辑，不假设 `main`）

The full archive protocol and templates are in:
- `flow-kit/prompts/7-integration.md` (INTEGRATION phase, archive + LESSONS sections)

### 在 change 树里归档与交接回主仓（handback）

change 在**树**里跑完时，归档仍在本节点完成，但**位置在树里**；收尾交接回主仓由脚本机械执行：

- **树里的 archive 走同一道 KI 门**：`exit archive --preflight` → 逐条展示并确认（待裁决项须在搬目录前由用户裁决并改写为带规范出处的已裁决形态）→ 搬目录（树内 `.specs/<change-id>/` → 树内 `.specs/archive/<日期>-<change-id>/`）→ `exit archive --apply` 用同一形状 / 来源 / 覆盖与待裁决/出处判据复核**树里的**归档 `KNOWN-ISSUES.md`。在树里不放宽、也不改判据；出口不过就停在树里改本 change 自己的清单，再重跑同一个 `exit`。
- **种子快照随树归档**：`.specs/<change-id>/.seed/` 跟着目录一起搬进树的归档目录（三方合并要用它），删树即随之消失；`change-handback.mjs run <change-id>` 把归档复制回主仓时**排除 `.seed/`**——主仓归档不含它（输出行 `ARCHIVE FILES: …（已排除 .seed N 处）`）。
- **handback 不改归档的遗留清单**：复制与改号都跳过 `.specs/archive/**/KNOWN-ISSUES.md`，改号范围 = 树 `.specs/**` 与 `CHANGELOG`（同样跳过 `.seed/`）；清单里如实写「归档 KI 未改」。归档清单在搬目录之前定稿，交接段只读。
- **机械与语义的分工**：`run` 按 `preflight → 备份 → 改号 → 归档复制 → 三方合并 → 清单` 六步执行；失败即停、可重跑（journal 在树的 `.specs/<id>/.handback/journal.json`）；合并期同一行 / 同一条 / 同一个 key 被两边改过才停，主仓被改过本身不停；主仓已有同名归档目录 → 停、不覆盖。语义裁决（冲突怎么合、映射是否接受、删树确认）由 agent 与用户负责。
- **STATE / ROADMAP 由 agent 写**：它们都在共享文件集内，但交接脚本只合并 `CONTEXT` / `LESSONS` / `CHANGELOG`、`docs/`、种子清单「带进并带回」列与树里新建的长期文件——主仓与树两份都在的 `STATE` / `ROADMAP` 交给 agent 在共享集内按原格式写，脚本不合并。
- **顺序**：树里 `exit archive` 通过 → `change-handback.mjs run <change-id>`（阶段 2 的 cwd = 主仓，交接锁落主仓）→ 按清单逐项确认 → `change-handback.mjs remove-tree <change-id> --yes` 删树（分支与提交保留）→ 按用户确认的交付方式交付（push / PR / 分支合并）。**不要先删树再交接**：档案与项目级记录只在树里，删了就只剩分支。

### Completion reasoning

This node is truly done when:
- `.specs/<change-id>/` has been moved to `.specs/archive/<YYYY-MM-DD>-<change-id>/`.
- `.specs/CHANGELOG.md` has been updated with the change entry.
- `.specs/LESSONS.md` has been updated with any qualifying new lessons.
- `.specs/archive/<YYYY-MM-DD>-<change-id>/KNOWN-ISSUES.md` exists (leftover issues compiled and archived; explicit "无遗留" when none).
- The archive notification explicitly enumerated the leftover issues list.
- STATE.md decision log has been updated (if the project keeps one; active change state lives in the state machine).
- User has confirmed the archive operation.
- LESSONS.md has NOT been moved or archived (it remains project-level).
- change 跑在树里时：树内归档通过 KI 门、`change-handback.mjs run` 完成（归档副本无 `.seed/`、归档 `KNOWN-ISSUES.md` 未改）、清单确认后才删树。

### Red flags

- **Agent thought**: "Archive is just moving files, no need to ask." **Actual risk**: Archiving without user confirmation is irreversible — if the user wanted to add something or the change is not actually complete, the archive operation cannot be undone. Always ask first.
- **Agent thought**: "LESSONS.md is part of the change, archive it too." **Actual risk**: Archiving LESSONS.md with the change removes project-level knowledge that should persist across changes. LESSONS.md is permanent and must stay in `.specs/`.
- **Agent thought**: "No lessons to nominate, skip the scan." **Actual risk**: Even if no lessons qualify, the scan must be performed and documented. Skipping means potentially valuable knowledge is lost.
- **Agent thought**: "Update CONTEXT.md with DESIGN section 9 suggestions during archive." **Actual risk**: Directly updating CONTEXT.md during archive violates the A-evolve workflow. Section 9 suggestions are deferred for batch sync, not applied immediately.
- **Agent thought**: "Archived, done — the leftover issues will sort themselves out." **Actual risk**: Deferred findings and known limitations that are not compiled into KNOWN-ISSUES.md silently vanish after the archive move. Compile the leftover list before moving and enumerate it in the archive notification.
- **Agent thought**: "归档在树里跑完，直接在树里收尾、删树就行。" **Actual risk**: 档案与项目级记录只存在于树里——先删树等于丢掉归档副本与记录（主仓没有替代品）。必须先 `change-handback.mjs run` 交接回主仓、按清单确认，再删树。
- **Agent thought**: "先替用户写一条「用户裁决：接受为已知限制」让预检通过，之后再展示确认。" **Actual risk**: 把「待确认」写成「已确认」是伪造用户裁决；门禁的出处校验只判形态、不能证明出处真实。没有用户逐字原话或确认记录时保持「待用户裁决」，展示并取得用户裁决后再改写来源行（重跑预检）。

## Entry Check

```bash
node .claude/skills/flow-comet/scripts/workflow-guard.mjs entry archive
```

## Skill Implementation

Load `flow-comet-archive` for this Node. Operation: `require`.

The archive node scans all SUMMARY.md files for lessons (applying more than 30 minutes of debugging / cross-task applicability / 6-month retry criteria), adds qualifying lessons to `.specs/LESSONS.md`, moves the change directory to `.specs/archive/`, and updates `.specs/CHANGELOG.md`. It requires user confirmation before the irreversible file move.

## Required Skill Calls

| Skill | Enforcement | Reason |
|-------|-------------|--------|
| `flow-comet-integration` | Required for LESSONS nomination protocol | Provides nomination criteria and LESSONS.md format |

Load `flow-comet-integration` during this Node and record completed check `required-skill:archive.flow-comet-integration`. Reason: 归档 + LESSONS

**加载声明（阶段层 · 双步硬规则）**：本节点技能已由入口路由经 Skill 工具加载（你正在阅读的就是它）；本节点 Required Skill Calls 的加载与声明同样不可跳过：

1. **用 Skill 工具加载** `flow-comet-integration`（本节点 Required Skill Call）。**不得跳过**——只读取 SKILL.md 文件不叫加载；真正让 flow-comet-integration 指令生效的是 Skill 工具把它注入本次会话。
2. 加载完成后**立即**运行声明命令（节点退出与证据记录会核对声明标记；声明如实记录加载动作，不等于产出证明）：

```bash
node .claude/skills/flow-comet/scripts/workflow-state.mjs skill-load archive flow-comet-integration --prompt flow-kit/prompts/7-integration.md
```

> **零模板节点省略 `--templates`**：archive 的产出物模板映射为空（KNOWN-ISSUES.md 无上游模板），命令**不带** `--templates`——省略即视为空集，与节点映射一致并通过；多写模板名反而会与映射不一致而被拦。

> **跑 skill-load 声明命令 ≠ 加载**：声明只把“哪次会话加载了哪个 skill、按哪份协议工作”写进状态供 exit/record 核对；真正加载只有第 1 步的 Skill 工具能做。

## Augmentations

This Node has no declared augmentations.

## Output Schemas

Schema: `flowkit.archive.v1`

| Schema ID | Artifact Kind | Required | Path |
|-----------|--------------|----------|------|
| `archive-dir` | directory | yes | `.specs/archive/<YYYY-MM-DD>-<change-id>/` |
| `known-issues` | file | required | `.specs/archive/<YYYY-MM-DD>-<change-id>/KNOWN-ISSUES.md` (leftover issues list, archived with the change; 无遗留也显式写「无遗留问题」——guard 强制存在) |
| `changelog-entry` | file | yes | `.specs/CHANGELOG.md` (inserted at the top, reverse-chronological) |
| `lessons-updated` | file | conditional | `.specs/LESSONS.md` (if new lessons nominated) |

Evidence: `archive-summary` (required)

## Evidence Record

```bash
node .claude/skills/flow-comet/scripts/workflow-state.mjs record archive '{"summary":"Archive evidence prepared before the move: N lessons nominated, leftover list compiled; directory move and CHANGELOG registration follow"}'
```

## Guardrails

| Guardrail ID | Label | Validation Type |
|--------------|-------|-----------------|
| `archive-evidence` | Archive directory exists, source removed | state-transition |
| `changelog-updated` | CHANGELOG.md 有新条目，且表格条目按日期倒序 | 结构级（guard 强制：`CHANGELOG.md` 表格日期倒序——非倒序即 BLOCKED；未含本 change 标识只 WARN 提示补登记）；条目内容与格式由 review 把关 |
| `lessons-preserved` | LESSONS.md still in .specs/ (not archived) | 执行纪律（review 把关），guard 不校验 |
| `user-confirmed` | User confirmed archive before execution | 执行纪律（review 把关），guard 不校验 |

## Exit Check

```bash
node .claude/skills/flow-comet/scripts/workflow-guard.mjs exit archive --apply
```

If the script prints `NEXT: done`, run the 「归档完成后的交接」 section below first, then summarize the workflow evidence and stop. The change is complete.

**出口复核的是同一道 KI 门**：`--apply` 在搬目录之后，用与预检完全相同的形状 / 来源 / 覆盖三项判据复核 `.specs/archive/<YYYY-MM-DD>-<change-id>/KNOWN-ISSUES.md`——搬后复核要求「待用户裁决」清零且每条已裁决已知限制带规范出处（旧分隔符/括号外注解/同义字样/缺出处/非法日期一律阻断）；仍为「待用户裁决」的条目也在此阻断并给补裁决/改规范形态/出处/恢复指引。复核不过即 BLOCK，交接不开始。恢复路径只有一条——**只改本 change 自己的归档遗留清单**（别的 change 的归档 KI 仍被拒绝，历史归档不重判），改完重跑同一个 `exit archive --apply`。**例外**：若失败原因是归档 `REVIEW.md` 缺失或不可读，改 KI 修不了——按报文补齐 `REVIEW.md`（重跑 review 出口）或走归档缺陷的人工处置；KI-only 只适用于清单本身的问题。

成功后出口打印 `POST-ARCHIVE` 提示块：归档路径 + 交接八步要点 + 三条硬边界（不做分支操作 / 不修改归档的遗留清单 / 不写 state）。提示不改退出码、不写 state、不是门禁——它只负责把下一步召回到眼前。

### 归档完成后的交接（Known-Issue 后续处理）

**触发**：`exit archive --apply` 打印 `NEXT: done`、状态已变为 `completed` 之后才进入本段。归档在此之前已经闭合——**本段不阻断归档**：不重跑出口、不改出口判据、不改变 `entry → record → move → exit` 的顺序；用户选择稍后处理或直接跳过，归档结果同样成立。

**顺序**（逐条执行，不跳步、不调换）：

1. **读当前分支与工作区状态**——只用于向用户报告（当前分支名、未提交改动）；**不做任何分支操作**：不 merge、不 checkout、不删除分支、不 push。
2. **读归档的遗留清单**——`.specs/archive/<YYYY-MM-DD>-<change-id>/KNOWN-ISSUES.md`，逐条整体读、不是只数条数；文件写明无遗留问题时如实报告，可就此结束。
3. **探测载体**——只读探测：是否 git 工作树、`origin` 的 host 分类、`gh` / `glab` 是否在场及认证状态、本地 roadmap 是否存在与其形式。
4. **一次询问**——带着探测摘要与推荐，用结构化提问工具问一次（平台没有该工具时退回文本提问），问的是**载体**（范围只限载体本身）；**载体只问一次**（粒度选择、是否提交、是否转入是各自独立的确认，不算追问），之后不再为载体追问第二遍。
5. **完整展示**——把将要创建或写入的全部内容完整呈现给用户（过长可分批，但不得截断、不得用摘要代替）。
6. **选择**——用户选定之后才进入执行；未选定不动任何远端或本地文件。
7. **执行**——按用户选择创建 issue、写入本地 roadmap，或输出草稿与可复制命令。
8. **报告**——逐条给出成功 / 跳过 / 失败原因与草稿位置，并说明遗留清单最终落在何处。本地写入时**另**按参考页「提交（仅本地写入）」节处理：先 `git check-ignore` 判定可达提交面，未被忽略则展示路径与当前分支、问一次是否提交（这一问同样不是对载体那一问的追问）。

**边界**：不写 `.flow-comet/flow-comet-state.json`；不修改归档的 `KNOWN-ISSUES.md`；不自动提交、不关闭 issue；本段全程不做任何分支操作。

**口径：交接段只读**——遗留清单已在搬目录之前定稿（第 5 步编、第 7 步过预检、第 8 步展示确认），搬完由出口用同一道门复核，所以本段只读它：不补条目、不改来源行、不重写类别。**「改归档清单并重跑 `exit`」只适用于出口还没通过时的失败恢复**（见上文「出口复核的是同一道 KI 门」）；本段只在 `NEXT: done` 之后开始，那时出口已经通过、清单已冻结——不回头改它，也不重跑出口。成功之后要做的新工作另走：另开一个 change，或按上文「归档后发现缺陷」的人工处置 / hotfix 规则处理——不在交接段里做，也不通过改归档清单承接。

**归档完成后要执行交接时**读 `../flow-comet/reference/post-archive-handoff.md`（触发与顺序、探测命令序列、四选项询问、载体决策表、公开草稿骨架、降级路径与操作矩阵）。

## Recovery

1. Re-run entry check to confirm workflow state.
2. Check if `.specs/<change-id>/` still exists (not yet archived) or if `.specs/archive/<YYYY-MM-DD>-<change-id>/` exists (already archived).
3. If not yet archived: resume from the first incomplete step (lessons scan, archive move, CHANGELOG update).
   change 跑在树里时 `.specs/<change-id>/` 在树根：「未归档 / 已归档」分别在树根与主仓两处看；删树之前必须先完成 handback。
4. If already archived but CHANGELOG not updated: update CHANGELOG.md manually.
5. If already archived but LESSONS not updated: scan SUMMARY.md files in the archive directory and update LESSONS.md.
6. If partially archived (source removed but destination incomplete): investigate and complete the move.
