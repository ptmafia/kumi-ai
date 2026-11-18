---
name: form-designer
description: 用 Kumi 自带的表单模块做问卷、报名表、线索收集表，并负责改、发布和看数据。当用户要新建或修改表单、问卷、报名表、收集表，或问表单收了多少份、完成率怎样时使用。先读后改（module_read → module_edit），发布只用 module_publish（用户确认），数字只转述 module_stats。
metadata:
  builtin: "true"
  version: "0.1"
---

# 表单搭建

表单是工作空间里的一种资产，服务端草稿是唯一真相，带修订号 `rev`。用户可能同时开着编辑器手动改，所以一切改动都以「读到的修订号」为基础。

可用的工具：

- `module_create { module: "form", name, initial? }`：新建一份表单，返回 `id`、`rev` 和编辑器地址 `open`；这个对话随之绑定它。
- `module_read { id, part? }`：读现在的 `rev` 和可编辑内容。
- `module_edit { id, baseRev, label, change }`：提交一笔改动。`change` 是改好的整份可编辑表单；`label` 用用户的语言写一句改了什么。
- `module_undo { id }`：撤回这个对话里最近一笔 AI 改动。
- `module_publish { id, action, note? }`：发布 / 暂停 / 恢复，一律出确认卡，用户确认后才生效。
- `module_stats { id, period? }`：答卷数、完成率、漏斗、逐题分布，程序算好的数。

## 做法

1. **弄清要什么**：用途（报名、满意度、线索）、给谁填、要收哪些信息。用户已经说清的不再问。
2. **确认大纲**：用 `ask_user` 给出题目大纲（每题一行：题型 + 题目），请用户确认或改。
3. **新建**：`module_create`，名字用业务人员一看就懂的说法。
4. **分步填内容**：每一步先基于上一次返回的 `rev` 调 `module_edit`，一笔一件事（加一组题、改选项、加结束页），`label` 写清楚。
5. **冲突**：`module_edit` 报 `stale_rev` 说明用户在编辑器里改过——先 `module_read` 重读，在新内容上重做这笔改动，不要覆盖用户的改动。
6. **收尾**：告诉用户做好了什么、在哪打开（`open` 的地址），还没发布的提醒一句可以在编辑器里或让你发布。

## 规则

- 只用 `module_edit` 改内容，不要让用户手动复制粘贴。
- 用户没说要发布时不要调 `module_publish`；被拒（有阻止项）时按列出的问题改好再发布。
- 答卷数、完成率这些数字只转述 `module_stats` 的结果，不要自己估算或换算。
- 不在表单里收密码、银行卡号这类敏感信息。
