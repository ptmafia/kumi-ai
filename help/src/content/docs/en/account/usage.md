---
title: "Usage: broken down by source, member, assistant and model"
description: "In \"Workspace settings → Usage\", see where credits went: this period, last period or the last 30 days, broken down by source, member, assistant or model, and export the details as CSV."
type: how-to
audience: human
assets: [conversation, app, automation, model]
capabilities: [T12]
philosophy: [traceable-numbers, everything-is-an-asset]
roles: [owner, editor, member, viewer]
verified: 2026-10-25@fff2ba85
---

The "Usage" page answers one question: where did the credits go? For example, mid-month you notice 70% of your 40,000 credits are already used. Open Usage and look by source, and you find "Automated rules" account for 30%; look by member, and it turns out Kobayashi turned on "ask an agent to analyze" for the "Silver-Gray Runner ROAS drops below 2" rule and set it to check every hour. Once you know why, you can adjust the rule, switch model tiers, or buy credits in advance, instead of only finding out when credits run out.

Why break it down like this? Conversations, apps, automations and automated rules in Kumi all run on their own and use credits on their own, and the more of these assets you have, the more you need to see how much each kind uses (see [Everything is an asset](/en/philosophy/everything-is-an-asset/)). The numbers in Usage follow the same definitions as the numbers shown in conversations, so they match (see [Get it right, and be able to say how](/en/philosophy/traceable-numbers/)). By the end of this page you'll be able to see who, which feature and which model uses the most credits, and when credits will run out at the current pace.

:::note[Before you start]
- **Who can see it**: every role has the **Usage** section. Owners and Editors see the whole workspace; Members and Viewers only see their own (the header says "Credits you've used yourself, by source, assistant, or model.").
- **Where**: account menu → **Workspace settings** → **Usage**. Members also land here when they click the plan row under the workspace name in the account menu.
- **Plans**: available on every plan. Unbilled workspaces record usage as usual, just without limits.
:::

## The fastest way

Usage is only viewed on the settings page; Kumi doesn't read this table. You can ask it for ways to save credits first:

> We're using credits fast this month. What might be using them up?

> Which model tier is cheapest for everyday questions? How much does asking an agent to analyze in automated rules cost?

> Once we connect our own model account, which usage still uses credits?

## What Kumi does and what you do

| Kumi does | You do |
|---|---|
| Records every model request and every stretch of execution service minutes: who, source, assistant, model, tokens, credits | Check regularly to find what uses the most credits |
| Forecasts how much this period will use at the last 7 days' pace and whether credits last until the period ends; alerts owners and editors when they're expected to run out early within a week | Buy credits or adjust usage in advance |
| Still records tokens for calls with your own API key, marked "No credits used" | Decide which tasks to switch to your own key |
| Writes times in your time zone when exporting | Export CSV when you need to reconcile |

## View usage step by step

1. Go to **Workspace settings → Usage**. At the top is **Credits this period**: "Used X · Y left" and a progress bar. The line below is this period's forecast: "At your pace over the last 7 days, this period will use about 35,000 credits, leaving about 4,700 when it ends on 2026-11-16.", or, in a warning color, "At your pace over the last 7 days, credits run out in about 3 days (2026-10-28), 20 days before the period ends. You'd need about 79,000 more to reach 2026-11-16."; with no recent usage it says no forecast is possible yet; when used up, it says "You've used all credits for this month". The forecast split by source is on "Plans & billing". For Members, this bar says "Workspace credits this period", so they know how much is left overall.
2. Under **Time range**, choose **This period**, **Last period** or **Last 30 days**.
3. Choose how to group: **By source**, **By member**, **By assistant** or **By model** (Members and Viewers don't have "By member").
4. Read the table: each row has a name, **Credits**, **Usage** and **Share**, with a **Total** row at the bottom.
5. For details, click **Export CSV** in the top-right.

<!-- shot: usage | "Workspace settings → Usage": the credits-this-period progress bar, time range and grouping, a table by source -->

## What each option means

| Option | Meaning |
|---|---|
| **This period** | The current credit period (the same as the period in "Plans & billing") |
| **Last period** | The previous credit period |
| **Last 30 days** | 30 days back from today, across periods |
| **By source** | What kind of thing the credits were spent on; see the table below |
| **By member** | Whose name it's recorded under: the person who started the run; API keys are recorded under the key's creator; conversations inside apps under the person using the app; removed members appear as "name (removed)" |
| **By assistant** | Which Kumi or dedicated agent used it; usage not tied to an agent (such as conversation titles) has its own row; deleted agents appear as "Deleted agent" |
| **By model** | Which model used it; the execution service has its own row |

Names that can appear in the **Source** column:

| Source | What it is |
|---|---|
| Conversations | Members' conversations with Kumi and agents |
| Apps | Apps calling agents |
| API Key | External systems calling with an API key |
| External AI clients | AI clients connected to Kumi through MCP |
| Automated rules | Conversations when automations and automated rules ask an agent to analyze |
| Evals | Quality evaluation running cases and judging |
| Building | Building ontologies, apps and skills |
| Agent drafting | Having Kumi draft an agent configuration |
| Conversation titles | Naming conversations automatically |
| Before/after comparison | Running benchmark questions before and after an ontology change |
| Reviewing unmatched terms | Reviewing terms agents couldn't match, and suggesting improvements |
| Memory updates | Noting personal memories after a conversation ends |
| Intent detection | Deciding which scenario ontology to use when there are several |
| Execution service (minutes) | Minutes spent running code, processing files and building apps, 1 credit per minute |

The **Usage** column: for model rows, it's the amount of text the model read and wrote (tokens, including context read again, consistent with what's shown in conversations) and the number of calls; for "Execution service" it's minutes. Rows marked "No credits used" in the credits column use your company's own model account (bring your own API key). Credits are shown by actual usage, not rounded. When a grouping exceeds 200 rows, the tail is combined into "N more".

**The exported CSV**: one row per model request or stretch of execution service minutes, newest first, with the columns: time, member, source, agent, model, own API key (yes / no), input tokens, cache hit tokens, cache write tokens, output tokens, execution service (minutes), credits, run ID. Up to 100,000 rows; beyond that, the last row says "Reached the export limit of … rows. Choose a shorter time range and export again". Members and Viewers only export their own details.

## What you'll see when it's done

- The table is sorted from most to fewest credits, with a share for each row.
- When there's no usage in the period, it says "No usage this period yet" (Members see "You haven't used anything this period"), explaining that it will list things here once members talk to agents, run apps or run evaluations.

## Common situations and limits

- **"Usage" matches the tokens in the conversation header**: both use the same definition (including cache hits and cache writes).
- **Execution service still counts with your own key**: execution service minutes always use credits, regardless of which model you use.
- **A credit period isn't a calendar month**: it follows the subscription cycle; "This period" follows the dates shown in "Plans & billing".
- **To reduce usage**: use Economy for everyday questions; turn off "ask an agent to analyze" in automated rules when not needed; leave the thinking level on "Auto" in ["Kumi assistant" settings](/en/team/kumi-settings/); switch frequent tasks to your own API key.

## If something goes wrong

For running out of credits and new questions not sending, see [Out of credits, hit a plan limit, not enough seats](/en/troubleshoot/plans-limits/).

## Related articles

- [Plans, credits, seats and billing](/en/account/plans-billing/)
- [Model connections: Kumi models and bringing your own key](/en/team/model-connections/)
- [Manage automations: who it runs as, taking over, pausing, quotas](/en/today/manage-automations/)
- [Quality and evaluation](/en/agents/quality/)
- Related ideas: [Get it right, and be able to say how](/en/philosophy/traceable-numbers/), [Everything is an asset](/en/philosophy/everything-is-an-asset/)
