# Example — JP Design Spec (a filled-in DESIGN.md for a Japan-facing page)

> A worked example of the single-source-of-truth spec you can produce *before*
> writing markup, so the build stays consistent. Format is adapted from the
> `stitch-design-taste` DESIGN.md template but **recalibrated to jp-page-taste**:
> centering is allowed, density runs higher, motion runs lower, hairline-grid is
> the default elevation, and the CTA carries JP soft-register copy with a tactile
> treatment. Swap the values for your own brief. This is one concrete instance,
> not a rule source — the rules live in `../SKILL.md`.

**Brief this spec was written for:** JP D2C skincare (化粧品) single-product LP,
B2C casual-polite register, mobile-first, Rakuten-density expectations,
薬機法 applies to all efficacy copy.

**Design read:** *"JP e-commerce LP for a 化粧品 brand, B2C casual-polite, needs
full specs + reviews + payment/trust badges above the fold, soft CTA, everything
visible (anshin), 薬機法-safe efficacy wording throughout."*

**Dials:** `DESIGN_VARIANCE 5 / MOTION_INTENSITY 3 / VISUAL_DENSITY 7`
(denser and calmer than the Western default — see SKILL §2).

---

## 1. Atmosphere
Clean, reassuring, generous-with-information. Reads as a trustworthy operator,
not a hype launch. Dense but organized (弁当箱 blocks), warm-neutral canvas,
one seasonal accent. No dead whitespace used as "premium" signalling — space is
spent on explanation text and proof.

## 2. Color (locked, one accent)
- **Canvas** `#faf9f7` warm off-white — never pure `#fff`
- **Ink** `#1c1b19` off-black — never pure `#000`
- **Accent / CTA** `#e8604c` warm coral (EC red-orange idiom, <80% sat)
- **Trust blue** `#0066cc` for the comparison-table header + info bands
- **Divider** `rgba(0,0,0,0.08)` 1px hairline (the default elevation, §4.4)
- **Seasonal accent (spring campaign only)** 桜ピンク `#ffd7de`
- Banned here: AI-purple gradients, teal/other stray accents in later sections,
  red ink on customer names (funeral association).

## 3. Typography
- **Body:** `"Hiragino Kaku Gothic ProN","Yu Gothic Medium","Noto Sans JP",sans-serif`, line-height `1.9`, ~35char measure, size 10-15% below the Latin equivalent.
- **Headings:** heavy Gothic (weight 700-900), paired with a color-chip or short
  underline accent (§5.4). No italics anywhere (CJK).
- **Formal/premium moment (brand-story block only):** Mincho `.formal-text`.
- **Latin runs** (product name, unit labels): Geist / Cabinet Grotesk, never Inter
  as default; `tabular-nums` for prices and stats.

## 4. Components
- **Product card:** hairline-grid cell, filled `#fff`; carries ranking badge,
  ★rating + review count, 税込 price + 割引%, points, 送料無料/当日出荷 badge.
  Every badge slot holds a real number, not a vague claim.
- **Primary CTA:** large, tactile, press-down (SKILL §7). Copy is soft-register
  (`まずは初回半額で試す`), NOT `今すぐ購入！`; secondary link `詳しく見る` gets a
  visually lighter treatment.
- **Comparison:** a real color-coded table (header row = trust-blue, recommended
  column tinted), one row per criterion — not two side-by-side cards.
- **Testimonials:** ★rating + quote + 年代・性別・地域 attribution. No
  circle-letter avatars, no invented review quotes.
- **Form:** all fields visible, `入力項目 全5項目・約60秒で完了` stated upfront,
  then 確認 → 最終確認 → 完了 checkpoints.

## 5. Hero
- Copy-first キャッチコピー naming the value in ~15 chars, 3-second grab.
- Real, non-plastic model photo (see `../references/image-realism-checklist.md`);
  leave the right third clear for copy on desktop.
- May carry more than one CTA + a short trust strip (JP inversion of the Western
  single-CTA hero). Fits the initial viewport; headline ≤2 lines.

## 6. Layout & rhythm
- 起承転結 section arc; density 7; ≤9-cell bento grids.
- Break the container shell at least twice: one comparison table, one
  left-aligned empathy (承) lead paragraph before any pain-point chips.
- Backgrounds alternate white → tinted → white; photography only in hero + one
  feature moment. No decorative gradient blobs.

## 7. Motion (intent, low)
- `transform`/`opacity` only, spring `stiffness:100 damping:20`, honor
  `prefers-reduced-motion`. Entrance fade-up on key sections only; no marquees,
  no scroll cues, no infinite loops on every card. Motion is calm by design.

## 8. Copy & compliance (薬機法 / 景表法)
- Efficacy copy stays inside the approved 化粧品 range (`肌にうるおいを与える`),
  never a medical cure claim.
- Any No.1 / ranking claim needs a cited basis (調査主体・期間) or is cut.
- 税込 stated on every price.
- No fabricated numbers, certifications, or review quotes — flag if missing.

## 9. Anti-patterns actively avoided (spot-check)
em-dashes; AI-purple; three equal cards; per-card drop shadows; circle-letter
avatars; two-card comparison; eyebrow on every section; scroll cues; hamburger
primary nav; italics on JP text; machine-translation tone; superlatives without
a number; plastic airbrushed model photo.
