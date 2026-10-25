---
title: "Confirmation cards: when Kumi asks you to confirm, how to edit, how to undo"
description: Before Kumi changes an external system, the team's definitions or something others can see, it shows a confirmation card first. It only runs once you allow it; you can also edit it before running or deny it with a reason. When information is missing, Kumi asks with a question card, prefilled with the values it's most confident about.
type: how-to
audience: both
assets: [conversation]
capabilities: [C15, C16]
philosophy: [one-gate, you-decide]
roles: [owner, editor, member]
verified: 2026-10-25@fff2ba85
---

A confirmation card is where Kumi stops and shows you what it's about to change: what it will do, which objects are affected, what will be sent, and the time by which it expires if not handled. It only actually runs when you click **Allow**; you can also click **Edit** to change a few numbers and then run it, or **Deny** it with a reason. For example, Zhou says "Pause every campaign with ROAS below 1 last week." Kumi finds 4 campaigns and shows **one** confirmation card: titled "Approval needed: Pause campaign · 4 campaigns," listing each campaign's name and ID ending, and noting that 1 more is already paused and was skipped. Zhou clicks **Pause 4** once, and Kumi runs them one by one and tells Zhou how many succeeded and which didn't. Question cards are the other half: when information is missing, Kumi asks you with a small form, prefilled with values you've already given.

Everything with consequences goes through the same gate, and people only step in where judgment is needed (see [Everything with consequences goes through the same gate](/en/philosophy/one-gate/) and [People only handle the checkpoints and confirmations](/en/philosophy/you-decide/)). With only one way of confirming, you can learn it and trust it; with the gate on consequences rather than on every action, reading data never interrupts you. The confirmation card itself is also a record in the conversation: who allowed what and when, and which parameters were changed, all go into the audit log so you can trace them later. After reading this, you'll know what shows a confirmation card, what each button does, what to do when one expires, and how to stop similar small actions from asking every time.

:::note[Before you start]
- **Who can confirm**: the person who started this run. Viewers see "Viewers can't handle approvals."; for runs started by someone else, the card says "Approval needed from Zhou: …".
- **Writing back to ad platforms** (pausing campaigns, changing budgets): requires Starter or above; on Free, running it shows "The Free plan can't change ad platform settings through integrations. Upgrade to use it." The platform's connection also needs write access turned on; see [Turn on write access](/en/data/write-permissions/).
- **Approval timeout**: 30 minutes by default. The workspace Owner can change it under the run limits in **Workspace settings → Kumi assistant → Permissions & execution** (30 seconds to 60 minutes).
:::

## When a confirmation card appears

Reading data, calculating and showing cards don't interrupt you. The following show a confirmation card first:

| Category | Examples | Main button on the card |
|---|---|---|
| Changing ad platforms | Pausing or resuming campaigns, changing daily budgets (ontology actions) | "Allow" for one object; for several at once, a verb plus a count, such as **Pause 4** |
| Other external writes | Sending email, write-type integration actions or MCP tools | Allow |
| Changing the team's definitions | Ordinary ontology changes (new metrics, new definitions) | Allow; when you can publish this ontology, **Save and approve**; when every change takes effect directly (such as adding a segment), **Save and apply** |
| Publishing the ontology | Publishing the shared ontology or a scenario ontology | Publish |
| Creating automated rules / automations | "Alert me when ROAS stays below 1.5 for 3 days in a row," "A review every Monday at 10:00" | Start / Create |
| Changing automated rules / automations | Changing a condition or a time | Save changes |
| Saving an agent | Creating or changing an agent | Save / Save and publish |
| Saving other configuration | Creating a skill, saving an integration, connecting MCP, publishing an app | Allow |
| Changing the layout | Changing the sidebar and Home "Today" | Apply |
| Memory | Changes to team memory; saving memory after the conversation has read external content | Allow |
| Skill scripts | A skill's script getting environment variables for the first time | Allow |
| Requesting a review | Kumi asks a colleague to review a card on your behalf | Allow |

Whether running code and changing files in the execution environment asks first depends on the conversation's approval mode; see [The input box](/en/ask/composer/).

## The fastest way: just ask Kumi

> Pause every campaign with ROAS below 1 last week.

> Increase the daily budget of the silver-gray running shoe campaign by 20%.

> Send VIP members an early-access email for Singles' Day. Let me see it first.

Kumi prepares the objects and parameters to change and shows a confirmation card. Changing several objects at once needs only one confirmation.

## What Kumi does, what you do

| Stage | Kumi does | You do |
|---|---|---|
| Preparing | Finds the objects to change, lists what's affected, and generates "what will be sent" (ad and email previews) | See clearly what will change |
| Waiting for you | Stops at this step, and "Waiting for you" appears in the sidebar; if nobody has handled it after 1 minute, it sends an in-app notification | Allow, Edit and run, or Deny |
| Running | Runs with the parameters you allowed; anything that doesn't meet the conditions is skipped, with that stated | — |
| Reporting | Says how many succeeded, which didn't, and why | Check the ad platform if needed |
| Recording | Writes an audit log entry: who allowed it, which parameters changed | — |

## Handle a confirmation card step by step

1. The top of the card says "Approval needed:" and what it will do. Look at what's affected and the preview first: when several objects change at once, the card lists each one (name and ID ending; scroll if there are many). If any were skipped, it says "1 skipped:" with the reason.

   ![The confirmation card when creating an automated rule: spells out what time it checks every day, the condition, and who it alerts](/screenshots/en/rule-confirm.webp)

2. Choose how to handle it:
   - **Allow**: runs it as written on the card (see the table above for each card's main button; for example, batch pausing is **Pause 4** and creating an automated rule is **Start**).
   - **Edit**: the editable fields marked on the card become input boxes, for example a budget percentage, an email subject or a send time. The preview updates as you edit, and channel hints (such as over-length text) update in real time. When you're done, click **Edit and run**; click **Undo edits** to restore the original values, and **Hide edits** to collapse. The card says "Only these fields can be edited; everything else runs as shown."
   - **Deny**: you can write a reason under **Add a reason (Kumi will see it)**, and Kumi tries a different approach based on it.
   - To change fewer objects on a batch card: click **Edit** first, checkboxes appear in front of the list, untick the objects you don't want changed (at least one must remain), and the main button becomes **Run for the checked ones**; click it.
3. The bottom right of the card says "Expires at 14:30 if not handled; nothing will run." If it isn't handled in time, the card turns into a single line, "Confirmation expired: "Pause campaign" didn't run, and nothing was saved," with **Submit again** next to it.

<!-- shot: approval-batch | The confirmation card for pausing 4 campaigns: the 4 campaigns listed, "1 skipped: already paused," the main button "Pause 4," and the expiry time at the bottom right -->

Pending confirmations make "Waiting for you" appear in the sidebar, the bottom bar of the input box says "Waiting for you to confirm" (or "2 waiting for you" for several), and the browser tab title shows a hint too. Leaving the page doesn't lose them; you can handle them when you come back.

## Question cards: when Kumi needs more information from you

When a question is ambiguous (which ROAS definition?) or key information is missing (what's the campaign budget?), Kumi shows a question card titled "Needs your answer: …":

1. Fill in the form. Values you've already given in your messages are prefilled, and the field description marks them "from your message"; key numbers you haven't given, such as budgets or targets, are never prefilled for you.
2. Questions with a recommended option are marked "Recommended" with the reason ("Why we recommend it: …"). When the form has **Use all recommendations** at the bottom, one click fills in all recommended values and submits.
3. Click **Submit**. When the card has **Skip and let Kumi decide** (some question cards can't be skipped), clicking it lets Kumi continue on the most reasonable assumptions, and the answer states which assumptions it made.
4. You can also skip the form and reply directly in the input box; the card says "You replied in the message box; continuing with what you said."

After you answer, the card collapses to "Your answer: …". Like confirmation cards, question cards wait 30 minutes by default; when nobody answers, it says "No one answered. Kumi continued with its own judgment."

## When you don't want to be asked every time for similar actions

For write actions that don't change ad platforms, such as write-type integration actions ("Update member tags") or internal actions in the ontology, the confirmation card has **Run "Update member tags" automatically from now on**. Tick it in a Kumi conversation (next to it: "applies only to your conversations"), and from then on similar actions **you yourself** start in Kumi conversations no longer ask; nobody else is affected.

- To view and take it back: **Workspace settings → Personalization → Actions that run automatically**, click **Ask again**; it takes effect immediately.
- This option only appears when the workspace Owner has "Allow members to set actions to run automatically" turned on under **Kumi assistant → Permissions & execution** (on by default). When off, everyone's automatic actions (the Owner's included) are paused and everything asks every time; the lists are kept and resume when it's turned back on.
- Ticking it in a conversation with an agent writes it into that agent's settings, applies to everyone who uses that agent, and only people who can edit the agent can tick it.
- **Always-confirmed actions don't offer this option**: they show a card every time, even when the conversation is set to "Auto-run": changing ad platform settings through an integration (pausing, resuming, changing budgets), creating or changing automated rules, creating or changing automations, publishing the ontology, changing the layout, changing team memory, a skill script getting environment variables for the first time, importing data that contains personal information, connecting or collecting external signals, system-level installs in the execution environment, actions marked in the ontology as always requiring confirmation, and actions in conversations created by automated rules. Re-confirmation cards for "The last attempt's outcome is unknown" and confirmations with an expiry time don't offer it either.
- **Saving personal memory after the conversation has read external content (connected services, uploaded files, code execution results)**: normally shows a card every time, with no "Run automatically from now on"; when the conversation is set to "Auto-run," it's saved directly and recorded in the audit log.
- It's not the same as "Auto-run": "Auto-run" is the whole conversation's approval mode, under which everything except the always-confirmed actions above runs without asking first; "Run automatically from now on" only covers the kind of action you ticked.

## What each option means

| Option | Default | What happens | Can you undo it? |
|---|---|---|---|
| Allow (or the card's main button) | — | Runs what's on the card and records it in the audit log | Changes on the platform aren't undone automatically; see the next section |
| Edit → Edit and run | No edits | Runs with your edited parameters; the audit log records before and after for each change | Click **Undo edits** before running to restore the original values |
| Untick → Run for the checked ones | All ticked | Runs only the ticked objects | Tick them again before running |
| Deny (with a reason) | Reason optional | Doesn't run; the reason goes to Kumi, which tries something else | You can have Kumi submit again |
| Run "X" automatically from now on | Unticked | Similar actions stop asking from then on | **Ask again** under **Personalization → Actions that run automatically** |
| Do nothing | — | Treated as denied when it expires; nothing changes | Click **Submit again** |

## What you'll see when it's done

- After you allow it, the confirmation card collapses and this step in the work card says "Done"; Kumi's answer says how many succeeded and which didn't.
- If you edited and ran it, the audit log shows which parameters changed, and Kumi goes by the edited values from then on.
- If you denied it, the work card says "You declined," the end of the answer says "Stopped: you declined "Pause campaign"," and Kumi offers another approach based on your reason.
- If it expired, the card is replaced by "Confirmation expired: "…" didn't run, and nothing was saved" and **Submit again**.

## How to undo after it's run

| What changed | How to undo it |
|---|---|
| Actions on a platform (pausing, changing budgets) | Not undone automatically. Just say "Resume the campaigns you just paused," and Kumi shows another confirmation card |
| Actions run automatically by an automated rule | Click **Undo** in the alert, and Kumi prepares a confirmation card for the reverse action |
| Ontology changes | Look at the old version in the ontology's version history and have Kumi change it back to that version; this also needs confirmation |
| Layout changes (sidebar, Home "Today") | Click **Undo** in the notice after confirming, or say "Undo the layout change I just made" |
| Permission to run automatically | **Ask again** under **Personalization → Actions that run automatically** |

## Common situations and limits

- **Platform write actions aren't retried**: if something fails halfway, it isn't redone automatically; Kumi explains which ones didn't succeed, and you decide whether to try again.
- **The last attempt's outcome is unknown**: if the service was interrupted while an action was halfway through, the card says "The last attempt's outcome is unknown. Run it again?" Check the ad platform first, and only click **Run again** if it's needed.
- **"Read-only for now, so this can't be done yet: pause campaigns"**: connections are read-only by default. Under the answer there's **Turn on write access**, and Kumi adds write actions to the connection in the conversation; saving them also needs your confirmation.
- **When the conversation is on "Auto-run"**: most write actions don't ask first; they run directly and each step is recorded in the audit log. The always-confirmed actions listed above still show a card every time.
- **Write actions started by external AI clients**: write actions started through Kumi's MCP service only create a confirmation request, which you must confirm yourself on Kumi's confirmation page; see [Confirmation for external AI clients](/en/dev/mcp-concepts/).

## If something goes wrong

If a confirmation card expired, nothing happens when you click, or the outcome is unknown, see [Confirmation cards expired, runs stuck, result unknown, queueing](/en/troubleshoot/confirm-runs/).

## Related articles

- [Create an automated rule with one sentence](/en/today/rules/)
- [Turn on write access: let Kumi pause ads and change budgets](/en/data/write-permissions/)
- ["Kumi assistant" settings](/en/team/kumi-settings/)
- [Reviews: ask colleagues to review a conclusion](/en/ask/reviews/)
