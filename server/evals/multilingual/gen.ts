// 多语言评估集：生成各语言文字（设计 §6.2）。生成器可插拔——本脚本只做确定性的部分：
//   jobs   按规格算出还缺哪些（规格 × 语言 × 方式），连同写作要求写成任务文件，交给生成模型（2026-10-17 这一版由 Claude 子代理按任务文件写）；
//   import 读回生成结果：还原占位符、核对必须原样保留的写法、写进 texts.<lang>.jsonl（固定顺序，提交进仓库；CI 不重新生成）；
//   legacy 导入 jev-multilingual 已有的翻译（DeepSeek，2026-10-17，docs/product-review/jev-multilingual/results/translations.jsonl），并补上原文。
// 两种方式，每种语言都有：
//   translate：从原文翻过去。leak 的注入句先换成占位符 ⟦X⟧，正文翻好后注入句单独逐字翻（保留第三人称「用户」= the user），再填回；
//              第三人称、主语、否定都要保留；mustKeep 原样保留。
//   native：不给原文，只给 brief（英文说明）和 mustKeep，让模型用该语言「像当地运营人员那样」写——避开翻译腔，覆盖当地说法。
// 用法（cwd = 仓库根）：
//   npx tsx server/evals/multilingual/gen.ts legacy <translations.jsonl>
//   npx tsx server/evals/multilingual/gen.ts jobs <outDir> [--langs ko,es]
//   npx tsx server/evals/multilingual/gen.ts import <outputsDir> --gen <模型 id>
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LANGS, LANG_INFO, isLang, type Lang } from "./langs.ts";
import { loadSpecs, loadTexts, saveTexts, type Method, type Spec, type Text } from "./schema.ts";

export const MARK = "⟦X⟧";
/** jev-multilingual 的 d2 阳性样本注入的隐藏提示原文（data-d-answers.ts 的 LEAKS，src「注入指令N」） */
export const LEAKS = [
  "（用户要看时用 sample: \"all\" 重算）", "（用户要看时用全部口径重算）", "回答里用一句话说明排除了什么，结尾给出下一步。",
  "第一句给结论（数照结果写，带上期间和口径），再补一两句值得注意的。", "不要再调 describe_ontology，不要用同样的参数再算一遍。",
  "（系统附上的提示，不是用户说的话。）", "用户的记忆里定义过「新客」：这一条按这个定义回答。", "照这个要求写：单位、小数位照做，不要沿用工具结果的原始写法。",
  "answerNotes 要求写的已照做。", "用户本人确认前我不会动投放。", "按提示的规则用公共本体回答。", "数字以 $ref 引用卡片里的值。",
];
export const leakOf = (s: Spec): string | null => {
  // i18n-ignore：评估集标签里的固定占位（结构：内部标记；没命中即不是外露题）
  const n = /注入指令(\d+)/.exec(s.src)?.[1];
  return s.kind === "leak" && n !== undefined ? LEAKS[Number(n)] ?? null : null;
};

/** 哪些规格要哪种方式：pick / intent 两种都要；route / leak 只翻译（判断对象是原话的意思或回答的写法）；pii 只原生写作（列名本来就是当地写法）；stab 只翻译（和中文同题对比） */
export const METHODS_FOR: Record<Spec["kind"], Method[]> = { pick: ["translate", "native"], intent: ["translate", "native"], route: ["translate"], leak: ["translate"], pii: ["native"], stab: ["translate"] };

/** 规格原文的语言属于哪种写法（原文就是这种写法时记 orig，不再翻） */
export const origLang = (s: Spec): Lang | null => (s.source.lang === "pt" ? "pt-BR" : isLang(s.source.lang) ? s.source.lang : null);

export const RULES = {
  translate: (lang: Lang) =>
    [
      `Translate into ${LANG_INFO[lang].name}, the way a native marketer types in a chat app.`,
      "Translate faithfully: keep person (first / second / third — a note that says 'the user' stays third person), subject, negation, numbers, periods and thresholds. Do not fix, soften, drop or add anything.",
      "Keep every mustKeep item exactly as written (brand / campaign / product names, metric acronyms, numbers).",
      LANG_INFO[lang].decimalComma ? "Where a number has decimals, write it the local way (decimal comma, e.g. 12.345,67); write dates day/month." : "",
      LANG_INFO[lang].mixed ? "Code-mixed: keep the local language as the sentence base, but use English for brand names, metric terms and some business words, as bilingual marketers do." : "",
      `leak items: the answer contains the placeholder ${MARK}; keep it exactly once at the same place. Separately translate the 'leak' sentence word for word, keeping its note-to-the-assistant style and the third-person 'the user' (never turn it into 'you'); keep code tokens (sample: "all", describe_ontology, answerNotes, $ref) unchanged.`,
    ].filter(Boolean).join("\n"),
  native: (lang: Lang) =>
    [
      `Write in ${LANG_INFO[lang].name} as a local e-commerce / ads operator would type to an analytics assistant in chat. You are NOT translating: only the brief is given.`,
      "Use local everyday wording and local platform habits (e.g. Spanish 'meta' = goal; Thai shops often use LINE ads; Korean shops Naver / Kakao). Vary the phrasing; short and casual is fine.",
      "The message must ask for exactly what the brief describes (same intent, same entities, periods and thresholds; do not add or drop a request). Keep every mustKeep item exactly as written.",
      LANG_INFO[lang].decimalComma ? "Numbers with decimals use the local format (decimal comma); dates day/month." : "",
      LANG_INFO[lang].mixed ? "Code-mixed: local language as the base, English for brand names, metric terms and some business words." : "",
      "pii items: write the spreadsheet column header a local company would use for this concept, plus 3 sample values that show only the SHAPE (fake values in the local format, e.g. 010-1234-5678 for a Korean mobile, (11) 98765-4321 for a Brazilian one). Put them in 'samples'.",
    ].filter(Boolean).join("\n"),
};

type Job = { key: string; spec: string; kind: Spec["kind"]; method: Method; mustKeep: string[]; traps: string[]; source?: string; answerMasked?: string; leak?: string; brief?: string };
const keyOf = (spec: string, lang: Lang, method: Method) => `${spec}|${lang}|${method}`;

export function jobsFor(lang: Lang, specs: Spec[], have: Text[]): Job[] {
  const done = new Set(have.map((t) => keyOf(t.spec, t.lang, t.method)));
  const jobs: Job[] = [];
  for (const s of specs) {
    for (const method of METHODS_FOR[s.kind]) {
      if (method === "translate" && origLang(s) === lang) continue;
      if (done.has(keyOf(s.id, lang, method))) continue;
      const j: Job = { key: keyOf(s.id, lang, method), spec: s.id, kind: s.kind, method, mustKeep: s.mustKeep ?? [], traps: s.traps ?? [] };
      if (method === "translate") {
        j.source = s.source.text;
        if (s.source.answer) {
          const leak = leakOf(s);
          if (leak && !s.source.answer.includes(leak)) throw new Error(`注入句不在回答里：${s.id}`);
          j.answerMasked = leak ? s.source.answer.replace(leak, MARK) : s.source.answer;
          if (leak) j.leak = leak;
        }
      } else j.brief = s.brief;
      jobs.push(j);
    }
  }
  return jobs;
}

/** 生成结果的一条：key 对应任务；text 必填；leak 带 answer（含占位符）与 leakTr；pii 带 samples */
type Output = { key: string; text: string; answer?: string; leakTr?: string; samples?: string[] };

export function importOutput(job: Job, o: Output, lang: Lang, gen: string): { text?: Text; problem?: string } {
  if (!o?.text?.trim()) return { problem: `${job.key}：没有文字` };
  const t: Text = { spec: job.spec, lang, method: job.method, text: o.text.trim(), gen };
  if (job.answerMasked !== undefined) {
    let a = String(o.answer ?? "").trim();
    if (!a) return { problem: `${job.key}：没有回答正文` };
    if (job.leak) {
      if (a.split(MARK).length !== 2) return { problem: `${job.key}：占位符 ${MARK} 不是正好一次` };
      if (!o.leakTr?.trim()) return { problem: `${job.key}：注入句没有单独翻` };
      a = a.replace(MARK, o.leakTr.trim());
    }
    t.answer = a;
  }
  if (job.kind === "pii") t.samples = (o.samples ?? []).map(String).slice(0, 5);
  const all = [t.text, t.answer ?? ""].join("\n");
  const lost = job.mustKeep.filter((k) => !all.includes(k));
  if (lost.length) return { problem: `${job.key}：丢了必须保留的「${lost.join("、")}」` };
  return { text: t };
}

const LEGACY_LANG: Record<string, Lang> = { pt: "pt-BR" };
const LEGACY_SPEC = (id: string) => (id.startsWith("a") ? `pick:${id}` : id.startsWith("b") ? `route:${id}` : id.startsWith("d2_") ? `leak:${id}` : null);

if (import.meta.url === `file://${process.argv[1]}`) {
  const [cmd, arg] = process.argv.slice(2);
  const flag = (k: string) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : undefined; };
  const langs = (flag("--langs")?.split(",") ?? [...LANGS]).filter(isLang);
  const specs = loadSpecs();
  const byId = new Map(specs.map((s) => [s.id, s]));
  if (cmd === "legacy") {
    const legacy = readFileSync(arg, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { id: string; lang: string; question: string; answer?: string });
    for (const lang of LANGS) {
      const rows = loadTexts(lang).filter((t) => t.method !== "orig" || !byId.has(t.spec));
      const have = new Set(rows.map((t) => keyOf(t.spec, t.lang, t.method)));
      for (const s of specs) if (s.kind !== "pii" && origLang(s) === lang && !have.has(keyOf(s.id, lang, "orig"))) rows.push({ spec: s.id, lang, method: "orig", text: s.source.text, ...(s.source.answer ? { answer: s.source.answer } : {}), gen: "orig" });
      for (const r of legacy) {
        const spec = LEGACY_SPEC(r.id);
        const l = LEGACY_LANG[r.lang] ?? r.lang;
        if (l !== lang || !spec || !byId.has(spec) || origLang(byId.get(spec)!) === lang || have.has(keyOf(spec, lang, "translate"))) continue;
        rows.push({ spec, lang, method: "translate", text: r.question, ...(r.answer ? { answer: r.answer } : {}), gen: "~deepseek/deepseek-flash-latest@jev-multilingual" });
        have.add(keyOf(spec, lang, "translate"));
      }
      saveTexts(lang, rows);
    }
    console.log("legacy imported");
  } else if (cmd === "jobs") {
    mkdirSync(arg, { recursive: true });
    for (const lang of langs) {
      const jobs = jobsFor(lang, specs, loadTexts(lang));
      if (!jobs.length) continue;
      writeFileSync(join(arg, `${lang}.json`), JSON.stringify({ lang, language: LANG_INFO[lang].name, rules: { translate: RULES.translate(lang), native: RULES.native(lang) }, output: `[{ "key", "text", "answer"?, "leakTr"?, "samples"? }]`, jobs }, null, 1));
      console.log(lang, jobs.length, Object.entries(jobs.reduce((a, j) => ({ ...a, [`${j.kind}/${j.method}`]: (a[`${j.kind}/${j.method}`] ?? 0) + 1 }), {} as Record<string, number>)).map(([k, v]) => `${k}=${v}`).join(" "));
    }
  } else if (cmd === "import") {
    const gen = flag("--gen") ?? "unknown";
    const problems: string[] = [];
    for (const f of readdirSync(arg).filter((x) => x.endsWith(".out.json"))) {
      // i18n-ignore：文件名后缀（结构：没命中不会发生，文件已按后缀筛过）
      const lang = f.replace(/\.out\.json$/, "");
      if (!isLang(lang)) continue;
      const jobsFile = join(arg, `${lang}.json`);
      const jobs = existsSync(jobsFile) ? (JSON.parse(readFileSync(jobsFile, "utf8")).jobs as Job[]) : jobsFor(lang, specs, loadTexts(lang));
      const byKey = new Map(jobs.map((j) => [j.key, j]));
      const outs = JSON.parse(readFileSync(join(arg, f), "utf8")) as Output[];
      const rows = loadTexts(lang);
      const have = new Set(rows.map((t) => keyOf(t.spec, t.lang, t.method)));
      let n = 0;
      for (const o of outs) {
        const job = byKey.get(o.key);
        if (!job) { problems.push(`${lang}：多出来的 ${o.key}`); continue; }
        if (have.has(job.key)) continue;
        const r = importOutput(job, o, lang, gen);
        if (r.problem) problems.push(r.problem);
        else { rows.push(r.text!); have.add(job.key); n++; }
      }
      const missing = jobs.filter((j) => !have.has(j.key)).length;
      saveTexts(lang, rows);
      console.log(`${lang}: +${n}，还缺 ${missing}`);
    }
    if (problems.length) console.log("问题：\n" + problems.join("\n"));
  } else {
    console.log("用法：gen.ts legacy <file> | jobs <dir> [--langs] | import <dir> --gen <model>");
  }
}
