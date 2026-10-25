---
title: "5 minutes: get your first answer"
description: The first time you open Kumi, follow the "Get started with Kumi" conversation, connect one platform, and get your first answer calculated from your own data.
type: how-to
audience: human
capabilities: [T17]
philosophy: [answer-first]
roles: [owner, editor, member]
verified: 2026-10-24
---

Follow these steps and within 5 minutes you'll see Kumi's first answer from your own ad, store or website data — and hand Kumi the things you need to watch every day.

:::note[Before you start]
- **Who can do this**: the person who created the workspace (the owner) goes through the full flow. Teammates who were invited should read [Joined a team? Do these three things first](/en/start/invited/).
- **You need**: an account on one platform — Meta ads, Shopify or Ptengine. A spreadsheet works too.
- **You don't need**: to build an ontology or learn any settings first.
:::

## The fastest way: say it in a conversation

The first time you enter a workspace, Kumi opens a conversation called **Get started with Kumi**. There's nothing to look for — just answer its questions.

Missed it? No problem. Ask about the numbers you care about in the box on the home page, for example:

> How much did we spend on Meta ads yesterday?

If Meta isn't connected yet, Kumi doesn't ask you what to do. It walks you through connecting it in the same conversation, then finishes answering the question.

## Steps

1. **Say what you work on**. Kumi asks what you mainly work on. Choose **Paid ads**, **E-commerce**, **Content / social** or **Leading the team**, and Kumi suggests the questions people in that role ask most. To skip, choose **Just start**.

   ![The first step of "Get started with Kumi": Kumi asks what you work on](/screenshots/en/onboarding-role.webp)

2. **Connect your data**. Choose your platform:
   - **Meta**: paste a read-only access token on the connection page that opens. See [Connect Meta ads](/en/data/meta/).
   - **Shopify**, **Ptengine**: Kumi walks you through it in this conversation. See [Connect Shopify](/en/data/shopify/) and [Connect Ptengine](/en/data/ptengine/).
   - Only have a spreadsheet: choose **Upload a spreadsheet**. Just want to look around: choose **Try sample data first**.

   Kumi only reads your data. It never changes any settings on the platform.
3. **See your first answer**. As soon as you're connected, last week's results appear in the conversation. For paid ads that's spend, ROAS and the campaign that's dragging you down, with the data source underneath. Choose one of the questions below it to keep going.

   ![After Meta is connected, Kumi shows last week's spend, ROAS and the weakest campaign](/screenshots/en/onboarding-answer.webp)

4. **Hand the daily check to Kumi**. Kumi offers to put what needs your attention on the home page under **Today** every morning — for example, "campaign ROAS drops below 1.5". Choose **Yes, every morning at 09:00**, then choose **Start** on the confirmation card; the rule only takes effect after you confirm. From then on, anything that needs your decision (pausing, budget changes) shows up under **Waiting for you** in the sidebar.
5. **Invite your team** (optional). Choose **Invite teammates** to create an invite link and send it. They can start asking right away without connecting the data again.

You can skip any step. If you type a different question halfway through, Kumi answers it as usual and shows a **Continue** line above the input box to take you back to the unfinished step. The conversation stays in the sidebar so you can come back to it any time.

## FAQ

<details>
<summary>I didn't create the workspace. Why don't I see the "Connect your data" step?</summary>

Invited people get a different flow: a welcome, the team's definitions, one common question to try, and where to look when you're needed. Data is connected by an owner or editor — you just ask. Viewers only see the welcome, the definitions and the last step.
</details>

<details>
<summary>I chose Meta, but the first answer doesn't appear.</summary>

Usually the token connects but no ad account is assigned to it. Kumi then asks for your ad account ID (it starts with act_). The platform may also be temporarily unresponsive: choose **Try again**, or just ask your question below.
</details>

<details>
<summary>I picked the wrong role. How do I change it?</summary>

It's saved as a memory under **Workspace settings → Personalization**, where you can view or delete it. It's only used to pick suggested questions and what appears first under **Today**.
</details>

## Related articles

- [How Kumi works: ask → calculate → confirm → act](/en/philosophy/everything-is-an-asset/)
- [Ask about your data in one sentence and understand the answer](/en/ask/ask-data/)
- [Home "Today": what to check and do each day](/en/today/today/)
