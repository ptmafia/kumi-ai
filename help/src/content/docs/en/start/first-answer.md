---
title: "5 minutes: from \"Get started with Kumi\" to your first answer"
description: The first time you open Kumi, follow the "Get started with Kumi" conversation to say what you work on and connect one platform, get your first answer calculated from your own data on the spot, then hand Kumi what needs watching every day.
type: how-to
audience: human
assets: [conversation, connection, ontology, automation, memory]
capabilities: [T17, D02, O04]
philosophy: [answer-first, you-decide, say-it]
roles: [owner]
verified: 2026-10-25@fff2ba85
---

The first time you open Kumi, you don't see a settings page or a feature tour. You see a conversation called "Get started with Kumi." Kumi asks what you work on, asks you to click the platform you want to connect, and once it's connected immediately calculates last week from your own data: how much you spent, what ROAS was, how it compares with the week before, and which campaign is dragging things down most. Take Manager Wang, the Owner of the "Kumi Demo" workspace for a running-shoe brand. Manager Wang clicks "Paid ads" and "Meta" and pastes a token, and in under 5 minutes Kumi replies: "Connected. Here's your last week (…): spend ¥2,140,000, up 12% from the week before; ROAS (platform-reported) fell from 2.9 to 2.4; the worst performer was "BF_Commuter_Retargeting" (ROAS 0.8)." Below that are three questions you can follow up with.

People only know whether a tool is worth investing in once they see a first number calculated from their own data; having to build a model and write metric definitions before you can ask is where most people give up. So Kumi answers first and builds later: whatever's missing gets filled in in this conversation, and the connection and default definitions it adds become team assets along the way (see [Answer first, build later](/en/philosophy/answer-first/)). Throughout, you only do the few steps only a person can do: say what you work on, enter a token or authorize, pick one account if you have several ad accounts, and decide whether Kumi should watch things every day (see [People only handle the checkpoints and confirmations](/en/philosophy/you-decide/)). When you're done, you have a connected platform, a usable set of default definitions, your first real answer and, optionally, an automated rule that checks every morning.

:::note[Before you start]
- **Who sees this**: the person who creates the workspace (the Owner) goes through all 5 steps. Invited Editors, Members and Viewers take a different, shorter path; see [After you're invited to a team](/en/start/invited/).
- **You need**: an account on any one of Meta Ads, Shopify or Ptengine. A spreadsheet alone works too.
- **Not needed**: building an ontology or learning any configuration first. People who've already used Kumi in this workspace won't see this conversation again.
:::

## The fastest way: just ask

"Get started with Kumi" opens automatically the first time you open Home. If you missed it or skipped it, that's fine. Ask about the numbers you care about right in the Home input box and you get the same result:

> How much did we spend on Meta ads yesterday?

> How much did we sell on Shopify last week, and what was the average order value?

> I have a spend sheet. Help me see which campaigns aren't worth it.

If the platform isn't connected yet, Kumi doesn't send you to a settings page. It walks you through connecting it in the same conversation, then finishes answering the question (see [Connect in conversation](/en/data/connect-in-conversation/)).

## What Kumi does, what you do

| Step | Kumi does | You do |
|---|---|---|
| ① Getting to know you | Asks what you work on, and uses it to pick suggested questions and what Home "Today" shows first | Click a role, or "Just start" |
| ② Connect your data | Drafts the connection and makes a test call. For Meta, it publishes automatically once you enter the token; if the shared ontology is still empty, it generates default definitions from the platform package | Click a platform; for Shopify, first click "Allow" on the confirmation card; enter a token or authorize; with several accounts, pick one |
| ③ Your first answer | Calculates last week and compares it with the week before, using the same calculation as when you ask for numbers | Look, and click a question below to follow up |
| ④ No need to ask next time | Picks a daily-check rule based on your role and shows a confirmation card | Click "Yes, every morning at 09:00," then click "Start" on the confirmation card |
| ⑤ Invite your team | Opens the invite panel and generates a link | Send the link to your colleagues |

## Step by step

**① Getting to know you**

![The first step of the "Get started with Kumi" conversation: Kumi asks what you mostly work on](/screenshots/en/onboarding-role.webp)

Kumi says hello, then asks "First, what do you mostly work on?" Click **Paid ads**, **E-commerce**, **Content / social** or **Leading the team**. If you'd rather not choose, click **Just start**.

Kumi replies with a line that matches your role. For example, if you chose Paid ads: "Got it. For paid ads I usually look at spend, ROAS and which campaigns to stop." Your choice is recorded in the "About you" personal memory and is used only to pick suggested questions and what Home "Today" shows first.

**② Connect your data**

Kumi asks: "Where are your ads and store? Click to start connecting. I only read, and I won't change any of your settings." Below are four tiles:

- **Meta** (read-only · enter token): opens the credentials drawer. Enter a read-only access token; once Kumi's test call passes, it publishes the connection automatically. For detailed steps, see [Connect Meta Ads](/en/data/meta/).
- **Shopify** (read-only · enter token), **Ptengine** (read-only · authorize): Kumi says "Connect my X data" for you and walks you through connecting it in this conversation, with "I'm connecting X in this conversation. Follow the steps below." under the tile. Shopify has no built-in read-only template, so the first time the connection is saved a confirmation card appears first, "New integration "Shopify": N actions," listing each action as "Read-only." Click "Allow," then enter the store address and token. For Ptengine, authorize as prompted. See [Connect Shopify](/en/data/shopify/) and [Connect Ptengine](/en/data/ptengine/).
- **Upload a spreadsheet** (CSV / Excel): opens a file picker and prefills the input box with "I've uploaded a spreadsheet. Take a look: …". Once you send it, Kumi answers from the sheet, and that answer is your first answer.

Below those are two secondary options:

- **Try sample data first**: Kumi answers with a fixed set of sample numbers. The card is labeled "Sample data," and the source says "Sample data. Connect your platforms to see your real numbers." When you're done, click **Connect my data** to come back to this step.
- **Connect later**: skips this step and the next. Later, when you ask about a platform that isn't connected, Kumi still walks you through connecting it.

Google Ads and GA4 aren't among these tiles. Once one platform is connected, just say "Connect Google Ads" (see [Connect Google Ads](/en/data/google-ads/) and [Connect GA4](/en/data/ga4/)). Once connected, a centered line "Meta connected · read-only" appears in the conversation.

**③ Your first answer**

![After connecting Meta, Kumi gives last week's spend, ROAS and the worst-performing campaign](/screenshots/en/onboarding-answer.webp)

Without going through the model, Kumi uses the same calculation as when you ask for numbers to calculate last week and compare it with the week before:

| What you connected | Your first answer includes |
|---|---|
| An ad platform | Spend, ROAS (platform-reported), and the campaign with the lowest ROAS |
| Shopify | Order total, orders, average order value |
| Ptengine | Site sessions, site visitors, site pageviews |

The card title reads like "Last week · Meta," each number has "… vs. previous week" underneath, and the bottom line says "Source: …". Below that are three "Ask next" questions, such as "Which campaign had the lowest ROAS last week?" and "How much did we spend each day over the last 7 days?" Click one to follow up.

If your token can see several ad accounts, Kumi first says "Connected. Your account can see more than one ad account. Pick one and I'll use it:"; click one and it calculates.

**④ No need to ask next time**

Kumi goes on to ask: "Want me to put what needs your attention in "Today" on the home page every morning? For example, campaigns whose ROAS (platform-reported) drops below 1.5. Anything that needs your decision (pausing, budget changes) goes to "Waiting for you". You approve with one click, and I never act on my own." (If you chose E-commerce, the example becomes "products running low on stock.")

- Click **Yes, every morning at 09:00**: Kumi sends this rule for you and shows a rule confirmation card with a trial-run result. The rule only takes effect after you click **Start**.
- Click **Pick another time**: choose "Check every day at" and click "Use this time."
- Click **Not now**: whenever you want Kumi to watch something later, just say "Tell me when…".

If you only connected Ptengine, only uploaded a spreadsheet or used sample data, this step only explains what Home "Today" and "Waiting for you" in the sidebar are, and doesn't create a rule.

**⑤ Invite your team**

"You're all set. Want to bring your teammates in? They can ask right away without connecting the data again." Click **Invite teammates**, enter your colleague's email in the panel that opens, choose a role, click "Generate invite link," then click "Copy link" and send it to them (Kumi doesn't send email). The link is valid for 7 days, can be used only once, and only works for that email address. You can also click **Maybe later** and invite people any time under "Workspace settings → Members" (see [Invite members](/en/team/invite-roles/)).

## What each option means

| Option | What it means | Default | What changes if you set it | Can you undo it? |
|---|---|---|---|---|
| What you work on | Recorded in your personal memory under "About you" | Not chosen ("Just start") | Affects suggested questions and the order of "Today" | Yes: change or delete this memory in "Personalization" |
| Which platform to connect | Creates a read-only connection and, under certain conditions, generates default definitions | Not connected ("Connect later") | The whole team can use it for questions from then on | Yes: disconnect or delete it in "Connections" |
| Sample data | Only shows you how Kumi answers; these aren't your numbers | Not used | Doesn't count as your first real answer | Click "Connect my data" at any time |
| Daily-check rule | An automated rule | Every day at 09:00; paid ads checks ROAS (platform-reported) dropping below 1.5, e-commerce checks low stock | When it fires, it appears in "Today" and notifies you | Yes: pause, change or delete it in "Automations" |
| Invite teammates | Generates a single-use invite link | No invite ("Maybe later") | The other person joins with the link | Yes: regenerate the link in "Members," and the old link stops working immediately |

## Doing something else midway, skipping, continuing

- Every step can be skipped: "Just start," "Connect later," "Skip for now," "Not now," "Maybe later."
- At any step you can type and ask something else. Kumi answers as usual, and getting started stays at the step you were on. After the answer, a line appears above the input box, "2 steps left in getting started. Next: No need to ask next time," with **Continue**. Click it and Kumi asks that step again at the end of the conversation. Click × to skip the reminder this time.
- This conversation stays in your conversation list in the sidebar, so you can come back and continue any time.

## What you'll see when you're done

- Under the "Workspace" menu → "Connections" there's a published connection. If the shared ontology was empty (or still the unconfirmed default ontology) and you can publish the shared ontology, then under the "Workspace" menu → "Ontology" there's a shared ontology generated from the platform package, with definitions marked "Default definition." Home prompts you to "Confirm" it; once confirmed, the whole team calculates with it (see [Platform packages and default definitions](/en/ontology/data-packs/)).
- If you created a rule: under the "Workspace" menu → Automations there's a new "On a condition" automated rule. When it fires the next morning, an alert appears in Home "Today."
- The "Get started with Kumi" conversation keeps your first answer and stays in your conversation list in the sidebar.

## Common situations and limits

- **The token connects, but the first answer doesn't come**: Kumi says "The platform is connected, but I can't calculate yet: …" with "Fix it" and "Try again" below. The usual cause is that no ad account has been assigned or a setting is missing; follow the prompt to fill it in.
- **"Couldn't get the numbers: the platform isn't responding."**: click "Try again," or just ask below.
- **"The connected data doesn't have a metric I can calculate yet."**: for example, a newly opened store has no orders yet. Just ask in your own words.
- **No model connection**: Home tells you. The Owner adds one under "Workspace settings → Model connections" (see [Model connections](/en/team/model-connections/)).
- **Read-only**: connections made during getting started are all read-only. To let Kumi pause ads or change budgets, turn on write access separately (see [Turn on write access](/en/data/write-permissions/)).

## If something goes wrong

- Can't connect, or authorization expired: [Can't connect, authorization expired, can't see data](/en/troubleshoot/connections/)
- Numbers look wrong: [Wrong numbers, incomplete data](/en/troubleshoot/answers/)

## Related

- [Getting around Kumi: the sidebar, the Workspace menu, ⌘K search and the account menu](/en/start/interface/)
- [Ask about your data in one sentence](/en/ask/ask-data/)
- [Home "Today"](/en/today/today/)
- [A scenario is a combination of assets](/en/scenarios/overview/)
- [Answer first, build later](/en/philosophy/answer-first/)
