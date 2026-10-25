---
title: Get it right, and be able to say how it was calculated
description: Every number Kumi gives can be traced to its definition, scope, data sources and every row used in the calculation. When data comes back incomplete, Kumi says so instead of making something up.
type: philosophy
audience: both
assets: [conversation, connection]
capabilities: [C03, C05, D12]
philosophy: [everything-is-an-asset, shared-understanding]
roles: [owner, editor, member, viewer]
verified: 2026-10-25@t-trust
---

Every number Kumi gives can be traced to its **definition, scope, data sources and every row used in the calculation**. When the data didn't all come through, Kumi says so instead of handing you a number that looks complete. For example, Kobayashi asks "What was ROAS on Meta and Google Ads last week?" The metric card in the answer says "Source: ROAS (platform-reported) · Live · includes Meta, Google Ads" underneath. Open **How it's calculated** and you can see the calculation is "ROAS = conversion value (platform-reported) ÷ spend," that last week means the 7 days from 10/12 to 10/18, which time zone is used, what time the data was pulled from which two platforms, whether it all came through, and every campaign that went into the calculation.

Why go this far? Marketing decisions move real money. A number nobody can explain can't be used to change a budget, however good it looks. "Getting it right" matters more than "sounding good," and "being able to say how it was calculated" is what lets people say yes with confidence. In the [asset loop](/en/philosophy/everything-is-an-asset/), this principle decides whether an asset **can be trusted**: a number saved to the Library, referenced by others and reused by a dashboard must be checkable by anyone who sees it. Otherwise it doesn't deserve to be called an asset; it's just a screenshot people will question.

## What it looks like in Kumi

### The server calculates numbers by definition; the model doesn't do mental math

When Kumi answers a data question, it doesn't have the model read a pile of raw data and "estimate." The server calculates according to the definition published in the ontology: which fields to pull, which days, how to aggregate and how to divide all follow the definition. The model receives the calculated result, and the numbers on the card quote that result directly. With large amounts of data, Kumi splits the work by date and page and fetches in parallel; when fetching is slow, it shows what it's doing in real time, for example "Fetching data from Meta · 3 of 8 parts done" or "Meta is rate-limiting requests. Continuing in 5s."

### The source line: see at a glance how it was calculated

Every card calculated from an ontology metric has a source line at the bottom:

- "ROAS (platform-reported) · Live · includes Meta, Google Ads": platform-reported definition, pulled live from two platforms.
- "Spend · Platform-reported · Live · Meta only": Meta data only.
- Scenario definitions show the scenario's name, and data the team maintains shows "Maintained in Kumi."
- The metric name has a small pill in front of it: definitions the team has published or confirmed show "Certified," with who certified them and when on hover; while the shared ontology is still on unconfirmed default definitions, they show "Default definition."

When the period includes today or yesterday, a line of gray text is added at the end of the source line: "Platform data may still be updating." Platforms usually backfill conversion data with a delay, so the number may still change.

### "How it's calculated": definition, scope, data, plus every row

Click **How it's calculated** on the right of the source line and the bottom of the card expands. Each calculation gets its own block with three fixed lines:

- **Definition**: the calculation, for example "ROAS = conversion value (platform-reported) ÷ spend," whether it's platform-reported or first-party, and a one-line business explanation.
- **Scope**: the dates and number of days, time zone, grouping and filters. Filters are written in business language, for example "only where product name contains "silver-gray running shoe"."
- **Data**: where it came from, what time it was pulled, whether it all came through, and which source failed.

Below that are the result rows used in the calculation; ratios also list the numerator and denominator separately. The last line holds the technical IDs, and **View calculation step** scrolls to the tool step for that calculation.

![A metric card with "How it's calculated" expanded: the definition, scope and data lines, every campaign used in the calculation below, and at the bottom a line of technical details and "View calculation step"](/screenshots/en/how-calculated.webp)

Later Kobayashi asks:

> What about each campaign's ROAS for the last 7 days? Do those 7 days include today?

The answer is right in the "Scope" line: 10/18–10/24, 7 days, not including today, in the time zone the metric definition uses. That's the card in the screenshot above. Kobayashi doesn't have to ask twice.

### When data is incomplete, Kumi says so

Rate limits, timeouts and expired authorization can all leave a fetch incomplete. When that happens, the source line switches to a warning color, starts with "Incomplete," and states how much came through and how that affects the number, for example "Incomplete: only 500 rows came back, so the numbers are low." Totals say "so the numbers are low"; ratios and averages say they're calculated only from what was fetched and may differ from the full figure; and when one side of a two-period comparison is incomplete, no rise or fall is given. Kumi never papers over a failed fetch with "about" or "roughly."

### When a definition changes, old cards remember the definition they used

After the team changes the ROAS definition from v1 to v2, what about the card saved last month? Click the card's source and you open **the version used when the card was calculated**. At the top it says "This is definition v1, used when the card was calculated. The current version is v2," with **View current definition** next to it. Old conclusions never silently switch to the new calculation, and the difference between old and new is clear.

### Numbers in the answer text have to check out too

Not just the cards: numbers in the body of the answer are checked too. Business-data-like numbers (with decimals, in the hundreds or above, percentages) must have a source in the results pulled this turn or in something you said. Any that don't are flagged, and the answer says underneath "… in this answer cannot be found in the fetched results; rely on the numbers in the card and in "How it's calculated"."

### Choices made for you are out in the open

Which dates "Last 7 days" covers and which definition was picked from memory are listed in "Choices I made for you" above the answer. Click **Change** to pick another option and recalculate. See [People only handle the checkpoints and confirmations](/en/philosophy/you-decide/).

### Before release, the worst run decides

Before releasing each new version, Kumi runs a set of questions marketers really ask through real models, **running each question 3 times and judging by the worst run**: if a question makes up a number even once in 3 runs, the version doesn't ship. We don't look at the average, because the run you get might be exactly that one.

## Where people come in

Traceability matters because it lets people check and decide:

- **Check**: before taking a number into a meeting, spend ten seconds opening "How it's calculated" to see whether the scope is right.
- **Reconcile**: when Kumi's number doesn't match the ad platform, first look at the definition (platform-reported or first-party), time zone, date range and any "Incomplete" warning. See [Wrong numbers, incomplete data, two people getting different results](/en/troubleshoot/answers/).
- **Decide definitions**: choosing a definition is the team's job. Kumi just calculates accordingly and reports truthfully.

## How this differs from what you're used to

- **Unsourced numbers buried in fluent prose**: it reads professionally, but you can't find out "where did this 2.31 come from?" In Kumi, every number on a card has a source, and numbers in the text that don't check out are flagged.
- **"About" and "roughly" covering up failed fetches**: one platform didn't respond, the total quietly lost a chunk, and the conclusion is still stated with confidence. Kumi would rather say "Incomplete, so the numbers are low."
- **Change a definition and all your historical reports change**: last month's weekly report suddenly shows different numbers from back then, and nobody knows why. Kumi's cards remember the definition version they were calculated with.

## Where it sits in the loop

Traceability lets assets be **combined** and **reused**: when a sourced metric card is saved to the Library and someone else @-references it, Kumi can read its definition and scope. Numbers on a dashboard and in a conversation come from the same source, so they back each other up. Traceability also makes assets reliable **context**: when Kumi cites a past conclusion, it knows which definition and time period it used and whether the data was complete, so it doesn't treat it as a fact about this turn.

## Common questions

<details><summary>Kumi's number doesn't match Meta's ad platform. What do I check first?</summary>

Check four things in order: the definition (platform-reported or first-party), the date range (do the "Last 7 days" include today?), the time zone (does the metric definition's time zone match the one set in the ad platform?), and whether the source line says "Incomplete" or "Platform data may still be updating." All four are written in "How it's calculated," and most mismatches can be explained there.
</details>

<details><summary>What does "Platform data may still be updating" in the source line mean?</summary>

When the period includes today or yesterday, ad platforms usually keep backfilling conversion data, so the number right now may still change. Before making a decision with it, ask again in a day or two, or change the date range to days that have already finished.
</details>

## Further reading

- ["How it's calculated" and "Choices I made for you"](/en/ask/how-calculated/)
- [Interactive cards: metrics, tables, charts, comparisons, checklists and previews](/en/ask/cards/)
- [Define a metric](/en/ontology/define-metric/)
- [Wrong numbers, incomplete data, two people getting different results](/en/troubleshoot/answers/)
- [Ask about your data in one sentence](/en/ask/ask-data/)
