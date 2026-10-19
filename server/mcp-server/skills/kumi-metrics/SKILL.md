---
name: kumi-metrics
description: How to ask Kumi for metrics correctly—periods, grouping, rankings, threshold lists, comparisons and metrics with several definitions (platform vs. attributed ROAS). Use when a question involves any number, KPI, ranking or trend.
---

# Metrics with Kumi

`kumi_compute_metric` computes on the server with the team's agreed definition. Quote its numbers exactly.

## Period (required)

- Presets: `today`, `yesterday`, `last_7_days`, `last_14_days`, `last_30_days`, `last_N_days`, `this_week`, `last_week`, `this_month`, `last_month`.
- Or exact dates: `{ "from": "2026-10-01", "to": "2026-10-07" }`.
- Kumi resolves relative dates in the workspace timezone and week start. "Last week" means the previous calendar week (`last_week`), not the last 7 days. The resolved dates come back in `explain.scope` and `assumptions`—tell the user which dates were used.
- Some metrics are "current" values (stock, number of active products): the period does not apply; `explain` says so.

## Grouping and rankings

- `groupBy`: dimensions listed under the metric in `kumi_describe_ontology` (e.g. `platform`, `campaign`, `date`). Up to 3.
- Over time: `groupBy: ["date"]` with `grain: "day" | "week" | "month"`.
- Ranking ("top 5 by spend", "3 worst by ROAS"): `groupBy` + `order` (`desc` = highest first, `asc` = lowest first) + `limit`. Rows come back sorted with `rank`; `topTotal` is the total of those rows. Groups without a value are not ranked.
- Threshold lists ("members who spent over 1000 last month"): `groupBy` + `having: { "op": ">", "value": 1000 }`. List every returned row; do not filter rows yourself.

## Filters

- Dimension values: `{ "platform": "meta" }`.
- Specific objects: resolve them first with `kumi_resolve_entity`, then `{ "campaign": "<oid>" }`.
- Segments: `{ "segment": "<segment name>" }`.
- If the user names a dimension value (e.g. "Meta") but you did not filter or group by it, the number is the total for all values—Kumi warns about this in the notes. Fix the call instead of presenting the total as the value.

## Comparisons

- `compare: "previous_period"` returns the previous period next to the current one (the server works out its dates: the period before `last_week` is the week before last). Each row carries `previous`, `diff` and `direction` (`up` / `down` / `flat`, flat = within 5%); by day, row i is paired with day i of the previous period (`previousDate`). Say what went up or down from `direction` instead of comparing the numbers yourself.
- `compare: "counterpart"` returns the counterpart definition (for example the attributed ROAS next to the platform ROAS).
- Never compute differences or percentages yourself; say which is higher, or ask Kumi to compute.

## Several definitions (needs_choice)

Some metrics exist in several definitions (platform-reported vs. attributed ROAS; average order value per order vs. per customer). When none was specified, `kumi_compute_metric` returns `status: "needs_choice"` with a `question` and `options`. Ask the user exactly that, then call again with `basis` set to the chosen option's name. If the user said "both", call once per option and show them side by side with each definition named. A saved personal preference in Kumi is applied automatically and shown in `assumptions`.

## Reading the result

- `explain.formula` — how the metric is defined in business terms.
- `explain.scope` — dates, timezone, grouping and filters actually used.
- `explain.data` — source (live from which platforms, or team-maintained) and fetch time; it says when the data is incomplete.
- `assumptions` — choices Kumi made (dates, definition, which product "featured" meant), each with alternatives.
- Currency: write the currency returned with the number; never sum different currencies.
