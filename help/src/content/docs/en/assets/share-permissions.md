---
title: "Sharing and permissions: Can view / Can edit / Can manage, folder inheritance, links"
description: Share assets with workspace members or specific people as Can view, Can edit or Can manage. Assets in a folder follow the folder's sharing. When needed, create a workspace link or a public link, and revoke it at any time.
type: how-to
audience: human
assets: [file, conversation, app, agent]
capabilities: [L06, L07, T08]
philosophy: [your-permissions, everything-is-an-asset]
roles: [owner, editor, member]
verified: 2026-10-25@fff2ba85
---

Sharing decides who can see an asset and who can change it. Every asset has two layers of settings: how open it is to all workspace members (not visible, Can view, Can edit), and permissions for specific people (Can view, Can edit, Can manage); assets in a folder also follow the folder's sharing. On top of that you can create links: workspace links open for members, and public links let people view read-only without signing in. For example, Zhou sets the "Promotion review" folder to "All workspace members can view," then gives the brand manager "Can edit" individually. Every new review put in the folder automatically follows this setting, so nothing has to be shared one by one.

Sharing rules and Kumi's permissions are one and the same: Kumi acts with your permissions, so assets you can't see can't be read by Kumi in your conversations either (see [One Kumi, acting with your permissions](/en/philosophy/your-permissions/)). So sharing doesn't just let colleagues see something; it also decides whether Kumi can use that asset as context when colleagues ask it questions. Assets share one set of permissions, folder inheritance and links, so once you've learned it, it works the same for pages, files, conversations, apps and agents (see [Everything is an asset](/en/philosophy/everything-is-an-asset/)). After reading this, you'll be able to share any asset with the right people, and know exactly who gains or loses access with each change.

:::note[Before you start]
- **Who can change sharing**: the asset's Owner, and people with "Can manage" on it. The workspace Owner can also manage the team's configuration (agents, skills, connections, ontologies) and non-private content, but can't see other people's private content.
- **Viewers**: whatever permission is shared with them, people with the Viewer role can at most view. Members can at most use configuration such as agents, skills and integrations.
- **Public links**: require the workspace Owner to turn on "Allow public links" under **Workspace settings → Sharing**, and only pages, files and saved messages can have public links.
:::

## The fastest way

Sharing is something you click yourself: Kumi won't change sharing settings for you. Open the asset and click **Share** in the header (in a conversation it's **⋯ → Share conversation…** at the top right; in the Library it's **Share…** in the row menu), then make changes in "Sharing settings."

## What you do, and how it affects Kumi

| What you do | Effect | Effect on Kumi |
|---|---|---|
| Set an asset so workspace members can view it | Every member can see it in the Library | Kumi can read it when any member asks |
| Share it with someone individually | Only that person gains permission | Kumi can read it in that person's conversations |
| Put it in a shared folder | It follows the folder's sharing | Same as above |
| Create a public link | People can view read-only without signing in | No effect on Kumi |

## Share with members, step by step

1. Open **Sharing settings**. At the top it says "This asset's owner and people with "Can manage" can change sharing (Can manage = change sharing, transfer, and delete).," with the asset name below. Note: in practice, only the asset's Owner and the workspace Owner can transfer ownership; others with "Can manage" can change sharing and delete, but can't transfer.
2. On the **Members** tab ("Changes take effect after you click "Save"."), set "Workspace members":

   | Option | What it means |
   |---|---|
   | Only you and the members below | The default; other members can't see it |
   | All workspace members can view | Every member can view and download |
   | All workspace members can edit | Every member can change it |

   For apps the wording is "use / modify," and for agents "use / edit." When an app goes from not open to everyone to open to everyone, you can tick "Notify workspace members (in-app notification)," which is ticked by default.

3. Under "Specific members," click **Add a member…** to choose people. They get "Can view" by default; change it to "Can edit" or "Can manage" in the dropdown on the right. Click **×** to remove someone. The first row is the Owner and can't be changed.
4. Click **Save**, and you'll see "Sharing settings saved." The button is unavailable when nothing has changed; if you close with unsaved changes, it asks you first.

| Permission | What it allows |
|---|---|
| Can view | Open and download; @-reference it in a conversation |
| Can edit | Plus change the content, rename, change the description |
| Can manage | Plus change sharing settings and delete (transferring ownership can only be done by the asset's Owner and the workspace Owner) |

Effective permission = the highest of the workspace members' overall permission, the permission given to this person individually, and the permission given by parent folders, then capped by role:

- The Viewer role has at most "Can view" on any asset.
- The Member role has at most "Can view / Can use" on configuration such as agents, skills, MCP, integrations, model connections and ontologies, and can't change them, even ones in their own name.
- The workspace Owner has "Can manage" on the team's configuration and all content that isn't private; other people's private content (visible only to them and specified members) isn't visible to the workspace Owner either.

<!-- shot: share-dialog | The "Members" tab of the sharing settings dialog: the follows-folder note, the workspace members dropdown, and two specific members with their permissions -->

## How folders inherit

- A folder's sharing applies to everything in it, subfolders included.
- When an asset is in a folder, the sharing settings show a note at the top, for example "Follows the folder "Promotion review": Members can view," listing the people granted access on the folder below; click **Folder settings** to change the folder itself.
- On the asset you can only **open up more**, not narrow it below the folder ("The settings below can only open access further than the folder does, not narrow it."). In this case the first "Workspace members" option reads "Follow the folder (no extra access)."
- When you can't see a parent folder, it says "Follows its folder (you can't view that folder)," explaining "People granted access on parent folders you can't view are not listed."
- A folder's Owner has manage permission on everything in the folder.

**Permissions change when you move things.** When you **Move to…** in the Library, the dialog asks you to choose "Follows folder" ("Restore default sharing" when moving to the top level) or "Keep current sharing," and spells out the effect before you submit:

- "This narrows access: everyone in the workspace goes from "Can edit" to "Can view"." listing "2 people will lose access or get a lower permission: …," and the button becomes **Move (narrows access)**.
- "This widens access: everyone in the workspace goes from "Not visible" to "Can view"."

## Share with links

Switch to the **Links** tab ("Changes here take effect immediately: new links work right away and revoked links stop working right away. No need to save."):

1. Under "New link expires in," choose **Never expires**, **7 days**, **30 days** or **90 days**.
2. Click **Create workspace link**, or **Create public link** (only shown on pages, files and messages, and only when the workspace allows public links).
3. Before a public link is created, you're asked to confirm: "Anyone with this link can view "…" (read-only) without signing in or being a member of the workspace. To stop sharing it, click "Revoke" on the "Links" tab; the link stops working right away." Click **Create public link**.
4. Once created, the link is copied automatically ("Link created and copied") and listed under "Active links," showing "Expires …" or "Never expires," with copy and **Revoke** next to it.

| Link | Who can open it | After opening | After revoking |
|---|---|---|---|
| Workspace link | Members of this workspace | They keep "Can view" (for agents and apps, "Can use") | People who haven't opened it yet can't; people who already opened it keep their permission. To take it back, remove them on the "Members" tab |
| Public link | Anyone, without signing in | View this one piece of content, read-only | Can't be opened, immediately |

<!-- shot: public-link | A saved review message opened through a public link while signed out: read-only content and the Kumi logo -->

## Allow public links (workspace Owner)

1. Open **Workspace settings → Sharing**: "Members can share assets with links. Workspace links only work for members of this workspace and are always available; public links must be turned on here."
2. Turn on **Allow public links**. The confirmation dialog says "When on, people with "Can manage" on an asset can create a public link for it (only content that can be viewed on its own, like pages and files, can be public). Anyone with the link can view it without signing in, so only share content that can be public."
3. When you turn it off, the confirmation dialog says how many public links are currently active; they stop working immediately, and visitors see "Link not valid." When it's turned back on, links that haven't expired work again. While it's off, public links on assets say "Paused: the workspace turned off public links. It works again when they're turned back on."

When it's not turned on, the Links tab of the sharing settings says "Public links are turned off. A workspace owner can turn them on in "Workspace settings → Sharing".," with **Open settings** next to it for the Owner.

## What you'll see when it's done

- The Sharing column for that row in the Library says "Members can view," "Follows folder, also shared with 2 members," "Shared with 1 member" or "Members with the link"; with a public link, it says "Public link (anyone can view)" in a warning color.
- People it was shared with get an in-app notification and can find it under "Shared with me" in the Library.

## Common situations and limits

- **Conversations can't have public links**: conversations, apps and agents can only use workspace links or sharing with members.
- **Nobody else in the workspace**: the Members tab says "There are no other members in this workspace yet. Invite them in "Workspace settings → Members" to share with them."
- **Sharing a conversation includes referenced content**: the content of assets you @-referenced in the conversation has already been written into it, so anyone who can see the conversation can see it too.
- **Revoking a workspace link doesn't take back permissions already given**: to take them back, remove the person on the Members tab.
- **Links follow the person who created them**: if the person who created a link leaves the workspace, or no longer has "Can manage" on the asset (downgraded, access revoked, asset transferred away), the link stops working, and opening it says "This link is invalid or has expired."
- **Copy failed**: when the browser doesn't allow clipboard access, it says "Couldn't copy: the browser didn't allow clipboard access. Select the text and copy it manually." Select the address and copy it by hand.
- **All sharing actions are recorded in the audit log**, which the Owner can check.

## If something goes wrong

If colleagues can't open, see or change something, or a link isn't valid, see [Can't see, can't edit, invite link not working, sign-in problems](/en/troubleshoot/access/).

## Related articles

- [The Library: find, organize, preview, restore](/en/assets/library/)
- [Transfer ownership and hand over when a member leaves](/en/assets/transfer/)
- [Roles and permissions](/en/team/roles/)
- [Public links and the app publishing switch](/en/team/sharing-publish/)
