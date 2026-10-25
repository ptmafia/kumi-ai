---
title: Connect other platforms and your own systems
description: Use an integration to connect any platform or in-house system with an HTTP API. Kumi reads the documentation and drafts it; you enter credentials, test and publish. You can also copy it to other workspaces.
type: how-to
audience: both
assets: [connection]
capabilities: [D08, D09, D14, X13]
philosophy: [say-it, one-gate]
roles: [owner, editor]
verified: 2026-10-25@fff2ba85
---

An integration is Kumi's general way of connecting an external system: one API address, one authentication method, plus a set of "Actions", each corresponding to one endpoint and marked read or write. Beyond the four platforms with built-in recipes (Meta, Google Ads, Shopify, GA4), anything with an HTTP API can be connected this way: TikTok Ads, LINE Ads, your own membership system, your inventory system. For example, the operations lead at "Kumi Demo" says "Connect our warehouse system's inventory API. The docs are at https://wms.example.com/docs". Kumi reads the documentation and drafts an integration with a single "Check inventory" action, the workspace owner enters the API key, and from then on "How many Silver-Gray Runners are left at Store A?" gets a direct answer.

This used to mean asking an engineer to write integration code. In Kumi, [you say it and Kumi builds it](/en/philosophy/say-it/): Kumi reads the documentation, chooses the authentication method, defines the actions and runs the test calls. You only do the three things only a person can do: confirm what gets built, enter the credentials, and decide to publish. The resulting integration is a capability asset you can keep, reuse and copy to other workspaces. Its write actions, like platform writes, need a person to confirm before every call, going through [the same gate](/en/philosophy/one-gate/). Unlike the four built-in platforms, the platforms connected here have no data pack: once connected, Kumi can call them and answer from them, but won't generate ontology objects and metrics automatically.

:::note[Before you start]
- **Who can do this**: Owners and Editors can create and edit integrations, publish, and change them back to draft. Workspace-shared credentials can only be entered by the workspace owner.
- **Members and Viewers**: can view integrations, connect their own account and test-call read actions.
- **Copying to other workspaces**: only someone who is the workspace owner of both workspaces can copy.
- **What you need**: the address of the platform's API documentation (or a description), and permission to generate credentials in the platform's console.
:::

## The fastest way: tell Kumi in one sentence

> Connect our TikTok Ads data.

> Connect our membership system. The docs are at https://api.example.com/docs. I only need to look up membership tier and points.

> Add an action to the "Warehouse system" integration that checks inventory by store.

> How much did we spend on LINE Ads yesterday? (If it isn't connected yet, "LINE Ads data isn't connected yet" and **Connect LINE Ads** appear under the answer.)

Kumi recognizes names such as TikTok, Douyin, Xiaohongshu, Kuaishou, Weibo, Bilibili, LINE Ads, Amazon Ads, LinkedIn, Pinterest, Snapchat, YouTube and X. When you ask about one that isn't connected in the workspace yet, **Connect X** and **Upload a spreadsheet** appear under the answer. Click **Connect X** and Kumi says "Connect X data for me" on your behalf and starts connecting.

## What Kumi does and what you do

| Kumi does | You do |
|---|---|
| Finds out what to read and what to write, and checks the official documentation; when the documentation is ambiguous, asks you instead of guessing | Answer with the platform, account and what you want to do |
| Chooses the authentication method and credential mode, drafts the actions (usually 1–5), and requests only the minimum permissions needed | Read "New integration "Some platform": N actions" on the confirmation card and click **Allow** |
| Tells you where on the platform to generate credentials and which permissions to tick | Generate credentials in the platform's console and enter them on the connection page |
| Test-calls each read action with real parameters, and fixes the definition and retries on errors | Before write actions are test-called, agree to the test Kumi will run |
| Asks you to publish once everything passes | Click **Publish** in the integration details |

Kumi won't ask you for keys in the conversation. If you paste a key into the conversation, Kumi won't repeat it; it suggests you revoke it on the platform, generate a new one, and enter it on the connection page.

## Connect step by step

1. **Say the sentence.** The page header shows **Connecting …**.
2. **Allow it on the confirmation card.** The card lists the address it connects to, the authentication method, each action and whether it reads or writes, and ends with "New integrations start as drafts: agents and apps can use it after you click Publish in the integration details".
3. **Click "Connect" on the card** to open the integration details, and enter credentials or authorize under **Auth and connection** (see the table below for what each authentication method needs).
4. **Wait for Kumi's test calls.** Each read action is called at least once. A 401 / 403 means the credentials or permissions are wrong, and Kumi tells you what to add.
5. **You can test it yourself, too.** On the **Try it** tab of the integration details, pick an action, fill in the parameters and click **Call**. The page explains: "Calls it once directly with the account you connected, without going through Kumi." For write actions the button is **Call (write)**, which first asks "Call write action "…"?" and states "This changes real data in "…"."
6. **Publish.** Click **Publish** at the top of the integration details. If anything is missing, it lists "Finish these before publishing:". The publish dialog states who can use it once published; after publishing: "Published: Kumi, the agents scoped to it, and apps can call it."

<!-- shot: integration-drawer | Integration details: the Overview / Actions / Try it / History tabs, with "Publish" at the top -->

## What each option means

**Authentication method** (the name shown in the integration list and details):

| Authentication method | What you enter on the connection page | Suited to |
|---|---|---|
| No authentication | Nothing | Public APIs |
| API Key | **API Key** (whether it goes in a header or a query parameter is set by the definition) | A fixed key issued by the platform |
| Bearer Token | **Token** ("The access token from "Some platform" (not your login password)") | Personal access tokens, bot tokens |
| Basic Auth | **Username**, **Password** | Older APIs |
| OAuth 2.0 | Three steps: create an OAuth app on the platform (copy the **Callback URL**) → enter the Client ID and Client Secret → **Authorize** | Each person or the team signs in and authorizes with their own account |
| OAuth 2.0 (client credentials) | Two steps: create an app on the platform → enter the Client ID and Client Secret and click **Save and connect**; no callback URL needed | Server to server, for example an app in the Shopify Dev Dashboard |
| AWS SigV4 | **Access Key ID**, **Secret Access Key**, **Session token (optional)** | AWS services |

**Credential mode**:

| Description on the page | Meaning | Who fills it in |
|---|---|---|
| "One set of credentials for the whole workspace" | Every member's conversations and apps call with this account | Only the workspace owner |
| "Each person connects and uses their own account" | Everyone clicks **Connect my account**, and Kumi calls with the account of whoever it's acting as; people who haven't connected are prompted to connect | Each person |
| "No credentials needed" | No authentication and no extra headers | — |

How to choose:

- **The default is shared across the whole workspace.** When the team has one system user or service account on the platform, maintained by the owner, sharing is simplest, and everyone gets the same numbers.
- **When people can see different accounts, choose each person connecting their own account.** In that case the same question can produce different numbers depending on who asks. Automations and automated rules use the account of the person they run as; people who haven't connected are prompted to connect, with no fallback to shared credentials.
- **To switch modes**, click **Ask Kumi to refine** at the bottom of the connection page and say "Switch to each person connecting their own account" or "Switch to sharing across the whole workspace".

**Other settings**:

| Setting | Meaning | What changes / can it be undone |
|---|---|---|
| **Extra headers** | Secret headers sent with every call in addition to the main authentication (for example Google Ads' developer-token), marked **Required** or **Optional** | Until required headers are all filled in, the integration counts as "Not connected". Clearing a required header makes every member's calls fail until it's filled in again |
| **Agents scoped to it** | Which agents use only it; changed in the agent's settings | Doesn't affect Kumi: once published, Kumi can use it with no extra setup |
| **History** | Each save creates a version, up to 20 are kept; you can **Roll back to this version** | Before rolling back, the current configuration is first saved as a new version; keys aren't rolled back |
| Name, description | Edit directly in **Overview** and click **Save** | For the address, authentication and actions, click **Ask Kumi to refine** at the bottom and say in one sentence what to change |
| **Change to draft** | In the top actions once published | The confirmation dialog states who's using it. Once changed to draft, neither Kumi nor those agents and apps can call it |
| **Delete** | ⋯ menu | "The definition, workspace credentials, and everyone's connected accounts are deleted. This can't be undone." Apps that use this ID will stop working |

## Copy to other workspaces

When you manage several brands, each with its own workspace, you don't need to connect everything again on each side.

1. On the row in **Connections → Integrations**, click ⋯ and choose **Copy to another workspace**.
2. Choose the target workspace in **Copy to** (only workspaces where you're the owner are listed).
3. Check what goes with it:
   - Goes along: the address, authentication method, all actions, the publish status.
   - Workspace credentials go along too, re-encrypted on the server without passing through the browser. You have to tick "I confirm copying these credentials to "…". Other owners here will be notified."
   - Your own connection goes along too; other members have to connect separately over there.
   - Authorization tokens aren't copied: an integration authorized with OAuth has to be authorized once more over there.
4. Click **Copy**. After copying, a test connection runs over there and tells you whether it can be used right away. From then on, each side is changed independently.

MCP connections can't be copied this way. See [Connect MCP servers](/en/data/mcp-connections/).

## What you'll see when it's done

- A new row appears under **Connections → Integrations**, showing the status (**Published** or **Draft**), your connection status (**Connected** / **You're connected** / **Not connected**), the authentication method and the number of actions.
- Once published, just ask Kumi; it calls the actions when needed. Read actions are called directly; write actions show a confirmation card first every time by default. The "run automatically" option on the confirmation card only applies to the same kind of action started by you, and the workspace owner can turn this option off for members in the "Kumi assistant" settings. See [Confirmation cards](/en/ask/confirm-cards/).

## Common situations and limits

- **These platforms have no data pack**: once connected, Kumi can call them and answer from them, but won't build ontology objects and metrics automatically. To read them long-term with team definitions, have Kumi bring them into the ontology. See [Build an ontology in a conversation](/en/ontology/build-in-conversation/).
- **The address must be an https network address**: systems that are only reachable from one particular computer can't be connected. Ask a technical colleague to provide a network address first.
- **When a single response is very large**, the test call only shows the first 256 KB ("The response is over 256 KB. Only the first part is shown."). Kumi suggests adding field filters or pagination parameters.
- **The call time limit is 30 seconds by default**; a timeout counts as a failure.
- **Only owners and editors can test-call write actions**, and doing so changes real data on the platform. Use test data where possible.

## Common questions

<details>
<summary>The test call returns "Failed: credentials are invalid or expired (401)"?</summary>

The credentials were entered wrong or have expired. Generate new ones on the platform and enter them on the connection page to replace the old ones. For OAuth integrations, click **Reauthorize**.
</details>

<details>
<summary>The test call returns "Failed: no permission (403)"?</summary>

The credentials are valid but lack the permission this endpoint needs. Add the permission to the token or app in the platform's console; for OAuth integrations, authorize again afterwards.
</details>

<details>
<summary>The integration I built stays as "Draft"?</summary>

Non-standard integrations you connect in a conversation aren't published automatically. Click **Publish** in the integration details; anything missing is listed first.
</details>

<details>
<summary>After copying, the other side shows "Kept as a draft there"?</summary>

The test connection over there didn't pass, or it needs authorization first. Follow the prompt to authorize or complete the credentials over there, then publish.
</details>

For more symptoms, see [Can't connect, authorization expired, or no data](/en/troubleshoot/connections/). Developers can refer to [Integration definition](/en/dev/ref/integration/).

## Related articles

- [Connections: integrations, MCP, data packs, read and write](/en/data/connections-overview/)
- [Connect data in a conversation: connect what's missing](/en/data/connect-in-conversation/)
- [Connect MCP servers: authentication, tools, confirmation modes and UI](/en/data/mcp-connections/)
- [Turn on write access: let Kumi pause ads and adjust budgets](/en/data/write-permissions/)
