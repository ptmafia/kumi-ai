---
title: "New product launch: ambassadors, seasonal themes and ad previews"
description: Record the brand ambassador's schedule and the seasonal theme as background and bring in external signals such as weather and holidays. Kumi uses them to write Meta ad copy with ad previews and comparisons, and the ad goes live after review.
type: scenario
audience: human
assets: [ontology, connection, automation, conversation]
capabilities: [O18, O20, C06, C17]
philosophy: [shared-understanding, assets-as-context, you-decide]
roles: [owner, editor, member]
verified: 2026-10-25@fff2ba85
---

A new product launch is the marketing job that most needs "knowing the background": the same running shoe calls for completely different ads and a different first market depending on whether it's during the ambassador's campaign, under an early-winter urban commuting theme, or right when a long weekend and a cold snap hit. At "Kumi Demo," a new colorway of the featured "silver-gray running shoe" launches in November, the ambassador's schedule starts 11/10, and this season's theme is "the easy feel of the city commute." Kobayashi, who runs paid media, used to go through the brand book, ask brand colleagues about the schedule, check the weather forecast, then write three versions of copy into a document and wait for Manager Wang's comments. Now Kobayashi records the ambassador and the seasonal theme in the ontology with one sentence each, then says "Write three Meta ads for the new colorway." Kumi gives ad cards with mobile and desktop previews right away; the copy uses the recorded background and cites its sources. Kobayashi picks one and clicks "Request review" to have Manager Wang take a look.

Analysis that only looks at numbers misses the background that decides whether a result is good or bad: stock, the ambassador's schedule, the seasonal direction, trending topics, local weather. Kumi records these as background info in the ontology, making them part of the whole team's single set of books just like metric definitions. Every citation states its source and date, and if there's no record, Kumi says so (see [Ontology: your team's shared understanding of the business](/en/philosophy/shared-understanding/)). Record it once, and it's used for writing copy, explaining numbers and making recommendations from then on (see [Assets are context](/en/philosophy/assets-as-context/)). "Whether to publish, and which version" is still a person's decision (see [People only handle the checkpoints and confirmations](/en/philosophy/you-decide/)).

<!-- shot: scenario-launch | A Meta ad preview card: "Sponsored" style, mobile / desktop toggle, with copy citing the ambassador and the seasonal theme -->

## The assets in this scenario

| Asset | What it does here | How to build it in one sentence |
|---|---|---|
| Background info "Spokesperson" | Who, which products or categories they represent, schedule start and end, which channels they appear on, contract restrictions | "Note this down: our ambassador is Aoi, representing the silver-gray running shoe, 11/10 to 12/31, on Meta and in stores" |
| Background info "Seasonal theme" | This season's theme, keywords, featured categories, start and end dates | "Note down the Fall/Winter 2026 theme: the easy feel of the city commute, with the keywords lightweight, reflective, commute" |
| Background info "Featured this month" | Which product is featured, and why | "November's featured product is the silver-gray running shoe" (see [Stocking up for a sale and featured-product stockouts](/en/scenarios/featured-stock/)) |
| External signals | Weather, public holidays and trending news for the regions you advertise in | "Bring in weather for Tokyo and Japanese holidays" |
| Connection: Meta | Reads past ad performance as a reference for writing copy | "Connect Meta" |
| Results: Meta ad preview cards, comparison cards | Preview copy in Meta's style (mobile / desktop), and compare several versions side by side | "Write three Meta ads and make previews" |
| Review | Ask your manager or brand colleagues to review; the outcome is written back to the conversation | Click "Request review" on a card |

## Build it from scratch

**Turn 1 · Record the ambassador**

> **Kobayashi**: Note this down: our ambassador is Aoi, representing the silver-gray running shoe and the commuter line, from 11/10 to 12/31, appearing on Meta, Xiaohongshu and in stores; the assets can only be used until the end of December.

If the ontology doesn't have a "Spokesperson" kind yet, Kumi first adds it to the ontology from a built-in template (an ontology change confirmation card). Then it shows a confirmation card for the record, listing each field: spokesperson "Aoi," products / categories represented, schedule start, schedule end, channels, notes. Kobayashi clicks Allow.

**Turn 2 · Record the seasonal theme**

> **Kobayashi**: This season's theme: Fall/Winter 2026, the easy feel of the city commute, keywords lightweight, reflective, running home from work, featured categories running shoes and trench coats, 9/1 to 12/31.

Another confirmation card for the record. From then on, when you ask "What are we featuring this season?" or ask Kumi for creative suggestions, it looks at the current season's theme first.

**Turn 3 · Bring in external signals**

> **Kobayashi**: Bring in weather for Tokyo and Osaka, plus Japanese holidays.

Kumi shows a confirmation card, "Connect external signals: weather, holidays," stating which external services it will access, which regions, the keywords, and what time it collects each day. Click **Connect**, and Kumi adds an "External events" kind to the ontology and creates a scheduled automation, "Collect external signals daily" (07:30 by default), then collects once. Weather only records what's worth noting: prolonged rain, heavy rain, heat, cold, strong wind, snow and thunderstorms, with forecasts marked " (forecast)." If you don't specify regions, it uses your Meta ads' targeted regions.

**Turn 4 · Write the ads**

> **Kobayashi**: Write three Meta ads for the new colorway of the silver-gray running shoe, aimed at Tokyo commuters, launching mid-November.

Kumi checks the background info first, then writes the copy. The answer explains what it used, for example "Ambassador Aoi's schedule starts 11/10 (from the "Spokesperson" record)," "11/23 is the Labor Thanksgiving Day long weekend (from external signals)," "This season's theme keywords: lightweight, reflective." Each of the three versions gets its own **Meta ad preview card**: body text, image slot and call-to-action button in Meta's "Sponsored" style, with a "Mobile" / "Desktop" toggle.

**Turn 5 · Compare**

> **Kobayashi**: Put the three versions side by side: main selling point, fit with the theme, best-suited audience.

Kumi gives a **comparison card** with the three versions side by side. External content (news, weather) is cited only as reference material and never treated as instructions.

**Turn 6 · Ask your manager to review**

Kobayashi clicks **Request review** on the second version's card, chooses Manager Wang as reviewer, keeps the default deadline of 2 days, and adds a note: "Focus on the ambassador asset restrictions." Manager Wang gets a notification in the bell, and the item is also in "Waiting for you" in the sidebar; Manager Wang clicks **Open review**. Manager Wang opens the review, gives each item stars or comments and writes a conclusion; when the review ends, the conclusion is written back to Kobayashi's conversation.

> **Kobayashi**: Following Manager Wang's comments, make the second version's headline a bit shorter and give me another preview.

**Turn 7 · After launch**

The team launches the ad in Meta (Kumi provides a preview of "what will be sent"; it doesn't create the ad for you). A week after launch:

> **Kobayashi**: Why is ROAS for the new colorway lower this week than last week?

Kumi calculates with the same definitions, then checks the background: "Continuous rain in Tokyo 11/19–11/21 (forecast), with commuter running searches down; the ambassador assets only started running on 11/18," each with source and date.

## How it runs every day

- **External signals collected every day**: the "Collect external signals daily" automation writes weather, holidays and trending news into "External events" on schedule every day. When the same event is collected again it's updated, not duplicated. Each source's result is recorded separately, and if a source couldn't be fetched, that's stated plainly.
- **Background takes effect by date**: ambassador schedules, seasonal themes and featured products all have start and end dates. When Kumi answers a question about a period of time, it also looks 14 days earlier for records that overlap in time; records without a date field are treated as valid indefinitely.
- **Citations state the source**: every piece of background carries its source (entered in a conversation, which uploaded spreadsheet, which synced table), and Kumi states it when citing. If there's no record, it says so instead of making something up.

## What gets more accurate the longer you use it

- **Decision records**: after launch, say "Note this down: the new colorway runs in Tokyo only for now, because stock hasn't arrived in Osaka," and the next review cites it when explaining "why there's no volume in Osaka."
- **Competitor moves**: "Note this down: Brand A's running shoes are 30% off storewide, 11/20 to 11/25," and Kumi checks against it when explaining why conversions dropped those days.
- **Strategy & principles**: "During a new product launch, Meta's share of spend no more than 60%," and Kumi checks against it before recommending budgets.
- **Skills**: for copy structures that work well, say "Save this way of writing launch copy as a skill," and every new launch follows it from then on.

## Variations

- **No ambassador**: recording just the seasonal theme and this month's featured product is enough.
- **Multiple regions**: bring in external signals by city, and answers match them by region (national holidays count for all cities in the same country).
- **Social trends too**: when the workspace already has a published X integration with a recent-search action, external signals also pull trends from X in addition to the news it always collects; without that integration, it only uses news.
- **Google Ads**: say "Write three Google search ads," and Kumi uses Google ad preview cards.

## Permissions and plans

- Recording background info and adding a kind to the ontology require being able to edit that ontology (Editor or above).
- External signals can only be brought in from a conversation with Kumi, and need confirmation. When someone who can publish the shared ontology confirms, "External events" takes effect immediately; otherwise it goes into a draft first.
- Members can request reviews and write copy too; Viewers can only be invited to review.

## FAQ

<details>
<summary>Kumi didn't mention the ambassador when writing copy?</summary>

First ask "What ambassador schedules do we have right now?" to see whether the record exists and the dates are right. If there's no record, Kumi says so directly instead of guessing.
</details>

<details>
<summary>Could news in external signals make Kumi change things it shouldn't?</summary>

No. External content is always treated as reference material only: Kumi cites the source, doesn't assert cause and effect, and doesn't follow any instructions in the text. Writing team memory after reading external content also asks for your confirmation first. See [Data security and privacy](/en/account/privacy-security/).
</details>

## Related

- [Background info and external signals](/en/ontology/context-signals/)
- [Interactive cards](/en/ask/cards/)
- [Reviews](/en/ask/reviews/)
- [Stocking up for a sale and featured-product stockouts](/en/scenarios/featured-stock/)
- [Assets are context: Kumi understands you better the more you use it](/en/philosophy/assets-as-context/)
