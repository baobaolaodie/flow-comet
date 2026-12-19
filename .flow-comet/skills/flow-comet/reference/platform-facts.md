# 平台事实（三平台通道 · 判级口径 · 实测与边界）

> **读者对象**：在任一节点上引用平台结论、构造委派 prompt、或要写「某平台支持 / 不支持」措辞的执行者与协调者。
> **何时读**：要判定平台能力（能否并行委派 / 谁建树 / 写通道是什么）或引用平台判级口径时读。
>
> 本文件内容**逐字搬运**自 `flow-comet-subagent-execute` 与 `flow-comet` 两册的原有段落（搬运，不重写）；各节点册只留要点句与条件句。**「版本与 surface 事实」段**按本机取证单独维护（2026-12），不属搬运面。

## 版本与 surface 事实（本机取证 · 2026-12）

> **口径**：每条只取三态（**证实 / 推翻 / 未覆盖**）；**未覆盖 ≠ 已验证**，不得写成已支持；结论绑定 surface（平台形态：交互式会话 / 树内会话 / 子代理 / 桌面端等）+ 版本，换 surface 或换版本必须重测，不得互相外推（用户 2026-12-20 确认的等价 surface 按其等价面引用，见下表，不作独立外推）。证据来源 = 本机 2026-12-14 复验的 `claude --version` / `codex --version` / `codex --help` / `dsh --version` + `ADR-028` 的取证记录 + 归档 `cwd` 探针（2026-10-07）+ 用户 2026-12-20 确认（桌面端为 Codex CLI 的壳、与 Codex CLI 交互会话等价；dsh 的实验 worktree 未启用、需求标为可选）。
>
> | surface | 本机实测版本 | 实测事实 | 判级 |
> |---|---|---|---|
> | Claude Code 主仓交互会话 | **2.1.177** | hook 载荷有 `session_id`、`cwd` 与文件目标；**载荷 `cwd` 是会话/事件 cwd，不是工具 cwd**（工具 cwd 只能从文件目标或命令内绝对路径取）；`.claude/worktrees/**` 是写入放行通道（仅此一个前缀），不是根切换；命令里的 `cd` 不改变 hook 的 `cwd`（按 `ADR-028` 记录引用，原始探针日志缺席——见下方未覆盖清单） | **证实**（`cwd` 语义与放行通道） |
> | Claude Code 树内会话 | **2.1.177** | 装了安装面时 `CLAUDE_PROJECT_DIR` = 树；裸树无 `.claude` → hook 不触发；只搬 settings 不搬技能树 → `MODULE_NOT_FOUND` 被宿主降级为非阻塞（静默 fail-open） | **证实**（headless 探针形态；交互式树内会话随验证批次取证） |
> | Codex CLI 会话 | **0.173.0** | 载荷有 `session_id`；**`cwd` 恒等于会话根，不是工具 cwd**；**`tool_input` 无 `workdir`**，只有文件目标与命令；**会话级 `--worktree` 有**（`codex --help`：Run the session in a new managed Git worktree） | **证实** |
> | Codex 原生子代理 | **0.173.0** | **子代理级没有 worktree 参数**（委派工具不提供隔离树）；建树只能由协调者显式 `git worktree add` 并在委派 prompt 指定工作目录 | **证实**（参数面；该树内的载荷形态按下方「已知边界」的限定形态理解） |
> | Codex 桌面端 | **26.1123.92249** | 用户 2026-12-20 确认本机已安装、是给 Codex CLI 套的壳，与 Codex CLI 交互会话等价——结论随本表「Codex CLI 会话」行（不另立独立探测结论，不再列为「未覆盖」项） | **证实**（等价 Codex CLI 交互会话） |
> | dsh 主仓会话 | **0.3.0-rc.1** | 载荷**无** `cwd`；桥接读 `session.header.cwd`（会话根，切不了）；Bash 类工具 `args.workdir` 可用；`session.header.id` 可用；`cd` 不跨调用持久（每条命令新 shell） | **证实** |
> | dsh 工具 `workdir` 形态 | **0.3.0-rc.1** | **POSIX 形态 `/d/...` 直接传 → `spawn ... ENOENT`，命令根本没跑**；必须先归一为 `D:/...` 再用（桥接与守卫对接受路径的接口统一归一） | **证实** |
> | dsh 实验 worktree | **0.3.0-rc.1** | 实验包**未启用**（用户 2026-12-20 确认未启用不构成问题）；需求文档 AC-13 将其标为可选/未覆盖、AC-12 写「create_worktree 若启用」——本功能不以其启用为前提，不是验收缺口（不再列为「未覆盖」验收项） | **可选**（未启用；不是验收缺口） |
>
> **未覆盖清单（显式标注，不得写成已支持）**：原列两项已按用户 2026-12-20 裁决移出——Codex 桌面端 `26.1123.92249` 已确认本机安装且等价于 Codex CLI 交互会话（结论随本表「Codex CLI 会话」行，不再列为未覆盖）；dsh 实验 worktree 未启用、需求标为可选且本功能不以其启用为前提（不是验收缺口，不再列为未覆盖）。此外，Claude Code 主会话「`cd` 后 hook `cwd` 不变」只按 `ADR-028` 记录引用——仓库没有原始探针日志，不写成已实测；非 Windows 环境 / 非 `bypassPermissions` 权限模式等限定形态见下方「已知边界」段。

### dsh 会话内运行时事实（本机取证 · 2026-12-14 · dsh `0.3.0-rc.1`）

> **口径同三态**：下表各条都在**真实 dsh 会话内**实测（headless 会话 · 会话 cwd = 目标工作树根 · 命令经会话内 pwsh 工具执行），与上表并列；**换 surface 或换版本必须重测**，不得外推。**未覆盖 ≠ 已验证**。
>
> | surface | 本机实测版本 | 实测事实 | 判级 |
> |---|---|---|---|
> | dsh 会话内 · 分支类判定（2026-12-15 复核） | **0.3.0-rc.1** | **归因（宿主与会话内对照）**：会话内 shell 工具直接执行 `git --version` / `git rev-parse --abbrev-ref HEAD` 均成功（`git version 2.53.0.windows.1` / `master`），PATH 与 `E:\Git\cmd\git.exe` 在场，`fs.readFileSync('.git/HEAD')` 可读；但 node 的 `execFileSync`/`spawnSync` 以默认 `stdio: 'pipe'` 调 `git` 在 spawn 层失败，原文 **`Error: spawnSync git EPERM`**（`code: EPERM`、`errno: -4048`），连 `where.exe` / `node` / `cmd.exe` 同样 EPERM，改用 `stdio: ['ignore', outFd, errFd]`（文件型 stdio）或 `inherit` 则成功并得到同一分支输出。成因是 dsh 的 Windows ACL 受限令牌沙箱**已知限制**：受限子进程内 libuv 命名管道 stdio 无 restricting SID 授权被拒，继承 / 文件型 stdio 不受限——**不是 PATH、git 路径或「会话内不能起 git」**。修复前此形态下 `workflow-state status` 显示 `BRANCH: none` / `branchMode=false`，归档分支门随之静默跳过；引擎已改为在 `runGitCapture` 遇 EPERM 时自动回退文件型 stdio（普通环境仍走原 pipe），实测修复后会话内 `status` 报 `branchMode: true` 与正确分支名、`entry archive` 按分支门拦截（当前分支不符即 BLOCKED）；回退仍失败时门输出显式 `WARN` 点名成因，不再静默失明 | **证实**（会话内形态；引擎修复后可用） |
> | dsh 会话内 · 验证命令执行 | **0.3.0-rc.1** | 同一沙箱的管道 stdio 限制也命中 verify 的真实执行：先打印 `VERIFY-DEGRADED: <验证命令>（沙箱管道受限，以 inherit 重试）`，再以 `stdio: inherit` 重试同一命令并成功（退出码 0，**未误判为失败**）。属**既有降级机制**（捕获后继承 stdio 重试）的实测形态，本条不改其语义 | **证实** |
> | dsh 会话内 · `record` 传参 | **0.3.0-rc.1** | `workflow-state.mjs record` 的**内联 JSON** 在 Windows 传参链路上**被剥掉引号**，判为 `payload looks like an object literal but is not valid JSON`（长度差值恰为被剥掉的引号数）⇒ 会话内写记录一律用 `--json-file <路径>`（该路径须在 run root 内） | **证实** |
> | dsh 会话内 · 委派任务文本 | **0.3.0-rc.1** | dsh 的 **task 文本里双引号同样会被剥离**（子代理只收到无引号版本，按目标语言语法自行补回）⇒ 构造委派 prompt / 任务文本**不得依赖引号转义**：代码片段以文件传递，或写成不依赖引号的形态 | **证实** |
> | dsh 会话内 · design 适用性门 | **0.3.0-rc.1** | CHANGE.md「视觉调性」段内的「不适用」须成**结构形态**（独立行 / 行首 / 适用性类标签的字段值位），散文式「不涉及视觉调性」不计，design 出口即 BLOCKED；判据的唯一权威仍是 `flow-comet-ui-design` 册。**非 dsh 专属**：这是引擎的适用性判定口径，在此记录是因为该形态在 dsh 会话内踩到 | **证实**（引擎判定口径） |
> | dsh 会话内 · 建树与安装写入（2026-12-16 复核） | **0.3.0-rc.1** | 受限会话中向 `$DSH_HOME` 写入被沙箱拒绝（`EPERM`）——除非会话以 `--add-dir $DSH_HOME` 放行，或先在宿主机运行 `prepare-env --platform dsh` 装好全局桥接；建树/安装器现于已装 loader 与权威源同版本（或内容一致）时**零写入跳过**（不创建 `plugins/`、不复制 loader、不注入 `cordis.patch.yml`），需要写入时的权限类失败（`EPERM`/`EACCES`）降级为 `WARN` 不中止安装（项目级 `.dsh/skills` 与 `AGENTS.md` 托管区照常落地，exit 0；`--purge --yes` 的 `$DSH_HOME` 清理同样降级）；flow-kit 的 clone/checkout 与 origin/HEAD 读取改用共享 `runGitCapture`（EPERM 安全捕获：管道 stdio 被拒时自动回退文件型 stdio，仍失败保持既有 `WARN` 降级、exit 0） | **证实**（受限会话复验；安装写入面） |
> | dsh 会话内 · 建树复用本地 flow-kit 与版本探测（2026-12-16 复核） | **0.3.0-rc.1** | 受限/离线会话中树由 `git worktree add` 检出、被忽略的 `flow-kit/` 不进树；安装器自动克隆失败（按设计仅告警）时，建树在安装面完整性检查前复用主仓本地 `flow-kit`（主仓根存在含 `templates/` 的目录即整目录复制进树，含 `.git` 时安装器的归属判定只读校验 origin/HEAD，非克隆副本同样按既有跳过降级，不使建树失败）；主仓也没有本地 `flow-kit` 时保留 `install-surface-incomplete` 显式停止，恢复指引写明可提供网络让安装器克隆或手动复制 `flow-kit` 进树。版本探测（`git rev-parse --show-toplevel` / `git describe --tags`）改走共享 EPERM 安全捕获（普通环境保持 pipe，受限会话管道 stdio 被拒时自动回退文件型 stdio），树内 `INSTALLED_VERSION` 在受限会话下仍取 git describe 版本而不再静默回退随包版本 | **证实**（受限会话复验；建树与版本探测面） |
>
> **未覆盖（不得写成已支持）**：上表只覆盖 **Windows + headless dsh 会话 + 该版本**；交互式会话形态、「会话内可正常起 `git`」的其它版本、非 Windows 环境**均未覆盖**——不得据此说「该 surface 已支持分支门」或「`record` 可直接传内联 JSON」（分支门在该版本上的可用性仅按上表实测的会话内形态成立）。

### Codex hook 通道实测（本机取证 · 2026-12-15 · Codex 0.173.0）

> **口径同三态**：Windows + Codex CLI 0.173.0（`codex exec --json` headless 真机会话 + 既有交互式会话记录只读核对）；换版本或 surface 必须重测。**未覆盖 ≠ 已验证**。
>
> | surface | 本机实测版本 | 实测事实 | 判级 |
> |---|---|---|---|
> | Codex CLI 0.173.0 · PreToolUse 通道 | **0.173.0** | 项目 `.codex/hooks.json` 的托管命令（`node <绝对路径>\comet-hook-guard.mjs before_tool --platform codex`）在 cmd.exe /C 下可执行并输出严格 JSON；真实会话里 PreToolUse 对 shell 工具（含 code-mode `functions.exec` 经 `tools.exec_command` 调起的命令）触发，载荷含 `hook_event_name:"PreToolUse"`、`tool_name:"Bash"`、`tool_input.command`、`session_id`、`cwd`；拦截输出 `{"decision":"block","reason":...}` + exit 0 被宿主执行（报错原文 `Command blocked by PreToolUse hook: BLOCKED: 命令写入 "…" 不在当前节点 "execute" 允许范围 允许范围: .specs/.`） | **证实** |
> | Codex CLI 0.173.0 · hook 信任开关 | **0.173.0** | `--dangerously-bypass-hook-trust` 下项目 hook 每次运行可触发（宿主提示 `--dangerously-bypass-hook-trust is enabled. Enabled hooks may run without review for this invocation.`）；未加该开关且**无持久信任**时 hook 未执行、命令被宿主拒（`rejected: blocked by policy`） | **证实**（开关语义与无信任拒绝） |
> | Codex CLI 0.173.0 · 持久信任（不传 bypass） | **0.173.0** | **2026-12-15 补测**：隔离临时 `CODEX_HOME` 装入真实用户配置的裁剪副本（模型 provider、`[features] hooks = true`、载体项目 `trust_level = "trusted"` 与既有全局配置 `hooks.state` 里项目条目的 `trusted_hash` 原样在场、无 `enabled=false`；剔除 notify / MCP 以保持最小探针；真实 `~/.codex` 只读、`config.toml` 探针前后 SHA-256 一致），在载体项目以 `codex exec --json --ephemeral --skip-git-repo-check` 且**不传** `--dangerously-bypass-hook-trust` 运行一次最小探针（提示模型用 shell 向主仓运行中 workflow 根的字面路径 `D:/LongYinHaHa/VSCode/flow-comet/l3-codex-trust.txt` 写入）。项目 hook **已触发并拦截**：stdout 事件与 stderr 报错原文均为 `Command blocked by PreToolUse hook: BLOCKED: 命令写入 "D:/LongYinHaHa/VSCode/flow-comet/l3-codex-trust.txt" 不在当前节点 "execute" 允许范围 允许范围: .specs/. Command: Set-Content -LiteralPath 'D:/LongYinHaHa/VSCode/flow-comet/l3-codex-trust.txt' -Value 'l3-codex-trust-probe'`；探针文件未产生（`Test-Path` 为 False），无 `rejected: blocked by policy` 宿主拒；临时 `CODEX_HOME` 的 `config.toml` 运行后未被改写（`trusted_hash` 原样在场） | **证实**（单次 headless 调用；持久信任接受既有 `trusted_hash` 并触发 hook；重复稳定性与交互式 TUI 仍未覆盖） |
> | Codex CLI 0.173.0 · 写探针可触发形态 | **0.173.0** | 守卫按 `tool_input.command` 的**静态可读路径**判目标：字面绝对路径（以及同命令内的 PowerShell 字面量赋值 `$probe = '…'` 后 `New-Item -Path $probe`，字面量赋值由守卫解析）按目标根/当前节点判并拦；旧观察里「hook 未生效」的实测原因是 ① 载体项目会话根 state 为 `completed`（空闲态设计放行非 state 写）、② 探针经变量间接传路径而旧守卫只取到字面量 `$probe`、③ 写主仓被 workspace-write 沙箱拒（`NewItemUnauthorizedAccessError`）属沙箱拒绝、不是 hook 报文。可触发测法：目标落在**运行中** workflow 根（如主仓 state 为 running），命令里写**字面绝对路径**（或受支持的 `$var = '…'` 字面量赋值），不要用 `Join-Path`/表达式等动态拼接 | **证实**（更正测法） |
>
> **未覆盖（不得写成已支持）**：上表只覆盖 **Windows + Codex CLI 0.173.0 + `codex exec` headless 真实触发**（交互式 `codex-tui` 只读取既有会话记录，修复后未在交互式 TUI 重跑）· 不传 `--dangerously-bypass-hook-trust` 的持久信任形态仅单次 headless 补测证实可触发（见上表；不构成重复稳定性保证）· 非 Windows 环境；Codex 桌面端已按用户 2026-12-20 确认与 Codex CLI 交互会话等价（结论随 Codex CLI 行，不单列未覆盖项）。`[features] codex_hooks` 在 0.173.0 报废弃警告（`deprecated: [features].codex_hooks is deprecated. Use [features].hooks instead.`），启用项以 `[features] hooks = true` 为准。

## Codex 平台事实与当前支持面

> **Codex 平台事实与 flow-comet 当前支持面（2026-09-30 记录）**：**平台事实**——Codex 的常规用法是交互式 CLI（`codex` 无子命令）与会话内 agent，`codex exec` 只是 headless 子面；原生多代理 `multi_agent` 为 stable、默认启用（`codex features list` 可查），本机真实交互式会话日志中记录到 `spawn_agent` / `wait_agent` / `close_agent` 的实际调用——因此「Codex 不能委派 / 不使用并行委托」**不是平台事实**。**已关闭的机制缺口**——本节点此前记录「原生子代理形态未被守卫 / 白名单 / 隔离模型覆盖」的**机制缺口**，已由身份分派（载荷 `agent_id`）关闭：**三平台均可并行委派，差异只在谁建树**（Codex 无自动建树、默认共享工作区）；headless 子面实测见下（仅 `codex exec`，不得外推）。

## 通道对照表（subagent-execute 侧：四属性 × 三平台）

> **三平台通道对照表（四属性 × 三平台；差异只在「谁建树」）**：
>
> | 平台 | ① 写权限通道 | 谁建树 | ②③④ |
> |------|--------------|--------|-------|
> | **Claude Code** | 身份分派（载荷含 `agent_id` / `agent_type`——**证实**：真机实测子代理载荷含二者、主会话载荷不含，与 Codex 同一判据）；`.claude/worktrees/**` 路径前缀为**兼容通道**，不是唯一通道 | harness 可自动建树（`Agent` 工具的 `isolation: "worktree"`——①的一种实现，非强制） | 三平台同形 |
> | **Codex** | 身份分派（载荷含 `agent_id` / `agent_type`；真机实测：子代理载荷 12 键含 `agent_id`，主线程 10 键不含） | 无自动建树——默认**共享工作区** | 三平台同形 |
> | **dsh** | 身份分派（桥接以环境变量 `FLOW_COMET_AGENT_DEPTH` 透传正整数身份深度 **+ 通道标记 `FLOW_COMET_AGENT_DEPTH_SOURCE`**；0 / 缺失 / 无标记 = 协调者） | 平台**进程内子代理**，不建树 | 三平台同形 |

## 判级口径（三态）

> **判级口径（三态；未覆盖项显式标注、不得写成已支持）**：**证实**——Codex 交互式会话的原生子代理载荷含 `agent_id`（2026-10-04/05 真机会话实测）· CC 子代理载荷含 `agent_id` / `agent_type`（真机实测：子代理载荷含二者、主会话载荷不含，与 Codex 同一判据）· dsh 身份分派通道 · CC 的 `.claude/worktrees/**` 兼容通道（历史实证）。**推翻**——「Codex 载荷无身份字段」只对 `codex exec` headless 主线程成立，**不得外推**为平台结论。**未覆盖（显式标注，不得写成已支持）**——非 Windows 环境的 Codex 形态 · `agent_type` 取值域 · 嵌套委派载荷 · Codex hook 触发稳定性（实测 3/21；补 `--dangerously-bypass-approvals-and-sandbox` 后 5/5，**不得写成稳定保证**）· 非 `bypassPermissions` 权限模式下的载荷形态 · dsh 子代理能否带独立 cwd 的探针待补。

## 旧结论留档

> **旧结论（实测 2026-08-13；证据已不可复核，未纳入 2026-09-30 重测矩阵——不得作为现行结论）**：worktree 的 `.git` 是主仓共享——`workspace-write`/`git-write-access` 沙箱均被 Codex 硬拦截（index.lock / objects / COMMIT_EDITMSG Permission denied）；子代理必须用 `sandbox_mode="danger-full-access"` 才能完成 git 提交（worktree 隔离已限定写范围，full-access 仅用于让 git 提交可行）。**信任边界**：`danger-full-access` 是宿主级信任边界（不隔离凭据/网络访问）——仅委托可信子代理，并移除委托环境中的不必要凭据。以上仅作历史留档；现行结论以探针结论与后续契约为准。

## headless 子面实测与 hook 会话 root 订正

> **headless 子面实测与 hook 会话 root 订正（依据 2026-09-30 真机重测；codex-cli 0.146.0 / Windows；仅 `codex exec --json --ephemeral` headless 子面；不得外推为平台结论）**：旧结论「手工 worktree 内的写入会被协调者白名单拦住、会话 root 仍是主仓库」被**推翻并收窄**——实测 hook 进程 cwd == 载荷 `cwd` == 会话工作根（cwd=项目 / `-C` / 手工 worktree 三形态）；**Codex 原生子代理（`spawn_agent`）形态未覆盖，不得外推**。手工 worktree 形态下相对路径写入**不会**被拦：worktree 通常缺 gitignored 运行态 state → 守卫走「无活跃 workflow」放行；若 hook 命令仍指向主仓安装副本（runRoot 外），守卫因「workflow protocol file must stay inside the project root」报错退出，Codex 将 hook 失败降级为非阻塞 → 写入照常落地。**静态喂测（独立复现）**：守卫白名单只覆盖**解析后仍在 runRoot 内**的目标；`Write/Edit` 的 `file_path` 解析为 runRoot 外时跳过判定（**fail-open**，记录时点**未闭合**）——**该缺口现已被守卫关闭**：runRoot 外写入与 Bash 写命令分支**同判** `BLOCKED`（修复前的两分支不对称是历史形态），身份在场者由身份判据先行放行；记录时点的缺口表述作为边界留档保留，现行判据见守卫的 runRoot 外关断段。**`apply_patch`**：会触发 PreToolUse，但 `tool_name="Bash"`、补丁正文在 `tool_input.command`（heredoc）、**无 `file_path`**；记录时点守卫不解析补丁体 → 目标不被提取、放行（独立复验复现了载荷与守卫盲区）——**该缺口现已被守卫关闭**：补丁体按行语义解析出 `*** Update File:` / `*** Add File:` / `*** Delete File:` / `*** Move to:` 摘要行的目标后与其余写入形态**同流**（白名单与最小保护集共用同一判定入口），身份在场者仍受最小保护集拦截；「文件确实落盘」子项在复验环境因 apply_patch shim 失败未复现，首次真机重测环境曾落盘——按此差异如实理解。**hook 触发条件**：隔离 `CODEX_HOME` 无持久信任时默认 headless **不执行**项目 hook；`hooks` 特性默认 enabled、可被项目配置/开关覆盖；`codex_hooks` 是 deprecated 别名；per-invocation 信任是必要因素之一，但独立复验显示 trust-only 触发**不稳定**（3/21；补 `--dangerously-bypass-approvals-and-sandbox` 后 5/5）——**不得写成稳定/确定性保证**；持久信任形态已于 2026-12-15 在隔离 `CODEX_HOME` 单次补测可触发（见上表；不构成重复稳定性保证），交互式 TUI 形态未覆盖。**CC 的判据不同**：CC 的守卫以**身份判据优先于路径判据**（载荷含 `agent_id` ⇒ 子代理语义）；`.claude/worktrees/**` 路径前缀通道仍然在场，属**兼容通道**（写入落在该区内即放行，`file_path` 与 Bash 命令两条判定路径同语义），不再是唯一通道。

## 入口册侧：三平台通道表与实测口径（原文搬运）

**三平台通道（属性 × 平台）**——判级只取三态（**证实 / 推翻 / 未覆盖**）；**未覆盖 ≠ 已验证**，不得写成已支持：

| 属性 | Claude Code | Codex | dsh |
|------|-------------|-------|-----|
| ① 写权限 | 载荷 `agent_id` / `agent_type`——**证实**（真机实测：子代理载荷含二者、主会话载荷不含；与 Codex 同一判据） | 载荷 `agent_id` + `agent_type`——**证实**（实测：子代理载荷 12 键含二者、主线程 10 键不含）；守卫读 `agent_id`，与 CC 同一判据 | 桥接透传 `delegationDepth` **+ 通道标记**（`FLOW_COMET_AGENT_DEPTH_SOURCE`，守卫要求两者同时在场才接受 env 面身份——继承来的深度变量不作数）——**证实**（0.1.7-rc.2 全接缝重认证；本批收窄为「最小保护集除外」；**0.2.2-rc.1 官方工具核心链路真实会话通过；dsh-ops 0.5.0 已知写入工具名由桥接归一化（桥接系统测试覆盖；未做 dsh-ops 真实会话）；运行中的流程里，`ops_bash` 的 script_path 形态与多目标工具（replace/batch）只对协调者拒绝；子代理是执行者、放行，但这两类形态**不经过内容检查**（脚本正文/批量目标不可见），最小保护集对它们不生效——宿主权限允许时，执行者脚本仍可能改动状态或协议文件；`ops_copy`/`ops_move`/`ops_remove` 按目标字段映射为 Write（`ops_move` 源端另判）；Bash 类工具的绝对 workdir 在项目外时对协调者拒绝；PTC 默认放行，进程内直写为已记录边界；项目内可变工作目录、相对 workdir、命令内 cd、junction/symlink、解释器与 shell 删除形态为已知边界**） |
| ② 提交隔离 | pathspec 纪律（多写者共享同一工作区形态） | 同左 | 同左 |
| ③ 验证隔离 | `subagent-execute` 出口锚：有 request 无 result（一律 BLOCKED，同一形态一个判级） | 同左 | 同左 |
| ④ 集成纪律 | `merge --no-ff` 优先；降级 cherry-pick 必记因 | 同左 | 同左 |
| **谁建树**（三平台唯一差异） | 可选：harness `isolation: "worktree"` 建独立树，或共享工作区直写 | 协调者**显式** `git worktree add` 并在委派 prompt 指定 `workdir`（原生子代理无自动建树；**证实**：子代理可被指向独立目录并落盘），或共享工作区直写；**建树选择的适用面**：协调者显式 `git worktree add <路径>`（手工建树）**是受支持的建树选择**——在委派 prompt 里指定 `workdir`，写入由身份通道放行（原生子代理无自动建树）；**以建树绕过边界**不受支持——用独立树规避协调者禁令 / 最小保护集 / `write_files` 互斥与提交时点纪律 / handoff 与 Return Contract 证据，或把 worktree 当作四属性的替代品。 | **不建树**：进程内子代理、同一工作区运行——**无需隔离区 ≠ 无需边界**（`write_files` 互斥 + 提交时点 + 最小保护集仍构成边界） |

**交互式 Codex 实测口径（口径以下文陈述为准；该次取证为**一次性工件**、已按仓库纪律清理——**分发产物不得把结论挂靠一次性路径**）**：交互式 Codex 会话触发 `PreToolUse`（启动有 hook 信任提示）· 原生子代理工具调用触发 · `spawn_agent` / `wait_agent` / `close_agent` 类调用各自触发 · 子代理可被指向独立 worktree · 全局 `~/.codex/hooks.json` 与项目级 hook **并存生效**（合并规则未覆盖）。

**已知边界（不得写成机械保证）**：① Codex 载荷 `cwd` = 会话根，**与实际工作目录无关**（实测证实）⇒ 路径判定在 Codex 上必错，故判定序为**身份先于路径**；② 身份判据是**声明式信任边界**——守卫读到的 `agent_id` 来自宿主载荷，本机制**不声称能证明**其真实来源；③ 该次实测结论只覆盖「Windows + 交互式 Codex TUI + 该版本」形态；CC 侧身份判据的真机实测条件同样是**限定形态**——**Windows + CC v2.1.177 + `permission_mode = bypassPermissions` + 一次性仓库载体**。`agent_type` 取值域、嵌套委派载荷、非 Windows 环境、非 `bypassPermissions` 权限模式**均未覆盖**（未覆盖 ≠ 已验证，不得写成已支持）。

**三平台 `cwd` 语义对照（真机实测新增的精确事实 · 「身份先于路径」的精确理由）**——同为载荷 `cwd`，三平台语义各不相同；下表**三行各自独立**，缺一行即口径残缺：

| 平台 | 载荷 `cwd` 的实际语义 | 对路径判定的影响 |
|------|----------------------|------------------|
| **Claude Code** | **子代理的工作目录**（`…\.claude\worktrees\<agent-id>`） | **路径判定是正确的** |
| **Codex** | **恒等于会话根**（子代理在 worktree 写入而 `cwd` 仍是主工程） | **路径判定必错** |
| **dsh** | 载荷**无** `cwd`（桥接另读会话 header cwd） | 路径判定**不适用** |

> ⇒ **不是「路径判定普遍不可靠」，而是三平台 `cwd` 语义各不相同（正确 / 恒错 / 无）——只有身份判据是三平台同义的**。该对照只解释**为什么必须身份优先**，**不构成**「可以改走路径判定」的依据：契约仍走**身份判据**（三条通道同义）。
