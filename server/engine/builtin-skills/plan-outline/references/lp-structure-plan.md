<!-- 搬自 mastra-ai-lp-service workspace/skills/lp-structure-plan（e415417a），按 Kumi 改写：工具名、去掉 Ptengine 专有部分。规则正文保持原文。 -->

# LP Structure Plan Method

## When to use

For requests like "I want to think through the LP structure", "let's lock the structure plan before the wireframe", or "I need this structure to pass client review". Conversely, polishing the final headline/body copy itself, and visual layout exploration, are out of scope — the structure plan's job is to decide, in text form, **what to communicate and in what order**.

## Why this step must not be skipped

In production, an LP goes through three stages:

```
Structure plan (text-centric) → Wireframe → Design comp
```

Skipping the structure plan and jumping to the wireframe or design pushes the essential debates — "is this section actually needed?", "is this the right order?" — to a stage where review hours and design hours are already expensive. The more thoroughly you lock down what must be decided at the structure-plan stage, the smaller the rework cost downstream. That is the reason this step exists.

## One deliverable, three parts

Produce the complete structure plan in **one pass** — do not split delivery into a "needs analysis" round and a separate "outline" round, and do not stop for sign-off between them. The method reasons through three parts, delivered together as one document:

- **Needs analysis (front matter)**: articulate "what does this reader need, right now, this moment". Produce the **persona & goal analysis** and the **appeal axes (3–5 of them)**. This is the reasoning that grounds the outline — not a gate to clear first.
- **Page-type-specific outline**: using the needs analysis as input, build the actual page structure. **LPs come in types, and each type has its own best way to organize the outline.** The user specifies the type in their input (default: site-type). Read that type's reference file under `references/` and build sections following its playbook.

Treat the needs analysis as the front matter of the same deliverable that the outline sits on top of, so a reader sees who/what/why-we-appeal immediately above the structure it justifies.

---

## Four things to articulate before starting (inputs to the needs analysis)

Starting to write while these are vague is the single biggest cause of a low-quality structure plan. If the input lacks them, do not fill the gap with guesses — state explicitly what is missing.

### 1. Goal / KPI / Persona
- **Narrow the goal (CV) to exactly one.** Greed ("document request AND download AND LINE add") scatters the persuasion logic and leaves the reader unsure which action to take.
- **KPI**: state which metric measures goal achievement, including how it is measured.
- **Persona**: don't stop at attributes like age/occupation. Get concrete about "what they are struggling with now, where they are in the consideration journey (problem-unaware / comparing options / decided but stuck choosing a vendor)" and "what anxieties they hold". Every ordering decision returns to "does this matter to this specific reader?".

### 2. Inventory of available information
- List the factual assets you can use (performance data, case studies, features, price, credentials/certifications, etc.).
- Reference 3–5 competitor LPs — not to copy their structure, but to avoid omitting information the reader naturally expects (price-range comparison, third-party endorsement, etc.).
- Prioritize the information. Distinguish the core, make-or-break arguments from "nice-to-have" supporting information.

### 3. Traffic source and its connection
- Know where the reader came from (search ad and its keyword, SNS ad banner and its appeal axis, email, organic search, links from other pages).
- Record what the traffic source concretely promised (the core appeal of the ad copy, the scene/emotion the banner implied, the intent behind the search keyword).
- This is not background — it is **direct input to the design of the first view (FV) and the second section**, and also a **key signal for choosing the LP type (see below)**. If the source's promise and the LP's content/tone don't connect, the reader feels "this isn't what I clicked for" and leaves fast.

### 4. Four variables that govern the trust-building modules
- **Brand awareness**: does the reader know this brand/company, have they merely heard the name, or is it entirely new to them?
- **Product/category awareness**: is the reader familiar with the category and able to compare against existing alternatives, or is it an unfamiliar new category requiring explanation from scratch?
- **The category's inherent trust threshold**: health, aesthetic medicine, finance, law and similar categories with high failure cost / psychological risk demand a high trust threshold regardless of awareness. Low-failure-cost categories (everyday consumer goods) carry a lighter trust-building load even at low awareness.
- **Competitive intensity**: in a market with many strong competitors where the reader is assumed to comparison-shop, differentiation evidence ("why this and not the others" — comparison tables, proof of uniqueness) becomes the central trust task. Where competitors are few or differentiation is clear, weight shifts to basic trust-granting (real existence / track record).
- The combination of these four variables governs the thickness and type of the **trust-building modules** in the body (how much, which kinds — performance data, case studies, testimonials, media coverage, certifications). "Unknown brand × new category × high risk × fierce market" needs the thickest evidence; "known brand × known category × low risk × few competitors" may need only a light mention. Settle this at the structure stage, or the trust-module thickness ends up decided "by feel".

---

## Needs-analysis output (front matter)

### Deriving the appeal axes
Appeal axes must **not** start from the product/service side ("what we can offer"). Derive them from the persona side ("what does this reader need right now, this moment").
1. Set the product's features/strengths/value aside for a moment.
2. Return to the persona's worries, anxieties, decision criteria, and their state of mind at the touchpoint.
3. List **3–5** appeal-axis possibilities that emerge naturally from that.
4. This is not a confirmed list to adopt wholesale onto the page — it is a map of "which directions this persona's needs might point".
5. Axes must not overlap; each corresponds to one of the persona's worries / anxieties / decision criteria.

### An axis is not a device — pick both, from different places

The axis says **what this reader needs to hear**, and it comes from the persona, as above. The
device says **why they should believe it**, and it can only come from what you actually hold —
a supervising doctor, a survey, a retention rate, an award, a guarantee. Devices live on the
product side, so rule 1 above ("do not start from the product side") does NOT apply to them:
it keeps the AXIS honest, and applying it to the device is why a page ends up with a true thing
to say and nothing to make it land.

For every section, name both: the axis it serves, and the device that makes it believable. A
section with an axis and no device is an assertion; a section with a device and no axis is a
brochure fact.

| The reader's doubt | Device | What it needs in order to stand | What kills it |
|---|---|---|---|
| 本当に効くのか | 数字（検証可能なもの） | the figure, and its basis in the SAME visual block | a basis that lives in a footnote, or on another screen |
| 誰が言っているのか | 権威・監修 | a named person with a real title, and what they actually supervised | a title with no name; "監修" over something they never saw |
| 他の人はどうなのか | 第三者・社会的証明 | how many, over what period, from where | a count with no denominator (「満足度98%」 with no n) |
| 続けられるのか | 継続率・再購入率 | the rate, the window it is measured over | a rate with no window — it can be made any size by choosing one |
| 前と何が違うのか | 変化量・ビフォーアフター | what it is compared against, stated in the same line | a change with no comparison point ("○○%改善" of what?) |
| 実際どうなるのか | 実績・導入事例 | the case, and which part of it resembles this reader | a logo wall that says nothing about what happened |
| 失敗したらどうなるのか | 保証・返品・無料相談 | the actual condition, in plain words, next to the price | a guarantee whose conditions are elsewhere |
| なぜ今なのか | 希少・限定 | a real limit with a real reason | manufactured urgency (`copywriting-ja` Part 3 — it backfires in Japan) |
| 自分の話なのか | 共感・当事者性 | the reader's own situation, in their own words | a generic worry any category could claim |

Choose the fewest devices that answer the doubts this persona actually has. Stacking all nine
reads as a page that does not trust any one of them.

### Numbers

How a number, its basis and its conditions are worded is the copywriting skill's "Facts, numbers and claims" (`copywriting-general` / `copywriting-ja`). Plan the basis into the same block as the figure.

### High-stakes categories get an authority block, and you go and find the material

Some pages are not a preference, they are a risk the reader is taking. Two triggers:

- **The decision costs a lot to get wrong.** Judge it by the cost of UNDOING the choice, not by the
  price of making it. A B2B tool billed monthly and cancellable any time still costs a data
  migration, a retrained team and a second round of persuading the boss — that is expensive to get
  wrong even though it is cheap to buy. Housing, cars, schooling, insurance, hiring, B2B systems,
  anything that becomes part of how the reader works.
- **It acts on the body** — 医薬品・医薬部外品・化粧品・健康食品・医療/クリニック・美容医療,
  or anything ingested, applied, injected or worn against the skin.

Either one means the plan carries **a section of its own for authority information**, not a line
tucked into another section. The reader in these categories is not asking "is this nice", they are
asking "who stands behind this, and what happens if it goes wrong" — and a page that never answers
that is asking them to gamble.

What counts as authority, strongest first: a **named** supervisor with their real title and
affiliation, and what they actually supervised (「監修：〇〇医師（〇〇クリニック院長）／成分の
安全性について」); a public standard or a professional body's guideline; a third-party lab result
with its conditions; licences and permits (許認可・資格); a published study with its citation.

**If the user supplied none of it, go and look.** Use `web_search` / `web_fetch` to search for the supervising
doctor's clinic and title, the licence register, the standard, the study. Then write into the plan:
what you found, **the source URL, the publisher, and the date**, and mark it 要確認 — it is a
CANDIDATE for the client to confirm, never a fact you have settled on their behalf.

Three hard limits on that research:

- **Never invent a supervisor, and never invent the material either.** Saying someone supervised
  something they never saw is not a copywriting liberty, it is a false statement about a real
  person. Found nothing? Then the plan carries no authority block — never an empty placeholder such as
  「監修者：後補」, and never a plausible-sounding name; say in chat what the client could supply.
  An authority block filled with a plausible-sounding name is worse than no block at all: no block
  means the page is silent, a made-up name means the page is lying about a real profession.
- **A source the reader cannot reach is not a source.** If the thing you found sits behind a login
  or a dead link, it does not go on the page.


---

## Page-type-specific outline

### Types are two axes combined, and not mutually exclusive
The four types are really a mix of two axes:
- **Structure axis**: single long page (one-page complete) ⇔ site-type (multiple pages + navigation)
- **Intro / staging axis**: standard appeal ⇔ article-style (read passively) ⇔ survey/quiz (participate actively)

"Site-type / long-form" is about page **structure**; "article-type / survey-type" is about the **opening hook** right after arrival. So in practice they combine (article-type → long-form main LP; survey → main LP). A low-info survey LP and a high-info, drop-off-prone article LP are often combined as a "hybrid".

At the top of the outline proposal, always declare in one sentence **which type you chose, why, and whether it is combined**.

### Choosing the type
**The user specifies the type in their input** (e.g. "make it an article-type LP", "make it long-form", "survey LP"). Honor what they ask for. **Only if the input names no type, default to the site-type LP.** If the user's stated type clearly contradicts the needs analysis's traffic source / goal, still build the type they asked for, but note the tension in one line so they can reconsider.

Once the type is set, **read that type's reference file and follow its playbook** for definition, when-to-use, structure, outline design, anti-patterns, and Japan-specific notes:

| Type | Reference file |
|---|---|
| **Site-type LP** (default when unspecified) | `references/type-site-lp.md` |
| **Long-form LP** (single long page) | `references/type-longform-lp.md` |
| **Article-type LP** (advertorial — ⚠ heaviest compliance load) | `references/type-article-lp.md` |
| **Survey / quiz LP** | `references/type-survey-lp.md` |

The quick comparison below is for orientation only; the per-type reference is authoritative for building the outline.

### Four-type comparison (quick reference)

| Aspect | Site-type LP | Long-form LP | Article-type LP | Survey/Quiz LP |
|---|---|---|---|---|
| Best traffic source | Organic (SEO) + ads | Listing / SNS / display ads | Native ads / article slots / SNS | Ads (align appeal with questions) |
| Best goal | Consideration support, trust, an asset | Immediate decision on a single offer | Educate latent audience → main LP | Lower barrier, max CVR, lead capture |
| Best product | BtoB / SaaS / high-price, long consideration | Single product / subscription | Beauty/health/finance/education, deep worries | D2C beauty-health / SaaS / HR / EC |
| Length / info | Largest (site-scale, multi-page) | Medium–large (one long page) | Largest (text-centric) | Smallest (30 sec – 1–2 min) |
| Navigation | Yes (menu / breadcrumbs) | Minimal (remove exits) | None (focus on article, noindex) | None (focus on questions) |
| CTA strategy | Persistent on all pages, fixed CTA | ≥3 (FV / mid / end) | Context-blended soft CTA in deep-read zone | Benefit-led, branched by result |
| Outline crux | IA / sitemap, sub-pages by keyword | One linear argument, ordered by this reader's doubts | Reads as an article; the product is one answer to the reader's criteria | Minimal questions; the result gives the next action |
| Biggest risk | Dispersed CV path / cost overrun | Overstuffing / weak SEO | Ad status → stealth marketing / Pharmaceutical & Medical Device Act / Premiums & Representations Act | Too many questions / low-quality leads / privacy |

---

## Shared foundations (all parts)

### The three zones and the storyline
Regardless of industry, the persuasion logic advances through three zones. The reader's mind moves in the order "is this relevant to me?" → "can I really trust this?" → "should I act now?".
- **FV — grab attention, receive the traffic source**: in seconds make them feel "this is about me", convey the core value in one line, place the first CTA, carry the SCALE AND CONTINUATION figures (units sold / customers / retention / review count, each with its basis — in the FV or the single screen directly under it, never further down), and always receive what the reader saw before the click (ad appeal axis, banner image, search keyword). The following second section develops that connection concretely.
- **Body — provide evidence, dispel anxiety**: develop features, performance, cases, FAQ. Order by the reader's psychological progression, not "internal importance". Set the trust-module thickness/type by the four variables above.
- **Closing — push the action**: show "why now".

### CTA hooks — seed them at the points where the reader is already ready

A CTA does not belong only at the top and the bottom. The reader becomes ready **the moment a specific doubt is answered**, and that moment is inside a section, not at the end of the page. A plan that only carries an FV CTA and a closing CTA makes every reader who was convinced at section 5 scroll past six more screens before they can act — and most of them do not.

So **for every section, ask whether the reader could be ready when it ends**, and when the answer is yes, write the hook into that section's fields:

| The doubt this section just answered | The hook that follows from it |
|---|---|
| "Is this actually for someone like me?" (足型別・職種別の適合) | 自分に当てはまったその場で申し込める導線 |
| "Does it really work?" (証拠・実績・レビュー) | 証拠の直後。一番気持ちが動いている地点 |
| "Is it worth the price?" (価格の根拠・比較) | 価格の納得が立った直後 |
| "What if it doesn't fit?" (返品・保証・相談窓口) | 不安が消えた直後 — ここは特に効く |
| "How do I start?" (手順・所要時間) | 手順を読み終えた直後 |

**Write the hook, not just the word "CTA".** In the section's 「置きたい要素」, name the wording and the form it takes — 「本文の流れを止めない一行＋ボタン」「価格表の直下に配置」「相談窓口への導線をボタンと同じ大きさで」. A bare "CTA" tells the wireframe stage nothing and it will default to a generic button band.

### The FORM of the hook follows the page's register

**The number of CTAs is rarely the problem — the mismatch is.** A button band dropped into the middle of an article is jarring not because it is one CTA too many, but because it speaks in a different voice from the three paragraphs around it. The reader feels the page stop being an article and start being an ad, and that is the exact moment the article type loses its only advantage.

So decide the hook's **form** from the register the page is written in, then place it:

| Page type | Form the hook takes | What it must not be |
|---|---|---|
| **記事型・軟文** | 地の文に**溶かしたテキストリンク**。記事と同じ語り口で、文の一部として置く。「詳しくはこちら」ではなく「**同じ悩みの人がどう選んだかは、この記事の後半でまとめています**」のように、読者の関心の続きとして書く | 記事の流れを断ち切るボタン帯。本文と語り口の違う煽り文 |
| **縦長・販売型** | **明示的なボタン**でよい。ページ全体に多めに置き、価格・保証の直下など決断地点に置く | 地点ごとに違う依頼（選ばせると決断が鈍る） |
| **フォーム直結** | ページ自体が CTA。フォームへ直行させる | 説得を挟むこと |
| **アンケート** | 本文中は「次の設問へ」。購入 CTA は結果の後にだけ | 設問の途中に出てくる購入ボタン |
| **サイト型** | ヘッダーの常設 CTA ＋ 本文からは**回遊先への導線** | 本文中にボタンを積み増すこと |

記事型でテキストリンクを選ぶのは遠慮ではなく**設計**。軟文は「広告に見せない」ことが機能そのものなので、導線もその約束を守る。逆に販売型でテキストリンクに留めるのは弱腰で、決断地点に大きなボタンが無いほうが不親切になる。

**判断の順序は、形 → 位置。** 先に「このページの語り口で自然な導線は何か」を決め、その形で置けない地点には置かない。

### 語境に収まる限り、導線は多いほうがよい — ただし理由の角度を変える

**読者が動く地点は一人ずつ違う。** 適合で動く人、証拠で動く人、返品保証で初めて動く人がいる。だから語り口に収まる形で置ける限り、導線は**少ないより多い**ほうがよい。二つしか置かないのは、その二地点で動かなかった読者を全員取りこぼすということ。

ただし **同じ理由を繰り返しても効かない。** 一度「安心してください」で動かなかった読者に、三画面後もう一度「安心してください」と言っても結果は変わらない。効くのは**まだ使っていない角度**。導線を増やすとは、口説く回数を増やすことではなく、**口説く角度を増やすこと**。

角度の在庫 — 同じものを二度使う前に、まだ使っていないものがないか見る：

| 角度 | 効く読者 |
|---|---|
| **適合** 「自分の足型・職種にも合う」 | 自分が例外ではないと分かれば動く |
| **証拠** 「実際に効いている」 | 主張より事実で動く |
| **価格の納得** 「この値段の理由」 | 高いのではなく妥当だと分かれば動く |
| **失敗の回避** 「外しても返せる」 | 損をしないと分かって初めて動く |
| **容易さ** 「すぐ・簡単に始められる」 | 手間の想像で止まっている |
| **他者の後押し** 「同じ立場の人・家族が選んでいる」 | 一人で決めきれない |
| **時間** 「今でないと」 | 決断そのものを先延ばしにしている |

**書き方** — 各導線には角度を明記する。「ここに CTA」ではなく「**返品保証を読み終えた直後、〈失敗の回避〉の角度で**」。角度が書かれていない導線は、線框段階で前の導線と同じ文言に落ちる。

**それでも上限はある。** 疑問を解決していない画面に導線を置くと、角度ではなく催促になる。判定は変わらない — **「読者はここで準備できたか」**。準備できた地点がたまたま六つあれば六つ置く。一つもなければ置かない。

**型の硬規則は、その上で必ず優先する：**

- **記事型**: FV に CTA を置かない。最初の導線は商品が登場した直後。それ以前の「読み進め導線」は CTA ではない
- **縦長**: CTA をページ全体に多めに置く
- **アンケート**: 購入の CTA は結果の後にだけ置く

**And do not over-seed.** A hook every section reads as a sales page and destroys the article type entirely; it also cheapens a long-form page. The test is not "how many" but **"was the reader ready here?"** — if the section did not resolve a doubt, it gets no hook.

Every section must ultimately belong to one of these three zones with a clear role in the storyline.

### Psychological-stage section checklist (omission check)
Regardless of type, after building the outline, use this to check "is there a section for this stage?" — it is a checking tool, not a fixed template.

| Stage | Reader's mind | Likely section types |
|---|---|---|
| Attention | "Is this relevant to me?" | FV / core-value presentation |
| Empathy | "Yes, that's my worry" | Problem statement, worry description |
| Solution | "So that's a way to solve it" | Solution intro, unique strength (USP) |
| Explanation | "How, specifically?" | Feature / service overview, point-by-point |
| Proof | "Does it really work? Self-praise?" | Performance data, case studies, testimonials, media, certifications |
| Scene empathy | "Does it apply to my case?" | Use scenes, target audience, comparison |
| Anxiety relief | "Any anxiety left unresolved?" | FAQ, guarantee / after-support, risk notes |
| Decision support | "Which should I choose?" | Pricing, plan comparison |
| Action | "So what do I do now?" | CTA cluster, urgency, final closing |

Stages may be merged or omitted, but "skipping a stage" must be a deliberate decision, not an oversight.
The page starts at the stage this visitor arrives at, not at Attention → Empathy by default: someone who
searched for the solution or clicked an offer arrives at Explanation or Decision support, and walking
them back through Empathy loses them; someone who has not yet named the problem needs Empathy or
background first. The center of gravity shifts by type (article-type leans on empathy and proof; survey-type is short and action-led).

**Scale and continuation go HIGH, and they are not the same thing as the reassurance below.**
The first thing a reader settles is "is this outfit safe to deal with", and what settles it is not
ingredients or features but **how much has sold and how many stay**. So the FV, or the section
directly under it, carries the scale figures — 累計販売数・出荷数 for a product, 導入社数・利用者数
for a service, and 継続率・再購入率 for both — each with its basis. A page that opens without them
is read as an unknown company's unknown product however careful the later sections are.

**This is added, never traded.** Ingredients, sourcing, test results, guarantees, returns, the
supervisor — none of them gets cut to make room. The reader checks "is this outfit safe" first and
"does it fit me" second, and neither question answers the other. Where the material supplies a real
figure, print it; masking a given number into 〇 turns the page into a fill-in-the-blank sheet.

**One stage is not optional, and this is where you check it.** If the category is high-stakes —
the decision is expensive to get wrong (housing, cars, schooling, insurance, hiring, B2B systems),
or it acts on the body (医薬品・医薬部外品・化粧品・健康食品・医療・美容医療) — then the outline
must contain **a section whose job is authority information**, and it must exist as its own section,
not as a bullet inside Proof. Run the check on the finished section list: point at the section, by
name. Cannot point at one? The outline is not finished. The full rules, including what to do when
you have no material, are in "High-stakes categories get an authority block" above.

This check exists because the omission is invisible: the outline reads complete — attention,
empathy, proof, close are all there — and a survey-type or a short page fills every stage without
ever saying who stands behind the product. Nothing looks missing until the reader asks.

### Efficacy, data and testimony — say less, not hedge more (Pharmaceutical & Medical Device Act / Premiums & Representations Act)

How efficacy, data and testimony are worded — and why no disclaimer is ever added — is the copywriting skill's "Facts, numbers and claims".

- Raising the flag "this could be a compliance risk" is still part of this step's job — as a note to the human reviewing the plan, not as text to print on the page.

**The article-type PR / 広告 disclosure is a different thing and stays.** Stealth-marketing regulation requires an article-format ad to disclose that it is an ad; that is a fact about the page, not a hedge against a claim. Always write it for article-type plans (see Type 3).

### BtoB vs BtoC differences

| Element | BtoB | BtoC |
|---|---|---|
| How evidence is shown | Adoption record, customer cases, quantitative data | Word-of-mouth / reviews, media coverage |
| FAQ position | Mid-to-late (long decision, read while holding concerns) | Just before the CTA (dispel last-moment anxiety) |
| CTA appeal | Document request, free consultation, demo booking | Direct purchase, membership, free trial |
| Price display | Often "please inquire" (individual quote / contract) | Often shown directly in the LP |

When in doubt, clarify the persona's decision flow (multiple approvers? consideration length? unit price) before applying the table.

### Show the advantage without naming a competitor

Plan sections so the content itself makes this product's advantage and its
answer to each appeal axis obvious: concrete facts and proof the competitor cannot match, a
before/after the reader recognizes, and — when a comparison genuinely helps — an anonymous
"conventional product / typical approach" baseline. For each section, the plan states which appeal
axis it answers and which reason to choose it shows.

When a confirmed brief from the requirements step is provided, its chosen core value proposition is
the page's single message: the FV states it, and every later section develops it.

Get agreement from the final decision-maker before moving to the next step (wireframe).

## Review checklist

Read the finished plan against each item before handing it over; a reviewer checks it the same way.
Every item is answered yes or no by pointing at the plan — a section by name, a line by quote. An
item the plan cannot point at is a no.

1. **One goal** — the plan names exactly one conversion goal.
2. **Starting stage** — the first sections serve the stage this visitor arrives at (see the omission
   check above), and the order follows what they need next.
3. **Worries answered** — every worry, anxiety and decision criterion named in the persona analysis
   is answered by a named section.
4. **Traffic-source connection** — the FV and the second section each state concretely which appeal
   line, image element or keyword intent of the traffic source they continue. "Unify the tone" is a no.
5. **Trust modules** — the trust-building sections match the four variables in thickness and type.
6. **Authority section** — in a high-stakes category, one section's job is authority information.
7. **Methodology** — when one is specified, its ordering logic, evidence presentation and
   psychological-stage design show in the section list, not just its name.
8. **No competitor, no disclaimer** — no competitor is named anywhere, yet each section shows how this
   product answers its appeal axis better; no disclaimer text anywhere (an article-type plan still
   carries the PR / 広告 disclosure).
9. **Traceable** — each section's "why needed" traces to concrete input (the persona's worry, the
   source's appeal, a factual asset, the methodology's wording). A generality like "X is important"
   is a no.
10. **No invented facts** — no number, result, quote, award or endorsement the brief or the material
    does not state.

---

## Output structure (output only the following; add no extra content or commentary)

**Language.** Keep the entire plan in one single language, fully consistent throughout — the running text **and** every heading and subheading, including the section labels below ("One / Two / Three", "Persona & goal analysis", etc.), which must be rendered in that same output language rather than left in English. Never mix languages.

Output all three sections — One, Two, then Three — together in one deliverable. Do not stop after One and Two for sign-off; the persona and appeal-axis analysis are the front matter that grounds the structure proposal, not a separate round.

**One, Persona & goal analysis**
A concise analysis grounded in the target's concrete worries, decision criteria, state of mind at the touchpoint, and pre-purchase anxieties. State that the goal (CV) is narrowed to one.

**Two, Appeal-axis analysis**
List 3–5 appeal-axis possibilities derived from section One. Each axis in the form:
- **Axis name**: what this persona is seeking right now, this moment, and why it becomes urgent right now.

Each axis must trace to one of the persona's worries / anxieties / decision criteria. Don't fill with generalities; tie each to the input (persona's worry, source's appeal, available factual assets).

**Three, Page structure proposal**
Open with one sentence declaring the **chosen type, the reason, and whether it is combined** (e.g. "SNS-ad traffic with a single offer → long-form LP"). If a methodology / layout style is specified, actually reflect its ordering logic, evidence/testimony presentation, and psychological-stage design (don't just name it and build with your own generic logic). Only if none is specified, select a methodology fitting the product category and add a one-sentence rationale first.

List the proposed sections in order. Each section includes:
- Section label and title
- What to communicate (the section's core point)
- Elements to place (image / video / data chart / screenshot, etc. — a placeholder description is fine; for survey-type, the questions / choices / result logic)
- Why this section is needed (tie to the persona's worries / anxieties / decision criteria from One and Two, or the specified methodology's wording)
- Expected user mood

For a high-stakes category (see the omission check), one of the sections above IS the authority
section — name it in the plan as such, with its material or its empty placeholder.

Additionally, the **FV and second section must state the "connection to the traffic source"** — which appeal line / image element / keyword intent it corresponds to and how it connects (match the copy phrasing / continue the same visual motif / develop the same scene). "Unify the tone" is too vague. If there are multiple sources, describe each; if generalized, state the trade-off.
