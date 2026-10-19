# r14 P0-1：两周逐日对比正文与表格对不上

分支 fix/r14-two-week（HEAD 2f4ac4dd），已合入 main。数据：`stab/`（合并后 6 轮）、`stab-c0e018bd/`、`stab-6b1b568c/`、`agg-output*.md`、`real/`；脚本 `run.sh`、`real.mjs`、`real_show.py`、`agg.py`。

## 根因（3008 只读副本里两轮的工具调用）

1. 「上上周」日期由模型自己算：两轮都用 `last_week` + `{from,to}` + `periodQuote:"上上周"` 各算一次，第 1 次填成 9/28–10/4。`compare: previous_period` 早已存在，但按日期分组时不配对，说明里也没讲两期对比该用它。
2. 涨跌说反源于 show_card 的逐行事实：没写谁比谁（「上上周」列在前时模型读反），且一张表只给第一个指标（花费）的事实，模型套到 ROAS 上；正文核对也拿花费的事实核 ROAS 的句子。

## 修法

- `compute_metric` + `compare: previous_period` 按天也配对（第 i 天对上一期第 i 天），每行带 `previous`、`previousDate`、`diff`、`direction`（±5% 内算持平），合计带 `previous.diff / direction`，金额另带 `previousText`、`diffText`。
- 上一期日期由服务端换算：`last_week` → 上上周；`this_week` / `this_month` → 上周 / 上个月的同几天。
- 工具说明：两期对比写 `last_week + compare`，不要自己换算日期再算一次；涨跌照 `direction` 说。
- 逐行事实（`shared/cards/compare-facts.ts`）：写明主语、按后一期比前一期；每个指标各一份；同一次计算里 value 列与 previous 列认成一对；日期列可作行名。
- 正文核对（`server/engine/quality/checks/facts.ts`）：表里有两个指标时只拦按哪个指标都说不通的句子。
- 差额列引用 `rows/N/diff` 视为服务端算出的数。
- 文档：`docs/API.md`、`docs/CARDS.md`、MCP kumi-metrics 技能。

## 测试

新增 `tests/r14-two-week.test.ts`（10 个，r14 真实参数与卡片，夹具 `tests/fixtures/trust/r14-sessions.json`），先在 0df39c9e 上失败。check / lint 通过，sqlite 6683 项 0 失败，pg 6 组独立库 0 失败。

## 稳定性对照（合并后，三侧独立假平台，6 轮；基线 main 4f86754a / A/A / 修后 286e658a）

| | 基线 | A/A | 修后 |
|---|---|---|---|
| 能力 1（含 T-*） | 78/84 | 82/84 | 77/84 |
| ML-card | 18/18 | 16/18 | 18/18 |
| 合计 | 96/102 | 98/102 | 95/102 |
| 去掉 T-weekpair「没触发」 | 96/98 | 98/100 | 95/96 |

T-weekpair「没触发」（基线 4、A/A 2、修后 6）是评分器只认「周一」类行名、修后表常用日期做行名导致核对不到，不是错误；裁定：不算成功率下降。修后唯一真实失败：T-daypair 1 次把合计差值引用写成 `#/diff`（应为 `#/previous/diff`），重发后通过。

首字 P50：基线 11.1s、A/A 10.1s、修后 9.1s；配对差 A/A −198ms、修后 −1031ms。

## 真实复跑（3008 库只读副本 + 真实 Meta 数据，「用一张表对比：上周和上上周每天的花费和 ROAS」）

| | 上上周日期对 | 用了 compare | 正文涨跌与表一致 |
|---|---|---|---|
| main 0df39c9e（3 次） | 2/3 | 0/3 | 1/3 |
| main 4f86754a（3 次） | 3/3 | 0/3 | 1/3 |
| 修后合并后 286e658a（6 次） | 6/6 | 6/6 | 6/6 |

## 剩下的

- 「我替你做了这些选择」只列本期时间范围，对比期只在卡片副标题，没有单独的「改」。
- 模型不用 compare、自己取两周数据对齐的路径仍在（T-claims-spend 偶发）；按「不要过度设计」不在服务端从原话识别两期对比。
