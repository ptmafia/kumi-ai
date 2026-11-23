---
title: Turn a plan into a landing page
description: Once the wireframe is drawn, click "Make a page". Kumi builds the whole page from the wireframe in one go, applies your design guidelines, and runs a design pass as the editor opens. If the plan changes later, update the same page — the change is one revision you can undo.
type: how-to
audience: human
assets: [app, ontology]
capabilities: [P12, P11]
philosophy: [you-decide, assets-as-context]
roles: [owner, editor]
verified: 2026-11-22@c198fe24
---

By the end of this article your plan becomes a landing page you can publish. For the "CICA Repair Serum Singles' Day coupon page", the seven wireframe sections are built into a full page in one go; the "CICA Lab" design guidelines — burgundy primary, lake-blue accent — are applied, and the button text, headlines and body are the final copy you confirmed in the plan. When the landing page editor opens, Kumi is already running the first design pass: replacing the gray wireframe with your brand colors, adding images from each slot's description, and polishing spacing and type hierarchy — without touching the copy or the sections.

The plan doesn't end when the page is made. It stays on as the background for "why this page is built this way": the landing page's AI conversation and the **Plan information** card on the publish page both read it, so when you ask the page's AI to "make the first view hit harder", it knows who the reader is and what the core value proposition is (see [Assets are context](/en/philosophy/assets-as-context/)). If the plan changes later, you decide whether to bring it to the page — an untouched page is replaced wholesale, an edited page only gets the changes placed in its composer for you to confirm; nothing is overwritten silently (see [You only handle the checkpoints](/en/philosophy/you-decide/)).

:::note[Before you start]
- **Who can do this**: **Editors** and above; updating a page made earlier also needs edit access to that page.
- **You need**: at least 3 outline sections. To build the whole page from the wireframe, at least 3 wireframe sections, each drawn, and no pending wireframe proposal. The workspace needs the Landing pages module on. The first design pass needs a model Kumi can use and credits.
:::

## The fastest way: say it in a conversation

In the AI panel on the right of the plan editor:

> Make the page.

> I changed the first-view headline in the plan — update the page we made earlier.

> Adopt all the wireframe proposals, then make the landing page.

Kumi follows the same rules to build or update, then jumps straight into that page's editor. It only adopts proposals for you when you clearly say "adopt". Triggered from an external AI client (through Kumi MCP), it only builds the page and returns the editor address; you start the first design pass from the editor.

## What Kumi does, what you do

| Situation | Kumi does | You do |
|---|---|---|
| Wireframe finished | Builds a page from the shared skeleton plus each wireframe section, applies design guidelines, keeps the image descriptions; sends the first design pass automatically as the editor opens | Watch, stop any time; then edit and publish as usual |
| Wireframe not finished | Creates a blank page and prefills the AI composer with the full outline and confirmed copy | Review the kickoff message, then send |
| Pending wireframe proposal | Asks you first | **Adopt all and make the page**, or **Go compare** |
| Plan changed, page untouched | Replaces the whole page with the new wireframe as one undoable revision | Withdraw if you don't like it |
| Plan changed, page already edited | Doesn't overwrite; puts "which sections the plan changed: old → new" into that page's AI composer | Review, then send |

## Step by step

1. **In the plan editor's top bar, click "Make a page…"**.
2. **Choose based on the situation**:
   - First time, wireframe finished: the page is built right away, no dialog.
   - Wireframe has a pending proposal: the dialog "The wireframe has an unadopted proposal" offers **Adopt all and make the page** (adoption can be undone) or **Go compare**.
   - Wireframe isn't finished: the dialog "The wireframe isn't finished" offers **Finish the wireframe first** or **Make the page anyway** (a blank page plus a prefilled kickoff message).
   - The plan already made a page: the dialog "This plan already has a page" offers **Update the page made earlier** or **Make another page**. If the plan hasn't changed, it says "The plan is the same as when "X" was made, so updating won't change that page"; if you can only view that page, or it's been deleted or you can't see it, you can only **Make another page**.
3. **Go to the editor**. After building or updating, that page's landing page editor opens with "Made this page from the plan "X"" or "Updated this page from the plan "X"" (the update toast has **Withdraw**). The plan stays where it was.
4. **Watch the first design pass** (new pages). The AI panel locks the canvas, shows progress and can be stopped. It does three things only: replaces the gray wireframe with your guideline colors (buttons in the accent color, primary blocks and headings in the primary / brand colors), adds images from the slot descriptions, and polishes spacing and type hierarchy.
5. **Edit and publish as usual**; see [Turn ad clicks into results with landing pages](/en/apps/landing-pages/).

## What you'll see when you're done

- A line "From the plan "X"" at the top of the editor's AI panel (or under the top bar on narrow screens), with **Open plan** to go back; after the plan changes it reads "From the plan "X" · the plan has changed since".
- The **Plan information** card on the publish page: persona, product, traffic source, conversion goal, core value proposition — "This page was made from the plan "X". The page's AI also uses this brief when it edits copy or reads the data."
- The plan's progress on the list becomes **Completed**; it isn't locked — keep editing or make another page.

## When the plan changes

After you change the plan (say, a new first-view headline in the outline), the landing page shows: "The plan has changed since this page was made. To bring the changes here, open the plan and choose "Make a page → Update the page made earlier" (it adds a revision you can undo)." Go back to the plan and choose **Make a page… → Update the page made earlier**:

- **The page hasn't been touched since it was made**: the whole page is replaced with the new wireframe (or the new outline's copy) as one AI revision you can undo in the page's revisions; after undoing, the page shows "the plan has changed" again.
- **The page has been edited** (by the first design pass, by you, or by the page's AI): it isn't overwritten — "This page was edited after it was made, so it wasn't overwritten: the plan's changes are in the AI box — review them, then send". Until you send, the page still shows that the plan has changed.
- **The plan and page already match**: "This page already matches the plan "X"; nothing to update" — nothing is written.

## Things to know

- **A whole-page update replaces post-handoff changes**: it only happens when nobody touched the page, so in practice it only replaces pages you didn't edit; the dialog says so, and it can be undone.
- **A freshly built page is gray**: the design guidelines are merged into the brand color tokens first, and the wireframe itself uses neutral colors; recoloring is done by the first design pass. Without a model or credits it doesn't start — "AI isn't available, so the design pass didn't start" or "Not enough credits, so the design pass didn't start" — and the kickoff stays in the composer with **Set up a model** or **View credits**; send it once you're set up.
- **Design guidelines can't be read**: if the plan's guidelines were deleted or you lost access, the page is still built and you're told it wasn't applied; use **Apply design guidelines…** in the editor.
- **Only the person who made the page gets the automatic first pass**: the kickoff is sent once, for that person, in the tab they arrived in; opening the page later only prefills it.
- **Fewer than 3 outline sections**: "The outline has fewer than 3 sections: write and adopt the outline first, then make a page", and the button is disabled.
- **The page's AI reads the plan**: every time, the page's AI conversation carries the plan's brief as background; it never overrides your instructions. Once the plan is deleted, it no longer does.
- **To compare two messages, use an A/B test**: one plan makes one page at a time, with no "two versions" or "make a form". When you're not sure which angle works better, publish the page to your domain and click **New A/B test** on it; version B changes only the blocks you want to compare, and Ptengine finds the winner with real visitors. The conclusion is linked back to this plan and its product, so Kumi finds it the next time you plan. See [Run an A/B test on a landing page](/en/apps/ab-tests/).

## FAQ

<details><summary>Can I still edit the plan after making the page?</summary>

Yes. The plan isn't locked; after editing you can update that page or make another one. One plan can make many pages.
</details>

<details><summary>The first design pass changed my copy?</summary>

The kickoff says to leave copy and sections alone and only change colors, add images and polish layout. If the model changed something anyway, undo that revision with ⌘Z or in the page's revisions.
</details>

<details><summary>Why doesn't Kumi just create a new landing page when I ask in the conversation?</summary>

Pages from a plan always go through "Make a page": the page is built from the final wireframe in one go, the guidelines are applied, and the source plan is recorded — that's what makes "Update the page made earlier" possible. A page created separately and filled section by section wouldn't know which plan it came from.
</details>

## Related articles
- [Outline, wireframe and ask the simulated user](/en/apps/plan-outline-wireframe/)
- [Turn ad clicks into results with landing pages](/en/apps/landing-pages/)
- [Create design guidelines](/en/assets/design-specs/)
- [What is a plan](/en/apps/what-are-plans/)
