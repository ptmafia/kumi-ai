---
title: Validation rules and AI instructions
description: Validation rules check whether data complies when it's entered or imported, and can block or just warn. AI instructions are business notes for Kumi and agents, used only when related words come up or related numbers are fetched. Neither one excludes data from the numbers.
type: how-to
audience: both
assets: [ontology]
capabilities: [O09]
philosophy: [shared-understanding, assets-as-context]
roles: [owner, editor]
verified: 2026-10-25@fff2ba85
---

The **Constraints & guidance** tab on the Ontology page holds two things. **Validation rules** check whether data complies when the team enters or imports it, for example "The end date can't be before the start date," "The target value must be greater than 0," or "An initiative can include at most 200 campaigns," and can be set to block or just warn. **AI instructions** are notes for Kumi and the agents that use this ontology, for example "Refunded orders don't count toward sales," "Amounts for the Japan market are in JPY and aren't converted," or "Promotion reviews only look at campaigns linked to a marketing initiative." When Kumi fetches related numbers, or you ask about related words, the note is delivered along with the data.

Why have them? Once numbers are calculated correctly, two kinds of mistakes can still throw answers off. One is **the data itself being entered wrong**: someone puts a marketing initiative's end date before its start date, and every number calculated by the initiative's period is off from then on; validation rules stop it at the source. The other is **misunderstanding**: the numbers are right, but without knowing that "platform-reported conversions add up to more than actual orders," you reach the wrong conclusion; AI instructions write down the team's common knowledge as context Kumi sees every time. Together with metric definitions they make up the team's [shared understanding](/en/philosophy/shared-understanding/), and they're the most direct example of [Assets are context](/en/philosophy/assets-as-context/).

:::note[Before you start]
- **Who can do this**: Editors and above can have Kumi add and change validation rules and AI instructions; everyone can view them.
- **You need**: an ontology. Validation rules only check team-maintained types (marketing initiatives, targets, uploaded spreadsheets); Kumi doesn't check data from platforms.
:::

## The fastest way: just ask Kumi

> A marketing initiative's end date can't be before its start date. Don't let it save if that's wrong.

> A promotion target's target value must be greater than 0.

> Warn me about marketing initiatives with a budget over 500,000, but let them save.

> Note this rule: refunded orders don't count toward sales, and say so in answers.

> Spend during Singles' Day (November 1 to 11) should be looked at separately, not compared with the usual daily average.

Kumi turns it into a validation rule or an AI instruction and shows an ontology change confirmation card. Validation rules are written as a sentence plus the consequence, for example "The end date can't be before the start date · If broken: saving is blocked"; AI instructions say where they apply and when they remind, for example "Applies to Order · Reminds the Agent when someone asks about refunds, net amount."

## What Kumi does, what you do

| Kumi does | You do |
|---|---|
| Writes what you said as a rule that can be checked, or as an AI instruction | Say clearly what the rule is |
| Judges whether it should "check data" or "remind about understanding," and tells you the difference | Decide whether to block or just warn |
| Writes 3–6 trigger words the team commonly uses for AI instructions, with names in other languages added automatically after publishing | — |
| After publishing, checks existing data and lists objects that don't comply | Go and fix that data |
| Rejects rules that are always true or always false (such rules are meaningless) | — |

## Validation rules

### How they look on the tab

One row per validation rule:

- **One sentence**: what people see when it's broken, for example "The end date can't be before the start date."
- **Severity**: **Blocks saving** (red) or **Warns only** (yellow).
- **Consequence**: "If broken: saving is blocked with "…"" or "If broken: you're warned, but can still save."
- **Whether existing data complies**: after publishing, Kumi checks stored objects against the published definition. If everything complies, it says "All current data complies"; if some don't, it says "3 records don't comply," and opening it lists the objects that don't (only part of them, with "Only the first N are listed."). Click an object to jump to its drawer; once fixed, it drops off the list automatically. Before publishing it says "Current data is checked after you publish."; for rules on platform data, "This data lives on the platform, so Kumi doesn't check it."
- **Technical details**: which type it applies to, ID, expression.

<!-- shot: ontology-constraints | The Constraints & guidance tab: validation rules one sentence per row with severity and "All current data complies," and AI instructions below -->

### What kinds you can write

| Kind | Example |
|---|---|
| A single field | Required, length, value range, format (such as email or ID format), must be chosen from the options |
| Between items on the same object | The end date can't be before the start date; the sale price can't be higher than the original price |
| Aggregated along a relationship | An initiative can include at most 200 campaigns |
| How status changes | A marketing initiative that has ended can't go back to in progress |

### What each option means

| Option | What it means | What changes | Can you undo it? |
|---|---|---|---|
| **Blocks saving** | When creating, editing or importing, anything that breaks it isn't saved, with that sentence shown; during import, the row is skipped | When publishing, if existing data breaks it, it goes into the publish check's warnings | Change it to warn only through review |
| **Warns only** | Still saves, but warns how many don't comply ("Saved, with N warnings"); warning rules with trigger words are also passed to Kumi when related words come up | — | Yes |
| **Applies to** | Which type of object it checks | — | Through review |

**Validation rules don't exclude data from the numbers**. They only check during entry and import. If a rule is marked "left out of the stats" but the related metric doesn't filter it, the tab says "This rule is marked "left out of the stats", but validation rules only check data when it's entered or imported: this data is still counted in metrics.," with **Ask Kumi to fix**: to really exclude it, change how the metric is calculated (see [Define a metric](/en/ontology/define-metric/)).

## AI instructions

### How they look on the tab

One row per AI instruction: the instruction's text, with a line below stating its scope and timing:

- "Applies to Order · Reminds the Agent when someone asks about refunds, net amount": attached to a type, with trigger words;
- "For the metric ROAS (platform-reported)": attached to a metric, reminding whenever that metric is calculated;
- "Whole ontology · Reminds the Agent when someone asks about promotions": global, with trigger words;
- "Whole ontology": global, with no trigger words, always present.

### When they're used

- **Attached to a type or metric**: not always present; Kumi delivers them along with the results when fetching data, when this metric is calculated or this type is looked up. Ones with trigger words are only delivered when those words appear in your question, the metric name or a filter value. At most 5 per fetch.
- **With a time period** (such as during Singles' Day): delivered when the period being fetched overlaps it, regardless of trigger words.
- **Global, with no trigger words**: put into Kumi's standing instructions, so keep only ones that truly apply everywhere.
- **In a scenario**: when that scenario's metrics are calculated, the scenario's AI instructions are always delivered, regardless of trigger words.

### Writing a good AI instruction

- **Write it as a business fact or rule**, not a command: "Platform-reported conversions and ROAS are self-reported by each platform under its own attribution rules, and add up to more than the store's actual orders."
- **One thing per instruction**; attach it to a metric or type when possible rather than making everything global.
- **Kumi writes the trigger words**: 3–6 words the team would say, each no more than 20 characters, at most 8; you don't need to fill them in.
- **Don't expect it to change numbers**: written as an AI instruction, "Refunded orders don't count toward sales" makes Kumi explain it in answers, but the net sales number doesn't change; to change it, change the metric definition.

## What you'll see when it's done

- A new row on the Constraints & guidance tab, marked **Added**; once published, existing data starts being checked.
- When creating or importing team-maintained objects, breaking a "Blocks saving" rule shows that sentence and doesn't save; "Warns only" saves and says "Saved, with 1 warnings."
- When Kumi answers related questions, it includes the note, for example "Note: conversions here are platform-reported, and several platforms added together come out higher than store orders."

## Common situations and limits

- **A rule is written incompletely**: it shows "Incomplete" and "This validation rule doesn't check any data right now." People who can edit can click **Ask Kumi to fix**.
- **Old-format rules**: early "exclude" rules are converted into metric filters where possible when read; those that can't be are kept as AI instructions for now, marked "Old format, pending": "it doesn't check data or leave any data out of the numbers." They don't block publishing.
- **Existing data doesn't comply when a rule is added**: publishing isn't blocked, but you're warned; afterwards, fix them one by one under "N records don't comply."
- Changes that **only add trigger words** take effect automatically; **removing or replacing trigger words**, deleting rules and loosening conditions all need review.
- **Object-level rules rerun when links change**: when campaigns are linked to or unlinked from a marketing initiative, rules like "at most 200" are rechecked on both ends.

## If something goes wrong

- Many rows are skipped when importing an upload: look at "Rows with problems" in the import preview; most likely they break a "Blocks saving" rule. See [Objects: view, export and import from uploaded spreadsheets](/en/ontology/objects-import/).
- Kumi didn't explain according to an AI instruction: check that the instruction is published and attached to the related type or metric, and whether a global instruction has trigger words.

## Related articles

- [Object types and properties](/en/ontology/types-properties/)
- [Define a metric](/en/ontology/define-metric/)
- [Background info and external signals](/en/ontology/context-signals/)
- [Changes, reviews, publishing, versions and rollback](/en/ontology/publish-review/)
