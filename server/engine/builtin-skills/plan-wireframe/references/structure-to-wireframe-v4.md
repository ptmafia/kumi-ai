# LP Wireframe Production

## 1. The job, and the one red line

Three-stage flow: **structure plan (text-first) → wireframe (this skill) → design comp**.

The wireframe converts the structure plan's *written* description — what each section communicates, which elements to place, who it is relevant to — into a **visualized but still low-fidelity** page skeleton. It makes information hierarchy, grouping, rough proportions, and reading order clear at a glance, without deciding anything that belongs to "looking good."

**The red line — stated once, applies everywhere below:**

1. **No decorative design.** No illustration, real photography, decorative graphics, gradients, shadows, textures, or motion. Assets are always placeholder frames.
2. **Brand color and font are the sole exception.** If the brand has already supplied a color spec and a font spec, reflect them where a block leaves room for it. That is faithfully reflecting an existing spec, not starting visual design.
3. **Never fabricate content.** Every word and number comes from the structure plan or the user's materials. Never lift demo copy or placeholder figures from a reference page or an earlier page. Missing real data is never filled with the template's number, and never left as a placeholder: write the section from what the product truly is (§10).

Everything else in this document is craft. These three are non-negotiable.

## 2. Required input

The structure plan arrives finished. Each section already says what it communicates, which elements it places, and what it does for the reader; the page-level judgments (channel, trust, decision complexity, goal) were made when it was written. Take its plan as given and draw it.

## 3. Assembling the page

### 3.1 Every block is composed, in one shared vocabulary

There is no block library to pick from. Each section is composed for this page from the structure plan's "elements to place," in stock Tailwind utilities, using the vocabulary in §4–§5 — the same class combinations for the same role everywhere on the page. That shared vocabulary is what makes forty sections read as one page; a class nobody else on the page uses is a stray to fix (§9).

- **Compose to real content** — the slots, row and column counts come from the structure plan, never from a habitual composition.
- **Consistency of the assembled page outranks the elegance of any one block** (§9). You change which slots a block uses, never the vocabulary itself.
- **Neutral tokens only** (§4) — you are choosing a layout, never a style.

### 3.2 Priority when inputs conflict — highest first

1. **The user's own materials and explicit requirements.** A reference page, brand spec, a section they want, supplied copy or data, an explicit instruction — that governs, even where it departs from this document's defaults. Short of the red line.
2. **The structure plan** — which sections exist, their order, and what each one carries.

### 3.4 Page-type blocks

When the page has a type with its own block set (article, long-form), the run's prompt carries a `## Page-type blocks` section: blocks that belong to the FORMAT — an article's masthead, thought bubble, in-prose link and closing box; a long-form's chapter break, full-width scene and big quote. Use them for the sections they cover and compose everything else in the same vocabulary (stock Tailwind, `data-pt-*`, the skeleton's neutral tokens).

### 3.5 The user's own materials outrank everything else

They govern the drawing, not just the outline. Silence about a detail is not permission to ignore it.

| What they gave you | What to do |
|---|---|
| Rules / spec text | Treat every stated rule as a constraint. Say once if you cannot satisfy one; never drop it silently |
| A reference URL | **Open it.** Break it into blocks — section count, what each says, order, weight — then compose each block to match it |
| A screenshot | **Read the image.** Count sections, note density, where emphasis sits, content-column width relative to frame |

They govern section count, order, weight, density, rhythm, layout choice, emphasis and CTA placement, and supplied brand colors and fonts.

**Never import their wording, numbers, claims or proof as this product's.** That is the only limit.

**With no reference materials, the 構成案 is the only authority.** One outline section → one wireframe section, in the outline's order. No merging, splitting, or adding. Each section's plan drives the drawing: stated elements become blocks, stated intent picks their layout, stated content sets the row and card counts. What the outline leaves open, this document decides.

### 3.6 The page type decides everything structural

**Read the page type first.** The run's injected `## Landing page type` block names it (記事型 / 縦長 / サイト型 / アンケート / カタログ / the user's own words). It is the user's decision from the requirements step — never override it, never infer a different one from the product.

The type fixes the **core width**: 記事型 / 縦長型 / 調査型 are a **750px single column** (`max-w-[750px] mx-auto` on each section's content container); サイト型 / カタログ型 use `max-w-300` (1200px). No element wider than the core, no vw-based sizing in a 750px type.

**When the block names a format skill (`lp-type-*`), load it before drawing — its hard rules override this document.** Follow the rules it marks 【線框】 or 【両方】 and leave 【頁面】 ones to the page stage: a survey wireframe, for one, shows every question at once and writes out which answer leads to which result, the opposite of the page it becomes.

## 4. Output contract — Tailwind classes, `data-pt-type`, editor-ready

The wireframe is **editor-ready**: its sections feed straight into the LP editor v4. Follow these conventions exactly.

**Styling is Tailwind utility classes, and the CSS is not yours to write.** Author every block in stock Tailwind v4 utilities (`class="flex flex-col gap-3 text-xs text-muted"`). The wireframe view compiles the CSS for the classes on the page just-in-time (in the browser, from every section's classes) and writes it into each section's frame; the editor handoff carries that same sheet. So:

- **Style with Tailwind utilities — the vocabulary in §5 first.** Any stock Tailwind v4 utility renders, but one shared vocabulary is what keeps the page reading as one system; a made-up class name (`cta`, `bignum`, `sk-frame`…) renders as NOTHING — there is no stylesheet behind it. Never write a `<style>` block, and never put an inline `style` attribute on an element — the only declaration one may ever carry is a `--pt-` custom property (the animation variables). When a section needs something utilities cannot express, express something else: pick a layout they CAN state. There is no escape hatch — the editor this deliverable is opened in rejects an inline style outright, so a section that reaches for one does not render at all.
- **`class` and `style` are the only styling channels.** No `@container` / `cqi` / `cqw`, no pseudo-elements. Wide-screen behaviour is intrinsic (`flex-wrap` + `basis-*`, `grid-cols-[repeat(auto-fit,minmax(N,1fr))]`, `md:` variants); checkmarks and symbols are real text nodes.
- **Each block is one top-level `<section>`**, never wrapped in a presentational `<div>`.
- **EVERY element inside a section carries exactly one `data-pt-type`** — not just the ones you think of as structure. An element you leave untyped gets no editor id, so it is missing from the layer tree and cannot be clicked on the canvas: the text renders and is then un-editable, with no error anywhere to tell anyone. The one exception is an inline run INSIDE a text node (`<strong>`, `<span>`, `<br>`, `<em>` …) — that is part of its text, not a node beside it, and stays untyped. `data-pt-type` is one of 8: `section` / `container` / `text` / `button` / `media` / `shape` / `component` / `web-component`. Hierarchy: `page > section > (leaf | container)` — sections live only at the second level and never nest; a leaf's parent is a section or a container.
- **Containers nest at most TWO deep: `section › container › container › leaf` is the deepest a block may go.** The page this wireframe is handed to enforces it (a third level is rejected as `STRUCTURE` / `container-too-deep`), and the platform checks every block against the same rule before saving it. When a design wants column › grid › card, drop a level: give the grid itself the column width (`w-full max-w-300 mx-auto`) and put it directly in the section, with the heading in its own column container above it as a sibling; a card then holds its leaves directly. A box that only holds text is a text leaf with classes (`<p data-pt-type="text" class="px-5 py-4 border rounded-3xl …">`), not a container wrapping a `<p>`.
- **Responsive variants: `md:` and `max-md:` ONLY.** Those two are the whole device vocabulary, optionally followed by a state (`md:hover:`, never `hover:md:`); state variants on their own are `hover:` / `focus-visible:` / `active:` / `disabled:`. Never `sm:`, `lg:`, `xl:`, `2xl:`, `group-*:` or `peer-*:` — they all COMPILE, so nothing you can see will complain, but the editor refuses them: every later AI edit to a block carrying one is rejected once before it lands. A layout you would have written with `sm:` is written with `md:`.
- **In-page anchors must resolve.** An `<a href="#something">` whose target does not exist is flagged by the editor's page check as 「配置有误：锚点目标不存在」. So either write `href="#"` (no destination yet — the normal choice in a wireframe), or put a matching plain `id="something"` on the `<section>` you are pointing at. Never invent an `href="#sec-form"` and leave it to someone else to create the target.
- **CTAs are real `<a>`/`<button>`**, never a styled `<span>`, and the arrow goes in the text.
- **`data-pt-name`** on sections and major containers; **`data-pt-description`** (one sentence) on sections, components and CTAs only; **`data-pt-track`** `{"eventName":"…"}` on conversion elements. **Never write `data-pt-id`** — the parser assigns it, and hardcoded ids collide the moment a block is duplicated.
- **Interactive components are settings-driven empty nodes** — `<div data-pt-type="component" data-pt-component="faq" data-pt-component-settings='{…}'>`. Never hand-write their inner markup or scripts; the editor renders them. Only the component types listed in `references/tracking-and-components.md` exist.
- **Section = full-bleed band; content column = a container at `max-w-300 mx-auto`** (1200px) — except for the single-column formats (article, long-form, survey), whose column is `max-w-[750px] mx-auto` (§3.6). Never put a `max-w-*` on the section itself (it kills the full-bleed background), and never use the 600px preview-card width as a content width — see §11.
- **Color comes only from the skeleton's theme tokens**: `surface` / `surface-soft` fills, `line-soft` / `line` borders, `muted-soft` / `muted` secondary text, `ink-soft` / `ink` / `ink-strong` primary text and the primary CTA fill, `white` bands. Never a Tailwind palette class (`gray-*`, `slate-*`, `red-*` …): it compiles, but it does not follow the theme and the editor flags it (`NATIVE_PALETTE`). No other hue unless the brand supplied one (§1) — and then as a token in the theme, never a palette class.
- **Text stays legible on its background.** Pick text and background tokens with enough contrast to read at a glance: dark text (`ink` / `ink-soft`) on `white` / `surface` / `surface-soft`, `white` text only on an `ink` / `ink-strong` fill. Secondary `muted` / `muted-soft` text never sits on a tinted or dark band. **Text placed on an image** always gets an overlay between the image and the text, in the color opposite to the text: a dark overlay under white text, a white overlay under dark text. It is a solid-colored layer over the whole image area the text sits on, opaque enough that the text reads whatever the picture turns out to be, translucent enough that the picture still shows. In a wireframe that overlay is a `container` laid over the frame (`absolute inset-0 bg-ink/60` under `white` text, `bg-white/70` under `ink` text), with the text above it.
- **An image position IS a `media` leaf** — the v4 placeholder is itself an `<img>` (§6), so it is `media`, not a `container` standing in for one. A grey box that is a UI control rather than an image asset (logo slot, form field, seal) stays a `container`.

## 5. Component vocabulary — structure-plan content type → Tailwind

Translate the structure plan's "elements to place" with this table rather than reinventing a representation. The class strings are starting points to adapt (counts, sizes, `md:` variants), and the SAME role keeps the SAME string across the page.

| Content type | Representation (Tailwind) |
|---|---|
| Section band | `<section data-pt-type="section" class="relative w-full py-7 px-4 bg-white md:py-11 md:px-8.5">` (alternate `bg-surface` for rhythm) |
| Content column | `<div data-pt-type="container" class="flex flex-col w-full max-w-300 mx-auto gap-3">` (`max-w-[750px]` for single-column types, §3.6) |
| Eyebrow / section label | `<p data-pt-type="text" class="inline-block mb-2.5 text-xs font-extrabold tracking-widest text-muted">` |
| Section heading | `<h2 data-pt-type="text" class="text-xl font-extrabold leading-snug text-ink md:text-2xl">` (hero: `<h1 data-pt-type="text" class="text-2xl … md:text-4xl">`) |
| Body copy | `<p data-pt-type="text" class="text-sm leading-relaxed text-muted">`; captions `<p data-pt-type="text" class="text-xs leading-relaxed text-muted-soft">` |
| Real image / video / product photo | The v4 placeholder element (§6), its requirement in `data-pt-image-prompt` |
| Numeric / data proof | figure `<p data-pt-type="text" class="text-4xl font-extrabold leading-none whitespace-nowrap text-ink">` + a caption `<p data-pt-type="text" …>`; several in a `<div data-pt-type="container" class="grid grid-cols-2 w-full max-w-300 mx-auto gap-2.5 md:grid-cols-4">` placed directly in the section (the grid is the column — two levels max), each card a `<div data-pt-type="container" class="p-3 border border-line-soft rounded-md text-center bg-surface">` |
| User voice / review / case quote | card `<div data-pt-type="container" class="relative p-3 border border-line-soft rounded-lg bg-white">` holding stars / attribute / quote as `<p data-pt-type="text" …>` each, laid out in a `<div data-pt-type="container" class="grid grid-cols-1 w-full max-w-300 mx-auto gap-3 md:grid-cols-3">` directly in the section |
| Step flow / how-to | row `<div data-pt-type="container" class="flex items-start mb-3.5 gap-3.5">` with a number badge `<p data-pt-type="text" class="flex items-center justify-center size-9 flex-none rounded-full text-sm font-extrabold text-white bg-ink">` |
| Before/after comparison | two equal placeholders (§6, each `data-pt-type="media"`) in a `<div data-pt-type="container" class="grid grid-cols-2 gap-2">`, both at the same `aspect-*` |
| Keyword summary / tags | chip `<p data-pt-type="text" class="inline-flex items-center py-1.75 px-2.75 gap-1.5 border border-line-soft rounded-md text-xs font-bold text-ink bg-surface">` in a `<div data-pt-type="container" class="flex flex-wrap gap-2">` row |
| Guarantees / reassurance list | row `<div data-pt-type="container" class="flex items-start py-2.5 px-3 gap-2.25 border border-line-soft rounded-lg bg-surface">` whose `✓` and copy are each a `<p data-pt-type="text" …>` |
| Options / variants / plans | cards `<div data-pt-type="container" class="flex flex-col p-4 gap-2 border border-line-soft rounded-lg bg-white">` in a `<div data-pt-type="container" class="grid grid-cols-1 w-full max-w-300 mx-auto gap-3 md:grid-cols-3">` directly in the section; the recommended one `border-2 border-ink` |
| Many-item, many-attribute comparison | `<table data-pt-type="shape" data-pt-opaque class="w-full min-w-0 border-collapse table-auto text-xs text-ink">` (opaque — its cells are edited as text, and stay untyped), cells `py-2.25 px-0.75 border border-line-soft text-center md:px-2`, header cells `bg-surface font-extrabold text-muted`, our column `bg-line-soft` |
| Call to action — primary | `<a data-pt-type="button" href="#" class="inline-flex items-center justify-center w-full py-4 px-8 rounded-xl text-base font-bold whitespace-nowrap no-underline text-white bg-ink md:w-auto">`. `href` is `#` unless the target `<section>` carries a matching `id` (§4) |
| Call to action — secondary | the SAME string with `border-2 border-ink text-ink bg-white` instead of the dark fill |
| Price / fee | price `<p data-pt-type="text" class="text-3xl font-extrabold whitespace-nowrap text-ink">` beside a struck `<p data-pt-type="text" class="text-sm text-muted-soft line-through">` |
| Problem empathy band | a `<section data-pt-type="section" class="… bg-surface">` with a check list of the reader's own lines, each line a `<p data-pt-type="text" …>` |
| Product / feature with image | `<div data-pt-type="container" class="flex flex-col gap-4 md:flex-row md:items-center">` (`md:flex-row-reverse` to alternate), frame and text each `min-w-0 flex-1` |
| FAQ | a `faq` component (empty settings node; see `references/tracking-and-components.md`) |
| Nav / footer | nav `<div data-pt-type="container" class="flex flex-wrap items-center justify-between gap-2 py-2 px-4">`; footer `<section data-pt-type="section" class="py-6 px-4 text-xs text-muted-soft bg-surface">` |

If a content type isn't covered, do not force-fit. Ask "what is this content's essence, how does the reader scan it," then compose a low-fidelity representation from the same tokens, radii and type scale — no new colors, no decoration.

### 5.1 One section, end to end

What the vocabulary above looks like assembled — a feature split with a primary and a secondary CTA, two container levels deep (the limit). Adapt slots and counts to the outline; keep the class strings.

```html
<section data-pt-type="section" data-pt-name="特長" data-pt-description="主力機能を一つ、画面と説明で伝える" class="relative w-full py-7 px-4 bg-white md:py-11 md:px-8.5">
  <div data-pt-type="container" data-pt-name="本文カラム" class="flex flex-col w-full max-w-300 mx-auto gap-3">
    <p data-pt-type="text" class="inline-block mb-2.5 text-xs font-extrabold tracking-widest text-muted">FEATURE</p>
    <h2 data-pt-type="text" class="text-xl font-extrabold leading-snug text-ink md:text-2xl">申し込みから利用開始まで、その日のうちに</h2>
    <div data-pt-type="container" class="flex flex-col gap-4 md:flex-row md:items-center">
      <img data-pt-type="media" data-pt-placeholder data-pt-image-prompt="スマートフォンで申し込み画面を操作している手元" src="" alt="スマートフォンで申し込み画面を操作している手元" class="w-full min-w-0 flex-1 aspect-4/3 max-h-[92vw] rounded-md bg-surface">
      <p data-pt-type="text" class="min-w-0 flex-1 text-sm leading-relaxed text-muted">入力は3項目だけ。審査結果はその場で表示され、書類の郵送はありません。</p>
    </div>
    <div data-pt-type="container" class="flex flex-col gap-2 md:flex-row">
      <a data-pt-type="button" data-pt-track='{"eventName":"cta_apply"}' href="#" class="inline-flex items-center justify-center w-full py-4 px-8 rounded-xl text-base font-bold whitespace-nowrap no-underline text-white bg-ink md:w-auto md:flex-1">今すぐ申し込む →</a>
      <a data-pt-type="button" href="#" class="inline-flex items-center justify-center w-full py-4 px-8 rounded-xl text-base font-bold whitespace-nowrap no-underline border-2 border-ink text-ink bg-white md:w-auto md:flex-1">資料を見る</a>
    </div>
  </div>
</section>
```

## 6. Asset placeholder ratios

**Each image position states a ratio based on what asset ultimately goes there and how heavy it is in the hierarchy** — `4/3` is only the fallback. Every image/material position is emitted as one v4 placeholder element:

```html
<img data-pt-type="media" data-pt-placeholder
     data-pt-image-prompt="concise asset description"
     src="" alt="concise asset description"
     class="w-full aspect-4/3 max-h-[92vw] rounded-md bg-surface">
```

Three parts of that are not optional. `src` stays **empty** — that is what makes it a placeholder rather than an image. An **`aspect-*` class is mandatory**: it reserves the space, so the layout does not jump when the real asset lands. And `data-pt-image-prompt` carries the asset requirement — one line, under 1000 characters, describing what the picture shows; mirror it into `alt`. The editor keeps that prompt when a generated image replaces the placeholder. Style it as a flat `bg-surface` block with `rounded-md` and NO border — the grey fill already marks the slot, and a border stays wrapped around the picture once a real image replaces the placeholder.

A wireframe NEVER ships a real image — no non-empty `src`, no `placehold.co` or other third-party URL. The placeholder element above is the only allowed asset representation.

**Rules:**

- **A diagram is NOT an image position.** Flow, structure, comparison, cross-section — anything whose meaning lives in its labels — is built out of boxes, arrows and the token colors, never put in a placeholder. The test is the camera: a lens can be pointed at a product, a person, a place, a material; it cannot be pointed at a process. (A sketch the server lays into a placeholder for review is generated by an image model, and an image model writes no text — a diagram sent there comes back as empty boxes.)
- **Elongated UI controls** — logo, global nav, phone-number bar — are NOT image placeholders. They stay fixed-size grey `container` slots (`bg-surface`, no border) (`w-30 h-9.5` and the like), outside the `3/2` floor and without `data-pt-placeholder`. A 4:3 rectangle makes a logo read as a square image. The test: is this ultimately an image asset, or a single UI control?
- **A placeholder must not eat the phone's first screen.** Full-width frames carry `max-h-[92vw]`, capping them at roughly half a phone screen — keep it. A full-width `4/5` frame is 440px in a 390px column and pushes the block's actual argument below the fold.
- **Never set an inline `aspect-ratio` on a hero frame** — it defeats the responsive rule and a `3/4` hero becomes a column-filling tower at desktop width.
- **The asset requirement goes in `data-pt-image-prompt`**, never as a visible caption sibling stealing space beside the frame.
- **The prompt names nothing that would end up written or coloured in.** The review sketch in the frame is drawn from `data-pt-image-prompt` by an image model, which draws every word it is given — in black ink on white.
  - Anything that would carry writing — sign, poster, package, screen, form, tag — is described as blank (無地の看板、ラベル面が空白のパッケージ). No quoted copy, numbers, prices, or names of products, brands, shops or sections anywhere in the prompt: copy is set as HTML on or beside the frame.
  - Describe people and things by shape, material and pose. Leave out every word that decides a colour or a darkness — a colour name, or a thing whose colour comes with it (黒髪、喪服、夜景、逆光のシルエット) — unless that colour is the point of the image.
  - Faces keep their mouths closed: 微笑む, not 大笑いする or 口を開けて驚く.

## 9. Consistency

Peers in one block share one structure: if one card has an image, all do. Across the page, the same role at the same level looks the same — same-tier CTAs share one class string, recurring elements (eyebrows, headings, data cards, quote cards, check lists, price blocks) have one representation each.

## 10. Copy: write a first draft, never placeholders

Write every line as a first draft following the copywriting rules in the system prompt ("Draft copy in the wireframe").

Where real material is missing — a real customer's words, actual sales or rating figures, the fine print of a return policy — do not invent it and do not leave a to-do frame: write the section from what the product truly is and what using it is like.

## 11. Mobile-first is mandatory

Most of these LPs are driven by mobile ad traffic, so **the phone view is the primary view**. Adapting blocks and bending layouts for consistency must never break it.

**The 600px column is the review viewport, not a page width — never write it into a section.** The wizard renders each section in a sandboxed iframe inside a ≤600px preview card, so that is the width you are *looking* at. It is not the width of the page you are *building*. A section is a full-bleed band (`w-full`) whose content column is a container at **`max-w-300 mx-auto`** — which simply doesn't bind at 600px and lets the same markup fill a desktop canvas later. A section carrying `max-w-[600px]` renders identically in the preview and then arrives in the editor as a permanently narrow page.

Mobile is the baseline you verify first; `md:` variants are the enhancement.

**No vertical columns on a phone.** Below `md:` every section reads as one column: text beside text, image beside text, card beside card all stack, and columns appear only from `md:` up (`grid-cols-1 md:grid-cols-N`, `flex-col md:flex-row`). The only things that may share a row on a phone are short, uniform items read at a glance — the figures of a numbers block, chips, a before/after pair.

**Most of the red lines are guaranteed by a handful of utilities — put them on every instance of the role:**

| Role | Utilities | What they guarantee |
|---|---|---|
| Every CTA | `whitespace-nowrap` | Label never wraps |
| CTA pair | `flex flex-col gap-2 md:flex-row` + each `md:flex-1` | Pair stacks on mobile, sits side by side only when there is room; equal height |
| Secondary CTA | the primary's string, only fill/border swapped | Same button, lower tier. Never press a chip or a reassurance row into service as a CTA |
| Phone number, figure, price | `whitespace-nowrap` | Numbers never split |
| Card grids | `grid grid-cols-1 … md:grid-cols-N` | Fills in DOM order. **Never `columns-*`** — it balances by height and holes the middle |
| Side-by-side rows | `flex flex-col md:flex-row`, children `min-w-0 flex-1` | Switch direction only; no basis that turns into a height when the row flips |
| Before/after pair | `grid grid-cols-2`, both frames the same `aspect-*` | After never smaller than Before |
| Tables | `w-full min-w-0 table-auto` | No artificial min-width; only a genuinely wide table gets an `overflow-x-auto` wrapper |
| Image frames | `max-h-[92vw]` | No placeholder eats the phone's first screen |

**The judgment calls CSS cannot make for you:**

- **A button label that doesn't fit is fixed in this order:** ① shorten the copy (`今すぐ購入する ／ 初回 ¥〇,〇〇〇` → `今すぐ購入 ／ 初回 ¥〇,〇〇〇`), mirroring the sibling button's wording; ② step the type down one deliberate size (`text-sm`); ③ stack the row so the *other* content wraps. Never by wrapping inside the button.
- **A phone number that IS the primary CTA never shrinks.** Reclaim space around it — relax the frame's padding, give it its own row, drop the 受付時間 caption to the next line.
- **Never put a whole sentence in a figure style.** In 「査定でもらえる 〇,〇〇〇円分」 only 〇,〇〇〇円分 is the figure.
- **Hero overprint covers at most 1/3 of the KV.** The overlay holds the kicker and catch copy **only** — the explanatory sentence goes below the image. Taller overlays hide the subject and the KV stops saying anything. If it won't fit, make the image taller (the overlay lives inside it, so it costs no page height) or shorten the copy.
- **Declare responsive overrides after the mobile base.** A wide-screen rule written before an equal-specificity base silently never applies.
- **Vertically stacked image+text is centred**, never parked top-left. Text inside a text block may stay left-aligned.
- **A rival comparison table leads with our column** — 当社/自社/本製品 right after the row-header column, then A社/B社/C社. (A highlighted recommended plan among *our own* plans is a different convention and stays where the design wants it.)
- **Header CTAs sit inside the nav row** at natural size, pushed right, row allowed to wrap — never a full-width button band under the header, which reads as a hero CTA. Hamburger is top-right, never beside the logo.
- **No emoji.** 🛒📞📅🌐 are colour pictographs and break the line-art system. Use text-presentation glyphs (`☎ ✓ ★☆ ○◯— → ①②③`), a plain word, or a placeholder frame.
- **＼Title／ headings only on promotional headings** — 特典・キャンペーン・限定・お得. Out of 証明・実績・FAQ・会社概要, where it reads as noise.

**How to verify — measure, don't eyeball.** Render headless at 320 / 360 / 375 / 390px (plus your web width) and assert: every button / figure / phone label occupies **one visual line** (count `Range.getClientRects()`, merging rects that overlap vertically — a 19px number and its 11px unit share a line with different rect tops); no element exceeds its parent; side-by-side buttons agree on `font-size` and `border-top-left-radius`; every text node keeps ≥10px from the card edge (skipping placeholder images and descendants of any `overflow:hidden/auto` ancestor — nav clipping and table scrolling are intentional).

## 12. Required skill invocations

- **Audience is Japan:** `jp-page-taste`, its wireframe-stage rules. Japanese copy follows `copywriting-ja`, which arrives in the system prompt.
- **Any other audience:** `web-de-slop`, following its "Scope — wireframe stage vs page-design stage" section.

Where a finding collides with the red line (§1), the red line wins.

## 13. Pre-delivery checklist

```
[ ] Every section traces to one structure-plan item, in its order; nothing added or dropped
[ ] Every word and figure comes from the outline or the user's materials; nothing borrowed or invented, no placeholder copy
[ ] Same role, same class string across the page (§5, §9); text legible on its background (§4)
[ ] Every asset position is a v4 placeholder with empty src, an aspect-* class and data-pt-image-prompt (§6)
[ ] No decoration, no palette classes, no inline style, no <style> (§1, §4)
[ ] Phone width checked: no wrapped button label, no split figure, no horizontal overflow (§11)
[ ] **every element inside a section carries exactly one `data-pt-type`, one of the 8 values** — inline runs inside a text node (`<strong>` / `<span>` / `<br>`) excepted. Re-read your own blocks for an untyped `<h1>` / `<h2>` / `<p>` / `<div>`: nothing will report it, and every one of them is text the user cannot select in the editor
[ ] no `sm:` / `lg:` / `xl:` / `group-*:` / `peer-*:` anywhere — the device vocabulary is `md:` and `max-md:` only (§4)
[ ] every `href="#…"` is either the bare `#` or points at a `<section>` that carries that exact `id` (§4)
```
