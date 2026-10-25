---
title: Connect Meta Ads
description: Once connected, Kumi can answer spend, ROAS and conversions by campaign directly. Read-only by default; with write access turned on, it can pause campaigns and adjust budgets after you confirm.
type: how-to
audience: human
assets: [connection, ontology]
capabilities: [D03, D13]
philosophy: [answer-first, one-gate]
roles: [owner]
verified: 2026-10-25@fff2ba85
---

Connecting Meta Ads lets Kumi use your team's system user token to read, live, the daily spend, impressions, clicks and purchase conversions of every campaign in your Meta ad account. Once it's connected, when the ad lead at "Kumi Demo" asks "Which campaign had the lowest ROAS during Singles' Day week?", Kumi fetches those 7 days from Meta, calculates the team's "ROAS (platform-reported)", answers "Silver-Gray Runner · Retargeting" with a ROAS of 1.2, and writes the calculation under the answer.

The point of this step is [answer first, build second](/en/philosophy/answer-first/): Meta is one of the platforms Kumi has a built-in template for (the other three are Google Ads, GA4 and Shopify), so you only do the one thing Kumi can't: generate a token in Meta Business Manager and paste it in. Kumi does the rest: building the connection, the test call and publishing. You end up with a read-only connection the whole team shares (a capability asset) and a question that's already answered. If the shared ontology is still empty (or is still an unconfirmed default ontology) and you can publish the shared ontology, you also get an ontology generated from Meta's default definitions, so from then on everyone who asks about ROAS gets the same calculation. It's read-only by default and Kumi won't change your ads. To pause or adjust budgets, you have to turn on write access separately, and every run still needs you to click allow on a confirmation card. That's [the same confirmation gate](/en/philosophy/one-gate/).

:::note[Before you start]
- **Who can do this**: the workspace owner. The token is a workspace credential shared by the whole team, so only the owner can enter it. An editor can have Kumi build the connection, then click **Notify owner** on the card.
- **What you need**: admin access to Meta Business Manager, to generate an access token for a "system user" and assign the ad accounts you want to analyze to that system user.
- **Read-only is enough**: asking for numbers only needs the `ads_read` permission. If you later want Kumi to pause campaigns or change budgets, add `ads_management`.
- **Plans**: read-only questions work on every plan; writing back to ad platforms requires Starter or above.
:::

## The fastest way: tell Kumi in one sentence

> Connect Meta Ads for me.

> How much did we spend on Meta yesterday? (If it isn't connected yet, **Connect Meta** appears under the answer.)

> Connect Meta. I want to see each campaign's ROAS for Singles' Day week.

Kumi builds a read-only connection from the built-in template, without a confirmation card for this step. An integration card "Meta Ads" appears in the conversation with the status **Not connected** and a **Connect** button. Clicking it opens the connection page where you enter the token.

## What Kumi does and what you do

| Kumi does | You do |
|---|---|
| Builds the "Meta Ads" integration from the built-in template (address, authentication method, 3 read actions) | — |
| Tells you what to prepare in Meta | Generate a system user token in Business Manager |
| Opens the connection page for the token | Paste the token and save |
| Runs a test call with "Ad account list" and publishes automatically if it passes | — |
| Lists the ad accounts the token can see | If there are several, pick one |
| If the shared ontology is still empty (or is still an unconfirmed default ontology) and you can publish the shared ontology, generates your team's ontology from Meta's default definitions; returns to the conversation and finishes the answer | Look over the default definitions and click **Confirm** on Home |

## Connect step by step

1. **Create a system user in Meta.** In Business Manager, open **Business settings → Users → System users** and create a system user (or pick an existing one). Steps 1–3 are also listed under **What to do in Meta** at the top of **Auth and connection** on the connection page, starting with "You'll need: admin access to Meta Business Suite. About 5 minutes.", with an **Open system user settings** link.
2. **Assign ad accounts.** Assign the ad accounts you want to analyze to this system user. If you skip this, the accounts can't be read later.
3. **Generate a token.** Click **Generate token** and tick only `ads_read`. System user tokens can be set to never expire, which suits long-term team use. Copy it.
4. **Enter the token in Kumi.** Click **Connect** on the card in the conversation; the connection page opens on top of the conversation. Paste the token into the **Token** field in the **Auth and connection** section, and click **Save credentials**. The token is entered only on the connection page; neither Kumi nor the conversation can see it. Saved values aren't shown again, and entering a new value replaces them.

   ![The Meta Ads connection page: paste the system user token here](/screenshots/en/meta-credentials.webp)

5. **Wait for the test call.** If it passes, the integration is published automatically: the connection page opened in the conversation closes by itself, leaving one message, "“Meta Ads” is connected", and the integration card changes to **Connected**. If you opened the connection page from elsewhere, you'll see "Credentials saved, test call passed — published automatically".
6. **Pick an ad account.** If the token can see only one account, it's used directly. If it can see several, Home or the conversation lists the account names; click one to choose.
7. **Kumi carries on.** The card first shows yesterday's Meta spend, then Kumi finishes answering your original question. If you opened the connection page from elsewhere, click **Back to conversation** at the top to return.

## What you can get by default once connected

The built-in template has only 3 read actions and no write actions:

| Action | What it reads |
|---|---|
| Ad account list | The ad accounts the token can see: ID, name, currency, time zone, status |
| Campaign list | The campaigns in one ad account: name, status, daily budget |
| Ad performance report | Spend, impressions, clicks, purchase conversions and conversion value, by campaign and by day |

Three object types appear in the ontology: **Ad account**, **Campaign**, **Daily ad spend**, along with these metrics: Spend, Impressions, Clicks, Conversions (platform-reported), Conversion value (platform-reported), **ROAS (platform-reported)** (conversion value reported by the platform ÷ spend), Cost per click, Click-through rate, Cost per conversion (platform-reported).

## What each setting means

These settings are on the shared ontology's overview page: in the **Settings** row under **Manage**, click **Edit settings** to open **Ontology settings**. Changes take effect as soon as you save; no need to publish again.

| Setting | Meaning | Default | What changes if you change it |
|---|---|---|---|
| **Meta ad account** | Which ad account to use (an ID starting with `act_`) | Chosen automatically when there's only one candidate | All Meta numbers are fetched from the new account from then on |
| **Meta purchase conversion type** | Which purchase counts as a conversion: omni-channel purchases, website purchases or Pixel purchases. Only one can be chosen | Omni-channel purchases | Meta conversions, conversion value and ROAS (platform-reported) are all calculated with the new type, and past numbers change too |
| **Meta ad account currency** | The account currency, for example CNY or JPY | Taken from the platform | For currencies without decimals, such as JPY and KRW, budgets are no longer divided by 100 |

## What you'll see when it's done

- Home shows "Meta connected — ask away", with yesterday's spend (compared with the day before), 2–3 follow-up questions, two definitions to settle and a **Confirm** button.
- "Meta Ads" now appears under **Workspace → Connections → Integrations**, with the status **Published**, **Connected** and "Last fetched {time}".

Once connected, you can ask:

> Which campaign had the lowest ROAS last week?

> How much did we spend each day over the last 7 days?

> How much more did we spend on Silver-Gray Runner campaigns during Singles' Day than the week before?

## Let Kumi pause campaigns and adjust budgets

A read-only connection can't change anything. To let Kumi pause or resume campaigns or adjust daily budgets:

1. In Meta, generate a new token for the system user with `ads_management` added, and replace the token on the connection page.
2. In a conversation, say "Pause the "Autumn Clearance" campaign". While the connection is still read-only, ""Meta Ads" is read-only for now, so this can't be done yet: pause campaigns" and **Turn on write access** appear under the answer.
3. Click **Turn on write access**. In this conversation, Kumi adds two write actions to the connection (change campaign status, change campaign daily budget) and shows a confirmation card; they're only added after you click **Allow**.
4. From then on, every pause, resume or budget change shows a confirmation card first, stating which campaigns change and to what.

For the full explanation, see [Turn on write access](/en/data/write-permissions/).

## Common situations and limits

- **Details are only available for the last 13 months**: most Meta breakdowns look back 13 months at most.
- **No data for the "7-day view" and "28-day view" attribution windows**: Meta stopped returning these two windows as of 2026-01-12. 1-day click, 7-day click, 28-day click and 1-day view are still available.
- **Platform-reported conversions not matching store orders is normal**: each platform attributes differently. To calculate from orders, see [Define a metric](/en/ontology/define-metric/).
- **When you query a long date range**, Kumi fetches it in 31-day chunks. When a single request returns too much data, it automatically splits the dates smaller and retries; you don't need to narrow the range.
- **Only campaigns using "campaign budget" can have their daily budget adjusted.** For campaigns whose budget is set on the ad set, Kumi stops and explains why.
- **When the token expires or is revoked**, the metrics and automated rules that use it can't get data, and the answer passes through the error Meta returned as is. A system user token isn't an OAuth authorization, so **Today** on Home won't show a "Connections to re-authorize" reminder (that one only covers OAuth connections such as Google Ads and GA4). Ask the owner to generate a new token in Meta Business Manager and paste it in **Auth and connection** in the integration details. See "Token-based connection stopped working" in [Can't connect, authorization expired, or no data](/en/troubleshoot/connections/).

## Common questions

<details>
<summary>It's connected, but Kumi is asking me for an ad account ID?</summary>

With a system user token, the ad account list is often empty. It isn't that there are no accounts; the token hasn't been assigned any yet. Enter the account ID starting with `act_` (shown under the account name in the top-left of Ads Manager, or after `act=` in the URL; digits alone are fine too, and `act_` is added automatically). Also assign this account to the system user in Business Manager. Kumi checks the format first, then does a test read to verify it.
</details>

<details>
<summary>The message says "This token doesn't have read access (ads_read) to this ad account"?</summary>

In Business Manager, assign this ad account to the token's system user and tick `ads_read`, or use a different token that can access it.
</details>

<details>
<summary>The message says "This token has expired or been revoked"?</summary>

The token expired or was deleted in Meta. Generate a new one and enter it on the connection page to replace the old one.
</details>

<details>
<summary>The message says "Couldn't find this ad account"?</summary>

The ID may be wrong, or this token can't see it. Check the account ID in Ads Manager and enter it again.
</details>

<details>
<summary>The message says "Meta is rate-limiting requests right now. Try again in a few minutes"?</summary>

Meta limits call frequency per app and per ad account. Wait a few minutes and ask again; **Today** on Home retries automatically at the next hour.
</details>

<details>
<summary>The message says "The Meta API version this integration uses has been retired"?</summary>

Meta has retired the API version this integration uses. Open the integration, click **Ask Kumi to refine**, and have Kumi move it to the version named in the message (the built-in template now uses v26.0).
</details>

<details>
<summary>The token is definitely valid, but the test call keeps failing?</summary>

If your Meta app has "Require App Secret" turned on, turn it off in the app settings, or generate the token with a different app that doesn't require it.
</details>

For more symptoms, see [Can't connect, authorization expired, or no data](/en/troubleshoot/connections/).

## Related articles

- [Connect data in a conversation: connect what's missing](/en/data/connect-in-conversation/)
- [Turn on write access: let Kumi pause ads and adjust budgets](/en/data/write-permissions/)
- [Define a metric](/en/ontology/define-metric/)
- [Watch your ads every day](/en/scenarios/daily-ad-watch/)
