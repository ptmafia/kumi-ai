---
title: Export, edit and import ontology definitions
description: Export an ontology's definition as JSON in the kumi.ontology/1 format, edit it in bulk with scripts or an editor, import it back as a draft, and publish after checking. Works both in the interface and with an API key.
type: how-to
audience: both
assets: [ontology]
capabilities: [O15, X14]
philosophy: [shared-understanding, one-gate]
roles: [owner, editor]
verified: 2026-10-25@fff2ba85
---

An ontology definition is a JSON document: which object types your team's business has, how they relate, how metrics are calculated, which actions can be taken, and which validation rules and AI instructions there are. Exporting, editing and importing again suits cases where you need bulk changes or version control. For example, a data engineer wants to add a "Cost per thousand impressions (CPM)" metric to "Kumi Demo"'s shared ontology, and add English synonyms to 12 metrics at once: changing them one by one in the interface takes over ten minutes, while exporting the JSON, editing it with a script and importing it takes one go. After importing it's a draft, and you publish after looking at the before/after differences.

Why importing only goes into the draft instead of taking effect directly: the ontology is the team's shared understanding of the business ("[The ontology: your team's shared understanding of the business](/en/philosophy/shared-understanding/)"), and changing one definition affects everyone's answers. So importing only changes the draft; before publishing, it goes through the pre-publish check and the before/after comparison, and the shared ontology must be published by someone with manage access. Changing definitions, like changing ads, goes through the same gate ("[Everything with consequences goes through the same gate](/en/philosophy/one-gate/)"). For changing one or two things day to day, telling Kumi in a conversation is faster; this article covers bulk changes and automation.

:::note[Before you start]
- **Who can export**: anyone with view access to the ontology.
- **Who can import**: anyone with edit access to the ontology (Editors and above; Members and Viewers get 403).
- **Who can publish**: scenario ontologies need edit access; the shared ontology needs manage access and can only be published by the owner, signed in, in the interface.
- **With an API key**: export and import both accept API keys (keys with "Can edit" permission, not limited to specific agents); **publishing the shared ontology with a key is rejected** (403 "Only managers of the shared ontology can publish shared ontology changes"), because a key's highest permission is edit. Scenario ontologies can be published with a key.
- **Size**: files imported in the interface are at most 4 MB; the definition itself at most 2 MB.
:::

## The fastest way: tell Kumi in one sentence

> Add a "Cost per thousand impressions" metric to the shared ontology: spend ÷ impressions × 1000, viewable by platform, campaign and date.

> Add English and Japanese synonyms to every metric in the shared ontology. Don't publish yet; let me see the differences first.

> Export the definition of the scenario ontology "Singles' Day review" for me. I want to put it in version control.

For the first two, Kumi changes the draft and shows an "ontology change" confirmation card listing what's added and changed (metrics written in business language like "Cost per thousand impressions = spend ÷ impressions × 1000"); once you confirm, it's saved to the draft. When it's time to publish, it reminds you to click **Publish** in the page header. For the third, it saves the exported JSON as a file for you.

## What Kumi does and what you do

| Step | Kumi does | You do |
|---|---|---|
| Export | Gives the definition of the current draft or a particular published version, with build-process metadata removed | Choose the version, save the file |
| Import | Validates the shape, compares with the current draft to find differences, uses optimistic locking to prevent overwrites, writes the audit log | Edit the JSON; look at the differences, then click **Import as draft** |
| Before publishing | Runs the pre-publish check (missing items, warnings) and the before/after comparison, and lists definition changes and the affected scenarios and agents | Resolve issues, then click **Publish** |

## In the interface

1. Open "Workspace" in the sidebar → **Ontology**, and go into the one you want to change (the shared ontology or a scenario ontology).
2. Click **⋯** (ontology actions) in the top-right → **Export definition**. What downloads is the current draft's definition. For a particular published version's definition, look under **⋯ → Version history**.
3. Edit the `definition` part with an editor or script (see the format and example below).
4. Back on the same page, click **⋯ → Import definition…**. The dialog says "Imports into the draft of "<ontology name>". Only the draft changes; Kumi's answers aren't affected until you publish."
5. Click **Choose JSON file**, or paste the definition into **Definition (JSON)**. Either the whole exported file or just the `definition` part works.
6. Look at the differences under "Compared with the current draft"; if they're identical, it says "Identical to the current draft. Nothing to import".
7. Click **Import as draft**; you'll see "Imported as draft".
8. Click **Publish** in the page header, deal with the check results in the publish dialog, then confirm publishing.

## With the API (export → edit → import → publish)

```bash
# 1. Export the current draft (add ?v=3 to export published v3)
curl -s "https://kumi.example.com/api/ontology/core/export" -H "Authorization: Bearer $KUMI_API_KEY" > core.json

# 2. Get the current draft's hash (for optimistic locking)
curl -s "https://kumi.example.com/api/ontology/core" -H "Authorization: Bearer $KUMI_API_KEY" | jq -r .data.draftHash

# 3. Import: send only the definition part
jq '{definition: .definition, expectedDraftHash: "<value from the previous step>"}' core-edited.json | \
  curl -s -X POST "https://kumi.example.com/api/ontology/core/import" \
    -H "Authorization: Bearer $KUMI_API_KEY" -H "Content-Type: application/json" -d @-
```

Export returns:

```json
{
  "format": "kumi.ontology/1",
  "name": "Shared ontology",
  "layer": "core",
  "slug": "core",
  "v": null,
  "definitionHash": "e3b35c41d0559b84",
  "definition": { "types": [ … ], "links": [ … ], "measures": [ … ], "metrics": [ … ], "actions": [ … ], "constraints": [ … ], "guidance": [ … ] }
}
```

`v` being `null` means a draft was exported. Import returns the ontology's details and `changes` (the list of differences from the original draft). When importing, **send only the content of `definition`**; don't pass the whole export wrapper as `definition`. To publish, check first with `GET /api/ontology/:ref/publish-check`, then `POST /api/ontology/:ref/publish { "expectedDraftHash": "…" }` (the shared ontology can only be published by the owner in the interface).

## What's in a definition

| Key | Content | Example |
|---|---|---|
| `types` | Object types: properties, primary key, title property, data source (live / team-maintained), owner rules, context information types | Campaign, product variant, marketing initiative, competitor activity |
| `links` | Relationships: which two types, matched on what | One marketing initiative contains several campaigns |
| `measures` | Measures: on which type, aggregating which property and how | Spend = sum of "spend" in daily ad spend |
| `metrics` | Metrics: kind (`simple` / `ratio` / `derived`), measures used, dimensions it can be broken down by, time grain, time zone, definition perspective (`platform` / `ours`), format, synonyms | ROAS (platform-reported) = conversion value ÷ spend |
| `actions` | Actions: the type acted on, parameters, which properties change, the bound standard write action, review rules | Pause campaign, adjust daily budget |
| `constraints` | Validation rules: condition, block / warn only, message text | The end date can't be earlier than the start date |
| `guidance` | AI instructions: reminders for Kumi and agents using this ontology | "Compare Singles' Day ROAS with the same period last year" |
| `segments`, `groupingRules` | Segments, grouping rules | High-potential campaigns; names starting with "JP_" go into the Japanese market |

For each field's type, whether it's required and its allowed values, see the [ontology definition format reference](/en/dev/ref/ontology-schema/).

## Example: add a "Cost per thousand impressions (CPM)" metric

Add an item to `definition.metrics` (the measures `spend` and `impressions` are provided by the ad platform data pack and are already in the definition):

```json
{
  "name": "cpm",
  "title": "Cost per thousand impressions",
  "synonyms": ["CPM"],
  "description": "Average cost per 1,000 impressions: spend ÷ impressions × 1000.",
  "type": "ratio",
  "numerator": "spend",
  "denominator": "impressions",
  "multiplier": 1000,
  "dimensions": ["platform", "campaign", "date"],
  "grains": ["day", "week", "month"],
  "timezone": "Asia/Shanghai",
  "perspective": "platform",
  "format": "currency"
}
```

Both measures are self-reported by the ad platforms, so `perspective` is `platform` (platform-reported); only metrics calculated from your own data, such as store orders, use `ours` (first-party). `multiplier` multiplies the ratio by 1000. After publishing, ask "What was Meta's CPM last week?", and Kumi calculates it on the server with this definition, with the definition and source on both the answer and the card.

## What each option means

| Option | Meaning | Default | What changes if you change it | Can it be undone |
|---|---|---|---|---|
| Exported version (`?v=`) | Without it, the current draft; with a number, that published version | Draft | — | — |
| `expectedDraftHash` | The draft's hash when you exported, to avoid overwriting someone else's changes | Included automatically in the interface; not checked when the API doesn't send it | Returns 409 when the draft has been changed after you | — |
| Import | Replaces the draft with the whole definition (build-process metadata carries over from the original draft) | — | Only changes the draft, doesn't affect answers | Yes: import a previously exported file again, or go back to a version in version history |
| Publish | The draft becomes a new version, and Kumi and agents answer with the new definition immediately | — | Definition changes are listed in the publish dialog | Yes: go back to an old version (copied to the draft and published as a new version) |

## Common situations and limits

- **409 "Someone else changed the draft. Refresh and try again"** (`code: "conflict"`): someone changed the draft after you exported. Export again, merge your changes and import; the interface says "Someone just changed the draft, so it has been refreshed. Check the differences, then import again."
- **400 "The definition isn't in the right format"** (`code: "invalid_definition"`): `details.issues` lists what's wrong. Import only checks the shape, so a definition that isn't sensible yet can still be saved to the draft, with problems left to the pre-publish check.
- **400 "The definition is too large: up to 2 MB"**: split it into scenario ontologies, or remove unused types.
- **Members or Viewers importing**: 403 "You only have view access to this asset".
- **Changing the time zone or currency**: scenario ontologies use the shared ontology's time zone and currency; to change them, change the shared ontology's settings. Who can view personal information can only be changed by the owner, not with a key.
- **You only want to change one or two things**: say it in a conversation, or change it directly on the ontology page; there's no need to go through import.

## If something goes wrong

- Can't publish, or the definition changed but answers didn't: see "[Problems with answers and numbers](/en/troubleshoot/answers/)".
- 403, can't see the ontology: see "[Permissions and access](/en/troubleshoot/access/)".

## Related articles

- [What an ontology is](/en/ontology/what-is-ontology/)
- [Define metrics and definitions](/en/ontology/define-metric/)
- [Publishing and review](/en/ontology/publish-review/)
- [Recipes: REST API and extending Kumi](/en/dev/recipes/build/)

Related ideas: [The ontology: your team's shared understanding of the business](/en/philosophy/shared-understanding/) · [Everything with consequences goes through the same gate](/en/philosophy/one-gate/)
