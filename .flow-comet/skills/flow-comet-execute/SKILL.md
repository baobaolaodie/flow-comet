---
name: flow-comet-execute
description: "Use only when explicitly invoked as /flow-comet-execute or routed by the flow-comet entry/runtime to the execute Node; complete Execute for flow-comet. Do not use for ordinary standalone tasks or as the workflow entry."
---

# Execute

## Node Goal

Complete the `execute` Node for `flow-comet`.

Responsibility: 按 TASK.md 逐任务执行（**执行模式按 executionMode**：subagent 默认统一委托子代理、direct 逃生口主代理直写）。串行任务的 TDD + 6 维自查 + LESSONS 扫描 + diff 边界 verify 由执行者承担，无论哪种模式都必须加载 flow-comet-dev 协议。

In subagent mode (default) this node is a coordinator: it does not write implementation code directly — it delegates the pending serial tasks to fresh-context subagents (all three platforms delegate under one identity-based criterion; worktree isolation is one optional implementation of attribute ①, not a requirement — see the four-attribute contract below), each subagent applies the full dev protocol (TDD RED/GREEN/REFACTOR, LESSONS scan, existing abstraction grep, self-review, diff boundary verification, atomic commits) and returns a Return Contract. 趟次协作：并行委托节点（subagent-execute）可多次往返——每趟委托全部依赖已满足的并行任务，本节点在趟间消化串行任务，直至两者清空。The coordinator records handoff evidence, verifies each SUMMARY, and marks tasks done in TASK.md. In direct mode (escape hatch, user-confirmed) the main agent implements serial tasks directly — see 执行模型 below.

## Guidance

### 必填段清单（结构+存在级）

| 文件（模板 = `flow-kit/templates/<DOC>.md`） | 左栏 · 无条件段（模板 H2，缺席 / 空正文 = BLOCKED） | 右栏 · 条件段（**标题必须在场**，正文可写 `N/A`）/ 增量段（按登记位置） |
|------|------|------|
| `SUMMARY.md` | `## 做了什么（一段话）` / `## 改动文件` / `## verify 输出（必填）` / `## 6 维自查`（须含实质内容）/ `## 越界检查（必填）` / `## 是否触发新工作` / `## 完成判定`；首部四字段 `Change ID` / `Task ID` / `完成时间` / `AI 角色` 必填 | **条件段**：`## 数据库迁移（涉及 schema 变更必填 · 来自 4-dev 步骤 1.7 / R4.5）` / `## 破坏性变更（涉及破坏性改动必填 · 来自 4-dev 步骤 1.8 / R4.6 / B4 老项目护栏）` / `## 决策与偏离（如有）`——标题必须在场，不适用写 `N/A`；**增量段**：`## 自检方法`（整段必填，紧随 `## 越界检查` 或文末）、`## LESSONS 扫描`（整段必填，紧随 `## 自检方法`） |

> **注意**：flow-kit 的 SUMMARY 模板**不含 `## 自检方法` 与 `## LESSONS 扫描` 两段**——它们是 flow-comet 登记的增量段（前者校验自检方法声明，后者校验开工前扫描可核对）。使用 `flow-kit/templates/SUMMARY.md` 填写后，**必须按上方右栏补写这两段**：`## 自检方法` 声明 brooks-review / cache-brooks / builtin-quickcheck 三值之一及降级证据，`## LESSONS 扫描` 声明命中条目与逐条回应；否则 exit 会被 BLOCKED。

guard 校验见 workflow-guard.mjs 的 execute 出口门禁（必填段 + 6 维自查实质内容 + 自检方法声明三值 + LESSONS 扫描段与命中核对）与模板骨架派生（段标题 / 段序 / 首部字段 / 增量段位置）；「填得好不好」由 review 把关。

> **模板权威**：本节点产出工件的段形 = **上游模板 + 本仓登记的增量段**——唯一权威 = `flow-kit/templates/**`（段与正文），条件段 / 结构子段 / 增量段与指纹由 `../flow-comet/reference/artifact-templates.json` 登记；`.specs/archive/**` 是历史证据、**不是模板来源**——不得以「上一轮就是这么写的」对齐段形。

加载顺序：先读 `READ PROMPT:`（`4-dev`），再读 `READ TEMPLATE:`（`SUMMARY`）。

### 执行模型（按 executionMode，用户显式选择）

- **subagent（默认）**: 统一委托子代理——协调者流程（构造 handoff → 按平台通道委托（三平台同一身份判据；worktree 为属性①的可选实现）→ 收集 Return Contract → 验收标 done）
- **direct（逃生口，需用户显式切换）**: 主代理直接执行串行任务——但必须加载 flow-comet-dev 完整协议
  （TDD/6 维自查/越界检查/原子 commit），SUMMARY 必填段 + `## 自检方法` 强制（guard 校验兜底）
- 无论哪种模式：`parallel="true"` 任务始终由 subagent-execute 并行委托，不在此节点执行。

执行模式由 `node .claude/skills/flow-comet/scripts/workflow-state.mjs status` 输出（`executionMode` / `directOverride`）决定，切换用 `node .claude/skills/flow-comet/scripts/workflow-state.mjs execution-mode <subagent|direct>`。direct 是逃生口，必须用户显式调用才生效。

### 多根与工作树（命令 cwd、树根、共享集）

change 的 state、工件与代码可能在**主仓**，也可能在一棵 **change 树**里。执行者不靠 cwd 猜根：

- **绝对路径 + 目标根**：命令与写入一律用绝对路径（目标根 / 树根）；`--root`、委派 `workdir`、命令内绝对路径是根证据，会话根只作兜底。树里跑就用**树内引擎副本 + 树内协议**，命令 cwd = 树根；「主仓引擎 + 主仓协议 + 树的 runRoot」会因协议不在根内 fail-closed。委派时 prompt 写明 `workdir` = 目标根（树根），并要求子代理用绝对路径读写——原生子代理不自动建树。
- **`write_files` 互斥是并行趟的硬前置**：同一趟里任意两个 pending 任务的 `write_files` 不得重叠（含 gitignored 面与测试文件）；重叠就改分趟或转串行。「反正不同子代理」不是放行理由。
- **共享文件集只服务交接**：交接期守卫只对**共享文件集**放行（清单与边界以入口册「入口三分支与工作树」为单一来源，本文不复述）。它是**守卫的交接模式**，不扩节点白名单：执行期写项目级文件仍按本节点白名单判定。`STATE` / `ROADMAP` 的写入分工见归档册的交接段（由 agent 写，交接脚本不合并这两份）。
- **不加第二层物理防线**：子代理写「别的根」的 state / 协议 / claim / 锁不在守卫的最小保护集（只保护当前判定根）。这条边界由 `write_files` 声明 + handoff 提交子集 + 零提交资格（`noCommit`）+ review / verify 后校验覆盖——**不要**为此再加一层拦截。

### 节点视图三字段（currentNode / stateCurrentNode / routeNode）

`status` 与 `next` 读的是同一份节点视图，但三个字段各说一件事，不能互相替代：

- **currentNode** = **产物推导**的节点（按 `.specs/<change-id>/` 的工件推导出「按文件看现在在哪」；语义逐字未变）；
- **stateCurrentNode** = **state 文件原值**（`.flow-comet/flow-comet-state.json` 里 `currentNode` 的原样读数，由 entry / exit / advance / reenter 写入；语义逐字未变）；
- **routeNode** = **路由视图**（经「进行中保护」/ Fix 受控归位后的节点；常规路径下等于 `next` 的 `NODE:` 行，决定你现在该推进哪个节点）。

三者不一致不是 bug，而是同一事实的三个视角：`ROUTE:` 行给出 `derived=… state=… route=…` 的对账（derived = 产物推导、state = state 原值、route = 路由视图）与下一步动作。**Fix 批次以 `FIX-BATCH` 行与 `next` 的 `NODE` 为准**——归位目标就是你要先跑出口的节点；预检与出口都跑在那个节点上，不要按 `stateCurrentNode` 或 `currentNode` 自行改道。

**Node view: the three fields (currentNode / stateCurrentNode / routeNode)** — `status` and `next` read the same node view, but the three fields say three different things and cannot substitute for each other:

- **currentNode** = artifact-derived (the node derived from the artifacts under `.specs/<change-id>/`, i.e. "where the files say we are"; semantics unchanged);
- **stateCurrentNode** = the raw state-file value (the `currentNode` read verbatim from `.flow-comet/flow-comet-state.json`, written by entry / exit / advance / reenter; semantics unchanged);
- **routeNode** = the routing view (after in-progress protection / controlled Fix-batch rollback; on the regular path it equals the `NODE:` line printed by `next` and decides which node you should advance now).

A mismatch is not a bug but the same fact seen from three angles: the `ROUTE:` line gives the `derived=… state=… route=…` reconciliation (derived = artifact derivation, state = raw state value, route = routing view) plus the next action. **For a Fix batch, trust the `FIX-BATCH` line and the `NODE` printed by `next`** — the rollback target is the node whose exit you must run first; run preflight and exit on that node instead of rerouting by `stateCurrentNode` or `currentNode`.

### 任务范围

execute 节点**只处理 `parallel="false"`（或未标注 parallel）的 pending 任务**。

**归属纪律**：request 会校验任务的并行属性与原始 `currentNode`——串行 pending 任务只归属本节点，并行 pending 任务归属 `subagent-execute`；错误节点的请求会被 BLOCK，并按输出运行 `workflow-state next` 与 `entry <目标节点>` 恢复后再重试。

**TASK 签名校验（C3，execute 期间）**：entry execute 时记录任务集签名（行尾规范化 + 标记属性剥离）；exit 时比对——execute 期间 TASK.md **只允许改开标签的标记属性**（`status` done/pending；时间戳如需记录写在开标签属性如 `completed_at`——签名剥离白名单允许；**禁止写入 action/其他 task 内容**），增删任务/改 action/改边界/改其他内容会在 exit 被 BLOCKED（签名不匹配）。回退修复任务（review/verify 发现缺陷追加）须先经 review 流程追加到 `## Fix 任务` 段，再按下方「修复回路状态机路径」受控归位 execute，并由 entry execute 刷新签名（端到端验证实证：直接注入任务会被签名拦截）。

**任务集已修订 ⇒ 出口报「签名不匹配」时的合法出口**：**不要手改状态**——跑 `workflow-state.mjs replan "<原因>" --authorized-by <来源>` 重校重签（需用户显式授权；**要判定该不该重校、或签名不匹配要处置时读 `../flow-comet/reference/replan.md`**）。

本节点**不直接写实现代码**。所有 pending 任务统一委托 fresh-context 子代理执行（加载 flow-comet-dev + 回传 Return Contract）；委托通道按平台（差异只在谁建树），见下方「并行安全四属性契约」与 `../flow-comet/reference/platform-facts.md`（三平台通道对照表）。

- `parallel="true"` 的 pending 任务由 subagent-execute 节点负责并行委托
- execute 遍历 TASK.md 时，遇到 `parallel="true" status="pending"` 的任务块应**跳过**
- **全 parallel 任务时 execute 不得空退出（除非显式豁免）**：guard 的 exit 校验（evidence 前置 → 串行 pending 检测 → Output Schema 产物）会 BLOCKED——「空退出」默认不可达（实测确认）。正确路径：
  1. 正常流程下 determineNode 的 路由逻辑会**直接路由到 subagent-execute**（无需经过 execute 空退出）——协调者确认 路由逻辑生效（`NODE: subagent-execute`）后直接进入该节点
  2. 若已进入 execute 且确认无串行任务可做：按正常 exit 流程处理（record execute evidence + 满足产物校验），需要豁免越俎代庖检测时用 `record execute '{"parallelTakeoverApproved":true}'` 显式声明；[P] 任务由 execute 完成属越权委托——一律 BLOCKED（同一形态一个判级）
  3. **显式空退出豁免（须显式声明）**：确认全 parallel 无串行可做且无法路由时，用 `record execute '{"emptyExitApproved":true}'` 显式声明后 exit 通过（跳过串行 pending 与产物校验；防规划错误仍默认 BLOCKED——豁免须显式声明；exit 输出 EMPTY-EXIT 审计提示）
- determineNode 路由逻辑会优先检测依赖已满足的 parallel 任务并路由到 subagent-execute；若 determineNode 路由到了 execute，说明当前趟存在需要 execute 处理的串行任务（此时应执行而非空退出——**除非已显式声明空退出豁免** `emptyExitApproved`，见上条第 3 项）——串行消化完成后再次路由，剩余并行任务回到 subagent-execute 的下一趟（多趟循环直至无可并行 pending 且无串行残留）

### 并行安全四属性契约

> **并行安全四属性契约**：契约对象是**四属性**，不是 worktree——`worktree` 只是属性①「写权限」的**实现之一**，不是契约本身；「一律 worktree」的口号已作废（本仓决策：契约对象 = 四属性，worktree 降为实现之一）。三平台在同一判据下平行对等，**唯一差异是「谁建树」**。
>
> | # | 属性 | 含义 | 满足形态 |
> |---|------|------|----------|
> | ① | **写权限** | 每个写者必须有一条被守卫认可的写入通道 | **身份分派**（CC / Codex 载荷含 `agent_id` ⇒ 子代理语义；dsh 桥接以环境变量 `FLOW_COMET_AGENT_DEPTH` 透传正整数身份深度，**并同时注入桥接通道标记 `FLOW_COMET_AGENT_DEPTH_SOURCE`——守卫要求标记与深度同时在场才接受该通道**）——**worktree 只是本属性的实现之一**，不是必须；**最小保护集除外**：身份在场时 `.flow-comet/flow-comet-state.json` 与 `../flow-comet/reference/workflow-protocol.json` 仍受拦（三平台一致 BLOCKED） |
> | ② | **提交隔离** | 提交只含自己 `write_files` 的字面路径 | 提交面 pathspec 纪律五要素（见 Guidance 同名小节） |
> | ③ | **验证隔离** | 同一时刻只有一个写者：全量判据不得与在飞写者并行 | 出口校验锚 = `handoffRequests` 有 request 无对应 `handoffResult` ⇒ 一律 BLOCKED（同一形态一个判级）；全部有 result ⇒ 放行；无证据 ⇒ 零输出（**已撤回的 request 不构成在飞委托**：`workflow-handoff.mjs withdraw <task-id> --by <来源>` 在原记录上留痕 `withdrawnAt` + `withdrawnBy`，已撤回 = 终态、历史不删） |
> | ④ | **集成纪律** | 机制选择 / 顺序 / 审计 / 冲突处置四项均有明文规则 | 集成纪律四要素（见 Guidance 同名小节） |
>
> **写面含 gitignored 面的任务（四属性映射 · 与其他任务同一判据）**：任务 `write_files` 全为 gitignored 字面路径时，四属性的满足方式不变——① **写权限**仍走**身份通道**（载荷 `agent_id` / 环境变量身份深度 ⇒ 子代理语义放行，项目内任意路径可写（含 gitignored）；gitignored 只是路径属性，不是通道差异）；② **提交隔离**走既有 **`noCommit` 资格**（request 按 `.gitignore` 命中记 `noCommit:true` ⇒ 任务零提交，「提交只含自己 `write_files` 的字面路径」由**无提交**满足，不是放宽校验；资格 fail-closed：glob / `..` 越界 / 非 git 仓 / tracked 文件 / 链接逃逸一律不授予，result 时刻按同一判据重验，失败即撤销资格）；③④ 与其他任务同形（同一时刻单写者 + 集成四要素）。**并行 × 零提交**因此合法：任务可标 `parallel="true"` 并被并行委派，出口校验按 request 的 `noCommit` 资格豁免缺 `commitHash`。
> **留痕的边界（诚实声明 · 与 `directOverride` / `completedChecks` / `reentryAuthorization` 同族）**：留痕记录的是「**发生过委派**」，**不是**对执行者身份的物理证明——`handoffRequests` / `handoffResult` 只证明协调者写下过 request 与 result 两条记录，不证明写入确实由子代理完成；与 `completedChecks` 只能记录声明、`directOverride` 只能记录授权、`reentryAuthorization` 只能记录授权源同理。声明与事实不符属流程违规，验收以 transcript 可见的委派触发为准。
>
> **平台事实（三平台通道 · 判级三态 · 实测与边界）**：要判定平台能力（能否并行委派 / 谁建树 / 写通道是什么）或引用判级口径时读 `../flow-comet/reference/platform-facts.md`——三平台通道对照表、判级三态（证实 / 推翻 / 未覆盖）与该次实测的限定边界原文在该文件，本册不复述。

### 提交面 pathspec 纪律（要点 · 带适用条件）

**适用条件（先读）**：本条纪律适用于「**多个写者共享同一工作区**」形态——并发写者同处一个工作树（CC 非 worktree 委托 / Codex 共享工作区 / dsh 进程内子代理）。**各自独立工作区（worktree 等）内的局部 `reset` / `clean` 不在禁令内**；但只要本趟存在**任一**共享工作区的写者，本条即对整个并行趟生效。

要点（五要素 + 并行波次附加两条）：

1. **`git add -- <自己字面路径>`** + **`git commit -m "<消息>" -- <同一路径>`**：逐条字面路径（取自本任务 `write_files`），两步路径集逐字一致——提交只含自己的文件；消息（含尾注）写在 `--` **之前**，写成 `-m` 在 `--` 之后会被当成 pathspec；禁用 `.` / `-A` / `-u` 等宽泛形态。
2. **锁失败重试**：并发提交撞 `index.lock` / `cannot lock ref` ⇒ **失败即重试**，不得因锁失败改用宽泛命令。
3. **禁裸 `add` / `commit -a` / `stash` / `clean` / `reset`**：并发写者共享**同一个索引与工作树**——宽泛命令有**并发索引竞态**（把同伴半成品纳入自己的提交），`stash` / `clean` / `reset` 更会破坏同伴的未提交工作。
4. **并行波次禁用 `git commit --amend`**：共享工作区下 HEAD 会被并行写者推进；确需修正必须**先断言 `git rev-parse HEAD` 等于自己刚提交的哈希**，否则一律改用**新提交追加**。
5. **误改后的自救通道**（第 3 条「禁 `reset`」的定向例外）：断言 HEAD 后 `git reset --soft <自己的父提交>`（**只用 `--soft`**），再以 **pathspec** 重建自己的提交。

> **要判定提交边界、或撞上锁 / 误改要收拾时读 `../flow-comet/reference/commit-discipline.md`**——五要素与并行波次附加两条的完整判据（含实测依据）在该文件。

### 集成纪律（要点）

要点（四要素）：

1. **机制选择**：优先 **`git merge --no-ff`**（保留父子关系、可审计；comet 先例：集成用 `--no-ff`、交付用 `--ff-only`）；冲突难解时**降级 `git cherry-pick` 并强制记因**（审计行写明降级原因）。
2. **顺序（确定性规则）**：先按 `depends_on` 的**拓扑序**（被依赖者先入），同一拓扑层内按 **task id 升序**——**不得依赖书写顺序** / 提交到达顺序 / 完成先后等运行期不确定量。
3. **审计留痕**：每次集成输出一行 `INTEGRATE: <task-id> <commitHash> → <集成提交>`（降级路径记降级原因），映射（task-id → commitHash → 集成提交）记入该趟流程记录（`<task-id>-SUMMARY.md` / handoff evidence 文本字段）；**判级**：审计行是**执行纪律**（review 把关），本节点不声称存在机械门禁校验它。
4. **冲突处置（两类分别动作）**：**机械冲突**（不改用户可见行为）执行者**可自行解决** + 必须跑**合并后验证**并在审计行记因；**语义冲突**（两侧对同一行为 / 契约 / 接口给出不同语义）**必须中止集成并上抛**（记 BLOCKED + 恢复指引，由协调者 / 用户裁决）——不得由执行者自行拍板。

> **要在集成前定规则、或遇冲突 / 降级要判定时读 `../flow-comet/reference/commit-discipline.md`**——四要素的完整判据与 comet 先例在该文件。

### Prerequisites

- `.specs/<change-id>/TASK.md` must exist with at least one `status="pending"` task.
- `.specs/<change-id>/DESIGN.md` or `DESIGN-lite.md` must exist — agent must read section 0 (tech stack) and section 0.5 (architecture alignment).
- `.specs/LESSONS.md` must exist (or be created from template if missing).
- For frontend/UI tasks: `.specs/<change-id>/UI-DESIGN.md` must exist.
- 若当前任务的 `<task-id>-PROGRESS.md`（位于 `.specs/<change>/`；与 Recovery 段及归档期 `*-PROGRESS.md` 扫描同口径）存在，必须先读取"已排除方案"段（R1.6 反重复），确认当前计划不在排除列表中。完成后删除该文件，有用信息迁移至 SUMMARY。
- 委托前按 `../flow-comet/reference/dirty-worktree.md` 检查脏工作树（`.specs/<change-id>/` 未提交工件会触发 entry execute 的 WORKTREE WARN；verify 前为自查建议，无 guard 检查）。

### Steps（subagent 模式 · 协调者流程，统一委托子代理）

对 TASK.md 每个 pending 串行任务，协调者执行：

1. **读 task 块，构造 handoff request**：读 `<task>` XML 块（`action` / `read_files` / `write_files` / `verify` / `done`）。若内容有歧义，停下询问——不要猜。构造 handoff request 内容：task 全文 + DESIGN §0/§0.5 + AC + read/write_files 边界。运行 `node .claude/skills/flow-comet/scripts/workflow-handoff.mjs request <task-id>` 记录。**委托即记 request（机制保证，不是经验之谈）**——`result` 在写盘前校验该任务存在 request 记录：缺失时 **BLOCKED**（state 字节零改写），并给出恢复指引「先照抄下面的命令记录委托（`description` 可省略），再重录 result」——命令形如 `node ".claude/skills/flow-comet/scripts/workflow-handoff.mjs" request T02`（设计形态，安装时脚本根按平台改写；引擎打印的就是带真实路径与任务号的那一行——脚本路径整条加引号，整行可直接执行）。零提交的 result 与只交自身 `<task-id>-SUMMARY.md` 的 result 两种形态同样被拦——该校验先于零提交语义与提交子集校验，那两者都从 request 取范围，因此不存在「先记 result 再补 request」的可行顺序。
2. **委托子代理**：
   **委托顺序（硬顺序）**：先让 request 成功，再启动子代理——同一任务的 `workflow-handoff.mjs request`（步骤 1）与子代理启动是串行两步，禁止把 request 与子代理启动放进同一个并发调用（例如 `Promise.all` 里同时发 request 与 Agent / spawn_agent）。这是执行纪律，不是机制拦截：平台工具层没有可挂的判定点，引擎不会替你排队。**两件事别混**：本条管的是「request 与子代理启动的先后」，它没有挂点；「`result` 需要一条 request」是机制保证——缺 request 的 result 在写盘前被拒（BLOCKED，恢复句见步骤 1）。
   **Delegation order (mandatory)**: a successful request first, then launch the subagent — the `workflow-handoff.mjs request` call and the subagent launch are two sequential steps; never inside one concurrent call (e.g. request plus Agent / spawn_agent in the same `Promise.all`). This is execution discipline, not a mechanism interception: the platform tool layer offers no hook point, so the engine will not queue it for you. **Two different things**: this rule is about the order of the request and the subagent launch, and nothing enforces it; "a result needs a request" is a mechanism guarantee — a result without one is refused before anything is written (it blocks, recovery line in step 1).
   按平台通道委托 fresh-context 子代理（三平台同一身份判据，差异只在谁建树；`isolation: "worktree"` 是属性①的可选实现，非强制——见「并行安全四属性契约」）。handoff prompt 强制协议：子代理用 **Skill 工具**加载 flow-comet-dev 并按 `flow-kit/prompts/4-dev.md` 协议执行（TDD RED/GREEN/REFACTOR、LESSONS 扫描、既有抽象 grep、verify、6 维自查、越界检查、原子 commit `<type>(<scope>): <subject>`（scope 推荐可选：子系统短词；禁 change-id/日期作 scope；任务号放提交正文尾注 Task: <task-id>，change-id 不入标题）），按 `flow-kit/templates/SUMMARY.md` 模板写 `.specs/<change-id>/<task-id>-SUMMARY.md`（标题/首部/段序保真，另补 flow-comet 增量 `## 自检方法` 段），回传 Return Contract（含 commitHash + greenEvidence + completedChecks + selfReview）。**SUMMARY 自引用 hash 注**：提交内容无法包含自身 hash——若子代理 amend 提交,SUMMARY 内记录的 commitHash 为 amend 前值属预期(文件集一致即可,以实际提交对象为准)。
   **提交从属规则**:任务专属的 `<task-id>-SUMMARY.md`(位于 `.specs/<change-id>/`,是 flow-comet 强制产物)允许随任务提交属流程默认豁免——目标仓库的既有规定优先,若目标仓库忽略清单等既有规定拒绝其入库,被拒即为正确行为,严禁 force-add 强加越库提交;委托校验对任务摘要的豁免属于校验宽容度,不是入库指令。
   **提交面 pathspec 纪律（五要素，见 Guidance 同名小节）**：handoff prompt 必须要求子代理用 `git add -- <自己字面路径>` + `git commit -m "<消息>" -- <同一路径>`（消息在 `--` 之前）提交、锁失败重试、禁裸 `add` / `commit -a` / `stash` / `clean` / `reset`（适用条件：**多个写者共享同一工作区**；各自独立工作区内的局部 `reset` / `clean` 不在禁令内）。**集成纪律（四要素，见 Guidance 同名小节）**：协调者集成时优先 `git merge --no-ff`、降级 `cherry-pick` 记因、顺序按 `depends_on` 拓扑序 + 同层 task id 升序、冲突按机械 / 语义两类分别处置。
   **写前读模板（handoff prompt 固定句式）**：prompt 必须写明「开工前先读 <本任务产出物的模板路径>，按其标题 / 首部 / 段序填写，并按本仓登记补写增量段」——模板路径逐任务给出（本节点默认 `flow-kit/templates/SUMMARY.md`）；只写「按模板填写」视为委托前检查未完成，不得发出委托。
3. **记录 handoff result**：子代理回传后，运行 `node .claude/skills/flow-comet/scripts/workflow-handoff.mjs result <task-id> '<JSON>'` 记录（Return Contract 含 commitHash + greenEvidence + completedChecks + selfReview）。
4. **每任务预检（`--preflight` · 只报结构问题）**：子代理回传并记下 `workflow-handoff.mjs result` 之后（direct 模式则在执行者交出 SUMMARY 之后），运行 `node .claude/skills/flow-comet/scripts/workflow-guard.mjs exit execute --preflight` —— 它只跑**结构性门禁**（本节点声明工件的存在性 / SUMMARY 关键段 / 模板保真骨架 / 入口工件骨架〔在场才查〕/ TASK 7 字段〔仅 `plan` 节点生效〕），**不跑**进展类门禁（证据、任务集签名、串行 pending、可委托并行、在飞委托、verify 命令执行），不推进状态、不写 state、也不写模板提示账本。**本家族的预检作用域** = 本节点声明工件的存在性（协议声明的 file 类产物，缺件即 BLOCK，逐项给出路径与模板指针）+ SUMMARY 关键段 + 模板保真骨架 + 入口三件（`CHANGE` / `REQUIREMENT` / `DESIGN`，存在才查）；TASK 7 字段是 plan 出口的判据，对 execute 家族是 no-op，不在本步骤的范围内。**预检通过 = 结构面通过，不代表进展门禁会通过**（推进仍由完整 exit / `--apply` 决定）。价值：在「result 已记、尚未标 done」这个时点就能当场看到该任务 SUMMARY 的缺段 / 结构子段 / 条件段 / 首部字段问题——这正是本步骤存在的通道；不跑预检，这些问题会被更早的进展门禁挡下、攒到节点收尾一起爆。边界：它只报结构问题；**完整 `exit`（不带 `--apply`）仍是节点收尾的全链预演**——会先报进展类问题（串行 pending / 可委托并行 / 证据），预检不替代它。它只读、不写提示账本，因此**缺 H2 段只报类别计数**；结构子段与父段写法建议照常点名。要看被计数的那些段名，请等节点收尾的完整 `exit`（它维护提示账本），或直接按模板逐段对照。
   **Per-task preflight (`--preflight`, structural only)**: after the subagent returns and its result is recorded (in direct mode, after the executor hands over the SUMMARY), run `node .claude/skills/flow-comet/scripts/workflow-guard.mjs exit execute --preflight` — it runs only the structural gates (existence of the node's declared artifacts / SUMMARY key sections / template-fidelity skeleton / intake-artifact skeleton, checked only when present / TASK seven fields, which apply at `plan` alone) and skips the progress gates (evidence, task-set signature, serial pending, delegable parallel tasks, in-flight handoffs, real verify execution); it does not advance, does not write workflow state, and does not write the template hint ledger. **The preflight scope of this family** = the existence of the node's declared file artifacts (a missing one blocks and names each path with its template) + the SUMMARY key sections + the template-fidelity skeleton + the three intake documents (`CHANGE` / `REQUIREMENT` / `DESIGN`, checked only when present); the TASK seven fields belong to the `plan` exit and are a no-op for the execute family, so they are not part of this step. **Passing the preflight means the structural face passes; it does not mean the progress gates will pass** (advancing is still decided by the full exit / `--apply`). Value: the task's SUMMARY defects (missing section / structure subsection / conditional section / header field) surface right away at the point where the result is recorded and the task is not yet marked done — that is exactly the channel this step exists for; without it those defects are blocked by earlier progress gates and pile up at the node exit. Boundary: it reports structural problems only; the **full `exit` without `--apply` remains the node's whole-chain rehearsal** and reports progress-class problems first (serial pending / delegable parallel tasks / evidence) — preflight does not replace it. Because it is read-only and writes no hint ledger, **a missing H2 section is reported as a category count only**; a missing structural subsection, and the advice naming the parent section that should hold it, are still named. For the counted headings, wait for the node's closing full `exit` (which keeps that hint ledger) or compare the document against the template section by section.
5. **验收 SUMMARY，TASK.md 标 done**：确认 SUMMARY 按 `flow-kit/templates/SUMMARY.md` 填写且**模板保真**（标题 `# SUMMARY:` / 首部 4 字段 / 段序一致）、含 `## 自检方法` 与 `## LESSONS 扫描` 两个增量段（前者声明 brooks-review / cache-brooks / builtin-quickcheck 三值之一）、verify 输出真实、6 维自查与越界检查有实质内容；通过后在 TASK.md 将任务标 `status="done"` 并加时间戳。
6. **下一个 pending 任务**：重复步骤 1-5。

> 原 Steps 的 TDD / LESSONS / verify / 6 维自查 / 越界检查 / commit 协议**移入 handoff prompt 作为子代理的强制协议**，协调者不亲自执行。
> **Return Contract 非代码任务**：纯文档 / 纯配置任务子代理回传时，`greenEvidence` 与 `redEvidence` 均允许 `{"command":"N/A (non-code task)","output":"..."}` 形态（command 字段存在即可通过 W1-D 校验；redEvidence 缺失仍会被 W1-D 拦截，因此必须显式提供此形态而非省略字段）。
> **Return Contract 的 completedChecks 统一契约**：子代理回传的 `completedChecks` 必须包含 `required-skill:subagent-execute.flow-comet-dev`——execute（串行委托）与 subagent-execute（并行委托）的 handoff 统一记录在 subagent-execute 证据库（共用证据库语义），guard 的 W1-D 对全部委托结果统一校验该契约。取值与节点自证命名（本节点自身证据用的 `required-skill:execute.flow-comet-dev`，见 Required Skill Calls）无关。**格式要求**：`completedChecks` 必须是**字符串数组**（如 `["required-skill:subagent-execute.flow-comet-dev"]`）——对象数组（如 `[{id, status}]`）会被 guard 的严格比较判"缺"→ exit BLOCKED。示例：
>
> - 正确：`"completedChecks": ["required-skill:subagent-execute.flow-comet-dev"]`
> - 错误：`"completedChecks": ["required-skill:execute.flow-comet-dev"]` —— 按 execute 域命名会被 W1-D 拦截（exit BLOCKED），子代理必须回传统一契约值
> - 错误：`"completedChecks": [{"id": "required-skill:subagent-execute.flow-comet-dev", "status": "done"}]` —— 对象数组会被严格比较判"缺"（必须为字符串数组）
> **Return Contract 的 skillToolFallback 声明**：子代理会话不具备 Skill 工具时，必须并排回传 `skillToolFallback` 声明降级替代形态（如 `file-read`）——该字段是**声明、不是物理证明**（回执只能记录声明，读 SKILL.md 与真实 Skill 注入在机器可读证据上不可区分）；只有 `required-skill` 标记而无降级声明视为不实声明，orchestrator 不得记录 result；具备 Skill 工具时不得回传该字段。

The full dev protocol, templates, and constraints are in:
- `flow-kit/prompts/4-dev.md` (DEV phase) — handoff prompt 的子代理强制协议（不再以“参照前一产物”转述——子代理必须显式按此协议执行并加载 flow-comet-dev）
- `flow-kit/templates/SUMMARY.md` (SUMMARY template) — 每份 `<task-id>-SUMMARY.md` 的填写模板（标题/首部/段序保真，另补 `## 自检方法` 段）

### Completion reasoning

This node is truly done when:
- All tasks in TASK.md have `status="done"`.
- Every done task has a corresponding `<task-id>-SUMMARY.md` in `.specs/<change-id>/`.
- Every SUMMARY.md is template-faithful (title `# SUMMARY:`, header fields, section order — per `flow-kit/templates/SUMMARY.md`, plus the `## 自检方法` section) and contains: verify output (real, not fabricated), 6-dimension self-check, and boundary check.
- No REQUIREMENT.md or DESIGN.md has been modified during execution.
- No out-of-boundary files have been changed without explicit approval.

### Red flags

- **Agent thought**: "I'll write the code first, then grep for existing abstractions." **Actual risk**: Writing code without grepping first (R6.4 violation) leads to duplicate implementations. Must grep BEFORE writing.
- **Agent thought**: "LESSONS scan is optional for simple tasks." **Actual risk**: Skipping LESSONS scan (R1.8 violation) means repeating known failures. Even simple tasks can hit documented pitfalls.
- **Agent thought**: "verify passed in my head, marking done." **Actual risk**: Marking done without running verify (R2.4 violation) means untested code enters review. Must paste real output.
- **Agent thought**: "I see a bug in an adjacent file, let me fix it along the way." **Actual risk**: "Fixing along the way" without a new task or CHANGE violates R7.1 (scope control). Must stop and create a new task or CHANGE.
- **Agent thought**: "This task is taking long, let me skip the self-review." **Actual risk**: Skipping self-review defers quality issues to the review node, where they become Critical items requiring fix tasks. Better to catch early.
- **Agent thought**: "这个 parallel 任务小，我顺手在主会话做了。" **Actual risk**: 违反并行委托设计——subagent-execute 节点被静默跳过，丢失并行隔离与 write_files 冲突防护；且 execute 出口的 all-tasks-done 校验会 BLOCKED（parallel 无 handoffResult）。parallel="true" 任务只能由 subagent-execute 委托。
- **Agent thought**: "同时发 request 和启动子代理，省一个来回。" **Actual risk**: 先让 request 成功，再启动子代理——禁止把 request 与子代理启动放进同一个并发调用（例如 `Promise.all`）；这是执行纪律，不是机制拦截（平台层没有挂点，引擎不替你排队）。与它相邻的另一件事已是机制保证：`result` 在写盘前校验该任务有 request 记录，缺失即 BLOCKED 并给出补 request 的恢复句。The order is mandatory: **a successful request first, then launch the subagent**, **never inside one concurrent call**; this is **execution discipline, not a mechanism interception** — the platform tool layer has no hook point to enforce it.

## 修复回路状态机路径

review / verify 发现缺陷后的修复**必须回到 `execute` 节点生命周期内完成**，禁止驻留源节点「顺手修完」；路径要点（`<源节点>` = review 或 verify）：

1. **追加 Fix 任务**：写进 `.specs/<change-id>/TASK.md` 的 `## Fix 任务` 段（完整任务字段），**禁止文件尾追加**；任务集修订必须在 `entry` 之前完成。
2. **受控归位 execute**：`workflow-state next`（或 `workflow-guard entry execute`）⇒ 引擎把当前节点受控归位为 `execute`（`currentNode=execute`）并输出 `FIX-BATCH` 审计行（`next` 同时输出 `NODE: execute`）；用 `status` 确认 `stateCurrentNode` 已是 `execute` 再开工，未归位不得硬开工。
3. **执行修复 + 跑 execute 四类出口**：按节点生命周期完成全部 Fix 任务（委托 / 直写规则不变）→ `record execute` → `exit execute --apply`——**全任务 done / 逐任务 SUMMARY 完备 / 6 维自查 + 自检方法声明 / 任务集签名一致**，任一缺失即 BLOCKED 并给恢复指引；`entry execute` 刷新并锁定追加后的任务集（**归位后不得再增删任务或改任务内容**）；通过后引擎在二次完成时把当前节点推回源节点。
4. **审计行三态**：真实 Fix 回炉保留 `FIX-BATCH: 回源节点 <源节点>`；正常多趟收尾（签名全等且无 Fix 标记）输出中性 `RETURN: 回源节点 <源节点>`；旧 state 缺闭合 / 修复证据输出 `RETURN: …（旧 state 缺闭合/修复证据，未分类）`——分类只改审计行文本，路由与 state 写入零变化（`RETURN:` 是审计行前缀，与子代理的 Return Contract 无关）。
5. **回源节点跑出口**：回到源节点后 `next` 应输出 `NODE: review` / `NODE: verify`（不因产物已存在而跳过），随后 `entry <源节点>` → `exit <源节点> --apply`；通过后继续正常路由（必要时进入下一轮 Fix 闭环）。
6. **禁止绕过**：不归位、顺手改完直接跑源节点 exit 收场、或手改 `.flow-comet/flow-comet-state.json` 一律 BLOCKED——不得用跳过归位 / 出口门禁的手段替代本路径。

> **要判定该不该开修复回路、要受控归位或受控重入、核对归档侧重入边界时读 `../flow-comet/reference/fix-loop.md`**——上述 6 步的完整判据 + 受控重入完整规格（archive 源：`workflow-state.mjs reenter <target> --authorized-by <source> --reason <text>`，每次需用户显式授权、每 change 上限 3 轮、自动落 state 备份、打印 `REENTRY` 审计行）+ 归档侧边界原文在该文件。

## Entry Check

```bash
node .claude/skills/flow-comet/scripts/workflow-guard.mjs entry execute
```

## Skill Implementation

Load `flow-comet-execute` for this Node. Operation: `require`.

The execute node loads `flow-comet-dev` for each task execution. It iterates through all pending tasks in TASK.md, applying the full dev protocol: TDD, LESSONS scan, existing abstraction grep, self-review (brooks-lint or 6-dimension quick check), diff boundary verification, and atomic commits. Each task produces a SUMMARY.md and is marked done in TASK.md.

## Required Skill Calls

| Skill | Enforcement | Reason |
|-------|-------------|--------|
| `flow-comet-dev` | Required for each task execution | Provides TDD protocol, LESSONS scan, 6-dimension self-check, diff boundary rules, schema migration, breaking change protocol |

Load `flow-comet-dev` during this Node and record completed check `required-skill:execute.flow-comet-dev`. Reason: TDD + 6 维自查 + R4.5 + R4.6

**加载声明（阶段层 · 双步硬规则）**：本节点技能已由入口路由经 Skill 工具加载（你正在阅读的就是它）；本节点 Required Skill Calls 的加载与声明同样不可跳过：

1. **用 Skill 工具加载** `flow-comet-dev`（本节点 Required Skill Call）。**不得跳过**——只读取 SKILL.md 文件不叫加载；真正让 flow-comet-dev 指令生效的是 Skill 工具把它注入本次会话。委托子代理时，子代理同样必须用 Skill 工具加载 flow-comet-dev（按 `flow-kit/prompts/4-dev.md` 协议执行）。
2. 加载完成后**立即**运行声明命令（节点退出与证据记录会核对声明标记；声明如实记录加载动作，不等于产出证明）。`--templates` 声明本节点该读的产出物模板（execute → `SUMMARY.md`）：

```bash
node .claude/skills/flow-comet/scripts/workflow-state.mjs skill-load execute flow-comet-dev --prompt flow-kit/prompts/4-dev.md --templates SUMMARY.md
```

> **跑 skill-load 声明命令 ≠ 加载**：声明只把“哪次会话加载了哪个 skill、按哪份协议工作”写进状态供 exit/record 核对；真正加载只有第 1 步的 Skill 工具能做到。

## Augmentations

This Node has no declared augmentations.

## Output Schemas

Schema: `flowkit.execution.v1`

| Schema ID | Artifact Kind | Required | Path |
|-----------|--------------|----------|------|
| `task-summaries` | file | yes | `.specs/<change-id>/*-SUMMARY.md` (one per task) |
| `task-plan-updated` | file | yes | `.specs/<change-id>/TASK.md` (status="done" for all) |

Evidence: `implementation-summary` (required)

## Evidence Record

```bash
node .claude/skills/flow-comet/scripts/workflow-state.mjs record execute '{"summary":"All N tasks completed, each with SUMMARY.md and verify output"}'
```

## Guardrails

| Guardrail ID | Label | Validation Type |
|--------------|-------|-----------------|
| `build-evidence` | At least one SUMMARY.md produced | artifact-exists |
| `all-tasks-done` | All tasks in TASK.md have status="done"（pending 串行任务 → BLOCKED）；done 任务须有对应 SUMMARY（一律 BLOCKED，同一形态一个判级） | content-check |
| `verify-output-real` | Every SUMMARY.md has verify output (not fabricated) | 结构级（guard 强制：`## verify 输出` 段在场且正文非空，骨架校验同批拦截）；输出是否真实由 review 把关（伪造不可机检） |
| `no-design-changes` | REQUIREMENT.md and DESIGN.md not modified | 执行纪律（review 把关），guard 不校验 |
| `self-check-method` | Every SUMMARY.md declares `## 自检方法`（brooks-review / cache-brooks / builtin-quickcheck） | W1-B 段级校验 |

## Exit Check

```bash
node .claude/skills/flow-comet/scripts/workflow-guard.mjs exit execute --apply
```

After exit, run `node .claude/skills/flow-comet/scripts/workflow-state.mjs next` to get the next node.

If the script prints `SKILL: flow-comet-subagent-execute`, load that Skill next.

## Recovery

1. Re-run entry check to confirm workflow state.
2. Read `.specs/<change-id>/TASK.md` — find first `status="pending"` task.
3. Read any existing `<task-id>-SUMMARY.md` files to confirm completed progress.
4. Check for `<task-id>-PROGRESS.md` files — if found, read "excluded solutions" section to avoid repeating failures (R1.6).
5. Resume from the first pending task. Do not repeat completed tasks.
6. If a PROGRESS.md exists for the current task, delete it after completion and migrate useful info to SUMMARY.md.
