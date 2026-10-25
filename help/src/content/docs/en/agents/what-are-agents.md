---
title: "Dedicated agents: when you need one, and @-mentioning it in a conversation"
description: Each workspace has one main assistant, Kumi, which uses every capability you have permission for. A dedicated agent is an assistant with a fixed scope, permissions and instructions, used by automated rules, apps and team workflows, and you can also @ it in a conversation to answer one message.
type: concept
audience: both
assets: [ontology, agent]
capabilities: [O22, A01, A02]
philosophy: [your-permissions, assets-as-context, say-it]
roles: [owner, editor, member, viewer]
plans: [free, starter, pro, enterprise]
verified: 2026-10-25@fff2ba85
---

A dedicated agent is an assistant with a fixed scope, permissions and instructions: it only looks at the ontologies it's given, only uses the skills and connections it's given, and works by a fixed set of instructions. For example, you create a "Creative reviewer": bound only to the "New product launch" scenario ontology and the "Creative review" skill, with instructions that say "First check character counts and sizes, then check for absolute claims, finally give three suggestions for improvement". From then on, type **@Creative reviewer** in a conversation and that message is answered by it, following these rules. When an automated rule matches "new creative went live", it can also be asked to analyze.

Why not have everyone just use Kumi? Most of the time you should use Kumi directly: it's the workspace's only main assistant, using every ontology, asset, connection and skill you have permission for, with no need to pick a bot or configure capabilities first (see [One Kumi, acting with your permissions](/en/philosophy/your-permissions/)). Dedicated agents solve a different kind of problem: **the scope needs narrowing, the method needs fixing, and a workflow calls it again and again**. When an automated rule asks it to analyze every day, you want it to look at the same definitions and write in the same format each time; when an app embeds a Q&A assistant, you want it to answer only about that one scenario. A dedicated agent is itself an asset, with versions and sharing, and its instructions, bound skills and ontologies are its context (see [Assets are context](/en/philosophy/assets-as-context/)).

## What it's made of

| Part | Where on the edit page | Example |
|---|---|---|
| Name, one-line description, avatar | Basics | Creative reviewer · "Reviews Meta ad creatives against the team's standards" |
| Instructions | Basics | What it's responsible for, what to clarify first, which steps to follow, what the result must include, what it must not do |
| Conversation starters | Basics | Up to 4, shown below the message box on Home |
| Model | Basics | Choose a model connection |
| Ontologies and actions it can run | Capabilities | Bind up to 5 ontologies; actions are unselected by default, and each selected one needs confirmation before every run |
| Skills, tools, MCP servers, integrations | Capabilities | Up to 30 skills, 10 MCP servers, 10 integrations |
| Built-in capabilities and memory | Capabilities | Interactive cards, Save to Library, Memory, this agent's own memory |
| Sub-agents | Capabilities | Hands specialized tasks to another agent, up to 5 |
| Permissions, model and run, prompt templates | Advanced | Auto-run, code execution, max turns, run timeout, thinking level |
| Quality | Quality | Automatic evaluation, pass rate, eval sets |

## How it differs from Kumi

| | Kumi | Dedicated agent |
|---|---|---|
| How many | One per workspace | As many as needed |
| What it can use | Every ontology, asset, connection and skill you have permission for (the owner can turn some off in settings) | Only what's bound to it |
| Instructions | Built into the product + team instructions | Instructions you write |
| Where it's used | Talk to it directly on Home or in a new conversation | @ it to answer one message, automated rules, apps, API, as a sub-agent |
| Can it be @-mentioned or used as a sub-agent | No | Yes |
| Can it be deleted or reconfigured | No; it can only be adjusted in the "Kumi assistant" settings | Yes |

Both **run with the permissions of whoever started them**: data you can't see, a dedicated agent you @ can't see either.

## What Kumi does for you / what you do

| Kumi does | You do |
|---|---|
| Listens to your description of its purpose and drafts the name, instructions, and the ontologies and skills to bind | Explain clearly "what this agent does and who it's for" |
| Shows a confirmation card "Create agent "…"", stating the instructions and the capabilities to bind | Click **Allow** |
| Saves and publishes, and shows a card "Agent created: …" | @ it once in a conversation to try it, or fine-tune it on the edit page |

## How to build one with one sentence

> Create an agent that reviews Meta ad creatives: it only looks at the new product launch scenario, uses the creative review skill's standards, and gives three suggestions for improvement.

> Save the method from this conversation as an agent called "Weekly report assistant", and ask it to write the analysis when an automated rule fires.

> Create an agent that only answers stock questions, bound only to products and inventory in the shared ontology, and not able to run any actions.

Kumi enters "New agent" mode, and the page header shows **Creating agent**. You can also click **Ask Kumi to create** under **Workspace → Connections → Agent**, which prefills the message box with "Help me create an agent to ". For full steps, see [Have Kumi create an agent, and edit its scope, capabilities and run settings](/en/agents/create-agent/).

## @ it in a conversation

1. Type **@** in the message box. The top group is agents (ones you can name, ones you @-mentioned recently, the team's common ones), with assets below. You can also click **+ → Ask another agent**.
2. Choose "Creative reviewer". The message box shows "This message goes to Creative reviewer".
3. Send. This message is answered by it: it can read the whole conversation, its answer goes straight into the conversation, and it's signed with its name.
4. When the next message doesn't @ anyone, Kumi answers again.

An example:

> **You**: @Creative reviewer Take a look at these three versions of the Silver-Gray Runner copy. Which one can run?
>
> **Creative reviewer**: Version 2 can run. Version 1's headline is 42 characters, longer than Meta's recommended length; version 3 uses "most comfortable", which is an absolute claim. Suggestions…
>
> **You**: OK, write two more in the tone of version 2. (This one is answered by Kumi.)

When you @ an agent, it uses **your** identity and permissions. For the confirmation mode, it uses the conversation's if one is set, otherwise the agent's, but never anything looser than the limit the owner set in "Kumi assistant".

## How it fits into your scenarios

- **Automated rules**: "When ROAS stays below 1.5 for 3 days in a row, ask "Ad analyst" to analyze the cause". When it fires, the agent writes the analysis by its fixed instructions. See [After a rule fires](/en/today/rule-responses/).
- **Apps**: an app can ask an agent to answer ("Choose agents for the app" on the authorization page), for example a knowledge Q&A app bound to an agent that only reads specific material.
- **Sub-agents**: "Weekly report assistant" hands creative questions to "Creative reviewer".
- **API**: call a particular agent with an API key. See [Call Kumi with an API key](/en/dev/api-guide/).

For an overview of scenarios, see [Scenarios are combinations of assets](/en/scenarios/overview/).

## How it helps Kumi understand you better next time

- **A fixed method**: instructions, skills and conversation starters are methods the team has built up, and they work the same whoever uses them.
- **Its own memory**: with "Memory" on, the agent remembers team memories and its own; with "Save memories" on, things you explicitly ask it to remember are written to its own memory.
- **Visible quality**: turn on automatic evaluation on the "Quality" tab to score real runs by sampling, add low-scoring records to an eval set, and after changing the agent, run it again to confirm it improved. See [Quality and evaluation](/en/agents/quality/).

## Easily confused

- **A dedicated agent isn't another name for Kumi.** Kumi doesn't appear in the agent list, can't be @-mentioned, and can't be a sub-agent.
- **@-mentioning an agent isn't @-mentioning an asset.** @-mentioning an asset brings that material into this message; @-mentioning an agent has it answer this message.
- **A dedicated agent isn't a skill.** A skill is a method that Kumi and any agent can use; an agent is a "person" with a scope, permissions and instructions. If you only want to fix one way of writing, saving it as a skill is enough.
- Counterexample: building a "ROAS assistant" just to "ask about ROAS". Not needed; just ask Kumi, and it answers with the ontology's definitions.

## Where you'll see it

- **Workspace → Connections → Agent**: the list, with the status **Draft** or **Published**, the source (from an automation rule, from an app, saved from a conversation…) and the scope (for example "Only uses ontology New product launch").
- **@ and "+ → Ask another agent" in the message box.**
- **Home**: published agents can be chosen to start a conversation.
- **Ontology overview**: the "Agents scoped to it" section lists agents that only answer with this ontology (change this in the agent's settings).

<!-- shot: agent-editor | The agent edit page: header (Start a conversation, Version history, Share, Save, Publish), Basics / Capabilities / Advanced / Quality tabs, with a try-it panel on the right -->

## Permissions and plans

- **Creating, editing, copying, deleting**: Owners and Editors. Members can @ published agents in conversations and view their configuration; Viewers can only view the configuration.
- **Drafts**: only people who can edit it can start a conversation with it; once published, every member who can see it can use it.
- **Costs**: an agent uses its own model, and running it uses credits. When you @ an agent, it reads the whole conversation, so costs are higher in long conversations.
- Dedicated agents aren't limited in number by plan; "ask an agent to analyze" in automated rules requires Starter or above.

## Next steps

- [Have Kumi create an agent, and edit its scope, capabilities and run settings](/en/agents/create-agent/)
- [Quality and evaluation: eval sets, automatic evaluation, pass rate](/en/agents/quality/)
- [After a rule fires: ask an agent to analyze](/en/today/rule-responses/)

## Related ideas

- [One Kumi, acting with your permissions](/en/philosophy/your-permissions/)
- [Assets are context: the more you use it, the better it knows you](/en/philosophy/assets-as-context/)
