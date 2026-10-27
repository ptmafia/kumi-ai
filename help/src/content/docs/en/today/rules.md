---
title: Create an automated rule with one sentence
description: Say "Alert me when …" and Kumi turns it into an automated rule that runs on a condition. It does a trial run on the last 30 days to show you first, and once you confirm, it watches for you every day.
type: how-to
audience: human
assets: [automation, ontology]
capabilities: [R02]
philosophy: [proactive, say-it]
roles: [owner, editor, member]
plans: [free, starter, pro, enterprise]
verified: 2026-10-25@fff2ba85
---

An automated rule is an asset that runs by itself: it's attached to one kind of object in the ontology, checks a condition on schedule, and when the condition is met it alerts you or the person responsible, and can also ask an agent to analyze why and prepare the action to take. For example, the ad lead at "Kumi Demo" says "Alert the owner of any campaign whose ROAS has been below 1.5 for 3 days in a row". Kumi writes it as one sentence, "Checked daily at 09:00: when a campaign's ROAS (platform-reported) is below 1.5 for 3 days in a row, notify the owner.", and adds "Based on the last 30 days, this rule would have alerted 2 times". The ad lead clicks **Start**, and from then on, every morning at 9, Kumi goes through every campaign for the team.

Watching the numbers is one of the most draining jobs: opening several consoles every day, pulling data, checking thresholds, and missing one day can mean burning money for another day. Handing it to Kumi is the most direct form of the idea of [not having to ask](/en/philosophy/proactive/), and creating it only takes [one sentence](/en/philosophy/say-it/). Rules use the metrics and definitions in the ontology, so they calculate ROAS exactly the way your team defines it. Alerts go to the bell and to "Today" on Home, and results are written into a conversation. It's the watching layer of scenarios like "watching your ads every day": the ontology supplies the definitions, connections supply the data, rules do the watching.

:::note[Before you start]
- **Who can create them**: Owners, Editors and Members can create rules that only alert themselves, as long as they can see the ontology. Viewers can't create them in a conversation; they can only "Copy to me" a rule that alerts them. Notifying others, asking an agent to analyze, or preparing actions requires edit access to the ontology.
- **The ontology must be published**: for an unpublished ontology you'll see "This ontology hasn't been published yet, so you can't create automated rules".
- **The number of rules depends on your plan**: Free 3, Starter 10, Pro 50, Enterprise unlimited. Expired rules also count until they're deleted.
- **Asking an agent to analyze**: Starter and above only.
:::

## The fastest way: tell Kumi in one sentence

With a threshold and number of days:

> Alert the owner of any campaign whose ROAS has been below 1.5 for 3 days in a row.

In everyday words:

> Alert me when a featured product is out of stock or running low.

With timing and analysis:

> Check today's spend every hour. Alert me if it goes over 30,000, and see which campaign is spending the most.

With a segment entering or leaving:

> Alert me when a campaign enters the "High spend, low conversion" segment.

Kumi also has a few common suggestions built in: "Alert the owner when ROAS stays below 1.5 for 3 days in a row", "Alert the owner when a marketing initiative has spent 80% of its budget", "Alert me when a new campaign isn't assigned to any initiative".

When something is unclear, Kumi asks you, for example "Should it check each campaign one by one, or all campaigns combined?"

## What a rule is made of

| Part | What it is | Example |
|---|---|---|
| Which kind of object | The object type in the ontology the rule is attached to | Campaign, product variant |
| Condition (only one) | Entering / leaving a segment; an expression (for example days in a row, stock); a metric compared with a threshold; new improvement suggestions piling up | ROAS (platform-reported) below 1.5 for 3 days in a row |
| Check time | What time it checks each day (09:00 by default, in the ontology's time zone); only "today" overall metrics can be checked hourly | Daily at 09:00 |
| What happens when it fires | Who to notify, which agent to ask for analysis, which action to prepare, from light to heavy. See [After a rule fires](/en/today/rule-responses/) | Notify the owner |

## What Kumi does and what you do

| Kumi does | You do |
|---|---|
| Turns your words into a rule, finding the matching object type, metric and definition | Answer whatever Kumi isn't sure about |
| Does a trial run on the last 30 days of data and tells you how many times it would alert and whom | Look at the trial run, and change the threshold if it's too many or too few |
| Lists the items that already meet the condition now (the next check alerts on them) | — |
| States how many platform calls each check makes and whether it incurs model costs | Click **Start** |
| Checks on schedule every day and does what you set when it fires | Handle the alerts when they arrive |

## Create one step by step

1. **Say one sentence.** State the condition on Home or in any conversation.
2. **Read the confirmation card.** The card's title is "Create an automated rule in "Shared ontology". It starts once you confirm; you can stop or change it later under Overview → Manage → Automated rules". On the card, in order:
   - The rule in one sentence, for example "Checked daily at 09:00: when a campaign's ROAS (platform-reported) is below 1.5 for 3 days in a row, notify the owner.".
   - **Trial run**: "Based on the last 30 days, this rule would have alerted 2 times:", followed by which day it would alert whom, for example "11-08 Silver-Gray Runner · Retargeting (owner Lin Xia)"; or "… this rule would never have alerted".
   - **Matching now**: "The 3 that already match will be in the next check’s alert: …". If you asked to be alerted only when the threshold is crossed (for example "alert me only when it first drops below 1.5"), this line reads "The 3 that already match won't get a catch-up alert: …". Only rules that just notify work this way; rules that also ask an agent to analyze, prepare an action or run one automatically respond only when an item newly matches (so a campaign that stays low doesn't get its budget cut or a new confirmation every day), and for them this line still reads "The 3 that already match won't get a catch-up alert: …".
   - **Data source**: "Queries Meta Ads live · about 4 calls per check", or "Reads data stored in Kumi; no ad platform calls".
   - If an agent is asked to analyze, how many times per day at most, and "billed at the agent's model rates under your name".
3. **Edit if needed.** Click **Edit directly** to change the threshold, the **Daily check time**, **Who to alert** ("Each item's owner" or "Only me"), and whether to also ask an agent to analyze. The card notes "The trial run and current matches use "the condition before your edits"; once confirmed, the rule runs with "the edited condition"". After editing, the button changes to **Edit and run**.
4. **Click "Start".** The rule runs from the next check.
5. **Receive alerts.** When it fires, "Your alerts" appears in the bell, and alerts from the last 24 hours also appear in **Today** on Home.

![The confirmation card for creating an automated rule: the rule in one sentence, a 30-day trial run, and items matching now](/screenshots/en/rule-confirm.webp)

## What each option means

| Option | Meaning | Default | What changes if you change it |
|---|---|---|---|
| Threshold, number of days | The numbers in the condition | What you said | The trial run uses the values before your edit; once confirmed, it runs with the new values |
| **Daily check time** | What time it checks, in the ontology's time zone | 09:00 | The next check time changes accordingly |
| Hourly check | Only available for "today" overall metrics | — | Checks once every hour, using more checks |
| **Who to alert** | Each item's owner (the creator when an item has no owner), only me, the ontology owner, or a specific member | The owner when you have edit access and the type has owners; otherwise only yourself | If a recipient can't see this ontology, the creator is alerted instead |
| Also ask an agent to analyze | When it fires, an agent looks at the cause and makes suggestions | Off | Turning it on incurs model costs; at most 3 times per rule per day |

## What you'll see when it's done

- The rule appears under **Manage → Automated rules** on the ontology overview (click **View** to open), in three groups: **Created by me**, **Alerting me** and **Others'**. Each shows the status **Running** and "This month: N alerts".
- The rule also appears in the list under **Workspace → Automations** in the sidebar, labeled "Condition · {ontology name}".
- The first check already alerts on the items that match at that time. Rules that alert only when the threshold is crossed, rules that ask an agent to analyze or take an action, and rules on entering or leaving a segment are the exception: their first check only notes the items that already match, "First check: noted the 3 already matching, no alerts sent for them".

<!-- shot: rules-drawer | The "Manage → Automated rules" drawer on the ontology overview: Created by me / Alerting me groups, each rule with its sentence, status and monthly count -->

## Manage a rule

Expand a rule in **Manage → Automated rules**:

- **Switch**: pause or resume ("Paused: it won't check until resumed").
- **Snooze 7 days** / **Unsnooze**.
- Other people's rules: **Notify me too**, **Stop notifying me**, **Notify me again**.
- ⋯ menu: **Edit in a conversation**, **Copy to me** ("Copied to you: it runs as you"), **Take over**, **Renew**, **Delete**.
- **Run records**: the last 30 checks, with whom each alerted and what it did.

Opened from the **Automations** page, it also has **Check now**.

## Common situations and limits

- **Every check alerts on the items that meet the condition at that moment**, including ones that already met it when you created the rule; the same item is alerted at most once a day. This applies only to rules that just notify; rules that also ask an agent to analyze, prepare an action or run one automatically respond only when an item newly matches, so they don't act on the same campaign every day. To be alerted only at the moment the threshold is crossed, say so, for example "alert me only when it first drops below 1.5": the rule's sentence then reads "when a campaign newly matches: …", items that stay in the condition aren't alerted every day, and items that already match when you create the rule get no catch-up alert. Rules on entering or leaving a segment only alert at the moment of entering or leaving.
- **Unread alerts from the same rule to the same person within 1 hour are merged into one.**
- **Stock conditions can't be trial-run**: stock only has a current value, so the card says "Stock only has a current value, so this rule can't be backtested on past data; 3 available now, the condition is met".
- **3 failed checks in a row pause the rule**; when the platform rate-limits, that check is skipped and doesn't count as a failure. If a segment or metric the rule uses is deleted, the rule pauses immediately.
- **There's a daily limit on checks** (Free 100, Starter 300, Pro 1,500, Enterprise 5,000). When they're used up: "Today's checks are used up. Trying again in 1 hour".
- **A colleague changed your rule**: if they changed what it reads or does, it runs as the person who changed it from then on, and you're notified.

## Common questions

<details>
<summary>The message says "Notifying others, asking an agent to analyze, or running actions requires edit access to this ontology"?</summary>

You only have view access to this ontology, so you can only create rules that alert yourself. Switch to "Only me", or ask an editor of the ontology to create it.
</details>

<details>
<summary>The message says "The {plan} plan allows N automated rules"?</summary>

You've reached your plan's limit. Existing rules keep running. Delete ones you don't use (expired ones count too), or upgrade your plan.
</details>

<details>
<summary>The confirm button is grayed out and says "The trial run failed, so this can not start"?</summary>

Something is wrong with the condition and the trial run can't be calculated. Click **Deny** and tell Kumi to fix the condition first, for example by switching to a metric that can be checked per campaign.
</details>

<details>
<summary>Will a rule pause ads by itself?</summary>

Not by default. A rule can prepare a pause action, but before it runs, a confirmation card always waits for your confirmation. See [After a rule fires](/en/today/rule-responses/).
</details>

For more symptoms, see [Automations didn't run, rules didn't alert, or got paused](/en/troubleshoot/automations/).

## Related articles

- [After a rule fires: notify, ask an agent to analyze, prepare actions, run automatically, and undo](/en/today/rule-responses/)
- [Scheduled automations: recurring reports](/en/today/automations/)
- [Home "Today": what to look at and what to do each day](/en/today/today/)
- [Watch your ads every day](/en/scenarios/daily-ad-watch/)
