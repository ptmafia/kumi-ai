---
title: "Assets: static, dynamic, apps and capabilities"
description: "Everything you make with Kumi is an asset: answers, reports, tables, ontologies, automations, apps, skills, connections. They share one set of permissions, versions, Trash and sharing, can be combined into scenarios, and become context for Kumi's next answer."
type: concept
audience: both
assets: [file, conversation, ontology, automation, app, skill, connection, agent, memory, layout]
capabilities: [L01, L02, L03, L04, L05]
philosophy: [everything-is-an-asset, assets-as-context]
roles: [owner, editor, member, viewer]
verified: 2026-10-25@fff2ba85
---

An asset is something you make with Kumi that you can keep and use again and again. A good answer, a weekly report page and a member spreadsheet are assets; so are a ROAS definition, an automated rule like "alert me when ROAS stays below 1.5 for 3 days in a row," and an automation that produces a review every Monday; and so are a "My campaigns" dashboard app, a "Weekly report method" skill and a connected Meta connection. For example, in the first month Zhou, who runs paid media in the "Kumi Demo" workspace, had already built up: a ROAS definition in the shared ontology, two automated rules, a weekly review automation, a dozen or so saved review conclusions, and a dashboard app.

Why treat all of these as assets? In traditional tools, analysis falls apart once it's done: the numbers are in a chat history, the definitions are in someone's spreadsheet, the rules are in someone's head, the dashboard is another system, and next time you start from scratch. Kumi makes "making something" cheap; what's scarce is keeping it and being able to reuse it. Only by turning output into assets does each piece of Kumi's work build up: assets can be combined into scenarios, and in turn become Kumi's context, so the next answer is more accurate and understands your business better (see [Everything is an asset](/en/philosophy/everything-is-an-asset/) and [Assets are context](/en/philosophy/assets-as-context/)).

## Four kinds of asset

| Kind | Examples | Characteristics | Where you manage them |
|---|---|---|---|
| Static | Pages, files, saved messages and cards, data tables, conversations, reviews | Record conclusions; the content doesn't change on its own (apps and members write into data tables, but they record the data itself and don't fetch anything, so they belong here) | The Library; conversations in "All conversations" |
| Dynamic | Ontologies (objects, metric definitions, background info), automated rules, automations | Pull live data, or run on their own on a condition or schedule | The Ontology and Automations pages; also findable in the Library |
| Apps | Dashboards, forms, approval flows, weekly report generators, app templates | Tools the team uses every day | "All apps" in the "Workspace" menu |
| Capabilities | Integrations, MCP servers, model connections, skills, agents, memory, layout | Decide what Kumi can do and how | Connections, Workspace settings |

## All assets share one set of rules

| Rule | Details |
|---|---|
| Owner | Every asset has an Owner, by default whoever created it; the asset's Owner or the workspace Owner can transfer it to someone else; see [Transfer ownership and hand over](/en/assets/transfer/) |
| Permissions | Three levels: "Can view," "Can edit," "Can manage." Can manage = can change sharing and delete (transferring ownership can only be done by the asset's Owner and the workspace Owner). Permission for workspace members as a whole and grants to specific people are combined, taking the highest, then capped by role; see [Sharing and permissions](/en/assets/share-permissions/) |
| Default visibility | Personal content (conversations, pages, files, messages, folders, apps) is visible only to you when created; team collaboration assets (agents, skills, ontologies) can be used by workspace members; connections with credentials can be used by members but not changed |
| Folders | Pages, files, messages, conversations, apps, agents, skills, integrations and more can go into folders; a folder's sharing settings apply to its contents too |
| Versions | Pages, files and the like save a version on every change, and you can look back at old versions; ontologies, layouts and apps have their own versions and rollback |
| Trash | Deleted folders, pages, files, messages, conversations and ontologies go to Trash and can be restored within 30 days; other types are deleted for good, with a confirmation first |
| Links | Every type can get a workspace link; pages, files and messages can also get a public link once the workspace Owner turns on "Allow public links" |
| Audit | Write actions, sharing and transfers are all recorded in the audit log |

## What Kumi does for you, what you do

| Stage | Kumi does | You do |
|---|---|---|
| Building | Makes pages, apps, ontologies, rules and skills from one sentence; saves with consequences show a confirmation card first | Say what you want, confirm |
| Keeping | Files Kumi generates and saves in the execution environment, and apps it publishes, go into the Library automatically; pages previewed in a conversation are only saved when you click **Save to Library** | Click **Save to Library** on good answers and good cards |
| Organizing | — | Create folders, name things, write a one-line description |
| Sharing | — | Share with colleagues or generate a link |
| Reusing | Searches and reads the assets you have permission to view, based on what you mean | Use **@** to specify which one to use |

## How to build them with one sentence

> Turn this review into a one-page report and save it in the "Weekly reports" folder.

> Save this ROAS table to the Library.

> Alert me when ROAS stays below 1.5 for 3 days in a row. (creates an automated rule)

> Every Monday at 10:00, send me last week's ad review. (creates an automation)

> Make a dashboard listing the campaigns I own and their daily spend. (makes an app)

> Save the way we write weekly reports as a skill.

## How they become part of your scenarios

A scenario is a combination of several kinds of asset. Take "daily ad watch":

| Asset | What it does in this scenario |
|---|---|
| Ontology (the shared ontology's ROAS definition) | Makes sure everyone's ROAS is calculated the same way |
| Connections (Meta, Google Ads) | Pull live data |
| Automated rule "ROAS below 1.5 for 3 days in a row" | Watches for you every day, alerting you and preparing a pause when it fires |
| Cards and saved conclusions | The results of each review |
| App "My campaigns" | The dashboard the team opens every day |

For more combinations, see [Scenario overview](/en/scenarios/overview/) and [Daily ad watch](/en/scenarios/daily-ad-watch/).

## How they help Kumi understand you better next time

- **The ontology supplies definitions**: once published, every conversation answers with the same definitions.
- **The Library supplies past conclusions**: when answering, Kumi searches the assets you have permission to view based on what you mean, and the steps show "Search assets for "Singles' Day review": 3 results" and "Read "Singles' Day review""; you can also specify one directly with **@**.
- **Skills supply methods**: methods saved as skills are followed the next time a similar task comes up.
- **Memory supplies preferences**: definitions you use often and projects you care about are recorded in your personal memory, visible only to you.
- The "Used:" line above an answer lists which ontologies, assets and memories were used this time, so you can see at a glance.

## Easy to mix up

- **The Library isn't a cloud drive**: a cloud drive only stores files; things in the Library carry permissions, versions and the conversation they came from, and Kumi can read them, reference them and keep working on them.
- **Conversations are assets too, but aren't in the Library list by default**: the Library's "All types" reads "All types (excluding conversations)"; conversations are on the "All conversations" page. Conversations placed in folders and conversations shared with you are listed as usual.
- **Not every asset opens in the Library**: agents, skills, MCP, integrations, memory, ontologies, automations and layouts can be searched and filtered by type in the Library, and clicking one goes to the page that manages it. Model connections are managed only under **Workspace settings → Model connections** and don't go into the Library.
- **Counterexample**: copying some text from a conversation and pasting it somewhere else isn't an asset. It has no source, doesn't update, and Kumi can't find it next time. Clicking **Save to Library** is what makes it one.

## Where you'll see them

- **The Library**: in the "Workspace" menu at the bottom of the sidebar; see [The Library](/en/assets/library/).
- **⌘K search** (Ctrl+K on Windows): "Search conversations, apps, ontology, library, and settings…," with a "Library" group in the results.
- **In conversations**: **Save to Library** under an answer, **⋯ → Save to Library** on a card, and "Save to Library" next to pages Kumi makes.
- **Notifications**: when someone shares an asset with you or transfers one to you, a notification tells you.

## Permissions and plans

- Owners, Editors and Members can all save answers and cards to the Library and share assets they have "Can manage" on; only Owners and Editors can create folders; Viewers can only view and download assets shared with them.
- Members can only use configuration such as agents, skills and integrations, not change them; the recipient of an ownership transfer must be an Owner or Editor.
- The number of apps, app data capacity, data table rows and the number of scenario ontologies are capped by plan; see [Plans and billing](/en/account/plans-billing/).

## Next steps

- [The Library: find, organize, preview, restore](/en/assets/library/)
- [Save answers, cards and pages as assets](/en/assets/save-answers/)
- [Sharing and permissions](/en/assets/share-permissions/)
- [Scenario overview](/en/scenarios/overview/)
