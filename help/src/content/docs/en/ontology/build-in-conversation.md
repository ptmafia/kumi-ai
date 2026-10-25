---
title: "Build an ontology in conversation: templates, sampling, multiple-choice definitions, benchmark questions"
description: Say one sentence, and Kumi walks you through building an ontology step by step. Start from the marketing starter template or from scratch, sample the data to see what it looks like, settle definitions with multiple-choice questions that include numbers, write benchmark questions to check it, then check, reconcile and publish.
type: how-to
audience: human
assets: [ontology, connection]
capabilities: [O05]
philosophy: [say-it, you-decide, shared-understanding]
roles: [owner, editor]
verified: 2026-10-25@fff2ba85
---

When you're done, you'll have a published ontology: your team's object types, relationships and metric definitions are all written into it, each item with a one-line business description, and it has already been checked against a dozen or so "benchmark questions." Once published, every conversation answers according to it. For example, tell Kumi "Build me a scenario ontology for analyzing our Singles' Day ads. We use Meta and Shopify." Kumi first asks three multiple-choice questions to set the scope, looks at what the data in Meta and Shopify looks like, then asks "Should net sales subtract refunds?" The options show two numbers calculated from your actual orders last week, and one click settles it.

Why build it in conversation? The hard part of building an ontology isn't filling in forms; it's settling definitions. "Do refunds count?" "Which campaign does an order belong to?" Only you can decide these, and you can only decide them by looking at your own data. So Kumi does everything it can (reading the platforms, sampling, applying templates, writing descriptions, test calculations, checks) and turns only the decisions that need you into multiple-choice questions, each with a recommended option and numbers calculated from your data. That's [Say it, and Kumi makes it](/en/philosophy/say-it/) and [People only handle the checkpoints and confirmations](/en/philosophy/you-decide/). The ontology you build is an asset that can be versioned, reviewed and shared, and it's the context Kumi uses to answer questions from then on.

:::note[Before you start]
- **Who can do this**: Editors and above can build ontologies and create scenario ontologies; Members and Viewers don't see these entry points. Publishing the shared ontology requires manage permission on it (the workspace Owner or the shared ontology's Owner); Editors can publish scenario ontologies.
- **You need**: at least one data source, whether a connected ad platform, store or analytics tool, or a spreadsheet (CSV, Excel, JSON). If nothing is connected yet, that's fine; Kumi walks you through connecting in the same conversation.
- **Plans**: the number of scenario ontologies is capped by plan (1 on Free, 3 on Starter, unlimited on Pro and Enterprise).
:::

## The fastest way: just ask Kumi

> Build me an ontology for ad analysis. We use Meta, Google Ads and Shopify.

> Create a new scenario ontology "Promotion review" to see how much each channel spent during Singles' Day, what ROAS was, and how we did against the targets.

> We do creator marketing and the partnership records are in an Excel file. Build me an ontology from scratch.

> Add new customer repeat rate to the shared ontology, calculated over 90 days.

> Check whether the shared ontology can be published now.

When Kumi recognizes you want to build an ontology, it starts a **build**: the conversation header shows "Building ontology · Step 1 of 5" (for a scenario, "Building scenario ontology · Step 1 of 5"), with a small **Finish building** button on the right. In the conversation list this conversation has a "Building" tag, and hovering shows "Build · Singles' Day ads."

Other ways in, each of which opens Kumi with a sentence prefilled:

- **Workspace → Ontology**: click **New ontology** when there's no ontology yet; click **New scenario ontology** when there's already a shared ontology; inside an ontology, click **Ask Kumi to refine** in the header.
- The **+** menu in the input box: **Create › Have Kumi build → New ontology**; or **Connect data** at the first level when data is missing.
- **Have Kumi refine the ontology** under number cards and in the definitions note on Home.

## Five big steps: what Kumi does, what you do

The 5 steps in the header correspond to the 5 stages of the build. With a template, Kumi goes through 11 smaller steps internally, and 8 when building from scratch; all of them are grouped into these 5 for display.

| Step | Kumi does | You do |
|---|---|---|
| **1. Set the scope** | First looks at what the shared ontology already has and whether it can be reused directly; asks what you want to analyze, who it's for, and which questions you ask most | Answer 1–3 multiple-choice questions; you can write down the 3 questions you ask most |
| **2. See where the data lives** | Takes stock of the connected platforms and the spreadsheets you uploaded; takes one page of samples from each source to look at fields, empty values and value ranges, showing samples masked in the conversation, up to 20 rows | If a platform is missing, connect it with the button Kumi gives; if a spreadsheet is missing, upload it |
| **3. Settle objects and relationships** | Applies templates and platform packages when a suitable template exists; otherwise "grows" object types from the data; calculates how much matches across sources (for example, how many campaign parameters in orders match a campaign) before proposing relationships | Confirm the wording of objects and relationships is right |
| **4. Settle metric definitions** | Test-calculates each calculation with your data and puts the results into the options of the multiple-choice questions | Choose definitions: whether to exclude test orders, whether to subtract refunds, which ROAS to use |
| **5. Check and publish** | Writes benchmark questions, runs the checklist, reconciles with the platforms, compares answers before and after publishing | Look at the check results and confirm publishing |

### How the multiple-choice questions work

- Each question card has at most 3 questions, with the most impactful first; every question has a recommended option.
- The card has **Use all recommendations** for when you don't want to go through each one. For questions you're unsure about, choose **Use the recommendation for now, review later**; that question is recorded as "provisional," and Kumi reminds you once more before publishing.
- **Options on definition questions include numbers**. For example:

  > **Should net sales subtract amounts that have been refunded?**
  > ○ Don't subtract (recommended) — last week ¥186,420, matching "Sales" in the Shopify admin
  > ○ Subtract — last week ¥171,050, minus 8 refunds

  These numbers are test-calculated by Kumi from your data with each definition, not estimated; if the numbers in the options don't match the test calculation, Kumi's own draft is sent back for rewriting.
- If you'd rather not click the card, you can just answer in the input box, for example "All recommended, but subtract refunds."

### Two paths: a template, or building from scratch

**The marketing starter template** (for teams with ad platforms and a store):

1. On the Ontology page, click **Start with a marketing starter template** (the main button on an empty ontology, or in the **⋯** menu on the Ontology page).
2. Choose a template: **DTC e-commerce** (spend → visits → orders) or **B2B** (spend → leads → deals).
3. Look at **Platforms it uses**: one row per platform, saying what it brings and its current status (Connected / No integration / Integration is a draft / Setup incomplete / Not connected / Settings missing), with a one-step button next to it. Settings needed for connected platforms (such as the Meta ad account) can be chosen right there. One ad platform is enough to start.
4. Choose the **Reporting time zone and currency**: prefilled from your browser's time zone and interface language, and changeable later in ontology settings.
5. Click **Start with this template**. The connected platforms' packages go into the shared ontology draft along with the template, and the template also brings relationships, segments, owner rules, AI instructions and benchmark questions; the DTC template also creates a separate "Promotion review" scenario. **After starting, it's a draft**; check it on the overview before publishing.
6. When no platform is connected at all, the main button becomes **Ask Kumi to connect my data**: Kumi first walks you through connecting in a conversation, then starts from the template.

**Building from scratch** (creator marketing, private community groups, offline stores, Xiaohongshu / Douyin, an internal CRM…): in the template dialog click **No template fits my scenario → let Kumi build from scratch**, or just say so in a conversation. Kumi first interviews you to set the scope, then grows object types from samples of your uploaded spreadsheets or connected platforms: property names, which column can serve as the ID (no empty values, different on every row) and which columns are required are all inferred from the data; data with fewer than 3 rows won't grow a type. When the shared ontology already has the same type, Kumi uses the shared one rather than building a duplicate.

### Benchmark questions

Benchmark questions are a set of questions "this ontology must be able to answer," for example "Singles' Day ROAS by channel (platform-reported)," "How many new customers did we get last month?" or "Pause "2611_SilverGray_Acquisition"." They come from three sources: what you said, what the template brings, and what Kumi generates from the ontology; a question asked by two or more people within 30 days is also added automatically (at most 3 a week). Each ontology has at most 30.

- **Publishing threshold**: the shared ontology can only be published when at least 80% of benchmark questions can be answered; scenario ontologies only get a warning. Questions that need data connected before they can be answered are listed separately and don't count as "can't answer."
- **Before / after comparison**: from then on, whenever you change a definition, segment or action, before publishing Kumi has the draft and the published version each answer the affected benchmark questions (up to 20), and writes "Before / after: 3 better · 0 worse · no regressions." See [Changes, reviews, publishing, versions and rollback](/en/ontology/publish-review/).

### Check, reconcile and publish

In step 5, Kumi shows a checklist card: whether the structure has problems, whether every item has a business description, how many benchmark questions can be answered, and the result of reconciling with the platforms. **Reconciling** compares totals calculated by the ontology with totals returned directly by the platform, with a tolerance of ±1% for spend and ±2% for orders. When the shared ontology's reconciliation is outside tolerance, it can't be published, and the card tells you to find where the difference comes from first (time zone, currency, test orders, refunds).

Once you confirm publishing, Kumi replies "Published. You can ask now," and gives you 3 suggested questions you can click to ask.

## What you'll see when it's done

- The conversation header becomes "Ontology published · 5/5," and the tag in the conversation list is "Published."
- The ontology's **Overview**: a business summary at the top, "Questions you can ask," and under "Versions" in the manage area, "Current v1 · published just now."
- From then on, when you ask for numbers in any conversation, the source at the bottom of the card shows this ontology's metric and definition.

## A complete conversation

> **You**: Build me a scenario ontology for analyzing our Singles' Day ads. We use Meta and Shopify.
>
> **Kumi** (header: Building scenario ontology · Step 1 of 5): The shared ontology already has Campaign, Daily ad spend and Order, so this scenario will reference them. First, three things: [question card: What should this scenario be called? / Which metrics matter most? / How should campaigns be assigned to Singles' Day?]
>
> **You**: Call it "Promotion review." Look at spend, ROAS and net sales. Anything whose name starts with 2611_ is Singles' Day.
>
> **Kumi** (Step 3 of 5): Found 12 campaigns by name prefix. I'll create a team-maintained "Marketing initiative" type and a grouping rule "Campaigns whose names start with "2611_" → assigned to the marketing initiative "Singles' Day"." [ontology change confirmation card: 1 new type, 1 relationship, 1 grouping rule · **Allow**]
>
> **You**: (clicks **Allow**)
>
> **Kumi** (Step 4 of 5): [question card: Should net sales subtract amounts that have been refunded? Each option shows last week's number]
>
> **You**: Don't subtract, go with the recommendation.
>
> **Kumi** (Step 5 of 5): 11 of 12 benchmark questions can be answered; reconciling spend with Meta shows a 0.3% difference, within tolerance. [checklist card] Ready to publish.
>
> **You**: Publish.
>
> **Kumi**: Published. You can ask now. [suggested questions: Singles' Day ROAS by channel (platform-reported) / How much did we spend on Singles' Day / What were Singles' Day net sales]

## Leaving midway, pausing and finishing

- **Build progress is kept per conversation**. Leave and come back, open this conversation from the conversation list (tagged "Paused"), and just carry on.
- When a run stops or hits an error, the header says "Ontology build paused · Step N of 5"; send a message to continue.
- Click **Finish building** to go back to everyday Q&A; you can choose it again from the **+** menu later. A build also exits automatically once publishing wraps up or after 24 hours of inactivity.
- Exiting a build doesn't lose anything: unpublished changes are all in the ontology draft, visible on the overview, where you can keep having Kumi refine it or publish it directly.

## Common situations and limits

- **Missing platform data**: Kumi helps you connect it in the same conversation and goes back to building once connected, with no page-hopping. Meta, Google Ads, GA4 and Shopify all have built-in templates: Kumi creates the integration on the spot with no confirmation card and stops at the step where you enter credentials or authorize; for platforms without a built-in template, Kumi drafts the integration and you confirm it on a confirmation card. Connecting Ptengine needs the workspace Owner to authorize.
- **No automations unless you ask**: during a build, Kumi doesn't create automated rules or scheduled tasks on its own; only when you say "Alert me when ROAS is below 1.5" does it create one.
- **Building a scenario doesn't ask about time zone and currency**: scenarios use the shared ontology's settings. Only the first time a workspace builds an ontology does Kumi ask about the time zone once, in step 1.
- **Changes to the shared ontology aren't saved with the scenario**: the confirmation card says "N more item(s) would change the shared ontology …." See [Shared ontology and scenario ontologies](/en/ontology/public-and-scenario/).
- **Missing business descriptions are sent back**: every type, property, relationship, metric and validation rule Kumi submits must have a one-line business description; anything missing one is sent straight back to be completed, so you never see a definition with only technical names.
- **Fewer than 80% of benchmark questions can be answered**: the shared ontology can't be published. The checklist says what's missing; usually a platform isn't connected yet, which you can fix through "Data connections."

## If something goes wrong

- The build is stuck, or Kumi keeps asking the same question: click **Finish building** first, then come back in through **Ask Kumi to refine** on the Ontology page; everything in the draft is still there.
- Numbers don't match the platform admin: see [Wrong numbers, incomplete data, two people getting different results](/en/troubleshoot/answers/).
- Connecting a platform fails: see [Can't connect, authorization expired, can't see data](/en/troubleshoot/connections/).

## Related articles

- [What is an ontology](/en/ontology/what-is-ontology/)
- [Platform packages and default definitions](/en/ontology/data-packs/)
- [Define a metric](/en/ontology/define-metric/)
- [Changes, reviews, publishing, versions and rollback](/en/ontology/publish-review/)
