---
title: "Paid media: from reviews to budget changes"
description: Start here if you run paid media. Connect your ad platforms, find out which campaigns are making money, settle your definitions, hand daily watching and the weekly review to Kumi, and finally change budgets on a confirmation card.
type: how-to
audience: human
assets: [connection, ontology, automation, conversation, skill]
capabilities: [D02, D03, C01, O08, R02, R04, D11]
philosophy: [answer-first, proactive, one-gate]
roles: [owner, editor, member]
verified: 2026-10-25@fff2ba85
---

This is a reading path for people who run paid media. The question you answer every day is "is the money well spent?": which campaigns are making money, which are dragging things down, whether to stop them, and where to move budget. Read and work through the steps below in order. On day one you can ask for ROAS calculated from your own data, and by the end of the first week, the daily morning watch and the Monday review are handed to Kumi and you only make the call on confirmation cards. Take Kobayashi, who runs paid media at "Kumi Demo." After following this path, Kobayashi's Monday-morning review went from half a day to ten minutes of reading, and changing budgets midweek went from "change them one by one in the ad platform, then screenshot them for a report" to a single confirmation card.

The order follows from how Kumi answers first and builds later: first, connect the data and see a first number by asking a real question (see [Answer first, build later](/en/philosophy/answer-first/)); then settle your definitions, because watching and reviews both calculate with them; then hand things to automated rules and automations so Kumi comes to you (see [No need to ask](/en/philosophy/proactive/)); and only last, change ads, because that has consequences and goes through the same confirmation gate (see [Everything with consequences goes through the same gate](/en/philosophy/one-gate/)). The connections, definitions, rules and review methods each step produces are assets, and each step reuses what the previous one built.

:::note[Before you start]
- **Who it's for**: Owners and Editors can follow the whole path. Members can ask for numbers and create rules that only alert themselves and scheduled automations; for connecting data, changing definitions and changing ads, ask a colleague who's an Editor or above.
- **You need**: a Meta or Google Ads account. Changing ads requires the Starter plan or above.
:::

## Read in this order

1. **[Connect Meta Ads](/en/data/meta/)** (or [Connect Google Ads](/en/data/google-ads/))
   Without data nothing can be answered, so connect a platform first. Meta needs only a read-only token; Google Ads has no built-in read-only template, so the first time the connection is saved a confirmation card appears first. If the shared ontology is still empty and you can publish it, Kumi generates default definitions from the platform package once you're connected, and you can ask right away. You can also skip reading and just ask "How much did we spend on Meta yesterday?" and Kumi walks you through connecting in the conversation.
2. **[Ask about your data in one sentence](/en/ask/ask-data/)** and **["How it's calculated"](/en/ask/how-calculated/)**
   Learn to read the source under each card and "Choices I made for you," so you can trust a number enough to change budgets with it.
3. **[Define a metric](/en/ontology/define-metric/)**
   Do Meta purchase conversions count all channels, website only, or Pixel only? Settle it once, and the whole team and every rule and review follow it, so meetings stop being about reconciling numbers.
4. **[Daily ad watch](/en/scenarios/daily-ad-watch/)**
   This is the scenario paid media uses most. One page covers how connections, definitions, automated rules and Home "Today" fit together.
5. **[Create an automated rule with one sentence](/en/today/rules/)** and **[After a rule fires](/en/today/rule-responses/)**
   A rule's confirmation card can do a trial run over the past 30 days. When it fires, it can just alert you, ask an agent to analyze, or prepare a pause for you to confirm.
6. **[Get an ad review automatically every Monday](/en/scenarios/weekly-review/)**
   Save your review method as a skill and hand it to a scheduled automation, so the report comes out every week with the same structure and the same definitions.
7. **[Turn on write access](/en/data/write-permissions/)** and **[Pause underperforming campaigns and shift budget](/en/scenarios/pause-and-budget/)**
   When you really do need to change ads, batch confirmation, review conditions and the audit log are all covered here.
8. **[Confirmation cards and question cards](/en/ask/confirm-cards/)**
   What Allow, Edit and run, Deny and expiry each mean. Read it once and you won't click the wrong one.

## What you can do on day one

| Time | You say | You get |
|---|---|---|
| Minute 1 | "How much did we spend on Meta ads yesterday?" | Meta connected, and your first number |
| Minute 10 | "Which campaign had the lowest ROAS last week? Sort by spend" | A table card with its definition and source |
| Minute 15 | "Alert me every morning about campaigns whose ROAS stays below 1.5 for 3 days in a row" | An automated rule (click "Start" on the confirmation card) |
| Minute 20 | "Every Monday at 10:00, send me last week's ad review" | A scheduled automation (click "Create" on the confirmation card) |

## What Kumi does, what you do

| Stage | Kumi does | You do |
|---|---|---|
| Connecting platforms | Drafts the connection, makes a test call, generates default definitions | Enter a token or authorize, choose the ad account |
| Settling definitions | Drafts metrics, asks you multiple-choice questions, runs a before/after comparison | Choose definitions; publish, or ask someone who can publish |
| Watching | Checks every day, does trial runs, alerts you or prepares an action when something fires | Read the alert and decide whether to act |
| Changing ads | Prepares the objects and parameters, spells out the impact and any stock warnings | On the confirmation card, allow, change a number, or deny |

## Things you can ask

> How much more did we spend last week than the week before? Which campaign rose the most?

> List the campaigns with ROAS below 1 over the last 7 days and get them ready to pause.

> Compare ROAS (platform-reported) this month and last month by channel.

> Change the daily budget of "BF_SilverGray_Main" from 30,000 to 40,000.

> Why did ROAS drop this week?

The last one uses the background the team has recorded (this month's featured product, the ambassador's schedule, decision records, external signals) and states the source and date.

## What gets smoother the longer you use it

- Once you've said "I only look at the Japan market," Kumi records it in "About you" and looks only at Japanese accounts by default from then on.
- Click "Save to Library" on a good analysis, and next time you ask something related, Kumi looks there first.
- Pausing, resuming and changing budgets need your confirmation every time; Kumi won't stop asking just because you've approved many. When you change several at once, a single batch confirmation card means you confirm only once.

## If something goes wrong

- Numbers don't match the ad platform: [Wrong numbers, incomplete data, two people getting different results](/en/troubleshoot/answers/)
- A rule didn't alert, an automation didn't run: [Automations didn't run, rules didn't alert](/en/troubleshoot/automations/)
- A confirmation card expired, a run got stuck: [Confirmation cards expired, runs stuck](/en/troubleshoot/confirm-runs/)

## Related

- [E-commerce ops: stock, featured products and your daily "Today"](/en/roles/operations/)
- [Team leads: definitions, team and governance](/en/roles/manager/)
- [A scenario is a combination of assets](/en/scenarios/overview/)
- [No need to ask: proactive "Today" and automations](/en/philosophy/proactive/)
