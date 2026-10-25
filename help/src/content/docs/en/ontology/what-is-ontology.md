---
title: "What is an ontology: helping Kumi understand your business"
description: "The ontology is your team's single definition of the business: which objects exist, how they relate, how metrics are calculated, which actions are possible, and the background behind it all. Kumi pulls live data, answers and acts according to it, so everyone on the team who asks the same question gets the same number."
type: concept
audience: both
assets: [ontology]
capabilities: [O01, X14]
philosophy: [shared-understanding, assets-as-context, everything-is-an-asset]
roles: [owner, editor, member, viewer]
verified: 2026-10-25@fff2ba85
---

The ontology is your team's single definition of the business: what things exist in the business (campaigns, orders, products, marketing initiatives), how they connect, how each metric is calculated, which actions Kumi can take on them, and the background that decides whether a number is "good or bad," such as which product is featured this month or which days the brand ambassador is booked. For example, when a team that sells running shoes asks "What's the ROAS for Singles' Day?", the ontology says: the marketing initiative "Singles' Day" contains 12 Meta campaigns, ROAS (platform-reported) = platform-reported conversion value ÷ spend, and the featured product is the silver-gray running shoe. Kumi pulls live data from Meta accordingly, calculates it on the server, and the bottom of the card says "ROAS (platform-reported) · Live · Meta only."

Why have one? When paid media, finance and the boss each calculate ROAS their own way, meetings turn into reconciling numbers; when Kumi doesn't know your definitions, it can only use the most common one, which often isn't your team's. The ontology turns "how it's calculated" into a team decision rather than an accident of one particular answer (see [Ontology: your team's shared understanding of the business](/en/philosophy/shared-understanding/)). In Kumi's asset loop, the ontology is a **dynamic asset**: not a static saved table, but something that pulls live data according to its definitions every time it's asked. It's also Kumi's most central **context**: every conversation, automated rule and app answers according to it, so the more complete it is, the better Kumi understands your business (see [Assets are context](/en/philosophy/assets-as-context/)).

<!-- shot: ontology-overview | The shared ontology's overview page: a business summary at the top, "Questions you can ask," the main button, and the "Manage" section below -->

## What it's made of

The seven tabs on the Ontology page are its seven parts. The interface shows only business names and full-sentence descriptions ("one marketing initiative contains several campaigns," "ROAS (platform-reported) = conversion value ÷ spend"); IDs, expressions and the like are tucked into **Technical details** at the bottom of each item.

| Tab | What's in it | Running-shoe team example |
|---|---|---|
| **Overview** | What this ontology covers, whether it's usable now, and what to do next; "Manage" below holds settings, Check for changes, grouping rules and versions | "A marketing ontology for DTC e-commerce: ad spend comes from the ad platforms, orders come from the store…" |
| **Object types** | The things in the business, and the properties each one has | Campaign, daily ad spend, order, product, marketing initiative |
| **Relationships** | How two types of object connect | One marketing initiative contains several campaigns; each daily spend belongs to one campaign |
| **Constraints & guidance** | Validation rules (checked when data is entered) and AI instructions (notes for Kumi) | "The end date can't be before the start date"; "Refunded orders don't count toward sales" |
| **Metrics** | How each metric is calculated and what it can be grouped by | ROAS (platform-reported), order total, average order value, new customer repeat rate |
| **Actions** | Operations Kumi can perform on objects; ones that change ad platforms ask for your confirmation every time | Pause campaign, adjust daily budget, link a campaign to a marketing initiative |
| **Objects** | The actual data for each type | The 38 campaigns currently running; the marketing initiative "Singles' Day" entered by the team |

There are also two things that don't have their own tab but belong to the ontology just the same:

- **Background info**: ambassadors, seasonal themes, this month's featured product, goals and KPIs, strategy and principles, margins and costs, competitor moves, decision records, plus external signals such as weather, holidays and trending news. These are team-maintained object types; when Kumi explains "why" or makes recommendations, it cites them by time and connection, with source and date. See [Background info and external signals](/en/ontology/context-signals/).
- **Segments and owners**: a group of objects picked out by conditions (for example "campaigns with ROAS (platform-reported) above 3 over the last 7 days"), plus who each object belongs to and who gets its alerts. See [Segments, grouping rules and owners](/en/ontology/segments-owners/).

Data arrives in one of two ways, and the interface always makes it clear which:

- **Live**: types from platforms such as Meta, Google Ads, Shopify and Ptengine are queried live every time they're asked about, using **the asking person's own integration credentials**, with no copy stored by default. The object list says "Live · from Meta." Only for questions that can't be calculated or fetched in full live (refunds vs. spend, orders attributed to campaigns, a year-long trend) are the kinds of data needed synced to Kumi, after you confirm; see [Sync data to Kumi](/en/ontology/sync-to-kumi/).
- **Maintained in Kumi**: things the platforms don't have (marketing initiatives, budget sheets, creator lists, background info) are created and edited in Kumi, or imported from uploaded spreadsheets.

## How it helps Kumi get it right

"Getting it right" is the first reason the ontology exists. With an ontology, here's what Kumi does when it answers with a number:

1. **Recognizes what you mean**. When you say "return on ad spend," it's among ROAS's synonyms in the ontology; when you say "Singles' Day," Kumi first finds the marketing initiative "Singles' Day" among the objects, then follows the relationship to the 12 campaigns it contains. When it can't find something or it's ambiguous, it asks you rather than guessing.
2. **Uses the team's definition**. The same thing often has two definitions: platform-reported conversions are the platform-reported definition, the store's actual orders are first-party. Kumi calculates with the one written in the ontology, asks you which you want when both exist, and never adds platform-reported conversion value to store order totals.
3. **The server calculates the numbers; the model doesn't do mental math**. Metrics pull data, aggregate and divide according to the ontology's definitions, the result comes back to the conversation with its source, and the numbers on the card quote this calculation directly.
4. **It can say how it was calculated**. "Source:" at the bottom of the card shows the metric name, the definition, whether it's live, and which platforms are included; open it to see the definition, scope, when the data was fetched, and every row used in the calculation (see ["How it's calculated" and "Choices I made for you"](/en/ask/how-calculated/)).
5. **It says so when data is incomplete**. When a platform responds slowly or the data exceeds the limit, the result says "Incomplete result: … numbers are too low," and Kumi tells you truthfully rather than passing off a partial number as the whole.
6. **Background goes with the numbers**. When you ask about a campaign, if the product it promotes is out of stock or those days happen to be when the ambassador's schedule starts, Kumi mentions it too, with source and date; if there's no record, it says so.

Of these six steps, people only have to do one thing Kumi can't: **set definitions**. Kumi does the rest according to the ontology. That's [Get it right, and be able to say how it was calculated](/en/philosophy/traceable-numbers/).

## What Kumi does for you, what you do

| Kumi does | You do |
|---|---|
| Once a platform is connected, sets up objects, metrics and definitions according to the platform's standard usage (see [Platform packages and default definitions](/en/ontology/data-packs/)) | Someone who can publish the shared ontology reviews the default definitions and clicks **Confirm** on Home |
| Asks you multiple-choice questions step by step in the conversation, with numbers calculated from your own data in the options | Choose in the multiple-choice questions (or just click **Use all recommendations**) |
| Organizes what you say into types, relationships, metrics and validation rules, each with a one-line business description | Check what changed on the confirmation card and click **Allow** |
| Before publishing, has the old and new versions each answer the benchmark questions and compares which got better and which got worse | Look at the before/after comparison and decide whether to publish |
| Checks every day whether platform fields have changed and which unrecognized names people have asked about, and fills in purely new additions automatically | Handle the few items in "Pending" that need someone to decide |

## Build it with one sentence

You don't need to open a form and fill it in to build an ontology. You can say any of these directly to Kumi:

> Build me an ontology for ad analysis. We use Meta and Shopify.

> Add a metric "Net sales": the product amount of valid orders, excluding shipping and tax, not counting test or cancelled orders.

> "Return on ad spend" means ROAS.

> Group all campaigns whose names start with 2611_ under the marketing initiative "Singles' Day."

> Yuki owns all campaigns for the Japan market.

> Note this down: November's ambassador is Aoi, representing the silver-gray running shoe, appearing on Meta and Xiaohongshu.

> Create a new scenario ontology "Promotion review" for reviewing Singles' Day.

After each sentence, Kumi shows a confirmation card spelling out what will be added or changed. For additions that don't change definitions, such as synonyms, segments and owners, the button is **Save and apply**; changes to definitions go into a draft and only take effect once published. For the complete build process, see [Build an ontology in conversation](/en/ontology/build-in-conversation/).

## How it becomes part of your scenarios

Scenarios are combinations of assets, and the ontology is every scenario's "definitions layer." Take [Daily ad watch](/en/scenarios/daily-ad-watch/):

- The **ontology** supplies the ROAS definition, the campaigns and their owners;
- **Connections** (Meta, Google Ads) supply the data;
- An **automated rule**, "notify the owner when ROAS (platform-reported) stays below 1.5 for 3 days in a row," watches it. Automated rules live under the ontology, and the metrics and segments in their conditions come from it;
- **Cards and reports** give results from numbers calculated by the ontology;
- **Apps** (such as a "My campaigns" dashboard) read the same definitions.

A different scenario, such as [Stocking up for a sale and featured-product stockouts](/en/scenarios/featured-stock/), uses products and inventory from the same shared ontology, plus the background info "Featured this month." Because there's only one set of definitions, the numbers every scenario and every person sees always match. To give an area of the business its own objects and definitions, create a scenario ontology; see [Shared ontology and scenario ontologies](/en/ontology/public-and-scenario/).

## How it helps Kumi understand you better next time

The ontology is Kumi's most central context, and it gets more accurate the more you use it:

- **Effective once published**: after publishing, every conversation answers with these definitions, with no need to explain "which ROAS we mean" each time. The "Used:" line above an answer states whether the shared ontology or a particular scenario ontology was used.
- **Synonyms added automatically**: when the same name keeps coming up and at least two people have used it, Kumi adds it as a synonym automatically, which you can undo.
- **Gaps go into "Pending"**: metrics people asked about that the ontology doesn't have are collected as suggestions in "Pending" on the overview, for example "Asked about "repeat purchase" 4 times in the last 30 days with no match · 3 people."
- **Benchmark questions grow**: a question asked by two or more people is added to the benchmark questions, and every future publish is checked against it for regressions.

For details, see [Platform field changes and suggestions](/en/ontology/drift-improve/).

## Business people can read it too

The ontology is written for both Kumi and people. Open the Ontology page and you see business language, not a database:

- Every type, property, relationship, metric and validation rule must have a one-line business description. Changes Kumi submits without one are sent straight back and can only be saved once the description is added.
- Relationships are written as sentences: "One marketing initiative contains several campaigns"; metrics as formulas: "Average order value = order total ÷ number of orders"; segments as conditions: "Campaigns with ROAS (platform-reported) above 3 over the last 7 days."
- IDs, primary keys, expressions and source fields are tucked into **Technical details**, for when you need them.
- It stays readable as the ontology grows: with 40 or more types, the graph first shows clusters grouped by relationship; click one to see its full relationships, select a type to draw only what's connected within two steps, and search types and metrics by name (see [Relationships and the graph](/en/ontology/relationships/)).

## Easy to mix up

- **An ontology isn't a data warehouse**. Data from platforms isn't stored in Kumi; it's queried live every time. The ontology stores "how to fetch it and how to calculate it." Only team-maintained types (marketing initiatives, background info, uploaded spreadsheets) store data in Kumi.
- **An ontology isn't a definition note in a prompt**. A note in a prompt is lost in the next conversation, and nobody has reviewed it. The ontology has versions, reviews and pre-publish checks, and changing a definition bumps the metric's version number by 1. Open a card's source to see which version the card used, and switch to view the current definition.
- **AI instructions aren't exclusion rules**. Writing "Refunded orders don't count toward sales" as an AI instruction only tells Kumi how to interpret things; to actually exclude them from the numbers, change how the metric is calculated. Validation rules are the same: they only check during entry and import and never exclude data from the numbers. See [Validation rules and AI instructions](/en/ontology/constraints-guidance/).
- **Counterexample**: telling just one colleague that "net sales excludes shipping and tax," or saying "use the first-party definition this time" once in a single conversation. That isn't the ontology; next time, or with a different person, you'll still get a different number. To make it the team's definition, have Kumi write it into the ontology and publish it.

## Where you'll see it

<!-- shot: ontology | The "Metrics" tab of the shared ontology: a one-line definition for each metric -->

- **Workspace → Ontology**: the ontology overview, with the shared ontology card on top and the list of scenario ontologies below. Click in to see the seven tabs.
- **At the bottom of every number card**: "Source:" shows the metric, definition, whether it's live, and which platforms are included; open it for a read-only metric description, where you can see which definition version the card used and switch to view the current one.
- **In conversations**: when Kumi looks up objects and calculates metrics, the steps on the work card read like "Looked for "Singles' Day" · 1 × marketing initiative" and "Calculated ROAS (platform-reported v1) · by channel."
- **Home**: right after a platform is connected, "Meta connected — ask away" appears with the first number, plus the default definitions to confirm.
- **⌘K search**: finds ontologies, object types and metrics, with "Shared ontology / Scenario ontology" or "<ontology name> · Metric" on the right of the results.

## Permissions and plans

- **Viewing**: everyone in the workspace can view ontologies; Members and Viewers can only view, not change.
- **Changing**: Editors can have Kumi change drafts of the shared ontology and scenario ontologies, and can create and publish scenario ontologies.
- **Publishing the shared ontology**: requires manage permission on the shared ontology (the workspace Owner, or the shared ontology's Owner).
- **Using**: Kumi uses all published ontologies with the permissions of the person who started it; dedicated agents only use the ontologies selected on their **Capabilities** tab (up to 5).
- **Plans**: Free allows 1 scenario ontology, Starter 3, and Pro and Enterprise unlimited; the number of objects and relationships is also capped by plan; see [Plans, credits and usage](/en/account/plans-billing/).

## Next steps

- [Shared ontology and scenario ontologies](/en/ontology/public-and-scenario/): one for the whole team, with each area adding its own
- [Platform packages and default definitions](/en/ontology/data-packs/): connect a platform and ask
- [Build an ontology in conversation](/en/ontology/build-in-conversation/): start with one sentence, settle definitions with multiple-choice questions
- [Define a metric](/en/ontology/define-metric/): have the whole team calculate it the same way
