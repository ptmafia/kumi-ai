---
title: Out of credits, hit a plan limit, not enough seats
description: What to do when credits run out, your plan doesn't include a feature or model tier, there aren't enough Editor seats, payment is overdue, Kumi models are paused, automation runs are used up, or calls are too frequent.
type: troubleshooting
audience: both
assets: [ontology, automation, connection, app, model]
capabilities: [O23, R07, D11, P09, T03, T05, T09, T11, X06, X07, X09]
philosophy: [one-gate]
verified: 2026-10-25@fff2ba85
---

This page covers problems where you're "blocked by the plan or a quota": credits are used up, the plan doesn't include a feature, apps or scenario ontologies hit their limit, there aren't enough Editor seats, payment is overdue, Kumi models are paused, today's automation runs are used up, or an external system calls too often. These limits are all checked up front, and when you're blocked you see a sentence stating the reason and the next step, rather than failing halfway through (see [Everything with consequences goes through the same gate](/en/philosophy/one-gate/)).

Check these 3 things first:

1. **Are you the owner**: only owners can upgrade, buy credits and add seats. When others are blocked, they see "Notified the workspace owner", and the owner receives an in-app notification (once per 24 hours for the same reason).
2. **Look at "Plans & billing"**: the owner goes to **Workspace settings → Plans & billing** to see the current plan, available credits, Editor seats, and whether there's "Payment overdue".
3. **Tell credits apart from features**: running out of credits only affects Kumi models and the execution service; when the plan doesn't include a feature, buying credits won't help and you need to upgrade. For a comparison of what each plan includes, see [Plans, credits, seats and billing](/en/account/plans-billing/).

## You've used all credits for this month. New questions can't be sent for now

A line above the conversation message box says "This period's credits are used up. Kumi models won't take new questions until 2026-11-16; dashboards, data and conversations on your own API key keep working." (the date is the end of your credit period; during a trial, the end of the trial; with an overdue payment there's no date); owners see **Buy credits** and **Upgrade** next to it, others see "The owner has been notified".

**Why it happens**: this period's plan-included credits and purchased credits are all used up. New runs using Kumi models won't start; an answer being written first borrows some credits to finish (at most 10% of monthly credits, at least 200), and when the borrowed amount is also used up, this turn writes a summary first and then stops. Borrowed credits aren't charged: credits you buy this period cover them first, and the rest is forgiven when the new period starts. Nothing is charged automatically and there are no overage fees. The **When credits run out** block on "Plans & billing" lists what pauses and what keeps working.

**What to do**:

1. The owner clicks **Buy credits** and pays for 10,000 or 100,000 credits (Free has to upgrade first).
2. Or click **Upgrade** to switch to a higher plan; upgrades take effect immediately, and this month's credit difference is topped up by remaining days.
3. For tasks you don't want to spend credits on, switch to a model with your own API key. See [Model connections](/en/team/model-connections/).

**Know earlier next time**: **This period's forecast** on "Plans & billing" estimates this period's usage from the last 7 days; when credits are expected to run out before the period ends within a week, owners get an in-app alert and an email, and editors get an in-app alert.

**If it still doesn't work**: see who's using up credits by source under **Workspace settings → Usage**; see [Usage](/en/account/usage/). Trials registered with a personal email also have a limit of 500 credits per day, with the message "Trials started with a personal email address can use up to 500 credits of Kumi models a day, and today's are used up. Continue tomorrow or upgrade your plan"; continue tomorrow, or upgrade.

One line for agents: HTTP 402 `credits_exhausted`.

## You've used all credits for this month, so the execution service is paused

Running code, processing files and building apps return "You've used all credits for this month, so the execution service is paused. Buy credits or upgrade your plan to continue"; running a preview of an asset brings up an upgrade dialog.

**Why it happens**: the execution service is charged by the minutes it's awake (1 credit per minute), even with models using your own API key. When credits run out, only the execution service is blocked, not the conversation: Kumi can still answer, it just can't run code.

**What to do**:

1. The owner buys credits or upgrades.
2. Go back to the conversation and have Kumi continue.

**If it still doesn't work**: execution service minutes are in the "Execution service (minutes)" row in "Usage". Save output you want to keep from the conversation to the Library promptly; temporary files in the environment are cleared after the conversation has been idle for a while.

One line for agents: HTTP 402 `credits_exhausted` (execution service).

## The Free plan allows up to 2 apps. Existing apps keep working; upgrade to create more

Blocked when creating an app, scenario ontology, automated rule or API key, or starting an evaluation, with messages such as "The {plan} plan allows up to N apps", "The {plan} plan allows up to N scenario ontologies", "The {plan} plan allows N automated rules", "The {plan} plan doesn't include API keys. Upgrade to create one", "The {plan} plan doesn't include evals", "Automated rules on the {plan} plan can't ask an agent to analyze", "The {plan} plan can't change ad platform settings through integrations".

**Why it happens**: this item goes beyond what the current plan includes. Existing content keeps working as usual; you just can't create more. After downgrading or when a trial ends, the current plan card in "Plans & billing" lists each item, for example "Apps 7 / 5: you can't create more, existing ones keep working".

**What to do**:

1. The owner chooses a plan in the upgrade dialog that appears; the dialog highlights the suggested tier.
2. Without upgrading, delete or disable apps, scenario ontologies and automated rules you don't use to free up slots (items in Trash don't count).
3. When ontology objects, relationships, app data table rows or app data capacity hit the limit, likewise upgrade or clean up.

**If it still doesn't work**: for each plan's limits, see "What plans include" in [Plans, credits, seats and billing](/en/account/plans-billing/); for machine-readable entitlements, see [Limits and quotas](/en/dev/ref/limits/).

One line for agents: HTTP 402 `plan_required`; `details.feature` is the entitlement name (such as `apps`, `ontologyScenarios`, `rules`, `apiKeys`, `writeActions`), and `details.plan` is the suggested plan.

## The Free plan doesn't include Premium Kumi models. Pick another model, or upgrade your plan

When choosing a model, some tiers are grayed out and say "Available on Starter"; or at run time it says "The {plan} plan doesn't include {tier} Kumi models".

**Why it happens**: Free can only use the Economy tier of Kumi models; trials registered with a personal email only include Economy and Standard.

**What to do**:

1. Switch to a model in an available tier: choose it under **Default model** in ["Kumi assistant" settings](/en/team/kumi-settings/) or in an agent's model setting.
2. Or ask the owner to upgrade to Starter or above.
3. Or connect a model with your own API key, which isn't limited by tier.

**If it still doesn't work**: when the model an agent chose has been deleted or is unavailable, switch to another connection on the "Basics" tab of the agent edit page.

One line for agents: HTTP 402 `plan_required`, `details.feature: "model_tier"`.

## All editor seats are in use (3 / 3). Add a seat to add another editor

Blocked when inviting an Editor, promoting a Member to Editor or Owner, or transferring ownership to a Member; or on Free, "The Free plan allows up to 1 editors (including owners). Upgrade to add editors" or "The Free plan allows up to 5 members and viewers".

**Why it happens**: Owners and Editors take Editor seats, and the seats are full; Free can't buy extra seats, and Members and Viewers together are capped at 5.

**What to do**:

1. For workspaces paying automatically by card with an active subscription, the dialog "Add 1 editor seat(s)?" appears directly, stating how much is charged for the rest of this period by remaining days and the new monthly total. Click **Confirm and pay**, and the operation you were doing completes automatically.
2. Free: upgrade the plan.
3. Without adding seats: change an Editor who no longer builds to Member to free up a seat.
4. It says "You've scheduled 5 editor seats from 2026-11-16. To add editors, first undo the reduction in Plans & billing": the owner scheduled fewer extra seats for next period, so editors can only be added up to that number. To add more, click **Undo reduction** under **Plans & billing → Editor seats**.

**If it still doesn't work**: for Japanese 請求書 (bank transfer) payment or other cases where seats can't be added yourself, it says "All editor seats are in use (…). Contact us to add seats"; contact your Kumi representative. For bank-transfer plans, contact Kumi to reduce seats too. See [Change roles, remove members and hand over, transfer ownership](/en/team/members-manage/).

One line for agents: HTTP 402 `seat_required` (seats can be added yourself when `details.previewable` is true); on Free it's `plan_required`, with `details.feature: "editorSeatsIncluded"` or `"membersMax"`; with a seat reduction scheduled it's HTTP 409.

## Empty extra seats still cost money, and "Reduce seats" won't go lower

**Why this happens**: extra editor seats are billed every month even when empty. To reduce them, you need to pay automatically by card with an active subscription, stay at or above the seats included in the plan, stay at or above your current editor count (including owners and pending editor invites), and have no plan change scheduled.

**What to do**:

1. Go to **Plans & billing → Editor seats**, click **Reduce seats** and pick next period's seat count. The dialog says when it takes effect, the new monthly total, and that this period isn't refunded.
2. No **Reduce seats** button and it says "All extra seats are in use": first change people who don't need to build to Member or Viewer in **Members** (they don't use seats), then come back.
3. It says "Switching to … on …: you can change seats after that": reduce after the plan change takes effect.
4. Changed your mind: click **Undo reduction** before that date to keep your seats at the current price.

**If it still doesn't work**: for bank-transfer plans, contact your Kumi representative.

One line for agents: `POST /api/billing/seats/reduce` (`{ seats }`) and `POST /api/billing/seats/reduce/undo`, owner sign-in only.

## Your invoice is more than 14 days overdue, so Kumi models are paused. They resume once payment arrives

The owner sees "Payment overdue" in "Plans & billing"; using Kumi models says "Your invoice is more than 14 days overdue, so Kumi models are paused. They resume once payment arrives; models with your own API key keep working".

**Why it happens**: the card renewal didn't go through, or a bank transfer hasn't arrived by its due date. After 14 days overdue, only Kumi models are paused (models with your own API key keep working, and the execution service isn't affected); after 30 days, it switches to Free.

**What to do**:

1. Card: click the main button **Update payment method** and switch to a card that can be charged.
2. Bank transfer: click **View payment instructions** and transfer using the account and reference code shown; once it arrives, Kumi usually confirms within 1–3 business days.
3. It resumes automatically after payment.
4. Don't want to continue: click **Cancel plan** on the current plan card (Enterprise and client workspaces follow their contract; contact your Kumi representative). Once you confirm, the workspace switches to Free right away and you won't be charged again (a failed card payment isn't retried automatically; for bank transfers the unpaid payment notice is voided). Earlier payments aren't refunded and all data stays; Kumi models resume within Free's credits. This can't be undone, but you can upgrade again any time.

**If it still doesn't work**: if it has already switched to Free, choose a plan again after paying; for bank transfers, contact your Kumi representative to check.

One line for agents: HTTP 402 `payment_overdue`.

## Kumi models are paused. Contact us to resume them

Using Kumi models says "Kumi models are paused. Contact us to resume them; models with your own API key keep working".

**Why it happens**: Kumi detected unusual usage (for example usage in the last hour suddenly jumping to more than ten times normal), or received a payment dispute, and paused Kumi models automatically to keep credits from being used up by accident.

**What to do**:

1. Investigate first: in "Usage", look by member and source at what has been calling heavily recently, such as automations, API keys or external AI clients.
2. Once you've dealt with the cause, contact Kumi to resume. Upgrading or buying credits won't fix this one.
3. In the meantime, you can use models with your own API key.

**If it still doesn't work**: filter the audit log by the action "Paused Kumi models" to see when it was paused, and give that to Kumi too.

One line for agents: HTTP 402 `models_paused`.

## Today's automation runs are used up, so it didn't run this time

An automation's run records and notifications say "Today's automation runs are used up (50 per workspace per day), so it didn't run this time"; or "Not enough credits, so it didn't run this time. Once credits are topped up, it runs at the next scheduled time".

**Why it happens**: each workspace can run automations at most 50 times a day, including manual "Run now"; "a day" follows the automation's time zone. Each workspace can have at most 100 scheduled automations (automated rules are counted separately by plan). When credits are short, the automation also skips this run.

**What to do**:

1. Merge similar automations, or change "hourly" to "daily".
2. For credit shortages, buy credits or upgrade, and it runs as usual at the next scheduled time.
3. It runs as usual tomorrow at its scheduled time; this missed run isn't made up.

**If it still doesn't work**: see [Automations didn't run, rules didn't alert, or got paused](/en/troubleshoot/automations/) and [Manage automations](/en/today/manage-automations/).

One line for agents: automation run skip reason `quota` or `credits`.

## This API key is limited to 60 requests per minute. Try again later

An external system calling Kumi with an API key gets "This API key is limited to 60 requests per minute. Try again later"; in an external AI client, Kumi's tools return "This connection allows at most 120 requests per minute; try again later" or "This connection can fetch data at most 60 times per minute; try again later".

**Why it happens**: to protect the workspace, every API key and every external client connection has a call rate limit; external clients are also limited in how many runs and writes they can start per hour.

**What to do**:

1. Lower the call rate, and retry with exponential backoff after failures instead of repeating the request immediately.
2. Don't split data you can fetch in one go into many small requests.
3. Creating API keys itself requires Pro or above; Starter says "The Starter plan doesn't include API keys. Upgrade to create one".

**If it still doesn't work**: for the full rate limits, see [Limits and quotas](/en/dev/ref/limits/); for how to call, see [Call Kumi with an API key](/en/dev/api-guide/).

One line for agents: API key over the limit returns HTTP 429; MCP over the limit returns a tool error (not HTTP 429).

## Related articles

- [Plans, credits, seats and billing](/en/account/plans-billing/)
- [Usage: broken down by source, member, assistant and model](/en/account/usage/)
- [Error codes and limits](/en/dev/ref/errors/)
- [Find by symptom](/en/troubleshoot/)
