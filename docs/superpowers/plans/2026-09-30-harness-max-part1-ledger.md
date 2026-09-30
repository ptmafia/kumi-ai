# 第一部分执行账本（Phase 0–2）

## 基线（main @ fc43f5a，2026-09-30）
- `npm test`：885 tests，885 pass，0 fail，14.2s
- `npm run check`：0 错误

## spike 结论（2026-09-30）
- S1：同一 AgentHarness 上两条 lane 并发 `prompt` 均成功，各自 `watch` 只收到自己的事件。
- S2：`toolContext: (context) => …` 与 `systemPrompt: (tc) => …` 按 `drive/prompt` 传入的 Context 值区分 lane；`lane.setActiveTools` 生效。
- S3：`navigateTree(parentId)` 后重发同一文本形成兄弟用户条目（共享 parentId）；再次 `navigateTree(旧用户条目)` 可切回，但 tip 落在用户条目本身——切分支应导航到该子树的叶子。`createAt: null` 建的 sub lane 根条目与主 lane 根级条目互为兄弟，树读取需按 lane tip 归属过滤。
- chord `withContextValue(key, value, parent)`，注意参数顺序。

## 任务进度
- Task 0 完成。
