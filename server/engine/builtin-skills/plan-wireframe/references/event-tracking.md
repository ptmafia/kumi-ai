<!-- 搬自 mastra-ai-lp-service workspace/skills/event-tracking（e415417a），按 Kumi 改写：工具名、去掉 Ptengine 专有部分。规则正文保持原文。 -->

# Event tracking (`data-pt-track`)

Kumi landing pages report interaction events through ONE mechanism: a **`data-pt-track` attribute on the element**. At runtime the page beacon finds `[data-pt-track]` via **click delegation**, parses the attribute, and calls `window.kumi.track(eventName, properties)`. The editor's Track Event panel reads and writes the SAME attribute, so tracking you author during generation is fully visible and editable by the user later.

This is a **hard contract** like the v4 page format (`plan-wireframe` references/v4-format.md): the attribute value has an exact schema, events fire on **click only**, and the naming/property rules below are fixed. Anything outside this contract either never fires or pollutes the user's analytics with junk events. Do not improvise.

**You add attributes only — NEVER tracking code.** No `<script>` for analytics, no `onclick` handlers, no `window.kumi` calls in the page. The SDK is injected at publish time; the generated page carries only the attributes.

## The attribute — always the JSON form, with properties

Author every `data-pt-track` as a **single-line JSON object**: attribute single-quoted, double quotes inside. Schema (exact — no other keys):

```
{ "eventName": string, "properties": [ { "key": string, "valueType": "static" | "variable", "value": string } ] }
```

```html
<a data-pt-type="button" data-pt-id="hero-cta" href="#signup"
   data-pt-track='{"eventName":"signup_click","properties":[{"key":"section","valueType":"static","value":"hero"}]}'
   style="position: absolute; left: 880px; top: 348px; width: 160px; height: 52px; …">
  Get started
</a>
```

- The JSON MUST be valid and single-line. If it fails to parse, the SDK silently falls back to treating the ENTIRE string as the event name — a garbage event in the user's analytics. Double-check the quoting.
- A bare-string value (`data-pt-track="signup_click"`, no properties) is a legacy form the SDK and editor also accept — you may ENCOUNTER it on existing pages (preserve it per the editing rules), but never author it yourself.
- The SDK **automatically attaches** `label` (the element's text, truncated to 50 chars) and `id` (the element's `data-pt-id`) to every event. NEVER add `label` or `id` as custom properties — they're free. Note `label` is in the page's CONTENT language; the English event name is what keeps analytics readable regardless of page language. A plan wireframe never writes `data-pt-id` (the editor assigns ids when the page is made); the event name alone carries the meaning.

## Event names — the BUSINESS ACTION, in the name itself

**The event name states what the visitor is doing when they click — the business meaning lives in the NAME, not in a property.** Someone scanning a bare list of event names in the analytics UI must understand each one without opening its properties.

Form: `<business_action>_click` — a short English verb phrase (1–3 words) in lowercase snake_case, matching `^[a-z][a-z0-9_]{0,39}$` regardless of the page's content language. Derive it from the element's own content and destination (its copy + `href`), NOT from its visual role or placement:

| element (copy / destination) | event name |
|---|---|
| "Get started" / "立即注册" → signup form | `signup_click` |
| "Buy now" / "立即选购" → product or checkout | `buy_now_click` |
| "View all collections" → collection listing | `view_all_collections_click` |
| "Book a demo" → booking page | `book_demo_click` |
| "Download brochure" → PDF | `download_brochure_click` |
| "Choose Pro" on a pricing card | `choose_plan_click` (plan in a property, see below) |
| LINE / phone / email contact button | `contact_line_click` / `call_us_click` / `email_us_click` |
| in-page anchor menu item → a section | `goto_<section>_click` (e.g. `goto_faq_click`) |

- **Same action = same name.** A signup button in the hero, a mid-page repeat, and a footer repeat are ONE business action → all `signup_click`; the `section` property (and the auto `id`/`label`) distinguish the instances. Same-action variants (three "Choose plan" buttons) share one name and differ by a property (`plan`). Different actions must NEVER share a name.
- **Name the action, not the wording.** Rewording copy ("Sign up free" → "Start now") does NOT rename the event — the action is unchanged. Only rename when the action itself changes or the user explicitly asks; renaming breaks accumulated analytics.
- A name explicitly requested by the user/brief always wins (it must still match the regex).
- **FORBIDDEN names:**
  - meaningless role names — `cta_click`, `button_click`, `link_click`, `nav_click`, `click`. They say nothing in an event list.
  - `click_cta`, `click_link` — the publish pipeline's AUTO-fallback names for elements left untagged; using them makes your authored events indistinguishable from auto-generated noise.
  - `form_submit`, `form_start`, `form_abandon` — fired automatically by the SDK for the built-in form component (`data-pt-component="form"` on a v4 page, `"dynamic-form"` on a v2 one); reusing them corrupts the form funnel.

## Properties — placement and variant only, never the meaning

Properties answer "which one?", never "what does it do?" (that's the name's job). Every `data-pt-track` you author carries exactly this required `static` property:

| key | value |
|---|---|
| `section` | the slug of the section the element lives in — derive it from the section's `data-pt-id` (e.g. `sec-hero` → `hero`, `sec-pricing` → `pricing`, `sec-footer` → `footer`). English lowercase snake_case. |

**Optional extras — at most 2 more** (3 properties total), only for a variant dimension the name and auto `label`/`id` can't carry — e.g. the plan on same-action pricing CTAs: `{"key":"plan","valueType":"static","value":"pro"}`. Keys and static values are English lowercase snake_case.

- `"valueType": "static"` → `value` is the literal English string to report.
- `"valueType": "variable"` → `value` MUST be one of exactly these (anything else silently resolves to an empty string):
  - `element.text` · `element.href` · `page.url` · `page.title` · `timestamp`
  - `url.param:<name>` — a URL query parameter (e.g. `url.param:utm_campaign`)
  - `form.field:<name>` — the current value of the input named `<name>`

Example — the "Choose Pro" button on the pricing section:

```html
data-pt-track='{"eventName":"choose_plan_click","properties":[{"key":"section","valueType":"static","value":"pricing"},{"key":"plan","valueType":"static","value":"pro"}]}'
```

## Where tracking goes

- **REQUIRED — every `button` leaf** (`<button>` and `<a data-pt-type="button">`): a business-action event name per the rules above, plus the `section` property. A generated page where a button has no `data-pt-track` is incomplete (the publish pipeline would fall back to tagging it `click_cta` with no business meaning).
- **ALLOWED — a `media`/`shape`/`text` leaf ONLY if it is actually clickable** (it carries a `data-pt-href`, an `href`, or a click action). Events fire on click, so tracking on a non-clickable element never fires or records junk from stray clicks — never tag decorative or plain-copy leaves.
- **NEVER:**
  - sections, containers, or `data-pt-component` nodes — the SDK matches the CLOSEST `[data-pt-track]` ancestor, so a wrapper-level attribute fires for EVERY click anywhere inside it (junk data). Forms already auto-report their own events.
  - inline `<a>` spans inside a `text` leaf — the editor's Track Event panel only manages leaf-level elements; tracking there is invisible/uneditable for the user. Track at the leaf level or not at all.
  - non-click triggers of any kind — there is no view/impression, scroll, or hover tracking in this contract (page views and scroll depth are measured by the Kumi page beacon itself, not by page markup). Never invent one.

## Editing an existing page

### Delivery depends on the page format

**Which channel this run uses is in your page-format contract (the instructions above this skill), not here** — same rule as `interactive-components`: a **v4 page** (`<meta name="lpx-format" content="4">`) delivers every change through the `apply-ops` tool and styles with utility classes; a **v2 page** (everything else) streams ```json `{ "operations": [...] }` blocks and styles with inline `style`. On a v4 page a ```json edit fence in your reply changes NOTHING and fails the whole round, so read the op shapes below as the SHAPE of the change, never as something to write into your reply.

**On a v4 page** the `set-attributes` op below is a `set` op inside an `apply-ops` call, addressed by `data-pt-id` rather than by selector: `{ "op": "set", "id": "hero-cta", "attrs": { "data-pt-track": "{…}" } }` (and `null` — not an empty string — is what removes an attribute there). The `data-pt-track` CONTRACT is the same on both formats; only the envelope differs.

- **Preserve every existing `data-pt-track` verbatim** — the user may have configured it in the editor (including legacy bare-string values). In particular, a `replace` op re-emits the whole element: CARRY OVER its `data-pt-track` exactly (and don't restructure, rename, or "upgrade" it while you're at it — only change tracking the user asked about).
- New buttons added in an edit get full tracking (business-action name + `section` property) by the same rules, in the markup of the `insert`/`replace` op itself.
- Add / change / remove tracking on an existing element with `set-attributes` (empty string removes the attribute). Inside a ```json edit block the attribute value is a string, so its inner double quotes are escaped:

```json
{ "operations": [
  { "type": "set-attributes", "selector": "[data-pt-id=\"hero-cta\"]", "attributes": { "data-pt-track": "{\"eventName\":\"signup_click\",\"properties\":[{\"key\":\"section\",\"valueType\":\"static\",\"value\":\"hero\"}]}" } },
  { "type": "set-attributes", "selector": "[data-pt-id=\"footer-legal-link\"]", "attributes": { "data-pt-track": "" } }
] }
```

## Adjacent mechanisms this skill does NOT touch

- `data-pt-action-enabled` / `data-pt-onclick` / `data-pt-href` / `data-pt-target` / non-anchor `href` — the CLICK ACTION system (what a click DOES). Independent of tracking (what a click REPORTS). Never set these for tracking purposes; preserve them where they exist.
- the built-in form component (`form` / `dynamic-form`, see `interactive-components`) — its submit/start/abandon events are automatic; never add `data-pt-track` to the form or its wrapper.

## Checklist before emitting

- [ ] Every `button` leaf carries `data-pt-track`; no section/container/component/non-clickable element does.
- [ ] Every event name states the business action (`<business_action>_click`, English, matches `^[a-z][a-z0-9_]{0,39}$`); none is a forbidden role name (`cta_click`, `link_click`, …), an auto-fallback name (`click_cta`, `click_link`), or a reserved form event.
- [ ] Same action → same name everywhere on the page; different actions never share a name; variants distinguished by a property, not by inventing near-duplicate names.
- [ ] Every authored value is valid single-line JSON in a single-quoted attribute, with the required English `section` static property; ≤ 3 properties total; no `label`/`id` keys; variables only from the fixed list.
- [ ] No tracking `<script>` or handler code anywhere in the page.
- [ ] When editing: existing `data-pt-track` values preserved verbatim (especially through `replace` ops); no event renamed unless asked.
