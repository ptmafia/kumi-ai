---
title: "Connect MCP servers: authentication, tools, confirmation modes and UI"
description: Connect an external MCP server, tick which tools are allowed, set the confirmation mode per tool, open the server's own views, and understand the messages and restore the connection when authorization expires.
type: how-to
audience: both
assets: [connection]
capabilities: [D10, D13]
philosophy: [one-gate, answer-first]
roles: [owner]
verified: 2026-10-25@fff2ba85
---

An MCP server is a complete set of ready-made tools offered by another provider: the provider puts capabilities such as "query reports", "list sites" and "read pages" at one network address using a standard protocol, and once Kumi connects to that address and you authorize once, they're ready to use. Unlike integrations, where actions are defined one by one, an MCP connection only needs you to tick which tools are allowed. For example, "Kumi Demo" connected Ptengine's MCP server and ticked all five read-only tools. From then on, when someone asks "Which landing page had the most bounces last week?", Kumi calls Ptengine's query tool directly to answer. The team also uses the MCP server of a content collaboration platform, where the "create page" tool, which writes data, is set to "Always ask".

The point of connecting MCP is to turn capabilities a provider has already built straight into a capability asset for your team, without rebuilding them. It's another route to [answer first, build second](/en/philosophy/answer-first/). The cost is that you need to oversee two things: which tools are allowed, and which tools need your confirmation before they're called. Kumi turns both into explicit options: read-only tools don't need confirmation, tools that write data ask every time by default, and the owner can adjust tool by tool. A server's own views run in an isolated environment, and anything they start also needs your confirmation. That's [the same confirmation gate](/en/philosophy/one-gate/): wherever a capability comes from, anything with consequences asks you first.

:::note[Before you start]
- **Who can do this**: only the workspace owner can add, change or delete MCP servers. For everyone else the page says "Only the workspace owner can change connections. You can view configurations, available tools, and version history."
- **What you need**: the MCP address from the provider (usually ending in `/mcp`), and an account or access token for that service. Servers that can only run locally (started by running a command on a computer) can't be connected; ask a technical colleague to deploy them at a network address first.
- **Ptengine** has its own guide. See [Connect Ptengine](/en/data/ptengine/).
:::

## The fastest way: tell Kumi in one sentence

> Connect Ptengine.

> Connect Notion's MCP server for me. I only want Kumi to read pages.

> Our content platform has an MCP address, https://mcp.example.com/mcp, with OAuth sign-in. Connect it for me.

Kumi enters connect mode (the page header shows **Connecting MCP**) and goes through these steps: find out the service and what it's for → build the connection (shows a confirmation card) → show an authorization card if needed → list the tools and make recommendations → save the enabled tools (shows a confirmation card). Kumi won't make up an address from memory: when you don't give one for a common service, it asks you to copy it from the service's official documentation or settings page.

## What Kumi does and what you do

| Kumi does | You do |
|---|---|
| Finds out which service to connect and what you'll use it for | Provide the official MCP address (not needed for Ptengine) |
| Chooses the authentication method from the service's documentation, and gives you options when unsure | Allow the connection to be built on the confirmation card |
| Shows an authorization card, or asks you to enter a token on the connection page; carries on automatically once authorization is done | Click **Authorize**, sign in and consent, or enter the token on the connection page. When the card prompts you (for example after entering a token), go back to the conversation and say "done"; this is only a fallback |
| Connects to the server, lists the tools, recommends turning on the read-only ones first, and explains what the tools that write data will change | Choose the tools to enable and allow it on the confirmation card |
| After saving, tells you they're available from the next message on | — |

Kumi doesn't ask for keys in the conversation. The authorization card says "Enter the key on the MCP connections page, not in the conversation. Then come back and say "done"."

## Add one manually

If you'd rather not go through a conversation:

1. Open **Workspace → Connections → MCP**, click ⋯ (**More ways to add**) next to **Connect MCP**, and choose **Fill in manually**.
2. Fill in **Name**, **Description** (optional) and **Server URL** ("The MCP address from the service provider, usually ending in /mcp").
3. Choose the **Authentication** method (see the table below). For Bearer Token, enter the token in **Access token (optional)**.
4. Click **Save and test**. For OAuth, after saving go back to the list, click **Authorize**, complete one authorization in the browser, then click **Test connection**.
5. Once the test passes, open the **Tools** page, tick the tools that are allowed, and click **Save**. Newly found tools are unticked by default.

## What each option means

| Option | Meaning | Default | What changes if you change it |
|---|---|---|---|
| Authentication **Bearer Token** | "Enter the access token from the service below. It's sent as a Bearer token with every request." | — | When the address changes, the old key is cleared on save and has to be re-entered for the new address |
| Authentication **OAuth 2.1 (auto-renewing)** | "Sign in with the service's account to authorize. No token to paste; credentials are stored encrypted and renewed automatically." | — | When the address changes, the existing authorization is cleared, and you need to authorize again after saving |
| Authentication **None** | "No authentication details are sent." | — | — |
| **Extra headers (JSON)** | Only headers without secrets. Anything that looks like authentication is rejected with a prompt to put it in the key field | Empty | — |
| **Require approval** | For tools that haven't been set individually and aren't read-only, shows you the tool name and parameters in the conversation before calling | On | When off, everything is called directly except tools set to "Always ask" on the "Tools" page |
| **Show its views in conversations** | The server's own views appear in conversations. They run in an isolated environment, and anything they start still needs your confirmation | Off | Can't be turned on if the platform doesn't have an isolated environment ready |
| Tool selection | Only ticked tools can be used, up to 200 | Newly found tools are unticked | Once unticked, agents that use it can no longer call it either |

**Confirmation mode per tool** (at the end of each row on the **Tools** page):

| Option | Meaning |
|---|---|
| **As declared by server** | If the server declares the tool read-only and doesn't mark it as destructive, no confirmation; otherwise follows "Require approval" above. Below the option it says "Server declares it read-only" or "Server doesn't declare it read-only" |
| **Read-only, no approval** | The owner has decided it's read-only, so no confirmation when it's called |
| **Always ask** | Confirm before every call, regardless of what the server declares |

Kumi only looks at the server's declaration and the owner's setting, never at what the call's parameters claim. If the server later changes its declaration, the stricter one wins.

<!-- shot: mcp-tools-approval | The "Tools" page of an MCP connection: "Read-only" after the tool name, and a dropdown at the end of the row: "As declared by server / Read-only, no approval / Always ask" -->

## What you'll see when it's done

- A new row appears under **Connections → MCP** with the status **Connected** and "{selected} / {total} tools selected". After a connection test you'll see "Found N tools".
- From the next message on, Kumi can call the ticked tools.

## Status and expired authorization

| What you see | Meaning | What to do |
|---|---|---|
| **OAuth: needs authorization** / **Needs authorization** | Authorization isn't complete yet | Click **Authorize** |
| **Not verified** | Saved, but no connection test has been run yet | Click **Test connection** |
| **Authorization expired** | "Authorization had expired when last used ({time})." | Click **Reauthorize**. Once the owner reauthorizes, Kumi can use it again |
| **Connection failed** | "Couldn't connect when last used ({time}): {reason}." | Check the server URL and authentication details, then click **Retest** |

In a conversation, when an MCP server can't be used this time, a line appears under the answer: "The authorization for {name} has expired, so it wasn't used this time." or "Couldn't reach {name}, so it wasn't used this time.", with **Reauthorize {name}** or **Check the connection**. After reauthorizing you'll see "{name} reauthorized.", and you can click **Answer again**. If you're not the owner, it says "Ask the workspace owner to reauthorize it." Questions unrelated to this server are answered as usual.

## History and rollback

Open the connection and switch to **History**: up to 20 versions are kept, and every save, connection test and saved tool selection takes one. Click **Roll back to this version**; the current configuration is first saved as a new version, then replaced with that version's content. Keys aren't rolled back.

## Common situations and limits

- **MCP connections can't be copied to other workspaces**, and neither can authorization. If another workspace needs it, connect it again there.
- **The ontology's data fetching doesn't depend on tool selection**: for platforms used by the ontology, such as Ptengine, the ontology uses the connection's authorization.
- **Once a tool is disabled**, agents bound to it can't call it either.

## Common questions

<details>
<summary>I authorized, but "Test connection" still fails?</summary>

The authorization may not be complete yet. The connection's edit page says "Authorization may not be finished. After saving, click "Test connection" in the list to check. If it fails, click "Reauthorize" in the ⋯ menu." (The row in the list says "Authorization may not be finished. Click "Test connection" to check; if it fails, choose "Reauthorize" from the ⋯ menu.") Follow those steps.
</details>

<details>
<summary>Why don't read-only tools ask for confirmation while tools that write data do?</summary>

Reading data doesn't change anything, and asking every time would only train people to click allow without looking. Only tools that write data need you to oversee them. If you think a tool should ask every time, set it to **Always ask**.
</details>

<details>
<summary>Can editors connect MCP?</summary>

No. Only the workspace owner can add MCP servers. Editors can view configurations, available tools and version history.
</details>

For more symptoms, see [Can't connect, authorization expired, or no data](/en/troubleshoot/connections/).

## Related articles

- [Connect Ptengine](/en/data/ptengine/)
- [Connections: integrations, MCP, data packs, read and write](/en/data/connections-overview/)
- [Connect other platforms and your own systems](/en/data/other-platforms/)
- [Confirmation cards: when Kumi asks you to confirm, how to edit, how to undo](/en/ask/confirm-cards/)
