---
title: Define a metric (such as ROAS, gross margin or repeat rate)
description: Tell Kumi in one sentence how a metric is calculated. Once you confirm and publish, the whole team, every automated rule and every app use that definition.
type: how-to
audience: both
assets: [ontology]
capabilities: [O08]
philosophy: [shared-understanding]
roles: [owner, editor]
verified: 2026-10-24
---

Write down how a metric is calculated in one sentence. Kumi tries it on your own data first; once you confirm and publish, the whole team gets answers with that definition.

:::note[Before you start]
- **Who can do this**: editors can change their own scenario ontologies; definitions in the shared ontology need the owner to confirm and publish.
- **You need**: the data the metric uses already connected (for example Meta spend plus Shopify orders).
:::

## The fastest way: say it in a conversation

> From now on, ROAS means first-party ROAS: Shopify order revenue ÷ Meta spend, excluding test and canceled orders.

> Add a metric "repeat rate": customers with 2 or more orders in the last 90 days ÷ customers who ordered.

> "Return on ad spend" means ROAS.

## Steps

1. **Say how it's calculated**: the numerator, the denominator, what to exclude and which time basis to use. If something is missing, Kumi asks with a short form, pre-filled with the most likely values from your data.
2. **Check the trial result**: Kumi calculates the metric on your recent data and shows the result along with the data used. If a number looks wrong, say what's off and Kumi recalculates.
3. **Confirm the ontology change**: Kumi shows an ontology-change confirmation card with the metric being added or changed and its one-line definition (for example "ROAS (first-party) = Shopify order revenue ÷ spend"). Choose **Allow**. For changes that apply immediately — like adding a synonym or a segment — the button is **Save and apply**.
4. **Publish**: changing a definition creates a new version. Before publishing, Kumi answers the benchmark questions with both versions; the card shows something like "Before / after: 3 better · 0 worse · no serious regressions". If anything regresses seriously, publishing is blocked and Kumi tells you which question got worse. After publishing, the whole team, automated rules and apps use the new definition.

## View and try metrics on the ontology page

Open **Workspace → Ontology** at the bottom of the sidebar, go into the shared ontology or a scenario ontology, and switch to the **Metrics** tab:

![The Metrics tab of the ontology: a one-line definition for each metric, with Try it inside](/screenshots/en/ontology.webp)

- Each metric shows a one-line definition. Open it to see the data it uses, its synonyms and **Technical details**.
- **Try it**: calculates the metric once with this definition, without saving anything.
- **Can't calculate yet**: when data or a setting is missing, the reason is shown with **Connect** or **Fill in**.
- To change it, choose **Ask Kumi to refine** and say what to change in the conversation.

## Confirming the default definitions

Right after you connect a platform, Kumi sets up definitions using that platform's defaults (for example "ROAS, conversions and spend are platform-reported; days follow China Standard Time"), and a note appears on the home page. Once someone who can publish the shared ontology has looked it over, they choose **Confirm**, and cards stop saying "Default definition". Confirming only approves the definitions; it doesn't change them.

## FAQ

<details>
<summary>I renamed a metric. Why didn't the version number change?</summary>

The version only goes up by 1 when the calculation changes (data used, filters, breakdowns, time zone, currency). Changing just the name, description or synonyms doesn't bump the version.
</details>

<details>
<summary>Can I add platform-reported and first-party ROAS together for a total?</summary>

No. Each ad platform counts conversions with its own attribution rules, which differ from how your store counts orders. Kumi shows them side by side and never adds them up.
</details>

<details>
<summary>A teammate asked about "return on ad spend" and Kumi didn't realize it meant ROAS.</summary>

Tell Kumi: *"Return on ad spend" means ROAS.* Kumi adds it as a synonym. Kumi also adds terms that come up repeatedly on its own, and you can undo those.
</details>

## Related articles

- [What is an ontology: teach Kumi how your business works](/en/ontology/what-is-ontology/)
- [Ask about your data in one sentence and understand the answer](/en/ask/ask-data/)
- [Confirmation cards: when Kumi asks, how to edit, how to undo](/en/ask/confirm-cards/)
