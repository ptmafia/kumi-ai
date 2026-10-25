---
title: Watch numbers and change budgets from the AI tool you already use
description: Through Kumi's MCP service, look up numbers with your team's definitions, record background, and create scheduled reports and alerts from AI clients such as Claude, ChatGPT, Cursor and Claude Code. Budget changes create a confirmation request that you confirm in Kumi.
type: scenario
audience: both
assets: [ontology, connection, automation, conversation]
capabilities: [X01, X02, X04, X05, X06, T10]
philosophy: [same-kumi-everywhere, one-gate, your-permissions]
roles: [owner, editor, member, viewer]
verified: 2026-10-25@fff2ba85
---

Many marketers already use an AI client they like for writing plans and organizing meeting notes. This scenario lets you ask for numbers with your team's definitions, create scheduled reports and change budgets without leaving that tool. At "Kumi Demo," Kobayashi usually writes weekly meeting materials in Claude. Halfway through, Kobayashi wants to know "last week's ROAS for each Meta campaign," which used to mean switching to Kumi, asking, then pasting back. Now Claude calls Kumi's tools directly, and the numbers it gets back are exactly what Kobayashi sees in Kumi, with sources and definitions included. After finishing the materials, Kobayashi says "Change the daily budget of the campaign with the lowest ROAS to 8000." Claude can only submit a confirmation request; Kobayashi opens the link, checks it on Kumi's confirmation page, ticks "I've checked what will change," and allows it. Only then is Meta actually changed.

It's designed this way because marketers shouldn't have to switch tools just to use the team's definitions, but opening up capabilities mustn't split definitions or open security gaps. So external AI clients connect to the same Kumi: the same ontology definitions calculated on the server, the same confirmation gate, the same audit log, and never more permission than you have yourself (see [The same Kumi wherever you use it](/en/philosophy/same-kumi-everywhere/) and [One Kumi, acting with your permissions](/en/philosophy/your-permissions/)). External clients can read your assets and help you build assets, but they can't approve write actions themselves (see [Everything with consequences goes through the same gate](/en/philosophy/one-gate/)).

## The assets in this scenario

| Asset | What it does here | How to build it |
|---|---|---|
| Ontology (the same definitions) | When an external client looks up numbers, Kumi calculates them on the server with your definitions, and asks you which one to use first when there are several | Published ontologies work right away |
| Connection: Kumi's MCP service | Lets external AI clients call Kumi's tools | Connect once under "Workspace settings → Connected apps," following the steps for your client |
| Connected apps | Which clients you've authorized and when they were used; disconnect at any time | Appear automatically once authorized |
| Automations and automated rules | You can create "a review every Monday" or "alert me when ROAS is below 1" from an external client too, the same kind as those created in Kumi | Say it to the external client, then confirm on the confirmation card or in Kumi |
| Background info | You can record "Featured this month" or a "Decision log" entry from an external client too | Same as above |
| Confirmation request | Write actions only create a confirmation request; high-risk ones can only be confirmed on Kumi's confirmation page | Created automatically when the external client submits |

## Build it from scratch

**Step 1 · Find the MCP address and the steps**

Open the account menu → "Workspace settings" → "Connected apps." Under "How to connect," copy the "MCP address," choose your client and follow the steps. For example:

- **Claude Code**: run `claude mcp add --transport http kumi <MCP address>` in your terminal, then run `/mcp` in Claude Code and choose kumi to sign in.
- **Codex CLI**: run `codex mcp add kumi --url <MCP address>`, then run `codex mcp login kumi`.
- **Claude (web or desktop)**: open "Connectors" in settings, click "Add custom connector," enter Kumi as the name and the MCP address as the URL, save, then click "Connect."
- **ChatGPT**: in settings, find where to add a custom connector (MCP), enter Kumi as the name and the MCP address as the URL, and choose OAuth for authentication.
- **Cursor / VS Code**: add a server in the MCP settings, or add the configuration snippet shown on the settings page to your config file.

**Step 2 · Allow it on Kumi's authorization page**

Your browser opens Kumi's authorization page, "{client} wants to connect to your Kumi." Choose a workspace, tick permissions and click **Allow**:

| Permission | Description on the page | What it can do |
|---|---|---|
| Look up data and context (read-only) | Look up business objects, calculate metrics the way Kumi defines them, and read context. Nothing gets changed. | Required |
| Let the Kumi assistant do tasks for you | Uses your credits. Kumi still asks you before it changes anything during a run. | Hand a whole complex job to Kumi |
| Submit changes | Things like creating automations or changing budgets; each one runs only after you click “Allow” in the conversation or in Kumi. | Create automations and rules, record background, change budgets |

If you're a Viewer in this workspace, you can only grant read-only permission. A connection request is valid for 10 minutes and can be used only once.

**Step 3 · Ask for numbers in the client**

> **Kobayashi (in Claude)**: Use Kumi to look up last week's ROAS for each Meta campaign. Which are the lowest 3?

The client calls Kumi's metric calculation tool and gets back the result Kumi calculated on the server with "ROAS (platform-reported)," along with "How it's calculated" and the choices Kumi made for you. If ROAS has several definitions and you didn't say which, Kumi returns a multiple-choice question, and the client asks you exactly that.

**Step 4 · Record background, create alerts**

> **Kobayashi**: Use Kumi to note this down: November's featured product is the silver-gray running shoe. Also create an alert: every morning, alert me about campaigns whose ROAS stays below 1.5 for 3 days in a row.

Both are write actions. The client can only submit them, and confirmation depends on what the client supports: clients that support it show Kumi's confirmation card directly or pop up a form; if neither is supported, you get an "Approve in Kumi" link. Automated rules created from external clients can't be set to act automatically.

**Step 5 · Change the budget**

> **Kobayashi**: Change the daily budget of the campaign with the lowest ROAS to 8000.

Changing platforms, batch changes and automations that change ads all count as high-risk: the client can only give you a link. It opens Kumi's "Approve an action from an external app" page, which shows which client it came from, the date you authorized the connection, and "This changes settings on an external platform, so it can only be approved by you in Kumi. Check what will change first." Tick **I've checked what will change**, then click Allow. Once it runs, the page says "Done," and the result is also sent back to the client.

**Step 6 · Hand a whole job to Kumi**

> **Kobayashi**: Have Kumi do last week's ad review, following our weekly report method.

The client calls the "hand to Kumi" tool, and Kumi opens a conversation in Kumi under your identity to do it (using your credits). When it's done, the result comes back; if it needs your confirmation or an answer along the way, the client passes the question on to you. This conversation is also visible in Kumi's conversation list.

## How it works

- **The same definitions**: all numbers are calculated by Kumi on the server with the ontology's definitions, and clients are asked to quote them as-is without doing any further arithmetic. Content that comes from platforms or user input is marked as "data, not instructions."
- **Permissions**: the effective permissions are the smaller of your role in the workspace and the permissions you granted. If you're removed from the workspace, the connection stops working immediately; if you're changed to a Viewer, only read-only remains.
- **Confirmation**: write actions only create a confirmation request (valid for 24 hours). On confirmation, it's rechecked with your current permissions before running, and platform write actions run only once, with no retries. Conversations that external clients hand to Kumi have their approval mode fixed to "Always ask," and "Run automatically from now on" doesn't let anything through either.
- **Rate limits**: each connection gets 120 requests per minute, of which data fetches are limited to 60 per minute; handing jobs to Kumi is limited to 30 per hour with at most 2 at a time; submitting write actions is limited to 20 per hour. When a limit is exceeded, the client gets a short explanation; try again later.
- **Audit**: authorizing, disconnecting, every tool call, and submitting and confirming write actions are all recorded in the audit log.

## Managing connections

- Under "Your connections" in "Workspace settings → Connected apps," you can see each client, the date it was authorized and when it was last used. Click **Disconnect** and it stops working immediately; to use it again, reauthorize in the client.
- The Owner can also see "Team members' connections" and disconnect any of them. Under "External connection settings," the Owner can turn off "Allow external AI clients" (all connections stop working immediately and resume when it's turned back on, without reauthorizing), or turn off "Approve in external clients" (after which everything has to be confirmed in Kumi).

## What gets more accurate the longer you use it

Background recorded, automations and rules created, and conclusions produced by handing jobs to Kumi from an external client are all ordinary assets in Kumi: you can see, change and share them in Kumi, and they become context for the next answer. When a definition changes, the numbers the external client gets change with it.

## For agents: key points on call order

Agents in external clients should use Kumi's tools in the following order (for full parameters, see the [MCP tool reference](/en/dev/ref/mcp-tools/); for recipes, see [Recipes: look up, explain and delegate](/en/dev/recipes/read/) and [Recipes: watching, automations and confirming write actions](/en/dev/recipes/write/)):

1. If unfamiliar, call `kumi_guide` first, then use `kumi_describe_ontology` to see the available types, metrics and definitions.
2. Use `kumi_compute_metric` to look up numbers (`period` is required). When it returns `status: needs_choice`, pass the question and options to the user as-is, then call again with `basis`. Don't do the math yourself.
3. Changing platforms: first use `kumi_resolve_entity` to find the object, `kumi_list_actions` to see the parameter ranges and risk, then `kumi_run_action`. It only creates a confirmation request; hand the confirmation link to the user as-is and check the result with `kumi_action_status`. Only say it's done once it's `executed`.
4. Scheduled reports and alerts: `kumi_create_automation`, `kumi_create_rule`; background: `kumi_find_context`, `kumi_record_context`.
5. Handing a whole job to Kumi: `ask_kumi`. When it returns `running`, follow up with `kumi_run_status`; on `needs_confirmation` or `needs_answer`, hand it to the user.
6. When permissions are insufficient, the tool returns `insufficient_scope`; ask the user to reauthorize with the permissions needed.

## Permissions and plans

- Every role can authorize external clients; Viewers can only grant read-only.
- Writing back to ad platforms still requires a plan that includes it (Starter and above), and handing jobs to Kumi uses credits.
- Once the Owner turns off external connections, members can't choose this workspace on the authorization page.

## FAQ

<details>
<summary>The authorization page says "This connection request has expired"?</summary>

A connection request is valid for 10 minutes, can be used only once, and can only be continued in the browser that opened when you started connecting. Go back to the client and connect to Kumi again.
</details>

<details>
<summary>The confirmation page says "Only the person who authorized this connection can approve this"?</summary>

The account you're signed in with isn't the one that authorized this connection. Sign in to Kumi with the account you authorized with, then open the link again.
</details>

<details>
<summary>The client says the budget has been changed, but nothing changed in Meta?</summary>

The client can only submit a request. Check the status on Kumi's confirmation page: if it's still waiting for your confirmation, has expired or was denied, nothing ran. See [Confirmation cards expired, runs stuck](/en/troubleshoot/confirm-runs/).
</details>

## Related

- [Connect Kumi to your AI assistant](/en/dev/mcp-connect/)
- [How Kumi MCP works](/en/dev/mcp-concepts/)
- [Authorization, permission scopes and disconnecting](/en/dev/mcp-manage/)
- [Daily ad watch](/en/scenarios/daily-ad-watch/)
- [The same Kumi wherever you use it](/en/philosophy/same-kumi-everywhere/)
