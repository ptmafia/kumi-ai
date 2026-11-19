/**
 * 表单分析（docs/superpowers/specs/2026-11-18-official-modules-design.md §7「分析」、§10、§14-1）：
 * 概览 / 漏斗 / 逐题、答卷列表与详情与删除、导出 CSV / XLSX、AI 报告（AI 只出规格与洞察，数字由程序算）、AI 翻译、JSON 导入。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { unzipSync, strFromU8 } from "fflate";
import { setupTestDb, teardownTestDb, countRows, findRow } from "./helpers/db.ts";
import { startApp } from "./helpers/scripted-model.ts";

await setupTestDb("forms-analytics");
await import("../server/assets/hooks");
const app = await startApp();
const { repo } = await import("../server/db/data-source.ts");
const { FormResponses } = await import("../server/db/entities.ts");
const { _setCompleteOnceForTests } = await import("../server/engine/complete.ts");
import { createBlankForm, createEnding, createQuestion, createStep, type FormDef } from "../shared/forms/form.ts";
import { computeAnalysis, variablesOf, type Row } from "../shared/forms/aiReport.ts";

after(async () => {
  _setCompleteOnceForTests(null);
  await app.close();
  await teardownTestDb();
});

/** 两步：第一步 姓名 / 邮箱 / NPS，第二步 留言 */
function twoStepDef(title: string): FormDef {
  const def = createBlankForm("zh-CN", title);
  const s1 = createStep(1);
  s1.items.push(createQuestion("text", "name"), createQuestion("email", "email"), createQuestion("nps", "nps_score"));
  const s2 = createStep(2);
  s2.items.push(createQuestion("textarea", "comment"));
  def.steps = [s1, s2];
  def.endings = [createEnding()];
  return def;
}

async function newForm(title: string): Promise<{ id: string; workspaceId: string }> {
  const c = await app.request("/forms", "POST", { name: title, def: twoStepDef(title) });
  assert.equal(c.status, 200, c.text);
  const p = await app.request(`/forms/${c.body.id}/publish`, "POST", {});
  assert.equal(p.status, 200, p.text);
  const row = await findRow("forms", { id: c.body.id });
  return { id: c.body.id, workspaceId: row.workspaceId };
}

let seq = 0;
/** 直接写一份答卷（step = 已走完几步；完成的是步数） */
async function addResponse(f: { id: string; workspaceId: string }, o: { complete: boolean; step: number; answers: Record<string, unknown>; at: number; locale?: string; source?: string; durationMs?: number }) {
  const id = `r_test${String(++seq).padStart(8, "0")}`;
  await repo(FormResponses).insert({
    id,
    formId: f.id,
    workspaceId: f.workspaceId,
    version: 1,
    answers: JSON.stringify(o.answers),
    locale: o.locale ?? "zh-CN",
    status: o.complete ? "complete" : "partial",
    endingId: null,
    durationMs: o.durationMs ?? 0,
    source: o.source ?? "link",
    clientId: "",
    meta: JSON.stringify({ utm_source: "newsletter" }),
    step: o.step,
    device: "desktop",
    objectId: null,
    createdAt: o.at,
    updatedAt: o.at,
  });
  return id;
}

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 10, 10, 3, 0, 0);

/** 5 份：3 完整（NPS 9 / 10 / 3），2 停在第 1 步（还没走完第 1 步） */
async function seedFive(f: { id: string; workspaceId: string }) {
  const ids = [
    await addResponse(f, { complete: true, step: 2, at: T0, durationMs: 60_000, answers: { name: "李雷", email: "li@example.com", nps_score: 9, comment: "物流很快，包装也好" } }),
    await addResponse(f, { complete: true, step: 2, at: T0 + DAY, durationMs: 120_000, answers: { name: "韩梅梅", email: "han@example.com", nps_score: 10, comment: "物流很快" } }),
    await addResponse(f, { complete: true, step: 2, at: T0 + 2 * DAY, durationMs: 90_000, locale: "en-US", source: "embed", answers: { name: "=cmd", email: "x@example.com", nps_score: 3, comment: "too slow, \"bad\"" } }),
    await addResponse(f, { complete: false, step: 0, at: T0 + DAY, answers: { name: "王" } }),
    await addResponse(f, { complete: false, step: 0, at: T0 + 2 * DAY, answers: {} }),
  ];
  return ids;
}

test("stats funnel and per-question", async () => {
  const f = await newForm("满意度");
  const ids = await seedFive(f);
  const r = await app.request(`/forms/${f.id}/stats`);
  assert.equal(r.status, 200, r.text);
  const s = r.body;
  assert.equal(s.total, 5);
  assert.equal(s.complete, 3);
  assert.equal(s.partial, 2);
  assert.equal(s.completionRate, 3 / 5);
  assert.equal(s.avgDurationMs, 90_000);
  assert.deepEqual(s.funnel.map((x: any) => x.count), [5, 3, 3]);
  assert.ok(s.funnel.every((x: any) => typeof x.label === "string" && x.label));
  const nps = s.questions.find((q: any) => q.key === "nps_score");
  assert.equal(nps.answered, 3);
  assert.equal(nps.data.kind, "nps");
  assert.equal(nps.data.dist[9], 1);
  assert.equal(nps.data.dist[10], 1);
  assert.equal(nps.data.dist[3], 1);
  assert.equal(nps.data.promoters, 2);
  assert.equal(nps.data.detractors, 1);
  assert.equal(nps.data.score, 33);
  const comment = s.questions.find((q: any) => q.key === "comment");
  assert.equal(comment.data.kind, "text");
  assert.equal(comment.data.recent.length, 3);

  // 筛选：区间只含第一天；按答案筛选；按语言筛选
  const day0 = new Date(T0).toISOString().slice(0, 10);
  const one = await app.request(`/forms/${f.id}/stats?from=${day0}&to=${day0}`);
  assert.equal(one.body.total, 1);
  assert.equal(one.body.daily.length, 1);
  const byAnswer = await app.request(`/forms/${f.id}/stats?filters=${encodeURIComponent(JSON.stringify([{ key: "nps_score", value: "10" }]))}`);
  assert.equal(byAnswer.body.complete, 1);
  const byLocale = await app.request(`/forms/${f.id}/stats?locale=en-US`);
  assert.equal(byLocale.body.total, 1);

  // 答卷列表：分页、检索、详情、删除
  const p1 = await app.request(`/forms/${f.id}/responses?limit=2`);
  assert.equal(p1.status, 200, p1.text);
  assert.equal(p1.body.total, 5);
  assert.equal(p1.body.items.length, 2);
  assert.ok(p1.body.nextCursor);
  const p2 = await app.request(`/forms/${f.id}/responses?limit=2&cursor=${encodeURIComponent(p1.body.nextCursor)}`);
  assert.equal(p2.body.items.length, 2);
  assert.ok(!p2.body.items.some((x: any) => p1.body.items.some((y: any) => y.id === x.id)));
  const found = await app.request(`/forms/${f.id}/responses?q=${encodeURIComponent("包装")}`);
  assert.deepEqual(found.body.items.map((x: any) => x.id), [ids[0]]);
  const d = await app.request(`/forms/${f.id}/responses/${ids[0]}`);
  assert.equal(d.status, 200, d.text);
  assert.equal(d.body.answers.nps_score, 9);
  assert.ok(d.body.items.some((x: any) => x.key === "nps_score" && x.display === "9"));

  const viewer = await app.addMember("viewer");
  const denied = await app.request(`/forms/${f.id}/responses/${ids[4]}`, "DELETE", undefined, viewer);
  assert.equal(denied.status, 403);
  const del = await app.request(`/forms/${f.id}/responses/${ids[4]}`, "DELETE");
  assert.equal(del.status, 200, del.text);
  assert.equal(await countRows("form_responses", { formId: f.id }), 4);
  assert.equal((await app.request(`/forms/${f.id}/responses/${ids[4]}`)).status, 404);
});

test("export csv has header by key", async () => {
  const f = await newForm("导出");
  await seedFive(f);
  const csv = await fetch(`${app.base}/api/forms/${f.id}/export?format=csv`, { headers: { cookie: app.cookie, "x-workspace-id": app.workspace } });
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get("content-type") || "", /text\/csv/);
  assert.match(csv.headers.get("content-disposition") || "", /attachment/);
  const bytes = new Uint8Array(await csv.arrayBuffer());
  assert.deepEqual([...bytes.slice(0, 3)], [0xef, 0xbb, 0xbf], "UTF-8 BOM");
  const text = new TextDecoder().decode(bytes.slice(3));
  const lines = text.trim().split("\r\n");
  const header = lines[0]!.split(",");
  for (const k of ["response_id", "status", "name", "email", "nps_score", "comment", "utm_source"]) assert.ok(header.includes(k), `表头有 ${k}`);
  assert.equal(lines.length, 6);
  assert.ok(text.includes(`"too slow, ""bad"""`), "含逗号与引号的单元格按 CSV 规则转义");
  assert.ok(text.includes("'=cmd"), "以 = 开头的单元格前面加 ' 防公式");

  const x = await fetch(`${app.base}/api/forms/${f.id}/export?format=xlsx`, { headers: { cookie: app.cookie, "x-workspace-id": app.workspace } });
  assert.equal(x.status, 200);
  assert.match(x.headers.get("content-type") || "", /spreadsheetml/);
  const files = unzipSync(new Uint8Array(await x.arrayBuffer()));
  assert.ok(files["[Content_Types].xml"] && files["xl/workbook.xml"]);
  const sheet = strFromU8(files["xl/worksheets/sheet1.xml"]!);
  assert.ok(sheet.includes(">nps_score</t>"));
  assert.ok(sheet.includes(">韩梅梅</t>"));
  assert.ok(sheet.includes("too slow, &quot;bad&quot;"));

  assert.equal((await app.request(`/forms/${f.id}/export?format=pdf`)).status, 400);
});

test("report numbers come from program", async () => {
  const f = await newForm("报告");
  await seedFive(f);
  const calls: Array<{ system: string; user: string; source: string }> = [];
  _setCompleteOnceForTests(async (_ctx, p, o) => {
    calls.push({ system: p.system, user: String(p.user), source: o.source });
    if (calls.length === 1 || p.system.includes('"mode"')) {
      if (p.system.includes('"mode"')) return `<reply>NPS 推荐者多。</reply><json>{"mode":"answer"}</json>`;
      return `<reply>看 NPS 的分布。</reply><json>{"clarify":null,"title":"NPS 分布","analyses":[{"id":"a1","type":"distribution","title":"推荐意愿","var":"nps_score"},{"id":"a2","type":"bogus","title":"x"}]}</json>`;
    }
    // 洞察：模型自己编了数字，结果里的数字仍然只来自程序
    return `<json>{"summary":["推荐者占多数"],"insights":{"a1":{"plain":"多数人愿意推荐（平均 99 分）","technical":"n=3"}},"caveats":["人数少，仅供参考"]}</json>`;
  });
  try {
    const r = await app.request(`/forms/${f.id}/reports`, "POST", { ask: "大家愿不愿意推荐我们？" });
    assert.equal(r.status, 200, r.text);
    assert.equal(calls.length, 2);
    assert.ok(calls.every((c) => c.source === "form_report"));
    const saved = r.body.report;
    assert.ok(saved.id);
    assert.equal(saved.title, "NPS 分布");
    assert.equal(saved.report.n, 3);
    assert.equal(saved.report.sections.length, 1, "不认识的分析类型丢掉");
    // 程序独立算一遍，结果完全一致
    const def = twoStepDef("报告");
    const rows: Row[] = [9, 10, 3].map((n) => ({ answers: { nps_score: n }, locale: "zh-CN", device: "desktop", channel: "link" }));
    const expected = computeAnalysis({ id: "a1", type: "distribution", title: "推荐意愿", var: "nps_score" }, def, variablesOf(def, rows), rows);
    assert.deepEqual(saved.report.sections[0].result, JSON.parse(JSON.stringify(expected)));
    assert.equal(saved.report.sections[0].insight, "多数人愿意推荐（平均 99 分）");
    // 洞察那一次调用看到的是程序算好的结果
    assert.ok(calls[1]!.user.includes('"buckets"'));

    // 追问（只回答，不改报告）
    const fu = await app.request(`/forms/${f.id}/reports/${saved.id}/followup`, "POST", { ask: "推荐者是什么意思？" });
    assert.equal(fu.status, 200, fu.text);
    assert.equal(fu.body.reply, "NPS 推荐者多。");
    assert.equal(fu.body.report.chat.length, 4);

    const list = await app.request(`/forms/${f.id}/reports`);
    assert.equal(list.body.reports.length, 1);
    const html = await fetch(`${app.base}/api/forms/${f.id}/reports/${saved.id}/html`, { headers: { cookie: app.cookie, "x-workspace-id": app.workspace } });
    assert.equal(html.status, 200);
    const page = await html.text();
    assert.match(page, /^<!doctype html>/i);
    assert.ok(page.includes("NPS 分布") && page.includes("多数人愿意推荐"));
    assert.ok(!page.includes("<script"), "导出的 HTML 不带脚本");

    const viewer = await app.addMember("viewer");
    assert.equal((await app.request(`/forms/${f.id}/reports`, "POST", { ask: "x" }, viewer)).status, 403);
    assert.equal((await app.request(`/forms/${f.id}/reports/${saved.id}`, "DELETE")).status, 200);
    assert.equal(await countRows("form_reports", { formId: f.id }), 0);
  } finally {
    _setCompleteOnceForTests(null);
  }
});

test("report needs at least 3 complete responses", async () => {
  const f = await newForm("太少");
  _setCompleteOnceForTests(async () => {
    throw new Error("不该调用模型");
  });
  try {
    const r = await app.request(`/forms/${f.id}/reports`, "POST", { ask: "分析一下" });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, "not_enough_data");
  } finally {
    _setCompleteOnceForTests(null);
  }
});

test("translate fills missing locales", async () => {
  const def0 = twoStepDef("翻译");
  // 题目默认带多语言文字：第一题只留中文，看它被补上；其余已有英文的保持不动
  (def0.steps[0]!.items[0] as any).title = { "zh-CN": "你的名字" };
  const keptEn = (def0.steps[0]!.items[2] as any).title["en-US"];
  const c = await app.request("/forms", "POST", { name: "翻译", def: def0 });
  const id = c.body.id;
  const before = c.body.draftRev;
  const sources: string[] = [];
  _setCompleteOnceForTests(async (_ctx, p, o) => {
    sources.push(o.source);
    const items = JSON.parse(p.user as string) as Record<string, string>;
    return JSON.stringify(Object.fromEntries(Object.entries(items).map(([k, v]) => [k, `EN:${v}`])));
  });
  try {
    const r = await app.request(`/forms/${id}/translate`, "POST", { locales: ["en-US"] });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.missing, 0);
    assert.ok(r.body.translated > 0);
    assert.equal(r.body.rev, before + 1);
    assert.ok(sources.every((s) => s === "form_translate"));
    const g = await app.request(`/forms/${id}`);
    const draft = g.body.draft as FormDef;
    assert.ok(draft.locales.includes("en-US"));
    assert.equal(draft.title["en-US"], `EN:${draft.title["zh-CN"]}`);
    const q = draft.steps[0]!.items[0] as any;
    assert.equal(q.title["en-US"], "EN:你的名字");
    if (keptEn) assert.equal((draft.steps[0]!.items[2] as any).title["en-US"], keptEn, "已有的译文不覆盖");
    // 再翻一次：都有译文了，不调用模型、不改草稿
    sources.length = 0;
    const again = await app.request(`/forms/${id}/translate`, "POST", { locales: ["en-US"] });
    assert.equal(again.body.translated, 0);
    assert.equal(sources.length, 0);
    assert.equal(again.body.rev, before + 1);
    assert.equal((await app.request(`/forms/${id}/translate`, "POST", { locales: ["xx-XX"] })).status, 400);
  } finally {
    _setCompleteOnceForTests(null);
  }
});

test("import creates published form with responses", async () => {
  const at = "2025-05-01T08:00:00.000Z";
  const json = {
    form: twoStepDef("导入的调研"),
    responses: [
      { answers: { name: "甲", nps_score: 8, unknown_field: "丢掉" }, submittedAt: at, durationMs: 30_000, locale: "zh-CN" },
      { answers: { name: "乙", nps_score: 6 }, submittedAt: "2025-05-02T08:00:00.000Z" },
    ],
  };
  const r = await app.request("/forms/import", "POST", { json: JSON.stringify(json) });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.publishedVersion, 1);
  assert.equal(r.body.status, "paused");
  assert.equal(r.body.name, "导入的调研");
  const rows = await repo(FormResponses).find({ where: { formId: r.body.id }, order: { createdAt: "ASC" } });
  assert.equal(rows.length, 2);
  assert.ok(rows.every((x) => x.source === "import" && x.status === "complete" && x.version === 1));
  assert.equal(rows[0]!.createdAt, Date.parse(at));
  assert.deepEqual(JSON.parse(rows[0]!.answers), { name: "甲", nps_score: 8 });
  const s = await app.request(`/forms/${r.body.id}/stats`);
  assert.equal(s.body.complete, 2);

  // 答案不合法：整次不生效
  const bad = await app.request("/forms/import", "POST", { json: { ...json, responses: [{ answers: { nps_score: 42 } }] } });
  assert.equal(bad.status, 400);
  assert.equal(await countRows("assets", { name: "导入的调研", kind: "form" }), 1);
  // 查看者不能导入
  const viewer = await app.addMember("viewer");
  assert.equal((await app.request("/forms/import", "POST", { json }, viewer)).status, 403);
});

test("module_stats adapter returns full stats", async () => {
  const f = await newForm("看数");
  await seedFive(f);
  const { formAdapter } = await import("../server/forms/adapter.ts");
  const ctx = { workspaceId: f.workspaceId, userId: (await findRow("assets", { id: f.id })).ownerId, role: "owner" as const };
  const s: any = await formAdapter.stats(ctx, f.id);
  assert.deepEqual(s.funnel.map((x: any) => x.count), [5, 3, 3]);
  assert.equal(s.complete, 3);
  assert.ok(Array.isArray(s.questions));
});

test("form-designer skill reference stays in sync with FORM_SCHEMA_DOC", async () => {
  const { readFileSync } = await import("node:fs");
  const { FORM_SCHEMA_DOC } = await import("../shared/forms/aiEdit.ts");
  const md = readFileSync(new URL("../server/engine/builtin-skills/form-designer/references/schema.md", import.meta.url), "utf8");
  assert.ok(md.includes(FORM_SCHEMA_DOC), "references/schema.md 要包含最新的 FORM_SCHEMA_DOC（改了结构说明就重新生成）");
  const skill = readFileSync(new URL("../server/engine/builtin-skills/form-designer/SKILL.md", import.meta.url), "utf8");
  for (const tool of ["ask_user", "module_create", "module_edit", "module_publish", "module_stats", "references/schema.md"]) assert.ok(skill.includes(tool), `技能里写到 ${tool}`);
  const gen = readFileSync(new URL("../server/engine/builtin-skills.generated.ts", import.meta.url), "utf8");
  assert.ok(gen.includes("references/schema.md"), "npm run gen:skills 已把参考文件打进去");
});

test("counts are full when answers are capped; list pages through every response", async () => {
  const f = await newForm("超过上限");
  const ids = await seedFive(f);
  const { _setReadCapForTests } = await import("../server/forms/analytics.ts");
  _setReadCapForTests(2);
  try {
    const s = (await app.request(`/forms/${f.id}/stats`)).body;
    assert.equal(s.total, 5);
    assert.equal(s.complete, 3);
    assert.deepEqual(s.funnel.map((x: any) => x.count), [5, 3, 3]);
    assert.equal(s.avgDurationMs, 90_000);
    assert.equal(s.medianDurationMs, 90_000);
    assert.equal(s.daily.reduce((a: number, d: any) => a + d.complete, 0) >= 0, true);
    assert.equal(s.breakdown.devices.desktop, 3);
    assert.equal(s.truncated, true, "逐题只读了最新 2 份");
    assert.equal(s.questions.find((q: any) => q.key === "nps_score").answered, 2);
    // 有区间时每天的完成数也来自数据库
    const day0 = new Date(T0).toISOString().slice(0, 10);
    const day2 = new Date(T0 + 2 * DAY).toISOString().slice(0, 10);
    const ranged = (await app.request(`/forms/${f.id}/stats?from=${day0}&to=${day2}`)).body;
    assert.deepEqual(ranged.daily.map((d: any) => d.complete), [1, 1, 1]);
    // 东八区：T0 是 11:00，仍在同一天
    const tz = (await app.request(`/forms/${f.id}/stats?from=${day0}&to=${day2}&tz=480`)).body;
    assert.deepEqual(tz.daily.map((d: any) => d.complete), [1, 1, 1]);

    // 列表：游标下推到数据库，翻得到全部 5 份
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const p = await app.request(`/forms/${f.id}/responses?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
      assert.equal(p.body.total, 5);
      assert.equal(p.body.truncated, false);
      seen.push(...p.body.items.map((x: any) => x.id));
      cursor = p.body.nextCursor;
    } while (cursor);
    assert.deepEqual([...seen].sort(), [...ids].sort());
  } finally {
    _setReadCapForTests(null);
  }
});

test("public partial after step 1 stores step 1 and counts in the funnel", async () => {
  const f = await newForm("分步");
  const code = (await app.request(`/forms/${f.id}`)).body.code;
  // 填写端走完第 1 步时发出的请求体（server/forms/runtime/src/index.ts buildBody(false)）
  const body = { responseId: "r_stepone00001", complete: false, locale: "zh-CN", answers: { name: "李", nps_score: 8 }, stepIndex: 1, durationMs: 5000, clientId: "c_browser0099", source: "link", meta: { page_url: "https://example.com/" } };
  const r = await fetch(`${app.base}/api/public/forms/${code}/responses`, { method: "POST", headers: { "content-type": "application/json", origin: app.base }, body: JSON.stringify(body) });
  assert.equal(r.status, 200, await r.text());
  const row = await findRow("form_responses", { id: "r_stepone00001" });
  assert.equal(Number(row.step), 1);
  assert.equal(row.status, "partial");
  const s = (await app.request(`/forms/${f.id}/stats`)).body;
  assert.deepEqual(s.funnel.map((x: any) => x.count), [1, 1, 0]);
});
