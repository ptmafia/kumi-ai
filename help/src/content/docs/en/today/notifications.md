---
title: Notifications and "Waiting for you"
description: Notifications tell you what happened (rule alerts, automation results, shares, reviews, billing). "Waiting for you" gathers everything that needs your call on one page, each with Kumi's recommendation and the reason, so a click decides.
type: how-to
audience: human
assets: [automation]
capabilities: [R08, R09]
philosophy: [you-decide, proactive]
roles: [owner, editor, member, viewer]
plans: [free, starter, pro, enterprise]
verified: 2026-10-26@11ca0463
---

Notifications and "Waiting for you" are the two ways Kumi gets in touch with you. A notification is "just letting you know": the automated rule "ROAS below 1.5 for 3 days in a row" matched 4 campaigns, the weekly review automation finished running, a colleague shared the big-sale dashboard with you. "Waiting for you" means "it can't go on without you": an automated rule has prepared pausing 2 campaigns whose landing pages can't hold the traffic, and they still spent ¥5,300 yesterday; Kumi is partway through an analysis and asks which products count as the "Singles' Day featured" batch; Kobayashi asks you to review next week's Meta budget split. You can take or leave the first; if you don't handle the second, things stop right there.

They're kept separate because people's attention is the most expensive thing there is. Kumi fetches data, calculates and prepares actions by itself, and only stops to find you where a real judgment is needed (see [People only handle checkpoints and confirmation](/en/philosophy/you-decide/)). So "Waiting for you" collects everything waiting for your go-ahead, scattered across conversations, rules and reviews, onto one page. Each item says what Kumi recommends and why, so you read one line and decide with a click. Rule alerts in notifications can also be snoozed or turned off with a click, so the same kind of alert doesn't keep interrupting you (see [Not having to ask: the proactive "Today" and automations](/en/philosophy/proactive/)).

:::note[Before you start]
- **Who sees them**: everyone sees the notifications sent to them and the things waiting for their decision. Members only see confirmations and questions in their own conversations, reviews assigned to them, and their own requests to the Owner that are still waiting; Viewers only see something here when they're asked to review.
- **What you need**: nothing to set up. "Waiting for you" doesn't send new notifications or emails, and doesn't pop up. To also get automated rule alerts by email, see "Email alerts" below.
:::

## Tell Kumi in one sentence

In any conversation, ask:

> What do I need to decide right now?

Kumi reads the same "Waiting for you" list. Its answer only spends a sentence or two on the most urgent item; below it is a "Waiting for you" card listing each blocking item with the same buttons as the page. Items that can wait are summed up in one line, "2 more that can wait: …", next to **All in "Waiting for you"**, which opens the full page. Decide on the card and the page and the sidebar count update with it.

How many notifications you get depends on how your rules and automations are set up. If it's too noisy or too quiet, just tell Kumi:

> Change the ROAS-below-1.5 alert to check once a day at 9, not every hour.

> Stop notifying me about the 80%-budget-spent rule. Only notify the campaign owner.

> Also send the Monday ad review results to Kobayashi.

The first two change automated rules, and Kumi shows a confirmation card with a trial run first; the third changes an automation's recipients. Changes to rules and automations always need confirmation, even when the confirmation mode is "Auto-run". If you just want a few quiet days, **Snooze 7 days** in the notification below is faster.

## The fastest way: click the bell, or click "Waiting for you"

- **The bell** is at the top of the sidebar, showing a count when there are unread items ("Notifications (3 unread)"). It opens the **Notifications** list, newest first, with unread ones marked, and **Load more** at the bottom. **Mark all as read** is in the top-right.
- **Waiting for you** is in the sidebar below "New conversation" and search. Clicking it opens the "Waiting for you" page. The number next to it only counts **blocking** items ("Waiting for you 3"); when one blocking category can't be loaded right now, it shows "3+" (that category counts with its number from last time). When only items that can wait are left, the entry stays but without a number; when there's nothing at all, it doesn't appear. The browser tab title uses the same number ("(3 waiting for you) Kumi").
- The top line of "Today" on Home also tells you how many there are and which is most urgent; click it to open the same page. See [Home "Today"](/en/today/today/).

<!-- shot: notifications | The notifications panel: a rule alert with "Take a look / Snooze 7 days / Stop notifying me", an automation finished item, a share item; "Mark all as read" at the top -->

## Kinds of notifications and what the buttons do

| Kind | What you'll see | What you can do |
|---|---|---|
| Automated rule alert | "ROAS below 1.5 · 4 campaigns: Spring Launch, … and more", followed by what was done this time, for example "3 × Pause campaign ready for your confirmation", "Analysis started", "Ran … automatically on 2" | **Take a look**, **Snooze 7 days**, **Stop notifying me** |
| Automated rule expiring soon | "The automated rule "…" expires in 7 days. Renew it to keep it running" | **Take a look**, **Renew** (adds 90 days) |
| Automated rule paused | "The automated rule "…" is paused: the creator has left the workspace…" | Click to deal with it |
| Automation result | "Automation "Weekly review" finished: …", or "missed a run", "It didn't run this time", "didn't finish this time" plus the reason | Click to see this run |
| Automation taken over, paused, expired | "… took over your automation "…". It now runs as them", "Automation "…" is paused: …" | Click to open |
| Confirmations and questions | "An action is waiting for your approval: …", which later becomes "Approved / Declined / Not approved in time, declined automatically"; "A question is waiting for your answer: …" | Click to deal with it |
| Reviews | "… asked you to review "…"", "Review "…" was approved and the action ran" | Click to open the review |
| Shares and handovers | "… shared "…" with you (can edit)", "… transferred ownership of "…" to you", "Your role was changed to "Editor"" | Click to open the asset |
| Setup requests (owner) | "… wants to build an app. Turn on the settings it needs.", "… asked you to finish setting up the integration "…"" | Click to go to the settings |
| Plans and billing | "You've used 80% of this month's credits", "You've used all credits for this month. New questions can't be sent for now", "Pro trial: 3 days left…" | Click to open billing |

What the three buttons on a rule alert do:

| Button | Effect | Message | Can it be undone |
|---|---|---|---|
| **Take a look** | Opens what this rule matched this time | — | — |
| **Snooze 7 days** | This rule won't alert you for 7 days | "Snoozed for 7 days: no alerts during this time" | Comes back automatically when it ends |
| **Stop notifying me** | This rule won't alert you again; other recipients aren't affected | "This rule won't notify you anymore" | Yes: click **Notify me again** under "Automated rules" in the ontology |
| **Renew** | Rules that run automatically expire after 90 days; renewing runs them for another 90 days | "Renewed for 90 days" | — |

When the asset has been deleted or you no longer have access, the notification is marked "Deleted" or "No access", and the buttons no longer appear.

## The "Waiting for you" page: everything that needs your call

Under the page title it says "Everything that needs your call is here, each with Kumi's recommendation and the reason. Pick one and it's done." The page has these parts:

- **Holding things up · N** ("People or ad spend are waiting — most urgent first"): things where someone is stuck or money keeps going out until you act. Anything still spending comes first, then actions prepared by rules, confirmations in conversations, questions, access requests and reviews; within a kind, whatever has waited longest comes first. On a phone only the most urgent item is expanded; the rest show one line until you click **Expand**: the recommendation, or for a review the reference with the principle it was checked against, otherwise when it's due first, then where it's stuck and how long it has waited.
- **When you have time · N** ("Nobody's blocked — check these when you're free"): lighter. Each item shows only its title and one line with the recommendation and reason, such as "Recommended: Resume — Stopped by hand on 10/26; it hasn't run since. Resuming picks up the original schedule", until you click **Expand**; on narrow screens the whole group starts collapsed, and you click the group title to open it.
- **Waiting on others** (only if you aren't the Owner): things you asked the Owner to set up that are still pending, for example "You asked Nathan to set up "TikTok Ads" · waiting on them · waiting 2 h". It only tells you where things stand; there's nothing for you to do.
- At the very bottom, one line such as "Kumi is keeping watch · rules 3 · connections 2" tells you what's being watched for you, which is reassuring even when there's nothing to decide.

<!-- shot: decisions | The "Waiting for you" page: Holding things up 5; the first item, "Landing pages not converting — campaigns: 2", with the warm "Still spending: ¥5,300 yesterday", the grey "Kumi recommends" box and "Pause campaign (2) / Don't: Pause campaign / Tomorrow"; When you have time 1 below; "Kumi is keeping an eye on" at the bottom -->

Each item has three layers:

1. **What to decide**: for example "Landing pages not converting — campaigns: 2" or "Adjust daily budget: Autumn-winter new arrivals".
2. **Where it's stuck, how long it has waited, when it expires**: for example "Prepared by rule "Landing page bounce rate up" · waiting 2 h · expires tomorrow 19:17 if not handled". If it's still spending money, the line starts with "Still spending: ¥5,300 yesterday" in a warm color.
3. **Kumi's recommendation**: a grey box with "Kumi recommends: Pause campaign: "2611_retarget", "Autumn-winter new arrivals"", the reason on the next line, for example "Bounce rate (previous 7 days → yesterday): 2611_retarget 51.9% → 78.1%, Autumn-winter new arrivals 44% → 71%. They still spent ¥5,300 in total yesterday", and the source on the last line, for example "Landing pages · 10/25 vs. previous 7 days". The numbers in the reason come from the check results or the estimate on the card, not something the model made up.

Below are the buttons, and **the primary button is the recommended action**. The **⋯** menu in the top-right has **View in conversation** and **Tomorrow** (where available); on wide screens, items that come from a conversation also have **View in conversation ›** at the end of the row, while on a phone it's only in the **⋯** menu.

### What shows up here

| Kind | Group | Who sees it | Kumi's recommendation and reason | Buttons |
|---|---|---|---|---|
| Confirmation in a conversation | Holding things up | Whoever started that run | Written from the numbers on the card, for example "Daily budget 1200 → 800 (as you asked)"; the reason is what you said in the conversation, and the source is that conversation | **Allow** · **No, change it to…** · **Reject** |
| Question in a conversation | Holding things up | Whoever started that run | Only when Kumi marked a recommended option, for example "Go with "This month's 6 featured products"" plus a one-line reason | When it's a single choice question (up to 4 options), the options are the buttons; otherwise **Answer in the conversation** |
| Action prepared by a rule | Holding things up | The rule's creator | What to do to which objects (by name). With landing-page data, the reason gives each campaign's bounce rate before → after and yesterday's total spend, and the title states the problem ("Landing pages not converting — campaigns: 2"); without it, the title reads "Rule "X" matched (2); Kumi prepared: Pause campaign" | **Pause campaign (2)** (named after the action) · **Don't: Pause campaign** · **Tomorrow** |
| Review | Holding things up | The person asked to review | No recommendation. When your team has written down Strategy & principles and one of them applies to this proposal, Kumi adds a **reference**: headed "For reference · checked against “New customers first” in Strategy & principles", one sentence pointing at what to check in the proposal ("Retargeting is 70% ($35,000), above the 40% cap; check the split"), signed "Just a reference. The call is yours, not Kumi’s." When nothing applies there is no reference and the second line says "Kumi leaves this call to you — look at the proposal first" | **Open review** (primary) · **Approve** · **Send back with a note** |
| Access request | Holding things up | Owner | "Set it up"; the reason says where the member is stuck and why only the Owner can do it (enter credentials and authorize, turn on app publishing, consent to importing data with personal information) | **Set it up** (opens the right page) · **Not now** |
| Stopped automation or rule | When you have time | The creator (stopped in the last 14 days) | "Resume"; the reason is why it stopped, or "Stopped by hand on 10/26; it hasn't run since. Resuming picks up the original schedule"; the title says how long it has been stopped (""Weekly ad review" is stopped (for 3d)") | **Resume** · **Leave it stopped** |
| Uncertified metric | When you have time | Owners and Editors who can publish shared definitions | "Certify them as team definitions"; the reason is how many questions in the last 7 days were answered with these definitions and how many metrics use the standard definition | **Certify** · **Tomorrow** |
| Ontology change to review | When you have time | Owners and Editors who can decide ontology changes | "Let Kumi sort them out"; the reason is how many changes are waiting for a decision and how many check findings there are | **Open** (opens the ontology's "Pending") · **Tomorrow** |

When an action prepared by a rule needs to write back to an ad platform and your plan doesn't include write access, the recommendation box says "Pause campaign needs a plan upgrade (writing back to ad platforms)" and the primary button becomes **See plans**, rather than a button that only fails once you click it. Team knowledge Kumi learns and suggested additions will also land in "When you have time" later.

## Decide, undo and restore

1. **Read the recommendation and reason**, and if you agree, click the primary button. With a keyboard, Tab to a button and press Enter; afterwards focus moves to the next item's primary button, so you can work through them one by one.
2. **Anything that changes something outside waits 5 seconds first**: after **Allow**, **Pause campaign (2)**, or approving a review that decides something (a review of an ontology action, which runs as soon as the first reviewer gives a verdict), the row shrinks to "Pause campaign (2) in 5s" and counts down every second ("…in 4s"), with **Undo** next to it. The same countdown appears at the bottom of the page, with "⌘Z or Ctrl+Z also undoes" (not shown on touch devices). Closing the page within those 5 seconds means nothing runs; switching workspaces within them also means nothing runs, and you'll see "You switched workspaces, so the action still in its 5-second wait wasn't run". The sidebar count drops by one right away and comes back if you undo.
3. **Restore after it runs**: (if the action itself needs a review first, clicking submits it for review instead of running it, and the row says "Needs a review first: submitted (2), runs once approved".) Once an action prepared by a rule has run, the row becomes "✓ Done — Pause campaign: "2611_retarget", "Autumn-winter new arrivals" · today 10:42", and the button next to it is named after the reverse action, for example **Resume campaign** (**Restore** when there's no reverse action to name). Clicking it runs the reverse action with the values from before, also after a 5-second wait you can undo. If the reverse action needs a review, it's submitted for review instead of running ("Restoring needs a review first: 2 submitted, they run once approved"). If some don't go through, the row says "1 restored, 1 didn't go through. Click again to continue, or see why in the conversation"; clicking again only does the ones that weren't restored. If you need to pause again after restoring (say the numbers still look wrong), the row says "Done — Resume campaign: …" with **Pause campaign again** next to it: it runs the original action with the original values, also after a 5-second wait you can undo, and afterwards you can restore again. A general confirmation card in a conversation has no such button after it runs, only the 5-second undo.
4. **Anything written to assets can be undone**: while a review is still open, after **Approve** or **Send back with a note** you can **Withdraw my response**; after **Certify**, **Undo certification**; after **Resume** on a stopped automation, **Stop again**; after declining an access request, **Undo**.
5. **If you don't agree**: on a confirmation, click **No, change it to…** and a box opens (for example "For example: lower it to ¥1,000 and check again on the weekend"), with "Kumi prepares it again your way and carries on in "…"" below it. Write your sentence and click **Send to Kumi** (Enter sends, Shift+Enter starts a new line). Nothing runs; the sentence goes back to the original conversation, and Kumi prepares it again your way. **Reject** means nothing runs. On a review, click **Send back with a note**, write it and click **Send back** ("Your note goes to the requester; you can withdraw it until the review ends"). On an action prepared by a rule, **Don't: Pause campaign** leaves those objects as they are.
6. **If you don't want to decide now**: click **Tomorrow** and the item comes back tomorrow ("Set aside — it will come back later", with **Undo** next to it). On a stopped automation, **Leave it stopped** means it won't be raised again; it stays stopped, and you can resume it from "Automations" any time.

**Handled today: N ›** to the right of the title expands what you decided today, newest first, each as "✓ result · time"; the ones that can be undone have a button such as **Undo**, **Undo certification** or **Resume campaign**.

<!-- shot: decisions-undo | After clicking "Pause campaign (2)": the row reads "Pause campaign (2) in 4s" with "Undo", and a bottom bar with "⌘Z or Ctrl+Z also undoes" and "Undo" -->

## What the page shows in each situation

| Situation | What you'll see |
|---|---|
| Loading | Three grey placeholders (they don't shimmer when your system has "Reduce motion" on) |
| Nothing to decide | "Nothing needs your call right now", and "Waiting for you" isn't in the sidebar |
| Only items that can wait | The "Holding things up" group says "Nothing is blocked right now"; "When you have time" is listed below as usual |
| One kind can't be loaded | That group's title says "Holding things up · at least N", with a line ""Review" can't be loaded right now; everything else is listed" and **Retry** inside; the sidebar count shows "N+", counting the kind that couldn't be loaded with its number from last time (2 last time and none loaded now shows "2+"); if it has never loaded, the entry shows without a number and its name (hover and screen readers) says "Waiting for you (some items couldn’t be loaded)" |
| The whole page can't load | ""Waiting for you" can't be opened right now" and "Everything that needs your confirmation is still in its conversation — you can handle it there before it expires.", with **Retry** and **Go to the latest waiting conversation** |
| Already handled somewhere else | The row shows the reason the server gives, for example "This has already been handled, or no longer needs your decision.", and the list refreshes |
| A decision didn't go through | The row stays as it was, with the reason in red below; you can click again |
| Viewer | "You're a viewer here, so nothing needs your call" and "When someone asks you to review, it shows up here." |

## What Kumi does and what you do

| Kumi does | You do |
|---|---|
| Runs daily checks, matches rules, runs automations, and writes the results as one-sentence notifications | Glance at them when you have time |
| Gathers everything waiting for your go-ahead onto one page, orders it, and writes the recommendation, reason and source | Read one line and click the primary button; if you disagree, write a sentence |
| Waits 5 seconds before platform actions, and afterwards keeps a button named after the reverse action (for example **Resume campaign**) | Undo or restore if you clicked the wrong thing |
| Once you snooze or turn off a kind of alert, stops bothering you with it | If it's noisy, click **Snooze 7 days** or **Stop notifying me** |

Confirmation cards have a time limit and won't run once expired: the card says "Auto-denied if not handled within N minutes", and "Waiting for you" says "expires … if not handled". For actions prepared by automations and automated rules, if nobody handles them for a while, another notification reminds you. For what to do after expiry, see [Expired confirmation cards, stalled runs](/en/troubleshoot/confirm-runs/).

## Email alerts

- The account menu has **Also email me automated rule alerts (once a day)**. When ticked, automated rule alerts are gathered into one email a day. It only appears when the platform has email set up and this workspace has automated rules that notify other people.
- Automations let you set who gets the results; when email is set up, an email is also sent, titled "Kumi · Result of automation "…"".
- Kumi doesn't send emails when you invite members; you send the invite link yourself.

## What you'll see when it's done

- The row you decided shrinks to "✓ …" and stays in place; the **Waiting for you** count in the sidebar and the browser tab title go down, and once nothing is blocking, the number disappears.
- The matching confirmation card in the conversation changes to approved or declined, and the notification changes to "Approved: …" or "Declined: …"; what you wrote with **No, change it to…** appears in that conversation, and Kumi prepares it again.
- After **Mark all as read**, the count on the bell disappears.
- For a rule where you clicked **Snooze 7 days** or **Stop notifying me**, you'll see "Snoozed for 7 days: no alerts during this time" or "This rule won't notify you anymore", and it no longer appears in your notifications.

## Common situations and limits

- **Too many notifications**: first click **Snooze 7 days** on the noisiest rule; if you don't need it long-term, **Stop notifying me**, or change the check frequency and threshold in the rule details. See [Create an automated rule with one sentence](/en/today/rules/).
- **No "Waiting for you" in the sidebar**: there's nothing blocking and nothing that can wait either.
- **"Waiting for you" in the sidebar with no number**: only items under "When you have time" are left; nobody and no spend is waiting on you.
- **Members don't see metric certification or ontology changes**: those go to Owners and Editors; access requests from members only show up for the Owner.
- **You want to change a parameter before it runs**: the page only has **Allow**, **No, change it to…** and **Reject**. To **Edit directly** on the card, click **View in conversation** to go back to the confirmation card.
- **A notification opens as "Deleted"**: the asset was deleted later; the notification is kept as a record.
- **Didn't get a rule alert**: see [Automations didn't run, rules didn't alert, or got paused](/en/troubleshoot/automations/).

## If something goes wrong

- Rules didn't alert, automations didn't run or got paused: see [Automations didn't run, rules didn't alert, or got paused](/en/troubleshoot/automations/).
- Confirmation cards expired, runs stalled: see [Expired confirmation cards, stalled runs, unknown results, queues](/en/troubleshoot/confirm-runs/).
- Alerts about using 80% or all of your credits: see [Out of credits or hit a plan limit](/en/troubleshoot/plans-limits/).
- Notifications failed to load: the panel says "Couldn't load notifications"; click **Retry**.

## Related articles

- [Home "Today"](/en/today/today/)
- [After a rule fires: notify, ask an agent to analyze, prepare actions, run automatically, and undo](/en/today/rule-responses/)
- [Confirmation cards and question cards](/en/ask/confirm-cards/)
- [Account, language, email alerts and multiple workspaces](/en/account/profile/)

## Related ideas

- [People only handle checkpoints and confirmation](/en/philosophy/you-decide/)
- [Not having to ask: the proactive "Today" and automations](/en/philosophy/proactive/)
