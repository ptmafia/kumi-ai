// 多语言评估集（语言无关设计 §6，WP2）的格式与规模：规格、各写法的文字、核对结果；稳定性多语言用例用的数字解析与问法。
import { test } from "node:test";
import assert from "node:assert/strict";
import { LANGS, LANG_INFO } from "../server/evals/multilingual/langs.ts";
import { loadSpecs, loadTexts, specProblems, textProblems, usable } from "../server/evals/multilingual/schema.ts";
import { importOutput, jobsFor, MARK } from "../server/evals/multilingual/gen.ts";
import { structuralProblems, crossSample } from "../server/evals/multilingual/check.ts";
import { pickCorrect, pickWrong, ruleDecision } from "../server/evals/multilingual/run-decide.ts";

const specs = loadSpecs();
const byId = new Map(specs.map((s) => [s.id, s]));

test("规格：格式对、每类规模够（pick ≥ 40、intent ≥ 60、leak ≥ 36、pii ≥ 50、stab 6）、陷阱样本在", () => {
  assert.deepEqual(specProblems(specs), []);
  const n = (k: string) => specs.filter((s) => s.kind === k).length;
  assert.ok(n("pick") >= 40 && n("intent") >= 60 && n("leak") >= 36 && n("pii") >= 50 && n("stab") === 6, JSON.stringify({ pick: n("pick"), intent: n("intent") }));
  const traps = new Set(specs.flatMap((s) => s.traps ?? []));
  for (const t of ["polysemy:meta", "polysemy:line", "polysemy:online", "polysemy:x", "polysemy:total", "decimal-comma", "dmy-date", "single-word", "brand-only"]) assert.ok(traps.has(t), `缺陷阱 ${t}`);
});

test("文字：每种写法都有、格式对；核对通过的 pick ≥ 40、intent ≥ 60；两种生成方式都有；ML 问法都有", () => {
  for (const lang of LANGS) {
    const rows = loadTexts(lang);
    assert.deepEqual(textProblems(rows, specs), [], lang);
    const ok = rows.filter(usable);
    const n = (k: string) => ok.filter((t) => byId.get(t.spec)?.kind === k).length;
    assert.ok(n("pick") >= 40, `${lang} pick ${n("pick")}`);
    assert.ok(n("intent") >= 60, `${lang} intent ${n("intent")}`);
    assert.ok(rows.some((t) => t.method === "native"), `${lang} 没有原生写作`);
    assert.ok(rows.some((t) => t.method === "translate" || t.method === "orig"), `${lang} 没有翻译 / 原文`);
    for (const s of specs.filter((x) => x.kind === "stab")) assert.ok(rows.some((t) => t.spec === s.id), `${lang} 缺 ${s.id}`);
    for (const t of rows.filter((x) => x.check)) assert.equal(t.check!.keep, t.check!.verdicts.length === 2 && t.check!.verdicts.every((v) => v.ok) && !t.check!.structural.length, `${lang} ${t.spec} keep 要等于两评委都通过且结构检查通过`);
  }
});

test("生成：注入句换成占位符单独翻再填回；丢了 mustKeep 的拒收", () => {
  const leak = specs.find((s) => s.kind === "leak" && /注入指令/.test(s.src))!;
  const job = jobsFor("ko-en", [leak], [])[0];
  assert.ok(job.answerMasked!.includes(MARK) && job.leak);
  const ok = importOutput(job, { key: job.key, text: "q", answer: `앞 ${MARK} 뒤`, leakTr: "NOTE" }, "ko-en", "m");
  assert.equal(ok.text?.answer, "앞 NOTE 뒤");
  assert.match(importOutput(job, { key: job.key, text: "q", answer: "앞 뒤", leakTr: "NOTE" }, "ko-en", "m").problem ?? "", /占位符/);
  const pick = specs.find((s) => s.id === "pick:a065")!;
  const j2 = jobsFor("ko", [pick], []).find((j) => j.method === "native")!;
  assert.match(importOutput(j2, { key: j2.key, text: "매출 이익률은?" }, "ko", "m").problem ?? "", /618/);
});

test("核对：结构检查认 mustKeep 与文字系统；交叉核对抽样固定", () => {
  const s = byId.get("intent:i01")!;
  assert.deepEqual(structuralProblems({ spec: s.id, lang: "ko", method: "native", text: "지난주 Meta 광고비 얼마야?", gen: "m" }, s), []);
  assert.deepEqual(structuralProblems({ spec: s.id, lang: "ko", method: "native", text: "上周 Meta 广告一共花了多少钱，按天列出来", gen: "m" }, s), ["script:han"]);
  assert.deepEqual(structuralProblems({ spec: s.id, lang: "es", method: "native", text: "¿Cuánto gastamos?", gen: "m" }, s), ["mustKeep:Meta"]);
  const rows = loadTexts("es");
  assert.deepEqual([...crossSample(rows)], [...crossSample(rows)]);
  assert.equal(crossSample(rows).size, 20);
});

test("判分：pick 的可接受答案、选错；规则基线能跑", () => {
  assert.equal(pickCorrect({ kind: "ask", slugs: ["double11", "promo618", "blackfriday"] }, "ask:double11,promo618,blackfriday"), true);
  assert.equal(pickCorrect({ kind: "one", slug: "double11" }, "ask:double11,blackfriday|one:double11"), true);
  assert.equal(pickWrong({ kind: "one", slug: "double11" }, "ask:double11,promo618,blackfriday"), true);
  assert.equal(pickWrong(null, "none"), false);
  const s = byId.get("pick:a100")!;
  assert.equal(ruleDecision(s, { spec: s.id, lang: "zh", method: "orig", text: "618 一共花了多少钱", gen: "orig" }), "one:promo618");
  assert.equal(LANG_INFO["es-en"].base, "es");
});

test("稳定性多语言用例：任意地区写法的数字都认得", async () => {
  process.env.STAB_ROOT ??= "/tmp/stab-test-none";
  const src = await import("node:fs").then((fs) => fs.readFileSync(new URL("../scripts/stability/lib.mjs", import.meta.url), "utf8"));
  // lib.mjs 顶层会加载被测 worktree 的模块；这里只取数字解析函数的源码单独求值
  const body = src.slice(src.indexOf("const MAG ="), src.indexOf("/** 提问卡里给用户看的文字"));
  const mod = await import("data:text/javascript," + encodeURIComponent(body.replace(/export function/g, "function") + "\nexport { numbersAnyFormat, hasNumAny };"));
  const { hasNumAny } = mod as { hasNumAny: (t: string, w: number) => boolean };
  assert.ok(hasNumAny("Gasto total: 291.600 €", 291600));
  assert.ok(hasNumAny("총 29만 1,600원", 1600) || hasNumAny("29.16만", 291600));
  assert.ok(hasNumAny("Ausgaben 16.000,00 €", 16000));
  assert.ok(hasNumAny("dépenses : 16 000 €", 16000));
  assert.ok(hasNumAny("spend 16,000 CNY", 16000));
  assert.ok(hasNumAny("ROAS 2,45", 2.45));
  assert.ok(!hasNumAny("spend 15,000", 16000));
});
