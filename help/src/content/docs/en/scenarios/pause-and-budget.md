---
title: Pause underperforming campaigns and shift budget
description: Find the campaigns dragging things down, have Kumi prepare the pauses or daily budget changes, and click Allow on one confirmation card. Anything over the limit goes to your manager for review, and every change is recorded in the audit log.
type: scenario
audience: human
assets: [ontology, connection, automation, conversation]
capabilities: [D11, O10, C15, C17, R03, T06]
philosophy: [one-gate, you-decide, your-permissions]
roles: [owner, editor, member]
plans: [starter, pro, enterprise]
verified: 2026-10-25@t-trust
---

This scenario is "actually making the change once you've found the problem": stopping campaigns whose ROAS is dragging things down, and moving budget from inefficient campaigns to efficient ones. At "Kumi Demo," on Wednesday morning Kobayashi notices 4 campaigns with ROAS below 1 for several days running, while the main campaign for the "silver-gray running shoe" has ROAS of 4.2 but a daily budget of only ¥30,000. Kobayashi used to find each campaign in Meta's ad platform, click pause, change the budget, then post screenshots in the group chat to report it; if something was changed wrongly, it was hard to find out who did it and when. Now Kobayashi says one sentence in a conversation, Kumi prepares 4 pauses and 1 budget change, and Kobayashi checks them on the confirmation card, unticks what shouldn't change and clicks Allow. Kumi runs them one by one, calling the platform only once per campaign with no automatic retries, and tells Kobayashi how many succeeded and which didn't.

Changing ads moves real money, so it's exactly where "AI prepares, people decide" matters most: Kumi finds the objects, calculates the impact and prepares the parameters, and people only make the decision on the confirmation card (see [People only handle the checkpoints and confirmations](/en/philosophy/you-decide/)). The gate sits on consequences, not on every action: changing several things at once needs only one confirmation, only changes over the limit go to your manager for review, and every one is recorded in the audit log (see [Everything with consequences goes through the same gate](/en/philosophy/one-gate/)). Pausing and changing budgets are themselves "action" assets in the ontology, so conversations, automated rules, apps and external AI tools all use the same preconditions and confirmation rules.

## The assets in this scenario

| Asset | What it does here | How to build it in one sentence |
|---|---|---|
| Connections: Meta / Google Ads, with write access turned on | Let Kumi change campaign status and daily budgets on the platform | Click "Turn on write access" under the answer, or say "Turn on write access for "Meta Ads"" |
| Ontology actions: "Pause campaign," "Resume campaign," "Adjust daily budget" | Define what can be changed, when it can be changed, and when confirmation or review is needed | Come automatically with the platform package once an ad platform is connected; for a review condition, say "Daily budgets set above 10,000 need Manager Wang's review" |
| Confirmation card (batch) | Lists every object and parameter to change at once; you Allow, Edit and run, have Kumi redo it with "No, change it to…," or Deny | "Get the campaigns with ROAS below 1 ready to pause" |
| An automated rule's "prepare action" | When the rule fires, prepares the confirmation card first and waits for you to click | "When ROAS stays below 1 for 3 days in a row, prepare a pause and wait for my confirmation" |
| Review | Large changes go to your manager for review, and the outcome is written back to the conversation | Click "Request review" on the card |
| Audit log | Records who made each write action, when, and what changed | Nothing to build; recorded automatically |

## Build it from scratch

**Turn 1 · Find the laggards**

> **Kobayashi**: List the Meta campaigns with ROAS (platform-reported) below 1 over the last 7 days, sorted by spend from high to low.

Kumi gives a table card: 4 campaigns, each row with spend, ROAS and status, and the source underneath: metric and definition, data from Meta.

**Turn 2 · Turn on write access (just once)**

> **Kobayashi**: Get these 4 ready to pause.

The Meta integration can only read so far, so a line appears under the answer, ""Meta Ads" is read-only for now, so this can't be done yet: pause campaigns," with a **Turn on write access** button. Click it and Kumi walks you through adding write actions to the integration in the same conversation; you need to switch to a token with permission to manage ads (for Google Ads, reauthorize and tick the permission to manage ads). See [Turn on write access](/en/data/write-permissions/).

**Turn 3 · The batch confirmation card**

Once write access is on, Kumi shows a confirmation card:

- The title "Pause campaign · 4 campaigns," with one line per campaign that can be unticked.
- A warning: one campaign promotes the "silver-gray running shoe," and the card says "The matching product "silver-gray running shoe" is low on stock (38 available): check the restock plan before pausing."
- The expiry time: "Expires at … if not handled; nothing will run."
- Buttons: **Deny**, **No, change it to…** and **Pause 4**; once you untick some, the main button becomes "Run for the checked ones." To change the approach without ticking boxes yourself, click **No, change it to…** and write a sentence, for example "only pause the two highest-spend ones," and Kumi prepares a new card following it.

Kobayashi unticks a newly launched campaign and clicks "Run for the checked ones."

> **Kumi**: Paused 3 campaigns… Recorded in the audit log.

Campaigns that are already paused don't meet the precondition and are skipped, with that stated. Kumi runs them one by one, calling the platform only once per campaign with no automatic retries, and gives the reason for any that didn't succeed.

**Turn 4 · Change the budget**

> **Kobayashi**: Change the daily budget of "BF_SilverGray_Main" from 30,000 to 45,000.

The confirmation card "Ontology action · Adjust daily budget" shows the object as "Campaign "BF_SilverGray_Main"," and the "New daily budget" parameter can be edited directly. Pausing, resuming and adjusting the daily budget change the ad platform, so they **need confirmation every time**, and the card has no "Run automatically from now on" option. The line on the card, "Changes of more than 20% need your confirmation first (also applies to automatic runs)," is just a note attached to the action's definition: in practice, these three actions always need your confirmation, whatever the amount and whatever the conversation's approval mode. Kobayashi checks it and clicks Allow.

**Turn 5 · Ask your manager to review (when the team has set a review condition)**

Manager Wang once set this on the action in the ontology: "When the adjusted daily budget exceeds ¥40,000, ask the manager to review first (reviewers: Manager Wang)." This change goes to 45,000, so Kumi doesn't run it directly; it starts a review for Manager Wang. Manager Wang gets a notification in the bell, and the item is also in "Waiting for you" in the sidebar. Manager Wang clicks **Open review** to see the change, chooses "Approve" or "Reject" and writes a reason (it can also be done right in "Waiting for you" with **Approve** or **Send back with a note**). The review ends as soon as the first reviewer gives a verdict; once approved, it's rechecked with Kobayashi's identity and then run, and the outcome is written back to Kobayashi's conversation. You can also click **Request review** on any card to proactively ask a colleague to take a look (see [Reviews](/en/ask/reviews/)).

**Turn 6 · Have a rule prepare it**

> **Kobayashi**: From now on, every morning, prepare to pause any campaign whose ROAS stays below 1 for 3 days in a row, and wait for my confirmation.

The response line on the rule's confirmation card says "Prepare to pause campaigns." From then on, each time it fires, Kumi prepares the confirmation card first, and "Review and confirm" appears in Home "Today." A prepared confirmation that isn't handled within 24 hours expires and doesn't run. When you click Allow, it's rechecked with your current permissions and the latest ontology definitions before running.

## How it runs every day

- **Rule fires → prepared → you confirm**: each rule prepares at most 5 per run and at most 10 per day (adjustable within the action's parameter range).
- **Automatic actions require every condition to be met**: the action itself allows automatic runs, the Runs as user has permission to edit the ontology, it's within the run limits, and it doesn't trigger a confirmation or review condition. If any one isn't met, it falls back to "prepare action" and states why. Pausing, resuming and changing budgets from the platform packages are **not allowed** to run automatically in rules, so for campaigns a rule can at most "prepare the action." (For other actions marked as allowed to run automatically, rules with automatic actions expire after 90 days, with a renewal reminder 7 days before.)
- **Things that are confirmed even on Auto-run**: when a conversation's approval mode is set to "Auto-run," most actions no longer ask you first, but the following always show a confirmation card and have no "Run automatically from now on": actions that change ad platforms (pause, resume, change budget), actions whose definition includes a confirmation condition that's met, creating or changing automated rules and automations, changing team memory, changing the layout, imports that contain personal information, connecting external signals, publishing the ontology, a skill script getting environment variables for the first time, and system-level installs in the execution environment.
- **Undo**: objects acted on automatically by a rule can be undone; Kumi creates a confirmation card for the reverse action rather than changing it back directly. Pausing, resuming and changing budgets are never run automatically, so they don't have this kind of undo; to change them back, just say so (see the FAQ below).
- **Result unknown**: if the service is interrupted midway, the card says "The last attempt's outcome is unknown. Run it again?" Check on the platform first, then decide.
- **Audit**: every write action, automatic action and undo is recorded under "Workspace settings → Audit log," which you can filter and export as CSV (see [Audit log](/en/team/audit-data/)).

## What gets more accurate the longer you use it

- **It doesn't get looser the more you approve**: pausing, resuming and changing budgets need confirmation every time, however many you've approved, and the confirmation card has no "Run automatically from now on." The way to save effort is to change several at once: one batch confirmation card, one confirmation.
- **Decision records**: after a change, say "Note this down: today I raised the silver-gray running shoe main campaign's daily budget to 45,000 because ROAS was 4.2." Kumi records it as background in the "Decision log," and cites it the next time a review explains "why spend went up this week."
- **Team rules**: write "Meta's share of spend no more than 60%" in the "Strategy & principles" background, and Kumi checks against it before recommending budget changes, pointing out any conflict clearly.

## Variations

- **Google Ads**: the actions are the same. Adjusting the daily budget changes the budget the campaign uses, and **a shared budget also affects the other campaigns that use it**, so check the objects carefully before confirming.
- **Meta campaigns with budgets set at the ad set level**: only campaigns with a daily budget set at the campaign level (campaign budget) can have their daily budget adjusted; otherwise the precondition isn't met and they're skipped.
- **Small teams**: don't set review conditions; everyone makes the call themselves on the confirmation card.
- **Large teams**: set owners for campaigns so rules prepare actions only for the owner, and have every large change reviewed.
- **Changing things from an external AI tool**: write actions only create a confirmation request, which you must confirm yourself in Kumi; see [Watch numbers and change budgets from the AI tool you already use](/en/scenarios/from-your-ai-tool/).

## Permissions and plans

- Writing back to ad platforms requires Starter or above; Free is read-only.
- Turning on write access and changing an ontology action's confirmation and review conditions need Editor or above. Confirmation cards are handled by the person who started the conversation; Viewers see "Viewers can't handle approvals."
- Preparing actions in rules needs Editor or above, and the person who clicks Allow must be able to edit the ontology.
- The audit log is in "Workspace settings," and only the Owner can see it.

## FAQ

<details>
<summary>The card says "Confirmation expired: "…" didn't run, and nothing was saved"?</summary>

Nobody clicked before the time limit, so this step didn't run. Click "Submit again," and Kumi submits the same content again with a new confirmation card. See [Confirmation cards expired, runs stuck](/en/troubleshoot/confirm-runs/).
</details>

<details>
<summary>I clicked Allow and was told to upgrade my plan?</summary>

Your current plan doesn't include writing back to ad platforms. The confirmation card is still there and still waiting; upgrade, then come back and click Allow. See [Out of credits, at the plan limit](/en/troubleshoot/plans-limits/).
</details>

<details>
<summary>What if I paused the wrong thing?</summary>

Say "Resume the 3 I just paused," and Kumi shows a "Resume campaign" confirmation card that runs once you confirm.
</details>

## Related

- [Confirmation cards and question cards](/en/ask/confirm-cards/)
- [Actions: let Kumi change ad platforms](/en/ontology/actions/)
- [After a rule fires](/en/today/rule-responses/)
- [Daily ad watch](/en/scenarios/daily-ad-watch/)
- [Everything with consequences goes through the same gate](/en/philosophy/one-gate/)
