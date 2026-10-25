---
title: "Platform field changes and suggestions: an ontology that learns as you use it"
description: Every day Kumi checks whether the data returned by ad platforms and stores has gained or changed anything, and collects names and metrics that didn't match when people asked questions. Purely new additions are added automatically (and can be undone); everything else goes into "Pending" for you to confirm.
type: how-to
audience: human
assets: [ontology]
capabilities: [O16, O17]
philosophy: [assets-as-context, proactive]
roles: [owner, editor]
verified: 2026-10-25@fff2ba85
---

An ontology doesn't stay fixed once it's published. Platforms change: Meta adds a new field, Shopify's product status gains a new value, an API gets renamed. Teams change too: people start calling ROAS "return on ad spend," and someone keeps asking about "repeat purchase" when the ontology has no such metric yet. Kumi does two things every day to keep up: **Check for changes**, which looks at whether the data platforms return has gained, lost, renamed or changed the type of anything compared with last time; and **suggestions**, which collect the places where people asking Kumi got no match, got something ambiguous, or corrected it. For example, if three people ask about "return on ad spend" two weeks running, Kumi adds it automatically as a synonym for ROAS; if someone asks about "repeat purchase" 4 times with no match, "Pending" on the overview shows "Asked about "repeat purchase" 4 times in the last 30 days with no match · 3 people," and clicking **Ask the assistant** fills the gap.

Why do this? The ontology is Kumi's context, and when context goes stale, answers quietly get worse: after a platform renames a field, a property keeps coming back empty and nobody notices; a colleague switches to a different word and Kumi doesn't recognize it. Turning these findings into visible, undoable changes keeps the ontology fitting your business more closely the more you use it, instead of going out of date (see [Assets are context: Kumi understands you better the more you use it](/en/philosophy/assets-as-context/)). Purely new things are added automatically, while changes to definitions and deletions still need a person to decide. It's the same idea as [proactive "Today" and automations](/en/philosophy/proactive/): Kumi finds things on its own, and people only handle the few that need judgment.

:::note[Before you start]
- **Who can do this**: Editors and above can check for changes by hand, undo auto-applies and handle pending items; everyone can see the results.
- **You need**: a published shared ontology. Checking for changes is only done on the shared ontology (that's where all platform sources are).
:::

## The fastest way: just ask Kumi

> Check the shared ontology to see whether anything changed on the platform side.

> Handle the ontology's pending items.

> Add the metric "Repeat purchase rate": customers with 2 or more orders in the last 90 days ÷ customers who ordered.

> "Return on ad spend" isn't ROAS. Remove that synonym.

> Alert me when the ontology has new suggestions.

The last one creates an automated rule with the condition "when the ontology has new suggestions."

## What Kumi does, what you do

| Kumi does | You do |
|---|---|
| Every day at 08:30 (in the ontology's time zone), takes one page of the last 7 days of data from each published source and compares it with last time | Nothing |
| Publishes purely new findings (new fields, new values, new campaigns sorted by grouping rules, new names) automatically as a new version, with an in-app notification to people who can edit | Look at the notification; **Undo** if it's wrong |
| Writes findings that need judgment (fields disappearing, renamed, changing type, new fields that look like personal information) into the draft and puts them in "Pending" | Confirm or withdraw |
| Collects suggestions, choosing just the single most likely handling for each, and runs deterministic checks | Handle ones such as missing metrics where you need to set the definition |
| When a source errors, states the reason and the next step (Connect, Fill in) | Use the button |

## Check for changes

On the shared ontology's **Overview**, "Manage → Check for changes." The description reads: "Checks whether the data from your ad platforms and store gained or changed anything, and collects names and metrics people asked Kumi about that didn't match. Pure additions (new data fields, new values, newly grouped campaigns, new names) are added automatically; everything else goes to Pending for you to confirm."

<!-- shot: ontology-drift | Check for changes: last check time, how many were applied automatically (undoable), how many are pending -->

1. Look at where things stand in this row: "Last checked: today 08:30 · 6 sources," or "Not checked yet. When a platform changes its fields or API, click "Check for changes" to find out."
2. To check right away, click **Check for changes** ("Checking…").
3. The result is one of three:
   - "Check complete: nothing needs your attention";
   - "Check complete: 2 pending";
   - "Check complete: 3 applied automatically (v8), 1 pending."
4. Expand to see each item, for example:
   - "Meta added the field "Quality ranking"; it was added to Campaign automatically";
   - "A new value appeared for Shopify order "Sales channel": pos, added to the options automatically";
   - "Meta no longer returns the field "Link clicks", so "Link clicks" on Daily ad spend will be empty";
   - "Meta's "Unique clicks" field seems to have been renamed to "Link clicks": "Link clicks" on Daily ad spend switches to the new field (pending review)";
   - "Shopify returned no Order data this time, so there's nothing to compare yet (normal if nothing ran during this period)."
5. Pending items are handled together in "Pending" at the top of the overview (see [Changes, reviews, publishing, versions and rollback](/en/ontology/publish-review/)), or click **Ask the assistant** to hand them to Kumi. Items where a source errored have **Connect** / **Fill in** next to them; ones related to grouping rules have **View grouping rules**.

### What a check finds

| Finding | How it's handled |
|---|---|
| The platform added a field | Added as an optional property, auto-applied; ones that look like personal information need review; when auto-apply is off, you confirm |
| A single-choice property has a new value | Added to the options automatically |
| A field is no longer returned | Pending: the related property will be empty |
| A field seems to have been renamed | Pending review: the property switches to the new field |
| A field's type changed | Warning: the related property may be calculated wrongly |
| The total for the same period changed by more than 5% compared with last time | Warning: the platform may have backfilled data, or the definition changed |
| Newly appearing campaigns match a published grouping rule | Sorted in automatically |
| A source errors | "The platform API may have changed"; authorization refused or not connected → Connect; settings missing → Fill in |

Checks only record field names and the kinds of values, and **don't store raw data**.

### Undo an auto-apply

The most recent auto-apply is shown in this row, "3 applied automatically this time," with **Undo this auto-apply** next to it. The confirmation dialog says "Goes back to the v7 definition and publishes it as v9. Other unpublished edits in your draft are kept." Only the version currently in effect can be undone; if something has been published since, it can't be, so use [rollback](/en/ontology/publish-review/) instead.

Automatically added synonyms can be undone individually: "Undone. This name won't be added automatically again for 30 days." Automatically added synonyms in the object drawer can also be deleted.

## Suggestions

When answering, Kumi notes these situations:

- Something you mentioned couldn't be found, or several things couldn't be told apart (for example, "Singles' Day" looks like both a marketing initiative and a campaign);
- The metric you asked about isn't in the ontology ("repeat purchase");
- You corrected Kumi ("return on ad spend means ROAS"), or said the ontology is missing a concept.

### When they're handled

Once a day, along with checking for changes (also when you click "Check for changes" by hand on the shared ontology). Only ones from the last 30 days that came up at least 3 times (at least 2 for corrections) are handled, at most 10 at a time. Synonyms are only added automatically once at least 2 people have used them.

### What they become

| Situation | Result |
|---|---|
| A new name clearly refers to a type or metric | Added as a synonym, auto-applied, undoable |
| A new name clearly refers to a specific object (for example "Singles' Day sale" = "Singles' Day") | Added as a synonym of that object, without a new version; once undone, it isn't added automatically again for 30 days |
| An unclear description caused a misunderstanding | The description is added to, going into the draft for review |
| A metric is missing | Goes into "Pending"; **Ask the assistant** prefills "Add the metric "repeat purchase"…", and you set the definition in the conversation |

Before writing anything automatically, deterministic checks run: the target really exists, the new name doesn't clash with other names or synonyms, and it won't cause other objects to be misidentified; anything that fails is downgraded to pending. Every item on the review card carries its basis: "Asked about "repeat purchase" 4 times in the last 30 days with no match · 3 people."

### Benchmark questions grow too

When the same question has been asked by at least 2 people within 30 days (or 3 or more times by someone who can edit the ontology) and isn't in the question bank yet, it's added as a benchmark question, at most 3 a week. Every future publish is checked against it for regressions.

### Privacy

Each item records only the name itself (up to 80 characters), the count, the distinct people who asked (up to 20), and when it first and last appeared. Questions asked in evaluations, trials and builds aren't recorded. Suggestions that haven't come up again in 90 days are deleted.

## What you'll see when it's done

- After an auto-apply, version history has a new version with the origin "Auto-applied," and people who can edit get an in-app notification.
- The number of "Pending" items matches "N pending" on the shared ontology card in the ontology overview.
- Added synonyms take effect immediately: ask about "return on ad spend" again and Kumi calculates it as ROAS directly.

## Common situations and limits

- **Only the shared ontology has Check for changes**: scenario ontologies have no platform sources, so there's nothing to check.
- **Whose identity checks run as**: the daily check runs as the person who most recently published the ontology; if that person has left or has only view permission left, it doesn't run, while clicking **Check for changes** by hand isn't affected.
- **Auto-apply is on by default**: when it's off, every finding goes into pending, and this row says "Auto-apply is off."
- **Field renames are a guess**: a rename only "seems" to have happened, so it always needs review.
- **The platform had no data for this period**: it says "… returned no … data this time, so there's nothing to compare yet," which doesn't count as an error.

## If something goes wrong

- Check for changes didn't finish: "Couldn't finish checking for changes: …," usually because the platform can't be reached or authorization expired; see [Can't connect, authorization expired, can't see data](/en/troubleshoot/connections/).
- An automatically added synonym made Kumi misidentify something: undo it, and it won't be added automatically again for 30 days.

## Related articles

- [Changes, reviews, publishing, versions and rollback](/en/ontology/publish-review/)
- [Segments, grouping rules and owners](/en/ontology/segments-owners/)
- [Define a metric](/en/ontology/define-metric/)
- [Memory and team instructions](/en/memory/memory/)
