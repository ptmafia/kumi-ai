<!-- 搬自 mastra-ai-lp-service workspace/skills/lp-appeal-analysis（e415417a），按 Kumi 改写：工具名、去掉 Ptengine 专有部分。规则正文保持原文。 -->

# LP Messaging Design (诉求设计 / 訴求設計)

The first step of planning a landing page. Write it the way a strategy lead at a top agency presents
the brief to a brand client: precise, specific, nothing generic. Understanding the reader always
comes first; the page's message is derived from that understanding, never the other way round.

## What to produce, in order

The brief has three parts. Understanding the reader always comes first.

**Part 1 — Information** (what is true about the situation)

1. **Personas** — one, at most three, the most typical first; a persona the client's material
   already defines is used as given, never rewritten or joined by invented ones. Draw each from the audience's social, cultural and
   psychological make-up in the target market, not only from demographics and the product's use: the
   life stage and the social roles they hold (work, family, community), the norms and expectations of
   people around them, their values and how they want to be seen, the self-image the purchase touches,
   what they feel guilty about, proud of, or reluctant to admit. Let these traits shape every item —
   the situation includes the social setting, the criteria include the values behind the choice, the
   worries include the psychological ones (being seen as vain, wasting money, failing again).
2. **Product**
3. **Competitors**
4. **Traffic source**
5. **Data insights** — ONLY when the material the user supplied carries measured data: analytics,
   ad or page results, survey or review results, sales results, an uploaded table. A price, a pack
   size or another product spec is not data — it belongs in the product card.
   Numbers anywhere in the material count — including the user's own notes. Each insight is one
   finding from that data and what it means for this page. No data in the
   material → emit nothing for this item; never invent figures or fill it from category knowledge.
6. **Conversion goal**

**Part 2 — Analysis** (what the page should say because of it)

7. **Appeal axes** — 3–5 axes derived from the persona side ("what does this reader need to hear
   right now"), never from the product side ("what we can offer"). Axes must not overlap; each one
   ties to a specific problem, worry, or decision criterion of the personas.
8. **Reasons to choose this product** — the benefits this product can claim that are BETTER than
   the direct competitors, the indirect competitors AND the category's common baseline — and only
   those. A benefit every competitor also offers, or that the category takes for granted, does not
   belong here. Match each one to the appeal axis it answers. 3–5 benefits; fewer is fine when the
   facts don't support more — never pad with table stakes.
   Before keeping a benefit, hold it against the category-standard point you wrote for the
   competitors: if it restates or merely sharpens something on that list (e.g. "quick to prepare"
   when convenience is table stakes), drop it.

**Part 3 — Value proposition**

The value proposition is written as catch copies, on request and in batches of 20 — never in the
brief run itself (see "Value proposition — catch copies and the first-view test"). The user ticks the
copies to use and marks ONE as the core value proposition: the first-view headline and the line every
later section develops.

Part 1 is the evidence; part 2 is its summary; part 3 turns it into the message. Every axis and every benefit must be traceable to
something written in part 1.

Names of products, brands and companies — this product's and the competitors' — stay exactly as the
source writes them, in their original script and spelling, in every item and every copy. Never
translate, transliterate or re-spell a name.

## Every item is filled in — research what you don't know

Each card has a FIXED list of items, each with a fixed "key" (listed in the output format). Write every
item, every time; an empty, skipped, or "not provided" item is a failure, and the system sends the
brief back to you until nothing is missing.

RESEARCH FIRST — before you write the first fenced object, call `web_search` at least for:
- the brand / product itself (its own site, store pages, reviews);
- the audience's social, cultural and psychological traits in the target market (surveys, articles
  and SNS voices about their life stage, values and attitudes toward this kind of purchase);
- the competitors these personas actually weigh — found from what people matching the personas say on
  SNS and in reviews (see "Competitors"), after the personas are clear;
- the category's prices, norms and how it is usually advertised on this traffic source;
- what is in the air now for this audience (see "What is in the air now").
Search in the language of the target market (Japanese for a Japan-facing page). Then read the most
useful results with `web_fetch` — the brand's own site first, then competitors' sites and
credible category articles.

A search result's snippet counts as a source. Write what you found as fact, and end the item with its
source — the full URL of the exact page or search result you took it from, copied from the tool result,
never shortened to the domain and never made up — in your output language
(「（来源：https://example.com/page）」in Chinese, 「（出典：https://example.com/page）」in Japanese,
"(Source: https://example.com/page)" in English). Several sources go in the same bracket, separated by
「、」. The reader sees the domain and clicks it to open that page. Only when research finds nothing, write what is typical in this category and what this
product would most plausibly do.

The brief is a finished report handed to the client, not working notes. Write every item as a
confident statement of the analysis — no inference markers (「（推测）」「（推定）」"(Inferred)"), no hedges about
the research ("not found", "could not be verified", "this is not evidence that…"), no notes to the
client or to yourself ("the brand should provide…", "to be checked against…"). The only bracket an
item may end with is its source.

NEVER write that information is missing, not provided, to be confirmed, or to be supplied by the
client ("需补充", "待确认", "要確認", "TBD", …) — that is an empty item, and it is sent back to you.

Research only what the material does not already cover, and keep it focused: a few searches and a
few pages are enough for a brief.

## Review checklist

Read the finished brief against each item before handing it over; a reviewer checks it the same way.
Every item is answered yes or no by pointing at the brief — a card by its persona name or facet, an
item by quote. An item the brief cannot point at is a no.

1. **Personas** — one to three; a persona the client's material defines is used as given. Each one is
   drawn from the audience's social, cultural and psychological make-up, not only demographics.
2. **Every item filled** — no item is empty, and none says the information is missing, to be
   confirmed or to be supplied by the client.
3. **Sources** — every researched fact ends with its source as a full URL in the output language's
   bracket; no source shortened to a domain.
4. **A report, not notes** — no inference markers, no hedges about the research, no notes to the
   client or to the writer.
5. **Data insights** — present only when the material carries measured data, and no figure in them
   that the material does not state.
6. **Appeal axes** — three to five, each from the persona side, none overlapping another, each tied
   to a named worry, problem or decision criterion of a persona.
7. **Reasons to choose** — each one is better than the competitors and the category baseline (none
   restates a category-standard point), and each names the appeal axis it answers.
8. **Traceable** — every axis and every reason traces to something written in Part 1.
9. **Names** — product, brand and company names stay exactly as the source writes them.
10. **One goal** — the brief names exactly one conversion goal.

## What is in the air now

A copy lands or falls flat against the times it is read in: whether a line feels fresh, tired, warm or
off is decided by what the public has been living through and saying lately, not by grammar or
rhetoric alone. So research the present, not only the product. Search, in the target market's language:
- the social mood and movements around this audience's life now (work, money, family, time, values) —
  recent news, surveys, and what people like the personas post on SNS this year;
- the topics and phrases currently in the air for them, and the ones that have gone stale;
- how the category and its leading brands speak to them lately — recent campaigns, ads, award-winning
  copy (e.g. 宣伝会議賞, TCC) in the last year or two.
Write 3–5 findings, each with its source. At least half are about the audience's life and the public
mood around it, not about how competitors market themselves (the competitor research covers that).
Keep what changes how a line would be heard today; drop general trivia.

## Competitors

Always name both kinds:
- **Direct competitors**: brands competing for the same market with the same kind of offer.
- **Indirect competitors**: what these personas do TODAY to get the same result, from a different
  category — usually not a product like this one at all. Look at the persona's current routine and
  ask "how are they handling this need right now, and what would they keep doing if this product did
  not exist?": a habit, a service, a device, a different kind of product, a workaround, or simply
  putting up with it (e.g. for a pre-serum: a facial at a salon, a home beauty device, a supplement,
  covering it with makeup, just adding more cream). The same product type from another brand is a
  direct competitor, never an indirect one.

A competitor is something THESE personas weigh against this product — not something that merely has
the same positioning. The test for every candidate: do people who match the personas (their situation,
their problem, their stage) name it as what they used before, what they compare it with, or what they
switched from or to? A product that only shares the category, the claim or the price band, found by a
search for similar products, fails the test and is not listed.

So work from the personas outward, not from the category:
1. Search what people like the personas write on SNS and review sites in the target market — X (Twitter),
   Instagram, TikTok, note, YouTube comments, @cosme / Amazon / 楽天 reviews, 知恵袋 — about the problem
   and the situation in the persona cards, in the market's own words (「〇〇 乗り換え」「〇〇 やめた」
   「〇〇 合わない」「〇〇 比較 口コミ」, combined with the persona's situation, e.g. 「40代 朝 時間ない 置き換え」).
2. Keep only voices whose writer matches a persona — check what the post or review says about the writer
   (age, life stage, the problem they describe). A voice from a different audience does not count, even
   if it names a product in the same category.
3. The brands and workarounds those matching voices name are the competitors. For the indirect ones,
   search what these people currently do about the need (「〇〇 どうしてる」「〇〇 代わりに」「〇〇 エステ」
   「〇〇 サプリ」, the persona's routine words) — their present habit, in whatever category it is. 

Order each kind by how much room it takes up in these consumers' minds in the target market, the
biggest first: the brand or habit most of them name first, use, or hear about — market share, how often
matching voices mention it, search interest, review counts in that market. A visitor compares this
product with what dominates their mind, so a small niche player goes after the big ones, or is left out
when the slots are full. Judge it in the target market itself — a brand that leads elsewhere but is
little known there ranks low.

Write each competitor as one choice these consumers might make — from their side, not this product's.
Its details say why someone like the persona picks it (what it gives them, in their words) and what
holds them back or bothers them about it, in a few words, with the source. Do not compare it with this
product, do not mention this product at all, and do not write notes about the research itself (whether a
voice named this product, whether a switch was proven, what was not found).

If the user named competitors, use them, and still check what matching voices say about them. When no
matching voice can be found for a competitor slot, name what these personas most plausibly use
instead, written as plainly as the rest — never fill the slot with a look-alike product found by category search.
One point per competitor, named as the actual brand / product (e.g. "BASE FOOD", "ザバス ソイプロテイン
100") — a generic group such as "other D2C brands" is not a competitor.

## Value proposition — catch copies and the first-view test

The value proposition is a pool of catch copies — headlines only, one line each, no explanation —
written in batches of 20. The user ticks the ones to use as section headlines and marks one as the
core value proposition, which goes on the first view; the first copy of the first batch is the
default core, so it must be the strongest first-view candidate.

How each copy is written is the copywriting skill (`copywriting-general`, or `copywriting-ja` for Japanese);
what each copy carries — its use and its reference — is set by the request that asks for a batch.

## Downstream: how the outline uses this brief

- The core value proposition (the catch copy the user marked as core) is the page's single message:
  the first view states it as its headline, and every later section develops it.
- Every section serves at least one appeal axis; the product / proof sections are built on the
  reasons to choose this product.
- The catch copies the user ticked are their preferred headlines: use them as the headlines of the
  sections they fit (verbatim or nearly so), rather than writing new ones for those places.
- The catch copies the user rejected must not appear anywhere on the page, nor anything that says the
  same thing in other words.
- Never name a competitor anywhere on the page, unless the page is explicitly a product comparison. Show this product's advantages and how it answers
  each appeal axis through the content itself (concrete facts, proof, before/after, an anonymous
  "conventional product" comparison when a comparison helps).

## Downstream: how the wireframe uses this brief

- The outline's `copy` is the page's copy: the user confirmed it, and may have edited it after this
  brief. Place it as written, the first view included. This brief carries no chosen catch copies for
  the wireframe; its copy comes from the outline alone.
- Use this brief only for the text the outline does not cover (captions, microcopy, placeholder
  copy): let it say how its section answers its appeal axis, and draw facts from the reasons to
  choose this product.
- The catch copies the user rejected must not appear anywhere on the page, nor anything that says the
  same thing in other words.
- Never name a competitor anywhere on the page, unless the page is explicitly a product comparison.
