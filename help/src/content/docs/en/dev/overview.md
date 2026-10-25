---
title: "Use the same assets outside Kumi: MCP, API, skills and apps"
description: Developer capabilities let the definitions, context and confirmation rules your team has built up in Kumi work just the same in external AI tools, your own systems, skills and apps. This article explains what each one is and how to choose.
type: concept
audience: both
assets: [connection, skill, app, agent, ontology]
capabilities: [T09, X07]
philosophy: [same-kumi-everywhere, everything-is-an-asset]
roles: [owner, editor, member, viewer]
verified: 2026-10-25@fff2ba85
---

Kumi's developer capabilities open up the assets your team has built up in Kumi (the definitions in the ontology, recorded context, automations and rules, the methods in skills) for use outside Kumi, and also let you add new capabilities to Kumi. For example: the ad lead at the running-shoe brand "Kumi Demo" likes writing weekly reports in Claude Code. With Kumi connected there, asking "the 3 Meta campaigns with the worst ROAS during Singles' Day" returns exactly the same numbers as asking in Kumi, down to the words "ROAS (platform-reported)". The data team uses an API key to plug the Monday review into their own pipeline. Operations writes the "convert multi-currency spend" script as a skill, and from then on Kumi uses it automatically whenever it summarizes across markets.

Why do it this way: marketing teams already use all kinds of AI tools and internal systems, and shouldn't have to switch tools to use the team's definitions. But opening up can't bring diverging definitions or security gaps either. So these entry points share the same assets, the same confirmation gate and the same audit log. That's the idea "[The same Kumi wherever you use it](/en/philosophy/same-kumi-everywhere/)". In the asset loop, developer capabilities sit at two links, "assets combine into scenarios" and "assets provide context to AI": external tools read your ontology and context, and skills and apps are themselves new capability assets that Kumi and the team use again and again (see "[Everything is an asset](/en/philosophy/everything-is-an-asset/)").

## Five entry points, and what each solves

| Entry point | What it is | Who uses it | How it authenticates | Where to start |
|---|---|---|---|---|
| **Kumi MCP server** | Connects Kumi as a remote MCP server into external AI clients (Claude Code, Codex CLI, Claude, ChatGPT, Cursor, VS Code) | Each member connects their own client | OAuth: choose the workspace and permissions on Kumi's authorization page | [Connect Kumi in your AI assistant](/en/dev/mcp-connect/) |
| **API keys and REST** | Your own systems use HTTP to start runs of Kumi or a particular agent, read the event stream, handle confirmations, and run evaluations | Backend services, scheduled jobs, CI | `Authorization: Bearer kumi_…`; keys are created by the owner | [Call Kumi with an API key](/en/dev/api-guide/) |
| **Skills** | A `SKILL.md`, optionally with `scripts/` and reference material, loaded automatically when Kumi works on related tasks | Written by Editors, used in everyone's conversations | Uploaded to the workspace; keys the scripts need go in the skill's environment variables | [Write a skill with a script](/en/dev/skill-quickstart/) |
| **Apps** | Small tools the team opens every day (dashboards, forms, checklists), which use the `kumi` SDK to read the ontology, read and write data tables, and call agents as the user | Editors have Kumi build them, Members open and use them | Users confirm the permissions the app requests the first time they open it | [Write an app that reads the ontology and has write tools](/en/dev/app-quickstart/) |
| **Exporting and importing ontology definitions** | Export an ontology's definition (JSON in the `kumi.ontology/1` format), edit it with scripts or an editor, and import it back as a draft | Editors who maintain definitions, data engineers | Click "Export definition" or "Import definition…" in the interface, or call the API with an API key | [Export, edit and import ontology definitions](/en/dev/ontology-format/) |

There's also a lower-level way to connect: **integrations**. Bring in any business system's HTTP API (API key, Bearer, Basic, OAuth 2.0, AWS signing and more), and from then on Kumi, agents and apps can call it by action, with reads and writes confirmed separately. Tell Kumi "Connect data", and Kumi reads the API documentation, drafts it and runs test calls; you confirm and publish. See "[Connect other platforms and your own systems](/en/data/other-platforms/)".

## How to choose

- **"I want to ask for Kumi's numbers in another AI tool"** → the Kumi MCP server. No code needed, and usable within ten minutes; numbers are what Kumi calculated with your definitions, and the tool descriptions require the external model not to add, subtract or estimate on its own.
- **"I want my own system to have Kumi do work on a schedule"** → API keys. Suited to processes with nobody watching: running reviews overnight, running evaluations in CI, pushing results to an internal dashboard.
- **"I have to explain this method every time"** → skills. The weekly report's structure, an attribution algorithm, a cross-currency conversion script: write it once, and Kumi uses it on its own when appropriate.
- **"The team needs a fixed interface"** → apps. Better than a Kumi conversation for opening daily, clicking buttons and filling forms, and numbers read from the ontology match Kumi's cards word for word.
- **"The ontology needs bulk changes, or needs to go into version control"** → export the definition, edit the JSON, and import it. For changing one or two metrics day to day, telling Kumi in a conversation is faster.

A rule of thumb: try the lightest option first. Many needs are covered by MCP or an automation created with one sentence, without writing a skill or app.

## What Kumi does for you, and what you do

| Step | Kumi does | You do |
|---|---|---|
| External clients asking for numbers | Calculates on the server with the ontology's definitions, including "How it's calculated" and the choices it made; with multiple definitions, has the client ask you first | Choose the workspace and permissions on the authorization page; pick one when a definition is ambiguous |
| External clients wanting to change things | Only creates a confirmation request, lists what will change, and picks the confirmation mode by risk | Click allow or deny on the card, form or Kumi's confirmation page |
| External systems starting runs | Runs as the key's identity (returns 429 when slots are full; retry per `Retry-After`), streams events, deduplicates by Idempotency-Key | Create keys, limit agents and expiry; handle runs stopped at "waiting for you to confirm" |
| Writing skills | Validates the format, runs scripts in the execution environment, hides key values that appear in output | Write clearly "what it does + when to use it", fill in environment variables |
| Building apps | Writes the code, builds it, checks permission declarations, shows a confirmation card before publishing | Explain what you need, confirm publishing; users confirm permissions |

## Rules they all follow

- **A person's permissions**: every entry point acts as one specific person, with that person's role and asset permissions in the workspace. An external client's effective role is the lesser of "the member's current role" and "the authorized scope's ceiling"; an API key's permissions never exceed its creator's, and when the creator is downgraded, the key is downgraded too. Data you can't see can't be seen anywhere (see "[One Kumi, acting with your permissions](/en/philosophy/your-permissions/)").
- **Everything with consequences goes through the same gate**: changing ad budgets, pausing campaigns, creating automations and recording context all produce a confirmation request first, and only run once a person confirms. External AI clients can't approve on your behalf; high-risk operations such as changing ads can only be confirmed by you personally on Kumi's confirmation page (see "[Everything with consequences goes through the same gate](/en/philosophy/one-gate/)").
- **The same definitions**: numbers calculated through the ontology are the same number in Kumi, apps, external clients and the API, with the same source wording.
- **Credentials stay hidden**: keys are only entered on the connection page and in skill environment variables; conversations, Kumi and external models can't see them. Values appearing in script output are replaced with "[hidden]".
- **Everything is audited**: every tool call, submission and confirmation from external clients, API key creation and revocation, and changes to skill environment variables are all written to the audit log.

## Easily confused pairs

- **Kumi MCP server ≠ MCP connection.** The former is Kumi as a server, letting external clients connect in; the latter, under "Connections → MCP", is Kumi as a client connecting to someone else's MCP server (for example Ptengine).
- **Connected apps ≠ apps.** "Workspace settings → Connected apps" lists the external AI clients you've authorized; "apps" are tools built in Kumi that the team opens and uses.
- **API key ≠ MCP token.** API keys (starting with `kumi_`) are for your own systems and call `/api/*`; MCP tokens (starting with `kat_`) are issued to external clients through OAuth and can only call `/mcp`; using one to call `/api/*` is always rejected.
- **Skill ≠ integration.** When you only need to call one HTTP API, an integration is a better fit: the platform handles the credentials, and reads and writes are confirmed separately by action. Skills suit "a method + optional scripts".

Counterexample: "Export data as CSV and send it to another AI tool for analysis" isn't a developer capability. Once exported, the definitions diverge, and if something is calculated wrong, there's no source to trace. To use it in another tool, connect the Kumi MCP server.

## Where you'll see them

- Account menu → **Workspace settings → Connected apps**: the MCP address, connection steps for each client, and the clients you've connected.
- Account menu → **Workspace settings → API key** (owner): create and revoke keys.
- Sidebar "Workspace" → **Connections → Skills / Integrations / MCP**.
- Sidebar "Workspace" → **All apps**.
- The "⋯" menu in the top-right of the ontology page: **Export definition**, **Import definition…**.

## Permissions and plans

| Capability | Who can use it | Plans |
|---|---|---|
| Connecting external AI clients | All roles; Viewers can only grant read-only. The owner can turn off external connections for the whole workspace | Unlimited; tasks handed to Kumi to run use credits just like conversations |
| Creating API keys | Owners | Pro, Enterprise (creating on other plans returns 402 `plan_required`) |
| Uploading and deleting skills | Owners, Editors | Unlimited; skills with scripts need the platform's execution service enabled |
| Building apps | Editors and above, with app publishing turned on for the workspace | Number of apps by plan (Free 2, Starter 5, Pro 20) |
| Importing ontology definitions, publishing | Edit access to the ontology; publishing the shared ontology requires manage access | Number of scenario ontologies by plan |
| Running evaluations via the API | Editors and above | Starter and up |

## Next steps

- [Connect Kumi in your AI assistant (OAuth)](/en/dev/mcp-connect/)
- [How Kumi MCP works: definition tools, delegation, the confirmation channel, permissions](/en/dev/mcp-concepts/)
- [Call Kumi with an API key: runs, event streams, confirmations, idempotency](/en/dev/api-guide/)
- [The help site for agents to read: llms.txt, Markdown, JSON reference](/en/dev/agent-readable/)

Related ideas: [The same Kumi wherever you use it](/en/philosophy/same-kumi-everywhere/) · [Everything is an asset](/en/philosophy/everything-is-an-asset/)
