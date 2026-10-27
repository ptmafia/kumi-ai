---
title: Connect GA4
description: Once GA4 is connected, Kumi can answer where your website traffic comes from, which landing page caught the ad traffic, and how many key events were completed. Read-only.
type: how-to
audience: human
assets: [connection, ontology]
capabilities: [D06]
philosophy: [answer-first, traceable-numbers]
roles: [owner, editor]
verified: 2026-10-25@c-connect
---

Connecting GA4 lets Kumi use a Google account with view access to read, live, the daily sessions, engaged sessions and key events of your GA4 property, split by source / medium, campaign name and landing page. Once it's connected, when the ad lead at "Kumi Demo" asks "How many sessions did Meta ads bring in during Singles' Day week, and how many did the "Silver-Gray Runner" landing page catch?", Kumi gets the sessions from GA4 and the spend from Meta and answers with both side by side.

Ad platforms only know how much was spent and how many clicks there were; what happens after a visitor lands on your site is web analytics territory. GA4 fills in exactly that gap, so "spend → sessions → key events → orders" can be read as one chain. GA4 is one of the platforms Kumi has a built-in template for: say one sentence and Kumi builds the connection on the spot from a read-only template written and tested in its code, with no confirmation card. It's published as soon as the authorization connects, and GA4 data joins the team's ontology. You only create an OAuth client on the Google side, authorize once, and tell Kumi the property ID. That's [answer first, build second](/en/philosophy/answer-first/). GA4 numbers have their quirks (the last two days still change, rows with few users are hidden), and Kumi states them in the answer. See [Get it right, and be able to say how](/en/philosophy/traceable-numbers/). This connection is read-only and only needs read-only permissions.

:::note[Before you start]
- **Who can do this**: an editor can have Kumi build the connection; the Client Secret and the team-shared authorization are handled by the workspace owner.
- **What you need**: admin access to a Google Cloud project (to create an OAuth client), a Google account with at least the "Viewer" role on the GA4 property, and the property ID. The OAuth client is one you create yourself.
- **How long**: about 10 minutes.
- **Property ID**: digits only, found under **Admin → Property settings** in GA4. It's not the measurement ID starting with `G-`.
:::

## The fastest way: tell Kumi in one sentence

> Connect GA4.

> Where did our website traffic come from last week? (If it isn't connected yet, **Connect GA4** appears under the answer; clicking it does the same.)

> Connect Google Analytics. I want to see the key event rate for each landing page.

An integration card "Google Analytics 4" appears in the conversation right away, showing **Integrations · Draft · Not connected** with a **Connect** button. Below the card, Kumi says: "“Google Analytics 4” is set up — there's one step only you can do: click “Connect” on the card above and follow the steps there: create an OAuth client in Google Cloud and authorize it (read-only access is enough; it's entered on the integration page and I never see it). Once it's connected you can ask about your GA4 numbers right away." If you asked for a number, the last sentence becomes "Once it's connected I'll go straight on and answer “Where did our website traffic come from last week?”". It's followed by "If you have an exported sheet, you can also upload it in the message box first and I'll work from that."

## Authorize with Kumi's app: just click "Allow"

When your Kumi has Kumi's own Google app turned on, you can skip the Google Cloud and OAuth client steps below: the owner clicks **Authorize GA4** on the card (or **Connect GA4** under an answer), picks a Google account with at least Viewer access to the GA4 property in the new window, and clicks **Allow**. Once the window closes, enter the property ID on the card in the conversation and the first number appears. If your company wants its own Google Cloud project, expand **Use your own OAuth app** on the connection page; click **Use Kumi's app** to switch back.

## What Kumi does and what you do

| Kumi does | You do |
|---|---|
| Builds the "Google Analytics 4" integration from the built-in template: Data API v1beta, Google authorization (read-only scope `analytics.readonly`), 1 read action | — |
| Lists what to do in Google, the callback URL and the scopes to tick on the connection page | Enable the API and create an OAuth client in Google Cloud |
| — | The owner enters the Client ID and Client Secret and authorizes |
| Publishes automatically as soon as the authorization connects | — |
| Asks for the property ID and checks it by reading one day of data; shows the first number and returns to the conversation to answer | Enter the property ID |

## Connect step by step

1. **Open the connection page.** Click **Connect** on the card. The integration details open on top of the conversation, so you never leave it. While it isn't connected, **Auth and connection** sits at the top (above the name and description), and its first box, **What to do in Google**, is already expanded. It starts with "You'll need: a Google Cloud project and a Google account with at least Viewer access to the GA4 property. About 10 minutes.", followed by each step, with an **Enable the Google Analytics Data API** link. There's no **Publish** button at the top for now: it publishes automatically once connected.
2. **Enable the API.** In Google Cloud Console, create (or pick) a project and enable the "Google Analytics Data API" under **APIs & Services → Library**.
3. **Set up the OAuth consent screen.** Choose Internal if your company uses Google Workspace; otherwise choose External and set the publishing status to In production — while it stays in Testing, the authorization expires after 7 days. Read-only access doesn't need Google's review: if the consent screen says the app isn't verified, click Continue.
4. **Create an OAuth client.** Go to **Credentials → Create credentials → OAuth client ID** and choose "Web application". In step 1 of **OAuth setup steps**, **Create an OAuth app on the platform**, copy the **Callback URL** and paste it into "Authorized redirect URIs".
5. **Enter the Client ID and Client Secret.** Fill in both at step 2, **Enter the client ID and client secret** (the Client Secret is required), and click **Save**.
6. **Authorize.** The owner clicks **Authorize** at step 3, signs in with a Google account that has at least "Viewer" on this property, and consents. GA4 reports can't be fetched without a property ID, so there's no test call at this point: as soon as the authorization connects, the integration is published automatically, and the connection page opened in the conversation closes by itself, leaving one message: "“Google Analytics 4” is connected".
7. **Enter the property ID.** The card in the conversation says "Connected — now enter the GA4 property ID", and the field shows an example, `123456789` (digits only, 4–15 digits). Enter it and click **Verify and use**. Kumi reads one day (yesterday) with this ID and only uses it if that passes. If the ID itself is wrong (the property can't be found), the reason appears under the field. If the problem is on the platform side (no access, the API not enabled, rate limits), the field isn't marked wrong; the card says "No need to change the ID — the problem is on the platform side: …" with an **Open integration** button. If your team already confirmed the shared ontology's definitions, this step doesn't appear on the card; enter it under **GA4 property ID** in the ontology settings.
8. **See the first number.** The card first shows the sessions of the GA4 property you just connected, for example "Sessions · Yesterday (10/24) · GA4", compared with the day before. Then Kumi finishes answering your original question.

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
| **GA4 property ID** | Conversation card, ontology settings | Which property to read, digits only | None; required |
| Credential mode: "One set of credentials for the whole workspace" | Connection page | The owner authorizes once and everyone shares that Google account | Use when the team shares it |
| Credential mode: "Each person connects and uses their own account" | Connection page | Everyone authorizes with their own Google account and only sees the data they have access to | — |

The credential mode is part of the integration definition. To change it, click **Ask Kumi to refine** on the connection page.

## What you'll see when it's done

- The integration card shows **Connected**; "Google Analytics 4" now appears under **Workspace → Connections → Integrations** with the status **Published**. On the connection page, **What to do in Google** collapses to one line reading "Connected with these steps".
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
- **While the consent screen stays in "Testing", authorization expires after 7 days** and you have to authorize again. Setting the publishing status to In production avoids this.

## How to fix errors

| What you see | What to do |
|---|---|
| "The authorized Google account has no access to this GA4 property…" | Give it Viewer or higher under **Admin → Property access management** in GA4, or check the property ID |
| "This GA4 property can't be found: the ID is the number under Admin → Property settings, not the measurement ID that starts with G-" | Enter the numeric property ID instead |
| "Google Analytics Data API isn't enabled in your Google Cloud project yet…" | Enable it under **APIs & Services → Library** in Cloud Console, then try again a few minutes later |
| "Some required permissions weren't granted…" | Authorize again on the integration page and tick every box on the consent screen |
| "The Google authorization has expired: authorize again on the integration page" | Open the integration and authorize again |

## Common questions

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
