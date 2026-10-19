// E-repro（语言无关设计 §6.3）：审计例句的回归用例，放在 tests/fixtures/lang-repro/<负责的 WP>.json。
// 每条例句标了负责的 WP 与状态：todo（那个 WP 还没做完）/ must_pass（已经修好，CI 必须通过）。各 WP 完成时把自己那部分改成 must_pass，
// 并在下面的 CHECKERS 里登记判法（kind）。这里只跑 must_pass；todo 只做格式检查，不影响构建。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gateTraceOf, replyLanguage, REPLY_LANGS, type ReplyLang } from "../shared/eval-gate.ts";
import { WP5_CHECKERS } from "./lang-wp5-checkers.ts";
import { WP12_CHECKERS } from "./lang-wp12-checkers.ts";
import { WP9_CHECKERS } from "./lang-wp9-checkers.ts";
import { WP16_CHECKERS } from "./lang-wp16-checkers.ts";
import { WP13_CHECKERS } from "./lang-wp13-checkers.ts";
import { WP18_CHECKERS } from "./lang-wp18-checkers.ts";
import { WP17_CHECKERS } from "./lang-wp17-checkers.ts";
import { WP11_CHECKERS } from "./lang-wp11-checkers.ts";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { fixCjkEmphasis, rehypeStripZwsp } from "../src/features/conversation/cjkEmphasis.ts";
import { autoTaskTitle, requestPhrase } from "../shared/auto-task-title.ts";
import { SchemaForm } from "../src/components/SchemaForm.tsx";
import * as schemaForm from "../shared/schema-form.ts";
import { linkShort } from "../shared/ontology/readable.ts";
import { translate, type Locale } from "../shared/i18n/index.ts";
import { graphemeLength } from "../shared/text/segment.ts";
import { toolFailure } from "../shared/tool-error.ts";
import { toCallResult } from "../server/ontology/mcp-source.ts";
import { profileTable } from "../shared/ontology/build/profile.ts";
import { formatOf } from "../shared/ontology/build/values.ts";
import { sensitiveColumns } from "../shared/ontology/import.ts";
import { maskPii } from "../shared/ontology/pii.ts";
import { classifyChange } from "../shared/ontology/classify.ts";
import type { ChangeOp, PiiLevel } from "../shared/ontology/types.ts";
import { columnShapes, maxPii, readMaskOf, type ColumnPii } from "../shared/pii-columns.ts";
import { maskByFormat, maskPersonalValues } from "../shared/pii-text.ts";
import { memoryDefinitionHits, memoryFormatEntries, memoryRejectReason, parseMemoryDeclaration, type MemoryEntry } from "../shared/personal-memory.ts";
import { normalizeFormSchema, reasonWithoutOptionEcho } from "../shared/schema-form.ts";
import { decisionFormProblems, excludePicks, jargonIn, newScenarioChoiceProblem, questionJargon, repairDecisionForm } from "../shared/ontology/decisions.ts";
import { optionNumberIssues } from "../shared/ontology/build/number-provenance.ts";
import { choiceMismatches } from "../shared/ontology/build/choice-check.ts";
import { implementationLeaks } from "../shared/implementation-leak.ts";
import { segmentPeriodRefusal } from "../server/ontology/build/segment-period.ts";
import { fetchDeclaredErrors, periodSourceOf, splitFeatured } from "../server/ontology/fetch-declared.ts";
import { basisFromMemories, declaredBasis, familyOf } from "../server/ontology/basis.ts";
import { checkQuote, verifyQuote } from "../shared/declared/index.ts";
import { valueRanking } from "../shared/ontology/count-claims.ts";
import { periodMismatchNote } from "../server/ontology/notes.ts";

/** WP8 的口径族（与 tests/lang-wp8-fetch.test.ts 同一套合成运行时） */
const wp8Metric = (name: string, title: string, o: Record<string, unknown> = {}) => [name, { name, ontologyId: "core", scope: "core", v: 1, definitionHash: "h", def: { name, title, synonyms: [], description: "", perspective: "ours", type: "simple", ...o } }] as const;
const wp8Rt = {
  metrics: new Map<string, any>([
    wp8Metric("core.platform_roas", "ROAS（平台口径）", { synonyms: ["ROAS"], perspective: "platform" }),
    wp8Metric("core.attributed_roas", "ROAS（归因口径）", { synonyms: ["ROAS"], counterpart: "platform_roas" }),
    wp8Metric("core.per_buyer", "人均订单金额（÷ 有订单的会员人数）", { synonyms: ["人均订单金额"] }),
    wp8Metric("core.per_member", "人均订单金额（÷ 全部会员人数）", { synonyms: ["人均订单金额"] }),
  ]),
} as never;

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
const CHECKERS: Record<string, (c: Record<string, unknown>) => string[] | Promise<string[]>> = {
  // WP2 · #54：评测的回答语言按文字系统判；拉丁字母语言之间交给离线评委
  reply_script: (c) => {
    const lang = c.lang as ReplyLang;
    if (!(REPLY_LANGS as readonly string[]).includes(lang)) return [`不认识的语言 ${lang}`];
    const t = gateTraceOf([msg("user", String(c.user)), msg("assistant", String(c.reply))] as never);
    const s = replyLanguage(t, lang)!;
    return s.pass === c.pass ? [] : [`期望 ${c.pass ? "通过" : "不通过"}，实际 ${s.pass ? "通过" : "不通过"}（${s.reason}）`];
  },
  // WP5 · #2 #3 #27 #31 #35 #92 #105 #109：卡片结构字段（period / _date / _role / field / limit / compare / 退订按结构）
  ...WP5_CHECKERS,
  // WP12 · #17 #33 #75 #83 #115 #116 #134 #140 #141 #142：服务端闸改原话引证（userQuote）、目录 id、结构标识
  ...WP12_CHECKERS,
  // WP9 · #19 #77 #78 #79：场景闸看结构（期间预设、意图判断的结论、basisAsset、场景 kind）
  ...WP9_CHECKERS,
  // WP16 · #90 #151：场景选择拿不准交给主模型、删掉英日→中文词表
  ...WP16_CHECKERS,
  // WP13 · #18 #44 #45 #46 #53 #89 #108 #129 #130：意图判断的结论、平台的专名写法、常驻的接入状态、today_brief 一直提供
  ...WP13_CHECKERS,
  // WP18 · #74 #91 #143 #144：检索只作排序（往期对话自动注入的门槛、整词切分、背景条数、目录只认 id / 标识）
  ...WP18_CHECKERS,
  // WP17 · #41 #58 #60 #61 #99 #101 #114 #138：本体结构标记（excludeFromStats、role、kind、from/to、perspective）与多语言叫法
  ...WP17_CHECKERS,
  ...WP11_CHECKERS,
  // WP20 · #98：粗体定界符旁按文字系统插零宽空格
  emphasis_render: (c) => {
    const html = renderToStaticMarkup(h(ReactMarkdown, { remarkPlugins: [remarkGfm], rehypePlugins: [rehypeStripZwsp] }, fixCjkEmphasis(String(c.md))));
    return html === c.html ? [] : [`渲染成 ${html}`];
  },
  // WP20 · #106：兜底标题「很短」按字素数算
  task_title: (c) => {
    const got = autoTaskTitle(String(c.request), c.build as never);
    return JSON.stringify(got) === JSON.stringify(c.title) ? [] : [`标题是 ${JSON.stringify(got)}`];
  },
  // WP20 · #110：「可选」只看 required——非必填标一个、必填不标；不按标题文字认
  optional_by_required: (c) => {
    const render = (required: string[]) => renderToStaticMarkup(h(SchemaForm, { schema: { type: "object", required, properties: { f: { type: "string", title: String(c.title) } } } as never, value: {}, onChange: () => {}, idPrefix: "r" }));
    const marks = (html: string) => html.split("（可选）").length - 1;
    const out: string[] = [];
    if (marks(render([])) !== 1) out.push(`非必填标了 ${marks(render([]))} 个「可选」`);
    if (marks(render(["f"])) !== 0) out.push("必填也标了「可选」");
    if ("hasOptionalMark" in schemaForm) out.push("还有按标题文字认「可选」的规则");
    return out;
  },
  // WP20 · #125：关系名与界面文字系统对不上时换成基数说法
  link_short: (c) => {
    const p = linkShort({ title: String(c.title), cardinality: c.cardinality as never }, c.lang as Locale);
    const got = translate(c.lang as Locale, p.source, p.params as Record<string, string | number>);
    return got === c.text ? [] : [`短句是 ${got}`];
  },
  // WP20 · #133：标题按字素截断，客套词表照旧
  request_phrase: (c) => {
    const got = requestPhrase(String(c.text));
    const out: string[] = [];
    if (!got.startsWith(String(c.startsWith))) out.push(`开头不是 ${c.startsWith}：${got}`);
    if (graphemeLength(got) > Number(c.maxGraphemes)) out.push(`超过 ${c.maxGraphemes} 个字素：${got}`);
    return out;
  },
  // WP20 · #135：非拉丁字母写的原因照原样给人看；带错误码的按错误码说
  tool_failure: (c) => {
    const got = toolFailure(String(c.result));
    return JSON.stringify(got) === JSON.stringify(c.failure) ? [] : [`归成 ${JSON.stringify(got)}`];
  },
  // WP20 · #149：MCP 报错先读结构化状态码
  mcp_status: (c) => {
    const got = toCallResult({ isError: true, content: [{ type: "text", text: String(c.text) }], structuredContent: c.structured }, 1e6).status;
    return got === c.status ? [] : [`状态是 ${got}`];
  },
  // WP4 · #7：模型写记忆时声明 flags，服务端按声明拒绝（格式规则另查）；声明本身要过核对
  memory_reject: (c) => {
    const d = parseMemoryDeclaration(c.decl);
    if (!d.ok) return [`声明没过核对：${d.errors.map((e) => e.field).join(",")}`];
    const got = memoryRejectReason(String(c.content), { agentWritten: true, flags: d.decl.flags });
    return got === c.reason ? [] : [`期望拒绝 ${c.reason}，实际 ${got ?? "写入"}`];
  },
  // WP4 · #47：按写入时声明的 term / aliases 认出这句话里的说法
  memory_definition: (c) => {
    const got = memoryDefinitionHits(c.memories as MemoryEntry[], String(c.text)).map((x) => x.term);
    return JSON.stringify(got) === JSON.stringify(c.terms) ? [] : [`期望 ${JSON.stringify(c.terms)}，实际 ${JSON.stringify(got)}`];
  },
  // WP4 · #96：声明为 format_rule 的记忆，问数时照写（与怎么问无关）
  memory_format: (c) => {
    const got = memoryFormatEntries(c.memories as MemoryEntry[]);
    return JSON.stringify(got) === JSON.stringify(c.rules) ? [] : [`期望 ${JSON.stringify(c.rules)}，实际 ${JSON.stringify(got)}`];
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
  // WP15 · #32 #95：内部标识外露只认已知的名字（缩写不当字段名）；紧贴谚文按文字系统认
  wp15_leak: (c) => {
    const got = implementationLeaks(String(c.text), { answer: true });
    return JSON.stringify(got) === JSON.stringify(c.leaks) ? [] : [`期望 ${JSON.stringify(c.leaks)}，实际 ${JSON.stringify(got)}`];
  },
  // WP15 · #51 #95：规则没认出时交给决策服务（这里用给定的判定代替 Jev；真实 Jev 的多语言准确率见 E-decide-leak / copy），on 时重写一次
  wp15_judged: async (c) => {
    const lg = await import("../server/engine/loop-guard.ts");
    const answers = c.decide as Record<string, { value: unknown; p: number }>;
    const tc = { labels: new Map([["search_assets", "x"]]), approvalPolicy: new Map(), showCard: true, askUser: "on", ...(c.intent ? { decisions: { handle: (k: string) => (k === "intent" ? { result: { status: "decided", mode: "shadow", value: c.intent, ms: 1 } } : undefined) } } : {}) };
    const rec = { runId: `repro-${String(c.checkId)}-${Math.random()}`, tc } as never;
    const decide = (async (_s: unknown, k: string) => (answers[k] ? { status: "decided", mode: "on", ms: 1, ...answers[k] } : { status: "skipped", mode: "on", ms: 0 })) as never;
    const msgs = [{ role: "user", content: c.question }, { role: "assistant", content: [{ type: "text", text: c.answer }], stopReason: "stop" }] as never;
    const out: string[] = [];
    if (lg.askNudgeFor(rec, msgs)) out.push("规则就命中了（例句该由决策服务兜）");
    const n = await lg.qualityNudgeFor({ runId: `${String(c.checkId)}-b-${Math.random()}`, tc } as never, msgs, { decide, mode: () => "on" });
    if (n?.kind !== c.nudge || n?.check !== c.checkId) out.push(`期望 ${String(c.nudge)}（${String(c.checkId)}），实际 ${n ? `${n.kind}（${n.check}）` : "不重写"}`);
    return out;
  },
  // WP8 · #10：主推看声明的 filters.featured，不看原话
  wp8_featured: (c) => {
    const got = splitFeatured((c.filters ?? undefined) as Record<string, unknown> | undefined, () => false).featured;
    return got === c.featured ? [] : [`期望 featured=${String(c.featured)}，实际 ${String(got)}`];
  },
  // WP8 · #29 #59 #81：取数声明的确定性核对（code = 期望的原因码，null = 通过）
  wp8_declared: (c) => {
    const errs = fetchDeclaredErrors(c.args as never);
    const got = errs[0]?.code ?? null;
    return got === c.code ? [] : [`期望 ${String(c.code)}，实际 ${String(got)}（${errs.map((e) => e.hint).join("；")}）`];
  },
  // WP8 · #80 #112：basis 声明确定性对上族里的口径（数组 = 都要），basisQuote 是用户原话；按意思写的（plataforma）退回
  wp8_basis: (c) => {
    const f = familyOf(wp8Rt, "core.platform_roas")!;
    const d = declaredBasis(f, c.basis);
    const out: string[] = [];
    if (c.metrics === null) return "code" in d && d.code === c.code ? [] : [`期望退回 ${String(c.code)}，实际 ${JSON.stringify(d)}`];
    if ("code" in d) return [`期望通过，实际 ${d.hint}`];
    if (JSON.stringify(d.metrics) !== JSON.stringify(c.metrics)) out.push(`期望 ${JSON.stringify(c.metrics)}，实际 ${JSON.stringify(d.metrics)}`);
    const q = checkQuote("basisQuote", c.quote, [String(c.user)]);
    if (q) out.push(`basisQuote 没对上：${q.hint}`);
    return out;
  },
  // WP8 · #103：periodQuote 对得上用户原话才写进「我替你做了这些选择」
  wp8_period_quote: (c) => (verifyQuote(String(c.quote), [String(c.user)]) === c.shown ? [] : [`期望 ${c.shown ? "对上" : "对不上"}`]),
  // WP8 · #113：只有声明了 defaultPeriod（用户没说时间）才在算出 0 时提醒「时段不对」
  wp8_period_source: (c) => {
    const zero = { total: { value: 0 }, rows: [], period: { from: "2026-10-06", to: "2026-10-12" } };
    const note = periodMismatchNote(null as never, null as never, zero, periodSourceOf(c.defaultPeriod));
    return !!note === c.note ? [] : [`期望${c.note ? "" : "不"}提醒，实际 ${String(note)}`];
  },
  // WP8 · #128：声明的阈值给满足的个数
  wp8_threshold: (c) => {
    const rows = (c.values as number[]).map((v, i) => ({ group: { c: `c${i}` }, value: v }));
    const got = valueRanking(rows, [c.threshold as never])?.thresholdCounts?.[0]?.matching;
    return got === c.matching ? [] : [`期望 ${String(c.matching)}，实际 ${String(got)}`];
  },
  // WP8 · #145：remember 的原话核对（任何语言，原文子串）
  wp8_quote: (c) => {
    const bad = checkQuote(String(c.field), c.quote, [String(c.user)]);
    return !bad === c.ok ? [] : [`期望${c.ok ? "通过" : "退回"}，实际 ${bad?.hint ?? "通过"}`];
  },
  // WP8 · #146：记忆里的口径偏好按结构（preference + rule）认，不按中文叫法拆字
  wp8_memory_basis: (c) => {
    const f = familyOf(wp8Rt, String(c.metric))!;
    const got = basisFromMemories(wp8Rt, f, c.memories as never)?.metric ?? null;
    return got === c.metric ? [] : [`期望 ${String(c.metric)}，实际 ${String(got)}`];
  },
  // WP10 · #111：推荐理由只留「为什么」
  wp10_reason: (c) => {
    const r = reasonWithoutOptionEcho(c.reason as string, c.option as never);
    return r === c.expect ? [] : [`期望「${String(c.expect)}」，实际「${String(r)}」`];
  },
  // WP3 · #6 #11：列的 pii = 规则 ∪ 决策服务 ∪ 声明（只升不降）。decided 是决策服务对这一列的结论（真实召回见 E-decide-pii）；
  // 判：画像标成个人信息（本体属性打码）、敏感列不导入、读附件时按列打码（名字形状的身份信息不打）
  pii_column: (c) => {
    const header = String(c.header);
    const values = (c.values as string[]) ?? [];
    const decided = c.decided as ColumnPii;
    const profile = profileTable({ columns: [header], rows: values.map((v) => ({ [header]: v })) }, { pii: { [header]: decided } });
    const col = profile.columns[0];
    const out: string[] = [];
    if (col.pii?.level !== c.pii) out.push(`画像标成 ${col.pii?.level ?? "不是个人信息"}，期望 ${c.pii}`);
    if (c.pii === "sensitive" && !sensitiveColumns(profile).includes(header)) out.push("敏感列没被跳过");
    if (c.pii && c.pii !== "sensitive" && values.some((v) => maskPii({ pii: c.pii as PiiLevel, type: "text" }, v) === v)) out.push("本体属性打码后还是原值");
    if ("read" in c) {
      const m = readMaskOf(decided, columnShapes(values));
      if (m !== c.read) out.push(`读附件时的打法是 ${m}，期望 ${c.read}`);
      const masked = maskPersonalValues({ columns: [header], rows: values.map((v) => ({ [header]: v })) }, m ? { masks: { [header]: m } } : {}) as { rows: Record<string, unknown>[] };
      if (c.read && masked.rows.some((r, i) => r[header] === values[i])) out.push("读附件时还是原值");
    }
    return out;
  },
  // WP3 · #6 #65：值按 libphonenumber / 校验位认，列名认不出也标个人信息并打码
  pii_value: (c) => {
    const v = String(c.value);
    const out: string[] = [];
    if (formatOf(v) !== c.format) out.push(`格式标签是 ${formatOf(v)}，期望 ${c.format}`);
    const profile = profileTable({ columns: ["col"], rows: [v, v, v].map((x) => ({ col: x })) });
    if (!profile.columns[0].pii) out.push("列名认不出时没按值标成个人信息");
    if (maskByFormat(v) === v) out.push("按格式打码后还是原值");
    if (maskPersonalValues({ columns: ["col"], rows: [{ col: v }] }, { masks: { col: "format" } }).rows[0].col === v) out.push("未判定的列里没打码");
    return out;
  },
  // WP3 · #104：规则认不出的新属性，决策服务判像个人信息（或没答）→ 不自动应用，改为评审
  pii_classify: (c) => {
    const p = { name: String(c.property), title: String(c.title ?? c.property), type: "text" };
    const change = { id: "x", op: "add", kind: "property", group: "structure", type: "customer", name: p.name, value: p } as unknown as ChangeOp;
    const looks = maxPii(null, c.decided as ColumnPii) !== "none";
    const got = classifyChange(change, null, "core", { piiLooks: () => looks });
    return got === c.class ? [] : [`归成 ${got}，期望 ${c.class}`];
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
  test(`E-repro ${it.wp} #${it.row} ${it.id}（${it.lang}）：${it.expect}`, async () => {
    assert.deepEqual(await CHECKERS[it.check!.kind](it.check!), []);
  });
