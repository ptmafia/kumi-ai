---
title: Daily ad watch
description: With the shared ontology's ROAS definition, connections to Meta and Google Ads, one automated rule and Home "Today," Kumi checks your ads for you every day and puts only the campaigns that need attention in front of you.
type: scenario
audience: human
assets: [ontology, connection, automation, conversation, app]
capabilities: [R01, R02, R08, D02, D03, D04]
philosophy: [proactive, everything-is-an-asset, one-gate]
roles: [owner, editor, member]
verified: 2026-10-25@fff2ba85
---

"Daily ad watch" is the most everyday job for whoever runs paid media: knowing every morning which campaigns dragged things down yesterday, whether to stop them, and whether to move budget. Take Kobayashi, who runs paid media at the DTC running-shoe brand "Kumi Demo." Kobayashi runs over twenty campaigns across Meta and Google Ads, and the featured product is the "silver-gray running shoe." Kobayashi used to start each day by exporting data from two ad platforms, calculating ROAS in a spreadsheet and color-coding it, screenshotting any problems to send to the manager, waiting for a reply, and then going back to the ad platform to pause things. The whole morning was gone. Since handing it to Kumi, Kobayashi opens Home each day and "Today" shows at most 3 items: "3 campaigns: ROAS below 1.5 for 3 days in a row," with "Prepare to pause" right next to it.

Why hand it to Kumi? Dashboards need someone to look at them every day, and people don't look every day; letting AI come up with its own topics creates noise. Kumi's approach: the team settles definitions in the ontology, watching is handed to automated rules that run on a condition, results appear in Home "Today" only when something really fires, and any change to ads always shows a confirmation card first (see [No need to ask](/en/philosophy/proactive/) and [Everything with consequences goes through the same gate](/en/philosophy/one-gate/)). Every one of these things is an asset: a rule can be stopped, changed and handed over, and when a definition changes every answer changes with it (see [A scenario is a combination of assets](/en/scenarios/overview/)).

<!-- shot: scenario-daily | The notification after a rule fires: "3 campaigns: ROAS below 1.5 for 3 days in a row," with "Take a look," "Snooze 7 days" and "Stop notifying me" below -->

## The assets in this scenario

| Asset | What it does here | How to build it in one sentence |
|---|---|---|
| Connections: integrations for Meta and Google Ads | Let Kumi read spend and conversion value; once write access is on, also pause campaigns and change daily budgets | "Connect Meta," or just ask "How much did we spend on Meta yesterday?" |
| Ontology: "ROAS (platform-reported)" in the shared ontology | Defines how ROAS is calculated; every answer, rule and "Today" follows it | Generated from the platform package's default definitions once a platform is connected (when the shared ontology is still empty and you can publish it); to change it, say "Meta purchases count website purchases only" |
| Automated rule | Checks every day on schedule and alerts you or the campaign's owner when it fires | "Alert me about campaigns whose ROAS stays below 1.5 for 3 days in a row" |
| Home "Today" | Every morning, puts rule alerts and metric changes under the input box, at most 3 items | Nothing to build; it appears automatically when a rule fires or a metric changes noticeably |
| Results: metric cards, list tables, confirmation cards | Spell out which campaigns, what the numbers are and which definition was used; "Prepare to pause" shows a batch confirmation card | Click "Take a look" or "Prepare to pause," or ask "List them" |
| App: the "My campaigns" dashboard | For when you want to browse without waiting for an alert; uses the same definitions as conversations | "Make a dashboard of my campaigns' weekly ROAS, with a pause button next to each" |

## Build it from scratch

Below is the complete conversation from the first time Kobayashi built this scenario. Every point where Kumi stops and waits for Kobayashi is written out.

**Turn 1 · Start with a real question**

> **Kobayashi**: Which campaign on Meta had the lowest ROAS yesterday?

Meta isn't connected in the workspace yet. Kumi doesn't ask back; it starts connecting right in this conversation. The header shows "Connecting Meta," and an integration card with "Connect" appears in the conversation.

**Turn 2 · The one step only a person can do: enter the token**

Kobayashi clicks "Connect" and enters the Meta access token in the drawer that opens (read-only is enough); see [Connect Meta Ads](/en/data/meta/). Kumi checks it with one read-only test call and, once it passes, publishes the integration automatically. Kobayashi's token can see two ad accounts, so the integration card lists both and asks for a choice just once; Kobayashi clicks "Kumi Demo · Japan." The workspace's shared ontology is still empty and Kobayashi can publish it (Manager Wang granted "Can manage" on the shared ontology), so Kumi immediately publishes the shared ontology with the Meta platform package's default definitions and goes back to the original question: a table card lists the 5 campaigns with the lowest ROAS yesterday, and the source underneath shows the metric and definition "ROAS (platform-reported)," marked "Default definition" (nobody has confirmed it yet), with the data coming from Meta.

**Turn 3 · Connect a second platform**

> **Kobayashi**: Connect Google Ads too, so I can look at both from now on.

Google Ads has a built-in read-only template, so Kumi builds the connection on the spot with no confirmation card. After that: the integration card → "Connect" → enter credentials and authorize following the steps on the connection page → choose the customer account. The "campaigns" from both ad platforms merge into one type, so from then on ROAS covers both by default; you can also say "Google Ads only."

**Turn 4 · Hand the watching to Kumi**

> **Kobayashi**: Alert me every morning about campaigns whose ROAS stays below 1.5 for 3 days in a row.

Kumi drafts the rule and shows a confirmation card. The title says which ontology the rule is created under, and "Starts running once confirmed." The card has:

- The rule in one sentence: "Checked daily at 09:00: when a campaign has ROAS (platform-reported) below 1.5 for 3 days in a row, notify its owner."
- **Trial run**: how many times the rule would have alerted over the past 30 days, and which campaigns already meet the condition (the next check alerts on them).
- Items you can change directly: the threshold, "Daily check time," "Who to alert" ("Each item's owner" or "Only me"), and, if your plan includes it, "Also ask "Ad analysis" to analyze."

Kobayashi changes the threshold to 1.2, sets "Who to alert" to "Only me," and clicks **Start**.

**Turn 5 · The next morning**

The first item in Home "Today": "3 campaigns: ROAS below 1.2 for 3 days in a row," with the source "From your alerts · 09:02." Kobayashi clicks "See the list (3)" to expand the names, then clicks **Take a look**:

> **Kumi**: Over the last 3 days, these 3 campaigns had ROAS (platform-reported) of 0.9, 1.0 and 1.1, with total spend of ¥186,400…

**Turn 6 · Prepare to pause**

Kobayashi clicks **Prepare to pause**. If the Meta integration still has read access only, a line appears under the answer, ""Meta Ads" is read-only for now, so this can't be done yet: pause campaigns," with "Turn on write access" (see [Turn on write access](/en/data/write-permissions/)). Once that's on, Kumi shows a batch confirmation card, "Pause campaign · 3 campaigns," with one line per campaign that can be unticked; the main button is "Pause 3," and once you untick some it becomes "Run for the checked ones." After confirmation, Kumi runs them one by one, calling the platform only once per campaign with no automatic retries, states how many succeeded and which didn't, and records it in the audit log.

**Turn 7 · Turn it into a dashboard (optional)**

> **Kobayashi**: Make a dashboard of my campaigns' weekly ROAS, with a pause button next to each.

Kumi goes into "Building app," and once it's done publishes it as an app. The dashboard reads numbers with the same ontology definitions, and clicking pause in the dashboard still brings up the same kind of confirmation card (see [Create an app](/en/apps/create-app/)).

## How it runs every day

- **Checks on schedule every day**: the rule checks at the time you set (09:00 by default, in the workspace time zone). Rules that only look at overall metrics for "today" can be changed to check every hour. The same object is alerted at most once in 24 hours.
- **Home "Today"**: a full check from 08:00 every day and an incremental check every hour, picking at most 3 items. Items from a fired rule have "Prepare to pause" and "Take a look"; when a key metric (such as yesterday's ROAS or spend) differs noticeably from the 7-day average, there's a separate item with "See why." Click × to "Hide for today" or "Stop showing "Rule alerts"." Categories you haven't opened several times in a row automatically show less often.
- **Notifications**: rule alerts in the bell have "Take a look," "Snooze 7 days" and "Stop notifying me." Turn on "Also email me automated rule alerts (once a day)" in the account menu, and the day's alerts are combined into one email.
- **Ask an agent to analyze** (optional): with "Also ask "Ad analysis" to analyze" ticked, when the rule fires the agent looks into the cause first, and the result is written into an "Automated rule · …" conversation; at most 3 times a day per rule.
- **Prepare an action**: change the rule to "prepare a pause when it fires," and Kumi prepares the confirmation card in advance; Home "Today" shows "Review and confirm." A prepared confirmation that isn't handled within 24 hours expires and doesn't run (see [After a rule fires](/en/today/rule-responses/)).
- **When something fails**: if a metric it uses is deleted or can't be calculated yet, or its creator leaves, the rule pauses and notifies you. Platform rate limits only skip that one run. 3 failures in a row also pause it. Paused rules appear under "When you have time" in "Waiting for you", with the reason they stopped; click **Resume** and they start checking again.

## What gets more accurate the longer you use it

- **Definitions**: when the team later decides "Meta purchases count website purchases only," changes the platform package settings and republishes, the ROAS (platform-reported) in rules, "Today" and the dashboard is calculated the new way, with nothing to rebuild one by one.
- **Background**: once the team records "Featured this month: silver-gray running shoe" and "Goal: Meta ROAS at least 3 in November," "Take a look" answers add a line such as "This campaign promotes this month's featured product; check stock before pausing," or compare the actual value with the goal.
- **Memory**: Kobayashi once said "I only look at the Japan market," so Kumi recorded it in "About you" and looks only at Japanese accounts by default from then on.
- **Past conclusions**: each conclusion from "Take a look" can be saved with "Save to Library," and the next time you ask "Why did this campaign drop last time?", Kumi looks for it first.
- **Synonyms**: when someone on the team says "return on ad spend," names Kumi doesn't recognize are added as synonyms automatically once they've come up enough times.

## Variations

- **Advertising on one platform only**: you can build the whole thing with Meta alone. Connect Google Ads later, and the rule automatically covers campaigns on both.
- **A big team with many campaigns**: set owners for campaigns in the ontology (for example, campaigns whose names start with "JP_" belong to Yuki), and set the rule's "Who to alert" to "Each item's owner," so everyone receives only their own (see [Segments and owners](/en/ontology/segments-owners/)).
- **Only the big picture**: "Alert me when yesterday's overall ROAS is below 2," without breaking it down by campaign.
- **Watching from the AI tool you already use**: see [Watch numbers and change budgets from the AI tool you already use](/en/scenarios/from-your-ai-tool/).

## Permissions and plans

- Members can create "Only me" rules; rules that alert others, ask an agent to analyze or prepare actions need Editor or above.
- The number of automated rules depends on your plan: 3 on Free, 10 on Starter, 50 on Pro, unlimited on Enterprise. The number of checks per day also has a limit (several rules with the same query count as one).
- "Ask an agent to analyze" and actions that write back to ad platforms, such as pausing and changing budgets, require Starter or above.

## FAQ

<details>
<summary>Will I be alerted about the ones the confirmation card said "already meet the condition"?</summary>

Yes. The rule alerts at every check on the campaigns that meet the condition at that time, so campaigns that already met it when you created the rule are in the next check's alert; the same campaign is alerted at most once a day. Only if you explicitly asked to be alerted when it crosses, such as "alert me only when it first drops below 1.5", do campaigns that already match get no catch-up alert; you're then alerted only when new campaigns enter the condition. The same goes for rules that also ask an agent to analyze, prepare a pause or run one automatically: they act only on campaigns that newly enter the condition, and the confirmation card says "The N that already match won't get a catch-up alert: …". To deal with them right away, ask "Which ones meet it right now?" in the conversation where you created the rule.
</details>

<details>
<summary>"Today" says "Couldn't get Meta this time. Kumi will check again on the hour"?</summary>

When the platform responds too slowly, there are too many requests, or authorization has expired, this check couldn't get the numbers, and Kumi won't say "All clear today." When authorization has expired, "Today" shows "Re-authorize." See [Can't connect, authorization expired, can't see data](/en/troubleshoot/connections/).
</details>

<details>
<summary>Where do I change or stop a rule?</summary>

"Workspace" menu → Automations, open the rule; there's "Check now" and "Pause," and "Edit in a conversation" is under more actions. You can also just say "Change the threshold on that ROAS rule to 1." See [Manage automations](/en/today/manage-automations/).
</details>

## Related

- [Create an automated rule with one sentence](/en/today/rules/)
- [Home "Today"](/en/today/today/)
- [Pause underperforming campaigns and shift budget](/en/scenarios/pause-and-budget/)
- [Get an ad review automatically every Monday](/en/scenarios/weekly-review/)
- [No need to ask: proactive "Today" and automations](/en/philosophy/proactive/)
