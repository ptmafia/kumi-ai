---
title: The same Kumi wherever you use it
description: In Kumi, in apps, in the AI tools you already use and in your own systems, you get the same definitions, the same confirmation gate and the same audit log.
type: philosophy
audience: both
assets: [connection, app, skill]
capabilities: [T10, X01]
philosophy: [everything-is-an-asset, one-gate]
roles: [owner, editor, member]
plans: [pro, enterprise]
verified: 2026-10-25@fff2ba85
---

Wherever you use Kumi (in Kumi's own conversations, in apps your team built, in the AI tools you already use, or through the API from your own systems), you get **the same definitions, the same confirmation gate and the same audit log**. For example, Kobayashi likes to organize ideas in Claude or ChatGPT and asks there for "the 3 campaigns with the worst ROAS last week." That tool pulls the data through Kumi's MCP service, and the numbers are calculated by Kumi's server with the definitions the team published, exactly the same as asking on Kumi's Home page. When Kobayashi goes on to say "Pause the worst one," that tool can only create a confirmation request. A high-risk action like pausing ads runs only after Kobayashi checks it on Kumi's confirmation page, and it's recorded in Kumi's audit log.

Why design it this way? Marketers already use all sorts of AI tools and shouldn't have to switch tools just to use the team's definitions. But opening up capabilities mustn't split definitions or open security gaps. If you export data to another tool and that tool recalculates ROAS its own way, the definitions the team worked hard to align split apart again; if outside access could bypass confirmation, the gate would be meaningless. In the [asset loop](/en/philosophy/everything-is-an-asset/), this principle means your assets still hold up **outside Kumi**: when external tools combine the ontology, background info, automations, confirmations and audit into their own scenarios, they're still the same assets with the same rules.

## What it looks like in Kumi

### Kumi's MCP service: connect to the AI tools you already use

AI tools such as Claude Code, Codex CLI, Claude, ChatGPT, Cursor and VS Code can connect to Kumi as a remote MCP server. The address and the steps for each client are under "Workspace settings → Connected apps," ready to copy. The first connection opens Kumi's authorization page, where you choose a workspace and tick permissions:

- **Look up data and context (read-only)**: required.
- **Let the Kumi assistant do tasks for you**: hand complex jobs to Kumi as a whole.
- **Submit changes**: submit changes that need confirmation.

You can only grant permissions you already have. What the external tool can ultimately do is the smaller of your role and the granted scope.

Once connected, you can ask for numbers, look up background, create scheduled reports and watch alerts, and record a piece of background info, all in the conversation you were already having. Complex analysis can be handed to Kumi as a whole. Metrics are calculated by Kumi's server according to the definitions, and the external tool receives the calculated results and their sources.

### Write actions: the same gate, and external tools can't approve themselves

Write actions started from an external tool only ever create a confirmation request; that tool can't approve it itself. The interface puts it this way: "In clients that support confirmation cards (such as ChatGPT), low- and medium-risk actions can be allowed right in the conversation; other clients show a confirmation form or a link to Kumi. High-risk actions always need to be confirmed in Kumi. When this is off, everything is confirmed in Kumi." In other words:

- In clients that support confirmation cards (such as ChatGPT), low- and medium-risk actions can be allowed right in the conversation; other clients (such as Claude) show a confirmation form or a link to Kumi. (The Owner can turn off **Approve in external clients** under "Connected apps," after which everything has to be confirmed in Kumi.)
- **High-risk actions** (such as changing budgets or pausing ads) always have to be confirmed in Kumi: open the confirmation page, tick "I've checked what will change," then allow.

A confirmation request that isn't handled within its time limit expires and doesn't run. See [Everything with consequences goes through the same gate](/en/philosophy/one-gate/).

### Check and disconnect at any time

"Workspace settings → Connected apps" lists **Your connections**: which tool, when it was authorized and what permissions it has. Click disconnect and the tool loses access immediately; calls in progress fail. To use it again, you need to reauthorize in that tool. The Owner can see everyone's connections and can also turn off **Allow external AI clients**.

![Connected apps: the MCP address, steps for each client, and your connections](/screenshots/en/connected-apps.webp)

### API keys: call Kumi from your own systems

When you need to call Kumi from your own systems, the Owner creates a key under "Workspace settings → API key." It can be limited by role, accessible agents and expiry, and it's shown only once, when it's created. Use it to start runs and get results back as an event stream. When a step needs confirmation, the run stops and waits for someone to handle it, and it's recorded in the audit log just the same. API keys require the Pro or Enterprise plan. See [Call Kumi with an API key](/en/dev/api-guide/).

### Apps: read the same ontology, show the same confirmation card

Apps your team builds with Kumi read the ontology through the SDK using the same definitions as Kumi. When they call an integration's write action, they show the same confirmation card and the same previews as in a conversation. An app's permissions never exceed those of the person using it. See [Apps: turn analysis into tools your team uses every day](/en/apps/what-are-apps/).

### Skills: written to a common specification

Skills follow the Agent Skills specification: a `SKILL.md`, with scripts under `scripts/`. Skills written to this specification can be uploaded directly (SKILL.md or ZIP), or Kumi can help you write one in a conversation. See [Skills: save your methods](/en/skills/what-are-skills/).

## A note for developers and agents

After an external agent connects to Kumi MCP, the usual call sequence is: first use `kumi_resolve_entity` to identify the objects the user mentioned, then `kumi_compute_metric` to have the server calculate by definition, and `kumi_find_context` to look up background when explaining why. For write actions, use `kumi_list_actions` → `kumi_run_action`, then hand the confirmation link to the user and check the result with `kumi_action_status`. Don't claim "it's done" yourself. For the full list of tools, permission scopes and error codes, see the [MCP tool reference](/en/dev/ref/mcp-tools/) and [How Kumi MCP works](/en/dev/mcp-concepts/).

## Where people come in

- **Authorize**: you tick the permissions on the authorization page; permissions you don't have can't be given to an external tool.
- **Confirm high-risk actions**: only you can confirm them, in Kumi.
- **Manage connections**: disconnect connections you don't use at any time. The Owner decides whether the team allows external clients to connect and whether confirming directly in external clients is allowed.

## How this differs from what you're used to

- **Exporting data to another tool**: the moment it's exported, definitions split. The other tool recalculates its own way, the numbers don't match the team's, and nobody knows. With Kumi MCP, external tools get numbers Kumi calculated with the team's definitions, plus their sources.
- **External access that bypasses confirmation**: give a third-party tool a token with write access and it can change whatever it likes. Kumi's external access can only submit confirmation requests, and high-risk ones can only be confirmed by you in Kumi.
- **One audit log per tool**: changes are scattered across each tool's logs, and when something goes wrong you can't piece them together. Every write action that goes through Kumi is in the same audit log.

## Where it sits in the loop

The same Kumi means the loop doesn't only turn inside Kumi. The ontology and background info you **build** in Kumi are **combined** into external tools' workflows; automations and rules created and background info recorded in external tools come back to Kumi's Library and become the team's shared **context**. Wherever an asset is used, it's the same asset.

## Common questions

<details><summary>Why are numbers I get in an external AI tool sometimes different from Kumi's?</summary>

First check whether both sides use the same definition and the same dates: when an external tool pulls data through Kumi, the result includes the definition and period. The most common cause is the external tool interpreting "last week" as different dates, or recalculating on top of the numbers Kumi returned. Have it quote Kumi's numbers directly instead of calculating again.
</details>

<details><summary>Can external tools use the skills we built in Kumi?</summary>

No. Kumi MCP exposes Kumi's own usage instructions and tools; skills built in the workspace aren't exposed. When an external tool needs those methods, it can hand the whole job to Kumi, and Kumi uses them in its own run.
</details>

<details><summary>Can I restore an external tool's connection after disconnecting it?</summary>

Disconnecting can't be undone: the tool loses access immediately and calls in progress fail. To use it again, reauthorize in that tool; the authorization page asks you to choose a workspace and permissions again.
</details>

## Further reading

- [Connect Kumi to your AI assistant](/en/dev/mcp-connect/)
- [How Kumi MCP works: definition tools, delegation, the confirmation channel, permissions](/en/dev/mcp-concepts/)
- [Authorization, permission scopes, disconnecting and Owner settings](/en/dev/mcp-manage/)
- [Call Kumi with an API key](/en/dev/api-guide/)
- [Watch numbers and change budgets from the AI tool you already use](/en/scenarios/from-your-ai-tool/)
- [Extend Kumi with developer features](/en/dev/overview/)
