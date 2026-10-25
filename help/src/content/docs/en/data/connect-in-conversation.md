---
title: "Connect data in a conversation: connect what's missing"
description: When you ask about a platform that isn't connected yet, Kumi walks you through connecting it in the same conversation and then comes back to finish the answer. You only do the things only a person can do, such as entering credentials and authorizing.
type: how-to
audience: human
assets: [connection]
capabilities: [D02]
philosophy: [answer-first, say-it]
roles: [owner, editor]
verified: 2026-10-25@fff2ba85
---

Connecting data in a conversation means you just ask for numbers from a platform that isn't connected yet, Kumi connects it right in that conversation, and then comes back to finish your original question. For example, on the first day the ad lead at "Kumi Demo" opens Kumi and asks "How much did we spend on Meta ads yesterday?" Meta isn't connected yet, so "Meta data isn't connected yet" and **Connect Meta** appear under the answer. The ad lead clicks it, enters a system user token, and a few seconds later Kumi is back in the conversation: "Yesterday's spend was ¥18,420, 6% more than the day before."

It works this way because of [answer first, build second](/en/philosophy/answer-first/): connecting data shouldn't be a configuration task you have to learn first. It should be a step you complete in passing when you want an answer. You don't need to hunt for the right settings page or read the platform's documentation. Kumi knows what each platform needs, builds the connection for you, and stops only at the step only you can do: signing in to the platform, generating a token, clicking authorize. When you're done, you get more than one answer. The connection stays and becomes a capability asset the whole team shares. The first time you connect a platform with a data pack, if the shared ontology is still empty (or is still an unconfirmed default ontology) and you can publish the shared ontology, Kumi also generates your team's ontology from the default definitions, so from then on everyone's questions are calculated the same way.

:::note[Before you start]
- **Who can connect**: Owners and Editors. Workspace-shared credentials (tokens, keys) can only be entered by the owner; when an editor reaches this step, the card has a **Notify owner** button. MCP servers (for example Ptengine) can only be connected by the owner.
- **Members and Viewers**: only **Upload a spreadsheet** appears under the answer, not **Connect X**. Ask an owner or editor to connect it, then just ask your question.
- **Read-only by default**: once connected, Kumi only reads data and never changes any setting on the platform. To let Kumi pause ads or change budgets, you need to [turn on write access](/en/data/write-permissions/) separately.
:::

## The fastest way: tell Kumi in one sentence

Ask for that platform's numbers, in everyday words:

> How much did we spend on Meta ads yesterday?

Include conditions or a range:

> What was the ROAS of each Google Ads campaign during Singles' Day week?

Say you want to connect, with the information the platform needs:

> Connect our Shopify data. The store is kumi-demo.myshopify.com.

Connect an MCP platform:

> Connect Ptengine.

Then you'll see, in order: the page header shows **Connecting Shopify** (for MCP platforms, **Connecting MCP**); a work card appears in the conversation titled "Connecting "Shopify""; then an integration card appears with the status **Not connected** and a **Connect** button.

## What Kumi does and what you do

| Step | Kumi does | You do |
|---|---|---|
| Spot what's missing | Recognizes that the platform you named has no usable connection yet, and shows "X data isn't connected yet" under the answer | Click **Connect X**, or just say "Connect it for me" |
| Build the connection | For platforms with a built-in read-only template (Meta), builds it straight from the template without a confirmation card; for other platforms, drafts it from the platform's documentation and shows a confirmation card listing the actions to create | Click **Allow** on the confirmation card (only shown when it isn't a built-in template) |
| Prepare credentials | Explains what you need to prepare on the platform side | Generate a token, create an app, or click authorize in the platform's console |
| Enter credentials | Opens the connection page | Enter and save the credentials, or sign in and consent on the authorization page |
| Test call and publish | Runs a test call with one read action; publishes automatically if it passes and the publish check is fine | — |
| Back to your question | Returns to the conversation and finishes answering your original question. The first time you connect a platform with a data pack, if the shared ontology is still empty (or is still an unconfirmed default ontology) and you can publish the shared ontology, generates the ontology from the default definitions | If there are several ad accounts, pick which one to use, once |

## Connect step by step

1. **Ask about or name the platform.** Say one of the sentences above on Home or in any conversation. Kumi recognizes platforms by name: Meta (also Facebook, Instagram), Google Ads, Shopify, GA4 (also Google Analytics), Ptengine, plus platforms without a data pack such as TikTok, LINE Ads, Amazon Ads and LinkedIn.
2. **Click "Connect X".** If this button appears under the answer, click it.
   - Meta: Kumi builds the read-only integration right away and opens the connection page where you enter the token. The top of the page has **Back to conversation**.
   - Other platforms: Kumi says "Connect X data for me" in the conversation on your behalf, then walks you through it based on the platform's documentation.
3. **Confirm the integration to be created** (platforms other than Meta). The confirmation card's title reads something like "New integration "Google Ads": 2 actions", and below it shows the address it connects to, the authentication method and each action. A read-only connection has only read actions. Once you've reviewed it, click **Allow**.
4. **Prepare credentials on the platform side.** Kumi spells out what to do. For each platform's specifics, see [Meta](/en/data/meta/), [Google Ads](/en/data/google-ads/), [Shopify](/en/data/shopify/), [GA4](/en/data/ga4/), [Ptengine](/en/data/ptengine/). Don't paste tokens into the conversation.
5. **Click "Connect" on the card, enter the credentials and save.** For platforms that need authorization, click **Authorize**, then sign in and consent in the new window. If no window pops up, click "Open authorization page ↗".
6. **Wait for the test call to pass.** On success you'll see "Credentials saved, test call passed — published automatically", and the top of the connection page says ""Meta Ads" is connected — back to the chat to finish the answer". If it doesn't pass you'll see "Not published yet:" plus the reason, for example "This token has expired or been revoked. Enter a new token on the integration page".
7. **Go back to the conversation.** Click **Back to conversation**, or wait for Kumi to carry on by itself; the card says on your behalf ""Meta Ads" is connected. Please go on and finish answering my question."
8. **Pick an account** (if there are several). When the token can see several Meta ad accounts, Google Ads customer accounts or Ptengine sites, Home or the conversation lists the candidates; click one to choose. If no candidates can be listed, type the ID in the message box. Kumi checks the format first, then does a test read to verify it.

<!-- shot: integration-drawer | Integration details opened from a conversation: "Back to conversation" at the top, token entered in the "Auth and connection" section -->

## What each status means

| What you see | Meaning | Next |
|---|---|---|
| **Connecting X** (page header) | This conversation is in connect mode; Kumi is walking you through connecting X | Follow the cards. If you no longer want to connect, click **Finish connecting** in the page header |
| "One step left: connect "X"" | The integration is built, but credentials or authorization haven't been provided yet | Click **Connect** |
| "Connected "X"" | It's connected | Ask away |
| "Not connecting "X" for now" | You denied a step on a confirmation card | Say it again when you want to connect |
| "Couldn't connect "X"" | Connecting didn't finish | Read the reason on the card, or open [Can't connect, authorization expired, or no data](/en/troubleshoot/connections/) |
| Integration card **Not connected** / **Connected** / **Needs reauthorization** | The status of the credentials | For Not connected or Needs reauthorization, click **Connect** or **Reconnect** |

## What you'll see when it's done

- The answer gives the number you originally asked for. The first time you connect a platform with a data pack, Home shows "Meta connected — ask away", a first number card and a few follow-up questions, plus two definitions to settle ("…. Once confirmed, the whole team uses them.") and a **Confirm** button.
- The integration appears under **Workspace → Connections → Integrations** with the status **Published** and **Connected**; Ptengine appears on the **MCP** tab with the status **Connected**.

## If all you have is a spreadsheet

When you ask about a platform that isn't connected, there's also **Upload a spreadsheet** under the answer. You can also click **+** in the message box to upload a CSV or Excel file (up to 20 MB per file, up to 8 files per message, 40 MB in total) and say "Take a look at this spend sheet for me", and Kumi calculates from the sheet. To import the sheet as long-term team data, say "Import this sheet into the ontology". See [Objects: view, export and import from spreadsheets](/en/ontology/objects-import/).

## Common situations and limits

- **Kumi only starts connecting right away when you name exactly one platform that has a data pack.** If one sentence names several platforms, or Kumi isn't sure you're asking for numbers, it answers as usual and offers **Connect X** underneath, leaving the choice to you.
- **"Connect X" doesn't appear when you're asking about definitions, writing copy, or chatting.** For example, "What does ROAS mean?" doesn't trigger connecting.
- **If an integration for this platform already exists but can't be used, Kumi reuses it.** It runs a test call and tells you which step is missing, instead of building another one.
- **Drafts you create manually on the integration page aren't published automatically.** Auto-publish only applies to standard read-only integrations Kumi builds in a conversation; in every other case you click **Publish** on the integration page.
- **When a platform name is also an ordinary word** (for example "line" in English or "meta" in Spanish), Kumi only recognizes the proper-noun spelling (LINE, Meta).

## If something goes wrong

- Still "Not connected" after entering a token, or the test call failed: read the reason in the message. Common ones are covered in each platform page's "Common questions".
- The connection card says "Needs reauthorization": the platform authorization expired or the token is no longer valid. Open the connection and click **Reauthorize**, or enter the token again.
- For more symptoms, see [Can't connect, authorization expired, or no data](/en/troubleshoot/connections/).

## Related articles

- [Connections: integrations, MCP, data packs, read and write](/en/data/connections-overview/)
- [Connect Meta Ads](/en/data/meta/)
- [Connect other platforms and your own systems](/en/data/other-platforms/)
- [5 minutes: get your first answer](/en/start/first-answer/)
