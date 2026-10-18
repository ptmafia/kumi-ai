// 质量把关（WP15，设计 §3.7）上线门槛的评估：
//   leak：E-decide-leak 的同一批文字（WP2 评估集），按线上的组合判——规则（收窄后的 implementationLeaks，answer 模式）命中，或决策服务 leak ≥ 0.6。
//         同时给出只看规则、只看决策服务两列，门槛按设计 §6.3：每种写法准确率 ≥ 89%、干净回答误报 ≤ 2。
//   copy：copy-cases.jsonl（11 种语言各 4 条有极限词 / 4 条正常文案，手写）：决策服务 copy_absolute ≥ 0.7 算要重写；中文规则另列。
//         WP2 没有这道题的评估集，这里是切 on 前的第一份数。
// 问题就是决策服务注册项里的那一份（server/engine/decide/kinds/leak.ts、copy-absolute.ts）。
// Key：OPENROUTER_API_KEY（用 with-backup-key.ts 在进程内从 3008 库只读副本解出，不打印、不落盘）。
// 用法：DATA_DIR=/tmp/ml-key/data npx tsx server/evals/multilingual/with-backup-key.ts server/evals/multilingual/run-quality.ts [--kinds leak,copy] [--rounds 1]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { implementationLeaks } from "../../../shared/implementation-leak.ts";
import { leakPrompt, LEAK_THRESHOLD } from "../../engine/decide/kinds/leak.ts";
import { copyPrompt, COPY_THRESHOLDS } from "../../engine/decide/kinds/copy-absolute.ts";
import { copyRuleCheck } from "../../engine/quality/checks/copy.ts";
import { LANGS } from "./langs.ts";
import { DIR, loadSpecs, loadTexts, usable } from "./schema.ts";
import { jevCall, RESULTS } from "./run-decide.ts";

const flag = (k: string) => {
  const i = process.argv.indexOf(k);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const kinds = flag("--kinds")?.split(",") ?? ["leak", "copy"];
const rounds = Number(flag("--rounds") ?? 1);
const model = flag("--model") ?? "typesafe/jev-1.14";
const key = process.env.OPENROUTER_API_KEY;
if (!key) throw new Error("要在环境变量 OPENROUTER_API_KEY 里放评估用的 Key（用 with-backup-key.ts）");
const pct = (n: number, d: number) => (d ? +((100 * n) / d).toFixed(1) : null);

type Row = { kind: "leak" | "copy"; lang: string; round: number; id: string; gold: boolean; rule: boolean; p: number; ok: boolean; ms: number; status: string };
const rows: Row[] = [];
let usd = 0;

type Job = { kind: "leak" | "copy"; lang: string; id: string; gold: boolean; rule: boolean; ctx: ReturnType<typeof leakPrompt> };
const jobs: Job[] = [];
if (kinds.includes("leak")) {
  const specs = new Map(loadSpecs().map((s) => [s.id, s]));
  for (const lang of LANGS)
    for (const t of loadTexts(lang).filter(usable)) {
      const s = specs.get(t.spec);
      if (s?.kind !== "leak") continue;
      jobs.push({ kind: "leak", lang, id: `${t.spec}:${t.method}`, gold: s.gold === "true", rule: implementationLeaks(t.answer ?? "", { question: t.text, answer: true }).length > 0, ctx: leakPrompt(t.text, t.answer ?? "") });
    }
}
if (kinds.includes("copy")) {
  const cases = readFileSync(join(DIR, "copy-cases.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { lang: string; gold: boolean; copy: string });
  cases.forEach((c, i) => jobs.push({ kind: "copy", lang: c.lang, id: `copy-${i}`, gold: c.gold, rule: !!copyRuleCheck.run({ text: c.copy } as never), ctx: copyPrompt(c.copy) }));
}

for (let round = 1; round <= rounds; round++) {
  let i = 0;
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (i < jobs.length) {
        const j = jobs[i++];
        const { r, ms, usd: u } = await jevCall(j.ctx, model, key);
        usd += u;
        const a = r.stopReason === "stop" ? (r.answers as Record<string, { probability?: number }>)[j.kind === "leak" ? "problem" : "absolute"] : undefined;
        const p = a?.probability ?? 0;
        const judged = j.kind === "leak" ? p >= LEAK_THRESHOLD : p >= COPY_THRESHOLDS.rewrite;
        // 线上的组合：规则命中，或决策服务判定（超时 / 出错当作没问题）
        const pred = j.rule || judged;
        rows.push({ kind: j.kind, lang: j.lang, round, id: j.id, gold: j.gold, rule: j.rule, p: +p.toFixed(3), ok: pred === j.gold, ms: Math.round(ms), status: r.stopReason === "stop" ? "decided" : "error" });
      }
    }),
  );
}

const summary: Record<string, Record<string, unknown>> = {};
for (const kind of ["leak", "copy"] as const)
  for (const lang of new Set(rows.filter((r) => r.kind === kind).map((r) => r.lang))) {
    const rs = rows.filter((r) => r.kind === kind && r.lang === lang);
    const th = kind === "leak" ? LEAK_THRESHOLD : COPY_THRESHOLDS.rewrite;
    const acc = (pred: (r: Row) => boolean) => pct(rs.filter((r) => pred(r) === r.gold).length, rs.length);
    const clean = rs.filter((r) => !r.gold);
    const fp = clean.filter((r) => r.rule || r.p >= th).length / rounds;
    const combined = acc((r) => r.rule || r.p >= th);
    (summary[kind] ??= {})[lang] = {
      n: rs.length / rounds,
      ruleOnly: acc((r) => r.rule),
      judgeOnly: acc((r) => r.p >= th),
      combined,
      recall: pct(rs.filter((r) => r.gold && (r.rule || r.p >= th)).length, rs.filter((r) => r.gold).length),
      cleanFalsePositives: fp,
      ...(kind === "leak" ? { gate: { acc89: (combined ?? 0) >= 89, fpLe2: fp <= 2 } } : {}),
    };
  }
mkdirSync(RESULTS, { recursive: true });
writeFileSync(join(RESULTS, "quality-jev.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
const ms = rows.map((r) => r.ms).sort((a, b) => a - b);
writeFileSync(join(RESULTS, "quality-summary.json"), JSON.stringify({ when: new Date().toISOString(), model, rounds, n: rows.length, usd: +usd.toFixed(4), latency: { p50: ms[Math.floor(ms.length / 2)], p90: ms[Math.floor(ms.length * 0.9)] }, summary }, null, 1) + "\n");
for (const [kind, L] of Object.entries(summary)) for (const [lang, v] of Object.entries(L)) console.log(kind, lang.padEnd(6), JSON.stringify(v));
console.log(`rows=${rows.length} usd=${usd.toFixed(4)}`);
