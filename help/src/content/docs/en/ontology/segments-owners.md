---
title: Segments, grouping rules and owners
description: Segments pick out a group of objects by conditions (such as campaigns whose ROAS keeps falling) for use in automated rules, filters and apps; grouping rules automatically sort campaigns into marketing initiatives by name; owners spell out who each object belongs to and who gets its alerts.
type: how-to
audience: human
assets: [ontology, automation]
capabilities: [O11]
philosophy: [shared-understanding, proactive]
roles: [owner, editor, member]
verified: 2026-10-25@fff2ba85
---

This page covers three things in the ontology that make "a pile of objects" easy to manage. **Segments** pick out a group of objects by conditions, for example "campaigns with ROAS (platform-reported) above 3 over the last 7 days and spend above 10,000 over the last 7 days" (high-potential campaigns), or "campaigns with ROAS (platform-reported) below 1.5 for 3 days in a row." **Grouping rules** sort objects automatically by name, for example "Campaigns whose names start with "2611_" → assigned to the marketing initiative "Singles' Day"." **Owners** spell out who each object belongs to, for example "Yuki owns all campaigns for the Japan market," so automated rule alerts go to Yuki, and when Yuki opens the object list and clicks "Only mine," only Yuki's own show up.

Why have them? A marketing team's questions are rarely about "all campaigns"; they're about "the few that are underperforming," "the Singles' Day batch" or "the ones I own." If you have to describe the conditions again in every conversation, and different people describe them differently, watching misses things and alerts go to the wrong people. Write these groupings, sortings and ownerships into the ontology, and they become assets the team shares: automated rules watch segments, Home "Today" alerts by owner, apps list by segment, and "high-potential campaigns" means the same batch everywhere (see [Ontology: your team's shared understanding of the business](/en/philosophy/shared-understanding/)). This is also what lets [No need to ask: proactive "Today" and automations](/en/philosophy/proactive/) find the right person.

:::note[Before you start]
- **Who can do this**: Editors and above can have Kumi add segments and owner rules, and can create grouping rules; Members can claim objects nobody owns and change the owner of objects they own.
- **You need**: a published ontology. Grouping rules only appear in the shared ontology, and only when there's a manual link of the form "team-maintained type ← platform type" (for example marketing initiative ← campaign).
:::

## The fastest way: just ask Kumi

> Call campaigns with ROAS above 3 and spend above 10,000 over the last 7 days "High-potential campaigns."

> Create a segment: campaigns with ROAS below 1.5 for 3 days in a row.

> Put all campaigns whose names start with 2611_ under "Singles' Day."

> Yuki owns all campaigns for the Japan market; they're the ones whose names start with JP_.

> The owner of a marketing initiative is whoever is in the "Owner" column of the spreadsheet.

> I own this campaign.

## Segments

### What Kumi does, what you do

| Kumi does | You do |
|---|---|
| Writes your description as conditions, using the ontology's metrics and properties | Say how to pick them out |
| Calculates from the draft how many there are now and which ones, and writes it on the confirmation card: "4 right now: …" | Check the list is right; the threshold and period on the card can be changed directly |
| When changing or deleting an existing segment, says how many automated rules and apps use it | Decide whether to change it |

Adding a segment is a purely additive change, so the confirmation card's button is **Save and apply**, and it can be used as soon as you confirm; changing conditions or deleting a segment needs review before publishing.

### What conditions can include

- **Properties**: for example "channel is Meta," "status is Active."
- **A metric's value over a period**: for example "ROAS (platform-reported) above 3 over the last 7 days." Without a period, the segment's default period is used, the last 7 days by default.
- **Consecutive days**: for example "ROAS (platform-reported) below 1.5 for 3 days in a row": the number of consecutive days the condition held up to yesterday, looking only at the last 14 full days.
- **Owner**: for example "ones I own."
- **One hop along a relationship**: for example "belongs to the marketing initiative Singles' Day."
- With Shopify connected, **stock** too: on a campaign, the available stock of the product it features; on a product, its own. Stock is a current number.

### Where they're used

- The segment dropdown on the **Objects** tab: choose a segment and the table lists only its members, with "Only the segment "High-potential campaigns": …" at the top.
- The "Segments" section of the **type drawer**: each segment shows "N right now" (or "At least N right now" above the limit); click **View** to jump to the Objects tab.
- **Trying a metric**: you can calculate for just one segment.
- **In conversations**: "How much did high-potential campaigns spend last week?" Kumi calculates by the segment, and the card's source gains "Segment: High-potential campaigns."
- **Automated rules**: "When a campaign has ROAS (platform-reported) below 1.5 for 3 days in a row, notify its owner." See [Create an automated rule with one sentence](/en/today/rules/).
- **Apps**: dashboards list items by segment.

When you use the marketing starter template with an ad platform connected, the ontology comes with three segments: "ROAS slump," "Budget almost used up this month" and "New ungrouped campaigns," which automated rule suggestions are based on.

## Grouping rules

Grouping rules automatically sort objects from platforms into team-maintained objects by name, for example sorting campaigns into marketing initiatives.

1. Open the shared ontology's **Overview**, and under "Manage → Grouping rules" click **New grouping rule** (only available if you can edit).
2. **Group into**: choose the target, for example the marketing initiative "Singles' Day."
3. **Match on**: choose which campaign property, usually the name.
4. **How to match**: **Starts with** (enter the opening text, such as 2611_; anything whose name starts with it counts), or **Matches pattern (regex)** (advanced; an invalid pattern is flagged).
5. Click **Preview matches**: it says "Will link 12 (380 checked)," "3 already in it," "1 couldn't be linked: reason," listing each one, any of which can be unticked.
6. Click **Confirm and link N**: only the ones you ticked are linked now; the rule itself goes into the shared ontology draft, and once published, each time changes are checked, newly appearing campaigns that can be clearly matched are sorted in automatically. To save the rule without linking anything yet, click **Save rule only**.

<!-- shot: ontology-grouping | New grouping rule: group into "Singles' Day," starts with 2611_, preview shows 12 matches -->

The row in the manage area says "N rules, M not published yet." The preview checks only the first 1,000; the rest are sorted when changes are checked after publishing. You can also just say it in a conversation, and Kumi shows the same preview.

## Owners

### How the owner is determined

The top row under "Properties" in the object drawer is **Owner**, with how it was determined next to it. The first of the following that applies is used:

| Source | What the interface says | Example |
|---|---|---|
| Set by hand | "set by hand" | Someone changed it in the drawer, or claimed it |
| Member property | — | A marketing initiative's "Owner" property is filled in with a member |
| Matched to a member by name or email | "Matched by "Store manager"" | The "Store manager" column of a store spreadsheet holds a name or email; duplicate names aren't matched |
| Follows what it belongs to | "follows its marketing initiative" | A campaign's owner follows the marketing initiative it belongs to (one level only) |
| By owner rule | "by owner rule" | "12 campaigns whose name starts with "JP_" → owner Yuki" |
| None of the above | "No owner yet" | — |

Members who've left the workspace are still shown, with " (left)" after their name, and aren't cleared automatically.

### Change the owner, or claim

In the owner row of the object drawer:

- **Change**: choose a member. Editors and above can change it freely; Members can only change objects they own. The new owner must be a workspace member.
- **Claim**: when nobody owns an object, a Member can claim it for themselves.
- **Reset to default (stop setting by hand)**: removes the manual setting and goes back to the rules.

Say "Yuki owns all campaigns for the Japan market" in a conversation, and Kumi shows a confirmation card listing which objects matched, who they'll belong to, which values didn't match, and which objects' owners will change. Setting up owners for the first time, or appending to the end of the rules, is purely additive; everything else needs review.

### Where owners are used

- The **Objects** tab gains "All / Only mine," and the table gains an Owner column.
- When an **automated rule** notifies "the owner," each object's owner receives just their own; objects with no owner go to the rule's creator.
- Say "How did my campaigns do last week?" in a conversation, and Kumi filters by owner.

Types without owners don't show any of this.

## What you'll see when it's done

- After a new segment is confirmed, the type drawer's "Segments" gains a row "4 right now," and you can choose it in the segment dropdown on the Objects tab.
- After a grouping rule is confirmed, the object drawer of the marketing initiative "Singles' Day" says "contains 12 campaigns."
- After owners are set up, the object drawer says "Owner Yuki · by owner rule," and Yuki can use "Only mine."

## Common situations and limits

- **Too many segment members**: for segments that use metrics, beyond 500 it takes the 500 with the highest spend and says "At least N right now"; platform types are fetched live, up to 1,000 records.
- **Segments can't reference other segments**; metrics used in the conditions must be able to be broken down by this type.
- **A metric in the segment was deleted or can't be calculated yet**: automated rules using it pause and state the reason.
- **Stock isn't reconstructed for the past**: for segments that use stock, an automated rule's "trial run over the past 30 days" uses only current stock.
- **Invalid regex**: flagged during preview and not saved.
- **No grouping rules in scenarios**: they only appear under "Manage" in the shared ontology.
- **Members with the same name**: when matching owners by name, duplicate names aren't matched and are listed as values that didn't match.

## If something goes wrong

- Alerts went to the wrong person or weren't received: first check how the owner was determined in the object drawer, then see [Automations didn't run, rules didn't alert, paused](/en/troubleshoot/automations/).
- Numbers calculated by segment are lower than expected: see [Wrong numbers, incomplete data, two people getting different results](/en/troubleshoot/answers/).

## Related articles

- [Relationships and the graph](/en/ontology/relationships/)
- [Create an automated rule with one sentence](/en/today/rules/)
- [Objects: view, export and import from uploaded spreadsheets](/en/ontology/objects-import/)
- [Daily ad watch](/en/scenarios/daily-ad-watch/)
