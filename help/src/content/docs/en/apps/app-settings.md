---
title: "App settings: who can use it, permissions, embedding, address, templates, disabling"
description: In the app settings, rename the app and change its icon, decide who can use it, revoke permissions, tick tools for agents, go back to older versions, embed it in other websites, change its address, save it as a team template, and disable or delete it.
type: how-to
audience: human
assets: [app]
capabilities: [P05]
philosophy: [your-permissions, everything-is-an-asset]
roles: [owner, editor, member, viewer]
plans: [free, starter, pro, enterprise]
verified: 2026-10-25@fff2ba85
---

The app settings are an app's "management page": who can use it, what it can do as you, which versions it has, whether it can be embedded in the company portal, whether to save it as a template for colleagues to start from, and whether to disable it for now or delete it for good. It's all on this one page. For example, Zhou changes the "Silver-Gray Runner big-sale dashboard" from "Only me" to "Everyone in the workspace", then saves it as a "Big-sale dashboard template", so next month colleagues can start from it when building a new-product dashboard.

An app is an asset, and like any other asset it should have clear ownership, scope and lifecycle (see [Everything is an asset](/en/philosophy/everything-is-an-asset/)). This page brings all of that together and separates two kinds of settings: those the author manages (name, who can use it, disabling and deleting), and those each user manages for themselves (what this app can do for me, which of my agents can use its tools). The latter only affect you: if you revoke "read assets" for an app, others can still use it as before (see [One Kumi, acting with your permissions](/en/philosophy/your-permissions/)).

:::note[Before you start]
- **Who can do this**: everyone can open the app settings. Only the **author** can change the basics, who can use it, and disabling and deleting; going back to an older version, changing the address and saving as a team template require **being able to edit this app**; "What it can do" and "Tools for agents" are each user's own settings.
- **How to get here**: open the app and click **⋯ → App settings and permissions** at the end of the "Workspace" row in the sidebar (people who can use but not edit it see **App permissions**). **⋯ → Sharing and visibility** and **⋯ → Version history** jump straight to the matching section. Opening the app from the Library also brings you here.
:::

## The fastest way: tell Kumi in one sentence

> Change the big-sale dashboard's title to "Silver-Gray Runner · Singles' Day dashboard", and add a one-line description.

> Make the big-sale dashboard's region filter default to East China.

> Add an export-to-CSV button to the big-sale dashboard, including the campaign owner in the export.

For changes to content or the name, Kumi keeps improving the app in the conversation and shows a confirmation card before publishing (titled "Update existing app "…"", and "Renamed to "…" after publishing" when the name changes). Settings that affect other people or only yourself, such as sharing scope, permissions, disabling and deleting, are done on the app settings page, where each step shows you the impact before you confirm.

## What's on the page

The header shows the breadcrumb "app name ›" and "App settings", with **Open app** on the right, plus **Keep improving** for people who can edit.

<!-- shot: app-settings | The app settings page: Basics, Who can use it, What it can do, Version, More, Disable and delete, with the save bar at the bottom -->

### Basics

How it looks to everyone in the sidebar, All apps, and the app page.

1. Click the large icon to change it: **Icons** (line icon with a background color), **Emoji**, **Upload image** (PNG / JPEG / WebP), or **Use the app's own icon**.
2. Change the **Name** (1–80 characters). Renaming doesn't affect the address, data, or other people's pins. When the workspace already has an app with the same name, a reminder appears below the field, but it doesn't block you.
3. Change the **One-line summary** (up to 200 characters), shown in All apps and on app cards. Once changed, publishing new versions later won't overwrite it.
4. After making changes, "N unsaved changes" appears at the bottom of the page. Click **Save**, or **Undo** to discard.

### Who can use it

| Option | Meaning |
|---|---|
| **Only me** | Only you can open it |
| **Everyone in the workspace** | Appears in every member's "All apps", and each person decides whether to pin it |
| **Specific people** | Only the colleagues you choose can open it; use "Add teammate" to search by name or email |

Before widening, the confirmation dialog says "Every workspace member can find and open it in All apps; it runs with each person's own permissions.", and you can tick **Notify workspace members**. Before narrowing, it says "People outside the new range can no longer open it right away (pinned ones show "No longer shared"). Their data in the app is kept." When the app is in a folder, the folder's sharing applies to it too.

### What it can do

Each capability this app uses when opened, followed by your status: **Allowed**, **Revoked** or **Not allowed yet**. Clicking **Revoke** takes effect immediately, showing "Revoked "…": the app will be refused when it uses this", with **Undo**; click **Allow** to restore it. These only affect you. For an app you haven't opened yet, it says "you'll be asked to confirm these the first time."

When the app provides tools, **Tools for agents** appears below: each tool is listed (write operations are marked "Needs your approval"), and you tick under "Which agents can use these tools". This only applies to you: when someone else uses the same agent, they have to tick it in their own settings too. Ticks are saved immediately.

### Version

Each publish keeps a version. People who can edit can **Go back to this version**. See [Keep improving apps, versions and rollback](/en/apps/iterate-versions/).

Below it is **Embed on other sites** (collapsed by default): **Copy embed code** and **Copy link**, plus **Change address…** for people who can edit.

### More

- **Save as team template** (for people who can edit, when source code is available): fill in the **Template name** and "Description (what it's good for, how to adapt it)". Once saved, members can start from it under **Team templates** in "Create from template or asset…"; the original app isn't affected.
- **Uninstall** (for people who installed it): only affects you.

### Disable and delete (visible to the author only)

- **Disable**: the confirmation dialog says "Within about 1–2 minutes the address stops working, and nobody (including people who pinned it) can use it for now. Data, installs, and versions are kept; you can re-enable it anytime." After disabling, the same spot becomes **Re-enable**, which brings back the original address and the same version.
- **Delete app**: the confirmation dialog lists what will be deleted with it and can't be recovered: N people's installs, the N data tables in the app (everyone's app data), all versions and the address. If it was listed in the store, the store copy isn't affected.

## What each option means

| Option | Default | What changes if you change it | Can it be undone |
|---|---|---|---|
| Name / summary / icon | Chosen by Kumi when publishing | Everyone sees the change | Yes, change it back |
| Who can use it | Only me | People outside the scope can't open it right away | Yes, widen it again |
| Revoke a permission | Allowed | The app is refused when it uses this again, and a notice at the top of the page says what's missing | Yes: **Allow**, or **Grant and reload** on the notice |
| Tools for agents | Unticked | Ticked agents can call them in your conversations | Yes, untick |
| Change address | The ID chosen when publishing | The old address stops working immediately, and bookmarked or embedded old links won't open; the display name, versions, sharing and installs don't change | You can change it again, but old links won't come back |
| Disable | — | Nobody can open it for now | Yes, **Re-enable** |
| Delete | — | Installs, data tables and versions are deleted together | No |

**Address rules**: use 2–40 lowercase letters, numbers, and hyphens, starting with a letter or number. The URL ID is separate from the display name.

## What you'll see when it's done

- After saving: "App settings saved".
- After sharing with the workspace, the header says "Shared to workspace", and colleagues can see it under **Shared in this workspace** in "All apps → Explore".
- After disabling, the top of the page says "App disabled: nobody can open it for now. Data, installs, and versions are kept."

## Common situations and limits

- **Embedded pages are public**: once embedded in another website, anyone with the address can open the page itself (no sign-in needed, and not limited by "Who can use it"); reading and writing data and calling agents only work when it's opened in Kumi. Don't embed apps you don't want public.
- **The workspace turned off "App publishing"**: apps already published stay online, but new apps can't be published and existing ones can't be updated; disable them one by one if needed. See [Public links and the app publishing switch](/en/team/sharing-publish/).
- **Editing in two places at once**: if the app was changed elsewhere when you save, the save bar offers **Reload**.
- **Leaving with unsaved changes**: you're asked first, and once you confirm, those changes aren't saved.

## If something goes wrong

- Settings won't open, or it says "App not found": see [Troubleshooting apps and skills](/en/troubleshoot/apps-skills/).
- Can't see the "Who can use it" options: only the author can change them. See [Can't see or can't edit](/en/troubleshoot/access/).

## Related articles

- [Open, install, authorize and pin apps](/en/apps/use-install/)
- [Keep improving apps, versions and rollback](/en/apps/iterate-versions/)
- [Sharing and permissions](/en/assets/share-permissions/)

## Related ideas

- [One Kumi, acting with your permissions](/en/philosophy/your-permissions/)
- [Everything is an asset](/en/philosophy/everything-is-an-asset/)
