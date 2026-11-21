# Per-model notes

## GPT Image (gpt-image-2.5-flare — the default via the `gpt-image2` skill; also gpt-image-2 / gpt-image-1.5, OpenAI)
- Natural-language, strong instruction following & text rendering. No negative
  field — use one plain-language "avoid" sentence.
- Sizes: `1024x1024`, `1536x1024` (landscape), `1024x1536` (portrait). Pick by
  placement: hero banner → landscape; PDP/IG → square; story → portrait.
- Great at holding a product legible and rendering on-image copy. Ask for
  copy space explicitly if the asset needs a headline/logo.
- Editing / brand face: pass a reference image to the edits endpoint to keep the
  same model across a campaign.
- **Protecting a real product:** use the edits endpoint with a **mask** over the
  product so only the scene/model regenerates; or pass the product as a reference
  with "keep it exactly as shown — don't alter shape/label/logo/color." Verify
  the label after.
- Tends toward clean/commercial by default → add *enough* directional light and
  texture to avoid gloss, but don't over-add blemishes — for a beauty model shot,
  clean healthy skin is the goal, not a lived-in face.

## Gemini / "Nano Banana" (gemini-2.5-flash-image / gemini-3-pro-image, Google)
- Natural-language, excellent multi-image reference and in-context editing. No
  negative field — same one-sentence "avoid" approach.
- Aspect ratio via prompt phrasing and/or config; state it explicitly
  ("16:9 landscape composition, leave the right third clear for copy").
- Strong at compositing a real product/reference into a new scene → good for
  "our exact bottle, held by a realistic model in a kitchen." **Protect it:**
  pass the product image as a locked reference and instruct "keep the product
  identical to the reference — do not redraw or change its label/shape/color";
  generate only the model and scene around it.
- Multi-image reference is the cleanest way to keep one model's face consistent
  across many assets without training.

## Stable Diffusion / FLUX / ComfyUI
- Real negative prompt field → use `negative-prompts.md`.
- Consistency stack: IP-Adapter FaceID (lock face) + character LoRA
  (Kohya-trained, lock look/body) + ControlNet (pose). Front-facing, evenly lit
  reference photos train best.
- FLUX.2 Pro is the current go-to for photoreal + brand consistency + batch.

## Choosing
- One-off realistic model shot, need on-image text → GPT Image.
- Put OUR exact product / keep a consistent face via references, fast → Gemini.
- Hundreds of assets, full control, self-hosted, trainable brand face →
  SD/FLUX + LoRA.
