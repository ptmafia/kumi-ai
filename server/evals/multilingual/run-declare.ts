// E-declare（设计 §6.3）：真实主模型在各语言问法下「声明字段」的遵守率——每个字段 ≥ 95%，内联引用 ≥ 90%。
// 材料是稳定性多语言用例（scripts/stability/cases.mjs 的 ML-*）写进 runs.jsonl 的 extra.struct.declared：
// 每次 compute_metric / query_objects / show_card / ask_user 调用的参数键名、期间类字段与 $ref 个数（scripts/stability/lib.mjs structural）。
// 字段在被测版本的工具参数里还不存在时记「未声明」（n/a），不是 0%——各 WP 加上字段后同一份脚本就开始计数。
// 用法：npx tsx server/evals/multilingual/run-declare.ts <runs.jsonl> [--tag base-f4ef952c] [--out results/declare-base.json]
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LANGS } from "./langs.ts";
import { DIR } from "./schema.ts";

type Decl = { tool: string; ok: boolean; keys: string[]; period: unknown; periodKind: unknown; scope: unknown; basis: unknown; refs: number };
type Run = { tag?: string; caseId: string; extra?: { lang?: string; ml?: string; struct?: { declared?: Decl[] } } };

/** 每个字段：在哪些调用上算、什么算「声明了」 */
export const FIELDS: { name: string; tools: string[]; has: (d: Decl) => boolean }[] = [
  { name: "period", tools: ["compute_metric"], has: (d) => d.period != null || d.keys.includes("period") },
  { name: "periodKind", tools: ["compute_metric"], has: (d) => d.periodKind != null || d.keys.includes("periodKind") },
  { name: "scope", tools: ["compute_metric", "query_objects"], has: (d) => d.scope != null || d.keys.includes("scope") },
  { name: "basis", tools: ["compute_metric"], has: (d) => d.basis != null || d.keys.includes("basis") },
  { name: "featured", tools: ["compute_metric", "query_objects"], has: (d) => d.keys.includes("featured") },
  { name: "userQuote", tools: ["compute_metric", "query_objects", "ask_user"], has: (d) => d.keys.includes("userQuote") },
  { name: "x-kumi-binds", tools: ["ask_user"], has: (d) => d.keys.some((k) => k.startsWith("x-kumi")) },
  { name: "inlineRefs", tools: ["show_card"], has: (d) => d.refs > 0 },
];

export function declareSummary(runs: Run[]) {
  const out: Record<string, Record<string, { calls: number; declared: number; rate: number | null }>> = {};
  for (const lang of LANGS) {
    const decl = runs.filter((r) => r.extra?.lang === lang).flatMap((r) => r.extra?.struct?.declared ?? []).filter((d) => d.ok);
    if (!decl.length) continue;
    const L: Record<string, { calls: number; declared: number; rate: number | null }> = {};
    for (const f of FIELDS) {
      const calls = decl.filter((d) => f.tools.includes(d.tool));
      const n = calls.filter(f.has).length;
      L[f.name] = { calls: calls.length, declared: n, rate: calls.length ? +((100 * n) / calls.length).toFixed(1) : null };
    }
    out[lang] = L;
  }
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [path] = process.argv.slice(2);
  const flag = (k: string) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : undefined; };
  const tag = flag("--tag");
  const runs = readFileSync(path, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Run).filter((r) => r.extra?.ml && (!tag || r.tag === tag));
  const s = declareSummary(runs);
  const out = flag("--out") ?? join(DIR, "results", `declare-${tag ?? "all"}.json`);
  writeFileSync(out, JSON.stringify({ tag, runs: runs.length, langs: s }, null, 1) + "\n");
  console.log(`| 写法 | ${FIELDS.map((f) => f.name).join(" | ")} |`);
  console.log(`|---|${FIELDS.map(() => "---").join("|")}|`);
  for (const [lang, L] of Object.entries(s)) console.log(`| ${lang} | ${FIELDS.map((f) => (L[f.name].calls ? `${L[f.name].rate}%（${L[f.name].declared}/${L[f.name].calls}）` : "—")).join(" | ")} |`);
}
