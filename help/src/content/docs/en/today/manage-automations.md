---
title: "Manage automations: who it runs as, taking over, pausing, quotas"
description: Whose identity and permissions an automation runs with; changing what it does changes who it runs as; how to take over after the creator leaves; running now, pausing, resuming, make-up runs and quotas.
type: how-to
audience: human
assets: [automation]
capabilities: [R05, R06, R07]
philosophy: [your-permissions, proactive]
roles: [owner, editor, member]
verified: 2026-10-25@fff2ba85
---

Every automation runs as one person, called who it **runs as**: when the time comes, Kumi fetches data and calls connections with that person's permissions at that moment, and "See how it ran" in the results can only be opened by that person. For example, "Monday ad review" at "Kumi Demo" was created by the ad lead and runs with the ad lead's permissions. Lin Xia from operations adds a line to "Each run", "also list the featured products' stock", and after saving it switches to running as Lin Xia. The original owner gets the notification "Lin Xia edited your automation "Monday ad review". It now runs as Lin Xia". Later the ad lead leaves the company, the automation pauses, and the owner clicks **Take over** under "Needs your attention" on the **Automations** page, checks what it does each run, then clicks **Resume**.

Why it's designed this way: automations run unattended, so it must be clear "who they're working for". If an automation always ran as its creator, someone else changing what it does would amount to borrowing the creator's permissions to do what someone else wants. If it kept running after the creator left, there would be a task nobody is responsible for, fetching data with a former employee's permissions. Kumi's rule is [one Kumi, acting with your permissions](/en/philosophy/your-permissions/): whoever last changed "what it does and who gets the results" is who it runs as; when nobody can be responsible for it, it stops and waits for someone with permission to take over. When it stops, it also [tells you proactively](/en/philosophy/proactive/) why, instead of failing silently.

:::note[Before you start]
- **Who can manage them**: people who can edit an automation can run it now, pause, resume, edit it in a conversation and delete it; people who can manage it can share it.
- **Owners**: can see and handle every automation paused because its creator can no longer run it.
- **Viewers**: can't create, run or take over automations.
:::

## The fastest way: tell Kumi in one sentence

> Also send "Monday ad review" to Zhou Zhou.

> Pause "Monthly channel report".

> Change "Monday ad review" to every Tuesday at 9.

> Which of my automations have stopped?

When changing "what it does" or "who it's sent to", the confirmation card notes "If you change what it does or who gets the results, it will run as you after you save, and the original creator will be notified (currently runs as …)".

## Where to manage them

Open **Workspace → Automations** in the sidebar. The description says "Let Kumi work for you on a schedule or a condition: watch your numbers, send reports, and alert you when something needs you."

- Filters at the top: **All**, **Created by me**, **Running**, **Paused**, each with a count.
- Each row shows the name, time, "Schedule · to me" or "Condition · {ontology name}", the most recent run, and the status. Paused ones with a reason are listed first.
- **Ask Kumi to create** in the top-right: takes you back to a conversation, prefilled with "Set up an automation for me: ".

Click a row to open its details.

## What each action means

| Action | Where | What happens | Can it be undone |
|---|---|---|---|
| **Run now** | Top of the details | Runs once right away: "Running now — recipients will be notified when it's done"; counts toward the day's runs | Can't be undone once the run starts |
| **Pause** | Top of the details | "Paused: it won't run until you resume it" | Click **Resume** |
| **Resume** | Top of the details | "Resumed — it will run at the next scheduled time", and resets the consecutive failure count | Click **Pause** again |
| **Edit in a conversation** | ⋯ menu | Back to a conversation, prefilled with "Edit automation "…": ", to change it in one sentence; needs confirmation | Change it back |
| **Share** | ⋯ menu | Lets more people see it | Stop sharing |
| **Delete** | ⋯ menu | "The automation and its run history will be deleted and it will stop running. Results already saved to the library are kept." | No; deleted automations don't go to Trash |

While paused, **Run now** isn't available ("Paused: resume it first"); if the previous run is still going, you'll see "The previous run is still going. Try again when it finishes".

## How who it runs as changes

The **Who can see it** card in the details shows **Runs as** and **Visible to** ("Only you", "You and N people it's shared with", "Everyone in the workspace").

| What happened | Runs as | Notification |
|---|---|---|
| Someone else changed "Each run", "Send to", "Save to Library" or "Actions" | Switches to the person who changed it | The previous runner gets "{name} edited your automation "…". It now runs as {name}" |
| Only the name, time or end date changed | Unchanged | — |
| The original creator changed it back | Switches back to the original creator | — |
| An owner clicks **Run now** on someone else's automation | They first confirm "Run "…" now as you?"; after clicking **Take over and run**, it switches to the owner (scheduled runs too) | The previous runner is notified |

<!-- shot: automation-runas | When editing an automation someone else created, the note on the confirmation card: "If you change what it does or who gets the results, it will run as you after you save…" -->

## The creator left or their permissions changed: taking over

1. **It pauses automatically.** Before every scheduled run, Kumi checks who it runs as. When the creator leaves the workspace, the pause reason says "The creator has left the workspace, so the automation is paused"; when they're changed to a viewer, "The creator now has view-only access and can't run Kumi, so the automation is paused". When a member is removed, that member's automations pause immediately, and the member is also removed from the recipients of other automations.
2. **The owner sees "Needs your attention".** A section appears at the top of the **Automations** page: "The people who created these automations can no longer run them, so they're paused. Take one over to run it as you, or delete it if it's no longer needed." Each row says "Created by {name} · Paused {time}" (when the name can't be found, just "Created by (left)"), with **Take over** and **Delete**.
3. **You can't see the content before taking over.** If it's a member's private automation, the details say "This is a member's private automation and no one can run it now. You can't see what it does until you take it over."
4. **Click "Take over".** The confirmation dialog says "It will run as you, and you'll be able to see and edit what it does each time. {name} will be notified and keep view access. It stays paused until you resume it."
5. **Check, then resume.** You'll see "Taken over. Check what it does each time, then click Resume". Look over "Each run" and the recipients, then click **Resume**.

When someone who can manage the automation clicks **Resume** directly, it's also taken over automatically and switches to running as that person. If it's no longer needed, click **Delete**, and the creator is notified.

## Make-up runs, failures and pauses

| Situation | What Kumi does | What you see |
|---|---|---|
| A run was missed because the service was offline | Only the most recent one is made up, and only if it's less than 6 hours late | "Kumi was offline at the scheduled time, so this run was missed. Runs more than 6 hours late aren't made up" |
| One run didn't finish | Tries again at the next scheduled time | "This run didn't finish. It will try again at the next scheduled time" |
| 3 unfinished runs in a row | Pauses automatically and sends just one "Paused" notification | "It didn't finish 3 times in a row, so it's paused. Fix the cause, then click Resume" |
| A data source's authorization expired | This run doesn't finish | "A data source's authorization expired. Reconnect it to recover" |
| Not enough credits | Doesn't run this time; runs as usual next time | "Not enough credits, so it didn't run this time. Once credits are topped up, it runs at the next scheduled time" |
| The end date is reached | Stops running | "It has ended and won't run again"; extending the end date resumes it |

Notifications about failures, missed runs and pauses go to the person it runs as (and to its creator, if that's a different person); successful results go to the recipients.

## Quotas

| Quota | Limit | When the limit is reached |
|---|---|---|
| Number of scheduled automations | 100 per workspace | "This workspace already has 100 scheduled automations, which is the limit. Delete ones you don't need first" |
| Runs per day | 50 per workspace, manual runs included; a day follows the automation's time zone | "Today's automation runs are used up (50 per workspace per day), so it didn't run this time", plus a notification |
| Duration of each run | 10 minutes | "It hit the time limit before finishing. Try splitting the request into smaller parts" |
| Length of "Each run" | 4,000 characters | "Each run can be at most 4,000 characters" |
| Recipients | 50 people | — |

The number of scheduled automations and daily runs don't depend on your plan; the number of condition-based automated rules does. See [Create an automated rule with one sentence](/en/today/rules/). When too many run at the same time, they queue rather than fail.

## Common situations and limits

- **Only the person it runs as or an owner can run someone else's automation now** ("Only the person it runs as or a workspace owner can run it now. Once you change what it does, it runs as you").
- **"Actions" can only be changed in a conversation**, not directly in the details page.
- **Expired automations can't simply be resumed**: "This automation has ended. Change the end date before resuming it".
- **"Waiting for you" reminds you of stopped automations**: under "When you have time" it says ""Monday ad review" is stopped (for 3d)" with the reason. Click **Resume** to pick up the original schedule (you can **Stop again** afterwards), or **Leave it stopped** so it isn't raised again. It only covers automations you created that stopped in the last 14 days.

## Common questions

<details>
<summary>I never paused it. Why is it "Paused"?</summary>

Check the reason at the top of the details. Common ones are 3 unfinished runs in a row, an expired data source authorization, or the creator leaving or being changed to a viewer. Deal with the cause, then click **Resume**.
</details>

<details>
<summary>Why can't I open "See how it ran" on someone else's automation?</summary>

The run's conversation belongs to the person it runs as. Others can only see the summary and the reports saved to the Library.
</details>

<details>
<summary>After it's taken over, can the original creator still see it?</summary>

Yes. The original creator keeps view access and receives "{name} took over your automation "…". It now runs as them".
</details>

For more symptoms, see [Automations didn't run, rules didn't alert, or got paused](/en/troubleshoot/automations/).

## Related articles

- [Scheduled automations: recurring reports](/en/today/automations/)
- [Change roles, remove members and hand over, transfer ownership](/en/team/members-manage/)
- [Plans, credits and usage](/en/account/plans-billing/)
- [Notifications and "Waiting for you"](/en/today/notifications/)
