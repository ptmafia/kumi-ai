---
title: Connect Ptengine
description: Once connected, Kumi answers where your site traffic comes from, which landing pages lose visitors, and how many visits and leads your ads bring.
type: how-to
audience: human
assets: [connection]
capabilities: [D07]
roles: [owner]
verified: 2026-10-24
---

With Ptengine connected you can ask "Where did our site traffic come from last week?" or "Which landing page had the most bounces?", and Kumi reads your site data live — and can put it side by side with ads and orders.

:::note[Before you start]
- **Who can do this**: the workspace owner. You authorize once and the whole workspace shares that authorization.
- **You need**: a Ptengine login, with query access enabled for the site you want to analyze.
- **Read-only**: the authorization only allows reading. Kumi never changes your site, pop-ups or experiments.
:::

## The fastest way: say it in a conversation

> Connect Ptengine.

Kumi already knows Ptengine's official address and how it authorizes, so you don't need to enter any address or key.

## Steps

1. After you say that, the header shows **Connecting MCP** and an authorization card appears in the conversation.
2. Choose **Authorize** on the card, sign in with your Ptengine account and approve. The authorization renews itself, so you don't need to sign in again regularly.
3. Back in Kumi, choose the **Ptengine site** to analyze. To track leads or conversions, also choose the **Lead / conversion goal**.
4. Start asking. The Ptengine connection is under **Workspace → Connections → MCP**.

## Try asking

> Where did our site traffic come from last week?

> Which landing page had the most bounces last week?

> How many visits did we get each day for the last 7 days?

> How many visits and leads did Meta ads bring this month?

## FAQ

<details>
<summary>Authorization worked, but no data comes back.</summary>

Ptengine enables query access site by site. Most likely this site isn't enabled yet — contact your Ptengine account manager.
</details>

<details>
<summary>Can Kumi change pop-ups or A/B tests in Ptengine?</summary>

Not yet — it's read-only for now. When Ptengine opens up write actions, choose **Test connection** on the connection page to refresh and they'll appear. Those actions will also show a confirmation card first.
</details>

<details>
<summary>Another workspace needs Ptengine too.</summary>

MCP connections and their authorizations aren't copied to other workspaces. In that workspace, say "Connect Ptengine" again and authorize.
</details>

<details>
<summary>The connection page says it couldn't connect when last used.</summary>

The authorization expired or the service was temporarily unreachable. Choose **Reauthorize** or **Retest** on the card. Questions that don't use Ptengine aren't affected.
</details>

## Related articles

- [Connect data from a conversation](/en/data/connect-in-conversation/)
- [Ask about your data in one sentence and understand the answer](/en/ask/ask-data/)
- [What is an ontology: teach Kumi how your business works](/en/ontology/what-is-ontology/)
