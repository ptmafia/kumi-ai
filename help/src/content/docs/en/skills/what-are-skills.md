---
title: "Skills: save your methods"
description: A skill writes down one of your team's methods (a review format, the standard for checking creatives, a script that calls a third-party service) and hands it to Kumi, which follows it automatically on related tasks.
type: concept
audience: both
assets: [skill]
capabilities: [S01, S02, S03, S04, S05, S06, X10]
philosophy: [assets-as-context, everything-is-an-asset, one-gate]
roles: [owner, editor, member, viewer]
plans: [free, starter, pro, enterprise]
verified: 2026-10-25@fff2ba85
---

A skill is a "how-to" written for Kumi, optionally with scripts and reference material: how your team writes its weekly review, the standard for checking ad creatives, what to check before a new product launches, which service to get exchange rates from. For example, your weekly review always follows "three-sentence conclusion → spend and ROAS by channel → how to adjust next week's budget". After a review you're happy with, say "Save this review method as a skill", and from then on, whenever any colleague says "Put together last week's review", Kumi follows this format.

Why save methods? Because explaining the format and standards again every time wastes people's time, and different people explain it differently, so the results differ too. A skill turns "how to do it" into an asset the team shares and can read and change (see [Everything is an asset](/en/philosophy/everything-is-an-asset/)). It's also context for Kumi: the ontology tells Kumi how numbers are calculated, memory tells it what you prefer, and skills tell it how a task should be done. The more assets you have, the more Kumi works like someone on your team (see [Assets are context: the more you use it, the better it knows you](/en/philosophy/assets-as-context/)).

## What a skill is made of

| Part | What it is | Example |
|---|---|---|
| Instructions (SKILL.md) | The name, when to use it (Kumi decides whether to use the skill from this one sentence alone), and exactly how to do it | "Weekly review: use when the user asks for a weekly report, a review, or last week's performance. Start with a three-sentence conclusion…" |
| Scripts (scripts/) | The same code that has to run every time, executed in an isolated environment | `scripts/fx.py`: fetch the day's exchange rate and convert to yen |
| References (references/) | Material read only when needed | Creative size and character limits for each channel |
| Assets (assets/) | Templates and samples used in the output | A Markdown template for the weekly report |
| Environment variables (metadata.env) | The **names** of the keys a script needs; values are entered by a person with "Set value" in the skill details and aren't written into the skill package | `FX_API_KEY` |
| Bundled tools | A skill can come with tools that call APIs | A "Look up exchange rate" tool |

## What Kumi does for you, and what you do

| Kumi does | You do |
|---|---|
| Turns the method you describe, or a result you just finished and were happy with, into a skill package, and validates the format | Say "Save this method as a skill" and click allow on the confirmation card |
| Loads the skill automatically on related tasks based on "when to use it", and follows it | To pick one yourself, type **/** or click **+ → Use a skill** |
| When a script needs to run, runs it in an isolated environment; key values that appear in the script's output are shown as "[hidden]" | Confirm running the script; confirm once more the first time it runs with environment variables |
| Doesn't run when environment variables are missing, and offers **Set value** under the answer | Fill in the value and click **Done, continue** |

## How to build one with one sentence

> Save the review method we just used as a skill. Use it for every weekly report from now on.

> Create a skill: when reviewing Meta ad creatives, first check character counts and sizes, then look for absolute claims like "cheapest" or "number one", and finally give three suggestions for improvement.

> Build a skill that uses a script to get today's yen exchange rate from our FX service and converts dollar spend to yen. I'll fill in the key later.

Kumi enters "New skill" mode, and the page header shows **Creating skill**. Before saving, a confirmation card "New skill "…"" appears, stating how many files there are. When a skill with the same name exists, Kumi updates it and keeps the version history (the card says "Replaces the skill with the same name (version history is kept)"). You can also upload an existing `SKILL.md` or ZIP. See [Use and upload skills, and fill in environment variables](/en/skills/use-skills/).

## How it fits into your scenarios

Skills are the "method layer" of a scenario. In [Get an ad review automatically every Monday](/en/scenarios/weekly-review/), the automation takes care of running every Monday at 10, the ontology makes sure ROAS is calculated with the team's definition, and the skill decides what the review looks like: a three-sentence conclusion, a table by channel, next week's budget suggestions. Whoever creates the automation, the review comes out in the same format. In [Launching a new product](/en/scenarios/launch-with-context/), methods like "channel preview" and "creative review" can likewise be saved as skills.

## How it helps Kumi understand you better next time

- **No need to explain again**: skills live in Kumi's skill directory and are brought in automatically when a question matches.
- **Shared by the team**: skills are stored across the whole workspace, so colleagues using Kumi and dedicated agents can use them too (dedicated agents need them bound on their edit page).
- **Gets more accurate as you refine it**: when something's off, say "Change the review skill: put the conclusion at the end", and Kumi updates the skill and keeps the version.
- **Works with other assets**: when a skill says "Use the platform-reported definition from the ontology for ROAS", Kumi follows it and the number is calculated by the ontology, not by the text in the skill.

## Easily confused

- **A skill is not a permission.** A skill is only instructions and scripts; it can't grant itself tool permissions. Running scripts and writing to external systems still need confirmation (see [Everything with consequences goes through the same gate](/en/philosophy/one-gate/)).
- **A skill is not an integration.** If all you need is to call a platform's HTTP API and read or write data there, an integration is a better fit: the platform handles the credentials. See [Connect data in a conversation](/en/data/connect-in-conversation/). Use a skill's environment variables only when a script needs a key for a particular SDK or command-line tool.
- **A skill is not an app.** Skills have no interface; an interface your team opens every day should be an app. See [Apps](/en/apps/what-are-apps/).
- **A skill is not memory.** "I only look at the Japanese market" is your preference and belongs in memory; "how to write a review" is a method and belongs in a skill.
- Counterexample: writing "This week's featured product is Silver-Gray Runner" into a skill. That's changing business context and should go in the ontology's context information.

## Where you'll see it

- **Sidebar "Workspace" → "Connections" → "Skills" tab**: the team's skill list. Skills with scripts are marked **Contains scripts**, those declaring environment variables are marked **Needs environment variables**, those with bundled tools say "N tools", and Kumi's built-in skills are marked **Built-in** when they appear in the list. Click **View** to open the details, with **Files** and **Info** tabs, plus an **Environment variables** tab when variables are declared.
- **Message box**: **/** lists skills and templates; **+ → Use a skill**.
- **In conversations**: when Kumi uses a skill, it's noted in the steps; when environment variables are missing, a line under the answer says ""Skill" needs the environment variables X" with **Set value**.
- **Workspace settings → Kumi assistant → "Available connections and skills"**: only the owner can stop Kumi from using a particular skill (all on by default; dedicated agents aren't affected). Editors see this page read-only, saying "Only the owner can make changes."

**Built-in skills**: Kumi comes with some skills that are used automatically for the matching tasks. They need no setup, and they can't be deleted or replaced by uploading a skill with the same name: New ontology, Connect data, New app, New skill, New agent, Connect MCP, Interactive cards, Marketing dashboard, Channel preview, Creative review, Campaign brief.

## Permissions and plans

- **Creating, uploading and deleting skills**: Owners and Editors. Members and Viewers can view and download skills.
- **Workspace-shared environment variables**: only the owner can fill them in and delete them. Members and above can fill in values that are **Only me**.
- **Running scripts**: scripts only run when the platform has the execution service enabled. When it isn't, the skill's instructions still work, but scripts don't run.
- Skills aren't limited in number by plan.

## Next steps

- [Use and upload skills, and fill in environment variables](/en/skills/use-skills/)
- [Write a skill with a script in 10 minutes](/en/dev/skill-quickstart/)
- [Skill package format and metadata.env](/en/dev/ref/skill-format/)
- [Skill script errors, missing environment variables](/en/troubleshoot/apps-skills/)

## Related ideas

- [Assets are context: the more you use it, the better it knows you](/en/philosophy/assets-as-context/)
- [Everything with consequences goes through the same gate](/en/philosophy/one-gate/)
