---
title: Add Kumi to your AI assistant (OAuth)
description: Connect Kumi as a remote MCP server in Claude Code, Codex, Claude, ChatGPT, Cursor or VS Code, then ask for numbers with Kumi's definitions and set up alerts right in the conversation you already use.
type: how-to
audience: both
capabilities: [T10, X01]
philosophy: [same-kumi-everywhere]
roles: [owner, editor, member, viewer]
verified: 2026-10-24
---

Already using another AI assistant? Add Kumi to it. Ask "the 3 campaigns with the worst ROAS last week" in your usual conversation and that AI gets the numbers with Kumi's definitions — while budget changes and pausing ads are still confirmed by you in Kumi.

:::note[Before you start]
- **Who can connect**: anyone in the workspace. You can only grant permissions you already have; viewers can only grant read-only access.
- **MCP address**: in Kumi, open the account menu → **Workspace settings → Connected apps** and choose **Copy** next to **MCP address**. It looks like `https://<your Kumi address>/mcp`.
- The owner may have turned off outside connections. If you can't connect, ask the owner to turn on **Allow external AI clients** on the same page.
:::

## Steps

1. Add Kumi in your client (replace `https://kumi.example.com/mcp` with the address you copied).

   **Claude Code**: run this in your terminal, then run `/mcp` in Claude Code and choose kumi to sign in.

   ```bash
   claude mcp add --transport http kumi https://kumi.example.com/mcp
   ```

   **Codex CLI**: run these two lines in your terminal.

   ```bash
   codex mcp add kumi --url https://kumi.example.com/mcp
   codex mcp login kumi
   ```

   **Claude (web or desktop)**: open "Connectors" in settings and choose "Add custom connector". Enter Kumi as the name and the MCP address as the URL, save, then choose "Connect".

   **ChatGPT**: in settings, find the option to add a custom connector (MCP). Enter Kumi as the name and the MCP address, choose OAuth for authentication, and save.

   **Cursor**: add a server in the MCP settings, or add this to `~/.cursor/mcp.json`. Choose sign in when prompted.

   ```json title="~/.cursor/mcp.json"
   { "mcpServers": { "kumi": { "url": "https://kumi.example.com/mcp" } } }
   ```

   **VS Code**: run the command "MCP: Add Server", choose HTTP, enter the MCP address and name it kumi — or add this to `.vscode/mcp.json`. Choose allow when asked to sign in.

   ```json title=".vscode/mcp.json"
   { "servers": { "kumi": { "type": "http", "url": "https://kumi.example.com/mcp" } } }
   ```

2. **Allow it on Kumi's authorization page**. Your browser opens Kumi's authorization page: choose the workspace, tick the permissions and choose **Allow**.
   - **Look up data and context (read-only)**: always included.
   - **Let the Kumi assistant do tasks for you**: hand whole jobs to Kumi, like multi-step analysis or reports.
   - **Submit changes**: create scheduled reports and alerts, record context, change budgets or pause ads. Each one still needs your confirmation.
3. Back in your client, try a question:

   > Use Kumi to find the 3 Meta campaigns with the lowest ROAS last week.

## What it can do

- **Ask for numbers**: metrics are calculated with Kumi's definitions, with "How it's calculated" and "Choices I made for you". If a metric has several definitions and you didn't say which, the AI asks you first.
- **Look up context**: featured products, ambassadors, goals, strategy and other context your team has recorded.
- **Create scheduled reports and alerts**: "send me the ad review every Monday", "alert me if ROAS is below 1 for two days".
- **Hand whole jobs to Kumi**: multi-step analysis, cross-platform comparisons, reports. Long tasks report progress.
- **Read Kumi's usage skills**: Kumi tells the other AI how to use it through skills, resources and prompts (such as `weekly_review` and `check_metric`). Only skills written by Kumi are offered; skills your workspace created stay private.

## How changes are confirmed

Changes never run directly. Each one becomes a confirmation request that the other AI can't approve by itself:

- In clients that support Kumi's confirmation card, low- and medium-risk actions can be allowed right on the card in the conversation (the owner can turn off **Approve in external clients** under **Connected apps**).
- Terminal clients show a short form that only asks allow / deny and a reason.
- **High-risk actions** (budget changes, pausing ads, bulk actions) can only be confirmed in Kumi: the client opens or gives you a Kumi confirmation link, where you tick **I've checked what will change** and then allow.

The result is recorded in Kumi's audit log and shows up in a conversation in Kumi's sidebar labeled with the client's name.

## View and disconnect

Under **Workspace settings → Connected apps** you can see the clients you've connected, when you authorized them and when they were last used. **Disconnect** takes effect immediately. The owner also sees **Team members' connections** and can disconnect any of them, or turn off outside connections for the whole workspace (turning it back on restores them without reauthorizing).

![Connected apps: the MCP address, connection steps for each client, and authorized connections](/screenshots/en/connected-apps.webp)

## FAQ

<details>
<summary>The client says the scope is insufficient (insufficient_scope).</summary>

You didn't tick that permission when you authorized. The client starts authorization again with the permission it needs; tick it on Kumi's authorization page.
</details>

<details>
<summary>The authorization page says this workspace doesn't allow outside connections.</summary>

The owner turned off **Allow external AI clients**. Ask the owner to turn it on under **Connected apps**.
</details>

<details>
<summary>I was removed from the workspace. Does my connection still work?</summary>

No. Tokens stop working as soon as a member is removed; someone changed to a viewer keeps read-only access only.
</details>

## Related articles

- [Extend Kumi with developer tools: skills, MCP and apps](/en/dev/overview/)
- [Confirmation cards: when Kumi asks, how to edit, how to undo](/en/ask/confirm-cards/)
- [Error codes and limits](/en/dev/ref/errors/)
