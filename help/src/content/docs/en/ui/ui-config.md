---
title: "The interface is an asset too: adjust the sidebar and \"Today\""
description: Change what's in the sidebar and what "Today" on Home shows first with one sentence. You see a before/after comparison first, it takes effect as soon as you confirm, and you can undo at any time. The owner maintains the team default, and everyone makes their own adjustments on top of it; every version stays in the Library, where it can be compared, rolled back and shared.
type: how-to
audience: human
assets: [layout]
capabilities: [A06]
philosophy: [everything-is-an-asset, say-it]
roles: [owner, editor, member, viewer]
plans: [free, starter, pro, enterprise]
verified: 2026-10-26@11ca0463
---

The Kumi you see every day (which shortcuts sit right in the sidebar, which kinds of alerts "Today" on Home shows you first) is itself an asset, called a "Layout". For example, Zhou, who runs ads, checks automations and the big-sale dashboard every day. Zhou says "Put automations and the big-sale dashboard in the sidebar, and put goal progress first on Home". Kumi shows a before/after comparison card, Zhou clicks **Apply**, and the sidebar and Home change right there to how Zhou wants them; if it doesn't feel right, click **Undo**.

Why manage the interface as an asset? Because, like the ontology and skills, it shapes how each day's work begins: the owner sets a default layout for the team, so newcomers see what the team most needs to look at; then everyone adjusts it to suit themselves on top of the default, without affecting each other. Since it's an asset, it has versions and can be compared, rolled back and shared. If a colleague's sidebar is laid out well, you can just "Use this layout" (see [Everything is an asset](/en/philosophy/everything-is-an-asset/)). Changing the interface doesn't require finding a settings page either; one sentence is enough (see [You say it, Kumi builds it](/en/philosophy/say-it/)).

:::note[Before you start]
- **Who can do this**: everyone can change their own layout. Only the owner can change the **Team default layout**.
- **Two layers**: the team default is a complete layout; your layout only records your changes on top of the team default. When the team default is updated, your personal changes are kept.
- **What you can change**: bring **Ontology**, **Library**, **Automations**, **Connections** or an app from the "Workspace" menu into the sidebar and order them (up to 6); which sections "Today" on Home shows, and in what order.
- **What you can't change**: see "What can't be changed" below.
:::

## The fastest way: tell Kumi in one sentence

> I check automations every day. Put them back in the sidebar, and put goal progress first on Home.

> Put "Big-sale dashboard" first in the sidebar, and remove metric changes from Home.

> Undo the layout change I just made.

> Restore the team default.

> (Owner) Change the team default sidebar to: Ontology, Automations, Big-sale dashboard.

Kumi doesn't change it directly. It shows a comparison card first:

> **Change your layout: sidebar and Home**
> Now · Sidebar ｜ After · Sidebar ("Automations" marked **Added**)
> Now · Home "Today" ｜ After · Home "Today" ("Goal progress" marked **Moved**)
> Only affects you · Becomes your layout v3, based on team default v2
> **Apply**

The "New conversation", "Waiting for you", "Conversations…" and "Workspace" rows on the comparison card are fixed and always shown in place, reminding you they won't be changed.

This card appears every time you change the interface: even when the conversation's confirmation mode is "Auto-run", and the card has no "run automatically" option.

<!-- shot: ui-config-card | The layout comparison card in a conversation: "Now · Sidebar" on the left, "After · Sidebar" on the right, the Added / Moved / Removed legend, "Only affects you" and "Apply" at the bottom -->

## What Kumi does and what you do

| Kumi does | You do |
|---|---|
| Understands what you want to put where, and what to remove | Say one sentence |
| Shows a comparison card: how it looks now and after the change, marking what's added, moved and removed | Take a look and click **Apply** |
| Takes effect on the spot, briefly highlighting newly added items; shows "Layout updated" with **Undo** | If you're not happy, **Undo** |
| When you ask to change something that can't be changed, explains why and makes the other changes as usual | — |

## Step by step: manage layouts in the Library

1. Open **Workspace → Library** and find assets of type **Layout**: your own layout and the team default layout.
2. **Version** tab: each change keeps a version, labeled with what was done (for example "Added "Automations" to the sidebar", "Undid the last change", "Restored team default"); changes made from a conversation are marked "From conversation".
   - Click **Compare** to see how that version differs from the current one; **Hide comparison** to collapse it.
   - Click **Go back to this** to return to that version; you'll see "Went back to v2", with **Undo**.
   - Your layout also has **Reset to default**: discards your own changes and returns to the team default.
3. **Content** tab: change the sidebar and Home directly in a form; after saving you'll see "Layout saved".
4. To have a colleague set up like you: **Share** your layout with them in the Library. When they open it they see "Want the same setup?" and click **Use this layout**; the confirmation dialog compares "Yours now / After". Once used, their changes are replaced with yours, and from then on each changes their own; they can also undo.

## Sections of "Today" on Home

| Section | When it appears | Can it be removed |
|---|---|---|
| Connections to re-authorize | When a platform authorization expires and data can't be fetched | No, it can only be reordered |
| Featured product stock | When a featured product your team recorded is out of stock or running low | Yes |
| Rule alerts | When an automated rule you created or that alerts you fired in the last 24 hours | Yes |
| Waiting on you | When something needs your call, it always shows as the top line of "Today", "Decisions waiting on you: N · Most urgent: …", which opens "Waiting for you" | No |
| Goal progress | When goals and KPIs are behind, over, or met | Yes |
| Metric changes | When a key metric yesterday differs clearly from its 7-day average | Yes |

For how the content of each section is produced, see [Home "Today"](/en/today/today/).

## What can't be changed

Layout configuration only governs "what you see first and where it goes", not "whether you can see the things that need your decision". None of the following can be changed, however you phrase it:

- **New conversation**, **Waiting for you** (the item that appears in the sidebar when something needs your call, and opens the "Waiting for you" page), the conversation list, the **Workspace** entry, the account row;
- Confirmation cards, permission and security notices;
- **Waiting on you** and **Connections to re-authorize** in "Today" on Home can't be removed: confirmations and authorizations are checkpoints people must see. "Waiting on you" is always the top line; **Connections to re-authorize** can be reordered.

If you say "Remove waiting for you", Kumi explains that this item can't be removed, and makes the other changes in the same sentence as usual.

## What each option means

| Option | Meaning | Who it affects | Can it be undone |
|---|---|---|---|
| Change my layout | Add, move or remove on top of the team default | Only you | Yes, **Undo** or **Go back to this** |
| Change the team default (owner) | Changes everyone's starting point | Everyone; members' own changes are kept | Yes |
| Reset to default | Discards all your own changes | Only you | Yes, **Undo** |
| Use this layout | Copies a colleague's changes as your own | Only you | Yes, **Undo** |

## What you'll see when it's done

- The shortcuts and apps you brought up appear below "Waiting for you" in the sidebar, with newly added ones briefly highlighted.
- "Today" on Home shows sections in the order you set.
- Your "Layout" in the Library has one more version.

## Common situations and limits

- **Up to 6 items in the sidebar**: more is rejected; remove one first.
- **A referenced app can no longer be opened** (deleted, disabled or no longer shared with you), or the team default changed: those items in your layout no longer apply, and Kumi tells you once, ""…" in your layout no longer applies: the team default changed, or the app can't be opened", with **Take a look**. Your other changes are kept.
- **Changing the team default**: when a non-owner says "change the team default", they're told "Only the workspace owner can change the team default layout. You can change your own."
- **Can't undo**: if the layout has been changed again since, undo fails, and you're prompted to go back to a version in "Layout" in the Library.
- **Someone else's layout**: you can only "Use this layout"; you can't change it directly.

## If something goes wrong

- **"Couldn't load the layout: …"**: loading failed when opening a layout in the Library; click **Retry**.
- **"Couldn't undo: …"**: most likely the layout has been changed again since, so that change can't be undone; go to "Layout" in the Library and **Go back to this**.
- **An app in the sidebar won't open**: the app was disabled or is no longer shared with you. See [Troubleshooting apps and skills](/en/troubleshoot/apps-skills/).
- **Changing the team default is rejected**: only the owner can change it. See [Can't see or can't edit](/en/troubleshoot/access/).

## Related articles

- [Home "Today"](/en/today/today/)
- [Open, install, authorize and pin apps](/en/apps/use-install/)
- [Library: folders, search, preview, versions, Trash](/en/assets/library/)
- [Getting to know Kumi: the sidebar, the Workspace menu, ⌘K search](/en/start/interface/)

## Related ideas

- [Everything is an asset](/en/philosophy/everything-is-an-asset/)
- [You say it, Kumi builds it](/en/philosophy/say-it/)
