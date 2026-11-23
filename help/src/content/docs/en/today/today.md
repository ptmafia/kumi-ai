---
title: "Home \"Today\": what to look at and what to do each day"
description: Nothing to set up. Once your data is connected, Home "Today" shows yesterday's key numbers every day, plus at most 3 things worth your attention — including what happens on your site after your ad money lands there. Each item says why it's there, and one click lets you follow up, see the reason or prepare the action to take. Dashboards you check often can live here too.
type: how-to
audience: human
assets: [automation, ontology, connection]
capabilities: [R01]
philosophy: [proactive, traceable-numbers]
roles: [owner, editor, member]
verified: 2026-10-26@11ca0463
---

"Today" on Home is a section under the message box: every morning Kumi goes through your data for you. When something needs your call, the very top is one line, "Decisions waiting on you: 3 · Most urgent: …", which opens "Waiting for you"; next comes **yesterday's numbers**: no setup needed, they're there from the day after you connect data. Below it go only the things most worth looking at, at most 3, each with a one-sentence conclusion, a one-line source with "Why this?", and one or two buttons. For example, the ad lead at "Kumi Demo" opens Kumi on Monday morning and sees, first, "2 campaigns: ROAS below 1.5 for 3 days in a row" with **Prepare to pause** next to it; second, "Featured product "Silver-Gray Runner" is low: 3 available"; third, "Yesterday's spend was ¥24,600, 30% above the 7-day average of ¥18,900" with **See why** next to it. The ad lead clicks **Prepare to pause**, unticks one item on the confirmation card, allows it, and is done in a minute. Along the way they glance at the row above, "Yesterday 10/24: ROAS 1.78 −39% vs. usual · Spend ¥9,408 about usual", click the ROAS cell, and keep asking in a conversation what changed. Teams with Ptengine connected also see ad landing page alerts such as ""2611_retarget" bounce rate up to 78%, ads still spending".

Dashboards only work if someone looks at them, and people don't look every day. Letting Kumi find topics on its own, on the other hand, means a pile of "findings" pushed every day until nobody reads them. "Today" works [without you having to ask](/en/philosophy/proactive/), but only from fixed checks: your rule alerts, significant changes in key metrics, goal progress, featured products running out, landing pages that can't hold ad traffic, connections that need reauthorizing; things waiting for your decision are summed up in the top line. Every number in a sentence can be traced to the check result, and clicking "Take a look" uses the same numbers rather than recalculating. See [Get it right, and be able to say how](/en/philosophy/traceable-numbers/). It's where the team's assets come together for you: the ontology supplies the definitions, connections supply the data, automated rules supply the alerts, and every day they go through everything for you first.

:::note[Before you start]
- **Who can see it**: Owners, Editors and Members. Viewers don't have this section.
- Kumi only checks with **your own permissions**. Other people's alerts and private content never appear in your "Today".
- Connecting one data source is enough for it to have content; you don't need to create rules or goals first. See [Connect data in a conversation](/en/data/connect-in-conversation/). Until something is connected, this section is a getting-started card, "Once your data is connected, Kumi tells you here every morning what changed", with **Connect data** (Owners and Editors) and **Upload a spreadsheet** below it; Members see "Connecting a platform needs an owner or editor". To make it watch more precisely, create a few [automated rules](/en/today/rules/).
:::

## The fastest way: tell Kumi in one sentence

> Anything I should pay attention to today?

> Good morning. What should I handle first today?

> What do I need to decide right now?

> Put goal progress first on Home.

For the first two, Kumi answers with this same Home result first (same definitions, same sentence, in a few seconds), then expands as needed; when you ask what you need to decide, the "Waiting for you" list appears as a card under the answer, and you can decide right there. The last one rearranges "Today". See [Layout: team defaults and personal adjustments](/en/ui/ui-config/).

## The top line: how many decisions are waiting on you

Confirmations waiting for your go-ahead in conversations, questions waiting for your answer, actions prepared by automated rules, reviews you're asked to give and access requests from members are all gathered in ["Waiting for you"](/en/today/notifications/). "Today" no longer lists them one by one; it puts one line at the top:

- When something is blocking: "**Decisions waiting on you: 3** · Most urgent: Landing pages not converting — campaigns: 2, Still spending: ¥5,300 yesterday · 2 more can wait", with **Open ›** on the right. The whole line is a button that opens "Waiting for you", with the most urgent item at the top.
- When only items that can wait are left (stopped automations, uncertified metric definitions, ontology changes to review): a lighter line, "2 can wait — look when you have time".
- When there's nothing: the line doesn't appear.
- Before any data is connected, when "Today" has nothing else to show, this line still appears: there can be things needing your call even without data.

This line, "Waiting for you N" in the sidebar and the browser tab title share the same number; decide anywhere and they all update together. Viewers don't have this line.

## Yesterday's numbers

The top row of "Today" says "Yesterday 10/24", with one cell per metric below it: the name, yesterday's value, and "+3% vs. usual" (compared with the average of the previous 7 days; when the change is very small it says "about usual"). Better is green, worse is red, and metrics like spend that aren't simply good or bad aren't colored. If fewer than 5 of the previous 7 days have data, only yesterday's value is shown.

- **Which metrics**: the key metrics in the definitions Kumi answers with. Metrics in "Goals & KPIs" come first, then ROAS, spend, sales and orders, up to 3. Click **Why these?** to see this explanation.
- **Click a cell**: follow up in a conversation, for example "Yesterday (2026-10-24) ROAS (platform-reported) was 1.78; the average for the previous 7 days (2026-10-17–2026-10-23) was 2.95. Break it down and show me what changed." Kumi continues the analysis with the same numbers.
- It comes from the same calculation as metric changes, with no extra data fetch, and updates at the full 08:00 check each day.

## What appears in "Today"

![Home: "Today" sits under the message box, each item with a one-sentence conclusion, a one-line source and one or two buttons](/screenshots/en/home.webp)

| Category | When it appears | What an item looks like |
|---|---|---|
| **Connections to re-authorize** | When a connection authorized with OAuth (for example Google Ads, GA4) fails to refresh its authorization and data can't be fetched | ""Google Ads" needs to be re-authorized" · "Until then, metrics and rules that use it can't get data" |
| **Featured product stock** | When a featured product your team recorded is out of stock or running low | "Featured product "Silver-Gray Runner" is low: 3 available" |
| **Ad landing pages** | Once an ad platform and Ptengine are both connected: ads keep spending but a campaign's visits suddenly bounce much more, or ad clicks don't reach the site | ""2611_retarget" bounce rate up to 78%, ads still spending" · "Spent ¥3,200 yesterday · 7-day bounce rate 52% · Meta × Ptengine" |
| **Rule alerts** | When an automated rule you created or that alerts you fired in the last 24 hours | "2 campaigns: ROAS below 1.5 for 3 days in a row" · "From your alerts · {time}" |
| **Goal progress** | When goals and KPIs are behind, over, or met | "ROAS 2.1, still short of the 2.5 goal" · ""November ROAS" · 6 days left · about 2.2 by the end at the current pace" |
| **Metric changes** | When a key metric yesterday differs clearly from its 7-day average | "Yesterday's spend was ¥24,600, 30% above the 7-day average of ¥18,900" |
| **On-site message ideas** | After Ptengine is connected and a profile imported: a featured product is running low or a seasonal theme just started, a related Kumi landing page is live on your domain, and that page has no on-site message yet; or the product behind a message created from such a card sells out | "On “CICA trial”, tell all visitors: “CICA Repair Serum is running low”" · "On-site message ideas · Popup · Based on: …"; "“CICA Repair Serum” sold out, but on-site message “Stock reminder” is still promoting it" |

How items are ordered: each one gets a fixed score (0–100), and higher scores come first. Kumi doesn't pick them on the spot.

| What the item is | Score |
|---|---|
| Connection needs reauthorization (nothing can be fetched until it's fixed) | 95 |
| Featured product out of stock | 90 |
| Automated rule has prepared an action | 88 |
| Product behind an on-site message from an idea card sold out | 86 |
| Ad landing pages: clicks not reaching the site | 85 |
| Ad landing pages: bounce rate jumped while ads keep spending | 80 |
| Goal behind, or going to exceed a limit | 75–85, higher the further off the goal |
| Metric change | 55–80, higher the further from normal, plus 5 if it got worse |
| Automated rule alert only | 72 |
| Featured product running low | 70 |
| On-site message idea | 62 |
| Goal met | 35 |

Ties are ordered by category, in the order of the "What appears" table above.

There are at most 2 items per category; if other categories don't fill 3 slots, this category fills in. If you chose a role when you started using Kumi, categories related to that role get 10 extra points (for example ads → ad landing pages, metric changes and rule alerts). If you or your team have reordered the "Today" sections or hidden some in the layout, the layout is followed.

The bar for a metric change: compared with the 7-day average, yesterday changed by at least 15% and clearly beyond normal fluctuation, and at least 5 of the previous 7 days have data. When data wasn't fully fetched, a source errored, or several currencies are mixed, no conclusion is drawn.

**Every item says why**: the end of the source line has **Why this?**. Click it for a one-sentence explanation, and click **Hide explanation** to collapse it:

| Category | What "Why this?" says |
|---|---|
| Metric changes | How far yesterday was below (or above) the 7-day average, beyond the usual swing (Kumi only flags changes over 15% that are also more than twice the usual variation) |
| Rule alerts | Which automated rule's conditions were met; you can pause or edit the rule any time in Automations |
| Featured product stock | Which featured-product record lists this product; if ads keep promoting it while stock runs out, that budget is wasted |
| On-site message ideas | Which featured-product record and which low-stock product, or which seasonal theme started on which day. The copy never states a count (stock keeps changing). Kumi only suggests: a draft is created only when you click **Generate draft**, and publishing still needs your confirmation. While the stock alert for the same product (main button **Prepare to pause**) is showing, this card doesn't appear |
| Goal progress | Which goal your team recorded; Kumi checks progress daily and says whether it's been reached, is over the limit, will go over, or hasn't kept up |
| Connections to re-authorize | The platform rejected Kumi's authorization; until you reconnect, Kumi can't get any of these numbers |
| Ad landing pages | Ads haven't slowed down but visitors from the campaign leave faster than usual; or ads got clicks but the site recorded far fewer visits (the page may be down, or the campaign parameter was lost on the way) |

## Ad landing pages: the money keeps going, the site doesn't hold it

Once an ad platform (Meta or Google Ads) and [Ptengine](/en/data/ptengine/) are connected, Kumi lines the two up by campaign every day to see what happens on your site after your ad money lands there. Two situations go into "Today":

| Situation | When it counts | What an item looks like |
|---|---|---|
| **Bounce rate jumped while ads keep spending** | Visits from this campaign bounced at least 15 percentage points more yesterday than over the previous 7 days (and at least 1.25 times as much); at least 30 visits yesterday; yesterday's spend didn't drop below 80% of the 7-day daily average | ""2611_retarget" bounce rate up to 78%, ads still spending" |
| **Ad clicks not reaching the site** | At least 50 ad clicks yesterday, but the site recorded less than half the usual visits per 100 clicks (previous 7 days); ads still spending | ""Brand Always On": 400 ad clicks yesterday, only 52 site visits" · "Spent ¥1,500 yesterday · usually ~85 visits per 100 clicks · Meta × Ptengine" |

When several campaigns are affected they're combined into one item; click **See the list (N)** to see which, each with its before/after numbers and yesterday's spend (for example "2611_retarget · bounce rate 52% → 78% · spent ¥3,200 yesterday").

- Bounce rate jumped: the main button is **Prepare to pause**, which shows a confirmation card to pause those campaigns; nothing happens until you allow it. (If an automated rule has already prepared pausing these campaigns in "Waiting for you", there's a single button instead, **Ready — in Waiting for you**, which takes you there to decide, so the same thing isn't done twice.) **Take a look** gives a table: spend yesterday, bounce rate yesterday, usual bounce rate (previous 7 days), site visits yesterday.
- Clicks not reaching the site: the main button is **Check landing page** — this can simply be a campaign parameter lost on the way while the ads still bring in business, so check before you decide. The table shows spend yesterday, clicks yesterday, site visits yesterday, visit rate yesterday and usual visit rate. **Prepare to pause** is the secondary button.

How campaigns are matched: by the campaign parameter (utm_campaign) actually carried in the ad's landing-page link, otherwise by the campaign name, case-insensitive. If one parameter matches several campaigns, or nothing matches, there's no alert — Kumi doesn't guess. Right after you connect Ptengine, "Today" checks again immediately instead of waiting for 08:00 the next day.

## Handle an item

1. **Read the one-sentence conclusion.** When a rule matched many items, click **See the list (N)** to see exactly which ones.
2. **Click the button on the right**:

| Button | What it does |
|---|---|
| **Take a look** | Opens a conversation that gives the answer directly, using exactly the numbers on Home; if the rule already has a conversation, opens it |
| **Check landing page** | For an ad landing page item where clicks aren't reaching the site: opens a conversation comparing clicks, site visits and visit rate, so you can check the page next |
| **See why** | Sends "Yesterday's spend was …, … above the 7-day average. Why?" to Kumi for analysis |
| **See what to adjust** | Sends "How is the goal going now? How far off is it, and what should we adjust?" to Kumi |
| **Prepare to pause** | Shows a confirmation card that prepares all the campaigns on the list to be paused at once; you can untick some, then click allow |
| **Generate draft** | On-site message idea card: creates an on-site message draft with the card's audience, page and line, and opens the editor once AI has written it. Nothing is published automatically; see [Say different things to different people with on-site messaging](/en/apps/onsite-messaging/) |
| **Stop it** | When the product behind an on-site message from an idea card sells out: Kumi shows a card to stop that message, and it stops only after you confirm |
| **Not needed** | On-site message idea card: hides this card for today |
| **Ready — in Waiting for you** | Replaces the buttons above when every object in a rule alert or landing-page item already has a prepared action in "Waiting for you"; opens "Waiting for you" |
| **Review and confirm** | Opens the conversation containing the action the rule prepared |
| **Re-authorize** | Opens the corresponding connection in **Connections** |

3. **If you don't want to see it**: click **×** ("Dismiss") in the top-right of the item and choose:
   - **Hide for today**: this item won't show again today.
   - **Stop showing "X"**: the whole category stops alerting. The notice has an **Undo** option.

## Keep the dashboards you check often here

For a dashboard (app) you look at every day, click **Add to Home** in its **⋯** menu (the app entries in the sidebar "Workspace" menu and the app page both have this menu). It then runs right on Home, under "Today", and the card header has **Open** and **⋯ → Remove from Home**.

- You can add up to 2. Adding another when Home is full shows "Home holds up to 2 dashboards. Remove one first."
- This only changes your own layout, and the notice has **Undo**. Owners can also add one to the team default in the Layout asset in the library (see [The interface is an asset too](/en/ui/ui-config/)).
- If the dashboard needs you to authorize it in the app first, the card says "Finish authorizing this dashboard in the app first, then you can see it right here on Home." with **Open the app to authorize**. If the app is deleted or no longer shared with you, the card says why, and you can click **Remove from Home** right there.

## What each setting means

Open **Workspace settings → Personalization**, or the gear next to "Today" on Home, and find the **Home "Today"** section. The description says "Every morning and on the hour, Kumi checks in the background and puts up to 3 things worth your attention under the home page input. It only uses fixed checks — when there's nothing, nothing is shown."

| Setting | Meaning | Default | What changes if you change it |
|---|---|---|---|
| One switch for each of the seven categories | Whether this category appears in your "Today" | All on | When off, this category no longer alerts; you can turn it back on any time. The "Waiting for you" line at the top isn't affected by these switches |
| **Show daily again** | Restores a category after it was automatically shown less often | — | Shows "Showing daily again" |

**Automatically showing less often**: when a category appears 3 times in a row without you opening it, Kumi switches it to at most once every 3 days; after 6 times in a row, once every 7 days. The settings say "You haven't opened these lately, so they now show at most once every 3 days." Clicking any of its buttons restores daily.

<!-- shot: today-settings | "Home "Today"" in "Workspace settings → Personalization": seven category switches, one marked as shown less often with "Show daily again" -->

## When it checks

- **The first check after 08:00 every day** (workspace time zone) is a full one covering all seven categories.
- **Every hour after that**, it checks rule alerts and connection status again. The "Waiting for you" line at the top doesn't follow this schedule: it refreshes when you open Home, when the window comes back to the front, and after you decide something elsewhere.
- "Yesterday" follows the ontology's time zone.
- It's only calculated for people who opened Home in the last 14 days. For someone who hasn't been around for a while, the next visit first shows "Kumi is looking at what changed today…", and the result arrives shortly.

## What you'll see when it's done

- An item you've handled disappears ("This goes away once it's handled").
- When there's nothing worth looking at, yesterday's numbers still show at the top, and below them it says "All clear today — nothing needs your attention".
- Next to the title it says "checked {time}", telling you when this result is from.

## Common situations and limits

- **Some data couldn't be fetched this time**: a line below says "Couldn't get stock this time. Kumi will check again on the hour", and expanding it shows the reason ("the platform was too slow this time", "the platform is busy right now", "authorization expired — reconnect it", "the platform returned an error this time"). Incomplete data is never used to draw conclusions.
- **When offline**: it says "You're offline. Showing the last results; this refreshes when you're back".
- **The "Waiting on you" and "Connections to re-authorize" sections can't be removed in the layout.** "Waiting on you" now always shows as the top line and doesn't move with the section order.
- **When a workspace-shared connection expires, only the owner is alerted**; when an account you connected yourself expires, you're alerted.
- **Ad landing pages need both an ad platform and Ptengine connected**, and ads whose landing pages carry a campaign parameter (or campaign names that match the site's campaign parameters). With only one side connected, this category doesn't appear. It's most accurate when the ad account, the Ptengine site and the ontology use the same time zone; otherwise "yesterday" is cut differently and alerts may be missed or extra.

## Common questions

<details>
<summary>"Today" is always empty?</summary>

Until data is connected, this is a getting-started card; it fills in once you connect. Once connected, when there are no changes worth looking at, it says "All clear today", with yesterday's numbers still at the top. If you've only just connected data and the 08:00 full check hasn't run yet, yesterday's numbers, metric changes, goal progress and stock won't appear yet; refresh later. After you connect a new platform (for example Ptengine), it checks again right away.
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
