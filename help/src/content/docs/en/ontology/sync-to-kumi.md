---
title: Sync data to Kumi
description: When you ask something live fetching can't calculate or can't fetch in full (sales after refunds vs. ad spend, orders attributed to campaigns, a year-long trend, repeat purchases by first-order month), confirm once in the conversation and Kumi syncs the orders, spend or customer data it needs. You get an answer from what's synced so far, the full result in the same conversation once the backfill finishes, and automatic updates after that.
type: how-to
audience: human
assets: [ontology, connection]
capabilities: [O24]
philosophy: [one-gate, traceable-numbers, answer-first]
roles: [owner, editor]
verified: 2026-10-25@9ae3f35c
---

Normally Kumi fetches data from your platforms live: ask "How much did we spend on Meta last week?" and it goes to Meta with your connection, calculates on the server, and today's numbers are always current. But some questions can't be answered live, or can't be fetched in full: "Over the last 12 months, how did sales after refunds compare with ad spend, month by month?" "Going by store orders, which campaigns brought in the most money?" "Monthly spend and order trends for this year." "By first-order month, how many of last year's new customers bought again?" For questions like these, Kumi asks you to confirm once in the conversation that it can **sync** the orders, daily ad spend or customer data the question needs **to Kumi**. Once you confirm, it backfills history and answers from what's already synced in the meantime; when the backfill finishes, it adds the full result in the same conversation. From then on the data updates on a schedule, the same kind of question is calculated straight away, and the card's source reads "Synced · Shopify, Meta".

Why the extra step: a live calculation waits at most 60 seconds and handles at most 20,000 records, and Shopify orders can only be paged through one page at a time, so a year of orders can't be fetched in one go. Orders live in Shopify and spend lives in Meta and Google Ads; they're two unrelated kinds of data that can't be lined up within one live calculation. And attributing each order to a campaign by the campaign parameter of the customer's last visit means matching every order against the spend for the same period. Once the data is synced, these questions can be answered in full, quickly, and across platforms. The cost is that it uses your ontology object capacity and keeps fetching in the background with your connection, so Kumi never decides to sync on its own. It shows a confirmation card that spells out what gets synced, how much room it takes and how to stop it, and you say yes (see [Everything with consequences goes through the same gate](/en/philosophy/one-gate/)). Only the data the question needs is synced, not the whole platform; everything else is still fetched live.

:::note[Before you start]
- **Who can do this**: workspace Owners and Editors can start syncing, and can pause, resume, update now, or stop and delete. Members and Viewers can see the sync status on the Ontology page; when a Member asks something that needs syncing, Kumi explains that an Owner or Editor has to say "sync it" in a conversation.
- **You need**: a published shared ontology with types from platforms (for example Shopify orders and customers, and daily ad spend from your ad platforms), and your own connections to those platforms. Syncing fetches with the connection of **the person who confirms**. If a platform isn't connected, Kumi doesn't show the card and takes you to connect it first.
- **Plan**: each synced record takes up one ontology object. Ontology object limits: Free 50,000, Starter 500,000, Pro and Enterprise 2,000,000 (see [Plans, credits, seats and billing](/en/account/plans-billing/)).
:::

## When syncing is needed

| What you ask | Metric used | Why live doesn't work | What gets synced |
|---|---|---|---|
| Sales after refunds compared with ad spend | MER (after refunds) = Net sales (after refunds) ÷ total ad spend | Orders and spend are two unrelated kinds of data that can't be lined up live | Orders, daily ad spend |
| Each campaign's return, going by store orders | ROAS (first-party) | Every order's campaign parameter has to be matched against campaigns in spend for the same period | Orders, daily ad spend |
| Monthly spend or order trends over a year | Spend, orders and so on (periods over 31 days) | Long periods often hit the 20,000-record or 60-second limit and come back incomplete | Daily ad spend / orders |
| Repeat purchases by first-order month | New customer repeat rate, by month | A year of customers can't be fetched in full live | Customers |

Kumi asks you to sync in two situations:

- **The metric needs synced data**: metrics such as MER (after refunds) and ROAS (first-party) are marked "Can't calculate yet" on the Metrics tab of the Ontology page, with the reason "The data has to be synced to Kumi first". When you ask about one, Kumi explains why in one sentence and shows the sync confirmation card. If there's a counterpart metric (ROAS (first-party) has ROAS (platform-reported)), Kumi may first give you the platform-reported number, saying it's a different basis, and then ask whether you want to sync.
- **The metric can be calculated live, but a long period comes back incomplete**: Kumi first gives you what it fetched and says it's incomplete, then mentions in one sentence that syncing would cover the whole period. It shows the card only if you say you want it.

A shared ontology connected to Shopify orders and ad platforms also has two new metrics that work live: **Refunds** (how much has been refunded so far on valid orders placed in the period, by order date) and **Net sales (after refunds)**. Both sit on orders alone, so they don't need syncing; syncing only comes in when you compare them with spend or break them down by campaign.

## The fastest way: just ask Kumi

> Over the last 12 months, how did sales after refunds compare with ad spend, month by month?

> Going by store orders, which 5 campaigns had the highest ROAS last month?

> Chart this year's monthly ad spend and order count.

> By first-order month, how many of last year's new customers bought again?

> Sync orders and daily ad spend.

> Extend the order sync back to October 2024.

The first four are plain questions; Kumi shows the card when it works out that syncing is needed. The last two ask for syncing directly, or extend an existing sync further back. For the first one, Kumi says "this needs orders and daily ad spend synced to Kumi first" and shows this confirmation card:

> **Sync "Order", "Daily ad spend" to Kumi**
>
> To calculate "MER (after refunds)", the data below needs to be synced to Kumi first.
>
> | | |
> |---|---|
> | Sync | Order (Shopify), Daily ad spend (Meta, Google Ads)<br>Personal data such as emails and phone numbers isn't stored |
> | Backfill | From 2025-09-25 (about 13 months); the most recent days are ready first |
> | Estimate | About 41,600 records, bringing you to 9% of your ontology object limit (used 2,300 / 500,000) · backfill takes about 6 min |
> | After that | The last 3 days are updated every hour, and the last 35 days are rechecked daily (refunds, cancellations, platform restatements) |
> | Connect | Uses your Shopify, Meta, Google Ads connection; members who can use the ontology can calculate with this data |
> | Stop anytime | Pause it, or stop and delete the synced data, in Ontology → Data synced to Kumi |
>
> **Start syncing** · **Deny**

This card appears whatever confirmation setting you use, including conversations set to run automatically: syncing keeps updating in the background, takes up ontology object capacity and uses your connection, so a person has to confirm it. If you click **Deny**, Kumi doesn't sync, gives you what it can (for example platform-reported ROAS), and doesn't keep asking. If you want to sync later, say "sync it" and the card comes back.

## What Kumi does, what you do

| Kumi does | You do |
|---|---|
| Works out which kinds of data the question needs, and whether live fetching can't calculate it or can't fetch it in full | Ask your question |
| Estimates the total backfill from the last 7 days of records, plus the share of your plan's capacity and the time it takes, and puts them on the card | Read the card and choose **Start syncing** or **Deny** |
| Backfills from today going back, so the most recent days are usable first, and answers from what's synced so far | — |
| When the backfill finishes, continues answering your original question in the same conversation and sends a notification | Read the full result |
| Updates hourly and daily on its own; on an error, pauses, notifies you and offers a next-step button | Click that button (Connect, Use my connection, Retry) |

## What each row on the card means

| Row | Meaning | Default | To change it |
|---|---|---|---|
| **Sync** | Which kinds of data get synced, and which platforms they come from; a kind already being synced says it "is already being synced, so it won't be repeated" | Only what this question needs | Say which kinds you want in the conversation and Kumi shows a new card |
| **Backfill** | The date history is fetched from | The last 13 months (enough for year-over-year and 12-month cohorts); when the question needs earlier data, from the question's start date, up to 25 months | Say "only backfill 6 months" or "start from October 2024" and Kumi shows a new card with that start date |
| **Estimate** | Roughly how many records, how much of your ontology object limit they'll bring you to, and how long the backfill takes | Estimated from the last 7 days of records | When the count can't be estimated: "The record count will be known once syncing starts"; on a plan without an object limit: "your plan has no ontology object limit" |
| **After that** | How the data stays current after the backfill | Data that happens by date (orders, daily ad spend): last 3 days updated hourly, last 35 days rechecked daily; data such as customers: fully refreshed once a day | The schedule can't be changed; click **Update now** to update straight away |
| **Connect** | Whose connection fetches the data and who can use it | The connection of the person who confirms; members who can use the ontology can calculate with it | Later you can switch with **Use my connection** |
| **Stop anytime** | Where to stop it | — | After pausing, synced data can still be used; stop and delete removes the synced data |

When the estimate would take you over your ontology object limit, a warning appears below the card: "By this estimate you'd go over the ontology object limit: syncing pauses at the limit, and data already synced can still be used. You can shorten the backfill or upgrade your plan". You can still confirm.

## After you confirm: an answer from what's synced, then the full result

1. Click **Start syncing**. That step on the work card shows the progress: "Syncing Order: 45/396 days backfilled, about 5 min left".
2. Kumi waits up to about 45 seconds. If the backfill finishes in that time, it answers with the full data.
3. If it hasn't finished, Kumi only calculates the stretch where everything it needs has been synced. For example, if orders are backfilled back to September 11 and spend goes further back, it calculates MER from 9/11 only, rather than dividing a year of spend by a few weeks of orders. The answer and card say ""Order" is still backfilling, so this only covers 2026-09-11 onward; the earlier part comes once the backfill finishes, in about 5 min", the card's source line turns to the warning color, and below it reads "Still syncing history: only data from 9/11 on is included; the earlier part isn't in yet". If not even the first part is ready, Kumi asks you to ask again in a minute or two.
4. When the backfill finishes, the person who confirmed gets a notification ""Order" is synced to Kumi; you can carry on asking" (one per kind of data). In the same conversation, a message appears on its own: "The data has finished syncing (Order, Daily ad spend). Please continue with the full data: "Over the last 12 months, how did sales after refunds compare with ad spend, month by month?"", and Kumi gives the full result. You don't need to ask again. If the conversation is busy with something else, this message waits until it's done.

## What you'll see when it's done

- Ask this kind of question again and Kumi calculates it straight away, with no card. The card's source reads "Source: MER (after refunds) · First-party · Synced · Shopify, Meta"; when only one platform is used, "Synced · Shopify only".
- Open "How it's calculated" and the data row reads "Shopify, Meta data synced to Kumi · as of 10:42".
- On the Metrics tab of the Ontology page, these metrics change from "Can't calculate yet" to "Uses data synced to Kumi".
- ROAS (first-party) can be broken down by campaign, marketing initiative, channel and date. Orders that don't match a campaign aren't counted in the numerator, and the card says how many ("N Order records didn't match a campaign … so they aren't counted in the numerator"); orders whose campaign name matches more than one campaign aren't assigned either, and are counted out the same way.

## How it stays up to date, and which data is used

- **Data that happens by date** (orders, daily ad spend): the last 3 days are fetched again every hour, and the last 35 days every day. Refunds, cancellations and Meta's conversion restatements of up to 28 days all fall inside that window.
- **Data such as customers**: fully fetched again once a day, because a customer's total order count changes and the repeat rate depends on it.
- **Which data is used**: metrics that need synced data only read the synced data, so their "today" can be up to an hour behind; the card says what time the data is "as of". Metrics that work live only read synced data when the period is longer than 31 days and all the data they use is synced and covers the whole period; shorter periods are still fetched live, so today's numbers are current.
- **The attribution rule**: each order records the campaign parameter (utm_campaign) from the customer's last visit before ordering. Kumi ignores case and trims surrounding spaces, then matches it against campaign names or IDs in the daily spend records for the same period, and only assigns the order when exactly one campaign matches. The denominator is all spend. This is the only rule, and it's deterministic; there's no multi-touch attribution.

## How much room it takes

Each synced record (an order, a campaign's spend for one day, a customer) takes up one ontology object, sharing your plan's limit with team-maintained objects: Free 50,000, Starter 500,000, Pro and Enterprise 2,000,000. The card shows the share after this backfill is added.

When syncing reaches the limit, it pauses on its own, and data already synced can still be used. The person who confirmed and the person whose connection is used get "Syncing "Order" is paused: The ontology object limit for your plan (…) has been reached, so syncing is paused; data already synced can still be used", and the main button for that kind of data becomes **See plans** (which goes to **Workspace settings → Plans & billing**). If you'd rather not upgrade, stop and delete another sync you don't use much, or say "only backfill 6 months" in a conversation and start again.

## Where to see the status and manage it

Open **Workspace → Ontology → Shared ontology → Overview**, find the "Data synced to Kumi" row under **Manage**, and click **View**. The row only appears once something is being synced. Clicking a sync notification also opens it directly.

The row shows the current state: "2 kinds of data · all up to date", "2 kinds of data · 1 backfilling", "2 kinds of data · 1 paused"; when something has an error or is paused at the limit, "2 kinds of data · 1 need attention" in the warning color.

The drawer has one item per kind of data: "Order · Shopify", its status, one line of detail, and "2025-09-25 to 2026-10-25 · 41,236 items · uses Kobayashi's connection".

| Status | What it says | Buttons |
|---|---|---|
| **Backfilling** | "45 / 396 days backfilled, about 5 min left", with a progress bar; data without dates says "First fetch in progress" | **Pause**, **Stop and delete** |
| **Synced** | "Data as of 10/25, 10:42 · next update 10/25, 11:42" | **Update now**, **Pause**, **Stop and delete** |
| **Paused** (by you) | "Synced data can still be used but isn't being updated" | **Resume**, **Stop and delete** |
| **Paused** (plan limit reached) | "The ontology object limit for your plan (…) has been reached, so syncing is paused; data already synced can still be used" | **See plans**, **Resume**, **Stop and delete** |
| **Error** | The reason (see the next section) | One main button: **Connect** / **Use my connection** / **Retry**; plus **Stop and delete** |

Members and Viewers see the same status in the drawer, with "Syncing is managed by owners and editors; you can see the status." at the top and no buttons. Starting, pausing, resuming, switching connections, and stopping and deleting are all recorded in the audit log.

## If syncing fails

On an error, both the person who confirmed and the person whose connection is used get a notification "Syncing "Order" failed: …". Check the reason in the drawer and click the main button:

| What you see | Why | What to click |
|---|---|---|
| "The Shopify connection has expired or isn't set up (the sync uses Kobayashi's connection)" | The authorization of the person whose connection is used has expired or been disconnected | If it's your connection: click **Connect** to reauthorize, then come back and click **Use my connection** to carry on. If it isn't: click **Use my connection** and your connection is used from then on |
| "Shopify isn't connected to Kumi yet" | The integration for this platform was removed | **Connect** |
| "The platform didn't respond 3 times in a row, so syncing is paused" | Platform timeouts, errors or rate limits; each failure is retried automatically a minute later, and it's only marked as an error after 3 in a row | **Retry** |
| "The member whose connection the sync uses has left the workspace or no longer has access" | The person who confirmed the sync left the workspace or became a Viewer | **Use my connection** |

While there's an error, metrics that need synced data are still calculated from what's already synced, and the card says what time the data is as of; metrics that work live go back to being fetched live. If a type being synced is removed from the ontology, its sync stops on its own and the synced data is deleted.

## Stop and delete

Click **Stop and delete** and you're asked "Stop syncing "Order"?": "This deletes the 41,236 synced records; data on the platform isn't affected. Sync again in a conversation when you need it." Once you confirm, you see "Syncing stopped and data deleted", and the ontology object room it used is freed straight away. Metrics that need synced data go back to "Can't calculate yet", and Kumi shows the card again next time you ask.

If you just want it to stop updating, use **Pause**: the synced data stays and can still be used.

## What isn't synced

- **Personal information**: properties marked as personal information, such as emails and phone numbers, aren't stored; those fields are empty in the synced records. That's why syncing needs no personal-information consent. The only way to store personal information is to [import a file with the Owner's consent](/en/ontology/objects-import/).
- **Records deleted at the source**: records deleted on the platform aren't deleted from the synced data (orders and spend are rarely deleted).
- **Team-maintained data**: it's already stored in Kumi, so it doesn't need syncing; Kumi says so if asked to sync it.
- **Fields and schedule**: you can't choose which fields are synced or how often they update; everything follows the rules above.
- **Read only**: syncing only brings data in and doesn't change anything on the platform.

## Common situations and limits

- **A Member asks something that needs syncing**: Kumi doesn't show the card. It replies that a workspace owner or editor has to confirm syncing, and asks for an Owner or Editor to say "sync it" in a conversation. Once syncing has started, the Member can calculate with the data.
- **The data is already being synced**: Kumi doesn't show a card and calculates straight away; while it's still backfilling, the result says which date it only covers from. If one kind on a card is already being synced, that item says so and isn't repeated.
- **You ask about dates earlier than the sync start**: the result says ""Order" is only synced from 2025-09-25 on, so this only covers 2025-09-25 onward; for earlier data, ask in the conversation to extend the sync back". Say "extend the order sync back to October 2024", confirm the card, and Kumi keeps backfilling further back, up to 25 months.
- **The platform isn't connected**: if Kumi finds a missing connection or integration while estimating, it doesn't show the card; it asks you to connect first, then say "sync it" again.
- **API Keys and automation conversations**: they can't start syncing, but they can calculate with data that's already synced.
- **An external AI (over MCP) asks for a metric that needs syncing**: it gets back "can't be calculated yet: the data has to be synced to Kumi first", and an Owner or Editor has to confirm syncing in Kumi; see [Recipes: looking up numbers, explaining and delegating](/en/dev/recipes/read/).

## If something goes wrong

- A metric shows "Can't calculate yet", syncing failed or is paused, or a long-period result was cut off: see [Numbers are wrong, incomplete, or two people got different results](/en/troubleshoot/answers/).
- You've hit the plan's ontology object limit: see [Out of credits, hit a plan limit, not enough seats](/en/troubleshoot/plans-limits/).

## Related articles

- [Define a metric (such as ROAS, net sales, repeat purchase rate)](/en/ontology/define-metric/)
- [Objects: view, export and import from uploaded spreadsheets](/en/ontology/objects-import/)
- ["How it's calculated" and "Choices I made for you"](/en/ask/how-calculated/)
- [Connect Shopify](/en/data/shopify/)
