---
title: Public links and the app publishing switch
description: In "Workspace settings → Sharing", the owner decides whether public links are allowed; in "Workspace settings → App publishing", whether apps Kumi builds can be published. Both are off by default.
type: how-to
audience: human
assets: [file, app]
capabilities: [T08]
philosophy: [your-permissions, one-gate]
roles: [owner]
verified: 2026-10-25@fff2ba85
---

This page covers two workspace-level master switches. **Allow public links**: when on, the team can send a page or file to people outside Kumi with a public link, for example sending the "Black Friday review" page to an agency, who can view it read-only without signing in. **Enable app publishing**: when on, apps Kumi builds (such as an ad dashboard) can be published, getting an address that can be shared and embedded in your website.

Why should the owner control these switches for everyone? Public links and published apps both let content leave the workspace's permission boundary, which makes them "things with consequences". Sharing within the workspace (workspace links, per-person grants) is always available and stays inside the team; as soon as something goes outside, the owner first has to allow it here, and every publish after that still needs confirmation (see [Everything with consequences goes through the same gate](/en/philosophy/one-gate/)). By the end of this page you'll know what turning each switch on or off affects, and what happens to links and apps already sent out.

:::note[Before you start]
- **Who can do this**: the workspace owner. Other roles can't see the **Sharing** and **App publishing** sections.
- **Where**: account menu → **Workspace settings** → **Sharing** / **App publishing**.
- **Default**: both switches are off by default.
- **Prerequisites**: app publishing must be enabled on the platform; creating apps also needs the execution service enabled (see "Execution service" under **Data & storage**).
:::

## The fastest way

Both switches can only be toggled by the owner on the settings page; Kumi won't turn them on for you. You can ask Kumi how best to share:

> I want our agency to see the Black Friday review page. They don't have a Kumi account. What's the safest way to send it?

> If I turn off public links, can the links I already sent still be opened?

> The ad dashboard is done. How do I publish it for the whole team? What do I need to turn on first?

## What Kumi does and what you do

| Kumi does | You (the owner) do |
|---|---|
| Tells you before switching how many active public links will be affected | Decide whether to turn it on or off |
| When public links are turned off, existing links stop opening immediately; when turned back on, unexpired ones come back automatically | Only share content that can be public |
| Asks a person to confirm before every app publish | Decide whether to enable app publishing |
| Records every switch in the audit log ("Changed sharing settings", "Changed app publishing settings") | Check the audit log when needed |

## Turn public links on or off

1. Go to **Workspace settings → Sharing**. The page explains: members can share assets with links. Workspace links only work for members of this workspace and are always available; public links have to be turned on here.
2. Turn on **Allow public links**.
3. Read the confirmation dialog "Allow public links?": once on, people with "Can manage" on an asset can create a public link for it (only content that can be viewed on its own, such as pages and files, can be made public), and anyone who knows the link can view it without signing in.
4. Click **Allow public links**. You'll see "Public links allowed".

Turning it off also asks for confirmation first. The confirmation dialog says "The N existing public links will stop working immediately and visitors will see "Invalid link". Links that haven't expired come back if you turn this on again." Click **Turn off public links**. Below the switch it always shows "There are N active public links."

For creating a public link for a specific page, choosing its expiry and revoking it, see [Sharing and permissions](/en/assets/share-permissions/).

## Turn app publishing on or off

1. Go to **Workspace settings → App publishing**. The page explains: publish apps Kumi builds and get an address that can be shared and embedded in your website.
2. Turn on **Enable app publishing**. Once on, apps Kumi builds can be published (you confirm every time), and pages in the Library can also be published directly. You'll see "App publishing is on".
3. Turning it off asks for confirmation first, "Turn off app publishing?": once off, neither Kumi nor members can publish new apps or update published ones; apps already published stay online, and you can disable them one by one in the Library if needed. Click **Turn off app publishing**.

## What each option means

| Switch | When on | When off | Default | Can it be undone |
|---|---|---|---|---|
| **Allow public links** | People with "Can manage" on an asset can create public links for pages and files, and anyone with the link can view it read-only without signing in | All public links temporarily stop opening, and visitors see "This link is invalid or has expired"; members can no longer create public links | Off | Yes: once turned back on, unexpired links come back |
| **Enable app publishing** | Apps can be published (confirmed each time), and pages in the Library can be published directly; anyone with the address can open the page itself | New apps can't be published and published apps can't be updated; published ones stay online | Off | Yes: turn it back on to keep publishing |

Two things to keep apart:

- **Workspace links aren't affected by "Allow public links"**: they only work for workspace members and are always available.
- **Being able to "open" a published app doesn't mean being able to "use the data"**: anyone who knows the address can open the page itself, but calling agents and reading or writing data still require signing in and authorization. For who can use an app and how permissions are granted, see [App settings](/en/apps/app-settings/).

## What you'll see when it's done

- The Sharing page: the switch status, and "There are N active public links."
- The App publishing page: the switch status. When the platform hasn't enabled it yet, it only says "App publishing isn't available yet. Contact your platform administrator.", with no switch.
- The public link option appears (or no longer appears) in an asset's sharing panel; an app's publish button becomes available (or unavailable).

## Common situations and limits

- **Only content that can be viewed on its own, such as pages and files, can be made public** (messages saved to the Library count too): conversations, ontologies and apps don't use public links.
- **Turning off public links isn't revoking**: links are only temporarily disabled, and unexpired ones come back when turned on again. To void a particular link permanently, revoke it in that asset's sharing panel.
- **When the execution service isn't enabled**: even with app publishing on, you'll see "Apps can't be built yet: the platform hasn't enabled the execution service. Contact your platform admin."
- **The publishing setup says isolation is incomplete**: if the page shows "With the current publishing setup, apps aren't fully isolated from each other…", ask the platform administrator to switch to a separate domain for each app before using it for real.

## If something goes wrong

If someone opening a link sees "This link is invalid or has expired", see [Can't see, can't edit, invite link expired, sign-in problems](/en/troubleshoot/access/); if an app can't be published or opened, see [Apps can't be built or opened, skill script errors, missing environment variables](/en/troubleshoot/apps-skills/).

## Related articles

- [Sharing and permissions](/en/assets/share-permissions/)
- [App settings](/en/apps/app-settings/)
- [Roles and permissions at a glance](/en/team/roles/)
- [Data security and privacy](/en/account/privacy-security/)
- Related ideas: [Everything with consequences goes through the same gate](/en/philosophy/one-gate/), [One Kumi, acting with your permissions](/en/philosophy/your-permissions/)
