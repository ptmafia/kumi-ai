---
title: Connect Kumi in your AI assistant (OAuth)
description: Connect Kumi as a remote MCP server in Claude Code, Codex CLI, Claude, ChatGPT, Cursor or VS Code, so you can ask for numbers and create alerts with your team's definitions right in the conversations you already use. Changes are still confirmed by you in Kumi.
type: how-to
audience: both
assets: [connection, ontology]
capabilities: [T10, X01]
philosophy: [same-kumi-everywhere, one-gate]
roles: [owner, editor, member, viewer]
verified: 2026-10-25@fff2ba85
---

By the end of this article, the AI assistant you use will have a connection called kumi. Ask "the 3 Meta campaigns with the worst ROAS during Singles' Day" in your usual conversation, and your AI tool calls Kumi to calculate it on the server with your team's definitions, with a source like "ROAS (platform-reported) · live · Meta only" in the answer. Say "Send me the ad review every Monday morning", and it creates a confirmation request; it's only actually created after you click allow on the card or in Kumi. The whole thing takes about 5 minutes and no code.

Why connect: marketers already use all kinds of AI tools, and switching tools costs far more than learning one new feature. But if other tools pull data from platform consoles and calculate ROAS on their own, the definitions diverge. Once Kumi is connected, external tools get the definitions, context and confirmation rules from your team's ontology; you only grant permissions you already have, and can disconnect at any time. This is the most direct form of the idea "[The same Kumi wherever you use it](/en/philosophy/same-kumi-everywhere/)": your ontology, context, automations and other assets become context for AI in external tools too.

:::note[Before you start]
- **Who can connect**: anyone in the workspace, each connecting their own client. You can only grant permissions you already have; Viewers can only grant read-only.
- **What you need**: Kumi's MCP address. Open the account menu → **Workspace settings → Connected apps**, and click **Copy** next to **MCP address**. It looks like `https://<your Kumi address>/mcp`.
- **The workspace must allow external connections**: the owner may have turned off **Allow external AI clients**. If you can't connect, ask the owner to turn it on on the same page.
- **Plans**: connecting itself isn't limited by plan. Handing a whole task to Kumi (multi-step analysis, writing a report) uses credits just like sending a message in Kumi.
:::

## Once connected, just say it

Connecting itself is done in the client (see the next section). Once connected, just say in your usual conversation:

> Use Kumi to find the 3 Meta campaigns with the worst ROAS during Singles' Day (11/1–11/11).

> How much did spend rise last week compared with the week before? Break it down by platform, and check whether any featured products were out of stock on those days.

> Every Monday at 10 a.m., send me last week's ad review with the conclusion first.

> Alert me when any campaign's ROAS stays below 1.5 for 3 days in a row.

The first gets a sorted table, with "How it's calculated: ROAS (platform-reported) = conversion value (platform-reported) ÷ spend" and the fetch time below. When ROAS has two definitions (for example platform-reported and first-party) and you didn't say which, your AI tool first asks you as is, ""ROAS" has 2 definitions. Which one should be used?", and only calculates once you choose. The last two don't take effect directly: your AI tool can only create a confirmation request, and you'll see a card or link saying "Create automation "Monday ad review"" or "Create an automated rule: when a campaign's ROAS (platform-reported) is below 1.5 for 3 days in a row, notify me." It's only created after you allow it.

## What Kumi does and what you do

| Step | Kumi does | You do |
|---|---|---|
| Connecting | Starts authorization, checks the client's identity, issues tokens with the permissions you chose | Choose the workspace, tick permissions and click **Allow** on the authorization page |
| Asking for numbers | Calculates on the server with the ontology's definitions, attaching how it was calculated and the choices it made; asks you first when there are several definitions | Pick a definition when it's ambiguous |
| Looking up context | Gives the featured products, spokespeople, goals and so on your team recorded, with sources and dates | — |
| Creating alerts, recording context, changing ads | Only creates a confirmation request, stating clearly what will be done and who it affects | Allow or deny on the card, form or Kumi's confirmation page |
| Long tasks | Opens a conversation in Kumi to finish it, pushing progress to the client | Answer when Kumi asks back, confirm when confirmation is needed |

## Connect step by step

1. **Add Kumi in your client.** Replace `https://kumi.example.com/mcp` below with the MCP address you copied.

   **Claude Code**: run the line below in a terminal, then run `/mcp` in Claude Code and choose kumi to sign in.

   ```bash
   claude mcp add --transport http kumi https://kumi.example.com/mcp
   ```

   **Codex CLI**: run these two lines in a terminal.

   ```bash
   codex mcp add kumi --url https://kumi.example.com/mcp
   codex mcp login kumi
   ```

   **Claude (web or desktop)**: open "Connectors" in settings and click "Add custom connector". Enter Kumi as the name and the MCP address as the URL, save, then click "Connect".

   **ChatGPT**: in settings, open “Apps & Connectors” and turn on Developer mode under “Advanced settings” at the bottom. Back in “Apps & Connectors”, choose “Create”, enter Kumi as the name and the MCP address you copied as the URL, choose OAuth for authentication, and save.

   **Cursor**: add a server in MCP settings, or add the snippet below to `~/.cursor/mcp.json`, and click sign in when prompted.

   ```json title="~/.cursor/mcp.json"
   { "mcpServers": { "kumi": { "url": "https://kumi.example.com/mcp" } } }
   ```

   **VS Code**: run the command "MCP: Add Server", choose HTTP as the type, enter the MCP address as the URL and kumi as the name; or add the snippet below to `.vscode/mcp.json`, and click allow when prompted to sign in.

   ```json title=".vscode/mcp.json"
   { "servers": { "kumi": { "type": "http", "url": "https://kumi.example.com/mcp" } } }
   ```

   These steps are also under **How to connect** on the **Connected apps** page; choose your client to see a version with the address already filled in.

2. **Sign in to Kumi in the browser** (if you aren't already). The browser opens Kumi's authorization page titled "<client name> wants to connect to your Kumi". If you're not signed in, sign in first, and you'll come back to this page.

3. **Check who's asking.** A client name marked **Verified** is a client Kumi recognizes (its callback address or identity document is on a known client domain); one marked "(self-reported name)" has a name the app filled in itself, which Kumi can't verify. Continue only if it's the app you were just using. "After you allow, you'll return to" further down says where you'll go back to once authorization is done.

4. **Choose a workspace.** Pick one in the **Workspaces** dropdown; the connection can only use content you can see in this one workspace. Workspaces with external connections turned off are grayed out, marked "Owner turned off external connections".

5. **Check the permissions**, then click **Allow**. All three are ticked by default (viewers only get read-only). If you don't want it to submit changes, untick **Submit changes** — even when ticked, nothing changes on its own: every change waits for you to confirm it again. See the table below for what each one means.

   <!-- shot: oauth-consent | Kumi's authorization page: the client name with a "Verified" mark, the workspace dropdown, three permissions (the read-only one marked "Required"), Cancel and Allow buttons -->

6. **Go back to the client and try a question.** The page shows "Connection allowed" and "Going back to <client>". If it doesn't switch back automatically, go back to the client yourself; you can close this page.

## What each item on the authorization page means

| Option | Meaning | Default | What changes if you change it | Can it be withdrawn |
|---|---|---|---|---|
| **Look up data and context (read-only)** | Look up business objects, calculate metrics the way Kumi defines them, and read context. Nothing gets changed | Always ticked ("Required") | Can't be unticked | Disconnect |
| **Let the Kumi assistant do tasks for you** | Hand whole tasks such as multi-step analysis and writing reports to Kumi to finish in one conversation; uses your credits; Kumi still asks you when something in the run needs changing | Ticked (Claude, ChatGPT and others request it); greyed out for viewers | When unticked, the client can't call the "hand to Kumi" tools | Untick when reauthorizing, or disconnect |
| **Submit changes** | Create automations, create automated rules, record context, change budgets or pause ads; each one runs only after you click “Allow” in the conversation or in Kumi | Ticked (Claude, ChatGPT and others request it); greyed out for viewers | When unticked, the client doesn't see the write tools and will tell you it can't; to add it, reconnect once from the client | Same as above |
| **Workspaces** | This connection only works in the chosen workspace | The one last authorized for this client, otherwise the current one | To switch workspaces, authorize once more | Disconnect |

Your effective permission is always the lesser of "your role in the workspace" and "the permissions ticked here": even with Submit changes ticked, someone with only the Member role can't run ontology actions (pausing a campaign, for example, needs edit access). If you're downgraded to Viewer in the workspace, the connection is left with read-only; once removed from the workspace, the connection stops working immediately.

## What you'll see when it's done

- Kumi's tools appear in the client (for example `kumi_compute_metric`, `kumi_find_context`, `ask_kumi`), along with the usage skill Kumi provides and a few ready-made prompts (`weekly_review`, `check_metric` and so on). Clients with read-only authorization only see read-only tools.
- A new row appears under **Workspace settings → Connected apps → Your connections**: client name, workspace, "authorized <date>", and last used time.
- After your AI tool submits a write, a conversation "From <client> · <date>" appears in Kumi's sidebar, with the confirmation card in it; whole tasks handed to Kumi are in a conversation named "From <client> · <start of task>".

![The "Connected apps" page: MCP address, connection steps for each client, and authorized connections](/screenshots/en/connected-apps.webp)

## How writes are confirmed

Writes never run directly; they always create a confirmation request first, which your AI tool can't approve itself. Kumi picks the best confirmation method based on what the client supports:

- **Confirm on a confirmation card in the conversation**: only available for clients Kumi has verified (currently ChatGPT), and when the owner hasn't turned off **Approve in external clients**; only for low- and medium-risk operations (automations that only produce reports, rules that only alert, recording context).
- **Confirm in a form the client pops up**: terminal clients that support forms ask you "Allow / Deny" and an optional reason; likewise only for low- and medium-risk operations.
- **Confirm on Kumi's confirmation page**: high-risk operations (changing budgets, pausing ads, bulk operations, automations that change ads) can only be confirmed this way. The client opens or gives you a `…/confirm/<id>` link, and the page says "This changes settings on an external platform, so it can only be approved by you in Kumi. Check what will change first." Tick **I've checked what will change** before allowing.

Confirmation requests are valid for 24 hours; once expired they say "This request wasn't handled within 24 hours and has expired. If you still need it, submit it again from <client>." Only the person who authorized the connection can confirm; opening the confirmation link with another account shows "The account you're signed in with didn't authorize this connection". Every confirmation is written to the audit log, recording which method it was confirmed in.

**The client's own prompt isn't Kumi's confirmation**: clients such as Claude and ChatGPT may first ask "Allow this tool?" before calling a tool that changes things. That is the client's prompt; even after you allow it, Kumi only creates a confirmation request — the step above is what decides whether anything runs.

**Going back to the client after you confirm**: once you click **Allow** on Kumi's confirmation page, the page says "Go back to <client> and say “done” — it will find the result." When you confirm through a link, the client isn't told automatically; it needs to check once more (`kumi_action_status`).

<!-- shot: mcp-confirm-page | The "Approve an action from an external app" page: From Claude Code · a connection you authorized on 10/16, a before/after comparison of pausing a campaign, the "I've checked what will change" checkbox, Deny and Allow -->

## Where your data goes

- **What the client receives**: the results of the tools it calls — computed numbers, object lists, context, the status of confirmation requests — limited to what you can see yourself in that workspace. The client and the model it uses process those results; whether they keep them is governed by the client's own terms.
- **What Kumi receives**: only the arguments the client sends when it calls a tool, plus a record of the connection and each call (client name, time, tool name, success). Kumi can't read your chat history, memory or files in that client.
- **How to take it back**: disconnect in **Connected apps**; access stops immediately. For details see the **Privacy policy** and **Terms of service** links at the bottom of the authorization page (shown when your deployment has set them) and "[Data security and privacy](/en/account/privacy-security/)".

## Common situations and limits

- **You unticked "Submit changes" and now want an alert**: the client has no write tools in its list, so it will say it can't. Reconnect Kumi from the client (most clients have a "Reconnect" option in their connection settings), tick **Submit changes** on the authorization page and allow; the existing connection is updated rather than duplicated.
- **The authorization page shows "This connection request has expired"**: connection requests are valid for 10 minutes, can be used once, and can only continue in the browser that opened when the connection started. Go back to the client and connect Kumi again.
- **Every workspace is grayed out**: the page says "External connections are turned off in all of your workspaces. Ask a workspace owner if you need them." Once the owner turns on **Allow external AI clients** under **Connected apps → External connection settings**, earlier connections are restored without reauthorizing.
- **It doesn't drop even after a long time unused**: access tokens are valid for 1 hour, and the client renews them automatically with a refresh token; refresh tokens are valid for 30 days and are replaced on each renewal. One authorization lasts at most 180 days, after which you authorize once more.
- **Authorizing the same client again**: doesn't add another connection; it updates the existing one (permissions follow the new ticks, and 180 days start over), and all old tokens are voided.
- **Your AI tool says "I've already paused it for you"**: don't believe it; go by the confirmation result in Kumi. The text Kumi returns to it says plainly "Nothing is done until it is confirmed—do not say it has been done".

## If something goes wrong

- Can't connect, authorization fails, says the token is invalid: see "[Connection problems](/en/troubleshoot/connections/)".
- Not enough permissions, connection stopped working after being removed from the workspace: see "[Permissions and access](/en/troubleshoot/access/)".
- Confirmation card expired, didn't run after confirming: see "[Confirmations and runs](/en/troubleshoot/confirm-runs/)".

## Related articles

- [How Kumi MCP works: definition tools, delegation, the confirmation channel, permissions](/en/dev/mcp-concepts/)
- [Authorization, permission scopes, disconnecting and owner settings](/en/dev/mcp-manage/)
- [Recipes: looking up numbers, explaining and delegating](/en/dev/recipes/read/)
- [Use Kumi in the AI tool you already use (scenario)](/en/scenarios/from-your-ai-tool/)

Related ideas: [The same Kumi wherever you use it](/en/philosophy/same-kumi-everywhere/) · [Everything with consequences goes through the same gate](/en/philosophy/one-gate/)
