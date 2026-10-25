---
title: Get an ad review automatically every Monday
description: Settle the definitions in the scenario ontology "Ad review," save the review method as a skill, and have a scheduled automation produce the report every Monday at 10:00 and save it to the Library. No more stitching spreadsheets together by hand on Monday morning.
type: scenario
audience: human
assets: [ontology, connection, automation, skill, file, conversation]
capabilities: [R04, R05, R06, O02, O05, S02, L02]
philosophy: [proactive, assets-as-context, everything-is-an-asset]
roles: [owner, editor, member]
verified: 2026-10-25@fff2ba85
---

The "weekly review" is a fixed Monday-morning routine for every paid media team: how much was spent last week, what ROAS was, how it compares with the week before, which campaigns to scale up, which to stop, and why. At "Kumi Demo," a running-shoe brand, Kobayashi, who runs paid media, used to start exporting Meta and Shopify data at 9:00 on Monday, match orders and calculate ROAS in a spreadsheet, and write it up as one page for Manager Wang, often not finishing until noon. With Kumi, Kobayashi builds it once, and from then on every Monday at 10:00 a review calculated with the team's definitions appears automatically in Kobayashi's and Manager Wang's notifications and is saved to the Library, ready to open in the weekly meeting.

The hard part of a review isn't writing it; it's redoing it every week with the same calculation and the same structure. If this week uses the platform-reported ROAS and next week switches to comparing against orders, the conclusions can't be compared over time. Kumi splits this job into three assets: the scenario ontology "Ad review" settles which metrics the review looks at and which dimensions to compare by; the skill "Weekly ad report" saves the review's structure and style; and an automation does it on schedule every week. Each of the three can be changed on its own, and once changed, every week follows the new version (see [No need to ask](/en/philosophy/proactive/) and [Assets are context](/en/philosophy/assets-as-context/)).

<!-- shot: scenario-weekly | The confirmation card for a new automation: time "Every Monday 10:00, next …," each run, result "Send to you, Manager Wang; also save to the library," action "Reports only — no ad changes" -->

## The assets in this scenario

| Asset | What it does here | How to build it in one sentence |
|---|---|---|
| Connections: Meta, Shopify | Meta supplies spend and platform-reported conversions; Shopify supplies the store's actual order amounts and new customers | "Connect Meta," "Connect Shopify" |
| Scenario ontology "Ad review" | References types such as campaigns and orders from the shared ontology and settles the metrics the review shows side by side: spend, ROAS (platform-reported), Shopify order amount and new customers, compared by week and by platform | "Build me a scenario ontology for ad reviews" |
| Skill "Weekly ad report" | Saves the review's structure: conclusion first, then the three campaigns that changed most, and finally next week's recommendations | "Save this review method as a skill" |
| Automation "Monday ad review" | Every Monday at 10:00, has Kumi run once as you and sends the result to the people you named | "Every Monday at 10:00, send last week's ad review to me and Manager Wang, and save it to the Library" |
| Result: report saved to the Library | Each run's answer is saved as an asset that recipients can open directly | Tick "Also save each result to the library" on the confirmation card |

## Build it from scratch

The steps below assume Meta is already connected (see [Daily ad watch](/en/scenarios/daily-ad-watch/)).

**Turn 1 · Do it once by hand first**

> **Kobayashi**: Make me an ad review for last week: spend, ROAS, comparison with the week before, the 3 campaigns that changed most, and recommendations for next week.

Kumi pulls data and calculates with the shared ontology's definitions, and gives a metric card, a comparison card and a written conclusion, with a source under every number. Doing it once first is a way to check that the structure and definitions are right.

**Turn 2 · Connect the store and build the review's scenario ontology**

> **Kobayashi**: For reviews I want to see Meta's spend and ROAS alongside Shopify's order amount and new customers. Build me a scenario ontology for ad reviews.

If Shopify isn't connected yet, Kumi first walks Kobayashi through connecting it in the conversation. Shopify has no built-in read-only template, so the first time the connection is saved Kumi shows a confirmation card, "New integration "Shopify": N actions," listing each action as "Read-only." Kobayashi clicks **Allow**, then enters the store address and access token as prompted (see [Connect Shopify](/en/data/shopify/)).

Then the build starts. The header shows "Building scenario ontology" and which step it's on; the 5 steps are: set the scope, see where the data lives, settle objects and relationships, settle metric definitions, then check and publish. The first confirmation card is "New scenario ontology "Ad review"," with "Uses N types from the shared ontology" and "You'll be the owner; it starts as a draft" underneath. Wherever Kobayashi needs to make a call, Kumi uses a question card with options and a recommendation, and Kobayashi can click "Use all recommendations."

In this scenario ontology, spend and ROAS (platform-reported) come from the ad platforms, and order amount and new customers come from Shopify. **They're compared side by side, not combined into a new ROAS**: platform-reported conversions and store orders are counted differently, and mixing them would be misleading. The last confirmation card publishes the scenario ontology, with a "Publish" button. Once it's published, when you ask for a review in this scenario, Kumi answers with the metrics and dimensions settled here, and card sources show the metric and definition and which platforms the data came from.

**Turn 3 · Save the method as a skill**

> **Kobayashi**: This review's structure works well. Save this review method as a skill called "Weekly ad report": one-line conclusion first, then spend, ROAS (platform-reported), Shopify order amount and new customers side by side, list the 3 campaigns that changed most and why, and finally recommendations for next week.

Kumi drafts the skill and shows the confirmation card "New skill "Weekly ad report"," and Kobayashi clicks "Allow." The skill appears under "Connections → Skills," and from then on Kumi uses it as needed when doing reviews (see [Skills](/en/skills/what-are-skills/)).

**Turn 4 · Hand it to an automation**

> **Kobayashi**: Every Monday at 10:00, use "Weekly ad report" to send last week's review to me and Manager Wang, and save it to the Library too.

Kumi shows the confirmation card "Create automation "Monday ad review"" with four lines:

- **Time**: every Monday at 10:00, next 11/03 10:00.
- **Each run**: Do last week's ad review using "Weekly ad report"… (editable directly)
- **Result**: Send to you, Manager Wang; also save to the library.
- **Action**: Reports only — no ad changes.

Click "Edit" to change the name, what each run does, what time it runs and whether it's saved to the Library. Kobayashi clicks **Create**.

**Turn 5 · Try it right away**

Kobayashi opens the "Workspace" menu → Automations, opens this automation and clicks **Run now**. A few minutes later the result appears in notifications, and the conversation list has a new conversation marked "Automation": "Monday ad review · 10/27."

**Turn 6 · Turn it into a one-page report (optional)**

> **Kobayashi**: Turn this review into a one-page report and save it, titled "Ad review, October week 4."

Kumi generates a page asset and saves it to the Library, where it can be shared with finance or the boss; see [Save answers, cards and pages as assets](/en/assets/save-answers/).

## How it runs every week

- **Runs on time**: every Monday at 10:00 (workspace time zone), it has Kumi run once as the creator with the creator's permissions at the time, and writes the result into a new conversation named "Monday ad review · month/day."
- **Who it goes to**: recipients get a summary of the conclusion in their in-app notifications, and by email too if the deployment has an email service configured. With saving to the Library ticked, the result is saved under the Runs as user's name and recipients get view access automatically.
- **Missed runs**: if a run is missed during service maintenance, the most recent one is caught up within 6 hours; anything older is recorded as "Missed."
- **Failures**: the reason is written in plain language. After 3 failures in a row it pauses and notifies you, and ""Monday ad review" stopped" appears in "Today."
- **Out of credits**: it doesn't run this time, and the run record states why.
- **When ads need changing**: if the review says "recommend pausing," the automation won't make the change itself; the "Action" line on the confirmation card says "Reports only — no ad changes." To have it prepare actions, change it to "Stops for your confirmation before any ad change."

## What gets more accurate the longer you use it

- **The skill becomes more like your team over time**: in the weekly meeting Manager Wang says "Add a comparison of Google Ads and Meta." Kobayashi tells Kumi "Add a channel comparison to Weekly ad report," and from the next week every review includes it.
- **Past conclusions**: every week's review is in the Library. When you ask "Why has ROAS kept falling this month?", Kumi looks at the conclusions of the last few reviews first instead of calculating from scratch.
- **Background**: decision records the team has written down (for example "For Singles' Day, move 20% of budget from Meta to Google") are cited, with source and date, when the review explains why.
- **Definitions change together**: once the team changes a definition (for example "Meta purchases count website purchases only") and republishes, the next review uses the new definition automatically.

## Variations

- **Ad platforms only, no store**: you don't need a scenario ontology; just use spend and "ROAS (platform-reported)" from the shared ontology.
- **Monthly review**: "Do last month's review on the 1st of every month at 9:00," and the time line reads "Monthly on day 1 at 09:00."
- **Promotion review**: when building the scenario ontology, say "This is a review of the Singles' Day promotion," and Kumi organizes it around the promotion period.
- **A big team**: each paid media lead creates their own automation with "only look at the campaigns I own" in "Each run," and Manager Wang creates a separate one for the big picture.
- **Getting reviews in an external AI tool**: see [Watch numbers and change budgets from the AI tool you already use](/en/scenarios/from-your-ai-tool/).

## Permissions and plans

- Members, Editors and Owners can create scheduled automations; Viewers can't. If someone else changes "Each run," who it's sent to, saving to the Library or the action, it runs as that person from then on, and the original creator is notified.
- Creating scenario ontologies and new skills needs Editor or above. The number of scenario ontologies depends on your plan: 1 on Free, 3 on Starter, unlimited on Pro and above.
- Each workspace can run automations at most 50 times a day (manual "Run now" included), with at most 100 scheduled automations. Each run uses credits according to usage.

## FAQ

<details>
<summary>If the creator leaves the team, will the automation keep running?</summary>

No. When the creator leaves or is changed to a Viewer, the automation pauses. The workspace Owner sees it under "Needs your attention" on the "Automations" page and can "Take over" (after which it runs as the person who took over) or delete it. See [Manage automations](/en/today/manage-automations/).
</details>

<details>
<summary>If I change the send time, will it switch to running as me?</summary>

Changing only the name, time or validity period doesn't change who it runs as. Only changing "Each run," the recipients, whether it's saved to the Library or whether it changes ads switches it to the person who made the change, and the confirmation card says "After you save, it will run as you, and the original creator will be notified."
</details>

<details>
<summary>If I delete the automation, are the reports it saved still there?</summary>

Yes. Deleting removes the automation and its run records, but results already saved to the Library are kept.
</details>

## Related

- [Scheduled automations: regular reports](/en/today/automations/)
- [Shared ontology and scenario ontologies](/en/ontology/public-and-scenario/)
- [Use and upload skills](/en/skills/use-skills/)
- [Daily ad watch](/en/scenarios/daily-ad-watch/)
- [Assets are context: Kumi understands you better the more you use it](/en/philosophy/assets-as-context/)
