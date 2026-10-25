---
title: Connect GA4
description: Once GA4 is connected, Kumi can answer where your website traffic comes from, which landing page caught the ad traffic, and how many key events were completed. Read-only.
type: how-to
audience: human
assets: [connection, ontology]
capabilities: [D06]
philosophy: [answer-first, traceable-numbers]
roles: [owner, editor]
verified: 2026-10-25@fff2ba85
---

Connecting GA4 lets Kumi use a Google account with view access to read, live, the daily sessions, engaged sessions and key events of your GA4 property, split by source / medium, campaign name and landing page. Once it's connected, when the ad lead at "Kumi Demo" asks "How many sessions did Meta ads bring in during Singles' Day week, and how many did the "Silver-Gray Runner" landing page catch?", Kumi gets the sessions from GA4 and the spend from Meta and answers with both side by side.

Ad platforms only know how much was spent and how many clicks there were; what happens after a visitor lands on your site is web analytics territory. GA4 fills in exactly that gap, so "spend → sessions → key events → orders" can be read as one chain. Kumi drafts the connection from the official documentation, runs the test call, publishes, and merges GA4 data into the team's ontology. You only create an OAuth client on the Google side and authorize once. That's [answer first, build second](/en/philosophy/answer-first/). GA4 numbers have their quirks (the last two days still change, rows with few users are hidden), and Kumi states them in the answer. See [Get it right, and be able to say how](/en/philosophy/traceable-numbers/). This connection is read-only and only needs read-only permissions.

:::note[Before you start]
- **Who can do this**: an editor can have Kumi build the connection; the Client Secret and the team-shared authorization are handled by the workspace owner.
- **What you need**: admin access to a Google Cloud project (to create an OAuth client), a Google account with at least the "Viewer" role on the GA4 property, and the property ID.
- **Property ID**: digits only, found under **Admin → Property settings** in GA4. It's not the measurement ID starting with `G-`.
:::

## The fastest way: tell Kumi in one sentence

> Connect GA4. The property ID is 312345678.

> Where did our website traffic come from last week? (If it isn't connected yet, **Connect GA4** appears under the answer.)

> Connect Google Analytics. I want to see the key event rate for each landing page.

Kumi enters connect mode (the page header shows **Connecting GA4**) and drafts the integration from GA4's standard read actions. The confirmation card says "New integration "GA4": 1 action", the authentication method OAuth, and "A read-only integration built to the standard: once the credentials are in and a test call passes it's published automatically, so Kumi can use it right away". You click **Allow**, then **Connect** on the card.

## What Kumi does and what you do

| Kumi does | You do |
|---|---|
| Drafts the integration from the official documentation: address, OAuth settings, read-only scope `analytics.readonly`, 1 read action | Click **Allow** on the confirmation card |
| Lists the callback URL and the scopes to tick on the connection page | Enable the API and create an OAuth client in Google Cloud |
| — | The owner enters the Client ID and Client Secret and authorizes |
| Runs a test call and publishes automatically if it passes; generates the ontology from the GA4 data pack | Tell Kumi the property ID |

## Connect step by step

1. **Enable the API.** In the Google Cloud Console, pick or create a project and enable "Google Analytics Data API" under **APIs & Services → Library**.
2. **Configure the OAuth consent screen.** Choose Internal or External. While an external app is in "Testing", add the accounts that will authorize as test users.
3. **Create an OAuth client.** Go to **Credentials → Create credentials → OAuth client ID** and choose "Web application" as the type. Copy the **Callback URL** from step 1 of **OAuth setup steps** on Kumi's connection page and paste it into "Authorized redirect URIs".
4. **Enter the Client ID and Client Secret.** Fill them in at step 2 and click **Save**.
5. **Authorize.** The owner clicks **Authorize**, signs in with a Google account that has at least "Viewer" on this property, and consents.
6. **Enter the property ID.** If you didn't tell Kumi at the start, it asks you for it. You can also fill it in under **GA4 property ID** in the ontology settings.
7. **Go back to the conversation.** Click **Back to conversation**, and Kumi finishes the answer.

## What you can get by default once connected

GA4 uses a single read action, "Report", which fetches data aggregated by day. Two object types appear in the ontology:

| Object type | What it is | Split by |
|---|---|---|
| **Daily sessions** | The website's daily sessions, engaged sessions and key events | Source / medium, source, medium, campaign name |
| **Daily landing page sessions** | Daily sessions and key events for each landing page | Landing page (path without query parameters) |

Metrics: Sessions, Engagement rate (engaged sessions ÷ sessions), Key events, Key event rate, Landing page sessions, Landing page key event rate. An "engaged session" is a session that lasted more than 10 seconds, viewed 2 or more pages, or completed a key event.

## What each option means

| Option | Where | Meaning | Default |
|---|---|---|---|
| **GA4 property ID** | Ontology settings | Which property to read, digits only | None; required |
| Credential mode: "One set of credentials for the whole workspace" | Connection page | The owner authorizes once and everyone shares that Google account | Use when the team shares it |
| Credential mode: "Each person connects and uses their own account" | Connection page | Everyone authorizes with their own Google account and only sees the data they have access to | — |

The credential mode is part of the integration definition. To change it, click **Ask Kumi to refine** on the connection page.

## What you'll see when it's done

- The integration card shows **Connected**; "GA4" now appears under **Workspace → Connections → Integrations** with the status **Published**.
- Ask "Which landing page had the most sessions last week?" and the answer states which metric it used, and you can expand it to see how it was calculated.

Once connected, you can ask:

> Which source / medium did last week's website sessions come from?

> Which landing page has the highest key event rate?

> How many sessions did facebook / paid_social bring in during Singles' Day week?

## Common situations and limits

- **The last two days still change**: GA4 data keeps updating for 24–48 hours, so don't treat it as final. Kumi reminds you when it answers.
- **Rows with few users are hidden**: with Google signals turned on and in similar cases, GA4 applies thresholds to rows with few users, so totals can come out low.
- **"(not set)" is a normal value**: it's what you get when the source or campaign isn't available. A high share means something is wrong with UTMs or auto-tagging.
- **"Conversions" are now called "key events"**: marking an event as a key event doesn't apply to past data.
- **Revenue follows store orders**: GA4 purchase revenue is supporting evidence only. To calculate revenue, connect [Shopify](/en/data/shopify/).
- **User-level detail isn't available**: the GA4 reporting API only returns aggregated numbers.
- **While an external OAuth app is still in "Testing", authorization expires after 7 days.** For long-term use, publish it to production.

## Common questions

<details>
<summary>Authorization succeeded, but no numbers come back?</summary>

The authorizing account doesn't have "Viewer" or higher on this property, or the property ID was entered as the measurement ID starting with `G-`. Check, then reauthorize with a different account or correct the ID.
</details>

<details>
<summary>The message says the API isn't enabled?</summary>

Enable "Google Analytics Data API" in your Google Cloud project, then try again a few minutes later.
</details>

<details>
<summary>Both GA4 and Ptengine are connected. Which one is used when I ask about sessions?</summary>

Both appear in the ontology, each with its own metric names (for example "Sessions" and "Site sessions"). Name the source when you ask, or set which one the team looks at by default in the ontology. See [Define a metric](/en/ontology/define-metric/).
</details>

<details>
<summary>GA4's "source / medium" doesn't match the ad platform's campaigns?</summary>

GA4 identifies campaigns from the UTMs a visit carries or from Google Ads auto-tagging. When an ad link has no utm_campaign, the visit is recorded under "(not set)" or a generic source. Ask your ad colleagues to add campaign parameters to every ad's landing page; sessions from then on can be matched by campaign name, but past data won't be backfilled. If Kumi notices a high share of (not set) when answering, it points this out in the answer.
</details>

<details>
<summary>If I switch to a different property, do numbers I asked about before change?</summary>

Yes. Once the GA4 property ID in the ontology settings changes, all GA4 metrics from then on come from the new property, including the results you get when you ask again in an old conversation you reopen. Answers saved to the Library keep the numbers from that time.
</details>

For more symptoms, see [Can't connect, authorization expired, or no data](/en/troubleshoot/connections/).

## Related articles

- [Connect data in a conversation: connect what's missing](/en/data/connect-in-conversation/)
- [Connect Ptengine](/en/data/ptengine/)
- [Connect Google Ads](/en/data/google-ads/)
- [Ask for numbers in one sentence, and understand the definitions and evidence in the answer](/en/ask/ask-data/)
