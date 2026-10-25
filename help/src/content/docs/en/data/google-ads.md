---
title: Connect Google Ads
description: Once connected, Kumi answers Google Ads spend, conversions and ROAS with your team's definitions. Read-only by default; with write access turned on, it can pause campaigns or adjust budgets after you confirm.
type: how-to
audience: human
assets: [connection, ontology]
capabilities: [D04]
philosophy: [answer-first, one-gate]
roles: [owner, editor]
verified: 2026-10-25@fff2ba85
---

Connecting Google Ads lets Kumi use a Google account your team authorizes to read, live, the daily spend, impressions, clicks, conversions and conversion value of every campaign in your Google Ads customer account. Once it's connected, when the ad lead at "Kumi Demo" asks "Which had the higher ROAS during Singles' Day week, Google or Meta?", Kumi fetches 7 days from each, calculates both with "ROAS (platform-reported)", and compares them side by side in one table.

Unlike Meta, Google Ads needs three credentials: an OAuth app (Client ID and Client Secret), an account authorization, and a Google Ads developer token. A person has to get these on the Google side; Kumi can't. Everything else (drafting the connection from the official documentation, spelling out the scopes to tick and the callback URL, the test call, publishing, generating the ontology) Kumi does in the conversation. That's [answer first, build second](/en/philosophy/answer-first/). You end up with a read-only connection the team shares, and Google Ads data joins the same ontology, using the same ROAS (platform-reported) as Meta. It's read-only by default. To pause or adjust budgets, you have to turn on write access separately, and every run needs you to allow it on a confirmation card. See [the same confirmation gate](/en/philosophy/one-gate/).

:::note[Before you start]
- **Who can do this**: an editor can have Kumi build the connection; the Client Secret, the developer token and the team-shared authorization have to be filled in or completed by the workspace owner (the card and the connection page have a **Notify owner** button).
- **What you need**: admin access to a Google Cloud project (to create an OAuth client), a Google account that can see the target ad account, and the developer token from the "API Center" of your Google Ads manager account.
- **Plans**: read-only questions work on every plan; writing back to ad platforms requires Starter or above.
:::

## The fastest way: tell Kumi in one sentence

> Connect Google Ads.

> How much did we spend on Google Ads yesterday? (If it isn't connected yet, **Connect Google Ads** appears under the answer.)

> Connect Google Ads. We manage several client accounts under manager account 123-456-7890.

Kumi enters connect mode (the page header shows **Connecting Google Ads**), drafts the integration from Google Ads' standard read actions, and shows a confirmation card: "New integration "Google Ads": 2 actions", stating that it connects to googleads.googleapis.com, uses OAuth, and needs an extra developer-token header, with the last line "A read-only integration built to the standard: once the credentials are in and a test call passes it's published automatically, so Kumi can use it right away". You click **Allow**, then continue with **Connect** on the card.

## What Kumi does and what you do

| Kumi does | You do |
|---|---|
| Drafts the integration from the official documentation: address, OAuth settings, scope `adwords`, developer-token header, 2 read actions | Click **Allow** on the confirmation card |
| Lists the callback URL and the scopes to tick on the connection page | Create an OAuth client in Google Cloud and paste the callback URL |
| — | The owner enters the Client ID, Client Secret and developer token |
| Opens Google's authorization page | The owner signs in with a Google account that can see the ad account, and consents |
| Runs a test call and publishes automatically if it passes | — |
| Lists the customer accounts this account can access, generates the ontology, returns to the conversation to answer | If there are several, pick one |

## Connect step by step

1. **Enable the API in Google Cloud.** In the Google Cloud Console, pick or create a project and enable the Google Ads API under **APIs & Services → Library**. If it isn't enabled, calls are rejected with an error saying the API isn't enabled.
2. **Configure the OAuth consent screen.** Choose Internal or External. While an external app is in "Testing", add the Google accounts that will authorize as test users.
3. **Create an OAuth client.** Go to **Credentials → Create credentials → OAuth client ID** and choose "Web application" as the type. On Kumi's connection page, in step 1 of **OAuth setup steps**, "Create an OAuth app on the platform", copy the **Callback URL** and paste it unchanged into "Authorized redirect URIs".
4. **Enter the Client ID and Client Secret.** Fill in the two values Google gives you at step 2 on the connection page and click **Save**. If you change the Client ID, the existing authorization is cleared and you need to authorize again.
5. **Enter the developer token.** In **Extra headers**, find the required `developer-token`, enter the developer token from **API Center** in your Google Ads manager account, and click **Save headers**. Until all required headers are filled in, this integration counts as "Not connected".
6. **Authorize.** The owner clicks **Authorize** at step 3, signs in in the new window with a Google account that can see the target ad account, and consents. When it's done, the connection page says "Authorization complete"; if it doesn't pass, it says "Not published yet:" plus the reason.
7. **Pick a customer account.** When the authorizing account can access several customer accounts, Home or the conversation lists the candidates; click one to choose. You can also enter the 10-digit ID directly (without "-").
8. **Go back to the conversation.** Click **Back to conversation** at the top of the connection page, and Kumi finishes answering your original question.

<!-- shot: integration-credentials-modes | Integration details "Auth and connection": the three OAuth setup steps and developer-token in "Extra headers" -->

## What you can get by default once connected

| Action | What it reads |
|---|---|
| Accessible customer accounts | The customer account IDs the authorized Google account can access directly |
| Query (GAQL) | Account info (name, currency, time zone), campaigns (name, status, type), and spend, impressions, clicks, conversions and conversion value per campaign per day |

Three object types appear in the ontology: **Ad account**, **Campaign**, **Daily ad spend**. The metrics are shared with Meta: Spend, Impressions, Clicks, Conversions (platform-reported), Conversion value (platform-reported), ROAS (platform-reported), Cost per click, Click-through rate, Cost per conversion (platform-reported). When you ask for "spend across platforms", Meta and Google Ads are added together, and can also be broken down by platform.

## What each option means

| Option | Where | Meaning | What changes if you change it |
|---|---|---|---|
| **Google Ads customer ID** | Ontology settings | The 10-digit customer account ID, without "-" | Google Ads numbers are fetched from the new account from then on |
| Credential mode: "One set of credentials for the whole workspace" | **Auth and connection** on the connection page | The owner authorizes once and everyone shares that account (use when the team shares one ad account; the default) | — |
| Credential mode: "Each person connects and uses their own account" | Same as above | Everyone authorizes once with their own Google account; the developer token is still entered once by the owner | Each person sees the data their own account can access |
| `login-customer-id` header | Integration definition | The 10-digit ID of the manager account, when a manager account manages the customer account | Not present when calls don't go through a manager account |

The credential mode and headers are part of the integration definition. To change them, click **Ask Kumi to refine** at the bottom of the connection page and tell Kumi in one sentence.

## What you'll see when it's done

- The integration card shows **Connected**; "Google Ads" now appears under **Workspace → Connections → Integrations** with the status **Published**.
- Ask "What was the ROAS of each Google Ads campaign last week?", and the answer states underneath that it used ROAS (platform-reported).

## Let Kumi pause campaigns and adjust budgets

Google Ads uses the same `adwords` scope for reading and writing, so you don't need to authorize again. You only need to add two write actions to the integration (change campaign status, change campaign budget). Say "Pause "Brand terms · Silver-Gray Runner"" in a conversation, **Turn on write access** appears under the answer, click it and allow it on the confirmation card. From then on, every pause, resume or budget change shows a confirmation card first. See [Turn on write access](/en/data/write-permissions/).

## Common situations and limits

- **Conversions and conversion value for the last 30 days still change**: Google Ads records conversions by click date and keeps backfilling for weeks afterwards.
- **Amounts are in millionths**: the spend returned by the platform has to be divided by 1,000,000. Kumi does the conversion for you.
- **Long date ranges are fetched in 7-day chunks**: Google Ads returns at most 10,000 rows per page and the page size can't be changed. If a single request is still too large, it's split smaller and retried automatically.
- **While an external OAuth app is still in "Testing", authorization expires after 7 days** and you have to authorize again. For long-term use, publish the app to production.
- **A budget may be shared by several campaigns**: changing a shared budget also changes the other campaigns using it, and the confirmation card says so.
- **One change at a time, no retry on failure**: it either succeeds or fails as a whole, and Kumi won't send it again automatically.

## Common questions

<details>
<summary>Authorization succeeded, but the test call fails with a permission error?</summary>

The authorized Google account can't see this customer account, or `login-customer-id` isn't set when calling through a manager account. Reauthorize with an account that has access, or tell Kumi the manager account ID in the conversation and let it add the header.
</details>

<details>
<summary>It keeps showing "Not connected"?</summary>

Most likely `developer-token` hasn't been filled in yet. **Extra headers** on the connection page says "Required headers still missing: developer-token. The connection is complete once they're filled in."
</details>

<details>
<summary>I'm an editor and can't enter the Client Secret?</summary>

Workspace-shared credentials can only be entered by the owner. Click **Notify owner** and ask them to complete step 2 and the authorization.
</details>

For more symptoms, see [Can't connect, authorization expired, or no data](/en/troubleshoot/connections/).

## Related articles

- [Connect data in a conversation: connect what's missing](/en/data/connect-in-conversation/)
- [Connect Meta Ads](/en/data/meta/)
- [Turn on write access: let Kumi pause ads and adjust budgets](/en/data/write-permissions/)
- [Define a metric](/en/ontology/define-metric/)
