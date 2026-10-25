---
title: "Define a metric (such as ROAS, net sales, repeat purchase rate)"
description: Tell Kumi in one sentence how a metric is calculated, and Kumi test-calculates it with your data for you to see. Once confirmed and published, the whole team, every automated rule and every app calculates it this way; cards show the definition, and opening the source shows which version was used.
type: how-to
audience: both
assets: [ontology]
capabilities: [O08]
philosophy: [shared-understanding, traceable-numbers, you-decide]
roles: [owner, editor]
verified: 2026-10-25@t-trust
---

A metric definition is the team's agreement on "how a metric is calculated": which data to use, what to exclude, which time zone splits the days, and which currency to use. For example, the running-shoe team settles "Net sales = total product amount of valid orders, excluding shipping and tax, and excluding test and cancelled orders." From then on, whoever asks "What were net sales last month?", Kumi fetches from Shopify according to this definition and calculates it on the server, and the bottom of the card says "Net sales · First-party · Live · Shopify only." When you're done, you have a metric with a name, a one-line definition and a version number, and the whole team, every automated rule and every app calculates it this way.

Why define it explicitly? Take ROAS: paid media looks at the conversion value the platform reports, finance looks at the money the store actually received, and the boss looks at profit after costs. None of the three numbers is wrong, but put them in one meeting and it becomes a reconciliation exercise. A definition is a decision only people can make; what Kumi can do is calculate each option with your data so you can choose by looking at the numbers (see [People only handle the checkpoints and confirmations](/en/philosophy/you-decide/)). Once settled, it becomes part of the ontology: every answer calculates by it and every card states it (see [Get it right, and be able to say how it was calculated](/en/philosophy/traceable-numbers/)). That's the team's [shared understanding](/en/philosophy/shared-understanding/).

:::note[Before you start]
- **Who can define it**: Editors can have Kumi change metrics in the shared ontology or a scenario ontology. Publishing a definition change in the shared ontology needs someone with manage permission (the workspace Owner or the shared ontology's Owner); for a scenario ontology, an Editor is enough. Everyone can view and try calculations.
- **You need**: the data the metric needs already connected (for example Shopify orders). You can also define it before connecting; the metric is marked "Can't calculate yet" with a button to go connect.
:::

## The fastest way: just ask Kumi

> Add a metric "Net sales": the product amount of valid orders, excluding shipping and tax, not counting test or cancelled orders.

> Calculate repeat purchase rate over 90 days: customers with 2 or more orders in the last 90 days ÷ customers who ordered.

> From now on, ROAS means platform-reported by default.

> "Return on ad spend" means ROAS.

> In the Promotion review scenario, net sales should subtract refunds, because returns are high during the promotion.

It's fine if you don't say everything: Kumi asks about the missing parts with a question card ("Exclude test orders?" "By order time or payment time?"), and the options show the result of each calculation using your data. For example:

> **Should net sales include shipping and tax?**
> ○ Exclude (recommended) — last month ¥1,286,400
> ○ Include — last month ¥1,402,150, ¥115,750 more in shipping and tax

Once you choose, Kumi shows an **ontology change confirmation card** with the metric to add or change and a one-line definition, for example "Net sales = total product amount of valid orders (after discounts, excluding shipping and tax)," plus which automated rules and apps it affects. For changes that take effect directly, such as only adding synonyms, the button is **Save and apply**; for new metrics or definition changes, click **Allow** to put them into a draft, which takes effect once published.

## What Kumi does, what you do

| Kumi does | You do |
|---|---|
| Breaks what you said into data fields, filters, numerator and denominator, and fills in the time zone, currency and whether it can be viewed by day / week / month | Say how it's calculated, or choose in the multiple-choice questions |
| Test-calculates each option with your recent data and puts the results in the options | Decide by looking at the numbers |
| Writes a one-line business description and adds common synonyms (such as "return on ad spend" for ROAS) | Tell Kumi what the team calls it |
| Before publishing, compares answers to the benchmark questions under the old and new definitions and writes a before/after comparison | Look at the before/after comparison and decide whether to publish |
| Bumps the version number by 1 when the definition changes; opening a card's source shows which version the card used, and lets you switch to view the current definition | — |

## By hand: view, try and publish on the Ontology page

1. Open **Workspace → Ontology**, go into the shared ontology or a scenario ontology, and switch to the **Metrics** tab. Each metric has a row with a one-line formula, such as "Average order value = order total ÷ number of orders," and a data status (Can calculate / Can't calculate yet / Integration missing / Not connected / Settings missing).
2. Click a metric to open the metric drawer:
   - **How it's calculated**: the formula; ratios list how the numerator and denominator are each calculated.
   - **Data source**, **Group by** (what it can be broken down by, such as channel or campaign), **Over time** ("Can be viewed by day, by week, by month; dates use the Asia/Shanghai time zone"), **Definition**, **Currency**, **Counterpart metric**, **AI instructions**.
3. Under **Try it**, choose the **Period** (today, yesterday, last 7 / 14 / 30 / 90 days, this week, last week, this month, last month, custom), **Segments** (count only one segment), **Group by**, **By date** (split by day / week / month) and **Compare** (no comparison / with the previous period / with the counterpart metric). For metrics changed in the draft, you can also choose **Version** (published / draft). Click **Try it**: "Calculates once, live, with this definition and your own integration credentials. Results aren't saved."
4. If the numbers don't match, go back to the conversation and say what's wrong (or click **Ask Kumi to refine** in the header), and Kumi changes it and calculates again.
5. When there are unpublished changes, the header has **Publish**. For pre-publish checks and the before/after comparison, see [Changes, reviews, publishing, versions and rollback](/en/ontology/publish-review/).

<!-- shot: ontology-metric-drawer | The metric drawer: how it's calculated, definition, the Try it area (period, grouping, compare) and the result -->

## What each option means

| Item | What it means | Default | What changes | Can you undo it? |
|---|---|---|---|---|
| **Type: simple / ratio / derived** | Simple = a sum or count of one data field (spend, number of orders); ratio = numerator ÷ denominator (ROAS, average order value); derived = calculated from other metrics | Set from what you said | Changes the calculation; version number +1 | Roll back to an old version |
| **Definition: platform-reported / first-party** | Platform-reported uses the numbers each platform reports itself, with each platform attributing differently, so it's for reference; first-party is calculated from your own data (store orders, team spreadsheets) | Ones from ad platforms are platform-reported | The card's source line is rewritten accordingly | Yes |
| **Scenario definition** | A calculation in a scenario ontology that differs from the shared ontology; the reason must be stated | Scenarios reuse the shared ontology's metrics by default | Only applies in that scenario; the card says "Promotion review definition" | Yes |
| **Filters** | Which data to exclude before calculating, such as test or cancelled orders | Platform packages already exclude test and cancelled orders | Version number +1; numbers for earlier dates are also calculated the new way | Roll back |
| **Time zone** | Which time zone splits "yesterday" and "last week" | The time zone in ontology settings | Version number +1; day boundaries shift | Roll back |
| **Currency** | Which currency amounts are interpreted in | The currency in ontology settings | Version number +1; no exchange-rate conversion | Roll back |
| **What it can be viewed by** | Which dimensions and time granularities it can be broken down by | Inferred from the data; common ones are channel, campaign and date | Adding a dimension doesn't change the version | Yes |
| **Synonyms** | Other names for this metric | Platform packages come with common names | New names are recognized right away | Automatically added ones can be undone |
| **Counterpart metric** | Another definition of the same thing, for example Conversions (platform-reported) paired with the store's order count | None | Try it can "compare with the counterpart metric," and when it can't be calculated yet you can "Use the counterpart metric" | Yes |

**When the version number goes up by 1**: "When the calculation changes (data used, filters, breakdowns, time zone, currency), publishing bumps the version by 1. Changing only the name, description, or synonyms doesn't." **Version history** at the bottom of the drawer lists each version.

## What you'll see when it's done

- A new row on the Metrics tab, or one marked **Changed**; once published, that row's version number is the new one.
- When it comes up in any conversation, the bottom of the card says "Source: Net sales · First-party · Live · Shopify only"; opening it shows this definition's description for the version the card used. When the current version has since changed, the top says "This is definition v2, used when the card was calculated. The current version is v3." by default; only after you click **View current definition** does it change to "This is the current definition v3. The card used v2."
- Automated rules and apps that use it calculate with the new definition from their next check or the next time they're opened.

## How default definitions are confirmed

Right after a platform is connected, Kumi sets up definitions by the platform's standard usage (for example, ROAS is platform-reported and dates are split by the creator's time zone), and the metric name in card source lines is marked "Default definition." Once someone who can publish the shared ontology clicks **Confirm** on Home, or **Certify as team definition** in a card's "How it's calculated," the pill changes to "Certified." Confirming only approves the definitions without changing them; to change them, have Kumi change them first and then publish. See [Platform packages and default definitions](/en/ontology/data-packs/).

## Common situations and limits

- **Platform-reported and first-party aren't added together**: each ad platform counts conversions by its own attribution rules, which differ from store orders, so Kumi shows them side by side and never adds them into a "total ROAS."
- **ROAS for campaigns calculated from store orders: works once you confirm syncing**: ROAS (first-party) assigns each order to a campaign in the same period's spend by the campaign parameter (utm_campaign) from the customer's last visit, then takes net sales ÷ spend; orders that don't match, or whose campaign name matches more than one campaign, aren't assigned to any campaign, and the card says how many, their amount and their share (so each campaign's ratio may be understated). Because it matches orders against daily ad spend one by one, both have to be synced to Kumi first. Until then it's marked "Can't calculate yet" with the reason "The data has to be synced to Kumi first"; when you ask, Kumi shows a confirmation card, and once you confirm it can be broken down by campaign, marketing initiative, channel and date. Before syncing, you can look at ROAS (platform-reported). See [Sync data to Kumi](/en/ontology/sync-to-kumi/).
- **ROAS minus refunds**: the conversion value in ROAS (platform-reported) is reported by the ad platform itself, so the store's refunds can't be subtracted from it. For the overall picture after refunds, use **MER (after refunds)** = Net sales (after refunds) ÷ total ad spend, whether or not the orders came from ads; it also sits on two kinds of data, so orders and daily ad spend have to be synced first. On the store side alone, **Refunds** and **Net sales (after refunds)** work live without syncing. The numerator of ROAS (first-party) is net sales without refunds subtracted; to see refunds by campaign, break Refunds down by campaign parameter (utm_campaign) and look at them side by side.
- **Numerator and denominator on two unrelated types**: there are two cases. If platform data is involved (for example orders ÷ spend, or site visits ÷ orders), it's marked "Can't calculate yet: the data has to be synced to Kumi first"; once you confirm syncing, each side is calculated by its dimensions and lined up by date or a shared dimension, and the ratio works. If both are team-maintained types (for example the numerator on points records and the denominator on members), syncing doesn't help, and it stays "Can't calculate yet" with the reason "the numerator and denominator are on different business objects that aren't directly linked, so they can't be lined up": create a relationship first, or count distinct people on the same type. When the two types have a direct relationship, the ratio can be calculated as is.
- **A denominator of 0**: the ratio is shown as empty, not 0 or infinity.
- **Multiple currencies**: amounts are calculated in each record's own currency; when there are several currencies, they're listed in separate rows by currency, with no combined total.
- **Platforms backfill historical data**: Meta backfills conversions for up to 28 days, so conversions and ROAS (platform-reported) for the last few days will still change; spend and clicks keep rising through the day.
- **Defining in a scenario**: a scenario can reuse the shared ontology's metrics or declare a scenario definition, but must state the reason; ones with the same name and no reason are sent back.
- **Publishing a definition change runs a before/after comparison**: the shared ontology is blocked when there are regressions; scenarios only get a warning.

## If something goes wrong

- A metric "Can't calculate yet," numbers don't match the platform admin, or two people see different numbers: see [Wrong numbers, incomplete data, two people getting different results](/en/troubleshoot/answers/).
- You don't understand the definition on a card: see ["How it's calculated" and "Choices I made for you"](/en/ask/how-calculated/).

## Related articles

- [What is an ontology](/en/ontology/what-is-ontology/)
- [Platform packages and default definitions](/en/ontology/data-packs/)
- [Changes, reviews, publishing, versions and rollback](/en/ontology/publish-review/)
- [Ask about your data in one sentence](/en/ask/ask-data/)
