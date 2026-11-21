---
title: Create design guidelines and apply them to landing pages, forms and plans
description: Paste your website or upload a brand manual, and Kumi extracts the logo, color shares, fonts, imagery style and tone. New landing pages use them by default, form appearance takes them in one step, pages made from plans pick them up, and AI follows the tone and don'ts when writing copy.
type: how-to
audience: human
assets: [file, app]
capabilities: [L12]
philosophy: [everything-is-an-asset, assets-as-context, say-it]
roles: [owner, editor]
verified: 2026-11-22@c198fe24
---

By the end of this article your workspace has design guidelines for your brand. Take "CICA Lab main brand": a logo for light and dark backgrounds with clear space of one letter height around it; six colors ordered by share — burgundy is primary, and lake blue says "CTA button" so it's the accent; Noto Serif JP for headings and Noto Sans JP for body; imagery style "soft natural light, generous white space"; tone "friendly, professional, no exaggeration — avoid 'the best' and '100% effective'". From then on, new landing pages use it by default, and Kumi sticks to that tone when it writes copy.

Why a separate asset? Because every page ends up with someone repeating "use our blue for buttons, don't write 'the best'", and missing it once means rework. Design guidelines write this down as one asset (see [Everything is an asset](/en/philosophy/everything-is-an-asset/)): landing page theme colors, form appearance, pages made from plans and the favicon all draw from it. It has versions, and changing it never quietly changes pages that are live — the editor just tells you to "Apply latest". When Kumi writes copy it reads both the guidelines' tone and don'ts and the brand context records in your ontology (each kept separately, not synced), so the guidelines are context for Kumi too (see [Assets are context](/en/philosophy/assets-as-context/)).

:::note[Before you start]
- **Who can do this**: **Editors** and above can create, edit and parse; anyone who can see a set can pick it when creating pages.
- **You need**: a public website address, or a brand manual PDF / up to 4 screenshots. Parsing needs a model Kumi can use (counts toward usage per run, source "Design guideline parsing"). Starting blank and filling in by hand doesn't need a model.
:::

## The fastest way

In the Library header, choose **New → Design guidelines…** and pick one in the dialog:

- **Website**: enter the **Website URL** (e.g. cica-lab.jp) and press Enter or start.
- **Brand manual**: drop a PDF (Kumi reads the text of the first 30 pages and the look of page 1), or up to 4 brand manual screenshots.
- **Start blank**: go straight to the guidelines page and fill it in.

Once created you land on the guidelines page. Parsing usually takes under a minute; you can leave, and when it's done you'll see "Parsed: "X"".

In conversations, Kumi reads design guidelines too:

> Use the "CICA Lab main brand" guidelines for the new landing page.

> Following our design guidelines, switch every button on this page to the accent color.

## What Kumi does, what you do

| Kumi does | You do |
|---|---|
| Reads the site's HTML and style sheets: how much area each color covers, the heading and body fonts, logo candidates | Enter the website or upload the manual |
| Organizes 5–8 colors (shares add up to 100%), fonts, logo with 3–5 "don'ts", imagery style and tone | Check it, especially for script-rendered sites |
| Only picks color values that really appear on the page and logo addresses found there | Fix or add what's wrong |
| Maps the guidelines to a page theme (brand-1…N, primary, accent) and font declarations | **Apply** in the editor |
| Follows the tone and don'ts when writing copy | — |

## Edit a set

On the guidelines page, click **Edit** (the bar at the top: **Update from website / Edit / Use in a landing page**). Four sections plus one:

1. **Logo**: **Brand name (required)**, **Logo wordmark** (write it if the logo is text; leave empty for a pure mark), **Logo tagline**, **Logo image** (a transparent PNG / WebP is best; landing page favicons use it by default), **Clear space**, **Minimum size**, **Don'ts** (add as many as you like). Live previews on light and dark backgrounds.
2. **Colors**: each row has a picker, hex value (#RRGGBB), name, usage and share. Below is a share bar with legend; **Balance to 100%** or **Split evenly**. Share decides the order of brand-1…N in the theme and the primary color; the color whose name or usage mentions CTA / button is the accent.
3. **Fonts**: each row has a role (e.g. headings), font name (e.g. Noto Sans JP) and a note (e.g. weight 700). Usually headings and body.
4. **Imagery style**: e.g. soft natural light, generous white space, people not over-retouched.
5. **Tone and don'ts**: e.g. friendly, professional, no exaggeration. Avoid absolutes such as "the best" or "100% effective"; prices include tax.

Click **Save**. With an empty name or brand name, or shares not adding up to 100%, you can't save: the top says "Can't save yet: …" and jumps to the first error. A failed save keeps you in edit mode; if someone changed it at the same time you'll see "These design guidelines were changed elsewhere" with **Reload**. With unsaved changes, cancelling or leaving asks first.

While viewing, empty sections are hidden; in edit mode they all show. The right column has the source (which website or manual it was parsed from, with **Parse again**), **Used in** (landing pages using it; ones you can't see are only counted) and **Earlier versions** (**Restore this version** saves the old content again as a new version, keeping the current one too).

## Where they apply

| Where | How | After the guidelines change |
|---|---|---|
| **New landing page (Start from a sentence)** | **Make a landing page** gets a **Design guidelines** row, defaulting to **Most recent**, with **Don't use design guidelines** as an option; arriving via **Use in a landing page** preselects that set. Rebuilding from Figma and importing pages don't apply guidelines | Not changed automatically |
| **Landing page editor** | A "Design guidelines" row at the top of the AI panel; click **Apply design guidelines…** (or **Switch…**). Colors go into the page theme and the guidelines' fonts are declared (library fonts are bound, fonts in the Google fonts catalog are declared, others are reported as not found). It's one change; **Withdraw** in the toast reverts both steps | When the guidelines are newer than what the page applied: ""X" has changed · **Apply latest**" — never automatic |
| **Form appearance** | **Design guidelines** at the top of the appearance panel; choose a set and click **Use these**: the accent becomes the guidelines' CTA color, and background, text color and body font change too; ⌘Z undoes it | Forms don't remember which set they used; no "Apply latest" |
| **Plans** | Choose **Design guidelines** when creating a plan; applied when you make the page | — |
| **Favicon** | The favicon in landing page SEO settings defaults to the guidelines' logo; 32 / 180 px versions are generated on publish | The next publish uses the new logo |

## What you'll see when you're done

- A "Design guidelines" asset in the Library, with its own type filter.
- "Design guidelines · CICA Lab main brand" at the top of the landing page editor's AI panel.
- After applying, "Applied design guidelines "X""; when nothing differs, "Already using the colors and fonts of "X" — nothing to change".

## Things to know

- **Script-rendered sites**: Kumi doesn't run a browser to execute scripts, so it only reads static styles; the guidelines page says "This site is rendered by scripts, so only static styles were read. Check the colors and fonts".
- **SVG logos**: "The website's logo is an SVG and wasn't saved as an image. You can upload a PNG in Edit".
- **Parsing fails**: the reason is shown with **Parse again / Fill in manually / Delete**. Only this set is locked while parsing (saving and parsing again wait for it); other sets can still be edited.
- **The manual lists hex values**: colors are taken only from those values; if it doesn't, they're estimated from the images and you're asked to check. The manual's first-page image and screenshots are saved as your image assets.
- **Parsing again replaces content**: "The parsed result replaces the current content. The current content is kept as a version you can return to anytime."
- **Published pages don't change**: applying the latest and changing colors only affect drafts; republish for them to take effect.
- **The guidelines were deleted**: making a page from a plan still builds the page and tells you nothing was applied.

## FAQ

<details><summary>How is the tone in design guidelines different from the brand context records in the ontology?</summary>

The guidelines' "Tone and don'ts" govern how pages are written; ontology context records hold business facts and strategy (spokespeople, featured products, seasons). Kumi reads both when writing copy, but they don't sync — changing one doesn't change the other.
</details>

<details><summary>I don't see the "Design guidelines" row when creating a landing page?</summary>

The row doesn't appear until the workspace has design guidelines, and only shows for **Start from a sentence**.
</details>

<details><summary>The fonts didn't change after applying?</summary>

When the guidelines' fonts aren't in the font library or the Google fonts catalog, the page keeps the default font for now and the toast says which fonts weren't found. Upload the fonts, then apply again; see [Add fonts to a landing page](/en/apps/landing-page-fonts/).
</details>

## Related articles
- [Turn ad clicks into results with landing pages](/en/apps/landing-pages/)
- [Add fonts to a landing page](/en/apps/landing-page-fonts/)
- [Turn a plan into a landing page](/en/apps/plan-to-page/)
- [Collect survey answers and leads with forms](/en/apps/forms/)
