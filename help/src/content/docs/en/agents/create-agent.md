---
title: Have Kumi create an agent, and edit its scope, capabilities and run settings
description: Say one sentence and Kumi builds a dedicated agent. Then adjust its instructions, bound ontologies and skills, permissions and run settings on the edit page; try it, save, publish, and roll back if something breaks.
type: how-to
audience: human
assets: [agent]
capabilities: [A02]
philosophy: [say-it, your-permissions, one-gate]
roles: [owner, editor]
plans: [free, starter, pro, enterprise]
verified: 2026-10-25@fff2ba85
---

By the end of this article, you'll have a published dedicated agent, such as an "Ad analyst": bound only to the shared ontology and the "Weekly review" skill, with instructions that say "Give the conclusion first, then list spend and ROAS by channel, and finally suggest next week's budget". When the team @-mentions it in a conversation, or an automated rule asks it to analyze, it answers with the same scope and method every time.

Creating an agent doesn't require learning a form with dozens of fields first. What you know is "what it does and who it's for"; the rest (naming it, writing instructions, picking ontologies and skills) you hand to Kumi to draft, and you take a look on the confirmation card (see [You say it, Kumi builds it](/en/philosophy/say-it/)). The edit page is for when you need to fine-tune: narrowing which ontologies it can see, deciding which operations it can run automatically, limiting how long it runs. All of these **tighten** things: however an agent is configured, it can only use permissions the person starting it already has (see [One Kumi, acting with your permissions](/en/philosophy/your-permissions/)).

:::note[Before you start]
- **Who can do this**: Owners and Editors. Members can view the configuration and @ published agents in conversations; Viewers can only view the configuration.
- **What you need**: at least one model connection (without one, only the demo model is available, which can't handle real tasks); for it to answer with your definitions, a published ontology.
- **Plan limits**: no limit on the number of agents; running them uses credits.
:::

## The fastest way: tell Kumi in one sentence

> Create an agent dedicated to ad analysis: it only looks at the shared ontology, writes using the weekly review skill, and gives the conclusion before the data.

> Create a "Creative reviewer" that only looks at the new product launch scenario, can't run any actions, and keeps answers under 300 words.

> Save the method from this conversation as an agent called "Stock alerter", to be used by automated rules from now on.

You can also open **Workspace → Connections → Agent**, click **Ask Kumi to create**, and continue writing after the prefilled "Help me create an agent to ".

Kumi enters "New agent" mode (the page header shows **Creating agent**), and once it has what it needs, shows a confirmation card:

> **Create agent "Ad analyst"**
> Analyzes Meta and Google Ads performance with the team's definitions and writes reviews
> Instructions: You are responsible for… (expandable)
> **Allow** · Edit and run · Deny

After you click **Allow**, "Agent created: Ad analyst" appears in the conversation with "Your whole team can use it: type @ in the message box and pick "Ad analyst" to have it answer" (or "Only you can use it" when it's just for you), and **Open agent**. To change an existing agent, say "Change Ad analyst: …", and the confirmation card says "Change agent "Ad analyst"".

## What Kumi does and what you do

| Kumi does | You do |
|---|---|
| Drafts the name, one-line summary and instructions | Explain the purpose and answer its questions |
| Picks the ontologies, skills and connections to bind | Check them on the confirmation card |
| Tightens the confirmation mode to the limit in "Kumi assistant → Permissions & execution" | — |
| Saves and publishes | Click **Allow**; open the edit page when you need to fine-tune |

## Fine-tune on the edit page

1. Click **Edit** in the agent list (people who can't edit see **View configuration**).
2. The configuration is on the left, with four tabs: **Basics**, **Capabilities**, **Advanced**, **Quality**; **Try it** is on the right.
3. When you're done, click **Save** in the header. If you leave with unsaved changes, you're asked first.
4. Send a message in **Try it** to test it. It uses the saved configuration, and the conversation is marked "Trial" in the conversation list; with unsaved changes, the send button is **Save and send**.
5. While it's a draft, click **Publish**. Before publishing, it checks: the name can't be empty, "Instructions" can't be empty, and a model connection must be chosen. Anything missing is listed as "Can't publish yet: …".

### Basics

| Field | Meaning | Limit / default |
|---|---|---|
| Name | The name shown in the list and in @ | 80 characters |
| Instructions | What it's responsible for, what to clarify first, which steps to follow, what the result must include, what it must not do; included in every conversation | 40,000 characters |
| One-line summary | Shown in the agent list and on Home | 600 characters |
| Conversation starters | Shown below the message box on Home; clicking one fills it into the message box | Up to 4 |
| Model | Choose a model connection; the demo model only follows a fixed flow | — |

### Capabilities

- **Added**: click **Add capabilities** and tick skills, tools, MCP servers and integrations. Ticked items are added right away and take effect once saved. Up to 30 skills, 30 tools, 10 MCP servers, 10 integrations. When an integration is marked "Not connected" or "Needs reauthorization", the agent fails or asks you to connect first when it uses it.
- **Ontologies**: which ontologies it answers with, up to 5, published ones only; binding a scenario brings along the shared ontology types it references. **Actions it can run**: actions in the bound ontologies, up to 30. None are selected by default, so the agent only queries data and calculates metrics; each selected one needs confirmation before every run.
- **Built-in skills**: come with the agent's switches and don't count toward the skill limit.
- **Built-in capabilities**: **Interactive cards** (shows data and options as cards and asks you questions with forms), **Save to Library**, **Memory** (remembers team memories and this agent's own; turning it off doesn't delete existing memories).
- **This agent's memory**: only this agent uses these. Team memory is in "Workspace settings → Kumi assistant".
- **Sub-agents**: hands specialized tasks to another agent, up to 5.

### Advanced (usually no need to change)

**Permissions**:

| Switch | When on | Default |
|---|---|---|
| Auto-run | Doesn't stop to ask you; every tool call (including writes to external systems) runs directly, with each step recorded in the audit log. Applies to everyone using this agent. Asks you to confirm once more before turning it on. Operations that always require confirmation (platform writes such as pausing and adjusting budgets, creating or changing automated rules and automations, publishing the ontology, changing the interface, changing team memory, a skill script getting environment variables for the first time, importing files with personal information, and so on) still show a card every time | Off |
| Save memories | Writes things you explicitly ask it to remember into its own memory | Off |
| Code execution | Can run commands and read and write files, in an isolated environment | Off |
| Require approval for code execution | Asks for your confirmation before every command, file write or edit | Off |
| Skill builder / App builder / Integration builder / Ontology builder | Lets it create skills, build apps, connect platforms and build ontologies; always asks you before saving or publishing (App builder also turns on code execution) | Off |
| Read workspace assets | Finds and reads the pages, files, tables, apps and conversations you can view, based on what you ask, with no @ needed | On |
| Write to tables | When a table is @-mentioned in a conversation, it can add and change rows, asking you every time | Off |
| Actions that run automatically | Appear here after "run automatically" is ticked on a confirmation card, and apply to everyone using this agent; here they can only be removed (**Ask again**) | Empty |

**Model and run**:

| Setting | Meaning | Range |
|---|---|---|
| Model name | Usually left empty, to use the model set in the model connection | — |
| Max turns | The most rounds of calls in one run | 1–200, default 200 |
| Max output tokens | The length limit for each reply | Empty uses the default |
| Run timeout (minutes) | The longest one run can take | 15 seconds – 6 hours, default 6 hours |
| Confirmation timeout (minutes) | How long a confirmation card waits before being denied automatically | 30 seconds – 1 hour |
| Thinking level | How deeply it thinks before answering; higher is more thorough, slower and more expensive | — |
| Temperature | How varied the answers are | 0–2 |

**Prompt templates**: up to 20. Type **/** in a conversation to pick a template; in the body, `$1` and `$2` are replaced with arguments and `$ARGUMENTS` with all arguments, and a form pops up when there are arguments.

### Quality

See [Quality and evaluation](/en/agents/quality/).

<!-- shot: agent-editor | The "Advanced" tab of the agent edit page: permission switches and model and run settings, with the try-it panel on the right -->

## Versions, sharing and status

- **Version history**: every save (including rollbacks and ticking "run automatically") keeps a version, up to 20. Each version shows its field differences from the current one, and you can **Roll back to this version** (the current configuration is saved as a new version first), or **Load into editor** to check before saving. Versions that reference deleted skills or connections can't be rolled back directly, only loaded.
- **Share**: Editors and above can edit agents; Members can only view and use them. Adjust the scope under **Share** in the header.
- **Change to draft**: **⋯ → Change to draft…**. The confirmation dialog says "As a draft, only people who can edit it can start new conversations with it, and it disappears from Home for members who can only view it. Existing conversations aren't affected." Delegation to it as a sub-agent isn't affected either.
- **Copy**, **Delete…**: in **⋯** in the list or the header.

## What you'll see when it's done

- Its status in the agent list is **Published**.
- You can pick it by typing **@** in the message box, and choose it on Home to start a conversation.
- When saving, the header says "Last saved <time>"; after the configuration changes, the try-it panel says "Configuration updated; applies from the next message".

## Common situations and limits

- **Two people editing at once**: when saving, if some fields were changed elsewhere, you're asked "Overwrite changes made elsewhere?"; the other fields have already been merged with the latest values.
- **A bound ontology isn't published yet**: you'll see "Not published yet. The agent can use it once it's published."
- **Auto-run and automated rules**: for runs started by automations and automated rules, write operations always wait for a person to confirm first; the agent's "Auto-run" doesn't let them through.
- **The confirmation mode limit**: the limit the owner sets in "Kumi assistant → Permissions & execution" also applies to @-mentioned agents.
- **Kumi isn't in the list**: Kumi's settings are in "Workspace settings → Kumi assistant". See ["Kumi assistant" settings](/en/team/kumi-settings/).

## If something goes wrong

- Can't publish, can't @ it: make sure it's published and you can see it; drafts can only be used by people who can edit them. For permission issues, see [Can't see or can't edit](/en/troubleshoot/access/).

## Related articles

- [Dedicated agents: when you need one, and @-mentioning it in a conversation](/en/agents/what-are-agents/)
- [Quality and evaluation: eval sets, automatic evaluation, pass rate](/en/agents/quality/)
- ["Kumi assistant" settings](/en/team/kumi-settings/)

## Related ideas

- [You say it, Kumi builds it](/en/philosophy/say-it/)
- [One Kumi, acting with your permissions](/en/philosophy/your-permissions/)
