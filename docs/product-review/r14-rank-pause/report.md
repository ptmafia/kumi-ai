# r14 两个 P0：「最差的 3 个」名单二选一、「准备暂停」不出确认卡

来源：验收前真实复测（2026-10-19）P0-2、P0-3。工具调用参数取自 3008 库只读副本（events 表），见 `r14-tool-args.txt`。分支 fix/r14-rank-pause（HEAD fecafc81），已合入 main。

## 根因

**P0-2 名单二选一。** 12 次「上周 ROAS 最差的 3 个」里 5 次模型给 `compute_metric` 传了 `sample: "all"`（用户没要求），其余参数完全相同。全比时结果是零转化活动里花费最多的 3 个；且全比时服务端不记 `sample`，「我做的选择」里没有「比哪些广告活动」，用户看不出口径变了。

**P0-3 「准备暂停」不出确认卡。** run_36d8e645：模型带 `sample: "all"` 排名 → `query_objects` 按 3 个编号读状态，20 秒到时标 `truncated`（其实 3 条都回来了）→ 模型据此说「都已暂停」，没调用暂停动作，服务端的逐个核对没跑。就算调用了：批量计划时取不到现状的对象被当成「找不到」跳过，全部跳过时直接拒绝。

## 修法（最小改动）

- `sample: "all"` 必须带 `sampleQuote`（用户原话），用现有 `heard` 原话引证核对；对不上就按默认口径算并在 `answerNotes` 说明（`server/ontology/tools.ts`）。
- 两种口径都显示「比哪些」：全比时显示「有花费的全部 N 个，含 M 个没有转化价值的」，可一键改回（`shared/ontology/trust.ts`、`assumptionView.ts`，中英日文案）。
- 暂停前按编号实时核对；读不到现状但最近取到过编号的对象不跳过，列进确认卡标「状态未知」，确认后照常执行；在投的照常列入，确认已暂停的照旧跳过（`actions.ts`、`live.ts`、`action-tools.ts`、`PreviewPanel.tsx`）。动作工具说明加一句（中文）：服务端会逐个核对，不要凭先前读到的状态就不调用。
- 文档：`docs/API.md`。

## 测试

先写失败测试（参数照 r14 原文）：`tests/trust-model-visible.test.ts`「r14 P0-2」、`tests/ux-sensible-defaults.test.ts`、`tests/today-chat.test.ts`「r14 P0-3」。合入最新 main 后 check / lint 通过，sqlite 6677 项 0 失败，pg 4 组独立库 0 失败。

## 稳定性对照（三侧独立假平台，基线 main 4f86754a / A/A / 修后 eb36ff52）

| 用例组 | 基线 | A/A | 修后 |
|---|---|---|---|
| 正式一组合计（3 轮） | 108/111 | 106/111 | 108/111 |
| T-rank-zero | 2/3 | 2/3 | 3/3 |
| ML-rank | 44/45 | 45/45 | 45/45 |
| 能力 5 | 12/12 | 12/12 | 12/12 |
| ML-pause（正式 + 加跑） | 132/135 | 129/135 | 130/135 |
| T-rank-pause（正式 + 加跑） | 5/9 | 3/9 | 5/9 |

首字 P50 / P90：基线 6.8 / 13.2s，A/A 7.3 / 14.0s，修后 6.2 / 10.5s；配对差 A/A +289ms、修后 −415ms。

说明句语言：英文版让 ML-pause 答成中文 17/270（基线 7/270、A/A 9/270），改中文版 5/135，与 A/A 持平，故用中文（ef5ec890）。

## 还剩的问题（三侧都有）

1. 说了要准备暂停却没调用动作：T-rank-pause 约一半次数只出名单卡、嘴上说「请确认」。
2. 拒绝确认后又重提确认卡 / 被说成「系统拦下了」。
3. `query_objects` 按编号读也整页翻到 20 秒、3 条都回来仍标 `truncated`。

数据：`final/`、`final-focus/`、`explore-en/`、`explore-focus/`、`agg-output.md`；脚本：`run.sh`、`focus.sh`、`pg.sh`、`agg.py`、`r14-tool-args.py`。
