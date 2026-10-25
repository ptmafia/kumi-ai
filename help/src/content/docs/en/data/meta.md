---
title: Connect Meta ads
description: Once connected, Kumi answers spend, ROAS and conversions by campaign — and, after you confirm, pauses campaigns and adjusts budgets.
type: how-to
audience: human
assets: [connection]
capabilities: [D03, D13]
roles: [owner]
verified: 2026-10-24
---

With Meta ads connected you can ask "Which campaign had the lowest ROAS last week?" and Kumi pulls live data from Meta and calculates it with your team's definitions.

:::note[Before you start]
- **Who can do this**: the workspace owner (the token is shared by the whole team, so only the owner can enter it).
- **You need**: admin access to Meta Business Manager, to create an access token for a "system user".
- **Read-only is enough**: asking questions only needs the `ads_read` permission. Add `ads_management` later if you want Kumi to pause campaigns or change budgets.
:::

## The fastest way: say it in a conversation

> Connect my Meta ads.

Kumi creates a read-only connection from the built-in template and shows a card with a **Connect** button. All you do is paste the token.

## Steps

1. **Prepare a token in Meta**: in Business Manager, go to **Business settings → Users → System users**, create (or pick) a system user, assign the ad accounts you want to analyze to it, then **Generate token** with the `ads_read` permission. System user tokens can be set to never expire, which suits a team.
2. **Paste the token in Kumi**: choose **Connect** on the card in the conversation, paste the token and save. Tokens are only entered on the connection page; neither Kumi nor the conversation can see them.

   ![The Meta ads connection page: paste the system user token here](/screenshots/en/meta-credentials.webp)

3. **Automatic test and publish**: Kumi makes one test call and, if it passes, publishes the connection automatically.
4. **Pick an ad account**: with a single account, Kumi just uses it; with several, you'll be asked once — on the home page or in the conversation.
5. **Back to the conversation**: Kumi finishes your question and creates your team's ontology from Meta's default definitions, such as "ROAS (platform-reported) = conversion value reported by the platform ÷ spend".

## Try asking

> Which campaign had the lowest ROAS last week?

> How much did we spend each day for the last 7 days?

> List campaigns with ROAS below 1.5 for 3 days in a row and alert their owners.

## Let Kumi pause campaigns and change budgets

1. In Meta, add the `ads_management` permission to the system user's token (you'll need to generate a new token), then replace the token on Kumi's connection page.
2. Say "Pause the Fall clearance campaign" in a conversation. If the connection is still read-only, a **Turn on write access** button appears under the answer. Choose it and Kumi adds the **Pause campaign**, **Resume campaign** and **Adjust daily budget** actions to the connection; saving needs your confirmation.
3. After that, every pause or budget change shows a confirmation card first, listing which campaigns change and from what to what. Writing back to ad platforms needs a paid plan.

## FAQ

<details>
<summary>It connected, but Kumi asks for my ad account ID.</summary>

With system user tokens the ad account list is often empty — not because there are no accounts, but because none has been assigned to the token yet. Enter the account ID starting with `act_` (shown under the account name at the top left of Ads Manager, or after `act=` in the URL; the digits alone also work). Also assign that account to the system user in Business Manager.
</details>

<details>
<summary>It says the token can't read this ad account.</summary>

In Business Manager, assign the ad account to the system user that owns the token and grant `ads_read` — or use a token that can access it.
</details>

<details>
<summary>The daily budget change was blocked.</summary>

Only campaigns that use campaign budget have a campaign-level daily budget. For campaigns budgeted at the ad set level, Kumi won't make the change and tells you why.
</details>

<details>
<summary>The token is valid, but the test call keeps failing.</summary>

If your Meta app has "Require App Secret" turned on, turn it off in the app settings, or generate the token from an app that doesn't require it.
</details>

## Related articles

- [Connect data from a conversation](/en/data/connect-in-conversation/)
- [Confirmation cards: when Kumi asks, how to edit, how to undo](/en/ask/confirm-cards/)
- [Define a metric](/en/ontology/define-metric/)
