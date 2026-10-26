---
title: "No need to ask: proactive \"Today\" and automations"
description: Kumi takes a first look for you every day and puts only what's really worth a look in Home "Today." Watching goes to automated rules; recurring work goes to automations.
type: philosophy
audience: both
assets: [automation]
capabilities: [R01, R02, R04]
philosophy: [everything-is-an-asset, one-gate]
roles: [owner, editor, member]
verified: 2026-10-25@fff2ba85
---

You don't have to come and ask Kumi "What should I pay attention to today?" every day. Kumi takes a first look for you every day and puts at most 3 things that are really worth a look in **Today**, under the input box on Home. Anything that needs constant watching goes to an **automated rule**; anything that needs doing regularly goes to an **automation**. For example, Kobayashi opens Kumi on Monday morning and "Today" shows three things: "Featured product "silver-gray running shoe" is out of stock," "Yesterday's ROAS was 2.10, 16% below the 7-day average of 2.50," and ""ROAS below 1.5 for 3 days in a row" has a new alert." Each one has a line underneath giving its source and one or two buttons next to it: "See why," "Prepare to pause." And the weekly ad review already arrived in Kobayashi's and Manager Wang's notifications at 10:00 that morning.

Why be proactive? Dashboards need someone to look at them, and people don't look every day; the day something really goes wrong is often the day nobody opened the dashboard. But letting an assistant come up with its own topics creates noise: push dozens of "AI insights" a day and soon nobody reads them. So Kumi's proactivity has strict limits. "Today" comes only from **deterministic checks**, sorted by fixed rules, and categories nobody clicks are automatically shown less often. Rules and automations are created by you with one sentence and run on the conditions and times you confirmed. In the [asset loop](/en/philosophy/everything-is-an-asset/), automated rules and automations are **dynamic assets** that run on their own. They're a scenario's "watching layer," and the step that makes assets actually work for you instead of just sitting in the Library.

## What it looks like in Kumi

### Home "Today": at most 3 items, only from deterministic checks

Each category in "Today" is a deterministic check, not a topic the model came up with:

| Category | When it appears | Common buttons |
|---|---|---|
| Connections to re-authorize | A platform's authorization expired and data can't be fetched | Reauthorize |
| Featured product stock | A featured product the team recorded is out of stock or low (needs Shopify connected) | Take a look, Prepare to pause |
| Rule alerts | An automated rule you created, or that alerts you, fired in the last 24 hours | Take a look, Prepare to pause, Review and confirm |
| Goal progress | "Goals & KPIs" are behind, ahead or achieved | Take a look, See what to adjust |
| Metric changes | Yesterday's key metric compared with the 7-day average changed by at least 15% and by a large enough margin | See why |

Things that need your call (reviews, prepared actions, stopped automations) don't take up these items; they're summed up in the top line of "Today", "Decisions waiting on you: N · Most urgent: …", which opens ["Waiting for you"](/en/today/notifications/).

Every day after 08:00 in the workspace time zone, Kumi runs all these checks in the background, then tops up with an incremental run on every hour. When you open Home, it only reads the results, so there's no waiting. Each item gets one sentence of conclusion, one line of source and one or two buttons. Clicking a button such as "See why" or "Prepare to pause" opens a new conversation and sends that sentence to Kumi. "Take a look" uses the same numbers as Home and doesn't recalculate; "Prepare to pause" shows a confirmation card directly. When there's nothing worth a look, it says "All clear today — nothing needs your attention." When some data couldn't be fetched this time, it says "Couldn't get X this time. Kumi will check again on the hour," instead of pretending all is well.

![Home "Today": Featured product "silver-gray running shoe" is out of stock (Take a look, Prepare to pause), yesterday's spend above the 7-day average (See why), ROAS has reached its goal (Take a look), each with a line of source](/screenshots/en/today-full.webp)

### You can turn things off, and they quiet down on their own

The × at the top right of each item is a menu: **Hide for today** hides just this item until the end of today; **Stop showing "X"** stops that category from appearing, and you can turn it back on under "Personalization → Home "Today"." If a category is ignored 3 days in a row (it appeared and you didn't click), it automatically drops to at most once every 3 days; ignored 6 times in a row, it drops to once every 7 days. The interface says "You haven't opened these lately, so they now show at most once every 3 days." Clicking any button once restores it. Which categories "Today" shows first and in what order can also be adjusted with one sentence; that's your [layout](/en/ui/ui-config/) asset.

If you ask "What should I pay attention to today?" in a conversation, Kumi uses the same results as Home first, then expands as needed.

### Automated rules: watching on a condition

Kobayashi says:

> Alert the owner when a campaign's ROAS stays below 1.5 for 3 days in a row, and look into why.

Kumi writes it as one sentence on the confirmation card ("Check every day at 09:00: when a campaign has ROAS (platform-reported) below 1.5 for 3 days in a row, notify the owner…") and does a trial run over the past 30 days to tell Kobayashi how many times this rule would alert. When it fires, the response can range from light to heavy: notify, ask an agent to analyze why, prepare an action for you to confirm, or act automatically (limited, expires after 90 days, undoable; pausing and resuming campaigns and changing budgets can only be prepared for your confirmation, never run automatically. See [Everything with consequences goes through the same gate](/en/philosophy/one-gate/)). The alert notification has "Take a look," "Snooze 7 days" and "Stop notifying me."

### Automations: acting on a schedule

> Every Monday at 10:00, send last week's ad review to me and Manager Wang, and save it to the Library.

The confirmation card spells out four things: the time (which day the next run is), what each run does, who gets the result and whether it's saved to the Library, and whether it will touch your ads: "Reports only — no ad changes" or "Stops for your confirmation before any ad change." When the time comes, Kumi runs as the creator with the creator's permissions at that time, writes the result into an automation conversation and sends a summary to notifications.

Scheduled automations and condition-based automated rules are both on the "Workspace → Automations" page. Their statuses are "Running," "Paused" and "Closed"; automated rules also have "Snoozed" and "Expired." You can **Run now**, pause, resume, or change them in a conversation.

![The automations list: scheduled and condition-based together](/screenshots/en/automations.webp)

### No silent failures

The worst thing about something running in the background is that it stops quietly and nobody notices. Kumi's approach:

- If the service was offline and missed a run, it catches up on the most recent one if it's within 6 hours; anything older is recorded as "Missed."
- After 3 failures in a row it pauses and notifies you, with the reason in plain language, for example "A data source's authorization expired. Reconnect it to recover."
- When an automation you created stops, it appears under "When you have time" in "Waiting for you", with the reason it stopped; click **Resume** and it picks up the original schedule.
- If the creator leaves the workspace or is downgraded to Viewer, the automation pauses, and the Owner can take it over or delete it.

## Where people come in

- **Set the conditions and times**: what to watch, how often to check, when to send the report. You say it in one sentence and check it on the confirmation card.
- **Take a look and decide whether to act**: "Today" and rule alerts give you a conclusion and a prepared action; whether to act is up to you.
- **Tune the noise**: turn off categories you don't want, snooze rules you don't care about.
- **Deal with things that stopped**: expired authorization needs you to reauthorize; a stopped automation needs you to check why and resume it.

## How this differs from what you're used to

- **Dozens of "AI insights" pushed every day**: it looks diligent, and by day three nobody reads it. Kumi's "Today" has at most 3 items, only from deterministic checks, and quiets down when nobody clicks.
- **Dashboards someone has to open every day**: the information is all there, but you have to remember to look and know where. "Today" puts what's worth a look on the Home page you open every day anyway.
- **Scheduled jobs that fail silently**: the day a report doesn't go out, it takes a week for anyone to notice. Kumi's automations record missed runs, notify you of failures, and show up in "Today" when they stop.

## Where it sits in the loop

Proactivity is the "assets work for you" part of the loop. The rules and automations you **build** with one sentence **combine** with the ontology and connections into scenarios such as "daily ad watch" and "weekly review." Their results (alerts, review reports, automation conversations) are saved back into the Library and become past conclusions the next time you ask "Why did ROAS drop this week?" In other words, they become Kumi's **context**.

## Common questions

<details><summary>Why is there no "Today" on my Home page?</summary>

Viewers' Home pages have no input box and no "Today." "Today" only checks what you can see, using your own permissions. If you're a Member or above and never see anything, most likely no data has been connected or no ontology published yet, or you turned off some categories under "Personalization → Home "Today"."
</details>

## Further reading

- [Home "Today"](/en/today/today/)
- [Create an automated rule with one sentence](/en/today/rules/)
- [After a rule fires: notify, analyze, prepare actions, act automatically and undo](/en/today/rule-responses/)
- [Scheduled automations: regular reports](/en/today/automations/)
- [Manage automations: Runs as, taking over, pausing, limits](/en/today/manage-automations/)
- [Daily ad watch](/en/scenarios/daily-ad-watch/)
