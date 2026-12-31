---
name: flow-comet-integration
description: "flow-kit INTEGRATION 阶段协议：集成验证 + UAT + 失败诊断（≤3 轮）+ LESSONS 提名 + 归档。flow-comet verify/archive 节点的 flow-kit 增强。"
---

# flow-kit INTEGRATION Protocol

本 Skill 为 flow-comet 的 verify 和 archive 节点提供 flow-kit 的集成验证和归档流程。

> **模板权威**：本技能产出工件的段形 = **上游模板 + 本仓登记的增量段**——唯一权威 = `flow-kit/templates/**`（段与正文），条件段 / 结构子段 / 增量段与指纹由 `../flow-comet/reference/artifact-templates.json` 登记；`.specs/archive/**` 是历史证据、**不是模板来源**——不得以「上一轮就是这么写的」对齐段形。

## 加载

读取 `flow-kit/prompts/7-integration.md` 并按其执行。

### 集成验证（verify 阶段）

1. **跑全套自动化**：全量单测 + 集成测试 + 类型检查 + 构建
2. **引导人工 UAT**：逐条执行 TEST.md 中的 UAT 脚本
3. **失败诊断**：root cause → fix-plan → 回到 execute 修复 → 重跑
   - **自动重试 ≤ 3 轮**（R2.6），超限暂停等人工决策

### LESSONS 提名（archive 前必跑 · 判据单一权威在本册）

扫描本次 change 的所有 `*-SUMMARY.md`（重点「决策与偏差」段）与遗留 `*-PROGRESS.md`（「已排除方案」段），按提名条件逐条筛选：
- 调试/试错耗时 > 30 分钟 → 提名
- 错因不限于本任务（其他任务也会撞上）→ 提名
- 6 个月内有合理概率被再次尝试 → 提名
- 其余一律不提名（避免污染 `.specs/LESSONS.md`）

提名动作：新条目编号 = 当前最大编号 + 1（续 `L-NNN`），插入 `## 条目区` 末尾（文件内升序，继续现有编号）——**禁止文件尾追加与乱序插入**；同时扫既有 active 条目，被本次结论取代 / 废弃的更新其状态。**不归档** `.specs/LESSONS.md`（项目级常驻，跨 change 累积）。

> 本段是提名判据的**单一权威**（本册同时是 verify 与 archive 两节点的 Required Skill，判据必然在上下文里）；各节点册的同口径表述一律**以本册为准**——同一口径多处表达必分叉。

### 归档（archive 阶段）

> **硬规则（先于任何动作）**：archive 节点的**技能加载声明必须先于任何动作，尤其先于搬目录**——先用 Skill 工具加载 `flow-comet-integration`，再照抄 `flow-comet-archive` 册的 `skill-load` 命令写下声明标记，之后才开始下面的步骤。移动目录之后补声明 / 补记录仍可完成（引擎按状态判身份、按解析到的目录读写标记），但那是**恢复路径**；规范顺序永远是**先记录、后搬目录**。

1. **准备**：LESSONS 提名（本册上段）与遗留清单（`KNOWN-ISSUES.md`：每条四字段 = 来源 / 延期理由 / 再现 / 跟进；形状、段名与来源形态见 `flow-comet-archive` 册与 `../flow-comet/reference/KNOWN-ISSUES-template.md`——**已知限制来源只认两种规范形态**：`已知限制 · <类别>（待用户裁决）`，或 `已知限制 · <类别>（用户裁决：接受为已知限制 — <非空理由>；出处：<出处>）`；出处形态与类别清单以该册/模板为准）就位——本步只写工件，不动目录。
2. **记录**：`node .claude/skills/flow-comet/scripts/workflow-state.mjs record archive '<evidence JSON>'` 写下归档证据——**搬目录之前的最后一件证据动作**。
3. **预检与确认**：`node .claude/skills/flow-comet/scripts/workflow-guard.mjs exit archive --preflight`——**搬目录前的主判点**（只读，不搬目录、不写 state）：按形状 / 来源 / 覆盖三项判活动目录的遗留清单（已知限制来源只认两种规范形态，见 `flow-comet-archive` 册/模板），缺遗留清单即 BLOCK，不合规时**不得搬目录**（引擎只拒绝，不替你挡住 `mv`）。通过后把**全部**条目逐条展示（标题 + 来源 + 跟进）并取得用户确认；**待裁决项须在展示后取得用户裁决**、改写为带规范出处的已裁决形态并**重跑预检再确认**；预检之后改过清单，必须重跑预检并重新确认。用户可显式说「不用列，直接归档」免去逐条展示，但**不豁免门**（预检仍须通过）。
4. **搬目录**：`.specs/<change-id>/` → `.specs/archive/<YYYY-MM-DD>-<change-id>/`——本流程唯一的不可逆动作，排在声明、记录与预检之后。
5. **登记**：`.specs/CHANGELOG.md` 顶部按日期倒序插入一行——**跟随项目既有格式**（非表格格式同样在顶部插入，不强制转表格；guard 的倒序检测只针对表格格式行）——完整协议见 `flow-comet-archive` 册；**不归档** `.specs/LESSONS.md`（项目级常驻）。
6. **通知与出口**：向用户列出遗留清单并告知沉淀候选 → `workflow-guard.mjs exit archive --apply`（**搬目录仍是 `exit` 的前置**）。搬后出口用**同一道门**复核归档遗留清单：复核不过只改本 change 自己的归档清单再重跑；成功后打印 `POST-ARCHIVE` 提示块（归档路径 + 交接八步要点 + 三条硬边界），交接段只读。
   - 出口打印 `NEXT: done` 之后的**交接**：步骤权威在 `flow-comet-archive` 册的「归档完成后的交接」段（触发时机 / 顺序 / 不阻断归档 / 不做任何分支操作），载体探测与操作矩阵见 `../flow-comet/reference/post-archive-handoff.md`；本步的 exit 顺序与出口判据不变。

DESIGN.md § 9 架构沉淀建议留待 A-evolve 批量同步。

## 产物

- `.specs/<change-id>/UAT.md`
- `.specs/archive/<YYYY-MM-DD>-<change-id>/`
- 更新的 `.specs/CHANGELOG.md` 和 `.specs/LESSONS.md`

## 状态推进

归档操作必须用户确认后才执行。失败诊断的自动重试由 verify 节点管理（机器计数 verifyFailures，≤3 次，第 4 次暂停等用户决策）。
