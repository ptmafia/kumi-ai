// WP20 文字系统与显示杂项（计划 WP20；审计 #98 #106 #110 #125 #127 #133 #135 #149 #155）：
// 按 Unicode 文字系统判断（shared/text/script.ts），按字素计数 / 截断（shared/text/segment.ts），表单「可选」只看 required，错误归类先读状态码。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { scriptOf, hasNonLatinLetter } from "../shared/text/script.ts";
import { graphemes, graphemeLength } from "../shared/text/segment.ts";
import { fixCjkEmphasis, rehypeStripZwsp } from "../src/features/conversation/cjkEmphasis.ts";
import { autoTaskTitle, requestPhrase } from "../shared/auto-task-title.ts";
import { linkShort, linkVerb } from "../shared/ontology/readable.ts";
import { translate } from "../shared/i18n/index.ts";
import { estimateTokens } from "../server/ontology/summary.ts";
import { connectionFailureView, errorStatusOf, firstSentence, toolFailure, toolFailureView } from "../shared/tool-error.ts";
import { toCallResult } from "../server/ontology/mcp-source.ts";
import { clipText, textWidth } from "../src/features/ontology/graphLayout.ts";
import * as schemaForm from "../shared/schema-form.ts";

const md = (s: string) => renderToStaticMarkup(h(ReactMarkdown, { remarkPlugins: [remarkGfm], rehypePlugins: [rehypeStripZwsp] }, fixCjkEmphasis(s)));

test("文字系统分类：按 script，不按语言", () => {
  assert.equal(scriptOf("看看双 11 各渠道的 ROAS"), "dense");
  assert.equal(scriptOf("先週の広告費"), "dense");
  assert.equal(scriptOf("그래도 화면이 비어 있어요"), "syllabic");
  assert.equal(scriptOf("หน้าจอยังว่างอยู่"), "syllabic");
  assert.equal(scriptOf("Por favor, analiza las ventas"), "alphabetic");
  assert.equal(scriptOf("Продажи за неделю"), "alphabetic");
  assert.equal(scriptOf("123 + 456"), "alphabetic");
  for (const s of ["포함", "包含", "含む", "รวม", "включает", "يشمل"]) assert.equal(hasNonLatinLetter(s), true, s);
  for (const s of ["includes", "incluye", "enthält", "chứa", "123 / ROAS"]) assert.equal(hasNonLatinLetter(s), false, s);
  assert.deepEqual(graphemes("ที่แล้ว"), ["ที่", "แ", "ล้", "ว"]);
  assert.equal(graphemes("👍🏽🇯🇵").length, 2);
});

test("#98 粗体：泰文等不用空格分词的文字也插零宽空格，星号不外露", () => {
  assert.equal(md("**สรุป:**ยอดขาย"), "<p><strong>สรุป:</strong>ยอดขาย</p>");
  assert.equal(md("ยอดขาย**(ประมาณ)**เดือนนี้"), "<p>ยอดขาย<strong>(ประมาณ)</strong>เดือนนี้</p>");
  assert.equal(md("**요약:**매출"), "<p><strong>요약:</strong>매출</p>");
  // 粗体里是泰文、后面接拉丁字母（「:」两边都不是泰文）
  assert.equal(md("- **ช่องทาง:**Meta และ Google"), "<ul>\n<li><strong>ช่องทาง:</strong>Meta และ Google</li>\n</ul>");
  assert.equal(md("Meta**(ประมาณ)**"), "<p>Meta<strong>(ประมาณ)</strong></p>");
  // 中日照旧；英文不动
  assert.equal(md("**规则内容：**每天 9 点检查"), "<p><strong>规则内容：</strong>每天 9 点检查</p>");
  assert.equal(fixCjkEmphasis("plain **bold:**text"), "plain **bold:**text");
});

test("#106 工作卡片兜底标题：「很短」按字素数算（泰文不再整句当 1 个词，韩文的追问不拿原话当标题）", () => {
  const ended = { kind: "app", active: false, target: { name: "Ontology Atlas" } };
  // 韩文：搭过这个应用、话很短 → 接着改「X」，不拿原话当标题
  assert.deepEqual(autoTaskTitle("그래도 화면이 비어 있어요", ended), { kind: "continue", target: "Ontology Atlas" });
  assert.deepEqual(autoTaskTitle("หน้าจอยังว่างอยู่", ended), { kind: "continue", target: "Ontology Atlas" });
  // 泰文说清楚了要做什么：以前 split(/\s+/) 只有 1 个「词」被判成很短，现在照旧用原话
  const th = "วิเคราะห์ยอดขายเดือนที่แล้วตามช่องทางและภูมิภาค";
  const t = autoTaskTitle(th, ended);
  assert.equal(t?.kind, "request", JSON.stringify(t));
  // 原有行为不变
  assert.deepEqual(autoTaskTitle("看看上周的投放", ended), { kind: "request", text: "看看上周的投放" });
  assert.deepEqual(autoTaskTitle("好", ended), { kind: "continue", target: "Ontology Atlas" });
  assert.deepEqual(autoTaskTitle("Compare last week's spend by channel", ended), { kind: "request", text: "Compare last week's spend by channel" });
});

test("#133 标题截断：按字素截（泰文的元音 / 声调不切开），韩文不再按 48 个字截；客套词表照旧", () => {
  const ko = requestPhrase("지난달 채널별 광고비와 매출, 전환율, 환불 금액을 모두 비교해서 표로 정리해 주세요");
  assert.ok(graphemeLength(ko) <= 30 && ko.endsWith("…"), ko);
  assert.ok(!/\s…$/.test(ko), ko);
  const th = requestPhrase("วิเคราะห์ยอดขายเดือนที่แล้วตามช่องทางและภูมิภาคพร้อมเปรียบเทียบกับปีที่แล้วด้วยค่ะ");
  assert.ok(graphemeLength(th) <= 30 && th.endsWith("…"), th);
  // 每个字素原样在原文里（没有切出孤立的组合符号）
  for (const g of graphemes(th.slice(0, -1))) assert.ok(!/^\p{M}/u.test(g), `孤立组合符号：${th}`);
  const es = requestPhrase("Por favor, analiza las ventas del mes pasado por canal, región y tienda para todo el año");
  assert.ok(es.startsWith("Por favor, analiza") && graphemeLength(es) <= 48 && es.endsWith("…"), es);
  // 断句走 Intl.Segmenter：版本号、小数里的点不断；问号断
  assert.equal(requestPhrase("Check v2.1 results by channel? Thanks"), "Check v2.1 results by channel");
  assert.equal(requestPhrase("请你帮我看看双 11 各渠道的 ROAS 好吗？顺便给个建议"), "看看双 11 各渠道的 ROAS");
});

test("#110 表单「可选」只看 required：没有按标题文字认「可选」的规则", () => {
  assert.equal("hasOptionalMark" in schemaForm, false);
});

test("#125 关系名：英文界面里关系名不是拉丁字母（中日韩泰…）时换成基数说法；中文 / 日文界面里谚文、泰文关系名也换", () => {
  const en = (p: { source: string; params: Record<string, unknown> }) => translate("en", p.source, p.params as Record<string, string | number>);
  assert.equal(linkVerb({ title: "포함" }, "en"), null);
  assert.equal(en(linkShort({ title: "포함", cardinality: "one_to_many" }, "en")), "has many");
  assert.equal(en(linkShort({ title: "รวม", cardinality: "many_to_one" }, "en")), "belongs to one");
  assert.equal(linkVerb({ title: "incluye" }, "en"), "incluye");
  assert.equal(linkVerb({ title: "포함" }, "zh"), null);
  assert.equal(translate("zh", linkShort({ title: "포함", cardinality: "one_to_many" }, "zh").source), "有多个");
  assert.equal(linkVerb({ title: "データー含む" }, "ja"), "データー含む");
  assert.equal(linkVerb({ title: "包含" }, "zh"), "包含");
  assert.equal(linkVerb({ title: "含む" }, "ja"), "含む");
  assert.equal(linkVerb({ title: "includes" }, "zh"), "includes");
});

test("#127 摘要 token 估算：谚文、泰文不再按 4 个字符 1 个 token 低估；拉丁字母照旧", () => {
  assert.equal(estimateTokens("abcdefgh"), 2);
  assert.equal(estimateTokens("广告活动"), 4);
  assert.ok(estimateTokens("광고 캠페인 매출") >= 7, String(estimateTokens("광고 캠페인 매출")));
  assert.ok(estimateTokens("ยอดขายตามช่องทาง") >= 8, String(estimateTokens("ยอดขายตามช่องทาง")));
});

test("#135 工具失败的人话：非拉丁字母写的原因照原样给人看；带错误码的先按错误码说", () => {
  assert.deepEqual(toolFailure("권한이 없습니다"), { kind: "message", text: "권한이 없습니다" });
  assert.deepEqual(toolFailure("ไม่มีสิทธิ์เข้าถึง"), { kind: "message", text: "ไม่มีสิทธิ์เข้าถึง" });
  const es = toolFailure('[{"type":"text","text":"{\\"error\\":{\\"code\\":403,\\"message\\":\\"Permiso denegado\\"}}"}]');
  assert.deepEqual(es, { kind: "http", status: 403, platformMessage: "Permiso denegado" });
  assert.equal(toolFailureView(es).params?.status, 403);
  assert.deepEqual(toolFailure('{"error":{"status":"PERMISSION_DENIED","message":"Permiso denegado"}}'), { kind: "http", status: 403, platformMessage: "Permiso denegado" });
  // 英文 / 堆栈原文照旧不给人看
  assert.deepEqual(toolFailure("fetch failed"), { kind: "unknown" });
  assert.equal(connectionFailureView("권한이 없습니다").key, "{reason}");
  assert.equal(connectionFailureView('{"error":{"code":401,"message":"Token expirado"}}').key, "凭据无效或已过期，请重新授权");
  // 断句走 Intl.Segmenter：泰文没有句号也不断错；括号里的句号不断
  assert.equal(firstSentence("권한이 없습니다. 관리자에게 문의하세요."), "권한이 없습니다.");
  assert.equal(firstSentence("格式不对（Invalid enum value. Expected 'a'）。再试"), "格式不对（Invalid enum value. Expected 'a'）。");
});

test("#149 MCP 报错归类：先读结构化的状态码 / 错误码，再看文字", () => {
  const ko = (structuredContent: unknown, text = "권한이 없습니다") => toCallResult({ isError: true, content: [{ type: "text", text }], structuredContent }, 1e6).status;
  assert.equal(ko({ error: { code: 403, message: "권한이 없습니다" } }), 403);
  assert.equal(ko({ status: 401 }), 401);
  assert.equal(ko(undefined, '{"error":{"status":"PERMISSION_DENIED","message":"권한이 없습니다"}}'), 403);
  assert.equal(ko(undefined, '{"error":{"code":"RESOURCE_EXHAUSTED","message":"요청이 너무 많습니다"}}'), 429);
  assert.equal(ko({ error: { code: 503 } }), 503);
  // 没有码：照旧按文字（英文关键词）；认不出 400
  assert.equal(ko(undefined, "Forbidden"), 403);
  assert.equal(ko(undefined), 400);
  assert.equal(errorStatusOf({ error: { code: -32602 } }), null, "JSON-RPC 错误码不是 HTTP 状态");
});

test("#155 标签宽度：按字素量（泰文、越南文的组合符号不另占宽度），截断不切开字素", () => {
  assert.equal(textWidth("ที่"), textWidth("a"));
  assert.equal(textWidth("Việt"), textWidth("Viet"));
  assert.equal(textWidth("한국"), textWidth("中国"));
  assert.equal(textWidth("渠道"), 26);
  assert.equal(textWidth("ab"), 15);
  const clipped = clipText("ยอดขายที่แล้วตามช่องทาง", 40);
  assert.ok(clipped.endsWith("…"));
  for (const g of graphemes(clipped.slice(0, -1))) assert.ok(!/^\p{M}/u.test(g), clipped);
});
