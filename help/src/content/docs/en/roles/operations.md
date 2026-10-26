---
title: "E-commerce ops: stock, featured products and your daily \"Today\""
description: Start here if you run a store and its day-to-day operations. Connect Shopify, note down this month's featured product, let Kumi check live stock and sales for you every day, and have anything that needs your decision put in "Waiting for you."
type: how-to
audience: human
assets: [connection, ontology, automation, conversation, file, app]
capabilities: [D05, O18, O19, R01, R09, L02]
philosophy: [proactive, shared-understanding, you-decide]
roles: [owner, editor, member]
verified: 2026-10-25@fff2ba85
---

This is a reading path for e-commerce operations. What you need isn't more reports; it's knowing what to deal with as soon as you open Kumi each day: which featured product is about to sell out, whether yesterday's sales were unusual, what's waiting for your decision. Work through the steps below in order, and every morning when you open Kumi's Home, "Today" under the input box is your to-do list: at most 3 items, each with one sentence of conclusion, one line of source and one or two buttons. Take Jie, who works in operations at "Kumi Demo." Jie connected Shopify and said "The featured product for November is the silver-gray running shoe." One morning in the second week, the first item in "Today" was "Featured product "silver-gray running shoe" is low: 38 available," a full day earlier than Jie used to spot it from the exported stock sheet.

The order is: connect the store first and ask a few everyday questions to confirm Kumi calculates correctly (see [Answer first, build later](/en/philosophy/answer-first/)); then record background that only lives in the team's heads, such as "this month's featured product" and "goals," in the ontology, because "is it good, and should we act?" depends on them (see [Ontology: your team's shared understanding of the business](/en/philosophy/shared-understanding/)); finally, hand proactive alerts to Home "Today" and automated rules (see [No need to ask](/en/philosophy/proactive/)). When you really need to stop ads or change something, you make the call on a confirmation card (see [People only handle the checkpoints and confirmations](/en/philosophy/you-decide/)).

:::note[Before you start]
- **Who it's for**: Owners and Editors can follow the whole path. Members can ask for numbers, look at "Today" and create rules that only alert themselves; for connecting the store and recording background, ask a colleague who's an Editor or above.
- **You need**: an access token for your Shopify store (read-only is enough).
:::

## Read in this order

1. **[Connect Shopify](/en/data/shopify/)**
   Everything starts with connecting your store: orders, customers, products, variants and live inventory, all connected at once. Then you can ask "How much did we sell last week?" or "Which products are about to sell out?" Shopify has no built-in read-only template, so the first time the connection is saved, Kumi shows a confirmation card first.
2. **[Ask about your data in one sentence](/en/ask/ask-data/)**
   Learn to read the source under each number (metric and definition, where the data comes from), and click "How it's calculated" to see the exact calculation. Remember that stock is a "right now" number, while sales are calculated for the period you asked about.
3. **[Home "Today"](/en/today/today/)**
   This is your daily starting point. After reading it you'll know which checks it picks from, how it sorts them, and how "Hide for today" and "Stop showing this kind" work.
4. **[Stocking up for a sale and featured-product stockouts](/en/scenarios/featured-stock/)**
   This is the most important scenario for operations: record this month's featured product, Kumi checks it against live stock every day, and when it's about to sell out, Kumi can get the campaigns still promoting it ready to pause.
5. **[Background info and external signals](/en/ontology/context-signals/)**
   Besides featured products, you can record goals, seasonal themes, competitor moves and decision records. Kumi cites them, with sources, when it explains "why sales are down."
6. **[Create an automated rule with one sentence](/en/today/rules/)**
   "Today" picks only the 3 most important items. Turn your own alert thresholds (for example "fewer than 200 silver-gray running shoes available") into rules.
7. **[Notifications and "Waiting for you"](/en/today/notifications/)**
   Everything that needs your call (confirmations and questions waiting for you in your own conversations, actions prepared by automated rules, reviews others ask you for) is on the "Waiting for you" page in the sidebar, each with Kumi's recommendation and the reason, and one click decides; the top line of Home "Today" tells you how many there are and which is most urgent.
8. **[Bring in the spreadsheets your team maintains](/en/scenarios/team-sheets/)**
   Data that lives only in spreadsheets, such as offline sales, warehouse sheets and creator partnerships: ask about it as an attachment first, and import the ones you use often into the ontology.

## What you can do in the first week

| When | You say | You get |
|---|---|---|
| Day one | "How much did we sell last week, and what was the average order value? How does it compare with the week before?" | Metric cards with sources |
| Day one | "Which products are about to sell out?" | A table card sorted by the number of low-stock variants |
| Day one | "Note this down: November's featured product is the silver-gray running shoe, 11/1 to 11/30" | A "Featured this month" record |
| From day two | Nothing at all | Featured product stock, goal progress and metric changes in Home "Today" |
| Before a big sale | "Make a stocking list: stock for each variant of the featured products and sales over the last 7 days" | An app the team uses every day |

## What Kumi does, what you do

| Stage | Kumi does | You do |
|---|---|---|
| Every morning | From 08:00, checks live stock, sales and goals, and puts at most 3 items in "Today" | Take a look; click "Take a look" or "Hide for today" |
| Featured product running out | Finds the campaigns still promoting the product and prepares a confirmation card to pause them | Check the list; allow, untick some, or deny |
| Recording background | Drafts "Featured this month" and "Goals & KPIs" records from built-in templates, listing each field on the confirmation card | Check the dates and product names, then click Allow |
| Importing a spreadsheet | Matches fields, checks for personal information, shows a preview | Check the field mapping; if there's personal information, ask the Owner to consent |

## Things you can ask

> How many new customers did we get last week? What share were repeat customers?

> Why was yesterday's order amount so much lower than the 7-day average?

> Which sizes of the silver-gray running shoe are out of stock? Which of the ads still running are promoting it?

> Look at this offline store sales sheet together with Shopify. Which store sold best this month?

## What gets smoother the longer you use it

- Change the low-stock threshold once to suit your business ("count low stock as 50 units"), and "Today," rules and answers all follow.
- "Save to Library" the analyses you use often, or turn them into an app pinned in the "Workspace" menu.
- "Today" alerts you haven't opened several times in a row automatically show less often; categories you've clicked don't.

## If something goes wrong

- Stock or sales don't match the store admin: [Wrong numbers, incomplete data](/en/troubleshoot/answers/)
- Shopify authorization expired: [Can't connect, authorization expired, can't see data](/en/troubleshoot/connections/)

## Related

- [Paid media: from reviews to budget changes](/en/roles/marketing/)
- [Team leads: definitions, team and governance](/en/roles/manager/)
- [Keep track of monthly goals and KPIs](/en/scenarios/kpi-progress/)
- [No need to ask: proactive "Today" and automations](/en/philosophy/proactive/)
