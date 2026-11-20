# Negative / avoidance library

## For SD / FLUX / ComfyUI (real negative-prompt field)

Paste into the negative field. Skin-focused core:

```
plastic skin, waxy skin, airbrushed, over-smoothed, beauty filter, glossy sheen,
doll, mannequin, cgi, 3d render, uniform skin tone, porcelain skin,
oversharpened, HDR halo, symmetric face, deformed hands, extra fingers,
fused fingers, mutated hands, extra limbs, blurry, low-res, jpeg artifacts,
watermark, text, logo
```

**Anti-over-correction** — add these so "realism" doesn't tip into haggard/unwell
(especially on a beauty/skincare model shot, where skin should look healthy):
```
haggard, gaunt, sickly, exhausted, sallow skin, sunken cheeks,
heavy eye-bags, deep wrinkles, excessive blemishes, acne-covered,
aged up, prematurely old, unhealthy skin
```
Drop these on a candid user-scene shot where mild lived-in texture is wanted —
they're for the model shot / when the face has drifted tired or old.

Campaign / wardrobe additions as needed:
```
warped product, distorted logo, duplicated buttons, floating jewelry,
inconsistent earrings, cartoon, illustration, anime, painting
```

**Protecting a real product** (when compositing the actual product image): a
negative prompt is NOT enough. Lock the product region with inpainting / a
product-reference / ControlNet and generate only the scene around it — add
`redrawn product, altered label, changed logo, wrong proportions, restyled
packaging` as a backstop, but rely on the mask/lock, not the negatives.

## For GPT Image (gpt-image-2.5-flare and earlier) and Gemini / Nano Banana (NO negative field)

These models don't accept a negative prompt — a comma-dump of "don'ts" is weak
and can even summon what you name. Instead append ONE short, specific avoidance
sentence in natural language at the end of the positive prompt:

> "Unretouched and natural — not glossy, not airbrushed, no beauty-filter
> smoothing; avoid waxy or plastic-looking skin and avoid a perfectly symmetric
> face."

Keep it to the 2–3 failure modes you actually see. If hands are the problem,
address them positively ("both hands clearly visible, five fingers, natural
grip") rather than negatively.

If the face has drifted **tired / aged / over-blemished**, don't add more
texture words — add the opposite avoidance: *"healthy, well-rested skin of a
[age]-year-old; not haggard, not gaunt, no heavy eye-bags, do not age the face."*
And when a real product is in-frame, always include: *"keep the product exactly
as in the reference — do not change its shape, label, text, logo, color, or
proportions."*

## Rule of thumb
Negatives remove artifacts; they do NOT create realism. Realism comes from the
positive blocks (imperfection, directional light, camera). If an image is
plastic, strengthen the positive light/texture blocks first, then trim negatives.
