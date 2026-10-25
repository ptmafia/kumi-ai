---
title: Create an automated rule in one sentence
description: Say "alert me when…" or "send me the review every Monday", and Kumi watches the numbers, sends reports and prepares the next step for you — on a condition or on a schedule.
type: how-to
audience: human
assets: [automation]
capabilities: [R02]
philosophy: [proactive]
roles: [owner, editor, member]
verified: 2026-10-24
---

Hand the things you check every day to Kumi: say one sentence and confirm one card. From then on Kumi alerts you or the owner when a condition is met, and sends reports on schedule.

:::note[Before you start]
- **Who can create**: owners, editors and members can create rules that only alert themselves, and scheduled reports. Alerting other people, having Kumi analyze, or preparing actions needs edit access to that ontology. Viewers can't create rules.
- **How many**: each plan allows a different number of automated rules. See [Plans, credits and usage](/en/account/plans-billing/).
:::

## The fastest way: say it in a conversation

**On a condition** (automated rules):

> Alert the owner when a campaign's ROAS stays below 1.5 for 3 days in a row, and look into why.

> Alert me when a featured product is out of stock or running low.

**On a schedule**:

> Every Monday at 10:00, send me last week's ad review and save it to the Library.

## Steps

1. **Say it**: state the condition or the time on the home page or in any conversation. Kumi asks about anything unclear.
2. **Check the confirmation card**: Kumi writes the rule as one sentence, such as "Every day at 09:00, check: when an ad campaign's ROAS (platform-reported) was below 1.5 yesterday, notify me." Condition-based rules include a dry run like "Based on the last 30 days, this rule would have alerted 2 times". Scheduled ones spell out four lines: **time** (next run), **each run** (what it does), **results** (who gets them, whether they're saved to the Library) and **actions** ("report only, no ad changes" or "stops for your confirmation before any ad change").

   ![The confirmation card for an automated rule](/screenshots/en/rule-confirm.webp)

3. **Confirm**: choose **Start** and the rule begins checking on schedule. The first check only records what already matches; it doesn't send alerts for those after the fact.
4. **Get alerts**: when it fires you'll get a notification in the sidebar bell, with **View**, **Snooze 7 days** and **Stop notifying me**. Alerts from the last 24 hours also appear under **Today** on the home page.

## Manage rules and scheduled tasks

Open **Workspace → Automations** at the bottom of the sidebar. Scheduled and condition-based ones are in one list, with the status **Running**, **Paused** or **Closed**. **Ask Kumi to create** at the top right takes you to a conversation to create one in a sentence.

![The Automations page: scheduled and condition-based in one list](/screenshots/en/automations.webp)

Open one to:

- **Run now** (for condition-based ones: **Check now**)
- **Pause** / resume
- **Edit in a conversation**: change the condition, time or recipients in a sentence; it's confirmed the same way
- **Delete**: results already saved to the Library are kept

Times follow the workspace time zone, which the owner can change under **Workspace settings → Kumi assistant**. To get alerts by email too, turn on **Also email me automated rule alerts (once a day)** in the account menu (only shown when the workspace has email set up).

## FAQ

<details>
<summary>Will a rule pause ads on its own?</summary>

Not by default. A rule can have Kumi prepare an action, but it always waits on a confirmation card before running. Scheduled tasks that would change ads also stop and wait for you each time.
</details>

<details>
<summary>What happens if a teammate edits a rule I created?</summary>

An automation runs as one person, with that person's current permissions. If someone else changes what it does (condition, who gets alerted, analysis or actions), it runs as them from then on, and you get a notification. Changing only the name or time doesn't switch who it runs as.
</details>

<details>
<summary>An automation shows "Paused", but I never paused it.</summary>

Usually the data source's authorization expired, or the creator left the workspace or became a viewer. The details explain the reason and how to resume — for example "The data source's authorization expired; reconnect it to resume."
</details>

## Related articles

- [Home "Today": what to check and do each day](/en/today/today/)
- [Confirmation cards: when Kumi asks, how to edit, how to undo](/en/ask/confirm-cards/)
- [Define a metric](/en/ontology/define-metric/)
