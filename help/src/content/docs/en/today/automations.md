---
title: "Scheduled automations: recurring reports"
description: Have Kumi do something on schedule every day, week or month, such as sending last week's ad review to you and your colleagues and saving it to the Library. Whenever it needs to change your ads, it stops and waits for your confirmation every time.
type: how-to
audience: human
assets: [automation, conversation, file]
capabilities: [R04, R06]
philosophy: [proactive, one-gate]
roles: [owner, editor, member]
verified: 2026-10-25@fff2ba85
---

A scheduled automation is a task you hand to Kumi to do on a schedule: when the time comes, Kumi opens a new conversation, fetches data, analyzes and writes a brief according to the instructions you set, sends it to the people you chose, and saves a copy to the Library if needed. For example, the ad lead at "Kumi Demo" says "Every Monday at 10, send last week's ad review to me and Lin Xia, and save it to the Library". Kumi drafts a card: "Time: every Monday 10:00, next Nov 3 10:00", "Each run: summarize last week's Meta and Google Ads spend and ROAS (platform-reported) using the team's definitions, list the 3 best and worst campaigns, conclusion first, then the supporting numbers", "Result: Send to you, Lin Xia; also save to the library", "Actions: Reports only — no ad changes". The ad lead clicks **Create**, and from then on, every Monday at 10, the review shows up in both people's notifications on its own.

With something like a weekly report, the hard part isn't doing it once; it's doing it on time every week with consistent definitions. Dashboards only work if someone looks at them, and scheduled jobs often fail silently with nobody noticing. Kumi's automations run on schedule, every result is recorded, and you're notified when a run didn't finish, was missed, or was paused. That's [not having to ask](/en/philosophy/proactive/). It uses the team's ontology and connections, so the numbers are defined the same way every week, and every result can be saved to the Library as a past conclusion the next review can reference. When a run needs to change platform settings, it stops and waits for the creator to confirm instead of changing anything itself, going through [that same confirmation gate](/en/philosophy/one-gate/).

:::note[Before you start]
- **Who can create them**: Owners, Editors and Members; Viewers can't ("Viewers can't create automations").
- **Where to create them**: only by saying one sentence in a Kumi conversation, to create or change them. There's no form.
- **Quotas**: at most 100 scheduled automations per workspace; all scheduled automations together can run at most 50 times a day (manual runs count too). Each run uses credits according to Kumi's model; if credits run short, that run doesn't happen.
- Alerts triggered by a condition ("Alert me if ROAS drops below 1.5") are automated rules. See [Create an automated rule with one sentence](/en/today/rules/).
:::

## The fastest way: tell Kumi in one sentence

> Every Monday at 10, send me last week's ad review and save it to the Library.

> Every morning at 9, send me yesterday's spend and ROAS for each platform.

> On the 1st of every month, put last month's spend and ROAS per channel and Shopify order total into a report, and send it to Lin Xia and Zhou Zhou, until March 31, 2027.

> Every Monday and Thursday at 18:00, list the stock of the featured product "Silver-Gray Runner" and its active campaigns for me.

When you don't say a specific time, Kumi uses 09:00 and states it on the card.

## What Kumi does and what you do

| Kumi does | You do |
|---|---|
| Turns your words into a name, what to do each run, the time, recipients, whether to save to the Library, and whether it will change your ads | Read the confirmation card and edit if needed |
| States the next run time | Click **Create** |
| When the time comes, opens a new conversation, fetches data and writes the brief as instructed; when information is incomplete, goes with the most reasonable reading and says so | — |
| Sends the result to the recipients and saves it to the Library (if chosen) | Read the result |
| Stops when a run needs to change platform settings and waits for the creator to confirm | Go to the conversation to confirm or deny |
| Notifies you when a run didn't finish, was missed or was paused, stating the reason | Deal with the cause, then click **Resume** |

## Create one step by step

1. **Say one sentence.** State the time and the task on Home or in any conversation.
2. **Read the confirmation card.** The title is "Create automation "Monday ad review"", and the card has four or five lines:
   - **Time**: "every Monday 10:00, next {time}".
   - **Each run**: the complete instructions Kumi follows each time.
   - **Result**: "Send to you, Lin Xia; also save to the library" or "Send to you".
   - **Actions**: "Reports only — no ad changes" or "Stops for your confirmation before any ad change".
   - **Expires in**: when an end date is set, "Until {date}".
3. **Edit if needed.** Click **Edit directly** to change the **Name**, **Each run**, **Run at**, and **Also save each result to the library**. After editing, the button changes to **Create with changes**. To change recipients, days of the week or the end date, tell Kumi directly in the conversation.
4. **Click "Create".** This card has no "run automatically" option: creating and changing automations always needs a person to confirm.
5. **Receive results on schedule.** Recipients get the notification "Automation "Monday ad review" finished: {summary}"; when email is set up, they also get an email "Kumi · Result of automation "Monday ad review"".

<!-- shot: automation-detail | Automation details: "Run now" and "Pause", the recent runs list, and the "What it does", "Time" and "Who can see it" cards -->

## What each option means

| Option | Meaning | Default | What changes if you change it |
|---|---|---|---|
| **Time** | Daily / certain days of the week (multiple allowed) / a day of the month + time, in the workspace time zone | What you said; 09:00 if you didn't give a time | The next run time changes accordingly; changing only the time doesn't change who it runs as |
| **Each run** | The complete instructions Kumi follows each time, up to 4,000 characters | — | If someone else changes it, it runs as the person who changed it from then on |
| **Send to** | Members of the workspace, up to 50; recipients can see this automation | Only you | Same as above |
| **Save to the Library** | "Save every result" or "Don't save" | On when you say "save it", "keep a record" or "report" | Saved results remain even after the automation is deleted |
| **Actions** | "Reports only — no ad changes" or "Stops for your confirmation before any ad change" | Reports only | Can only be changed in a conversation |
| **Expires in** | Until which day | Never expires | Stops running after expiry; extending the end date resumes it |

If you choose the 31st as the day of the month, months without that day run on the last day of the month.

## What you'll see when it's done

- A new row appears under **Workspace → Automations** in the sidebar, labeled "Schedule · to 2 people", with the status **Running** and "Next {time}".
- Each run is one conversation, named "Monday ad review · 11/03", marked "Automation" in the conversation list.
- If you chose to save to the Library, a "Monday ad review 11/03" appears in the Library, visible to all recipients.

![The "Automations" page: scheduled and condition-based ones listed together](/screenshots/en/automations.webp)

## The status of each run

In **Recent runs** in the automation details (the last 30 runs are kept):

| Status | Meaning |
|---|---|
| **Completed** | Finished, with a summary; you can click **Open report "…"** or **See how it ran** |
| **Running** | Still running; the page refreshes every few seconds |
| **Waiting for you to confirm** | "A step needs to change a setting — confirm it in the chat and it will continue"; click **Review now** |
| **Didn't finish** | The reason is written below, for example "It hit the time limit before finishing. Try splitting the request into smaller parts" |
| **Missed** | The service was offline at the time; runs more than 6 hours late aren't made up |
| **Didn't run** | For example, credits ran short, the day's runs were used up, or it's paused |

**See how it ran** (the run's conversation) can only be opened by the person it runs as.

## Common situations and limits

- **Each run lasts at most 10 minutes**; going over counts as not finished. If the instructions are too big, split them into several automations.
- **Runs always stop when they need to change platform settings**: an automation's conversation always asks first. The "Auto-run" confirmation mode, the "run automatically" option on confirmation cards, and the confirmation mode and limits in the "Kumi assistant" settings don't apply to it. If nobody handles it within 1 minute, the creator is reminded; if nobody ever handles it, it's denied on timeout and doesn't run.
- **A run missed because the service was offline**: only the most recent one is made up, and only if it's less than 6 hours late.
- **3 unfinished runs in a row pause it automatically**: "It didn't finish 3 times in a row, so it's paused. Fix the cause, then click Resume".
- **A data source's authorization expired**: "A data source's authorization expired. Reconnect it to recover".
- **A new automation is visible only to you and the recipients by default**; you can **Share** it from ⋯ in the details.

## Common questions

<details>
<summary>The message says "These recipients aren't in the workspace"?</summary>

Recipients have to be members of the workspace, written by name or email. The message lists who it can be sent to.
</details>

<details>
<summary>The message says "It wouldn't run even once before the end date"?</summary>

The end date is earlier than the first run time. Choose a different time or extend the end date.
</details>

<details>
<summary>I want it to send only when ROAS is low?</summary>

That's a condition-based automated rule. Say "Alert me when ROAS has been below 1.5 for 3 days in a row". See [Create an automated rule with one sentence](/en/today/rules/).
</details>

For more symptoms, see [Automations didn't run, rules didn't alert, or got paused](/en/troubleshoot/automations/).

## Related articles

- [Manage automations: who it runs as, taking over, pausing, quotas](/en/today/manage-automations/)
- [Get an ad review automatically every Monday](/en/scenarios/weekly-review/)
- [Save answers, cards and pages as assets](/en/assets/save-answers/)
- [Confirmation cards: when Kumi asks you to confirm, how to edit, how to undo](/en/ask/confirm-cards/)
