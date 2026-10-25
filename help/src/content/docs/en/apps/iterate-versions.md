---
title: Keep improving apps, versions and rollback
description: Press E on an app page or choose "Keep improving" from the menu to change an app with one sentence. Each publish keeps a version, so if something breaks you can go back to an older one.
type: how-to
audience: human
assets: [app]
capabilities: [P03]
philosophy: [say-it, everything-is-an-asset]
roles: [owner, editor]
plans: [free, starter, pro, enterprise]
verified: 2026-10-25@fff2ba85
---

Keep improving means saying "add something more" to an app that's already published. For example, after a week with the big-sale dashboard, you want to "add a CPA column next to ROAS, and filter by region". Press **E** and say it; Kumi makes the change and republishes it as v3, and everyone sees the new version the next time they open it. If something breaks, one click in the version list takes you back to v2.

An app isn't something that's fixed once it's built. The team's questions change, definitions change, and the numbers you need before and after a big sale differ. Keeping every change as a version is what makes an app an asset you can maintain long-term rather than a one-off page (see [Everything is an asset](/en/philosophy/everything-is-an-asset/)). Before making changes, Kumi reads the app's source code, project notes and every version's change log, so you don't need to explain the background again; you just say what to change this time (see [You say it, Kumi builds it](/en/philosophy/say-it/)).

:::note[Before you start]
- **Who can do this**: the app's author, and colleagues the author gave "Can modify" when sharing; your workspace role must be Owner or Editor.
- **What you need**: the app hasn't been disabled. Apps from the store can't be improved.
- **Going back to an older version**: also requires being able to edit this app.
- **Plans**: keeping improving and going back to older versions both update the same app, so they don't use up a new app slot; you can still make changes after reaching the app limit.
:::

## The fastest way: press E on the app page

With the app open, press **E**, or click **⋯ → Keep improving** at the end of the "Workspace" row in the sidebar, and "Keep improving "app name"" pops up. Write in **What should change?**:

> Add a CPA column next to ROAS, and let me sort by clicking the column headers.

> Add a region filter, defaulting to "East China". (With a hand-drawn sketch attached.)

> @Singles' Day review Put the three conclusions from this review at the top of the dashboard, updated every Monday.

This box works like the conversation message box: you can drag in or paste images, choose files with **+**, and reference Library material with **@**. Click **Start building** (or ⌘ / Ctrl + Enter) to go into the conversation, where Kumi makes the change and opens a preview on the right. Once you've checked it, it shows a confirmation card:

> **Update existing app "Big-sale dashboard"**
> Version: v2 → v3
> URL ID: promo-board
> This version: added a CPA column next to ROAS with sortable headers; added a region filter defaulting to East China
> **Deny** · **Allow**

The card may have a few more lines: if the name changed, "Renamed to "…" after publishing"; if it's a colleague's app, "This is <author>'s app: the owner stays the same, and this version is recorded under your name"; if the workspace already has an app with the same name, "There's already an app named "…" in this workspace; after publishing there will be two apps with the same name" (a reminder only, not a block). Clicking **Allow** publishes it as v3; clicking **Deny** doesn't publish, but the preview and conversation stay, and you can keep saying what to change.

A full exchange:

> **You**: (press E) Add a CPA column next to ROAS with sortable headers, and add a region filter defaulting to East China.
>
> **Kumi**: Done; the preview is on the right. CPA is calculated with the ontology's definition, matching what you'd get by asking in a conversation. The region filter options come from the campaign's "Region" property.
>
> **You**: Put the filter to the right of the title.
>
> **Kumi**: Adjusted. Once confirmed, it's published as v3. (Confirmation card)

You can also:
- Press ⌘K, type the app name or "Keep improving", and choose "Keep improving "app name"".
- Click **Keep improving** on the card in All apps.
- Click **Keep improving** in the header of the app settings page.
- In the conversation where it was published, just say "Change the title to …"; Kumi knows which app the conversation is linked to.

## What Kumi does and what you do

| Kumi does | You do |
|---|---|
| Reads the source code, project notes and every version's change log | Say what to change this time |
| Changes the code, builds it, opens the preview | Look at the preview, keep talking or confirm |
| Writes this version's change notes and shows the confirmation card | Click **Allow** |
| Publishes the new version; an open app page switches over automatically when it comes back to the foreground | — |

## Choose where to keep improving

The dialog has two options:

| Option | When to choose it | What happens |
|---|---|---|
| **Back to the conversation where it was built (recommended)** | The previous requirements and discussion are still useful | Earlier requirements, discussion and decisions are all there, and Kumi picks up right where it left off |
| **Start a new conversation** | The previous conversation is too long, or you want to explain from the beginning | Kumi learns the background from the source code, project notes and every version's change log |

If the original conversation has been archived, or you can no longer change this app, you'll see "The original conversation isn't available … so this continues in a new conversation", and Kumi reads the project notes and change log first. When the app has no saved source code (for example a page uploaded from elsewhere), Kumi rebuilds the project starting from the published page, then makes your changes.

## View versions, go back to an older one

1. Open the app and click **⋯ → Version history** at the end of the "Workspace" row (the current version number, such as v3, is shown on the right). This opens the **Version** section of the app settings.
2. Versions are listed newest first, 5 shown by default; click **Show all N versions** to see them all. Each title is the change note Kumi wrote when publishing, with the time and publisher below; the current one is marked **Current version**.
3. On the version you want to go back to, click **Go back to this version**.
4. The confirmation dialog says "v2 will be republished as v4, and everyone will see that content. Later versions stay, and users' data isn't affected." Click **Go back to this version**.
5. On success you'll see "Back to v2's content—now v4".

<!-- shot: app-settings | The "Version" section of the app settings: version list, current version marker, "Go back to this version" button -->

## What each option means

| Option | Meaning | What changes | Can it be undone |
|---|---|---|---|
| Keep improving | Changes the code in a conversation and publishes a new version | The version number goes up by one; every user sees the new version the next time they open it | Yes, go back to the previous version |
| Go back to this version | Republishes an older version's content as a new version | History isn't rewritten: rolling back to v2 produces v4, and v3 is still there | Yes, go back to v3 again |
| New version requests more permissions | For example, newly added "read the ontology" | Each user first sees "The new version requests new permissions" the next time they open it, and it only takes effect once they confirm | Users can revoke it under "What it can do" |

## What you'll see when it's done

- When the app page is open, coming back to the foreground shows ""Big-sale dashboard" was updated to v3 and has reloaded." If it was published less than 30 seconds ago, it first shows ""Big-sale dashboard" v3 is going live. It will load here automatically in a moment." and switches over automatically.
- The version number on the card in All apps changes to v3.
- An icon, name and one-line description changed in the app settings are kept when you later publish new versions or go back to older ones.

## Common situations and limits

- **Very old versions may not be restorable**: once that version's build files have been cleaned up, the version list says it "build files were cleaned up, can't go back to it".
- **Someone else is changing it at the same time**: if someone else publishes a new version just as you go back to an older one, the rollback fails; refresh and try again.
- **Data table structure changed**: when a new version would make existing data invalid (for example making a column with empty values required, or removing an option that's in use), publishing is rejected with each reason listed, and Kumi fixes them accordingly. Removed tables are kept as assets, and the Library notes "The app no longer uses this table".
- **Someone else's app**: when someone gave you "Can modify", new versions you publish are recorded under your name and the author stays the same; the confirmation card says "This is <author>'s app: the owner stays the same, and this version is recorded under your name".
- **People with view-only access**: can see the version list but don't have **Go back to this version**.

## If something goes wrong

- When keeping improving says you can't change it, or publishing fails: see [Troubleshooting apps and skills](/en/troubleshoot/apps-skills/).

## Related articles

- [Build an app with one sentence, or from a template or asset](/en/apps/create-app/)
- [App settings: who can use it, permissions, embedding, address, templates, disabling](/en/apps/app-settings/)
- [Open, install, authorize and pin apps](/en/apps/use-install/)

## Related ideas

- [Everything is an asset](/en/philosophy/everything-is-an-asset/)
- [You say it, Kumi builds it](/en/philosophy/say-it/)
