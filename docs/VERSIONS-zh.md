<div align="right">

[English](VERSIONS.md) · [中文](VERSIONS-zh.md)

</div>

# 版本与兼容性

## 版本策略

| 项 | 说明 |
|----|------|
| **当前版本** | v1.8.1。发布真相：[CHANGELOG-zh.md](../CHANGELOG-zh.md) + git tag（发布步骤创建）；README 徽章镜像；`skills/flow-comet/INSTALLED_VERSION` 为安装副本元数据（源仓库 git describe）。dsh 平台（经 `prepare-env --platform dsh`）在项目级技能副本中携带同一版本标识，npm 包则在 `package.json` 中携带同一版本。v1.0.0 = 首个稳定版：8 节点工作流 + 三层防御 + guard 校验体系 |
| **版本策略** | 语义化版本：新功能发布 → minor（1.2.0）、bug 修复 → patch（1.1.1）、破坏性变更 → major（2.0.0）；每次功能发布完成时 bump |
| **版本记录面** | 十处保持一致，由 CI 在发布面对账强制：发布 git tag；安装副本标识 `skills/flow-comet/INSTALLED_VERSION`；npm 包的 `package.json` 的 `version`；dsh 桥接的版本标记——其标记行与导出的常量与安装副本标记保持一致；以及按语言各计一处的文档面——README 徽章 ×2、本文档 ×2、CHANGELOG ×2。git tag + CHANGELOG 仍是版本唯一事实来源 |

## 依赖

| 类型 | 项 |
|------|-----|
| **最低要求** | [flow-kit](https://github.com/rihebty/flow-kit)（方法论与工件模板；安装器自动获取——锁定快照）；Claude Code |
| **运行时依赖（仅安装器 TTY）** | `@clack/prompts`（`package-lock.json` 精确锁版；仅 `prepare-env` 交互方向键多选使用——不可用时自动回退 readline） |
| **平台** | Claude Code（skill 体系，默认）；Codex（技能/规则/hook 经 `prepare-env --platform codex`，见[安装](INSTALLATION-zh.md#平台)）；DeepSeek Harness（项目级技能 + 全局桥接 loader，经 `prepare-env --platform dsh`，见[安装](INSTALLATION-zh.md#方案-d--deepseek-harnessdsh平台)）；不保证 Gemini/Cursor |
| **运行时** | Node.js ESM（Node ≥ 18）；工件语言与项目主语言一致 |

## 兼容策略

- 旧 change/旧 state 自动补默认字段（executionMode/branchMode/enablePrReview）；无分支 change 照常运行——向后兼容
- 旧 state 缺字段补默认；含已退役初始化标记字段的旧 state 被忽略（不报 schema 错误）。同一形态一个判级——一律 BLOCK，不再有渐进档（如 redEvidence/greenEvidence 缺失、纯字符串 handoff）
- 回归基线（两级）：`guard-self-test.mjs` 374 场景 + `system-test.mjs` 106 项全绿（每次改动后必须）
- dsh 平台：项目级技能副本携带与 flow-comet 发布版本同步的 `INSTALLED_VERSION` 标识；卸载经 `prepare-env --purge --platform dsh --yes`（见[安装](INSTALLATION-zh.md#方案-d--deepseek-harnessdsh平台)）

## 发布 checklist（每次发布收尾）

发布按**批次**进行：`dev` 积累功能改动后统一发布（一个发布 PR 对应一个批次）。发布前呈现**发布审批单**（包含改动 / 验证结果 / 版本号）并取得一次审批。

1. 更新 CHANGELOG（Added/Changed/Fixed——含 PR 链接）
2. 更新 README 版本徽章 + 版本状态
3. `git tag vX.Y.Z` + push --tags
4. prepare-env 发布到全部已安装副本（主仓 `.claude/` + 各目标项目）——功能改动时；dsh 上这一步同时重写 `$DSH_HOME/plugins/` 的全局桥接，分发后需重启宿主，并确认 loader 与项目副本都带上新版本
5. 从 tag 提交执行 `npm publish`（预发布版本必须显式 `--tag`）
6. 推送 tag（步骤 3）后由 `.github/workflows/release.yml` 自动创建或更新 GitHub Release：正文前半是对应的 `CHANGELOG.md` 版本段，后半接 GitHub 自动生成的 notes（`What's Changed` 与完整变更对比链接）；tag 带预发布后缀时自动标为 pre-release。若确需手动补建，正文与自动生成保持一致。
7. 将 `dev` fast-forward 同步到 `main`（发布 merge 后立即执行）——发布 PR merge 使 dev tip 成为 main 祖先，dev 上 `git merge main` 为零提交 fast-forward，dev 与 main 完全一致（无 sync merge 提交）
