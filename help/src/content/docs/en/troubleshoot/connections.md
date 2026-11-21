---
title: Can't connect, authorization expired, or no data
description: How to troubleshoot connection problems - an expired authorization that needs reauthorizing, a platform error that needs a setting changed on the platform, your own account not connected yet, platform data not connected yet, read-only with no write access, an MCP connection test that failed, workspace credentials not filled in, and external AI clients that can't connect to Kumi.
type: troubleshooting
audience: both
assets: [connection]
capabilities: [D02, D03, D04, D05, D06, D07, D08, D09, D10, D13, D15, T10, X01, X02]
philosophy: [answer-first, same-kumi-everywhere]
verified: 2026-11-22@c198fe24
---

This page covers the kind of problem where "Kumi can't get the data": the authorization for an ad platform, store or analytics tool expired, a setting needs changing on the platform side, your own account isn't connected yet, a platform's data hasn't been connected, it can read but not change things, an MCP server's connection test failed, or you can't connect to Kumi from the AI client you use. Connections are the channel Kumi uses to fetch data and take action; when the channel breaks, Kumi says plainly in the answer which one wasn't used and where to fix it, rather than making up a number for you (see [Answer first, build second](/en/philosophy/answer-first/)).

Check these 3 things first:

1. **Look at the status tag**: Workspace menu → **Connections** → **Integrations** or **MCP**. Find this connection and see whether the tag says "Connected / You're connected", "Not connected", "Needs reauthorization" or "Invalid credentials".
2. **Work out whose account it is**: for integrations where "each person connects their own account", you need to connect your own; for "shared with the workspace" integrations, only the owner can fill in credentials or reauthorize.
3. **Check your role**: Members and Viewers don't see the **Connect X** button and can't change integrations; to connect a new platform or turn on write access, ask an Editor or Owner. See [Roles and permissions at a glance](/en/team/roles/).

## Platform errors: apply the fix in the message

An answer says the connection works but the data can't be fetched right now, followed by the fix; or the "Not published yet:" message after a test call, or the card where you enter an ID, shows one sentence saying what's wrong and where to fix it. For example "Your Google Ads developer token only has test access, so it can only read test accounts: apply for Basic access under Tools → API Center in your Google Ads manager account. Once it's approved, nothing else needs to change".

**Why it happens**: Kumi recognizes the common errors Meta, Google Ads, GA4 and Shopify return and writes out the fix directly. When the connection itself works and only a permission or platform setup is missing, Kumi won't say it isn't connected; it only asks you to reconnect when the credentials really failed (a revoked token, an expired authorization, a 401 from the platform). On the card where you enter an ID, a platform-side problem doesn't mark the field wrong; the card says "No need to change the ID — the problem is on the platform side: …" with an **Open integration** button, and the platform's original text is under an expandable "Technical details". Only errors it doesn't recognize get a generic message such as ""X" rejected this query (HTTP 403). The credentials may have expired or lack permission. Reconnect and try again".

**What to do**: apply the fix in the message. What needs changing is usually in the platform's console or under **Auth and connection** in the integration details:

| Platform | Message starts with | What to do |
|---|---|---|
| Google Ads | "Your Google Ads developer token only has test access" | Apply for Basic access under **Tools → API Center** in your manager account |
| Google Ads | "Google Ads doesn't accept this developer token" | Copy the developer token again and paste it into `developer-token` under **Extra headers** |
| Google Ads | "The authorized Google account can't access this client account directly" | Enter the manager account's 10-digit ID in `login-customer-id`, or authorize again with an account that has direct access |
| Google Ads | "That's a manager account (MCC)" | Pick a client account under it, and enter the manager account's ID in `login-customer-id` |
| Google Ads | "The authorized Google account isn't linked to any Google Ads account" | Authorize again with an account that can sign in to Google Ads |
| Google Ads | "This Google Ads client account isn't enabled", "This Google Ads client account can't be found" | Use an active client account, or check the 10-digit customer ID (shown under the account name at the top right of Google Ads) |
| Google Ads, GA4 | "{API} isn't enabled in your Google Cloud project yet" | Enable it under **APIs & Services → Library** in Cloud Console, then try again a few minutes later |
| Google Ads, GA4 | "Some required permissions weren't granted" | Authorize again and tick every box on the consent screen |
| GA4 | "The authorized Google account has no access to this GA4 property" | Give it Viewer or higher under **Admin → Property access management** in GA4 |
| GA4 | "This GA4 property can't be found" | Enter the numeric property ID, not the measurement ID starting with `G-` |
| Shopify | "The Shopify app is missing the read_… read permission" | Tick that permission in a new app version in the Dev Dashboard, release it, and reinstall the app on your store |
| Shopify | "Shopify doesn't accept the access token" | The app may have been uninstalled or its Client Secret rotated: enter the Client ID and Client Secret again |
| Shopify | "This Shopify store can't be found" | Check the store address on the connection page (`xxx.myshopify.com`) |
| Shopify | "The Shopify store is frozen", "The Shopify store is locked" | Reactivate the store in Shopify admin, or contact Shopify Support to unlock it |
| Meta | "This token has expired or been revoked" | Generate a new system user token and replace it on the integration page |
| Meta | "The Meta API version this integration uses has been retired" | Open the integration, click **Ask Kumi to refine**, and move it to v26.0 |
| Google Ads, GA4 (with Kumi's app) | "Kumi's Google Ads connection isn't available right now — it's not a problem with your settings" | The issue is on Kumi's Google app; Kumi handles it. If you need it now, choose **Use your own OAuth app** on the connection page |
| Google Ads (with Kumi's app) | The authorization window says "This account can't use Google Ads yet" | Follow the fix in the window and click **Reconnect** to use an account that can sign in to Google Ads |
| Shopify (with Kumi's app) | "Kumi's Shopify app authorization for this store is no longer valid" or "Kumi's Shopify app is missing a read permission" | Click **Reinstall** on the connection page and approve every permission on the install page |
| Shopify (with Kumi's app) | The window says "The store you installed on (…) isn't the one in the integration (…)", "failed Shopify's signature check" or "has expired" | Check the store address, then click **Install on Shopify** in Kumi again |
| Any platform | "The platform is rate-limiting requests right now. Try again in a few minutes" or ""X" is rate limiting requests (HTTP 429). Try again later" | Kumi has already waited and retried automatically; ask again in a few minutes |

**If it still doesn't work**: when Shopify rate-limits or a permission is missing, its API still returns success with the error tucked into the result; Kumi recognizes that too and never counts it as "0 orders". After changing the setting, ask your question again. If it's still wrong, send a screenshot of the message to the administrator on the platform side.

One line for agents: data status `auth_failed` (credentials failed), `setup_required` (the connection works but a permission or setup is missing; both have next step `kind: "connect"`) or `platform_error` (when an ID doesn't match, next step `kind: "settings"`).

## "X" needs to be re-authorized

"Today" on Home shows ""Google Ads" needs to be re-authorized" or "2 connections need to be re-authorized"; a card in a conversation says "Authorization for "X" has expired" and "This step didn't run: reconnect your account."

**Why it happens**: this only appears for connections authorized with OAuth (for example Google Ads, GA4), when Kumi fails to refresh the authorization. Common causes are changing your password on the platform, revoking the authorization, the authorization expiring, or switching to an account with different permissions. When a shared-credential integration is rejected, only the owner sees this in "Today". When a connection that exchanges a Client ID and Client Secret for tokens (client credentials, for example an app in the Shopify Dev Dashboard) is rejected, the status tag on the connection page says "Invalid credentials"; ask the owner to enter the Client Secret again under **Auth and connection**.

**What to do**:

1. Click **Reconnect** on the card in the conversation, or click the item on Home, to go to this integration's details.
2. Follow the prompts to sign in to the platform in the new window and consent.
3. Back in the conversation, the card changes to "Connected to "X"". Click **Retry this step**; if there's no such button, send your question again.

**If it still doesn't work**: make sure the account you use to sign in to the platform has access to this ad account; for shared credentials, ask the owner to reauthorize. The "Connections to re-authorize" section in "Today" on Home can only be reordered, not removed (see [Layout configuration](/en/ui/ui-config/)); this item only disappears once it's dealt with.

One line for agents: integration connection status `reauth`; "Today" item `kind: "connection"` on Home.

## The Ptengine profile "X" lost its connection

The answer says "The Ptengine profile "X" lost its connection. Ask the profile's manager to click "Reconnect" on the profile page and sign in to Ptengine again"; the profile's status is **Needs reconnecting**; the profile's managers get the notification "The Ptengine profile "X" lost its connection, so the ontology and agents can't get its data for now…".

**Why this happens**: at import, Kumi exchanged the importer's Ptengine sign-in for the profile's connection credentials, which then renew automatically. During renewal or a data request, Ptengine stopped accepting them — the importer changed their password, the account was deactivated, or it lost access to the profile — or they couldn't be renewed for a while and expired.

**What to do**:

1. The profile's manager (whoever imported it, or someone it's shared with as "Can manage") opens the profile in the Library and clicks **Reconnect…**.
2. Sign in with the Ptengine account used for the import (enter the code if two-factor is on). Another account is refused: "This profile is connected with the Ptengine account X. Sign in with X to reconnect it".
3. Once you see ""X" is reconnected", ask the question again.

**Still not working**: if it says the Ptengine account can no longer see the profile, restore that account's access in Ptengine first; if the profile has profile-level two-factor turned on in Ptengine, complete that profile's verification in Ptengine first. See [Import Ptengine profiles](/en/data/ptengine-profiles/).

For agents: the data result is `integration_not_connected`; requests through the proxy return 409 `ptengine_reconnect`.

## Token-based connection stopped working (Meta system user tokens, Shopify access tokens)

For platforms connected with a token (an access token generated by a system user in Meta Business Manager, or the Shopify access token obtained with your Client ID and Client Secret), when the token is revoked, expires or the app is uninstalled, the answer or card says "This token has expired or been revoked. Enter a new token on the integration page" (Meta) or "Shopify doesn't accept the access token: the app may have been uninstalled or its Client Secret rotated. Enter the Client ID and Client Secret again on the integration page" (Shopify). Metrics and automated rules using this connection can't get data. A Meta system user token isn't an OAuth authorization, so "Today" on Home won't remind you to reauthorize.

**What to do**: ask the workspace owner to deal with it. Meta: generate a new token in Business Manager (tick the permissions needed and assign the ad accounts to this system user), then paste it under **Auth and connection** in the integration details to replace the old one. Shopify: make sure the app is still installed on the store, enter the Client ID and Client Secret again under **Auth and connection**, and click **Save and connect**. After replacing it, ask your question again.

## The authorization for "X" has expired, so it wasn't used this time.

A gray line above the answer in a conversation, which may say "The authorization for "X" has expired, so it wasn't used this time." or "Couldn't reach "X", so it wasn't used this time (reason).", with **Reauthorize "X"** or **Check the connection** next to it.

**Why it happens**: something is wrong with a connected MCP server. When the authorization expired, the OAuth token is no longer valid; when it can't be reached, the server address is unreachable, the server is temporarily unavailable, or it returned an error. Kumi answers this turn as usual, just without that server's tools.

**What to do**:

1. When the authorization expired, click **Reauthorize "X"** and complete authorization in the pop-up window; if no window pops up, click "No window? Open the authorization page".
2. When done, "X" reauthorized." appears; click **Answer again**.
3. When it can't be reached, click **Check the connection**, look at "Connection test failed: reason" on this connection in the MCP tab, check the server address, then click **Retest**.

**If it still doesn't work**: when you're not the owner, this line says "Ask the workspace owner to reauthorize it."; send a screenshot to the owner. The owner clicks **Reauthorize** in the ⋯ menu of this connection under **Connections → MCP**.

One line for agents: MCP connection `status: "error"`; run notifications in the conversation list `reauth` and the reason per server.

## Connect "X" to continue

A card in a conversation says "Connect "X" to continue" and "This step didn't run because your account isn't connected yet. Connect it, then retry."; the ontology's data status says "You haven't connected your X account yet".

**Why it happens**: this integration is set to "each person connects their own account", and Kumi fetches data with your own account and permissions. A colleague being able to fetch it doesn't mean you can: the colleague connected their own account.

**What to do**:

1. Click **Connect** on the card.
2. Click connect in the integration details and complete the platform's sign-in and authorization (or fill in your own credentials as prompted).
3. Back in the conversation, click **Retry this step**. The tag changes to "You're connected".

**If it still doesn't work**: Viewers can connect their own account too. If you still can't get a particular account's data after connecting, you most likely don't have access to that account on the platform; ask the platform's administrator to grant it. When two people see different numbers, also check first whether the accounts each connected have different permissions. See [Numbers are wrong, incomplete, or two people got different results](/en/troubleshoot/answers/).

One line for agents: data status `not_connected`, next step `kind: "connect"`.

## X data isn't connected yet

A fixed line under the answer, "TikTok data isn't connected yet", followed by **Connect TikTok** and **Upload a spreadsheet**. Once you click **Connect X**, that platform is replaced by an integration card in the conversation; when every platform named there has been clicked, the whole line disappears.

**Why it happens**: you named a platform in your question, but the workspace has no usable integration for it yet. Kumi won't pass off another platform's numbers as this one's.

**What to do**:

1. Click **Connect X** and follow the conversation step by step. Meta, Google Ads, GA4 and Shopify are built on the spot from built-in templates; for other platforms Kumi drafts the integration and shows a confirmation card. See [Connect data in a conversation: connect what's missing](/en/data/connect-in-conversation/).
2. For ones you can't connect for now, click **Upload a spreadsheet** and upload an exported report to use in the meantime.
3. Once connected, ask again.

**If it still doesn't work**: Members and Viewers don't see **Connect X**, and can only upload a spreadsheet or ask an Editor to connect it. For platforms without a ready way to connect, see [Connect other platforms and your own systems](/en/data/other-platforms/).

One line for agents: run event `connect_offer`.

## "X" is read-only for now, so changes can't be made yet

You ask Kumi to pause ads or adjust a budget, and a line under the answer says ""Meta Ads" is read-only for now, so this can't be done yet: pause campaigns", with **Turn on write access** next to it; the ontology's data status says "X is read-only: …".

**Why it happens**: there are three cases, and the status says which one: the authorization scope doesn't include permission to change ads (reauthorize and tick write permission); the integration has no write actions yet (they need adding); or the MCP connection doesn't have the tool this action needs yet. Also, Free can't change ad platform settings through integrations.

**What to do**:

1. Click **Turn on write access**, and Kumi walks you through it in the conversation: adding write actions, or opening the authorization page for you to reauthorize with write permission ticked.
2. When done, say "Pause this campaign" again, and a confirmation card appears.
3. On Free you'll see "The Free plan can't change ad platform settings through integrations. Upgrade to use it". See [Out of credits, hit a plan limit, not enough seats](/en/troubleshoot/plans-limits/).

**If it still doesn't work**: adding write actions requires Editor or above; reauthorizing a shared account requires the owner. For detailed steps, see [Turn on write access](/en/data/write-permissions/).

One line for agents: data status `read_only`; billing code `plan_required` (`feature: "writeActions"`).

## The last connection test of the X MCP connection failed. Test it again before using it

The "Data connections" section of the ontology overview or the data status says "The last connection test of the X MCP connection failed. Test it again before using it"; or possibly "The X integration is still a draft; publish it to use it" or "The X integration doesn't have the action this data needs yet".

**Why it happens**: the ontology needs to fetch data from this integration or MCP server, but the connection itself isn't ready: the test failed, it's still a draft, or the action or tool this data needs is missing. Metrics related to the ontology then show "Can't calculate yet".

**What to do**:

1. Click the fix link next to the status to go to this connection in **Connections**.
2. MCP: read "Connection test failed: reason" and check the server address; if authorization isn't complete, click **Reauthorize** in ⋯, then click **Retest**.
3. Draft integration: read-only integrations Kumi connected in a conversation (Meta, Google Ads, GA4 and Shopify from built-in templates, and other platforms you confirmed on a confirmation card) are published automatically once credentials are filled in and the test call passes; GA4 is published as soon as the authorization connects. If it wasn't published, read the reason after "Not published yet:" on the connection page. Drafts you created manually on the integration page need an Editor to click **Publish**.
4. Missing action: tell Kumi "Add the action this data needs to the X integration".

**If it still doesn't work**: when you only have read access, the interface says "Agents can call this server once the owner fixes it and the retest passes."; ask the owner to deal with it.

One line for agents: data status `missing_integration`.

## Not filled in yet. Only the owner can fill in workspace credentials, and the integration can't be used until they do.

You see this when opening an integration with "One set of credentials for the whole workspace"; or the status tag says "Invalid credentials".

**Why it happens**: shared credentials are filled in by the owner, and everyone reads data with the same account. Until they're filled in, the integration can't be used; "Invalid credentials" means the platform rejected the credentials that were filled in (for example, the key was revoked).

**What to do**:

1. When you're not the owner, click **Notify owner** next to it, and the owner receives the request.
2. The owner opens the integration, prepares the credentials following **What to do in X**, fills them in or updates them, saves, and runs a test call.
3. Go back to the conversation and ask again.

**If it still doesn't work**: when the owner disconnects or clears the workspace credentials, every member's calls through this integration fail until they're filled in or authorized again. For how credentials are stored, see [Data security and privacy](/en/account/privacy-security/).

One line for agents: integration connection status `reauth` (shown as "Invalid credentials" for client credentials) or not connected, `disconnected`.

## This connection request has expired

When connecting to Kumi from an AI client such as Claude, ChatGPT or Cursor, the browser opens Kumi's authorization page and shows "This connection request has expired"; or the workspace dropdown shows "Owner turned off external connections"; or your connection is marked **Paused** under "Connected apps".

**Why it happens**: a connection request is valid for 10 minutes, can be used once, and can only be continued in the browser that opened when the connection started. When the workspace owner turns off "Allow external AI clients", that workspace can't be chosen and existing connections are paused.

**What to do**:

1. Request expired: go back to the client that started the connection, connect to Kumi again, and finish in the same browser.
2. The authorization page says "Sign in first": after signing in, you return to this page to continue.
3. The workspace was turned off: switch to another workspace, or ask the owner to turn on **Allow external AI clients** under **Workspace settings → Connected apps**. Once turned back on, previous connections are restored without reauthorizing.

**If it still doesn't work**: disconnect this client under **Workspace settings → Connected apps**, then reconnect following the "How to connect" steps. For each client's steps, see [Connect Kumi in your AI assistant](/en/dev/mcp-connect/); for insufficient permissions when calling, see [Can't see, can't edit, invite link expired, sign-in problems](/en/troubleshoot/access/).

One line for agents: the OAuth authorization request expired; when a token is invalid, MCP returns 401 `invalid_token`, and the client needs to reauthorize.

## Related articles

- [Connections: integrations, MCP, data packs, read and write](/en/data/connections-overview/)
- [Connect data in a conversation: connect what's missing](/en/data/connect-in-conversation/)
- [Connect MCP servers](/en/data/mcp-connections/)
- [Find by symptom](/en/troubleshoot/)
