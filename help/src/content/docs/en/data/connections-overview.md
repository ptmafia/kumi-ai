---
title: "Connections: integrations, MCP, data packs, read and write"
description: Which systems Kumi can read and write, how the connection types differ, and why read and write are kept separate. A connection is a capability asset, and every connected platform is also a data source for the ontology.
type: concept
audience: both
assets: [connection]
capabilities: [D01, D03, D04, D05, D06, D07, D08, D09, D10, D13]
philosophy: [answer-first, one-gate, everything-is-an-asset]
roles: [owner, editor, member, viewer]
verified: 2026-10-25@fff2ba85
---

Connections decide which systems Kumi can read and write: your Meta ad account, Google Ads, your Shopify store, GA4, your Ptengine site, or your team's own business APIs. Take the DTC running-shoe brand "Kumi Demo" as an example. Once the ad lead connects Meta and asks "Which campaign had the lowest ROAS last week?", Kumi fetches live data from Meta and calculates it with the team's definitions. Connect Shopify as well, and the same question can be read alongside orders and the stock level of the featured product "Silver-Gray Runner".

A connection is a **capability asset**: it doesn't record conclusions, it decides what Kumi can do. The traditional route is to find a technical colleague to wire up the API and build a data warehouse, and see the first report weeks later. Kumi works [answer first, build second](/en/philosophy/answer-first/): when you ask about a platform that isn't connected yet, Kumi walks you through connecting it in the same conversation and answers your original question as soon as it's connected. Every connected platform is also a data source for the [ontology](/en/ontology/what-is-ontology/): the ontology supplies the definitions, connections supply live data, and together they form the data layer and execution layer of scenarios like "watching your ads every day". Read and write are separate. A read-only connection never changes anything; to change settings on a platform you have to turn on write access separately, and every write goes through [the same confirmation gate](/en/philosophy/one-gate/).

## What a connection is made of

Open **Workspace → Connections** at the bottom of the sidebar. The page has four tabs, each showing a count:

| Tab | Description on the page | When to use it |
|---|---|---|
| **Integrations** | "Integrations: connect accounts for ad platforms, stores and other systems so Kumi can read and write data there." | Meta, Google Ads, Shopify, GA4, and any system with an HTTP API |
| **Skills** | "Skills: documented methods and business knowledge, optionally with tools that call APIs. Kumi reads them when a task needs them." | Your team's methods. See [What skills are and when to use them](/en/skills/what-are-skills/) |
| **MCP** | "MCP: a ready-made set of tools provided by another service. Connect it and the tools are ready to use." | Platforms whose provider already offers an MCP address, such as Ptengine |
| **Agent** | "Agents: specialized agents with a fixed scope, permissions and instructions, used for automation rules, apps and team workflows." | See [Dedicated agents](/en/agents/what-are-agents/) |

For data, there are the two connection types above, plus one layer on the ontology side:

| Part | What it is | Example |
|---|---|---|
| Integration | The address of an external API, its authentication method, and a set of "Actions". Each action is marked **Read** or **Write** | The "Meta Ads" integration has 3 read actions: ad account list, campaign list, ad performance report |
| MCP connection | An MCP server address, its authorization method, and the tools you've ticked as allowed | The "Ptengine" connection, authorized for read only |
| Platform data pack | A built-in recipe that turns a platform's data into ontology objects and metrics | The Meta data pack produces "Ad account", "Campaign", "Daily ad spend", and metrics such as "ROAS (platform-reported)" |
| Credentials | Tokens, keys or authorizations. Stored encrypted and entered only on the connection page; neither Kumi nor the conversation can see them | A Meta system user token, a Shopify Client ID and Client Secret |
| Kumi's app authorization | When your deployment has Kumi's own Google / Shopify apps turned on, Google Ads, GA4 and Shopify need no app and no credentials: the owner clicks Authorize or Install on Shopify and then Allow / Install on the platform page; companies can still use their own app | **Authorize Google Ads**, **Install on Shopify** on the card |

Five platforms currently have data packs: **Meta Ads, Google Ads, Shopify, GA4, Ptengine**. The first four use integrations, and Kumi has built-in read-only templates for them, so one sentence builds the integration on the spot with no confirmation card; Ptengine uses MCP. Platforms without a data pack (TikTok, LINE Ads, Amazon Ads and so on) can still be connected. Kumi drafts the integration from the platform's documentation, but no ontology is generated automatically once it's connected. See [Connect other platforms and your own systems](/en/data/other-platforms/).

## Why read and write are separate

- **Read-only** is the default. Platforms Kumi connects from a built-in template come with read actions only. The page says "Every member's conversations and apps read data with this account (this integration is read-only and never changes anything on the platform)." The token you generate only needs read permissions, too (Meta's `ads_read`, Shopify's `read_orders`, and so on).
- **Write** has to be turned on separately. If you ask Kumi to pause a campaign while the connection is still read-only, a line appears under the answer, ""Meta Ads" is read-only for now, so this can't be done yet: pause campaigns", with a **Turn on write access** button. Adding the write action is itself confirmed by you on a confirmation card, and every actual run after that shows another confirmation card. Even with the conversation set to "Auto-run" the card still appears, these cards have no "run automatically" option, and automated rules can only prepare the change and wait for a person to confirm. See [Turn on write access](/en/data/write-permissions/).
- **Writing back to ad platforms requires a paid plan.** Free doesn't include it; when you click "Allow", an upgrade note appears and the confirmation card stays where it is.
- **Platform writes are never retried automatically.** If the platform times out or errors, Kumi says the "Result unknown" and asks you to check in the platform's own console rather than sending the change again.

## What Kumi does for you, and what you do

| Kumi does | You do |
|---|---|
| Notices that the platform you asked about isn't connected and starts connecting it in the conversation | Say one sentence, or click **Connect X** under the answer |
| Builds the integration (read-only) from a built-in template or the platform's documentation, and tells you what to prepare on the platform side | Generate a token, create an app or authorize in the platform's console (only you can sign in to that platform) |
| Runs a test call automatically once credentials are filled in, and publishes if it passes | Fill in credentials or click authorize on the connection page |
| The first time you connect a platform with a data pack, if the shared ontology is still empty (or is still an unconfirmed default ontology) and you can publish the shared ontology, generates your team's ontology from the platform's default definitions | Look over the default definitions and, if they look right, click "Confirm" on Home |
| Fetches live, in parallel chunks, backs off automatically on rate limits, and says so honestly when it couldn't fetch everything | Reauthorize when you see "Needs reauthorization" |
| Shows a confirmation card when a platform setting is about to change, stating which items change and from what to what | Read the card and decide to allow, edit and run, or deny |

## How to set it up with one sentence

> Connect Meta Ads for me.

> How much did we spend on Google Ads yesterday? (If it isn't connected yet, Kumi walks you through connecting it first.)

> Connect Ptengine. I want to see which landing page has the most bounces.

> Our membership system has API docs. Connect it for me. The address is https://api.example.com/docs

After each of these, the page header shows **Connecting …**, an integration card appears in the conversation, and the card has a **Connect** button. For the full flow, see [Connect data in a conversation](/en/data/connect-in-conversation/).

## How it fits into your scenarios

Connections are the data layer and execution layer of a scenario. "[Watch your ads every day](/en/scenarios/daily-ad-watch/)" = ontology (definitions of metrics such as "ROAS (platform-reported)") + connections (live data from Meta, Google Ads and Shopify) + an automated rule (alert when ROAS stays below 1.5 for 3 days in a row) + cards and reports. "[Pause underperforming campaigns and adjust budgets](/en/scenarios/pause-and-budget/)" also needs write access. Without connections, there's nothing to calculate no matter how clear the definitions are; with connections but no ontology, everyone ends up with a different ROAS.

## How it helps Kumi understand you better next time

- Connected platforms are the ontology's data sources. The first time you connect Meta, if the shared ontology is still empty (or is still an unconfirmed default ontology) and you can publish the shared ontology, Kumi generates the ontology from Meta's default definitions. From then on, any conversation that asks about ROAS uses the same definitions. The "Used:" line above the answer shows which ontology was used ("Ontology · …"), and expanding "Sources" shows "Queried the data".
- In its own conversations, Kumi always knows which platforms are connected and which aren't. When you ask about one that isn't, it says so instead of making up a number.
- **Today** on Home watches the connections themselves: when a platform's authorization expires, you'll see ""Meta Ads" needs to be re-authorized".

## Easily confused

- **An integration and an MCP connection are not the same thing.** An integration defines its actions one by one (Meta, Google Ads, GA4 and Shopify use built-in templates; for other platforms Kumi drafts it from the API documentation). An MCP connection is a complete set of tools the provider already offers; you only tick which ones are allowed. When a platform offers both, go with the one the platform officially recommends (Ptengine only offers MCP).
- **A connection is not the ontology.** A connection only takes care of "being able to get the numbers". "How ROAS is calculated and whether returns count" is written in the ontology. To change a definition, go to [Define a metric](/en/ontology/define-metric/); you don't need to touch the connection.
- **"Connected" doesn't mean "Published".** Connected means the credentials are filled in; an integration in draft still can't be called by Kumi (the page says "Draft: Kumi, agents, and apps can't call its actions yet.").
- **Live by default, not a wholesale copy.** Kumi doesn't copy platform data in wholesale. It fetches live each time you ask (identical queries within a short period reuse the result). Only for questions that can't be calculated or fetched in full live does Kumi ask you to confirm syncing the kinds of data that question needs to Kumi; see [Sync data to Kumi](/en/ontology/sync-to-kumi/).

## Where you'll see it

- **Workspace → Connections**: every integration and MCP connection, one row per integration, showing its status (**Connected**, **Not connected**, **Needs reauthorization**, **Invalid credentials**) and "Last fetched {time}".
- The integration card in a conversation: status, **Connect**, **Open integration**.
- A fixed line under answers: "X data isn't connected yet" + **Connect X** + **Upload a spreadsheet**; or ""X" is read-only for now, so this can't be done yet: …" + **Turn on write access**.
- "Connections to re-authorize" in **Today** on Home.

<!-- shot: connections | "Connections → Integrations": one row per integration, showing its status and last fetch time -->

## Permissions and plans

| Who | What they can do |
|---|---|
| Owner | Add integrations and MCP servers; fill in workspace-shared credentials; publish and revert to draft; copy integrations to other workspaces they manage |
| Editor | Add, edit and publish integrations; connect their own account. Workspace-shared credentials have to be filled in by the owner (the card has a **Notify owner** button) |
| Member, Viewer | The page says "can view integrations, connect your own account, and test-call read actions. Creating and editing require owner or editor access." |

- Only the owner can add and change MCP servers (the page says "Only the workspace owner can change connections.").
- Writing back to ad platforms (pause, resume, adjust budget) requires the Starter plan or above. See [Plans, credits and usage](/en/account/plans-billing/).

## Next steps

- [Connect data in a conversation: connect what's missing](/en/data/connect-in-conversation/)
- [Connect Meta Ads](/en/data/meta/)
- [Turn on write access: let Kumi pause ads and adjust budgets](/en/data/write-permissions/)
- [Can't connect, authorization expired, or no data](/en/troubleshoot/connections/)
