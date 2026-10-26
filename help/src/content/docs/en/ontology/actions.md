---
title: "Actions: let Kumi change ad platforms and team data"
description: "Actions are operations defined in the ontology that Kumi can perform on objects: pause a campaign, adjust a daily budget, create a marketing initiative, link campaigns to it. Actions that change ad platforms always ask someone to confirm first; internal actions that change team data also confirm by default, but when a conversation is set to Auto-run they don't show a card and each step is recorded in the audit log. You can also set reviewers, confirmation conditions, and whether an action can run automatically in automated rules."
type: how-to
audience: both
assets: [ontology, connection]
capabilities: [O10]
philosophy: [one-gate, you-decide]
roles: [owner, editor]
plans: [starter, pro, enterprise]
verified: 2026-10-25@fff2ba85
---

Actions are operations defined in the ontology that Kumi can perform on objects. Take "Pause campaign": when the featured silver-gray running shoe is out of stock and you say "Stop the two campaigns promoting the silver-gray running shoe for now," Kumi finds those two campaigns and shows a confirmation card saying which two it will pause, their current status, and a warning that "the featured product, the silver-gray running shoe, is out of stock right now." You click **Allow**, Kumi pauses them through the Meta integration, and the audit log records who, when and what changed. Once you've done what's on this page, you'll know which actions the ontology has, when each needs confirmation, who reviews it, whether it can be handed to automated rules, and how to turn on write access for ad platforms.

Why write actions into the ontology instead of letting Kumi call platform APIs directly? Changing ads moves real money. Actions written into the ontology have a clear target, preconditions ("Only when status is not Paused"), confirmation conditions ("Asks you first when the change is more than 20%") and a reverse action (pause ↔ resume), all written as sentences for people to read. Whether you say it in a conversation, an automated rule spots a problem, someone clicks a button in an app, or an external AI client calls it, anything with consequences goes through the same gate (see [Everything with consequences goes through the same gate](/en/philosophy/one-gate/)), and people decide whether to confirm (see [People only handle the checkpoints and confirmations](/en/philosophy/you-decide/)). Actions are the "what can be done" part of the ontology as a dynamic asset, and they're combined into scenarios such as [Pause underperforming campaigns and shift budget](/en/scenarios/pause-and-budget/) and [Daily ad watch](/en/scenarios/daily-ad-watch/).

:::note[Before you start]
- **Who can do this**: running an action requires being able to edit the ontology (Editor and above); having Kumi add or change actions also needs Editor and above. Everyone can view them on the **Actions** tab.
- **You need**: to change ad platforms, the platform's integration must have write actions and its authorization must include permission to change ads; changing team-maintained objects (marketing initiatives and so on) doesn't need an integration.
- **Plans**: actions that change ad platforms require Starter or above; Free is read-only.
:::

## The fastest way: just ask Kumi

> Pause "2611_SilverGray_Acquisition."

> Cut the daily budget of the three campaigns with the lowest ROAS to 5,000 each.

> Create a marketing initiative "Black Friday," November 25 to December 1, budget 200,000.

> Link every campaign with BF_ in its name to "Black Friday."

> Stop the campaigns promoting the silver-gray running shoe for now, and resume them after restocking.

Kumi first finds the objects (asking you which one when names are the same), checks the preconditions, then shows a confirmation card:

- One object: says what it will do, before → after (for example "Daily budget: 8,000 → 5,000"), and which platform's settings will change.
- Several objects: listed together on one card, with each row able to be unticked.
- Risk warnings are written on the card, for example that the featured product this campaign promotes is out of stock right now, or that the same action ran on the same campaign within 10 minutes with an unknown result.

You click **Allow**, **Edit and run** (change the values on the card and then run), or **Deny**.

## What Kumi does, what you do

| Kumi does | You do |
|---|---|
| Finds the objects to change, reads the latest values, and checks preconditions and validation rules | Say what to change |
| Converts amounts into the platform's units (for example handling decimals by the account's currency) | — |
| Shows a confirmation card spelling out before and after, and which platform will change | Look carefully and click **Allow** or **Deny** |
| When review is needed, submits a review, and once approved runs it automatically with the requester's account and authorization | Reviewers: approve or reject |
| Calls the platform only once per object and **never retries automatically**; when the result is unknown, asks you to check in the platform admin | Check on the platform when the result is unknown |
| Writes an audit log entry every time: who started it, where it was started from (conversation / automated rule / app / review), what changed | — |

## Two kinds of action

On the **Actions** tab of the Ontology page, each action has a row marked with its operation type (create / update / delete / link / unlink) and one of the two kinds below:

| Kind | What it changes | Examples | How it's confirmed |
|---|---|---|---|
| **Integration action** | Changes settings in an ad platform through an integration | Pause campaign, Resume campaign, Adjust daily budget (built into the Meta and Google Ads packages) | Always asks you to confirm first; neither the conversation's "Auto-run" nor "Run automatically from now on" on the confirmation card can skip it |
| **Internal action** | Changes team-maintained objects in Kumi without calling external systems | Create a marketing initiative, link campaigns to a marketing initiative, update a target value | Confirms every time by default; you can tick **Run "X" automatically from now on** on the confirmation card (applies only to your own conversations). When the conversation is set to "Auto-run," no card is shown, and it runs step by step and is recorded in the audit log; when a confirmation condition is set and met, a card always appears |

<!-- shot: ontology-actions | The Actions tab: Pause campaign and Adjust daily budget, each row showing its preconditions, confirmation conditions and which platform it changes -->

Under each row, the action's rules are written as sentences:

| Sentence | What it means |
|---|---|
| "Changes settings in Meta, Google Ads" | Which platforms an integration action changes |
| "Only when status is not Paused" | **Precondition**: when it isn't met, Kumi doesn't run it and tells you why ("Precondition not met: …") |
| "Asks you first when the change is more than 20% (also applies to automatic runs)" | **Confirmation condition**: when met, it always asks a person first, even when the conversation is set to auto-run |
| "Asks the manager to review before changing budgets (reviewers: workspace owners)" | **Review condition**: when met, instead of your own confirmation card, a review is submitted to the reviewers |
| "Can run automatically in automated rules" | Automated rules can run it directly without anyone confirming (the three ad actions from platform packages **can't** by default) |

**Technical details** hold the ID and the expressions for the precondition, confirm-first condition and review-first condition.

## Turn on write access for ad platforms

Actions from platform packages are read-only by default. The first time you ask Kumi to change Meta, if the integration doesn't have write actions yet, a line appears under the answer, ""Meta Ads" is read-only for now, so this can't be done yet: pause campaigns," with the button **Turn on write access**. Click it, and Kumi adds the standard write actions to the integration in the same conversation; they're only turned on after you confirm. If the authorization scope doesn't include permission to change ads, add the permission in the integration and reauthorize. In the graph and in "Data connections" on the overview, this state says "Read-only access." For details, see [Turn on write access: let Kumi pause ads and change budgets](/en/data/write-permissions/).

## Review: have someone else look before changing

Some actions need a manager's sign-off. An action can have a **review condition** and **reviewers**: reviewers can be specific members, "workspace owners," "shared ontology managers" or "scenario owner"; the requester doesn't count. When the condition is met:

1. Kumi doesn't show your own confirmation card; instead it creates a read-only review, and the tool result says it was submitted and will run automatically once approved.
2. Reviewers **Approve** or **Reject** the review. Reviewers can't change values; to change something, reject and say why.
3. Once approved, Kumi runs it automatically with the requester's account and authorization, checking again first; if the object changed during the review, the action no longer exists, or the requester has only view permission left, it doesn't run this time and states why.
4. Rejected, or nobody approved by the deadline: it doesn't run.
5. When there are no other reviewers, it asks you yourself to confirm instead.

See [Reviews: ask colleagues to review a conclusion](/en/ask/reviews/).

## Using actions in automated rules

When an automated rule spots a problem, it can respond from light to heavy: just notify → ask an agent to analyze → **prepare an action** for you to confirm → **act automatically**.

- **Prepare an action**: when the rule fires, Kumi prepares the action and attaches it to the automation conversation; if it isn't handled within 24 hours, it expires and doesn't run. The rule alert in Home "Today" has "Review and confirm"; the item is also in "Waiting for you", showing how much was still spent yesterday, where you can decide right away; after it runs, a button named after the reverse action (for example **Resume campaign**) puts it back.
- **Act automatically**: only actions marked "Can run automatically in automated rules" can, and the rule's Runs as user must be able to edit the ontology, be within the run limits, and the confirmation condition must not hold; if any one isn't met, it falls back to preparing the action and states why. Rules with automatic actions expire after 90 days, with a renewal reminder 7 days before.
- **Undo**: objects acted on automatically can be undone: Kumi prepares a confirmation card using the reverse action and the values from before, which only runs once you confirm.

See [Create an automated rule with one sentence](/en/today/rules/) and [After a rule fires: notify, ask an agent to analyze, prepare actions, act automatically and undo](/en/today/rule-responses/).

## Giving actions to agents

Kumi can use every action you have permission to edit. Dedicated agents can only use the actions selected on their **Capabilities** tab (up to 30). When an agent needs an action during a run that hasn't been selected yet, and you're an editor of that agent, it shows a confirmation card asking you to turn that action on; once confirmed, it's written into the agent's settings and available immediately in this run.

## Add a new action

Tell Kumi:

> Add an action "End marketing initiative": change the status to ended; only initiatives in progress can be ended.

> Budget changes of more than 30% need Yuki's review first.

Kumi shows an ontology change confirmation card spelling out the action's target, preconditions, and confirmation and review conditions. New or changed actions all need review before publishing; before publishing, Kumi compares before and after using the action questions among the benchmark questions (for example "Pause "…"" and "Pause the already-paused "…" again"). During the comparison, action questions are only recorded and never actually change the platform.

## What you'll see when it's done

- After you click **Allow** on the confirmation card, the work card says "Ran "Pause campaign"," and the answer gives the result.
- The status on the platform has changed, and the next time Kumi queries, it reads the new value (the cache for this period is cleared before and after running).
- The audit log has an entry for the ontology action (see [Audit log, data and storage](/en/team/audit-data/)).

## Common situations and limits

- **Result unknown**: when the platform times out, can't be reached or the run is stopped, Kumi doesn't know whether the change went through and says truthfully that the result is unknown, asking you to check in the platform admin; if the same action is run on the same object within 10 minutes, it first warns "The same action ran on "…" in the last 10 minutes and its result is unknown. Check in Meta first and only run it again if nothing changed."
- **Never retried automatically**: platform write actions call each object only once, to avoid double charges or double price changes.
- **Platform rate limits**: ""Meta" is rate limiting requests (HTTP 429). Nothing was changed. Try again later."
- **Authorization no longer valid**: ""Meta" rejected this change … The credentials may have expired or lack permission to change ads. Reauthorize, then try again."
- **Precondition not met**: for example, pausing a campaign that's already paused; Kumi doesn't run it and explains.
- **The platform changed but the Kumi record wasn't written back**: "The change was made on the platform, but the Kumi record couldn't be updated. The platform's value will be used next time it's read."
- **Free plan**: clicking **Allow** brings up an upgrade dialog saying "The Free plan can't change ad platform settings through integrations. Upgrade to use it"; internal actions that change team-maintained objects aren't affected.

## If something goes wrong

- The confirmation card expired, nothing ran after confirming, or an automated rule didn't run the action: see [Confirmation cards expired, runs stuck, result unknown, queueing](/en/troubleshoot/confirm-runs/).
- "Read-only for now": see [Turn on write access: let Kumi pause ads and change budgets](/en/data/write-permissions/).

## Related articles

- [Confirmation cards: when Kumi asks you to confirm](/en/ask/confirm-cards/)
- [Pause underperforming campaigns and shift budget](/en/scenarios/pause-and-budget/)
- [Segments, grouping rules and owners](/en/ontology/segments-owners/)
- [Everything with consequences goes through the same gate](/en/philosophy/one-gate/)
