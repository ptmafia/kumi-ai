---
title: "What is an ontology: teach Kumi how your business works"
description: The ontology is your team's shared definition of the business — what exists, how it connects, how metrics are calculated and what actions can be taken. Kumi uses it to fetch data, answer and act.
type: concept
audience: both
assets: [ontology]
capabilities: [O01, X14]
verified: 2026-10-24
---

The ontology is your team's shared definition of the business: what exists, how things connect, how each metric is calculated and what actions can be taken. Kumi fetches data, answers and acts based on it, so everyone on the team gets the same number for the same question.

Think of it as a briefing on your business, written for Kumi. The things a new hire takes weeks to learn — "which ROAS do we mean?", "do refunds count as sales?" — are written down in the ontology, and Kumi knows them from day one.

## An example from marketing

Ask "What was ROAS for Singles' Day?" and, in the past, the ads team and finance would give you two different numbers. With an ontology:

- **Objects**: the "Singles' Day" marketing campaign includes 12 Meta ad campaigns, linked to Shopify orders.
- **Metrics**: the team agreed on two definitions — **ROAS (platform-reported)** = conversion value reported by Meta ÷ spend; **ROAS (first-party)** = Shopify order revenue ÷ spend.
- **AI instructions**: "Refund orders don't count toward sales."

Kumi asks which definition you want, then shows the source on the card. Anyone who asks gets the same answer.

## How it works

- **Ask as soon as you connect**: the first time you connect a platform with a built-in data package — Meta, Shopify, Ptengine and so on — Kumi creates and publishes an ontology from that platform's default definitions, so you can ask right away. Cards say "Default definition" until someone who can publish the ontology chooses **Confirm** on the home page.
- **Two layers**: each workspace has one **shared ontology** used by the whole team (object types from your platforms live here, and the owner publishes it). Each area of the business can also have its own **scenario ontology** (for example "Sale-event review") that adds its own objects, definitions and actions on top of the shared one — editors can create and publish these.
- **Changes are confirmed and compared**: changing the ontology starts with an ontology-change confirmation card, and changes to definitions need approval from someone who can publish. Before publishing, Kumi runs the **benchmark questions** against the old and new versions as a **before / after** comparison, and blocks the release if anything gets seriously worse.

## Where you'll see it

![The ontology page: Overview, Object types, Relationships, Metrics and more, with a one-line definition for every metric](/screenshots/en/ontology.webp)

- **Workspace → Ontology** at the bottom of the sidebar: the tabs are **Overview**, **Object types**, **Relationships**, **Constraints & guidance**, **Metrics**, **Actions** and **Objects**. Everything uses business terms; technical IDs are tucked away under **Technical details**.
- **At the bottom of every answer card**: which metric, which definition and which version were used.
- **In a conversation**: say "help me build a scenario ontology for analyzing our sale events" and Kumi builds it with you step by step (the header shows "Building ontology · Step N of 5": understand the business, take stock of data, define types and metrics, connect and import data, review and publish).

The ontology holds more than platform numbers. It can also hold your team's context: featured products, ambassador schedules, seasonal themes, goals and KPIs, strategy principles, plus outside signals like weather and holidays. Kumi uses them when it explains why something happened or makes a recommendation, and always cites the source and date.

## Next steps

- [Define a metric](/en/ontology/define-metric/)
- [Ask about your data in one sentence and understand the answer](/en/ask/ask-data/)
- [Create an automated rule in one sentence](/en/today/rules/)
