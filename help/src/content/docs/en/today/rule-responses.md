---
title: "After a rule fires: notify, ask an agent to analyze, prepare actions, run automatically, and undo"
description: When an automated rule fires, it can just alert, ask an agent to look into the cause, prepare actions for you to confirm, or run automatically under strict conditions. Automatic runs can be undone, and they expire after 90 days unless renewed.
type: how-to
audience: human
assets: [automation, ontology, agent]
capabilities: [R03]
philosophy: [one-gate, you-decide]
roles: [owner, editor, member]
plans: [starter, pro, enterprise]
verified: 2026-10-25@fff2ba85
---

What a rule does when it fires is called its response. There are four levels, from light to heavy: **notify** someone; **ask an agent to analyze** the cause; **prepare actions** for a person to confirm; and, under strict conditions, **run automatically**. For example, "Kumi Demo" set up the rule "campaigns whose ROAS has been below 1.5 for 3 days in a row" to: notify the owner, ask the "Ad analysis" agent to look into the cause, and prepare "Pause campaign" for confirmation. On Wednesday morning it matches 2 campaigns. The owner, Lin Xia, gets a notification "2 × Pause campaign ready for your confirmation", opens the conversation, and finds the agent has already written up the cause (creative fatigue, frequency 4.8), with the confirmation card right below. Lin Xia allows one and denies the other.

Why levels: the heavier the response, the bigger the consequences, and the more a person needs to oversee. An alert alone can't cause anything. Preparing an action lays out everything that would change, but whether to change it is your call. Running automatically is only for actions your team has explicitly marked as "allowed to run automatically", with limited quotas; only those with a reverse action can be undone, and it expires after 90 days unless a person renews it. This is [the same confirmation gate](/en/philosophy/one-gate/) applied to rules: trust is granted one level at a time and can be taken back at any time. Kumi does the preparation, and [people only handle checkpoints and confirmation](/en/philosophy/you-decide/).

:::note[Before you start]
- **Who can set it up**: Owners, Editors and Members can create rules that only alert themselves, as long as they can see the ontology. Viewers can't create them in a conversation; they can only "Copy to me" a rule that alerts them. Notifying others, asking an agent to analyze, preparing actions and running automatically require edit access to the ontology.
- **Asking an agent to analyze**: Starter and above. The number of analyses per day across the whole workspace depends on the plan: Starter 20, Pro 50, Enterprise 200; at most 3 per rule per day.
- **Running automatically and writing back to ad platforms**: Starter and above, and the action must be marked "Can run automatically in automated rules". "Pause campaign", "Resume campaign" and "Adjust daily budget" in the data pack are **not** marked, so they can only be prepared for confirmation.
:::

## The fastest way: tell Kumi in one sentence

> Alert the owner of any campaign whose ROAS has been below 1.5 for 3 days in a row, and ask the ad analysis agent to look into why.

> When a featured product is out of stock, prepare to pause the campaigns still promoting it, and wait for my confirmation.

> Also ask the ad analysis agent to look into the cause for the "High-potential customers" rule.

> Change the "Autumn Clearance budget" rule to alert only me.

## The four levels of response

| Response | How the card describes it | What happens | Who oversees it |
|---|---|---|---|
| **Notify** | "notify the owner" / "notify me" / "notify the ontology owner" / "notify {member}" | "Your alerts" appears in the recipient's bell; alerts from the last 24 hours go to "Today" on Home. For alert-only rules created by others, you can click **Notify me too** in the automated rules drawer to add yourself as a recipient | — |
| **Ask an agent to analyze** | "ask "Ad analysis" to analyze: look into the cause and make suggestions (up to 3 times a day)" | Opens a conversation "Automated rule · {rule name} · {date}" where the agent analyzes; if the same rule matches again within 7 days, it continues in that conversation. Every action in this conversation asks first | The conversation always asks |
| **Prepare actions** | "prepare "Pause campaign" for approval" | One pending action per matched item, valid for 24 hours | Runs only when you click **Allow** |
| **Run automatically** | "run "…" automatically (up to 5 per check, 10 a day)" | Starts as a **trial run**: what would have run automatically is prepared for your approval first. Only after you click **Start running automatically** does it run directly without waiting for confirmation; it can be undone afterwards | The confirmation card when creating the rule shows a red warning: "Will … without anyone confirming", with "Starts as a trial run" below |

## What Kumi does and what you do

| Kumi does | You do |
|---|---|
| When the rule fires, notifies, opens an analysis conversation and prepares actions according to the response you set | After a notification, click **Take a look** or **Review and confirm** |
| When preparing actions, finds the items, calculates the parameters and checks preconditions; at most 5 items each time | Allow, edit or deny on the confirmation card |
| When the conditions for running automatically aren't met, falls back to "prepared for you to confirm" and states why | Read the reason and decide whether to fix the condition |
| Runs platform writes one by one, calling the platform only once per item and never retrying; states how many succeeded and which didn't | When the result is unknown, check on the platform |
| Runs automatic actions as a trial first and logs how many times they would have run | When they look right, click **Start running automatically** in the automated rules drawer |
| Reminds you 7 days before a rule that runs automatically expires | Click **Renew** |

## Handle a match

1. **Read the notification.** An item in the bell reads "ROAS below 1.5 for 3 days in a row · 2 campaigns: Silver-Gray Runner · Retargeting, Autumn Clearance", followed by "2 × Pause campaign ready for your confirmation" or "Analysis started".
2. **Click a button**:
   - **Take a look**: opens this rule's conversation; if there isn't one, opens the ontology overview with the automated rules drawer expanded to this rule.
   - **Snooze 7 days**: if you're the creator, the whole rule is snoozed for 7 days; if you're another recipient, it's only snoozed for you ("Snoozed for 7 days: no alerts during this time").
   - **Stop notifying me**: you won't be alerted again ("This rule won't notify you anymore").
3. **Go confirm.** The prepared actions are in the rule's conversation, one confirmation card each, saying "Expires at {time} if not handled; nothing will run". Clicking **Allow** runs it as you, and you need edit access to this ontology.
4. **Read the result.** The conversation says "Done: …", "Failed (not retried): …" or "Not run: … (you declined)".

## Trial run first, then start running automatically

Running automatically changes spend and delivery, so Kumi doesn't act on its own the moment you create the rule. A rule that runs automatically starts as a **trial run**: it checks as usual and evaluates every condition in the next section, but the step that would have run automatically is prepared for your approval instead. The conversation says "Pause campaign “…” (trial run, would have run automatically)", and in the automated rules drawer the rule shows "Trial run" with the line "Trial run: it would have run automatically N times, and each one was prepared for your approval instead".

1. Look at a few of the prepared actions: are the items right, and are the parameters sensible?
2. When they look right, click **Start running automatically** under the rule in the automated rules drawer. The dialog spells out what changes: matches run directly, at most so many per check and per day, executed actions can be undone, and you can turn the switch off any time.
3. After you confirm, it runs directly from the next match on.

Some rules:

- **Only a person clicking in Kumi counts.** Kumi can't end the trial run for you in a conversation, and neither can external AI clients or API keys.
- **Whoever clicks is responsible.** If you start automatic runs on someone else's rule, it runs as you from then on, and the original creator is notified.
- **Changing what it does restarts the trial run.** Switching the action or changing its parameters (for example a daily budget from 500 to 800) puts the rule back into a trial run; renaming it or changing the check time or threshold doesn't.
- A trial run doesn't use the daily automatic-run quota; the per-check limit still applies.

## Running automatically: when it falls back to "waiting for your confirmation"

Even when a rule is set to run automatically, Kumi checks again before every run. If any of the following isn't met, it switches to preparing the action for your confirmation and states why:

| Check | Explanation when not met |
|---|---|
| The plan allows writing back to ad platforms | "Your plan can't change ad platform settings through integrations, so this was prepared for you to confirm instead (upgrade before confirming)" |
| The action is marked as allowed to run automatically | ""…" isn't marked as able to run automatically, so it was prepared for confirmation instead" |
| The creator still has edit access to the ontology | "The rule's creator can't edit this ontology, so it was prepared for confirmation instead" |
| The action's own rules don't require a person to confirm | "This one needs a person to confirm (…), so it was prepared for you instead" |
| No same action with an unknown result in the last 10 minutes | "The same action ran on it in the last 10 minutes with an unknown result, so it was prepared for you to confirm" |
| Parameters are within the range the action allows | ""…" is outside the range the action allows, so it was prepared for you to confirm" |
| The quota isn't exceeded | "Over this rule's automatic limit (5 per check, 10 per day), so it was prepared for you to confirm" |

When the action requires a review first, it's submitted for review: "Sent for review; runs automatically once approved: …".

## Undo an action that ran automatically

1. Open the rule's conversation and find the explanation card titled "Automated rule". Each item that ran automatically has a row, for example "Adjust daily budget "Autumn Clearance"", with **Undo** next to it.
2. Click **Undo**. Kumi **doesn't change it back directly**. It prepares a confirmation card for the reverse action, filled in with the values from before the run (for example the original budget), and the button changes to "Undo waiting for you".
3. It's only changed back when you click **Allow** on the confirmation card.

Only the rule's creator or someone who can edit this ontology can undo. If the action has no reverse action, it can't be undone.

## 90-day expiry and renewal

- Rules that run actions automatically expire and stop 90 days after they're created: "Rules that run actions automatically expire after 90 days. This one has stopped; renew it to keep it running".
- 7 days before expiry, the creator receives "The automated rule "…" expires in 7 days. Renew it to keep it running", with **Take a look** and **Renew**.
- Clicking **Renew** adds 90 days and resumes running ("Renewed for 90 days"). An expired rule can't simply be resumed; renew it first.

<!-- shot: rules-drawer | A rule that runs automatically in the automated rules drawer: "Running · expires {date}", with "Renew" in the ⋯ menu -->

## One email a day

The account menu has **Also email me automated rule alerts (once a day)**, on by default. It only appears when the workspace has email set up and some rule alerts people other than its creator. Every day at 18:00 (workspace time zone), one email is sent, "Kumi · Today's automated rule alerts (N)", listing up to 50 alerts.

## Common situations and limits

- **When a recipient can't see this ontology**, the creator is alerted instead: "N recipients can't see this ontology, so their alerts went to the creator".
- **When today's analyses are used up**, only the notification is sent, saying "Today's automatic analyses are used up".
- **When an overall metric matches, there's no item to run the action on**: "This rule matches an overall metric, so there's no object to run the action on".
- **More than 5 items matched at once**: "Over the limit of 5 objects per check; N more weren't handled this time".
- **Rules created by external AI clients can't run automatically**; they can only prepare actions for a person to confirm.

## Common questions

<details>
<summary>The prepared action expired?</summary>

If it isn't handled within 24 hours, it expires and doesn't run: the confirmation card says "Expired; nothing was run", and the notification in the bell becomes "The prepared actions expired and weren't run". If you still want it done, say it again in the conversation, or wait for the rule to fire next time.
</details>

<details>
<summary>The message says "Couldn't ask … to analyze: it isn't connected to this ontology"?</summary>

The agent asked to analyze has to be bound to the ontology this rule belongs to. Bind it in the agent's settings, or use a different agent.
</details>

<details>
<summary>The conversation says "Sent to the platform but the result is unknown"?</summary>

Kumi sent the request but got no confirmation from the platform. Check in the platform's console whether the change went through, and don't repeat the action; Kumi won't retry automatically either.
</details>

For more symptoms, see [Automations didn't run, rules didn't alert, or got paused](/en/troubleshoot/automations/).

## Related articles

- [Create an automated rule with one sentence](/en/today/rules/)
- [Confirmation cards: when Kumi asks you to confirm, how to edit, how to undo](/en/ask/confirm-cards/)
- [Turn on write access: let Kumi pause ads and adjust budgets](/en/data/write-permissions/)
- [Actions: let Kumi change ad platforms](/en/ontology/actions/)
