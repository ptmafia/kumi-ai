---
title: "\"Kumi assistant\" settings"
description: In "Workspace settings → Kumi assistant", write team instructions, manage team memory, choose the default model and time zone, decide which connections and skills Kumi can use, and set the confirmation mode, delegation, run limits and parallel subtasks.
type: how-to
audience: human
assets: [memory, model, skill, connection, agent]
capabilities: [A05, T04]
philosophy: [assets-as-context, one-gate, your-permissions]
roles: [owner]
verified: 2026-10-25@fff2ba85
---

"Kumi assistant" is the one place in the workspace where Kumi is configured: team instructions, team memory, default model, time zone, the connections and skills Kumi can use, and permissions and execution are all on this page. For example, you write in the team instructions "We're a DTC running-shoe brand, and our featured product is Silver-Gray Runner. ROAS means the platform-reported definition by default; amounts in US dollars, rounded to whole numbers; conclusion first, then data." From then on, whenever anyone on the team asks "How was ROAS last week?", Kumi reads this passage before answering. Set the confirmation mode to "Always ask", and in anyone's conversation, pausing ads or changing budgets stops first and waits for someone to click **Allow**.

Why configure it all in one place? Team instructions and team memory are team context Kumi uses every time. They're shared assets: write them once and everyone benefits (see [Assets are context](/en/philosophy/assets-as-context/)). The confirmation mode and automatic execution govern "which gate things with consequences go through", which the owner must oversee for everyone, rather than each person setting up their own (see [Everything with consequences goes through the same gate](/en/philosophy/one-gate/)). Once saved, the settings apply to the whole workspace from the next conversation.

:::note[Before you start]
- **Who can do this**: only the owner can make changes. Editors can open this section, but the whole page is read-only, with "Only the owner can make changes." at the top. Members and Viewers don't have this section, but they can see the team instructions by clicking **Kumi · View team instructions** in the conversation header.
- **Where**: account menu → **Workspace settings** → **Kumi assistant**. The page has two tabs: **Settings** and **Quality** (for quality evaluation, see [Quality and evaluation](/en/agents/quality/)).
- **Plans**: no plan limits. Which model tiers you can choose depends on your plan; see [Model connections](/en/team/model-connections/).
:::

## The fastest way

The settings on this page can only be saved on the settings page; Kumi won't change them for you. Team memory, though, can be recorded by Kumi directly in a conversation, and every change to team memory shows a confirmation card:

> Remember: when our team says ROAS, we mean the platform-reported definition by default, with amounts in US dollars rounded to whole numbers. This is a team agreement.

> Change the team memory "Our featured product is the black model" to "November's featured product is Silver-Gray Runner".

> What do our team instructions say right now? Make them clearer and I'll paste them into settings.

The confirmation card Kumi shows states that this is "team memory" and what will be recorded or changed; once you click **Allow**, it takes effect immediately. Confirmations for team memory can't be set to "run automatically".

## What Kumi does and what you do

| Kumi does | You (the owner) do |
|---|---|
| Reads the team instructions and team memory before every answer | Write the team instructions and maintain team memory |
| Answers with the default model you chose; when none is chosen, follows the workspace default model | Choose the default model |
| Calculates times for automations and automated rules, and report date boundaries, in the time zone | Check the time zone is right |
| Only uses connections, skills, tools and MCP servers you haven't turned off; each person can still only reach what they have permission for | Turn off what you don't want Kumi to use |
| Decides which operations ask a person first according to the confirmation mode; hands tasks to dedicated agents according to the delegation setting | Set the confirmation mode, whether members can set actions to run automatically, the delegation scope and run limits |

## Set it up step by step

1. Go to **Workspace settings → Kumi assistant** and stay on the **Settings** tab.
2. In **Team instructions**, write who the team is, common definitions and answering habits. A character count shows in the bottom-right; the limit is 4,000 characters.
3. In **Team memory**, view, add, change or delete the team agreements Kumi has recorded. Changes here take effect immediately, without clicking save.
4. In **Default model**, choose which model Kumi uses by default.
5. In **Time zone**, choose the workspace time zone. It's saved as soon as you choose, and the message has **Undo**.
6. In **Available connections and skills**, turn off integrations, skills, built-in tools or MCP servers you don't want Kumi to use. For skills and built-in tools, click **Customize** to expand them.
7. In **Permissions & execution**, set the confirmation mode, execution capabilities, delegation and run limits (see the table below for what each means).
8. Click **Save** at the bottom of the page. When you see "Saved. Takes effect from the next message.", you're done. With unsaved changes, the bottom says "Unsaved changes", and you can click **Discard changes**; you're also asked before leaving the page.

<!-- shot: kumi-settings-permissions | "Kumi assistant → Permissions & execution": the confirmation mode dropdown, the Allow members to set actions to run automatically switch, execution capabilities, delegation, run limits -->

## What each option means

**Team instructions and model**

| Setting | Meaning | Default | What changes if you change it |
|---|---|---|---|
| **Team instructions** | Kumi reads this passage before every answer: who the team is, common definitions, answering habits, like custom instructions for the team | Empty | Takes effect from the next conversation after saving; over 4,000 characters can't be saved |
| **Team memory** | Team agreements Kumi records in conversations, plus brand background and definitions you add; used in every conversation | Empty | Takes effect immediately |
| **Default model** | Kumi answers with it by default. Choosing "Workspace default" follows the default model in "Workspace settings → Model connections" | New workspaces: the Kumi model marked **Recommended** (currently Claude Sonnet 5.5) when your plan includes the premium tier; otherwise the workspace default | Answer quality and credit usage change with the model; Kumi models show their tier and "about X credits per analysis", the recommended one starts with "Recommended", and tiers your plan doesn't include can't be chosen |
| **Time zone** | Times for automations and automated rules, and report date boundaries, follow this time zone | The creator's browser time zone | "Every Monday 10:00" is calculated in the new time zone; only owners can change it |

**Why this one is recommended**: changing a definition, analyzing an uploaded spreadsheet, and questions that span several levels of relationships (for example "store sales by region last week") are the multi-step jobs that depend most on the model. When we ran real models from scratch for four kinds of teams, the recommended model got about 88% right and a weaker model about 46%, and almost all of the gap was in these jobs. When Kumi's model is below the recommended level, the conversation shows one line under the answer at these moments, for example "Analyzing a spreadsheet takes a stronger model. "GPT-5.6 Luna" may miss part of it. We recommend switching to Claude Sonnet 5.5." Owners click **Switch model** to open this page at **Default model**; whether to switch, and to what, is your call. Others see "Ask the workspace owner to switch it in Kumi settings." Each kind of moment is mentioned once per conversation.

**Available connections and skills**: all on by default. When turned off, Kumi no longer uses it; dedicated agents aren't affected. Tools that come with a skill are switched together with the skill. Turning something off isn't deleting it; you can turn it back on at any time.

**Permissions & execution**

| Setting | Meaning | Default | What changes if you change it |
|---|---|---|---|
| **Confirmation mode · Always ask** | Asks before every action that needs approval, including code execution | Selected | The safest |
| **Confirmation mode · Ask for important actions** | Runs code and edits files in the isolated execution environment without asking; still asks before writing to external systems or sending anything out | — | Fewer interruptions; things with consequences still ask first |
| **Confirmation mode · Auto-run** | Doesn't stop to ask you; every operation runs directly (including writes to external systems), with every step recorded | — | Choosing it first brings up a confirmation dialog: once saved, conversations for everyone and Kumi (unless switched individually) no longer wait for a person to confirm, and every step is recorded in the audit log |
| **Allow members to set actions to run automatically** | Everyone can tick "run automatically" on a confirmation card, so the same kind of action they start no longer asks; operations such as changing team memory still confirm every time | On | When off, everyone's (including yours) are paused; the list is kept and restored when turned back on |
| **Run code** | A Kumi built-in capability; whether it asks before running follows the confirmation mode | On (when the execution service is enabled) | No separate switch |
| **Write to tables** | When a table is @-mentioned in a conversation, it can add and change rows, asking you every time | Off | Tables can only be written to when it's on |
| **Save to Library** | Saves finished reports and dashboards to the Library | On | When off, Kumi no longer saves output |
| **Interactive cards** | Shows data and options as cards and asks you questions with forms | On | When off, text only |
| **Read workspace assets** | Finds and reads the pages, files, tables, apps and conversations you can view, based on what you ask, with no @ needed | On | When off, it can only read what you @ |
| **Save memories** | Writes things you explicitly ask it to remember into memory, which you can view and delete at any time | On | When off, Kumi no longer writes memories |
| **Delegation** | Which agents Kumi hands suitable tasks to: **All published agents** / **Specific agent** / **Don't delegate**. Each person can only delegate to agents they can see | All published agents | With "Specific agent", turn them on one by one |
| **Max turns** | The most rounds one run can take | 200 (the limit) | 1–200 |
| **Run timeout (minutes)** | The longest one run can work; time waiting for your confirmation or answer doesn't count | 360 minutes (the limit) | At the limit, it wraps up first and gives a summary |
| **Confirmation timeout (minutes)** | The longest a confirmation card waits; once expired, it doesn't run | 30 minutes | 0.5–60 minutes |
| **Thinking level** | With "Auto", Kumi decides by question: things that need more thought, such as comparisons, diagnosis and planning, get thought through before answering, and simple ones are answered directly; choosing a specific level uses it every time | Auto | Higher levels are more thorough, but slower and use more credits |
| **Parallel subtasks** | When a request splits into independent parts (for example, analyzing several platforms separately), how many Kumi works on at once; choose "Don't parallelize" to do them one by one | Up to 4 at once | From 1 (no parallelism) to 8 |

The confirmation mode here is both the default for Kumi's conversations and the loosest level a conversation can switch to: in a conversation's message box you can tighten it (for example from "Ask for important actions" to "Always ask"), but never loosen it beyond this.

## What you'll see when it's done

- After saving: "Saved. Takes effect from the next message." A turn already running finishes with the old settings.
- When members click **Kumi · View team instructions** in the conversation header, they see the team instructions you wrote, with the line "Kumi reads this before every answer. Maintained by the owner." below.
- Everyone sees the actions they've ticked under "Actions that run automatically" in **Workspace settings → Personalization**; once you turn off "Allow members to set actions to run automatically", it notes there that they're paused for now.
- The audit log records "Changed Kumi assistant settings".

## Common situations and limits

- **Editors see it read-only**: the controls are visible but can't be clicked. Ask the owner to change settings.
- **Auto-run doesn't let everything through**: the following always need a person to confirm, regardless of the confirmation mode and whether "run automatically" was ticked: changing team memory; changing ad platform settings through integrations (pause, resume, adjust budget) and ontology actions with confirmation conditions; publishing the ontology; importing spreadsheets with personal information; creating or changing automations and automated rules; changing layout configuration; setting up external signal collection; a skill script getting environment variables for the first time; system-level install commands in the execution service.
- **Conversations started by automations and external AI clients are fixed to "Always ask"**: neither Auto-run nor "run automatically" lets them through.
- **Turning off a connection or skill only affects Kumi**: dedicated agents bind their own on their edit pages and aren't affected.
- **When the execution service isn't enabled**: the "Run code" row is replaced with a note; code execution and app building are unavailable for now, so contact the platform administrator. See "Execution service" in [Audit log, data and storage, deleting a workspace](/en/team/audit-data/).
- **Set the wrong time zone**: click **Undo** in the save message to restore it.

## If something goes wrong

For expired confirmation cards and stalled runs, see [Expired confirmation cards, stalled runs, unknown results, queues](/en/troubleshoot/confirm-runs/); if a tier can't be chosen for the default model, see [Out of credits, hit a plan limit, not enough seats](/en/troubleshoot/plans-limits/).

## Related articles

- [Memory and team instructions](/en/memory/memory/)
- [Confirmation cards](/en/ask/confirm-cards/)
- [Model connections: Kumi models and bringing your own key](/en/team/model-connections/)
- [What dedicated agents are](/en/agents/what-are-agents/)
- Related ideas: [Assets are context](/en/philosophy/assets-as-context/), [Everything with consequences goes through the same gate](/en/philosophy/one-gate/)
