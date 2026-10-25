---
title: Connect Shopify
description: Once connected, Kumi answers questions with your orders, customers, products and inventory — and alerts you when a featured product runs out.
type: how-to
audience: human
assets: [connection]
capabilities: [D05]
roles: [owner]
verified: 2026-10-24
---

With Shopify connected you can ask "How much did we sell last week, and what was the average order value?" or "Which products are about to run out?", and Kumi reads your store data live to answer.

:::note[Before you start]
- **Who can do this**: the workspace owner (the credentials are shared by the whole team).
- **You need**: your store handle (the `xxx` in `xxx.myshopify.com` from your admin URL — not your custom domain), and access to the Shopify Dev Dashboard for the organization that owns the store.
- **Read-only is enough**: Kumi only needs read access and never changes anything in your store.
:::

## The fastest way: say it in a conversation

> Connect my Shopify data. The store is my-store.myshopify.com.

Kumi creates a read-only connection in the conversation, tells you what to prepare in Shopify, and asks you to enter the Client ID and Client Secret on the connection page.

## Steps

1. **Create an app in the Shopify Dev Dashboard**, select the read-only scopes in an app version, and release it:
   - `read_orders` (orders; only the last 60 days by default — request `read_all_orders` for older ones)
   - `read_customers` (customers)
   - `read_products`, ideally with `read_inventory` too (products, variants and stock — needed for featured-product stock alerts)
2. **Install the app on your store**.
3. **Copy the credentials**: in the app's settings, copy the **Client ID** and **Client Secret**.
4. **Enter them in Kumi**: choose **Connect** on the card in the conversation, enter both and save. Kumi uses them to get an access token and renews it before it expires — you only enter them once.
5. **Test and return**: once it shows as connected, Kumi goes back to the conversation to finish your question and adds orders, customers, products and inventory to your team's ontology.

## Try asking

> How much did we sell last week, and what was the average order value?

> Which products are about to run out of stock?

> How many new customers did we get last week?

> Alert me when a featured product is out of stock or running low.

## FAQ

<details>
<summary>I only have an old custom app token from the store admin (it starts with shpat_).</summary>

Custom apps created in the store admin before January 1, 2026 have a non-expiring Admin API access token under "API credentials", and that works too. Tell Kumi in the conversation that you're using that kind of token; it sets up the connection for a token, and you paste it on the connection page.
</details>

<details>
<summary>Getting a token fails with shop_not_permitted.</summary>

The Dev Dashboard app and the store must belong to the same Shopify organization. Create the app in the organization that owns the store.
</details>

<details>
<summary>Why do I only see the last 60 days of orders?</summary>

Shopify only exposes the last 60 days of orders by default. For older data, request the `read_all_orders` scope in the app, then release and install it again.
</details>

<details>
<summary>What counts as low stock?</summary>

The default threshold is 5 units. Change it under "Low stock threshold" in the ontology settings, or just tell Kumi "count low stock as 10 units".
</details>

## Related articles

- [Connect data from a conversation](/en/data/connect-in-conversation/)
- [Home "Today": what to check and do each day](/en/today/today/)
- [Create an automated rule in one sentence](/en/today/rules/)
