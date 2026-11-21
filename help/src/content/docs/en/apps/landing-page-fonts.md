---
title: "Add fonts to a landing page: upload brand fonts, pick Google fonts, fix missing ones"
description: Upload brand fonts or pick Google fonts in the Font panel of the landing page editor. Fonts the page uses but doesn't load are flagged and replaced in one go, and only the characters the page uses ship when you publish, so visitors load fast.
type: how-to
audience: human
assets: [file, app]
capabilities: [P14]
philosophy: [everything-is-an-asset, you-decide]
roles: [owner, editor]
verified: 2026-11-22@c198fe24
---

By the end of this article your landing page uses your brand's own fonts and still opens fast. Say the headings on the "CICA Repair Serum Singles' Day coupon page" should use the brand's "CICA Display": in the editor's left **Font** panel, click **Upload fonts** and drag in the Regular and Bold woff2 files together. Kumi reads the family name, weights and glyph count and shows a specimen in the font itself; once uploaded, it's added to the page and the headings switch to it. On publish, Kumi packs only the few hundred characters the page actually uses — a 6 MB Japanese font becomes a few dozen KB.

Brand fonts are often remembered last: the design used them, the page shows a system font — or the whole font file is stuffed into the page and phones wait seconds. Now a font is a file asset in the Library (see [Everything is an asset](/en/philosophy/everything-is-an-asset/)): upload it once and every page and design guideline in the workspace can use it. When you open the editor, Kumi binds the fonts the page uses automatically (from the font library if it's there, declared from Google fonts if it's there), and only flags what's truly missing for you to replace or upload — whether and with what is your call.

:::note[Before you start]
- **Who can do this**: **Editors** and above can upload fonts and change page fonts; viewers can't upload.
- **Formats**: TTF, OTF, WOFF, WOFF2, up to 20 MB each.
- **Licensing**: make sure you have web embedding rights for these fonts — they're sent to visitors with the published page; many commercial desktop licenses don't cover web use.
- Kumi must be opened from an https address for the editor to use uploaded fonts (production is always https).
:::

## The fastest way: say it in a conversation

In the AI panel on the right of the editor:

> Use Noto Serif JP for headings and Noto Sans JP for body text.

> Fix all the missing fonts on the page.

> Switch the whole page to the CICA Display we uploaded.

Kumi searches the **font library → Google fonts** in that order and writes what it finds into the page as one undoable revision; if neither has a font, it says which.

## What Kumi does, what you do

| Kumi does | You do |
|---|---|
| Reads family name, weight, style and glyph count on upload, and shows a specimen | Confirm or fix the details, confirm the license |
| Binds the fonts the page uses when you open the editor (and after each AI turn) | — |
| Finds fonts the page uses but doesn't load | Replace them with fonts on the page, or upload |
| Prefills each weight by the browser's nearest-match rule when replacing | Change weights if you like |
| Subsets fonts on publish to the characters the page uses | — |
| Writes fonts directly when a new page applies design guidelines or a plan makes a page | — |

## Upload fonts

1. Open the landing page editor and click **Font** in the left panel.
2. Click **Upload fonts**, choose several or drag files in; several weights of one font can go together.
3. Check each file: family name, weight, style, glyph count, format, size, and a specimen in the font itself. Family name, weight and style are editable.
4. Read the license note in the dialog, then click **Upload N fonts**. There's progress, retry for failures and stop.
5. Fonts uploaded from the panel are added to the page (**Add to page**) right away.

Uploaded fonts go into the Library (a file asset whose details show a specimen); anyone in the workspace who can see it can use it in pages. The same person uploading the same file again reuses it ("Already in the library — reused").

## Add a font

Click **Add font**. There are two tabs:

- **Font library**: fonts uploaded to the workspace; you can upload here too, and the upload is selected automatically.
- **Google fonts**: free web fonts, no upload needed. **Search fonts**, filter by **Category** (Sans-serif, Serif, Display, Handwriting, Monospace, Japanese); previews load as you scroll.

Pick one; weights default to the closest Regular and Bold. Click **Add to page** (or double-click).

## Page fonts

**Page fonts** in the panel lists each font's source (Google fonts / Font library / Upload), "Used in N places" and available weights. When a weight is used but not loaded, it says "Weights W are used but not loaded; shown as X" — click **Set it up**. Removing a font still in use asks first: "Still used in N places; removing it switches those back to the default font."

## Missing fonts

When fonts the page uses (theme fonts, fonts set on elements, fonts referenced in page styles) are neither in the font library nor the Google fonts catalog, the top of the panel says "These fonts used on the page aren't loaded, so visitors will see the default font: …" with two buttons:

- **Replace fonts…**: opens **Replace missing fonts**. For each missing font, choose which page font replaces it (or **Choose another font…** to add one now); each weight in use is prefilled by the nearest-match rule, editable, and changes are marked; "Fonts without a choice stay as they are". Click **Replace N fonts** — every place it's used changes together, as one change.
- **Upload these fonts**: if you have the files, upload them.

System fonts such as Arial also count as missing: visitors may not have them.

## On publish

On publish, Kumi trims uploaded fonts to "the text this font covers" plus common character sets (Latin letters, Latin extended, kana and so on, depending on what appears; CJK characters only as actually used). Kumi-hosted pages, standalone sites and ZIP downloads carry the same files. Pages published without ever opening the editor (for example a new page with design guidelines applied) get their fonts too. The publish confirmation card mentions fonts that aren't loaded but doesn't block publishing.

## What you'll see when you're done

- Text on the canvas switches to the new font; the toast says "Added to page: X" or "Loaded fonts used on the page: …" with **Withdraw**.
- The font shows "Used in N places" under **Page fonts**.

## Things to know

- **"Kumi isn't open over https here, so the editor can't add uploaded fonts"**: the editor only accepts https font addresses. You won't hit this in production; for a self-hosted test environment, open it from an https entry. Google fonts aren't affected.
- **Over 20 MB**: "Larger than 20MB; can't upload". Full Chinese and Japanese fonts are often large; trim unused characters with a font tool first.
- **The file can't be read**: "This font file can't be read (it may be damaged). Try another file" The format is detected from the content, not the extension.
- **Not while AI is editing**: "AI is editing the page. Change fonts after this turn finishes".
- **Text in Kumi forms doesn't use page fonts**: a form is its own frame on the page and uses the font in its own appearance settings.
- **Replacing sometimes takes two steps**: when the target font must be added first, adding and replacing are separate changes, and **Withdraw** in the toast only reverts the replacement.
- **Fonts too large for preview**: fonts over 12 MB each, or 24 MB together, aren't loaded in preview, and the preview says so; after publishing they load as subsets.

## FAQ

<details><summary>Why can't I add an uploaded font in the editor?</summary>

Most likely Kumi wasn't opened from an https address — the panel says so. Open it from https; Google fonts and server-side writes (applying guidelines when creating a page, asking Kumi to add fonts) aren't affected. Or AI may be editing the page; wait for the turn to finish.
</details>

<details><summary>The fonts in my design guidelines weren't applied?</summary>

Applying guidelines searches the font library, then Google fonts, and reports what wasn't found. Upload the font to the font library and **Apply design guidelines…** again.
</details>

## Related articles
- [Create design guidelines](/en/assets/design-specs/)
- [Turn ad clicks into results with landing pages](/en/apps/landing-pages/)
- [Import an existing page](/en/apps/import-page/)
- [Manage images: upload, pick and replace everywhere](/en/assets/images/)
