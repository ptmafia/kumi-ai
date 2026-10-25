---
title: Transfer ownership and hand over when a member leaves
description: Hand an asset or a whole folder to a colleague. When a member leaves the workspace, hand over everything in their name to one recipient in one go, with clear rules for what happens to their conversations, personal memory and API keys.
type: how-to
audience: human
assets: [file, app, agent, skill, connection, automation]
capabilities: [L08]
philosophy: [your-permissions, everything-is-an-asset]
roles: [owner, editor]
verified: 2026-10-25@fff2ba85
---

Transferring ownership means handing responsibility for an asset to someone else: the new Owner can manage, share and delete it, and the original Owner keeps edit permission by default. For example, Zhou is moving to the brand team, so Zhou transfers the "Promotion review" folder, along with the dozen or so reviews Zhou made in it and the "My campaigns" dashboard app, to Kobayashi, who is taking over paid media. Afterwards Kobayashi gets the notification "Zhou transferred "Promotion review" and 14 items in it to you." Zhou can still edit, but sharing and deleting are now Kobayashi's call. When a member leaves the workspace, the workspace Owner removes them and, at the same time, hands over everything in their name to one recipient in one go.

Assets need someone responsible for them so the team's accumulated work doesn't break off when people change roles: definitions, rules, apps and past conclusions all stay with the team (see [Everything is an asset](/en/philosophy/everything-is-an-asset/)). At the same time, transfers follow "acting with your permissions": the workspace Owner can transfer team assets on someone else's behalf, but can't use a transfer to see or take someone's private content (see [One Kumi, acting with your permissions](/en/philosophy/your-permissions/)). After reading this, you'll be able to hand assets to the right person, and know, when a member leaves, what gets transferred and what stays or is deleted.

:::note[Before you start]
- **Who can transfer**: the asset's Owner; the workspace Owner can transfer on someone else's behalf (but not to themselves). The Member role doesn't see the transfer option. API keys can't have their ownership transferred.
- **Recipients**: must be someone in this workspace with the Owner or Editor role. Members and Viewers can't receive, because those roles can't manage configuration assets.
- **What can't be transferred**: layouts (one per person, one for the team) and personal agent memory.
- **Removing members**: only the workspace Owner can do it; see [Manage members](/en/team/members-manage/).
:::

## First, to be clear: you do transfers yourself

Transferring ownership and removing members are done by clicking through the interface; Kumi won't transfer assets for you.

## What you do, and what happens

| What you do | What happens |
|---|---|
| Transfer an asset to Kobayashi | Kobayashi becomes the Owner and gets a notification; you keep "Can edit" by default |
| Transfer a folder with "Also transfer items I own in this folder" ticked | The folder and the items you own in it are transferred together; items owned by others aren't touched |
| The workspace Owner transfers on a member's behalf | The original Owner keeps "Can edit"; the member's private content can't be transferred this way |
| Remove a member | Everything in their name is handed over to the recipient, and they no longer keep access |

## Transfer an asset step by step

1. Open the asset and click **⋯ (Asset actions) → Transfer ownership…** in the header, or choose **Transfer ownership…** from the row menu in the Library.
2. In the "Transfer ownership" dialog, choose a member as **New owner**. If nobody can receive it, it says "No members can receive it. The recipient must be an owner or editor."; the workspace Owner sees **Invite member** next to it, and everyone else sees "Ask the workspace owner to invite someone or change a role."
3. If you're the Owner yourself, choose whether to **Keep my edit access** (ticked by default). When the workspace Owner transfers on someone else's behalf, this option isn't there, and the original Owner always keeps edit permission.
4. When transferring a folder, choose whether to **Also transfer items I own in this folder** (when transferring on someone else's behalf: "Also transfer items the current owner owns in this folder"), unticked by default: "If unticked, only the folder itself is transferred; its contents stay with the original owner."
5. Click **Transfer**. You'll see "Ownership transferred," with "Transferred "Promotion review" to Kobayashi" underneath.

<!-- shot: transfer-dialog | Transferring the "Promotion review" folder: Kobayashi chosen as new owner, with the two checkboxes -->

## What each option means

| Option | Default | What it means | Can you undo it? |
|---|---|---|---|
| New owner | None; required | The person who takes over managing, sharing and deleting | The new Owner can transfer it back to you |
| Keep my edit access | Ticked | You stay at "Can edit" after the transfer; unticked, you no longer have individual permission on it (you may still see it through a folder or workspace member permissions) | The new Owner can give you permission again in the sharing settings |
| Also transfer items I own in this folder | Unticked | When ticked, every asset of yours in the folder is transferred with it; others' items aren't touched | Same as above |

## Handing over when a member leaves (workspace Owner)

1. Open **Workspace settings → Members** and click the remove button on the row of the person to remove (screen reader name "Remove Zhou").
2. The confirmation dialog "Remove member "Zhou"?" first counts ("Counting this member's assets…"), then spells out:
   - "Zhou owns 23 assets (including Trash). They'll all be transferred to the recipient, and this member will lose access to them:" listed by type below, asking you to **Choose a recipient…** (Owners or Editors only).
   - "Their 6 conversations will be archived instead of transferred. Once archived, no one can see them."
   - "Their personal agent memories will be deleted, not transferred."
   - "The 1 API key they created will be revoked, and external systems using it will stop working immediately." (worded in the plural when there are several)
   - If they have a conversation running: "They have 1 conversation running. Consider waiting until it finishes before removing them."
3. Click **Remove**. They immediately lose access to this workspace; to restore it, you can invite the same email address again.
4. The recipient gets the notification "Director Wang handed over 23 assets from Zhou to you" (Director Wang being the workspace Owner who did the removal).

During handover, permissions others granted to the departing member and share links they created are revoked; permissions they granted to others on these assets stay with the assets, and the recipient can adjust them. Conversations running in their name are stopped.

The "owns N assets" count above doesn't include conversations or personal memory: conversations are archived and stay in the departing member's name, and personal memory is deleted.

## What you'll see when it's done

- After transferring an asset, the "Owner" for that row in the Library becomes the new Owner; if you kept edit permission, "My access" says "Can edit."
- The new Owner gets the notification "Zhou transferred ownership of "Silver-gray running shoe weekly report" to you" (for a folder with its contents: "transferred "…" and N items in it to you"), and can find it under "Mine" in the Library.
- After a member is removed, they're no longer in the member list; the recipient gets a handover notification, and those assets appear under "Mine" in their Library.

## What happens to automations and automated rules

Automations and automated rules both run as a person, with that person's permissions at the time, and they're handled differently when the creator leaves:

| | After the creator leaves | How to resume |
|---|---|---|
| Automations | Paused, with "The creator has left the workspace, so the automation is paused" | Someone who can manage it clicks **Resume**, after which it runs as the person who resumed it ("The creator has left the workspace. When someone who manages this automation resumes it, it runs as them"). A member's private automation must first be taken over with **Take over**; before taking over, you can't see what each run does |
| Automated rules | Paused, with "The creator has left the workspace, so the rule was paused. Anyone who can edit this ontology can take it over," and the ontology's Owner is notified | Someone who can edit this ontology must take it over before it can resume; resuming without taking over says "The creator has left the workspace. Take it over to resume" |

For details, see [Manage automations](/en/today/manage-automations/).

## Common situations and limits

| What you see | Why | What to do |
|---|---|---|
| "Transfer ownership…" is unavailable in the menu, with "No members can receive it (owners or editors)" | There are no other Owners or Editors in the workspace | Ask the workspace Owner to invite an Editor or change a role |
| "The recipient already has apps with these names: …. Rename them before transferring" | Apps are identified by "author + name," and the recipient already has an app with the same name | Rename one of the apps first |
| "A member's private content can only be transferred by its author. When a member leaves the workspace, hand it over when removing them" | The workspace Owner tried to transfer a member's private content on their behalf | Ask the author to transfer it, or hand it over when removing the member |
| "You can't transfer someone else's asset to yourself" | The workspace Owner chose themselves when transferring on someone's behalf | Choose a different recipient; to take it over, ask the original Owner to transfer it to you |
| "This member still owns 23 assets. Choose who receives them first" | No recipient was chosen when removing the member | Choose a recipient |
| "Personal agent memories can't be transferred" | Personal memory belongs only to its person | No transfer needed |

## If something goes wrong

If you can't see or edit something after a transfer, see [Can't see, can't edit, invite link not working, sign-in problems](/en/troubleshoot/access/); if an automation was paused, see [Automations didn't run, rules didn't alert, paused](/en/troubleshoot/automations/).

## Related articles

- [Sharing and permissions](/en/assets/share-permissions/)
- [Manage members](/en/team/members-manage/)
- [Roles and permissions](/en/team/roles/)
- [The Library: find, organize, preview, restore](/en/assets/library/)
