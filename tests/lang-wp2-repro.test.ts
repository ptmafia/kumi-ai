// E-repro（语言无关设计 §6.3）：审计例句的回归用例，放在 tests/fixtures/lang-repro/<负责的 WP>.json。
// 每条例句标了负责的 WP 与状态：todo（那个 WP 还没做完）/ must_pass（已经修好，CI 必须通过）。各 WP 完成时把自己那部分改成 must_pass，
// 并在下面的 CHECKERS 里登记判法（kind）。这里只跑 must_pass；todo 只做格式检查，不影响构建。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gateTraceOf, replyLanguage, REPLY_LANGS, type ReplyLang } from "../shared/eval-gate.ts";
import { WP5_CHECKERS } from "./lang-wp5-checkers.ts";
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
import { memoryDefinitionHits, memoryFormatEntries, memoryRejectReason, parseMemoryDeclaration, type MemoryEntry } from "../shared/personal-memory.ts";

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
  // WP5 · #2 #3 #27 #31 #35 #92 #105 #109：卡片结构字段（period / _date / _role / field / limit / compare / 退订按结构）
  ...WP5_CHECKERS,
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
