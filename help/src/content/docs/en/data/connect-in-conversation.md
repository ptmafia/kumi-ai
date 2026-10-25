---
title: "Connect data in a conversation: connect what's missing"
description: When you ask about a platform that isn't connected yet, Kumi walks you through connecting it in the same conversation and then comes back to finish the answer. You only do the things only a person can do, such as entering credentials and authorizing.
type: how-to
audience: human
assets: [connection]
capabilities: [D02]
philosophy: [answer-first, say-it]
roles: [owner, editor]
verified: 2026-10-25@c-connect
---

Connecting data in a conversation means you just ask for numbers from a platform that isn't connected yet, Kumi connects it right in that conversation, and then comes back to finish your original question. For example, on the first day the ad lead at "Kumi Demo" opens Kumi and asks "How much did we spend on Google Ads yesterday?" Google Ads isn't connected yet, so Kumi builds the connection on the spot and tells him the one step left. He follows the steps on the connection page to create an OAuth client, authorize and enter the developer token; the connection page closes by itself, and the card in the conversation first shows "Spend · Yesterday (10/24) · Google Ads" ¥2,990, +12% vs. the day before. Then Kumi finishes the answer.

It works this way because of [answer first, build second](/en/philosophy/answer-first/): connecting data shouldn't be a configuration task you have to learn first. It should be a step you complete in passing when you want an answer. You don't need to hunt for the right settings page or read the platform's documentation. For four platforms, Meta, Google Ads, GA4 and Shopify, Kumi has read-only templates written and tested in its code: one sentence builds the connection on the spot, and Kumi stops only at the step only you can do: signing in to the platform, creating an app or generating a token, clicking authorize. When you're done, you get more than one answer. The connection stays and becomes a capability asset the whole team shares. The first time you connect a platform with a data pack, if the shared ontology is still empty (or is still an unconfirmed default ontology) and you can publish the shared ontology, Kumi also generates your team's ontology from the default definitions, so from then on everyone's questions are calculated the same way.

:::note[Before you start]
- **Who can connect**: Owners and Editors. Workspace-shared credentials (tokens, keys, authorizations) can only be entered by the owner; when an editor reaches this step, the card has a **Notify owner** button. MCP servers (for example Ptengine) can only be connected by the owner.
- **Members and Viewers**: only **Upload a spreadsheet** appears under the answer, not **Connect X**. Ask an owner or editor to connect it, then just ask your question.
- **Read-only by default**: once connected, Kumi only reads data and never changes any setting on the platform. To let Kumi pause ads or change budgets, you need to [turn on write access](/en/data/write-permissions/) separately.
:::

## The fastest way: tell Kumi in one sentence

Ask for that platform's numbers, in everyday words:

> How much did we spend on Google Ads yesterday?

Say you want to connect, with the information the platform needs:

> Connect Shopify. The store is kumi-demo.myshopify.com.

Connect an MCP platform:

> Connect Ptengine.

Connect a platform without a built-in template:

> Connect TikTok Ads.

Then the page header shows **Connecting Google Ads** (for MCP platforms, **Connecting MCP**) and an integration card appears in the conversation. For platforms with a built-in template it appears right away, showing **Integrations · Draft · Not connected** with a **Connect** button. The conversation keeps its original title; it isn't renamed to the platform.

## Three kinds of platform, three ways to connect

| Platform | How Kumi builds it | What you do |
|---|---|---|
| Meta, Google Ads, GA4, Shopify | Builds it on the spot from the built-in read-only template in its code, with no confirmation card | Click **Connect** and follow the steps on the connection page to enter credentials or authorize |
| Ptengine | Connects its official MCP server | The owner authorizes as prompted |
| TikTok, LINE Ads, Amazon Ads, LinkedIn and others | Drafts the integration from the platform's documentation and shows a confirmation card, "New integration "X": N actions", listing the address, authentication method and each action | Review it, click **Allow**, then connect |

Besides saying it in a conversation, clicking **Connect X** under an answer, or clicking the Meta or Shopify tile in onboarding ("Get started with Kumi"), uses the same built-in template.

## What Kumi does and what you do

| Step | Kumi does | You do |
|---|---|---|
| Spot what's missing | Recognizes that the platform you named has no usable connection yet, and shows "X data isn't connected yet" under the answer | Click **Connect X**, or just say "Connect it for me" |
| Build the connection | Builds platforms with a built-in template on the spot; drafts other platforms and shows a confirmation card | Click **Allow** only for drafted ones |
| Spell out your one step | Writes a platform-specific message, for Shopify for example "enter your store address, then create a read-only app in the Shopify Dev Dashboard, install it on your store, and paste in its Client ID and Client Secret" | — |
| Enter credentials | Opens the connection page on top of the conversation, with **Auth and connection** at the top; "What to do in X" says what you'll need, about how long it takes, which console to open, what to click and which permission to grant | Create an app or generate a token in the platform's console, or click authorize; enter the credentials on the connection page |
| Test call and publish | Runs a test call with one read action; publishes automatically if it passes and the publish check is fine (GA4 publishes as soon as the authorization connects) | — |
| Back to your question | Returns to the conversation, shows the first number for the platform you just connected on the card, then finishes your original question; generates the ontology when the conditions are met | If there are several accounts, pick which one to use, once; for GA4, enter the property ID |

## Connect step by step

1. **Ask about or name the platform.** Say one of the sentences above on Home or in any conversation. Kumi recognizes platforms by name: Meta (also Facebook, Instagram), Google Ads, Shopify, GA4 (also Google Analytics), Ptengine, plus platforms without a data pack such as TikTok, LINE Ads, Amazon Ads and LinkedIn.
2. **Read Kumi's message.** For platforms with a built-in template, below the card Kumi writes "“X” is set up — there's one step only you can do: …", spelling out what you need to do for that platform (for Meta, enter a system user token; for Google Ads and GA4, create an OAuth client in Google Cloud and authorize, plus a developer token for Google Ads; for Shopify, enter the store address first, then create a read-only app). If you asked for a number, Kumi says it'll go straight on and answer it once connected; if you have an exported sheet, you can also upload it in the message box first. For platforms without a built-in template, click **Allow** on the confirmation card first.
3. **Click "Connect" on the card.** Clicking **Connect X**, **Connect** or **Open integration** in a conversation opens the integration details right on top of that conversation, without switching to the Connections page (opened from elsewhere, it goes to the integrations page with **Back to conversation** at the top). While it isn't connected, **Auth and connection** sits at the top, and its first box, **What to do in X**, is already expanded (for Google Ads and GA4 it's **What to do in Google**): the first line says what you'll need and about how long it takes, followed by every step on the platform side with links, then the fields to fill in. There's no **Publish** button at the top for now: it publishes automatically once connected. For each platform's specifics, see [Meta](/en/data/meta/), [Google Ads](/en/data/google-ads/), [Shopify](/en/data/shopify/), [GA4](/en/data/ga4/), [Ptengine](/en/data/ptengine/). Don't paste tokens into the conversation.
4. **Enter the credentials and save.** For platforms that need authorization, click **Authorize**, then sign in and consent in the new window. If no window pops up, click "Open authorization page ↗".
5. **Wait for auto-publish.** Once the test call passes it's published automatically, and the connection page on top of the conversation closes by itself, leaving one message: "“X” is connected". If it doesn't pass you'll see "Not published yet:" plus the concrete fix, for example "This token has expired or been revoked. Enter a new token on the integration page", and the connection page stays open so you can fix it.
6. **Kumi carries on.** The card in the conversation says on your behalf "“X” is connected. Please go on and finish answering my question."
7. **Pick an account or enter an ID** (when needed). When the token can see several Meta ad accounts, Google Ads customer accounts or Ptengine sites, the card lists the candidates; click one to choose. If no candidates can be listed, type the ID. The GA4 property ID always has to be typed; the card says "Connected — now enter the GA4 property ID". Click **Verify and use**; Kumi checks the format first, then does a test read to verify it. If the ID itself is wrong, the reason appears under the field; if the problem is on the platform side (permissions, an API not enabled, rate limits and so on), the field isn't marked wrong, and the card says "No need to change the ID — the problem is on the platform side: …" with an **Open integration** button. This step appears on the card even if another platform already generated the default ontology; if your team has already confirmed the shared ontology's definitions, it doesn't appear, and you enter the ID in the ontology settings instead.
8. **See the first number.** The card first shows yesterday's number for the platform you just connected, compared with the day before: spend on that platform for Meta and Google Ads, order total for Shopify, sessions for GA4. If it can't be fetched, nothing is shown and Kumi carries on answering.

<!-- shot: integration-drawer | 在对话上就地打开的集成详情：「认证与连接」置顶、「在 X 上要做的事」展开 -->

## What each status means

| What you see | Meaning | Next |
|---|---|---|
| **Connecting X** (page header) | This conversation is in connect mode; Kumi is walking you through connecting X | Follow the cards. If you no longer want to connect, click **Finish connecting** in the page header |
| Integration card **Draft · Not connected** | The integration is built, but credentials or authorization haven't been provided yet | Click **Connect** |
| "One step left: connect "X"" | Same as above | Click **Connect** |
| "Connected "X"" | It's connected | Ask away |
| "Not connecting "X" for now" | You denied a step on a confirmation card | Say it again when you want to connect |
| "Couldn't connect "X"" | Connecting didn't finish | Read the reason on the card, or open [Can't connect, authorization expired, or no data](/en/troubleshoot/connections/) |
| Integration card **Connected** / **Needs reauthorization** | The status of the credentials | For Needs reauthorization, click **Connect** or **Reconnect** |

## What you'll see when it's done

- The first number on the card, then the number you originally asked for. The first time you connect a platform with a data pack, Home shows a line such as "Meta connected — ask away", a first number card and a few follow-up questions, plus two definitions to settle ("…. Once confirmed, the whole team uses them.") and a **Confirm** button.
- The integration appears under **Workspace → Connections → Integrations** with the status **Published** and **Connected**; Ptengine appears on the **MCP** tab with the status **Connected**.

## If all you have is a spreadsheet

When you ask about a platform that isn't connected, there's also **Upload a spreadsheet** under the answer. You can also click **+** in the message box to upload a CSV or Excel file (up to 20 MB per file, up to 8 files per message, 40 MB in total) and say "Take a look at this spend sheet for me", and Kumi calculates from the sheet. To import the sheet as long-term team data, say "Import this sheet into the ontology". See [Objects: view, export and import from spreadsheets](/en/ontology/objects-import/).

## Common situations and limits

- **Kumi only starts connecting right away when you name exactly one platform that has a data pack.** If one sentence names several platforms, or Kumi isn't sure you're asking for numbers, it answers as usual and offers **Connect X** underneath, leaving the choice to you.
- **"Connect X" doesn't appear when you're asking about definitions, writing copy, or chatting.** For example, "What does ROAS mean?" doesn't trigger connecting.
- **If an integration for this platform already exists but isn't connected yet, Kumi reuses it** and tells you which step is missing, instead of building another one, for example "This workspace already has "Google Ads", it just isn't connected yet, so I'll keep using it: …".
- **For Shopify, a store named in your message is used directly**: both `xxx.myshopify.com` and the admin URL `admin.shopify.com/store/xxx` work, and Kumi's message no longer asks for the store address; otherwise the first step on the connection page asks for it.
- **Platforms you've clicked no longer show "not connected yet"**: the line under the answer, "X data isn't connected yet · Connect X · Upload a spreadsheet", disappears entirely once every platform it named has been clicked and replaced by an integration card.
- **Kumi doesn't provide its own platform apps**: the Google OAuth client and developer token, the Shopify Dev Dashboard app and the Meta system user token are all your own.
- **Drafts you create manually on the integration page aren't published automatically.** Auto-publish only applies to read-only integrations Kumi connects in a conversation; in every other case you click **Publish** on the integration page.
- **When a platform name is also an ordinary word** (for example "line" in English or "meta" in Spanish), Kumi only recognizes the proper-noun spelling (LINE, Meta).

## If something goes wrong

- Still "Not connected" after entering credentials, or the test call failed: read the fix after "Not published yet:". Common ones are covered under "How to fix errors" on each platform page.
- The connection card says "Needs reauthorization": the platform authorization expired or the token is no longer valid. Open the connection and click **Reauthorize**, or enter the token again.
- For more symptoms, see [Can't connect, authorization expired, or no data](/en/troubleshoot/connections/).

## Related articles

- [Connections: integrations, MCP, data packs, read and write](/en/data/connections-overview/)
- [Connect Google Ads](/en/data/google-ads/)
- [Connect other platforms and your own systems](/en/data/other-platforms/)
- [5 minutes: get your first answer](/en/start/first-answer/)
