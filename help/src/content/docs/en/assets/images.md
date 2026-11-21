---
title: "Manage images: upload, pick and replace everywhere"
description: Every image your landing pages, forms, design guidelines and plans use is an image asset in the Library — compressed on upload and stored once, with where it's used and alt text in one place; swap one image and every draft using it changes together.
type: how-to
audience: human
assets: [file, app]
capabilities: [L10, L11]
philosophy: [everything-is-an-asset, assets-as-context]
roles: [owner, editor]
verified: 2026-11-22@c198fe24
---

By the end of this article you'll know where your team's images are, who's using them and how to swap one everywhere. Say that before Singles' Day the brand changed the packaging on the "CICA serum hero shot": find the old image under **Image** in the Library; its details say **Used in 4** — two landing page drafts, a form's start page, and a design guideline. Click **Replace everywhere…**, pick the new image, check the impact list and click **Replace all**: all four drafts switch to the new image at once, and the toast still offers **Undo**.

Images used to live in each page's own media library: the same hero shot uploaded five times, and a packaging change meant hunting page by page — miss one and it's a live incident. Now every image is an image asset (see [Everything is an asset](/en/philosophy/everything-is-an-asset/)): compressed to WebP in the browser on upload, and stored once when the same person uploads the same image again. Write alt text once, and when you publish, images on the page without alt use it. Images can be shared, moved to Trash, and read by Kumi — ask it to "use the trial-kit hero shot in the first view" and it searches the Library by name, tags and alt text.

:::note[Before you start]
- **Who can do this**: **Editors** and above can upload, edit alt text and tags, replace everywhere and move to Trash; viewers can only look. Replace everywhere only changes drafts you can edit.
- **Formats**: PNG, JPEG, WebP, AVIF, GIF. SVG and ICO aren't accepted (for security). Originals up to 100 MB; GIFs are kept as is, up to 8000 px on either side.
:::

## The fastest way: say it in a conversation

In the AI panel of the landing page or form editor:

> Swap the first-view hero for the Library image "CICA serum new packaging".

> Fill in alt text for every image on the page.

> Find the model shot we used in the last Figma design and put it in the testimonials section.

Kumi searches the Library by name, tags and alt text; the change is one revision you can undo.

## What Kumi does, what you do

| Kumi does | You do |
|---|---|
| Compresses uploads to WebP (longest side up to 4096, transparency kept); keeps the original if conversion makes it bigger | Drag in or paste |
| Reuses an image when the same person uploads it again ("Already in the library — reused") | — |
| Saves images from Figma rebuilds, external links on pages, page imports and AI generation as image assets, tagged by source | Filter by source |
| Writes a first alt text after upload (when the workspace's model can see images; never overwrites existing alt text) | Change it to your wording |
| Fills in alt text on publish for images that have none | — |
| Tracks which assets use each image, and whether in a draft or published | Decide whether to swap or delete |

## Browse images in the Library

1. **Open the Library** and click **Image** in the header (breadcrumb "Library › Image").
2. **Find images**: search by name, alt text, tags or the name of an asset using it; set **Scope** to **Everyone's / Mine / Shared with me**; filter by source — **All / Not used / Uploaded / From pages / From Figma / AI generated** (each with a count). "From pages" includes images saved from external links on pages and images brought in by page imports.
3. **Change the layout**: **Grid**, or **Group by use** (one group per asset plus "Not used"; **See all** opens that group as a grid).
4. **Upload**: click **Upload image**, or drag images straight onto the page. Upload progress shows one row per file with sizes before and after compression; **Retry failed** for any that failed.
5. **Open the details**: click an image for preview (click for full screen; ← → to move), **Dimensions**, **Size** (and the original size), **Format**, source, **Owner**, **Visibility** with **Share…**, **Alt text** (saved when you leave the field), tags (Enter or comma adds), **Used in** (each place marked draft / published / only in the published version / only in history, with links), **Copy address**, **Replace everywhere…** and **Move to Trash**.

The Library's default "All types" list hides auto-saved images (external links, Figma, AI generated); they only appear under **Image**.

## Pick images in the editors

**Replace image** / **Insert image** in the landing page editor, image choices and start / end page images in forms, the share image, the favicon, a design guideline's logo, and plan wireframe image slots all use the same image picker:

1. The first screen is **Upload image** and **Or paste an image address https://** — the same number of steps as replacing an image before. Dragging into the dialog or pasting a screenshot also uploads; if you upload just one, it's used right away and the dialog closes.
2. Below is the **Library** grid (search, source filter, **Load more**): click to select and then **Use this image**, or double-click to use it directly.
3. The **Generate** tab: generate with AI; see [Generate images with AI](/en/assets/generate-images/).

In forms, image address fields get a picker button next to them ("Pick from the asset library or upload"); typing an https address still works.

## Replace everywhere

1. In the image details, click **Replace everywhere…** and choose the new image in the picker (it can't be the same one).
2. Check the impact list: "The image will be replaced in these N drafts", the ones you can't edit ("You can't edit these, so they won't change"), and how many you can't see. Published pages only change after you republish them.
3. Click **Replace all**. Each asset gets one revision; **Undo** in the toast reverts them together (unless that asset changed again since). An editor that's open will ask to reload on its next save.

## Delete and Trash

- **Still used in a draft**: "This image is still in use and can't be moved to the trash", listing where (with links) and offering **Replace everywhere…**.
- **Used only in published or historical versions**: after you confirm it moves to Trash; live pages aren't affected.
- **Not used**: it goes straight to Trash, and the toast offers **Undo**.
- **Trash**: click **Trash** on the **Image** page; within 30 days you can **Restore** or **Delete permanently** (with confirmation). Published pages and forms aren't affected.

The same applies when a whole folder goes to Trash: if a draft inside still uses an image, the folder can't be deleted, and the error names the images.

## What you'll see when you're done

- Each image in the grid shows **Used in N** or **Not used** in the top-left corner, with dimensions and "original → compressed" size below.
- After a replacement, the toast says "Replaced the image in N assets" with **Undo**.

## Things to know

- **Original over 100 MB**: "The original is over 100 MB. Make it smaller first." The compressed file can't exceed 10 MB either.
- **SVG won't upload**: it isn't accepted for security reasons; export to PNG first. The same goes for an SVG logo in design guidelines.
- **Someone else uploaded the same image**: each person gets their own asset (the bytes are stored once), so the Library can show two identical images owned by different people.
- **Who owns auto-saved images**: images downloaded from external links, exported from Figma or brought in by imports belong to the owner of the asset that uses them and follow its visibility; AI-generated images belong to whoever generated them.
- **You shared the page but not the image**: anyone who can see the page can see its images; no separate sharing needed.
- **"Used in N" includes history**: the details separate draft, published and history-only uses.
- **Unused AI candidates**: they're saved as image assets too, so you can use them later; delete them from the "AI generated" filter if you don't want them.

## FAQ

<details><summary>Where did the images from my old pages go?</summary>

They've all become image assets, source "From pages", owned by the page's owner. Image addresses on the pages aren't affected.
</details>

<details><summary>Where did the images from my imported web page go?</summary>

They were saved as your image assets during conversion; filter **From pages** under **Image** to see them. Images that couldn't be fetched are listed in the page check, using a placeholder or the original address.
</details>

<details><summary>I replaced the image — why didn't the live page change?</summary>

Replace everywhere only changes drafts. Open the page and click **Publish new version** to update the live page.
</details>

## Related articles
- [Generate images with AI](/en/assets/generate-images/)
- [The Library: find, organize, preview, restore](/en/assets/library/)
- [Turn ad clicks into results with landing pages](/en/apps/landing-pages/)
- [Assets: static, dynamic, apps and capabilities](/en/assets/what-are-assets/)
