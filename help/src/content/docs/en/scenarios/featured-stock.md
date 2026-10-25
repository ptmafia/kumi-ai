---
title: Stocking up for a sale and featured-product stockouts
description: Connect Shopify and record "Featured this month" as background, and Kumi checks the featured product against live stock every day. When it's about to sell out, Home "Today" alerts you, and Kumi can get the campaigns still promoting it ready to pause.
type: scenario
audience: human
assets: [ontology, connection, automation, conversation, app]
capabilities: [O19, O18, R01, R02, D05]
philosophy: [shared-understanding, proactive, one-gate]
roles: [owner, editor, member]
verified: 2026-10-25@fff2ba85
---

The thing you most dread around a big sale: ads are still pushing a product at full speed while the store has already run out. The money keeps going out, orders can't be placed, and customers leave bad reviews. At "Kumi Demo," a running-shoe brand, Jie runs the Shopify store, and November's featured product is the "silver-gray running shoe," timed with the brand ambassador's schedule and the Black Friday sale. Jie used to export a stock sheet every morning, then ask the paid media colleagues "which campaigns are promoting this shoe?", and by the time a stockout was spotted, the ads had often burned money all night. With Kumi, Jie did just two things: connected Shopify and said "November's featured product is the silver-gray running shoe." From then on, whenever this shoe's available stock drops below the threshold, the first item in Home "Today" is "Featured product "silver-gray running shoe" is low: 38 available," with "Prepare to pause" next to it.

The hard part is that the stock numbers are in the store admin, "which product is featured" is in the team's heads or in some spreadsheet, and "which campaigns are promoting it" is in the ad platform: three things in three places, which is hard for a person to cross-check every day. Kumi records "Featured this month" as **background info** in the ontology, making it the whole team's single set of books (see [Ontology: your team's shared understanding of the business](/en/philosophy/shared-understanding/)), then uses a deterministic check against live stock every day, so it doesn't depend on someone remembering to look (see [No need to ask](/en/philosophy/proactive/)). When ads really need stopping, a confirmation card still comes first, and a person makes the call.

<!-- shot: scenario-stock | The first item in Home "Today": "Featured product "silver-gray running shoe" is low: 38 available," with the source "Per the "silver-gray running shoe" record · live stock · 08:05" and the buttons "Take a look" and "Prepare to pause" -->

## The assets in this scenario

| Asset | What it does here | How to build it in one sentence |
|---|---|---|
| Connection: Shopify | Provides products, variants and live available quantity for each variant | "Connect Shopify" |
| Ontology: products, variants and stock metrics from the Shopify platform package | "Available stock," "Out-of-stock variants," "Low-stock variants"; the low-stock threshold is in the ontology settings, by default 5 or fewer available | Generated automatically once Shopify is connected; to change the threshold, say "Count low stock as 50 units" |
| Background info: "Featured this month" | Records which product is featured, why, from when to when, and the campaigns promoting it | "Note this down: November's featured product is the silver-gray running shoe, because of the ambassador's schedule" |
| Background info: "Campaign featured products" (optional) | When a campaign's landing page isn't a product page (a campaign page, the home page), adds a lookup table of "which campaign promotes which product" | "The campaign BF_HomePromo is promoting the silver-gray running shoe" |
| Featured product stock in Home "Today" | Checks the featured products' live stock every day and alerts you when they're out of stock, have variants out of stock, or fall below the threshold | Nothing to build; once a featured product is recorded and Shopify is connected, it's checked |
| Automated rule (optional) | Swaps in your own threshold and who to alert | "Alert me when available stock of the silver-gray running shoe drops below 200" |
| Results: list tables, confirmation cards | List which variants are out and which active campaigns are still promoting it; a batch confirmation card when preparing to pause | Click "Take a look" or "Prepare to pause" |
| App "Stocking list" (optional) | A list for the warehouse and purchasing to check every day | "Make a stocking list: stock for each variant of the featured products and sales over the last 7 days" |

## Build it from scratch

**Turn 1 · Connect the store**

> **Jie**: Connect Shopify. I want to look at stock.

Kumi walks Jie through connecting in the conversation; the header shows "Connecting Shopify." Shopify has no built-in read-only template, so the first time Kumi saves this connection it shows a confirmation card, "New integration "Shopify": N actions," listing each action as "Read-only." Jie clicks **Allow**, then enters the store address and access token (read-only is enough) as prompted; see [Connect Shopify](/en/data/shopify/). Once connected, the shared ontology gains stores, orders, customers, products and variants.

**Turn 2 · Take a look at where things stand**

> **Jie**: Which products are about to sell out?

A table card lists products and variants by "Low-stock variants," with the available quantity on each row; the source states that it's live stock. Stock is a "right now" number: whichever day you ask about, you get the current number.

**Turn 3 · Record this month's featured product**

> **Jie**: Note this down: November's featured product is the silver-gray running shoe, because of the ambassador's schedule and Black Friday, 11/1 to 11/30, and the campaign promoting it is BF_SilverGray_Main.

If the ontology doesn't have a "Featured this month" kind yet, Kumi first adds it to the ontology from a built-in template (the confirmation card is an ontology change list). Then it shows a confirmation card for the record, listing each field: product "silver-gray running shoe," reason, start date, end date, featured campaign. Jie clicks Allow. From then on, the record can be seen among the ontology's objects, and you can say "Change the featured product's end date."

**Turn 4 · Campaigns whose landing page isn't a product page**

> **Jie**: The campaign "BF_HomePromo" lands on the home page, but it's promoting the silver-gray running shoe too.

Kumi records it in the "Campaign featured products" lookup table. Kumi first matches campaigns to Shopify products by the product links on their landing pages, and falls back to this table for any that don't match.

**Turn 5 · Set your own alert threshold (optional)**

> **Jie**: Alert me every morning when available stock of the silver-gray running shoe drops below 200.

The automated rule's confirmation card shows the rule in one sentence, the threshold and check time you can change, and the trial-run result. Note that stock is a current number, so the trial run over the past 30 days doesn't reconstruct historical stock. Jie clicks **Start**.

**Turn 6 · The first time it fires**

A few days later, one morning, Home "Today" shows: "Featured product "silver-gray running shoe" is low: 38 available," with the source "Per the "silver-gray running shoe" record · live stock · 08:05" (in quotes is the name of the featured-product record, followed by the check time). Jie clicks **Take a look**:

> **Kumi**: The silver-gray running shoe has 38 available right now, and sizes 42 and 43 are already out of stock. There are 2 active campaigns still promoting it: BF_SilverGray_Main, BF_HomePromo…

Jie clicks **Prepare to pause**, and Kumi puts both campaigns into a batch confirmation card that says "The matching product "silver-gray running shoe" is low on stock (38 available): check the restock plan before pausing." Jie checks it and clicks Allow. If Jie's plan or permissions don't allow changing ads yet, Jie sends the list to Kobayashi in paid media, who says in Kobayashi's own conversation "Get the campaigns still promoting the silver-gray running shoe ready to pause" (see [Pause underperforming campaigns and shift budget](/en/scenarios/pause-and-budget/)).

## How it runs every day

- **Home "Today"**: every day from 08:00 (workspace time zone), it reads live stock once for featured-product records in effect today (up to 5 products), with three possible messages: "Featured product "…" is out of stock," "Featured product "…" has N variants out of stock," and "Featured product "…" is low: N available." Out of stock comes first, then low stock.
- **Stock mentioned when you ask for numbers**: when you ask "What was each campaign's ROAS last week?", if a campaign's product is out of stock or low, the answer mentions it.
- **Warnings when changing budgets or pausing**: confirmation cards for pausing, resuming or changing budgets say so if the matching product is out of stock or low (for example "keeping it running means ads for something you can't sell").
- **Featured product expiry**: once a record's end date has passed, that product is no longer checked as featured. Next month, just state the new featured product; if Kumi finds a record for the same period already exists, it asks first whether to replace it.

## What gets more accurate the longer you use it

- **The background fills out over time**: with featured products, ambassadors, seasonal themes and goals all recorded in the ontology, when you ask "Why did the silver-gray running shoe sell less this week?", Kumi explains with "sizes 42 and 43 out of stock" and "ambassador schedule starts 11/10" together, stating sources and dates. If there's no record, it says so.
- **Change once, effective for the whole team**: change the threshold from 5 to 50 units, and "Today," rules and answers all follow.
- **Cited in reviews**: in the month-end review you can ask "How much did ROAS drop during the stockout?" directly, with the definitions and featured period already in place.

## Variations

- **A store but no ad platform**: "Today" still alerts you to stockouts; with no "Prepare to pause" available, you just look at the list.
- **Several featured products**: record several at once; "Today" shows at most 2 items of the same category, at most 3 in total, and the rest appear in the "Take a look" answer.
- **Not using Shopify's stock**: upload and import the warehouse stock sheet as team-maintained data; see [Bring in the spreadsheets your team maintains](/en/scenarios/team-sheets/). The featured product stock check in Home "Today" currently reads only Shopify.
- **Stocking up for a big sale**: "Estimate how many days each variant of the featured products can still sell, based on sales over the last 14 days," then "Turn it into a stocking-list app" for purchasing to check every day.

## Permissions and plans

- Connecting Shopify and changing ontology settings need Editor or above; recording background info requires being able to edit the ontology.
- "Today" checks with each person's own permissions; Viewers' Home has no "Today."
- Pausing ads requires write access and Starter or above; see [Turn on write access](/en/data/write-permissions/).

## FAQ

<details>
<summary>I recorded a featured product, but "Today" never shows a stock alert?</summary>

Check three things first: the record's start and end dates include today; the product name matches a product in Shopify (the product's link name is the most reliable); and the Shopify connection hasn't expired. When stock is sufficient, there's simply no alert.
</details>

<details>
<summary>A campaign is clearly promoting this shoe, so why isn't it in the list?</summary>

When a campaign's landing page isn't a product page, Kumi can't tell which product it promotes. Say one sentence as in Turn 4 to record it in "Campaign featured products."
</details>

## Related

- [Background info and external signals](/en/ontology/context-signals/)
- [Home "Today"](/en/today/today/)
- [Connect Shopify](/en/data/shopify/)
- [New product launch: ambassadors, seasonal themes and ad previews](/en/scenarios/launch-with-context/)
- [Ontology: your team's shared understanding of the business](/en/philosophy/shared-understanding/)
