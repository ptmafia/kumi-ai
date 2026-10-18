// 合问 vs 分开问（设计 §3.4 共同约束 1、计划 WP1）：决策服务把提交时的三道题（ontology_pick、intent、route）合成一次 Jev 请求，
// 合问的准确率必须在多语言评估集上不低于分开问，否则改成并行的几次请求。顺带对照 pii_columns 一张表合问（每列一道题）与逐列问。
//
// 方法：每条 pick / intent / route 文本各问两次——分开（只有这道题，和 run-decide.ts 的 jev 变体同一写法）、合问（三道题一起，题目与线上
// server/engine/decide/ 的注册项同一写法：12 个候选场景 + 19 类意图 + 3 档 route）；两次背靠背、先后随机，判分同 run-decide.ts（取最高选项 / pick 按阈值）。
// pii：每种语言的列按顺序 6 列一张表，逐列问（run-decide 的写法）vs 一张表问一次（piiColumnsPrompt）。
// 只用核对通过（keep）的文字和原文。结果：results/merge-jev.jsonl（逐条）与 results/merge-summary.json（每种语言 × 题：两种问法的准确率、选错、时延）。
// Key：放进环境变量 OPENROUTER_API_KEY（用 with-backup-key.ts 从 3008 库只读副本里进程内解出；本脚本不读库、不打印）。
// 用法：DATA_DIR=<副本目录> npx tsx server/evals/multilingual/with-backup-key.ts server/evals/multilingual/run-merge.ts [--langs ko,es] [--kinds pick,intent,route,pii] [--tag r2]
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ClassifierContext, ClassifierResult } from "@earendil-works/pi-ai";
import { LANGS, isLang, type Lang } from "./langs.ts";
import { loadSpecs, loadTexts, usable, type Spec, type Text } from "./schema.ts";
import { catalog } from "./catalog.ts";
import { RESULTS, jevContext, readJev, pickCorrect, pickWrong, intentCorrect, pickCandidatesFor } from "./run-decide.ts";
import { ontologyPickPrompt } from "../../engine/decide/kinds/ontology-pick.ts";
import { intentPrompt } from "../../engine/decide/kinds/intent.ts";
import { routePrompt } from "../../engine/decide/kinds/route.ts";
import { piiColumnsPrompt } from "../../engine/decide/kinds/pii-columns.ts";
import { answersFor, groupRequests } from "../../engine/decide/request.ts";
import type { OntologyPick } from "../../engine/durable/classifier.ts";

const MODEL = "typesafe/jev-1.14";
const TABLE = 6;

async function call(ctx: ClassifierContext, key: string): Promise<{ r: ClassifierResult; ms: number; usd: number; tokens: number }> {
  const { classify } = await import("@earendil-works/pi-ai/api/typesafe-system-one");
  const m = { type: "classifier", id: MODEL, name: MODEL, api: "typesafe-system-one", provider: "openrouter", baseUrl: "https://openrouter.ai/api/v1", input: ["text"], cost: { input: 0.042, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 32000 } as never;
  for (let attempt = 0; ; attempt++) {
    const t0 = performance.now();
    const r = (await classify(m, ctx, { apiKey: key, maxRetries: 0, timeoutMs: 10000 } as never)) as ClassifierResult;
    const err = r.errorMessage ?? "";
    // i18n-ignore：上游报错码（结构：没命中就不重试，直接记为失败）
    if (r.stopReason === "stop" || attempt >= 5 || !/429|rate|quota|credit|402|5\d\d|timed out/i.test(err)) return { r, ms: performance.now() - t0, usd: r.usage?.cost.total ?? 0, tokens: r.usage?.input ?? 0 };
    await new Promise((x) => setTimeout(x, 60_000)); // 撞额度：约 1 分钟后再试
  }
}

// 候选与线上同形：带上发布后生成的英文写法（WP16，results/pick-candidates-en.json）
const candidates = pickCandidatesFor(true);
/** 线上合问的写法：三道题问同一句话 */
export function mergedContext(text: string): ClassifierContext {
  const groups = groupRequests(
    [
      { kind: "ontology_pick", ctx: ontologyPickPrompt(text, candidates) },
      { kind: "intent", ctx: intentPrompt(text) },
      { kind: "route", ctx: routePrompt(text) },
    ],
    { merge: true },
  );
  if (groups.length !== 1) throw new Error("三道题没能合成一个请求");
  return groups[0].ctx;
}
const KEY_OF: Record<string, string> = { pick: "ontology", intent: "intent", route: "route" };
const parsePick = (v: string | null): OntologyPick | null => (!v ? null : v === "none" ? { kind: "none" } : v.startsWith("one:") ? { kind: "one", slug: v.slice(4) } : { kind: "ask", slugs: v.slice(4).split(",") });
const score = (s: Spec, pred: string | null) => (s.kind === "pick" ? pickCorrect(parsePick(pred), s.gold) : s.kind === "intent" ? intentCorrect(pred, s.gold) : s.kind === "pii" ? !!pred && s.gold.split("|").includes(pred) : pred === s.gold);

export type MergeRow = { lang: Lang; spec: string; kind: Spec["kind"]; method: Text["method"]; gold: string; sep: string | null; merged: string | null; sepOk: boolean; mergedOk: boolean; sepMs: number; mergedMs: number; sepTokens: number; mergedTokens: number };

const pctl = (xs: number[], q: number) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor(q * s.length))]);
};
const pct = (n: number, d: number) => (d ? +((100 * n) / d).toFixed(1) : null);

export function summarizeMerge(rows: MergeRow[]) {
  const out: Record<string, Record<string, unknown>> = {};
  const one = (rs: MergeRow[], kind: string) => {
    const o: Record<string, unknown> = {
      n: rs.length,
      sepAcc: pct(rs.filter((r) => r.sepOk).length, rs.length),
      mergedAcc: pct(rs.filter((r) => r.mergedOk).length, rs.length),
      onlySepOk: rs.filter((r) => r.sepOk && !r.mergedOk).length,
      onlyMergedOk: rs.filter((r) => !r.sepOk && r.mergedOk).length,
      sepMsP50: pctl(rs.map((r) => r.sepMs), 0.5),
      sepMsP90: pctl(rs.map((r) => r.sepMs), 0.9),
      mergedMsP50: pctl(rs.map((r) => r.mergedMs), 0.5),
      mergedMsP90: pctl(rs.map((r) => r.mergedMs), 0.9),
      sepTokens: pctl(rs.map((r) => r.sepTokens), 0.5),
      mergedTokens: pctl(rs.map((r) => r.mergedTokens), 0.5),
    };
    if (kind === "pick") Object.assign(o, { sepWrong: rs.filter((r) => pickWrong(parsePick(r.sep), r.gold)).length, mergedWrong: rs.filter((r) => pickWrong(parsePick(r.merged), r.gold)).length, sepUndecided: rs.filter((r) => r.sep === null).length, mergedUndecided: rs.filter((r) => r.merged === null).length });
    return o;
  };
  for (const lang of [...LANGS, "all"]) {
    const L: Record<string, unknown> = {};
    for (const kind of ["pick", "intent", "route", "pii"]) {
      const rs = rows.filter((r) => (lang === "all" || r.lang === lang) && r.kind === kind);
      if (rs.length) L[kind] = one(rs, kind);
    }
    out[lang] = L;
  }
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const flag = (k: string) => {
    const i = process.argv.indexOf(k);
    return i >= 0 ? process.argv[i + 1] : undefined;
  };
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) throw new Error("要在环境变量 OPENROUTER_API_KEY 里放评估用的 OpenRouter Key（用 with-backup-key.ts）");
  const langs = (flag("--langs")?.split(",") ?? [...LANGS]).filter(isLang);
  const kinds = flag("--kinds")?.split(",") ?? ["pick", "intent", "route", "pii"];
  // 重跑一轮（同一写法，看两次之间的波动）时用 --tag r2：结果写 merge-jev.r2.jsonl / merge-summary.r2.json
  const tag = flag("--tag") ? `.${flag("--tag")}` : "";
  const specs = new Map(loadSpecs().map((s) => [s.id, s]));
  // 一致性：分开问的写法就是 run-decide 的 jev 变体；pick 的分开写法也必须和线上注册项相同
  type Job = () => Promise<MergeRow[]>;
  const jobs: Job[] = [];
  let usd = 0;
  for (const lang of langs) {
    const items = loadTexts(lang)
      .filter(usable)
      .map((t) => ({ t, s: specs.get(t.spec)! }))
      .filter(({ s }) => s && kinds.includes(s.kind));
    for (const { t, s } of items.filter(({ s }) => s.kind !== "pii")) {
      const sepCtx = jevContext(s, t);
      if (s.kind === "pick" && JSON.stringify(sepCtx) !== JSON.stringify(ontologyPickPrompt(t.text, candidates))) throw new Error("评估的 pick 写法和线上注册项不一致");
      jobs.push(async () => {
        const order = Math.random() < 0.5;
        const a = order ? await call(sepCtx, key) : null;
        const m = await call(mergedContext(t.text), key);
        const b = a ?? (await call(sepCtx, key));
        usd += m.usd + b.usd;
        const sep = readJev(s, b.r).pred;
        const merged = readJev(s, answersFor(m.r, [KEY_OF[s.kind]])).pred;
        return [{ lang, spec: s.id, kind: s.kind, method: t.method, gold: s.gold, sep, merged, sepOk: score(s, sep), mergedOk: score(s, merged), sepMs: Math.round(b.ms), mergedMs: Math.round(m.ms), sepTokens: b.tokens, mergedTokens: m.tokens }];
      });
    }
    const pii = items.filter(({ s }) => s.kind === "pii");
    for (let i = 0; i < pii.length; i += TABLE) {
      const table = pii.slice(i, i + TABLE);
      jobs.push(async () => {
        const whole = await call(piiColumnsPrompt(table.map(({ t }) => ({ header: t.text, shapes: t.samples ?? [] }))), key);
        usd += whole.usd;
        const rows: MergeRow[] = [];
        for (const [j, { t, s }] of table.entries()) {
          const one = await call(jevContext(s, t), key);
          usd += one.usd;
          const sep = readJev(s, one.r).pred;
          const a = whole.r.stopReason === "stop" ? (whole.r.answers[`c${j}`] as { type?: string; choice?: string } | undefined) : undefined;
          const merged = a?.type === "choice" ? (a.choice ?? null) : null;
          rows.push({ lang, spec: s.id, kind: s.kind, method: t.method, gold: s.gold, sep, merged, sepOk: score(s, sep), mergedOk: score(s, merged), sepMs: Math.round(one.ms), mergedMs: Math.round(whole.ms), sepTokens: one.tokens, mergedTokens: whole.tokens });
        }
        return rows;
      });
    }
  }
  const rows: MergeRow[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (next < jobs.length) rows.push(...(await jobs[next++]()));
    }),
  );
  mkdirSync(RESULTS, { recursive: true });
  rows.sort((a, b) => a.lang.localeCompare(b.lang) || a.spec.localeCompare(b.spec) || a.method.localeCompare(b.method));
  writeFileSync(join(RESULTS, `merge-jev${tag}.jsonl`), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  const summary = summarizeMerge(rows);
  writeFileSync(join(RESULTS, `merge-summary${tag}.json`), JSON.stringify({ model: MODEL, when: new Date().toISOString(), n: rows.length, usd: +usd.toFixed(4), langs: summary }, null, 1) + "\n");
  for (const lang of [...langs, "all"]) {
    const L = summary[lang] as Record<string, any>;
    console.log([lang.padEnd(6), ...Object.entries(L).map(([k, v]) => `${k} ${v.sepAcc}→${v.mergedAcc}%`)].join(" | "));
  }
  console.log(`rows=${rows.length} usd=${usd.toFixed(4)}`);
}
