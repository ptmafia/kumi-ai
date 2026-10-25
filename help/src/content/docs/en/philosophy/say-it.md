---
title: Say it, and Kumi makes it
description: "Everything can start with one sentence. Building an ontology, bringing in data, making an app, creating a rule: Kumi does it in the conversation, and you only confirm the few steps that have consequences."
type: philosophy
audience: both
assets: [conversation, ontology, app]
capabilities: [C08, O05, P02]
philosophy: [everything-is-an-asset, you-decide]
roles: [owner, editor, member]
verified: 2026-10-25@fff2ba85
---

In Kumi, everything can start with one sentence. You don't have to learn what an "ontology" is, find the right menu or fill in a form first. To see a number, ask "How much did we spend on Meta last week?" To have Kumi keep watch, say "Alert me when ROAS stays below 1.5 for 3 days in a row." To get a team dashboard, say "Make a dashboard of my campaigns' weekly ROAS with a pause button next to each." Kumi understands what you want made and makes it in the same conversation: an answer, a rule, an app, a set of definitions. What it makes is an [asset](/en/philosophy/everything-is-an-asset/) you can keep.

Why design it this way? Marketers' time should go into judgment, not into learning tools. Settings pages and forms require you to understand the system's structure first: what the fields are called, which switch controls what, what to create before what. A sentence only requires you to know what you want. More importantly, the loop of "build → combine → become context → build better" only turns if assets can be built **cheaply**. If every new thing takes half a day, the team won't build it, and Kumi stays stuck at one-off Q&A. So this principle is where the loop starts: **build assets with one sentence**.

## What it looks like in Kumi

### The input box on Home is the way in

Open Kumi and the input box sits in the middle of Home, with Home "Today" below it. Everything starts with a sentence here. The **+** on the left of the input box holds things you might need:

- **Upload attachments**: drag in a spend sheet or a creator list, and Kumi answers from the sheet.
- **Reference an asset**: bring a review or a data table from the Library into this message (typing `@` works too).
- **Connect data**: tell Kumi which platform you want to connect.
- **Use a skill**: use a method the team has saved (typing `/` works too).
- **Ask another agent**: have a dedicated agent answer this message.
- **Create ›**: the "Have Kumi build" group underneath holds **New ontology**, **New app**, **New skill**, **New agent** and **Connect MCP**. Only the items you have permission for are listed.

### No need to choose: say what you want and the build starts

You don't have to choose from "+" first. Just say "Build me an ontology for ad analysis," and Kumi starts the matching build based on what you meant. A progress label appears in the header, for example "Building ontology · Step 2 of 5," with a small **Finish building** button on the right. The 5 steps of an ontology build are: set the scope, see where the data lives, settle objects and relationships, settle metric definitions, then check and publish. Kumi asks you step by step, using multiple-choice questions built from your own data. You answer and confirm; Kumi writes the definitions and asks you to publish.

### Every "New" button on a page leads back to the conversation

**New ontology** and **New scenario ontology** on the Ontology page, **New app** on the All apps page, **Connect data**, **Connect MCP**, **New skill** and **Ask Kumi to create** (agents) on the Connections page, and **Ask Kumi to refine** when you change something that exists: each of them takes you back to Home with the matching build preselected in the input box and a sentence prefilled, for example "Help me connect data:", with the hint "Tell Kumi which platform you want to connect — it will walk you through it." There's no "add manually" form for integrations. Pages are where you see results and manage things; the conversation is the only path for getting things done.

### One sentence + one confirmation card

Rules, automations, layouts and agents are all built with "one sentence + one confirmation card":

- "Alert the owner when a campaign's ROAS stays below 1.5 for 3 days in a row, and look into why" → an automated rule's confirmation card, with a trial run over the past 30 days.
- "Every Monday at 10:00, send me last week's ad review" → an automation's confirmation card, spelling out the next run time, what each run does and who it goes to.
- "I check automations every day, put it back in the sidebar" → a before/after card for your layout; click **Apply** and it takes effect immediately.
- "Build me an agent that specializes in big-sale reviews" → Kumi drafts the name, instructions, capabilities and approval mode, and you click **Save and publish** on the confirmation card.

![Create an automated rule with one sentence: the confirmation card spells out the check time, condition, response and trial-run result](/screenshots/en/rule-confirm.webp)

## Six sentences you can say right now

Each one leaves an asset behind:

| You say | What Kumi makes | Asset type |
|---|---|---|
| "Which campaign had the lowest ROAS last week?" | A sourced table card you can save to the Library | Static: answers and cards |
| "Build me an ontology for big-sale reviews" | A scenario ontology: objects, metric definitions, benchmark questions | Dynamic: ontology |
| "This month's featured product is the silver-gray running shoe" | A piece of background info, used when you ask about ROAS or pause campaigns | Dynamic: background info |
| "Alert me when ROAS stays below 1.5 for 3 days in a row" | An automated rule | Dynamic: automated rule |
| "Make a dashboard of my campaigns' weekly ROAS with a pause button next to each" | An app | App |
| "Save this way of writing the weekly report as a skill" | A skill | Capability: skill |

You don't need standard wording. "Keep an eye on ROAS and ping me if it gets too low" works just like the sentence above, and "Send me last week's numbers every Monday morning" also creates an automation. Kumi turns it into a specific time and content, and writes them on the confirmation card for you to check.

## Where people come in

One sentence can start things, but a few steps are still yours alone:

- **Enter credentials or authorize access**: when you connect Meta, the access token is entered only on the integration page, and Kumi can't see it. For platforms that need authorization, such as Ptengine, you click through the authorization page yourself.
- **Choose an account**: if you have several ad accounts, Kumi asks you to choose only once.
- **Set definitions**: Kumi asks multiple-choice questions from your data, such as "Does a week start on Monday or Sunday?" or "There are two ad accounts. Which one should be used?" You choose.
- **Confirm**: before creating a rule or automation, publishing the ontology or changing ads, you click Allow on the confirmation card, change one thing and then run it, or deny.

Building also needs the right role: creating ontologies, apps, skills and agents and connecting data need Editor or above; connecting MCP is Owner-only; and making apps also requires the workspace to have the execution service and app publishing turned on. People without permission don't see these entry points at all, rather than seeing a button they can't click. See [Roles and permissions](/en/team/roles/).

## How this differs from what you're used to

- **Pick a bot or a template before you start**: many tools make you choose a "data analysis assistant" or "report assistant" before you can ask anything. Kumi has a single main assistant: you just say it, and it starts the matching build based on what you mean. See [One Kumi, acting with your permissions](/en/philosophy/your-permissions/).
- **Two parallel flows, forms and chat**: there's an "add manually" form on one side and chat on the other, so the same job has two paths, and neither produces a complete result. In Kumi, every "New" button on a page leads back to the conversation. There's only one path.
- **Empty states that open with a concept lecture**: you open an empty page and first read a long paragraph like "An ontology is similar to a semantic layer…". Kumi's empty states say what you can say; concepts show up when you need them.

## Where it sits in the loop

This principle is the loop's first step, "build assets with Kumi." One sentence makes building cheap enough to do every day: asking for a number, creating a rule or making a dashboard each takes a minute or two, so assets pile up. The more assets there are, the more [scenarios](/en/scenarios/overview/) you can combine and the more [context](/en/philosophy/assets-as-context/) Kumi can use. The more context there is, the better the next sentence is understood.

## Common questions

<details><summary>If I don't say it precisely, will Kumi get it wrong?</summary>

For anything with consequences, Kumi first writes its understanding on a confirmation card: which day and time, what condition, which objects, who it goes to. Check it once; if something's off, click "Edit and run" and change it, or deny and say it a different way. For things without consequences (asking for numbers, showing cards), being vague is fine: Kumi writes how it understood you under "Choices I made for you."
</details>

<details><summary>What if I want to stop halfway through a build?</summary>

Click "Finish building" on the right of the header and Kumi goes back to everyday Q&A. If you don't click anything, it also exits automatically after 24 hours of inactivity. A half-finished build stays in your conversation list with a small tag such as "Paused"; go back to that conversation next time and carry on.
</details>

<details><summary>I'm a Member. Why is there no "Create" in "+"?</summary>

Creating ontologies, apps, skills and agents needs Editor or above, and connecting MCP is Owner-only. People without permission don't see these entry points. You can still ask for numbers, use skills and ask other agents as usual; when something needs creating, ask a colleague who has permission.
</details>

## Further reading

- [The input box: "+", @, /, thinking level and approval mode](/en/ask/composer/)
- [Build an ontology in conversation](/en/ontology/build-in-conversation/)
- [Connect in conversation: connect what's missing](/en/data/connect-in-conversation/)
- [Make an app with one sentence](/en/apps/create-app/)
- [Create an automated rule with one sentence](/en/today/rules/)
- [Your layout is an asset too: adjust the sidebar and "Today"](/en/ui/ui-config/)
