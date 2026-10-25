---
title: Notifications and "Waiting for you"
description: Notifications tell you what happened (rule alerts, automation results, shares, reviews, billing). "Waiting for you" only appears when a confirmation or question is waiting on you, and one click takes you to that conversation.
type: how-to
audience: human
assets: [automation]
capabilities: [R08, R09]
philosophy: [you-decide, proactive]
roles: [owner, editor, member, viewer]
plans: [free, starter, pro, enterprise]
verified: 2026-10-25@fff2ba85
---

Notifications and "Waiting for you" are the two ways Kumi gets in touch with you. A notification is "just letting you know": the automated rule "ROAS below 1.5 for 3 days in a row" matched 4 campaigns, the weekly review automation finished running, a colleague shared the big-sale dashboard with you. "Waiting for you" means "it can't go on without you": Kumi has prepared pausing 3 campaigns and is waiting for you to click allow on the confirmation card, or it asked you which definition to use for ROAS and is waiting for your answer. You can take or leave the first; if you don't handle the second, things stop right there.

They're kept separate because people's attention is the most expensive thing there is. Kumi fetches data, calculates and prepares actions by itself, and only stops to find you where a real judgment is needed (see [People only handle checkpoints and confirmation](/en/philosophy/you-decide/)). So "Waiting for you" only appears when there's something to do, and you don't have to look for it. Rule alerts in notifications can also be snoozed or turned off with one click, so the same kind of alert doesn't keep interrupting you (see [Not having to ask: the proactive "Today" and automations](/en/philosophy/proactive/)).

:::note[Before you start]
- **Who sees them**: everyone sees the notifications sent to them and the things waiting for them.
- **What you need**: nothing to set up. To also get automated rule alerts by email, see "Email alerts" below.
:::

## Tell Kumi in one sentence: change who gets them and how often

How many notifications you get depends on how your rules and automations are set up. If it's too noisy or too quiet, just tell Kumi:

> Change the ROAS-below-1.5 alert to check once a day at 9, not every hour.

> Stop notifying me about the 80%-budget-spent rule. Only notify the campaign owner.

> Also send the Monday ad review results to Kobayashi.

The first two change automated rules, and Kumi shows a confirmation card with a trial run first; the third changes an automation's recipients. Changes to rules and automations always need confirmation, even when the confirmation mode is "Auto-run". If you just want a few quiet days, **Snooze 7 days** in the notification below is faster.

## The fastest way: click the bell, or click "Waiting for you"

- **The bell** is at the top of the sidebar, showing a count when there are unread items ("Notifications (3 unread)"). It opens the **Notifications** list, newest first, with unread ones marked, and **Load more** at the bottom. **Mark all as read** is in the top-right.
- **Waiting for you** is in the sidebar below "New conversation" and search. It only appears when a confirmation or question is waiting for you, with a count ("2 waiting for you"). Clicking it opens the most recent conversation that's waiting for you, with the confirmation card or question card right there.

<!-- shot: notifications | The notifications panel: a rule alert with "Take a look / Snooze 7 days / Stop notifying me", an automation finished item, a share item; "Mark all as read" at the top -->

## Kinds of notifications and what the buttons do

| Kind | What you'll see | What you can do |
|---|---|---|
| Automated rule alert | "ROAS below 1.5 · 4 campaigns: Spring Launch, … and more", followed by what was done this time, for example "3 × Pause campaign ready for your confirmation", "Analysis started", "Ran … automatically on 2" | **Take a look**, **Snooze 7 days**, **Stop notifying me** |
| Automated rule expiring soon | "The automated rule "…" expires in 7 days. Renew it to keep it running" | **Take a look**, **Renew** (adds 90 days) |
| Automated rule paused | "The automated rule "…" is paused: the creator has left the workspace…" | Click to deal with it |
| Automation result | "Automation "Weekly review" finished: …", or "missed a run", "It didn't run this time", "didn't finish this time" plus the reason | Click to see this run |
| Automation taken over, paused, expired | "… took over your automation "…". It now runs as them", "Automation "…" is paused: …" | Click to open |
| Confirmations and questions | "An action is waiting for your approval: …", which later becomes "Approved / Declined / Not approved in time, declined automatically"; "A question is waiting for your answer: …" | Click to deal with it |
| Reviews | "… asked you to review "…"", "Review "…" was approved and the action ran" | Click to open the review |
| Shares and handovers | "… shared "…" with you (can edit)", "… transferred ownership of "…" to you", "Your role was changed to "Editor"" | Click to open the asset |
| Setup requests (owner) | "… wants to build an app. Turn on the settings it needs.", "… asked you to finish setting up the integration "…"" | Click to go to the settings |
| Plans and billing | "You've used 80% of this month's credits", "You've used all credits for this month. New questions can't be sent for now", "Pro trial: 3 days left…" | Click to open billing |

What the three buttons on a rule alert do:

| Button | Effect | Message | Can it be undone |
|---|---|---|---|
| **Take a look** | Opens what this rule matched this time | — | — |
| **Snooze 7 days** | This rule won't alert you for 7 days | "Snoozed for 7 days: no alerts during this time" | Comes back automatically when it ends |
| **Stop notifying me** | This rule won't alert you again; other recipients aren't affected | "This rule won't notify you anymore" | Yes: click **Notify me again** under "Automated rules" in the ontology |
| **Renew** | Rules that run automatically expire after 90 days; renewing runs them for another 90 days | "Renewed for 90 days" | — |

When the asset has been deleted or you no longer have access, the notification is marked "Deleted" or "No access", and the buttons no longer appear.

## What's in "Waiting for you"

**Waiting for you** in the sidebar only counts two things: **confirmation cards** (before Kumi writes to an external system, changes the ontology, or sends something out) and **question cards** (when Kumi needs your answer to continue). Both stay in their own conversations:

1. Click **Waiting for you** to open the most recent conversation that's waiting for you.
2. On a confirmation card, choose **Allow**, **Edit and run** or **Deny**; on a question card, pick an answer or add a sentence.
3. Each one you handle reduces the count by one; when there are none left, the item disappears from the sidebar.

"Today" on Home also has a **Waiting on you** section with a wider scope: reviews or prepared actions waiting for you, or your automations that stopped. This section can't be removed from Home; you can only reorder it (see [The interface is an asset too](/en/ui/ui-config/)).

Confirmation cards have a time limit and won't run once expired: the card says "Auto-denied if not handled within N minutes". For actions prepared by automations and automated rules, if nobody handles them for a while, another notification reminds you. For what to do after expiry, see [Expired confirmation cards, stalled runs](/en/troubleshoot/confirm-runs/).

## What Kumi does and what you do

| Kumi does | You do |
|---|---|
| Runs daily checks, matches rules, runs automations, and writes the results as one-sentence notifications | Glance at them when you have time |
| Prepares actions and stops at the confirmation card | Click "Waiting for you" and decide |
| Once you snooze or turn off a kind of alert, stops bothering you with it | If it's noisy, click **Snooze 7 days** or **Stop notifying me** |

## Email alerts

- The account menu has **Also email me automated rule alerts (once a day)**. When ticked, automated rule alerts are gathered into one email a day. It only appears when the platform has email set up and this workspace has automated rules that notify other people.
- Automations let you set who gets the results; when email is set up, an email is also sent, titled "Kumi · Result of automation "…"".
- Kumi doesn't send emails when you invite members; you send the invite link yourself.

## What you'll see when it's done

- A confirmation card you've handled changes to approved or declined, and the matching notification changes to "Approved: …" or "Declined: …".
- The **Waiting for you** count in the sidebar goes down; once everything is handled, the item disappears.
- After **Mark all as read**, the count on the bell disappears.
- For a rule where you clicked **Snooze 7 days** or **Stop notifying me**, you'll see "Snoozed for 7 days: no alerts during this time" or "This rule won't notify you anymore", and it no longer appears in your notifications.

## Common situations and limits

- **Too many notifications**: first click **Snooze 7 days** on the noisiest rule; if you don't need it long-term, **Stop notifying me**, or change the check frequency and threshold in the rule details. See [Create an automated rule with one sentence](/en/today/rules/).
- **"Waiting for you" disappeared**: there's no confirmation or question waiting for you right now. Reviews and stopped automations are in **Waiting on you** under "Today" on Home.
- **A notification opens as "Deleted"**: the asset was deleted later; the notification is kept as a record.
- **Didn't get a rule alert**: see [Automations didn't run, rules didn't alert, or got paused](/en/troubleshoot/automations/).

## If something goes wrong

- Rules didn't alert, automations didn't run or got paused: see [Automations didn't run, rules didn't alert, or got paused](/en/troubleshoot/automations/).
- Confirmation cards expired, runs stalled: see [Expired confirmation cards, stalled runs, unknown results, queues](/en/troubleshoot/confirm-runs/).
- Alerts about using 80% or all of your credits: see [Out of credits or hit a plan limit](/en/troubleshoot/plans-limits/).
- Notifications failed to load: the panel says "Couldn't load notifications"; click **Retry**.

## Related articles

- [Home "Today"](/en/today/today/)
- [After a rule fires: notify, ask an agent to analyze, prepare actions, run automatically, and undo](/en/today/rule-responses/)
- [Confirmation cards and question cards](/en/ask/confirm-cards/)
- [Account, language, email alerts and multiple workspaces](/en/account/profile/)

## Related ideas

- [People only handle checkpoints and confirmation](/en/philosophy/you-decide/)
- [Not having to ask: the proactive "Today" and automations](/en/philosophy/proactive/)
