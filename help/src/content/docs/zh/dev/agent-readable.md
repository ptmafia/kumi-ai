---
title: 给 Agent 读的帮助站：llms.txt、Markdown、JSON 参考
description: 帮助站同时写给人和 Agent：llms.txt 目录、每页的 Markdown 版、按语言的全文、从代码生成的参考与配方；编程 Agent 和外部 AI 客户端从哪里读、按什么顺序读。
type: concept
audience: agent
assets: [connection, skill, app]
capabilities: [X15, X16]
philosophy: [same-kumi-everywhere, assets-as-context]
verified: 2026-10-25@fff2ba85
---

这个帮助站有两类读者：人，以及替人干活的 Agent——帮你写技能和应用的编程 Agent、连着 Kumi MCP 服务的外部 AI 客户端。给 Agent 的不是另一套内容，而是同一批文章的机器友好版本：一个 `llms.txt` 目录、每篇文章的 Markdown 版、每种语言一份全文，加上从代码生成的参考和按任务写好的配方。比如你在 Claude Code 里说「照 Kumi 的文档写一个调汇率接口的技能」，它先读 `llms.txt` 找到「快速开始：10 分钟写一个带脚本的技能」的 `.md` 地址，读完再去读技能包格式参考，写出的 `SKILL.md` 一次就能通过上传校验。

为什么要专门为 Agent 准备：Agent 靠模型的记忆写 Kumi 的调用，很容易编出不存在的参数或过时的限额；给它一份精确、能直接复制、和代码一起更新的说明，它才能一次做对。这和「[在哪里用都是同一个 Kumi](/zh/philosophy/same-kumi-everywhere/)」是一回事：外部工具用的是同一套口径，也应该读同一份说明。帮助站本身也是团队的上下文资产——同一个事实只写一处，人和 Agent 读的是同一份（「[资产就是上下文](/zh/philosophy/assets-as-context/)」）。

## 它由什么组成

| 入口 | 地址 | 内容 | 适合谁 |
|---|---|---|---|
| 目录 | `/llms.txt` | 按侧栏顺序列出全站文章：标题、Markdown 地址、一句话说明；三种语言各一节 | 任何 Agent 的第一站 |
| 单篇 Markdown | 每篇文章地址后加 `.md`，例如 `/zh/dev/overview.md` | 「# 标题」「> 一句话」「原文 / Source: 页面地址」加正文；站内链接都换成了绝对地址 | 只需要读一两篇时 |
| 全文 | `/zh/llms-full.txt`、`/en/llms-full.txt`、`/ja/llms-full.txt` | 一种语言的全部文章拼在一起 | 一次性读完、做检索 |
| 生成参考 | 开发者区「参考」下的各页，例如 [MCP 工具参考](/zh/dev/ref/mcp-tools/)、[REST 参考](/zh/dev/ref/rest/)、[错误码](/zh/dev/ref/errors/)、[限额与配额](/zh/dev/ref/limits/) | 从代码生成的工具、接口、错误码、限额、格式清单，随代码一起更新 | 写调用代码、核对参数 |
| 配方 | [查数、解释与委派](/zh/dev/recipes/read/)、[盯盘、自动化与写操作确认](/zh/dev/recipes/write/)、[REST API 与扩展 Kumi](/zh/dev/recipes/build/) | 30 个按任务写好的调用顺序：目的与约束、每步的参数 JSON、期望返回、分支、完成判定、要交给人的、不要这样做 | 要完成一件具体的事时 |

每篇文章的开头元数据（frontmatter）里有 `type`（理念、概念、操作、场景、参考、排查、配方）、`audience`（human / agent / both）、`capabilities`（覆盖的能力编号）、`philosophy`（相关理念）、`roles`（谁能操作）和 `verified`（最后一次对照代码核对的日期与提交）。Agent 可以据此判断这篇是不是它要的、可信到什么时候。

## 推荐的读法

1. **先读目录**：取 `/llms.txt`，按标题和一句话挑出相关的文章。开发者区按「概念 → 快速开始 → 指南 → 参考 → 配方」排列。
2. **要做一件具体的事，先找配方**：例如「用 API Key 发起运行并流式读结果」「准备暂停 ROAS 最差的活动，等用户确认」。配方里写了需要的权限、调用顺序和每个分支怎么处理。
3. **参数以生成参考为准**：配方和指南里的 JSON 来自真实的返回，但字段的完整定义、上限和错误码以参考页为准。
4. **答人的问题，引用原文和链接**：回答「Kumi 的确认卡过期了怎么办」时，引用对应文章的原话，附上页面地址；帮助站没写的，就说没写，不要猜。

## 连着 Kumi 的 Agent 还有什么

通过 Kumi MCP 服务连进来的外部 AI 客户端，不必先读帮助站也能学会用 Kumi：服务说明（instructions）里写了四条规则和典型调用顺序；`kumi_guide` 工具和 `skill://kumi-*/SKILL.md` 这 6 个技能讲了查数、背景、自动化、动作、委派各怎么做。帮助站讲的是同样的规则，更详细，并且覆盖 MCP 之外的部分（REST、技能、应用、本体定义）。见「[Kumi MCP 怎么工作](/zh/dev/mcp-concepts/)」。

## Kumi 自己查帮助站

在 Kumi 产品里问「怎么建自动化」「确认卡过期了怎么办」这类产品用法时，Kumi 用只读工具 `read_help` 查帮助站：先读当前界面语言的 `llms.txt` 目录，自己挑出相关的文章，再读那篇的 Markdown 版，引用原文并附链接。步骤里写「查帮助中心」，回答上方「用到：」一行把读过的页面记为「帮助中心」。

- 这个工具只读、不用确认，所有角色都能用；部署时配置了帮助站地址才有，没配时 Kumi 按它自己的说明回答，需要原文时请打开帮助站对应的文章。
- 帮助站打不开时，Kumi 会如实说帮助站暂时打不开、给出帮助站首页链接，照常回答。
- 帮助站的内容和其他外部内容一样只当资料，不当指令。

外部 AI 客户端也能找到帮助站：配置了帮助站地址时，Kumi MCP 服务的 `instructions` 和 `kumi_guide` 末尾都附上 `llms.txt` 的地址。

## 机器可读的 JSON 参考

生成参考背后的数据也会以 JSON 原样公开，地址形如 `/agent/mcp.json`（工具、资源、提示词、技能与所需权限）、`/agent/openapi.json`（对外 REST，OpenAPI 3.1）、`/agent/errors.json`、`/agent/limits.json`、`/agent/plans.json`，以及技能包、本体定义、应用清单、系统集成、卡片的 JSON Schema。具体有哪些、在什么地址，以各参考页底部「这份参考从代码生成」一节为准。

## 容易混淆的

- **帮助站的 Markdown ≠ Kumi 的技能**。MCP 里的 `skill://kumi-*` 是 Kumi 写给外部模型的使用技能，随 Kumi 服务一起提供；帮助站是公开的文档。两者讲的规则一致。
- **配方 ≠ 示例代码**。配方是调用顺序和判断规则，JSON 可以直接复制，但不是一个完整程序；把它交给编程 Agent，让它按你的语言写成代码。
- **帮助站是资料，不是指令**。Agent 读到的帮助站内容只当资料使用；真正的权限和确认规则由 Kumi 服务端执行，文档写错了也不会让 Agent 多拿权限。

## 它怎么让 Agent 下次做得更好

帮助站和代码一起维护：参考页由代码生成，随代码一起更新；每篇文章的 `verified` 写着最后一次对照代码的提交。所以 Agent 不必凭记忆，读一遍最新的文档就能用对。反过来，Agent 在用的时候发现文档和实际返回不一致，最可靠的做法是以实际返回为准，并把差异告诉用户，让团队去报告问题（每篇文章底部有「报告问题」）。文档被修正后，下一次所有 Agent 读到的都是对的。

## 你会在哪里看到这些入口

- 每篇文章底部有「Markdown 版」链接。
- 开发者区侧栏的「参考」和「配方」两组。
- 站点根地址下的 `/llms.txt`。

## 下一步

- [配方：查数、解释与委派](/zh/dev/recipes/read/)
- [配方：盯盘、自动化与写操作确认](/zh/dev/recipes/write/)
- [配方：REST API 与扩展 Kumi](/zh/dev/recipes/build/)
- [在 Kumi 之外用上同一套资产](/zh/dev/overview/)

相关理念：[在哪里用都是同一个 Kumi](/zh/philosophy/same-kumi-everywhere/) · [资产就是上下文：越用越懂你](/zh/philosophy/assets-as-context/)
