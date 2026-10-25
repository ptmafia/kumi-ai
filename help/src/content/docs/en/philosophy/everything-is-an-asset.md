---
title: "How Kumi works: ask → calculate → confirm → act"
description: Kumi fetches the data, does the math, drafts and runs the work. You do only what Kumi can't — agree on definitions, approve changes, make the call.
type: philosophy
audience: both
assets: [layout]
capabilities: [A06]
verified: 2026-10-24
---

Kumi is an AI workspace for marketing and growth teams. You say one sentence; Kumi pulls the data using the definitions your team agreed on, works out the answer, prepares the next step — and always asks you before it changes anything in an outside system.

## An example

On Monday morning, the person running paid ads asks on the home page:

> Which campaign had the lowest ROAS last week? Cut its daily budget by 20%.

1. **Ask**: Kumi understands you mean "last week", "by campaign" and "ROAS (platform-reported)".
2. **Calculate**: Kumi pulls live data from Meta and calculates each campaign's ROAS using your team's definition. Under the answer card it shows the source and how it was calculated.
3. **Confirm**: cutting a budget changes a setting in Meta, so Kumi first shows a **confirmation card**: which campaign, and from what amount to what. You choose **Allow**, edit the number first, or deny it with a reason.
4. **Act**: only after you confirm does Kumi make the change, then tells you in the conversation whether it worked. Every step is recorded in the audit log.

## How it works

- **Ontology: one set of definitions for the team**. The ontology spells out what exists in your business (marketing campaigns, ad campaigns, orders…), how those things relate, how each metric is calculated and what actions can be taken. Everyone gets answers from the same definitions, so you never get 2.1 from one person and 2.4 from another. See [What is an ontology](/en/ontology/what-is-ontology/).
- **Connections: connect what's missing, when it's missing**. Ask about a platform that isn't connected yet and Kumi walks you through connecting it right in the conversation. Connections are read-only by default; to let Kumi pause ads or change budgets, you turn on write access separately. See [Connect data from a conversation](/en/data/connect-in-conversation/).
- **Confirmation: Kumi asks before it writes**. Reading data never interrupts you. Changing an outside system, changing the ontology or sending email always starts with a confirmation card. See [Confirmation cards](/en/ask/confirm-cards/).
- **Proactive: no need to ask every day**. **Today** on the home page checks what changed every morning; automated rules alert you or the owner when a condition is met; anything that needs your decision goes to **Waiting for you** in the sidebar. See [Home "Today"](/en/today/today/).

## Where you'll see it

![The Kumi home page: conversations and the Workspace menu on the left, the input box and "Today" in the middle](/screenshots/en/home.webp)

- **The input box on the home page**: everything starts with one sentence here. The **+** button lets you upload files, reference assets, connect data, or have Kumi build an ontology, an app or a skill.
- **The sidebar**: new conversation, search, **Waiting for you** (only when something is waiting) and your conversations.
- **The Workspace menu** (bottom of the sidebar): **Ontology**, **Library**, **Automations**, **Connections**, plus pinned apps and **All apps**.
- **The account menu** (very bottom of the sidebar): **Workspace settings**, **Personalization**, language, and switching workspaces.

## Next steps

- [5 minutes: get your first answer](/en/start/first-answer/)
- [Ask about your data in one sentence and understand the answer](/en/ask/ask-data/)
- [Confirmation cards: when Kumi asks, how to edit, how to undo](/en/ask/confirm-cards/)
- [Extend Kumi with developer tools: skills, MCP and apps](/en/dev/overview/)
