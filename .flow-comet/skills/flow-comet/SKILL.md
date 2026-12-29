---
name: flow-comet
description: "Use when the user wants the flow-comet managed workflow for flow-kit 9 阶段工作流的 workflow-kernel 实现。工件直接读写 .specs/, explicitly invokes /flow-comet, or persisted workflow state identifies one unambiguous active run. Route through this entry Skill; do not invoke its internal Node Skills directly."
---

<!-- 手写区详细协议见 reference/entry-detail.md（可选阅读） -->

# flow-comet

## 协议覆盖声明（phase-gated · 上游 vendored 只读基准）

**上游只读基准**：`flow-kit/prompts/**` 与 `flow-kit/templates/**` 是随包引入的上游 vendored 基准，本仓**只读引用、不修改**；下列是本仓有意的方向修正，逐条可审计。

**不采用（逐条点名）**：① flow-kit 设计原则里的「artifact-first，不是 phase-gated（阶段可压缩、可回炉）」——本仓是 **phase-gated**：8 节点 entry/exit 门 + 节点顺序门，`currentNode` 不匹配即 BLOCKED；② 上游各 prompt 的段表只作内容指引、不作段形来源——`flow-kit/prompts/0-change.md` 的 CHANGE 自检 5 段清单、`flow-kit/prompts/2-design.md` 的 §3 / §4 编号（与模板的 3 / 4 / 5 互换）、`flow-kit/prompts/5-test.md` 的 H3 编号（与模板 H3 错位）一律不采用。

**沿用上游**：工件优先级（`.specs/<change-id>/` 是唯一进度真相，可回炉重进）与各阶段的内容协议（反问 / 决策清单 / 5 轮金字塔 / LESSONS 提名）全部沿用；段名、段序与结构子段以 `flow-kit/templates/**` 加 `reference/artifact-templates.json` 为唯一来源。

**阶段门是工件门的加强，不是替代**：工件仍是唯一真相，阶段门只把「缺工件」从「事后发现」提前到「出口拦截」——不能拿阶段门替代工件本身。

**以本节为准**：本节的 phase-gated 反转全局生效；其余覆盖项按各自小节划定适用面，节点册与技能册另有覆盖声明的，以该册声明为准。

## 入口三分支与工作树（先决定在哪跑）

入口那句话先决定 change 在**哪个根**里跑——节点检测在根确定之后才开始。三组路径互不等价：**会话根**（平台给会话的项目根）· **命令 cwd**（本次工具的实际工作目录）· **change 根**（该 change 的 state + 工件 + 代码所在目录）。**会话根不作权威**；权威是会话目标 change 所在的那个根（`state.activeChange` 命中目标 change 的根）。

| 用户怎么说 | 判定条件 | 动作 |
|---|---|---|
| `/flow-comet 使用worktree来实现需求：…` | 明确要树 | 建树；状态与工件都在树里，阶段 1 命令 cwd = 树 |
| `/flow-comet 实现需求：…` | 主仓**忙**：`state.activeChange` 非空且 `status !== 'completed'` | **问一次**是否用树（结构化提问工具；当前版本没有就退回文本提问 + 内联确认）。问不到就停——不默认并入主仓正在跑的那条线 |
| `/flow-comet 实现需求：…` | 主仓**空闲**：无 `activeChange` 或已完成 | 在主仓跑，不建树 |

- **未点名目标 change（如裸 `/flow-comet`）**：用户没点名 change、上下文也定不出目标 change 时（主仓正在跑的 `activeChange` **不算**已确定的目标 change），**问一次**要跑哪个 change——结构化提问工具；当前版本没有就退回文本提问 + 内联确认；问不到就停，**绝不默认主仓正在跑的 `activeChange`**（不进 `entry`、不加载节点技能、不写 state / 工件）；非交互会话按「用户决策」分类把该决策报告为未决并停下，不替用户选择。

**先判「会话是不是开在树里」，再套上表**：上表三行与上一条「未点名目标 change」规则判的是**主仓会话**的入口；会话根或命令 cwd 落在树根里（`<平台目录>/worktrees/<change-id>`）就是**树内会话**，不套这三行——尤其「未带 + 主仓空闲 → 在主仓跑」对树内会话是误判（树里跑的不是主仓那条线）。树内会话按**树自己的 state** 收口：

- **树里已有 state** → 用其 `activeChange` 定目标 change（一棵树一个 change），不再问一次。
- **`activeChange` 为空、或状态已完成** → **停 / 问一次**（按下面「用户决策」分类），不当成有 change、不接着往下推。
- **树里还没有 state**（建树后、`init` 前）→ **停**：由**主仓会话**按本节下文（先定 change-id、再建树、最后在树根里 `init`）推进；树内会话**不在树里从头 init**、不自选 change-id、也不猜一个 change 接着跑。

**change-id 先于建树**：先定 change-id，再建树，最后在**树根**里 `init`。澄清可以发生在 `init` 之前甚至 `open` 之内（澄清阶段不依赖树）；树建好后状态与工件都落在树里，主仓不写这个 change 的 state。

**建树用脚本，不手工 `git worktree add`**：

```bash
node .claude/skills/flow-comet/scripts/change-tree.mjs create <change-id> [--branch-prefix <prefix>] [--base <branch>]
```

一次做完：`git worktree add -b <前缀><change-id>`（平台路径 CC `.claude/worktrees/<change-id>` · dsh `.dsh/worktrees/<change-id>` · Codex `.agents/worktrees/<change-id>`，从项目默认分支起；前缀与 `init --branch-prefix` **取自同一算法**）· 铺平台安装面（技能树 + hook + 协议 + 模板 + rules / AGENTS.md；缺一即停，不静默降级成裸树）· 首扫被忽略的面生成两列种子清单 `.flow-comet/change-seed-list.json`（只带进 / 带进并带回）并按清单复制 · 留种子快照 `.specs/<change-id>/.seed/`。**新建时路径或分支已存在 → 停**（不覆盖残留）；恢复既有 change 用既有树 / 分支、不重建；**已在主仓开始的 change 不迁移**（要树请新开 change）。

**`STOP: seed-unconfirmed` 必须先向用户确认种子清单**：`change-tree.mjs create` 因 `seed-unconfirmed` 停下时（首次建树的两列候选，或清单与当前被忽略面对不上），先把候选清单展示给用户——两列 `only-in`（只带进）与 `in-and-back`（带进并带回），差异形态另列新增 / 消失——取得用户**明确确认**后才可带 `--resume --confirm-seed` 重跑；**不得自行加 `--confirm-seed`**。非交互会话不自行确认——把候选报告为未决并停下（按「用户决策」分类）。

**阶段 1（cwd = 树，跑 open…archive）**——建树输出已给出可照抄的三行（树根、树内脚本与同源前缀、入口声明）：

```text
cd "<树>"
node "<树>/.claude/skills/flow-comet/scripts/workflow-state.mjs" init <change-id> --branch-prefix <前缀>
# claim <change-id> --root "<树>"
```

第三行是**注释行**，要随那条 Bash 调用一起执行（写在同一段命令里），不是让你把这一行粘贴进回复。

- **引擎命令一律在树根执行，用树内副本 + 树内协议**。「主仓引擎 + 主仓协议 + 树的 runRoot」会因协议不在根内 fail-closed——协议必须在判定根内。
- **`init --branch-prefix` 与建树前缀同源**：建树脚本直接把它写进输出，所以 `init` 不会另建第二条分支，归档分支门与 PR 前缀也不会跟着漂。
- **入口 claim marker**：`claim <change> --root <绝对根>` 是「本会话的目标 change + 当前允许写根」的声明（建树输出打印的就是这一行）。**它必须随一次真实工具调用携带**——写成 Bash 命令里的注释行（例：`# claim <change> --root "<树>"`，与命令一起执行）；**写进回复文本不算**：hook 只看工具载荷，读不到回复，粘贴进对话的那行既不会落盘也不会被判定。守卫从命令文本读到声明就写**会话根**的 `.flow-comet/claims/<session-id>.json`（键是载荷里的 session id；载荷没有 session id 时守卫停下，不猜一个），并在**同一次调用**里用刚写的事实判后面的写入——声明与写入写在同一行命令里时，声明立即生效。claim 不是锁，也不进 state——**引擎不读 claim**，它只服务守卫的跨根判据（写入目标根 ≠ claim.root → 根外）。`--root` 必须是绝对路径：阶段 1 = 树、阶段 2 = 主仓；缺 session id / 相对根 / 与本会话已有 claim 的 change 冲突时守卫停下并给可照抄的恢复行。
- **树里第一次 `init` 不会因种子快照触发同 id `WARN`**：`.specs/<change-id>/.seed/` 只是建树起点，不是已有进度——init 的同 id 判据排除仅含 `.seed` 的目录；只有目录里已有真实工件或 `activeChange` 已是该 change（重跑会重置进度）才会提示 WARN。不要为了任何提示去删种子快照。

**阶段 2（cwd = 主仓，做交接）**——树里归档通过 KI 门后回主仓交接：两个 marker 与入口 marker 同一纪律（**随真实工具调用携带**，推荐写成 Bash 命令里的注释行；写进回复文本不算）：`handover begin --root <交接目标根>`（阶段 2 = 主仓）把会话 claim 改为 `phase=handover` / `root=交接目标根`，并把**交接锁落在交接目标根**；`handover end --root <同一根>` 清锁清 claim。交接的 change **取自本会话已有 claim**（命令行不再写一次 change）：没有 claim 时守卫停下，要求先声明入口 marker。把归档与项目级记录真正搬回主仓的是归档册的 `change-handback.mjs`——两件事，别混：

- 锁是互斥资源：交接期只放行**共享文件集**（可读版：`CONTEXT` / `LESSONS` / 双语 `CHANGELOG` / `docs/` / `.specs/archive/` / `.specs/adr/` / `.specs/backups/` / `STATE` / `ROADMAP`，加种子清单「带进并带回」列与树里新建的长期文件；项目根与 `.specs/` 两种既有布局都算；精确清单以实现 `SHARED_FILE_FACE` 与引擎打印的 `HANDOVER:` 行为准）；主仓上并行的另一个会话写同一批共享文件会被拦，它写自己的 change 目录 / state / 源码照常放行。
- 锁 30 分钟**无活动**过期后可接管（持有者每次命中锁续期，所以同一会话随时可继续 / 收尾，长交接不会自己过期；`pid` 只作诊断，不判活——写锁的是每次调用新起的临时 hook 进程）；`handover end` 清锁清 claim。拿不到锁就停，等对方 `end`，或它 30 分钟无活动后由本会话 `handover begin` 接管——不并发交接。
- **节点白名单不因交接加宽**：共享集只服务守卫的交接模式，各节点的写入白名单照旧按节点判定。

**本节边界（每条都是判据，不是省略）**：不做 shell `cd` 解析器（CC / Codex 主仓 Bash 里 `cd` 后跟相对路径写入是已受理的边界）；不做任务级工作树；不做换 change 机制（换 change 只能开新会话）；不检查、不强制、不代改 `.gitignore`；不把 claim 扩成通用绑定层、不写新 state 字段；跨根写别的根的 state / 协议 / claim / 锁不在守卫的最小保护集（只保护当前判定根）——由 `write_files` 声明 + handoff 提交子集 + review / verify 后校验覆盖，**不加第二层物理防线**。

## Decision Core

### 自动节点检测

**Step 0：确定当前节点与意图**

0. **先定根**：按「入口三分支与工作树」判定本会话跑在树里还是主仓——**先判会话是不是开在树里**（会话根或命令 cwd 在树根里 → 树）：在树里 → 按树自己的 state 收口（已有 state → 用其 `activeChange`；`activeChange` 为空或已完成 → 停 / 问一次；树里还没有 state → 停，由主仓会话完成 `init`，不在树里从头 init）；不在树里才套主仓三分支（未点名目标 change 且定不出目标 → 问一次 / 停，绝不默认主仓正在跑的 `activeChange`；带 `使用worktree` → 树；未带 + 主仓忙 → 问一次；未带 + 空闲 → 主仓）。根定了，后面的节点检测才有对象。

1. 检查 workflow protocol 的有序 Node 列表（open→design→plan→execute→subagent-execute→review→verify→archive）。
2. 运行 `node .claude/skills/flow-comet/scripts/workflow-state.mjs status` 确认检测到的节点。
3. 若脚本输出与文件产物冲突（如脚本说 execute 但 TASK.md 不存在），以文件为准，先纠正状态再继续。
4. 若用户描述的工作明显属于更后面的 Node（如"验证结果"但 design 尚未完成），暂停并说明前序 Node 必须先完成。
5. 若用户描述的工作属于已标记完成的更早 Node，视为纠正——重置该 Node 的完成状态并重新进入。

**Step 1：flow-kit 产物门禁**

| 目标节点 | 必须已有的上游工件 | 缺失时动作 |
|---------|-----------------|-----------|
| open | 无 | 直接进入 |
| design | CHANGE.md + REQUIREMENT.md | 回 open 补齐 |
| plan | DESIGN.md（或 DESIGN-lite.md） | 回 design 补齐 |
| execute | TASK.md | 回 plan 补齐 |
| subagent-execute | TASK.md（含 parallel=true pending 任务） | 回 execute 串行执行 |
| review | 所有 task status="done" | 回 execute 补齐 |
| verify | REVIEW.md | 回 review 补齐 |
| archive | UAT.md | 回 verify 补齐 |

**Step 2：读取下一个节点**

运行 `node .claude/skills/flow-comet/scripts/workflow-state.mjs next`。若返回的 NODE 与 Step 0 产物检测不一致，以产物为准。

### Resume 规则

- 每次上下文恢复，重新执行 Step 0 和 Step 2。不信任对话历史。
- 产物文件（`.specs/<id>/`）是唯一真相源。脚本状态只是加速器。
- 若状态显示某 Node 已完成但预期 artifact 缺失，视为未完成并重新进入。
- 若用户在某个 Node 中途恢复但话题变了，确认是继续当前 Node 还是开始新的。

### 决策分类与决策点

先分类再行动：

| 分类 | 定义 | 处理 |
|------|------|------|
| 用户决策 | ≥2 个会改变范围/行为/风险/不可逆结果的合法选项 | dsh 用 ask_user_question、Claude Code 用 AskUserQuestion、Codex 用 ask_user_question——当前版本没有该工具时退回文本提问 + 内联确认；非交互会话：不提问、把该决策点显式报告为未决并停下（不替用户选择）；相邻选择合并为一个问题，不重问已持久化选择 |
| 自动处理 | 唯一安全下一步 | 直接执行并汇报，不许制造确认 |
| 停止条件 | guard 失败 / 缺依赖 / 状态损坏 | 报告阻塞与恢复条件，无合法动作时才升级为用户决策 |
| 手动交接 | `NEXT: manual`（若有） | 不是用户决策，直接继续 |

**决策点分布（挂到四分类下 · 逐节点作者化的完整清单见 `reference/decision-points.md`）**：**用户决策**集中在六个相位——open（主题 / 范围澄清）· design（技术栈选型）· execute（破坏性变更 R4.6 / Schema 迁移 R4.5 / 切 direct 模式并记录 `directOverride`）· review（Critical 项处置 / `[升级]` 三选一：要求修复 · 接受延期 · 接受不修 + 理由）· verify（UAT 第 4 次失败，机器计数 `verifyFailures`）· archive（归档 / PR approve / 已知限制逐条裁决 / 搬目录前逐条展示并确认）；归档收尾按项目既有流程（PR 或本地合并；本地合并前仍等用户确认）；交接本身不做分支操作；**自动处理**＝唯一安全下一步直接执行（flow-kit 反问协议要求确认时按 flow-kit 规则暂停等待）；**停止条件**＝guard 失败先自动诊断并执行唯一安全修复，缺依赖或状态损坏时报阻塞与恢复条件，只有恢复方式存在多个合法选项时才升级为用户决策。

> **当你遇到四分类里的「用户决策」、不确定该不该停下来问时读 `reference/decision-points.md`**（按节点作者化的确认点清单 + 机制性决策点，逐条给出触发条件与处置）。

### Red Flags

| Agent 想法 | 实际风险 |
|-----------|---------|
| "这是小改动，不用走完整流程" | 可走最短路径但不能跳过阶段门禁 |
| "REQUIREMENT 可以跳过，直接写代码" | R2.2：没有 REQUIREMENT 不能进 DESIGN |
| "verify 通过了所以可以归档" | 还要检查 REVIEW.md 的 Critical 项是否全部处理 |
| "上下文恢复后从上次对话继续" | 始终重新读取状态和产物文件，对话记忆不可靠 |
| "LESSONS.md 不用扫" | R1.8：每个 DEV 任务必须扫描 |
| "测试从实现派生就行" | R5.1：测试必须从 AC 派生 |
| "guard 失败了，让用户决定" | 先自动诊断并执行唯一安全修复；无合法动作时才报告停止条件 |
| "跳过 entry 直接 exit,反正没检查" | 未 entry 直接 exit → BLOCKED(进入检查不可跳过——单一判级，没有放宽侧) |
| "SUMMARY 不写,任务先标 done" | done 任务缺 SUMMARY → BLOCKED(产物完整性强制——单一判级) |
| "subagent-execute 阶段，我直接改源码更快" | 协调者禁令：subagent-execute 阶段主会话禁止写源码（hook 白名单只允许 .specs/，Write/Edit 与 Bash 写命令均物理拦截），必须委托子代理——委托走**身份通道**（三平台同一判据），worktree 只是「① 写权限」的实现之一，不是委托前提 |
| "用户要健康检查 / 同步架构，我给他新开一个 change" | 三条侧命令（evolve / health / context-scan）**不进 8 节点流程**——它们不路由、不 entry/exit、不写节点证据；按下方「侧命令」小节的命令面直接执行即可 |

## 侧命令（横向命令 · 不进 8 节点流程）

随包分发的三条**侧命令**不属于 8 节点流程：不参与节点路由，不被 `entry` / `exit` 门禁校验，也不会在流程里自动触发——一律由用户**显式调用**，涉及写入的动作要**人工逐项确认**。**上游对应物（只读基准，不修改）**：`flow-kit/prompts/{A-evolve,M-health,I-intel-scan}.md`——三条命令均已按本仓语义**显式覆盖**上游表述。**以下上游语义不采用**：① 把三条命令当作流程内的节点或自动触发项（上游各自成篇、不声明与 8 节点的关系）→ 本仓一律**显式调用**：不路由、不 `entry` / `exit`、不写节点证据；② 把三条命令的语义细则抄进入口册（同一口径两处表达）→ 本仓只在入口留**指针**，细则以各自技能册的「覆盖声明」为单一表达。**冲突处以各自技能册的「覆盖声明」与引擎实现为准**。用户表达下列意图时，**不要** `init` 新建 change、**不要** `entry` / `exit` 任何节点，直接加载对应技能并按其协议执行：

| 命令 | 触发词（用户怎么说） | 用途 | 落盘产物 | 技能 |
|------|---------------------|------|---------|---------|
| `evolve` | 同步架构 / 整理沉淀 / evolve / 同步 CONTEXT | 扫归档 change 设计文档的架构沉淀段（`§9`）→ 候选清单 → **逐项** review 后 patch 项目级文档 | `.specs/evolve/<日期>-EVOLVE.md` | `flow-comet-evolve` |
| `health` | 健康检查 / health / 体检 / 技术债扫描 / 巡检 / 代码库健康度 | 确定性收集器出一份体检报告（代码体检工具在场时并入其 4 维结果并标注来源，缺席则显式降级声明） | `.specs/health/<日期>-HEALTH.md` | `flow-comet-health` |
| `context-scan` | 重扫上下文 / 刷新 CONTEXT / context-scan | 重跑上下文探测 → 与上次基线逐项比对（新增 / 消失 / 变更）→ 更新扫描时间 | `.specs/context-scan/<日期>-SCAN.md` | 无独立技能，按下方命令面直接执行 |

命令面（路径随安装平台替换——见「Scripts」小节的平台化说明；`--root` 缺省为当前目录）：

```bash
node .claude/skills/flow-comet/scripts/evolve.mjs scan [--root <项目根>]
node .claude/skills/flow-comet/scripts/evolve.mjs apply <候选 id> [<候选 id> ...] [--root <项目根>] [--scanner <执行工具>]
node .claude/skills/flow-comet/scripts/health.mjs [--root <项目根>] [--stdout]
node .claude/skills/flow-comet/scripts/context-scan.mjs [--root <项目根>] [--stdout]
```

**共同边界**：

- **只读优先**：任何写入都要显式参数或显式确认；侧命令不改业务代码，也不改 hook 判定语义。
- **不进 change 生命周期**：不写 `currentNode` / `completedNodes` / 节点证据，不替代任何节点产出。`evolve` 落 `last_evolve_at`、`context-scan` 落 `last_intel_scan`，两者都是**项目级元数据**，不是流程进展。
- **人工确认不可跳过**：`evolve` 的候选必须逐条 review 后才 `apply`，禁止一次性整批写入；`health` 只出报告与建议，是否立项由用户决定，它自己不开 change。
- **到期提示**：`node .claude/skills/flow-comet/scripts/workflow-state.mjs status` 在 `last_evolve_at` 距今 > 60 天，或该时刻之后新增 ≥ 5 个带 `§9` 的归档 change 时，输出一行 `EVOLVE-DUE:`（含上次沉淀时间与「建议显式调用 evolve」指引）；未达阈值**零输出**（从未跑过 evolve、无该字段的项目同样不提示）。提示只是提醒——不自动加载也不自动执行 `evolve`，是否同步由用户决定。
- **时间纪律（侧命令的产物与判断同一口径）**：人可见时间戳一律**本地时间 + 显式偏移**（`YYYY-MM-DDTHH:mm:ss±HH:mm`；生成走 `time-utils.mjs` 单一权威，禁裸 `new Date()` 拼接）；时间**比较一律 `Date.parse` 差值**（兼容历史 `Z` 形态，禁字符串字典序、禁目测字形）；**判活与判时以文件 mtime 或 git 时间为准，`date` 与代理注册表不作基准**（归档窗口另取归档目录名的日期前缀）。这三条已写入**验证阶梯**的「环境 / 过程纪律」条，侧命令的报告、基线与到期判定都按它执行。

## Workflow Nodes

| 节点 | Kind | 职责 | Output Schema |
|------|------|------|---------------|
| open | control | CHANGE 反问 + REQUIREMENT 需求 | flowkit.intake.v1 |
| design | control | 技术决策 + ADR | flowkit.design.v1 |
| plan | control | 拆原子任务 | flowkit.plan.v1 |
| execute | control | TDD 开发 + 自查（串行） | flowkit.execution.v1 |
| subagent-execute | handoff | [P] 并行任务委托 | flowkit.handoff.v1 |
| review | control | 4 轮审查 | flowkit.review.v1 |
| verify | control | 集成验证 + UAT | flowkit.verify.v1 |
| archive | control | 归档 + LESSONS | flowkit.archive.v1 |

> **归档顺序（证据先于不可逆）**：`entry → 声明 → 记录 → 搬目录 → CHANGELOG / STATE → 通知 → exit`——技能加载声明必须先于任何动作（尤其先于搬目录），**记录必须早于搬目录**；搬目录是唯一不可逆动作，且**仍是 `exit` 的前置**（归档目录不在场时出口的产物门直接拦下）。移动之后补声明 / 补记录仍可完成（引擎按状态判身份、按解析到的目录读写标记），但那是恢复路径；步骤权威在 `flow-comet-archive` 册。**搬目录前必须过**遗留清单预检（`exit archive --preflight`：形状 / 来源 / 覆盖三项，缺遗留清单即 BLOCK），通过后逐条展示（标题 + 来源 + 跟进）并取得用户确认才搬；`next` 路由到 archive、`record archive` 成功、预检通过这三处各打印一行同屏提示（`PREFLIGHT:` / `PRE-MOVE:`）——提示只负责召回，不改退出码、不写 state、不替代门禁。

> **并行任务路由（节点顺序是动态的 · 多趟语义）**：TASK 含依赖已满足的 `parallel="true" status="pending"` 任务时路由到 subagent-execute——每趟委托全部依赖已满足的并行任务；子代理返回后重新判定：仍有可并行 pending 就再次进入 subagent-execute（委托节点可多次往返），存在串行 pending 时回 execute 消化一趟再循环。委托节点的完成 = 不存在依赖已满足的可并行 pending 且无串行残留；并行/串行交错的混排序列合法——plan 出口的硬性拦截**不止**依赖环；完整拦截集与恢复指引以 plan 节点册的「硬性拦截」段为单一来源（本文不复述，避免同一口径两处表达分叉）。全部为串行任务时走 execute，行为不变。`next` 的输出始终是权威——以 `NODE:` 输出为准，不按静态顺序推断。

### 并行委派契约（四属性）· 三平台通道

并行委派的契约对象是**并行安全四属性**——worktree（隔离工作区）只是「① 写权限」的一种打包实现，**不是契约本身**，也不是并行委托的前提：

| 属性 | 含义（本节为口径单一来源） |
|------|---------------------------|
| ① 写权限 | 子代理写入目标的**放行依据**（含 gitignored 面）：身份在场 ⇒ 子代理语义放行；**最小保护集**（`.flow-comet/flow-comet-state.json`、`reference/workflow-protocol.json`）在身份在场时**仍拦**，空闲态仍拦 state 文件 |
| ② 提交隔离 | 各写者只提交**自己的字面路径**（`git add -- <路径>` / `git commit -m "<消息>" -- <同一路径>`，消息在 `--` 之前；多个写者共享同一工作区时禁裸 `add` / `commit -a` / `stash` / `clean` / `reset`） |
| ③ 验证隔离 | **同一时刻只有一个写者**（有 request 无对应 result 的在飞委托 ⇒ 不跑全量判据，待写入者收工后重跑；已作废的委托经 `workflow-handoff.mjs withdraw <task-id> --by <来源>` 撤回，留痕 `withdrawnAt` + `withdrawnBy`，已撤回 = 终态、历史不删） |
| ④ 集成纪律 | 协调者按确定性规则**显式、可审计**地集成（`merge --no-ff` 优先、冲突难解时降级 cherry-pick 并记因；机械冲突与语义冲突分别处置） |

**结论（三条，足以支撑任何委派决策）**：① **三平台统一走身份判据**——平台差异只体现在通道形态，判据同义；② **契约对象是四属性**，worktree 只是「① 写权限」的一种打包实现（谁建 tree 不是契约）；③ **唯一平台差异是「谁建 tree」**——CC 可选 harness 自动建树或共享工作区直写 · Codex 协调者显式 `git worktree add` 或共享工作区直写 · dsh 进程内子代理不建树；判定序**身份先于路径**。②③④ 三属性三平台同形，各自落点见本节末「四属性的机制落点」。

**三平台通道（身份判据与谁建树）**——判级只取三态（**证实 / 推翻 / 未覆盖**）；**未覆盖 ≠ 已验证**，不得写成已支持：

| 属性 | Claude Code | Codex | dsh |
|------|-------------|-------|-----|
| ① 写权限 | 载荷 `agent_id` / `agent_type`——**证实**（真机实测：子代理载荷含二者、主会话载荷不含；与 Codex 同一判据） | 载荷 `agent_id` + `agent_type`——**证实**（实测：子代理载荷 12 键含二者、主线程 10 键不含）；守卫读 `agent_id`，与 CC 同一判据 | 桥接透传 `delegationDepth` **+ 通道标记**（`FLOW_COMET_AGENT_DEPTH_SOURCE`，守卫要求两者同时在场才接受 env 面身份——继承来的深度变量不作数）——**证实**（0.1.7-rc.2 全接缝重认证；本批收窄为「最小保护集除外」；**0.2.2-rc.1 官方工具核心链路真实会话通过；dsh-ops 0.5.0 已知写入工具名由桥接归一化（桥接系统测试覆盖；未做 dsh-ops 真实会话）；运行中的流程里，`ops_bash` 的 script_path 形态与多目标工具（replace/batch）只对协调者拒绝；子代理是执行者、放行，但这两类形态**不经过内容检查**（脚本正文/批量目标不可见），最小保护集对它们不生效——宿主权限允许时，执行者脚本仍可能改动状态或协议文件；`ops_copy`/`ops_move`/`ops_remove` 按目标字段映射为 Write（`ops_move` 源端另判）；Bash 类工具的绝对 workdir 在项目外时对协调者拒绝；PTC 默认放行，进程内直写为已记录边界；项目内可变工作目录、相对 workdir、命令内 cd、junction/symlink、解释器与 shell 删除形态为已知边界**） |
| **谁建树**（三平台唯一差异） | 可选：harness `isolation: "worktree"` 建独立树，或共享工作区直写 | 协调者**显式** `git worktree add` 并在委派 prompt 指定 `workdir`（原生子代理无自动建树；**证实**：子代理可被指向独立目录并落盘），或共享工作区直写；**建树选择的适用面**：协调者显式 `git worktree add <路径>`（手工建树）**是受支持的建树选择**——在委派 prompt 里指定 `workdir`，写入由身份通道放行（原生子代理无自动建树）；**以建树绕过边界**不受支持——用独立树规避协调者禁令 / 最小保护集 / `write_files` 互斥与提交时点纪律 / handoff 与 Return Contract 证据，或把 worktree 当作四属性的替代品。 | **不建树**：进程内子代理、同一工作区运行——**无需隔离区 ≠ 无需边界**（`write_files` 互斥 + 提交时点 + 最小保护集仍构成边界） |

**已知边界（不得写成机械保证 · 摘要）**：① Codex 载荷 `cwd` = 会话根，**与实际工作目录无关**（实测证实）⇒ 路径判定在 Codex 上必错，故判定序为**身份先于路径**（精确对照见下）；② 身份判据是**声明式信任边界**——守卫读到的 `agent_id` 来自宿主载荷，本机制**不声称能证明**其真实来源；③ 实测结论只覆盖限定形态，`agent_type` 取值域、嵌套委派载荷、非 Windows 环境、非 `bypassPermissions` 权限模式**均未覆盖**（未覆盖 ≠ 已验证，不得写成已支持）。

> **当你要判定某平台的通道形态、或要引用平台结论与判级口径时读 `reference/platform-facts.md`**（**版本与 surface 事实** · 交互式 Codex 实测口径 · 已知边界全文与限定形态 · 判级三态清单 · Codex 平台事实与当前支持面 · 旧结论留档 · headless 子面实测与 hook 会话 root 订正）。

**三平台 `cwd` 语义对照（真机实测新增的精确事实 · 「身份先于路径」的精确理由）**——同为载荷 `cwd`，三平台语义各不相同；下表**三行各自独立**，缺一行即口径残缺：

| 平台 | 载荷 `cwd` 的实际语义 | 对路径判定的影响 |
|------|----------------------|------------------|
| **Claude Code** | **子代理的工作目录**（`…\.claude\worktrees\<agent-id>`） | **路径判定是正确的** |
| **Codex** | **恒等于会话根**（子代理在 worktree 写入而 `cwd` 仍是主工程） | **路径判定必错** |
| **dsh** | 载荷**无** `cwd`（桥接另读会话 header cwd） | 路径判定**不适用** |

> ⇒ **不是「路径判定普遍不可靠」，而是三平台 `cwd` 语义各不相同（正确 / 恒错 / 无）——只有身份判据是三平台同义的**。该对照只解释**为什么必须身份优先**，**不构成**「可以改走路径判定」的依据：契约仍走**身份判据**（三条通道同义）。

**四属性的机制落点**：① 由守卫的身份短路 + 最小保护集承载（`comet-hook-guard.mjs`）· ② / ④ 见 `flow-comet-subagent-execute` 与 `flow-comet-execute` 两册的提交 / 集成纪律 · ③ 由 `subagent-execute` 出口校验承载。

## Skill Bindings

| 节点 | Implementation | Required Calls | Enforcement |
|------|---------------|----------------|-------------|
| open | flow-comet-open | flow-comet-change, flow-comet-requirement | guarded |
| design | flow-comet-design | flow-comet-design, flow-comet-ui-design (guarded，仅前端适用——前端须先 skill-load 声明) | guarded |
| plan | flow-comet-plan | flow-comet-task | guarded |
| execute | flow-comet-execute | flow-comet-dev | guarded |
| subagent-execute | flow-comet-subagent-execute | flow-comet-dev (handoff) | handoff-guarded |
| review | flow-comet-review | flow-comet-review, flow-comet-test | guarded |
| verify | flow-comet-verify | flow-comet-integration | guarded |
| archive | flow-comet-archive | flow-comet-integration | guarded |

**单轨判级**：全部内容级检查（处置标记 / 缓存证据 / 波次散文 / 越权委托 / SUMMARY 完整性 / 进入证据等）只有一个判级——同一形态同一个判级（BLOCKED + 恢复指引），没有按 change 来历放宽的一侧。执行者可用 `status` 确认当前在办的 change。

> **design 行绑定的前端适用性**：`flow-comet-ui-design` 与协议一致为 `guarded`，但只对**前端 change** 适用——**触发与跳过判据的唯一权威是 `flow-comet-ui-design` 册**；结构形态按其口径压缩为：`CHANGE.md` 的「视觉调性」段在场，段内「不适用」标记须成**独立行**、居**行首**，或写在适用性类标签的**字段值位**，标记之后须成**词形边界**（命中即回显**命中片段**自证）。前端须先用 Skill 工具加载该技能 + `skill-load design flow-comet-ui-design --prompt flow-kit/prompts/2a-ui-design.md --templates DESIGN.md` 建标记，并在 record 载荷带 `required-skill:design.flow-comet-ui-design`；非前端不加载、不声明，出口打印可见的 `UI-DESIGN: skipped（非前端）` 后放行。

**节点技能两层加载模型（入口层 · 双步硬规则）**：路由到节点后，以下两步**都不可跳过**：

1. **用 Skill 工具加载该节点的 Implementation 技能**（见下方 Skill Bindings 表 Implementation 列，如 execute → flow-comet-execute）。**不得跳过**——只读取 SKILL.md 文件不叫加载；真正让该 skill 的指令生效的是 Skill 工具把它注入本次会话。
2. 随后按该节点 SKILL 的 Required Skill Calls，用 Skill 工具加载协议技能（与 Implementation 同名的条目已随路由加载，无需重复加载），加载完成后**立即**声明「加载了哪个技能、按哪份协议工作」。**一个节点该读的协议常常不止一份**（open 是 `0-change.md` + `1-requirement.md`，review 是 `6-review.md` + `5-test.md`）——**一份命令可以给多个 `--prompt`**，`skill-load` 会把它们**全部**记进同一个标记，不是只留第一个：

```bash
# 单份协议（plan）：本节点只有一个必需技能
node .claude/skills/flow-comet/scripts/workflow-state.mjs skill-load plan flow-comet-task --prompt flow-kit/prompts/3-task.md --templates TASK.md

# 多份协议（open）：一条命令两个 --prompt，两份都记进标记
node .claude/skills/flow-comet/scripts/workflow-state.mjs skill-load open flow-comet-change --prompt flow-kit/prompts/0-change.md --prompt flow-kit/prompts/1-requirement.md --templates CHANGE.md,REQUIREMENT.md

# 同一节点有两个 guarded 必需技能（open = change + requirement）：**每个必需技能各一条**——
# 一条命令只写一个技能标记，少一条就少一个技能；每条都带该节点的全部 --prompt 与模板全清单
node .claude/skills/flow-comet/scripts/workflow-state.mjs skill-load open flow-comet-requirement --prompt flow-kit/prompts/0-change.md --prompt flow-kit/prompts/1-requirement.md --templates CHANGE.md,REQUIREMENT.md
```

> **分条等价**：按协议文件分几条命令声明，与合并成一条等价——出口判据按节点汇总，只问「该读的这几份是否都被声明过」。

> **一次声明把三个面给全**：该节点该读的**全部**协议文件（多个 `--prompt`）+ 协议要求的**每个** `guarded` 必需技能各一条（一条命令只写一个技能标记）+ 模板**全清单**（`--templates`）。少任一面的命令照抄不过：出口的覆盖判据按节点汇总点名缺哪份协议文件 / 哪个必需技能，模板声明核对再点名漏写的模板。缺声明时报文给出的恢复命令就是这三面齐全的形态——照抄即可，不要自己拆成「只补缺的那一项」。

> **提示词 = 步骤权威、模板 = 段形权威，两者缺一即未完成加载**：`--prompt` 指向的 `flow-kit/prompts/<阶段>.md` 规定这一步**怎么做**（流程步骤、检查项、交接物），`--templates` 指向的 `flow-kit/templates/<DOC>.md` 规定产出**长什么样**（标题、段序、段形）。节点入口先打印 `READ PROMPT:`；**有模板的节点**再打印 `READ TEMPLATE:`（verify / archive 为零模板节点，只打印一行）；**两条 READ 行都要读**。design 的**前端** change 还会多打印一行 `READ PROMPT（条件提示词）: …2a-ui-design.md…`（按 `frontendCriterion` 判定；非前端不打印）。`--prompt` 必须是该节点的协议文件（以入口打印的 `READ PROMPT:` 行为准）；**入口只拦错路径**——逐份核对已写下的声明，落在节点协议面外即 BLOCKED 并点名；**缺失由出口拦**——逐份核对节点协议集，缺哪份逐项点名。两处判据分工不同：既不会静默写成一条与节点无关的声明，也不存在「有一份就过」。

> **`--templates` 是内置节点的必填声明**（每个声明标记各写**全清单**，与节点映射一致）：open → `CHANGE.md,REQUIREMENT.md` · design → `DESIGN.md`（前端 change 可再加 `UI-DESIGN.md`）· plan → `TASK.md` · execute / subagent-execute → `SUMMARY.md` · review → `REVIEW.md,TEST.md` · verify / archive → **零模板节点，省略该参数**（省略即空集；多写反而不一致）。声明集合由引擎校验：漏写 / 多写 / 错名即 **BLOCK**。

> **跑声明命令 ≠ 加载**：声明只把“哪次会话加载了哪个 skill、按哪份协议工作”写进状态供 exit/record 核对；真正加载只有第 1 步的 Skill 工具能做到。协议的引用示例：execute / subagent-execute 节点加载 flow-comet-dev 时用 `--prompt flow-kit/prompts/4-dev.md`（DEV 阶段协议），交付物按 `flow-kit/templates/SUMMARY.md` 模板填写并补写 `## 自检方法` 段。

节点退出（exit）与证据记录（record）会核对声明标记。**exit 的判据是「全部覆盖」而不是「任一命中」**：该节点该读的**每一份**协议文件、以及协议里**每一个** `guarded` 必需技能，都要有声明标记——`handoff-guarded` 是子代理侧义务，由 Return Contract 负责，不在节点标记判据内；缺任一即逐项点名并给出补齐命令，**BLOCKED**（恢复命令形态与旧标记兼容口径见 `reference/entry-detail.md` 的「exit 核对声明标记」小节）。声明如实记录执行者动作——加载了哪个 skill、按哪份协议工作——**不等于产出证明**；产出是否正确由产物结构校验与门禁把关。**技能加载前置门**：required 条目的声明标记**只能由执行者手动 `skill-load` 写入，引擎不代记**——handoff request / record 前必须已有本节点声明标记（先加载、再声明、后干活）；缺标记时唯一路径是执行者手动 `skill-load`，报文给出的命令照抄即通。

## Guardrails And Evidence

| 节点 | Guardrail | Validation | Description |
|------|-----------|-----------|-------------|
| open | intake-artifacts | artifact-exists | CHANGE.md + REQUIREMENT.md exist |
| design | design-artifacts | artifact-exists | DESIGN.md exists |
| plan | plan-artifacts | artifact-exists | TASK.md exists |
| execute | build-evidence | artifact-exists | At least one SUMMARY.md |
| subagent-execute | handoff-evidence | evidence-only | Handoff evidence recorded |
| review | review-evidence | artifact-exists | REVIEW.md exists |
| verify | verify-evidence | artifact-exists | TEST.md + UAT.md exist |
| archive | archive-evidence | state-transition | Archive completed |

## Runtime And Recovery

### Startup Protocol

1. Run `node .claude/skills/flow-comet/scripts/workflow-state.mjs status` to detect active change and current node.
2. If no active change and user wants to start new work: `node .claude/skills/flow-comet/scripts/workflow-state.mjs init <change-name>`. **init 自动检测项目上下文**：需要初始化时输出提示（同意重跑 `init <id> --init-context` 全量生成 CONTEXT.md / 拒绝 `--init-skip`）；CONTEXT.md 已存在且新鲜时完全静默——详见 `reference/init-detection.md`。项目本地分支规范非默认前缀时可用 `init <id> --branch-prefix <prefix>` 对齐（详见安装文档分支命名小节）。**入口要求用树时**：先定 change-id 建树，再在**树根**里跑同一条 `init`（带建树给出的 `--branch-prefix`）——主仓不 `init` 这个 change（见「入口三分支与工作树」）。
3. **首次路由**: `init` 输出即首次路由（NODE: 内置 open 或协议首节点）——直接加载该节点 Skill 并执行（产出工件），一次只加载一个 Skill。`next` 在节点完成（`guard exit <node> --apply` 推进）后用于获取下一节点；init 后立即 `next` 会命中节点顺序门禁（open 未 exit → BLOCKED，符合节点顺序门禁语义）。

### Resume Rules (every context resume)

- **Re-detect from scratch**: on every context resume, re-run Startup Protocol. Do not trust conversation history.
- **Trust files over state**: if the script says a Node is DONE but its expected artifacts are missing, treat the Node as incomplete and re-enter it.
- **Drift handling**: if the user's request belongs to a different Node than the one returned by `next`, pause and confirm which Node to enter.

> **当上下文恢复、或 guard 报错需要排查时读 `reference/recovery.md`**（workflow-run 状态模型 · 恢复指引：未 entry 直接 exit 被拦时的唯一安全修复路径）。

### Node Boundary Rules

- **节点顺序**:每个节点按 `entry <node>` → 产出工件 → `record <node>` → `exit <node> --apply` 执行(record 必须先于 exit——exit 校验 evidence 前置,缺证据会 BLOCKED)。
- Before leaving a Node, run `node .claude/skills/flow-comet/scripts/workflow-guard.mjs entry <node>` then `exit <node> --apply` to advance state. **未 entry 直接 exit → BLOCKED**——entry 的进入检查（协调者禁令/委托前检查/签名记录）不可跳过。
- If the guard fails, do not proceed past it — 先自动诊断并执行唯一安全修复（与 Decision Core 停止条件一致）；存在多个会改变范围/风险的合法恢复动作时，展示 guard 输出并询问用户。
- If the user wants to redo a completed Node, reset its completion state and re-enter rather than creating a parallel path.

### 受控重入（archive 源）

归档后发现缺陷、且归档移动尚未发生时，用受控重入把工作归属退回 `execute` / `subagent-execute` / `review` / `verify` 之一——命令面 `workflow-state.mjs reenter <target> --authorized-by <source> --reason <text> [--continue-round <n>]`：

- **何时用**：`currentNode` 停在 `archive`、`.specs/<change-id>/` 仍在原位（归档移动尚未发生）、`status !== 'completed'`，且存在必须回到既有生命周期才能完成的修复。
- **授权**：每次调用需用户显式授权（`--authorized-by` + `--reason`，留痕写入 `state.evidence.<target>.reentryAuthorization`）；缺授权或形态不合法一律 BLOCKED 且 state 字节零改写——授权不可由执行者自决。
- **上限**：每 change 最多 3 轮，第 4 次 BLOCKED 并给出「继续 / 停止」人工裁决指引；人工裁决「继续」须追加 `--continue-round <n>`（n ≥ 已用轮次 + 1）作显式续轮。
- **备份**：转移前自动落 `.specs/<change-id>/.reentry-backups/<UTC ISO>-pre-<target>.json` 并记 sha256 指纹（供审查核验与手工回滚）。
- **顺序与边界**：命令成功后再写修复内容（archive 阶段白名单只放行 `.specs/<change-id>/KNOWN-ISSUES.md` 等少数路径）；归档移动已发生或 change 已 `completed` → BLOCKED，重复调用同一目标 = 空操作、不会静默跳过。

> **当你要开修复回路、要把工作归属受控归位 / 受控重入，或要核对归档侧重入边界时读 `reference/fix-loop.md`**（受控重入完整规格 · 修复回路状态机路径六步 · 归档侧边界与写权限顺序 · Fix / RETURN / REENTRY 三类审计行语义）。

### 受控重校（`replan` · execute 源）

计划在执行中被证明有缺陷、任务集因此需要修订时，用受控重校重新校验并重签任务集——不跳节点、不重置任何完成态。命令面 `workflow-state.mjs replan "<reason>" --authorized-by <source> [--continue-round <n>]`：

- **何时用**：`currentNode` 停在 `execute` / `subagent-execute`，且任务集在进入该节点后被修订、出口因此报「签名不匹配」时；修订后的任务集必须自身合法。
- **授权与上限**：每次调用需用户显式授权（留痕写入 `state.evidence.<node>.replanAuthorization`）；每 change 最多 3 轮，第 4 次 BLOCKED 并需显式续轮 `--continue-round <n>`（n ≥ 已用轮次 + 1）——缺授权、值为空 / 纯空白或轮次不足一律 BLOCKED 且 state 字节零改写。
- **备份与幂等**：改写前落 `.specs/<change-id>/replan-backups/<UTC ISO>-pre-replan.json` + sha256 指纹；目标形态已成立时的重复同形态调用 = 空操作（不备份、不计数、不写事件、不改写 state）。
- **绝不豁免校验**：只做「重新校验 + 重新签名」——判据与 plan 出口同源（任务块 / 每任务 `<verify>` / 任务图依赖环与缺失依赖 / 并行写写冲突任一不成立即 BLOCKED；读写仅 WARN），不是绕过签名门禁，而是把「签名不匹配」重新收敛为「匹配」。

> **当你要判定该不该走 `replan` 重校任务集、或出口报「任务集签名不匹配」时读 `reference/replan.md`**（规格全文 · 判据与 plan 出口的同源对照 · 审计行 / 续轮 / 备份语义）。

### Evidence Recording

After completing a Node:
```bash
node .claude/skills/flow-comet/scripts/workflow-state.mjs record <node-id> '{"summary":"完成摘要"}'
```

### Artifact Paths

All artifacts in `.specs/<change-id>/`. Cross-change files in `.specs/` (CONTEXT.md, LESSONS.md, CHANGELOG.md).

> **模板权威**：工件段形 = **上游模板 + 本仓登记的增量段**——`flow-kit/templates/**` 是唯一权威（段与正文），条件段 / 结构子段 / 增量段与指纹由 `reference/artifact-templates.json` 登记。
> **archive 定位与读法**：`.specs/archive/**` 是历史证据。**何时可读**：工作区文档明确要求（如断点续传 / 决策追溯），或某 guard 硬校验的约定在模板与 LESSONS 中查不到时；**读什么**：只取结构与证据；**不读什么**：不作为格式规范或决策依据，不得以归档工件对齐段形。

> **要判定某一段是上游模板段还是本仓登记的增量段、或要核对某工件的条件段与结构子段登记时，先读 `reference/artifact-template-overlay.md`**（按登记表派生的人类可读册：逐工件的标题形态 / 首部字段 / 无条件段 / 条件段 / 结构子段 / 增量段与位置）。

### Scripts

> **命令路径的平台化**：本文件命令统一为**权威源设计形态** `node .claude/skills/flow-comet/scripts/...`。安装时由 prepare-env 按平台处理——Claude Code 平台零替换（即此形态）；Codex 平台自动替换为 `node .agents/skills/flow-comet/scripts/...`（技能安装于 `.agents/skills/`，Codex 自动发现）。相对引用（`reference/`、`flow-kit/`）不替换——随技能目录整体复制，相对位置不变。手动复制（方案 C）仅面向 Claude Code；Codex 请用安装器。

| 脚本 | 用途 |
|------|------|
| `workflow-state.mjs` | 状态管理：init/status/next/select/record/advance/skill-load/execution-mode/config/verify-fail（verify 失败计数，第 4 次 BLOCKED）/reenter（archive 源受控重入）/replan（execute 源计划重校重签）/explain（节点现问） |
| `workflow-state.mjs reenter` | 归档后受控重入：`reenter <target> --authorized-by <source> --reason <text> [--continue-round <n>]` 把工作归属退回 execute / subagent-execute / review / verify 之一（仅 archive 源、归档移动前、每次显式用户授权、每 change 上限 3 轮，超限继续需显式续轮授权） |
| `workflow-state.mjs replan` | 计划重校重签：`replan <reason> --authorized-by <source> [--continue-round <n>]` 在 execute / subagent-execute 相位重跑任务图与字段校验并重录任务集签名（仅这两个相位、每次显式授权、每 change 上限 3 轮、超限继续需显式续轮、缺授权或形态非法一律 BLOCKED 且零改写；写盘前落备份；重复同形态为空操作；只重校重签、绝不豁免校验） |
| `workflow-state.mjs explain` | 节点现问（只读）：`explain <node>` 从协议 JSON 现算出该节点的产物路径与证据 id、门禁（guardrails）、必需技能声明，以及 entry / exit / record 三条命令（脚本路径按平台形态生成；不写状态、不改路由，节点名非法一律拒绝并列出合法取值）。需要可照抄的完整命令时跑它——命令形态以它的输出为准 |
| `workflow-guard.mjs` | 节点门禁：entry/exit/verify 检查 |
| `workflow-handoff.mjs` | 子代理交接：request/result/status |
| `comet-plan.mjs` | 兼容别名入口（内容为 workflow-state 的别名壳） |
| `comet-check.mjs` | workflow contract 检查 |
| `change-tree.mjs` | change 树生命周期：`create <change-id> [--branch-prefix <prefix>] [--base <branch>] [--resume] [--dry-run] [--json]` 建树 + 装平台安装面 + 两列种子清单 + 种子快照，并打印可照抄的 `cd` / 树内 `init` / 入口声明三行；`remove <change-id> [--yes] [--force]` 删树（分支与提交保留）。新建时路径或分支已存在即停，恢复既有 change 用既有树 / 分支（`--resume`）；退出码 2 = 按设计停下并给下一步 |
| `change-handback.mjs` | 树到主仓的收尾交接：`run <change-id> [--tree <dir>] [--branch-prefix <prefix>] [--delete-tree] [--json]` 按 `preflight → 备份 → 改号 → 归档复制 → 三方合并 → 清单` 执行（归档复制排除 `.seed/`、改号跳过归档 `KNOWN-ISSUES.md`、同一行 / 同一条 / 同一个 key 被两边改过才停）；`remove-tree <change-id> --yes` 删树（分支与提交保留）。失败即停、可重跑 |
| `comet-hook-guard.mjs` | 文件写入边界守卫（**身份判据先于路径判据**：载荷 `agent_id` / 桥接透传的 `delegationDepth` 在场 ⇒ 子代理语义放行；最小保护集 `.flow-comet/flow-comet-state.json` 与 `reference/workflow-protocol.json` 在身份在场时**仍拦**，空闲态仍拦 state 文件；无身份走 phase 白名单——subagent-execute 阶段只允许 .specs/，`.claude/worktrees/**` 前缀保留为兼容路径；`Write`/`Edit` 与 `Bash` 写命令两条判定路径同语义，runRoot 外一致拦截） |

### 机器拥有字段

`currentNode` · `completedNodes` · `evidence` · `verifyFailures` · `verifyFailuresByChange` · `status` · `executionMode` · `directOverride` 这八个字段**只能由 `workflow-state.mjs` / `workflow-guard.mjs` 脚本管理，绝不手改**（手改会导致 guard 校验不一致）。修正状态一律走脚本通道——`workflow-state.mjs advance` 或 `select`；`workflow-state.mjs reenter` 是 `currentNode` / `completedNodes` / `status` 的受控写入点（先落备份、写授权留痕与审计事件，再转移工作归属），除该命令与上述脚本外不得用其他方式改这些字段。

> **当你要核对某个字段由谁管理、或要判定某次 state 变更该走哪条命令时读 `reference/entry-detail.md`**（逐字段管理者对照表 · 只读 / 受控写入边界 · 手写区详细协议全文）。

The route, Output Schemas, required Skill calls, and recovery state are defined by `reference/workflow-protocol.json`.
- 组合与已解析技能的来源证据已随分发面移出技能树：`docs/internal/resolved-skills.json`（仓库内维护者面，随包不分发）。
