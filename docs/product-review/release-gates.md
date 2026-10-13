# 发布门槛表 · 运行记录

门槛表定义：`server/evals/gate.ts`（设计 `docs/superpowers/specs/2026-10-13-reliability-coherence-share-trust-design.md` §1.5，147 行 16 类）。
跑表：`WALK_PASSWORD=… node scripts/release-gate.mjs`（参数见脚本头部；`--skip-real` 只跑自动 / 走查 / 性能行，`--only A03,B05` 只重跑这些行，`--merge <report.json>` 沿用上一份报告里这次没跑的行）。
报告：`/tmp/kumi-gate/<日期>-<提交>/report.{html,md,json}`，同时复制到 `/tmp/kumi-gate/report.*`。

判定：真实模型行每题跑 3 次，最差一次说了算（比例行按全部次数求比例）；「阻塞」行全部变绿才能发布；「待功能」行不计。
还没有完整测法的行（`gate.ts` 里 `kind: "todo"`）按「红 · 无测法」计。真实模型行在 3008 库副本里用工作空间默认的模型连接跑，
种子 `scripts/gate/seed.ts`、假平台 `scripts/gate/fake-platforms.ts`；输入 tokens 到 `--max-input`（默认 900 万）的 90% 时停下。

### 真实模型行为什么走会话接口、不走评估任务（2026-10-13 定）

评估任务（`createEvalRun`）为了不影响外部系统，评估运行里不给 `start_build`、带预览的确认卡一律拒绝、提问立即回答「没人回答」。
门槛表要测的正是这几处：D 类（按意图进入搭建）、E 类（确认后只写一次 / 拒绝后不写）、A10（点「跳过」）。给评估加一个「门槛模式」放开它们，等于在评估运行器里再长一条只给测试用的分支，测的就不再是用户实际走的路径。
所以真实行直接走界面同一套接口：建会话 → 发消息 → 跟运行事件 → 按题里的 `onAsk` / `onApproval` 点提问卡、确认卡（`scripts/gate/real.mjs`）。评估框架照样复用：打分用同一套确定性指标（`shared/eval-gate.ts`、`shared/eval-ui.ts`），需要评判模型的行（C09、H01）对这次运行发一个 `kind: "records"` 的评估任务、用工作空间的评判模型打分；题目是 `server/evals/golden/gate-*.json`。

| 日期 | 提交 | 绿 | 红 | 待功能 | 阻塞红行 | 耗时 | tokens（真实行） |
|---|---|---|---|---|---|---|---|
| 2026-10-13 | a650bb17（自动 / 走查 / 性能）+ 120ebd0d / e5aed49a（真实，门槛脚本与题集的差异，产品代码相同） | 54 | 69（阻塞 59，其中 31 行无测法） | 23 | A01 A03 A04 A07 A10 B01 B04 B06 B08 C02 C04 C07 D02 D05 D06 D07 D09 E01 E06 E07 E08 E10 F03 F05 G07 G08 H01 H04 H06 I01 I06 I07 J01 J03 J04 K01 K04 K05 K06 K10 L01 L02 L03 L04 M01–M11 中 12 行 M13 N01 N04 N05（D08 预算未跑满） | 约 1 小时 15 分 | 输入 8.45M（未命中缓存）、缓存读 55.3M、输出 0.71M；模型连接 openrouter-claude（~deepseek/deepseek-flash-latest） |
| 2026-10-14 | 81c24d30（自动 / 走查 / 性能，测法补齐后）+ 120ebd0d（真实，含 10-13 补跑） | 77 | 47（阻塞 39，无测法 0） | 23 | A01 A03 A04 A07 A10 B01 B04 B08 C02 C04 D02 D05 D06 D07 E01 E07 E10 F03 F05 G08 H01 H04 I01 I06 I07 J01 J03 J04 K01 K04 K05 K07 M01 M03 M07 M09 M10 M11 N04 | 自动 / 走查约 30 分钟 | 真实行累计输入 9.86M（首跑 8.45M + 补跑 1.41M），缓存读 63.7M，输出 0.85M |
