---
title: "\"How it's calculated\" and \"Choices I made for you\""
description: Understand each number's definition, scope and where its data came from, and expand every row used in the calculation. Change the choices Kumi made for you and have it recalculate.
type: how-to
audience: both
assets: [conversation, connection, ontology]
capabilities: [C03, C04, C05, D12]
philosophy: [traceable-numbers, you-decide]
roles: [owner, editor, member, viewer]
verified: 2026-10-25@fff2ba85
---

"How it's calculated" is the toggle next to the source line at the bottom of a card. Expanded, it spells out the number's definition (how it's calculated), its scope (which days, which time zone, how it's grouped and filtered), its data (which platform, what time it was fetched, whether it all came through), and every row that went into the calculation. "Choices I made for you" is a small block above the answer that lists the things you didn't specify and Kumi settled for you, such as which days "last week" means, which ROAS definition to use, or which product "silver-gray running shoe" was matched to. Each one can be **Change**d. For example, Zhou asks for "the 3 campaigns with the lowest ROAS last week." Above the answer it says "Time range: per "last week" · 10/13–10/19, not including today · China Standard Time (time zone in ontology settings)." Zhou opens "How it's calculated" under the table and sees "ROAS = conversion value (platform-reported) ÷ spend," plus two columns with each campaign's spend and conversion value.

Marketing decisions move real money, and a number nobody can explain can't be used to change a budget, however good it looks. Kumi's principle is to get it right and be able to say how it was calculated: numbers are calculated on the server with the ontology's definitions, every number on a card is checked against its source, and incomplete data is stated plainly (see [Get it right, and be able to say how it was calculated](/en/philosophy/traceable-numbers/)). When Kumi makes choices for you, it lays them out and lets you decide whether they're right (see [People only handle the checkpoints and confirmations](/en/philosophy/you-decide/)). These notes are what make an answer an asset you can save, share and take into a meeting. After reading this, you'll be able to check any number and have Kumi recalculate it the way you want in seconds.

:::note[Before you start]
- **Who can see it**: anyone who can see the conversation can expand "How it's calculated," Viewers included.
- **Who can change and recalculate**: Owners, Editors and Members; **Change** only appears on the last turn, once the run has finished.
- **When it's there**: "How it's calculated" only appears when the number comes from a metric in the team's ontology. Numbers that come straight from an integration or MCP tool only have a source, not this toggle.
:::

## The fastest way: just ask Kumi

If you don't want to open it, you can just ask or make the change directly:

> How was this ROAS calculated?

> Change the time range to the last 30 days and recalculate.

> Switch to the ROAS definition we set ourselves.

> Don't use the featured product; calculate for the whole store.

Kumi explains the definition, or fetches again with the new conditions and shows a new card.

## What Kumi does, what you do

| Stage | Kumi does | You do |
|---|---|---|
| Calculating | Calculates on the server with the ontology's definition, recording the formula, scope, time zone and the filters actually used | — |
| Checking | Finds a source in the fetched results for every number on a card; anything it can't find is flagged or shown as text | When you see "no source found," go by "How it's calculated" |
| Explaining | Lists the choices it made for you, with a short reason for each | Click **Change** if something's wrong |
| Recalculating | Once you pick a new value, fetches again with the new conditions | Click **Recalculate with this** |

## Expand "How it's calculated"

1. On the right of the "Source:" line at the bottom of the card, click **How it's calculated**.
2. The bottom of the card expands, with one block per calculation (if the same metric was calculated several times, there are several blocks, titled by date or object). Each block has three fixed lines:

   | Line | What it says | Example |
   |---|---|---|
   | Definition | The formula + whether it's platform-reported or first-party + a business explanation | "ROAS = conversion value (platform-reported) ÷ spend," "Numbers as reported by the platform (Platform-reported)" |
   | Scope | The dates and number of days, or "Current value (not by date)"; one row per day or per week; time zone; grouping; filters written in business language | "10/13–10/19 (7 days)," "grouped by campaign," "only where product name contains "silver-gray running shoe"" |
   | Data | Where it was fetched live from, what time, whether it all came through, and which source failed | "Live from Meta," "fetched at 14:02," "complete" |

3. Below that are the result rows used in the calculation: 5 rows at first, and clicking **Show all N rows** expands them in place (up to 30 rows; more are in the calculation step). Ratios also list the numerator and denominator separately.
4. The gray line at the very bottom is technical details (metric ID, definition version, ontology version, time zone), for checking and troubleshooting.
5. Click **View calculation step** and the conversation scrolls to the step for that fetch, where you can see the raw results.
6. Click **Hide "How it's calculated"** to collapse it.

<!-- shot: card-explain | A ROAS metric card with "How it's calculated" expanded: the three explanation lines, 5 result rows, "Show all 7 rows" and "View calculation step" -->

## See the metric definition and definition version

Hover over the source to see the definition in one line. Click the metric name in the source to open the read-only metric drawer, which shows the metric's definition at the time the card was calculated and its version history:

- The drawer shows the definition the card was calculated with by default. If someone has changed the definition since, the top says "This is definition v1, used when the card was calculated. The current version is v2." Click **View current definition** to switch to the current version; the top then says "This is the current definition v2. The card used v1." Click **View the card's definition** to switch back.
- If the metric has since been deleted, it says "This is definition v1, used when the card was calculated. This metric is no longer in the ontology." If it can't be found at all, it says "This metric is no longer in the ontology."
- If the version the card was calculated with can't be loaded, it says "Couldn't load definition v1 used when the card was calculated. Showing the current v2 instead." (If there's no current one either: "Couldn't load definition v1 used when the card was calculated.")
- **View step** at the bottom of the drawer scrolls to that calculation.

To change the definition itself, see [Define a metric](/en/ontology/define-metric/).

## Change "Choices I made for you"

This block only appears when Kumi actually made choices for you, with at most 4 items. Saying "today," "yesterday," a specific date or a particular definition doesn't count as Kumi choosing for you. When a platform-reported metric has only this one definition, if the wording in the body text dropped the definition note (for example "ROAS (platform-reported)" written as "ROAS") and you didn't mention a definition either, an item is still listed, with the reason "the only definition available: counted by the platform's own attribution rules." That item can't be changed.

| This item | Example | The reason will read | What you can change it to |
|---|---|---|---|
| Definition ("ROAS definition") | Platform-reported | "per the preference you gave earlier," "you skipped the choice, so the default definition," "not specified, so the default definition," "per the standard in the asset," "the only definition available: counted by the platform's own attribution rules" | Other definitions of this metric in the ontology (with only one definition, this item has no **Change**) |
| Time range | Per "last week" · 10/13–10/19, not including today · China Standard Time (time zone in ontology settings) | The words in your question that referred to time; the time zone source reads "time zone set in the metric," "time zone in ontology settings" or "no time zone set, so UTC" | Last 7 days, last 14 days, last 30 days, last week (calendar week), this month, excluding the current one |
| Featured product | Silver-gray running shoe (link name · on sale · 2,583 units) | "per the team's featured-item record" | Other products with the same name, or "Whole store, not just featured" |
| Which campaigns to compare (when ranking, the label is "Which {objects} to compare") | "12 with spend ≥ ¥1,000 and some conversion value" | Those excluded are listed separately: "3 with no conversion value," "5 with spend under ¥1,000," "2 with no spend" | "Include those with no conversion value" or "Only those with conversion value" |

Steps:

1. Click **Change** to the right of the item you want to change.
2. The options expand in place; choose one with the arrow keys or the mouse ("Pick a different one to recalculate"). Products with the same name as the featured one have to be fetched, so you'll first see "Looking for others with the same name…".
3. Click **Recalculate with this**. Kumi sends an ordinary message for you, such as "Change the time range to "Last 30 days" and recalculate," then fetches as usual and shows a new card.
4. If you change your mind, click **Cancel** or **Show less**.

The time zone can't be changed here; it's only shown in the time item. To change the time zone, change the ontology settings or the metric definition.

## What happens when data is incomplete or has no source

| What you see | What it means | What to do |
|---|---|---|
| The source line in a warning color, saying "Incomplete: only 500 rows came back, so the numbers are low"; the reason may also be "some data couldn't be fetched this time," "only about 80% (12,000 rows) was fetched in time" or "only covers up to 10/17" | The live fetch was cut off, timed out or only got part of the range; totals will be low | Narrow the time range or add filters and ask again |
| "so the numbers are low" / "calculated only from what was fetched, so it may differ from the full data" | The first is for totals; the second for ratios and averages | Same as above |
| A table or chart says "Partly fetched" or "Not fetched" | The platform didn't return complete data for those days, so they aren't shown as 0 | Ask about those days again later |
| "This fetch was incomplete; the card only uses its complete days, 9/28–10/4" | The card only quotes the complete rows, so its numbers can be trusted | — |
| "Meta couldn't be fetched this time and isn't included" | One source failed, so the results only include the others | Check the connection and ask again |
| "2 numbers have no source and are marked in the table" | A few cells in the table couldn't be found in the fetched results | Go by the unmarked cells and "How it's calculated" |
| "No source found for these numbers, so they're shown as text only" | A metric card's or chart's numbers didn't match a source, so the whole card is downgraded to text | Have Kumi recalculate |

## How live data is fetched

- When the time span is long or there's a lot of data, Kumi splits one fetch into several parts fetched in parallel, and the work card says "Fetching data from Meta · 3 of 8 parts done." When there's too much data, it says "Too much data at once. Fetching in smaller parts (attempt 2)."
- When the platform rate-limits, Kumi waits automatically and says "Meta is rate-limiting requests. Continuing in 20s," with no need for you to ask again.
- If you ask about the same range again within a few minutes, the result just fetched is reused, and the "Data" line says "fetched 30 seconds ago."
- When the period you asked about includes today or yesterday, the end of the source line notes "Platform data may still be updating."

## Common situations and limits

- **Two people get different numbers**: expand each person's "How it's calculated" and compare the definition version, time zone and filters. Common causes: one uses platform-reported and the other first-party, or one person's personal memory has a definition preference.
- **It doesn't match the ad platform**: first check the dates and time zone in "Scope," then whether it's platform-reported. The ad platform may split days by the ad account's time zone.
- **The number didn't change after I changed something**: "Recalculate with this" is an ordinary message, and Kumi fetches again. If the result really is the same under the new conditions, the card's number doesn't change, and "Choices I made for you" shows the new choice.
- **Cards in old conversations**: a card remembers the definition version it used. If the definition changes later, the old card's number doesn't change automatically, and the drawer shows the difference between the two versions.

## If something goes wrong

For wrong numbers, incomplete data, or two people getting different results, see [Wrong numbers, incomplete data, two people getting different results](/en/troubleshoot/answers/).

## Related articles

- [Ask about your data in one sentence, and understand the definitions and evidence in the answer](/en/ask/ask-data/)
- [Interactive cards](/en/ask/cards/)
- [Define a metric](/en/ontology/define-metric/)
- [Card reference](/en/dev/ref/cards/)
