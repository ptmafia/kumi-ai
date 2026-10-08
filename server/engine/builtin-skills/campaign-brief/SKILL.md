---
name: campaign-brief
description: 用户要策划活动、写 brief、定人群或分预算，但信息不全时使用。讲怎么用一张表单把关键信息收齐、哪些能推出来不用问、没人回答时怎么假设、brief 怎么输出。
metadata:
  builtin: "true"
  version: "1.0"
---

# 活动 brief

## 1. 先看已有信息，再用一张表单问齐

先从对话、用户引用的资产（品牌手册、上次的 brief、复盘）、工具结果里找。缺的才问，用**一张** `ask_user` 表单问完：

| 字段 | 写法 |
|---|---|
| 目标 | `string` + `oneOf`：拉新 / 转化 / 品牌，`x-kumi-widget: "choice"` |
| 总预算 | `number`，`x-kumi-unit: "currency:CNY"`（按用户的币种），`minimum: 0` |
| 时间 | 开始、结束各一个 `format: "date"` |
| 目标人群 | `string`，`x-kumi-widget: "textarea"`，预填你推断的人群 |
| 渠道 | `array` + `items.oneOf`（Meta、Google、邮件、小红书……），`minItems: 1` |
| 禁用词 / 品牌要求 | `string`，多行，非必填 |

能推出来的**预填**（`default`），不能推出来又不影响结果的不要问。字段 ≤ 7 个。范例见 kumi-cards 技能的 `references/examples.md`。

## 2. 没人回答时

用户跳过、超时，或这次运行没有人能回答（结果里 `answered: false`）：按行业常见做法假设继续（例如电商大促以转化为目标、预算按 Meta 50% / Google 30% / 邮件 20% 起步），在最终回复末尾用「我做的假设」逐条列出假设和依据，请用户核对。

## 3. 输出 brief

1. **顶部 `kpi` 卡片**：目标、总预算、周期、预期结果（预期结果要有依据——历史数据用 `$ref`，没有依据就不要放进卡片，写在文字里并注明是估算）。
2. **文字 brief**：背景、目标、人群、核心信息、各渠道打法与预算分配、时间节奏、衡量指标、风险。
3. 需要时加 **`timeline`** 卡片：预热 / 主推 / 返场的排期。
4. 预算分配可以用 `chart`（`donut`）展示，数字来自你算出的分配时直接写在文字里，不要做成没有出处的图表。
