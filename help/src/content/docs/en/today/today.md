---
title: "Home \"Today\": what to look at and what to do each day"
description: Every morning and on the hour, Kumi goes through your data for you — including what happens on your site after your ad money lands there — picks at most 3 things worth your attention and puts them on Home. One click shows the reason or prepares the action to take.
type: how-to
audience: human
assets: [automation, ontology, connection]
capabilities: [R01]
philosophy: [proactive, traceable-numbers]
roles: [owner, editor, member]
verified: 2026-10-25@fff2ba85
---

"Today" on Home is a small section under the message box: every morning Kumi goes through your data for you and puts only the things most worth looking at here, at most 3, each with a one-sentence conclusion, a one-line source and one or two buttons. For example, the ad lead at "Kumi Demo" opens Kumi on Monday morning and sees, first, "2 campaigns: ROAS below 1.5 for 3 days in a row" with **Prepare to pause** next to it; second, "Featured product "Silver-Gray Runner" is low: 3 available"; third, ""2611_retarget" bounce rate up to 78%, ads still spending" with **Take a look** and **Prepare to pause** next to it. The ad lead clicks **Prepare to pause**, unticks one item on the confirmation card, allows it, and is done in a minute.

Dashboards only work if someone looks at them, and people don't look every day. Letting Kumi find topics on its own, on the other hand, means a pile of "findings" pushed every day until nobody reads them. "Today" works [without you having to ask](/en/philosophy/proactive/), but only from fixed checks: your rule alerts, significant changes in key metrics, goal progress, featured products running out, landing pages that can't hold ad traffic, things waiting for you, connections that need reauthorizing. Every number in a sentence can be traced to the check result, and clicking "Take a look" uses the same numbers rather than recalculating. See [Get it right, and be able to say how](/en/philosophy/traceable-numbers/). It's where the team's assets come together for you: the ontology supplies the definitions, connections supply the data, automated rules supply the alerts, and every day they go through everything for you first.

:::note[Before you start]
- **Who can see it**: Owners, Editors and Members. Viewers don't have this section.
- Kumi only checks with **your own permissions**. Other people's alerts and private content never appear in your "Today".
- Connect at least one data source. See [Connect data in a conversation](/en/data/connect-in-conversation/). To make it watch more precisely, create a few [automated rules](/en/today/rules/).
:::

## The fastest way: tell Kumi in one sentence

> Anything I should pay attention to today?

> Good morning. What should I handle first today?

> Put things waiting for me first on Home.

For the first two, Kumi answers with this same Home result first (same definitions, same sentence, in a few seconds), then expands as needed. The third rearranges "Today". See [Layout: team defaults and personal adjustments](/en/ui/ui-config/).

## What appears in "Today"

![Home: "Today" sits under the message box, each item with a one-sentence conclusion, a one-line source and one or two buttons](/screenshots/en/home.webp)

| Category | When it appears | What an item looks like |
|---|---|---|
| **Connections to re-authorize** | When a connection authorized with OAuth (for example Google Ads, GA4) fails to refresh its authorization and data can't be fetched | ""Google Ads" needs to be re-authorized" · "Until then, metrics and rules that use it can't get data" |
| **Featured product stock** | When a featured product your team recorded is out of stock or running low | "Featured product "Silver-Gray Runner" is low: 3 available" |
| **Ad landing pages** | Once an ad platform and Ptengine are both connected: ads keep spending but a campaign's visits suddenly bounce much more, or ad clicks don't reach the site | ""2611_retarget" bounce rate up to 78%, ads still spending" · "Spent ¥3,200 yesterday · 7-day bounce rate 52% · Meta × Ptengine" |
| **Rule alerts** | When an automated rule you created or that alerts you fired in the last 24 hours | "2 campaigns: ROAS below 1.5 for 3 days in a row" · "From your alerts · {time}" |
| **Waiting on you** | When reviews or prepared actions are waiting for you, or your automations stopped | ""Monday ad review" stopped" |
| **Goal progress** | When goals and KPIs are behind, over, or met | "ROAS 2.1, still short of the 2.5 goal" · ""November ROAS" · 6 days left · about 2.2 by the end at the current pace" |
| **Metric changes** | When a key metric yesterday differs clearly from its 7-day average | "Yesterday's spend was ¥24,600, 30% above the 7-day average of ¥18,900" |

How items are ordered: each one gets a fixed score (0–100), and higher scores come first. Kumi doesn't pick them on the spot.

| What the item is | Score |
|---|---|
| Connection needs reauthorization (nothing can be fetched until it's fixed) | 95 |
| Featured product out of stock | 90 |
| Automated rule has prepared an action | 88 |
| Ad landing pages: clicks not reaching the site | 85 |
| Ad landing pages: bounce rate jumped while ads keep spending | 80 |
| Goal behind, or going to exceed a limit | 75–85, higher the further off the goal |
| Reviews or prepared actions waiting for you | 80 |
| Metric change | 55–80, higher the further from normal, plus 5 if it got worse |
| Automated rule alert only | 72 |
| Featured product running low | 70 |
| Only stopped automations | 60 |
| Goal met | 35 |

Ties are ordered by category, in the order of the "What appears" table above.

There are at most 2 items per category; if other categories don't fill 3 slots, this category fills in. If you chose a role when you started using Kumi, categories related to that role get 10 extra points (for example ads → ad landing pages, metric changes and rule alerts). If you or your team have reordered the "Today" sections or hidden some in the layout, the layout is followed.

The bar for a metric change: compared with the 7-day average, yesterday changed by at least 15% and clearly beyond normal fluctuation, and at least 5 of the previous 7 days have data. When data wasn't fully fetched, a source errored, or several currencies are mixed, no conclusion is drawn.

## Ad landing pages: the money keeps going, the site doesn't hold it

Once an ad platform (Meta or Google Ads) and [Ptengine](/en/data/ptengine/) are connected, Kumi lines the two up by campaign every day to see what happens on your site after your ad money lands there. Two situations go into "Today":

| Situation | When it counts | What an item looks like |
|---|---|---|
| **Bounce rate jumped while ads keep spending** | Visits from this campaign bounced at least 15 percentage points more yesterday than over the previous 7 days (and at least 1.25 times as much); at least 30 visits yesterday; yesterday's spend didn't drop below 80% of the 7-day daily average | ""2611_retarget" bounce rate up to 78%, ads still spending" |
| **Ad clicks not reaching the site** | At least 50 ad clicks yesterday, but the site recorded less than half the usual visits per 100 clicks (previous 7 days); ads still spending | ""Brand Always On": 400 ad clicks yesterday, only 52 site visits" · "Usually about 85 visits per 100 clicks · page may be down or tags lost" |

When several campaigns are affected they're combined into one item; click **See the list (N)** to see which. **Take a look** gives a table: spend yesterday, bounce rate yesterday, 7-day bounce rate, site visits yesterday (or clicks yesterday, site visits, usual visits per 100 clicks). **Prepare to pause** shows a confirmation card to pause those campaigns; nothing happens until you allow it.

How campaigns are matched: by the campaign parameter (utm_campaign) actually carried in the ad's landing-page link, otherwise by the campaign name, case-insensitive. If one parameter matches several campaigns, or nothing matches, there's no alert — Kumi doesn't guess. Right after you connect Ptengine, "Today" checks again immediately instead of waiting for 08:00 the next day.

## Handle an item

1. **Read the one-sentence conclusion.** When a rule matched many items, click **See the list (N)** to see exactly which ones.
2. **Click the button on the right**:

| Button | What it does |
|---|---|
| **Take a look** | Opens a conversation that gives the answer directly, using exactly the numbers on Home; if the rule already has a conversation, opens it |
| **See why** | Sends "Yesterday's spend was …, … above the 7-day average. Why?" to Kumi for analysis |
| **See what to adjust** | Sends "How is the goal going now? How far off is it, and what should we adjust?" to Kumi |
| **Prepare to pause** | Shows a confirmation card that prepares all the campaigns on the list to be paused at once; you can untick some, then click allow |
| **Review and confirm** | Opens the conversation containing the action the rule prepared |
| **Review** | Opens the review waiting for you |
| **Re-authorize** | Opens the corresponding connection in **Connections** |

3. **If you don't want to see it**: click **×** ("Dismiss") in the top-right of the item and choose:
   - **Hide for today**: this item won't show again today.
   - **Stop showing "X"**: the whole category stops alerting. The notice has an **Undo** option.

## What each setting means

Open **Workspace settings → Personalization**, or the gear next to "Today" on Home, and find the **Home "Today"** section. The description says "Every morning and on the hour, Kumi checks in the background and puts up to 3 things worth your attention under the home page input. It only uses fixed checks — when there's nothing, nothing is shown."

| Setting | Meaning | Default | What changes if you change it |
|---|---|---|---|
| One switch for each of the seven categories | Whether this category appears in your "Today" | All on | When off, this category no longer alerts; you can turn it back on any time |
| **Show daily again** | Restores a category after it was automatically shown less often | — | Shows "Showing daily again" |

**Automatically showing less often**: when a category appears 3 times in a row without you opening it, Kumi switches it to at most once every 3 days; after 6 times in a row, once every 7 days. The settings say "You haven't opened these lately, so they now show at most once every 3 days." Clicking any of its buttons restores daily.

<!-- shot: today-settings | "Home "Today"" in "Workspace settings → Personalization": seven category switches, one marked as shown less often with "Show daily again" -->

## When it checks

- **The first check after 08:00 every day** (workspace time zone) is a full one covering all seven categories.
- **Every hour after that**, it checks rule alerts, things waiting for you and connection status again.
- "Yesterday" follows the ontology's time zone.
- It's only calculated for people who opened Home in the last 14 days. For someone who hasn't been around for a while, the next visit first shows "Kumi is looking at what changed today…", and the result arrives shortly.

## What you'll see when it's done

- An item you've handled disappears ("This goes away once it's handled").
- When there's nothing worth looking at, it says "All clear today — nothing needs your attention".
- Next to the title it says "checked {time}", telling you when this result is from.

## Common situations and limits

- **Some data couldn't be fetched this time**: a line below says "Couldn't get stock this time. Kumi will check again on the hour", and expanding it shows the reason ("the platform was too slow this time", "the platform is busy right now", "authorization expired — reconnect it", "the platform returned an error this time"). Incomplete data is never used to draw conclusions.
- **When offline**: it says "You're offline. Showing the last results; this refreshes when you're back".
- **"Waiting on you" and "Connections to re-authorize" can't be removed from the Home layout**; you can only turn their alerts off in settings.
- **When a workspace-shared connection expires, only the owner is alerted**; when an account you connected yourself expires, you're alerted.
- **Ad landing pages need both an ad platform and Ptengine connected**, and ads whose landing pages carry a campaign parameter (or campaign names that match the site's campaign parameters). With only one side connected, this category doesn't appear. It's most accurate when the ad account, the Ptengine site and the ontology use the same time zone; otherwise "yesterday" is cut differently and alerts may be missed or extra.

## Common questions

<details>
<summary>"Today" is always empty?</summary>

When there are no changes worth looking at, it says "All clear today". If you've only just connected data and the 08:00 full check hasn't run yet, metric changes, goal progress and stock won't appear yet; refresh later. After you connect a new platform (for example Ptengine), it checks again right away.
</details>

<details>
<summary>Why can't I see a colleague's rule alerts?</summary>

"Today" only includes rules that alert you. To follow one too, click **Notify me too** in the rule. See [Create an automated rule with one sentence](/en/today/rules/).
</details>

<details>
<summary>The numbers from "Take a look" differ from what I get when I ask myself?</summary>

"Take a look" uses the numbers from the moment Home checked. If platform data updated afterwards (for example, conversions being backfilled), asking yourself uses the latest. Both use the same definitions.
</details>

For more symptoms, see [Automations didn't run, rules didn't alert, or got paused](/en/troubleshoot/automations/).

## Related articles

- [Create an automated rule with one sentence](/en/today/rules/)
- [After a rule fires: notify, ask an agent to analyze, prepare actions, run automatically, and undo](/en/today/rule-responses/)
- [Watch your ads every day](/en/scenarios/daily-ad-watch/)
- [Notifications and "Waiting for you"](/en/today/notifications/)
