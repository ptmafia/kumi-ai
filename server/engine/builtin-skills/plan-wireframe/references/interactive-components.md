<!-- 搬自 mastra-ai-lp-service workspace/skills/interactive-components（e415417a），按 Kumi 改写：工具名、去掉 Ptengine 专有部分。规则正文保持原文。 -->

# Built-in interactive components (tabs / carousel / faq / form / countdown)

The editor has **five built-in interactive components**. They are **settings-driven**: you emit a thin component **node** carrying a `data-pt-component-settings` JSON, and the editor's renderer generates ALL of the component's inner markup and every `<script>` from those settings (and re-renders whenever the settings change).

> **You only author/edit the settings JSON. NEVER hand-write a component's inner markup, DOM, or `<script>`** — you can't reproduce them reliably and the editor overwrites them from the settings. (Custom-code / Shadow-DOM "web components" are a different mechanism — NOT this skill.)

This skill complements the page's own structural contract. A component is an **element-level node** — `<div data-pt-type="component" data-pt-component="<type>" …>` — that sits **inside a section, or a container within a section, alongside the leaves**, laid out exactly like any leaf **in the page's own layout system**: on a responsive-flow page it sits in the document flow (`width:100%`, no coordinates); on an absolutely-positioned page it is absolutely positioned. Match whichever system the page's leaves already use. Give the component node a one-sentence `data-pt-description`. The surrounding `<section data-pt-type="section">` / optional `<div data-pt-type="container">` obey the page contract; only the component node's INSIDE is owned by the renderer, not by you. **This is the exact structure the editor's own component-insert produces — emitting it this way is what lets a user click the component to select it and open its settings panel.** (Do NOT emit a component as a whole `<section data-pt-component=…>` — that older shape renders but the editor can't select/configure it.)

## Type names depend on the page format

**Two editors, two component registries, and the SAME component has a different `data-pt-component` value in each.** Getting this wrong is not a cosmetic slip: an unknown type renders as an EMPTY BLOCK in the canvas and makes the whole page **fail to export** (`COMPONENT_UNKNOWN`) — the user simply cannot publish, and the error never says "wrong vocabulary".

| v4 page (`<meta name="lpx-format" content="4">`) | v2 page (everything else) |
| --- | --- |
| `tabs` | `tabs` |
| `carousel` | `swiper` |
| `faq` | `faq` |
| `form` | `dynamic-form` |
| `countdown` | — |

**Which one is this run?** Your page-format contract (the instructions above this skill) says so explicitly: a v4 run is the one that delivers changes through the `apply-ops` tool and styles with utility classes; a v2 run streams ` ```json ` edit blocks and styles with inline `style`. **If the page you are editing already contains a component, copy the vocabulary it already uses** — a page never mixes the two.

Everything below gives the **v4 settings** first. Where v2 differs, the section says so on a `v2:` line; unmarked settings are identical in both.

## Emit / edit format

- **Add** a component → emit a `section` holding ONE EMPTY component node (directly, or inside a container within the section) — the editor fills its inner markup + scripts from the settings. Leave the component node EMPTY (no inner markup). The wrapping differs by the page's layout system:

  **On a RESPONSIVE-FLOW page** (leaves in document flow — every page you generate from scratch): the component node follows the document flow — `width:100%`, NO coordinates, no `position:absolute`, no transform. The editor renders the component's real content from the settings immediately (in the canvas AND in the saved page), so the CONTENT defines the height — give the node only a SMALL `min-height` as a visibility floor, matching the editor's own insert defaults: `tabs` 200 · `carousel` 320 · `faq` 240 · `form` 220 · `countdown` 120 (the user can resize). Do NOT set a larger one: the inline `min-height` persists on the node and leaves dead whitespace whenever the rendered content is shorter. The holder keeps the standard flow content column (layout on the section, or on the container if you use one — never break the section's full-bleed background with a max-width on the section itself); do NOT set a section height — it sizes itself.
  ```html
  <section class="pt-section" data-pt-type="section" data-pt-id="sec-…" data-pt-name="…"
           data-pt-description="…"
           style="width:100%; padding:clamp(48px, 8vw, 96px) clamp(16px, 4vw, 48px);
                  display:flex; flex-direction:column; align-items:center;">
    <div data-pt-type="component" data-pt-id="cmp-…"
         data-pt-component="form" data-pt-component-settings='<json>'
         data-pt-description="…"
         style="width:100%; max-width:1200px; min-height:<h>px;"></div>
  </section>
  ```
  (Component directly in the section is the default — the container is OPTIONAL. Wrap it in a `<div data-pt-type="container">` only when the section also needs a grid/columns; the container then carries the `max-width` content column and the component keeps `width:100%`.)

  **On an ABSOLUTELY-POSITIONED page** (leaves carry inline `left/top/width/height`): the component node is absolutely positioned exactly like a leaf.
  ```html
  <section class="pt-section" data-pt-type="section" data-pt-id="sec-…" data-pt-name="…"
           style="position:relative; width:100%; overflow:hidden; min-height:<px>;">
    <div class="pt-container" data-pt-type="container" data-pt-id="ctn-…"
         style="position:relative; width:100%; min-height:inherit;">
      <div data-pt-type="component" data-pt-id="cmp-…"
           data-pt-component="form" data-pt-component-settings='<json>'
           style="position:absolute; left:360px; top:96px; width:1200px; height:<h>px;"></div>
    </div>
  </section>
  ```
  Position it in the content column like any leaf — `left:360; width:1200`, generous top padding (~96px). Default `height` by type: `form` 520 · `faq` 420 · `carousel` 420 · `tabs` 360 (the user can resize). Set the section `min-height` ≈ `top + height + 96` for bottom breathing room. (An absolutely-positioned page is always a v2 page, so use the v2 type names there.)
- **Edit** a component → `replace` JUST the `<div data-pt-type="component">` node (selector = that node's `data-pt-id`) with an EMPTY one that keeps the SAME `data-pt-id`, the SAME `data-pt-component` value, and the SAME inline `style` (its flow sizing on a responsive page; its absolute position and size on an absolute page), carrying the updated FULL `data-pt-component-settings` (re-supply ALL `_blocks`, not a partial patch). Leave the surrounding section/container untouched; don't hand-write any inner markup. **Never "fix" an existing node's type name** — if the page says `swiper`, it is a v2 page and `swiper` is correct there.
- `data-pt-component-settings` is a single-line JSON **string** (escape the inner quotes). It MUST be valid JSON: keep every value on one line and write ANY newline/tab inside a string value as the two-character escape `\n` / `\t` — NEVER a real line break or raw control character. A literal newline inside a value makes the whole JSON invalid and the component renders blank. The component's content lives in a `_blocks` array. Every cosmetic setting (colors, sizes) has a sensible default — set those ONLY when the user asks; otherwise omit them.

**The lines below are exact, and the two editors punish an inexact one differently.**

- **On a v4 page the settings are VALIDATED and a wrong one refuses the whole edit.** A key the contract does not declare comes back `COMPONENT_SETTING_UNKNOWN`; a value of the wrong type or outside an enum comes back `COMPONENT_SETTING_INVALID` — and a refused `apply-ops` block changed NOTHING, not the component and not the other ops in the same call. The refusal names the `component`, the `field` (plus `block` + `index` when it is inside a `_blocks` entry) and `allowed`, the legal set for that exact field: rewrite that one field from `allowed` and call again in the same turn.
- **On a v2 page nothing is validated**: an unknown setting is dropped and an unknown enum value falls back to the default, silently, with no error anywhere — so a `v2:` value is not merely wrong, it is invisibly wrong.

Either way, writing a v2 field name or a v2 enum value onto a v4 page is the single most common mistake here.

## tabs
v4 `_blocks`: `[{ "type": "tab", "settings": { "title": "…", "content": "<p>…</p>" /* raw HTML */, "icon"?: "" } }]`
v4 structural settings: `title`, `tabStyle` (`underline` | `pill` | `boxed`), `defaultTab` (0-based index).
- v2: `tabStyle`'s third value is spelled `box`, not `boxed`.

## carousel
v4 `_blocks`: `[{ "type": "slide", "settings": { "image": "<url>", "title": "…", "subtitle": "…", "buttonText": "…", "buttonUrl": "#" } }]`
v4 structural settings: `layout` (`hero` | `image`), `autoplay` (bool), `interval` (ms), `showDots` (bool), `showArrows` (bool).
- `layout: image` drops the slide's title/subtitle/button — pick it only for a picture-only carousel.
- v2 (`swiper`): a slide also takes `bgColor` (`#…`); on v4 a per-slide background is not a setting, so omit it.

## faq
v4 `_blocks`: `[{ "type": "item", "settings": { "question": "…", "answer": "…", "defaultOpen": false } }]`
v4 structural settings: `title`, `style` (`accordion` | `list`), `iconStyle` (`chevron` | `plus`).

## form
v4 `_blocks`: `[{ "type": "field", "settings": { "label": "…", "name": "unique_name", "fieldType": "text", "placeholder"?: "…", "required"?: true, "options"?: ["A", "B"], "width"?: "full" } }]`
v4 structural settings: `formName` (slug — the editor derives the `data-form-name` attribute from it), `submitText`, `multiStep` (bool), `labelPosition` (`top` | `inline`), `successMessage`, `formAction` (post the submission to this URL; empty = the editor just shows `successMessage`).
- `fieldType` ∈ `text` | `email` | `tel` | `number` | `textarea` | `select` | `checkbox` | `radio` | `date` | `label` | `step`. (`label` is a line of explanatory text and `step` a multi-step separator — neither is an input, so neither needs a `name`.)
- **Every input field MUST have a unique `name`** (used for submission). On v4 an input field with an empty `name` makes the component fail to render, which fails the export — `apply-ops` refuses the block for it with `COMPONENT_RENDER_FAILED`, naming the component and the `_blocks` index to fix; on v2 it silently drops that field's data. Two input fields sharing one `name` render fine and then post under one key — the later value overwrites the earlier one — so `apply-ops` refuses that too, with `COMPONENT_SETTING_INVALID` and `reason: duplicate-name`, naming the colliding `index` and the `duplicateOf` it collides with: rename one of them.
- `width` ∈ `full` | `half`.
- `select` / `radio` / `checkbox` choices go in `settings.options`:
  - **v4 — a JSON ARRAY of strings.** ✅ `"options": ["数字营销", "增长运营", "产品经理"]`. A plain string is not an array, so the registry drops it and the control renders with NO choices at all.
  - **v2 — ONE string** whose choices are separated by the literal two-character escape `\n` (backslash-then-n), NOT real line breaks. ✅ `"options": "数字营销\n增长运营\n产品经理"`   ❌ the value split across multiple physical lines.
- v2 (`dynamic-form`): `fieldType` also lists `cascade` and `postal`, but neither is implemented in either editor (they degrade to a plain select / text input) — don't use them.

## countdown
v4 structural settings: twenty keys and no others — `endDate` (the deadline, see below), `showDays` / `showHours` / `showMinutes` / `showSeconds` (bool, all default true), `showMilliseconds` (bool, default false — a two-digit hundredths cell), `labelDays` / `labelHours` / `labelMinutes` / `labelSeconds` / `labelMilliseconds` (the word under each number — write them in the page's language; empty = no label), `showLabel` (bool, default true — the master switch for captions: one shows only when this is on AND that unit's label is non-empty), `numBgColor` / `numColor` / `labelColor` / `divideColor` (CSS colours — the cell behind the digits, the digits, the captions, the ":" between cells; a gradient is legal on the cell), `numBorderRadius` (px, default 4 — 0 is square, about half the cell height is a circle), `fontSize` (a CSS length, e.g. 24px), `fontWeight` (a STRING — "700", never the number 700), `fontFamily` (a system font stack; this page loads no font files).
- No `_blocks`: a countdown is one row of units, there is nothing repeatable to seed.
- **The geometry is fixed and you cannot change it**: one small cell per DIGIT, cells grouped by unit, groups separated by a `:`, the caption under the group. The eight style settings are the whole of what you choose. The SDK's own `mode` / `time` / `unit` / `behaviorAfter` / `isShowLabel` do not exist here, and one unknown key refuses the whole edit block.
- **`endDate` MUST be an absolute ISO 8601 datetime** — `"2026-10-18T23:59:59"`. A relative phrase (`"本周日"`, `"next Friday"`, `"in 3 days"`) is a plain string, so the contract accepts it and the export succeeds, but the live timer cannot parse it and never counts down. Convert the user's words to a date yourself, using the `## Today` block in your instructions as the reference day — never a date you remember.
- **Leaving `endDate` out is the same silent failure.** Its default is the empty string, and the editor still renders a full set of digits, so the canvas looks like a working countdown either way. Always set it.
- No timezone offset means the visitor's own local time — that is what you usually want for a sale deadline. Append an offset (`+09:00`) only when the user names a specific timezone.
- Turn a unit off only when the span makes it noise (`showSeconds: false` on a two-week countdown). A unit that is ON but zero still shows as `00`. `showMilliseconds` is the opposite case — it never stops moving, so use it only when the hurry is the point.
- **Captions are all-or-nothing in practice.** Either give every shown unit a `label*`, or set `showLabel: false` — one labelled unit next to three bare ones reads as a rendering bug.
- **Every style value is parsed, and a bad one is refused — the whole block.** Colours, lengths and weights may use only `#`, letters, digits, space and `. , % ( ) / + * -`, with functions limited to `rgb rgba hsl hsla hwb lab lch oklab oklch color color-mix var calc clamp min max linear-gradient radial-gradient`; a font stack may use only letters, digits, space, `,`, `-` and quotes. A `;`, a `url(` or an `expression(` anywhere — `"numBgColor": "red; x"`, `"url(https://…)"`, `"expression(…)"` — passes the settings CONTRACT and is then rejected by the renderer, so `apply-ops` comes back `COMPONENT_RENDER_FAILED` naming the field: fix that field and call again in the same turn. Prose in a length fails the same way (`"fontSize": "残り"`). Leave a style key out (or `""`) to inherit the page's own colours — that is the right answer unless the look is specified.

**The four looks.** Copy the one that matches and change the colours (settings only — wrap them in the usual component node).

White cells, no captions — the sticky-bar classic:
```json
{ "endDate": "2026-11-27T23:59:59+09:00", "showDays": false, "showHours": true, "showMinutes": true, "showSeconds": true, "showLabel": false, "numBgColor": "#ffffff", "numColor": "#111827", "divideColor": "#ffffff", "numBorderRadius": 4, "fontSize": "20px", "fontWeight": "700" }
```

Round cells with milliseconds — maximum hurry:
```json
{ "endDate": "2026-11-27T23:59:59+09:00", "showDays": false, "showHours": true, "showMinutes": true, "showSeconds": true, "showMilliseconds": true, "showLabel": false, "numBgColor": "#f97316", "numColor": "#ffffff", "divideColor": "#f97316", "numBorderRadius": 20, "fontSize": "18px", "fontWeight": "700" }
```

Dark cells with captions — the full four-unit block:
```json
{ "endDate": "2026-12-25T00:00:00+09:00", "showDays": true, "showHours": true, "showMinutes": true, "showSeconds": true, "showLabel": true, "labelDays": "Days", "labelHours": "Hours", "labelMinutes": "Minutes", "labelSeconds": "Seconds", "numBgColor": "#0f172a", "numColor": "#ffffff", "labelColor": "#64748b", "divideColor": "#0f172a", "numBorderRadius": 8, "fontSize": "28px", "fontWeight": "700" }
```

Plain text, no cells — "Offer closes in 01:55". There is no text mode: you make the cells vanish (`numBgColor: "transparent"` + `numBorderRadius: 0` + `showLabel: false`) and let a `text` leaf beside the component say the rest.
```json
{ "endDate": "2026-09-01T23:59:00+09:00", "showDays": false, "showHours": false, "showMinutes": true, "showSeconds": true, "showLabel": false, "numBgColor": "transparent", "numColor": "#1d4ed8", "divideColor": "#1d4ed8", "numBorderRadius": 0, "fontSize": "16px", "fontWeight": "700", "fontFamily": "Georgia, Times New Roman, serif" }
```

Note the font stack carries **no quotes**: the settings JSON lives in a single-quoted attribute, so a `'` inside a value cuts the attribute in half and the whole block comes back `COMPONENT_SETTING_INVALID`.

## Seeding & editing
When ADDING, seed minimal valid content (2–3 tabs / slides / items, the form's needed fields, or the countdown's `endDate`). When EDITING, change only the settings the request touches and keep the rest.

## Example — add an FAQ section after the features section (v4 page, responsive flow)
```json
{ "operations": [ { "type": "insert", "selector": "[data-pt-id=\"sec-features\"]", "position": "after", "html": "<section class=\"pt-section\" data-pt-type=\"section\" data-pt-id=\"sec-faq\" data-pt-name=\"FAQ\" data-pt-description=\"Answers to the questions buyers ask before signing up\" style=\"width:100%;padding:clamp(48px, 8vw, 96px) clamp(16px, 4vw, 48px);display:flex;flex-direction:column;align-items:center;\"><div data-pt-type=\"component\" data-pt-id=\"cmp-faq\" data-pt-component=\"faq\" data-pt-component-settings='{\"title\":\"FAQ\",\"style\":\"accordion\",\"iconStyle\":\"chevron\",\"_blocks\":[{\"type\":\"item\",\"settings\":{\"question\":\"How do I get started?\",\"answer\":\"Sign up and create your first page.\",\"defaultOpen\":false}},{\"type\":\"item\",\"settings\":{\"question\":\"Is there a free plan?\",\"answer\":\"Yes, you can start for free.\",\"defaultOpen\":false}}]}' data-pt-description=\"FAQ accordion\" style=\"width:100%;max-width:1200px;min-height:240px;\"></div></section>" } ] }
```
On a v2 page the same node is wrapped per that page's layout system and nothing else changes — `faq` is spelled the same in both registries.

## Example — change a form's submit label (replace JUST the component node, SAME id — v4 page)
```json
{ "operations": [ { "type": "replace", "selector": "[data-pt-id=\"cmp-contact\"]", "html": "<div data-pt-type=\"component\" data-pt-id=\"cmp-contact\" data-pt-component=\"form\" data-pt-component-settings='{\"formName\":\"contact\",\"submitText\":\"Send message\",\"labelPosition\":\"top\",\"_blocks\":[{\"type\":\"field\",\"settings\":{\"label\":\"Name\",\"name\":\"name\",\"fieldType\":\"text\",\"required\":true}},{\"type\":\"field\",\"settings\":{\"label\":\"Email\",\"name\":\"email\",\"fieldType\":\"email\",\"required\":true}}]}' style=\"width:100%;max-width:1200px;min-height:220px;\"></div>" } ] }
```
The SAME edit on a v2 page keeps that page's `data-pt-component="dynamic-form"` and its own inline sizing — only the settings change.
