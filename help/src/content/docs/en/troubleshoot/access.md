---
title: Can't see, can't edit, invite link expired, sign-in problems
description: How to troubleshoot permission and sign-in problems - Viewers can't start conversations, Members can't change settings, things only owners can do, an asset you can't see, a share link that stopped working, an invite link that isn't available, sign-in failing or expiring, and external AI clients with insufficient permissions.
type: troubleshooting
audience: both
assets: [file]
capabilities: [L01, L05, L06, L07, T01, T02, T13, T14, X05]
philosophy: [your-permissions]
verified: 2026-10-25@fff2ba85
---

This page covers the kind of problem where "I can't see it, I can't change it, I can't get in". Most of these aren't faults; they're permissions working as designed: each person can only see and do what they have permission for, and Kumi acts with the permissions of whoever started it, never working around them for you (see [One Kumi, acting with your permissions](/en/philosophy/your-permissions/)). Once you've found the cause, the fix is usually to have the right person change a role or sharing setting.

Check these 3 things first:

1. **What's your role in the current workspace**: click the account menu at the bottom of the sidebar; your role is shown under the workspace name. Your role may differ between workspaces.
2. **Are you in the right workspace**: one account may be in several workspaces, and assets, ontologies and conversations aren't shared between them.
3. **Has this asset been shared with you**: your role is the ceiling, and the asset also has to be shared with you separately (or be visible to all members). For a comparison of the four roles, see [Roles and permissions at a glance](/en/team/roles/).

## You're a viewer and can't start conversations

On Home or in a conversation you see "You're a viewer and can't start conversations", "You're a viewer and can't send messages", "Viewers can't handle approvals." or "Viewers can't answer questions.", or an action says "You're a viewer in this workspace, so you can't do this. Ask an owner if you need edit access."

**Why it happens**: Viewers can only view what's shared with them and can't run or change anything: they can't talk to Kumi, handle confirmation cards, or create automations. "Today" on Home is empty for Viewers too.

**What to do**:

1. To ask for numbers and handle confirmation cards, ask the workspace owner to change you to **Member**.
2. To build ontologies, connect data and build apps, ask the owner to change you to **Editor** (takes 1 Editor seat).
3. If you only need to see results, stay a Viewer and ask colleagues to share pages or reports with you.

**If it still doesn't work**: refresh the page after the owner changes your role. For how the owner does this, see [Change roles, remove members and hand over, transfer ownership](/en/team/members-manage/).

One line for agents: HTTP 403; in external clients, Viewers can only grant read-only access.

## As a member, you can use agents but not change settings

When trying to change an ontology, skill, integration or agent, you see "As a member, you can use agents but not change settings. Ask the owner if you need edit access."; the top of the page says "You're a member: you can use this agent and view all its settings, but not change them."; or "As a member, you can use apps but not build them."

**Why it happens**: Members can ask Kumi, use the team's apps, and save and share their own work, but can't create or change ontologies, skills, connections or other settings. Even if someone shares an ontology with you as "Can edit", the Member role still can't change configuration assets.

**What to do**:

1. If you just want a different time range or filter, say it directly in the conversation, for example "Only the Japanese market, by last calendar week"; there's no need to change the ontology. How a metric itself is calculated (its definition) can only be changed by someone who can edit the ontology.
2. To change the team's definitions, ask someone who can edit this ontology to change it, or start a review in the ontology.
3. If you need to build long-term, ask the owner to change you to Editor.

**If it still doesn't work**: see the comparison table in [Roles and permissions at a glance](/en/team/roles/).

One line for agents: HTTP 403.

## Only workspace owners can do this

An action says "Only workspace owners can do this"; or sections such as "Members", "Plans & billing", "API Key" and "Audit log" are missing from **Workspace settings**, and links into them take you back to "Model connections"; or the top of the "Kumi assistant" page says "Only the owner can make changes."

**Why it happens**: Members, plans and billing, API keys, sharing, app publishing, the audit log and deleting the workspace are open only to owners; "Kumi assistant" can be viewed but not changed by Editors, and Members and Viewers can't see it; model connections are visible to everyone but can only be changed by owners.

**What to do**:

1. Ask the owner to do it.
2. If you need to be responsible for it long-term, ask the owner to change you to Owner (a workspace can have several owners), or transfer ownership to you.

**If it still doesn't work**: if you don't know who the owner is, check your role under **Workspace settings → Data & storage**, then ask your team lead.

One line for agents: HTTP 403.

## You don't have access to this conversation

Opening a conversation or asset address someone sent you shows "You don't have access to this conversation", or the page or file a colleague mentioned can't be found in the Library.

**Why it happens**: content is private by default, visible only to its owner and people who've been granted access. **Workspace owners can't see other people's private content either.** Grants on a folder apply to everything in it; if something is moved from a shared folder into one you don't have access to, you can no longer see it. Deleted items go to Trash first.

**What to do**:

1. Ask the asset's owner to add you in the sharing panel with "Can view" or "Can edit", or make it visible to workspace members.
2. Ask which folder it's in, and ask the folder's owner to give you access to the folder.
3. If you suspect it was deleted: look in the Library's **Trash**; items can be restored within 30 days, after which they're permanently deleted automatically.

**If it still doesn't work**: the owner can search the audit log by target for recent moves, deletions and permission changes. For sharing rules, see [Sharing and permissions](/en/assets/share-permissions/).

One line for agents: HTTP 403 or 404; when Kumi reads workspace assets, it only returns content the person who started it can view.

## This link is invalid or has expired

Opening a link a colleague sent shows "This link is invalid or has expired": "The link may have been revoked or expired, or you're not a member of this workspace." (workspace links) or "The link may have been revoked or expired, or the sharer's workspace turned off public links." (public links).

**Why it happens**: workspace links only work for members of that workspace; public links can be set to 7, 30 or 90 days or never expire, and won't open once revoked, expired, or when the owner turns off "Allow public links".

**What to do**:

1. Workspace link: make sure you're signed in with a member account of this workspace; if you're not a member, ask the owner to invite you.
2. Public link: ask the person who shared it to send a new link.
3. When the owner has turned off public links, ask the owner to turn them back on under **Workspace settings → Sharing**; unexpired links come back.

**If it still doesn't work**: for "Too many requests. Try again later.", wait a moment and refresh. For the switch, see [Public links and the app publishing switch](/en/team/sharing-publish/).

One line for agents: invalid public link HTTP 404 / 410; too many requests HTTP 429.

## This invitation link isn't available

Opening an invite link shows "This invitation link isn't available", possibly because "This invite link has expired. Ask the workspace owner for a new one" or "This invite link has already been used or was revoked. Ask the workspace owner for a new one"; or "You're signed in as …, but this invitation was sent to …. Sign out, then continue with the invited email."

**Why it happens**: invite links are valid for 7 days, can be used once, and are tied to the invited email. When the owner invites the same email again or clicks "Regenerate link", the old link is voided immediately.

**What to do**:

1. Expired, used or voided: ask the owner to click **Regenerate link** under **Workspace settings → Members → Pending invites** and send you the new link.
2. Signed in with the wrong account: click **Sign out of this account**, then sign in or create an account with the invited email.
3. It says "… already has an account. Sign in to that account to accept the invite": sign in with that email, then open the link again.

**If it still doesn't work**: if accepting says there aren't enough seats or headcount, the workspace's plan has changed; ask the owner to add seats or upgrade first. See [Out of credits, hit a plan limit, not enough seats](/en/troubleshoot/plans-limits/). For the invite steps, see [Invite members](/en/team/invite-roles/).

One line for agents: HTTP 410 (expired, used or revoked), 404 (invalid link), 403 (email doesn't match).

## Incorrect email or password

Signing in says "Sign-in failed: incorrect email or password. Check your email and password and try again."; or "Too many incorrect passwords for this account. Try again in 15 minutes" or "Too many sign-in attempts. Try again later"; or after a while "Your session has expired" pops up.

**Why it happens**: 10 wrong attempts within 15 minutes on one account locks it temporarily; too many attempts per minute from the same network are also blocked. One sign-in is valid for 7 days, after which you need to sign in again. After a password change, you're signed out on all other devices.

**What to do**:

1. Make sure the email is the one you were invited with, watching for capitalization and spaces.
2. When locked, wait 15 minutes and try again.
3. For "Your session has expired", sign in again right in the pop-up; the current page and any unsent content are kept.

**If it still doesn't work**: Kumi doesn't allow self sign-up by default; when it says "Open sign-up is disabled. Ask a workspace owner to add you as a member", ask the owner to send you an invite link. If you forgot your password, contact the platform administrator with the user ID from account settings. See [Account, language, email alerts and multiple workspaces](/en/account/profile/).

One line for agents: HTTP 401 (incorrect email or password, session expired), 429 (too many attempts), 403 (open sign-up disabled).

## You're a Viewer in this workspace, so you can only grant read-only access.

When connecting to Kumi from an AI client, the authorization page only lets you tick read-only permissions and says "You're a Viewer in this workspace, so you can only grant read-only access."; or the client gets an insufficient-permission error when calling a Kumi tool.

**Why it happens**: an external AI client's effective permission is the lesser of your role in the workspace and the scope you authorized. If you only granted read-only, it can't start runs or writes; as a Viewer, you can't grant more than that.

**What to do**:

1. To start runs or confirm writes, disconnect in the client and connect to Kumi again, ticking the permissions you need when authorizing.
2. If your role isn't enough, ask the owner to change your role, then authorize again.

**If it still doesn't work**: check this connection's authorization time and last use under **Workspace settings → Connected apps**, then disconnect and reconnect. For permission scopes, see [Authorization, permission scopes, disconnecting and owner settings](/en/dev/mcp-manage/).

One line for agents: MCP returns HTTP 403 `insufficient_scope`, with the required scope in `WWW-Authenticate`; the client reauthorizes accordingly.

## Related articles

- [Roles and permissions at a glance](/en/team/roles/)
- [Sharing and permissions](/en/assets/share-permissions/)
- [Invited to a team? Do these three things first](/en/start/invited/)
- [Find by symptom](/en/troubleshoot/)
