---
title: Connect Google Ads
description: Once connected, Kumi answers Google Ads spend, conversions and ROAS with your team's definitions. Read-only by default; with write access turned on, it can pause campaigns or adjust budgets after you confirm.
type: how-to
audience: human
assets: [connection, ontology]
capabilities: [D04]
philosophy: [answer-first, one-gate]
roles: [owner, editor]
verified: 2026-10-25@c-connect
---

Connecting Google Ads lets Kumi use a Google account your team authorizes to read, live, the daily spend, impressions, clicks, conversions and conversion value of every campaign in your Google Ads customer account. Once it's connected, when the ad lead at "Kumi Demo" asks "Which had the higher ROAS during Singles' Day week, Google or Meta?", Kumi fetches 7 days from each, calculates both with "ROAS (platform-reported)", and compares them side by side in one table.

Google Ads is one of the platforms Kumi has a built-in template for: say "Connect Google Ads" and Kumi builds the connection on the spot from a read-only template written and tested in its code. There's no confirmation card and no waiting for it to be drafted. Three things on the Google side can only be obtained by a person: an OAuth client (Client ID and Client Secret), one account authorization, and a developer token. Everything else (building the connection, listing what to do in Google and the callback URL to copy, the test call, publishing, generating the ontology, and the first number once it's connected) Kumi does. That's [answer first, build second](/en/philosophy/answer-first/). You end up with a read-only connection the team shares, and Google Ads data joins the same ontology, using the same ROAS (platform-reported) as Meta. To pause or adjust budgets, you have to turn on write access separately, and every run needs you to allow it on a confirmation card. See [the same confirmation gate](/en/philosophy/one-gate/).

:::note[Before you start]
- **Who can do this**: an editor can have Kumi build the connection; the Client Secret, the developer token and the team-shared authorization have to be filled in or completed by the workspace owner (the card and the connection page have a **Notify owner** button).
- **What you need**: admin access to a Google Cloud project (to create an OAuth client), a Google account that can see the target ad account, and a Google Ads manager account (MCC, for the developer token). All of these are your own.
- **How long**: about 15 minutes. The first Basic access application for a developer token takes a few business days; meanwhile you can upload a spend sheet.
- **Plans**: read-only questions work on every plan; writing back to ad platforms requires Starter or above.
:::

## The fastest way: tell Kumi in one sentence

> Connect Google Ads.

> How much did we spend on Google Ads yesterday? (If it isn't connected yet, **Connect Google Ads** appears under the answer; clicking it does the same.)

An integration card "Google Ads" appears in the conversation right away, showing **Integrations · Draft · Not connected** with a **Connect** button. Below the card, Kumi says: "“Google Ads” is set up — there's one step only you can do: click “Connect” on the card above and follow the steps there: create an OAuth client in Google Cloud, authorize, then enter your Google Ads developer token (read-only access is enough; all of this is entered on the integration page and I never see it). Once it's connected you can ask about your Google Ads numbers right away." If you asked for a number, the last sentence becomes "Once it's connected I'll go straight on and answer “How much did we spend on Google Ads yesterday?”". It's followed by "If you have an exported sheet, you can also upload it in the message box first and I'll work from that."

## Authorize with Kumi's app: just click "Allow"

When your Kumi has Kumi's own Google app turned on (configured at deployment, see below), you can skip all the Google Cloud and OAuth client steps:

1. Say "Connect Google Ads" and the card's main button is **Authorize Google Ads** (for workspace owners; editors see **Connect**, which says the workspace owner authorizes and offers **Notify owners**). The **Connect Google Ads** button under an answer and the Google Ads tile in onboarding work the same way and go straight to Google.
2. In the new window, pick the Google account that can see your ad accounts and click **Allow**. Kumi only reads.
3. The window shows "Connected to Google Ads" and closes itself. Back in the conversation the connection is already published; with one customer account it's used right away, with several you pick one on the card, and the first number follows.

If the authorization worked but the account can't be used (for example it isn't linked to any Google Ads account), the window doesn't say "Connected"; it says "Authorized, but Google Ads can't be used yet" with the fix — click **Reconnect** to use another account. For manager-account access, still fill `login-customer-id` under **Extra request headers**; no developer token is needed (Google stopped using it in September 2026).

If your company wants its own Google Cloud project, the owner expands **Use your own OAuth app** on the connection page and enters a Client ID and Client Secret as in "Connect step by step" below; to switch back, click **Use Kumi's app** at the top. Disconnecting only removes Kumi's copy of the authorization — to fully revoke it, remove Kumi under Security → Third-party apps in your Google Account.

## What Kumi does and what you do

| Kumi does | You do |
|---|---|
| Builds the "Google Ads" integration from the built-in template: Google Ads API v25, Google authorization (scope `adwords`, offline access), the `developer-token` and `login-customer-id` headers, 2 read actions | — |
| Lists what to do in Google, the callback URL and the scopes to tick on the connection page | Enable the API and create an OAuth client in Google Cloud |
| — | The owner enters the Client ID and Client Secret, authorizes, then enters the developer token |
| Once everything is in, runs a test call and publishes automatically if it passes | — |
| Lists the customer accounts this account can access; shows the first number and returns to the conversation to answer | If there are several customer accounts, pick one |

## Connect step by step

1. **Open the connection page.** Click **Connect** on the card. The integration details open on top of the conversation, so you never leave it. While it isn't connected, **Auth and connection** sits at the top (above the name and description), and its first box, **What to do in Google**, is already expanded. It starts with "You'll need: a Google Cloud project and a Google Ads manager account (MCC, for the developer token). About 15 minutes; …", followed by each step on the Google side, with two links: **Enable the Google Ads API** and **About developer tokens**. There's no **Publish** button at the top for now: it publishes automatically once connected.
2. **Enable the API.** In Google Cloud Console, create (or pick) a project and enable the Google Ads API under **APIs & Services → Library**.
3. **Set up the OAuth consent screen.** Choose Internal if your company uses Google Workspace; otherwise choose External and set the publishing status to In production — while it stays in Testing, the authorization expires after 7 days. Read-only access doesn't need Google's review: if the consent screen says the app isn't verified, click Continue.
4. **Create an OAuth client.** Go to **Credentials → Create credentials → OAuth client ID** and choose "Web application". In step 1 of **OAuth setup steps**, **Create an OAuth app on the platform**, copy the **Callback URL** and paste it unchanged into "Authorized redirect URIs". The scopes to tick are listed there too, ready to copy.
5. **Enter the Client ID and Client Secret.** Fill in both at step 2, **Enter the client ID and client secret** (the Client Secret is required), and click **Save**. If you change the Client ID, the existing authorization is cleared and you need to authorize again.
6. **Authorize.** The owner clicks **Authorize** at step 3, signs in in the new window with a Google account that can see the ad accounts, and consents. The connection page says "Authorization complete".
7. **Enter the developer token.** In your Google Ads manager account, go to **Tools → API Center**, copy the developer token, and enter it in the required `developer-token` under **Extra headers**. If a manager account manages the ad accounts, also enter the manager account's 10-digit ID in `login-customer-id`; leave it empty if you authorize with the ad account directly. Click **Save headers**. A token with only test access can read test accounts only; apply for Basic access.
8. **Wait for auto-publish.** Once the authorization and the required headers are in, Kumi runs a test call and publishes automatically if it passes. The connection page opened in the conversation then closes by itself, leaving one message: "“Google Ads” is connected". If it doesn't pass, you'll see "Not published yet:" followed by the concrete fix; see "How to fix errors" below.
9. **Pick a customer account.** On the card in the conversation: when the authorized account can access several customer accounts, the card asks "Google Ads is connected — which Google Ads customer ID?"; click one. If there's only one, it's used directly. If no candidates can be listed, the card says "No Google Ads customer ID to choose from — enter the ID directly": 10 digits, and `123-456-7890` with dashes works too. Click **Verify and use**; Kumi does a test read first and only uses it if that passes. If the ID itself is wrong (not found, or a manager account), the reason appears under the field. If the problem is on the platform side (a test-only developer token, missing permissions, the API not enabled, rate limits), the field isn't marked wrong; the card says "No need to change the ID — the problem is on the platform side: …" with an **Open integration** button. If your team already confirmed the shared ontology's definitions, this step doesn't appear on the card; enter the ID under **Google Ads customer ID** in the ontology settings.
10. **See the first number.** The card first shows the spend of the Google Ads account you just connected, for example "Spend · Yesterday (10/24) · Google Ads" ¥2,990, +12% vs. the day before. Then Kumi finishes answering your original question.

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
| **Google Ads customer ID** | Conversation card, ontology settings | The 10-digit customer account ID | Google Ads numbers are fetched from the new account from then on |
| `developer-token` | **Extra headers** on the connection page (required) | The developer token from "API Center" in your Google Ads manager account | Until it's filled in, the integration counts as "Not connected" |
| `login-customer-id` | **Extra headers** on the connection page (optional) | The manager account's 10-digit ID, when a manager account manages the client accounts | When empty, client accounts are accessed with the authorized account's own permissions |
| Credential mode: "One set of credentials for the whole workspace" | **Auth and connection** on the connection page | The owner authorizes once and everyone shares that account (the default) | — |
| Credential mode: "Each person connects and uses their own account" | Same as above | Everyone authorizes once with their own Google account; the developer token is still entered once by the owner | Each person sees the data their own account can access |

The credential mode is part of the integration definition. To change it, click **Ask Kumi to refine** at the bottom of the connection page and tell Kumi in one sentence.

## What you'll see when it's done

- The integration card shows **Connected**; "Google Ads" now appears under **Workspace → Connections → Integrations** with the status **Published**. On the connection page, **What to do in Google** collapses to one line reading "Connected with these steps", and you can still expand it.
- Ask "What was the ROAS of each Google Ads campaign last week?", and the answer states underneath that it used ROAS (platform-reported).

## Let Kumi pause campaigns and adjust budgets

Google Ads uses the same `adwords` scope for reading and writing, so you don't need to authorize again. You only need to add two write actions to the integration (change campaign status, change campaign budget). Say "Pause "Brand terms · Silver-Gray Runner"" in a conversation, **Turn on write access** appears under the answer, click it and allow it on the confirmation card. From then on, every pause, resume or budget change shows a confirmation card first. See [Turn on write access](/en/data/write-permissions/).

## Common situations and limits

- **Conversions and conversion value for the last 30 days still change**: Google Ads records conversions by click date and keeps backfilling for weeks afterwards.
- **Amounts are in millionths**: the spend returned by the platform has to be divided by 1,000,000. Kumi does the conversion for you.
- **Long date ranges are fetched in 7-day chunks**: Google Ads returns at most 10,000 rows per page and the page size can't be changed. If a single request is still too large, it's split smaller and retried automatically.
- **While the consent screen stays in "Testing", authorization expires after 7 days** and you have to authorize again. Setting the publishing status to In production avoids this.
- **A budget may be shared by several campaigns**: changing a shared budget also changes the other campaigns using it, and the confirmation card says so.
- **One change at a time, no retry on failure**: it either succeeds or fails as a whole, and Kumi won't send it again automatically.

## How to fix errors

When a test call, an ID check or a regular question fails, Kumi says what the problem is and where to fix it, instead of just giving a status code:

| What you see | What to do |
|---|---|
| "Your Google Ads developer token only has test access, so it can only read test accounts…" | Apply for Basic access under **Tools → API Center** in your manager account; once it's approved, nothing else needs to change |
| "Google Ads doesn't accept this developer token…" | Copy it again from the API Center and paste it into `developer-token` under **Extra headers** |
| "The authorized Google account can't access this client account directly…" | If it's managed through a manager account, enter the manager's 10-digit ID in `login-customer-id`, or authorize again with an account that has direct access |
| "That's a manager account (MCC), which has no ad data of its own…" | Pick one of the client accounts under it, and enter the manager account's ID in `login-customer-id` |
| "Google Ads API isn't enabled in your Google Cloud project yet…" | Enable it under **APIs & Services → Library** in Cloud Console, then try again a few minutes later |
| "The authorized Google account isn't linked to any Google Ads account…" | Authorize again with an account that can sign in to Google Ads |
| "This Google Ads client account isn't enabled…" or "This Google Ads client account can't be found: check the 10-digit customer ID (shown under the account name at the top right of Google Ads)" | Use an active client account, or check the ID |
| "Some required permissions weren't granted…" | Authorize again on the integration page and tick every box on the consent screen |

## Common questions

<details>
<summary>It keeps showing "Not connected"?</summary>

Most likely `developer-token` hasn't been filled in yet. **Extra headers** says "Required headers still missing: developer-token. The connection is complete once they're filled in."
</details>

<details>
<summary>I'm an editor and can't enter the Client Secret or the developer token?</summary>

Workspace-shared credentials can only be entered by the owner. Click **Notify owner** and ask them to enter the Client ID and Client Secret, complete the authorization, then enter the developer token.
</details>

For more symptoms, see [Can't connect, authorization expired, or no data](/en/troubleshoot/connections/).

## Related articles

- [Connect data in a conversation: connect what's missing](/en/data/connect-in-conversation/)
- [Connect Meta Ads](/en/data/meta/)
- [Turn on write access: let Kumi pause ads and adjust budgets](/en/data/write-permissions/)
- [Define a metric](/en/ontology/define-metric/)
