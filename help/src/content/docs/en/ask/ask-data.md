---
title: Ask about your data in one sentence, and understand the definitions and evidence in the answer
description: Ask about spend, ROAS or sales the way you normally talk. Kumi pulls live data with your team's definitions, calculates it for you, and every number can be opened to see how it was calculated.
type: how-to
audience: human
assets: [conversation, ontology, connection]
capabilities: [C01]
philosophy: [answer-first, traceable-numbers]
roles: [owner, editor, member]
verified: 2026-10-25@t-trust
---

Asking about your data means asking for a business number in an ordinary sentence. Kumi pulls live data with the definitions your team has settled, calculates it on the server, and gives it to you as a metric card or table, stating where the number came from, how it was calculated and which choices it made for you. For example, Zhou, who runs paid media, asks on Home "What was Meta's ROAS last week?" A few seconds later there's a metric card: ROAS 2.31, with a source line underneath, "ROAS (platform-reported) · Live · Meta only," and below that three follow-up buttons: "Break down by campaign," "Daily trend" and "Compare with the week before last."

Asking about your data is where you and Kumi start building assets together: the numbers you get can be saved to the Library or turned into automated rules or dashboards, and the definitions they use come from the team's ontology. Kumi answers first and builds later: you can ask even if a platform isn't connected yet, whatever's missing gets filled in in this conversation, and the connection and ontology added along the way become team assets (see [Answer first, build later](/en/philosophy/answer-first/)). Every number can be traced to its definition, scope and every row used in the calculation, and when data comes back incomplete, Kumi says so instead of making something up (see [Get it right, and be able to say how it was calculated](/en/philosophy/traceable-numbers/)). After reading this, you'll be able to ask for your first number and understand every note in the answer.

:::note[Before you start]
- **Who can ask**: Owners, Editors and Members. Viewers can only see conversations shared with them and can't ask questions.
- **You need**: at least one data source (a connected platform, or an uploaded spreadsheet). You can also ask before anything is connected, and Kumi will walk you through connecting.
- **Plans**: asking about data isn't limited by plan. Answers using Kumi models use credits according to usage; when credits run out, new questions can't be sent for the time being. See [Plans and billing](/en/account/plans-billing/).
:::

## The fastest way: just ask Kumi

In the input box on Home or in a conversation, ask the way you'd ask a colleague. Any of these work:

> What was Meta's ROAS last week?

> How many pairs of the silver-gray running shoe did we sell on Shopify this month?

> Daily spend over the last 7 days, broken down by campaign.

> Compare Google Ads and Meta spend and conversion value during the Singles' Day warm-up (11/1–11/10).

> Which products are about to sell out this month?

When you ask for just one metric over one time period (with at most one filter, such as "Meta's spend"), and only one metric in the team's definitions matches, Kumi shows the metric card first and adds the written explanation afterwards. For more complex questions, Kumi pulls the data first, then shows a table or chart.

A complete exchange looks roughly like this:

> **Zhou**: What was Meta's ROAS last week?
>
> **Kumi**: (work card "Fetching data from Meta · 3 of 7 parts done")
>
> (metric card) **ROAS · Meta**　2.31　vs. 2.58 the week before last, down 10.5%
> Source: ROAS (platform-reported) · Live · Meta only
>
> Last week (10/13–10/19), Meta's ROAS was 2.31, 10.5% lower than the week before last…
>
> Ask next: **Break down by campaign**　**Daily trend**　**Compare with the week before last**

## What Kumi does, what you do

| Stage | Kumi does | You do |
|---|---|---|
| Understanding the question | Identifies the metric (it knows "return on ad spend" means ROAS), the time ("last week" becomes specific dates), the platform and filters | Ask in your own words |
| Choosing a definition | Uses the only definition directly if there's one; shows a question card if there are several | Pick one in the question card |
| Fetching | Pulls live from the platform, in parts when there's a lot of data, and waits and retries automatically when rate-limited | Nothing |
| Calculating | The server calculates according to the definition, not the model doing mental math; every number on a card is checked against its source | Nothing |
| Explaining | Writes out the source, the choices made for you, and anything that's incomplete | If something looks off, click "How it's calculated" or "Change" |
| Filling gaps | Walks you through connecting in the conversation when a platform isn't connected | Authorize or enter credentials |

## Understanding every part of the answer

![The first number on Home after connecting Meta: the source is written under the card, with "How it's calculated" next to it](/screenshots/en/answer-first.webp)

| What you see | What it means | What you can do |
|---|---|---|
| Work card "Fetching data from Meta · 3 of 8 parts done" | There's a lot of data, being fetched in parts | Wait a moment; the card updates in real time |
| "Meta is rate-limiting requests. Continuing in 20s" | The platform asked Kumi to slow down; Kumi waits and then carries on automatically | No need to ask again |
| The arrow and percentage on a metric card | The change versus the comparison period; the color depends on whether "up is good or down is good" for this metric | — |
| "Incomplete, change not shown" | One period's data didn't fully come through, so it isn't used to compare | Ask again later, or click "How it's calculated" to see which days are missing |
| "Source: ROAS (platform-reported) · Live · Meta only" at the bottom of the card | Which metric and definition were used, and which platform the data was pulled live from | Hover to see the definition in one line; click to open the metric definition |
| "Platform data may still be updating" at the end of the source line | The period you asked about includes today or yesterday, and the platform's numbers may still change | Ask again in a few hours |
| The source line in a warning color, saying "Incomplete" | The fetch was cut off or timed out, and the numbers may be low | Click "How it's calculated" to see how much came through |
| "How it's calculated" | Expands the definition, scope and data lines, and the rows used in the calculation | See ["How it's calculated" and "Choices I made for you"](/en/ask/how-calculated/) |
| "Choices I made for you" above the answer | Where you weren't specific, Kumi chose for you; each item states the basis | Click **Change** to choose something else, then **Recalculate with this** |
| "Used:" above the answer (under the byline) | Whether this used the shared ontology or a scenario ontology, queried data, and which memories it used | Click to see the specifics |
| "Ask next" | Up to 3 next steps, such as "Break down by campaign" or "Compare with target" | Click one to send it as your next message |

The source line is written in a fixed order: the metric name; the definition (if the metric name already includes it, as in "ROAS (platform-reported)," it isn't repeated); "Segment: High-potential campaigns" (only when just one segment was counted); and finally where the data came from: "Live · Meta only" or "Live · includes Meta, Google Ads" for live data, and "Maintained in Kumi" for data the team maintains. For example: "ROAS (platform-reported) · Segment: High-potential campaigns · Live · Meta only."

In front of the metric name is a small pill telling you whether this is a definition the team has agreed on: **✓ Certified** (green; the hover reads "Certified as the team definition by Wang Xiaoming on 10/20"), or **◌ Default definition** (a warm dashed outline; the hover reads "Uses the data pack's standard formula; the team hasn't confirmed it yet"). Someone who can publish the shared ontology can click **Certify as team definition** right in "How it's calculated"; see ["How it's calculated" and "Choices I made for you"](/en/ask/how-calculated/).

Cards don't show the definition's version number. Version numbers appear in three places: step names on the work card (for example "Calculated ROAS (platform-reported v1)"), the technical details at the very bottom of "How it's calculated," and the metric's drawer in the ontology. When a definition's calculation changes (formula, filters, attribution, time zone, currency and so on), the version number goes up by 1 when published; changing only the name, description or format doesn't.

## When a metric has more than one calculation

The same thing can have several calculations in the ontology, called a "definition family." Take ROAS: after you connect Meta and Google Ads, ROAS in the default ontology has only the **platform-reported** definition (using the conversion value the ad platform itself reports, with each platform attributing differently), so Kumi uses it directly without asking. Only after your team adds a **first-party** definition to the ontology (for example, ROAS based on Shopify paid amounts) are there two.

When there are two or more, you didn't say which, you haven't chosen in this conversation, the team hasn't settled on one, and your personal memory has no preference, Kumi first shows a question card asking which definition to use (single choice, with a one-line description of each) rather than choosing for you. If you click **Skip and let Kumi decide**, it uses the default definition (platform-reported, if there is one), the answer states which one was used and that you didn't specify, and "Choices I made for you" above the answer lists it too. You can also simply say which definition to use in your question. To make the whole team default to one calculation from now on, see [Define a metric](/en/ontology/define-metric/).

## When the data isn't connected yet

When you ask about a platform that isn't connected, Kumi doesn't just reply "Please go to the settings page and connect first." Under the answer you'll see "Meta data isn't connected yet," with **Connect Meta** and **Upload a spreadsheet** next to it:

1. Click **Connect Meta** (or just say "Connect Meta"), and Kumi walks you through authorizing and choosing an ad account in this conversation.
2. Once connected, Kumi goes back to your original question and answers it.
3. If the shared ontology is still empty, or still the default ontology nobody has confirmed, and you have permission to publish ontologies, Kumi adds this platform's objects and metrics to the shared ontology from its platform package, using default definitions. In the answer's source line, the metric name is marked "Default definition," and you can certify, change and review them as usual afterwards.

If you'd rather not connect the platform, you can **Upload a spreadsheet**, and Kumi answers from the spreadsheet. For details, see [Connect data in conversation](/en/data/connect-in-conversation/).

## Common situations and limits

- **Dates are split by the time zone set on the ontology or metric**: "last week" and "yesterday" are converted into specific dates using the time zone set on the ontology or metric, and "Choices I made for you" states the time zone used and where it came from (for example "time zone in ontology settings"). The ad platform may use the ad account's time zone, so the day boundaries on the two sides can differ by a few hours.
- **This week and this month only count up to today**: when you ask about "this month," the days that haven't happened yet aren't counted, and the answer says so.
- **Asking again shortly afterwards reuses the data just fetched**: if you ask about the same range within a few minutes, "How it's calculated" says "fetched 30 seconds ago," and the platform isn't called again.
- **Asking about a metric the ontology doesn't have**: Kumi explains that it can't calculate it yet and records the question in the ontology's suggestions; see [An ontology that learns as you use it](/en/ontology/drift-improve/).
- **Numbers in the answer don't match the card**: Kumi checks the numbers in the body text; for any it can't find a source for, the answer says underneath "… in this answer cannot be found in the fetched results; rely on the numbers in the card and in "How it's calculated"."
- **Multiple currencies**: when a metric includes several currencies, it's calculated separately by currency, with no total, and this is stated under the source.

## If something goes wrong

If numbers don't match the ad platform, can't be calculated, or are slow to fetch, see [Troubleshooting answers and numbers](/en/troubleshoot/answers/); if a platform won't connect, see [Troubleshooting connections](/en/troubleshoot/connections/).

## Related articles

- ["How it's calculated" and "Choices I made for you"](/en/ask/how-calculated/)
- [Interactive cards: metrics, tables, charts, comparisons, checklists, ad and email previews](/en/ask/cards/)
- [What is an ontology: helping Kumi understand your business](/en/ontology/what-is-ontology/)
- [Save answers, cards and pages as assets](/en/assets/save-answers/)
