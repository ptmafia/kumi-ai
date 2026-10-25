---
title: Answer first, build later
description: Kumi answers what you asked first. Whatever's missing gets connected or built in the same conversation, and what gets added becomes an asset along the way. You don't have to finish setting things up first.
type: philosophy
audience: both
assets: [connection, ontology]
capabilities: [D02, T17]
philosophy: [everything-is-an-asset, say-it]
roles: [owner, editor]
verified: 2026-10-25@t-trust
---

Kumi doesn't make you configure before you use it. You ask a question; whatever's missing, Kumi fills in **in this conversation**, then finishes answering. What it fills in, such as an integration or a set of default definitions, becomes an asset you keep along the way. For example, Kobayashi's first question is "How much did we spend on Meta ads yesterday?" and the workspace hasn't connected Meta yet. Kumi doesn't reply "Please go to the settings page and connect first." It starts connecting right in this conversation, asks Kobayashi to click "Connect" on the card and paste a token, and once connected, comes back to the conversation and answers "how much did we spend yesterday."

Why design it this way? The implementation phase is where marketing tools lose the most people: build the data model first, write the metric definitions first, import the data first, and weeks go by before the team sees a single useful number. People only know whether a tool is worth investing in once they see **a first number calculated from their own data**. So Kumi reverses the order: answer first, and build assets while answering. Default definitions are a starting point, not the end point; you change and review them as usual afterwards. In the [asset loop](/en/philosophy/everything-is-an-asset/), this principle starts "building assets" from the first minute, without you setting aside time to build.

## What it looks like in Kumi

### Ask about a platform that isn't connected, and connect it in the conversation

When you ask about a platform that has a platform package (Meta, Google Ads, Shopify, GA4, Ptengine) and it isn't connected yet, and you have permission to connect it, Kumi starts connecting it in this conversation:

1. Kumi drafts the integration. Meta has a built-in standard read-only template, so it's created directly; for Google Ads, Shopify and GA4, the first time the integration is saved you click **Allow** on a confirmation card.
2. Kumi stops at the step only a person can do: "On the card above, click "Connect" and enter your Meta access token (a system user token with read-only permission is enough; it's entered only on the integration page, and I can't see it)."
3. You enter it. Kumi makes one test call and, if it passes, publishes the integration automatically.
4. Kumi comes back to the conversation and finishes answering your original question.

If the platform you asked about has no platform package (TikTok or LINE Ads, for example), or Kumi isn't sure you're asking for numbers, a line under the answer always says "X data isn't connected yet," with **Connect X** and **Upload a spreadsheet** next to it. If all you have is a spend sheet, that works too: upload it and Kumi calculates from the sheet first.

### Connect, and you get a set of default definitions

Once a platform is connected, if the shared ontology is still empty (or is still the unconfirmed default ontology) and the person who connected the platform can publish the shared ontology, Kumi generates and publishes the shared ontology from that platform package's **default definitions**: campaigns, spend, conversions and ROAS all get standard definitions, so you can ask right away. Settings that can be picked up automatically are: with only one ad account, it's used directly; with several, **you choose once**. The time zone comes from the creator, and the currency from what the platform returns.

Home shows "Meta connected — ask away," the first number (yesterday's spend compared with the day before), a few questions you can follow up with, and a definitions note. The note lists two definitions worth settling and says "Once confirmed, the whole team uses them." Click **Confirm**, and these definitions go from "default" to the version the team approves. Click **Have Kumi refine the ontology** to start building the ontology in conversation.

![Home after connecting a platform: the first real number, follow-up questions and the definitions note](/screenshots/en/answer-first.webp)

Until they're confirmed, numbers calculated with default definitions have the metric name in the source line marked "Default definition," reminding everyone that nobody has approved these definitions yet; once confirmed, it changes to "Certified," with who certified it and when.

### Get your first answer the first time you come in

The first time the person who created a workspace comes in, Kumi opens the "Get started with Kumi" conversation directly. It first asks what you mainly work on ("Paid ads," "E-commerce," "Content / social," "Leading the team"), then asks you to click a platform to connect your data (you can also upload a spreadsheet or look at sample data first), then gives you the first answer calculated from your numbers right there. Paid ads people see last week's spend, ROAS and the worst-performing campaign. Every step can be skipped. Closing it halfway is fine too: above the input box it says "N steps left in getting started. Next: …"; click **Continue** to come back. See [5 minutes: from "Get started with Kumi" to your first answer](/en/start/first-answer/).

![In "Get started with Kumi," the first answer given right after connecting a platform](/screenshots/en/onboarding-answer.webp)

## Where people come in

Answer first, build later doesn't mean "you don't have to do anything." It means you're only asked for the few steps only a person can do:

- **Enter credentials or authorize access**: you enter the token on the integration page; Kumi can't see it.
- **Choose an account**: with several ad accounts, choose once.
- **Confirm definitions**: default definitions can be used right away, but whether the team approves them is up to someone who can publish the shared ontology, who clicks "Confirm" or publishes a version as usual.
- **Permission to connect**: connecting data needs Editor or above, and Ptengine over MCP needs the Owner. When Members and Viewers ask about a platform that isn't connected, they don't see "Connect X" and need to ask a colleague with permission to connect it.

## How this differs from what you're used to

- **Model first, ask later**: traditional analytics tools make you build a data model, write metric definitions and import data before you can ask your first question. In Kumi, your first question is where the build starts.
- **"Please go to the settings page and connect first"**: when a platform isn't connected, you get a one-line hint that sends you out of the conversation to find the settings page and figure out how to connect, and when you come back you have to ask again. Kumi connects it in the same conversation and comes back to finish the answer.
- **Default definitions are the final definitions**: some tools give you a fixed set of metrics you can't change. Kumi's default definitions are just a starting point: any later change to a definition goes through a confirmation card, review and publishing as usual, and the version history shows how it changed step by step from "Default definition." See [Ontology: your team's shared understanding of the business](/en/philosophy/shared-understanding/).

## Where it sits in the loop

Answer first, build later hides "building assets" inside "using": you're just asking questions, but Kumi builds the two most basic assets, connections and the ontology, along the way. By the time the first answer appears, the loop is already turning. Connections are the data layer and the ontology is the definitions layer; later rules, automations and dashboards are built on top of them, and they immediately become context for Kumi's answer to the next question.

## Common questions

<details><summary>Can I take numbers calculated with default definitions into a meeting?</summary>

You can, but know that they're calculated with the platform package's standard definitions: ROAS, for example, uses the conversion value the platform reports. When the source line is marked "Default definition," the team hasn't confirmed these definitions yet; when it's marked "Certified," it's the definition the team settled on. If the team wants a different calculation, have someone who can publish the shared ontology change and publish the definition first, then take the new numbers to the meeting. See [Define a metric](/en/ontology/define-metric/).
</details>

<details><summary>I picked the wrong ad account when connecting. How do I change it?</summary>

Settings like the account are stored in the shared ontology's "Ontology settings" as source parameters. Someone who can publish the shared ontology can change them there, or you can just tell Kumi "Switch Meta to the other ad account." Scenario ontologies inherit the shared ontology's time zone, currency and source parameters. See [Shared ontology and scenario ontologies](/en/ontology/public-and-scenario/).
</details>

<details><summary>I'm a Member. Why is there no "Connect" button when I ask about a platform that isn't connected?</summary>

Connecting data needs the Editor role or above (Ptengine over MCP needs the Owner), so when Members and Viewers ask about a platform that isn't connected, Kumi only explains that it isn't connected yet and doesn't offer "Connect X." If you have a spreadsheet, upload it first and Kumi calculates from it; for long-term use, ask an Owner or Editor to connect it. See [Roles and permissions at a glance](/en/team/roles/).
</details>

<details><summary>We already built our own ontology. Will connecting a new platform overwrite it with default definitions?</summary>

No. The default ontology is only generated when the shared ontology has never been published (or is still the unconfirmed default ontology). Kumi doesn't touch an ontology someone is halfway through building, or one someone has built and published. When the new platform's objects and metrics need to go into your ontology, build them in conversation as usual and go through confirmation and publishing.
</details>

## Further reading

- [Connect in conversation: connect what's missing](/en/data/connect-in-conversation/)
- [Platform packages and default definitions](/en/ontology/data-packs/)
- [5 minutes: from "Get started with Kumi" to your first answer](/en/start/first-answer/)
- [Connect Meta Ads](/en/data/meta/)
- [A scenario is a combination of assets](/en/scenarios/overview/)
