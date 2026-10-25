---
title: A scenario is a combination of assets
description: Daily ad watch, the weekly review, budget changes, watching featured-product stock… every scenario is a combination of ontology, connections, automated rules or automations, results and apps. Here's the overview, the combination table and the general order for building one.
type: concept
audience: both
assets: [ontology, connection, automation, conversation, app, skill]
philosophy: [everything-is-an-asset, say-it, assets-as-context]
capabilities: [O02, O04, O18, R01, R02, R04, D02, P02, S01]
roles: [owner, editor, member]
verified: 2026-10-25@fff2ba85
---

A **scenario** is a job you need to get done again and again, every day or every week, such as "know every morning which campaigns are dragging things down," "get last week's ad review every Monday," or "stop the ads first when the featured product is about to sell out." In Kumi, a scenario isn't a feature you buy or configure separately. It's what you get by putting several **assets** together: the ontology supplies definitions, connections supply data, automated rules or automations do the watching and the scheduled work, cards and reports deliver results, and an app turns it into a tool the team opens every day. Take a DTC brand that sells running shoes: "daily ad watch" = ROAS (platform-reported) in the shared ontology + connections to Meta and Google Ads + an automated rule "alert me when ROAS stays below 1.5 for 3 days in a row" + alerts in Home "Today" and a "Prepare to pause" confirmation card + a "My campaigns" dashboard.

Why break it down like this? In the traditional way of working, a single scenario is scattered across four or five places: the definitions are in someone's spreadsheet, the data is in the ad platform, the watching depends on someone checking every day, the conclusions are in a chat history, and the dashboard is yet another system. When someone else takes over, they start from scratch. Kumi turns every piece into an asset you can keep and reuse, and each piece is built with one sentence (see [Say it, and Kumi makes it](/en/philosophy/say-it/)). More importantly, these assets in turn become Kumi's context: with the definitions, background, past conclusions and methods all in place, the next answer is more accurate and the next scenario is faster to build (see [Everything is an asset](/en/philosophy/everything-is-an-asset/) and [Assets are context](/en/philosophy/assets-as-context/)).

## The layers of a scenario

Whatever the scenario, it breaks down into the five layers below. Not every scenario uses all five, but they're almost always built from top to bottom.

| Layer | Assets used | What it does in the scenario | How to build it in one sentence |
|---|---|---|---|
| Definitions layer | Ontology: object types, metric definitions, background info (goals, featured products, ambassadors…) | Decides "how ROAS is calculated" and "which product is featured this month"; every answer follows it | "Build me a scenario ontology for ad reviews," "Note this down: November's featured product is the silver-gray running shoe" |
| Data layer | Connections: integrations, MCP connections, uploaded spreadsheets | Lets Kumi read ad, store and website data, and change it once write access is on | "Connect Meta," or just ask about a platform that isn't connected yet |
| Watching layer | Automated rules (on a condition), automations (on a schedule), Home "Today" | No need for you to ask: alerts when something fires, acts when the time comes | "Alert me when ROAS stays below 1.5 for 3 days in a row," "Send me the review every Monday at 10:00" |
| Results layer | Cards, tables, report pages, confirmation cards, reviews | Puts conclusions and next steps in front of you, and asks you to confirm anything with consequences first | "Turn this review into a one-page report and save it" |
| Tools and methods layer | Apps, skills, agents, layout | Turns the scenario into a tool the team uses every day, and saves the method | "Make a dashboard of my campaigns' weekly ROAS," "Save this review method as a skill" |

## Combination table for 8 common scenarios

This table outlines each scenario page in the Help Center. Click a scenario name to open the detailed page; each one includes a complete conversation for building it from scratch.

| Scenario | Definitions (ontology) | Data (connections) | Watching and doing (dynamic assets) | Results | Tools and methods |
|---|---|---|---|---|---|
| [Daily ad watch](/en/scenarios/daily-ad-watch/) | Shared ontology · ROAS (platform-reported) | Meta, Google Ads | Automated rule "ROAS below 1.5 for 3 days in a row" + Home "Today" | Metric cards, list tables, a "Prepare to pause" confirmation card | Dashboard app "My campaigns" |
| [Get an ad review automatically every Monday](/en/scenarios/weekly-review/) | Scenario ontology "Ad review" | Meta, Shopify | Automation "Every Monday 10:00" | Review report saved to the Library | Skill "Weekly ad report" |
| [Pause underperforming campaigns and shift budget](/en/scenarios/pause-and-budget/) | Ontology actions "Pause campaign," "Adjust daily budget" | Write access turned on | An automated rule's "prepare action" response | Batch confirmation card, audit log | Review (ask your manager to review) |
| [Stocking up for a sale and featured-product stockouts](/en/scenarios/featured-stock/) | Products and inventory, background "Featured this month" | Shopify | Featured product stock in Home "Today," automated rules | List table | App "Stocking list" |
| [New product launch](/en/scenarios/launch-with-context/) | Background "Spokesperson," "Seasonal theme" | Meta | External signals (weather, holidays) | Meta ad preview cards, comparison cards | Review |
| [Keep track of monthly goals and KPIs](/en/scenarios/kpi-progress/) | Background "Goals & KPIs" | All connected platforms | Goal progress in Home "Today," automated rules | Metric cards | Layout: goal progress first in "Today" |
| [Bring in the spreadsheets your team maintains](/en/scenarios/team-sheets/) | Scenario ontology + importing uploaded files | Uploaded spreadsheets | Consent for personal information | Table cards | Data table |
| [Watch numbers and change budgets from the AI tool you already use](/en/scenarios/from-your-ai-tool/) | The same definitions | Kumi's MCP service | Automations and automated rules created from outside | MCP responses and confirmations | Connected apps |

## The general order for building a new scenario

Scenarios that aren't in the table can be built in the same order. Each step is one sentence, and Kumi carries on in the same conversation:

1. **Start with a real question**, such as "Which campaign had the lowest ROAS last week?" If the data isn't connected yet, Kumi walks you through connecting it in this conversation and then finishes answering. If the shared ontology is still empty (or still the unconfirmed default ontology) and you can publish the shared ontology, Kumi also publishes it with the platform package's default definitions (see [Answer first, build later](/en/philosophy/answer-first/)).
2. **Settle the definitions.** Default definitions are a starting point. If the team has its own choices (for example, Meta purchase conversions count website purchases only), say "Meta purchases count website purchases only." Kumi drafts the change and shows a confirmation card, and once it's published the whole team gets answers based on it (see [Define a metric](/en/ontology/define-metric/)).
3. **Add the background.** Numbers only say "how much"; background says "is it good, and should we act?" Goals, this month's featured product, the ambassador's schedule, seasonal themes and decision records can each be noted in one sentence (see [Background info and external signals](/en/ontology/context-signals/)).
4. **Hand the watching to Kumi.** For conditions, say "Tell me when…"; for schedules, say "Every Monday at 10:00…". The confirmation card either does a trial run or states when it will next run (see [Create an automated rule with one sentence](/en/today/rules/) and [Scheduled automations](/en/today/automations/)).
5. **Keep the results.** Click "Save to Library" on good answers and cards, and turn reviews into report pages (see [Save answers as assets](/en/assets/save-answers/)).
6. **Turn it into a team tool.** For things you look at and click every day, say "Make a dashboard…" to turn it into an app; for things you want followed, say "Save this method as a skill" (see [Create an app](/en/apps/create-app/) and [Skills](/en/skills/what-are-skills/)).

## What Kumi does, what you do

| Stage | Kumi does | You do |
|---|---|---|
| Connecting data | Identifies the platform, drafts the integration, makes a test call, generates default definitions | Enter a token or authorize; with several ad accounts, pick one |
| Settling definitions | Drafts metrics, lists the multiple-choice questions to settle, runs a before/after comparison | Choose definitions, click "Publish" |
| Watching | Checks on schedule, does a trial run over the past 30 days, alerts you or prepares an action when something fires | Take a look and decide whether to act |
| Changing ads | Prepares the objects and parameters to change, and spells out the impact | On the confirmation card, allow, change a number, or deny |
| Keeping assets | Organizes things into cards, reports, apps and skills | Decide whether to save, and who to share with |

## How it makes the next scenario faster

Scenarios share assets. The ROAS definition you settled for "daily ad watch" is used directly by the "weekly review." The "Featured this month" you recorded for "featured-product stockouts" is also cited when writing ad copy for a "new product launch." Once a review's conclusion is saved to the Library, the next time you ask "Why did ROAS drop this week?", Kumi looks for the last conclusion first. So the second and third scenarios usually only need one or two new assets, rather than starting from scratch.

## Easy to mix up

- **A scenario ontology isn't a scenario.** A scenario ontology is a kind of ontology: types and definitions added on top of the shared ontology for one particular analysis (for example "Ad review" or "Singles' Day sale"). A scenario is a whole way of working; it can use just the shared ontology without building a scenario ontology.
- **A scenario isn't a template.** Kumi has no "scenario" menu or switch. The combinations you see on the pages below are ordinary assets built sentence by sentence, and each can be changed, stopped or shared on its own.
- **Counterexample**: building only a dashboard, with no definitions and no watching, isn't a complete scenario. A dashboard needs someone to look at it every day, and people don't look every day.

## Permissions and plans

Each asset in a scenario follows its own permissions: Viewers can only see results shared with them; Members can ask for numbers and create automated rules that only alert themselves; Editors and above can connect data, change the ontology, and create rules that alert others or change ads. Changing ads also requires a plan that includes writing back to ad platforms (Starter and above). For each limit, see [Plans, credits and billing](/en/account/plans-billing/).

## Next steps

- [Daily ad watch](/en/scenarios/daily-ad-watch/): the most common first scenario.
- [Get an ad review automatically every Monday](/en/scenarios/weekly-review/): hand recurring work to an automation.
- [Assets: static, dynamic, apps and capabilities](/en/assets/what-are-assets/): details on each kind of asset.
- [Everything is an asset](/en/philosophy/everything-is-an-asset/): the idea behind this way of combining.
