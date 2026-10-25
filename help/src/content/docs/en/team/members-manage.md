---
title: Change roles, remove members and hand over, transfer ownership
description: In "Workspace settings → Members", change a member's role, remove someone who's leaving and hand their assets to a recipient, and transfer ownership to someone else.
type: how-to
audience: human
assets: [automation, ontology, app, conversation]
capabilities: [T03]
philosophy: [your-permissions, everything-is-an-asset]
roles: [owner]
verified: 2026-10-25@fff2ba85
---

This page covers three things after members join: changing roles (for example promoting Ajie from Member to Editor so Ajie can build ontologies too), removing members (Kobayashi from the ads team is leaving, and the "Promotion review" ontology, the dashboard app and the Monday 10:00 review automation Kobayashi built need to go to whoever takes over), and transferring ownership (you're leaving the team and handing management over to your successor). Once done, permissions take effect immediately according to the new role, and everything owned by the person leaving is transferred in one go to the recipient you choose, with nothing lost.

Why is handover so strict? In Kumi, the ontologies, apps and automations one person builds are team assets, and scenarios run by combining these assets (see [Everything is an asset](/en/philosophy/everything-is-an-asset/)). When someone leaves, their assets can't disappear with them, nor keep running as the person who left. Kumi acts on "who started it, and whose permissions" (see [One Kumi, acting with your permissions](/en/philosophy/your-permissions/)), so when roles change or members are removed, the related API keys, automations and automated rules are adjusted accordingly.

:::note[Before you start]
- **Who can do this**: the workspace owner.
- **You can't do this to yourself**: you can't change your own role or remove yourself. To hand over your own ownership, use **Transfer ownership**.
- **Plans**: promoting a Member or Viewer to Editor or Owner takes 1 Editor seat; Free has only 1 Editor (including the owner).
:::

## The fastest way

All three can only be done by the owner clicking buttons in **Workspace settings → Members**; Kumi won't change roles or remove people for you. You can have Kumi help you take stock first:

> Kobayashi leaves next week. Which ontologies, apps and automations does Kobayashi own? Who should they go to?

> I want to promote Ajie to Editor. Will that cost more?

> I'm handing ownership to Manager Wang. What can I still do afterwards?

## What Kumi does and what you do

| Kumi does | You do |
|---|---|
| Before a role change, explains which permissions they'll gain or lose; on downgrade, API keys they created are downgraded too | Choose the new role and confirm |
| Before removal, counts the assets they own (including Trash), the API keys that will be revoked, and conversations that are running | Choose a recipient (an Owner or Editor) |
| Transfers the assets to the recipient in one go; archives their conversations; revokes their API keys and share links they created; stops running conversations they own | Wait for runs to finish before removing (you're warned when something is running) |
| Pauses automations and automated rules they created, and notifies people who can take over | Take over or delete them in the automations list |
| Writes every step to the audit log and notifies the people involved | Check the audit log when needed |

## Change a role

1. Go to **Workspace settings → Members** and click the role dropdown on their row (your own row only shows a label and can't be changed).
2. Choose the new role.
3. Read the impact in the confirmation dialog and click the confirm button (labeled according to the role you chose, such as **Change to Editor** or **Change to Member**). Once you see a message like "Changed X to Editor", it's in effect.

The confirmation dialog's explanation depends on the direction:

| Changing to | Key points in the confirmation dialog |
|---|---|
| Owner | They'll be able to manage members, model connections, API keys, and workspace settings, and view the audit log. You stay an owner; a workspace can have several owners |
| Editor (down from Owner) | They'll no longer be able to manage members, model connections, API keys, or workspace settings. Building and running aren't affected |
| Editor (up from Member or Viewer) | They'll be able to create ontologies and apps, connect data, and create and share assets |
| Member | They'll be able to ask Kumi, use the team's apps and save their own work, but not create or change ontologies, skills, connections, or other settings; when coming down from Editor, API keys they created are limited to use only |
| Viewer | They'll only be able to view what's shared with them, not run or change anything. Their assets stay with them, and API keys they created become read-only |

When promoting to Editor or Owner while Editor seats are full: workspaces paying automatically by card with an active subscription get the dialog "Change "X" to Editor and add 1 editor seat?", stating how much is charged for the rest of this period by remaining days and the new monthly total; click **Confirm and pay** to finish in one step. Otherwise, an upgrade dialog appears or you're asked to contact Kumi to add seats.

## Remove a member and hand over

1. Click the trash icon on their row (owner rows don't have it; change them to Editor first).
2. Wait for the confirmation dialog to finish counting ("Counting this member's assets…").
3. Read what's listed: how many assets they own and how many of each type; how many conversations will be archived; how many API keys will be revoked; whether any conversations are running.
4. If they own assets, choose an Owner or Editor in **Choose a recipient**. If there's nobody to choose, first invite an Editor or change a Member to Editor.
5. Click **Remove**.

On success you'll see something like "Member removed. 12 assets transferred to Kobayashi, 1 API key revoked, 8 conversations archived". The recipient receives a handover notification.

Where things go when someone is removed:

| Item | Where it goes |
|---|---|
| Ontologies, apps, pages, files, tables, skills, automations and other assets (including Trash) | All transferred to the recipient; the person leaving no longer keeps access |
| Their conversations | Archived, not transferred to the recipient; once archived, nobody can see them |
| Personal memories (their personal memories on each agent, plus "About you" and conversation summaries) | Deleted, not handed over |
| API keys they created | Revoked; external systems using them fail immediately |
| Share links they created | Revoked |
| Automations they created | Paused, with the assets transferred to the recipient; once someone who can manage it clicks **Take over** in the automations list, it runs as that person |
| Automated rules they created | Paused (reason: "The creator has left the workspace"), and the ontology's owner is notified; they can only be resumed once someone who can edit the ontology takes them over |
| Owners recorded in the ontology | Keep the original value, shown with "(left)" |
| Conversations they have running | Stopped. It's best to wait for runs to finish before removing |

## Transfer ownership

1. Click **⋯** (More actions) on their row and choose **Transfer ownership…**. Only other members who aren't owners have this option.
2. Read the confirmation dialog: they'll become an owner, and you'll become an editor who can no longer manage members, model connections, API keys, or workspace settings. Your assets and API keys stay as they are.
3. In **Type the workspace name "…" to confirm**, type the workspace name exactly.
4. Click **Transfer**. After "Transferred ownership to X", the page returns to "Model connections", and your menu shows what an Editor sees.

Transferring to a Member or Viewer amounts to one more Editor (you go from Owner to Editor and keep your seat), so a free Editor seat is needed.

## Common situations and limits

- **A workspace needs at least one owner**: downgrading the only owner fails with "A workspace needs at least one owner".
- **They're already an owner**: no transfer is needed; ask them to downgrade you instead (transfer fails with "They're already an owner").
- **Name typed wrong**: the confirm button can't be clicked; the server also checks: "The workspace name doesn't match".
- **The recipient already has an app with the same name**: removal fails with "The recipient already has apps with these names: …. Rename them before removing the member", and nothing changes.
- **Restoring after removal**: invite the same email again. Assets transferred earlier aren't transferred back automatically; the recipient has to transfer them again.
- **Automations created by someone downgraded to Viewer**: they don't run when scheduled and are paused ("The creator now has view-only access and can't run Kumi, so the automation is paused").

## If something goes wrong

For not enough seats or upgrade prompts, see [Out of credits, hit a plan limit, not enough seats](/en/troubleshoot/plans-limits/); for paused automations, see [Automations didn't run, rules didn't alert, or got paused](/en/troubleshoot/automations/); if someone says they suddenly can't see things, see [Can't see, can't edit, invite link expired, sign-in problems](/en/troubleshoot/access/).

## Related articles

- [Roles and permissions at a glance](/en/team/roles/)
- [Invite members](/en/team/invite-roles/)
- [Transfer assets](/en/assets/transfer/)
- [Manage automations](/en/today/manage-automations/)
- [Audit log, data and storage, deleting a workspace](/en/team/audit-data/)
- Related ideas: [One Kumi, acting with your permissions](/en/philosophy/your-permissions/), [Everything is an asset](/en/philosophy/everything-is-an-asset/)
