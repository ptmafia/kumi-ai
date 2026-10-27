---
title: Changes, reviews, publishing, versions and rollback
description: "Ontology changes go into a draft first: definition and action changes Kumi proposes must pass review; checks and a before/after comparison run before publishing, using real questions with verified answers first; publishing certifies definitions, and cards show “Certified”; each publish creates a version you can view, compare, export and roll back to; and review history is always available. Also covers importing / exporting definitions, transferring and deleting."
type: how-to
audience: human
assets: [ontology]
capabilities: [O14, O15, O21]
philosophy: [you-decide, one-gate, traceable-numbers]
roles: [owner, editor]
verified: 2026-10-25@t-trust
---

Every change to an ontology goes into a **draft** first and only takes effect once published; each publish creates a **version**. For example, the running-shoe team's paid media lead asks Kumi in a conversation to change "Net sales" to subtract refunds. Kumi shows a confirmation card, and after **Allow** is clicked, the change goes into the shared ontology draft, marked "Pending." Manager Wang, the workspace Owner, sees "Pending · 1" on the Ontology page and looks at before and after and the line "Before / after: 2 better · 0 worse · no regressions." One of the compared questions is marked "Answer verified": "What were net sales last week?", which the paid media lead confirmed as correct in "How it's calculated" the week before and saved. Manager Wang clicks **Approve**, then **Publish**. The version goes from v6 to v7, and from then on the whole team's net sales are calculated with the new definition. New cards show "Certified" in the source line, the hover reads "Certified as the team definition by Manager Wang on 10/25," and opening it shows the card used net sales definition v2. Once you've done what's on this page, you'll know which checkpoints a change goes through from being proposed to taking effect, where to handle it, and how to get back to an old version if something goes wrong.

Why isn't it "changed and immediately live"? The ontology holds the definitions shared by the whole team and by every automated rule and app; changing one metric can change weekly reports, alerts and dashboards all at once. So Kumi runs every check it can automatically (is the structure right, are there business descriptions, can the benchmark questions still be answered, how far off is reconciliation with the platforms, do answers get worse after the change) and leaves only "do we accept this definition" for someone with permission to decide (see [People only handle the checkpoints and confirmations](/en/philosophy/you-decide/)). That decision is the certification: whoever publishes a version of a definition is shown on cards as who certified it and when, so everyone can tell at a glance whether a number uses the definition the team agreed on. The test questions keep getting closer to real work too: questions whose answers team members verified in "How it's calculated" become the benchmark questions compared first when a definition changes. Versions let every number be traced to the definition version used at the time (see [Get it right, and be able to say how it was calculated](/en/philosophy/traceable-numbers/)). The ontology is an asset, so like other assets it has versions, reviews, Trash and transfer.

:::note[Before you start]
- **Who can do this**: Editors and above can change drafts, request reviews and withdraw changes. **Publishing, and approving or rejecting directly**: for the shared ontology, someone with manage permission (the workspace Owner, or the shared ontology's Owner); for scenario ontologies, an Editor is enough.
- **You need**: an ontology with unpublished changes.
:::

## The fastest way: just ask Kumi

> Can the shared ontology be published now? Check it for me.

> Request a review of the changes in Pending, and ask Yuki to look.

> Publish Promotion review.

> The net sales definition in the last version was wrong. Roll back to v6.

> Save the correction I just made as the team definition: "Meta purchases" — only count website purchases.

> Export the shared ontology's definition for me.

Kumi shows a checklist card, a review, or a publish confirmation; for operations such as rollback that replace the draft, Kumi tells you the impact first and waits for your confirmation. You don't have to type the second-to-last one yourself: after you correct a definition in a conversation, click **Save as team definition** on the line under the answer (or **Have Kumi add it** when it's a new definition), and Kumi says it for you, then takes the path below.

## The path a change takes

| Stage | What happens | Who does it |
|---|---|---|
| **Proposing** | You say a sentence in a conversation (or click **Save as team definition** / **Have Kumi add it** after correcting a definition), and Kumi shows an ontology change confirmation card listing what will change by group (object types, relationships, metric definitions, validation rules, actions…), each with the business wording and before and after | You say it; Kumi writes it |
| **Confirming** | Click **Allow** and the change is written into the draft. Purely additive changes that don't change definitions (adding synonyms, adding segments, setting up owners for the first time, adding optional properties) are published directly as "Auto-apply," with the button **Save and apply** | You |
| **Review** | Changes Kumi proposes to definitions, segments or actions, and any deletion or narrowing, must pass review before publishing; anything with personal information needs the workspace Owner's consent to store | Someone who can publish approves directly, or requests a review |
| **Checks and comparison** | Before publishing, checks structure, descriptions, benchmark questions, reconciliation and pending reviews; when definitions, segments or actions changed, compares the draft's and the published version's answers to the benchmark questions in the background, questions with verified answers first | Kumi |
| **Publishing** | Creates a new version, and Kumi, automated rules, apps and agents use the new definitions immediately; metrics whose definition is new or changed record the publisher and time, and cards show "Certified" | Someone who can publish |

When someone who can publish clicks **Allow** on a confirmation card in a build conversation, that counts as review; those changes are marked as approved and can be published directly afterwards.

## Handle changes in "Pending"

Open the ontology's **Overview**; below the main action area is **Pending**: "Ontology changes that need a person: metric definitions, how objects are identified, grouping and actions proposed by the assistant are published only after review; anything with personal information needs the workspace owner's consent to store it."

Each item is written in business language with its basis, for example "Asked about "repeat purchase" 4 times in the last 30 days with no match · 3 people." You can:

- **Approve** / **Approve all (N)**: for people who can publish. "You can publish this ontology, so approving counts as the review: these changes are marked as approved and you can publish right after. To have teammates look first, use Request review."
- **Request review (N)**: reuses reviews to have colleagues look together; one ontology can have only one at a time. While under review it shows "In review · 1/2 responded · due …," and you can **Open review**.
- **Withdraw**: for Editors. ""…" goes back to its published version in the draft (if it was never published, it's removed from the draft)."
- **Consent to store** (Owner) / **Ask owner to consent** (everyone else): for changes containing personal information.
- **Have the assistant revise it**: rejected changes carry the review comments; click this to have Kumi revise according to them.
- **Ask the assistant**: hand a few pending items to Kumi to organize into a change list in a conversation.

When there's nothing to handle, this section doesn't disappear; it shows a one-line explanation, with **View review history** when there are review records.

<!-- shot: ontology-publish-diff | "Pending" on the overview and the publish dialog: change summary, definition change v1 → v2, and the before/after line -->

## Publish

1. When there are unpublished changes, **Publish** appears in the header, and the overview's main button is **Check and publish**. While changes are still waiting for review, the main button is first **Handle pending items first (N)**, and **Publish** is grayed out, with "N changes from the builder need approval first" on hover.
2. Click **Publish**, and Kumi checks first ("Checking…").
3. **If there are problems**: the title is "Can't publish yet," with "N issues to fix first. Update the draft, then publish.," listing each one with a next-step button (**Add descriptions**, **Connect data**, **Go to Integrations**, **Ask Kumi to fix these**).
4. **If there are none**: the title is "Publish v7?", showing:
   - a summary of the changes;
   - **Definition changes**: "Net sales: v1 → v2";
   - **Metrics that can't be calculated yet**, and why;
   - **Agents that will use the new version** and **Scenarios that use the shared ontology**;
   - the before/after line, "Before / after: 3 better · 0 worse · no regressions"; when the compared questions include real questions with verified answers, it adds "(incl. 2 real questions with verified answers)"; while still comparing, "Comparing before / after (about N min)";
   - "Once published, Kumi and the agents scoped to the shared ontology or to scenarios that reference it answer with the new definitions right away."
5. Click **Publish**, and you'll see "Published v7." When the draft is the same as what's published, it says "The draft is the same as published v6, so there's nothing to publish. Benchmark questions and imported data take effect as soon as they're saved."

### What's checked before publishing

| Check | When it fails |
|---|---|
| Structure: names, references, primary keys, source mappings, expressions | Blocked, listing each problem |
| Every item has a business description | Blocked, with **Add descriptions** |
| The integrations sources use exist, are published and have the needed action | Blocked, with **Go to Integrations** / **Connect data** |
| Changes Kumi proposed that must be reviewed have been approved | Blocked: "These items were proposed by the assistant, must be reviewed, and haven't been approved yet: …" |
| Share of benchmark questions that can be answered | Shared ontology blocked below 80%; scenarios only warned |
| Reconciliation with platforms (spend ±1%, orders ±2%) | Shared ontology blocked outside tolerance; scenarios only warned; if the definition changed after reconciling, you're reminded to reconcile again |
| Before/after comparison | Shared ontology: blocked when there are regressions, when no more questions got better than got worse, or while still comparing; scenarios only warned |
| Whether existing data meets new required, unique and type constraints | Blocked if not |
| A metric's calculation changed: a trial run of the new definition over the last 30 days | Blocked when the old definition could produce a number but the new one can't (numerator and denominator are both 0, or one part gets no numbers at all), or when the denominator is always 0. The reason states the value before the change and how to fix it, for example “A trial run of “ROAS (first-party, after refunds)” over the last 30 days with the new definition gets no numbers at all for “Net sales (after refunds)”, so it can’t be calculated (it was 2.4 before the change). After publishing, everyone who asks for it would get nothing. Fix: use the existing metric “Net sales (after refunds)” directly, or undo this change and keep the current definition”. Metrics that need data synced first, and fetch errors or timeouts during the trial run, don't block |
| Whether changes to the shared ontology would break scenarios | Blocked: ""…" used by scenario "…" would break" |

### How the before/after comparison works

When the draft has changes to definitions, segments or actions compared with what's published, Kumi starts about 1 minute after you stop editing. It has the draft and the published version each answer the **affected benchmark questions** (up to 20), and judges each question as **Better / No change / Worse / Regression** (after the change it can't answer, answers wrongly, errors, gives numbers not calculated by the definition, or prepares the wrong action). Questions that weren't compared state why. When everything is unchanged, it says "Before / after: answers unchanged." You don't have to do anything; if you change the draft again in the meantime, the timer restarts.

Questions marked **Answer verified** are picked first: these are questions team members really asked and then confirmed with **Answer is right — save as a benchmark** in a card's "How it's calculated" (see ["How it's calculated" and "Choices I made for you"](/en/ask/how-calculated/)). In the comparison on the change card and in the publish dialog, they're marked "Answer verified," with the before and after numbers, for example "Before 2.31 → after 2.05"; the summary line says how many there are, for example "Before / after: 1 better · 1 worse · no regressions (incl. 2 real questions with verified answers)." When a question with a verified answer changes, it's the one most worth a look before publishing. In the benchmark question list, these questions are marked "Answer verified" too.

<!-- shot: ontology-compare-verified | The before/after comparison in the publish dialog: per-question results, two marked "Answer verified," and the summary "(incl. 2 real questions with verified answers)" -->

### Who certifies a definition when you publish

Publishing is certifying: in a card's source line, the metric name has a **Certified** pill in front of it, and the hover reads "Certified as the team definition by {name} on {date}."

| How the version was created | Metrics whose definition is new or changed | Metrics whose definition didn't change |
|---|---|---|
| **Published**, **Rollback** (someone clicked publish or roll back) | Records the publisher and publish time | Keep their existing certification |
| **Auto-applied** (additions only, no definition changes) | No certification recorded | Keep their existing certification |
| **Defaults** (generated automatically when a platform is connected) | No certification recorded; cards show "Default definition" | — |

While the shared ontology is still on default definitions, someone who can publish the shared ontology can certify them in two ways: click **Confirm** on Home, or click **Certify as team definition** in the certification line of a card's "How it's calculated" (all default definitions in the shared ontology are certified together; whoever certifies, and when, is recorded as the certification, and cards calculated earlier show "Certified" too). Publishing a version of the shared ontology as usual also counts as confirming. Confirming only changes the definitions' status; it doesn't change definitions or versions.

## Version history and rollback

On the Ontology page, **⋯ → Version history**, or "Manage → Version" on the overview:

<!-- shot: ontology-versions | The version history drawer: each version's origin, who, when, how many changes, plus view and roll back -->

- One row per version: version number, publish time, origin (**Published** / **Auto-applied** / **Rollback** / **Defaults**), number of changes, and who reviewed or confirmed it. The version in effect is marked "Current." In **Published** and **Rollback** versions, metrics whose definition changed are certified by that version's publisher.
- **View vN**: what's in this version, and "What changed from vN to the current vM," grouped by object types / relationships / metrics / validation rules, with business names.
- **Export**: download this version's definition (JSON).
- **Roll back to this version…**: "The definition from v5 is copied to the draft and published as v8. Version numbers keep going up, and earlier versions are kept." When there are currently unpublished changes, it warns "Your current unpublished changes are replaced and can't be recovered; export the definition first if you need it." When the old version can't pass the publish check now (for example, an integration it uses has been deleted), it says "Can't roll back to v5: that version's definition doesn't pass the publish check now," and lists the problems.

Versions created by auto-apply can also be undone individually: click **Undo this auto-apply** in "Check for changes"; see [Platform field changes and suggestions](/en/ontology/drift-improve/).

## Review history

Click **View review history** in "Pending": "Who approved or rejected which changes, and when. Changes confirmed on a confirmation card, approved in a review, or approved or rejected on the ontology page are all recorded here, and stay here after publishing." Each entry shows what changed, the outcome, who, when, how it was reviewed (**Open the conversation** / **Open review**) and comments. Anyone who can view the ontology can see it; conversation links are only given to people who can open that conversation.

## Import and export definitions

- **Export definition**: on the Ontology page, **⋯ → Export definition** downloads the current draft's full definition (JSON, with "draft" in the file name); a specific version can be exported from version history.
- **Import definition…**: available to Editors. Choose a JSON file or paste a definition (up to 4 MB); the differences "Compared with the current draft" are shown first, then click **Import as draft**. "It becomes a draft. Kumi's answers aren't affected until you publish." When it's exactly the same as the current draft, it says "Identical to the current draft. Nothing to import."
- For the definition format, see [Export, edit and import ontology definitions (developers)](/en/dev/ontology-format/).

## Transfer ownership and delete

In the **⋯** menu on the Ontology page, with manage permission:

- **Transfer ownership…** (scenario ontologies): hand it to another member.
- **Delete scenario… / Delete shared ontology…**: moves it to Trash, restorable within 30 days; deleting the shared ontology requires deleting all scenarios first.

See [Shared ontology and scenario ontologies](/en/ontology/public-and-scenario/).

## Common situations and limits

- **Someone else just changed the draft**: publishing and importing check again ("Someone just changed the draft, so it was checked again"); look at the differences before continuing.
- **What you change yourself on this page doesn't need review**: only changes Kumi proposes that must be reviewed need review; once content changes, any earlier review outcome no longer applies.
- **Changes in a scenario that affect the shared ontology**: aren't in the scenario's Pending; it says "N changes are in the shared ontology: review and publish them under Pending in the shared ontology."
- **Default definition versions**: versions generated automatically when a platform is connected have the origin "Defaults," and the metrics on cards are marked "Default definition." Confirming the default definitions, or publishing a version as usual, counts as certifying them: the "Default definition" pills change to "Certified," on earlier cards too.
- **The person who certified has left the workspace**: the card hover reads "Certified as the team definition by Former member on 10/20," and the certification still stands. To put the current owner's name on it, change the definition and publish again.
- **30 benchmark questions already**: clicking **Answer is right — save as a benchmark** in "How it's calculated" shows "There are already 30 benchmark questions, so this one wasn't saved. Remove a few first." Existing questions aren't pushed out.
- **Ontology settings aren't versioned**: time zone, currency and source parameters take effect as soon as they're saved and don't appear in version history.
- **Benchmark questions and imported data don't need publishing**: they take effect as soon as they're saved.

## If something goes wrong

- Publishing keeps being blocked by the before/after comparison: look at the questions that got worse, starting with the ones marked "Answer verified," and have Kumi fix them one by one, or ask in a conversation why they got worse.
- Rollback fails: fix the listed problems first (usually an integration that was deleted or renamed).
- Numbers changed after publishing: open the card's source to see which definition version the card used and switch to view the current one; see [Wrong numbers, incomplete data, two people getting different results](/en/troubleshoot/answers/).

## Related articles

- [Reviews: ask colleagues to review a conclusion](/en/ask/reviews/)
- [Define a metric](/en/ontology/define-metric/)
- [Build an ontology in conversation](/en/ontology/build-in-conversation/)
- [Platform field changes and suggestions](/en/ontology/drift-improve/)
