---
title: Connect Shopify
description: Once connected, Kumi can answer questions directly from orders, customers, products and inventory, and alerts you when a featured product runs low. Read-only; it never changes anything in your store.
type: how-to
audience: human
assets: [connection, ontology]
capabilities: [D05]
philosophy: [answer-first, proactive]
roles: [owner, editor]
verified: 2026-10-25@fff2ba85
---

Connecting Shopify lets Kumi use an app you create in the Shopify Dev Dashboard to read your store's orders, customers, product variants and inventory live. Once it's connected, when the operations lead at "Kumi Demo" asks "How much did we sell during Singles' Day week, what was the average order value, and what share were new customers?", Kumi calculates it straight from Shopify orders (excluding test and cancelled orders). When the featured product "Silver-Gray Runner" is down to 3 pairs available (all variants combined), **Today** on Home alerts you with "Featured product "Silver-Gray Runner" is low: 3 available", with **Prepare to pause** right next to it for the campaigns still promoting it.

Store data is the "First-party" definition in marketing scenarios: each ad platform reports conversions with its own attribution, while orders are the money you actually received. With Shopify connected, Kumi can answer order total, average order value, new customers and repeat purchases from orders, and can watch the stock of featured products. That's the foundation of [answer first, build second](/en/philosophy/answer-first/) and [proactive alerts](/en/philosophy/proactive/). You only need to create a read-only app on the Shopify side and copy two credentials; Kumi does the rest. This connection is read-only, and Kumi never changes anything in your store.

:::note[Before you start]
- **Who can do this**: an editor can have Kumi build the connection; the Client ID and Client Secret are credentials shared by the whole team and are entered by the workspace owner.
- **What you need**: your store's handle (the `xxx` in `xxx.myshopify.com` in the admin URL, not your custom domain), and access to the organization that owns the store in the Shopify Dev Dashboard.
- **Read-only is enough**: Kumi only needs read permissions.
:::

## The fastest way: tell Kumi in one sentence

> Connect our Shopify data. The store is kumi-demo.myshopify.com.

> How much did we sell last week? (If it isn't connected yet, **Connect Shopify** appears under the answer.)

> Connect Shopify, and alert me when a featured product is running out.

Kumi enters connect mode (the page header shows **Connecting Shopify**) and drafts the integration from Shopify's standard read actions. The confirmation card says "New integration "Shopify": 7 actions", the authentication method, and "A read-only integration built to the standard: once the credentials are in and a test call passes it's published automatically, so Kumi can use it right away". You click **Allow**, and Kumi then tells you what to prepare on the Shopify side.

## What Kumi does and what you do

| Kumi does | You do |
|---|---|
| Builds the integration from the store handle: address, token exchange method, 7 read actions with fixed queries | Click **Allow** on the confirmation card |
| Lists the read-only permissions to tick on the connection page (you can copy the whole block) | Create an app in the Dev Dashboard, tick permissions, release a version, install it on your store |
| — | The owner enters the Client ID and Client Secret |
| Uses these two to obtain an access token automatically and renews it before it expires | — |
| Runs a test call and publishes automatically if it passes; adds orders, customers, products and inventory to the team's ontology | — |

## Connect step by step

1. **Create an app in the Dev Dashboard.** Open the Shopify Dev Dashboard and create a new app.
2. **Tick read-only permissions and release a version.** In the app's version, tick the permissions below, then release that version:
   - `read_orders` (orders; by default only the last 60 days can be read. For older orders, also request `read_all_orders`)
   - `read_customers` (customers)
   - `read_products`, ideally together with `read_inventory` (products, variants and inventory; the featured-product stock alert needs it)
3. **Install the app on your store.**
4. **Copy the credentials.** In the app's "Settings", copy the **Client ID** and **Client Secret**.
5. **Enter them in Kumi.** Click **Connect** on the card in the conversation, fill them in under "Enter the client ID and client secret" in **OAuth setup steps**, and click **Save and connect**. Kumi uses them to obtain an access token automatically and renews it before it expires, so you only enter them once. This method doesn't need a callback URL.
6. **Wait for the test call.** On success you'll see "Credentials saved, test call passed — published automatically". If you see "The token URL rejected this Client ID and Client Secret. Check them and enter them again.", check that both come from the same app.
7. **Go back to the conversation.** Click **Back to conversation**, and Kumi finishes the answer.

## What you can get by default once connected

| Action | What it reads |
|---|---|
| Store info | Store time zone and currency |
| Order list | Amounts (including shipping, tax, discounts, refunds), cancellations, test orders, customer, order number for that customer, last-visit source and UTM |
| Customer list | Number of orders, total spent, email (masked) |
| Product list | Handle, status, product type, total inventory |
| Product variants and inventory | Available quantity, whether it can be ordered, price, main image, product link |
| Inventory by product | Available quantity for a few products and each of their variants, up to 5 products at a time |
| Order count | Used for reconciliation |

Each action is a fixed query. Kumi can only read the predefined fields and can't use it to send a request that changes your store.

Five object types appear in the ontology: **Store**, **Order**, **Customer**, **Product**, **Product variant**, along with these metrics: Orders, Order total, Average order value, First orders, New customers, Returning customers, New customer repeat rate, Available stock, Out-of-stock variants, Low-stock variants. Orders and Order total both exclude test and cancelled orders.

## What each setting means

| Setting | Where | Meaning | Default |
|---|---|---|---|
| **Low stock threshold** | Ontology settings | A variant on sale counts as "low stock" when its available quantity is at or below this | 5 units |
| Credential mode | Connection page | This type of Shopify app can only have one set of credentials shared by the whole workspace | Shared across the workspace |

Ontology settings are on the shared ontology's overview page: in the **Settings** row under **Manage**, click **Edit settings**. Changes take effect as soon as you save. You can also just tell Kumi "Count low stock as 10 units", and Kumi shows a confirmation card for the change; it takes effect once you confirm.

## What you'll see when it's done

- The integration card shows **Connected**; "Shopify" now appears under **Workspace → Connections → Integrations** with the status **Published**.
- Once your team has recorded its featured products, a "Featured product stock" alert appears in **Today** on Home when one is out of stock or running low.

Once connected, you can ask:

> How much did we sell last week, and what was the average order value?

> Which products are about to run out?

> How many new customers did we get during Singles' Day week, and how many of them bought again later?

> Alert me when a featured product is out of stock or running low.

## Common situations and limits

- **Only orders from the last 60 days can be read**, unless the app requests `read_all_orders` and is released and installed again.
- **Inventory is only the current number**: asking for "last Wednesday's stock" still returns the current number, and Kumi says so. Products without inventory tracking always show 0 and don't count as out of stock.
- **Customer emails and names are protected customer data**: the app can only read them after declaring its purpose in the Dev Dashboard, and Kumi masks them when displaying.
- **Order attribution has to wait for Shopify to finish processing**: the source of a brand-new order may not be calculated yet; check again later.
- **When Shopify rate-limits**, Kumi waits a moment and retries automatically.

## Common questions

<details>
<summary>All I have is an old "custom app" token from the store admin (starting with shpat_)?</summary>

Custom apps created before January 1, 2026 under "Settings → Apps and sales channels → Develop apps" in the store admin have a non-expiring Admin API access token under "API credentials", and that works too. Tell Kumi in the conversation that you're using this kind of token; it builds the connection using the API key method, and you enter the token on the connection page. Don't enter the 24-hour token obtained through the Dev Dashboard as this kind of token; it will stop working the next day.
</details>

<details>
<summary>Exchanging the token says the store isn't permitted (shop_not_permitted)?</summary>

The Dev Dashboard app and the store must belong to the same Shopify organization. Create the app in the organization that owns the store.
</details>

<details>
<summary>Asking about orders says there's no permission (Access denied)?</summary>

The app version is missing the matching read-only permission. Add it, release the version again, reinstall it on the store, then ask in Kumi again.
</details>

<details>
<summary>Can Kumi change prices or cancel orders?</summary>

No. The Shopify connection is read-only, and the built-in actions are all fixed read queries.
</details>

For more symptoms, see [Can't connect, authorization expired, or no data](/en/troubleshoot/connections/).

## Related articles

- [Connect data in a conversation: connect what's missing](/en/data/connect-in-conversation/)
- [Home "Today": what to look at and what to do each day](/en/today/today/)
- [Stocking up for big sales and featured products running out](/en/scenarios/featured-stock/)
- [Create an automated rule with one sentence](/en/today/rules/)
