---
title: Improve landing pages with section data
description: See right on the editor canvas how many people saw each section, how long they stayed and where they left; have AI read the numbers and suggest changes backed by evidence, preview them before applying, and turn the ones you're unsure about into an A/B test.
type: how-to
audience: human
assets: [app, ontology]
capabilities: [P20]
philosophy: [traceable-numbers, you-decide, assets-as-context]
roles: [owner, editor]
verified: 2026-11-24@37652817
---

By the end of this article you can turn on **Section data** in the editor, see each section's impression rate, average time and exit rate, and have AI suggest 2–3 changes based on those numbers — then preview each change before deciding whether to apply it. Say the submission rate of "CICA Repair Serum · Trial" never goes up. You turn on section data and section 3, "Ingredients and evidence", is flagged in red: its exit rate is 14 points above the page average. You click **AI suggestions**, and the AI says "This section is a long ingredients table that takes three screens to scroll on a phone, and 21% of the people who reach it leave". It suggests condensing the table into three key points and moving "Customer voices" in front of it. You click **Preview** to compare, **Apply** if it looks right, and after publishing you check a few days later whether that section's numbers came down.

## Why look at section data

"This page converts at 2.1%" tells you the page isn't good enough, but not what to change. Landing pages are read section by section, top to bottom: did the first screen hold people, which section did they read longest, where did they give up — problems almost always concentrate in one or two sections. Section data draws these numbers, collected by Ptengine, right next to the canvas you're editing, so you don't have to jump between heatmaps, reports and the editor.

Every AI suggestion states its evidence: which section, which number, and how far it is above or below the page average or the previous version. The numbers come from Ptengine's raw data; the AI only points out which sections to look at and proposes changes — it doesn't make up numbers (see [Get it right, and be able to say how it was calculated](/en/philosophy/traceable-numbers/)). Whether and how to change is up to you: a suggestion shows you the result first, applying it is an edit you can undo, and nothing is published automatically (see [People only handle the checkpoints and confirmations](/en/philosophy/you-decide/)). Changes you're unsure about can become an A/B test, so real visitors decide. The numbers also go into your ontology, where they help later when you ask "Which section of this page loses the most visitors?", set up alerts or plan the next page (see [Assets are context: Kumi understands you better the more you use it](/en/philosophy/assets-as-context/)).

:::note[Before you start]
- **Who can do this**: anyone who can see the landing page and the Ptengine profile of the page's domain can see section data. Applying suggestions and changing the conversion goal need edit access to the page.
- **The page must be on your own domain**: the page is [published to your own domain](/en/apps/custom-domains/), and the domain belongs to a Ptengine profile. Ptengine can't track pages on a Kumi address.
- **The profile has Ptengine's new analytics enabled**: without it, visits are still tracked, but there's no per-section data. The [setup checklist](/en/data/ptengine-setup/) after importing a profile tells you whether it's enabled.
- **The section setup is written to Ptengine**: Kumi writes it automatically when you publish — nothing for you to do. The first data usually arrives about 30 minutes after publishing.
:::

## The fastest way: say it in a conversation

In the AI panel on the right of the landing page editor:

> Look at this page's section data. Which section most needs work?

> Why do so many people leave at section 3? Give me a fix.

> Go with suggestion 2.

The AI first reads the data for every section of the page, then puts its suggestions on a **Suggestions from section data** card. In other conversations you can also ask "Which section of the CICA trial page loses the most visitors?" — Kumi looks it up in "Landing page section" in your ontology.

## What Kumi does, what you do

| Step | Kumi does | You do |
|---|---|---|
| Prepare data | Writes each section's position to Ptengine when you publish; fetches data live with the profile's credentials | Publish the page to a domain assigned to a profile |
| Read the numbers | Draws them beside the canvas and flags sections with unusually high exits or short time | Choose the time range, device and conversion goal |
| Diagnose | Reads each section's numbers and comparisons, writes 2–3 suggestions backed by evidence | Pick one to look at |
| Change | Overlays the result on the canvas; applying it writes one revision | **Preview**, **Apply** or skip |
| Validate | Prefills version B when you're unsure | Decide whether to publish or make it an A/B test |

## Turn on section data

Two ways:

- Click **Section data** in the editor's top bar (on the same row as the PC / mobile switch), or press **D**. Press D again or Esc to close it.
- On the landing page's **Data** tab, under **Ptengine analytics**, click **See section data in the editor**. The editor opens with section data on.

While section data is on, it's part of the page address, so refreshing or sending the link to a colleague opens it the same way. You can keep editing the canvas.

## Reading the numbers on the canvas

**The bar above the canvas**: time range, conversion goal, which Ptengine profile the data comes from (click to open it in Ptengine), the color legend (impression rate, low → high), **Refresh section data** and close. The row below shows numbers for the whole page: **Visitors**, **Avg. time on page**, **Bounce rate** and **Conversion rate** (**Whole page · all devices**).

**The column to the right of the canvas**: a data bar next to each section, with the columns **Seen**, **Time** and **Exit**, plus **Conv.** when a conversion goal is selected:

| Metric | Meaning |
|---|---|
| Impression rate | Share of page views on this device where this section appeared on screen |
| Average time | How long visitors stayed while this section was on screen |
| Exit rate | Share of page views on this device that left the page while at this section |
| Conversion rate | Share of visitors who saw this section and completed the selected goal |

Each section on the canvas is shaded by impression rate, so you can see at a glance how far most visitors read. Up to two sections are flagged in red: those whose exit rate is well above the page average (at least 5%, and at least 1.5 times the page average; the first screen is compared against the higher of the page average and the bounce rate, because everyone who leaves after only seeing the first screen counts against it), or whose average time is less than half the page average.

**Select a section** and a small "This section's data" card appears at the top of the inspector on the right: each number compared with the page average ("14 pts above page average", "3s shorter than page average"), plus the previous version's numbers when there is one.

**Device** follows the frame you're looking at: select the PC frame to see PC numbers, the mobile frame to see mobile numbers. If a section only shows on one of them, the other says "Not shown on this device".

**Time range** defaults to **This version**; you can also choose **Last 7 days**, **Last 30 days** or **Custom…** (up to 366 days, in the profile's time zone, both days included). **Previous version** in the menu shows numbers from the days the previous version was live — the canvas is still your current draft, and sections the previous version didn't have show no numbers. Click **Restore this version** to come back.

**Conversion goal**: in the **Conv: …** menu, choose a conversion goal from the Ptengine profile. The default is Kumi form submissions (kumi_form_submit); choose **No conversion** to hide that column. The conversion goal is a page setting that anyone who can edit the page can change; once changed, everyone's numbers — including the conversion rate under **Ptengine analytics** on the **Data** tab — use it.

**Refresh**: data is fetched live from Ptengine and isn't refetched for the same view within 5 minutes. Hover over **Refresh section data** to see when it was fetched.

## Notes next to the numbers

| You see | Meaning | You can |
|---|---|---|
| "Small sample: every section was seen fewer than 100 times, so treat the numbers as rough." | Too few visits; differences may be chance | Wait for more data before drawing conclusions |
| "The data is from live version N, and the canvas has unpublished changes (M)…" | The numbers belong to the live version; data bars for changed sections have a dashed border | Keep editing; look again after publishing |
| "New in this version; no data yet" | The section was added in this version and its data hasn't arrived | Refresh later |
| "No one saw this section in this period" | The section had 0 impressions | Check whether it sits too far down |
| "The date range starts before this version went live… numbers may be off." | Earlier visits are counted against this version's section positions | Switch back to **This version** |
| "The block configuration in Ptengine was changed and no longer matches this page's sections, so this shows whole-page data." | Someone changed this page's section setup in Ptengine | Publish again; Kumi writes this page's sections back |
| "Ptengine no longer has a block configuration for this address" | The setup was deleted | Publish again |
| "Sections weren't written to Ptengine's block configuration while version N was live, so there's only whole-page data." | That version had no section setup | Look at whole-page data, or at later versions |
| "Couldn't load section data: …. You can keep editing the canvas." | Ptengine didn't respond for a moment, or a network error | Click **Retry** |

When there's no section data yet, the area above the canvas shows the same explanation as **Ptengine analytics** on the **Data** tab, saying which step it's stuck on and what to click next: **Publish to my domain** if the page is still on a Kumi address; **Choose a profile** if the domain has no profile; **Enable in Ptengine** if the profile doesn't have the new analytics, then **Enabled it, check again** once it does; **Take over** or **Keep** if this address in Ptengine already has sections someone else set up; **Preparing** while the section setup is being written, refreshing automatically after a few minutes; and right after it's written, a note that section data usually arrives in about 30 minutes, appearing automatically when it does. If it says **Page-level data**, Ptengine hasn't opened up section setup writes yet, so for now there are only whole-page numbers; once it does, publishing sets it up automatically — nothing for you to do.

## Ask AI for suggestions from the data

While section data is on, **Suggest changes from section data** appears above the AI panel's input box; when a section is flagged in red there's also a prompt such as "Why do visitors leave at section 3?" or "Why is section 3 read so briefly?". You can also ask about one section: select it and click **AI suggestions** at the bottom of the "This section's data" card, or the ✦ at the right end of that section's row in the data column.

The AI reads every section's impression rate, average time and exit rate, along with how they compare to the page average and the previous version, then puts a **Suggestions from section data** card in the conversation with 2–3 suggestions. Each one has:

- **Evidence**: for example "Section 3 "Ingredients and evidence": exit rate 21%, 14 pts above page average". Suggestions based on a small sample are marked "small sample, for reference only".
- **The change**: how many changes and where ("2 changes: the copy in section 3, and moving Customer voices in front of "Ingredients and evidence"").

Each suggestion has three buttons:

- **Preview**: overlays the result on the canvas, outlining each changed spot with an **After** badge. A bar above lists each change as "now → after", and ← → moves between them. This is only a preview; your draft and undo history aren't touched. Press Esc or **Exit preview** to go back. If you send a message or the AI changes the page while previewing, the preview closes first.
- **Apply**: writes one revision. The "Changed" notice has **Undo** next to it (⌘Z also works), and the revision history records "Section data suggestion: … (based on: …)". You can apply several suggestions that touch different sections. If you edited a section by hand after the AI made its suggestions, suggestions that touch that section say "These parts changed after the suggestion" and won't overwrite your edits — click **Suggest again for the current content** to get new ones. You can also say "Go with suggestion 2" in the conversation.
- **Make an A/B test**: test it first when you're unsure. Version B is prefilled with this suggestion's change and the original stays as is; see [Run an A/B test on a landing page](/en/apps/ab-tests/). If the page already has an A/B test, this reads **This page has an A/B test · Open version B**.

Applying doesn't publish: visitors see the change only after you publish. A few days later, turn on section data and compare **This version** with **Previous version** to see whether the change helped.

The AI uses Kumi's model to read Ptengine's raw data, so no Ptengine AI credits are used. When there's no section data yet (for example, the page is on a Kumi address), the prompt above the input box becomes **Suggest from page content first**: the AI suggests changes based on the page itself and tells you which button to click to connect the data.

## Section data in your ontology

Once section data is connected, **This page in the ontology** on the Publish page gains a **Section metrics** row saying how many sections are connected. Each section's impression rate, average time, exit rate and comparison with the previous version live in "Landing page section" in your ontology, so you can ask in any conversation:

> Which section of the CICA trial page lost the most visitors last week? How does it compare to the previous version?

Click **Create a reminder** and "Remind me when any section of this page has an exit rate at least 10 points higher than the previous version (with at least 100 views in this version)" is written into the Home input box; send it and confirm, and it becomes an automated rule whose alerts show up in "Today". **View in ontology** lists only this page's sections.

## FAQ

<details><summary>Why doesn't my page have section data?</summary>

Turn on section data and read which step the explanation above the canvas mentions. The most common: the page is still on a Kumi address (click **Publish to my domain**), the domain has no profile (**Choose a profile**), the profile doesn't have Ptengine's new analytics (**Enable in Ptengine**), or it's been less than 30 minutes since publishing. If it says **Page-level data**, Ptengine hasn't opened up section setup writes yet, so for now there are only whole-page numbers.
</details>

<details><summary>The numbers don't match what I see in Ptengine?</summary>

Line up three things first: the time range (here it defaults to **This version**, in the profile's time zone), the device (follows the frame you selected) and the conversion goal. Sections you changed on the canvas but haven't published have dashed data bars, and their numbers are from the live version.
</details>

<details><summary>Can I undo an AI suggestion I applied?</summary>

Yes. Click **Undo** in the notice, or press ⌘Z; both revisions stay in the revision history. Applying doesn't publish, so until you publish, visitors still see the original page.
</details>

<details><summary>We already set up sections for this address in Ptengine. Will they be overwritten?</summary>

Not automatically. Kumi asks you to choose **Take over** (replaces them entirely with this version's sections, after confirming) or **Keep** (leaves them as they are; this page shows whole-page numbers only). If you're not sure, click **View in the section heatmap** to look at the existing sections first.
</details>

<details><summary>Only 100-odd visits. Can I draw conclusions?</summary>

Sections seen fewer than 100 times are marked as rough. When the numbers point in a direction but aren't stable, making an A/B test and letting real visitors decide is more reliable.
</details>

## Related articles
- [Turn ad clicks into results with landing pages](/en/apps/landing-pages/)
- [Publish landing pages on your own domain](/en/apps/custom-domains/)
- [Run an A/B test on a landing page](/en/apps/ab-tests/)
- [Finish setup after importing a profile](/en/data/ptengine-setup/)
