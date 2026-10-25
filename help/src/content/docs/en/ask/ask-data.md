---
title: Ask about your data in one sentence and understand the answer
description: Ask about spend, ROAS or sales the way you'd ask a colleague. Kumi calculates it with your team's definitions, and every number shows how it was calculated.
type: how-to
audience: human
assets: [conversation]
capabilities: [C01]
roles: [owner, editor, member]
verified: 2026-10-24
---

Ask in one sentence. Kumi pulls live data, calculates the answer using your team's definitions, and shows where each number came from, how it was calculated and which choices it made for you.

:::note[Before you start]
- **Who can ask**: owners, editors and members. Viewers can only see conversations shared with them.
- **You need**: at least one data source connected (a platform or an uploaded spreadsheet). If nothing is connected yet, just ask — Kumi will walk you through connecting it.
:::

## The fastest way: say it in a conversation

Ask in the box on the home page, the way you'd ask a colleague:

> How much more did we spend on Meta last week than the week before?

> Daily ROAS for the last 7 days, broken down by campaign.

> Which products are about to run out of stock this month?

For simple questions about one metric over one period, Kumi shows the number card first and adds the explanation right after.

## Reading the answer

![The first number on the home page after Meta is connected: the source is under the card, with "How it's calculated" next to it](/screenshots/en/answer-first.webp)

- **Source**: the line at the bottom of the card shows which metric, which definition, which version and which platforms the data came from — for example "ROAS (platform-reported) · Live · Meta only".
- **How it's calculated**: opens the definition ("ROAS = conversion value ÷ spend"), the scope (dates, time zone, grouping, filters), the data (where and when it was fetched, and whether it's complete) and every row that went into the calculation.
- **Choices I made for you**: when your question leaves something open, Kumi lists its choices above the answer — such as which exact days "the last 7 days" means, or which definition it used — each with its reason. Choose **Change** to pick something else, then **Recalculate with this**.
- **Incomplete**: when a platform rate-limits or times out, the source line turns into a warning and says how much was fetched. Kumi doesn't draw conclusions from incomplete numbers.
- **Ask next**: up to 3 buttons under the answer, like "Break down by campaign", "Daily trend" or "Compare with two weeks ago". Each one sends a sentence for you.

## When a metric has two definitions

Some metrics can be calculated more than one way. ROAS, for example:

- **Platform-reported**: uses the conversion value each ad platform reports. Platforms attribute differently, so treat it as a reference.
- **First-party**: calculated from your own data, such as Shopify order revenue.

If you don't say which one you mean, Kumi asks first instead of choosing for you. The two are shown side by side and never added together. To make the whole team use one by default, see [Define a metric](/en/ontology/define-metric/).

## FAQ

<details>
<summary>Kumi says a platform "can't be queried yet".</summary>

The platform isn't connected, its authorization expired, or a setting is missing (such as which ad account to use). Follow the prompt and choose **Connect** or **Fill in**. Once it's connected, Kumi comes back to the conversation and finishes the answer. See [Connect data from a conversation](/en/data/connect-in-conversation/).
</details>

<details>
<summary>Why doesn't it match what I see in the ad platform?</summary>

Open **How it's calculated** and check the date range and time zone first: Kumi splits days by the workspace time zone, while the platform may use the ad account's time zone. Then check whether the number is platform-reported or first-party.
</details>

<details>
<summary>Does Kumi make up the numbers in its answers?</summary>

No. Every number on a card comes from a calculation result and has a source. A number that can't be traced back to its source is blocked and rewritten.
</details>

## Related articles

- [What is an ontology: teach Kumi how your business works](/en/ontology/what-is-ontology/)
- [Define a metric](/en/ontology/define-metric/)
- [Save good answers to the Library](/en/assets/library/)
