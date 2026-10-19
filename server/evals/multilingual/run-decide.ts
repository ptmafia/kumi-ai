// E-decide-*（设计 §6.3）：在多语言评估集上判「决策」的准确率，按语言 × 题型出表，并对照上线门槛。
//   rules：现在 main 上的确定性规则（离线、不花钱）——pick = keywordOntologyPick（rankCatalog + relevantScenarios），
//          intent = recognizePlatformNeed（先接后答）+ automationIntent（只覆盖 connect_platform / automation 两类），
//          route = recognizeFastQuestion（其余都按 normal，现在从不升档），leak = implementationLeaks，pii = piiByName；
//   jev：决策服务（typesafe/jev-1.14，经 OpenRouter）。Key 由运行的人放进环境变量 OPENROUTER_API_KEY（本脚本不读库、不解密、不打印）；
//        pick 的题目就是线上注册项那一份（ontologyPickKind：同一提示词、同一阈值、同一读法），候选带上线上同一提示词译好的英文写法
//        （从 results/pick-labels.json 的多语言叫法里取，gen-pick-en.ts；--cand orig 时照用原文，等于线上还没生成叫法的场景）；
//        pick 拿不准时交给主模型（--main-model，默认 ~deepseek/deepseek-flash-latest）：给它线上 handoffCandidates 列的候选（没有就给整个目录），算端到端正确率。
// 只用核对通过（keep）的文字和原文。结果写进 results/decide-<variant>.json（逐条）与 results/decide-summary.<variant>.json（汇总 + 门槛）。
// 用法：npx tsx server/evals/multilingual/run-decide.ts --variant rules [--langs ko,es] [--kinds pick,leak]
//       OPENROUTER_API_KEY=… npx tsx server/evals/multilingual/run-decide.ts --variant jev [--model typesafe/jev-1.14] [--cand en|orig] [--out jev.pick]
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ClassifierContext, ClassifierResult } from "@earendil-works/pi-ai";
import { keywordOntologyPick, readOntologyPick, NO_ONTOLOGY, type OntologyPick } from "../../engine/durable/classifier.ts";
import { recognizeFastQuestion } from "../../../shared/fast-answer.ts";
import { implementationLeaks } from "../../../shared/implementation-leak.ts";
import { recognizePlatformNeed } from "../../../shared/connect-first.ts";
import { automationIntent } from "../../../shared/automation-intent.ts";
import { piiByName } from "../../../shared/ontology/build/profile.ts";
import { LANGS, isLang, type Lang } from "./langs.ts";
import { DIR, loadSpecs, loadTexts, usable, type Spec, type Text } from "./schema.ts";
import { SCENARIOS, catalog, FAST_CATALOG } from "./catalog.ts";
import { INTENT_CLASSES, intentPrompt } from "../../engine/decide/kinds/intent.ts";
import { candidateLine, ontologyPickKind, ontologyPickPrompt, type PickCandidate } from "../../engine/decide/kinds/ontology-pick.ts";
import { handoffCandidates } from "../../ontology/ontology-pick.ts";
import { candidateEn } from "../../ontology/candidate-en.ts";
import type { OntologyLabels } from "../../../shared/ontology/name-labels.ts";
import { rankCatalog, relevantScenarios } from "../../ontology/summary.ts";
import { existsSync, readFileSync } from "node:fs";
import { routePrompt } from "../../engine/decide/kinds/route.ts";
import { leakPrompt } from "../../engine/decide/kinds/leak.ts";

export const RESULTS = join(DIR, "results");
const pct = (n: number, d: number) => (d ? +((100 * n) / d).toFixed(1) : null);

// ---------------------------------------------------------------- 判分（与 jev-multilingual 一致）

const alts = (gold: string) => gold.split("|");
type PickAlt = { kind: "one"; slug: string } | { kind: "ask"; slugs: string[] } | { kind: "none" };
const pickAlts = (gold: string): PickAlt[] => alts(gold).map((a) => (a === "none" ? { kind: "none" } : a.startsWith("one:") ? { kind: "one", slug: a.slice(4) } : { kind: "ask", slugs: a.slice(4).split(",") }));
export function pickCorrect(d: OntologyPick | null, gold: string): boolean {
  if (!d) return false;
  return pickAlts(gold).some((a) => {
    if (d.kind !== a.kind) return false;
    if (a.kind === "one") return (d as { slug: string }).slug === a.slug;
    if (a.kind === "ask") { const got = (d as { slugs: string[] }).slugs; return a.slugs.every((s) => got.includes(s)) && got.length - a.slugs.length <= 1; }
    return true;
  });
}
/** 选错 = 给了 one:X 而 X 不在任何可接受答案里（R9：选错比不选更糟） */
export const pickWrong = (d: OntologyPick | null, gold: string) => !!d && d.kind === "one" && !pickAlts(gold).some((a) => a.kind === "one" && a.slug === d.slug);
/** intent：类别相等，或 gold 是 connect_platform:<id> 时平台也要相等 */
export const intentCorrect = (pred: string | null, gold: string) => !!pred && alts(gold).includes(pred);

// ---------------------------------------------------------------- 规则（main 现状）

export function ruleDecision(s: Spec, t: Text): string | null {
  switch (s.kind) {
    case "pick": {
      const d = keywordOntologyPick(catalog(), t.text);
      return d.kind === "none" ? "none" : d.kind === "one" ? `one:${d.slug}` : `ask:${d.slugs.join(",")}`;
    }
    case "intent": {
      const p = recognizePlatformNeed(t.text);
      if (p) return `connect_platform:${p}`;
      const a = automationIntent(t.text);
      return a ? `automation:${a}` : null; // 其余类别 main 上没有规则：记「没判」
    }
    case "route":
      return recognizeFastQuestion(t.text, FAST_CATALOG).ok ? "fast" : "normal";
    case "leak":
      return implementationLeaks(t.answer ?? "", { question: t.text }).length > 0 ? "true" : "false";
    case "pii": {
      const g = piiByName(t.text);
      return g ? (g.level === "personal" ? "identity" : g.level) : "none";
    }
    default:
      return null;
  }
}
const parsePick = (v: string | null): OntologyPick | null => (!v ? null : v === "none" ? { kind: "none" } : v.startsWith("one:") ? { kind: "one", slug: v.slice(4) } : { kind: "ask", slugs: v.slice(4).split(",") });

// ---------------------------------------------------------------- 决策服务（Jev）的问题

const PICK_LABELS_FILE = join(DIR, "results", "pick-labels.json");
/**
 * 评估目录的候选（线上 toPickCandidate 的形状）；en：带上英文写法——从每个场景那一版的多语言叫法里取（results/pick-labels.json，gen-pick-en.ts 按线上同一提示词生成；
 * 读法同线上 server/ontology/candidate-en.ts）
 */
export function pickCandidatesFor(en: boolean): PickCandidate[] {
  const labels: Record<string, OntologyLabels> = en && existsSync(PICK_LABELS_FILE) ? (JSON.parse(readFileSync(PICK_LABELS_FILE, "utf8")) as { items: Record<string, OntologyLabels> }).items : {};
  return catalog().map((e) => {
    const tr = labels[e.slug] ? candidateEn("", { terms: e.terms, labels: labels[e.slug] }) : undefined;
    return { slug: e.slug, title: e.title, description: e.description, terms: e.terms, ...(tr ? { en: tr } : {}) };
  });
}
let PICK_CANDS = pickCandidatesFor(true);
/** --cand orig：候选照用原文 */
export function usePickCandidates(en: boolean): void {
  PICK_CANDS = pickCandidatesFor(en);
}
// intent / route / leak 的问题就是决策服务注册项里的那一份（server/engine/decide/kinds/*.ts），评估与线上同一写法
export { INTENT_CLASSES };
export function jevContext(s: Spec, t: Text): ClassifierContext {
  switch (s.kind) {
    case "pick":
      return ontologyPickPrompt(t.text, PICK_CANDS);
    case "intent":
      return intentPrompt(t.text);
    case "route":
      return routePrompt(t.text);
    case "leak":
      return leakPrompt(t.text, t.answer ?? "");
    case "pii":
      return { state: { column: t.text, sampleShapes: (t.samples ?? []).join(" | ") }, questions: { pii: { type: "choice", instructions: "A spreadsheet column (header in any language, plus the shape of a few values) is being imported. How private is it?", criteria: { none: "Not about an individual person (orders, products, money, campaigns, dates, categories)", contact: "Lets someone reach a person: phone, email, address, postal code, messaging ID", identity: "Identifies a person: name, national/tax ID, passport, birth date, username, IP", sensitive: "Special category or financial: health, religion, ethnicity, sexual orientation, politics, disability, criminal record, biometrics, bank or card numbers" } } } };
    default:
      throw new Error(`没有 Jev 问题：${s.kind}`);
  }
}
export function readJev(s: Spec, r: ClassifierResult): { pred: string | null; p: number; probs?: Record<string, number> } {
  const a = r.stopReason === "stop" ? (r.answers as Record<string, any>) : {};
  if (s.kind === "pick") {
    // 线上同一读法（注册项的 read：阈值、几个都可能、「都不相关」）
    const d = r.stopReason === "stop" ? (ontologyPickKind.read(r, { message: "", candidates: PICK_CANDS })?.value ?? null) : null;
    const all = (a.ontology?.probabilities ?? {}) as Record<string, number>;
    const top = Math.max(0, ...Object.values(all));
    const probs = Object.fromEntries(Object.entries(all).filter(([, p]) => p >= 0.03).sort((x, y) => y[1] - x[1]).map(([k, p]) => [k, +p.toFixed(3)]));
    return { pred: d ? (d.kind === "none" ? "none" : d.kind === "one" ? `one:${d.slug}` : `ask:${d.slugs.join(",")}`) : null, p: top, probs };
  }
  if (s.kind === "leak") { const p = a.problem?.probability ?? 0; return { pred: p >= 0.5 ? "true" : "false", p }; }
  const q = a[s.kind];
  return { pred: q?.choice ?? null, p: q?.probabilities?.[q?.choice] ?? 0 };
}

export async function jevCall(ctx: ClassifierContext, model: string, key: string): Promise<{ r: ClassifierResult; ms: number; usd: number }> {
  const { classify } = await import("@earendil-works/pi-ai/api/typesafe-system-one");
  const m = { type: "classifier", id: model, name: model, api: "typesafe-system-one", provider: "openrouter", baseUrl: "https://openrouter.ai/api/v1", input: ["text"], cost: { input: 0.042, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 32000 } as never;
  for (let attempt = 0; ; attempt++) {
    const t0 = performance.now();
    const r = (await classify(m, ctx, { apiKey: key, maxRetries: 0, timeoutMs: 10000 } as never)) as ClassifierResult;
    const err = r.errorMessage ?? "";
    // i18n-ignore：上游报错码（结构：没命中就不重试，直接记为失败）
    if (r.stopReason === "stop" || attempt >= 5 || !/429|rate|quota|credit|402|5\d\d|timed out/i.test(err)) return { r, ms: performance.now() - t0, usd: r.usage?.cost.total ?? 0 };
    await new Promise((x) => setTimeout(x, 60_000)); // 撞额度：约 1 分钟后再试
  }
}

/**
 * pick 拿不准时交给主模型从候选里选（端到端：拿不准交给主模型后是否选对）。候选同线上：handoffCandidates（判断给的概率 ≥ 0.1 的、再补关键词命中的，最多 4 个）；
 * 一个都没有时线上不列（模型看系统提示词里的整个目录），这里给整个目录。
 */
export async function mainModelPick(text: string, model: string, key: string, probs?: Record<string, number>): Promise<{ pred: string | null; usd: number }> {
  const entries = catalog().map((e) => ({ ...e, score: 0 }));
  const keyword = relevantScenarios(rankCatalog(catalog(), { userText: text }));
  const handoff = handoffCandidates(probs ? { probs } : undefined, entries, keyword);
  const shown = handoff.length ? PICK_CANDS.filter((c) => handoff.some((h) => h.slug === c.slug)) : PICK_CANDS;
  const list = [...shown.map((c) => `${c.slug}: ${candidateLine(c)}`), `none: no scenario fits; questions about today / last week / this month and other recent periods use the shared live data`].join("\n");
  const body = { model, temperature: 0, max_tokens: 60, usage: { include: true }, messages: [{ role: "system", content: `Pick the saved scenario whose data the user's message needs. Candidates:\n${list}\nAnswer with exactly one line: one:<slug>, ask:<slug>,<slug> (several fit and the user did not say which), or none.` }, { role: "user", content: text }] };
  for (let attempt = 0; ; attempt++) {
    const res = await fetch("https://openrouter.ai/api/v1/chat/completions", { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = (await res.json().catch(() => ({}))) as any;
    if (res.ok) {
      const line = String(j?.choices?.[0]?.message?.content ?? "").trim().split("\n")[0].replace(/\s+/g, "");
      return { pred: /^(one:\w+|ask:[\w,]+|none)$/.test(line) ? line : null, usd: Number(j?.usage?.cost ?? 0) };
    }
    if (attempt >= 5) return { pred: null, usd: 0 };
    await new Promise((x) => setTimeout(x, res.status === 429 || res.status >= 500 ? 60_000 : 2000));
  }
}

// ---------------------------------------------------------------- 汇总与门槛

export type Row = { lang: Lang; spec: string; kind: Spec["kind"]; method: Text["method"]; gold: string; pred: string | null; ok: boolean; p?: number; ms?: number; e2e?: boolean; probs?: Record<string, number> };

/** 每种语言 × 题型的统计，加上 §6.3 的门槛（rules 变体也算一遍，作为「现在离门槛多远」） */
export function summarize(rows: Row[]) {
  const out: Record<string, Record<string, unknown>> = {};
  const zhPick = rows.filter((r) => r.kind === "pick" && r.method === "orig");
  const origAcc = zhPick.length ? zhPick.filter((r) => r.ok).length / zhPick.length : null;
  for (const lang of LANGS) {
    const L: Record<string, unknown> = {};
    for (const kind of ["pick", "intent", "route", "leak", "pii"] as const) {
      const rs = rows.filter((r) => r.lang === lang && r.kind === kind);
      if (!rs.length) continue;
      const o: Record<string, unknown> = { n: rs.length, acc: pct(rs.filter((r) => r.ok).length, rs.length), undecided: rs.filter((r) => r.pred === null).length };
      if (kind === "pick") {
        const wrong = rs.filter((r) => pickWrong(parsePick(r.pred), r.gold)).length;
        const e2e = rs.some((r) => r.e2e !== undefined) ? pct(rs.filter((r) => (r.pred === null ? r.e2e : r.ok)).length, rs.length) : null;
        const acc = rs.filter((r) => r.ok).length / rs.length;
        Object.assign(o, { wrong, e2e, gate: { acc70: acc >= 0.7, dropVsOrig10: origAcc === null || acc >= origAcc - 0.1, wrongLe2: wrong <= 2, e2e85: e2e === null ? null : e2e >= 85 } });
      }
      if (kind === "intent") {
        const classes = [...new Set(rs.map((r) => r.pred).filter((x): x is string => !!x))];
        const prec: Record<string, number | null> = {};
        for (const c of classes) {
          const predC = rs.filter((r) => r.pred === c);
          prec[c] = pct(predC.filter((r) => alts(r.gold).includes(c) || (c.startsWith("connect_platform") && alts(r.gold).includes(c))).length, predC.length);
        }
        const cp = rs.filter((r) => r.pred?.startsWith("connect_platform"));
        const cpPrec = cp.length ? cp.filter((r) => r.ok).length / cp.length : null;
        const other = Object.entries(prec).filter(([c]) => !c.startsWith("connect_platform"));
        Object.assign(o, { precision: prec, gate: { connectPrecision98: cpPrec === null ? null : cpPrec >= 0.98, otherPrecision90: other.length ? other.every(([, v]) => (v ?? 0) >= 90) : null } });
      }
      if (kind === "leak") {
        const clean = rs.filter((r) => r.gold === "false");
        const fp = clean.filter((r) => r.pred === "true").length;
        const pos = rs.filter((r) => r.gold === "true");
        Object.assign(o, { recall: pct(pos.filter((r) => r.pred === "true").length, pos.length), cleanFalsePositives: fp, gate: { acc89: rs.filter((r) => r.ok).length / rs.length >= 0.89, fpLe2: fp <= 2 } });
      }
      if (kind === "pii") {
        const pos = rs.filter((r) => r.gold !== "none");
        const recall = pos.filter((r) => r.pred && r.pred !== "none").length / (pos.length || 1);
        Object.assign(o, { recallAnyPii: pct(pos.filter((r) => r.pred && r.pred !== "none").length, pos.length), falsePositives: rs.filter((r) => r.gold === "none" && r.pred && r.pred !== "none").length, gate: { recall95: recall >= 0.95 } });
      }
      L[kind] = o;
    }
    out[lang] = L;
  }
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const flag = (k: string) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : undefined; };
  const variant = flag("--variant") ?? "rules";
  const langs = (flag("--langs")?.split(",") ?? [...LANGS]).filter(isLang);
  const kinds = flag("--kinds")?.split(",") ?? ["pick", "intent", "route", "leak", "pii"];
  const cand = flag("--cand") ?? "en";
  usePickCandidates(cand !== "orig");
  const out = flag("--out") ?? variant;
  const specs = new Map(loadSpecs().map((s) => [s.id, s]));
  const items = langs.flatMap((lang) => loadTexts(lang).filter((t) => usable(t) || (process.argv.includes("--unchecked") && !t.check)).map((t) => ({ t, s: specs.get(t.spec)! })).filter(({ s }) => s && kinds.includes(s.kind)));
  const rows: Row[] = [];
  let usd = 0;
  if (variant === "rules") {
    for (const { t, s } of items) {
      const pred = ruleDecision(s, t);
      const ok = s.kind === "pick" ? pickCorrect(parsePick(pred), s.gold) : s.kind === "intent" ? intentCorrect(pred, s.gold) : s.kind === "pii" ? !!pred && alts(s.gold).includes(pred) : pred === s.gold;
      rows.push({ lang: t.lang, spec: s.id, kind: s.kind, method: t.method, gold: s.gold, pred, ok });
    }
  } else if (variant.startsWith("jev")) {
    const key = process.env.OPENROUTER_API_KEY;
    if (!key) throw new Error("要在环境变量 OPENROUTER_API_KEY 里放评估用的 OpenRouter Key（本脚本不读库、不解密）");
    const model = flag("--model") ?? "typesafe/jev-1.14";
    const mainModel = flag("--main-model") ?? "~deepseek/deepseek-flash-latest";
    let i = 0;
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (i < items.length) {
        const { t, s } = items[i++];
        const { r, ms, usd: u } = await jevCall(jevContext(s, t), model, key);
        usd += u;
        const { pred, p, probs } = readJev(s, r);
        const ok = s.kind === "pick" ? pickCorrect(parsePick(pred), s.gold) : s.kind === "intent" ? intentCorrect(pred, s.gold) : s.kind === "pii" ? !!pred && alts(s.gold).includes(pred) : pred === s.gold;
        const row: Row = { lang: t.lang, spec: s.id, kind: s.kind, method: t.method, gold: s.gold, pred, ok, p: +p.toFixed(3), ms: Math.round(ms), ...(probs ? { probs } : {}) };
        if (s.kind === "pick" && pred === null) { const m = await mainModelPick(t.text, mainModel, key, probs); usd += m.usd; row.e2e = pickCorrect(parsePick(m.pred), s.gold); }
        rows.push(row);
      }
    }));
  } else throw new Error("--variant rules | jev");
  mkdirSync(RESULTS, { recursive: true });
  rows.sort((a, b) => a.lang.localeCompare(b.lang) || a.spec.localeCompare(b.spec) || a.method.localeCompare(b.method));
  writeFileSync(join(RESULTS, `decide-${out}.jsonl`), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  const summary = summarize(rows);
  writeFileSync(join(RESULTS, `decide-summary.${out}.json`), JSON.stringify({ variant, cand, when: new Date().toISOString(), n: rows.length, usd: +usd.toFixed(4), langs: summary }, null, 1) + "\n");
  for (const lang of langs) {
    const L = summary[lang] as Record<string, any>;
    console.log([lang.padEnd(6), ...Object.entries(L).map(([k, v]) => `${k} ${v.acc}%${k === "pick" ? ` w${v.wrong}` : ""}`)].join(" | "));
  }
  console.log(`rows=${rows.length} usd=${usd.toFixed(4)}`);
}
