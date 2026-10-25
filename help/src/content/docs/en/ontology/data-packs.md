---
title: "Platform packages and default definitions: connect and ask"
description: "Kumi provides and maintains platform packages for Meta, Google Ads, Shopify, GA4 and Ptengine: connect a platform and you automatically get object types, metrics and default definitions, so you can ask right away. Only once someone who can publish the shared ontology confirms them do the default definitions become the team's."
type: concept
audience: both
assets: [ontology, connection]
capabilities: [O04]
philosophy: [answer-first, shared-understanding]
roles: [owner, editor]
verified: 2026-10-25@t-trust
---

A platform package is a definition Kumi provides in advance for a common marketing platform, describing "how to read this platform": which objects it has (ad account, campaign, daily ad spend), what each field means, how metrics are calculated by the platform's standard usage (spend, click-through rate, ROAS (platform-reported)), and the pitfalls when fetching data (Meta backfills conversions for up to 28 days; Shopify can only read the last 60 days of orders by default). For example, when the running-shoe team connects Meta on day one, without defining anything, Kumi generates and publishes a shared ontology from the Meta platform package, and Home immediately shows "Meta connected — ask away" and yesterday's spend.

Why have it? The most laborious part of building an ontology isn't thinking through the business; it's matching each platform's API, fields, units and time zones one by one. Every team has to do it, and redo it whenever a platform changes. Platform packages turn this into an asset Kumi maintains over time, ready for you to use. It embodies [Answer first, build later](/en/philosophy/answer-first/): the first time you use Kumi, you don't have to go through the 5-step ontology build first; connect and you can ask. Definitions are set up by the platform's standard usage and marked "Default definition," and only count as the team's once someone who can make the call confirms them. Kumi never pretends definitions have been approved by anyone. In the asset loop, the platform package is the starting point of the shared ontology: the objects and metrics it produces are referenced by your scenario ontologies, watched by automated rules and read by apps (see [Ontology: your team's shared understanding of the business](/en/philosophy/shared-understanding/)).

## What each platform brings

| Platform | Object types | Main metrics | Settings to fill in or choose |
|---|---|---|---|
| **Meta** | Ad account, Campaign, Daily ad spend, Campaign landing page | Spend, Impressions, Clicks, Click-through rate, Cost per click, Conversions (platform-reported), Conversion value (platform-reported), ROAS (platform-reported), Cost per conversion (platform-reported) | Meta ad account (choose from the accounts you can see); Meta purchase conversion type (all-channel purchases by default); Meta ad account currency (optional) |
| **Google Ads** | Ad account, Campaign, Daily ad spend (merged with Meta into one set of types) | Same as above; both platforms' numbers go into the same "Campaign," distinguished by channel | Google Ads customer account (10 digits, chosen from the accounts you can access) |
| **Shopify** | Store, Order, Customer, Product, Product variant | Orders, Order total, Average order value, First orders, New customers, Returning customers, New customer repeat rate, Available stock, Out-of-stock variants, Low-stock variants | Low stock threshold (5 by default) |
| **Ptengine** | Daily site traffic, Daily traffic by source, Daily traffic by campaign (UTM), Daily landing page sessions, Daily leads / conversions, Campaign parameter (UTM) | Site sessions, Site visitors, Site pageviews, Site bounce rate, Average session duration, Sessions by source, Campaign sessions, Landing page sessions, Leads | Ptengine site; lead / conversion goal |
| **GA4** | Daily sessions, Daily landing page sessions | Sessions, Engagement rate, Key events, Key event rate, Landing page sessions, Landing page key event rate | GA4 property ID |

A few notes:

- **The two ad platforms merge into one set**. The Meta and Google Ads packages produce types with the same name and shape, so after merging there's just one "Campaign" with two sources. That's why "How much did each channel spend last week?" can be answered side by side in one go.
- **Numbers reported by the platform are marked "Platform-reported"**. Ad platforms' conversions and ROAS are self-reported by each platform under its own attribution rules, so adding several platforms together comes out higher than the store's actual orders. The ontology carries an AI instruction reminding Kumi to say "Platform-reported" when answering. Numbers calculated from store orders are "First-party," and the two are shown side by side, never added together.
- **Only valid orders count**. Shopify order counts and sales exclude test orders and cancelled orders; refunded amounts aren't subtracted, so ask about refunds separately.
- **Stock is a current number**. Available stock and out-of-stock variants are fetched live from Shopify's current numbers, not by date; "Were we out of stock last week?" can only be answered with the current situation, stating the fetch time.
- **Website analytics uses Ptengine by default**. The marketing starter template uses Ptengine for website traffic; the GA4 package is kept for building from scratch. Ptengine goes through its official MCP server, authorized once by the workspace Owner signing in. When both are connected, Kumi also adds cross-platform relationships (landing page sessions → Shopify products, Meta campaign landing pages → campaign parameters).
- **Actions are in the package too**. The two ad platform packages come with three actions: Pause campaign, Resume campaign, Adjust daily budget. They're read-only by default; to change settings on the platform, first turn on write access for the integration (see [Actions: let Kumi change ad platforms](/en/ontology/actions/)).

## What happens after you connect a platform

1. **You connect a platform**: say "Connect Meta for me" in a conversation, or connect it under **Connections → Integrations** (see [Connect data in conversation: connect what's missing](/en/data/connect-in-conversation/)). Once credentials are entered or authorization is complete, Kumi makes one test call and, if it passes, publishes the integration.
2. **Kumi generates the default ontology**: if the shared ontology is still empty (or is still the unconfirmed default ontology) and the person who triggered it can publish the shared ontology, Kumi merges the packages of every connected platform into one shared ontology and publishes it directly, with this version labeled "Default definition" in the version history. The time zone comes from the creator, and the currency from what the platform returns.
3. **What can be chosen automatically is chosen automatically**: when there's only one candidate Meta ad account or Ptengine site, it's used directly; when there are several, the candidates are listed on the integration card on Home or in the conversation, and you click one before it generates. If no candidates can be listed, you can enter the ID by hand; Kumi checks the format first, then makes one read-only test call to verify, and if it fails, writes the reason under the input box.
4. **Home gives you your first number**: "Meta connected — ask away" + the first number card (yesterday's spend, compared with the day before) + 2–3 follow-up questions + two definitions to settle, with "Once confirmed, the whole team uses them."
5. **Cards are marked "Default definition"**: until someone confirms, the metric name in every card's source line has a "Default definition" pill in front of it, and the hover reads "Uses the data pack's standard formula; the team hasn't confirmed it yet."

When it can't generate, the reason isn't swallowed: Home and the integration card say "Meta isn't ready for questions yet: …" with a button, for example when the integration is still a draft, a needed action is missing, or a setting that can't be chosen from the platform is still needed.

<!-- shot: answer-first | Home: Meta connected — ask away; the first number card and the default definitions to confirm -->

## Confirm the default definitions

Default definitions are set up "by the platform's standard usage": ROAS is platform-reported, dates are split by the creator's time zone, and Meta purchase conversions count all-channel purchases. They're usable, but they aren't the team's decision yet.

- **Who confirms**: someone who can publish the shared ontology (the workspace Owner, or the shared ontology's Owner).
- **Where to confirm**: click **Confirm** on the definitions note on Home, or expand "How it's calculated" on any card marked "Default definition" and click **Certify as team definition** in the "Certification" line (all default definitions in the shared ontology are certified together). Publishing a version of the shared ontology as usual later also counts as confirming.
- **What confirming changes**: it only changes the definitions' status from "default" to "confirmed," without changing any definition. Whoever confirms, and when, becomes these definitions' certification: cards calculated both before and after show "Certified," with who certified it and the date.
- **To change a definition**: don't confirm right away; click **Have Kumi refine the ontology** (or the entry with the same name under a number card), and say in the conversation how you want it changed, for example "Count Meta purchase conversions as website purchases." The change goes through a confirmation card, review and publishing as usual.

## What Kumi does for you, what you do

| Kumi does | You do |
|---|---|
| Recognizes which platform you connected (by the API address and actions, not the name you gave the integration) | Connect the platform: enter credentials or sign in to authorize |
| Generates object types, relationships, metrics and AI instructions from the package, each with business descriptions in three languages | Choose one when there are several ad accounts or sites |
| Handles pagination, splitting by date, unit conversion (for example converting Google Ads amounts back from millionths, converting Meta budgets by the account's currency), and rate-limit backoff | Confirm the default definitions, or have Kumi change them to the team's |
| Checks packages against the platforms' official documentation at least once a quarter and updates them when platforms change; when merging into your existing shared ontology, only adds and never deletes, with changes going through review | Handle the changes from platform updates in "Pending" |

## Build it with one sentence

You don't have to apply a package by hand; one sentence is enough:

> Connect Meta for me, and once it's connected let me ask about yesterday's spend.

> Add Google Ads to the ontology too.

> Count Meta purchase conversions as website purchases, not all channels.

> Change the low stock threshold to 10 units.

> Start from the marketing starter template. We're in e-commerce.

The first connects the platform and then generates the default ontology; the others show a confirmation card spelling out which types and metrics will be added, or which numbers changing a setting will affect (for example "Meta conversions, conversion value and ROAS (platform-reported) are all counted the new way, including past numbers").

## Apply to an existing shared ontology

Packages aren't only used the first time. In each of these cases, a package is merged into the shared ontology:

- **Starting with the marketing starter template**: on the Ontology page, **⋯ → Start with a marketing starter template**, choose the DTC e-commerce or B2B template, and check each platform's connection status (Connected / No integration / Integration is a draft / Setup incomplete / Not connected / Settings missing), with a one-step button next to each. After starting it's a draft, published once checked. Anything already in the shared ontology isn't changed; only what's missing is filled in. See [Build an ontology in conversation](/en/ontology/build-in-conversation/).
- **Connecting another platform later**: the "Data connections" list on the overview says "Add Shopify to the ontology to answer," along with which more benchmark questions can be answered once it's connected.
- **In a conversation**: "Add Google Ads to the ontology too."

Merging only adds and never deletes; sources that come with the package itself are replaced by the new version. Kumi never automatically generates a default ontology over a shared ontology that has been confirmed, or that someone has built and published.

## How it becomes part of your scenarios

Packages provide the "platform layer" of the shared ontology, and almost every marketing scenario starts from it:

- [Daily ad watch](/en/scenarios/daily-ad-watch/) uses campaigns, daily ad spend and ROAS (platform-reported), plus the pause and budget actions;
- [Stocking up for a sale and featured-product stockouts](/en/scenarios/featured-stock/) uses Shopify's products, variants and available stock;
- [The weekly review](/en/scenarios/weekly-review/) references these types in a scenario ontology and adds its own marketing initiatives and goals.

## How it helps Kumi understand you better next time

The package is a starting point, and it fits your team more closely the more you use it:

- Once you settle "Count Meta purchase conversions as website purchases," it becomes the team's definition, replacing the default one;
- When a platform adds a new field (for example a new Meta metric), the daily "Check for changes" finds it, and purely new additions are added to the ontology automatically;
- Trigger-based AI instructions that come with packages (for example "stock is a current number") only remind Kumi when related words come up, without getting in the way of other answers.

## Easy to mix up

- **A package isn't an integration**. The integration connects to the platform and makes calls with your credentials; the package reads the results of those calls as objects and metrics in the ontology. Packages don't create integrations or touch credentials.
- **A default definition isn't a wrong definition**. It's the platform's standard usage and safe to look at; the team just hasn't made the call yet. Counterexample: reading "Default definition" as "temporary data" and not daring to use it. The numbers are right; the label only tells you this calculation hasn't been approved by the team yet.
- **Platforms without a package work too**. TikTok, Xiaohongshu, LINE Ads, an internal CRM and the like have no prebuilt package; Kumi helps you connect them in a conversation, then grows objects and metrics from the data ("build from scratch").

## Permissions and limits

- Generating the default ontology automatically requires that the shared ontology is still empty (or still the unconfirmed default ontology), and that the person who triggered it can publish the shared ontology; after an Editor connects a platform, it waits until someone who can publish opens Home or asks for numbers.
- Kumi doesn't touch a shared ontology someone is halfway through building, or one someone has built and published.
- Connecting Ptengine needs the workspace Owner to authorize the MCP connection; Editors can connect Meta, Google Ads and Shopify.
- The default ontology doesn't create benchmark questions or scenarios; for those, use the marketing starter template or build in a conversation.

## Next steps

- [Connect Meta](/en/data/meta/), [Connect Shopify](/en/data/shopify/), [Connect Ptengine](/en/data/ptengine/)
- [Build an ontology in conversation](/en/ontology/build-in-conversation/)
- [Define a metric](/en/ontology/define-metric/)
- [Answer first, build later](/en/philosophy/answer-first/)
