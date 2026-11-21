---
title: Import an existing page as an editable landing page
description: Upload HTML or a whole-site ZIP, or enter a URL, and Kumi turns it into an editable landing page. Images are saved as image assets, analytics and ad code is kept or dropped tag by tag, and in the editor AI compares against the original to fill in what couldn't be restored.
type: how-to
audience: human
assets: [app, file]
capabilities: [P16]
philosophy: [you-decide, everything-is-an-asset]
roles: [owner, editor]
verified: 2026-11-22@c198fe24
---

By the end of this article a page you built elsewhere becomes a Kumi landing page, and editing it with AI, publishing it and reading its data work just like a new page. Take the "CICA summer trial kit" page an agency made last year: zip up the folder your browser saved with "Save as" and upload it. Kumi recognizes 18 sections, 32 images, a GTM container and a Meta pixel; you keep GTM, drop the old pixel, tick the copyright confirmation and click **Convert to an editable page**. When the editor opens, AI is already working through the listed sections against the original — turning the first view's horizontal gallery into a grid, hiding the mobile menu — and when it finishes it tells you in a sentence what it changed and what's left.

The fear when migrating old pages is "it looks the same but you can't change it": a screenshot can't be edited, and pasted HTML drags along scripts nobody understands. Import rebuilds the page in Kumi's landing page structure (sections › containers › elements), so text, buttons and images can be clicked and edited in the editor. Images become your image assets (see [Everything is an asset](/en/philosophy/everything-is-an-asset/)); third-party code is laid out tag by tag for you to keep or drop; and what couldn't be restored is listed honestly (see [You only handle the checkpoints](/en/philosophy/you-decide/)).

:::note[Before you start]
- **Who can do this**: workspace **Editors** and above ("Creating landing pages needs editor access").
- **Sources**: a single HTML file (up to 10 MB); a whole site saved with "Save as", zipped (up to 50 MB), bringing images, styles and fonts along; or a publicly accessible URL (no sign-in, scripts aren't run).
- **Copyright**: you must own or have the right to use the page's content (text, images, fonts).
- AI comparing against the original in the editor needs a model Kumi can use; without one the page is still created.
:::

## Import step by step

1. **Open import**: **Workspace → Built into Kumi → Landing pages**, click **New landing page**, and under **How to start** choose **Import an existing page**.
2. **Provide the source**: drag in HTML or a ZIP ("Drop HTML or a ZIP here, or click to choose a file"), or enter the **Page URL** and click **Read a web page**. For pages that only show content via scripts, use "Save as" in your browser and upload a ZIP instead.
3. **Wait for processing**: progress shows "Unpacking files… / Reading the page… / Fetching images and styles N / M / Converting to an editable page…". Large pages take a minute or two; you can leave and come back via New landing page → Import an existing page. **Recent imports** lists unfinished ones.
4. **Review**:
   - **Source**: entry file, how many sections and images were recognized (images are saved as image assets after conversion), fonts.
   - **Original page preview**: the original page (scripts not run), switchable between **Desktop** and **Mobile** widths.
   - **Third-party code**: grouped as **Analytics**, **Tag manager**, **Ad pixel**, **External form** and **Other third party**. Each has a checkbox — checked = keep — all checked by default; GTM shows "kept by container ID". Kept code goes into this page's Code settings and runs only after publishing. Code that's too large can't be kept.
   - **Page script**: the page's own scripts aren't kept by default — the page is rebuilt in an editable structure and old scripts depend on the old structure, so keeping them may cause errors; tick **Keep the page's own scripts (N)** if you need them.
   - **Restoration risks** (expanded by default): for example "N carousels were restored as static layouts: you can replace them with the built-in carousel", "N images couldn't be fetched; placeholders or original URLs were used", "N gradient backgrounds weren't restored", "The page's animations weren't restored". These are listed in the editor's Page check and don't block publishing.
   - **Page name** and the copyright confirmation: tick "I confirm I own or have the right to use this page's content (text, images, fonts), and I take responsibility for any copyright issues from importing it." before the button becomes available.
5. **Click "Convert to an editable page"**. The landing page editor opens with "Imported "X"", plus a **Page check** button when there are risks.
6. **Watch AI fill in**: in the tab you arrived from, the AI panel automatically sends a kickoff message and works through the listed sections against the original (the canvas is locked while AI runs; you can stop it). When done, it says in a sentence what changed and what's left. Keep asking it, or edit yourself.

## What Kumi does, what you do

| Kumi does | You do |
|---|---|
| Checks files for safety (paths, compression ratio, encryption, entry count); only reads public pages | Provide the source |
| Computes styles at desktop width and converts deterministically into sections › containers › elements; on mobile, rows become columns and multi-column becomes single column | — |
| Saves images as image assets and fetchable fonts as font assets | — |
| Recognizes analytics, tag managers, ad pixels and external forms | Keep or drop each |
| Lists restoration risks | Review and tick the copyright confirmation |
| In the editor, fills in the listed sections against the original | Check the result and keep editing |
| Leaves a Kumi form section where the original page had a form | Pick a Kumi form in the page check |

## Where things end up after import

- **Images**: under **Image** in the Library, filter **From pages**; images that couldn't be fetched are listed in the page check.
- **Code**: in the editor's left panel, **Code → Code tags → This page's code**. A recognized GTM container ID becomes a GTM tag, the rest custom code; code that can't go in the head moves to the end of body.
- **Fonts**: those uploaded as font assets are in the font library (like automatically saved images, they stay out of the library's "All types" list — choose "Files" to see them); Google and system fonts follow the page font rules, and anything unfetchable shows up as a missing font — see [Add fonts to a landing page](/en/apps/landing-page-fonts/).
- **What wasn't restored**: the editor's **Page check** gains a "Not restored on import" section; each item jumps to its section, and **Got it** clears it once handled; items for deleted sections disappear.

## Things to know

- **How faithful it is depends on the page**: ordinary hand-built marketing pages (layout, colors, type sizes, corner radius, images, fonts) mostly match. Script-heavy sites — mobile menus hidden by scripts, horizontally swiping galleries, lazy-loaded content — lose the script-controlled parts: galleries become grids or vertical lists, and the page may end up longer than the original. Importing a browser "Save as" ZIP works better in those cases.
- **Long pages may take more than one AI turn**: AI works through the listed sections before stopping and says what's left; say "continue" in the AI panel.
- **URL import limits**: up to 80 style sheets and 150 images (80 MB total); beyond that, risks are recorded as incomplete styles or unfetched images.
- **Videos in a ZIP aren't brought over**: "N videos in the ZIP weren't brought over".
- **ZIPs with Japanese file names**: older archives without the UTF-8 flag still have their Japanese names recognized.
- **Kept code over the limit**: page code allows up to 30 tags and 64 KB; anything beyond isn't added and is listed as a risk.
- **Abandoning an import**: **Don't import** / **Delete this import**. Abandoned imports leave no images in the Library (images become assets only when you convert). Import records are cleared after 24 hours.
- **Forms**: the original form isn't copied; a Kumi form section with no form selected is left in its place. Pick a form in the page check, and responses flow into the form and the ontology as usual.

## FAQ

<details><summary>Where did the images from my imported web page go?</summary>

When you clicked **Convert to an editable page**, they were saved as your image assets; filter **From pages** under **Image** in the Library, and the page uses exactly those. Images that couldn't be fetched (broken links, sign-in required) are listed under "Not restored on import" in the page check, with a placeholder or the original address.
</details>

<details><summary>The preview keeps spinning after import?</summary>

Earlier versions had this problem: pages with a Kumi form section spun forever in preview. It's fixed now; if you still see it, refresh the editor and switch to preview again.
</details>

<details><summary>Why aren't the page's own scripts kept by default?</summary>

The page has been rebuilt in Kumi's structure and the old scripts depend on the old one, so most would error. For interactions like accordions and carousels, asking AI to swap in built-in components is more reliable.
</details>

## Related articles
- [Turn ad clicks into results with landing pages](/en/apps/landing-pages/)
- [Add code tags to landing pages](/en/apps/landing-page-code/)
- [Manage images: upload, pick and replace everywhere](/en/assets/images/)
- [Add fonts to a landing page](/en/apps/landing-page-fonts/)
