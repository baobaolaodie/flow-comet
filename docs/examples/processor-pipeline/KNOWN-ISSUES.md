# KNOWN-ISSUES

## 遗留清单

- **percentile 的实现与测试分属两个 change**
  - 来源：REVIEW m-1 · [转待办]（用户裁决：接受延期 — 下一次统计相关改动时首修）
  - 延期理由：实现已由另一个 change 交付，本次只补测试，能力归属跨界
  - 再现：percentile 语义变更时，stats.py 的实现与本次补的测试可能对不上
  - 跟进：涉及统计聚合的下一个 change 把「语义与测试同源」列为验收项
- **chunk 的 max_size 只适用于序列元素**
  - 来源：已知限制 · 设计取舍（用户裁决：接受为已知限制 — 文档已注明该约束；出处：确认记录：docs/examples/processor-pipeline/REVIEW.md m-2）
  - 延期理由：补类型检查会改变 chunk 的公共签名，超出本次范围
  - 再现：对非序列元素（如 int）调用 chunk 时抛 TypeError，错误信息可读性一般
  - 跟进：下次改动 chunk 时补类型检查与友好错误

## 使用说明

- 逐项处置：修掉即删除该条；继续延期则在对应 change 的审查里保留 [转待办]
