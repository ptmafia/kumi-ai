---
name: jp-page-taste
description: 日文页面的去 AI 感规则（面向日本受众的 LP：信息密度、安心感与信任信号、柔和的 CTA、敬语、翻译腔、薬機法 / 景品表示法、可信的图片）。企划的产物语言是日文时才会挂上；企划与线框阶段只用其中的结构规则。
metadata:
  builtin: "true"
  version: "1.0"
---

<!-- 搬自 mastra-ai-lp-service workspace/skills/jp-page-taste（e415417a），按 Kumi 改写：工具名、去掉 Ptengine 专有部分。规则正文保持原文。 -->

# JP Page Taste — Anti-AI-Slop Design, Copy & Imagery for Japan

> Design, copy, and imagery are **one decision** for a Japan-facing page, not
> three. A dense product card is only "trustworthy" if the copy inside it is
> specific; a soft CTA only reads as polite if the layout isn't screaming; a
> hero photo only reads as real if the person in it has pores. This skill makes
> that fusion the default instead of bolting translated copy and glossy AI
> images onto a Western template.

**Two jobs at once:**
1. **去AI化 (de-slop):** strip the signatures that make a page read as
   machine-generated — the AI-purple gradients, the three equal cards, the
   em-dashes, the category-label-on-every-section rhythm, the plastic airbrushed model.
2. **日本化 (Japan-fit):** apply the Japan defaults that *invert* the Western/AI
   default — density as trust, everything-visible anshin, soft keigo CTAs,
   quantified proof over superlatives.

When these two conflict (they sometimes do — e.g. Western taste says "more
whitespace", Japan wants enough information to earn trust while the page still
breathes), **Japan wins on aesthetic and copy
direction; the anti-slop engineering discipline (motion, a11y, no fake
screenshots, real assets) still applies underneath.**

---

## Stage gate — this skill loads at both stages

At the **wireframe** stage, skip any rule that names a color, typeface, shadow,
corner radius, or hover/press state. Apply everything else: structure, density,
order, proof format, CTA count and placement. Copy rules live in `copywriting-ja`.

At the **page-design** stage, apply all of it.

## 0. Read the Room (Japan Edition) — do this before any code

Place the brief on these axes; they drive every decision below:

1. **Formality register** — set by `copywriting-ja` (Part 3, 文体と媒体).
2. **Buyer psychology** — impulse purchase vs consensus decision vs
   trust-building before contact.
3. **Category regulation** — is this cosmetics / 健康食品 / beauty device /
   医療 / 金融? If yes, `copywriting-ja` (薬機法 / 景品表示法) is load-bearing, not optional.
4. **Existing JP presence** — JP-first, or a transcreation of an English site?
   Transcreation carries the biggest risk of Western defaults leaking through.

**Output a one-line design read before generating**, e.g.:
> *"Reading this as: JP B2B SaaS landing for IT decision-makers, formal keigo,
> 資料ダウンロード as primary CTA, needs ISO/ISMS band + named case studies."*

If genuinely ambiguous, ask **exactly one** clarifying question, then commit.

---

## 1. Core Philosophy — the Japan default inverts the Western/AI default

| Concept | Meaning | What it overrides |
|---|---|---|
| **安心 (Anshin)** | Reassurance through zero surprises | Progressive disclosure, "learn more" gating |
| **一目瞭然 (Ichimoku Ryouzen)** | Understood at a glance, no clicking | Hidden nav, collapsed specs, single-CTA hero |

The master inversion:

| Western / AI instinct | Japan default | Why |
|---|---|---|
| "Less is more" | "More is trust" | Hiding info reads as hiding something |
| Progressive disclosure | Everything visible upfront | Anshin — no surprises before a decision |
| Single hero CTA | Multiple detailed CTAs + info blocks | Ichimoku Ryouzen |
| Minimal form fields | All fields visible + progress counter | Anshin — see the whole process first |
| One confirmation | 確認 → 最終確認 → 完了 | Mistake-prevention culture |

---

## 3. 去AI化 — Anti-Slop Rules (every page, JP or not)

Hard bans unless the brief explicitly asks for one.

### 3.1 The Anti-Default reflex
Never default to: **AI-purple / blue-glow gradients, centered hero over dark
mesh, three equal feature cards, glassmorphism on everything, infinite-loop
micro-animations, Inter + slate-900, pure black `#000`, pure white `#fff`.**

### 3.2 Copy tells
In `copywriting-ja` (Part 2 Facts and honesty, Part 4).

### 3.4 Production-test tells (banned outright)
- **No category-label eyebrows** (「品質」「FAQ」「FEATURES」 — a label that only names the
  section's type). A benefit line the structure plan's copy puts above a heading is copy,
  not a label — and it is written only when the page preferences ask for one. When they do,
  every content section carries a short benefit line (the eyebrow, smaller than the heading)
  above a short noun heading.
- **No section-number eyebrows** (`00 / INDEX`, `001 · Capabilities`,
  `06 · how it works`), no `01 / 4` pagination on tiles, no `Scroll · 001`. Exception: when a page groups 3–4 parallel strengths as numbered points with an index, a large 01–04 figure beside each point's heading is allowed.
- **No scroll cues** (`Scroll`, `↓ scroll`, bouncing chevrons, mouse-wheel icons).
- **No decorative colored status dots** on every nav item / list row / badge.
- **No div-based fake screenshots** (fake task list / terminal / dashboard built
  from styled `<div>`s). Use a real screenshot, a generated image, a real
  mini-component, or nothing.
- **No decoration text strips** (`BRAND. MOTION. SPATIAL.`, `DESIGN · BUILD ·
  SHIP`), no vertical rotated text, no crosshair/hairline grid lines as pure
  decoration, no weather/locale/time strips (`TOKYO 14:23 · 18°C`).

### 3.5 Docs-site tells (banned outright)
- Callout / admonition boxes (💡Tip, ⚠️Note, colored left-border info boxes).
- Emoji, above all as icons or list bullets. Use `◎ ○ △ ✕ ✓ ★ ※ ▼` instead.
- Markdown-style blockquotes (left rule plus italic plus gray fill). Quote with a **speech
  bubble** (someone's words), a **thought bubble** (an unspoken line), or **large 「」marks**
  (turning your own prose into a quotation). Say who is speaking, directly below.
- The stock Tailwind / Bootstrap palette (that blue, that gray, that purple).
- A big frame around a small payload: heavy padding and generous whitespace
  around one icon and one short line. Fill it or shrink it.
- A wide viewport with the content in a narrow centered column and flat empty
  margins down both sides. Treat the sides with background, color, or imagery,
  or widen the column.
- Content-thin sections: three lines stretched across a whole screen.

### 3.6 Copy self-audit (before ship)
Japanese copy is written and checked by `copywriting-ja`, which arrives in the system prompt.

### 3.7 Engineering discipline
- **Real design system when one fits.** Use the official package (shadcn/ui,
  Radix Themes, Tailwind v4, a corporate DS) — never hand-recreate its CSS,
  never ship it in default state. One system per project.
- **CSS Grid over flexbox math** (`grid grid-cols-2 gap-4`, never
  `w-[calc(50%-1rem)]`). **`min-h-[100dvh]`, never `h-screen`** for full-height.
- **Icons from a library** (Phosphor / HugeIcons / Radix / Tabler), one family,
  standardized stroke width. Never hand-roll icon SVG paths. (Diagrams are the
  opposite case: they ARE drawn as inline SVG, see §9.0 and `page-illustrations`.)
- **Motion: animate only `transform` + `opacity`**, spring or custom cubic-bezier
  (never bare `linear`/`ease-in-out`), honor `prefers-reduced-motion`. **Never**
  `window.addEventListener("scroll")` or `useState` for continuous scroll/pointer
  values — use `useScroll`/`useMotionValue`/IntersectionObserver.
- **Full interactive states:** skeleton loaders (not spinners), composed empty
  states, inline errors. **Button contrast WCAG AA** (no white-on-white, ghost
  buttons over photos get a scrim/stroke). CTA label fits one line.
- **One theme per page** (light/dark/auto locked at root; sections don't invert).

Deep version: `references/frontend-engineering.md`.

---

## 4. Layout & Structure (Japan direction)

### 4.1 Information density = the trust signal
A product card carries: ranking badge, review count, shipping info, full specs,
original and sale price, discount %, points earned, delivery estimate. Omitting
any of these reads as concealment. Put the full return policy on the page as text, not a link. Write
explicit explanation text; labels and icons alone are not enough.

### 4.3 Comparison — prefer a real table over two side-by-side cards
One row per criterion, one column per option, same criterion on the same
horizontal line. Distinguish the header row and the recommended column **by
color, not by border or shadow**. Two cards with independent checkmark
lists make the reader align them by eye, which fights Ichimoku Ryouzen.

### 4.4 Card elevation = hairline grid
Cards share 1px dividers against a common background: CSS grid with `gap: 1px`,
the grid background acting as the divider, cards filled white. No per-card
shadow. Reserve drop-shadow for the 1-2 elements that must feel lifted (hero
visual, sticky or primary form card).

### 4.5 Section rhythm — vary the container, not just the copy
**Break the shell at least twice** on a 6+ section page: at least one real data
table (§4.3), at least one left-aligned lead paragraph (`copywriting-ja` Part 4). **Centering is
fine in JP** — the tell is identical container shape section after section.

### 4.7 Backgrounds — color and illustration blocks, not stacked photos
Alternate white → tinted → white section backgrounds, or put a light
illustration behind one block. **Reserve photography for the hero and at most one
feature moment.** Consecutive full-bleed photo backgrounds flatten the rhythm.

### 4.8 Hero discipline
Hero fits the initial viewport. Headline ≤2 lines on desktop; a 4-line headline
is a font-size error. Top padding cap `pt-24` desktop. Max 4 text elements
(eyebrow-or-brandstrip [0-1] / headline / subtext / CTAs). The 導入企業 logo wall
goes **under** the hero. The JP hero may carry more than one CTA and an info
block (§1).

## 5. Typography (Japan)

### 5.3 Hierarchy without case
Japanese has no upper/lowercase. Build hierarchy with **size, color-blocked
sections, borders and frames, icons and badges, and bold**. No italics, no
ALL-CAPS or Title-Case tricks.

### 5.5 Jump rate
Widen the size gap between the headline and what surrounds it. Set caption and
legal text genuinely small next to a large headline.

Treat key numbers, percentages, and prices as graphic objects: the figure large,
its unit label small beside it.

---


## 7. Materiality, Shadows & Buttons (Japan)

- **Default depth = hairline grid** (§4.4), not per-card shadows. Tint any shadow
  you do use to the background hue; no pure-black drops on light backgrounds.
- **Shape consistency lock** — one corner-radius scale per page (or a documented
  rule like "buttons pill, cards 12px, inputs 8px") followed everywhere.
- **The primary marketing CTA is large and tactile with a press-down state.**
  Build clickability through depth (offset shadow, top-highlight) and a real push
  on hover/active. **Only the genuinely-primary CTA** — on every button it is noise.
```css
.cta-button        { padding:18px 48px; font-size:18px; font-weight:700; border-radius:8px;
                     box-shadow:0 6px 0 var(--cta-shadow), 0 8px 16px rgba(0,0,0,.15);
                     transition:transform .1s ease, box-shadow .1s ease; }
.cta-button:hover  { transform:translateY(2px); box-shadow:0 4px 0 var(--cta-shadow), 0 6px 12px rgba(0,0,0,.15); }
.cta-button:active { transform:translateY(6px); box-shadow:0 0 0 var(--cta-shadow); }
```
---

## 8. Forms & Confirmation (確認文化)

- **Show every field at once** with a progress counter (入力項目: 12項目中3項目
  入力済み). Never a hidden-step wizard on decision-critical flows.
- The line above the fields that states the field count and the time follows `copywriting-ja` (Japan copy defaults).
- **Multiple confirmation checkpoints** (注文内容確認 → explicit dialog →
  最終確認 → 完了 with next steps). Expected friction, not UX debt.
- Label above input, error below, `gap-2`, no placeholder-as-label. All form
  text passes WCAG AA contrast; visible focus ring required.

---

## 9. Imagery

### 9.0 Drawn or photographed
Could a camera have taken it? If not (a concept, a structure, a flow, a comparison of mechanisms),
draw it as inline SVG with its labels in real wording; the image generator writes no text. If yes
(the product, a person, a place, a texture), use a real photo, a real screenshot or a generated
photographic image, never line art.

### 9.1 Assets
- With an image tool available, generate section-specific images at the correct aspect ratio.
- One icon style and one photographic grade across the page.
- Testimonials: star rating (★★★★☆) + quote + 年代・性別・地域. No initial-letter avatars.

### 9.2 去AI感 / 去塑料感 — believable human models
**Describe the capture, not the subject's quality.** Drop `8K / masterpiece /
flawless / perfect` — those words trip beauty-mode and produce the waxy look.
Build the prompt in six blocks: subject (ordinary, specific, at the audience's
age) → wardrobe + product + action → setting → camera and lens → light →
realism finish.

**Light is the texture-revealer.** Pores appear only when light skims skin. If
the skin looks plastic, fix the light block first — never pile on quality
adjectives.

**Two failure modes, not one.** Plastic (airbrushed) and over-corrected (tired,
blemished, aged, 颓废 in the name of realism). Aim for the healthy middle. Don't
stack flaw-words.

**Pick one shot type and follow its rules.** Model shot: clean healthy skin,
professional light, designed background. User-scene shot: real portrait, candid
feel, real environment, lived-in texture. Their skin/light/background rules are
opposites.

**State the model's age and match it to the audience.**

**A real supplied product is never redrawn.** Mask or lock its region, or pass it
as a locked reference ("keep the product exactly as shown; do not change its
shape, label, text, logo, color, or proportions"). Generate only the scene
around it, then verify the label.

**Cast for Japan** — age, styling, wardrobe, props, and season plausible for a
Japanese audience and this product. No generic diverse-stock-office look.

For `nano-banana-pro` / `gpt-image2` (no negative-prompt field) put avoidance in
one plain sentence: "unretouched and natural, not glossy, not airbrushed, no
beauty-filter smoothing, avoid waxy plastic skin." If it drifts tired: "healthy
well-rested skin, not haggard, do not age the face."

**Read before generating imagery:** `references/image-realism-checklist.md`
(run every human-model output through it), `references/image-marketing-principles.md`,
`references/image-negative-prompts.md`, `references/image-model-notes.md`.

---

## 10. Copywriting (Japan)

Japanese copy rules are in `copywriting-ja`.

## 11. Legal / Compliance — 薬機法 & 景品表示法

Japanese claim rules are in `copywriting-ja` (`## Japanese claims — 薬機法 & 景品表示法`).

---

## 12. Pre-Flight Checklist — count these before declaring done

**去AI化**
- [ ] No callout boxes, emoji, markdown blockquotes, or stock Tailwind palette (§3.5)
- [ ] ≥4 distinct layout families on a 6+ section page; no three-equal-cards (§4.5)
- [ ] No category-label eyebrows; no section-number labels, no scroll cues (§3.4)
- [ ] No generic names, fake-round numbers or AI filler verbs (`copywriting-ja` Part 2)
- [ ] Every visible Japanese string run through `copywriting-ja` (Part 8)

**日本化**
- [ ] One-line Japan design read stated (§0)
- [ ] Every decision-critical fact visible without a click (§4.1)
- [ ] Comparisons use a real table where one fits (§4.3)
- [ ] Forms: every field visible, total count and time stated upfront (§8)
- [ ] CTA copy says what happens after the click; soft register, secondary weight (§7, `copywriting-ja` Part 5)
- [ ] JP typography: no italics, no case tricks,「、」not「，」, pronouns dropped (§5, `copywriting-ja` Part 4)

**画像**
- [ ] Human models built with the 6-block capture prompt; skin healthy, not waxy and not haggard (§9.2)
- [ ] Any real supplied product is unchanged — label, logo, shape, color (§9.2)

**法務（regulated categories）**
- [ ] No 薬機法-violating efficacy claims for 化粧品 / 健康食品; every No.1 / 最安 / 世界一 carries a cited basis (`copywriting-ja`)
- [ ] No fabricated numbers or sources — missing facts flagged, not invented (`copywriting-ja`)

---

## 13. Bundled references

- `references/frontend-engineering.md` — the engineering layer under §3.7:
  stack, GSAP / Motion skeletons, performance and a11y guardrails, dark mode,
  the audit-first redesign protocol.
- `references/image-realism-checklist.md`, `references/image-marketing-principles.md`,
  `references/image-negative-prompts.md`, `references/image-model-notes.md` — the
  image set (§9.2).
- `examples/jp-design-spec-example.md` — a worked JP DESIGN.md spec for a 化粧品
  LP. A fill-in template, not a rule source.
