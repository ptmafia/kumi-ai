---
title: "Connect data from a conversation: connect what's missing"
description: When you ask about a platform that isn't connected yet, Kumi walks you through connecting it in the same conversation and then finishes the answer. You only do what a person has to — enter credentials or authorize.
type: how-to
audience: human
assets: [connection]
capabilities: [D02]
philosophy: [answer-first]
roles: [owner, editor]
verified: 2026-10-24
---

There's no need to set up data sources in settings first. Just ask: whichever platform is missing, Kumi connects it with you in the conversation and comes back to finish your question.

:::note[Before you start]
- **Who can connect**: owners and editors. Credentials shared by the whole workspace (tokens, keys) can only be entered by the owner.
- **Read-only by default**: once connected, Kumi only reads data and never changes settings on the platform. Letting Kumi pause ads or change budgets needs write access, turned on separately.
:::

## The fastest way: say it in a conversation

Ask about that platform's numbers:

> How much did we spend on Meta ads yesterday?

Or say you want to connect it:

> Connect my Shopify data.

The header shows **Connecting Shopify**. Kumi does everything it can on its own and stops at the step only you can do.

## Steps

1. **Kumi sets up the connection**. For platforms with a built-in template (Meta ads, Google Ads, Shopify, GA4, Ptengine), Kumi creates a read-only connection from the template. For other platforms, Kumi reads the platform's API docs, drafts the connection and asks you to confirm.
2. **You enter credentials or authorize**. Choose **Connect** on the card and enter the token on the connection page that opens, or sign in and approve on the platform's authorization page. Credentials are only entered on the connection page — Kumi never sees them.
3. **Test call and publish**. Kumi makes one test call. Built-in templates publish automatically when the test passes; a connection Kumi drafted needs you to publish it.
4. **Back to the conversation**. You return to the original conversation and Kumi finishes your question. The first time you connect a platform with a built-in template, Kumi also creates your team's ontology from the platform's default definitions, so you can ask right away.

   ![Connections → Integrations: one card per connection, showing its status and when data was last fetched](/screenshots/en/connections.webp)

All connections are under **Workspace → Connections → Integrations** at the bottom of the sidebar (platforms that connect over MCP are on the **MCP** tab). **Connect data** at the top right of that page also takes you to a conversation where you tell Kumi which platform to connect.

## Only have a spreadsheet

Choose **+** in the input box and upload a CSV or Excel file (up to 20 MB each, up to 8 at a time), then say "take a look at this spend sheet" — Kumi works from the file. To import a sheet as lasting team data, say "import this sheet into the ontology". Columns with personal information need the owner's consent, and the interface and Kumi only see masked values.

## Let Kumi change platform settings: turn on write access

If you ask Kumi to pause a campaign while the connection is still read-only, a line appears under the answer saying the connection is read-only for now, with a **Turn on write access** button. Choose it and Kumi adds the write actions to the connection in the conversation; saving needs your confirmation. Every actual write after that still shows a confirmation card first. Writing back to ad platforms needs a paid plan.

## FAQ

<details>
<summary>A connection card says "Needs reauthorization".</summary>

The platform authorization expired or the token stopped working. Open the connection under **Connections** and choose **Reauthorize**, or enter a new token. Expired connections also show up under **Today** on the home page. Questions that don't use this connection aren't affected.
</details>

<details>
<summary>I'm a member. Why didn't Kumi walk me through connecting data?</summary>

Connecting data changes the workspace's setup, so it needs an editor or owner. Ask them to connect it — then you can just ask.
</details>

## Related articles

- [Connect Meta ads](/en/data/meta/)
- [Connect Shopify](/en/data/shopify/)
- [Connect Ptengine](/en/data/ptengine/)
