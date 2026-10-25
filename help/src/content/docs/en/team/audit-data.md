---
title: Audit log, data and storage, deleting a workspace
description: Use the "Audit log" to see who did what and when, and export it as CSV; use "Data & storage" to see where data is kept, how it's protected, how long it's retained and whether the execution service is ready; and learn how to delete a workspace.
type: how-to
audience: human
assets: [conversation, automation, ontology]
capabilities: [T06, T07]
philosophy: [one-gate, your-permissions]
roles: [owner]
verified: 2026-10-25@fff2ba85
---

The audit log is a record of every operation in the workspace: who did what, when, and to which item. For example, on Monday morning you find the "Silver-Gray Runner · Retargeting" campaign has been paused. Filter the audit log by the action "Ran ontology action", and you'll see that an automated rule prepared the pause on Sunday at 22:10, and Kobayashi approved it on the confirmation card. "Data & storage" answers a different kind of question: where data is kept, what's encrypted, how long it's retained, what's sent to the model, and where Kumi runs code. Deleting a workspace is also at the bottom of that page.

Why have these two pages? Kumi can do things with consequences for you (pausing ads, adjusting budgets, changing the ontology), so every one of them goes through the same confirmation gate and can be traced afterwards (see [Everything with consequences goes through the same gate](/en/philosophy/one-gate/)). The audit log is the other half of that gate: confirmation decides beforehand who makes the call, and the audit log records afterwards who did what. By the end of this page, you'll be able to answer within minutes "Who touched this?", "Will our data be used for training?" and "What gets deleted if we delete the workspace?".

:::note[Before you start]
- **Audit log**: only owners can see it. Where: account menu → **Workspace settings** → **Audit log**.
- **Data & storage**: everyone can see it; only owners see the **Delete workspace** section. Where: **Workspace settings** → **Data & storage**.
- **Plans**: no plan limits.
:::

## The fastest way

The audit log and data information are viewed on the settings pages; Kumi doesn't read the audit log. You can ask it about data handling rules:

> The influencer sheet we uploaded has phone numbers in it. Will the model see them?

> When Kumi runs code, can it access our database? How long are temporary files kept?

> After deleting the workspace, are billing and audit records still there?

## What Kumi does and what you do

| Kumi does | You (the owner) do |
|---|---|
| Records an audit entry automatically whenever assets, members, sharing, API keys, workspace settings, the ontology, automations or the plan change | When something goes wrong, filter by time, actor and action |
| Never deletes the audit log automatically; exports write times in your time zone | Export CSV when you need a record |
| Stores keys encrypted; deletes run details when they expire; permanently deletes Trash after 30 days | Understand "How we handle your data" and answer questions from your team and clients |
| Before deletion, checks for background tasks and online subscriptions; disables published apps on deletion | Cancel the subscription first, then type the workspace name to confirm deletion |

## Check the audit log

1. Go to **Workspace settings → Audit log**. The newest records are at the top; each row has **Time**, **Actor**, **Action** and **Target**.
2. Narrow the time range with **From** and **To**.
3. Under **Actor**, choose a member or an API key (shown as "API key · name").
4. Under **Action**, choose a kind of action, for example "Changed member role", "Ran ontology action", "Changed Kumi assistant settings", "Pause automation", "Changed plan".
5. To go further back, click **Load more** at the bottom of the page; at the end it shows "That's everything".
6. To keep a record, click **Export CSV** in the top-right. The export follows the current filters, up to 50,000 rows; beyond that, the last row says it was truncated, so narrow the time range and export in batches.

<!-- shot: audit | "Workspace settings → Audit log": the date, actor and action filters, and a four-column table -->

Notes on the filters and the Target column:

| What you see | Meaning |
|---|---|
| Target says "… (private)" | The target is someone else's private content; you know an action happened, but can't see anything beyond its name |
| Actor is "API key · name" | Produced by an external system calling with this key |
| "Changed own "run automatically" actions" | Someone ticked or withdrew automatic execution on a confirmation card |
| "Ran ontology action" | Wrote to an item through an ontology action, or changed ad platform settings through an integration; those started from conversations, automated rules and apps are all recorded here |
| No matching records | Try a different time range, or click **Clear filters** |

CSV columns: Time, Actor, Actor ID, Action, Action code, Target, Target ID, Details.

The audit log only records operations done through Kumi: those started from conversations, automated rules, automations, apps and API keys are all here. If someone changed a budget or paused a campaign directly in the ad platform's console, there's no record here; check that platform's own activity history (for example "Activity history" in Meta Ads Manager).

## Look at Data & storage

The **Data & storage** page, from top to bottom:

1. **Current workspace**, **Your role**.
2. **Execution service**: shows "Provided by Kumi · Ready" or "Not available". When Kumi runs commands, processes files, runs scripts in skills or builds apps, it does so in an isolated environment, shared by these operations within the same conversation. After a conversation has been idle for a while, temporary files in the environment are cleared; save anything you want to keep to the Library. When it's not available, these capabilities can't be used for now; contact the platform administrator.
3. **How we handle your data**, item by item:
   - Your workspace's agents, conversations, assets, uploaded files and settings are stored on Kumi's servers, and only members with access can see them.
   - Keys for model connections, MCP servers, tools and integrations are stored encrypted. Sign-in passwords and API keys are never stored in readable form, so no one can view them.
   - Run events and trace details are deleted 90 days after a run ends (the run record itself is kept). Items in Trash are permanently deleted after 30 days. The audit log is never deleted automatically.
   - When Kumi runs, prompts, conversation history, tool results and the skills and memory it uses are sent to the model configured under Model connections. Whether they are stored or used for training depends on that model service's terms.
   - Quality evaluation samples members' real conversations with Kumi and agents and hands them to the judge model the owner chose to read and score; personal memories in conversations aren't sent.
   - With personal memory on, 30 minutes after a conversation ends Kumi notes memories about you and a conversation summary, visible only to you; not even the owner can see the content.
4. **Delete workspace** (owners only).

<!-- shot: data-storage | "Workspace settings → Data & storage": Execution service "Provided by Kumi · Ready" and How we handle your data -->

For masking personal information, handling outside content, and the hidden-prompt rules in shared conversations, see [Data security and privacy](/en/account/privacy-security/).

## Delete a workspace

1. For a workspace subscribed with online payment (card), first **Cancel plan** under **Workspace settings → Plans & billing**.
2. Go to **Data & storage**, scroll to the bottom and click **Delete workspace**.
3. Read the confirmation dialog, "This can't be undone. The following will be deleted:":
   - All conversations and run history;
   - Files, pages, apps, and data tables in the Library; published apps are disabled;
   - Ontologies, automated rules, and automations;
   - Model connections, integrations, and their credentials;
   - Members, invites, and API keys: members lose access immediately;
   - Usage, billing, and audit log records.
4. In **Type the workspace name to confirm**, type the name exactly.
5. Click **Delete**. After "Deleted workspace "…"", you return to Home: if you're in other workspaces, you're switched to one of them; if this was your only workspace, Kumi creates a new empty workspace for you.

## Common situations and limits

- **There's still an online subscription**: deletion fails with "This workspace still has an online subscription. Cancel it in "Workspace settings → Plans & billing" first, then delete the workspace."
- **Conversations are running or waiting for confirmation**: "N conversations are running or waiting for confirmation (…). Stop them in the conversation first, then delete the workspace."
- **Background tasks are running**: "A background task is running in this workspace (an automation, automated rule check, or evaluation). Try deleting again in a few minutes."
- **The name doesn't match**: "The name you entered doesn't match the workspace name".
- **An app couldn't be disabled**: "Couldn't disable app "…"", try again later.
- **The audit log shows nothing beyond the name of other people's private content**: this is intentional; owners can manage configuration but can't read other people's private content.
- **Editors and Members can't see the audit log**: when they need to check something, ask the owner to export it for them.

## If something goes wrong

If someone says "something disappeared", first search the audit log by target or action, then see [Can't see, can't edit, invite link expired, sign-in problems](/en/troubleshoot/access/); for an ad pause with an unknown result, see [Expired confirmation cards, stalled runs, unknown results, queues](/en/troubleshoot/confirm-runs/).

## Related articles

- [Data security and privacy](/en/account/privacy-security/)
- [Confirmation cards](/en/ask/confirm-cards/)
- [Change roles, remove members and hand over, transfer ownership](/en/team/members-manage/)
- [Plans, credits, seats and billing](/en/account/plans-billing/)
- Related ideas: [Everything with consequences goes through the same gate](/en/philosophy/one-gate/), [One Kumi, acting with your permissions](/en/philosophy/your-permissions/)
