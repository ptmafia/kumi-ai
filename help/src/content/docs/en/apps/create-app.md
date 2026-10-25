---
title: Build an app with one sentence, or from a template or asset
description: Build an app from one sentence, a team template, a common example, or an existing page in the Library. Kumi develops and previews it in the conversation, and you confirm to publish.
type: how-to
audience: human
assets: [file, app]
capabilities: [L09, P02]
philosophy: [say-it, you-decide]
roles: [owner, editor]
plans: [free, starter, pro, enterprise]
verified: 2026-10-25@fff2ba85
---

By the end of this article you'll have an app that's published and pinned in the "Workspace" menu, such as a "Silver-Gray Runner big-sale dashboard": open it any day to see the featured product's spend, ROAS and stock across Meta and Google Ads, with the option to pause underperforming campaigns right next to them. All you did was say a few sentences and click allow once.

Why not fill in a "New app" form first? Because what you know is "what I want to see and what I want to do", not how to lay out the page or where the data comes from. Kumi clarifies the requirements, writes the code, and puts a preview in front of you; you only make the judgments it can't: whether this dashboard is what you want, and whether it can be published (see [You say it, Kumi builds it](/en/philosophy/say-it/) and [People only handle checkpoints and confirmation](/en/philosophy/you-decide/)). The resulting app is an asset you can keep improving, share, and roll back to an older version of.

:::note[Before you start]
- **Who can do this**: Owners and Editors. Members and Viewers can't create apps; they can ask an editor for help.
- **What you need**: "App publishing" turned on for the workspace ("Workspace settings → App publishing"), and the execution service enabled on the platform. Ideally there's a model connection too; without one, Kumi can only use the demo model and can't build a real app.
- **Plan limits**: Free allows at most 2 apps, Starter 5, Pro 20, Enterprise unlimited.
:::

## The fastest way: tell Kumi in one sentence

Say it directly in the message box on Home or in any conversation:

> Build a dashboard: daily spend and ROAS for Silver-Gray Runner on Meta and Google Ads this month, with a list of campaigns whose ROAS is below 1.5 next to it, ready to be paused.

> Build me a stock request form: each regional lead fills in SKU, quantity and arrival date, submissions are collected into one table everyone can see, and it can be exported at month end.

> Before next Monday, give me a weekly report tool: I fill in three to five bullet points, and it organizes them as "conclusion — data — next week's plan" into a weekly report that can be saved to the Library.

You don't have to say it completely. Once Kumi enters "create an app" mode, the page header shows **Building app**, with **Finish building** on the right. It first clarifies a few things (who it's for, which numbers to show, whether it needs to take actions), then starts building. You can also click **+ → Create → New app** in the message box first; a "New app" tag appears above the message box, and then you write what you want.

A typical conversation:

> **You**: Build a dashboard: weekly ROAS for the campaigns I own, with a pause button next to each.
>
> **Kumi**: Two things to confirm: "the campaigns I own" means the campaign owner in the ontology, right? Besides ROAS, should CPA go next to it? (A question card, prefilled with "Use the owner" and "Add CPA")
>
> **You**: Yes, add CPA.
>
> **Kumi**: It's done; the preview is on the right. The pause button uses the "Pause campaign" action in the ontology and asks the user to confirm every time.

Then a confirmation card appears:

> **Create new app "My campaign ROAS dashboard"**
> URL ID: campaign-roas · This version: weekly ROAS list with pause buttons · Only you can see it after publishing; you can share it later
> **Deny** · **Allow**

After you click **Allow**, a "Published app: My campaign ROAS dashboard" card appears in the conversation, with **Open app**, **New window**, **Pin / Unpin**, **Share…** and **Keep improving**.

## What Kumi does and what you do

| Step | Kumi does | You do |
|---|---|---|
| Clarify requirements | Uses question cards to ask who it's for, which definitions, and whether it needs to take actions | Pick one or add a sentence |
| Develop | Writes the code and builds it in an isolated environment | Wait a moment; you can step away |
| Preview | Opens the preview on the right side of the conversation, fetching real data as you | Look, and say what's wrong directly |
| Publish | Checks that every permission used has been requested, and shows a confirmation card | Click **Allow** |
| Wrap up | Installs it for you and pins it to the "Workspace" menu | Decide whether to **Share…** |

## Start from the All apps page

1. Click **Workspace** at the bottom of the sidebar, then **All apps**.
2. Click **New app** in the page header.
3. If the prerequisites aren't met, a dialog lists "Before you can build apps:", for example "App publishing isn't turned on for this workspace.". The owner clicks **Open settings**; an editor clicks **Notify owner**, and the owner receives the notification "… wants to build an app. Turn on the settings it needs."
4. Once the prerequisites are met, the page returns to Home with "Help me create a new app" prefilled in the message box. Continue writing what you want and send it.

When you don't have any apps yet, the "Mine" tab offers 4 common examples (**Form collector**, **Data dashboard**, **Approvals**, **Customer list**). Click one to start building with that request.

## Start from a template, an asset or an existing app

**⋯ → Create from template or asset…** next to **New app** on the All apps page opens a dialog with three options at the top:

1. **From template**: pick a **Team template** (saved by colleagues with "Save as team template") or one of the **Examples**; you can add a sentence in "What should change from the template? (optional)". Click **Start building**.
2. **Publish from Library**: pick an HTML page or project package (zip) in the Library that you can edit, and optionally fill in the **App name** (it appears in the address; lowercase English works best). Click **Publish** to publish it directly as an app and pin it to the sidebar.
3. **Improve an existing app**: pick an app you can edit and write "What should change?". See [Keep improving apps, versions and rollback](/en/apps/iterate-versions/).

**Built by** defaults to **Kumi (recommended)**; you can also choose a dedicated agent with "App builder" turned on.

There are 8 examples in total: Form collector, Data dashboard, Approvals, Customer list, Weekly report writer, Task board, Survey, Knowledge Q&A.

<!-- shot: app-create-dialog | The "Create an app from a template or asset" dialog: From template / Publish from Library / Improve an existing app, with the team templates and examples lists -->

## What each option means

| Option | Meaning | Default | What changes if you change it | Can it be undone |
|---|---|---|---|---|
| One-sentence build | Kumi builds from scratch in the conversation | — | — | Click **Finish building** before publishing to abandon it |
| From template | Starts from the template's source code, then changes it as you say | — | The template itself isn't affected | Same as above |
| Publish from Library | Publishes an existing page or project package directly | — | An app published from a page requests no permissions; it's just a page | Can be disabled or deleted in the app settings |
| App name | Only filled in for "Publish from Library"; sets the ID in the address | The asset name | Can later be changed with "Change address…" in the app settings | Yes, but the old address stops working |
| Built by | Who writes the code | Kumi (recommended) | A dedicated agent uses its own model and tools | — |

## What you'll see when it's done

- In the conversation: a "Published app: <app name>" card, saying "Only you can see it for now. Click "Share…" to give it to workspace members" and "Pinned".
- It's added to **Pinned apps** in the "Workspace" menu; you can find it under **All apps → Mine**, marked "Only visible to you".
- If you left partway without publishing, it's under **In progress** at the top of **All apps → Mine**; click **Back to conversation** to continue.

## Common situations and limits

- **The preview uses real data before publishing**: the preview runs as whoever opens it, using data you already have permission to see. Data stored in the preview is kept separate from the published app and doesn't change live data. If the preview sits idle for a long time it shows "Preview paused"; click **Reopen preview**.
- **When publishing fails**: the final answer ends with "The app isn't published yet:" plus the reason, for example "it uses permissions it hasn't requested", "its pages haven't been generated yet", "the publishing service didn't respond", followed by **Let Kumi try again**.
- **The URL ID is taken by someone else's app**: Kumi won't overwrite someone else's app; it picks another ID or tells you. When the workspace already has an app with the same name, the confirmation card warns "There's already an app named "…" in this workspace; after publishing there will be two apps with the same name", but doesn't block it.
- **At the plan limit**: an upgrade dialog appears, and existing apps keep working.

## If something goes wrong

- Can't create an app, not published yet, preview won't open: see [Troubleshooting apps and skills](/en/troubleshoot/apps-skills/).
- Credits or plan limits: see [Out of credits or hit a plan limit](/en/troubleshoot/plans-limits/).

## Related articles

- [Apps: turn analysis into tools your team uses every day](/en/apps/what-are-apps/)
- [Open, install, authorize and pin apps](/en/apps/use-install/)
- [App settings: who can use it, permissions, embedding, address, templates, disabling](/en/apps/app-settings/)
- [Public links and the app publishing switch](/en/team/sharing-publish/)

## Related ideas

- [You say it, Kumi builds it](/en/philosophy/say-it/)
- [People only handle checkpoints and confirmation](/en/philosophy/you-decide/)
