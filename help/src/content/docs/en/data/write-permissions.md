---
title: "Turn on write access: let Kumi pause ads and adjust budgets"
description: Once write access is turned on for a Meta or Google Ads connection, Kumi can prepare pausing or resuming campaigns or adjusting daily budgets for you, and nothing runs until you allow it on a confirmation card, every time.
type: how-to
audience: human
assets: [connection, ontology]
capabilities: [D11]
philosophy: [one-gate, you-decide]
roles: [owner, editor]
plans: [starter, pro, enterprise]
verified: 2026-10-25@fff2ba85
---

Turning on write access adds the ability to "change" things to an ad platform connection that can already read: pause campaigns, resume campaigns, adjust daily budgets. Once it's on, when the ad lead at "Kumi Demo" says "Pause every campaign whose ROAS has been below 1.5 for 3 days in a row", Kumi finds 3 campaigns and shows one confirmation card listing each, such as "Pause "Silver-Gray Runner · Retargeting"". The ad lead unticks one of them and clicks **Allow**. Kumi calls Meta for each ticked campaign in turn (with no retries) and reports back that 2 succeeded. Until allow is clicked, nothing in Meta changes.

Read and write are separate because changing ads has real consequences: how much money gets spent, which campaigns keep running. Kumi's approach is that [everything with consequences goes through the same gate](/en/philosophy/one-gate/): connections are read-only by default; turning on write access itself needs your confirmation once; and every actual change after that needs you to see on a confirmation card what changes and to what, and then allow it. The confirmation card does the preparation for you (finding the items, calculating new budgets, checking preconditions), and you make only the one decision Kumi shouldn't make for you. That's [people only handle checkpoints and confirmation](/en/philosophy/you-decide/). Turning on write access also doesn't let automated rules quietly change the platform: these three ad actions aren't allowed to run automatically in automated rules by default, so when a rule fires it can only be "prepared for you to confirm".

:::note[Before you start]
- **Who can turn it on**: Owners and Editors (who can modify this integration). For Meta, the new token has to be entered by the owner.
- **Who can run it**: people who can edit this ontology. Without edit access, the confirmation card says "You don't have edit access to the ontology, so you can't run the action "…"."
- **Plans**: writing back to ad platforms requires Starter, Pro or Enterprise. On Free, clicking **Allow** brings up an upgrade note ("The Free plan can't change ad platform settings through integrations. Upgrade to use it"), and the confirmation card stays.
- **Supported platforms**: Meta Ads, Google Ads. Shopify, GA4 and Ptengine connections are read-only.
:::

## The fastest way: tell Kumi in one sentence

> Pause the "Autumn Clearance" campaign.

> Pause every Meta campaign whose ROAS has been below 1.5 for 3 days in a row. Let me confirm first.

> Change the daily budget of "Silver-Gray Runner · New arrival" from 800 to 1,200.

> Turn on write access for "Meta Ads".

While the connection is still read-only, Kumi doesn't pretend it's ready. It says honestly in the answer that it can only read for now, and a fixed line appears under the answer:

> "Meta Ads" is read-only for now, so this can't be done yet: pause campaigns　**Turn on write access**

<!-- shot: write-gap-bar | The line under an answer, ""Meta Ads" is read-only for now, so this can't be done yet: pause campaigns", with the "Turn on write access" button -->

## What Kumi does and what you do

| Kumi does | You do |
|---|---|
| Notices the connection is read-only and offers **Turn on write access** under the answer | Click it |
| In the same conversation, adds the standard write actions to the connection and shows a confirmation card "Update existing integration "Meta Ads"", stating "Adds actions: …" | Check which actions are added and click **Allow** |
| Explains whether the platform side needs more permissions | Meta: generate a new token with `ads_management` and enter it on the connection page |
| Each time something needs changing, finds the items, checks preconditions, calculates the new values and shows a confirmation card | Read the card and choose **Allow**, **Edit and run**, or **Deny** |
| Calls the platform once per item, never retries, and tells you how many succeeded, which didn't, and why | When the result is unknown, check in the platform's console |

## Turn it on step by step

1. **Say what you want to change**, or click **Turn on write access** under the answer. The button says on your behalf "Turn on write access for "Meta Ads" so this can be done: pause campaigns".
2. **Confirm adding the write actions.** The confirmation card is titled "Update existing integration "Meta Ads"", lists "Adds actions: change campaign status, change campaign daily budget" (for Google Ads, "change campaign status, change campaign budget"), and states "This integration is published: agents and apps using it switch to the new definition as soon as it's saved". Click **Allow**.
3. **Add platform permissions** (Meta only). In Meta Business Manager, generate a new token for the system user with `ads_management` added, and enter it on the connection page to replace the old one. Google Ads uses the same `adwords` scope for reading and writing, so you don't need to authorize again.
4. **Say what you want to change again.** This time Kumi shows a confirmation card for running it.

## What's on the confirmation card

The run confirmation card spells out:

- **What changes**: which platform and which campaigns. Changing several at once shows a single card, and you can untick some of them.
- **What it changes to**: pause / resume; or "Current daily budget" and "New daily budget" side by side.
- **Preconditions**: only campaigns not yet paused can be paused, and only paused ones can be resumed; only campaigns using "campaign budget" have a daily budget to adjust. Anything that doesn't qualify is skipped with the reason stated.
- **Expiry**: "Expires at {time} if not handled; nothing will run". After it expires it says "Expired; nothing was run", and you can start it again.
- **Buttons**: **Allow**, **Edit directly** (after editing, the button changes to **Edit and run**), **No, change it to…** (say in a sentence what to change; this card won't run and Kumi prepares a new one), **Deny**.

Changes these three ad actions make to the platform **always need a person to confirm**: even with the conversation set to "Auto-run" the card still appears, these cards have no "run automatically" option, and automated rules can only prepare the change and wait for a person to confirm.

## What each action means

| Action | What it does on the platform | When it can run | How to undo |
|---|---|---|---|
| **Pause campaign** | Sets the campaign status to paused; it stops spending once paused | The campaign isn't already paused | Use **Resume campaign** |
| **Resume campaign** | Resumes delivery of a paused campaign | The campaign is paused | Use **Pause campaign** |
| **Adjust daily budget** | Changes the most a campaign can spend per day (in the account currency, 1 to 10,000,000) | The campaign has a campaign-level daily budget | Adjust it back to the original amount; the confirmation card shows the original value |

Deleting and archiving campaigns aren't among these actions, because deletion can't be undone.

## What you'll see when it's done

- Success: the answer tells you how many were changed, and the campaign status or budget on the platform changes accordingly. The next time Kumi fetches data, the platform is the source of truth.
- Partly unsuccessful: what succeeded, what wasn't handled, and why are listed separately.
- Featured-product stock and rule alerts in "Today" on Home may come with a **Prepare to pause** button; clicking it brings up this confirmation card.

## Common situations and limits

- **Platform writes are never retried automatically.** On a timeout, connection failure or platform error, Kumi writes "Result unknown: the platform did not confirm, so it is unclear whether the change was applied. Check on the platform and do not repeat the action".
- **If the same action ran on the same campaign within 10 minutes with an unknown result**, Kumi warns first: "The same action ran on "…" in the last 10 minutes and its result is unknown. Check in … first and only run it again if nothing changed".
- **Google Ads budgets may be shared by several campaigns**: changing a shared budget also changes the other campaigns.
- **Platforms limit how often budgets can be changed**: when you see ""Meta Ads" is rate limiting requests (HTTP 429). Nothing was changed. Try again later", wait a while.
- **Automated rules don't run these three actions automatically**: when a rule fires it can only prepare them and wait for your confirmation (valid for 24 hours). See [After a rule fires](/en/today/rule-responses/).
- **Every write is recorded in the audit log**: the owner can see who changed what and when. See [Audit log, data and storage, deleting a workspace](/en/team/audit-data/).

## Common questions

<details>
<summary>I clicked allow and got ""…" rejected this change (HTTP 403). The credentials may have expired or lack permission to change ads"?</summary>

The Meta token still only has `ads_read`. Generate a new token with `ads_management`, replace it on the connection page, and start again.
</details>

<details>
<summary>The message says "The "…" integration is still a draft. Publish it before making changes"?</summary>

This integration hasn't been published yet. Open it under **Connections → Integrations** and click **Publish**.
</details>

<details>
<summary>The message says ""…" didn't accept this change (HTTP 400)"?</summary>

The platform rejected the parameters, for example the budget is below the platform's minimum, or the campaign has been deleted. Adjust according to the platform reason appended after it, then start again.
</details>

<details>
<summary>Can a rule pause automatically when ROAS is too low, without my confirmation?</summary>

No. These three ad actions in the data pack aren't marked "Can run automatically in automated rules", so a rule can only prepare them and wait for your confirmation.
</details>

<details>
<summary>Once write access is on, will Kumi change things on its own?</summary>

No. Write access only makes the connection "able to change"; every change needs you to allow it on a confirmation card. Changes that external AI clients start through Kumi likewise only create a confirmation request, which they can't approve themselves.
</details>

For more symptoms, see [Expired confirmation cards, stalled runs, unknown results, queues](/en/troubleshoot/confirm-runs/).

## Related articles

- [Confirmation cards: when Kumi asks you to confirm, how to edit, how to undo](/en/ask/confirm-cards/)
- [Pause underperforming campaigns and adjust budgets](/en/scenarios/pause-and-budget/)
- [Connect Meta Ads](/en/data/meta/)
- [Connect Google Ads](/en/data/google-ads/)
