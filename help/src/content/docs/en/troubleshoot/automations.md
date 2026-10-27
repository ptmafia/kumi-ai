---
title: Automations didn't run, rules didn't alert, or got paused
description: When a scheduled automation didn't run, was missed, didn't finish or was paused, or an automated rule didn't alert, hit a check error or expired, read the reason shown in the interface and follow the steps.
type: troubleshooting
audience: both
assets: [automation]
capabilities: [R01, R02, R03, R04, R05, R06]
philosophy: [proactive, one-gate, your-permissions]
roles: [owner, editor, member, viewer]
plans: [free, starter, pro, enterprise]
verified: 2026-10-25@fff2ba85
---

This page covers problems with "assets that run by themselves": scheduled automations (for example "Every Monday at 10:00, send me the ad review") that didn't run, were missed, didn't finish or were paused; and automated rules (for example "Alert the owner when ROAS stays below 1.5 for 3 days in a row") that didn't alert, hit a check error, or expired and stopped. Each heading is the exact text you'll see in the interface.

Automations and automated rules don't fail silently: every time one doesn't run, "Recent runs" states the reason in plain words, and serious ones also send a notification (see [Not having to ask: the proactive "Today" and automations](/en/philosophy/proactive/)). Check these 3 things first:

1. Open **Workspace → Automations** and see whether its status is **Paused**, and whether there's a "Needs your attention" group at the top of the list.
2. Open its details and read the reason in each row of **Recent runs** (Completed / Skipped / Missed / Didn't finish).
3. Check the notifications in the bell, and whether there are enough credits in "Plans & billing".

## Kumi was offline at the scheduled time, so this run was missed. Runs more than 6 hours late aren't made up

**Why it happens**: when the time came, the service was restarting or the queue was too long. Kumi only makes up the most recent run, and only within 6 hours of its scheduled time; earlier ones are just recorded as "Missed". When several were missed, it says "Kumi was offline, so N earlier runs were skipped; only the most recent one was made up". This avoids churning out a pile of outdated reports all at once after recovery.

**What to do**:
1. If you need this run's result, click **Run now** in the details.
2. From then on it runs on schedule as usual; nothing else is needed.

**If it still doesn't work**: if runs are missed several days in a row, contact the platform administrator to check the service status.

For agents: run status `missed`.

## Today's automation runs are used up (50 per workspace per day), so it didn't run this time

**Why it happens**: each workspace can run automations at most 50 times a day ("a day" follows the local day in the automation's time zone), including manual **Run now**. Once used up, scheduled runs are skipped.

**What to do**:
1. Check whether some automations are set too frequently, or someone is running them manually again and again.
2. Change ones that don't need to run daily to weekly, or merge them into one automation.
3. The quota resets the next day, and scheduled runs continue as usual.

**If it still doesn't work**: the quota is set by the platform; contact the platform administrator if you need more.

For agents: run status `skipped`.

## It didn't finish 3 times in a row, so it's paused. Fix the cause, then click Resume

**Why it happens**: when the same automation fails 3 times in a row (timeout, expired data source authorization, an interrupted run, and so on), Kumi stops trying at every scheduled time, pauses it, and sends an "Automation "…" is paused" notification. The first two failures say "This run didn't finish. It will try again at the next scheduled time".

**What to do**:
1. Look at the reasons for the earlier failures in **Recent runs** in the details.
2. Deal with the cause: reconnect if the authorization expired; split the request smaller if it timed out.
3. Click **Resume**; you'll see "Resumed — it will run at the next scheduled time". To check right away, click **Run now**.

**If it still doesn't work**: open the conversation of a particular run to see which step it got stuck on.

For agents: automation status `paused`; the run status in the notification is "didn't finish".

## The creator has left the workspace, so the automation is paused

**Why it happens**: automations run as their creator, with the creator's permissions at that moment. When the creator leaves the workspace or is changed to a Viewer ("The creator now has view-only access and can't run Kumi, so the automation is paused"), it stops running when permissions are rechecked at each scheduled time.

**What to do**:
1. Someone who can manage this automation (or the workspace owner) finds it under "The people who created these automations can no longer run them, so they're paused" at the top of the **Automations** list.
2. Click **Take over**. Once taken over, it runs as you, and the original creator (if still around) is notified. You'll see "Taken over. Check what it does each time, then click Resume".
3. Look over what it does each time, then click **Resume**. Delete it if it's no longer needed.

**If it still doesn't work**: clicking Resume directly says "Take over this automation first. Once it runs as you, you can resume it"; take it over first. Before taking over a member's private automation, the owner can only see its name, creator and pause reason.

For agents: error code `takeover_required`.

## Not enough credits, so it didn't run this time. Once credits are topped up, it runs at the next scheduled time

**Why it happens**: automations are metered against who they run as (the creator). When the workspace's credits are used up, scheduled runs are skipped.

**What to do**:
1. The owner buys a credit pack or upgrades the plan under **Workspace settings → Plans & billing**.
2. Once topped up, nothing else is needed; it runs as usual at the next scheduled time. To make up this one, click **Run now**.

**If it still doesn't work**: see [Out of credits or hit a plan limit](/en/troubleshoot/plans-limits/).

For agents: run status `skipped`; the billing error code when sending messages is `credits_exhausted`.

## A data source's authorization expired. Reconnect it to recover

**Why it happens**: the automation needs to fetch data from platforms such as Meta or Google Ads, and the authorization of the person it runs as has expired on that platform. **Connections to re-authorize** in "Today" on Home also alerts about this.

**What to do**:
1. The person it runs as finds that connection under **Workspace → Connections → Integrations** and reauthorizes it.
2. Back in the automation details, click **Run now** to check.
3. If it was already paused after failing several times in a row, click **Resume**.

**If it still doesn't work**: see [Can't connect, authorization expired, or no data](/en/troubleshoot/connections/).

For agents: run status `failed`.

## It hit the time limit before finishing. Try splitting the request into smaller parts

**Why it happens**: runs started by automations have fixed limits: at most 20 turns and 10 minutes. Requests that are too big (for example "Analyze every campaign one by one and write suggestions") can't be finished.

**What to do**:
1. Tell Kumi in a conversation "Change the weekly review to only look at the top 10 campaigns by spend".
2. Or split it into two automations, one for Meta and one for Google Ads.
3. Click **Run now** to check.

**If it still doesn't work**: open that run's conversation to see which step took the most time.

For agents: run status `failed`.

## A step needs to change a setting — confirm it in the chat and it will continue

**Why it happens**: when the status says "Waiting for you to confirm", the run is stopped at a confirmation card and hasn't run the write yet. Conversations started by automations are fixed to the "Always ask" confirmation mode; neither Auto-run nor "run automatically" lets them through. When it needs to change your ads (for example pause a campaign), it stops at a confirmation card; if nobody handles it for a while, the person it runs as is notified; if nobody confirms before the timeout, it's treated as denied and doesn't run.

**What to do**:
1. Click **Waiting for you** in the sidebar: this step is under "Holding things up", showing which conversation it's in and how long it has waited. You can also click "An action is waiting for your approval" in the notification to open that conversation directly.
2. Click **Allow**, **No, change it to…** or **Reject**; to change a number on the card, click **View in conversation** and use **Edit directly** on the confirmation card.

**If it still doesn't work**: if the confirmation has expired, see [Expired confirmation cards, stalled runs](/en/troubleshoot/confirm-runs/). Platform writes such as pausing and adjusting budgets need a person to confirm everywhere; once a rule fires, it can "prepare for your confirmation". See [After a rule fires](/en/today/rule-responses/).

For agents: `awaiting_confirmation`.

## First check: noted the N already matching, no alerts sent for them

**Why it happens**: only three kinds of automated rules do this: rules where you explicitly asked to be alerted only when the threshold is crossed (for example "alert me only when it first drops below 1.5"); rules that also ask an agent to analyze, prepare an action or run one automatically (so a campaign that stays low doesn't get its budget cut or a new confirmation every day); and rules on entering or leaving a segment. They alert at the moment something starts to match, so their first check only records the items that already match as the starting point, without alerting; after that, only items that **newly** match are alerted. Default rules that just notify (for example "Every morning, tell me which campaigns have ROAS below 1.5") don't do this: every check alerts on whatever matches at that time, the first check included, and the same item at most once a day.

**What to do**:
1. To be alerted on items that already match at every check, open the rule's ⋯ menu, click **Edit in a conversation**, and tell Kumi "Alert me at every check about campaigns with ROAS below 1.5". To just see which ones match now, ask Kumi in a conversation, "Which campaigns have ROAS below 1.5 right now?"
2. When creating a rule, Kumi does a trial run first, and a rule whose trial run fails won't be offered for confirmation.

**If it still doesn't work**: if a rule never alerts, check the points below: whether checks are used up, whether the rule is paused, whether you clicked **Stop notifying me** (click **Notify me again** in the rule to restore it).

For agents: this is the baseline run of the first check of a crossing-only rule, a rule with analysis or an action, or a segment rule, not an error (default notify-only rules have no baseline run); this run is marked as the baseline in the run records (the match count is the number of items recorded, and no notifications were sent).

## Today's checks are used up. Trying again in 1 hour

**Why it happens**: the number of checks automated rules can do per day depends on the plan (Free 100, Starter 300, Pro 1,500, Enterprise 5,000), and rules checked every hour use them up fastest. Once used up, it checks again in 1 hour.

**What to do**:
1. Change rules that don't need hourly checks to check once a day (only "today" overall metrics can be checked hourly).
2. Delete rules you don't use.
3. Upgrade the plan if you need more.

**If it still doesn't work**: see [Out of credits or hit a plan limit](/en/troubleshoot/plans-limits/).

For agents: run status `skipped`, with the run note "Today's checks are used up. Trying again in 1 hour".

## Rules that run actions automatically expire after 90 days. This one has stopped; renew it to keep it running

**Why it happens**: rules that run actions automatically (only possible for actions marked "Can run automatically in automated rules" in the ontology; pausing, resuming and adjusting budgets can't run automatically and can only be prepared for your confirmation) are valid for 90 days, and a "expires in 7 days. Renew it to keep it running" notification is sent 7 days before expiry. Trust is given one stretch at a time, and expiry needs you to confirm again (see [Everything with consequences goes through the same gate](/en/philosophy/one-gate/)).

**What to do**:
1. Click **Renew** in the notification; you'll see "Renewed for 90 days".
2. Or open the rule under "Automated rules" in the ontology and renew it there.

**If it still doesn't work**: renewing after expiry works just the same; if you don't need it anymore, leave it.

For agents: pause reason `expired`.

## The check failed: … (the rule pauses after repeated errors)

**Why it happens**: fetching data failed during a rule check, for example a platform error or expired authorization. An occasional one says "The check failed. It will run again as scheduled." or "The platform is rate-limiting requests. Skipped this time; the next check runs as usual"; after 3 errors in a row, the rule pauses. When a metric or segment the rule uses is deleted ("The metric "…" it uses was deleted", "The segment "…" it uses was deleted"), or the creator leaves the workspace, it also pauses right away.

**What to do**:
1. Read the error text in the rule's recent runs.
2. For authorization problems, reconnect; if a metric or segment was deleted, have Kumi change the rule to the new definition.
3. When the creator has left, someone who can edit this ontology can take it over.
4. Resume the rule after dealing with it.

**If it still doesn't work**: see [Can't connect, authorization expired, or no data](/en/troubleshoot/connections/).

For agents: pause reasons `failed` / `unavailable` / `member_left`.

## Your plan doesn't include asking an agent to analyze from automated rules, so it wasn't asked this time. Upgrade to use it

**Why it happens**: automated rules on Free can only notify, not "ask an agent to analyze"; Starter and above also have a daily analysis limit (Starter 20, Pro 50, Enterprise 200), and once used up it says "Today's automatic analyses are used up".

**What to do**:
1. The rule notifies as usual, and the matched items can be seen in the notification.
2. When you need analysis, ask Kumi manually, or upgrade the plan.

**If it still doesn't work**: if there's still no analysis after upgrading, check whether the day's analyses are used up ("Today's automatic analyses are used up"); they reset the next day. See [Out of credits or hit a plan limit](/en/troubleshoot/plans-limits/).

For agents: there are two cases. When the rule is already running and the plan doesn't include this when it fires: no error; the rule notifies as usual, and this run's record has an extra note, "Your plan doesn't include asking an agent to analyze from automated rules, so it wasn't asked this time. Upgrade to use it". When creating a rule, or adding "ask an agent to analyze" to an existing rule, and the plan doesn't include it: it can't be created, and the billing error code `plan_required` is returned ("Automated rules on the {plan} plan can't ask an agent to analyze. Upgrade to use it").

## This workspace already has 100 scheduled automations, which is the limit. Delete ones you don't need first

**Why it happens**: each workspace can have at most 100 scheduled automations, regardless of plan. Also, Viewers can't create automations.

**What to do**: delete ones you don't use under **Workspace → Automations**, then create the new one.

**If it still doesn't work**: if it still says the limit is reached after deleting, refresh the page and try again; if that doesn't help, contact the platform administrator.

For agents: error code `automation_limit`.

## The {plan} plan allows N automated rules. Existing rules keep running; upgrade to create more

**Why it happens**: the number of automated rules depends on the plan (Free 3, Starter 10, Pro 50, Enterprise unlimited). At the limit, existing rules keep running as usual, but you can't create more. Also, automated rules can't be created before the ontology is published ("This ontology hasn't been published yet, so you can't create automated rules").

**What to do**: delete rules you don't use under **Manage → Automated rules** on the ontology overview, or upgrade the plan; if the ontology isn't published, publish it first.

**If it still doesn't work**: see [Out of credits or hit a plan limit](/en/troubleshoot/plans-limits/).

For agents: hitting the rule limit is billing error code `plan_required`; an unpublished ontology is error code `unpublished`.

## Related articles

- [Scheduled automations: recurring reports](/en/today/automations/)
- [Manage automations: who it runs as, taking over, pausing, quotas](/en/today/manage-automations/)
- [Create an automated rule with one sentence](/en/today/rules/)
- [Notifications and "Waiting for you"](/en/today/notifications/)
