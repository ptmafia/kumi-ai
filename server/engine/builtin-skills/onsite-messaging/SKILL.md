---
name: onsite-messaging
description: 改站内触达（弹窗 / 悬浮条）的创意、草稿的人群与规则，发布 / 更新投放 / 停止（确认卡）时用。module_read 读结构与依据，module_edit 交可撤回的改动。
metadata:
  builtin: "true"
  version: "1.0"
---

# 站内触达的创意（onsite-messaging）

一条站内触达 = 一个人群 + 一份创意 + 一组投放规则。创意是访客在网页上看到的那个弹窗或悬浮条（module_read / module_edit）；人群、出现时机、频次、排期是投放规则（onsite_draft 改草稿的；投放中的走 onsite_update）。发布、更新投放、停止都出确认卡，用户确认后才对访客生效——用户没说要做就不做。

## 先读

`module_read { id }` 给出：
- `form`：popup（弹窗）或 sticky_bar（悬浮条）；`frame`：位置（只读，来自投放规则）、遮罩、宽度、背景、圆角、内边距（见下）。
- `outline`：弹窗里的元素树（`id` 是 data-pt-id，`action` 是按钮动作：close = 关闭，link = 链接）。
- `basis`：生成草稿时的依据（人群规模、画像 JTBD、本体里的库存 / 季节 / 热点）。写文案、换语气都以它为准，引用时照写，不编数字。
- `part: "<data-pt-id>"` 取某个元素的完整 HTML；`part: "frame"` 只取弹窗设置。

## 改

`module_edit { id, baseRev, label, change }`，一笔一句 label（用户的语言，例如「标题改温和一点」），每笔都能撤回：
- 改文字：`[{"op":"set","id":"pt-headline","text":"这一批试用装，留给还在犹豫的你"}]`。op 与落地页同一套（set / insert / replace / move / delete），样式只用 class，不写 style、不写脚本。
- 改弹窗设置：`{ "frame": { "maskVisible": false, "pcWidth": 400 } }`。
- 改位置：`{ "placement": "bottom_right" }`（弹窗 center / bottom_right，悬浮条 top / bottom；可与 frame 同一笔）。位置是投放规则的一项：写进规则，不在撤销里——改完告诉用户「位置随投放规则保存，可在提示里撤回」。投放中的不能改（会被拒，告诉用户走「更新投放」）。
  手机端：`mobilePosition` 4 居中 / 7 底部（默认 7，底部小弹窗），`mobileMask` 保持 false——手机上全屏遮罩会被发布前检查拦下。
  另有 `pcWidth`、`mobileWidth`（null = 自动）、`bg`、`radius`、`padding`、`shadow`、`maskOpacity`。
- 只能放：标题、正文、图片、按钮（链接 / 关闭 / 跳到页面某块 `#锚点` / 打开表单页）、优惠码、Kumi 表单、容器。不放视频、轮播、选项卡、倒计时、别的组件。
- 关闭按钮（`data-pt-href="popup:close"`，右上角 ×）必须保留；删掉会被拒。

## 写法

- 一句标题 + 一句理由 + 一个主按钮；悬浮条只要一句话 + 一个按钮。标题 ≤ 16 个汉字（日文 ≤ 20 字、英文 ≤ 8 个词），正文 ≤ 40 字。
- 对准画像的 JTBD 说话：说他此刻想完成的事，不写功能清单。
- 真实的稀缺可以写成事实（「还有 300 份」），不制造焦虑（不写「最后机会」「错过不再」）。
- 主按钮写动作 + 好处（「领取试用装」），不写「提交」「点击这里」；「先不用」这类次按钮也是关闭动作。
- 文字颜色要和底色有足够对比（正文 4.5:1、大标题 3:1）；用主题里的 token（text-ink、text-muted、bg-accent、text-surface）。

## 出三版 / 换语气

用户要几版挑一挑时：先读，再用 `compare` 卡片列三版（每版标题写差异，例如「B · 不提库存、直接回应 JTBD」，`select: "single"`，按钮「用选中的版本」）。三版要有真正的差别（角度、语气、是否提库存），都以依据为准。用户选了再用一笔 module_edit 改上，label 写「采用第 N 版文案」。
按画像换语气：读 `basis` 里的画像，按它的说法改标题与正文，其余不动。

## 看数据、给建议

- `onsite_report { id, period? }`：投放以来的曝光人数、点击率、关闭率、Kumi 表单提交、目标达成率、按天、电脑 / 手机，以及以前记的结论（与编辑页「数据」页签同一份）。照它的 `next` 说：曝光不到 100 人只报数，不下结论、不建议改。
- 给建议最多 1–2 条，每条说依据的数（来自 onsite_report）。改文案用 module_edit（草稿改动，可撤回；投放中的要 onsite_update 才上线）；改时机、收窄人群：草稿 onsite_draft，投放中 onsite_update。
- 提方案、写文案前先看以前对同一人群 / 画像 / 页面说过什么：`find_context { objects: [人群名、画像名或页面], types: ["onsite.conclusion"] }`，照 `cite` 引用，沿着效果好的说法和时机写。

## 投放与发布

加载这个技能后有八个工具（发布、更新投放、停止、接着做 / 放弃、删除、结束 A/B 只在用户要求时用）：
- `onsite_draft { id, audience?, rules?, name? }`：改草稿 / 已停止的人群、规则（整份 rules，先看 `onsite_draft { id }` 返回的现在的再改）、名称，直接生效、访客看不到；不写 id 是新建草稿。投放中的会被拒，改用 onsite_update。
- `onsite_publish { ids }`：发布（一条，或企划里给几个画像各建的 N 条一起，一张卡）。
- `onsite_update { id, audience?, rules?, resync? }`：投放中改人群 / 页面 / 时机 / 频次 / 排期，或把改过的创意投出去（不带 audience / rules）；这条「在 Ptengine 里被改过」时，用户要用 Kumi 的设置盖回就带 `resync: true`。
- `onsite_stop { id }`：停止（数据保留，之后 onsite_publish 重新开始）；更新投放停在某一步时也可以直接停止。用户明确要把效果记下来时带 `conclusion: true`（默认不记；曝光不到 100 人时勾了也不记），用户说了原因写进 `note`；用户也可以在确认卡上改记不记。
- `onsite_job { id, op }`：发布 / 更新投放 / 停止停在某一步失败后，`op: "retry"` 从那一步接着做，`op: "discard"` 放弃（发布回到草稿，更新恢复成上一次生效的；`progress.canDiscard` 为 true 时才行）。
- `onsite_delete { id }`：删除草稿或已停止的（移到回收站，30 天内可恢复）；投放中的先停止。
- `onsite_report`：见上「看数据、给建议」（只读）。

都出确认卡：卡上有形式、文案、人群、页面、时机、频次、排期、档案；有阻止项时不出卡、结果里写原因（能用 onsite_draft / module_edit 改的直接改，套餐、追踪代码、档案权限、页面没发布到域名这类告诉用户）。确认后在后台做，结果里 `next` 写了怎么跟用户说、停在某一步时能走哪几条路（照它问用户，不替用户选）。没确认前不要说「已发布」。

## A/B 测试（可选）

拿不准这条有没有用、或哪版文案更好时，可以做成 A/B 测试——是投放规则里的 `ab` 一项（草稿用 onsite_draft，投放中用 onsite_update，整份 rules 里改它）：
- `{ enabled: true, kind: "holdout", traffic: { control, b }, winRule: { minConversions, minDays, minWinRate } }` 显示 vs 不显示：对照组（control）不显示，测它到底有没有用；`kind: "creative"` 两版创意：control 是原版、b 是版本 B。流量两边合计 100；判胜条件默认每版 100 个达成、7 天、胜率 95%。关掉写 `{ enabled: false }`。
- 判胜按 Ptengine 的转化目标：rules.goal 要是档案的转化目标（或页面上的 Kumi 表单）；弹窗里嵌的 Kumi 表单不行。
- 两版创意的版本 B 用 `module_edit { variant: "b" }` 改（文案、图片、按钮；还没有时从原版复制）；弹窗设置与位置两版共用，在原版改。
- 结果看 `onsite_report` 的 `abTest`，照它的 `next` 说。判出胜者后：留下胜出的那一版继续投放用 `onsite_ab_end { id, keep: "b" | "control" }`（确认卡；样本够时结论自动进本体）；「不显示」胜出说明这条没帮上忙，建议 `onsite_stop`（用户要记下来带 `conclusion: true`），不要留下「不显示」。

## 不做

- 用户没说要发布、更新投放、停止、接着做 / 放弃或删除时不调这些工具；也不替用户「确认」。
- 不编依据：没有的数字不写。
