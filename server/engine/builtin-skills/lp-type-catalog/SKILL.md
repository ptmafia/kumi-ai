---
name: lp-type-catalog
description: 企划与线框的「目录型」页面怎么搭（并列商品入口、比较与筛选、以商品为转化单位）。企划的 LP 类型是 catalog 时才会挂上；它的规则优先于其他技能的默认做法。
metadata:
  builtin: "true"
  version: "1.0"
---

<!-- 搬自 mastra-ai-lp-service workspace/skills/lp-type-catalog（e415417a），按 Kumi 改写：工具名、去掉 Ptengine 专有部分。规则正文保持原文。 -->

# Catalog page (catalog)

## Format

Structure it around the item list, not around one argument: the visitor already accepts the category and is here to work out WHICH ONE, so the page narrows rather than persuades. Above the fold states what the catalog covers, how many items, and the axis to narrow by.

The page carries the filter/sort controls and the list itself, whose cards carry an IDENTICAL attribute set so they can be read against each other. Wherever an item appears, its IMAGE comes with it — in the list, in the comparison view and in the guide alike; a row of names and specs with no picture is a spreadsheet, not a catalog.

It may add a comparison view, a "which one fits you" guide, and catalog-level reassurance (delivery, returns, support), in whatever order serves this reader. The real CTA lives on each card. A high-stakes category (expensive to get wrong, or acting on the body) also gets its own AUTHORITY section — the comparison answers WHICH ONE, never WHO STANDS BEHIND IT.

Hard rule: never let cards differ in what they show — the moment one card has a spec another lacks, comparison breaks and the page has lost its only job.

Core width: `max-w-300` (1200px).
