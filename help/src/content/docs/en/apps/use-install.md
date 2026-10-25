---
title: Open, install, authorize and pin apps
description: Find apps your colleagues shared or apps from the store in All apps, confirm what an app can do the first time you open it, and pin it to the "Workspace" menu or put it right on Home, under "Today". Apps can also be used right inside conversations.
type: how-to
audience: human
assets: [app]
capabilities: [P01, P04, P06]
philosophy: [your-permissions, one-gate]
roles: [owner, editor, member, viewer]
plans: [free, starter, pro, enterprise]
verified: 2026-10-25@7bc02030
---

By the end of this article, the "Silver-Gray Runner big-sale dashboard" a colleague shared with you sits on your Home, under "Today": every time you open Kumi you see it running, the numbers inside are fetched with your own permissions, and when you need to pause a campaign, a confirmation card still comes up first. If you'd rather not use space on Home, you can just pin it to the "Workspace" menu instead.

An app is an asset a colleague built for the team to share, but it shouldn't let anyone exceed their permissions. So the first time each person opens an app, they first see clearly what it will do as them (read the ontology, read assets, store data, which agent answers), and it only counts once they click. Any item can be revoked later at any time (see [One Kumi, acting with your permissions](/en/philosophy/your-permissions/)). Any operation in an app that changes external systems or data goes through the same confirmation card as in a Kumi conversation (see [Everything with consequences goes through the same gate](/en/philosophy/one-gate/)).

:::note[Before you start]
- **Who can do this**: every role in the workspace can open apps shared with them. Operations such as writing shared data or running ontology actions also depend on your own role and permissions.
- **What you need**: the app has been shared with you (with everyone in the workspace, or with you specifically), or it's an app in the app store.
:::

## The fastest way: tell Kumi in one sentence

> Open the big-sale dashboard.

> Is there an app for looking at each region's stock requests?

> Where's the weekly report generator a colleague built last week? Open it for me.

Kumi searches the apps you can see and writes the results as clickable links. You can also press **⌘K** and type the app's name to open it directly.

## Install an app step by step

1. Click **Workspace** at the bottom of the sidebar, then **All apps**, and switch to the **Explore** tab. It has two sections: **App store** (published on the platform) and **Shared in this workspace** (shared by colleagues).
2. To learn more first, click **Details** on the card: you'll see the author, version, how many people use it, a description and **Permissions it needs**.
3. Click **Install** to go to the authorization page.
4. Read the authorization page, for example each permission listed under "This app will, as you:". An app that's just a page says "This app is just a page. It won't do anything on your behalf."
5. If the app needs agents, choose an agent for each item under "Choose agents for the app" (Kumi is listed first). You can only continue once every item has one.
6. **Pin** is optional; once pinned, it appears in the "Workspace" menu.
7. Click **Install and open**.

<!-- shot: app-consent | The app authorization page: author and version, the "This app will, as you:" permission list, Choose agents for the app, Pin, Install and open -->

## What Kumi does and what you do

| Kumi does | You do |
|---|---|
| Lists every capability the app uses, and marks what a new version additionally requests | Read through it and decide whether to install |
| Runs the app as you: data you can't see, the app can't see either | — |
| Shows a confirmation card when the app wants to write data or run an action | Click **Allow**, edit it, or **Deny** |
| Asks you first when the app wants to open an external link | Decide whether to open it |
| When the app lacks a permission, shows the next step above the app | Click **Grant and reload**, or contact the author |

## What each item on the authorization page means

| What you'll see | Meaning | Can it be revoked |
|---|---|---|
| This app will, as you: … | When the app calls Kumi's capabilities it uses your permissions, never going beyond what you can already do | Yes, item by item under "What it can do" in the app settings |
| Read the ontology "…" (metrics, objects) | The app fetches numbers using the ontology's definitions, so its numbers match Kumi's answers | Yes |
| Run the ontology action "Pause campaign" (asks you to confirm every time) | The app can start this action, but you confirm every time | Yes |
| Choose agents for the app | The app talks to this agent as you, using its model and tools, which incurs the corresponding model costs | To switch agents: uninstall, then install again |
| It also provides N tools for agents | After installing, choose which agents can use them under "Permissions" | Yes, untick at any time |
| Tools can access: … | External websites the app's tools can access | Changes with the app version; when it changes, you're asked to confirm again |
| Pin | Appears under "Pinned apps" in the "Workspace" menu | Yes, **Unpin** |

At the bottom of the authorization page it says: "The app can't access any of your secrets. Agent actions that need approval will still ask you in Kumi."

## Open, pin and uninstall

- **Open**: **Pinned apps** in the "Workspace" menu (lists up to 3, in pinned order), **All apps → Installed**, ⌘K, or ask Kumi to "open …".
- **Pin / Unpin**: on the app page, click **⋯ → Pin** at the end of the "Workspace" row. You'll see "Pinned. Find it in the Workspace menu", with **Undo**.
- **Add to Home / Remove from Home**: on the app page, click **⋯ → Add to Home** at the end of the "Workspace" row. The app then runs right on Home, under "Today" (the card is about half a screen tall and scrolls inside). You'll see "Added "big-sale dashboard" to Home", with **Undo**. You can add up to 2; when Home is full you'll see "Home holds up to 2 dashboards. Remove one first." This only changes your own layout. The card header on Home has **Open** (goes to the app page) and **⋯ → Remove from Home**. If the app needs you to authorize it first, the card on Home says "Finish authorizing this dashboard in the app first, then you can see it right here on Home." with **Open the app to authorize**.
- **Put it in the sidebar**: besides the "Workspace" menu, you can tell Kumi "Put the big-sale dashboard in the sidebar". See [The interface is an asset too](/en/ui/ui-config/).
- **Open in a new window**: **⋯ → Open in a new window**.
- **Uninstall**: click **Uninstall** under **⋯ → App permissions** (or "More" in the app settings). The confirmation dialog says "It will be removed from your sidebar, and the permissions, agent attachments and tool settings you gave it are cleared. Your data in the app is kept; reinstalling asks for permission again."

## Apps in conversations

Apps can provide tools. Once you tick an agent under "Tools for agents", that agent can call these tools when you talk with it, and the tool's interface is embedded right in the answer:

- The card's top-right corner has **Open in side panel** (opens it in the right-hand panel, which has **Back to conversation**) and **Open on app page**.
- Within one conversation, only the latest result of the same tool loads automatically; earlier ones show a one-line summary and **Open here**.
- When an app wants to put text in the message box, you'll see ""App name" put some text in the message box. Review it before sending", and you decide whether to send it.
- When an app wants to open an external link, "Open external link?" pops up with the address, and it only opens when you click **Open**.
- When an app wants to run something that changes data or sends something out, "Approval needed: …" pops up, and you can **Edit directly**, **Deny** or **Allow**.

## What you'll see when it's done

- The app opens filling the content area; the "Workspace" row shows "Workspace · app name".
- Once pinned, it appears in the "Workspace" menu; once added to Home, a card running it appears on Home, under "Today".
- In All apps, its card button changes from **Install** to **Open**.

## Common situations and limits

- **A new version requests new permissions**: the next time you open it, you first go back to the authorization page, titled "The new version requests new permissions", with items you've already authorized marked "(granted)". Click **Confirm and open**. Until you confirm, the new permissions don't take effect.
- **The agent you chose before was deleted**: the authorization page says "Choose an agent for the app again (the previous one is no longer available)".
- **The author disabled the app**: the card and menu show "Disabled", and opening it says "The author has disabled this app for now; you can use it again once it's back." or "Your installation and data are still here. You can keep using the app once it's back." You can **Uninstall** it.
- **The author stopped sharing it with you**: it's marked "The app is no longer shared", and your data in the app is kept.
- **Embedded in another website**: anyone who knows the address can open the page itself, but reading and writing data, calling agents and the like only work when it's opened in Kumi. Embedded elsewhere, it shows "Not connected to Kumi".

## If something goes wrong

- Won't open, says a permission is missing, "App not found": see [Troubleshooting apps and skills](/en/troubleshoot/apps-skills/).

## Related articles

- [Apps: turn analysis into tools your team uses every day](/en/apps/what-are-apps/)
- [App settings: who can use it, permissions, embedding, address, templates, disabling](/en/apps/app-settings/)
- [Confirmation cards and question cards](/en/ask/confirm-cards/)

## Related ideas

- [One Kumi, acting with your permissions](/en/philosophy/your-permissions/)
- [Everything with consequences goes through the same gate](/en/philosophy/one-gate/)
