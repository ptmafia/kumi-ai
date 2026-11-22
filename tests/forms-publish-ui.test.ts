// 表单发布面与分析页的纯函数（docs/superpowers/specs/2026-11-18-official-modules-design.md §7「发布」「分析」「本体」、§14-3、§14-4，静态稿 04）：
//   - 放到网站上：内嵌 / 弹窗 / 手动触发的代码用公开链接所在的地址加载 embed.js、带公开码；弹窗的触发方式与频率写成脚本属性；
//   - 答卷去哪：本体里两个类型的状态写成人话（没发布表单、类型在草稿里等本体发布、线索要所有者同意保存联系方式、正在写入）；
//   - 分析的筛选换成查询参数。
import test from "node:test";
import assert from "node:assert/strict";
import { createBlankForm, createQuestion } from "../shared/forms/form.ts";
import { apiExample, embedJsUrl, embedSnippet, manualSnippet, popupSnippet, popupTrigger } from "../src/features/forms/publish/snippets.ts";
import { ontologyStatus } from "../src/features/forms/publish/ontologyStatus.ts";
import { DEFAULT_FILTERS, filterQuery, rangeOf } from "../src/features/forms/analytics/filters.ts";

const PAGE = "https://kumi.example.com/f/abc123xyz0";

test("embed snippet uses public url and code", () => {
  assert.equal(embedJsUrl(PAGE), "https://kumi.example.com/f/embed.js");
  // 部署在子路径下时也只换掉最后的 /f/<code>
  assert.equal(embedJsUrl("https://h.example.com/kumi/f/abc123xyz0"), "https://h.example.com/kumi/f/embed.js");
  const s = embedSnippet(PAGE, "abc123xyz0");
  assert.match(s, /<div id="kumi-form-abc123xyz0"><\/div>/);
  assert.match(s, /src="https:\/\/kumi\.example\.com\/f\/embed\.js"/);
  assert.match(s, /data-form="abc123xyz0"/);
  assert.match(s, /data-target="#kumi-form-abc123xyz0"/);
  assert.doesNotMatch(s, /data-mode/, "内嵌是默认模式，不写 data-mode");
});

test("popup config serializes trigger and frequency", () => {
  assert.equal(popupTrigger({ trigger: "delay", delay: 8, scroll: 50, frequency: "once" }), "delay:8");
  assert.equal(popupTrigger({ trigger: "scroll", delay: 8, scroll: 60, frequency: "once" }), "scroll:60");
  assert.equal(popupTrigger({ trigger: "exit", delay: 8, scroll: 60, frequency: "once" }), "exit");
  assert.equal(popupTrigger({ trigger: "immediate", delay: 8, scroll: 60, frequency: "once" }), "immediate");
  // 越界的值收回到合法范围（延时 0–600 秒、滚动 1–100%）
  assert.equal(popupTrigger({ trigger: "delay", delay: -3, scroll: 50, frequency: "once" }), "delay:0");
  assert.equal(popupTrigger({ trigger: "scroll", delay: 5, scroll: 300, frequency: "once" }), "scroll:100");
  const s = popupSnippet(PAGE, "abc123xyz0", { trigger: "delay", delay: 8, scroll: 50, frequency: "session" });
  assert.match(s, /data-mode="popup"/);
  assert.match(s, /data-trigger="delay:8"/);
  assert.match(s, /data-frequency="session"/);
  assert.match(s, /data-form="abc123xyz0"/);
  const m = manualSnippet(PAGE, "abc123xyz0");
  assert.match(m, /data-trigger="manual"/);
  assert.match(m, /KumiForm\.open\('abc123xyz0'\)/);
  // 手动打开不受频率限制
  assert.match(m, /data-frequency="always"/);
});

test("api example posts to submit api with key header", () => {
  const def = createBlankForm("zh-CN", "t");
  def.steps[0]!.items = [createQuestion("nps", "nps"), createQuestion("email", "email")];
  const s = apiExample("https://kumi.example.com/api/public/forms/abc/responses", def);
  assert.match(s, /curl -X POST 'https:\/\/kumi\.example\.com\/api\/public\/forms\/abc\/responses'/);
  assert.match(s, /x-submit-key: <KEY>/);
  assert.match(s, /"complete": true/);
  assert.match(s, /"nps": 9/);
  assert.match(s, /"email": "test@example\.com"/);
  // 全部题目都列出（不止前几题）
  for (const k of ["nps", "email"]) assert.match(s, new RegExp(`"${k}":`));
});

test("snippets escape attribute values", () => {
  const s = embedSnippet('https://h.example.com/f/a"b<c', 'a"b<c');
  assert.doesNotMatch(s, /data-form="a"b/);
  assert.match(s, /data-form="a&quot;b&lt;c"/);
  assert.match(manualSnippet(PAGE, "x');alert(1);//"), /KumiForm\.open\('xalert1'\)/);
});

const withContact = () => {
  const def = createBlankForm("zh-CN", "t");
  def.steps[0]!.items.push(createQuestion("email", "email"));
  return def;
};

test("ontology status text for unpublished types", () => {
  const on = { responses: true, leads: true };
  // 表单还没发布：类型在第一次发布时准备
  const before = ontologyStatus({ settings: on, def: withContact(), formPublished: false, onto: { published: [], draft: [] } });
  assert.equal(before.responses.state, "after_publish");
  assert.equal(before.leads.state, "after_publish");
  // 发布了、两个类型都在草稿里：答卷等本体发布；线索写明要所有者同意保存联系方式
  const draft = ontologyStatus({ settings: on, def: withContact(), formPublished: true, onto: { published: [], draft: ["form_response", "lead"] } });
  assert.equal(draft.responses.state, "draft");
  assert.match(draft.responses.text, /等本体发布后开始写入/);
  assert.equal(draft.leads.state, "draft");
  assert.match(draft.leads.text, /工作空间所有者.*同意保存联系方式/);
  assert.equal(draft.needsOntologyPage, true);
  // 已发布：正在写入
  const live = ontologyStatus({ settings: on, def: withContact(), formPublished: true, onto: { published: ["form_response", "lead"], draft: [] } });
  assert.equal(live.responses.state, "live");
  assert.equal(live.leads.state, "live");
  assert.equal(live.needsOntologyPage, false);
  // 关掉的、没有联系方式题的、看不到本体的
  const off = ontologyStatus({ settings: { responses: false, leads: true }, def: createBlankForm("zh-CN", "t"), formPublished: true, onto: null });
  assert.equal(off.responses.state, "off");
  assert.equal(off.leads.state, "no_contact");
  const unknown = ontologyStatus({ settings: on, def: withContact(), formPublished: true, onto: null });
  assert.equal(unknown.responses.state, "unknown");
  // 发布了但本体里两边都没有（发布人没有本体编辑权限）
  const missing = ontologyStatus({ settings: on, def: withContact(), formPublished: true, onto: { published: [], draft: [] } });
  assert.equal(missing.responses.state, "missing");
  assert.equal(missing.needsOntologyPage, true);
});

test("analytics filters become query params", () => {
  const now = new Date(2026, 10, 19, 10, 0, 0);
  assert.deepEqual(rangeOf({ ...DEFAULT_FILTERS, preset: "7d" }, now), { from: "2026-11-13", to: "2026-11-19" });
  assert.deepEqual(rangeOf({ ...DEFAULT_FILTERS, preset: "all" }, now), null);
  const q = new URLSearchParams(filterQuery({ ...DEFAULT_FILTERS, preset: "30d", status: "all", source: "embed", answers: [{ key: "q1", value: "a" }], q: " 气味 " }, now));
  assert.equal(q.get("from"), "2026-10-21");
  assert.equal(q.get("to"), "2026-11-19");
  assert.equal(q.get("tz"), String(-now.getTimezoneOffset()));
  assert.equal(q.get("status"), "all");
  assert.equal(q.get("source"), "embed");
  assert.equal(q.get("filters"), JSON.stringify([{ key: "q1", value: "a" }]));
  assert.equal(q.get("q"), "气味");
  assert.equal(q.get("locale"), null);
  const all = new URLSearchParams(filterQuery({ ...DEFAULT_FILTERS, preset: "all" }, now));
  assert.equal(all.get("from"), null);
  assert.equal(all.get("status"), "complete");
});

test("module_publish approval card renders url, changes and blocking items", async () => {
  (globalThis as { localStorage?: unknown }).localStorage ??= { getItem: () => null, setItem: () => {} };
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { ModulePublishPreview, modulePublishSummary } = await import("../src/features/modules/ModulePublishPreview.tsx");
  const data = { assetId: "form_1", module: "form" as const, name: "满意度", action: "publish" as const, url: PAGE, summary: ["新增题目「来源」"], blocking: ["还没有题目"] };
  const html = renderToStaticMarkup(createElement(ModulePublishPreview, { data }));
  assert.match(html, /data-module-publish-preview="publish"/);
  assert.ok(html.includes(PAGE));
  assert.match(html, /新增题目「来源」/);
  assert.match(html, /role="alert"[\s\S]*还没有题目/);
  // 标题带目标地址（主机 + 路径，不写协议）：表单的目标就是公开链接；没有地址（还没生成链接）时不出现空地址
  assert.deepEqual(modulePublishSummary(data), { title: "发布「满意度」到 kumi.example.com/f/abc123xyz0", confirm: "发布" });
  assert.deepEqual(modulePublishSummary({ ...data, url: undefined }), { title: "发布「满意度」", confirm: "发布" });
  assert.deepEqual(modulePublishSummary({ ...data, url: "" }), { title: "发布「满意度」", confirm: "发布" });
  assert.equal(modulePublishSummary({ ...data, action: "pause" }).title, "暂停「满意度」");
});
