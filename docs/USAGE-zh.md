# 使用

工作流如何运作、如何驱动一个节点、工件放在哪里，以及你实际会敲什么。

以下所有操作都在你安装过的项目内、用安装副本的引擎（Claude Code 为 `.claude/skills/flow-comet/scripts/`，Codex 为 `.agents/skills/...`，dsh 为 `.dsh/skills/...`）完成。flow-comet 检出里的权威源是给"开发 flow-comet 本身"用的；引擎同样会拒绝读取项目根之外的协议文件。

## 8 节点工作流

| # | 节点 | 职责 | 类型 |
|---|---|---|---|
| 1 | `open` | 框定 change：为什么做、做什么、范围、粗粒度验收线 | control |
| 2 | `design` | 技术栈决策、决策清单、数据流、风险、不在范围 | control |
| 3 | `plan` | 波次/任务拆解，带边界与每任务 verify 命令 | control |
| 4 | `execute` | 协调者按计划组织任务执行 | control |
| 5 | `subagent-execute` | 委托执行：handoff 请求 + Return Contract | handoff |
| 6 | `review` | 多轮审查；每条发现必须有处置 | control |
| 7 | `verify` | 集成验证；出口会**真实执行**测试命令 | control |
| 8 | `archive` | 汇总遗留清单、在不可逆的搬移之前先判定它、声明并记录本节点、把 change 移入归档、登记 | control |

每个节点里的 agent 加载什么、读什么、做什么、检测什么，见[节点参考](NODES-zh.md)。

`next` 告诉你现在在哪；`status` 打印机器状态。两者都是只读命令。

## 你怎么用

每个会话调用一次工作流，之后它自己驱动自己。Claude Code 里就是入口技能 `/flow-comet`；Codex 里调用该技能（`/use flow-comet`）或用自然语言说明要走这个工作流；DeepSeek Harness 里调用 `flow-comet` 技能。首次调用会确认范围、创建该 change 的分支、初始化状态并进入第一个节点；此后工作流逐阶段路由，只在决策点停下来。

下面的节点生命周期是**工作流替你执行的东西**——也是你要亲手驱动某个节点时（恢复卡住的 change，或直接与引擎打交道）自己执行的东西。

## change 根与工作树

一个 change 有一个**根**：存放它状态文件、工件与它所改代码的目录。通常是安装过 flow-comet 的项目，但不必是会话打开时所在的目录。每条命令都按 change 的根解析——`init`、`status`、`next`、`record`、守卫与 hook 读写的是同一处——协议文件同样必须在这个根内。根确定不了时，引擎停下来并打印一条能跑通的命令形态，而不是拿会话目录去猜。

引擎命令的运行根只取 `FLOW_COMET_RUN_ROOT`，未设置时取进程工作目录——在另一个检出里用绝对路径执行树的引擎，读到的仍是那个检出的状态。因此引擎命令须以 change 根（例如树根）为工作目录执行，或显式把 `FLOW_COMET_RUN_ROOT` 设为该根；绝对文件路径只用于指明目标文件，不决定命令的运行根。`status` 打印目标 change、它解析出的根以及命令实际运行的目录；`next` 打印继续要用的命令。

同一检出里已经有 change 在跑、又需要并行推进另一个时，在入口那句话里点名**工作树**——`/flow-comet 使用worktree：…`，或直接用自然语言说同样的意思。树在 `init` 之前建好，从项目默认分支起、用项目的分支前缀：

| 平台 | 树的位置 | 装进树里的东西 |
|---|---|---|
| Claude Code | `.claude/worktrees/<change-id>` | 技能、hook 配置、协议、模板、rules |
| Codex | `.agents/worktrees/<change-id>` | 技能、hook 配置、协议、模板、rules |
| DeepSeek Harness | `.dsh/worktrees/<change-id>` | 技能、桥接标记、协议、模板、rules |

树是自包含的——它有自己的引擎副本、协议与状态——运行分两个阶段。阶段一在树里干活，八个节点都在那里跑；建树用的命令是 `node <skills>/flow-comet/scripts/change-tree.mjs create <change-id>`。阶段二在 change 归档之后把结果交回项目：`node <skills>/flow-comet/scripts/change-handback.mjs run <change-id>` 先写备份，续编经验编号，把归档的 change 复制进项目的归档区（不含种子快照），项目级记录按三方合并（建树时的种子快照、项目的副本、树的副本），并打印收尾清单；删树是之后由你确认的独立步骤。种子快照留在树的归档里，不复制回主仓。

会话自己干哪个 change 记在 **claim** 里——`.flow-comet/claims/` 下一份按会话命名的小文件；交接则在项目根取一把**锁**，免得另一个会话的写被当成交接方的写。两者都不是针对 change 的互斥：claim 只点名会话的目标，锁只在交接期间存在。

## 备份

每份备份都是 `.specs/backups/<name>/` 下的完整快照目录，内含被备份的文件与 `CHECKSUMS.txt` 清单。两条命令可以安全检查与还原它；两者都不切换分支、不写状态，`backup-verify` 严格只读；`backup-restore` 只写入你选定的新目标（选在项目内时会在项目内创建还原副本），不会覆盖既有文件。

`workflow-state.mjs backup-verify <backup-name-or-dir> [--root <dir>] [--json]` 严格只读地校验一份备份。参数按根解析后已是目录时按显式备份目录处理；否则按备份名解析到 `<root>/.specs/backups/<name>`——两处都不是目录即校验失败。`CHECKSUMS.txt` 必须作为普通文件在场且非空；每行必须是 `<64 个小写十六进制字符>  <POSIX 相对路径>`（两个空格），不得有重复条目，相对路径不得是绝对路径、带盘符、含反斜杠，或含空段 / `.` / `..`；列出的每条路径都必须作为普通文件存在（目录或符号链接不算），SHA-256 复算必须一致，且备份目录里除 `CHECKSUMS.txt` 外不得有清单外的普通文件。任何一项失败都会令校验失败并列出问题。退出码：成功 0；校验失败（含备份无法解析）2；用法错误或意外错误 1。`--json` 对成功与 exit 2 结果都打印单个对象 `{ok, backup, rows, problems}`（`rows` 列出清单中已有普通文件的已解析条目 `{rel, sha256}`——校验和不符的条目保留在 `rows` 并同时写入 `problems`；行形态非法、重复、越界、缺失或非普通文件的条目只出现在 `problems`；`problems` 列出失败项）；用法错误（exit 1）不保证输出 JSON。

`workflow-state.mjs backup-restore <backup-name-or-dir> --target <dir> [--root <dir>] [--yes] [--json]` 把备份还原到一个尚不存在的目标路径。`--root` 缺省取命令解析到的 change 根，`<backup-name-or-dir>` 与 `--target` 都按该根解析。命令按顺序执行：先对备份跑同一套严格校验（失败 exit 2）；再用 `lstat` 检查目标——已存在的文件、目录（含空目录）、符号链接或断链一律拒绝、exit 2 且不写入任何东西；目标父目录必须已存在（缺失 exit 2，且不创建任何目录或路径）且不能位于备份目录之内（目标落在备份内会以 exit 2 拒绝）；缺少 `--yes` 时停在 exit 2，只列出计划与目标、什么都不创建。带 `--yes` 时，命令把完整快照复制到目标同父级的 staging 目录，对 staging 副本跑同一套严格校验，再原子 rename 到不存在的目标。任何一步失败都会清理 staging，目标不会出现；项目里既有文件、分支与状态始终不被修改；命令只写入你选定的新目标（选在项目内时会在项目内创建还原副本），还原出的文件由你按备份里的 `README.txt` 自行取用。退出码：成功 0；所有拒绝或确认停止 2（找不到备份、校验失败、目标已存在、父目录缺失、目标位于备份目录之内、缺 `--yes`、staging 复算失败）；用法错误或意外 I/O 错误 1。`--json` 对成功与 exit 2 结果都打印单个对象 `{ok, backup, target, files, problems}`（`files` 列出还原出的文件）；用法错误（exit 1）不保证输出 JSON。

两条命令拒绝时，报文会点名原因与恢复步骤（核对备份与清单后重跑；在已存在的父目录下换一个尚不存在的目标；核对计划后加 `--yes`）。还原被设计成沙盒副本而不是原地回滚，是有意为之：它只写入你点名的新目标，因此不会静默覆盖既有文件，也不会切换分支。

```bash
node <skills>/flow-comet/scripts/workflow-state.mjs backup-verify <backup-name> --json
node <skills>/flow-comet/scripts/workflow-state.mjs backup-restore <backup-name> --target <new-dir> --yes
```

## 驱动一个节点

每个节点都是同一条生命周期：守卫记录进入 → 你加载该节点技能 → 声明 → 干活 → 记录节点证据 → 守卫校验出口：

```bash
node <skills>/flow-comet/scripts/workflow-guard.mjs entry <node> --apply        # 守卫：进入
node <skills>/flow-comet/scripts/workflow-state.mjs  skill-load <node> <skill>  # 声明已加载的技能
node <skills>/flow-comet/scripts/workflow-state.mjs  record <node> '{"summary":"..."}'
node <skills>/flow-comet/scripts/workflow-guard.mjs exit <node> --apply         # 守卫：出口
```

`<skills>` 视平台为 `.claude/skills` / `.agents/skills` / `.dsh/skills`。两套命令分工明确：

| 命令 | 负责什么 |
|---|---|
| `workflow-guard.mjs` | `entry` / `exit` —— 门禁。出口校验该节点的工件、段、声明，并在 `verify` 时**真跑**测试命令 |
| `workflow-guard.mjs exit <节点> --preflight` | 结构预检：该节点出口里只读的结构性部分——该节点声明的工件、摘要关键段、摘要与入口文档（在场时）的模板骨架，外加仅 `plan` 生效的任务字段——只报结构问题、不推进任何状态；完整 `exit`（不带 `--apply`）仍是全链预演；在 `archive` 上，同一条只读命令就是搬目录之前对遗留清单的把关 |
| `workflow-state.mjs` | `init`、`status`、`next`、`select`、`record`、`verify-fail`、`advance`、`execution-mode`、`config`、`skill-load`、`bridge-check`、`reenter`、`replan`、`explain`、`backup-prune`、`backup-verify`、`backup-restore` —— 状态机与记账 |

`skill-load` 要带上入口打印的那两条指针。`--prompt <flow-kit/prompts/…>` 指向该节点的协议文件——只能是它自己的那几份，否则入口拒绝这条声明；`--templates <DOC.md,...>` 以逗号分隔的完整清单声明该节点的模板，每次声明各写一遍。清单必须与该节点完全一致：缺失、多写或错名一律被拒绝。`verify` 与 `archive` 没有模板，不传 `--templates`；自定义协议按协议自己声明的 `templates` 走。声明还要覆盖整个节点而不是抽样：出口处，该节点该读的每份协议文件与协议要求它的每个技能都必须由该节点的标记声明过——一条 `skill-load` 可以带多个 `--prompt`——缺项会被拒绝并逐项点名。

**证据载荷在写入前校验。** `record` 接受 `summary` 为非空字符串、`completedChecks` 为字符串数组、`lessonsNomination` 为对象且其 `scanned` 是数字、`nominated` 是字符串数组、`reasonIfNone` 是字符串。类型不对会立刻非零退出，逐条点名出错的字段路径与它当前的类型，并且什么都不写——状态保持原样，引擎不认识的字段则放行。

```bash
node <skills>/flow-comet/scripts/workflow-state.mjs record execute '{"summary":"T01 done","completedChecks":["unit-tests"]}'   # 合法形态
node <skills>/flow-comet/scripts/workflow-state.mjs record execute '{"summary":"T01 done","completedChecks":[{"id":"unit-tests"}]}'   # 被拒——成员是 object 而不是字符串
```

节点的出口会在以下情况拒绝通过：工件不完整或形态不合规、缺少技能加载声明或声明未覆盖该节点的协议文件与必需技能、或从未记录进入；每次拒绝都会打印原因与修复命令。状态不存放在对话里：随时用 `status` / `next` 重新推导；单个节点的产物、门禁、命令与它把关的 `TEMPLATE:` 路径用 `explain <node>` 现问，不必从节点技能册里手抄。

## 工件

一个 change 位于 `.specs/<change-id>/`：

| 文件 | 由哪个节点写 | 内容 |
|---|---|---|
| `CHANGE.md` | `open` | 为什么 / 做什么 / 影响面 / 范围排除 / 粗粒度验收线 / 风险 |
| `REQUIREMENT.md` | `open` | 用户故事、验收准则、范围切分、非功能性需求 |
| `DESIGN.md` | `design` | 技术栈、决策清单、数据流、状态机、风险、§9 沉淀建议 |
| `TASK.md` | `plan` | 波次计划、任务块（name / read / write / action / verify / done / depends_on）、状态字段 |
| `<任务号>-SUMMARY.md` | `execute` | 每个完成任务一份：做了什么、改动文件、verify 输出、自检、越界检查 |
| `REVIEW.md` | `review` | 审查轮次与发现，每条带处置标记 |
| `TEST.md` | `review` | 五轮测试图景，以及 `verify` 会执行的 `## 验证命令` 块 |
| `UAT.md` | `verify` | 验收项与结果 |
| `KNOWN-ISSUES.md` | `archive` | 仍然开放的事项：每条延期发现或已接受的限制一条，各带来源、延期理由、再现位置与跟进动作 |
| `.skill-loads/` | 每个节点 | 声明标记，每节点每技能一份 |

归档的顺序由「哪一步可逆」决定：先声明本节点的技能、记录节点证据，在清单还留在 change 自己的目录时跑一次结构预检，逐条展示每条的来源与跟进并取得确认，再把整个目录迁到 `.specs/archive/<YYYY-MM-DD>-<change-id>/`，向 `.specs/CHANGELOG.md` 追加一行，最后跑出口。出口会从归档位置再判一次同一份清单，因此预检之后被改过的清单不会溜过去；判不过时，本 change 自己的归档清单是你唯一可以改的文件，改完重跑出口。运行命令只读带日期的目录名——只带本 change 的 id、没有日期前缀的目录会在出口被拒绝，并给出把它改名的命令；存在多份带日期的目录时，取「日期不早于该 change 创建日期」的最新一份，候选并列则停下而不是替人挑一份。`.specs/` 不纳入版本控制：它是工作的运行时记录，由安装器写入 `.gitignore` 的托管条目挡在仓库之外。遗留清单不是死路：出口通过后，工作流会把它交给项目已经在用的载体（见[归档之后的交接](MECHANISM-zh.md#归档之后的交接)）。

## 引擎强制的纪律

- **工件保真** —— 引擎在节点出口逐工件校验七类 change 文档（`CHANGE`、`REQUIREMENT`、`DESIGN`、`TASK`、每份 `<任务号>-SUMMARY`、`REVIEW`、`TEST`），判据按 flow-kit 模板：标题形态、首部字段、段集合与段序、空正文、照抄模板占位符。被校验的段集合 = 上游模板的全骨架 + 本仓登记的**增量段**（如 SUMMARY 的 `## 自检方法`、`## LESSONS 扫描`，TEST 的 `## 验证命令`），逐工件对应哪一出口见[守卫校验](MECHANISM-zh.md#守卫校验)。条件段保留标题、正文可写 `N/A`；父段整段 `N/A` 时其结构子段不要求；你在模板之外自加的段不参与校验。项目级工件按「在哪被消费就在哪查」处理——`CONTEXT.md` 在 `open`，`LESSONS.md` 在 `open`、`verify` 与 `archive`，`UI-DESIGN.md` 存在才查，而 `.specs/ARCHITECTURE.md` 只由侧命令只读检查。`UAT.md` 没有上游模板，只查存在性；遗留清单同样没有上游模板，但它由本仓自己的结构判据把关——归档预检时判一次、搬移之后再判一次（见[遗留清单](MECHANISM-zh.md#遗留清单)），因此不会报「未校验」。模板缺席的工件报「未校验」而不是「通过」。
- **先证据后出口** —— `record <node>` 写入节点证据，出口要求它存在（外加技能加载声明）。
- **摘要骨架** —— 每个完成任务都要有 `<任务号>-SUMMARY.md`，含模板规定的各段（包括自检与越界检查）。
- **测试真跑** —— `verify` 出口执行 `TEST.md` 里的命令块并统计失败；命令失败即阻断出口。
- **计划重校是受控通道** —— 计划在节点中途被证明有缺陷时，`replan "<原因>" --authorized-by <来源>` 是重新校验并重签任务集的唯一合规路径。它重跑 plan 出口同一套任务图与字段校验，因此绝不豁免任何门禁。每次调用都需要显式授权，每个 change 最多 3 轮（追加轮次只能走显式续轮参数），改写状态前先落状态备份，重复的同形态调用是空操作。
- **审查发现不消失** —— `REVIEW.md` 每条发现都要有处置标记（已修 / 升级 / 转待办）；延期或升级的发现还要带一个前导 id，清单才能引用它；升级的发现要有三选一的裁决——要求修复 / 接受延期 / 接受不修——且与处置一致；任何严重度的发现转待办都需要用户裁决记录。
- **协调者边界** —— 默认的 `subagent` 执行模式下，协调会话不得亲自执行任务，引擎会报告越俎代庖；文档化豁免通道是显式声明 `record execute '{"parallelTakeoverApproved":true}'`。
- **归档完整** —— 归档出口要求归档目录与其内的 `KNOWN-ISSUES.md`，并在搬移的两侧都判这份清单；没有遗留的 change 要显式写上两种写法之一；流程运行中，协调者只能在本 change 的归档节点写这样的清单。

## dsh 上的工具面

在 DeepSeek Harness 上，写入守卫是宿主进程内的桥接插件，而不是 `PreToolUse` hook——它判定的是宿主实际挂出的工具。官方 `write` / `edit` / `bash` / `pwsh` 与 dsh-ops 的对应工具（`ops_write_file`、`ops_edit_file`、`ops_bash`）都归一到同一套 `Write` / `Edit` / `Bash` 契约；OPS 的单目标操作同样按确定目标判定（`ops_copy` 取 `to`，`ops_move` 的 `to` 与源 `path` 各判一次，`ops_remove` 取 `path`）。多目标操作 `ops_replace` 与 `ops_batch` 在流程运行中对协调者拒绝；子代理是执行者，放行。

设计用法前值得知道两件事：

- **`run_code` 放行。** PTC 是主要预设，拒绝它会冻死运行中的流程。进程内直接写文件（`node:fs`、`child_process`）属已记录的残留边界，不是被拦的形态；它对宿主工具的调用仍逐个经过同一守卫。
- **shell 面比写入面窄。** 命令文本只检查重定向、PowerShell 路径型 cmdlet、`.NET File` 调用、`cp`/`mv`/`rm` 的目的地，以及 `apply_patch` 的补丁头。解释器（`node file`、`python -c`）、`tee`、`dd`、`sed -i`、裸 `rm` 与 move 的源端都不在这套分析内；相对 `workdir` 与命令内的 `cd` 也不会重算基准。把白名单当作「所用工具」的边界，而不是把 shell 关进沙箱。

流程运行中，协调者传入项目外的绝对 `workdir` 会被拒绝；`ops_bash` 的 `script_path` 同样被拒绝——否则把脚本写进白名单目录 `.specs/` 再执行，就能到达任意路径。空闲项目（无 change，或 change 已完成）不受约束，但有一个例外：状态文件在任何状态下都被拒绝，因此删掉它无法关掉这道保护。

子代理是执行者，这两条拒绝不作用于它；同时，脚本正文与多目标操作的逐项目标都不做分析。因此在宿主权限允许时，执行者脚本仍可能到达状态文件或协议文件——最小保护集在「具名工具」路径上生效，不覆盖脚本内容。

## 分支模式与执行模式

在 git 项目里，引擎按 change 开分支：`init <change-id>` 会创建并切换到 `change/<change-id>`，`next` 会打印分支行；没有 git 的项目里该行显示 `none`。

执行模式默认 `subagent`（实现工作委托给子代理，附 Return Contract，按四属性契约执行——写权限、提交隔离、验证隔离、集成纪律，见[并行委派](MECHANISM-zh.md#并行委派)）。`execution-mode direct` 切到协调者亲自执行并记录显式授权；`execution-mode subagent` 切回。

## 用户入口

| 入口 | 用途 |
|---|---|
| `/flow-comet` | 开始或继续 8 节点工作流——按工件推导当前节点并路由 |
| `/flow-comet-compose` | 把已安装技能组合成自定义协议（侧命令，不在 8 节点链上）——见[自定义协议](MECHANISM-zh.md#自定义协议) |

安装树里其余的技能目录（`flow-comet-open`、`-design`、`-plan`、`-execute`、`-subagent-execute`、`-review`、`-verify`、`-archive` 等）是工作流推进时按节点加载的技能，不需要你直接调用。另有三条侧命令随同一棵技能树分发——`evolve`、`health`、`context-scan`——每条都有引擎侧的确定性脚本支撑。它们都在 8 节点流程之外，只有你显式调用才会执行；各自做什么见[侧命令](MECHANISM-zh.md#侧命令)。

## 决策与恢复

节点进行中偶尔需要你做决定。四类决策——用户决策 / 自动处理 / 停止条件 / 手动交接——与按节点列出的决策点都在技能树内的 `reference/decision-points.md`。

节点卡住时：`status` 看机器状态，`next` 看当前节点与继续命令，`advance` 在状态确实错位时强制推进，`select <change-id>` 切换 change。症状与处置按类分在[故障排查](TROUBLESHOOTING-zh.md)。
