---
title: "When Kumi is missing something, it suggests adding it"
description: When Kumi can't answer or can't do something, it notes what's missing. If the same thing comes up twice this week or for two people, it becomes a suggestion in Waiting for you; the owner clicks Set it up and Kumi builds it.
type: how-to
audience: human
assets: [connection, automation, app, skill]
capabilities: [R10]
philosophy: [you-decide, assets-as-context]
roles: [owner, editor, member]
verified: 2026-10-26@dd35d51f
---

Lin asks "Which had the higher ROAS last week, Google Ads or Meta?", and the workspace hasn't connected Google Ads yet. Kumi answers the Meta half and says plainly that it can't answer for Google Ads. Wang asked about Google Ads earlier this week too, so under "Google Ads data isn't connected yet" a line appears: **Asked Nathan (request #2 this week). You'll see an update here**. Nathan, the owner, sees "Connect Google Ads" in Waiting for you: who asked, what he'll be able to ask once it's set up, what he needs to do (create OAuth credentials in Google Cloud, authorize, and enter a developer token, about 15–30 minutes), and roughly how many credits it takes. He clicks **Set it up**. Kumi opens a build conversation, sets up the connection, and stops at the one step only he can do: authorizing. Once he authorizes and a test pull succeeds, it goes live. When Lin opens that conversation again, she sees **Google Ads data is ready · Nathan 10/27** and clicks **Answer again with Google Ads data**; this time both platforms are side by side.

Why it works this way: marketing teams don't have engineers or data staff on hand, so a request alone doesn't get anything built. Kumi writes up what's missing and builds it itself, and a person only says yes once, before credits, plan slots, or authorization come into play. [People only do the step that has to be theirs](/en/philosophy/you-decide/). The connections, dashboards, reports, and skills that get added become new assets, so [the same question gets answered directly next time](/en/philosophy/assets-as-context/).

:::note[Before you start]
- **Who triggers it**: Kumi keeps track in anyone's conversations. Only the owner sees suggestions and decides on them. Members and editors see progress in their own conversations.
- **No notifications**: suggestions don't go to the bell or email. They only show up under Waiting for you and in the conversation where they came up.
:::

## What Kumi suggests

Only things Kumi can build itself:

| What's missing | Example | What Kumi does after you click Set it up | What you do |
| --- | --- | --- | --- |
| Platform data | Questions about Meta, Google Ads, GA4, Shopify, or Ptengine before they're connected | Opens a build conversation, connects it with the built-in template (read-only), and stops at authorization; for Meta, Google Ads, GA4, and Shopify the connection opens right away so you can enter credentials and authorize | Authorize the platform once (Ptengine about 1 minute; Meta system user token about 5 minutes; GA4 and Shopify about 10 minutes; Google Ads also needs a developer token, about 15–30 minutes) |
| A platform action | Kumi can read Meta but can't change budgets | Adds the standard write action to the existing connection and does a dry run, with no real changes | Re-authorize if the platform needs more permission |
| A dashboard | You want a "Weekly channel comparison" you can open any day | Builds the dashboard and checks every number on the page against Q&A before publishing | Nothing |
| A scheduled report | "It would be great to get this every Monday" | Creates an automation for Mondays at 9:00 and runs it once right away | Nothing |
| A skill | A set of steps you keep repeating | Writes it up as a skill and walks through it once | Nothing |

Platforms without a built-in connection template (TikTok, Xiaohongshu, and so on) and metrics or terms missing from the ontology aren't suggested here. For the first, connect in a conversation or upload a spreadsheet as usual; the second is handled by [ontology improvement suggestions](/en/ontology/drift-improve/).

## When Kumi suggests something

- The same thing comes up **for the 2nd time this week**, or **2 people** run into it;
- Someone **says they want it** ("it'd be great to have this as a dashboard"), which counts on the first mention. When a member doesn't have build permission, Kumi notes what they asked for;
- At most **3** suggestions at a time, ranked by times × people. The rest wait until earlier ones are handled.

Kumi keeps only the term, the count, and who ran into it, never anyone's exact words.

## Deciding in Waiting for you

Each suggestion says:

- **Once added**: what more Kumi can answer or do;
- **What you do**: only the step a person has to take (the real steps and rough time for that platform), plus what Kumi will do;
- **Cost**: estimated credits based on similar builds in this workspace. A dashboard also notes that it uses 1 app slot (how many are used out of the total).

Buttons:

- **Set it up**: Kumi starts. The row collapses to "Started…" and later says it's done. If it can't be set up, it says why, and the suggestion goes back on the list ("Last attempt didn't finish") so you can try again. Anything stuck halfway for 3 days counts as not finished. The setup conversation Kumi opens for it has a banner at the top, "From a “Waiting for you” suggestion: Connect Google Ads · approved by Nathan on 10/27", with **Open “Waiting for you”** next to it; the first message is just the task ("Connect our Google Ads data…"), with no "from…" prefix, and Kumi still knows where it came from.
- **Send me a Monday report instead** (dashboards only): doesn't use an app slot. When app slots are used up, or this workspace can't build dashboards yet, this is the main button.
- **Not now**: Kumi won't suggest this for 30 days, and conversations stop showing "Suggested to".
- **Don't suggest again**: never suggested again. You can restore it in **Workspace settings → Personalization → Suggestions you turned off**; restoring starts the count over.

Everything you decide can be **undone**: while it's being set up, undoing stops it (partial work stays in the build conversation and won't go live). Once it's done, undoing removes what was built: the connection goes back to how it was before, the scheduled report is deleted, the dashboard goes offline, the skill is deleted, or only the added write action is removed.

## What you see in the conversation

One line under the answer where it came up (in a conversation, only under the latest answer for the same thing):

| Situation | The owner sees | Everyone else sees |
| --- | --- | --- |
| Suggested | the "…" weekly report: added to Waiting for you · **Set it up now** (opens what you'd get, what you do, and the cost; nothing starts until you click **Set it up**; you can also choose **Not now** or **Don't suggest again**) | Google Ads data: Asked Nathan (request #2 this week). You'll see an update here |
| Being set up | Setting up: … · **See progress** · **Withdraw**; a scheduled report says "… is set up. Running the first one now · Open automation" | Setting up: … (Nathan approved); a connection waiting on authorization says "…: waiting for Nathan to finish authorizing on the platform" |
| Ready | … is ready · 10/27, plus the next step for that kind: connections **Answer again with …**, dashboards **Open dashboard**, scheduled reports **Open automation** | Same, signed Nathan |
| Couldn't set up | … · Couldn't set this up: reason · **Try again** · **See why** | …: this attempt didn't finish. Nathan can try again |
| The owner said not now | Nothing | …: Nathan isn't setting this up for now |

**Answer again with …** asks that turn's original question once more. After you use it, the button no longer appears. Once a platform is connected, the answer no longer says it isn't connected.

## FAQ

<details><summary>After I click Set it up, will I have to confirm again?</summary>

No. Publishing the dashboard, saving the skill, and adding the write action to a connection are allowed once inside that build conversation (a new dashboard, a new skill, or only standard write actions added to the same connection), without another confirmation. Other write actions (changing budgets, pausing ads) still need your confirmation every time. Only if adding something would change an existing team definition does it go through an ontology change card and ask again.
</details>

<details><summary>Can members click Set it up themselves?</summary>

No. Adding something uses credits, plan slots, and authorization, so only the owner decides. Members can still connect their own personal connections in a conversation as usual.
</details>

<details><summary>What if a suggestion just sits there?</summary>

Kumi won't nag or send notifications; it'll still be there tomorrow. If you don't want to see it, click **Not now** or **Don't suggest again**.
</details>

## Related articles

- [Connect data in a conversation](/en/data/connect-in-conversation/)
- [Scheduled automations](/en/today/automations/)
- [Notifications](/en/today/notifications/)
