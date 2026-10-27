---
title: "\"How it's calculated\" and \"Choices I made for you\""
description: See at a glance whether a number uses a definition your team has certified, understand its definition, scope and where its data came from, and expand every row used in the calculation. Change the choices Kumi made for you and have it recalculate, and save questions it got right as benchmark questions.
type: how-to
audience: both
assets: [conversation, connection, ontology]
capabilities: [C03, C04, C05, D12]
philosophy: [traceable-numbers, you-decide]
roles: [owner, editor, member, viewer]
verified: 2026-10-25@t-trust
---

In the source line at the bottom of a card, each metric name has a small pill in front of it: "✓ Certified" (green) means this is a definition your team has settled on, and "◌ Default definition" (a warm dashed outline) means it still uses the data pack's standard formula and the team hasn't confirmed it yet. "How it's calculated" is the toggle next to the source line. Expanded, it first says who certified the definition and when, then spells out the number's definition (how it's calculated), its scope (which days, which time zone, how it's grouped and filtered), its data (which platform, what time it was fetched, whether it all came through), and every row that went into the calculation. "Choices I made for you" is a small block above the answer that lists the things you didn't specify and Kumi settled for you, such as which days "last week" means, which ROAS definition to use, or which product "silver-gray running shoe" was matched to. Each one can be **Change**d. For example, Zhou asks for "the 3 campaigns with the lowest ROAS last week." Above the answer it says "Time range: per "last week" · 10/13–10/19, not including today · China Standard Time (time zone in ontology settings)." Zhou opens "How it's calculated" under the table. The top line reads "Certified · Certified as the team definition by Wang Xiaoming on 10/20," followed by "ROAS = conversion value (platform-reported) ÷ spend" and two columns with each campaign's spend and conversion value. The answer checks out, and since Zhou can edit the ontology, Zhou clicks **Answer is right — save as a benchmark**. From now on, whenever anyone changes the ROAS definition, Kumi checks this question first to see whether the answer changes.

Marketing decisions move real money, and a number nobody can explain can't be used to change a budget, however good it looks. Kumi's principle is to get it right and be able to say how it was calculated: numbers are calculated on the server with the ontology's definitions, every number on a card is checked against its source, and incomplete data is stated plainly (see [Get it right, and be able to say how it was calculated](/en/philosophy/traceable-numbers/)). When Kumi makes choices for you, it lays them out and lets you decide whether they're right (see [People only handle the checkpoints and confirmations](/en/philosophy/you-decide/)). "Certified" turns "is this number using the definition the team agreed on?" into something you can see at a glance, instead of something you have to ask around about. Questions you confirm as correct become the team's benchmark questions, so every future change to a definition has to pass them first. These notes are what make an answer an asset you can save, share and take into a meeting. After reading this, you'll be able to check any number, tell whether it uses a team definition, and have Kumi recalculate it the way you want in seconds.

:::note[Before you start]
- **Who can see it**: anyone who can see the conversation can expand "How it's calculated," Viewers included.
- **Who can change and recalculate**: Owners, Editors and Members; **Change** only appears on the last turn, once the run has finished.
- **Who can certify a default definition**: people who can publish the shared ontology (the workspace Owner, or the shared ontology's owner) see **Certify as team definition** in "How it's calculated"; everyone else sees "Someone who can publish the shared ontology needs to certify."
- **Who can save benchmark questions**: people who can edit that ontology see **Answer is right — save as a benchmark** at the very bottom of "How it's calculated"; Viewers and read-only conversations don't.
- **When it's there**: "How it's calculated" and the certification mark only appear when the number comes from a metric in the team's ontology. Numbers that come straight from an integration or MCP tool only have a source, not this toggle.
:::

## The fastest way: just ask Kumi

If you don't want to open it, you can just ask or make the change directly:

> How was this ROAS calculated?

> Change the time range to the last 30 days and recalculate.

> Switch to the ROAS definition we set ourselves.

> Don't use the featured product; calculate for the whole store.

> That's wrong. Use our first-party ROAS.

Kumi explains the definition, or fetches again with the new conditions and shows a new card. When you correct a definition, a term or a scope like in the last example, Kumi records the correction as usual and also asks "Use this next time too?" under the answer, so you can save it to your own memory or as the team definition; see "After a correction: use this next time too?" below.

## What Kumi does, what you do

| Stage | Kumi does | You do |
|---|---|---|
| Calculating | Calculates on the server with the ontology's definition, recording the formula, scope, time zone and the filters actually used | — |
| Showing whether it's a team definition | Puts a "Certified" or "Default definition" pill in front of each metric in the source line, and says who certified it and when in "How it's calculated" | If the default definition looks right, someone who can publish the shared ontology clicks **Certify as team definition** |
| Checking | Finds a source in the fetched results for every number on a card; anything it can't find is flagged or shown as text | When you see "no source found," go by "How it's calculated" |
| Explaining | Lists the choices it made for you, with a short reason for each | Click **Change** if something's wrong |
| Recalculating | Once you pick a new value, fetches again with the new conditions | Click **Recalculate with this** |
| Remembering corrections | After you correct a definition, asks "Use this next time too?" under the answer; when you want a definition the ontology doesn't have yet, asks "Add this definition to the team ontology?" | Choose **Save to my memory**, **Save as team definition**, **Have Kumi add it** or **No thanks** |
| Keeping a test question | Saves the question you confirmed as correct to the ontology's benchmark questions, and uses it first in before / after comparisons when a definition changes | After checking, click **Answer is right — save as a benchmark** |

## See at a glance whether it's a team definition

The source line reads something like "Source: ✓ Certified ROAS (platform-reported) · Live · Meta only": the pill in front of the metric name stands on its own, apart from the clickable metric name and the source text, so a glance tells you whether the number uses a definition the team has agreed on.

| Mark | What it means | On hover |
|---|---|---|
| ✓ **Certified** (green pill) | The team settled on this definition: someone who can publish published this version of it, or certified the default definition | "Certified as the team definition by Wang Xiaoming on 10/20" |
| ◌ **Default definition** (warm dashed outline) | Calculated with the platform data pack's standard formula. The number isn't wrong; the team just hasn't signed off yet | "Uses the data pack's standard formula; the team hasn't confirmed it yet" |
| No mark | An older card, or the number doesn't come from a metric in the ontology | — |

Where certification comes from:

- **Recorded at publish time**: when someone who can publish publishes a version of the ontology, metrics whose definition is new or changed record who certified them and when; metrics whose definition didn't change keep their existing certification. So the date on "Certified" is when this definition was last settled by a person, not the most recent publish.
- **Certifying the default definition**: when someone who can publish the shared ontology clicks **Confirm** on Home or **Certify as team definition** on a card, every metric in the shared ontology without its own certification counts as certified by them at that moment, including on cards calculated earlier.
- **What doesn't count**: an "Auto-applied" version (additions only, no definition changes) and the version generated automatically from default definitions when a platform is connected. Nobody has reviewed the definitions in those, so no certification is recorded.
- If the person who certified has left the workspace, it says "Former member"; if the system published it, only the date is shown.

"Default definition" is shown only as this pill; it's no longer mixed into the source text.

## Certify a default definition as the team definition

If you've looked at the default definition and want to keep it, you can certify it right on the card, without going to Home:

1. On a card marked "Default definition," click **How it's calculated**.
2. The top line reads "Certification: Default definition · Uses the data pack's standard formula; the team hasn't confirmed it yet."
   - If you can publish the shared ontology, **Certify as team definition** is next to it, with a gray note below saying how many are certified together, for example "12 default definitions in the shared ontology are certified together."
   - If you can't, it says "Someone who can publish the shared ontology needs to certify." Send the card to the workspace Owner.
3. Click **Certify as team definition**. The line changes to "✓ Certified · Certified as the team definition by you on 10/25," and the "Default definition" pills on the other cards on the page change to "Certified" too, including cards calculated before you certified. The same holds when you reopen the page or an older conversation, and other people see your name and the date. Right after you certify, the line has **Withdraw**, which puts the definitions back to default; once a newer version has been published it can no longer be withdrawn (that publish is itself a certification).

Certifying only approves the definition. It doesn't change any definition, so the numbers stay the same. If you want a different formula, don't certify; just tell Kumi how it should be calculated (see [Define a metric](/en/ontology/define-metric/)).

<!-- shot: card-explain-certify | The "Certification" line at the top of "How it's calculated": Default definition · Uses the data pack's standard formula; the team hasn't confirmed it yet, with the "Certify as team definition" button and the gray note "12 default definitions in the shared ontology are certified together" -->

## Expand "How it's calculated"

1. On the right of the "Source:" line at the bottom of the card, click **How it's calculated**.
2. The bottom of the card expands, with one block per calculation (if the same metric was calculated several times, there are several blocks, titled by date or object). Each block starts with "Certification," followed by three fixed lines:

   | Line | What it says | Example |
   |---|---|---|
   | Certification | If certified, who certified it as the team definition and when; if it's a default definition, that the team hasn't confirmed it yet (people who can publish the shared ontology see **Certify as team definition** next to it). Cards without certification information don't have this line | "✓ Certified · Certified as the team definition by Wang Xiaoming on 10/20," "Default definition · Uses the data pack's standard formula; the team hasn't confirmed it yet" |
   | Definition | The formula + whether it's platform-reported or first-party + a business explanation | "ROAS = conversion value (platform-reported) ÷ spend," "Numbers as reported by the platform (Platform-reported)" |
   | Scope | The dates and number of days, or "Current value (not by date)"; one row per day or per week; time zone; grouping; filters written in business language | "10/13–10/19 (7 days)," "grouped by campaign," "only where product name contains "silver-gray running shoe"" |
   | Data | Where it was fetched live from, what time, whether it all came through, and which source failed | "Live from Meta," "fetched at 14:02," "complete" |

3. Below that are the result rows used in the calculation: 5 rows at first, and clicking **Show all N rows** expands them in place (up to 30 rows; more are in the calculation step). Ratios also list the numerator and denominator separately.
4. The gray line at the very bottom is technical details (metric ID, definition version, ontology version, time zone), for checking and troubleshooting.
5. Click **View calculation step** and the conversation scrolls to the step for that fetch, where you can see the raw results.
6. If you can edit this ontology, the very bottom also has **Answer is right — save as a benchmark**; see the next section.
7. Click **Hide "How it's calculated"** to collapse it.

<!-- shot: card-explain | A ROAS metric card with "How it's calculated" expanded: the certification line, the three explanation lines, 5 result rows, "Show all 7 rows," "View calculation step," and "Answer is right — save as a benchmark" at the bottom -->

## Answer is right — save as a benchmark

Benchmark questions are the set of questions an ontology must answer correctly; when a definition changes, Kumi runs them against the before and after versions. The question you just checked makes the best one: the team really asked it, and someone confirmed the answer was right.

1. Once you've checked "How it's calculated" and the number is right, click **Answer is right — save as a benchmark** at the very bottom. Next to it is the exact question that will be saved, for example "Saves the question "the 3 campaigns with the lowest ROAS last week"; when a definition changes, it's checked first."
2. Kumi saves your exact words from this turn, plus the metrics this card used, to the ontology's benchmark questions, marked "Answer verified." If the same sentence is already in the list, it doesn't add a duplicate; it just marks the existing one "Answer verified."
3. Once saved, the line changes to "✓ Saved as a benchmark question: when a definition changes, this question is checked first · Withdraw." Clicking **Withdraw** deletes a newly added question, or just removes "Answer verified" from one that was already there.

From then on, when someone changes a definition in this ontology, the draft's before / after comparison picks questions with verified answers first, marks each of them "Answer verified," and the summary adds "(incl. N real questions with verified answers)"; see [Changes, reviews, publishing, versions and rollback](/en/ontology/publish-review/).

Messages Kumi sends for you aren't questions the team would ask, so they don't get this button: for example "No, change it to: …" after **No, change it to…**, "Save the correction I just made as the team definition…" after **Save as team definition**, and "… and recalculate" after changing a choice.

Each ontology has at most 30 benchmark questions. When it's full, you'll see "There are already 30 benchmark questions, so this one wasn't saved. Remove a few first." Existing questions are never pushed out.

## After a correction: use this next time too?

When Kumi uses a definition you didn't mean, just correct it in the conversation. Kumi recalculates your way and records the correction as usual, then adds a line under the answer. Which line you get depends on whether the ontology already has the definition you want:

**The ontology already has that definition.** For example, ROAS in the ontology has both a platform-reported and a first-party definition, and you say "That's wrong. Use our first-party ROAS." Kumi recalculates with the first-party definition, then asks:

> Use this next time too? "ROAS": use the first-party definition　**Save to my memory**　**Save as team definition**　No thanks

- **Save to my memory** (the main button): saves it to your personal memory right away, for you only, and shows "Saved to your memory: from now on "ROAS" is calculated this way for you · Withdraw · Manage memory." When personal memory is off, this button isn't there; see [Memory and team instructions](/en/memory/memory/).
- **Save as team definition**: so the whole team calculates it this way from now on. Kumi says "Save the correction I just made as the team definition: "ROAS" — …" for you and goes through an ontology change card. The gray note underneath reads "Team definitions take effect only after you confirm and they're checked": once you confirm the change card, a before / after comparison runs automatically against the benchmark questions, and after you confirm the publish card the whole team calculates it this way, with the metric marked "Certified" on cards. Only people who can edit this ontology see this button.
- **No thanks**: the line goes away.

**You want a new definition the ontology doesn't have yet.** For example, you say "That's wrong. Meta purchases should only count website purchases," while the ontology counts Meta purchase conversions across all channels. Memory can only pick among existing definitions and can't change a formula, so the line asks:

> Add this definition to the team ontology? "Meta purchases": only count website purchases　**Have Kumi add it**　No thanks

Clicking **Have Kumi add it** takes the same path: change card, before / after comparison and publishing. Once published, the whole team calculates it the new way. People who can't edit the ontology don't see this line; to add the definition for the team, ask a colleague who can edit the ontology.

With either button, Kumi brings up the change card, the checks and the publish card right in this conversation; you don't need to go to another page. Once published, Kumi registers the word you used (for example "ROAS") on that definition: from then on, a plain "ROAS" question from anyone in any conversation (including the card Kumi shows first when you ask for a single number), the key numbers on Home "Today", and newly created automated rules all use the team definition, and "Choices I made for you" gives the reason "per the team’s agreed definition." If a question names another definition (for example "platform ROAS"), Kumi uses what was asked for. If several definitions use the same word, the most recently certified one wins; if Kumi can't tell, it asks you first.

The line only appears on the last turn and disappears once you send your next message. In one conversation it only asks once per term, and anything you've handled (saved, handed to Kumi, or clicked **No thanks**) isn't asked again on this device. When no button is available, the line doesn't appear.

<!-- shot: correction-offer | The line under the answer: "Use this next time too? "ROAS": use the first-party definition" with "Save to my memory," "Save as team definition," "No thanks" and the gray note -->

<!-- shot: correction-define | The line under the answer: "Add this definition to the team ontology? "Meta purchases": only count website purchases" with "Have Kumi add it" and "No thanks" -->

## See the metric definition and definition version

Hover over the source to see the definition in one line. Click the metric name in the source to open the read-only metric drawer, which shows the metric's definition at the time the card was calculated and its version history:

- The drawer shows the definition the card was calculated with by default. If someone has changed the definition since, the top says "This is definition v1, used when the card was calculated. The current version is v2." Click **View current definition** to switch to the current version; the top then says "This is the current definition v2. The card used v1." Click **View the card's definition** to switch back.
- If the metric has since been deleted, it says "This is definition v1, used when the card was calculated. This metric is no longer in the ontology." If it can't be found at all, it says "This metric is no longer in the ontology."
- If the version the card was calculated with can't be loaded, it says "Couldn't load definition v1 used when the card was calculated. Showing the current v2 instead." (If there's no current one either: "Couldn't load definition v1 used when the card was calculated.")
- **View step** at the bottom of the drawer scrolls to that calculation.

To change the definition itself, see [Define a metric](/en/ontology/define-metric/).

## Change "Choices I made for you"

This block appears when Kumi actually made choices for you, with at most 4 choices; it also appears when the number comes with a caveat (see "Caveat" below the table). Saying "today," "yesterday," a specific date or a particular definition doesn't count as Kumi choosing for you. When a platform-reported metric has only this one definition, if the wording in the body text dropped the definition note (for example "ROAS (platform-reported)" written as "ROAS") and you didn't mention a definition either, an item is still listed, with the reason "the only definition available: counted by the platform's own attribution rules." That item can't be changed.

| This item | Example | The reason will read | What you can change it to |
|---|---|---|---|
| Definition ("ROAS definition") | Platform-reported | "per the preference you gave earlier," "per the team’s agreed definition," "you skipped the choice, so the default definition," "not specified, so the default definition," "per the standard in the asset," "the only definition available: counted by the platform's own attribution rules" | Other definitions of this metric in the ontology (with only one definition, this item has no **Change**) |
| Time range | Per "last week" · 10/13–10/19, not including today · China Standard Time (time zone in ontology settings) | The words in your question that referred to time; the time zone source reads "time zone set in the metric," "time zone in ontology settings" or "no time zone set, so UTC" | Last 7 days, last 14 days, last 30 days, last week (calendar week), this month, excluding the current one |
| Featured product | Silver-gray running shoe (link name · on sale · 2,583 units) | "per the team's featured-item record" | Other products with the same name, or "Whole store, not just featured" |
| Which campaigns to compare (when ranking, the label is "Which {objects} to compare") | "12 with spend ≥ ¥1,000 and some conversion value" | Those excluded are listed separately: "3 with no conversion value," "5 with spend under ¥1,000," "2 with no spend" | "Include those with no conversion value" or "Only those with conversion value" |

A **Caveat** isn't a choice made for you, so it has no **Change**: whenever the number comes with one, it's always listed in this block (at most 3), whether or not the answer shows a card. One kind is written in the metric's definition; for example Order total, Average order value, Net sales and ROAS (first-party) say "Refunds are not deducted (this number includes orders that were later refunded); for figures with refunds taken out, use “Net sales (after refunds)”", with the small gray reason "from this metric’s definition." The other kind says this data pull was incomplete and only part of the data came back, with the reason "about this data pull." Check this line before you use the number to make a decision.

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

- **Two people get different numbers**: expand each person's "How it's calculated" and compare the certification, definition version, time zone and filters. Common causes: one uses platform-reported and the other first-party, or one person saved a correction to their own memory and has a definition preference there. To get the whole team on the same page, save it as the team definition.
- **Can I use numbers on a default definition?** Yes. A default definition is the platform's standard formula, and the numbers are right; the mark only says the team hasn't signed off. Before you base a decision on it, have someone who can publish the shared ontology certify it, or change it to the team's formula.
- **Older cards calculated before certifying**: certifying doesn't change the definition, so the old cards' numbers stay the same; after certifying they show "Certified" too, with who certified it and the date ("you" when it was you), and the certification line in "How it's calculated" changes the same way.
- **Certification after a definition changes**: when the new definition is published, it records the publisher and the time, and cards show the certification of that version; earlier cards still remember the definition version they used.
- **Saved the wrong benchmark question**: click **Withdraw** right after saving; to delete it later, remove it from the ontology's benchmark questions.
- **It doesn't match the ad platform**: first check the dates and time zone in "Scope," then whether it's platform-reported. The ad platform may split days by the ad account's time zone.
- **The number didn't change after I changed something**: "Recalculate with this" is an ordinary message, and Kumi fetches again. If the result really is the same under the new conditions, the card's number doesn't change, and "Choices I made for you" shows the new choice.
- **Cards in old conversations**: a card remembers the definition version it used. If the definition changes later, the old card's number doesn't change automatically, and the drawer shows the difference between the two versions.

## If something goes wrong

For wrong numbers, incomplete data, or two people getting different results, see [Wrong numbers, incomplete data, two people getting different results](/en/troubleshoot/answers/).

## Related articles

- [Ask about your data in one sentence, and understand the definitions and evidence in the answer](/en/ask/ask-data/)
- [Interactive cards](/en/ask/cards/)
- [Define a metric](/en/ontology/define-metric/)
- [Changes, reviews, publishing, versions and rollback](/en/ontology/publish-review/)
- [Card reference](/en/dev/ref/cards/)
