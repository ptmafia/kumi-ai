---
name: web-de-slop
description: 非日文页面的去 AI 感规则（让页面读起来是专业作品而不是 AI 模板：通用核心 + 市场分支）。企划的产物语言不是日文时才会挂上；企划与线框阶段只用其中的结构规则。
metadata:
  builtin: "true"
  version: "1.0"
---

<!-- 搬自 mastra-ai-lp-service workspace/skills/web-de-slop（e415417a），按 Kumi 改写：工具名、去掉 Ptengine 专有部分。规则正文保持原文。 -->

# Web De-slop

Polish the generated page so it reads as professionally art-directed, not an AI
template or a framework-scaffolded docs site.

## How to use this skill

1. **Always apply Part 1 (Universal Core).** These rules hold for every market.
2. **Then pick exactly one branch in Part 2** based on the target audience:
   - Target is **Japan** (or a Japanese-LP style is requested) → also apply **2-J**.
   - Target is **not Japan** (Western / global / editorial default) → also apply **2-N**.
3. Where a branch rule refines a universal one, the **branch wins** for that market.
4. **If the market is unknown, ask; do not silently default.**

---

## Scope — wireframe stage vs page-design stage

This skill's full power is meant for the **page-design (high-fidelity, coded)**
stage. At the **wireframe (low-fidelity structure)** stage, reference **only the
structural decisions** below; ignore everything that is a visual / typographic /
color / imagery / interaction treatment — a wireframe is deliberately low-fi and
those choices don't exist yet.

**Reference at the wireframe stage (structural only):**
- Layout & composition as *structure*: band the page into chapters, give the
  page a density rhythm (never a flat, content-thin run), vary the number of
  cards per row by actual content count, one clear focal point per screen, and
  avoid too-many-centered / too-many alternating two-column / uniform
  three-column layouts.
- Proof & components as *structure*: choose comparison **tables** over cards,
  plan mechanism as diagrams/charts, and give testimonials real face / name /
  title / substantial-quote slots — never fabricated proof.
- CTA **placement & cadence**: how many CTAs and where (at decision points,
  after value is stated), and hard vs soft conversion split.
- The Part 2 market-split dimensions that are structural: **Information
  density**, **Selling-point lists** (table/prose vs checklist), **CTA cadence**,
  and the *presence* (not the styling) of badges/ribbons and speech-balloons.

**Do NOT reference at the wireframe stage — page-design only:**
- All **Color** rules (dominant hue + accent, accent reserved for CTAs,
  gradients, dark photographic anchor sections).
- **Typography** styling specifics (jump-rate sizing, line-height /
  letter-spacing, multi-column rules, font pairing, Gothic/Mincho tone).
- **Imagery** art direction (transparent-background heroes, feathered edges,
  overprinted hero type, consistent lighting/color-grade, bleed/overlap as a
  visual effect).
- **CTA micro-interactions** (hover / press states).
- The visual "forbidden tells" (emoji, callout boxes, markdown blockquotes,
  default Tailwind/Bootstrap palette) — these bite at page-design time; a
  low-fi wireframe is monochrome and has none of them yet.
- Part 2 visual treatments: inline emphasis coloring / marker / emphasis dots,
  vertical text, oversized-numeral-as-graphic,
  and rounded-card / soft-shadow / pill / seal styling.

---

## Part 1 — Universal Core (apply to every page, any market)

### Strictly forbidden

- Callout / admonition boxes (💡Tip, ⚠️Note, colored left-border info boxes) — the single most typical slop tell; they reek of a docs site.
- Emoji — especially used as icons or list bullets.
- Markdown-style blockquotes (left vertical rule / top rule + italic + gray background).
- The default Tailwind / Bootstrap palette (that signature blue, gray, and purple) — it instantly exposes the scaffolding origin.
- Content-thin, empty sections — three lines of text stretched across a whole screen.
- Oversized shell, starved core — a card / module with a big frame, heavy padding, and generous whitespace wrapped around a tiny actual payload (one icon + one short line, a single stat); the container promises substance the content doesn't deliver.
- Same problem at page scale — the viewport is wide but content sits in a narrow centered column with huge, untreated dead margins down both sides for the whole page; content reads shrunken and lost, not deliberately edited down. This is not the same as the full-bleed "wide field, narrow content" pattern below — there, the sides are filled with background treatment, color, or imagery so the width is doing work; here the margins are just flat and empty.
- Too many horizontally centered blocks.
- Too many "image-and-text alternating left/right" two-column rows.
- Too many equal-width three-column card rows (unless the user asked for that layout).
- A flat, uniform density and spacing from top to bottom.
- CTAs that are loud, rushed, and give no reason to act.
- Generic, disconnected stock or obviously-synthetic imagery with no consistent art direction.
- Fake-looking proof: generic avatars, "John D.", one-line testimonials, round made-up numbers.
- Mixed languages within one page, or copy that reads as machine-translated — a stray English label on an otherwise Japanese page, source-language punctuation (semicolons or「，」in Japanese, a「？」after「か」), or carried-over pronouns (私・私たち・あなた where a native would drop them). Keep the whole page in one language and make every word read as a native wrote it.

### Prefer

**Layout & composition**
- Full-bleed blocks that span the entire page width, with the content held in a centered fixed-width column (wide field, narrow content).
- Band the page: give adjacent sections a different background treatment so each reads as a new chapter.
- Treat the first view like a magazine spread: a full-bleed hero with the headline overprinted on it (mask / contrast for legibility), not a centered headline on a plain box.
- Put hero illustrations on transparent backgrounds; feather / gradient the edges into the background, no hard frames.
- Establish a baseline grid, then deliberately break it at focal points — bleed, offset, span columns — like a magazine.
- Asymmetry / grid-breaking: push main content left or right, span elements across columns, allow intentional misalignment.
- Let images bleed to the edge and overlap text / blocks; stagger image and text with text-wrap interlock, not the stiff image-top / text-below stack.
- Use overlap, layering, and z-axis depth for a real focal point; build hierarchy through position / size / occlusion, not drop-shadows alone.
- Give each screen one loudest focal point; keep foreground / support relationships clear.
- Make density a rhythm — alternate breathing sections with dense sections; never one flat density.
- Vary the number of cards per row by actual content count, not one uniform 3-column grid.
- Use diagonal / curved section dividers where the reference does, not only flat horizontal cuts.

**Typography**
- Widen the hierarchy contrast (jump rate) with size: make the headline the visual subject, and dare to set genuinely small caption / legal text next to a large headline.
- Treat key numbers, percentages, and prices as graphic objects — display figures with a small unit label.
- Control body line-height (1.5–1.7), letter-spacing, and paragraph spacing for reading rhythm; set long-form text in 2–3 columns with a column rule to raise density.

**Color**
- Commit to one dominant / base hue + one high-contrast accent + neutrals, repeated across the whole page.
- Reserve the accent color almost exclusively for CTAs and the single key claim, so it always reads as "act here."
- Pull the palette from the product and photography, not an arbitrary theme.
- Use gradients only when soft, multi-stop, and purposeful (section identity) — never the hard purple→blue gradient.
- Drop in dark or full-bleed photographic sections as gravity / trust anchors.

**Proof & components**
- Use comparison **tables**, not comparison cards, with your own column highlighted and competitor columns de-emphasized.
- Show mechanism with diagrams / charts (cross-section, flow, data), not decorative icons alone.
- Testimonials with real faces, full name / title, and substantial quotes; concrete, sourced numbers. Mark genuinely-missing data as a visible placeholder — never fabricate.
- Keep icons and illustrations in one consistent style; prefer art-directed photography with consistent lighting and color-grade across the page.

**CTA**
- The CTA's mood must match the page's style.
- Give the CTA clear hover and press / click micro-interactions.
- Place the CTA at natural decision points (more than once down the page), never opening a block bare before the value is stated.

---

## Part 2 — Market Split (apply exactly one branch)

These are the dimensions where Japan and non-Japan pages **genuinely diverge**. Same underlying anti-slop goal, opposite execution instinct.

| Dimension | 2-J · Japan | 2-N · Non-Japan (editorial / global default) |
|---|---|---|
| **Information density** | High density welcome; pack a card with genuinely useful text, let pages run long | Leaner; more editorial whitespace; earn density, don't max it |
| **Inline emphasis** | Color / marker-highlight / recolor / emphasis dots / boxed keywords, stacked, are welcome | Carry hierarchy with restrained **weight & size**, not color; minimal recoloring |
| **Vertical text** | Use for hero catch-copy / accents | N/A for LTR scripts — skip |
| **Type-tone system** | Mix Gothic (punch) + Mincho / serif (trust / premium) per the JP convention | Pair typefaces for the brand's tone; no Mincho/Gothic convention |
| **Badges / ribbons / seals** | Heavy: No.1 crests, seal-stamps, corner ribbons, satisfaction-rate stamps overlapping imagery | Sparse and restrained — reads as gimmicky / spammy if overused |
| **Speech-balloon** | Common for pain-points and asides | Rare — usually avoid |
| **Rounded cards / soft shadows / pills / tinted quote-cards** | Welcome — but vary radius, shadow depth, shape; never uniform | Use sparingly; prefer borderless grouping via alignment, whitespace, and hairlines |
| **Selling-point lists** | Checklists (custom check icon) for pain-points / "who this is for" / guarantees are normal | Avoid a lazy one-green-tick-per-line list; put evidence in tables or prose |
| **Number extremity** | Very extreme oversized numerals as hero graphics | Big but measured; let one stat lead, don't shout every figure |
| **CTA cadence** | Re-inject frequently; cluster micro-reassurance copy (free / 1-min / cancel anytime) around it; separate hard vs soft conversion | Fewer, more confident placements; light or no reassurance clutter |

### 2-J · When the target is Japan — also do

- Lean into density: dense, information-rich sections are expected; content-thin reads as unfinished, not "clean."
- Emphasize at the word / character level inside a line — enlarge, recolor, marker-underline, add emphasis dots, and wrap in Japanese-style brackets — and stack a few tastefully.
- Use vertical text for the hero catch-copy or accents.
- Mix Gothic for punch and Mincho / serif for trust; carry tone through typeface.
- Use a numbered system (01 / 02 / 03, POINT / STEP / FEATURE), ribbons, corner flags, and circular seal-stamp badges, overlapping imagery.
- Use speech-balloon callouts for pain-points and asides.
- Rounded cards, soft layered shadows, pills, and tinted tab-labeled quote-cards are welcome — just vary them (never every card at the same radius + shadow).
- Blow the jump rate out further and treat key numbers as oversized graphic figures.
- Re-inject the CTA several times, wrapped in micro-reassurance lines; separate hard conversion (buy / contact) from soft (download / consult).

### 2-N · When the target is NOT Japan — also do

- Earn density with editorial whitespace; a leaner, more spacious page reads as premium in Western / global contexts. Still never content-thin.
- Carry hierarchy with restrained weight and size changes rather than color; keep inline recoloring / highlighting to a minimum.
- Skip the small kicker eyebrow; let the headline itself do the work.
- No vertical text; no Mincho/Gothic convention — pair typefaces for the brand's own tone.
- Use badges, ribbons, and seals sparingly, if at all — heavy stamping reads as gimmicky here.
- Avoid speech-balloon callouts and lazy green-tick selling-point lists; prefer tables, prose, and generous typographic hierarchy.
- Prefer borderless grouping (alignment, whitespace, hairlines) over rounded/shadowed/pill-heavy cards; use those devices sparingly.
- Let one lead statistic carry the section; keep numbers big but not uniformly shouting.
- Place fewer, more confident CTAs; keep reassurance micro-copy light.
