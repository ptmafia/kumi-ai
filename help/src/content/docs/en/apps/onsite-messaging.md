---
title: Say different things to different people with on-site messaging
description: Start from an ontology segment or a plan persona. AI writes the popup or sticky bar, it runs on your landing pages and site, Ptengine decides who sees it and when, and the results flow back into the ontology.
type: how-to
audience: human
assets: [app, ontology]
capabilities: [P19]
philosophy: [one-gate, assets-as-context, everything-is-an-asset]
roles: [owner, editor]
verified: 2026-11-24@c20abec3
---

After this page you can show the right line, at the right moment, to a specific group of visitors on your landing pages or site. For example: the ontology says only 300 CICA trial kits are left, and the "Seasonal sensitive · returning, not claimed" segment came back 1,240 times this week but rarely claimed. On the CICA trial page, when they're about to leave, a popup says "This batch of trial kits is saved for you" with a short email form. You say one sentence, AI drafts it, you take a look and publish. Ptengine decides in the visitor's browser who belongs to the segment and when to show it, so only they see it.

Why it works this way: an on-site message is an asset in the Library, next to your landing pages and forms (see [Everything is an asset](/en/philosophy/everything-is-an-asset/)). The audience isn't a hand-written list of conditions; it's a segment already in your ontology or a persona from a plan, and the copy cites real stock numbers and the persona's job to be done, so every line AI writes has a source (see [Assets are context](/en/philosophy/assets-as-context/)). Every step real visitors will see—publishing, updating delivery, stopping—only happens after you click the confirmation card, even when Kumi starts it (see [Everything with consequences goes through one gate](/en/philosophy/one-gate/)).

:::note[Before you start]
- **Who can do this**: workspace **Editors** and above with edit access to the on-site message; publishing, updating and stopping also need edit access to its Ptengine profile. On-site messages are visible to workspace members by default (the team should know what visitors are being told), and you can change that.
- **You need a Ptengine profile**: popups and sticky bars are shown by the profile's tracking code in the visitor's browser, so [import a Ptengine profile](/en/data/ptengine-profiles/) first. With no profile, none of the entry points appear.
- **Where it runs**: Kumi landing pages must be [published to your domain](/en/apps/custom-domains/) and the domain must belong to the profile. Pages on your own site need the profile's tracking code. You can always draft first; Kumi checks before publishing.
- **The profile's Ptengine plan includes on-site messaging**. Segment targeting and page-event triggers need the matching plan features; if they're missing, Kumi explains and offers an alternative.
:::

## The quickest way: say it in a conversation

In a landing page's AI panel, a plan session or any conversation:

> Remind returning visitors who haven't claimed the trial that stock is low when they're about to leave the CICA trial page, and let them leave an email to claim it.

> Make the popup headline gentler, no pressure.

> Publish this popup.

> How did this popup do this week?

Kumi creates drafts, changes copy, audience and rules, and reads the data directly (nothing reaches visitors, and it can be undone). Everything to do with delivery—starting it, updating it, stopping it, retrying or abandoning a step that got stuck, ending an A/B test—plus deleting, shows a confirmation card in the conversation that says who sees it, on which pages and when; nothing happens until you click, even if you turned on auto-approve in **Kumi assistant** settings. When you ask Kumi to stop a message, it doesn't record a learning by default; only when you say something like "stop it and record how it did" does it tick **Record a learning when stopping** on the stop card. You can also tick or untick it yourself on the card and add a note.

## What Kumi does and what you do

| Kumi does | You do |
|---|---|
| Writes the popup or sticky bar copy from the segment or persona, page and sentence you chose; suggests timing and frequency; writes a line on why, citing evidence from the ontology | Review and change what you want |
| Checks whether your site's page has the tracking code; keeps rules following a page when its address changes | Install the code or publish the page to your domain when asked |
| Checks for conflicts on the same page, audience or position | Decide whether to stagger or merge |
| Publishes, updates and stops step by step in the background, verifying the settings in Ptengine; visitors never see a half-finished version | Click **Start delivering** / **Update delivery** / **Stop** on the card |

## Step by step

### 1. Create: three starting points, one step to a draft

The new-message dialog opens from places you already use:

- **Library**: **New → On-site message…**, or set **Type** to **On-site messaging** and click **New on-site message**. When there are none yet, the list offers the three starting points.
- **Ontology › a segment**: open a segment and click **Create an on-site message for this segment**. Messages already aimed at this group are listed below.
- **Plan › a persona card in messaging**: the **On-site messaging ▾** button at the card's top right → **Create an on-site message for this persona**, or **Create on-site messages for all personas** (one per persona).
- **Landing page Optimize tab**: **On-site messaging** next to **A/B test** on the landing page's **Optimize** tab lists what's delivered on this page (live, draft, stopped); **New on-site message** preselects this page. When messages are live, the status bar at the top of the **Publish** tab shows an **N on-site messages live** tag that brings you here.
- **Ptengine profile details**: the **On-site messages on this profile** row.

In the dialog:

1. **Write a sentence**: who to talk to, when, and what to say (optional if you pick a segment or persona).
2. **Pick a starting point**: **From an ontology segment** (a Ptengine segment of the profile), **From a plan persona** (its JTBD, appeal axes and core copy come along) or **One sentence** (just your sentence; AI works out who it's for and the format, and asks you to confirm first). Opened from an entry point, the starting point is already chosen.
3. **Format**: **Popup** (center or bottom right) or **Sticky bar** (top or bottom, floating over the page without pushing it down). With **One sentence** you skip this; it follows your sentence.
4. **Where it shows**: **Kumi landing page** (pick one; below it says whether it's on the profile's domain) or **Your site URL** (Kumi fetches the page once and looks for the tracking code: found, not found, or the domain isn't tracked by the profile yet). If it's not found, see **How to install**, or tick **I installed it via a tag manager**. If Kumi can't tell which profile the URL belongs to, choose one.
5. Click **Generate draft** (if something is missing, the button says **One more step: …**). AI takes about 20 seconds and ticks off each step in the dialog (create the draft, check the page, set timing, write the copy); you can **Cancel**. If it fails, you get a plain reason such as "The model isn't responding right now. You can retry." (the raw error is under **Technical details**), then **Retry** or **Start from a blank draft**. When it's done, the editor opens.

With **One sentence** the button is **See how AI reads it**: AI first restates three things: **who** (one of the profile's segments, a few conditions, or plainly "all visitors" when your sentence doesn't say who), **format and position**, and **which page**. Click any of them to change it. Nothing is created until you click **Generate with this**, and the audience is saved exactly as confirmed; if the reading is off, **Edit the sentence**.

For all personas, the dialog lists them with checkboxes; **Generate N drafts** writes them one by one, each with copy written for that persona's JTBD. The list then shows each one's copy and audience; personas not linked to a segment yet are marked **No segment yet**, and **Choose a segment** fixes it in place. Then open each or **Publish together…**: the card has one row per persona (name, copy, audience), and anything that can't be published yet sits at the top, naming the message and what's missing.

Drafts don't reach visitors and can be deleted.

**Kumi also suggests them**: when the ontology has something worth telling visitors, Home "Today" shows an **On-site message ideas** card—a featured product you track is running low, or a seasonal theme just started—as long as a related Kumi landing page is live on your domain and doesn't already have an on-site message. The card says which page, who (the persona from the page's source plan that's linked to a segment, otherwise all visitors), the one-liner and the evidence. The copy only says stock is running low, never a count (stock keeps changing, so a number would soon be wrong). While the stock alert for the same product is showing (its main button is **Prepare to pause** for the ads), this card doesn't appear, so you're never pausing ads and promoting the product at once. Only **Generate draft** creates a draft and has AI write it; nothing is published automatically, and publishing still needs your confirmation. **Not needed** hides it for today. If a message created from such a card is live when the product sells out, "Today" says "“X” sold out, but on-site message “Y” is still promoting it", and **Stop it** has Kumi show a stop confirmation card—it never stops on its own.

### 2. Creative: edit the popup itself

The editor is the same as the landing page editor: tabs **Creative | Targeting** at the top (plus **Data** once it has run) and **Publish…** on the right.

On **Creative**, the canvas shows the target page with the popup at its real size; switch PC / phone and **Focus popup** / **Whole page**. Components are the set that fits a popup: heading, text, image, button, coupon code, Kumi form and container; the close button in the top-right corner must stay. The AI panel shows the evidence on top (segment, persona JTBD, real numbers from the ontology), and you can ask for three versions or a different tone; applying is one change you can undo. **Popup settings** cover mask, size, look and position; **Checks** lists what to fix before publishing (for example, no full-screen mask on phones), most with a one-click fix.

### 3. Targeting: who, where and when

The **Targeting** tab has cards on the left and, on the right, a one-sentence summary of how it will run plus warnings:

| Setting | Options | Default |
|---|---|---|
| **Audience** | Ontology segment / plan persona / rule-based segment / all visitors; click **Change** | Whatever you started from |
| **Pages** | Kumi landing pages (rules follow the page if its address changes); your site by URL **equals / starts with / contains**, several allowed, plus **exclusions** | The page chosen when creating |
| **Timing** | N seconds after entering / scrolled to N% / on exit intent / N seconds of no activity / when something happens on the page (Kumi landing pages only: viewed a section without clicking, started a form without submitting, clicked a button) | Popup after 5 seconds, sticky bar immediately |
| **Frequency and dismissal** | At most once per visit / once per visitor / every page view; optionally stop showing it to visitors who closed it, clicked a button or submitted a form | Once per visit |
| **Position, devices and schedule** | Popup center / bottom right, sticky bar top / bottom; all devices / desktop only / phones only; start now or at a set time, run indefinitely or until a set time (profile time zone) | Center or top, all devices, start now |
| **Goal** (optional) | Submitting the Kumi form in the popup / a conversion goal already in the profile | None |

A few notes:

- **On exit intent** only works on desktop; on phones it shows after a dwell time instead, and the screen says so.
- If a **plan persona** isn't linked to a Ptengine segment yet, click **Let AI suggest segments**: AI compares the persona's JTBD with the profile's segments, picks at most two and says why each fits; if none does, use **Build from the persona**. **Use it and link it to the persona** records the link in the plan (you can undo it) so next time the persona uses it directly. **Rule-based segments** only use conditions Kumi can translate exactly (new or returning, source and UTM, landing page, device, country or region); for anything finer, create a segment in Ptengine and pick it here.
- **When something happens on the page**: on publishing, Kumi republishes the page with a small trigger snippet and removes it again after stopping.
- When the **goal** is the Kumi form in the popup, it's counted from responses Kumi receives (attributed to this message), not in the Ptengine campaign report. When it's a Kumi form that's already on the page (not in the popup), it's tracked as a Ptengine conversion goal that counts submissions of any Kumi form on that page. The confirmation card says which applies.
- When drafting, AI suggests timing, frequency and devices from this message's audience, page, format and real data, and applies them for you. **Why AI suggests this** on the right shows the reasoning; **Restore my settings** goes back to what you had, and you can **Apply suggestion** again later.
- If the copy asks visitors to leave an email or sign up, AI puts one of your published Kumi forms in the popup; without a suitable form, the copy doesn't make that promise.

Drafts and stopped messages save as you change them (undo step by step with ⌘Z or **Undo**). For a live message, changes stay local: a bar at the bottom lists what hasn't gone live, and **Update delivery…** makes it reach visitors after you confirm; or **Discard changes**.

Conflicts show up on the right: if the same page already has a live popup for the same group (or all visitors), you're told both may show in one visit; **Stagger: show this one at half scroll** (or on exit intent) moves this one's timing so the two no longer overlap. If the same page already has a sticky bar in the same position, you can't publish and get **Move to bottom** / **Open that one**. Anything still missing before publishing (the plan lacks segment targeting, your site lacks the code, the page isn't on your domain) is listed on the right with a button.

### 4. Publish, update delivery, stop

Click **Publish…** at the top right. The card shows format and copy, audience, each page, timing, frequency, devices, schedule and profile, plus "each visitor who sees it counts toward the monthly reach of the profile's Ptengine plan". After **Start delivering** it runs step by step in the background, ticking each step; you can leave the page. If a step fails it stops there with the reason, visitors never see a half-finished version, and you can **Retry** or discard.

To change copy, audience or rules while it's live, use **Update delivery…** in the bar at the bottom: the card lists only what changed and highlights audience and page changes. After **Stop delivering…** in the top bar, visitors no longer see it and the data is kept; you can **Restart…** later (confirming again).

If someone changed the message's settings directly in Ptengine, the top bar says **Changed in Ptengine** and offers two fixes: republish with Kumi's settings, or update Kumi to match Ptengine.

**When a page moves or goes offline**, on-site messages delivered on a Kumi landing page follow the page, without asking you again:

- **New address** (for example from the Kumi address to your domain, or a new path): messages on the page update their delivery to the new address automatically, acting as the person who last confirmed publishing or updating the message (or the person who changed the page, if that person has left the workspace).
- **Taken offline**, or moved off your domain: messages delivered only on this page stop automatically (data is kept and you can **Restart…** later); messages also delivered on other pages just drop this page and keep running.

The landing page's take-offline confirmation, the publish dialog and the address confirmation spell out the impact first, for example "Taking the page offline also stops 1 on-site messages delivered on it: “Reminder when form filling stalls”" or "2 on-site messages on this page will be updated to the new address: …"; when you ask Kumi to change the address in a conversation, the confirmation card says the same. If a message is in the middle of publishing or updating, it catches up once that step finishes.

### 5. Not sure? Make it an A/B test

When you're not sure a popup helps at all, or which of two messages works better, don't guess. On the **Targeting** tab, below the target, turn on **Make an A/B test** and let Ptengine split visitors into two groups:

- **Show vs. hide**: some visitors (the control group) don't see it, and you compare whether people who see it complete the goal more often. It answers "does this on-site message actually help?"
- **Two creatives**: version B is another version of the copy or images for the same message. Click **Edit version B** (or switch to **Version B** at the top of the Creative tab, ⌥B) and change only copy, images and buttons; position, overlay and size are shared. You can also tell the AI "change version B's headline to…".

Traffic (half each by default) and winner criteria (by default at least 100 conversions per version, at least 7 days, 95% win probability) work the same as [A/B tests on landing pages](/en/apps/ab-tests/). Winners are judged by a Ptengine conversion goal, so the target has to be one of the profile's conversion goals (or a Kumi form on the page). Submissions from the Kumi form inside the popup don't reach Ptengine, so they can't decide a winner. If the profile's Ptengine plan doesn't include A/B tests, the switch is disabled with an explanation and **Upgrade in Ptengine**.

While it's live, turning the A/B test on, changing it or turning it off goes through the **Update delivery…** card like any other change, with the A/B test line highlighted.

Once it starts, the top of the **Data** tab shows the A/B test panel: a one-line verdict (not enough data yet / waiting on win probability or days / who won) with an estimate of days left, each version's viewers, conversions, conversion rate, uplift and win probability, and progress on each winner condition. The person who created the message is notified once when a winner is found. To wrap up:

- **Keep "X" and continue…**: ends the A/B test and keeps only the winning version, and the message keeps running (it doesn't stop). If you keep version B of two creatives, version B becomes the message's creative (one revision you can undo on the Creative tab; after undoing, **Update delivery** again for visitors to see it). You can't end the test while there are changes that aren't delivered yet, or while the message has been changed in Ptengine: **Update delivery** or discard the pending changes first. You can also tell Kumi "keep version B and keep it running" and it shows a card to end the A/B test.
- **Not showing it did better**: the message isn't helping, so the panel suggests **Stop this on-site message…** (the stop card records a learning by default). Hide itself can't be kept running.

When there's enough data, the learning (who won, by how much, which version you kept) is saved to the ontology so the AI finds it when you plan or propose next time. If either version has fewer than 100 viewers, or too few conversions, nothing is recorded, so a tiny sample doesn't skew later decisions.

### 6. Read the data and record learnings

Once a message has been delivered, its editor gets a **Data** tab that answers "is this popup working for this audience?". At the top, pick **Since launch / Last 30 days / Last 7 days**; below is a row of five numbers:

| Metric | How it's counted |
|---|---|
| **Viewers** | People who saw it (unique) |
| **Click rate** | People who clicked a button in it ÷ viewers |
| **Close rate** | People who closed it ÷ viewers (lower is better) |
| **Form submissions** | Responses Kumi received from this message, with the submit rate; if the message has no Kumi form, it says so |
| **Goal rate** | Without a goal it says "No conversion goal (set one under Delivery)"; a Ptengine conversion goal is prefixed with "Ptengine goal:" |

**Where the numbers come from**, just below, explains the sources once: views, clicks and closes come from Ptengine; form submissions are the responses Kumi received (the popup's form lives in Kumi, and its responses, leads and notifications carry this message as their source); when the goal is the Kumi form in the popup, conversions = Kumi responses and don't appear in the Ptengine campaign report. So if the numbers differ from Ptengine's campaign report, go by the source stated here. Further down are **By day** (a trend once the message has run for two days, switchable to **Table**; each day counts unique people separately, so adding days exceeds the total, and Ptengine may still fill in the last two days), **By device** (desktop / mobile) and **Changes during delivery**; **Open report in Ptengine** is at the top right.

Ptengine's numbers update about every hour; **Refresh data** fetches them again right away. Notices you may see:

- **Not enough data yet—hold off on conclusions**: under 100 viewers the numbers will still move as more visitors arrive; watch them rather than changing things.
- **24 hours since launch and no one has seen it**: shown only while views are still 0. Usually the page doesn't have this profile's tracking code (if it's installed through a tag manager, make sure that's published), or the page address or audience rules don't match. The creator is also notified once; as soon as there are views, the notice goes away.
- **Click rate down N days in a row** (from 3 days): the creator is notified once as well.

**Ask AI to review** reads the message's data, copy, audience and past learnings and gives one or two suggestions—swap a piece of copy, change timing or frequency, or switch to another segment—each with the numbers behind it. **Apply** makes one draft change you can undo; for a live message, visitors don't see it until you confirm **Update delivery…**. Under 100 viewers, AI doesn't review.

A **learning** freezes how the message did into one sentence in the ontology, for example "To the 'returning, seasonal sensitive skin' audience, on the 'CICA page', on exit intent, showed 'Only 300 trial kits left': 3,400 viewers in 14 days, 12% click rate, 214 form submissions". Kumi finds it the next time you plan or propose. There are three ways to record one: tick **Record a learning when stopping** in the stop dialog (ticked by default in the editor; unticked by default when Kumi stops it from a conversation), **Record a learning…** by hand on the Data tab, or automatically when an A/B test ends. All need at least 100 viewers: when stopping with fewer, nothing is recorded even if ticked (the notice says why), and the manual button is disabled with "Needs 100+ views to record". If one is wrong, **Delete this learning**.

### 7. Manage them in the Library

Set **Type** to **On-site messaging** in the Library to get dedicated columns: **On-site messaging** (format, copy, timing and frequency), **Audience**, **Runs on**, **Last 7 days** (impressions · click rate · form submits, loaded separately) and **Status**. With several profiles you can filter by **Profile** and each row shows the profile name; with one profile it's hidden. When the numbers aren't there yet, the cell says why (not delivered yet, temporarily unavailable, waiting for the first sync). The row menu has **Targeting**, **Duplicate as draft**, **Stop delivering…** and **Move to trash** (stop a live one first). If a profile needs to be reconnected or its plan doesn't include on-site messaging, the list says so above with **Reconnect** / **Upgrade in Ptengine**.

## FAQ

<details><summary>Why can't a popup have a full-screen mask on phones?</summary>

Search engines rank down pages with intrusive interstitials on mobile, and visitors dislike them. Phones get a small bottom popup by default; the pre-publish checks block a full-screen mask on phones, and **Checks** can switch it to a bottom popup.
</details>

<details><summary>My site has the code, but Kumi says it isn't there?</summary>

If the code is installed through a tag manager (such as GTM), it isn't visible in the page Kumi fetches. Once you're sure it's installed, tick **I installed it via a tag manager**. If there are no impressions 24 hours after publishing, Kumi will tell you it may not be installed.
</details>

<details><summary>The audience says the segment type is still a draft?</summary>

Someone who can publish the shared ontology needs to publish the "Audience segment" type once; after that, the profile's Ptengine segments appear here. Until then, use **One sentence** or a **rule-based segment**.
</details>

<details><summary>I ticked "Record a learning" when stopping. Why wasn't it recorded?</summary>

With fewer than 100 viewers nothing is recorded, and the notice after stopping says so—a learning from a tiny sample would skew later plans and proposals. The stop still takes effect and the data is kept. If you restart delivery and it reaches 100 viewers, use **Record a learning…** on the Data tab.
</details>

<details><summary>I want different messages for several personas on the same page.</summary>

One on-site message talks to one group, so make one per persona. On a plan persona card, use **Create on-site messages for all personas**: they share pages and format, each gets its own copy, and you confirm them together on one card.
</details>

## Related articles
- [Turn ad clicks into results with landing pages](/en/apps/landing-pages/)
- [Run an A/B test on a landing page](/en/apps/ab-tests/)
- [Import Ptengine profiles](/en/data/ptengine-profiles/)
- [Confirmation cards](/en/ask/confirm-cards/)
