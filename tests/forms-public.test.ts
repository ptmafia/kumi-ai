/**
 * 表单公开端（docs/superpowers/specs/2026-11-18-official-modules-design.md §7「公开端」「本体」、§9、§14-4）：
 * 匿名提交（CSRF 之前、自带 CORS、不认 Cookie）、收集规则拒收、分步提交、填写页 / 预览页、答卷与线索进本体、runtime 生成物与源同步。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, request as httpRequest } from "node:http";
import { readFileSync } from "node:fs";
import { setupTestDb, teardownTestDb, seedWorkspace, countRows, findRow } from "./helpers/db.ts";
import { startApp } from "./helpers/scripted-model.ts";

await setupTestDb("forms-public");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const app = await startApp();
const { handlePublicModules } = await import("../server/modules/public-router.ts");
const { resetFormRateLimits } = await import("../server/forms/public.ts");
const net = await import("../server/network.ts");
const svc = await import("../server/forms/service.ts");
const onto = await import("../server/forms/ontology.ts");
const { saveDraft: saveOntologyDraft, getOntology, ensureCore } = await import("../server/ontology/defs.ts");
const { publish: publishOntology } = await import("../server/ontology/publish.ts");
const { grantConsent } = await import("../server/ontology/consents.ts");
import { createBlankForm, createEnding, createQuestion, createStep, type FormDef } from "../shared/forms/form.ts";

// /f/* 页面（生产里由 server/index.ts 交给 public-router）
const pages = createServer((req, res) => {
  void (async () => {
    if (!(await handlePublicModules(req, res, new URL(req.url || "/", "http://localhost")))) res.writeHead(404).end();
  })();
});
await new Promise<void>((r) => pages.listen(0, "127.0.0.1", r));
const pagesBase = `http://127.0.0.1:${(pages.address() as any).port}`;

after(async () => {
  await app.close();
  await new Promise<void>((r) => pages.close(() => r()));
  await teardownTestDb();
});

/** 两步：第一步 姓名 / 邮箱 / NPS（必填），第二步 留言 */
function twoStepDef(title: string): FormDef {
  const def = createBlankForm("zh-CN", title);
  const s1 = createStep(1);
  const nps = createQuestion("nps", "nps_score");
  nps.required = true;
  s1.items.push(createQuestion("text", "name"), createQuestion("email", "email"), nps);
  const s2 = createStep(2);
  s2.items.push(createQuestion("textarea", "comment"));
  def.steps = [s1, s2];
  def.endings = [createEnding()];
  return def;
}

async function newForm(title = "公开测试"): Promise<{ id: string; code: string }> {
  const c = await app.request("/forms", "POST", { name: title, def: twoStepDef(title) });
  assert.equal(c.status, 200, c.text);
  const p = await app.request(`/forms/${c.body.id}/publish`, "POST", {});
  assert.equal(p.status, 200, p.text);
  const g = await app.request(`/forms/${c.body.id}`);
  return { id: c.body.id, code: g.body.code };
}

const settings = (id: string, collect: Record<string, unknown>) => app.request(`/forms/${id}/settings`, "PUT", { settings: { collect } });

/** 匿名提交：headers 自己给（不带 Origin = 接口调用） */
async function submit(code: string, body: Record<string, unknown>, headers: Record<string, string> = { origin: app.base }) {
  const r = await fetch(`${app.base}/api/public/forms/${code}/responses`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  const text = await r.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* 不是 JSON */
  }
  return { status: r.status, body: json, headers: r.headers, text };
}

/** 不带 Origin 的提交（node:http，避免运行时自动补头） */
function submitNoOrigin(code: string, body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: any }> {
  const u = new URL(`${app.base}/api/public/forms/${code}/responses`);
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: u.hostname, port: u.port, path: u.pathname, method: "POST", headers: { "content-type": "application/json", ...headers } }, (res) => {
      let s = "";
      res.on("data", (c) => (s += c));
      res.on("end", () => resolve({ status: res.statusCode!, body: s ? JSON.parse(s) : null }));
    });
    req.on("error", reject);
    req.end(JSON.stringify(body));
  });
}

const full = (extra: Record<string, unknown> = {}) => ({ answers: { name: "王小明", email: "wang@example.com", nps_score: 9, comment: "很好" }, complete: true, locale: "zh-CN", ...extra });

test("cross-origin submit passes without csrf and ignores cookies", async () => {
  await resetFormRateLimits();
  const f = await newForm();
  assert.equal((await settings(f.id, { allowedOrigins: ["https://shop.example.jp"] })).status, 200);
  // 预检
  const pre = await fetch(`${app.base}/api/public/forms/${f.code}/responses`, { method: "OPTIONS", headers: { origin: "https://shop.example.jp", "access-control-request-method": "POST" } });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get("access-control-allow-origin"), "https://shop.example.jp");
  // 带着登录 Cookie 从外站提交：不触发 CSRF，也不按登录态认人
  const r = await submit(f.code, full({ source: "embed", responseId: "r_crossorigin01" }), { origin: "https://shop.example.jp", cookie: app.cookie });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.responseId, "r_crossorigin01");
  assert.equal(r.headers.get("access-control-allow-origin"), "https://shop.example.jp");
  assert.equal(r.headers.get("access-control-allow-credentials"), null);
  assert.equal(r.headers.get("set-cookie"), null);
  assert.equal(r.headers.get("x-content-type-options"), "nosniff");
  const row = await findRow("form_responses", { id: "r_crossorigin01" });
  assert.equal(row.source, "embed");
  assert.equal(row.status, "complete");
  assert.equal(row.formId, f.id);
  assert.equal(Number(row.step), 2);
  // 白名单为空：任何网站都行，回 *
  assert.equal((await settings(f.id, { allowedOrigins: [] })).status, 200);
  const any = await submit(f.code, full(), { origin: "https://other.example.com" });
  assert.equal(any.status, 200, any.text);
  assert.equal(any.headers.get("access-control-allow-origin"), "*");
});

test("rate limit by ip + code comes before any form lookup", async () => {
  await resetFormRateLimits();
  // 不存在的表单码：没被限流时是 404（查过库）；超过每分钟请求数后直接 429，不再查表单
  const code = "zzzzzzzzzz";
  for (let i = 0; i < 600; i += 50) {
    const batch = await Promise.all(Array.from({ length: 50 }, () => submit(code, full(), { origin: "https://shop.example.jp" })));
    for (const r of batch) assert.equal(r.status, 404, r.text);
  }
  const limited = await submit(code, full(), { origin: "https://shop.example.jp" });
  assert.equal(limited.status, 429, limited.text);
  assert.equal(limited.body.code, "rate_limited");
  assert.equal(limited.headers.get("retry-after"), "60");
  assert.equal(limited.headers.get("access-control-allow-origin"), "https://shop.example.jp");
  await resetFormRateLimits();
});

test("api submit needs x-submit-key", async () => {
  await resetFormRateLimits();
  const f = await newForm();
  const none = await submitNoOrigin(f.code, full());
  assert.equal(none.status, 401);
  assert.equal(none.body.code, "bad_submit_key");
  const key = (await app.request(`/forms/${f.id}/submit-key`, "POST")).body.key as string;
  const wrong = await submitNoOrigin(f.code, full(), { "x-submit-key": "sk_wrong" });
  assert.equal(wrong.body.code, "bad_submit_key");
  const ok = await submitNoOrigin(f.code, full(), { "x-submit-key": key });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal((await findRow("form_responses", { id: ok.body.responseId })).source, "api");
});

test("forward is sent by the server, never to the browser", async () => {
  await resetFormRateLimits();
  const got: { headers: Record<string, unknown>; body: any }[] = [];
  const hook = createServer((req, res) => {
    let s = "";
    req.on("data", (c) => (s += c));
    req.on("end", () => {
      got.push({ headers: req.headers, body: JSON.parse(s) });
      res.writeHead(204).end();
    });
  });
  await new Promise<void>((r) => hook.listen(0, "127.0.0.1", r));
  const hookPort = (hook.address() as any).port;
  const saved = { a: process.env.ALLOW_PRIVATE_INTEGRATIONS, h: process.env.PRIVATE_INTEGRATION_HOSTS };
  process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
  process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
  net._setUrlRewriteForTests((u) => u.replace("https://hook.example", `http://127.0.0.1:${hookPort}`));
  try {
    const f = await newForm();
    const set = await settings(f.id, { forward: { enabled: true, url: "https://hook.example/in", method: "POST", headers: [{ name: "authorization", value: "Bearer secret-123" }] } });
    assert.equal(set.status, 200, set.text);
    const html = await (await fetch(`${pagesBase}/f/${f.code}`)).text();
    assert.doesNotMatch(html, /secret-123|hook\.example/, "转发地址与请求头不进公开页");
    const r = await submit(f.code, full({ responseId: "r_forwarded001", answers: { name: "转发", nps_score: 6, comment: "x", extra: "不在定义里" } }));
    assert.equal(r.status, 200, r.text);
    for (let i = 0; i < 100 && !got.length; i++) await new Promise((x) => setTimeout(x, 20));
    assert.equal(got.length, 1);
    assert.equal(got[0]!.headers.authorization, "Bearer secret-123");
    assert.equal(got[0]!.body.response_id, "r_forwarded001");
    assert.deepEqual(got[0]!.body.answers, { name: "转发", nps_score: 6, comment: "x" }, "转发的是服务端校验过的答案");
  } finally {
    net._setUrlRewriteForTests(undefined);
    process.env.ALLOW_PRIVATE_INTEGRATIONS = saved.a;
    process.env.PRIVATE_INTEGRATION_HOSTS = saved.h;
    if (saved.a === undefined) delete process.env.ALLOW_PRIVATE_INTEGRATIONS;
    if (saved.h === undefined) delete process.env.PRIVATE_INTEGRATION_HOSTS;
    await new Promise<void>((r) => hook.close(() => r()));
  }
});

test("oversized body is rejected by content-length", async () => {
  await resetFormRateLimits();
  const f = await newForm();
  const r = await submit(f.code, { answers: { comment: "x".repeat(300 * 1024) }, complete: false });
  assert.equal(r.status, 413);
  assert.equal(r.body.code, "body_too_large");
  assert.equal(await countRows("form_responses", { formId: f.id }), 0);
});

test("submit rejected when paused/closed/full/origin", async () => {
  await resetFormRateLimits();
  const f = await newForm();
  const count = () => countRows("form_responses", { formId: f.id });
  // 暂停
  await app.request(`/forms/${f.id}/status`, "POST", { status: "paused" });
  let r = await submit(f.code, full());
  assert.equal(r.status, 409);
  assert.equal(r.body.code, "form_paused");
  await app.request(`/forms/${f.id}/status`, "POST", { status: "collecting" });
  // 截止
  await settings(f.id, { closesAt: new Date(Date.now() - 60_000).toISOString() });
  r = await submit(f.code, full());
  assert.equal(r.body.code, "form_closed");
  await settings(f.id, { closesAt: null });
  assert.equal(await count(), 0);
  // 收满
  await settings(f.id, { maxResponses: 1 });
  assert.equal((await submit(f.code, full())).status, 200);
  r = await submit(f.code, full());
  assert.equal(r.status, 409);
  assert.equal(r.body.code, "form_full");
  assert.equal(await count(), 1);
  await settings(f.id, { maxResponses: null });
  // 来源不在白名单
  await settings(f.id, { allowedOrigins: ["https://shop.example.jp"] });
  r = await submit(f.code, full(), { origin: "https://evil.example" });
  assert.equal(r.status, 403);
  assert.equal(r.body.code, "origin_not_allowed");
  assert.equal(r.headers.get("access-control-allow-origin"), null);
  // 答案不合法：按题给出原因
  r = await submit(f.code, { answers: { email: "not-an-email" }, complete: true });
  assert.equal(r.status, 400);
  assert.equal(r.body.code, "invalid_answers");
  assert.equal(r.body.details.fields.email, "invalid_email");
  assert.equal(r.body.details.fields.nps_score, "required");
  assert.equal(await count(), 1);
  // 没发布 / 不存在的码
  assert.equal((await submit("zzzzzzzzzz", full())).body.code, "form_not_found");
});

test("partial then complete updates same response", async () => {
  await resetFormRateLimits();
  const f = await newForm();
  const id = "r_partialthen01";
  let r = await submit(f.code, { responseId: id, complete: false, stepIndex: 0, answers: { name: "李", nps_score: 7 }, source: "link", clientId: "c_browser0001" });
  assert.equal(r.status, 200, r.text);
  let row = await findRow("form_responses", { id });
  assert.equal(row.status, "partial");
  assert.equal(row.clientId, "c_browser0001");
  assert.equal(row.objectId, null);
  r = await submit(f.code, { responseId: id, ...full({ answers: { name: "李", nps_score: 7, comment: "ok" } }), durationMs: 4200 });
  assert.equal(r.status, 200, r.text);
  row = await findRow("form_responses", { id });
  assert.equal(row.status, "complete");
  assert.equal(row.durationMs, 4200);
  assert.deepEqual(JSON.parse(row.answers), { name: "李", nps_score: 7, comment: "ok" });
  assert.equal(await countRows("form_responses", { formId: f.id }), 1);
  // 交过了再交：already_submitted（客户端按成功处理）
  r = await submit(f.code, { responseId: id, ...full() });
  assert.equal(r.status, 409);
  assert.equal(r.body.code, "already_submitted");
});

test("fill page renders published version not draft", async () => {
  const f = await newForm("已发布标题");
  const g = await app.request(`/forms/${f.id}`);
  const draft = { ...g.body.draft, title: { "zh-CN": "草稿标题" } };
  assert.equal((await app.request(`/forms/${f.id}/draft`, "PUT", { baseRev: g.body.draftRev, def: draft })).status, 200);
  const r = await fetch(`${pagesBase}/f/${f.code}`);
  assert.equal(r.status, 200);
  const html = await r.text();
  assert.match(html, /已发布标题/);
  assert.doesNotMatch(html, /草稿标题/);
  assert.match(html, /id="kumi-form-config"/);
  assert.equal(r.headers.get("x-robots-tag"), "noindex");
  const csp = r.headers.get("content-security-policy")!;
  const nonce = /'nonce-([^']+)'/.exec(csp)?.[1];
  assert.ok(nonce && html.includes(`<script nonce="${nonce}">`), "runtime 脚本带这次的 nonce");
  assert.match(csp, /default-src 'none'; script-src 'self' 'nonce-[^']+'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data:; connect-src 'self'$/);
  // 谁都能嵌：不写 frame-ancestors（写成 * 时 Chrome 拦下不透明源的父页面，例如带 CSP sandbox 的 Kumi 托管落地页）
  assert.doesNotMatch(csp, /frame-ancestors/);
  assert.equal(r.headers.get("x-frame-options"), null);
  // 没发布过 / 乱写的码：404 页
  assert.equal((await fetch(`${pagesBase}/f/zzzzzzzzzz`)).status, 404);
  // 嵌入脚本
  const js = await fetch(`${pagesBase}/f/embed.js`);
  assert.equal(js.status, 200);
  assert.match(js.headers.get("content-type")!, /javascript/);
  assert.equal(js.headers.get("access-control-allow-origin"), "*");
  assert.match(await js.text(), /f\\\/embed\\\.js|\/f\//);
});

test("preview link does not store", async () => {
  const c = await app.request("/forms", "POST", { name: "预览", def: twoStepDef("预览草稿") });
  const link = await app.request(`/forms/${c.body.id}/preview-link`, "POST");
  assert.equal(link.status, 200, link.text);
  const path = new URL(link.body.url).pathname;
  assert.match(path, /^\/f\/p\/[A-Za-z0-9]{24}$/);
  const r = await fetch(pagesBase + path);
  assert.equal(r.status, 200);
  const html = await r.text();
  assert.match(html, /预览草稿/);
  const config = JSON.parse(/<script id="kumi-form-config" type="application\/json">([\s\S]*?)<\/script>/.exec(html)![1]!);
  assert.equal(config.mode, "preview");
  assert.equal(config.apiBase, "");
  assert.match(r.headers.get("content-security-policy")!, /frame-ancestors 'self'/);
  assert.equal(await countRows("form_responses", { formId: c.body.id }), 0);
  assert.equal((await fetch(`${pagesBase}/f/p/AAAAAAAAAAAAAAAAAAAAAAAA`)).status, 404);
});

// ── 本体 ────────────────────────────────────────────────────────────────

/**
 * 一个工作空间：公共本体建好；published 时先发布一版（里面放一个无关类型）；
 * leadConsent 时所有者先同意保存「线索」的个人信息（姓名、邮箱、电话），否则「线索」发布不了、只留在草稿里
 */
async function ontologyWorkspace(ws: string, published: boolean, leadConsent = true) {
  const { ctx } = await seedWorkspace({ workspaceId: ws, userId: `u_${ws}`, name: ws });
  await ensureCore(ctx);
  if (leadConsent) await grantConsent(ctx, { kind: "type", ontologyId: (await getOntology(ctx, "core")).id, type: "lead", typeTitle: "线索", properties: ["name", "email", "phone"] }, []);
  if (published) {
    const def0 = {
      types: [{ name: "store_note", title: "门店备注", description: "备注", kind: "entity", origin: "native", storage: "stored", primaryKey: ["code"], titleProperty: "code", properties: [{ name: "code", title: "编号", type: "identifier", required: true, description: "编号" }] }],
      links: [],
      constraints: [],
      guidance: [],
      measures: [],
      metrics: [],
      actions: [],
    };
    await saveOntologyDraft(ctx, "core", { definition: def0 as never, expectedDraftHash: (await getOntology(ctx, "core")).data.draftHash });
    await publishOntology(ctx, "core", { kind: "auto_apply" } as never);
  }
  return ctx;
}

async function publishedFormIn(ctx: Awaited<ReturnType<typeof ontologyWorkspace>>, title: string) {
  const c = await svc.createForm(ctx, { name: title, def: twoStepDef(title) }, "zh");
  await svc.publishForm(ctx, c.id, app.base);
  const g = await svc.getForm(ctx, c.id, app.base);
  return { id: c.id, code: g.code! };
}

const objects = (workspaceId: string, type: string) => countRows("onto_objects", { workspaceId, type });

test("response becomes ontology object when type published", async () => {
  await resetFormRateLimits();
  // 所有者还没同意保存个人信息：「表单答卷」照常发布，「线索」留在草稿
  const ctx = await ontologyWorkspace("ws_fp_onto", true, false);
  const f = await publishedFormIn(ctx, "满意度");
  const core = (await getOntology(ctx, "core")).data as any;
  assert.ok(core.published.types.some((t: any) => t.name === "form_response"), "发布表单时「表单答卷」类型已发布");
  assert.ok(!core.published.types.some((t: any) => t.name === "lead"), "「线索」要所有者同意保存个人信息");
  assert.ok(core.draft.types.some((t: any) => t.name === "lead"), "「线索」在草稿里等同意");
  const r = await submit(f.code, full({ responseId: "r_ontoobject01" }));
  assert.equal(r.status, 200, r.text);
  const row = await findRow("form_responses", { id: "r_ontoobject01" });
  assert.ok(row.objectId, "答卷记下了本体对象");
  const obj = await findRow("onto_objects", { workspaceId: ctx.workspaceId, id: row.objectId });
  assert.equal(obj.type, "form_response");
  const value = JSON.parse(obj.value);
  assert.equal(value.form_name, "满意度");
  assert.equal(value.nps_score, 9);
  assert.doesNotMatch(value.summary, /wang@example\.com/, "摘要不含邮箱");
  // 幂等：再写一次不重复
  assert.equal(await onto.writeResponseObjects(ctx.workspaceId, "r_ontoobject01"), row.objectId);
  assert.equal(await objects(ctx.workspaceId, "form_response"), 1);
  assert.equal(await objects(ctx.workspaceId, "lead"), 0);
});

test("backfill writes pending after publish", async () => {
  await resetFormRateLimits();
  const ctx = await ontologyWorkspace("ws_fp_backfill", false);
  const f = await publishedFormIn(ctx, "待补写");
  // 公共本体还没发布过：类型进了草稿，答卷只存不写
  const core = (await getOntology(ctx, "core")).data as any;
  assert.ok(core.draft.types.some((t: any) => t.name === "form_response"), "类型在草稿里");
  assert.equal((await submit(f.code, full({ responseId: "r_backfill0001" }))).status, 200);
  assert.equal((await submit(f.code, full({ responseId: "r_backfill0002", answers: { name: "B", email: "b@example.com", nps_score: 3 } }))).status, 200);
  assert.equal((await findRow("form_responses", { id: "r_backfill0001" })).objectId, null);
  assert.equal(await objects(ctx.workspaceId, "form_response"), 0);
  // 发布本体后补写
  await publishOntology(ctx, "core", { kind: "auto_apply" } as never);
  assert.equal(await onto.backfillFormObjects(ctx.workspaceId, f.id), 2);
  assert.ok((await findRow("form_responses", { id: "r_backfill0001" })).objectId);
  assert.equal(await objects(ctx.workspaceId, "form_response"), 2);
  assert.equal(await objects(ctx.workspaceId, "lead"), 2);
  // 再补一次：没有要写的
  assert.equal(await onto.backfillFormObjects(ctx.workspaceId, f.id), 0);
});

test("leads backfilled after owner consents later", async () => {
  await resetFormRateLimits();
  const ctx = await ontologyWorkspace("ws_fp_consent_later", true, false);
  const f = await publishedFormIn(ctx, "后同意");
  assert.equal((await submit(f.code, full({ responseId: "r_consentlate1" }))).status, 200);
  assert.ok((await findRow("form_responses", { id: "r_consentlate1" })).objectId, "答卷对象已写");
  assert.equal(await objects(ctx.workspaceId, "lead"), 0);
  // 所有者同意保存联系方式、发布本体（草稿里的「线索」生效）
  await grantConsent(ctx, { kind: "type", ontologyId: (await getOntology(ctx, "core")).id, type: "lead", typeTitle: "线索", properties: ["name", "email", "phone"] }, []);
  await publishOntology(ctx, "core", { kind: "auto_apply" } as never);
  assert.equal(await onto.backfillFormObjects(ctx.workspaceId, f.id), 1);
  assert.equal(await objects(ctx.workspaceId, "lead"), 1);
  assert.equal(await objects(ctx.workspaceId, "form_response"), 1, "答卷对象不重复");
});

test("lead deduped by email", async () => {
  await resetFormRateLimits();
  const ctx = await ontologyWorkspace("ws_fp_lead", true);
  const f = await publishedFormIn(ctx, "留资");
  assert.ok(((await getOntology(ctx, "core")).data as any).published.types.some((t: any) => t.name === "lead"), "所有者同意过：「线索」直接发布");
  assert.equal((await submit(f.code, full({ answers: { name: "张三", email: "Zhang@Example.com", nps_score: 8 } }))).status, 200);
  assert.equal((await submit(f.code, full({ answers: { name: "张三丰", email: "zhang@example.com", nps_score: 10 } }))).status, 200);
  assert.equal(await objects(ctx.workspaceId, "form_response"), 2);
  assert.equal(await objects(ctx.workspaceId, "lead"), 1);
  const lead = await findRow("onto_objects", { workspaceId: ctx.workspaceId, type: "lead" });
  const v = JSON.parse(lead.value);
  assert.equal(v.email, "zhang@example.com");
  assert.equal(v.name, "张三丰", "重复提交更新姓名");
  assert.equal(v.source_form, "留资");
});

test("runtime generated file matches source", async () => {
  const { renderFormRuntime, OUT } = await import("../scripts/build-form-runtime.mjs" as string);
  assert.equal(await renderFormRuntime(), readFileSync(OUT, "utf8"), "改了 server/forms/runtime/src 要跑 npm run build:form-runtime");
});

test("editor preview html renders the draft with the selection protocol", async () => {
  const made = await app.request("/forms", "POST", { name: "预览" });
  assert.ok(made.status < 300, JSON.stringify(made.body));
  const def = made.body.draft as FormDef;
  def.settings = { ...def.settings, forward: { enabled: true, url: "https://hook.example.com/x", method: "POST", headers: [{ name: "Authorization", value: "secret-token" }] } };
  def.title = { [def.defaultLocale]: "</script><b>标题</b>" };
  await app.request(`/forms/${made.body.id}/settings`, "PUT", { settings: { collect: { forward: def.settings.forward } } });
  const saved = await app.request(`/forms/${made.body.id}/draft`, "PUT", { baseRev: made.body.draftRev, def });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const r = await app.request(`/forms/${made.body.id}/preview-html`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.rev, saved.body.rev);
  const html = r.body.html as string;
  assert.match(html, /kumi-form:select/, "带选中协议");
  assert.match(html, /data-kumi-select/);
  assert.doesNotMatch(html, /secret-token|hook\.example\.com/, "不带答卷转发");
  assert.doesNotMatch(html, /<\/script><b>/, "标题撑不破 script");
  // 查看者能看预览；看不到的表单 404
  const viewer = await app.addMember("viewer");
  assert.equal((await app.request(`/forms/${made.body.id}/preview-html`, "GET", undefined, viewer)).status, 200);
  assert.equal((await app.request(`/forms/form_nope/preview-html`)).status, 404);
});

test("editor preview image proxy only fetches https images written in the draft", async () => {
  const made = await app.request("/forms", "POST", { name: "图片代理" });
  const id = made.body.id as string;
  const q = (url: string) => app.request(`/forms/${id}/preview-image?url=${encodeURIComponent(url)}`);
  assert.equal((await q("http://example.com/a.png")).status, 400, "只认 https");
  assert.equal((await q("https://example.com/not-in-draft.png")).status, 400, "不是通用代理");
  const html = (await app.request(`/forms/${id}/preview-html`)).body.html as string;
  assert.doesNotMatch(html, /"image":"https:/, "初始预览不带外链图片");
});
