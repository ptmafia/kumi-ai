# Realism self-check (human models)

Run every generated model image through this. Each ✅ line is something a REAL
photo has and a plastic AI render lacks. Count the fails, then fix the block
noted — don't blindly re-roll or add "ultra-realistic". **But realism cuts both
ways:** the "Over-correction" section below catches the opposite failure —
a model made tired, blemished, or wrong-aged in the name of realism.

## Before you check: which shot is this?
- **Model shot (モデル図):** clean healthy luminous skin, pro lighting,
  designed/solid background. Judge the Skin section for *texture without gloss* —
  do NOT reward blemishes/eye-bags here.
- **User-scene shot (ユーザー場景図 / UGC):** real portrait, candid snapshot feel,
  real environment. More lived-in texture is fine here — but still healthy.

## Skin (the biggest tell)
- [ ] Visible pores / micro-texture, not a smooth matte surface → *fix: imperfection block + directional light*
- [ ] Skin looks **healthy** (not sallow, not grey, not exhausted) → *fix: subject/light block*
- [ ] No waxy sheen or uniform "glow" across the face → *fix: light block (kill flat frontal light)*
- [ ] (User-scene only) natural tone variation / a faint imperfection present → *fix: imperfection block*

## Over-correction (the opposite failure — don't create a haggard model)
- [ ] Model does NOT look tired / gaunt / unwell / 颓废 → *fix: trim the imperfection block; remove eye-bags/deep-line words*
- [ ] Blemishes/wrinkles are not piled on beyond what a real healthy person has → *fix: cut flaw-words to 1–2 texture cues*
- [ ] Age matches the target audience — not aged-up "for realism" or youthened "for beauty" → *fix: subject block (state the intended age)*

## Light & form
- [ ] Directional light with real shadows on one side → *fix: light block*
- [ ] Catchlights in the eyes are consistent with the light direction → *fix: light block*
- [ ] Depth of field looks optical, not a fake blur halo → *fix: camera block*

## Anatomy & identity
- [ ] Face is slightly asymmetric (real faces are) → *fix: subject block ("slight asymmetry")*
- [ ] Hands correct: five fingers, natural grip on the product → *re-roll; describe the grip*
- [ ] Teeth/eyes not uncanny, ears/jewelry consistent → *re-roll*
- [ ] Hair has stray flyaways, not a helmet → *fix: subject block*

## Marketing fit
- [ ] Model looks like someone a brand could actually hire — healthy, right age, not a fantasy ideal AND not worn-out → *fix: subject block (age + ordinariness)*
- [ ] Product is legible, correctly held/worn, in focus → *fix: subject/action block*
- [ ] (Real product supplied as source) product is **unchanged** — shape, label, logo, color, proportions true to source → *fix: re-run with the product region masked/locked; never accept a redrawn product*
- [ ] Composition leaves room for copy/logo at the intended placement → *fix: setting/camera block*

## Verdict
- 0–2 fails: ship / minor retouch.
- 3–5 fails: fix the single most-cited block and re-roll.
- 6+ fails: the prompt is off-balance — either still praising the subject
  (plastic) or piling on flaws (haggard/wrong-age) — rewrite using the 6-block
  structure and calibrate texture to the shot type.
