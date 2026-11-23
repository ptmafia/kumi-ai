---
name: landing-page-analysis
description: 按上线数据改落地页、做 A/B 测试：根据区块数据给建议、让 AI 改某块、问哪块流失多、建或发布 A/B 测试时用。ptengine_page_blocks 读数，lp_block_suggest 交可撤回的改动。
metadata:
  builtin: "true"
  version: "1.0"
---

# 按上线数据改落地页（landing-page-analysis）

和 `lp-generation` 一起用：页面格式与编辑操作按它的 `references/v4-format.md`。这里讲「读区块数据 → 诊断 → 交出改动」。数据来自页面所在域名绑定的 Ptengine 档案，Kumi 用自己的模型读原始数据，不消耗 Ptengine 的 AI 额度。

## 1. 读数据

1. `ptengine_page_blocks { id, device, range }`：`device`、`range` 照用户消息里写的（「手机」= `phone`；「这一版上线以来」= `since_version`，「最近 7 天」= `7d`）。同时 `module_read { id }` 拿结构与 `rev`（两个可以一起调）。
2. 结果怎么读：
   - `blocks[]` 按页面顺序，`n` 是第几块；比率字段是百分数（`exitRatePct: 24.1` = 24.1%），`avgStaySec` 是秒。
   - `vsPage` 是与全页平均的差（百分点 / 秒），`vsPrevious` 是与上一版同一块的差；`previous` 为空表示上一版没有这块的数据。
   - `status`：`low_sample` 曝光不到 100 次（数字仅供参考，要说明）、`no_data` 这段时间没人看到、`not_tracked` 这个设备上没有这块；`isNew` 是这一版新加的。
   - `level: "page"`：只有整页数据，证据用页面级指标（不写 `block`）。
   - `level: "none"`：没有数据。照 `next` 告诉用户为什么、下一步点哪里——按钮就在编辑器区块数据层的空状态框里（例如「发布到我的域名」），指给他，不要让他去别的页面；**不编数字**。用户点「先按页面内容给建议」时按页面内容交建议（`evidence` 留空）。
   - 结果被拒、`error: "no_access"`：用户看不到档案，照结果里的话请他找档案所有者分享。

## 2. 诊断（先任务、后指标）

先想清楚这一页要访客做什么（购买、留资、预约）、每一块在叙事里负责什么（首屏抓注意、痛点共鸣、证据建立信任、中段 CTA 推一把、FAQ 打消顾虑），再看数字：

- **观察和解释分开**：观察是数据里写着的（「第 4 块流失率 24%，全页平均 12%」）；解释是推断（「按钮旁没有退款承诺，犹豫的人在这里走了」）。诊断两样都写，解释要能从页面内容找到依据，不确定就说「可能」。
- **看什么**：
  - 流失明显高于全页平均的块（首屏天然流失高，跟跳出率比，不跟其他块比）；
  - 停留明显短于同类块的长内容块（没被读）、停留很长但曝光很低的块（有用却很少人看到 → 往前移）；
  - 曝光率在某一块断崖式下降（前一块的结尾没给继续往下看的理由）；
  - 有转化率时：转化率高的块往前放、CTA 附近补上打消顾虑的信息；
  - 与上一版比变差的块（这一版改了什么）。
- **只挑 2–3 条最值得改的**，按影响排序；每条至少一条证据，最多三条。样本不足的块不作为主要依据，用到时说明。
- 数据只告诉你「哪里」有问题，「怎么改」按页面内容和 `lp-generation` 的策略（区块职责、叙事、行业与地域惯例）。

## 3. 交出改动

`lp_block_suggest { id, baseRev, device, range, suggestions }`，一次交 1–3 条（最好 2–3 条）：

- `title`：一句话的改法（用户的语言），例如「中段按钮补上退款承诺，用户之声移到它前面」。
- `why`：只写推断（为什么这么改），一两句，**不写数字**——数字由 `evidence` 显示；写了在证据、区块数据、页面内容里都找不到的数字会被退回。
- `evidence`：`{ block, metric, against }`——`block` 用 `blocks[].id`，`metric` 是 `impressionRate` / `avgStaySec` / `exitRate` / `conversionRate`（页面级：`bounceRate` / `avgDurationSec` / `exitRate` / `conversionRate`，不写 `block`），`against` 是 `page`（全页平均）或 `previous`（上一版）。**数字由平台从数据里取，你只指出看哪块、哪项、跟谁比**。
- `change`：和 `module_edit` 一样的 op 数组，基于 `baseRev` 的内容；只改这条建议需要的地方，一条建议就是用户点一次「采用」的一笔。几条之间尽量不改同一块（用户可能都采用）。
- 被拒：`stale_rev` 先 `module_read` 重读再交；`invalid_ops` 按 `rule` 改好再交；证据不对按原因改。

交出后对话里出现建议卡：每条有证据、改动摘要和「看改动」「采用」，采用是一笔可撤回的修订，**不会自动发布**。回复里不要逐条复述卡片，用一两句说总体判断（问题集中在哪）和建议先采用哪条；**引用数字照 `ptengine_page_blocks` 的结果原样写**（不自己换算、不凑整）；提醒改完要发布才会上线。

## 4. 之后

- 从「AI 改进建议」来的消息（「给第 N 块「…」出改进建议」）：同样按上面的做法交建议，只是诊断聚焦这一块（证据可以拿相邻块或全页比），1–2 条也行；不要直接 module_edit。
- 用户明确说「按第 2 条改」「就用第一条」：直接 `module_edit { id, baseRev, suggestion: { step: 那次 lp_block_suggest 的步骤编号, key: "s2" } }`，与卡上的「采用」是同一笔（记来源与依据、可撤回、卡片显示已采用），不要自己重写改动。用户要的改法和建议不一样时才用普通的 `module_edit`。
- 用户采用后又问效果：改动要发布、再积累一段数据才看得出，建议发布后过几天按「这一版上线以来」再看。
- 卡上写「这些地方被改过了」：说明建议是按旧内容写的，重新 `module_read` + `ptengine_page_blocks` 再给。

## 5. 做成 A/B 测试

用户想先测再定（「做个 A/B 测试」「先测一下哪个好」）时，按 `references/abtests.md`：建测试 → 在版本 B 里改（`module_edit` 带 `variant: "b"`）→ 设目标与假设 → 用户要发布时 `abtest_publish`（一定出确认卡）。提新测试或假设前先看这一页以前测过什么（`abtest_status` 的 `history`：谁赢了、改的是哪几块），不重复测已经有结论的改法；判出胜者后的推全 / 保留原版也在 `references/abtests.md`。

