---
title: Plans, credits, seats and billing
description: What Kumi plans include, prices (USD / JPY), how credits are charged and what happens when they run out, how Editor seats work, and upgrading, yearly billing, canceling, payment methods, billing details, invoices and Japanese 請求書 (invoice) payment.
type: how-to
audience: human
assets: [conversation, ontology, app, automation, model]
capabilities: [C20, O23, P09, T11, T12]
philosophy: [everything-is-an-asset, one-gate]
roles: [owner]
plans: [free, starter, pro, enterprise]
verified: 2026-10-25@fff2ba85
---

Kumi bills by "workspace plan + Editor seats + monthly credits". The plan decides which features you can use and how many things you can create (apps, scenario ontologies, automated rules…); Editor seats are the number of people who can build; credits are usage of Kumi models and the execution service. For example, a 5-person ads team picks Pro: 2 Editors build the ontology and dashboards, and 3 Members ask for numbers every day without taking seats. They get 40,000 credits a month; an everyday question on the Economy model takes about 6 credits, and a quarterly review on the Premium tier about 60.

Why bill this way? Everything you build in Kumi is an asset that stays and gets reused (see [Everything is an asset](/en/philosophy/everything-is-an-asset/)): the people who build assets (Editors) are billed by seat, and the people who use them (Members, Viewers) are unlimited. What really varies with use is the model and execution service, so that's billed in credits. By the end of this page you'll understand every item on the "Plans & billing" page, and know what to do when credits run out, or when you want to upgrade, pay yearly, or pay by Japanese 請求書 (invoice).

:::note[Before you start]
- **Who can manage it**: only owners can open **Workspace settings → Plans & billing** to upgrade, change plans, buy credits, add or reduce seats, cancel, change the payment method and billing details, and view invoices. Others only see their own usage under **Workspace settings → Usage**.
- **The row in the account menu**: below the workspace name, a row shows the plan status (for example "Pro trial · 9 days left", "Starter · Payment overdue"). Owners go to "Plans & billing" when they click it; others go to "Usage".
- **The page is authoritative for prices**: below are current prices. When Kumi changes prices, existing subscriptions keep the price they signed up at until renewal.
:::

## Three things to read first on "Plans & billing"

The page answers three questions from top to bottom, each written for your workspace's actual situation:

1. **What you pay and what you get** (the **Current plan** block): next to the plan name is the monthly total, "Pro $569 / month", then "Monthly · Next payment 2026-11-16 · $569 (excl. tax)". If you have extra editor seats, the next line breaks it down — "Plan $499 + extra editor seats ×2 $70" — followed by the cancellation rule. **This plan includes** lists monthly credits, editors, members and viewers, apps, and model tiers; click **See all** to expand the full entitlement table (including anything a platform admin adjusted for you).
2. **Will you run over this month** (**This period's forecast** in the **Credits** block): "At your pace over the last 7 days, this period will use about 35,000 credits, leaving about 4,700 when it ends on 2026-11-16." When credits would run out early, it switches to a warning color and says when and by how much: "At your pace over the last 7 days, credits run out in about 3 days (2026-10-28), 20 days before the period ends. You'd need about 79,000 more to reach 2026-11-16." It then names the biggest source and offers **Buy credits**, **Change plan** (or **Upgrade**) and **View usage**. Below, each source's share of this period's forecast is shown (conversations, automated rules, the execution service…, up to 4 rows, the rest grouped as "N others"), so you can see at a glance what's using credits. How credits convert (roughly how many one analysis takes) is under **How credits are counted**. Workspaces younger than 7 days use their actual age; under 3 days it adds "(early estimate, based on little data)"; with no recent usage it says no forecast is possible yet.
3. **What happens if you run over** (the **When credits run out** block, always shown): what pauses, what keeps working, that nothing is charged automatically, and how to continue. When credits have already run out, this block is highlighted and titled "Credits used up · Resumes automatically on 2026-11-16", followed by "At your pace over the last 7 days, you'd need about 89,000 credits to reach 2026-11-16." and the **Buy credits** and **Change plan** (or **Upgrade**) buttons.

<!-- shot: billing-three | "Plans & billing": current plan (total and breakdown, cancellation rule, this plan includes), credits with this period's forecast by source, when credits run out -->

## What plans include

| | Free | Starter | Pro | Enterprise |
|---|---|---|---|---|
| Monthly credits | 500 | 10,000 | 40,000 | 200,000 |
| Editor seats included (including the owner) | 1, can't buy more | 2 | 5 | 15 |
| Members and Viewers | Up to 5 | Unlimited | Unlimited | Unlimited |
| Kumi model tiers available | Economy | All | All | All |
| Apps | 2 | 5 | 20 | Unlimited |
| App data capacity | 5 MB | 20 MB | 100 MB | 100 MB |
| Max rows per app data table | 10,000 | 50,000 | 200,000 | 200,000 |
| Scenario ontologies (the shared ontology doesn't count) | 1 | 3 | Unlimited | Unlimited |
| Ontology object / relationship limits | 50,000 / 100,000 | 500,000 / 1,000,000 | 2,000,000 / 4,000,000 | 2,000,000 / 4,000,000 |
| Automated rules | 3 | 10 | 50 | Unlimited |
| Automated rule checks per day | 100 | 300 | 1,500 | 5,000 |
| Automated rules asking an agent to analyze | — | 20 a day | 50 a day | 200 a day |
| Changing ad platform settings through integrations (pause, adjust budget) | — | ✓ | ✓ | ✓ |
| Agent evaluation | — | ✓ | ✓ | ✓ |
| API keys (open API: your own systems call agents directly) | — | — | ✓ | ✓ |

After downgrading or when a trial ends, existing content beyond the limits keeps working as usual; you just can't create more. The current plan card in "Plans & billing" lists each item, for example "Apps 7 / 5: you can't create more, existing ones keep working".

## Prices

Prices exclude tax. Yen prices have 10% consumption tax added at payment.

| | Monthly (USD) | Yearly (USD) | Monthly (JPY) | Yearly (JPY) |
|---|---|---|---|---|
| Starter | $159 / month | $1,548 / year (about $129 / month) | ¥24,800 / month | ¥237,600 / year (about ¥19,800 / month) |
| Pro | $499 / month | $5,028 / year (about $419 / month) | ¥79,800 / month | ¥777,600 / year (about ¥64,800 / month) |
| Extra Editor seats | $35 / month each | Billed for 12 months | ¥4,980 / month each | Billed for 12 months |
| Enterprise | Contact us | — | From ¥300,000 / month, annual contract | — |

| Credit pack | USD | JPY | Valid for |
|---|---|---|---|
| 10,000 credits | $65 | ¥9,800 | 12 months |
| 100,000 credits | $580 | ¥88,000 | 12 months |

**Currency**: the Japanese interface defaults to yen, other interfaces to US dollars. Before your first payment, you can switch currency in the upgrade dialog; after paying once, it's fixed to that currency.

## How credits are charged

- **Kumi models**: provided by Kumi, billed in credits, with no API key to fill in. An analysis takes about 6 credits on Economy, about 21 on Standard, about 60 on Premium, about 110 on Flagship; a complex task that queries a lot of data and runs many steps can take several hundred at once. Credits are charged by actual usage, not per question.
- **Execution service (minutes)**: when Kumi and agents run code, process files, build apps or run skill scripts, it's charged by the minutes the environment is awake, 1 credit per minute. This applies even with models using your own API key.
- **Bring your own API key**: connect your company's own model account under **Workspace settings → Model connections**, and those model calls don't use credits.
- **Order of use**: plan-included credits first, then purchased ones (those expiring soonest first).
- **Cycle**: plan-included credits are reissued every cycle and don't roll over; purchased ones are valid for 12 months.

## What Kumi does and what you do

| Kumi does | You (the owner) do |
|---|---|
| Checks credits and plan tier before every run; when credits run short in the middle of writing an answer, borrows a little to finish at no charge | Choose the plan and billing cycle |
| Forecasts this period's usage from the last 7 days; when credits are expected to run out before the period ends within a week, alerts owners early (in-app + email) and editors (in-app, opening Usage); notifies you at 80% and 100%, and emails when credits and the borrowing buffer run out | After an alert, buy credits, upgrade, or adjust usage with your editors |
| Notifies you when a member is blocked by the plan or credits (once per 24 hours for the same reason) | Handle members' upgrade requests |
| Upgrades take effect immediately, with the difference prorated by remaining days; downgrades take effect at the end of the cycle | Confirm the amount for a plan change |
| Writes every plan change, seat change, credit purchase and cancellation to the audit log | Maintain billing details and download invoices |

## Upgrade or change plan step by step

1. Go to **Workspace settings → Plans & billing**. The **Current plan** card is at the top.
2. Click the main button: **Upgrade** on Free or during a trial, **Change plan** on Starter or Pro.
3. On the dialog's **Plan** tab, choose **Monthly** or **Yearly**; before your first payment, you can switch currency.
4. Click **Select** in the Starter or Pro column; for Enterprise, click **Contact us** (sends an email) or contact your Kumi representative.
5. Your first payment takes you to a payment page to enter a card; when a payment method already exists, the confirmation dialog states roughly how much is charged today and how much each month or year after that. Click **Confirm change**.
6. When payment completes and you return to the page, the top row says "Upgraded to Pro". While payment is still processing it says "Processing payment…"; if it takes too long, "Payment submitted. It may take a few minutes to take effect. Refresh this page later".

<!-- shot: upgrade-dialog | The upgrade dialog: Plan / Buy credits tabs, Monthly / Yearly toggle, three columns for Starter, Pro and Enterprise -->

**When changes take effect**: upgrades take effect immediately, and credits are topped up by the new plan's difference for the remaining days of the month. Downgrades only take effect at the end of the current cycle; the confirmation dialog states the new monthly charge and how many Editors are included. Editors beyond the limit aren't removed or charged extra, but you can't add more until the number is within the limit. Switching the same plan from monthly to yearly takes effect immediately; yearly to monthly takes effect at renewal.

## Buy credits

1. In the **Credits** section of **Plans & billing**, click **Buy credits** (or the **Buy credits** tab in the upgrade dialog).
2. Choose 10,000 or 100,000 credits, click **Buy**, and complete payment.
3. Back on the page it says "Bought 10,000 credits".

Free can't buy credits; upgrade first.

## Editor seats

- Owners and Editors take seats; Members and Viewers don't. The **Editor seats** section says "Editors 3 / 5 (including owners; members and viewers don't use seats)", with **Manage members** next to it to go to the Members page.
- When promoting a Member to Editor, inviting an Editor, or transferring ownership to a Member or Viewer without enough seats, the dialog "Add 1 editor seat(s)?" appears, stating how many Editor seats you go from and to, how much is charged for the rest of this period by remaining days, and the new monthly total. Click **Confirm and pay** to take effect immediately.
- With extra seats, the line below spells out what you pay for: "Seats: 7 = 5 included + 2 extra ($35/month each). 3 currently unused." Extra seats are charged every month, even when unused.
- Adding and reducing seats yourself only works when paying automatically by card with an active subscription; otherwise you'll see "All editor seats are in use (…). Contact us to add seats". For bank-transfer plans, contact Kumi to reduce seats too.

### Reduce extra seats

When extra seats are empty, the **Editor seats** section says "You can remove unused extra seats: 2 now, saving $70 a month from 2026-11-16. This period isn't refunded." with **Reduce seats** next to it.

1. Click **Reduce seats** and pick a number under **Seats from next period** with − / + (it starts at the lowest allowed; at a limit the button greys out and keyboard focus stays put). A line below says how low you can go and why, such as "At least 5: the plan includes 5 editor seats, which can't be removed."
2. The dialog answers four questions: **When** ("Starting 2026-11-16 (your next billing period), you'll have 5 seats."), **Billing** ("From 2026-11-16 you'll pay $499 (excl. tax) a month in total, $70 less than now. This period's payment isn't refunded."), **What changes** ("Your 4 current editors aren't affected. From now on you can have up to 5 editors (1 more); to add more, undo the reduction first.") and **Can I undo this?**
3. Click **Reduce seats**. The seats section then shows "Scheduled: 5 seats from 2026-11-16, $70 less a month. This period isn't refunded. Current editors keep working; you can add up to 1 more until then." with **Undo reduction**; the current plan card's next payment uses the new amount, with "$569 this period; $499/month from 2026-11-16 (2 fewer extra seats)" below.
4. Click **Undo reduction** before that date to keep your seats at the current price.

- **Not below your editor count**: owners, editors and pending editor invites all use seats. When every extra seat is in use there's no **Reduce seats** button; it says "All extra seats are in use. To free one up, go to Members and change anyone who doesn't need to build to the Member or Viewer role (these don't use seats), then come back." followed by **Go to Members**.
- **After scheduling a reduction**: from that moment you can add editors only up to next period's seat count; beyond that you're asked to undo the reduction first.
- **With plan changes**: while a plan change is scheduled, change seats after it takes effect. If you reduced seats and then scheduled a plan change for the period end, you can't undo the reduction until the plan change takes effect (the payment platform has already set up the next period with the reduced count).
- **No prorated refund**: this period's extra-seat charges aren't refunded; the new seat count is billed from the next period.

## Payment method, billing details and invoices

| Item | Description |
|---|---|
| **Payment method** | Cards show the card brand and last four digits; click **Manage** to change the card on the payment platform. When there's none yet, it says "None yet. You'll add one when you pay for a plan"; for Japanese 請求書 payment it says "Bank transfer" |
| **Billing details** | Click **Edit** to fill in: Company name (required), Tax ID, address, phone, bank, bank account number, and the email to receive invoices |
| **Invoices** | Lists date, item (such as "Pro · Monthly", "10,000 credits", "Editor seats"), amount, status (Unpaid / Paid / Void / Uncollectible) and tax invoice (the number when issued); click **View** to open |

<!-- shot: billing | "Workspace settings → Plans & billing": current plan, credits, Editor seats, payment method and billing details, invoices -->

## Pay by Japanese 請求書 (bank transfer)

For contract customers among Japanese companies, Kumi can collect payment by 請求書 (invoice) instead of card:

1. Contact your Kumi representative to sign a contract. Once Kumi registers it, **Payment method** shows "Bank transfer", and an unpaid set of payment instructions appears in invoices.
2. Click **View** in invoices to open **Payment instructions**: payee account name, bank, account number, amount, reference code (transfer note), payment deadline (14 days by default), item, payer, and Kumi's registration number. You can click **Print**.
3. Enter the reference code in the transfer note when you pay. Once it arrives (usually 1–3 business days), Kumi confirms it and this period's credits are issued.
4. 7 days before expiry, the next period's payment instructions are generated in "Plans & billing". This method doesn't renew automatically; to change plans, contact Kumi.

## Trials, cancellation and overdue payment

- **Pro trial**: when creating a workspace, if neither this email nor this company email domain has had a trial before, a 14-day Pro trial with 2,000 credits starts automatically, with no payment method required. Trials registered with a personal email (common free email services) only include the Economy and Standard tiers, with at most 500 credits used per day. You're reminded 3 days before it ends; at the end it switches to Free automatically with no charge, and all data is kept. Choosing a plan during the trial ends the trial immediately and starts billing from today; credits left from the trial are forfeited, while purchased credits aren't affected.
- **Cancel anytime**: monthly and yearly plans can both be canceled at any time with **Cancel plan** in **Current plan**; the dialog spells out when it takes effect, the money, what changes and whether you can undo it. You keep the plan until the end of the current period (this month's period for monthly, this year for yearly); after that it doesn't renew and switches to Free. The period already paid isn't refunded, and yearly plans aren't refunded by month. Existing editors, apps and data are kept and keep working, but you can't add beyond Free's limits; credits you've bought remain usable for 12 months. Before the end date, you can click **Renew plan**. This rule is always shown on the current plan card and at the bottom of the upgrade dialog, so you see it before you buy.
- **Bank transfer**: never renews automatically. Payment instructions for the next period appear in "Plans & billing" 7 days before the end date; if you don't renew, there's nothing to pay.
- **Enterprise and client workspaces**: contract plans; renewal and cancellation follow your contract. Contact your Kumi representative.
- **Overdue payment**: when a card renewal fails, it says "The renewal payment didn't go through. Update your payment method", with the main button **Update payment method**; when a bank transfer isn't paid by the deadline, it says "Your plan has ended and payment hasn't arrived yet", with the main button **View payment instructions**. After 14 days overdue, only Kumi models are paused (models with your own API key keep working, and the execution service isn't affected); after 30 days, it switches to Free.
- **Cancel while overdue**: while a payment is overdue the card also says "Don't want to continue? You can also cancel: the workspace switches to Free right away, you won't be charged again, and all data stays." with **Cancel plan**. The dialog "Cancel and switch to Free now?" says: when models are already paused, the first row is **Kumi models** (they resume as soon as you confirm, within Free's limits); **When** — now; **Billing** — your card won't be charged again and the failed payment won't be retried; it stays in your invoices as Unpaid with the note "Subscription canceled; won't be charged" (bank transfer: the unpaid payment notice is voided), and past payments aren't refunded; **Credits** — how long this period's remaining credits last and what you get monthly after that; **What changes** — the same as canceling above; **Can I undo this?** — no, it happens right away, but you can upgrade again any time and your data will still be here. The buttons are **Keep Pro** and **Cancel and switch to Free**. Enterprise and client workspaces (contract plans) can't be canceled here while overdue; contact your Kumi representative. While overdue, the card shows the dates Kumi models pause and the workspace switches to Free.

## What happens when credits run out

The **When credits run out** block on "Plans & billing" always lists the following, and is highlighted once credits are used up.

- **Pauses**: new questions on Kumi models (conversations, agents called from apps, API keys, external AI clients asking Kumi to work), the execution service (code operations return "You've used all credits for this month, so the execution service is paused"), scheduled automations (they state "Not enough credits, so it didn't run this time. Once credits are topped up, it runs at the next scheduled time"), "ask the agent to analyze" in automated rules, and evaluations and drafting.
- **Keeps working**: conversations on your own API key, viewing dashboards and assets, live data lookups (external AI clients querying data directly too), apps reading and writing their own data, and automated rule checks and alerts.
- **No surprise charges**: there are no overage fees and no automatic top-ups. An answer being written isn't cut off: it borrows some credits to finish (at most 10% of monthly credits, at least 200) at no charge — credits you buy this period cover it first, and the rest is forgiven when the new period starts instead of being collected later. The page says "When credits ran short, the running answer borrowed N credits to finish…". When the borrowing buffer is used up too, this turn writes a summary first and then stops.
- **In conversations**: above the message box, "This period's credits are used up. Kumi models won't take new questions until 2026-11-16; dashboards, data and conversations on your own API key keep working." (during a trial the date is the end of the trial; with an overdue payment there's no date) Owners see **Buy credits** and **Upgrade** next to it; others see "The owner has been notified".
- **To continue**: buy credits (usable right away), upgrade (takes effect right away, with the difference for this period granted), or wait for the new period to start. Free can't buy credits — upgrade or wait for the new period.

## Common situations and limits

- **Free can't buy credits or add Editors**: upgrade first for both.
- **Enterprise, client workspaces and unbilled workspaces**: there are no self-service buttons; Kumi sets these up. Unbilled workspaces say "A platform admin set this workspace to not be billed. There are no credit or feature limits".
- **Paused due to unusual usage**: when usage spikes suddenly in the last hour, Kumi models are paused automatically, with "Kumi models are paused. Contact us to resume them". Upgrading doesn't fix this; contact Kumi.
- **Before deleting a workspace**: online subscriptions have to be canceled first.

## If something goes wrong

For running out of credits, upgrade prompts, not enough seats, and unavailable tiers, see [Out of credits, hit a plan limit, not enough seats](/en/troubleshoot/plans-limits/).

## Related articles

- [Usage: broken down by source, member, assistant and model](/en/account/usage/)
- [Model connections: Kumi models and bringing your own key](/en/team/model-connections/)
- [Invite members](/en/team/invite-roles/)
- [Limits and quotas](/en/dev/ref/limits/)
- Related ideas: [Everything is an asset](/en/philosophy/everything-is-an-asset/), [Everything with consequences goes through the same gate](/en/philosophy/one-gate/)
