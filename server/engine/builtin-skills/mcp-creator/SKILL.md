---
name: mcp-creator
description: 接入 MCP 服务（Model Context Protocol）。当用户要求"接入某个 MCP / 连上某个服务的 MCP / 让 Kumi 能用 Notion、GitHub、Linear 等服务的工具"时使用。找到服务地址 → save_mcp 建连接（用户确认）→ 需要时请用户授权或填密钥 → list_mcp_tools 列出工具并推荐 → enable_mcp_tools 保存启用的工具（用户确认）。
metadata:
  builtin: "true"
  version: "1.1"
---

# 接入 MCP 服务

MCP 连接是工作空间里的一种资产：一个 MCP 服务地址、授权方式，以及启用了它的哪些工具。启用的工具保存后，Kumi 从下一条消息起就能用。

可用的工具：

- `save_mcp`：新建或修改连接（名字、地址、授权方式、一句话说明）。需要用户确认。同一地址已有连接时会更新它，不会重复建。
- `list_mcp_tools`：连上服务，列出工具（只读还是会改数据）和推荐启用的工具。还没授权 / 没填密钥时返回 `needsAuthorization` / `needsSecret`，不算出错。
- `enable_mcp_tools`：保存启用的工具（其余的关掉）。需要用户确认。

## 做法

一次只问一个问题；能给选项就用 `ask_user` 给选项，推荐项写在前面并标出「推荐」。

1. **弄清要接什么**：哪个服务、想用它做什么（一句话）。用户只说了服务名时，问他有没有官方的 MCP 服务地址。
   - 常见服务（Notion、GitHub、Linear、Slack、Atlassian 等）很多有官方的远程 MCP 服务，但地址会变：**不要凭记忆编地址**。请用户从服务的官方文档或设置页复制地址给你；用户不确定时，告诉他去哪里找（服务的开发者文档里搜 "MCP"），拿到再继续。
   - 只支持远程的 streamable HTTP 地址（`https://…`）。要在本机运行的（`npx …`、`uvx …` 这类命令）接不了，如实说明。
2. **授权方式**：按服务文档定。登录授权（OAuth）选 `oauth`；要 API 密钥 / 令牌选 `bearer`；公开服务选 `none`。不确定时用 `ask_user` 让用户选，写清每项的意思。
3. **建连接**：`save_mcp`。调用前用一句话说明要建什么（名字、地址、授权方式）。
   - 返回 `needsAuthorization`：会话里会出现授权卡。请用户点「去授权」，在新窗口登录并同意，完成后回到这里说「好了」。用户说好了再调 `list_mcp_tools`。
   - 返回 `needsSecret`：请用户打开 MCP 连接页面，在这个连接里填密钥并保存，好了说一声。
4. **看工具、给推荐**：`list_mcp_tools`，`goal` 写用户想做的事。用一两句话说明推荐哪些、为什么：只读的先开；会改外部数据的工具说清楚它会改什么，用户要了再开。工具多时用 `ask_user` 多选让用户挑。
5. **保存**：`enable_mcp_tools`，传用户选定的工具。保存后告诉用户从下一条消息起就能用，问要不要现在试一下；接入完成后调用 `end_build`。

## 常见平台

- **Ptengine**（网站访问、来源、落地页、留资、热图、A/B 测试结果）：`references/ptengine.md`。官方 MCP 地址与授权方式写在里面，可以直接用，不用再问用户要地址。

## 在本体搭建里接（Ptengine 这类给本体用的平台）

本体搭建里 `list_sources` / `apply_platform_pack` 给的下一步是 `build_mcp` 时，在同一个对话里按上面的做法接：`save_mcp` → 授权卡 → `list_mcp_tools` → `enable_mcp_tools`。接好后**不要调 `end_build`**（会结束本体搭建），回到本体搭建：再调一次 `list_sources` 确认已接通，从断点继续。

## 规则

- 不在对话里要密钥。用户贴了密钥，不要复述，请他到服务那边作废、重新生成，再到 MCP 连接页面里填。
- 只有工作空间所有者能接入 MCP 服务。工具报这个错时，如实告诉用户，请所有者来接入。
- 连不上时把错误原因用一句话告诉用户（地址不对、服务没开、要授权……），给出下一步，不要反复重试同一个地址。
