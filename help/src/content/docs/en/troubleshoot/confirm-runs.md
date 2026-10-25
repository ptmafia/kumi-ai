---
title: Expired confirmation cards, stalled runs, unknown results, queues
description: When a confirmation card expired or clicking it had no effect, a run was interrupted by a service update, the last result is unknown, a message is queued, a run hit its limit, or a confirmation submitted by an external AI client expired, first see why, then follow the steps.
type: troubleshooting
audience: both
assets: [conversation, ontology]
capabilities: [C02, C12, C15, C19, O10, X04]
philosophy: [one-gate, you-decide]
roles: [owner, editor, member]
verified: 2026-10-25@fff2ba85
---

This page covers problems in the two stages where Kumi is "waiting for you to confirm" or "running": a confirmation card expired, you clicked allow but it had no effect, a run was interrupted halfway, you're not sure whether a change actually ran, a message stays queued, Kumi hit a limit and only gave a summary, and a write submitted to Kumi by an external AI client didn't run. What these have in common: for any operation that changes an external system, Kumi would rather not do it than do it twice without you knowing. So when something goes wrong, the most common outcome is "not run" or "result unknown, please check", not a change quietly made twice (see [Everything with consequences goes through the same gate](/en/philosophy/one-gate/)).

When you hit a problem, check three things first: one, read the text on the confirmation card or work card, which says directly whether it expired, was denied, or has an unknown result; two, open **⋯ → View run trace** in the top-right of the conversation to see which step it stopped at and how long each step took; three, for changes involving ad platforms, check the current status in the platform's console before deciding whether to redo it. Each heading below is the exact text you see in the interface.

## Confirmation expired: "…" didn't run, and nothing was saved

**Why it happens**: confirmation cards have a waiting time limit, 30 minutes by default (the bottom-right of the card says "Expires at 14:30 if not handled; nothing will run"). If nobody handles it in time, the confirmation is treated as denied and nothing changes; Kumi wraps up with "Stopped: the confirmation expired", and this step on the work card says "Confirmation expired, not run". Actions prepared by automated rules have their own expiry times too.

**What to do**:

1. The card has **Submit again** in its place; clicking it has Kumi submit a new confirmation card with the same content. You can also just say "The confirmation expired, submit it again".
2. When the new card appears, check the content first (data may have changed; for example someone else may have already paused the campaign), then handle it.
3. If you often can't get to it in time, ask the workspace owner to lengthen "Confirmation timeout" (30 seconds to 60 minutes) in the run limits under **Workspace settings → Kumi assistant → Permissions & execution**.

**If it still doesn't work**: if you can't find **Submit again**, check whether the conversation is still running; the button doesn't show during a run. Click it after the run ends (or is stopped), or send a new message to have Kumi redo it.

One line for agents: confirmation record status `expired`; a question timeout returns `{"answered": false, "reason": "timeout"}`.

## This confirmation has already expired or been handled, so your choice didn't take effect

**Why it happens**: when you clicked **Allow** or **Deny**, the card was no longer waiting: it may have just expired, you may have already handled it in another tab or on another device, or the run may have been stopped (stopping a run releases every pending confirmation, treating them as denied). The server only accepts one decision, so this click had no effect (the API returns "This approval was already handled or has expired").

**What to do**:

1. Refresh the conversation and look at the card's final status: done, denied by you, or expired.
2. Don't do anything that already ran again; for ones that expired or were denied, ask Kumi in the conversation to submit them again.
3. When you're not sure whether it took effect on the platform, check the platform's console first.

**If it still doesn't work**: find this operation by time under **Workspace settings → Audit log**, where you can see who allowed or denied it and when.

One line for agents: the decision API returns 409 with the reason "This approval was already handled or has expired".

## Last outcome unknown. Run it again?

**Why it happens**: the service was interrupted partway through a write (for example pausing a campaign or sending an email). The operation may or may not have taken effect on the platform. Kumi doesn't automatically retry operations with side effects, so it puts it back on a confirmation card stating "Last outcome unknown (service interrupted, 10/24 14:02): this tool was interrupted partway through with the same arguments and may already have taken effect. Check first — run it again?". The conversation may also say "The service exited while the last run was executing "Pause campaign". Their outcome is unknown and they won't be retried automatically — check whether they took effect."

**What to do**:

1. Check the object's current status in the platform's console, for example whether the campaign is already paused, the budget already changed, or the email already sent.
2. Already took effect: click **Deny** with the reason "It already took effect", and Kumi carries on.
3. Didn't take effect: click **Run again**.

**If it still doesn't work**: when the platform's console can't show the result either, send the run trace and this message to the workspace owner, and check the record of this call in the audit log.

One line for agents: the confirmation request carries `reason: "retry_after_interrupt"` and `interruptedAt` (the interruption time); the ontology action result is `outcome.status: "unknown"`; external AI clients check with `kumi_action_status`.

## A service update interrupted the run. Click "Continue" to pick up where it left off.

**Why it happens**: when the platform is updated or restarted, runs in progress are interrupted. Runs that can safely continue show this sentence in the conversation with **Continue**; runs that were doing something with side effects and were stopped to avoid repeating it say "This run was interrupted during a service switchover and was stopped to avoid running twice."

**What to do**:

1. When there's **Continue**, click it; Kumi continues from where it was interrupted, and finished steps aren't redone.
2. When it says "stopped to avoid running twice", check whether the last step on the work card was a write; if so, check the result as in the previous section.
3. Send another message saying what to continue with, for example "Go on and finish changing the budgets of the remaining two campaigns".

**If it still doesn't work**: if clicking **Continue** still errors, start a new conversation and ask again; the previous conversation and the data fetched are still there, and you can @ reference it.

One line for agents: the run's interruption reason text is "A service update interrupted the run. Click "Continue" to pick up where it left off."; calls with side effects aren't replayed automatically.

## During a service update, these queued messages weren't sent. Send them again

**Why it happens**: while Kumi was running, you chose **Ask in the next run**, and such messages are held temporarily by the service handling that run; during the service update they couldn't be handed over, so they weren't sent. The conversation includes the original text. Another case is when there were still undelivered interjections when the run stopped: "The run stopped before 2 messages to the agent were delivered. Send them again if you still need them." Messages sent with **Interject** and **Queue** aren't lost across restarts.

**What to do**:

1. Copy the original text included in the message.
2. Once the current run finishes (or you've confirmed it stopped), paste it into the message box and send it again.

**If it still doesn't work**: when it says "The queued request was lost. Please send it again.", "The conversation no longer exists, so the queued message wasn't sent." or "The sender is no longer in this workspace, so the queued message wasn't sent.", act on it literally: send it again, use a different conversation, or ask someone still in the workspace to start it.

One line for agents: only `nextRun` queued messages aren't kept across restarts; `steer` and `followUp` are kept.

## Queued · 2 ahead of you

**Why it happens**: the workspace has a limit on tasks running at the same time; once it's full, new runs queue, and the bottom bar says "Queued · 30s" or "Queued · 2 ahead of you", explaining "Too many tasks are running at once. This one starts automatically when one ahead of it finishes. You can do something else meanwhile, or stop it if you don't want to wait." Another kind of queue is your own interjections: "Queued messages to the running agent" above the message box lists messages not yet read; when a confirmation card is waiting for you, queued messages wait for you to handle the confirmation first ("Once you handle the confirmation above, the queued messages will be picked up."). Subtasks may also say "Queued" or "Starts when its turn comes".

**What to do**:

1. The run is queued: you can leave the page; it starts automatically when its turn comes, and the sidebar marks it when done.
2. Interjections are queued: handle the confirmation card or question card above first.
3. Don't want to wait: click stop, or click **Remove from queue** under "Queued messages to the running agent"; ones that have already been read show "This message has already been read, so it can't be canceled".

**If it still doesn't work**: if it stays at the same position for a long time, check whether automations are all running at the same time; ask the workspace owner to stagger automation times.

One line for agents: subtask status `queued`; how many run at once is limited by "Run limits → Parallel subtasks". Queuing isn't an error; don't keep resending.

## Hit the limit — summary given

**Why it happens**: each run has a maximum number of turns and a run time limit, not counting time waiting for your confirmation. At the limit, Kumi doesn't just cut off; it writes a summary from the results so far. The work card says "Hit the limit — summary given", and the conversation says "Step limit reached. Kumi is summarizing what it has so far" or "Time limit reached. Kumi is summarizing what it has so far". The same happens when credits run out: "Out of credits. Kumi is summarizing what it has so far".

**What to do**:

1. Look at what the summary says is done and what isn't.
2. Send a message asking Kumi to continue with the rest, or break the task down (for example, analyze one platform at a time).
3. If you often hit the limit, ask the workspace owner to raise "Max turns" or "Run timeout" under **Kumi assistant → Permissions & execution → Run limits**.

**If it still doesn't work**: if it's caused by running out of credits, see [Out of credits, hit a plan limit, not enough seats](/en/troubleshoot/plans-limits/).

One line for agents: the run carries a "Hit the limit · summary given" marker; it isn't an error, and you can keep sending messages.

## Kumi kept repeating the same operation and was stopped

**Why it happens**: Kumi did the same thing with the same parameters several times in a row, or kept hitting the same error. The system first reminds it to try another way (the run details say "Reminded Kumi to try another way: it kept hitting the same error"), and stops it if it still repeats, to avoid burning credits. Exactly identical calls reuse the previous result directly, shown as "Repeated call, earlier result reused".

**What to do**:

1. Expand the work card to see which step it's repeating and what error it reports.
2. Common causes are a vague condition ("recent campaigns"), insufficient connection permissions, or data the platform doesn't have. Ask again more specifically.
3. When the error is about a connection (authorization expired, read-only), deal with the connection as prompted first.

**If it still doesn't work**: open **View run trace** and send a screenshot and your original question to the workspace owner.

One line for agents: the run end reason text is "The agent kept repeating the same calls and was stopped".

## Viewers can't handle approvals.

**Why it happens**: only the person who started a run can handle its confirmation cards and question cards. Viewers see "Viewers can't handle approvals." and "Viewers can't answer questions."; for runs started by someone else, the card says "Approval needed from Zhou: Pause campaign" or "Waiting for Zhou to confirm".

**What to do**:

1. Ask the person named on the card to handle it; when nobody handles it within 1 minute, Kumi has already sent them an in-app notification.
2. If you need the operation yourself, have Kumi redo it in your own conversation, and confirm it yourself.

**If it still doesn't work**: if you need to send messages and confirm operations, ask the workspace owner to change your role to Member or Editor. See [Roles and permissions at a glance](/en/team/roles/).

One line for agents: when someone other than the starter handles a confirmation, the API returns 403 "Only the person who started this run can confirm this step".

## Review "…" was approved, but the result is unknown: check on the platform

**Why it happens**: when an ontology action has a review condition (for example, a daily budget raised above 10,000 needs a manager's review), the action first goes to the reviewer and, once approved, runs as the person who started it. The platform gave no clear result when it ran, so it says "the result is unknown". Notifications of the same kind include "was approved, but the action failed", "was approved, but things changed, so it didn't run" (the starter no longer has edit access, or the plan differs from what was reviewed) and "wasn't approved, so it didn't run". Platform writes are called only once, with no retries.

**What to do**:

1. Open the review from the notification and read the execution result on the review conclusion card.
2. Check the object's status in the platform's console.
3. If things changed or it failed, have Kumi submit it again based on the current situation in a conversation; it goes through review again.

**If it still doesn't work**: check the execution record of this action under **Workspace settings → Audit log**.

One line for agents: `outcome.status` is `done` / `unknown` / `skipped` / `failed` / `rejected`.

## This request wasn't handled within 24 hours and has expired

**Why it happens**: writes submitted by external AI clients (tools connected through the Kumi MCP server) don't run directly; they create a confirmation request in Kumi, which you open on a confirmation page and handle yourself. High-risk operations also require ticking "I've checked what will change" before allowing. The request is valid for 24 hours; after that it says "This request wasn't handled within 24 hours and has expired. If you still need it, submit it again from {client name}." When opening the confirmation page, you may also see "Only the person who authorized this connection can approve this": the account currently signed in isn't the one that authorized this connection.

**What to do**:

1. Go back to the external AI client and have it submit the operation again to get a new confirmation link.
2. Sign in to Kumi with the account used to authorize this connection, then open the link.
3. Check what will change, tick "I've checked what will change" (for high-risk operations), and click allow.

**If it still doesn't work**: when the page says "Owner turned off external connections", ask the workspace owner to turn on "Allow external AI clients" under **Workspace settings → Connected apps → External connection settings**. See [Confirmations and permissions in Kumi MCP](/en/dev/mcp-concepts/).

One line for agents: `kumi_action_status` returns `expired`; other statuses are `awaiting_confirmation` / `approved` / `rejected` / `executed` / `failed`.

## This conversation is running. Stop the run first.

**Why it happens**: while a conversation is running (including while waiting for your confirmation or answer), it can't be archived or moved to Trash; those two menu items are unavailable and show this sentence. While waiting for confirmation, the conversation counts as running the whole time, and new messages also queue.

**What to do**:

1. First handle the confirmation card or question card so the run ends; or click stop.
2. Archive or delete after the run ends.

**If it still doesn't work**: if the menu is still unavailable after stopping, refresh the page; the run status follows the server, and it syncs after refreshing.

One line for agents: archiving or deleting a running conversation returns 409.

## Related articles

- [Confirmation cards: when Kumi asks you to confirm, how to edit, how to undo](/en/ask/confirm-cards/)
- [While running: interject, queue, stop, regenerate, branch, parallel subtasks](/en/ask/running/)
- [Find by symptom](/en/troubleshoot/)
- ["Kumi assistant" settings](/en/team/kumi-settings/)
