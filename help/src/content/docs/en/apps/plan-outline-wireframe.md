---
title: Outline, wireframe and ask the simulated user
description: Once the Messaging is settled, Kumi expands the core value proposition into sections with final copy, then draws a wireframe for each. You reorder on the board, click to edit on the canvas, let a simulated user read it at any point, and finally export or make the page.
type: how-to
audience: human
assets: [app]
capabilities: [P12]
philosophy: [you-decide, say-it]
roles: [owner, editor]
verified: 2026-11-22@c198fe24
---

By the end of this article your plan has a confirmed outline and a drawn wireframe. For the "CICA Repair Serum Singles' Day coupon page", that's seven sections — first view, empathy, ingredient evidence (authority), testimonials, offer, FAQ, CTA — each with eyebrow, headline, body and button text; the wireframe has a black-white-gray layout per section, with image slots describing the picture, such as "serum bottle on a pale gold background, soft morning light". You let the simulated user "28-year-old office worker with sensitive skin" read it, and she said "before the offer I still didn't know why it won't sting" — so you moved the ingredient evidence ahead of the offer.

The outline settles what to say first and what next; the wireframe settles roughly what each section looks like and where the copy goes. Once both are fixed, the page won't be rebuilt over structure later. Kumi drafts from the settled Messaging, your playbook and page preferences, and everything it hands back is a proposal; calls such as ordering, deleting sections or renaming are yours to make directly on the board and canvas (see [You only handle the checkpoints](/en/philosophy/you-decide/)). Each section's copy is final copy — the wireframe and the landing page use it as is.

:::note[Before you start]
- **Who can do this**: **Editors** and above with edit access to the plan.
- **You need**: at least 1 adopted persona in Messaging (for the Outline step); at least 3 outline sections for the wireframe. Generation uses the model your workspace set for Kumi.
:::

## The fastest way: say it in a conversation

In the AI panel on the right of the plan editor:

> Write the outline: long page, sales-leaning, short buttons with a note underneath.

> Fewer sections, only what's needed; put the ingredient evidence before the offer.

> Draw the wireframe from the outline, and make sure it reads well on mobile.

> Make section 3's wireframe richer, add a comparison image.

When Kumi is done, the outline goes into the diff review of the **Page structure proposal**, and the wireframe shows proposed versions section by section; nothing enters the final version until you adopt it.

## What Kumi does, what you do

| Step | Kumi does | You do |
|---|---|---|
| Generation settings | Decides section count and style from the playbook and page preferences | Pick a playbook, drag the four sliders, choose heading and button styles |
| Write the outline | Writes the core value proposition, why it works, audience analysis, and each section's role, key points and final copy | Review the diff, accept or reject item by item |
| Edit the outline | Regenerates one section with your comment | Reorder, rename, delete, edit copy |
| Draw the wireframe | One wireframe per section, copy word for word from the outline, image slots with descriptions | Compare section by section and adopt |
| Edit the wireframe | Changes the element you clicked, generates line-art illustrations | Click text to edit, replace images, delete |
| Reader's view | Reads the page as a persona and says where they'd leave | Decide whether to change it, or hand it to AI |

## Outline

1. **Click "Outline" in the step bar** (or **Next: Outline**). With no outline yet, click **Ask AI to write the outline**.
2. **Check the generation settings** (the two cards in 01):
   - **Playbook**: **Let AI decide**, a **Team playbook** (from your context records) or one of the **Industry presets**. Changing it when an outline exists asks whether to regenerate the outline with "X" — **Keep for now** or regenerate.
   - **Page preferences**: four five-step sliders — **Page length** (Short ↔ Long), **Copy density** (Less ↔ More), **Copy length** (Short ↔ Long), **Content focus** (Nurturing ↔ Sales) — also adjustable with arrow keys; plus **Heading style** and **Button style** (choosing Custom means writing it; until you do, **Save** stays disabled). Changing settings only saves; if an outline exists, the toast offers **Regenerate now**.
3. **Review the outline proposal**. Why it works and the audience analysis are compared in place in 01; the 02 sections show a comparison strip: added, changed (with **Show current**), removed (marked in place), unchanged rows in gray, and order changes. Checked = accept; use **Check all** or **Uncheck all**, then adopt from the review bar at the top. If you accept only part, the next round starts from your current final version.
4. **Edit on the board**:
   - Drag the handle to reorder; or with the keyboard: Space to pick up → ↑↓ to move → Space to drop (Esc cancels); Alt+↑↓ moves one step directly. There are also move up / move down buttons.
   - Click a section name to rename it (it can't be empty or duplicate another; the same-named wireframe section is renamed too).
   - The **role** dropdown has 14 options (First view, Empathy, Solution, Product, Authority, Testimonials, Comparison, Scenario, Flow, Education, Offer, Guarantee, FAQ, CTA), each with a description.
   - The 4 key points and six final-copy fields (eyebrow, headline, claim, body, button, note under the button) are editable inline; **AI rewrite** and **Check sources** work as in Messaging.
   - **Regenerate this section…** takes a comment; choose 1 or 3 versions, compare, and use one.
   - **Delete this section** asks for confirmation and deletes the same-named wireframe section too (⌘Z undoes it); **Add section** appends one at the end.
5. **Regenerate everything**: under **Regenerate** in the toolbar choose **More sections / Fewer sections / Just regenerate / Custom…**. It goes to the AI on the right and comes back as a new proposal.

"N sections · M buttons" shows the counts. Below 3 sections, a line says what's missing and **Next: Wireframe** stays disabled.

**After the page goes live**: once the landing page made from this plan is on a domain assigned to a Ptengine profile and its section data is connected, a source line appears above the outline board, for example "Live data · Landing page "CICA coupon page" v3 · Last 14 days · Mobile" (when this version has been live for less than 14 days it says "since this version went live"; the device is whichever more people saw the first section on). Next to each section's role you see that section's **Seen** (how many people who opened the page saw it) and **Time** (how long people who saw it stayed on it on average); sections seen fewer than 100 times are marked **Too few views**. Click a number to open the page's editor with the section data layer on that section; the numbers match. **Save to ontology** on the source line saves each section's live data as "Data insights", so your next plan can cite it from its materials when writing messaging and the outline (for example "last version: first section seen by 100%, only 38% reached pricing"). Before the page is live or its section data is connected, nothing shows here and the outline works as usual. If you rename a section after making the page, it no longer matches a block on the page, and the source line says so ("N renamed, no longer matched to a page section").

## Wireframe

1. **Click "Wireframe"**; with none yet, click **Ask AI to draw the wireframe**. Sections appear as they're drawn. The left column is an outline thumbnail: click one and the canvas scrolls there; as you scroll it highlights along. A blue dot means a proposal, a yellow dot means not drawn yet.
2. **Check both widths**: switch **PC** / **Mobile** in the toolbar; **Full screen** (Esc exits). The toolbar shows "N / M sections drawn".
3. **Compare proposals section by section**: changed sections show the proposed version; toggle **Show current** / **Show proposed** and check to adopt. For a section not drawn yet, click **Have AI draw it**.
4. **Click to edit**: click an element on the canvas and a toolbar appears:
   - Text: **Edit text** (Enter saves, Shift+Enter adds a line, Esc), **Edit with AI**, **Check sources**, delete;
   - Image: **Replace image** (the same image picker; its Generate tab is prefilled with the slot's description), **Generate illustration** (line-art style; choose **Scene sketch** or **Screen mock-up**; aspect ratio from the slot; 2 images; **Use this one**), **Edit with AI**, delete;
   - Whole section: **Edit with AI**, **Check sources** (the section itself can't be deleted).
   Each change is a revision and the toast offers **Withdraw**; ⌘Z / ⇧⌘Z on the canvas follows the same undo chain.
5. **Regenerate everything**: **Regenerate → Richer / Leaner / Just regenerate / Custom…**; copy still follows the outline, and the result comes back for section-by-section comparison.

The wireframe is complete only with at least 3 sections, each drawn — then you can [make a page](/en/apps/plan-to-page/) from it in one go.

## Simulated user

The right column has two tabs, **AI** and **Simulated user** (switching doesn't lose the AI conversation), available in all three steps:

- **Who to play**: choose a persona; with none yet, "No personas yet; playing the target audience".
- **Strictness**: **Default** or **Strict**. Default opens with the biggest obstacle and quotes the page; Strict gives a verdict, no more than 3 obstacles, what they'd do instead, and what would change their mind.
- **Suggested questions**: 4 per step, such as "What do you see first on the first screen?", "Which line feels hard to believe?", "What's still missing before you'd press the button?" — or ask your own.
- **Hand to AI to revise**: puts the simulated user's conclusion into the AI composer (without sending) and switches back to the AI tab, so you can review before sending.

The Q&A picks up where it left off if you leave and return; the raw conversation isn't saved, only the conclusions.

## Export

**Export** in the wireframe toolbar or under **More** in the top bar: **Wireframe HTML** (one file, final version only), **Outline CSV** (core value proposition and why it works, audience analysis, section table), **Messaging CSV** (Brief, Strategy, Value proposition, laid out like the screen). Items with no content are grayed out with the reason. The CSVs open correctly in Excel, including Chinese and Japanese text.

## What each option means

| Option | Meaning | Default | What changes |
|---|---|---|---|
| **Playbook** | Which approach the outline follows | Let AI decide | With an existing outline, asks whether to rewrite with the new playbook; if not, it only affects the next generation |
| **Page length** | From 3–4 sections to 11–13 | Middle | The next generation uses it for section count |
| **Copy density / Copy length** | How much each section says, how long sentences are | Middle | The next generation writes to it |
| **Content focus** | Nurturing ↔ Sales | Middle | More explaining or more push to act |
| **Heading style / Button style** | How headings and buttons are written; can be custom | Let AI decide | Custom must be filled in before saving |
| **Audience analysis** | 2–4 groups' views; with measured data in the ontology, includes cold / warm traffic share and source | Written by AI | Rename, edit rows, add rows, delete groups (with confirmation) |

## Things to know

- **The wireframe is a scaled preview**: the PC canvas renders at 1280 and scales to fit; on a narrow screen text gets small — switch to mobile or full screen.
- **Edit text changes text only**: the wireframe only fixes copy, so formatting such as bold is dropped when you edit text.
- **Cold / warm traffic share only with data**: without measured data in the ontology, Kumi doesn't write a share and marks the judgment as inferred.
- **Line-art illustrations need a model connection that can generate images**: without one, Generate illustration opens an explanation and **Set up model connections**; see [Generate images with AI](/en/assets/generate-images/).
- **An earlier step changed**: moving to a step that's out of date asks **Keep and continue** or regenerate; merely appending unadopted candidates doesn't make later steps outdated.
- **Several exports in a row**: your browser may ask to allow multiple downloads; allow it.
- **Narrow screens**: below roughly 1180 px wide, the AI panel moves into a drawer opened with **AI** in the top bar; the drawer covers the review bar, so close it before adopting.

## FAQ

<details><summary>I adopted part of the outline proposal — will Kumi change it back next round?</summary>

No. The next round starts from your current saved final version; changes you rejected aren't treated as the default. If they show up again, it's because your new instruction led Kumi to propose them again — you can reject them again.
</details>

<details><summary>I deleted a section in the outline — why did the wireframe lose it too?</summary>

The outline and wireframe match by section name: deleting or renaming syncs to the wireframe. ⌘Z or **Withdraw** in the toast brings both back.
</details>

<details><summary>Image slots in the wireframe stay gray?</summary>

The wireframe only draws the skeleton; image slots carry a description. After you make the page, the first design pass adds images from these descriptions. To see them at the wireframe stage, click the slot and use **Generate illustration**.
</details>

## Related articles
- [Create a plan and adopt the Messaging](/en/apps/plans/)
- [Turn a plan into a landing page](/en/apps/plan-to-page/)
- [Generate images with AI](/en/assets/generate-images/)
- [What is a plan](/en/apps/what-are-plans/)
