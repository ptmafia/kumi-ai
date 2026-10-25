---
title: 用开发者能力扩展 Kumi：技能 / MCP / 应用
description: 三种扩展方式各解决什么问题、怎么选：把做法写成技能、在你的 AI 助手里接入 Kumi、做团队用的应用。
type: concept
audience: both
capabilities: [T09, X07]
verified: 2026-10-24
---

Kumi 本身就能接数据、搭本体、做应用；当你想把团队的做法固化下来，或者想在别的 AI 工具里用 Kumi 的口径和数据时，用下面三种开发者能力。

## 三种方式

| 你想… | 用 | 从这里开始 |
|---|---|---|
| 把一套做法、知识或脚本交给 Kumi，做相关任务时自动照着做 | **技能**（Agent Skills：`SKILL.md` + `scripts/`） | [快速开始：10 分钟写一个带脚本的技能](/zh/dev/skill-quickstart/) |
| 在 Claude Code、Codex、Claude、ChatGPT、Cursor、VS Code 里直接问 Kumi 的数、建提醒 | **Kumi MCP 服务**（OAuth） | [在你的 AI 助手里接入 Kumi](/zh/dev/mcp-connect/) |
| 给团队做一个天天打开用的界面 | **应用**（在 Kumi 里一句话生成，调用 `kumi` SDK） | [应用：一句话做出团队可复用的工具](/zh/apps/what-are-apps/) |

还有两种更底层的接法，按需使用：

- **系统集成**：把任意业务系统的 HTTP 接口接进来（API Key、Bearer、Basic、OAuth 2.0 等）。对 Kumi 说「接入数据」，Kumi 读接口文档起草、试调用，你确认发布。
- **外部系统调用**：所有者在 **工作空间设置 → API Key** 建 Key，从你的系统发起 Agent 运行（专业版起可用）。

## 它们共同遵守的规则

- **按人的权限**：技能、MCP 客户端、应用都以使用者本人的身份、按他在工作空间里的角色和资产权限取数，看不到的数据在哪里都看不到。
- **写操作先确认**：任何改外部系统的操作都会先出确认卡，由人确认；技能文本和外部 AI 都没法替你批准。
- **同一口径**：通过本体算出来的数，在 Kumi、应用和外部 AI 里都是同一个数，都带「怎么算的」。
- **凭据不外露**：密钥只在连接页和技能的环境变量里填，Kumi 和对话里都看不到，脚本输出里出现的值会被隐藏。

## 下一步

- [快速开始：10 分钟写一个带脚本的技能](/zh/dev/skill-quickstart/)
- [在你的 AI 助手里接入 Kumi（OAuth）](/zh/dev/mcp-connect/)
- [错误码与限额](/zh/dev/ref/errors/)
- [技能是什么、什么时候用](/zh/skills/what-are-skills/)
