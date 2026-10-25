---
title: "Confirmation cards: when Kumi asks, how to edit, how to undo"
description: Before Kumi changes any outside system or team setting, it shows a confirmation card. Nothing runs until you allow it — you can also edit it first or deny it with a reason.
type: how-to
audience: both
assets: [conversation]
capabilities: [C15, C16]
philosophy: [one-gate, you-decide]
roles: [owner, editor, member]
verified: 2026-10-24
---

Confirmation cards let Kumi prepare the work while you make the call: see exactly what will change and by how much, then run it with one click.

:::note[Before you start]
- **Who can confirm**: the person who started the conversation. Viewers can't handle confirmations.
- **Writing back to ad platforms** (pausing campaigns, changing budgets) needs a paid plan and a connection with write access turned on. See [Connect Meta ads](/en/data/meta/).
:::

## When you'll see a confirmation card

Reading data never interrupts you. These always start with a confirmation card:

- Changes to outside systems: pausing or resuming campaigns, changing daily budgets, sending email, calling integration or MCP tools that write.
- Changes to shared team settings: ontology changes (new metrics, definitions, segments) and team memory.
- Creating automations and automated rules: the card says when it runs, what it does and who gets the results.
- The first time a skill's script receives environment variables.

## The fastest way: say it in a conversation

> Pause every campaign with a ROAS below 1 last week.

Kumi finds the matching campaigns and shows **one** card listing their names and the last digits of their IDs; campaigns that are already paused are skipped, with the reason. Choose **Allow** once and Kumi runs them one by one, then tells you how many succeeded and which didn't.

## Steps

1. The card starts with **Approval needed:** and the action. Check the scope and the preview of what will be sent.

   ![The confirmation card for a new automated rule: when it checks, the condition and who gets notified](/screenshots/en/rule-confirm.webp)

2. Choose one:
   - **Allow**: run it as shown (for automations and automated rules, this button is **Start**).
   - **Edit**: opens the fields you can change (for example, a 10% cut instead of 20%). Then choose **Edit and run**.
   - **Deny**: you can add a reason under **Add a reason**. Kumi sees it and tries a different approach.
3. The card shows when it expires. After that it changes to "Confirmation expired: … didn't run" and nothing changes. Choose **Submit again** if you still need it.

Anything still waiting adds **Waiting for you** to the sidebar, and the input box shows **Waiting for you to confirm**. Leaving the page doesn't lose it.

## Stop being asked for the same kind of action

Tick **Run "X" automatically from now on** on the card, and similar actions that **you** start won't ask again. This applies only to your own conversations. You can switch it back any time with **Ask again** under **Workspace settings → Personalization → Actions that run automatically**.

To choose how a whole conversation confirms things, use **Message settings** in the input box: **Always ask**, **Ask for important actions** or **Auto-run**. The owner sets the default and the loosest mode allowed under **Workspace settings → Kumi assistant → Permissions & execution**.

## How to undo

- **Platform actions that already ran** aren't reversed automatically. To revert, say "resume the campaigns you just paused" — Kumi shows another confirmation card.
- **Ontology changes**: open an older version in the ontology's version history and ask Kumi to change it back. Publishing still needs confirmation.
- **Layout changes** (sidebar, home "Today"): choose **Undo** in the notice right after confirming, or say "undo my last layout change".
- **Automatic actions**: choose **Ask again** under **Personalization → Actions that run automatically**. It takes effect right away.

## FAQ

<details>
<summary>I chose "Allow" and was asked to upgrade the plan.</summary>

The Free plan doesn't include writing back to ad platforms. The card keeps waiting: once the owner upgrades, choose **Allow** again. Other roles see a note that the workspace owner has been notified.
</details>

<details>
<summary>Kumi says a platform "is read-only for now".</summary>

Connections are read-only by default. A **Turn on write access** button appears under the answer; choose it and Kumi adds the write actions to that connection in the conversation. Saving them also needs your confirmation.
</details>

<details>
<summary>The card says the last run's result is unknown.</summary>

The service was interrupted while the action was running, so it may already have taken effect. Check the platform first; if it still needs to run, choose **Run again**.
</details>

## Related articles

- [How Kumi works: ask → calculate → confirm → act](/en/philosophy/everything-is-an-asset/)
- [Create an automated rule in one sentence](/en/today/rules/)
- [Invite members and set roles](/en/team/invite-roles/)
