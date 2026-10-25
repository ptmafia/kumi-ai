---
title: "Home \"Today\": what to check and do each day"
description: Every morning Kumi goes through your data and puts up to 3 things worth your attention on the home page. One click shows the reason or prepares what needs doing.
type: how-to
audience: human
assets: [automation]
capabilities: [R01]
philosophy: [proactive]
roles: [owner, editor, member]
verified: 2026-10-24
---

No more opening several dashboards every morning. Kumi checks your data for you and puts the things most worth a look under **Today**, below the input box on the home page — up to 3, and nothing if there's nothing to see.

:::note[Before you start]
- **Who sees it**: owners, editors and members. Viewers don't have this section.
- Kumi checks with **your own permissions**, so other people's alerts and private content never show up in your Today.
- Connect at least one data source. For sharper checks, add a few automated rules — see [Create an automated rule in one sentence](/en/today/rules/).
:::

## The fastest way: say it in a conversation

> Anything I should look at today?

Kumi answers from the same results shown on the home page (same definitions, same sentences, in seconds), then goes deeper if you need it.

## What appears under Today

![The home page: "Today" sits under the input box — one conclusion per item, a source line and one or two buttons](/screenshots/en/home.webp)

Each item is a one-sentence conclusion with the number up front, and a line underneath with its source (your alert, which record, when it was checked). There are six kinds:

| Kind | When it appears |
|---|---|
| **Connections to re-authorize** | A platform's authorization expired or data can't be fetched |
| **Featured product stock** | A featured product the team recorded is out of stock or running low |
| **Rule alerts** | An automated rule you created, or one that alerts you, fired in the last 24 hours |
| **Waiting on you** | A review or a prepared action is waiting for you, or one of your automations stopped |
| **Goal progress** | A goal or KPI is behind, ahead or reached |
| **Metric changes** | A key metric yesterday differs clearly from its 7-day average |

They all come from fixed checks — not topics Kumi makes up — and every number in the sentence can be traced to the check's result.

## Steps: handle an item

1. Read the conclusion. When a rule matched many items, choose **See the list** to see exactly which ones.
2. Choose a button on the right:
   - **Take a look**: opens a conversation with the answer, using the same numbers as the home page.
   - **See why**, **See what to adjust**: sends the question to Kumi to analyze.
   - **Prepare to pause**: shows one confirmation card with every campaign on the list ready to pause. You allow it once (and can untick some first).
   - **Review and confirm**, **Review**, **Re-authorize**: open the relevant page.
3. Not interested: choose **×** on the item, then **Hide for today** or **Stop showing "X"**. You can undo from the notice.

## Adjust Today

- **Turn each kind on or off**: **Workspace settings → Personalization → Home "Today"**. Here you can also choose **Show daily again** for kinds that were slowed down.
- **Automatic slow-down**: if you skip a kind several times in a row, Kumi shows it every 3 days, then every 7 days. Opening it once brings it back to daily.
- **Change the order**: tell Kumi "put things waiting for me first on the home page". See [Layout: team default and personal changes](/en/ui/ui-config/).

## FAQ

<details>
<summary>Today is always empty.</summary>

When nothing is worth your attention it says "All clear today" or doesn't show at all. Kumi does a full check every morning from 08:00 and updates every hour after that. If you just connected data, refresh in a little while.
</details>

<details>
<summary>A line says some data wasn't fetched this time.</summary>

The platform was too slow, had too many requests, or its authorization expired. Kumi tries again at the next hour, and it doesn't draw conclusions from data it couldn't fetch. Open the line to see the reason.
</details>

## Related articles

- [Create an automated rule in one sentence](/en/today/rules/)
- [Confirmation cards: when Kumi asks, how to edit, how to undo](/en/ask/confirm-cards/)
- [Connect Shopify](/en/data/shopify/)
