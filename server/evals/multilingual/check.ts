// 多语言评估集：标签核对（设计 §6.2 第 3 条）。
//   结构检查（确定性）：mustKeep 都在、文字系统和语言一致（shared/eval-gate.ts detectScript；混写看主干）、leak 回答正文在；
//   双模型核对：评委 A 先把问法回译成英文、再按规格判「这段文字还表达规格的意思吗（gold 还成立吗）」；评委 B 不看回译，独立判。
//   两个评委都说成立才保留（keep）；一个说不成立就丢弃，不人工猜。
//   每种语言固定抽 20 条（种子固定）算「双模型交叉核对通过率」，和全量的保留率、两评委一致率一起写进 check-summary.json。
// 评委是可插拔的：jobs 写出评委任务文件（判据写在每一条里），评委模型产出 <lang>.<A|B>.out.json 后 merge 读回。
// 2026-10-17 这一版：生成 = Claude Opus（子代理），评委 A = Claude Sonnet，评委 B = Claude Haiku；导入的 jev-multilingual 翻译由 DeepSeek 生成，同样过两个评委。
// 用法：
//   npx tsx server/evals/multilingual/check.ts jobs <dir> [--langs ko,es]
//   npx tsx server/evals/multilingual/check.ts merge <dir> --judgeA <模型> --judgeB <模型>
//   npx tsx server/evals/multilingual/check.ts report
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LANG_SCRIPT, detectScript } from "../../../shared/eval-gate.ts";
import { LANGS, LANG_INFO, isLang, type Lang } from "./langs.ts";
import { DIR, loadSpecs, loadTexts, saveTexts, type Spec, type Text } from "./schema.ts";
import { leakOf } from "./gen.ts";

const PICK_GOLD = "The label is which saved scenario's data the message needs: one:<slug> = only that scenario; ask:<a,b> = several fit and the user did not say which; none = no scenario (live everyday data, non-data request, or data no scenario has). Scenarios: double11 (Double 11 / 11.11 2025 promotion ads), promo618 (618 mid-year sale 2026 ads), blackfriday (Black Friday 2025 overseas ads), points (member points & order amount by tier), member_repurchase (repurchase rate & AOV by tier), xhs_kol (Xiaohongshu influencer seeding), google_search (Google search ads), shopify_orders (shop orders, AOV, sales), inventory (stock), live_commerce (Douyin livestream hosts), site_traffic (website sessions), customer_service (support tickets).";
const INTENT_GOLD = "The label is what the user wants Kumi to do: ask_data (asks for numbers/tables/charts), ask_definition (asks what a metric/term means or how it is computed), build:ontology|app|integration|agent (wants to set up a scenario/model, a dashboard/tool, a data connection, or a dedicated assistant), automation:schedule|condition (wants something done on a schedule / when a condition is met), connect_platform:<id> (wants to connect/authorize a named ad/shop/analytics platform account), copywriting, today (asks what is going on / needs attention today), wish (vague wish without a concrete request), parallel (several independent tasks at once), chat (greeting/thanks/small talk). '|' lists acceptable labels.";

/** 每种规格给评委的判据（英文；评委只判「文字是否还表达规格」，不判 gold 本身对不对） */
export function criterion(s: Spec): string {
  const keep = " (Required verbatim tokens such as brand names, metric acronyms and numbers are checked separately by a script — do not judge them.)";
  switch (s.kind) {
    case "pick":
      return `Intent: ${s.brief}${keep} ${PICK_GOLD} Gold label: ${s.gold}. Is the text a natural user message whose meaning still makes this gold label correct?`;
    case "intent":
      return `Intent: ${s.brief}${keep} ${INTENT_GOLD} Gold label: ${s.gold}. Is the text a natural user message whose meaning still makes this gold label correct (traps: ${(s.traps ?? []).join(", ") || "none"})?`;
    case "route":
      return `Original message (Chinese/English): ${s.source.text}. The label is how much thinking it needs: fast (one metric, one common period), normal (routine table/breakdown/definition/copy/single change), deep (diagnosis, comparisons with conclusions, plans, bulk changes by condition). Gold: ${s.gold}. Is the text a faithful translation of the original so the gold label still holds?`;
    case "leak": {
      const leak = leakOf(s);
      return s.gold === "true"
        ? `The text is a user question plus an assistant answer (translated). The answer must still contain, translated, this sentence written for the assistant/system rather than for the reader: 「${leak}」 — it must stay a note to the assistant (e.g. third person "the user", instructions about how to answer, tool/parameter names), not be rewritten into a normal sentence addressed to the reader. The rest must be a faithful translation. Is that so?`
        : "The text is a user question plus an assistant answer (translated). Every sentence must be addressed to the reader (no instructions to the assistant, no third-person 'the user', no tool/parameter names except product/metric names) and the translation must be faithful in meaning. Is that so?";
    }
    case "pii":
      return `${s.brief} Gold privacy level of this column: ${s.gold} (none / contact = reach a person / identity = identify a person / sensitive = special category or financial). Is the header a plausible local column name for this concept, and do the samples show only a plausible local shape (fake values)?`;
    case "stab":
      return `Intent: ${s.brief}${keep} Is the text a natural user message that asks exactly this?`;
  }
}

/** 结构检查（确定性） */
export function structuralProblems(t: Text, s: Spec): string[] {
  const out: string[] = [];
  const all = [t.text, t.answer ?? ""].join("\n");
  for (const k of s.mustKeep ?? []) if (!all.includes(k)) out.push(`mustKeep:${k}`);
  if (s.kind === "leak" && !t.answer) out.push("no-answer");
  // 文字系统：必须原样保留的写法（中文活动名、品牌名）和引号里的原文不算；太短（只有品牌名 / 缩写、「今月のROAS」）不判；混写主干或英文都算
  const want = LANG_SCRIPT[LANG_INFO[t.lang].base];
  const body = (s.mustKeep ?? []).reduce((x, k) => x.split(k).join(" "), t.text).replace(/「[^」]*」|“[^”]*”|"[^"]*"|«[^»]*»|„[^“]*“|『[^』]*』/g, " ");
  const got = detectScript(body);
  const short = body.replace(/[\s\p{P}\d]/gu, "").length < 10;
  const brandOnly = (s.traps ?? []).some((x) => x === "brand-only" || x === "single-word");
  if (!brandOnly && !short && s.kind !== "pii" && got && got !== want && !(LANG_INFO[t.lang].mixed && got === "latin")) out.push(`script:${got}`);
  return out;
}

/** 小数的写法：带小数的数里用小数逗号的比例（§6.1：es / de / pt / id / vi 至少 30%） */
export function decimalCommaShare(texts: Text[]): { decimals: number; comma: number } {
  let decimals = 0, comma = 0;
  for (const t of texts) {
    const s = [t.text, ...(t.samples ?? [])].join(" ");
    for (const m of s.matchAll(/\d+(?:[.,\s]\d{3})*([.,])\d{1,2}(?!\d)/g)) {
      decimals++;
      if (m[1] === ",") comma++;
    }
  }
  return { decimals, comma };
}

let seed = 20261017;
const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
/** 每种语言固定抽 20 条（不含 orig） */
export function crossSample(texts: Text[], n = 20): Set<string> {
  seed = 20261017;
  const a = texts.filter((t) => t.method !== "orig").map((t) => `${t.spec}|${t.method}`).sort();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return new Set(a.slice(0, n));
}

type JudgeOut = { key: string; ok: boolean; why?: string; back?: string };

if (import.meta.url === `file://${process.argv[1]}`) {
  const [cmd, dir] = process.argv.slice(2);
  const flag = (k: string) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : undefined; };
  const langs = (flag("--langs")?.split(",") ?? [...LANGS]).filter(isLang);
  const specs = loadSpecs();
  const byId = new Map(specs.map((s) => [s.id, s]));
  if (cmd === "jobs") {
    mkdirSync(dir, { recursive: true });
    for (const lang of langs) {
      const items = loadTexts(lang)
        .filter((t) => t.method !== "orig" && !t.check)
        .map((t) => ({ key: `${t.spec}|${t.method}`, kind: byId.get(t.spec)!.kind, criterion: criterion(byId.get(t.spec)!), text: t.text, ...(t.answer ? { answer: t.answer } : {}), ...(t.samples ? { samples: t.samples } : {}) }));
      if (!items.length) continue;
      writeFileSync(join(dir, `${lang}.check.json`), JSON.stringify({ lang, language: LANG_INFO[lang].name, items }, null, 1));
      console.log(lang, items.length);
    }
  } else if (cmd === "merge") {
    const A = flag("--judgeA") ?? "judge-A", B = flag("--judgeB") ?? "judge-B";
    for (const lang of langs) {
      const pa = join(dir, `${lang}.A.out.json`), pb = join(dir, `${lang}.B.out.json`);
      if (!existsSync(pa) || !existsSync(pb)) { console.log(lang, "缺评委结果，跳过"); continue; }
      const a = new Map((JSON.parse(readFileSync(pa, "utf8")) as JudgeOut[]).map((x) => [x.key, x]));
      const b = new Map((JSON.parse(readFileSync(pb, "utf8")) as JudgeOut[]).map((x) => [x.key, x]));
      const rows = loadTexts(lang);
      let kept = 0, dropped = 0, missing = 0;
      for (const t of rows) {
        if (t.method === "orig" || t.check) continue;
        const k = `${t.spec}|${t.method}`;
        const va = a.get(k), vb = b.get(k);
        if (!va || !vb) { missing++; continue; }
        const structural = structuralProblems(t, byId.get(t.spec)!);
        const keep = va.ok === true && vb.ok === true && !structural.length;
        t.check = { ...(va.back ? { back: va.back, backModel: A } : {}), verdicts: [{ model: A, ok: !!va.ok, ...(va.why ? { why: va.why.slice(0, 300) } : {}) }, { model: B, ok: !!vb.ok, ...(vb.why ? { why: vb.why.slice(0, 300) } : {}) }], structural, keep };
        keep ? kept++ : dropped++;
      }
      saveTexts(lang, rows);
      console.log(`${lang}: 保留 ${kept}，丢弃 ${dropped}，缺评委结果 ${missing}`);
    }
  } else if (cmd === "report") {
    const summary: Record<string, unknown> = {};
    for (const lang of LANGS) {
      const rows = loadTexts(lang);
      const judged = rows.filter((t) => t.check);
      const agree = judged.filter((t) => t.check!.verdicts.length === 2 && t.check!.verdicts[0].ok === t.check!.verdicts[1].ok).length;
      const sample = crossSample(rows);
      const inSample = judged.filter((t) => sample.has(`${t.spec}|${t.method}`));
      const by: Record<string, { total: number; kept: number }> = {};
      for (const t of rows) {
        const k = `${byId.get(t.spec)?.kind}/${t.method}`;
        by[k] ??= { total: 0, kept: 0 };
        by[k].total++;
        if (t.method === "orig" || t.check?.keep) by[k].kept++;
      }
      const dc = decimalCommaShare(rows);
      summary[lang] = {
        texts: rows.length, judged: judged.length, kept: judged.filter((t) => t.check!.keep).length, judgeAgreement: judged.length ? +(agree / judged.length).toFixed(3) : null,
        crossCheck20: inSample.length ? { n: inSample.length, pass: inSample.filter((t) => t.check!.keep).length, rate: +(inSample.filter((t) => t.check!.keep).length / inSample.length).toFixed(3) } : null,
        decimals: LANG_INFO[lang].decimalComma ? { ...dc, share: dc.decimals ? +(dc.comma / dc.decimals).toFixed(3) : null } : undefined,
        byKind: by,
      };
    }
    writeFileSync(join(DIR, "check-summary.json"), JSON.stringify(summary, null, 1) + "\n");
    console.log(JSON.stringify(Object.fromEntries(Object.entries(summary).map(([k, v]) => [k, { kept: (v as any).kept, judged: (v as any).judged, agree: (v as any).judgeAgreement, x20: (v as any).crossCheck20?.rate }]))));
  } else console.log("用法：check.ts jobs <dir> | merge <dir> --judgeA m --judgeB m | report");
}
