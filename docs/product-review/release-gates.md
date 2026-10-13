# 发布门槛表 · 运行记录

门槛表定义：`server/evals/gate.ts`（设计 `docs/superpowers/specs/2026-10-13-reliability-coherence-share-trust-design.md` §1.5，147 行 16 类）。
跑表：`WALK_PASSWORD=… node scripts/release-gate.mjs`（参数见脚本头部；`--skip-real` 只跑自动 / 走查 / 性能行，`--only A03,B05` 只重跑这些行，`--merge <report.json>` 沿用上一份报告里这次没跑的行）。
报告：`/tmp/kumi-gate/<日期>-<提交>/report.{html,md,json}`，同时复制到 `/tmp/kumi-gate/report.*`。

判定：真实模型行每题跑 3 次，最差一次说了算（比例行按全部次数求比例）；「阻塞」行全部变绿才能发布；「待功能」行不计。
还没有完整测法的行（`gate.ts` 里 `kind: "todo"`）按「红 · 无测法」计。真实模型行在 3008 库副本里用工作空间默认的模型连接跑，
种子 `scripts/gate/seed.ts`、假平台 `scripts/gate/fake-platforms.ts`；输入 tokens 到 `--max-input`（默认 900 万）的 90% 时停下。

| 日期 | 提交 | 绿 | 红 | 待功能 | 阻塞红行 | 耗时 | tokens（真实行） |
|---|---|---|---|---|---|---|---|
