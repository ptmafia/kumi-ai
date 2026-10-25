---
title: "Everything is an asset: the core idea behind Kumi"
description: Everything you make with Kumi (answers, weekly reports, definitions, watch rules, dashboards, ways of working) is an asset. You can keep it, combine it and share it, and it helps Kumi do better next time.
type: philosophy
audience: both
assets: [conversation, file, ontology, automation, connection, app, skill, agent, memory, layout]
capabilities: [A06]
philosophy: [say-it, assets-as-context, you-decide]
roles: [owner, editor, member, viewer]
verified: 2026-10-25@t-trust
---

In Kumi, everything you make with Kumi is an **asset**: a correctly calculated ROAS, a review that arrives automatically every Monday, a set of definitions the whole team agrees on, a rule like "alert me when ROAS stays below 1.5 for 3 days," a dashboard with a pause button next to each ad, a method for writing the weekly report. An asset can be **static** (documents, reports, tables, data), **dynamic** (an ontology and metrics that pull live data, automations that run on their own), an **app**, or a **capability** (connections, skills, agents, layout). All of them can be kept, changed and shared. Combine a few assets and you have a scenario. And every asset in turn becomes context for Kumi's next piece of work.

Why design it this way? In the traditional way of working, analysis falls apart once it's done: the numbers stay in a chat history, the definitions live in someone's spreadsheet, the watch rules live in someone's head, the dashboard is in another system, the next time you start from scratch, and teams don't line up with each other. With Kumi, "making something" becomes cheap. What's scarce is **keeping it and being able to reuse it**. Only when every output becomes an asset does each piece of Kumi's work build on the last instead of being thrown away. This page is the core of all of Kumi's principles; the other ten hang off the loop below.

## One loop: build, combine, context, build better

![The asset loop: ① Build assets with Kumi → ② Combine into scenarios → ③ Assets become context for Kumi → ④ Better next time, back to ①](/diagrams/asset-loop-en.svg)

1. **Build assets with Kumi** (AI native: one sentence gets it started): you say one sentence, Kumi makes it, and you only confirm the few steps that have consequences. See [Say it, and Kumi makes it](/en/philosophy/say-it/).
2. **Combine assets into scenarios**: definitions, data, watch rules, results and tools put together make a scenario such as "daily ad watch" or "weekly review." See [A scenario is a combination of assets](/en/scenarios/overview/).
3. **Assets become context for Kumi**: the ontology supplies definitions, memory supplies preferences, the Library supplies past conclusions, and skills supply methods. See [Assets are context](/en/philosophy/assets-as-context/).
4. **Kumi builds the next asset better**: with this context, the next answer is more accurate and the next rule fits your business better. Then back to step 1.

These four steps aren't a process to memorize. They're what naturally happens as you use Kumi. Below, one complete example walks the loop.

## Follow a paid media lead around the loop

Kobayashi runs paid media for a DTC running-shoe brand. The workspace is called "Kumi Demo," and Kobayashi's manager is the head of marketing, Manager Wang. The brand advertises on Meta and Google Ads, sells through Shopify, and this month's featured product is the "silver-gray running shoe."

**Day one: connect Meta and get a set of default definitions.** Kobayashi opens Kumi for the first time, lands in the "Get started with Kumi" conversation, picks "Paid ads," clicks Meta, clicks "Connect" on the card and pastes a read-only access token. Kumi generates and publishes the shared ontology from the Meta platform package's **default definitions**. This is the first **dynamic asset** Kobayashi owns: it records what campaigns, spend and ROAS are and how they're calculated, and it pulls live data from Meta. Home shows "Meta connected — ask away" and a first number.

**The same day: the first ROAS.** Kobayashi asks:

> Which campaign had the lowest ROAS last week?

Kumi calculates each campaign's ROAS from the ontology and replies with a table card. Its source line reads "ROAS (platform-reported) · Live · Meta only," with the metric name marked "Default definition," a reminder that nobody has confirmed these definitions yet. Kobayashi thinks this conclusion is worth keeping and clicks **Save to Library**. The answer becomes a **static asset** that can be @-referenced later and shared with the manager.

**Day three: hand the watching to a rule.** Kobayashi says:

> Alert me when a campaign's ROAS stays below 1.5 for 3 days in a row, and look into why.

Kumi shows a confirmation card that spells out what time each day the rule checks and what it does when it fires. It also does a trial run over the past 30 days and tells Kobayashi how many alerts there would have been. Kobayashi clicks **Start**, and an **automated rule** starts watching on Kobayashi's behalf.

**End of week one: hand the review to an automation.** Kobayashi says "Every Monday at 10:00, send last week's ad review to me and Manager Wang." The confirmation card shows the next run time, what each run does, who it goes to, whether it's saved to the Library, and "Reports only — no ad changes." From then on, the Monday review arrives on its own.

**Week two: build a team dashboard.** Kobayashi says "Make a dashboard of my campaigns' weekly ROAS with a pause button next to each," and Kumi builds the **app** in the conversation, previews it and publishes it. The dashboard reads the same ontology, so the ROAS on the dashboard and the ROAS in the conversation are the same number, and clicking pause brings up the same confirmation card.

**A month later: ask "why."** Kobayashi asks:

> Why did ROAS drop this week?

This time Kumi has far more to work with than on day one: the team has since set the ROAS definition in the ontology to the version everyone agrees on; the background info records "This month's featured product: silver-gray running shoe," and Shopify shows it's out of stock; the Library holds the conclusions of the last review; and Kobayashi's memory says "conclusion first, then details." The "Used:" line above the answer lists these sources, and you can open each one to see what it is. That's one full turn of the loop: the assets Kobayashi built along the way became the context for Kumi's answer to this question.

## The four shapes of an asset

| Kind | Examples in Kumi | What it does |
|---|---|---|
| Static | Pages, reports, files, data tables, saved answers and cards, conversations, reviews | Records conclusions; can be referenced, shared and looked back on through versions |
| Dynamic | The ontology (object types, metric definitions, background info), automated rules, automations | Pulls live data; runs on its own on a condition or a schedule |
| App | Dashboards, forms, approval flows, weekly report generators | Tools the team opens and uses every day |
| Capability | Integrations, MCP, model connections, skills, agents, memory, layout | Decides what Kumi can do, how it does it, and what you see first each day |

In the Library you can filter by type to find these: pages, files, apps, app templates, eval sets, reviews, messages, data tables, conversations, agents, skills, MCP, integrations, memory, ontologies, automations and layouts. Pages, files, apps, agents, skills and more can be organized into folders. They all share one set of rules:

- **One set of permissions**: every asset has an Owner and can be set to Can view, Can edit or Can manage; assets in a folder follow the folder's permissions. See [Sharing and permissions](/en/assets/share-permissions/).
- **One set of versions and Trash**: deleted pages, files, messages, conversations, folders and ontologies go to Trash and can be restored within 30 days. Not every asset goes to Trash: deleting an automation, for example, removes it for good. See [The Library](/en/assets/library/).
- **One source line**: whichever assets Kumi used for an answer are listed in the "Used:" line above it.

Even the layout is an asset. Tell Kumi "I check automations every day, put it back in the sidebar; show what's waiting for me first on Home," and Kumi shows a before/after confirmation card; click **Apply** and it takes effect immediately. This "your layout" is stored in the Library, where you can compare it, **Go back to this** or **Restore default**. If colleagues like it, they can **Use this layout** too. See [Your layout is an asset too](/en/ui/ui-config/).

## Combine assets, and you have a scenario

A scenario isn't a feature. It's several assets put together. Take "daily ad watch":

| Layer | Assets used | How to build it in one sentence |
|---|---|---|
| Definitions | ROAS (platform-reported) in the shared ontology | Connecting Meta gives you default definitions; after that, edit, review and publish as usual |
| Data | Connections to Meta and Google Ads | "Connect Google Ads" |
| Watching | Automated rules, Home "Today" | "Alert me when ROAS stays below 1.5 for 3 days in a row" |
| Results | Metric cards, list tables, a confirmation card ready to pause | Kumi provides them automatically when a rule fires |
| Tools | The "My campaigns" dashboard app | "Make a dashboard … with a pause button next to each" |

A different scenario is a different combination. The weekly review is "scenario ontology + automation + page report + a skill for writing the weekly report." Stocking up for a big sale is "products and inventory + this month's featured product + stockout alerts in 'Today' + a stocking-list app." The more assets you have, the more scenarios you can put together, and each asset only has to be built once. See more combinations in [A scenario is a combination of assets](/en/scenarios/overview/).

## How assets help Kumi understand you better next time

When Kumi answers, it uses the assets you have access to as context:

- The **ontology** supplies definitions: once published, every conversation calculates with the same definitions. See [Ontology: your team's shared understanding of the business](/en/philosophy/shared-understanding/).
- **Memory** supplies preferences: 30 minutes after a conversation ends, Kumi organizes your role, projects and preferences under "About you"; you can also just say "Remember…" or "Forget…". See [Memory and team instructions](/en/memory/memory/).
- The **Library** supplies past conclusions: @-reference a review, or let Kumi search the workspace based on what you mean.
- **Skills** supply methods: save your way of writing the weekly report as a skill, and Kumi uses it whenever it does something related. See [Skills](/en/skills/what-are-skills/).
- **Team instructions** supply the rules: the Owner writes the team's conventions in "Workspace settings → Kumi assistant → Team instructions," and Kumi carries them every time.

All of this context sits in assets you can see, change and delete, not hidden inside a model. So "understands you better the more you use it" is something you can check: the "Used:" line above an answer tells you what was used this time.

## What people do in this loop

Kumi builds the assets, but some things only people can do:

- **Set definitions**: when there are several ways to calculate ROAS, pick the one the team agrees on. Changes to definitions get reviewed and published.
- **Confirm things with consequences**: before creating rules or automations, changing ads, publishing the ontology or changing team memory, Kumi always shows a confirmation card first.
- **Enter credentials or authorize access**: when you connect a platform, the token is entered only on the integration page, and Kumi can't see it.
- **Decide who to share with**: assets are yours by default; sharing is your decision.

Everything else (pulling data, calculating, drafting, building, organizing) goes to Kumi. See [People only handle the checkpoints and confirmations](/en/philosophy/you-decide/).

## How this differs from what you're used to

- **Model first, reports later**: the traditional approach spends weeks building a data model and reports before anyone sees anything. Kumi answers first and builds assets such as the ontology and connections along the way. It's usable on day one, and the assets grow as you use it. See [Answer first, build later](/en/philosophy/answer-first/).
- **Q&A that's gone once answered**: with a one-question-one-answer tool, the answer stays in the chat history and next time you have to explain the business again. Kumi's answers can be saved as assets, and definitions and preferences are remembered and used directly next time.
- **One system per feature**: dashboards in one system, alerts in another, weekly reports in a third, each with its own definitions. In Kumi they're assets in the same workspace, reading the same ontology.
- **This isn't a "folder"**: the Library isn't just a place to store files. The ontology pulls live data, automations run on schedule, and skills and connections decide what Kumi can do. "Assets" include things that move.

## How the other ten principles hang off this core idea

- **How assets get built**: [Say it, and Kumi makes it](/en/philosophy/say-it/), [People only handle the checkpoints and confirmations](/en/philosophy/you-decide/), [Answer first, build later](/en/philosophy/answer-first/), [Ontology: your team's shared understanding of the business](/en/philosophy/shared-understanding/).
- **Why assets can be trusted and combined**: [Get it right, and be able to say how it was calculated](/en/philosophy/traceable-numbers/), [Everything with consequences goes through the same gate](/en/philosophy/one-gate/).
- **How assets serve you in return**: [No need to ask: proactive "Today" and automations](/en/philosophy/proactive/), [Assets are context: Kumi understands you better the more you use it](/en/philosophy/assets-as-context/), [One Kumi, acting with your permissions](/en/philosophy/your-permissions/), [The same Kumi wherever you use it](/en/philosophy/same-kumi-everywhere/).

## Further reading

- [Assets: static, dynamic, apps and capabilities](/en/assets/what-are-assets/)
- [Save answers, cards and pages as assets](/en/assets/save-answers/)
- [5 minutes: from "Get started with Kumi" to your first answer](/en/start/first-answer/)
- [Create an automated rule with one sentence](/en/today/rules/)
- [Make an app with one sentence](/en/apps/create-app/)
- [A scenario is a combination of assets](/en/scenarios/overview/)
