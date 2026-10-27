---
title: Connect Shopify
description: Once connected, Kumi can answer questions directly from orders, customers, products and inventory, and alerts you when a featured product runs low. Read-only; it never changes anything in your store.
type: how-to
audience: human
assets: [connection, ontology]
capabilities: [D05]
philosophy: [answer-first, proactive]
roles: [owner, editor]
verified: 2026-10-25@c-connect
---

Connecting Shopify lets Kumi use an app you create in the Shopify Dev Dashboard to read your store's orders, customers, product variants and inventory live. Once it's connected, when the operations lead at "Kumi Demo" asks "How much did we sell during Singles' Day week, what was the average order value, and what share were new customers?", Kumi calculates it straight from Shopify orders (excluding test and cancelled orders). When the featured product "Silver-Gray Runner" is down to 3 pairs available (all variants combined), **Today** on Home alerts you with "Featured product "Silver-Gray Runner" is low: 3 available", with **Prepare to pause** right next to it for the campaigns still promoting it.

Store data is the "First-party" definition in marketing scenarios: each ad platform reports conversions with its own attribution, while orders are the money you actually received. With Shopify connected, Kumi can answer order total, average order value, new customers and repeat purchases from orders, and can watch the stock of featured products. That's the foundation of [answer first, build second](/en/philosophy/answer-first/) and [proactive alerts](/en/philosophy/proactive/). Shopify is one of the platforms Kumi has a built-in template for: say one sentence and Kumi builds the connection on the spot from a read-only template written and tested in its code, with no confirmation card. You only tell Kumi which store it is, create a read-only app on the Shopify side, and enter two credentials. This connection is read-only, and Kumi never changes anything in your store.

:::note[Before you start]
- **Who can do this**: an editor can have Kumi build the connection and enter the store address; the Client ID and Client Secret are credentials shared by the whole team and are entered by the workspace owner.
- **What you need**: your store's myshopify.com address (not your custom domain; it's shown under Settings → Domains in Shopify admin), and access to the organization that owns the store in the Shopify Dev Dashboard. The app is one you create yourself.
- **How long**: about 10 minutes.
- **Read-only is enough**: Kumi only needs read permissions.
:::

## The fastest way: tell Kumi in one sentence

> Connect Shopify. The store is kumi-demo.myshopify.com.

> How much did we sell last week? (If it isn't connected yet, **Connect Shopify** appears under the answer; clicking it does the same.)

> Connect Shopify, and alert me when a featured product is running out.

An integration card "Shopify" appears in the conversation right away, showing **Integrations · Draft · Not connected** with a **Connect** button. If your message included `xxx.myshopify.com` or an admin URL (`admin.shopify.com/store/xxx`), Kumi uses that store; otherwise, the first step on the connection page asks for the store address. Below the card, Kumi says: "“Shopify” is set up — there's one step only you can do: click “Connect” on the card above, enter your store address, then create a read-only app in the Shopify Dev Dashboard, install it on your store, and paste in its Client ID and Client Secret (they're entered on the integration page and I never see them). Once it's connected you can ask about your Shopify numbers right away." If your message already named the store, the middle part no longer mentions the store address: "click “Connect” on the card above, then create a read-only app in the Shopify Dev Dashboard, install it on your store, and paste in its Client ID and Client Secret (they're entered on the integration page and I never see them)". If you asked for a number, the last sentence becomes "Once it's connected I'll go straight on and answer “How much did we sell last week?”". It's followed by "If you have an exported sheet, you can also upload it in the message box first and I'll work from that."

## Install with Kumi's app: just click "Install"

When your Kumi has Kumi's own Shopify app turned on, there's no app to create in the Dev Dashboard and no Client ID or Client Secret to enter:

1. Say "Connect Shopify, the store is your-store.myshopify.com" and the card's main button is **Install on Shopify** (if you didn't name the store, it's **Connect**: enter the store address in step 1 first).
2. On Shopify's install page in the new window, click **Install**. Kumi only reads (orders, customers, products, inventory).
3. The window shows "Connected to Shopify" with your store as the account and closes itself; the first number is waiting in the conversation.

If not every read-only permission was approved, the app was installed on a different store, or the install response expired, the window says exactly how to fix it. If the store uninstalls Kumi in the Shopify admin, the connection turns to "Needs reauthorization", owners get a notification, and the connection page offers **Reinstall**. If your company wants its own app, expand **Use your own OAuth app** on the connection page.

## What Kumi does and what you do

| Kumi does | You do |
|---|---|
| Builds the "Shopify" integration from the built-in template: Admin API 2026-10, token exchange with a Client ID and Client Secret, 7 read actions with fixed queries | Tell Kumi the store address (no need to enter it again if it was in your message) |
| Lists what to do in Shopify and the permissions to tick on the connection page | Create an app in the Dev Dashboard, tick permissions, release a version, install it on your store |
| — | The owner enters the Client ID and Client Secret |
| Exchanges them for an access token right away and renews it before it expires; runs a test call and publishes automatically if it passes | — |
| Adds orders, customers, products and inventory to the team's ontology; shows the first number and returns to the conversation to answer | — |

## Connect step by step

1. **Open the connection page.** Click **Connect** on the card. The integration details open on top of the conversation, so you never leave it. While it isn't connected, **Auth and connection** sits at the top (above the name and description), and its first box, **What to do in Shopify**, is already expanded. It starts with "You'll need: Dev Dashboard access for the Shopify organization that owns the store. About 10 minutes.", followed by each step, with two links: **Open the Shopify Dev Dashboard** and **Shopify's guide**. There's no **Publish** button at the top for now: it publishes automatically once connected.
2. **Enter the store address** (if your message didn't include one). In step 1 of **OAuth setup steps**, **Store address**, enter `kumi-demo` or `kumi-demo.myshopify.com`, or paste the admin URL (`https://admin.shopify.com/store/kumi-demo/...`), and click **Save**. If you enter a custom domain, you'll see "Enter the myshopify.com address (shown under Settings → Domains in Shopify admin), not your store's custom domain". Until the store is entered, the later steps have no fields and say "Enter the store address in step 1 first."; the Client ID and Client Secret can't be registered before that either ("Enter the store address first, then the Client ID and Client Secret").
3. **Create an app in the Dev Dashboard.** Open the Shopify Dev Dashboard and create an app. The app must belong to the same organization as the store.
4. **Tick read-only permissions and release a version.** In the app version, tick `read_orders`, `read_customers`, `read_products` and `read_inventory`, then release that version. By default `read_orders` only reads orders from the last 60 days; for older orders, also request `read_all_orders`.
5. **Install the app on your store**, then copy the **Client ID** and **Client Secret** from the app's Settings.
6. **Enter the credentials.** The owner fills in both at the **Enter the client ID and client secret** step and clicks **Save and connect**. Kumi exchanges them for an access token right away, runs a test call, and publishes automatically if it passes; the connection page opened in the conversation then closes by itself, leaving one message: "“Shopify” is connected". If you see "The token URL rejected this Client ID and Client Secret. Check them and enter them again.", check that both come from the same app and that the app is installed on this store. This method doesn't need a callback URL, and Kumi renews the token before it expires, so you only enter them once.
7. **See the first number.** The card in the conversation first shows the order total of the store you just connected, for example "Order total · Yesterday (10/24) · Shopify", compared with the day before. Then Kumi finishes answering your original question.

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
| **Store address** | **Auth and connection** on the connection page | Which store to read, shown as `xxx.myshopify.com`; click **Update** to switch stores (editors and above while it's a draft; only the owner once it's published) | Taken from your message if it was there; otherwise required |
| **Low stock threshold** | Ontology settings | A variant on sale counts as "low stock" when its available quantity is at or below this | 5 units |
| Credential mode | Connection page | This type of Shopify app can only have one set of credentials shared by the whole workspace | Shared across the workspace |

After switching stores, enter the Client Secret again; the field says so too: "After switching stores, enter the Client Secret again." On a published integration, an editor's switch is refused: "Switching the store on a published integration clears the credentials the owner entered — ask a workspace owner to do it". Members and Viewers can see the store address but not change it; if it hasn't been entered yet, they see "Ask an editor or owner to enter the store address."

Ontology settings are on the shared ontology's overview page: in the **Settings** row under **Manage**, click **Edit settings**. Changes take effect as soon as you save. You can also just tell Kumi "Count low stock as 10 units", and Kumi shows a confirmation card for the change; it takes effect once you confirm.

## What you'll see when it's done

- The integration card shows **Connected**; "Shopify" now appears under **Workspace → Connections → Integrations** with the status **Published**. On the connection page, **What to do in Shopify** collapses to one line reading "Connected with these steps".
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
- **Rate limits and missing permissions are never counted as zero orders**: in both cases Shopify's API still returns success, with the error tucked into the result. Kumi recognizes them: for rate limits it waits and fetches again automatically; for missing permissions it says which permission is missing.

## How to fix errors

| What you see | What to do |
|---|---|
| "The Shopify app is missing the read_orders read permission…" (naming the missing one) | Tick it in a new app version in the Dev Dashboard, release it, and reinstall the app on your store |
| "Shopify doesn't accept the access token: the app may have been uninstalled or its Client Secret rotated…" | Enter the Client ID and Client Secret again on the integration page |
| "This Shopify store can't be found…" | Check the store address on the connection page (`xxx.myshopify.com`) and click **Update** to correct it |
| "The Shopify store is frozen (unpaid bill or paused)…" | Reactivate the store in Shopify admin, then try again |
| "The Shopify store is locked…" | Contact Shopify Support to unlock it, then try again |
| "The platform is rate-limiting requests right now. Try again in a few minutes" | Kumi has already retried automatically; ask again in a few minutes |

## Common questions

<details>
<summary>Exchanging the token says the store isn't permitted (shop_not_permitted)?</summary>

The Dev Dashboard app and the store must belong to the same Shopify organization. Create the app in the organization that owns the store.
</details>

<details>
<summary>All I have is an old "custom app" token from the store admin (starting with shpat_)?</summary>

Custom apps created before January 1, 2026 under "Settings → Apps and sales channels → Develop apps" in the store admin have a non-expiring Admin API access token under "API credentials", and that works too. Tell Kumi in the conversation that you're using this kind of token and ask it to switch the connection to the API key method. That changes the integration definition, so you confirm it on a confirmation card; then enter the token on the connection page. Don't enter the 24-hour token obtained through the Dev Dashboard as this kind of token; it will stop working the next day.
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
