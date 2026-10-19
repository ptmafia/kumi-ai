// WP6 稳定性对照汇总：基线 / A/A 对照（基线 + 一个无意义空格）/ 分支三侧——成功率（按组）、首字 / 首个看得见的卡片元素 / 首张完整卡片 / 总耗时、
// 卡片参数 token（DeepSeek V3 分词器数 show_card 参数的紧凑 JSON）、整行引用的卡片、show_card 退回、运行保护重写。下一步按钮另见 next.mjs。
// 用法：TOK_DIR=/tmp/wp6stab/tok node docs/product-review/stability-lang-wp6/agg.mjs <基线 jsonl> <A/A jsonl> <分支 jsonl>
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const req = createRequire(join(process.env.TOK_DIR || "/tmp/wp6stab/tok", "package.json"));
const { fromPreTrained } = req("@lenml/tokenizer-deepseek_v3");
const ds = fromPreTrained();
const tok = (s) => ds.encode(s, { add_special_tokens: false }).length;

const load = (f) => readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
const [b, a, n] = process.argv.slice(2);
const sides = { 基线: load(b), "A/A": load(a), 分支: load(n) };

const group = (r) =>
  r.caseId.startsWith("ML-") ? "ML-*" : r.caseId.startsWith("S-") ? "S-*" : r.caseId.startsWith("T-") ? "T-*" : `能力 ${r.cap}`;
const groups = [...new Set(Object.values(sides).flat().map(group))].sort();
const q = (xs, p) => {
  const s = xs.filter((x) => typeof x === "number").sort((x, y) => x - y);
  return s.length ? s[Math.min(s.length - 1, Math.floor(p * (s.length - 1) + 0.5))] : null;
};
const med = (xs) => q(xs, 0.5);
const fmt = (v) => (v == null ? "—" : Math.round(v).toLocaleString("en-US"));
const out = [];
const p = (s = "") => out.push(s);
const names = Object.keys(sides);

p("## 成功率");
p();
p(`| 组 | ${names.join(" | ")} |`);
p(`|---|${names.map(() => "---").join("|")}|`);
for (const g of [...groups, "合计"]) {
  const cells = Object.values(sides).map((rs) => {
    const xs = g === "合计" ? rs : rs.filter((r) => group(r) === g);
    const ok = xs.filter((r) => r.pass).length;
    return `${ok}/${xs.length}（${xs.length ? ((ok / xs.length) * 100).toFixed(1) : "—"}%）`;
  });
  p(`| ${g} | ${cells.join(" | ")} |`);
}
// 每轮
p();
p("每轮合计：");
p();
p(`| 轮 | ${names.join(" | ")} |`);
p(`|---|${names.map(() => "---").join("|")}|`);
const rounds = [...new Set(Object.values(sides).flat().map((r) => r.repeat))].sort();
for (const rd of rounds) p(`| ${rd} | ${Object.values(sides).map((rs) => { const xs = rs.filter((r) => r.repeat === rd); return `${xs.filter((r) => r.pass).length}/${xs.length}`; }).join(" | ")} |`);

p();
p("## 耗时（毫秒）");
p();
p("「逐用例中位数之差」= 同一用例两侧中位数之差，再取这些差的中位数；首字按 A/A 对照判断（计划 §0：修后 − A/A）。");
p();
p("| 指标 | 基线 P50 / P90 | A/A P50 / P90 | 分支 P50 / P90 | A/A − 基线（逐用例） | 分支 − A/A（逐用例） | 分支 − 基线（逐用例） |");
p("|---|---|---|---|---|---|---|");
const perCase = (rs, key) => {
  const m = new Map();
  for (const r of rs) if (typeof r[key] === "number") (m.get(r.caseId) ?? m.set(r.caseId, []).get(r.caseId)).push(r[key]);
  return new Map([...m].map(([k, v]) => [k, med(v)]));
};
const diff = (x, y, key) => {
  const X = perCase(sides[x], key);
  const Y = perCase(sides[y], key);
  return med([...X].filter(([k]) => Y.has(k)).map(([k, v]) => v - Y.get(k)));
};
for (const [key, label] of [["firstTextMs", "首字"], ["firstCardVisibleMs", "首个看得见的卡片元素"], ["firstCardMs", "首张完整卡片"], ["totalMs", "总耗时"]]) {
  const pp = (rs) => `${fmt(q(rs.map((r) => r[key]), 0.5))} / ${fmt(q(rs.map((r) => r[key]), 0.9))}`;
  p(`| ${label} | ${pp(sides.基线)} | ${pp(sides["A/A"])} | ${pp(sides.分支)} | ${fmt(diff("A/A", "基线", key))} | ${fmt(diff("分支", "A/A", key))} | ${fmt(diff("分支", "基线", key))} |`);
}

p();
p("## 卡片与运行保护");
p();
p("| | 基线 | A/A | 分支 |");
p("|---|---|---|---|");
const cards = (rs) => rs.flatMap((r) => r.cards ?? []);
const row = (label, f) => p(`| ${label} | ${Object.values(sides).map(f).join(" | ")} |`);
row("show_card 调用", (rs) => cards(rs).length);
row("退回", (rs) => { const c = cards(rs); const e = c.filter((x) => x.isError).length; return `${e}（${c.length ? ((e / c.length) * 100).toFixed(1) : "—"}%）`; });
const toks = (rs) => cards(rs).map((c) => tok(JSON.stringify(JSON.parse(c.args))));
row("参数 token 平均", (rs) => { const t = toks(rs); return t.length ? Math.round(t.reduce((x, y) => x + y, 0) / t.length) : "—"; });
row("参数 token P50 / P90", (rs) => { const t = toks(rs); return `${fmt(q(t, 0.5))} / ${fmt(q(t, 0.9))}`; });
row("整行引用的卡片", (rs) => cards(rs).filter((c) => /"rows":\{"\$ref"/.test(c.args.replace(/\s/g, ""))).length);
row("运行保护重写（次）", (rs) => rs.reduce((x, r) => x + (r.nudges?.rewrite ?? 0), 0));
row("每次运行输出 token P50", (rs) => fmt(q(rs.map((r) => r.tokens?.output), 0.5)));
// 同一用例的卡片参数 token 变化（逐用例中位数之差）
const cardTok = (rs) => { const m = new Map(); for (const r of rs) for (const c of r.cards ?? []) if (!c.isError) (m.get(r.caseId) ?? m.set(r.caseId, []).get(r.caseId)).push(tok(JSON.stringify(JSON.parse(c.args)))); return new Map([...m].map(([k, v]) => [k, med(v)])); };
const B = cardTok(sides.基线);
const N = cardTok(sides.分支);
const rel = [...N].filter(([k]) => B.has(k) && B.get(k)).map(([k, v]) => (v - B.get(k)) / B.get(k));
p();
p(`同一用例通过的卡片参数 token，分支相对基线的逐用例变化中位数：${rel.length ? ((med(rel) * 100).toFixed(1) + "%") : "—"}（${rel.length} 个用例）`);

p();
p("## 两侧都有、成功率差 ≥ 2 次的用例");
p();
p("| 用例 | 基线 | A/A | 分支 |");
p("|---|---|---|---|");
const ids = [...new Set(Object.values(sides).flat().map((r) => r.caseId))].sort();
for (const id of ids) {
  const c = Object.values(sides).map((rs) => { const xs = rs.filter((r) => r.caseId === id); return [xs.filter((r) => r.pass).length, xs.length]; });
  const okB = c[0][0], okN = c[2][0];
  if (Math.abs(okB - okN) >= 2) p(`| ${id} | ${c.map(([o, t]) => `${o}/${t}`).join(" | ")} |`);
}
console.log(out.join("\n"));
