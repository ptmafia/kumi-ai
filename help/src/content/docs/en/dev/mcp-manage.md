---
title: Authorization, permission scopes, disconnecting and owner settings
description: Every authorization of an external AI client is a permission you can take back at any time - where to see it, how to add or remove permissions, how to disconnect, and how owners manage the team's connections and confirmation methods.
type: how-to
audience: both
assets: [connection]
capabilities: [T10, X05]
philosophy: [same-kumi-everywhere, your-permissions, one-gate]
roles: [owner, editor, member, viewer]
verified: 2026-10-25@fff2ba85
---

Every time you click "Allow" on Kumi's authorization page, a "connection" is created: a particular external AI client, acting as you, in one workspace, holding the permissions you ticked. For example, Kobayashi, who runs ads, granted Claude Code "Look up data and context" and "Submit changes", and granted ChatGPT read-only. Before moving to another role, Kobayashi can disconnect both connections in Kumi, and Claude Code's next call will fail. This article explains how to view, adjust and take back these connections, and what controls owners have at the workspace level.

Why it's worth two minutes: permissions are the foundation of team governance, and external AI can't become a back door around them. Kumi's approach is "trust is granted one level at a time and can be taken back at any time": you can only grant permissions you already have, connections change automatically when your role changes, disconnecting takes effect immediately, and owners can turn off external connections for the whole workspace in one click. This corresponds to the ideas "[One Kumi, acting with your permissions](/en/philosophy/your-permissions/)" and "[Everything with consequences goes through the same gate](/en/philosophy/one-gate/)".

:::note[Before you start]
- **Who can do this**: everyone can view and disconnect their own connections (Viewers and Members too). Only owners can view and disconnect **team members' connections** and change **External connection settings**.
- **What you need**: at least one client already connected following "[Connect Kumi in your AI assistant](/en/dev/mcp-connect/)".
- **Where**: account menu → **Workspace settings → Connected apps**. This page only works when signed in; it can't be operated with an API key.
:::

## The fastest way

Managing connections doesn't require talking to Kumi; a couple of clicks on the settings page does it. In the external client, you can have its AI request permissions again like this:

> I want you to create alerts for me. Reconnect to Kumi and tick "Submit changes" too.

> Disconnect from Kumi and reconnect, with read-only permission this time.

> What permissions do you have in Kumi right now?

The first two make the client go through authorization again: the browser opens Kumi's authorization page, you tick what you need and click **Allow**. This updates the existing connection rather than adding a new one. The client can answer the third from the tool list it has: with read-only authorization, tools such as `ask_kumi` and `kumi_create_rule` aren't there.

## What Kumi does and what you do

| Item | Kumi does | You do |
|---|---|---|
| Every call | Rechecks the token, your membership and current role, and runs with the lesser permission | — |
| Insufficient permissions | Returns `insufficient_scope` and the permissions to request, and the client asks you to authorize again based on that | Tick the permissions needed on the authorization page |
| Your role changes | Tightens automatically: downgraded to Viewer leaves only read-only; removed from the workspace, the connection stops working | — |
| Disconnecting | Voids all of this connection's tokens immediately and writes the audit log | Click **Disconnect** and confirm |
| Team governance | Records every tool call, submission and confirmation | Owners disconnect members' connections, turn off external connections or direct approval as needed |

## View and disconnect your own connections

1. Open the account menu → **Workspace settings → Connected apps**.
2. Find the row under **Your connections**. Each row shows the client name, workspace, "authorized <date>", and "Last used <time>" or "Not used yet", and lists the permissions granted ("Read-only", "Tasks for Kumi", "Submit changes"). Listed here are your still-valid connections across all workspaces.
3. Click **Disconnect** on that row.
4. In the "Disconnect "<client>"?" dialog, read the consequences: "<client> loses access to Kumi right away, and any calls in progress will fail. This can't be undone. To use it again, reauthorize from <client>." Then confirm.

After disconnecting, you'll see "Disconnected "<client>"", and the audit log gets a "Disconnected an external app" entry. Write requests still waiting for confirmation won't be run.

## Adjust a connection's permissions

Kumi has no button for "change permissions without reauthorizing": permissions are decided on the authorization page. To add or remove permissions, reconnect once in the client (most clients have "Reconnect" or "Sign in again" in their MCP settings, or remove and then add it), tick again on the authorization page, and allow.

- All three items on the authorization page are ticked by default (Claude, ChatGPT and other clients request every permission); viewers only get read-only. To grant less, untick it on the authorization page. Ticking "Submit changes" never changes anything by itself — every change waits for your confirmation.
- One person, one workspace and one client have only one connection; authorizing again updates it. Permissions follow this time's ticks, the validity period of 180 days starts over from now, and all old tokens are voided.
- When a client calls a write tool without write permission, it receives HTTP 403, with `error="insufficient_scope"` and the full permission list (for example `scope="kumi:read kumi:write"`) in the `WWW-Authenticate` header. Clients that support step-up authorization automatically reopen the authorization page with this list.

## What each permission means

| Name on the authorization page | scope | Allowed tools | Effective role ceiling |
|---|---|---|---|
| Look up data and context (read-only), always included | `kumi:read` | Look up the ontology, calculate metrics, resolve objects, list objects, look up context, see automations and confirmation results, `search` / `fetch`, read skills and resources | Viewer |
| Let the Kumi assistant do tasks for you | `kumi:run` | `ask_kumi`, `kumi_run_status`, `kumi_cancel_run` | Member |
| Submit changes | `kumi:write` | Create / change automations and automated rules, record context, submit ontology actions, list the actions that can be submitted | Your current role |

Effective role = the lesser of your current role and the ceiling, then each asset's permissions are checked. So: even if a Member grants "Submit changes", submitting "Pause campaign" is rejected (ontology actions need edit access); Viewers can only tick read-only on the authorization page, which says "You're a Viewer in this workspace, so you can only grant read-only access."

## Tokens and validity

| Item | Valid for | What happens when it expires |
|---|---|---|
| Access token (starts with `kat_`) | 1 hour | The client gets a new one automatically with the refresh token; you won't notice |
| Refresh token (starts with `krt_`) | 30 days, replaced on every refresh | Unused for 30 days, you need to authorize again |
| One authorization | At most 180 days | Authorize again when it expires |
| Authorization code | 60 seconds, one-time | When reused, Kumi revokes the whole authorization and writes the audit entry "Blocked a reused authorization code" |
| Connection request on the authorization page | 10 minutes, one-time, can only continue in the browser that started it | Shows "This connection request has expired"; go back to the client and connect again |

Tokens are only accepted in the `Authorization: Bearer` header, and Kumi stores only hashes. When an old refresh token is used again, Kumi treats it as leaked and revokes the whole authorization (audit entry "Blocked a reused refresh token"). Clients can also call the revocation endpoint `POST /oauth/revoke` themselves: revoking an access token revokes only it; revoking a refresh token revokes the whole connection. For endpoints and parameters, see the [OAuth reference](/en/dev/ref/oauth/).

## Owners: team members' connections and external connection settings

Owners see two more sections on the same page.

**Team members' connections**: external apps that other members of this workspace have authorized, each row showing "<member> · <workspace>". Click **Disconnect**, and the dialog says "<client> immediately loses access to this workspace as <member>. This can't be undone. To use it again, they'll need to reauthorize." It takes effect immediately once confirmed, and the audit log records that the owner disconnected it.

Two switches under **External connection settings**:

| Switch | When on | When off | Default | Can it be undone |
|---|---|---|---|---|
| **Allow external AI clients** | Members can connect external AI clients to this workspace | Every member's external connections in this workspace stop working immediately, and calls in progress fail; the workspace is grayed out on the authorization page | On | Yes: when turned back on, earlier connections are restored without reauthorizing |
| **Approve in external clients** | In clients that support confirmation cards (such as ChatGPT), low- and medium-risk actions can be allowed right in the conversation; other clients show a form or a confirmation link; high-risk actions always need approval in Kumi | All externally submitted operations need approval in Kumi | On | Yes: turn it back on at any time |

Before turning off **Allow external AI clients**, "Turn off external AI clients?" pops up, stating "N external connections in this workspace stop working right away, and calls in progress will fail. Turning it back on restores them without reauthorizing." The switches only apply to this workspace, and changes are recorded in the audit log as "Changed external AI client connection settings".

## What you can see in the audit log

Owners can filter for these records by action under **Workspace settings → Audit log**:

- Authorized an external app / Changed an external app's authorization / Disconnected an external app
- External AI client called a Kumi tool (one entry per call: tool name, success or not, duration, client name)
- External AI client handed a task to Kumi
- External AI client submitted a change for confirmation / Decided on a change from an external AI client (recording which method it was confirmed in: Kumi's confirmation page, a form, the card in the conversation)
- Rejected an invalid confirmation credential, Blocked a reused authorization code, Blocked a reused refresh token

## Common situations and limits

- **A member is removed from the workspace**: all of that member's connections pointing to this workspace stop working immediately (membership is checked on every call).
- **A member is downgraded to Viewer**: run and write permissions are taken back automatically, leaving only read-only, without the member needing to reauthorize.
- **The client name on the authorization page is marked "(self-reported name)"**: the name was filled in by the client itself, and Kumi can't verify it. Only clients whose callback address or identity document is on a known client domain are marked **Verified**; local loopback addresses don't count as verified.
- **Clients other than ChatGPT don't see confirmation cards**: cards are only shown in clients where Kumi has tested that "interface-only tools don't reach the model"; other clients use forms or Kumi's confirmation page. This is intentional.
- **Agents that control a browser**: if you've given an external agent permission to operate your browser, it could in theory click allow on the confirmation page for you. High-risk operations require ticking **I've checked what will change** first, and the audit log records the channel and the person who clicked; fully preventing this requires not giving external agents browser control.

## If something goes wrong

- The authorization page errors, the workspace is grayed out, the token stopped working: see "[Connection problems](/en/troubleshoot/connections/)".
- Says permissions are insufficient, can't see some data: see "[Permissions and access](/en/troubleshoot/access/)".

## Related articles

- [Connect Kumi in your AI assistant (OAuth)](/en/dev/mcp-connect/)
- [How Kumi MCP works: definition tools, delegation, the confirmation channel, permissions](/en/dev/mcp-concepts/)
- [Roles and permissions](/en/team/roles/)
- [Audit log and data](/en/team/audit-data/)

Related ideas: [One Kumi, acting with your permissions](/en/philosophy/your-permissions/) · [The same Kumi wherever you use it](/en/philosophy/same-kumi-everywhere/)
