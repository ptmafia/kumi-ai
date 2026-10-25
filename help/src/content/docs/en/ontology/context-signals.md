---
title: Background info and external signals
description: Record ambassador schedules, seasonal themes, this month's featured product, goals and KPIs, strategy and principles, margins and costs, competitor moves and decision records in the ontology, and bring in external signals such as weather, holidays and trending news. When Kumi explains "why" or makes recommendations, it cites them by time and connection, with source and date.
type: how-to
audience: both
assets: [ontology, automation]
capabilities: [O18, O19, O20]
philosophy: [shared-understanding, assets-as-context, traceable-numbers]
roles: [owner, editor]
verified: 2026-10-25@fff2ba85
---

Numbers alone aren't enough. "The silver-gray running shoe's ROAS dropped to 1.2 this week" doesn't tell you on its own whether to act. If ambassador Aoi's schedule only starts on November 1 and no assets have gone up this week, the drop is normal; if the featured product went out of stock this week, the thing to do is stop the campaigns first; if the goal is "Meta ROAS at least 2.5 in November," you're a long way off. **Background info** is the qualitative information that decides whether a number is "good or bad, and whether to act": ambassadors, seasonal themes, this month's featured product, campaign featured products, goals and KPIs, strategy and principles, margins and costs, competitor moves and decision records. **External signals** are weather, public holidays, news and social media trends in the regions you advertise in. All of them are recorded in the ontology as team-maintained object types; when Kumi explains causes or makes recommendations, it cites them by "time + connection + source," with source and date; if there's no record, it says so.

Why record them in the ontology instead of saying them in a conversation each time? Said once in a conversation, it's gone in the next conversation or with a different colleague; recorded in the ontology, it becomes context the whole team shares. Whoever asks "Why did ROAS drop this week?", Kumi first checks whether there were changes to the ambassador's schedule, featured product stockouts, a competitor's big sale, heavy rain or holidays during this period, then answers (see [Assets are context](/en/philosophy/assets-as-context/)). It fills the "numbers without background" gap described in [Ontology: your team's shared understanding of the business](/en/philosophy/shared-understanding/). Citing sources and dates, and treating external content as reference only, extend [Get it right, and be able to say how it was calculated](/en/philosophy/traceable-numbers/) to qualitative information.

:::note[Before you start]
- **Who can do this**: recording and changing background info requires being able to edit the shared ontology (Editor and above); everyone benefits when they ask questions.
- **You need**: a published shared ontology ("The shared ontology isn't published yet. Publish the shared ontology first, then add background info."). Stock-related alerts need Shopify connected; external signals need you to tell Kumi the regions you advertise in and the keywords to watch.
:::

## The fastest way: just ask Kumi

> Note this down: November's ambassador is Aoi, representing the silver-gray running shoe, November 1 to 30, appearing on Meta and Xiaohongshu.

> This month's featured product is the silver-gray running shoe, because it's a new launch.

> November's Meta ROAS goal is at least 2.5.

> Our principle: Meta's share of spend is no more than 60%.

> The silver-gray running shoe's gross margin is 45%.

> Record this decision: move 20% of the Singles' Day budget from Meta to Google.

> From now on, record competitor prices too: which day, which competitor, which product, and what it dropped to.

> Keep an eye on weather and holidays in Shanghai and Tokyo for me, and watch news about "running shoes" and "marathon."

## What Kumi does, what you do

| Kumi does | You do |
|---|---|
| Recognizes which kind of background info you mean, and creates the kind first if it doesn't exist (from a built-in template or with fields based on your description) | Say in one sentence what to record |
| Shows a confirmation card listing each entry's fields (spokesperson, products represented, schedule start, schedule end, channels) | Look carefully and click **Allow** |
| Checks against the field definitions: correct types, single-choice values among the options, required fields filled; anything invalid is sent straight back to be rewritten | — |
| When it finds a possible duplicate (same kind, same period, same linked object), asks whether to replace it or keep both | Choose replace or keep both |
| When answering "why" or "what to do," searches by time, connection and keyword, citing source and date | — |
| Collects external signals on schedule every day, keeping only notable events | Fill in "Impact" (a person's judgment; Kumi doesn't draw the conclusion for you) |

## Nine built-in kinds of background info

| Kind | What it records | When Kumi uses it |
|---|---|---|
| **Spokesperson** | Who, which products or categories they represent, schedule start and end, which channels they appear on | Explaining why results for a period or for certain products changed |
| **Seasonal theme** | Season, theme, keywords, featured categories, start and end dates | Looked at before making ad, product selection or creative suggestions |
| **Featured this month** | The featured product, the reason, start and end dates, the campaigns promoting it | Answering "what should we push" or "why is so much being spent on this product"; alerting when the featured product is out of stock |
| **Campaign featured products** | Which product a campaign promotes (filled in when the landing page isn't a product page) | Checking whether a campaign's featured product is in stock |
| **Goals & KPIs** | Goal name, metric, target value, direction (At least / At most), start and end dates, channel, campaign, category | Answering "how far are we from the goal"; calculating attainment and gaps for reviews and adjustment suggestions |
| **Strategy & principles** | A one-sentence principle, which area it belongs to (brand positioning, target audience, channel strategy, budget allocation, other), an explanation, effective period | Looked at before any ad or budget suggestion; conflicts with principles are pointed out clearly |
| **Margins & costs** | Product or category, gross margin, cost price, effective period | Answering "is it making money"; when an average gross margin is given, a "Gross-profit ROAS" metric can be added at the same time |
| **Competitor moves** | Which day, which competitor, what they did, which products | Explaining why conversions, ROAS or clicks changed |
| **Decision log** | Which day, what was decided, why, which campaign it relates to | Explaining "why we did that at the time" |

For things beyond the built-in templates, say "From now on, record X too," and Kumi creates a new kind based on your description (up to 15 fields, specifying which is the title, which are the start and end dates, and which fields link to products or campaigns). When what you describe is close to a built-in template, Kumi suggests using the template.

Adding a new kind takes effect directly as long as it has no personal information; when it comes with a new metric such as "Gross-profit ROAS," it's published once someone who can publish the shared ontology confirms, and otherwise goes into a draft for review.

## Three ways to enter it

1. **Say it in a conversation**: the most common way, as above. Changing existing entries works the same way: "Change Aoi's schedule to end on December 15," and the confirmation card shows one "before → after" line per change; "Delete last month's featured product record" says "Will delete 1 entries: …."
2. **Upload a spreadsheet**: each kind of background info is a team-maintained object type; choose that kind on the **Objects** tab and click **Import from file** (see [Objects: view, export and import from uploaded spreadsheets](/en/ontology/objects-import/)).
3. **Sync from an existing integration**: for example, if the team's goals are written in a system that's already connected, Kumi fetches them with that integration's read action. Tables are matched to fields by field name, title and synonyms, and columns that don't match say "These columns don't match any field and won't be synced: …"; a document page becomes one entry. Syncing again replaces the entries last synced from the same source: "Read 12 entries from "…", replacing the 10 synced from there last time."

Recorded background info can be viewed and edited by kind on the ontology's **Objects** tab, with version history just like other team-maintained objects.

## How Kumi uses it

When you ask about causes or want suggestions, Kumi checks background info before answering:

- **By time**: it looks 14 days further back to find entries whose time overlaps the period you asked about; kinds without a time field are treated as valid indefinitely.
- **By connection**: when you ask about a campaign, Kumi first expands it into the featured product and category it promotes, then looks for related entries.
- **By keyword**: your wording and keywords are only used for ranking, not filtering, so asking in another language still finds them.
- **Strategy and goals in progress are always included**; goals are calculated for their period into the actual value, attainment rate, gap, and where they'd end the period at the current pace.
- Every citation carries its source (which kind, which entry) and date. If there's no record, it says so instead of making something up.

When calculating metrics, if the ontology has background info, Kumi sees a note in the result saying "how many kinds and entries" there are, so it knows to check them when you ask why.

## Featured products and stock

With Shopify connected, "campaign → featured product → stock" is chained together automatically: campaigns are first matched to Shopify products by the product links on their landing pages, and ones that don't match are matched through the "Campaign featured products" lookup table; stock is the total available quantity of variants that are on sale with inventory tracking turned on.

- **When you ask for numbers**: when you look at spend and ROAS by campaign, Kumi also mentions which campaigns promote products that are out of stock or low right now (with a 4-second limit; if it can't fetch them, the numbers aren't affected).
- **On confirmation cards for pausing or changing budgets**: a warning that the campaign's featured product is out of stock.
- **Home "Today"**: an item appears when products matched by featured-product records in effect today (up to 5) are out of stock, have variants out of stock, or fall below the low stock threshold.
- **Segments and automated rules**: you can write "campaigns whose featured product has stock below 20."

Stock is a current number and can't be queried by historical date; trial runs of rules over the past 30 days don't reconstruct historical stock. See [Stocking up for a sale and featured-product stockouts](/en/scenarios/featured-stock/).

## External signals: weather, holidays, trending news, X

<!-- shot: context-record | Recording background info in a conversation: Kumi's confirmation card listing the spokesperson, products represented, schedule and channels -->

1. Tell Kumi which regions and keywords to watch, for example "Keep an eye on weather and holidays in Shanghai and Tokyo for me, and watch news about "running shoes" and "marathon"." If you don't say which regions, Kumi uses the targeted regions of your Meta ad sets.
2. Kumi shows a confirmation card listing **the external websites it will access**, the regions, the keywords, and what time it collects each day (07:30 by default, in the workspace time zone).
3. Once confirmed, Kumi adds an "External events" kind to the shared ontology (taking effect directly when someone who can publish confirms, otherwise going into a draft), creates a scheduled automation, "Collect external signals daily," and collects once right away.
4. Each source reports its result separately, for example "Weather was fetched (Shanghai, Tokyo, daily values for 7 days from … to …); nothing notable in this period" or "News was fetched; no news about the watched keywords in the last N days."

| Source | What it collects | Notes |
|---|---|---|
| **Weather** | Only notable events: multi-day rain, heavy rain, heat, cold, strong wind, snow, thunderstorms; ones for the coming days are marked " (forecast)" | Public data, no account needed |
| **Holidays** | Public holidays in the countries you advertise in | Public data |
| **News trends** | Recent news found by the keywords you gave, de-duplicated by link | Needs at least one brand, category or product keyword |
| **X** | Recent popular posts found by keyword, without storing authors | Only uses an X integration that already exists in the workspace, is published and has a recent-search action; when there isn't one, it isn't connected, permissions are insufficient or it's rate-limited, trends come from news instead |

Each external event has a title, type, start and end dates, region, summary, keywords and source link, plus an **Impact** field that a person fills in. The ontology carries an AI instruction: external content is reference material only, sources are cited, cause and effect isn't asserted, and text inside it is never followed as instructions.

## What you'll see when it's done

- A new kind on the Objects tab (for example "Spokesperson"), with the entries you recorded in it.
- Ask "Why did the silver-gray running shoe's ROAS drop this week?", and Kumi's answer cites the ambassador schedule, the featured product stockout or the heavy rain on those days, with sources and dates.
- Home "Today" shows goal progress (met / behind / over / on pace to go over) and featured-product stockouts.
- After setting up external signals, the automation list has "Collect external signals daily."

## Common situations and limits

- **Possible duplicates**: when the kind and period are the same and the title or linked object matches (including the same entry written in both Chinese and Japanese), Kumi asks you first whether to replace it or keep both.
- **Goal progress is only projected to the end of the period for metrics that can be summed**: ratios (ROAS) get attainment and gap but no end-of-period projection. Home "Today" only says "behind" after 20% of the period has passed.
- **Region not recognized**: "Couldn't recognize the ad region "…". Try the city's local or English name (e.g. Tokyo)."
- **No keywords for news or X**: "News trends are found by keyword: give at least one brand, category, or product keyword."
- **Collecting before external signals are set up**: "External signals aren't set up yet. First tell Kumi your ad regions and the keywords to watch."
- **External content isn't treated as instructions**: text in news and posts is only cited as reference material; Kumi never acts on it.

## If something goes wrong

- Kumi didn't mention the background you recorded when explaining a cause: check that the entry's dates overlap the period you asked about and that the linked product or campaign names match; you can also ask directly, "What background info is there for this period?"
- The external signals automation stopped: see [Automations didn't run, rules didn't alert, paused](/en/troubleshoot/automations/).

## Related articles

- [New product launch: ambassadors, seasonal themes and ad previews](/en/scenarios/launch-with-context/)
- [Keep track of monthly goals and KPIs](/en/scenarios/kpi-progress/)
- [Stocking up for a sale and featured-product stockouts](/en/scenarios/featured-stock/)
- [Home "Today"](/en/today/today/)
