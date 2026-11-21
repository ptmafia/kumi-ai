---
title: Generate images with AI
description: Select an image in the landing page editor and click "AI image", or generate from the image picker's Generate tab or next to the share image. Use the current image as reference, include real product photos, apply your design guideline colors; every image is saved as an image asset, and using one is a single undoable change.
type: how-to
audience: human
assets: [file, model, app]
capabilities: [L11]
philosophy: [say-it, you-decide, everything-is-an-asset]
roles: [owner, editor]
verified: 2026-11-22@c198fe24
---

By the end of this article you can turn placeholders into usable images right where you edit the page. Say the first view of the "CICA Repair Serum Singles' Day coupon page" is still a gray placeholder: select it and click **AI image**. The description is already filled from the slot — "serum bottle on a pale gold background, soft morning light, space on the left" — so you **Add product image** with the bottle's white-background photo, tick **Use the design guideline colors**, and generate 3. They arrive one by one; the first is previewed on the canvas as soon as it lands. Image 2 looks better, so you switch to it and click **Use this one** — one change you can undo, while the two you didn't use are saved as image assets for later.

Getting an image for a page used to mean briefing a designer, waiting for a draft and uploading it to replace the old one. Now generation happens in the same step as replacing an image: Kumi writes the prompt, generates at the ratio measured from the slot, and puts the product in the picture as is (shape, color and label unchanged); you only pick which one works (see [You only handle the checkpoints](/en/philosophy/you-decide/)). Generated images are image assets just like uploads, with the source "AI generated" (see [Everything is an asset](/en/philosophy/everything-is-an-asset/)).

:::note[Before you start]
- **Who can do this**: **Editors** and above; generating for a page also needs edit access to that page. Viewers have no generate entry.
- **You need**: a model connection that can generate images — either your workspace's own: in **Workspace settings → Model connections**, tick "Also use this connection to generate images" on a bring-your-own-key connection and fill in **Image generation model** (see below); or Kumi-hosted image generation: when the Kumi platform has it enabled, workspaces without their own image connection can still generate, billed per image in credits (the same credit balance as Kumi models; when credits run out, generation stops). If both exist, your own connection is used first. A private image connection can only be used by its owner.
- Image generation counts toward the requester's usage (source "AI image generation"), up to 30 times per person per 10 minutes.
:::

## Generate in the editor (most common)

1. **Select an image on the canvas** (or an image placeholder), and in the floating toolbar click **AI image** right after **Replace image** (on a narrow toolbar it's icon only).
2. **Describe it**: the description defaults to the slot's image description, otherwise the alt text. Spell out subject, setting, light and composition, for example "serum bottle on a pale gold background, soft morning light, space on the left".
3. **Choose references** (optional):
   - **Use the current image as reference (keep its composition and mood)**: available only when the current image is a Library image or an https link, not a placeholder. The new image borrows its mood, light and composition without copying what's in it.
   - **Pick a reference**: choose another image asset as reference.
   - **Add product image** (up to 3): choose photos of the product itself (white or clean backgrounds work best). It appears in the new image as is; only the background, props and light change.
4. **Choose how many and colors**: **How many** (1–3); if the workspace has design guidelines, tick **Use the design guideline colors**. The ratio is the nearest to the slot's measured size (1:1, 4:3, 3:4, 16:9, 9:16), shown at the bottom as "Ratio … (from the image slot)".
5. **Click "Generate N"**. Each cell spins first and shows its image as it arrives; the first one is selected and previewed on the canvas.
6. **Compare**: the "Original | Image 1 | …" switcher only changes what the canvas shows — it doesn't change the page or the history. If one isn't good, click **Regenerate this one** at its top right; a cell that failed shows the reason and **Retry this one**.
7. **Click "Use this one"**. Replacing the image is one change, and the toast offers **Withdraw** (if you've changed things since, undo step by step with ⌘Z).

When the selection changes, you press Esc or close the card, the preview is removed and the page stays as it was.

## Generate in the image picker

Anywhere the image picker appears (replacing images on landing pages, form images, a design guideline's logo, replacing images in plan wireframes) there's a **Generate** tab: write **What image do you want?**, choose the **Aspect ratio** (1:1 square, 4:3 landscape, 3:4 portrait, 16:9 wide, 9:16 tall) and **How many**, optionally tick **Use the design guideline colors**, and click **Generate**. Not happy? **Generate another round**, or **Regenerate image N** for one cell. Select one and click **Use this image**.

Image slots in plan wireframes use **Generate illustration** instead: line-art style, drawn as a **Scene sketch** or **Screen mock-up**; see [Outline, wireframe and ask the simulated user](/en/apps/plan-outline-wireframe/).

## Generate a share image with AI

On the landing page publish page, in the **SEO & sharing** tab, click **Generate share image with AI** next to the share image. The picker opens straight to Generate, prefilled with a sentence from the share title and description (or the page's, if empty), fixed at 1200×630; you can edit the description before generating. It doesn't screenshot the first view — it draws a landscape image from the description.

## Turn it on: "Image generation" on a model connection

For the workspace owner or whoever manages model connections:

1. Open **Workspace settings → Model connections** and create or edit a bring-your-own-key connection (its API protocol must support image generation; pick one that doesn't and saving warns "This API protocol can't generate images").
2. In the **Image generation** group under the API key, tick "Also use this connection to generate images (AI image in the editor, "Generate" in the image picker, AI share images)".
3. Fill in **Image generation model** (the image model's ID) and save. The connection gets a **Generates images** tag in the list.

With several image-capable connections, Kumi uses the workspace default model's connection first, then the one the Kumi assistant uses, then the earliest created.

## What each option means

| Option | Meaning | Default | Note |
|---|---|---|---|
| **Use the current image as reference** | Borrow the current image's composition and mood | Off | Not available for placeholders |
| **Pick a reference** | Use another image asset as a style reference | None | An unusable image (too large or unreadable) shows "This image can't be used as a reference" and nothing is charged |
| **Product images** | Up to 3, placed in the picture as is | None | If one can't be used, nothing is generated — remove or replace it first |
| **How many** | 1–3 | 3 (share image: 2) | Multiple images come from one request; the prompt counts once |
| **Aspect ratio** | Measured from the slot in the editor; chosen in the picker | From the slot | Share images are fixed at 1200×630 |
| **Use the design guideline colors** | Adds the top brand colors by share to the prompt | Off | Only when design guidelines exist |

## What you'll see when you're done

- The canvas shows the new image, with "New image applied" and **Withdraw**.
- Filter **AI generated** under **Image** in the Library to see every image from this run, including the ones you didn't use.

## Things to know

- **No image-capable connection**: the entry is still there; opening it shows "Image generation isn't set up yet" with how to turn it on and **Set up model connections**. Viewers see "Image generation isn't enabled in this workspace yet. Ask the workspace owner to turn on "Image generation" for a model connection in Settings."
- **People**: "When people appear, only composition and mood are generated (from behind, silhouettes, partial figures) — no realistic faces. For real photos of people, choose from image assets." **Choose from image assets** takes you back to a normal image replacement.
- **No text in the image**: text belongs in the page layout, not drawn into the picture.
- **Not while AI is editing the page**: "AI is editing this page. Generate or replace the image once it finishes."
- **Background images can't be replaced here**: "The selected element has no image that can be replaced directly (e.g. a background image). Select the image inside it and try again."
- **Some elements can't be previewed on the canvas**: styled elements show a thumbnail; once applied, the canvas shows it.
- **The image service errors**: "The image service returned an error (status). Try again later; if it keeps failing, check the image model on the model connection."
- **Leave and come back**: generation keeps running on the server and results are kept for an hour.

## FAQ

<details><summary>Can I generate images without my own image connection?</summary>

It depends on whether the Kumi platform has hosted image generation enabled. If it does, you can generate right away, billed per image in credits (each image has a set price; generation is blocked when credits run out). If not, the entry shows "Image generation isn't set up yet" and you need a bring-your-own-key model connection that supports it. Images from your own connection don't use Kumi credits; the cost goes to your own model bill.
</details>

<details><summary>Who owns generated images? Can others see them?</summary>

The person who generated them, with visibility like any upload. Once used on a page, anyone who can see the page can see the image.
</details>

<details><summary>The product packaging changed color?</summary>

The product image rule is to keep shape, color and label and change only background, props and light. If it still changed the packaging, use a cleaner (white-background) product photo, or **Regenerate this one**.
</details>

## Related articles
- [Manage images: upload, pick and replace everywhere](/en/assets/images/)
- [Model connections: Kumi models and bringing your own key](/en/team/model-connections/)
- [Set up landing page SEO and sharing](/en/apps/landing-page-seo/)
- [Turn ad clicks into results with landing pages](/en/apps/landing-pages/)
