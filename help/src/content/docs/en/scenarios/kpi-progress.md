---
title: Keep track of monthly goals and KPIs
description: Record monthly goals as the background "Goals & KPIs," and Kumi calculates the actual value, the attainment rate and the end-of-period forecast with the team's definitions, alerting you in Home "Today" when you fall behind. Then move goal progress to the top of "Today."
type: scenario
audience: human
assets: [ontology, connection, automation, layout, conversation]
capabilities: [O18, R01, R02, A06]
philosophy: [proactive, shared-understanding, traceable-numbers]
roles: [owner, editor, member]
verified: 2026-10-25@fff2ba85
---

Setting goals at the start of the month, checking progress mid-month and reviewing at the end is the monthly rhythm for team leads and paid media leads. At "Kumi Demo," Manager Wang set three goals for November: Meta ROAS (platform-reported) at least 3, total spend across all channels at most ¥6,000,000, and Shopify order total at least ¥18,000,000. These goals used to live in the weekly meeting slides, with progress calculated by hand every Monday; by the time anyone noticed mid-month that spend was over, it was often too late to adjust. With Kumi, Manager Wang records the goals in the ontology with three sentences, and from then on every morning Home "Today" tells Manager Wang which goal is behind and roughly where it will end the month at the current pace, with "See what to adjust" next to it.

Recording the goals isn't hard; the hard part is comparing them every day against "the actual value calculated with the team's definitions." The actual value must use the same definition and the same period as when you ask for numbers, or progress and reviews won't match (see [Get it right, and be able to say how it was calculated](/en/philosophy/traceable-numbers/)). Kumi records goals as the background info "Goals & KPIs" in the ontology, which specifies the metric, the target value, and whether the direction is "At least" or "At most." From then on, checks, answers and reviews all compare against the same metric (see [Ontology: your team's shared understanding of the business](/en/philosophy/shared-understanding/)), and when you fall behind it shows up in "Today" on its own instead of waiting for someone to ask (see [No need to ask](/en/philosophy/proactive/)).

## The assets in this scenario

| Asset | What it does here | How to build it in one sentence |
|---|---|---|
| Background info "Goals & KPIs" | Goal name, metric, target value, direction (At least / At most), start and end dates, and optionally a single channel, campaign or category to look at | "Note down the November goal: Meta ROAS at least 3" |
| The ontology's metric definitions | Which definition the actual value is calculated with, such as "ROAS (platform-reported)," "Spend," "Order total" | Available automatically once platforms are connected; for team definitions, see [Define a metric](/en/ontology/define-metric/) |
| Connections: all connected platforms | Provide the actual values | "Connect Meta," "Connect Shopify" |
| Goal progress in Home "Today" | Checks goals in effect today every day: met, behind, over, or on pace to go over | Nothing to build; once goals are recorded, they're checked |
| Automated rule (optional) | For earlier or more detailed alerts | "Alert me when spend this month goes over 5 million" |
| Layout | Puts goal progress first in "Today" | "Show goal progress first in Home "Today"" |
| Result: metric cards | Actual value, goal, gap, and projection to the end of the period at the current pace | "How are the November goals going?" |

## Build it from scratch

**Turn 1 · Record the goals**

> **Manager Wang**: Note down the November goals: Meta ROAS (platform-reported) at least 3, total spend across all channels at most 6 million, Shopify order total at least 18 million, all from 11/1 to 11/30.

If the ontology doesn't have a "Goals & KPIs" kind yet, Kumi first adds it from a built-in template. Then it shows a confirmation card for the records, listing each field of the three goals: goal "November Meta ROAS," metric "ROAS (platform-reported)," target value 3, direction "At least," start date, end date, channel "Meta"… Manager Wang checks them and clicks Allow.

**Turn 2 · Check progress right away**

> **Manager Wang**: How are the November goals going?

Kumi calculates each goal's actual value with the same metric and the same period, and gives metric cards:

> **Kumi**: As of 11/12 (40% of the period has passed):
> - November Meta ROAS: 2.6, goal at least 3, short by 0.4.
> - Total spend across all channels: ¥2,710,000, limit ¥6,000,000; at the current pace, about ¥6,780,000 by the end of the period, which would exceed the limit.
> - Shopify order total: ¥7,950,000, goal ¥18,000,000; at the current pace, about ¥19,880,000 by the end of the period.

Each number has its source underneath: the metric and definition, and which platforms the data came from. Click "How it's calculated" to see the exact calculation and period. End-of-period forecasts are only given for metrics that can be summed (spend, order total); ratios such as ROAS aren't projected.

**Turn 3 · See what to adjust**

> **Manager Wang**: Spend is going to go over. Where should we cut?

Kumi breaks spend and ROAS down by campaign, points out the campaigns with the lowest ROAS and highest spend, and makes recommendations checked against the "Strategy & principles" background (if the team has recorded any, for example "Meta's share of spend no more than 60%"). If something really needs pausing or a budget change, a confirmation card appears and a person makes the call (see [Pause underperforming campaigns and shift budget](/en/scenarios/pause-and-budget/)).

**Turn 4 · Put goal progress first in "Today"**

> **Manager Wang**: Show goal progress first in Home "Today," then metric changes.

Kumi shows a layout confirmation card with "Now" and "After" mini previews side by side, with items that moved marked "Moved." Manager Wang clicks **Apply**, Home switches to the new order immediately, and a note at the bottom says "Layout updated · Undo." As the Owner, Manager Wang can also say "Make it the team default too," which changes the default layout for the whole team; each person's own adjustments still apply on top (see [Your layout is an asset too](/en/ui/ui-config/)).

**Turn 5 · The next morning**

The first item in Home "Today": "Spend on pace for about ¥6,780,000, over the ¥6,000,000 limit," with a line underneath, ""Total spend across all channels" · 18 days left," and the button **See what to adjust**. Click it, and Kumi continues in a new conversation with the same numbers, without recalculating.

**Turn 6 · End of the month**

> **Manager Wang**: Which November goals did we end up meeting? Turn it into a one-page review and save it.

When a goal is met, that item in "Today" reads "…, goal of … met," and its button changes to "Take a look."

## How it runs every day

- **Daily checks**: every day from 08:00 (workspace time zone), it calculates the actual value and attainment rate, with the team's definitions, for goals in effect today (up to 3). There are four outcomes: met, behind, over (for limits), and on pace to go over. "Behind" is only reported after 20% of the period has passed, to avoid noise at the start of the month.
- **Sorting**: items follow fixed rules: connections that need reauthorizing and featured-product stockouts come first; goals that are behind or will go over come before ordinary metric changes; goals that are met come later. If you've changed the order of the sections in "Today," your order is used.
- **Key metrics**: metrics recorded in "Goals & KPIs" also take priority as key metrics when "Today" looks for anomalies.
- **When data can't be fetched**: when a platform times out, rate-limits or authorization has expired, "Today" says "Couldn't get … this time. Kumi will check again on the hour," and never says "All clear today."

## What gets more accurate the longer you use it

- **Consistent definitions**: goals, progress and reviews all use the same metric definition; once a definition is changed and republished, progress is calculated the new way.
- **Memory**: Manager Wang once said "I only look at the Japan market," so Kumi recorded it in "About you" and looks at goals by the Japanese accounts by default from then on.
- **Decision records**: mid-month, say "Note this down: from 11/12, cut the Meta budget by 10%, because spend is going over," and the month-end review cites it when explaining.
- **Faster next month**: say "December goals same as November, but with ROAS at 3.2," and Kumi records them with the same structure.

## Variations

- **Goals by channel or campaign**: write "Channel: Meta" or "Campaign: BF_SilverGray_Main" in the record to look at just that.
- **CPA limits**: choose "At most" as the direction, and it alerts you when exceeded.
- **Quarterly goals**: set the start and end dates to the whole quarter, and "Today" tracks progress the same way.
- **More detailed alerts for yourself**: turn "Alert me when ROAS drops below 2.5" into an automated rule; see [Create an automated rule with one sentence](/en/today/rules/).

## Permissions and plans

- Recording goals requires being able to edit the ontology (Editor or above); Members can ask about progress.
- "Today" checks against the ontologies and data each person can see; Viewers' Home has no "Today."
- Anyone can change their own layout; only the Owner can change the team's default layout. The "Waiting on you" and "Connections to re-authorize" sections must stay and can't be removed; "Waiting on you" is always the top line of "Today".

## FAQ

<details>
<summary>Why does the ROAS goal have no "at the current pace, about … by the end of the period"?</summary>

ROAS is a ratio and can't be projected to the end of the period by day count; end-of-period forecasts are only given for metrics that can be summed, such as spend and order total.
</details>

<details>
<summary>Why were there no goal alerts in "Today" for the first few days of the month?</summary>

"Behind" is only judged after 20% of the period has passed; goals that are met or will go over a limit show up earlier. You can also ask "How is goal progress?" at any time.
</details>

## Related

- [Background info and external signals](/en/ontology/context-signals/)
- [Home "Today"](/en/today/today/)
- [Your layout is an asset too](/en/ui/ui-config/)
- [Get an ad review automatically every Monday](/en/scenarios/weekly-review/)
- [Get it right, and be able to say how it was calculated](/en/philosophy/traceable-numbers/)
