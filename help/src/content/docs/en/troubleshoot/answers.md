---
title: Numbers are wrong, incomplete, or two people got different results
description: How to troubleshoot when the numbers in an answer don't match what you expected - incomplete or truncated results, "Can't calculate yet", syncing that failed or paused, numbers that don't match the platform's console, two people getting different numbers, numbers with no source, multiple currencies, and numbers that changed after importing.
type: troubleshooting
audience: both
assets: [conversation, ontology, connection]
capabilities: [C01, C03, C04, C05, O03, O08, O12, O13, O24, D12]
philosophy: [traceable-numbers, you-decide, shared-understanding]
roles: [owner, editor, member, viewer]
verified: 2026-10-25@fff2ba85
---

This page covers the kind of problem where "the number Kumi gave isn't what I expected": a card says "Incomplete", a metric says "Can't calculate yet", it doesn't match the Meta or Shopify console, two people asking the same question get two numbers, or a number is marked "This number has no source". Every number from Kumi is calculated on the server using the ontology's definitions, and can be traced to the definition, the scope, the data source and every row used in the calculation; when it can't fetch everything, it says so instead of making things up (see [Get it right, and be able to say how](/en/philosophy/traceable-numbers/)). So the approach to troubleshooting is always the same: **first see how the number was calculated, then find at which step it differs from the number you had in mind**.

Check these three things first; most problems become clear here:

1. **Open "How it's calculated" on the card**: look at the definition (platform-reported or first-party, which version), the scope (which dates, which time zone, what filters), when the data was fetched, and which platforms are included. Click **View calculation step** to see every row used in the calculation. See ["How it's calculated" and "Choices I made for you"](/en/ask/how-calculated/).
2. **Look at "Choices I made for you" above the answer**: Kumi made choices where you weren't specific (for example "last week" starting on Monday, platform-reported by default). Click **Change**, pick another option, then click **Recalculate with this**.
3. **See whether the source line is in the warning color**: when data wasn't fully fetched, the card's source line turns to the warning color and states the reason; the number is then low, or calculated only from the part that was fetched.

## "Incomplete result: … the numbers are low"

**Why it happens**: Kumi fetches live from the platform, waiting at most 60 seconds and fetching at most 20,000 rows per calculation. When the platform responds slowly (for conversions and ROAS, Meta has to include conversion details, and one page often takes 10–20 seconds), or times out or errors on certain days, Kumi first calculates from what it has already fetched and labels it honestly: totals say "the numbers are low"; ratios say "the ratio is calculated only from what was fetched and may differ from the full value (not necessarily lower)". When broken down by date, days that weren't fully fetched get no number and are marked "Incomplete"; comparisons say "Incomplete, change not shown". Shopify orders can only be fetched one page at a time, so a month of orders often can't be fully fetched within 60 seconds.

**What to do**:

1. Ask the same question again a little later. The platform call that hit the time limit isn't aborted; it keeps running to completion, and the next identical fetch uses its result directly. Fully fetched dates are also cached by day: the day before yesterday and earlier are kept for 15 minutes, so follow-up questions and weekly reports don't wait for the same data again (the card still says when the data was fetched).
2. If it's still incomplete, narrow the period (for example from 90 days to 30), or add filters (only one channel, one marketing initiative).
3. If you only need the total, don't ask for it broken down by day; fetching it summarized over the whole period is much faster.

**If it still doesn't work**: check the progress of the fetch step on the work card to see which platform is slow; if a platform keeps erroring, check the integration's connection status. See [Can't connect, authorization expired, or no data](/en/troubleshoot/connections/).

**For agents**: the `compute_metric` result has `truncated: true`, `coverage.reason` is `deadline` / `partial`, and `coverage.failed`, `coverage.partialDays` / `missingDays` mark the missing dates. Tell the user honestly; you can call again to fill the gaps, and don't make narrowing the range the user's first step.

## "Result truncated: the data exceeds the live calculation limit (20,000 rows) …"

**Why it happens**: one metric calculation handles at most 20,000 rows (for example daily spend for 300 campaigns × 70 days), and the number of pages to fetch is also capped. Beyond that, it calculates only from what was fetched, stating which day it covers up to, or how many rows were fetched. Object lists and object queries have a lower limit, at most 1,000 at a time; the Objects tab says "Up to 1,000".

**What to do**:

1. Narrow the date range, or add filters (channel, marketing initiative, segment).
2. For long-term trends, ask month by month, then have Kumi summarize.
3. When viewing a list on the Objects tab, narrow it with filters and segments first, then "Load more".

**If it still doesn't work**: calculations over long periods (more than 31 days) on large accounts will keep hitting the limit; that's where live fetching stops. In that case Kumi adds a sentence to its answer saying that syncing this data to Kumi would cover the whole period: an Owner or Editor replies "sync it", clicks **Start syncing** on the confirmation card, and once the backfill finishes Kumi answers again in the same conversation for the full period; after that, long periods read the synced data directly. See [Sync data to Kumi](/en/ontology/sync-to-kumi/). Members and Viewers ask an Owner or Editor to say "sync it" in a conversation.

**For agents**: `coverage.reason` is `rows` or `budget`; the result carries `truncated` and the covered dates. `query_objects` defaults to 50 rows, at most 200. When a period over 31 days is truncated live, the result's `answerNotes` mention that syncing is possible; inside Kumi, `sync_data` shows the confirmation card, and external clients don't have this tool.

## A metric shows "Can't calculate yet"

**Why it happens**: the metric can't be calculated with its current definition, and the reason follows:

- "The data has to be synced to Kumi first": for example MER (after refunds) compares orders with ad spend, and ROAS (first-party) assigns each order to a campaign; both need orders and daily ad spend calculated together, which can't be done live.
- "there is no way to attribute orders to campaigns (orders need campaign parameters, and spend must map to campaigns)": a metric with attribution, but in the ontology the orders have no campaign parameter (utm_campaign), or daily spend has no relationship to campaigns. Syncing doesn't fix this either; add what's missing to the ontology first.
- "The numerator and denominator are on different business objects that aren't directly linked, so they can't be lined up": for example the numerator is on points records and the denominator on members, both team-maintained, with no relationship between them. Syncing doesn't fix this one.
- "A referenced measure doesn't exist", "A source doesn't map a required property": the definition is incomplete.
- The data status is "Integration missing", "Not connected", "Settings missing": the data isn't connected yet.

**What to do**:

1. Needs syncing: ask about the metric in a conversation, or say "sync it", and Kumi shows the "Sync data to Kumi" confirmation card with what gets synced, how far back, and what share of your plan's storage it takes. Click **Start syncing** and you first get an answer from what's synced so far; when the backfill finishes, Kumi adds the full result in the same conversation. Only Owners and Editors can confirm; when a Member asks, have an Owner or Editor say "sync it" in a conversation. See [Sync data to Kumi](/en/ontology/sync-to-kumi/).
2. When there's a counterpart metric, the metric drawer has **Use the counterpart metric**; look at the other definition first (for example platform-reported ROAS).
3. Data not connected: click **Connect** / **Fill in** / **Let Kumi connect it** next to it.
4. Objects can't be lined up: tell Kumi "Add a relationship between points records and members", or switch to counting distinct people on the same object.
5. Definition incomplete: click **Ask Kumi to refine** and say which metric can't be calculated.

**If it still doesn't work**: see [Define a metric](/en/ontology/define-metric/).

**For agents**: `compute_metric` returns 400 `metric_unavailable`, with the reason and counterpart metric; when syncing is needed, `details.sync.types` lists the types to sync and each one's status (`none`, `backfilling`, `ready`, `paused`, `error`). Explain honestly and offer the counterpart metric; don't calculate it yourself from other data.

## "Syncing "Order" failed: …" or "Syncing "Order" is paused: …"

**Why it happens**: data synced to Kumi is updated in the background on a schedule, using the connection of the person who confirmed the sync. These situations stop it, and both the person who confirmed and the person whose connection is used get this notification (only once for the same reason):

- "The Shopify connection has expired or isn't set up (the sync uses Kobayashi's connection)": that person's authorization expired or was disconnected. Syncing checks again every so often (starting at 5 minutes, growing longer, up to 6 hours), and carries on by itself once the connection is fixed, without anyone clicking anything.
- The platform says which permission is missing or what isn't enabled (followed by "Sync resumes on its own once that is fixed"): the connection works, but the account lacks read permission. Once that's fixed, syncing also carries on by itself.
- "Shopify isn't connected to Kumi yet": the integration for this platform was removed.
- "The platform didn't respond 3 times in a row; it will retry automatically, or you can retry now": platform timeouts, errors or rate limits; each failure is retried automatically a minute later, it's marked as an error after 3 in a row, and after that it retries automatically after 1 hour and then 6 hours.
- "The member whose connection the sync uses has left the workspace or no longer has access": the person who confirmed the sync left the workspace or became a Viewer.
- "The ontology object limit for your plan (…) has been reached, so syncing is paused; data already synced can still be used": each synced record takes up one ontology object, and syncing pauses when it reaches the limit.

While it's stopped, data already synced can still be used but isn't updated, and the card's note says "Sync for "Order" hit an error; using data synced before 10/25" (when paused, it says the sync "is paused" instead); for a kind of data with an error, metrics that work live go back to being fetched live.

**What to do**:

1. Click the notification, or open **Workspace → Ontology → Shared ontology → Overview → Manage**, click **View** on "Data synced to Kumi", and find the kind marked "Error" or "Paused".
2. Click its main button: for an expired connection or a missing permission, click **Connect** to reauthorize or add the permission; once it's fixed, syncing carries on by itself, or click **Retry** to carry on straight away (if the sync doesn't use your connection, you can click **Use my connection** and your connection is used from then on); if the platform didn't respond, wait for it to recover or click **Retry**; if the member left, **Use my connection**; at the plan limit, **See plans**.
3. If you'd rather not upgrade, **Stop and delete** a sync you don't use much to free up room, or say "only backfill 6 months" in a conversation and sync again.
4. If you clicked **Pause** yourself, click **Resume** to carry on.

**If it still doesn't work**: only Owners and Editors can manage syncing; Members and Viewers can only see the status when they open sync management (the description reads "To sync new data, ask an Owner or Editor to tell Kumi in a conversation."), so ask one of them. Starting, pausing, switching connections and stopping are all in the audit log, so you can see who did what. See [Sync data to Kumi](/en/ontology/sync-to-kumi/).

**For agents**: the sync status is `backfilling` / `ready` / `paused` / `error`; `error.code` is `not_connected`, `setup_required`, `integration_missing`, `platform` or `member_left`; `error.next.kind` is `connect`, `retry` or `takeover`, and `plan` when paused at the limit; for `not_connected`, `setup_required` and `platform`, the job stays scheduled and retries on its own with backoff. Only Owners and Editors can deal with it; external clients have no tools for managing syncs.

## It doesn't match the Meta / Shopify console

**Why it happens**: Kumi and the platform's console often aren't calculating the same thing. Common differences:

- **Definition**: conversions and ROAS marked "Platform-reported" on a card are self-reported by the ad platform; store orders are "First-party". Platform-reported numbers from several platforms added together come out higher than actual store orders; that's normal.
- **Which conversion counts**: "Meta purchase conversion type" in the ontology settings defaults to omni-channel purchases, while the console may be showing website purchases or Pixel purchases.
- **Time zone**: Kumi splits dates by the time zone set in the ontology, while the ad account may use another, so the boundaries of "yesterday" differ.
- **Platforms backfill**: Meta backfills conversions for up to 28 days, Google Ads backfills by conversion window, so the last few days' numbers will still change; spend and clicks keep rising during the day.
- **Order scope**: Shopify order counts and sales exclude test and cancelled orders; refunded amounts aren't deducted; to subtract them use "Net sales (after refunds)", and to see how much was refunded use "Refunds". Order total includes shipping and tax; "Net sales" doesn't.
- **Account**: the ad account (or Google Ads customer ID) set in the ontology settings isn't the one you're looking at in the console.
- **Cache**: the same question within 2 minutes (within 1 minute when it includes today; within 15 minutes when it only covers the day before yesterday or earlier) uses the cache, and the card says "fetched N seconds ago".

**What to do**:

1. Open "How it's calculated" and check the definition, time zone, scope and fetch time against the points above, one by one.
2. Open **Workspace → Ontology → Shared ontology → Overview → Manage → Settings** and check the ad account, time zone, currency and Meta purchase conversion type.
3. To have the whole team calculate with a particular definition, tell Kumi, for example "Count Meta conversions as website purchases"; once confirmed, the whole team uses the new definition.
4. When the shared ontology is built, Kumi reconciles with the platform (spend ±1%, orders ±2%); when the gap is large, ask Kumi to "reconcile with Meta", and it writes out where the difference is.

**If it still doesn't work**: have Kumi list every row used in the calculation and compare day by day with the platform's console to find the days that differ.

**For agents**: the result's `provenance` carries the definition, version, source platform, time zone and a default-definition flag; `dataAgeSeconds` is the cache age in seconds.

## Two people asked the same question and got different numbers

**Why it happens**:

- **Different credentials**: data from platforms is queried live with **the asker's own integration credentials**. If two people are connected to different ad accounts, or can see different campaigns, they fetch different data.
- **Different understanding of the period**: one person says "last week", the other "last 7 days"; or Kumi made different choices for the two of them, written in "Choices I made for you".
- **Different definition or version**: one person asked in a scenario ontology's conversation (scenario definition), the other with the shared ontology; or a new version of the definition was published in between, so the two cards use different definition versions (visible by opening the card's source).
- **Asked at different times**: platform data may still be updating. Today's spend and clicks keep rising, and the platform keeps backfilling conversions for recent days; one person may have got a cache from a few minutes earlier (see "Cache" above).
- **One wasn't fully fetched**: one card's source line is in the warning color.

**What to do**:

1. Both people open "How it's calculated" and compare the definition name, version, scope, platforms included, and fetch time.
2. Different versions: open the card's source; the top says by default "This is definition v2, used when the card was calculated. The current version is v3."; after clicking **View current definition**, it changes to "This is the current definition v3. The card used v2." Ask again with the current version.
3. Different periods: ask again with explicit dates, for example "October 20 to 26".
4. Different credentials: check which account each person is connected to under **Connections → Integrations**.

**If it still doesn't work**: write the team's terms and definitions into the ontology (for example "last week starts on Monday" goes into "Week starts on" in the ontology settings). See [The ontology: your team's shared understanding of the business](/en/philosophy/shared-understanding/).

**For agents**: compare `provenance.version`, the period and `source` of the two results; don't merge numbers from two definitions.

## "This number has no source"

**Why it happens**: before sending a card, Kumi checks every number on it; only numbers it can trace to this fetch and calculation count. Numbers with no source are marked: a single cell says "This number has no source"; a whole column says "No source was found for any number in "…"; each cell is marked"; when a whole passage doesn't match, "No source found for these numbers, so they're shown as text only". This usually means a number was copied wrong, calculated mentally, or came from a guess without calling a tool.

**What to do**:

1. Don't make decisions based on marked numbers.
2. Have Kumi recalculate: "Where did this number come from? Recalculate it with the ontology."
3. If it's a number you gave in the conversation (for example a budget you mentioned), you can ignore the mark.

**If it still doesn't work**: share this conversation with an administrator to look at the numbers fetched at each step on the work card.

**For agents**: reference `compute_metric` results in card numbers with `$ref`; don't write numbers by hand. When `verification.unverified` isn't empty, switch to `$ref`.

## The number is 0, or the campaign I mentioned can't be found

**Why it happens**:

- You didn't give a time, Kumi chose a default period, and there happens to be no data in it; Kumi then explains it's most likely the wrong period and states the dates it used.
- The campaign name isn't exactly what you said, and Kumi didn't recognize it, or recognized several; when there are several, it asks which one. When only part of the name matches (for example you say "Regina Pro short boots" and the product in the store is named in Japanese, "[Regina Pro] スクエアトゥ 撥水加工 ショートブーツ"), if what matches is one product in several colors, Kumi calculates that product as a whole and says in the first sentence which one it took (just tell it if that's wrong); if several different things match, it lists them and asks which you mean, then calculates. It doesn't just say it found nothing.
- The campaign's name couldn't be fetched this time, so the card says "Untitled campaign (ending 090009)"; only the name is missing, and the numbers are still calculated for this campaign.
- 0 by marketing initiative: the marketing initiative isn't linked to any campaigns yet.

**What to do**:

1. Ask again with the period stated.
2. Say the full name, or find it on the Objects tab and copy the name before asking.
3. Marketing initiative is 0: click **Add links** in the object drawer, or use grouping rules to bring campaigns in by name (see [Segments, grouping rules and owners](/en/ontology/segments-owners/)).
4. The same term is never recognized: say ""Singles' Day" is the marketing initiative "11.11"", and Kumi adds it as a synonym.

**If it still doesn't work**: Kumi records unrecognized terms as improvement suggestions, and once they've come up enough times, they appear under "Pending" in the ontology.

**For agents**: call `resolve_entity` first; use it directly when `coverage` is `full`; ask the user when it's `partial` (a match on only part of the words is also `partial`, and the note says it may not be what the user meant); don't look up objects by placeholder names.

## Amounts have no total

**Why it happens**: when the data has several currencies (for example a Meta account in USD and Google Ads in JPY), Kumi calculates each record in its own currency and lists them in rows by currency, without exchange-rate conversion, so there's no cross-currency total: "The data has more than one currency (USD, JPY), so it's split by currency with no cross-currency total".

**What to do**:

1. Look at each currency separately.
2. When you need conversion, tell Kumi which exchange rate to use, and have it calculate an extra line in the answer stating the rate.
3. The currency in the ontology settings only decides "how amounts without a currency are understood"; it doesn't convert other currencies.

**If it still doesn't work**: fill in "Meta ad account currency" in the Meta ontology settings so budget amounts are handled with the correct decimal places.

**For agents**: with multiple currencies, `total.value` is `null`; show rows by `currencies`.

## Numbers changed after uploading and importing (1.234 became 1234)

**Why it happens**: countries write numbers differently, and "1.234" can mean one point two three four or one thousand two hundred thirty-four. Kumi infers the decimal point from the whole column and stops to ask when unsure; if the wrong option was chosen then, the whole column is read wrongly.

**What to do**:

1. Upload the same file again and choose correctly in the import dialog: "Decimal point is "."" or "Decimal point is ","". Objects matched by primary key are updated.
2. Or make the numbers in the spreadsheet consistent in one format before importing.

**If it still doesn't work**: see [Objects: view, export and import from spreadsheets](/en/ontology/objects-import/).

**For agents**: when the import preview returns `code: "number_format"`, ask the user about the decimal point with a question card, then preview again with `numberFormats`.

## I asked "Were we out of stock last week?" and Kumi only talked about now

**Why it happens**: stock is Shopify's current number, fetched live, and can't be queried by historical date. Kumi states the fetch time, and the answer is about stock "now".

**What to do**: to have history, ask Kumi to record a decision record or note when something runs out; or use an automated rule to alert you when stock drops below a threshold, so there's a record from then on.

**If it still doesn't work**: check that the Shopify integration has permission to read products and inventory (read_products), and that the variants have inventory tracking turned on. Variants without inventory tracking always show 0 and don't count as out of stock. See [Stocking up for big sales and featured products running out](/en/scenarios/featured-stock/).

**For agents**: stock metrics aren't grouped by date; state "now" and the fetch time in the answer.

## Related articles

- ["How it's calculated" and "Choices I made for you"](/en/ask/how-calculated/)
- [Define a metric](/en/ontology/define-metric/)
- [Shared and scenario ontologies](/en/ontology/public-and-scenario/)
- [Can't connect, authorization expired, or no data](/en/troubleshoot/connections/)
