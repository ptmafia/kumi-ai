// E-repro（语言无关设计 §6.3）：审计例句的回归用例，放在 tests/fixtures/lang-repro/<负责的 WP>.json。
// 每条例句标了负责的 WP 与状态：todo（那个 WP 还没做完）/ must_pass（已经修好，CI 必须通过）。各 WP 完成时把自己那部分改成 must_pass，
// 并在下面的 CHECKERS 里登记判法（kind）。这里只跑 must_pass；todo 只做格式检查，不影响构建。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gateTraceOf, replyLanguage, REPLY_LANGS, type ReplyLang } from "../shared/eval-gate.ts";
import { normalizeFormSchema, reasonWithoutOptionEcho } from "../shared/schema-form.ts";
import { decisionFormProblems, excludePicks, jargonIn, newScenarioChoiceProblem, questionJargon, repairDecisionForm } from "../shared/ontology/decisions.ts";
import { optionNumberIssues } from "../shared/ontology/build/number-provenance.ts";
import { choiceMismatches } from "../shared/ontology/build/choice-check.ts";
import { segmentPeriodRefusal } from "../server/ontology/build/segment-period.ts";

const DIR = new URL("./fixtures/lang-repro/", import.meta.url).pathname;
const LANGS = new Set(["zh", "en", "ja", "ko", "es", "de", "fr", "pt-BR", "th", "vi", "id", "zh-en", "ja-en", "ko-en", "es-en", "multi"]);
const KINDS = new Set(["user_message", "column_header", "model_answer", "card_label", "card_row", "option_text", "memory_text", "tool_args", "number", "date", "other"]);

type Item = { id: string; row: number; class: "A" | "B" | "C"; lang: string; input: string; inputKind: string; expect: string; now: string; status: "todo" | "must_pass"; check?: { kind: string; [k: string]: unknown } };
const files = readdirSync(DIR).filter((f) => f.endsWith(".json"));
const all = files.flatMap((f) => {
  const d = JSON.parse(readFileSync(join(DIR, f), "utf8")) as { wp: string; items: Item[] };
  return d.items.map((it) => ({ ...it, wp: d.wp, file: f }));
});

/** 各 WP 的判法：返回问题（空数组 = 通过） */
const msg = (role: "user" | "assistant", text: string) => ({ role, runId: "r", data: { role, content: [{ type: "text", text }] } });
const CHECKERS: Record<string, (c: Record<string, unknown>) => string[]> = {
  // WP2 · #54：评测的回答语言按文字系统判；拉丁字母语言之间交给离线评委
  reply_script: (c) => {
    const lang = c.lang as ReplyLang;
    if (!(REPLY_LANGS as readonly string[]).includes(lang)) return [`不认识的语言 ${lang}`];
    const t = gateTraceOf([msg("user", String(c.user)), msg("assistant", String(c.reply))] as never);
    const s = replyLanguage(t, lang)!;
    return s.pass === c.pass ? [] : [`期望 ${c.pass ? "通过" : "不通过"}，实际 ${s.pass ? "通过" : "不通过"}（${s.reason}）`];
  },
  // WP10 · #68 #69 #87 #122 #123：本体构建的提问表单看声明（x-kumi-kind / option-role / computable / setting）。match = 期望出现的问题（null = 没问题）
  wp10_form: (c) => {
    const r = normalizeFormSchema(repairDecisionForm(c.form, {}).form);
    if (!r.ok) return [`表单不合规：${r.error.hint ?? r.error.message}`];
    const p = decisionFormProblems(r.schema).map((x) => x.problem);
    const out: string[] = [];
    if (c.match === null && p.length) out.push(`期望没有问题，实际：${p.join("；")}`);
    if (typeof c.match === "string" && !p.some((x) => x.includes(c.match as string))) out.push(`期望有「${c.match}」，实际：${p.join("；") || "没有问题"}`);
    if (Array.isArray(c.keys) && JSON.stringify(Object.keys(r.schema.properties)) !== JSON.stringify(c.keys)) out.push(`期望留下 ${JSON.stringify(c.keys)}，实际 ${JSON.stringify(Object.keys(r.schema.properties))}`);
    return out;
  },
  // WP10 · #15 #16 #28 #69：选项里的数按引用（previewRef、x-kumi-count）与声明的阈值核对
  wp10_option_numbers: (c) => {
    const facts = { values: (c.values as number[]) ?? [], fileValues: [], results: new Map(Object.entries(c.results as Record<string, { tool: string; value: unknown }>)), fileTools: ["read_attachment"] };
    const got = optionNumberIssues(c.option as never, c.as as "metric" | "scope", facts).map((x) => x.kind);
    return JSON.stringify(got) === JSON.stringify(c.issues) ? [] : [`期望 ${JSON.stringify(c.issues)}，实际 ${JSON.stringify(got)}`];
  },
  // WP10 · #20 #55：新开 / 接着已有场景看 x-kumi-option-role
  wp10_scenario: (c) => {
    const p = newScenarioChoiceProblem(c.form, c.texts as string[], c.scenarios as never);
    return (p?.kind ?? null) === c.problem ? [] : [`期望 ${String(c.problem)}，实际 ${String(p?.kind ?? null)}`];
  },
  // WP10 · #63：用户选的「排除」看 x-kumi-option-role: exclude
  wp10_exclude: (c) => {
    const n = excludePicks(c.form, c.values as Record<string, unknown>).length;
    return n === c.picks ? [] : [`期望 ${String(c.picks)} 个排除决定，实际 ${n}`];
  },
  // WP10 · #64：分群的 window 和条件一致
  wp10_segment: (c) => {
    const def = { types: [], links: [], constraints: [], guidance: [], measures: [], metrics: [], actions: [], segments: [{ name: "s", title: c.title, on: "member", where: c.where, ...(c.window ? { window: c.window } : {}) }] };
    const r = segmentPeriodRefusal(def as never, [{ op: "add", kind: "segment", name: "s" }] as never);
    return !!r === c.refused ? [] : [`期望${c.refused ? "退回" : "通过"}，实际${r ? `退回：${r}` : "通过"}`];
  },
  // WP10 · #12：口径题选的分母和保存的指标按算法比（x-kumi-binds）
  wp10_choice: (c) => {
    const def = {
      types: [{ name: "orders", title: "o", properties: [{ name: "amount", title: "a" }, { name: "member_no", title: "m" }] }, { name: "member", title: "m", properties: [] }],
      links: [], constraints: [], guidance: [], actions: [],
      measures: [{ name: "amount_total", on: "orders", agg: "sum", property: "amount", title: "t" }, { name: "den", ...(c.den as object), title: "d" }],
      metrics: [{ name: "avg_ticket", title: "Ticket medio", type: "ratio", numerator: "amount_total", denominator: "den", dimensions: [] }],
    };
    const n = choiceMismatches([{ question: "q", picked: c.picked as never, others: c.others as never }], def as never, ["avg_ticket"]).length;
    return n === c.mismatches ? [] : [`期望 ${String(c.mismatches)} 处对不上，实际 ${n}`];
  },
  // WP10 · #102：snake_case 规则与语言无关；术语表只是中英日快路
  wp10_jargon: (c) => {
    const out: string[] = [];
    if (jargonIn([c.text as string]) !== c.fast) out.push(`快路期望 ${String(c.fast)}，实际 ${String(jargonIn([c.text as string]))}`);
    if (questionJargon(c.withId as string) !== c.snake) out.push(`snake_case 期望 ${String(c.snake)}，实际 ${String(questionJargon(c.withId as string))}`);
    return out;
  },
  // WP10 · #111：推荐理由只留「为什么」
  wp10_reason: (c) => {
    const r = reasonWithoutOptionEcho(c.reason as string, c.option as never);
    return r === c.expect ? [] : [`期望「${String(c.expect)}」，实际「${String(r)}」`];
  },
};

test("E-repro 例句格式：字段齐全、id 唯一、状态合法、must_pass 都有判法", () => {
  assert.ok(all.length >= 300, `例句太少：${all.length}`);
  const ids = new Set<string>();
  const bad: string[] = [];
  for (const it of all) {
    if (ids.has(it.id)) bad.push(`${it.id} 重复`);
    ids.add(it.id);
    if (!Number.isInteger(it.row) || it.row < 1 || it.row > 156) bad.push(`${it.id} 行号 ${it.row}`);
    if (!["A", "B", "C"].includes(it.class)) bad.push(`${it.id} 类别 ${it.class}`);
    if (!LANGS.has(it.lang)) bad.push(`${it.id} 语言 ${it.lang}`);
    if (!KINDS.has(it.inputKind)) bad.push(`${it.id} 输入种类 ${it.inputKind}`);
    if (!it.input || !it.expect || !it.now) bad.push(`${it.id} 缺 input / expect / now`);
    if (!["todo", "must_pass"].includes(it.status)) bad.push(`${it.id} 状态 ${it.status}`);
    if (it.status === "must_pass" && !(it.check && CHECKERS[it.check.kind])) bad.push(`${it.id} 是 must_pass 但没有登记判法`);
    if (!/^(WP\d+|进行中 .+|不改)$/.test(it.wp)) bad.push(`${it.file} 的 wp 写法 ${it.wp}`);
  }
  assert.deepEqual(bad, []);
});

test("E-repro 例句挂在设计 §4 指定的负责方名下", () => {
  const design = readFileSync(new URL("../docs/superpowers/specs/2026-10-17-language-agnostic-understanding-design.md", import.meta.url), "utf8");
  const sec = design.slice(design.indexOf("## 4. 156 处逐条归类"), design.indexOf("## 5. 迁移顺序"));
  const owner = new Map<number, string>();
  for (const line of sec.split("\n")) {
    const m = /^\|\s*(\d+)\s*\|.*\|\s*([^|]+?)\s*\|\s*$/.exec(line);
    if (m) owner.set(Number(m[1]), m[2]);
  }
  const bad = all.filter((it) => { const o = owner.get(it.row); return !o || !o.includes(it.wp.replace(/^进行中 /, "")); }).map((it) => `${it.id}：文件 ${it.wp}，设计 ${owner.get(it.row)}`);
  assert.deepEqual(bad, []);
});

for (const it of all.filter((x) => x.status === "must_pass"))
  test(`E-repro ${it.wp} #${it.row} ${it.id}（${it.lang}）：${it.expect}`, () => {
    assert.deepEqual(CHECKERS[it.check!.kind](it.check!), []);
  });
