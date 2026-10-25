---
title: Roles and permissions at a glance
description: What Owners, Editors, Members and Viewers can each do; how roles combine with asset sharing permissions, and why Kumi only acts with your permissions.
type: concept
audience: both
assets: [ontology, connection, app, automation, model]
capabilities: [T01, T02, T03]
philosophy: [your-permissions, one-gate]
roles: [owner, editor, member, viewer]
verified: 2026-10-25@fff2ba85
---

A role is the "kind of things a person can do" that the workspace assigns to each person: Owners manage the team and billing, Editors build ontologies, connect data and build apps, Members use all of that to ask for numbers and get work done, and Viewers only see the results shared with them. For example, Kobayashi, who runs ads, is an Editor, and builds the "Promotion review" scenario ontology and connects Meta and Shopify. Ajie, a colleague in operations, is a Member who just asks "What was Silver-Gray Runner's ROAS last week?" and gets an answer using the definition Kobayashi set (platform-reported), but can't change the definition itself. The boss is a Viewer and only sees the weekly report page Kobayashi shares.

Why have roles? Because in Kumi, the ontologies, connections, automations and apps your team builds are all assets, and those assets are combined into scenarios again and again and used by Kumi as context. Who can change these assets determines whether the numbers the whole team gets can be trusted. Kumi is no exception: there's only one Kumi in a workspace, and it acts with the permissions of "whoever is asking this time"; what you can't do, it can't do for you (see [One Kumi, acting with your permissions](/en/philosophy/your-permissions/)). That's the exact opposite of a bot with "one super account that finds anything for anyone who asks".

## What the four roles can do

When inviting members, the interface describes the three roles you can choose like this (Owners can't be invited directly; an existing member can only be changed to Owner, or ownership transferred):

| Role | In one sentence | Typical person |
|---|---|---|
| **Owner** | Manages members, model connections, API keys, plans and billing, and workspace settings, and can view the audit log | Team lead, IT or procurement contact |
| **Editor** | Create ontologies and apps, connect data, manage skills and memory, and create and share assets | Ad lead, data analyst, whoever builds dashboards |
| **Member** (role name) | Ask Kumi, use the team's apps, and save and share their own work. Can't create or change ontologies, skills, connections, or other settings | Operations and sales people who ask for numbers daily and handle their own confirmation cards |
| **Viewer** | Can only view what's shared with them; can't run or edit anything | Management, external partners |

<!-- shot: roles-matrix | A table of the four roles × common operations (a drawn table, not a screenshot) -->

The table below compares common operations one by one. "—" means it can't be done; the server rejects it too, not just the interface hiding it.

| Operation | Owner | Editor | Member | Viewer |
|---|---|---|---|---|
| Talk to Kumi, ask for numbers, see "How it's calculated" | ✓ | ✓ | ✓ | — |
| Handle confirmation cards in your own conversations | ✓ | ✓ | ✓ | — |
| Use the team's apps | ✓ | ✓ | ✓ | Can only view what's shared with them |
| Create automations (scheduled) | ✓ | ✓ | ✓ | — |
| Create or change ontologies, skills, integrations, agents | ✓ | ✓ | — | — |
| Create apps | ✓ | ✓ | — | — |
| Connect your own platform account (integrations where each person connects their own) | ✓ | ✓ | ✓ | ✓ |
| Fill in workspace-shared credentials | ✓ | — | — | — |
| "Workspace settings → Kumi assistant" | Can change | Read-only | Can't see this section | Can't see this section |
| "Workspace settings → Model connections" | Can change | Read-only | Read-only | Read-only |
| Members, plans and billing, API keys, sharing, app publishing, audit log | ✓ | — | — | — |
| "Usage" | Whole workspace | Whole workspace | Only their own | Only their own |
| "Connected apps" | Their own and team members' | Their own | Their own | Their own |
| Delete the workspace | ✓ | — | — | — |

A few details that are easy to miss:

- **Everyone can see the team instructions**: Members and Viewers don't have the "Kumi assistant" section, but clicking **Kumi · View team instructions** in the conversation header shows the team instructions, so they know what Kumi reads before every answer.
- **Viewers can connect their own account**: for integrations where "each person connects their own account", Viewers can also connect and test-call read actions; they just can't create or change integrations.
- **Publishing an ontology depends on asset permissions**: publishing the shared ontology requires "Can manage" on it, and publishing a scenario ontology requires being able to edit it. Workspace owners manage all configuration assets by default.

## How roles and asset permissions combine

A role only determines "how far a person can go at most" in the workspace. Each asset (page, file, ontology, app, automation…) has its own visibility and grants: Can view, Can edit, Can manage, and grants on a folder apply to everything in it. A person's actual permission on an asset is the lesser of the two:

- A Member granted "Can edit" on an ontology still can't change it, because the Member role can't change configuration.
- Editors can't see content others have set to private. **Workspace owners can't see other people's private conversations, pages, files, tables and personal memories either**; configuration assets such as agents, skills, tools, MCP servers, model connections, integrations and ontologies can always be managed by owners. Being able to manage configuration doesn't mean being able to read everyone's conversations.
- A Viewer granted "Can edit" can still only view.

For how to share an individual asset and set its visibility, see [Sharing and permissions](/en/assets/share-permissions/).

## What Kumi does for you, and what you do

| Kumi does | You (the owner) do |
|---|---|
| Every run fetches data, reads assets and calls connections with the role and asset permissions of whoever started it, and never puts what they can't see into the answer | Choose roles according to what each person needs to do |
| Automations and automated rules run as their creator, with the creator's permissions at that moment; when the creator leaves or is downgraded to Viewer, they pause automatically and notify | Change roles or remove people promptly when staff change, and name who receives their assets |
| When an external AI client connects, its effective permission is the lesser of the member's role and the authorized scope | Decide whether to allow external AI clients to connect |
| After a member is downgraded, API keys they created are downgraded too | Regularly check role changes and member removals in the audit log |

## How to plan it with one sentence

Roles and member management can only be done by the owner under **Workspace settings → Members**; Kumi won't change roles for you. But you can ask it first to help you think through how to assign them:

> Our team has 6 people: two build metrics and connect data, three look at numbers every day, and the boss only reads the weekly report. What role should each have?

> Ajie only needs to ask for numbers and handle their own confirmation cards, and shouldn't be able to change definitions. What role should Ajie have?

> An external agency needs to see our weekly review page but nothing else. How should I set that up?

Kumi answers based on the table above and tells you where to make the change.

## What it does in your scenarios

Take [Watch your ads every day](/en/scenarios/daily-ad-watch/): Editors put definitions into the ontology and connect Meta and Google Ads; Members ask for numbers and see alerts using the same definitions; pause and budget confirmation cards prepared by rules are approved by Editors and above; the Owner decides who can turn on write access; and operations that change platform settings through integrations, such as pausing ads and adjusting budgets, need a person to confirm on a confirmation card every time. Roles separate "who sets definitions, who uses them, and who makes the call", so a scenario can be run together by different people.

## How it makes Kumi more trustworthy

Roles and asset permissions together determine which context Kumi can read each time: for the same question, an Editor and a Member see the same ontology definitions (definitions are shared assets), but each person's private conversations and private pages only go into their own answers. That's why "the more you use it, the better it knows you" doesn't turn into "the more you use it, the more it leaks".

## Easily confused

- **Role ≠ asset sharing permission**: a role is the ceiling for the whole workspace; a sharing permission is a grant on a particular asset.
- **"Member" has two meanings**: when referring to people in the workspace in general, we say "members"; when referring to the role, the interface says the "Member" role, which sits between Editor and Viewer.
- **This isn't the billing "seat" itself**: paid plans only charge for Editor seats. Owners and Editors take seats; Members and Viewers don't. See [Plans, credits, seats and billing](/en/account/plans-billing/).

## Permissions and plans

- Only owners can invite, change roles, remove members and transfer ownership.
- Free has only 1 Editor (including the owner) and at most 5 Members and Viewers; paid plans include different numbers of Editor seats, with unlimited Members and Viewers.

## Next steps

- [Invite members](/en/team/invite-roles/)
- [Change roles, remove members and hand over, transfer ownership](/en/team/members-manage/)
- [Sharing and permissions](/en/assets/share-permissions/)
- [Can't see, can't edit, invite link expired, sign-in problems](/en/troubleshoot/access/)
