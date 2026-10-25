---
title: 在你的 AI 助手里接入 Kumi（OAuth）
description: 把 Kumi 作为远程 MCP 服务接进 Claude Code、Codex、Claude、ChatGPT、Cursor 或 VS Code，在原来的对话里按 Kumi 的口径问数、建提醒。
type: how-to
audience: both
capabilities: [T10, X01]
philosophy: [same-kumi-everywhere]
roles: [owner, editor, member, viewer]
verified: 2026-10-24
---

已经在用别的 AI 助手？把 Kumi 接进去，在原来的对话里问「上周 ROAS 最差的 3 个活动」，对方的 AI 会按 Kumi 的口径取数；改预算、暂停广告这类事仍由你在 Kumi 里确认。

:::note[开始前]
- **谁能连**：工作空间里的任何人。你只能授出自己本来就有的权限，查看者只能授只读。
- **MCP 地址**：在 Kumi 里打开账号菜单 → **工作空间设置 → 已连接的外部应用**，**MCP 地址** 旁边点 **复制**。地址形如 `https://<你的 Kumi 地址>/mcp`。
- 所有者可能关闭了外部连接；连不上时请所有者在同一页打开 **允许外部 AI 客户端连接**。
:::

## 步骤

1. 在下面按你的客户端添加 Kumi（把 `https://kumi.example.com/mcp` 换成你复制的地址）。

   **Claude Code**：在终端里运行，然后在 Claude Code 里运行 `/mcp`，选 kumi 完成登录。

   ```bash
   claude mcp add --transport http kumi https://kumi.example.com/mcp
   ```

   **Codex CLI**：在终端里运行这两行。

   ```bash
   codex mcp add kumi --url https://kumi.example.com/mcp
   codex mcp login kumi
   ```

   **Claude（网页或桌面版）**：在设置里打开「连接器」，点「添加自定义连接器」，名称填 Kumi，地址填 MCP 地址，保存后点「连接」。

   **ChatGPT**：在设置里找到添加自定义连接器（MCP）的入口，名称填 Kumi，地址填 MCP 地址，认证方式选 OAuth，保存。

   **Cursor**：在 MCP 设置里添加服务器，或者把下面这段加进 `~/.cursor/mcp.json`，提示需要登录时点登录。

   ```json title="~/.cursor/mcp.json"
   { "mcpServers": { "kumi": { "url": "https://kumi.example.com/mcp" } } }
   ```

   **VS Code**：运行命令「MCP: Add Server」，类型选 HTTP，地址填 MCP 地址，名称填 kumi；或者把下面这段加进 `.vscode/mcp.json`，提示需要登录时点允许。

   ```json title=".vscode/mcp.json"
   { "servers": { "kumi": { "type": "http", "url": "https://kumi.example.com/mcp" } } }
   ```

2. **在 Kumi 的授权页里允许**。浏览器会打开 Kumi 的授权页：选工作空间，勾选权限，点 **允许**。
   - **查数和看背景（只读）**：总是包含。
   - **让 Kumi 助手替你做事**：把多步分析、出报告这类整件事交给 Kumi。
   - **提交写操作**：建定时报告和提醒、记背景信息、改预算或暂停广告。每次都要你确认。
3. 回到客户端，问一句试试：

   > 用 Kumi 查一下上周 ROAS 最低的 3 个 Meta 活动。

## 能做什么

- **问数**：按 Kumi 的口径算指标，结果带「怎么算的」和「替你做了哪些选择」。一个指标有几种口径、你没说用哪个时，对方的 AI 会先问你。
- **查背景**：主推商品、代言人、目标、策略这类团队记下的背景信息。
- **建定时报告和提醒**：「每周一把投放复盘发给我」「ROAS 连续两天低于 1 就提醒我」。
- **整件事交给 Kumi**：多步分析、跨平台对比、出报告；长任务会推进度。
- **读 Kumi 的使用技能**：Kumi 以技能、资源和 prompts（例如 `weekly_review`、`check_metric`）的方式告诉对方的 AI 怎么用 Kumi。只提供 Kumi 编写的技能，工作空间里自建的技能不对外。

## 写操作怎么确认

写操作从不直接执行，一律先生成一个确认请求，对方的 AI 自己批不了：

- 支持 Kumi 确认卡的客户端，可以在对话里的卡片上直接允许中低风险的操作（所有者可以在 **已连接的外部应用** 里关掉 **在外部客户端里直接确认**）。
- 终端类客户端会弹出一个只问「允许 / 拒绝」和理由的表单。
- **高风险操作**（改预算、暂停广告、批量操作）只能在 Kumi 里确认：客户端会打开或给你一个 Kumi 的确认链接，勾 **我已核对要改的内容** 后再允许。

确认结果写进 Kumi 的操作审计，也会出现在 Kumi 侧栏里「来自 <客户端>」的会话中。

## 查看与断开

在 **工作空间设置 → 已连接的外部应用** 里能看到你连过的客户端、授权时间和最近使用时间，点 **断开** 立即生效。所有者还能看到 **团队成员的连接** 并断开任何一个，或关掉整个工作空间的外部连接（重新打开后恢复，不用重新授权）。

![「已连接的外部应用」：MCP 地址、各客户端的连接步骤和已授权的连接](/screenshots/zh/connected-apps.webp)

## 常见问题

<details>
<summary>客户端提示权限不够（insufficient_scope）？</summary>

你当初没勾这项权限。客户端会带着需要的权限重新发起授权，在 Kumi 授权页里勾上即可。
</details>

<details>
<summary>授权页提示这个工作空间不允许外部连接？</summary>

所有者关闭了 **允许外部 AI 客户端连接**。请所有者在 **已连接的外部应用** 里打开。
</details>

<details>
<summary>我被移出了工作空间，连接还能用吗？</summary>

不能。成员被移出后令牌立即失效；被改成查看者后只剩只读。
</details>

## 相关文章

- [用开发者能力扩展 Kumi：技能 / MCP / 应用](/zh/dev/overview/)
- [确认卡：什么时候会请你确认、怎么改、怎么撤回](/zh/ask/confirm-cards/)
- [错误码与限额](/zh/dev/ref/errors/)
