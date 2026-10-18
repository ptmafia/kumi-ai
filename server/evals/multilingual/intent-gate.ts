// E-decide-intent 的上线门槛（设计 §6.3，WP13）：按线上的读法判——最高概率过了这一类的阈值（kinds/intent.ts INTENT_THRESHOLDS）才算判出，
// 判出来的按「这一类结论在线上怎么用」算对错，每种写法（11 种语言 + 4 种混写）分开算精确率：connect_platform（会代答接入）≥ 98%，其余 ≥ 90%。
//   - 一般的类：金标里有这一类就算对（金标可以有几个都对的写法，a|b）；
//   - wish（问一次「想做成哪一种」，选项是几种搭建）：金标是 wish，或是某种搭建 / 自动化，都算对——模糊的搭建愿望先问一次是对的
//     （稳定性能力 8「问一下也算对」）；闲聊、问数判成 wish 算错。
// 输入是 run-decide.ts --variant jev 的逐条结果（results/decide-jev-wp13.jsonl：argmax 与它的概率；WP13 改写提问后只重评了 intent）；阈值改了不用重跑 Jev，提问改了要重跑。
// 用法：npx tsx server/evals/multilingual/intent-gate.ts [results/decide-jev-wp13.jsonl]
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { intentThreshold } from "../../engine/decide/kinds/intent.ts";
import { DIR } from "./schema.ts";

export type IntentRow = { lang: string; spec: string; kind: string; gold: string; pred: string | null; p?: number };

/** 判出来的这一类在线上用起来算不算对 */
export function intentUseOk(pred: string, gold: string): boolean {
  const g = gold.split("|");
  if (pred === "wish") return g.some((x) => x === "wish" || x.startsWith("build:") || x.startsWith("automation:"));
  return g.includes(pred);
}

export type ClassGate = { cls: string; threshold: number; n: number; ok: number; precision: number | null; worst: { lang: string; ok: number; n: number } | null; recall: { hit: number; gold: number }; need: number; pass: boolean };

/** 每类的门槛核对（只看判出来的；阈值是 OFF 的类 n = 0，不判也就不会判错） */
export function intentGate(rows: IntentRow[], threshold: (cls: string) => number = intentThreshold): ClassGate[] {
  const rs = rows.filter((r) => r.kind === "intent");
  const classes = [...new Set(rs.map((r) => r.pred).filter((x): x is string => !!x))].sort();
  return classes.map((cls) => {
    const t = threshold(cls);
    const decided = rs.filter((r) => r.pred === cls && (r.p ?? 0) >= t);
    const ok = decided.filter((r) => intentUseOk(cls, r.gold)).length;
    const byLang = new Map<string, { ok: number; n: number }>();
    for (const r of decided) {
      const x = byLang.get(r.lang) ?? { ok: 0, n: 0 };
      x.n++;
      if (intentUseOk(cls, r.gold)) x.ok++;
      byLang.set(r.lang, x);
    }
    const worst = [...byLang.entries()].map(([lang, x]) => ({ lang, ...x })).sort((a, b) => a.ok / a.n - b.ok / b.n)[0] ?? null;
    const need = cls.startsWith("connect_platform") ? 0.98 : 0.9;
    const gold = rs.filter((r) => r.gold.split("|").includes(cls));
    return {
      cls,
      threshold: t,
      n: decided.length,
      ok,
      precision: decided.length ? +((100 * ok) / decided.length).toFixed(1) : null,
      worst,
      recall: { hit: gold.filter((r) => r.pred === cls && (r.p ?? 0) >= t).length, gold: gold.length },
      need,
      pass: !worst || worst.ok / worst.n >= need,
    };
  });
}

export const loadIntentRows = (file = join(DIR, "results", "decide-jev-wp13.jsonl")): IntentRow[] =>
  readFileSync(file, "utf8")
    .split("\n")
    .filter((l) => l.includes('"kind":"intent"'))
    .map((l) => JSON.parse(l) as IntentRow);

if (import.meta.url === `file://${process.argv[1]}`) {
  const rows = loadIntentRows(process.argv[2]);
  for (const g of intentGate(rows))
    console.log(
      [g.cls.padEnd(28), `阈值 ${g.threshold === Infinity ? "OFF" : g.threshold}`, `判出 ${g.ok}/${g.n}`, g.worst ? `最差 ${g.worst.lang} ${g.worst.ok}/${g.worst.n}` : "—", `召回 ${g.recall.hit}/${g.recall.gold}`, g.pass ? "过" : `不过（要 ≥ ${g.need * 100}%）`].join(" | "),
    );
}
