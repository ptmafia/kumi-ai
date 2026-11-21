# Marketing Creative Principles for Nano Banana Pro

Read this before writing prompts for ad creative, LP hero/section images, or product marketing visuals. It condenses the parts of `ec-visual`, `ecommerce-visual-copywriting`, `japanese-webdesign`, and `japanese-copywriting` that matter for **image generation** specifically (not full page/copy production).

## 0. Comfort is a requirement, not a preference

Every marketing image has a second job beside describing something: it sets how the reader feels.
Unspecified, that job gets done by accident — and the accident follows the gloom of the surrounding
copy. **State the light, the palette and the subject's state in every prompt.**

The bar: a reader who sees only this image should come away **easier, not more anxious**. No acted
pain, exhaustion or dejection; no close-ups of symptoms, wounds, pests or grime; no desaturated
clinical tone and no warning-coloured palette; a before/after "before" shows the difference without
reaching for disgust. Problem-led pages are where this is lost — **the copy carries the problem, the
image carries what comes after it**, because a reader shown their own pain looks away instead of
buying. Two tests per image: shown alone, would a reader take it for a warning? Is the subject
comfortable at this moment? For a medical or hygiene product, the frame shows the healthy state of
the body part, not the symptom. Name the brightness, the light and the subject's state in both the
brief and the generation prompt — left unsaid, the model takes its mood from the gloom of the copy.

Add to the negative prompt alongside the realism terms: `no distress, no pain expression, no
clinical or sickly color grading, no wounds, no close-up of skin conditions`.

## 1. Realism checklist (default bar for all marketing images)

The single biggest failure mode is the "AI-render sheen": over-smooth skin, plastic-looking materials, waxy light, generic bokeh, symmetrical perfection. Marketing images must read as photographed, not rendered.

Bake these into every prompt unless the brief explicitly wants illustration/3D style:

- **Camera language, not "photo of":** specify lens/focal length feel (e.g. "shot on 50mm, shallow depth of field", "35mm editorial lens, slight wide-angle distortion"), not just "photorealistic".
- **Real light behavior:** name a light source and direction (window light from the left, overcast soft light, late-afternoon warm backlight) rather than "good lighting". Real light creates uneven falloff, soft shadow edges, and color temperature shifts — ask for these explicitly.
- **Material truth:** skin should show pores/fine texture/slight asymmetry; fabric should show weight and creasing appropriate to its material; liquids/glass/metal should show correct reflections and refraction for the specific material, not a generic "shiny" look.
- **Environmental grounding:** real marketing photography has incidental imperfection — a slightly off crumb, a natural hand position, unstaged-looking props. Ask for "a candid, slightly imperfect moment" rather than a perfectly centered hero pose when the brief calls for authenticity over glamour.
- **Avoid AI tells explicitly in the prompt** when quality drifts: "avoid airbrushed/plastic skin, avoid symmetrical/generic bokeh, avoid overly saturated HDR look."
- Reference photography genres by name when useful: editorial commercial photography, lifestyle documentary style, studio product photography, UGC/native-ad style (deliberately less polished, phone-shot feel) — UGC style is often the *most* effective for ad creative precisely because it looks less like an ad.
- **Calibrate texture — don't over-correct into "haggard."** Realism has two failure modes: plastic (airbrushed) AND over-blemished (a model made tired, gaunt, wrinkled, or 颓废 in the name of realism). Add just enough texture to kill the plastic look, then stop. A marketing model should read as *healthy and real*, never unwell.
- **Match the model's age to the target audience** — don't drift older for "realism" or younger for "beauty." State the intended age in the prompt.
- **Model shot vs user-scene shot (fashion/beauty/skincare especially):** a polished *model shot* wants clean healthy luminous skin, professional lighting, and a designed or solid-color background — do **not** add blemishes/eye-bags here. A *user-scene / UGC shot* wants a real portrait with candid snapshot feel and a real environment; lived-in texture is welcome, but still healthy. Pick one per image; don't blend the rules.
- **Never let AI redraw a real product.** If the actual product image is supplied, protect it — mask/lock the product region (edit/inpaint flow) or pass it as a locked reference with "keep the product exactly as shown; do not change its shape, label, text, logo, color, or proportions." Generate only the scene/model around it, then verify the label/logo after.

## 2. Audience psychology → visual translation

Before generating, know who the image is for and what they need to feel reassured/persuaded. If the project already has a persona doc (from `grounded-persona-research` / `grounded-persona-research-ja`) or a channel/goal brief (`channel-info-research`, `goal-info-research`), read it instead of guessing.

Translate persona facts into visual decisions, not just copy decisions:

| Persona fact | Visual translation |
|---|---|
| Age/life-stage | Model casting, setting, wardrobe — a 20s urban persona and a 50s persona should not share a generic "stock model" look |
| Pain point / scenario | Show the *scenario*, not an abstract metaphor — a "no time to cook" persona wants a kitchen-clock/rushing-morning visual, not a random smiling family |
| Decision psychology (risk-averse vs impulse) | Risk-averse audiences respond to visual proof (real packaging, real texture, hands actually holding/using it); impulse/aspirational audiences respond to mood and aspirational context |
| Aesthetic taste of the target market/demographic | Match color/composition density to what that audience already trusts (see §3 for Japan specifically) — don't default to one global "clean minimal" look regardless of audience |

**Benefits over features, visually:** per `japanese-copywriting`'s メリット vs ベネフィット distinction, the image should show the *lived benefit* (someone relieved, comfortable, on time, confident) rather than only the product spec (don't rely on a big "500ml" callout to do the emotional work — show what 500ml *means* for that person's day).

## 3. Japan-market visual checklist

Apply this lens whenever the target audience/market is Japan — pulled from `japanese-webdesign` and `japanese-copywriting`. This is additive to realism, not a replacement.

- **安心 (anshin) over minimalism:** for JP e-commerce/LP creative, density signals trustworthiness, not clutter. A hero image with visible specs/badges/context reads as more trustworthy than a stripped-down minimal shot. Don't default to Western "less is more" framing for JP-targeted product visuals.
- **Trust signals to render when relevant:** review-count/rating visuals, "累計○○万人" style proof badges, staff/support photo (person with headset) for service brands, shipping badges (当日出荷/送料無料), company credibility cues. Only bake in numbers/certifications the user actually supplied — see §4.
- **Typography if text is baked into the image:** Gothic (ゴシック) for UI/CTA-style text, Mincho (明朝) for formal/premium editorial tone; never italicize Japanese text; keep line-height generous; avoid the numbers 4 and 9 in prominent badge/number treatments (死/苦 associations).
- **Color conventions:** red/orange reads as EC/sale/CTA; blue reads as comparison/trust/information; keep seasonal color cues (桜ピンク spring, 紅葉 autumn, cool blue summer, warm New Year winter tones) in mind for seasonal campaigns.
- **CTA wording in-image** follows `copywriting-ja` (Part 5, CTA wording).
- For non-Japan markets, do not carry these conventions over by default — re-derive density/color/CTA tone from that market's own aesthetic norms.

## 4. Claim-safety / no-fabrication rule

Text, numbers, badges and symbols baked into an image are copy: they follow the copywriting rules in the system prompt ("Text inside images").

## 5. Set consistency (multi-image marketing campaigns)

When generating more than one image for the same campaign/LP (hero + supporting shots, an ad set, a 5-image carousel):

- **Lock identity, vary role:** if a model or the product recurs, keep face/body/skin tone/styling (model) or shape/color/label (product) identical across every image. Vary pose, crop, camera angle, and the product-interaction role per image's job (attention-grab vs proof vs usage vs CTA) — don't default to reusing the same pose.
- **Product-use plausibility:** only show the product being held/worn/used the way it's actually used. Translate any reference-image gesture into a physically plausible one for this product category rather than copying it verbatim.
- **Avoid mechanical repetition:** don't put the same badge/icon/card/background motif in every image of a set unless asked — each image in a set should look like a distinct, deliberate shot, not a template with swapped text.
- **Color should serve the product, not the reference:** if working from a mood/reference image, extract layout logic and flavor, but rebuild the color palette around the actual product's real colors.
