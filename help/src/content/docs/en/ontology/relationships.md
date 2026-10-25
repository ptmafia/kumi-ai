---
title: "Relationships and the graph: how objects connect"
description: Relationships describe how two types of object connect, for example "one marketing initiative contains several campaigns." This page covers the three ways relationships come about, how to read them in the graph, the data view and the table (including large ontologies with 40 or more types), and how to have Kumi add relationships and link objects by hand.
type: how-to
audience: both
assets: [ontology]
capabilities: [O07]
philosophy: [shared-understanding, traceable-numbers]
roles: [owner, editor, member]
verified: 2026-10-25@fff2ba85
---

Relationships describe how two types of object connect. For example: "Each daily ad spend belongs to one campaign," "One marketing initiative contains several campaigns," "Each promotion target belongs to one marketing initiative." With these relationships, when you ask "How much did we spend on Singles' Day?", Kumi knows to start from the marketing initiative "Singles' Day," find the 12 campaigns it contains, and add up those campaigns' daily spend; when you ask "Is the product this campaign promotes still in stock?", Kumi can go from the campaign to its landing page product, then to the variants' stock.

Why relationships matter so much: business questions almost always span objects. Spend is in the ad platform, orders are in the store, marketing initiatives are in the team's spreadsheet. Without relationships, every number is an island you can only look at separately; with them, Kumi can join data from different sources along them and say how it joined them ("matched automatically by the campaign's platform and campaign ID"). This is a prerequisite for [Get it right, and be able to say how it was calculated](/en/philosophy/traceable-numbers/), and part of the team's shared understanding of how the business is structured ([Ontology: your team's shared understanding of the business](/en/philosophy/shared-understanding/)). Once you've done what's on this page, you'll be able to read every relationship in the ontology, find types that aren't connected yet, and have Kumi fill them in.

:::note[Before you start]
- **Who can do this**: everyone can view relationships and the graph; Editors and above can have Kumi add relationships; Members can link team-maintained objects they have permission to edit in the object drawer.
- **You need**: at least two object types.
:::

## The fastest way: just ask Kumi

> Add a relationship between marketing initiatives and campaigns: one marketing initiative contains several campaigns.

> Put all campaigns whose names start with 2611_ under the marketing initiative "Singles' Day."

> Which campaign did each order come from? Match the campaign parameter on the order to the campaign name.

> "Creator partnership" and "Product" aren't connected yet. Help me work out how they relate.

Kumi first calculates how much matches on both sides (for example "82% of orders carry a campaign parameter, and 95% of those match a campaign name"). When it's below half, Kumi warns you and gives UTM formats you can paste straight into Meta and Google Ads. It only suggests; it doesn't change your ads for you. Once decided, it shows an ontology change confirmation card with the relationship's full-sentence description and how it's connected. Relationships where both ends are published and objects are matched automatically by ID are purely additive and take effect on confirmation; everything else goes into a draft and takes effect once published.

## What Kumi does, what you do

| Kumi does | You do |
|---|---|
| Finds fields that can connect two types of object, and calculates how much matches | Say what the business relationship between the two is |
| Writes it as a sentence: "Each daily ad spend belongs to one campaign" | Confirm the wording and direction are right |
| For relationships matched automatically by ID, connects new data automatically from then on | For mappings the platforms don't have (such as which marketing initiative a campaign belongs to), use grouping rules or link by hand |
| Puts types with no relationships in a "No relationships yet" group in the graph, with "+ Ask the assistant to add relationships" | Decide whether to fill them in |

## Three ways relationships come about

Open a relationship's drawer, and the **How it's connected** line says which kind it is:

| How it's connected | What it means | Example | Needs maintaining by people? |
|---|---|---|---|
| "Matched automatically by the campaign's platform, campaign ID; nothing to maintain by hand" | Both sides have the same ID, and Kumi matches them by it automatically | Daily ad spend → Campaign | No |
| "Linked by hand in Kumi: open an object and use Add link" | The platforms don't have this mapping, so people make it | Marketing initiative "Singles' Day" → 12 campaigns | Yes; grouping rules can sort them automatically |
| "Matched by an ID rule (saved, not active yet)" | Matched by an ID rule that's currently saved but not active yet | — | — |

The drawer also has:

- **The other way**: the same relationship read from the other end, for example "Each campaign belongs to one marketing initiative."
- **Required**: "Must be linked when created; can't be left empty." The last link of such a relationship can't be removed.
- **Technical details**: ID, cardinality (one-to-one / one-to-many / many-to-one / many-to-many), basis, foreign key.

## Read them on the Relationships tab: graph, data view, table

Open the **Relationships** tab, with three views at the top. In a narrow window the table is the default; on a wide screen, the graph.

<!-- shot: ontology-links-graph | The graph on the Relationships tab: type cards arranged with "one" above and "many" below, a colored bar on top showing the data source, and the right panel showing the selected type's metrics and formulas -->

**Graph**: draws what things exist in the business, where their data comes from, how they connect, and which metrics can be calculated.

- Each card is an object type: name, data status, source platform, and "Metrics N · the first two names." The colored bar on top of a card shows the data source: ad platform, store, analytics tool, other system, or maintained in Kumi, as explained in the legend.
- Lines **point from "one" to "many"**: marketing initiatives above, campaigns below, daily spend further down. The short phrase on a line reads in the direction of the arrow, for example "has many"; the full sentence is in the tooltip and the drawer.
- Metrics that use only one type are tucked into its card; ones that use two or more types (for example a ratio whose numerator is on the marketing initiative and denominator on the campaigns it contains) are drawn as separate capsules, connected by thin dashed lines to the types they use. More than 6 capsules collapse into one "Cross-type metrics N."
- In a scenario ontology, shared types it references are drawn as dashed boxes ("Dashed box: shared type used here").
- Click a type, and the right panel (a drawer on narrow screens) shows its relationships, metrics and formulas; click "View details" to open the type drawer. Click a line to open the relationship drawer, or a metric to open the metric drawer.
- Toolbar: search types or metrics, zoom in / out / fit, legend. Drag the canvas to pan; pinch or hold ⌘ / Ctrl and scroll to zoom; when it still doesn't fit at minimum zoom, a minimap appears.
- Types with no relationships at all are combined into a final group, "No relationships yet," and **+ Ask the assistant to add relationships** at the end opens Kumi to help you work out what they relate to.

**Data view**: starts from one specific object to show which objects it's connected to and what the key numbers are. For example, choose the marketing initiative "Singles' Day," and the 12 campaigns linked to it are listed below, with spend and ROAS (platform-reported) calculated from those campaigns over the period from the object's start to end date (or the last 30 days if no dates are set). The data view starts from team-maintained objects and reads data by the published definitions; when an object isn't linked to anything yet, the numbers are 0, with a prompt to link it first. Clicking **View in graph** in the object drawer also brings you here.

**Table**: one sentence per relationship, plus how it's connected; ones marked "Shared" come from the shared ontology. Good for screen readers and narrow screens.

## Reading a large ontology

Teams' ontologies often have 40 or more object types. At 40, the graph opens differently:

1. It first shows a **group overview**: "N groups, M types. Open a group to see all of its relationships." Each group is a set of types connected to each other, sorted from most types to fewest.
2. Click a group to see its full relationships.
3. When you select a type, only the types connected to it **within two steps** are drawn, and the toolbar says "Showing types within two steps"; click **Show all** to see the whole graph, with the rest faded.
4. Use the search box to find a type or metric directly; when searching metrics, results say which types they use.

With more than 16 relationships, the short phrases on lines only show on hover or selection, so the graph doesn't get crowded with text.

## Link an object by hand

Team-maintained objects such as marketing initiatives and creators need people to connect them to campaigns and products:

1. Open the **Objects** tab and click an object to open its drawer.
2. Under "Relationships," click **Add links**.
3. Search for objects on the other end by name. When the other end is a platform type, it's queried live by name, using your own integration credentials.
4. Tick the objects to link (you can **Select all results**), then click **Link N**.
5. To remove one, click **Unlink** next to it: "Only this link is removed; both objects stay."

For links in bulk that follow a naming pattern, grouping rules save effort: "Campaigns whose names start with "2611_" → assigned to the marketing initiative "Singles' Day"." Once the rule is published, new campaigns that appear are assigned automatically too. See [Segments, grouping rules and owners](/en/ontology/segments-owners/).

## What you'll see when it's done

- A new line between two cards in the graph, listed under "Unpublished changes" on the overview.
- The linked objects appear under "Relationships" in the object drawer, for example "contains 12 campaigns."
- When you ask "How much did we spend on Singles' Day?" in a conversation, Kumi's work card says "Looked for "Singles' Day" · 1 × marketing initiative," then calculates spend along the relationship.

## Common situations and limits

- **A one-to-one / many-to-one relationship already has one**: linking another says "One is already linked. To change it, unlink the current one in the panel first."
- **Required relationships**: the last link can't be removed, and new objects must be linked when created.
- **Validation rules are rechecked after creating or removing links**: rules that use the relationship (for example "An initiative can include at most 200 campaigns") are rechecked on both ends.
- **Low match rate**: below 50%, Kumi warns you and suggests UTM formats; it never changes settings in your ad platform for you.
- **The other end is live data and its name couldn't be fetched this time**: the object drawer shows IDs first, with "Some linked objects are live data and their names couldn't be fetched this time, so IDs are shown."
- **Deleting a relationship, changing its ends, changing its cardinality**: these count as narrowing and need review before publishing.

## If something goes wrong

- The data view shows 0: most likely the object isn't linked to anything yet. Link it first, or create a grouping rule.
- Numbers calculated by marketing initiative are smaller than expected: see [Wrong numbers, incomplete data, two people getting different results](/en/troubleshoot/answers/).

## Related articles

- [Object types and properties](/en/ontology/types-properties/)
- [Segments, grouping rules and owners](/en/ontology/segments-owners/)
- [Objects: view, export and import from uploaded spreadsheets](/en/ontology/objects-import/)
- [Define a metric](/en/ontology/define-metric/)
