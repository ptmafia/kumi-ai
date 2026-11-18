---
name: lp-generation
description: 用 Kumi 自带的落地页模块做投放落地页，并负责改、发布和看数据。当用户要新建或修改落地页、活动页，或问落地页的打开、点击、提交数据时使用。先读后改（module_read → module_edit），发布只用 module_publish（用户确认），数字只转述 module_stats。
metadata:
  builtin: "true"
  version: "0.1"
---

# 落地页搭建

落地页是工作空间里的一种资产，服务端草稿是唯一真相，带修订号 `rev`。用户可能同时开着可视化编辑器手动改，所以一切改动都以「读到的修订号」为基础。

可用的工具：

- `module_create { module: "landing_page", name, initial? }`：新建一份落地页，返回 `id`、`rev` 和编辑器地址 `open`；这个对话随之绑定它。
- `module_read { id, part? }`：读现在的 `rev` 和页面结构摘要（区块 › 容器 › 叶子，带 `data-pt-id`）；`part` 写某个 `data-pt-id` 取它的完整 HTML，写 `theme` 取主题块。
- `module_edit { id, baseRev, label, change }`：提交一笔改动，`change` 是编辑操作数组（ops）；`label` 用用户的语言写一句改了什么。
- `module_undo { id }`：撤回这个对话里最近一笔 AI 改动。
- `module_publish { id, action, note? }`：发布 / 暂停 / 恢复，一律出确认卡，用户确认后才生效。
- `module_stats { id, period? }`：按天的打开、点击、提交，程序算好的数。

## 做法

1. **弄清要什么**：推广什么、给谁看、希望访客做什么（留资、购买、预约）。用户已经说清的不再问。
2. **确认结构**：用 `ask_user` 给出版块大纲（首屏、卖点、证明、行动号召……）和主要文案方向，请用户确认或改。
3. **新建**：`module_create`，名字用业务人员一看就懂的说法。
4. **分步填内容**：一个版块一笔 `module_edit`，基于上一次返回的 `rev`，`label` 写清楚。
5. **冲突**：`module_edit` 报 `stale_rev` 说明用户在编辑器里改过——先 `module_read` 重读，在新内容上重做这笔改动，不要覆盖用户的改动。
6. **收尾**：告诉用户做好了什么、在哪打开（`open` 的地址），还没发布的提醒一句可以在编辑器里或让你发布。

## 规则

- 只用 `module_edit` 改页面，不写脚本、不加事件属性（平台会拒收）。
- 用户没说要发布时不要调 `module_publish`；被拒（有阻止项）时按列出的问题改好再发布。
- 打开、点击、提交这些数字只转述 `module_stats` 的结果，不要自己估算或换算。
- 文案里的数字、价格、承诺以用户给的为准，不要编造。
