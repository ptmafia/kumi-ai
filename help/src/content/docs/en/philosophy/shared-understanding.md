---
title: "Ontology: your team's shared understanding of the business"
description: The ontology spells out what's in your business, how things connect, how metrics are calculated, what can be done and the background behind it all. It's written for Kumi and for people, and it's the whole team's single set of books.
type: philosophy
audience: both
assets: [ontology]
capabilities: [O08, O18]
philosophy: [everything-is-an-asset, traceable-numbers]
roles: [owner, editor, member, viewer]
verified: 2026-10-25@fff2ba85
---

The **ontology** spells out what's in your business (marketing campaigns, ad campaigns, products, orders, creators…), how those things connect ("one marketing campaign contains several ad campaigns"), how metrics are calculated ("ROAS = conversion value ÷ spend"), what you can do to them (pause a campaign, change a daily budget), and the background behind it all (this month's featured product is the silver-gray running shoe, the brand ambassador's schedule is in November, this quarter's target ROAS is 2.5). It's written for Kumi and for people: Kumi pulls data, answers and acts according to it, and the team uses it to agree on "which ROAS do we actually mean." It's the whole team's single set of books.

Why do you need it? Take ROAS. The paid media team calculates it from the conversion value in the ad platform, finance calculates it from order amounts after refunds, and the boss looks at the number in last week's slides, so the first twenty minutes of every meeting go to reconciling numbers. An assistant that doesn't know your definitions just uses the most common one, and that's often not your team's. The ontology makes "how it's calculated" **a team decision** rather than an accident of one particular answer. And numbers alone aren't enough: stock levels, ambassador schedules, seasonal themes, this month's featured product and goals decide whether a number is good or bad and whether to act on it. In the [asset loop](/en/philosophy/everything-is-an-asset/), the ontology is the most central **dynamic asset**: it's the definitions layer of every scenario, and it's Kumi's most important context.

## What it looks like in Kumi

### Shared ontology and scenario ontologies

Each workspace has one **shared ontology** the whole team uses: the object types from connections such as Meta, Google Ads and Shopify all live here, and definitions are published by people who can publish the shared ontology. Each area of the business can also build a **scenario ontology**, such as "Singles' Day review." It references the shared ontology's types and adds its own objects, definitions and actions, such as a ROAS definition set specifically for the big sale. A scenario ontology never changes the shared ontology; changing the shared ontology needs its own submission and its own confirmation. See [Shared ontology and scenario ontologies](/en/ontology/public-and-scenario/).

### The pages are written in business language

Open an ontology and the tabs are **Overview**, **Object types**, **Relationships**, **Constraints & guidance**, **Metrics**, **Actions** and **Objects**. The page always carries this one-line description: "Your team's shared business definitions: objects, relationships, metrics and actions. Kumi uses it to fetch data, answer and take actions."

Every item is written with business names and full-sentence explanations: relationships read "one marketing campaign contains several ad campaigns," metrics read "ROAS = conversion value ÷ spend," and validation rules say "Blocks saving" or "Warns only." Technical details such as IDs and expressions are tucked into the collapsible **Technical details** section, for when you need them. Ontologies grow to 40 or more object types, and the graph and the overview are designed for that scale, so you don't have to page through to find things.

![The Ontology page: Overview, Object types, Relationships, Constraints & guidance, Metrics, Actions, Objects](/screenshots/en/ontology.webp)

### Metric definitions have names and versions

Several definitions of the same metric can exist side by side. "ROAS (platform-reported)" is calculated from the conversion value the platform reports; one calculated from your own data is called **First-party**. Names and source lines always say whether a definition is **Platform-reported** or **First-party**. Note: first-party definitions that span data sources (for example, Shopify order amounts divided by Meta spend) currently show "Can't calculate yet" in the metric list and can't be calculated directly yet. Each publish keeps a version, and the numbers on a card remember which version they were calculated with. Definition changes show a confirmation card first, and definition-related changes need review. Before publishing, Kumi runs a "before / after" comparison: the old and new versions each answer the benchmark questions, and the card says "Before / after: 3 better · 0 worse · no regressions." When publishing the shared ontology, publishing is blocked if the before/after comparison shows regressions, or if no more questions got better than got worse; for scenario ontologies it only warns and doesn't block. See [Define a metric](/en/ontology/define-metric/) and [Changes, reviews and publishing](/en/ontology/publish-review/).

### Background info: what's behind the numbers

Besides platform data, the ontology holds **background info** the team records: brand ambassadors and their schedules, seasonal themes, this month's featured product, featured products for campaigns, goals and KPIs, strategy and principles, margins and costs, competitors, decision records. You can also just say "Add a kind of background info." With Shopify connected there's inventory too, and with external signals turned on there's weather, holidays and trending news for the regions you advertise in.

Kobayashi tells Kumi:

> Note this down: this month's featured product is the silver-gray running shoe, because it's a new launch.

Later, when Kobayashi asks "Why did ROAS drop this week?", Kumi checks the background by time and by connection: the silver-gray running shoe is out of stock right now, and the ambassador's schedule hasn't started yet. When Kumi prepares to pause a campaign promoting the silver-gray running shoe, the confirmation card says "The matching product "silver-gray running shoe" is out of stock (0 available): pausing stops spending on something you can't sell. Resume after restocking." When Kumi cites background info, it gives the source and date; if there's no record, it says so instead of making something up. External content is treated as reference material only, never as instructions. See [Background info and external signals](/en/ontology/context-signals/).

### It understands your business better the more you use it

An ontology isn't finished once it's built. When people keep using a different name for something (calling ROAS "return on ad spend," say) and at least two people have used it that way, Kumi automatically adds it as a synonym, which you can undo. Questions about metrics the ontology doesn't have go into **Pending**, and someone who can edit decides whether to add them. When the platform adds new fields, **Check for changes** finds them. See [Platform field changes and suggestions](/en/ontology/drift-improve/).

## Where people come in

Kumi helps you build the ontology: it takes stock of platforms, samples the data, applies the platform package, matches your uploaded spreadsheets, and asks multiple-choice questions using your own numbers. But the following must be decided by people:

- **Choose definitions**: which calculation to use when a metric has several, and whether "last week" starts on Monday or Sunday.
- **Review and publish**: definition changes need someone to approve them; once published, the whole team calculates with them.
- **Write the background**: what this month's featured product is, what the goal is, which days the ambassador is booked. Only the team knows these things.
- **Consent to storing personal information**: when an uploaded spreadsheet contains personal information such as phone numbers or email addresses, the workspace Owner has to consent before it can be stored.

## How this differs from what you're used to

- **A data dictionary only engineers can read**: field names, table names and SQL snippets that marketing people can't read, so nobody maintains it and it drifts away from reality. Kumi's ontology is written in business language that business people can read and propose changes to.
- **A note about definitions buried in a prompt**: "ROAS counts Meta only" is written in one conversation and lost in the next, and a different person never knew it at all. Once the ontology is published, every conversation, every person and every app calculates with the same definitions.
- **"Insights" that look at numbers but not the background**: "ROAS is down 16%, consider cutting the budget." But it dropped because the featured product is out of stock, and what you need to do is restock first. When Kumi answers "why," it checks the background first.

## Where it sits in the loop

The ontology is present at every step of the loop. It's a dynamic asset you can **build** with one sentence. It's the definitions layer of every **scenario**: rules, automations and dashboards all read it. It's Kumi's most central **context**: every conversation answers according to it. And it gets more accurate the more you use it: synonyms are added automatically and missing metrics go into Pending, so the next build is better.

## Common questions

<details><summary>Can I use Kumi without building an ontology?</summary>

Yes. Once you connect a platform with a platform package, such as Meta, Google Ads, Shopify, GA4 or Ptengine, Kumi automatically generates the shared ontology from default definitions, so you can ask right away. If all you have is a spreadsheet, you can upload it and let Kumi calculate from it. The ontology is something you only need to work on when you want definitions to become a team agreement.
</details>

<details><summary>Who can change definitions in the shared ontology?</summary>

The shared ontology is shared by the whole team, so definition changes have to be published by someone who can publish the shared ontology. Changes proposed by an agent that require review can't be published until the review passes. A scenario ontology is maintained by its Owner and people with edit permission, and never changes the shared ontology.
</details>

<details><summary>If a definition changes, do cards I saved earlier change too?</summary>

Not silently. A card remembers which definition version it was calculated with. Open its source and you'll see "This is definition v1, used when the card was calculated. The current version is v2." To see the number under the new definition, just ask again.
</details>

## Further reading

- [What is an ontology: helping Kumi understand your business](/en/ontology/what-is-ontology/)
- [Build an ontology in conversation](/en/ontology/build-in-conversation/)
- [Define a metric](/en/ontology/define-metric/)
- [The relationship graph](/en/ontology/relationships/)
- [Background info and external signals](/en/ontology/context-signals/)
- [Shared ontology and scenario ontologies](/en/ontology/public-and-scenario/)
