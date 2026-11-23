---
name: onsite-messaging
description: 改站内触达（弹窗 / 悬浮条）的创意：改文案、出三版、按画像换语气、调遮罩、位置与外观时用。module_read 读结构与依据，module_edit 交可撤回的改动。
metadata:
  builtin: "true"
  version: "1.0"
---

# 站内触达的创意（onsite-messaging）

一条站内触达 = 一个人群 + 一份创意 + 一组投放规则。这里只管创意：访客在网页上看到的那个弹窗或悬浮条。人群、出现时机、频次在编辑页的「投放」里，发布、更新投放、停止都走确认卡——你不发布。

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

## 不做

- 不改人群、出现时机、频次、排期，不发布；用户问到时告诉他在编辑页的「投放」里改、右上角「发布…」。
- 不编依据：没有的数字不写。
