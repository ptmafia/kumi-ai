---
title: Shared ontology and scenario ontologies
description: "The shared ontology is the one the whole team uses, holding the objects, metrics and sources that come from platforms; scenario ontologies add one area of the business's own objects, definitions and actions on top of it. This page covers the difference between them, referencing and extending, ontology settings (time zone, currency, week start, source parameters), scoping agents to an ontology, and transferring, deleting and restoring."
type: concept
audience: both
assets: [ontology]
capabilities: [O02, O03, O21, O22]
philosophy: [shared-understanding, everything-is-an-asset]
roles: [owner, editor]
plans: [free, starter, pro, enterprise]
verified: 2026-10-25@fff2ba85
---

Each workspace has one **shared ontology**, used by the whole team: the object types that come from platforms (campaign, daily ad spend, order, product), metrics and data sources all live here. On top of it, each area of the business can have its own **scenario ontology**, such as "Promotion review." It references campaigns and spend from the shared ontology, then adds things that belong only to that area of the business: a "Promotion target" object type, a validation rule "The target value must be greater than 0," and an AI instruction "Promotion reviews only look at campaigns linked to a marketing initiative." The paid media team's ROAS definition is set once in the shared ontology, and scenarios such as the promotion review, creator marketing and offline stores all use it directly.

Why two layers? Definitions need to be consistent across the team, but each area of the business also has its own objects and questions. Put everything into one, and changing something for one scenario means touching the whole team's definitions; let everyone build their own, and the same ROAS ends up with several calculations. The two-layer approach is: **what's shared exists only once, and scenarios only add, never change**. A scenario ontology is an asset you can publish on its own and hand to a particular agent on its own, combined into a specific scenario (for example, the [weekly review](/en/scenarios/weekly-review/) uses the scenario ontology "Ad review"), while the definitions it uses always come from the same shared ontology (see [Ontology: your team's shared understanding of the business](/en/philosophy/shared-understanding/)).

## How they differ

| | Shared ontology | Scenario ontology |
|---|---|---|
| How many | One per workspace | Any number (capped by plan) |
| What goes in it | Object types, metrics and sources shared across scenarios; every type that comes from an integration can only go here | References types from the shared ontology, then adds its own team-maintained types, extension properties, relationships, metrics, validation rules, AI instructions and actions |
| Name | The header shows the shared ontology's name | A name you choose, such as "Promotion review"; plus an **ID** (such as promo), which prefixes the names of the scenario's objects and metrics |
| Who can publish | People with manage permission on the shared ontology: the workspace Owner, or the shared ontology's Owner | People who can edit the scenario (Editor and above) |
| Ontology settings | Yes: time zone, currency, week start, source parameters | No; uses the shared ontology's |
| Which version of the shared ontology it uses | — | Always the shared ontology's latest published version; the header says "Uses shared ontology v7" |
| Deleting | All scenarios must be deleted first | Any time |

## How scenarios reference and extend the shared ontology

Open a scenario ontology's **Object types** tab and you'll see two groups:

- **In this scenario**: the scenario's own object types, such as "Promotion target."
- **Shared types used**: from the shared ontology, marked "Shared," read-only. The description reads "From the shared ontology, read-only. This scenario can add extension properties and relationships to them. To change the shared ontology's definition, edit the shared ontology."

A scenario can do two things to shared types:

1. **Add extension properties**: for example, add a "Promotion group" column to the shared "Campaign." This column exists only in this scenario, is marked "Scenario extension" in the property table, and other scenarios can't see it.
2. **Add relationships**: for example, "Each promotion target maps to a marketing initiative by marketing initiative ID."

Metrics work the same way: a scenario can **reuse** the shared ontology's metrics (the same definition, marked "Reused from shared" and "Same definition as the shared ontology" on the Metrics tab), or declare a **scenario definition**, but it must state why it differs from the shared ontology, for example "During the promotion, count by payment time rather than order time." A scenario definition appears in card sources as "Promotion review definition," clearly distinct from platform-reported and first-party.

A scenario **doesn't** change the shared ontology along the way. If, in a scenario's conversation, you have Kumi change something that already exists in the shared ontology, that part isn't saved with the scenario, and the confirmation card says "N more item(s) would change the shared ontology … and affect all scenarios, so they are not on this card." To really change it, Kumi shows a separate confirmation card for the shared ontology, whose header says how many scenarios it affects, and publishing goes through the shared ontology's publishing process.

## Create a scenario ontology

### The fastest way: just ask Kumi

> Create a new scenario ontology "Promotion review" for reviewing how much each channel spent during Singles' Day, what ROAS was, and how we did against the targets.

> We're starting creator marketing. Build me a scenario ontology; the data is in an Excel file.

> Create a new scenario for offline store sales. I'll upload the store data once a week.

Kumi starts a build (the conversation header says "Building scenario ontology · Step 1 of 5"): it asks a few multiple-choice questions to set the scope, then looks at where the data lives, grows the objects and metrics, and publishes. When building a scenario, Kumi doesn't ask about time zone and currency again; scenarios follow the shared ontology's settings. For the complete process, see [Build an ontology in conversation](/en/ontology/build-in-conversation/).

### Create one on the Ontology page

1. Open **Workspace → Ontology**.
2. If there are scenarios, click **New scenario ontology** in the header; if there are none yet, click **New scenario ontology** in the empty state of the scenarios area. Both open Kumi with "Help me create a new scenario ontology to analyze" prefilled in the input box, and you go on to say what you want to analyze.
3. To fill in the name yourself first, click **Create manually** next to the scenarios area heading, and fill in the dialog:
   - **Name**: for example "Promotion review," up to 80 characters.
   - **ID**: the prefix for the names of the scenario's objects and metrics, such as promo. English names get a suggestion automatically; for names in other scripts you fill it in yourself. **It can't be changed once created.**
   - **Description (optional)**: what questions the scenario answers and who it's for.
4. Click **New** to go into an empty scenario. The empty state has three ways in: **Ask Kumi to refine** (opens a build conversation), **Start from a template** and **Import definition**. **Let Kumi build it** at the bottom left of the dialog also takes the name straight into a conversation.

A new scenario is a draft, and Kumi won't use it to answer until it's published.

## Ontology settings: time zone, currency, week start, source parameters

Ontology settings live on the shared ontology and are shared by all scenarios. To open them: on the shared ontology's **Overview** tab, "Manage → Settings," click **Edit settings** (when source parameters are missing, the button is **Fill in**). In a scenario, this row says "Scenarios use the shared ontology's time zone, currency, and source parameters.," with the button **Open shared ontology settings**. **Fill in** next to any data status that says "Settings missing" also opens them, jumping straight to the missing item.

<!-- shot: ontology-settings | The ontology settings drawer: source parameters, and general (time zone, currency, week starts on) -->

| Setting | What it means | Default | What changes |
|---|---|---|---|
| **Source parameters** | Values filled in when sources call integrations, such as the Meta ad account or the Ptengine site. Each is shown by the setting's ID (the Meta ad account appears as meta_account_id), with a line underneath saying which integration parameter it's used for and which object types need it. Ones that can be picked from the connected account (Meta ad account, Meta ad account currency, Google Ads customer account, Ptengine site, lead / conversion goal) can just be clicked | None; required when a source uses it, and marked "Not filled in" if empty | Switch to a different ad account, and every live query from then on fetches the new account's data |
| **Time zone** | Live queries and metrics split days by this time zone; metrics that specify their own time zone use theirs | Prefilled from your browser's time zone the first time you start | The boundaries of "yesterday" and "last week" shift, so the same day's numbers may change |
| **Currency** | When a metric doesn't specify a currency, Kumi interprets amounts in this currency | Guessed from the interface language when starting (Chinese CNY, Japanese JPY, others USD) | Only affects how amounts without a currency are interpreted; no exchange-rate conversion |
| **Week starts on** | When you ask about "last week" or "this week," calendar weeks are split from this day | Monday | The range of "last week" changes; "Last 7 days" isn't affected |

A few things about settings:

- **They take effect as soon as they're saved**, with no republishing, and they don't go into version history (the success notice says "Ontology settings saved and in effect").
- **No secrets here**. Credentials are in integrations, and each person connects their own account; only parameters such as account IDs go here.
- Only Editors and above can change them; Members see them read-only, with "You can view settings. To change them you need edit access; contact an editor of the shared ontology."
- Some source parameters change definitions, for example "Meta purchase conversion type" (all-channel purchases, website purchases or Pixel purchases; all-channel by default). You can change it right in the drawer; when you have Kumi change it in a conversation, the confirmation card spells out the effect: "Meta conversions, conversion value and ROAS (platform-reported) are all counted the new way, including past numbers."

## Scope agents to it

Kumi needs no setup: it uses all published ontologies with the permissions of the person who started it. Dedicated agents are different; they only use the ontologies you choose for them:

- On the agent's edit page, choose **Ontology** on the **Capabilities** tab, up to 5, along with the actions it's allowed to perform.
- "Manage → Agents scoped to it" on the ontology overview lists, read-only, the agents that use this ontology: "N agents answer only with this ontology: …. Kumi isn't limited and can use every published ontology." Click a name to go to that agent's settings; to change it, the right side says "Change in the agent's settings."

When an agent is bound to a scenario ontology, it can also see the shared types and shared metrics that scenario references, but not types in the shared ontology unrelated to the scenario. For more, see [Dedicated agents](/en/agents/what-are-agents/).

## Transfer, delete and restore

These are all in the **⋯** menu at the top right of the Ontology page and need manage permission:

- **Transfer ownership…** (scenario ontologies only): hand the scenario to another member; see [Transfer ownership and hand over when a member leaves](/en/assets/transfer/).
- **Delete scenario…**: ""Promotion review" moves to the trash together with its objects and links, and neither Kumi nor the agents scoped to it can use it anymore. You can restore it from the trash within 30 days." When restoring, if the original ID has been taken by a new scenario, it isn't restored, and you're told why.
- **Delete shared ontology…**: all scenarios must be deleted first. After deletion, scenarios and Kumi can't use it for the time being.

While the shared ontology is in Trash, the top of the ontology overview says "The shared ontology is in Trash": ""…" was moved to Trash, so scenarios and Kumi can't use it for now. Restore it and everything works as before; after 30 days it's permanently deleted." The workspace Owner just clicks **Restore shared ontology**; everyone else sees "Ask the workspace owner to restore it from Trash in the Library."

## How it helps Kumi understand you better next time

- **Definitions set once**: ROAS and net sales defined in the shared ontology are used directly by every scenario and every conversation; when creating a new scenario, Kumi first looks at what the shared ontology already has and doesn't ask you about anything it can reuse.
- **Scenarios bring their own background**: a scenario's AI instructions (for example "Promotion reviews only look at campaigns linked to a marketing initiative") are always included when calculating that scenario's metrics, without relying on trigger words, so questions asked in the scenario fit that area of the business more closely.
- **Dedicated agents stay focused**: an agent bound only to a scenario ontology sees just that scenario and the shared types it references, so unrelated types don't get in the way of its answers.
- **Synonyms and suggestions are recorded on the ontology**: new names people come up with in each scenario are added to the matching shared types or metrics, so the next scenario benefits too.

## Easy to mix up

- **A scenario ontology isn't a copy**. It doesn't copy the shared ontology; it only references it. When the shared ontology publishes a new version, scenarios use it automatically.
- **A scenario definition isn't "my own calculation"**. A scenario definition must state its reason and only applies in that scenario; to change the whole team's calculation, change the shared ontology.
- **Ontology settings aren't in scenarios**. Time zone, currency and source parameters are set once, on the shared ontology.
- **Counterexample**: to use a "net sales minus refunds" for the promotion, changing net sales directly in the shared ontology. That switches the weekly report, dashboards and automated rules all to the new definition. The right way is to declare a scenario definition in the scenario ontology "Promotion review," stating "returns are high during the promotion."

## Common situations and limits

- **New types from the shared ontology don't appear in the scenario**: scenarios always use the shared ontology's latest **published** version. Changes to the shared ontology that haven't been published don't appear in scenarios; if the shared ontology has never been published, the scenario's "Manage" says "The shared ontology isn't published yet. Publish the shared ontology first so scenarios can use its types."
- **You can't create a type in a scenario with the same name as one in the shared ontology**: when the shared ontology already has the same type, Kumi uses the shared type instead of creating another copy in the scenario.
- **Scenarios can't have types from platforms**: types from integrations can only be in the shared ontology. To use platform data in a scenario, reference the shared type.
- **Publishing the shared ontology checks scenarios**: if the new version of the shared ontology would break something a scenario uses, the publish check says ""…" used by scenario "Promotion review" would break. Update the scenario first, or change both together."
- **The number of scenario ontologies has reached the plan limit**: 1 on Free, 3 on Starter, unlimited on Pro and Enterprise. At the limit, creating a new one is blocked with "The … plan allows up to N scenario ontologies. Existing ones keep working; upgrade to create more"; see [Out of credits, at the plan limit, not enough seats](/en/troubleshoot/plans-limits/).

## Next steps

- [Build an ontology in conversation](/en/ontology/build-in-conversation/)
- [Platform packages and default definitions](/en/ontology/data-packs/)
- [Changes, reviews, publishing, versions and rollback](/en/ontology/publish-review/)
- [Define a metric](/en/ontology/define-metric/)
