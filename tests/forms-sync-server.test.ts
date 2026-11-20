/**
 * 同步 survey-form 1.21.2 的服务端部分（设计 §15）：开始时间倒推、选项继承的提交校验、导出按文字（按答卷当时的版本）、
 * 公开端下发的定义去掉推送配置、外壳语言跟 ?lang 走（阿拉伯语 dir=rtl）、推送到 Shopify（用工作空间已有的 Shopify 集成：
 * 按邮箱找顾客、加标签、写字段、查不到时跳过 / 新建、失败按 1 / 4 / 16 / 64 分钟退避、最多 5 次、手动重推）。
 * 测试照 survey-form tests/backend/{startedAt,exportAnswers,shopifyPush,shopifyClient,shellLocale}.test.ts 的断言改写成 Kumi 的 HTTP 集成测试。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";
import { startApp } from "./helpers/scripted-model.ts";
import { createBlankForm, createEnding, createQuestion, createStep, type ChoiceOption, type FormDef, type OptionsFrom, type Question } from "../shared/forms/form.ts";

/** 选择题（测试里直接改选项、必填、继承） */
type Choice = Question & { options: ChoiceOption[]; required: boolean; optionsFrom?: OptionsFrom };
const choice = (type: "single" | "multiple", key: string) => createQuestion(type, key) as Choice;
import { standardIntegration } from "../shared/connect-first.ts";

process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
await setupTestDb("forms-sync-server");
await import("../server/assets/hooks");
const app = await startApp();
const { handlePublicModules } = await import("../server/modules/public-router.ts");
const { resetFormRateLimits } = await import("../server/forms/public.ts");
const shopify = await import("../server/forms/shopify.ts");
const { repo } = await import("../server/db/data-source.ts");
const { FormShopifySync, Memberships } = await import("../server/db/entities.ts");

// /f/* 页面
const pages = createServer((req, res) => {
  void (async () => {
    if (!(await handlePublicModules(req, res, new URL(req.url || "/", "http://localhost")))) res.writeHead(404).end();
  })();
});
await new Promise<void>((r) => pages.listen(0, "127.0.0.1", r));
const pagesBase = `http://127.0.0.1:${(pages.address() as any).port}`;

// ── 假 Shopify：令牌、customers(query)、customerCreate、tagsAdd、metafieldsSet、currentAppInstallation ──
type Customer = { id: string; email: string; tags: string[]; metafields: Record<string, string> };
const shop = {
  customers: [] as Customer[],
  calls: [] as { op: string; variables: any }[],
  /** 下一次 GraphQL 回这个状态码（用完清掉） */
  failNext: [] as number[],
  scopes: ["write_customers"],
};
const readBody = (req: IncomingMessage) => new Promise<string>((r) => {
  let s = "";
  req.on("data", (c) => (s += c));
  req.on("end", () => r(s));
});
const fakeShop = createServer(async (req, res) => {
  const raw = await readBody(req);
  const json = (status: number, v: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(v));
  if (req.url?.endsWith("/admin/oauth/access_token")) return json(200, { access_token: "shpat_fake", scope: "write_customers", expires_in: 86399 });
  if (req.headers["x-shopify-access-token"] !== "shpat_fake") return json(401, { errors: "Invalid API key or access token" });
  const status = shop.failNext.shift();
  if (status) return json(status, { errors: "boom" });
  const body = JSON.parse(raw || "{}") as { query: string; variables: any };
  const q = body.query;
  const v = body.variables ?? {};
  const op = /customerCreate/.test(q) ? "create" : /tagsAdd/.test(q) ? "tags" : /metafieldsSet/.test(q) ? "metafields" : /accessScopes/.test(q) ? "scopes" : /metafieldDefinitions/.test(q) ? "fields" : /customers\(/.test(q) ? "find" : "unknown";
  shop.calls.push({ op, variables: v });
  if (op === "find") {
    const email = /email:"(.*)"/.exec(String(v.q))?.[1]?.replace(/\\"/g, '"') ?? "";
    return json(200, { data: { customers: { nodes: shop.customers.filter((c) => c.email.toLowerCase() === email.toLowerCase()).map((c) => ({ id: c.id, email: c.email })) } } });
  }
  if (op === "create") {
    const c: Customer = { id: `gid://shopify/Customer/${100 + shop.customers.length}`, email: v.input.email, tags: v.input.tags ?? [], metafields: {} };
    shop.customers.push(c);
    return json(200, { data: { customerCreate: { customer: { id: c.id }, userErrors: [] } } });
  }
  if (op === "tags") {
    const c = shop.customers.find((x) => x.id === v.id);
    c?.tags.push(...v.tags);
    return json(200, { data: { tagsAdd: { node: { id: v.id }, userErrors: [] } } });
  }
  if (op === "metafields") {
    for (const m of v.m) shop.customers.find((x) => x.id === m.ownerId)!.metafields[`${m.namespace}.${m.key}`] = m.value;
    return json(200, { data: { metafieldsSet: { metafields: v.m.map(() => ({ id: "m" })), userErrors: [] } } });
  }
  if (op === "scopes") return json(200, { data: { currentAppInstallation: { accessScopes: shop.scopes.map((handle) => ({ handle })) } } });
  if (op === "fields") return json(200, { data: { metafieldDefinitions: { nodes: [{ name: "Size", namespace: "custom", key: "size", type: { name: "single_line_text_field" }, validations: [] }] } } });
  return json(200, { errors: [{ message: "unsupported" }] });
});
await new Promise<void>((r) => fakeShop.listen(0, "127.0.0.1", r));
const shopBase = `http://127.0.0.1:${(fakeShop.address() as any).port}`;

after(async () => {
  await app.close();
  await new Promise<void>((r) => pages.close(() => r()));
  await new Promise<void>((r) => fakeShop.close(() => r()));
  await teardownTestDb();
});

async function newForm(def: FormDef, name = "同步测试"): Promise<{ id: string; code: string }> {
  const c = await app.request("/forms", "POST", { name, def });
  assert.equal(c.status, 200, c.text);
  const p = await app.request(`/forms/${c.body.id}/publish`, "POST", {});
  assert.equal(p.status, 200, p.text);
  return { id: c.body.id, code: (await app.request(`/forms/${c.body.id}`)).body.code };
}

async function submit(code: string, body: Record<string, unknown>) {
  await resetFormRateLimits();
  const r = await fetch(`${app.base}/api/public/forms/${code}/responses`, { method: "POST", headers: { "content-type": "application/json", origin: app.base }, body: JSON.stringify(body) });
  return { status: r.status, body: (await r.json().catch(() => null)) as any };
}

/** 一道必填单选「cat」（high_heels / flats），可选择改选项文字 */
function catDef(labels: [string, string] = ["高跟鞋", "平底鞋"]): FormDef {
  const def = createBlankForm("zh-CN", "鞋");
  const s1 = createStep(1);
  const cat = choice("single", "cat");
  cat.required = true;
  cat.options = [
    { id: "o1", value: "high_heels", label: { "zh-CN": labels[0] } },
    { id: "o2", value: "flats", label: { "zh-CN": labels[1] } },
  ];
  s1.items.push(cat);
  def.steps = [s1];
  def.endings = [createEnding()];
  return def;
}

test("开始时间按「写入时刻 − 用时」倒推（survey-form 1.21.2）", async () => {
  const f = await newForm(catDef());
  const r = await submit(f.code, { answers: { cat: "flats" }, durationMs: 120_000 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const d = await app.request(`/forms/${f.id}/responses/${r.body.responseId}`);
  assert.equal(d.status, 200, d.text);
  assert.equal(d.body.updatedAt - d.body.createdAt, 120_000);
  // 没给用时：开始 = 提交
  const r2 = await submit(f.code, { answers: { cat: "flats" } });
  const d2 = await app.request(`/forms/${f.id}/responses/${r2.body.responseId}`);
  assert.equal(d2.body.updatedAt, d2.body.createdAt);
});

test("导出把选项翻成文字，并按答卷填写时那一版：后来改名的选项，老答卷导出当时的说法", async () => {
  const f = await newForm(catDef());
  assert.equal((await submit(f.code, { answers: { cat: "high_heels" } })).status, 200);
  const g = await app.request(`/forms/${f.id}`);
  const draft = catDef(["细高跟", "平底鞋"]);
  const put = await app.request(`/forms/${f.id}/draft`, "PUT", { baseRev: g.body.draftRev, def: { ...draft, steps: draft.steps } });
  assert.equal(put.status, 200, put.text);
  assert.equal((await app.request(`/forms/${f.id}/publish`, "POST", {})).status, 200);
  assert.equal((await submit(f.code, { answers: { cat: "high_heels" } })).status, 200);
  const res = await fetch(`${app.base}/api/forms/${f.id}/export?format=csv`, { headers: { cookie: app.cookie } });
  const csv = await res.text();
  assert.equal(res.status, 200, csv);
  assert.match(csv, /,高跟鞋,/, "v1 的答卷导出 v1 的文字");
  assert.match(csv, /,细高跟,/, "v2 的答卷导出 v2 的文字");
  assert.doesNotMatch(csv, /,high_heels,/);
  // 答卷详情同一口径
  const list = await app.request(`/forms/${f.id}/responses`);
  const first = list.body.items[list.body.items.length - 1];
  const d = await app.request(`/forms/${f.id}/responses/${first.id}`);
  assert.equal(d.body.items[0].display, "高跟鞋");
});

test("选项继承：提交时合法值是他在来源题里选中的那几项；题干引用落空的题跳过", async () => {
  const def = createBlankForm("zh-CN", "场景");
  const s1 = createStep(1);
  const scenes = choice("multiple", "scenes");
  scenes.required = true;
  scenes.options = ["work", "sport", "party"].map((v, i) => ({ id: `s${i}`, value: v, label: { "zh-CN": v } }));
  s1.items.push(scenes);
  const s2 = createStep(2);
  const main = choice("single", "main");
  main.required = true;
  main.options = [];
  main.optionsFrom = { questionId: scenes.id, mode: "selected" };
  s2.items.push(main);
  def.steps = [s1, s2];
  def.endings = [createEnding()];
  const f = await newForm(def, "继承");
  const ok = await submit(f.code, { answers: { scenes: ["work", "sport"], main: "sport" } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const bad = await submit(f.code, { answers: { scenes: ["work"], main: "party" } });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.details?.fields?.main, "invalid_option");
});

test("填写页：下发的定义不带推送配置；?lang=ar 时外壳是阿拉伯语、dir=rtl", async () => {
  const def = catDef();
  def.locales = ["zh-CN", "ar"];
  def.title = { "zh-CN": "鞋", ar: "أحذية" };
  const f = await newForm(def, "阿拉伯语");
  const s = await app.request(`/forms/${f.id}/settings`, "PUT", { settings: { collect: { shopify: { enabled: false, emailQuestionId: "q_x", constTags: ["secret-tag"], bindings: [] } } } });
  assert.equal(s.status, 200, s.text);
  assert.deepEqual(s.body.settings.collect.shopify.constTags, ["secret-tag"]);
  const html = await (await fetch(`${pagesBase}/f/${f.code}?lang=ar`)).text();
  assert.match(html, /<html lang="ar" dir="rtl">/);
  assert.match(html, /<title>أحذية<\/title>/);
  assert.doesNotMatch(html, /secret-tag/);
  const zh = await (await fetch(`${pagesBase}/f/${f.code}`)).text();
  assert.match(zh, /<html lang="zh-CN" dir="ltr">/);
});

// ── 推送到 Shopify ─────────────────────────────────────────────────────

async function owner() {
  const row = await repo(Memberships).findOneByOrFail({ workspaceId: app.workspace, role: "owner" });
  return { workspaceId: app.workspace, userId: row.userId, role: "owner" as const };
}

let integrationId = "";
async function ensureIntegration(): Promise<string> {
  if (integrationId) return integrationId;
  const def = standardIntegration("shopify", { shop: "acme" })!;
  const data = { ...def, baseUrl: `${shopBase}/admin/api/2026-10`, auth: { ...def.auth, oauth: { ...def.auth.oauth!, tokenUrl: `${shopBase}/admin/oauth/access_token`, clientId: "client-1" } }, status: "ready" };
  const { addResource } = await import("../server/store.ts");
  const r = await addResource(await owner(), "integration", "Shopify", data, JSON.stringify({ clientSecret: "secret-1" }));
  integrationId = r.id;
  return r.id;
}

/** 邮箱题 + 尺码单选（尺码 → 顾客字段 custom.size，选项 → 标签） */
function pushDef(): FormDef {
  const def = createBlankForm("zh-CN", "会员");
  const s1 = createStep(1);
  const mail = createQuestion("email", "mail");
  mail.required = true;
  const size = choice("single", "size");
  size.options = [
    { id: "o1", value: "s", label: { "zh-CN": "S" } },
    { id: "o2", value: "m", label: { "zh-CN": "M" } },
  ];
  const style = choice("single", "style");
  style.options = [{ id: "o3", value: "casual", label: { "zh-CN": "休闲" } }];
  s1.items.push(mail, size, style);
  def.steps = [s1];
  def.endings = [createEnding()];
  return def;
}

async function pushForm(sync: Record<string, unknown>): Promise<{ id: string; code: string; mailId: string; sizeId: string; styleId: string }> {
  const def = pushDef();
  const f = await newForm(def, "推送");
  const items = (await app.request(`/forms/${f.id}`)).body.draft.steps[0].items as Question[];
  const [mailId, sizeId, styleId] = items.map((q) => q.id);
  const s = await app.request(`/forms/${f.id}/settings`, "PUT", {
    settings: {
      collect: {
        shopify: {
          enabled: true,
          emailQuestionId: mailId,
          constTags: ["survey-2026"],
          bindings: [
            { questionId: sizeId, target: { kind: "metafield", namespace: "custom", key: "size", type: "single_line_text_field" } },
            { questionId: styleId, target: { kind: "tag", byChoice: { casual: ["style-casual"] } } },
          ],
          integrationId: integrationId || undefined,
          ...sync,
        },
      },
    },
  });
  assert.equal(s.status, 200, s.text);
  return { ...f, mailId: mailId!, sizeId: sizeId!, styleId: styleId! };
}

const syncOf = async (responseId: string) => repo(FormShopifySync).findOneByOrFail({ responseId });

test("推送到 Shopify：没有 Shopify 集成时打不开推送；集成后来被删了，记「跳过 · 没连接」，可以手动重推", async () => {
  const f = await newForm(pushDef(), "推送");
  const none = await app.request(`/forms/${f.id}/settings`, "PUT", { settings: { collect: { shopify: { enabled: true, emailQuestionId: "x", constTags: ["t"], bindings: [] } } } });
  assert.equal(none.status, 400, none.text);
  assert.equal(none.body.code, "shopify_not_connected");
  // 单独建一个集成给这份表单用，然后删掉
  const def = standardIntegration("shopify", { shop: "gone" })!;
  const { addResource } = await import("../server/store.ts");
  const gone = await addResource(await owner(), "integration", "Shopify 旧店", { ...def, slug: "shopify-gone", status: "ready" }, JSON.stringify({ clientSecret: "s" }));
  const g = await pushForm({ integrationId: gone.id });
  assert.equal((await app.request(`/forms/${g.id}`)).body.settings.collect.shopify.integrationId, gone.id);
  const { Assets } = await import("../server/db/entities.ts");
  await repo(Assets).update({ id: gone.id }, { deletedAt: Date.now() });
  const r = await submit(g.code, { answers: { mail: "nobody@example.com", size: "m" } });
  assert.equal(r.status, 200);
  await shopify.runDue(app.workspace);
  const row = await syncOf(r.body.responseId);
  assert.equal(row.state, "skipped");
  assert.equal(row.lastError, "not_connected");
  const recs = await app.request(`/forms/${g.id}/shopify/records`);
  assert.equal(recs.status, 200, recs.text);
  assert.equal(recs.body.records[0].canRetry, true);
  assert.equal(recs.body.records[0].email, "n***@example.com");
});

test("推送到 Shopify：集成按操作人的权限选——看不到的私有集成选不了、状态里不列；只读成员看状态不触发出站调用；打开推送记审计", async () => {
  const shared = await ensureIntegration();
  const def = standardIntegration("shopify", { shop: "secret" })!;
  const { addResource } = await import("../server/store.ts");
  const priv = await addResource(await owner(), "integration", "老板的私有店", { ...def, slug: "shopify-private", status: "ready" }, JSON.stringify({ clientSecret: "s" }));
  const { Assets } = await import("../server/db/entities.ts");
  await repo(Assets).update({ id: priv.id }, { visibility: "private" });
  const editor = await app.addMember("editor");
  const f = await newForm(pushDef(), "权限");
  const body = (integrationId: string) => ({ settings: { collect: { shopify: { enabled: true, integrationId, emailQuestionId: "x", constTags: ["t"], bindings: [] } } } });
  const denied = await app.request(`/forms/${f.id}/settings`, "PUT", body(priv.id), editor);
  assert.equal(denied.status, 400, denied.text);
  assert.equal(denied.body.code, "shopify_integration_invalid");
  // 编辑者只看得到共享的那一个：不选时就用它并存下 id（所有者看得到两个，不选会被要求先选）
  const ok = await app.request(`/forms/${f.id}/settings`, "PUT", body(""), editor);
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.body.settings.collect.shopify.integrationId, shared);
  const own = await app.request(`/forms/${f.id}/settings`, "PUT", { settings: { collect: { shopify: { ...ok.body.settings.collect.shopify, enabled: false, integrationId: "" } } } });
  assert.equal(own.status, 200, own.text);
  const ask = await app.request(`/forms/${f.id}/settings`, "PUT", body(""));
  assert.equal(ask.status, 400);
  assert.equal(ask.body.code, "shopify_integration_required");
  const { countRows } = await import("./helpers/db.ts");
  assert.ok((await countRows("audit", { action: "form.shopify_push", target: f.id })) >= 1);
  // 状态：编辑者不列私有集成；只读成员不触发出站调用
  await app.request(`/forms/${f.id}/settings`, "PUT", body(shared));
  const st = await app.request(`/forms/${f.id}/shopify/status`, "GET", undefined, editor);
  assert.deepEqual(st.body.integrations.map((x: any) => x.id), [shared]);
  assert.equal(st.body.ok, true);
  const viewer = await app.addMember("viewer");
  const before = shop.calls.length;
  const vs = await app.request(`/forms/${f.id}/shopify/status`, "GET", undefined, viewer);
  assert.equal(vs.status, 200, vs.text);
  assert.equal(vs.body.connected, false);
  assert.equal(shop.calls.length, before, "只读成员看状态不去调 Shopify");
  await repo(Assets).update({ id: priv.id }, { deletedAt: Date.now() });
});

test("推送到 Shopify：用工作空间的 Shopify 集成，按邮箱找到顾客，加标签、写字段", async () => {
  await ensureIntegration();
  shop.customers.push({ id: "gid://shopify/Customer/1", email: "Ann@Example.com", tags: [], metafields: {} });
  const f = await pushForm({});
  const st = await app.request(`/forms/${f.id}/shopify/status`);
  assert.equal(st.status, 200, st.text);
  assert.equal(st.body.integrationId, integrationId);
  assert.equal(st.body.ok, true, JSON.stringify(st.body));
  assert.equal(st.body.integrations[0].name, "Shopify");
  const fields = await app.request(`/forms/${f.id}/shopify/customer-fields`);
  assert.equal(fields.body.fields[0].key, "size");
  const r = await submit(f.code, { answers: { mail: "ann@example.com", size: "m", style: "casual" } });
  assert.equal(r.status, 200);
  await shopify.runDue(app.workspace);
  const row = await syncOf(r.body.responseId);
  assert.equal(row.state, "sent", row.lastError ?? "");
  const c = shop.customers[0]!;
  assert.deepEqual(c.tags, ["survey-2026", "style-casual"]);
  assert.equal(c.metafields["custom.size"], "M");
  const recs = await app.request(`/forms/${f.id}/shopify/records`);
  assert.equal(recs.body.records[0].customerId, "1");
  assert.equal(recs.body.records[0].state, "sent");
  // 推送预览：和真推送同一套换算
  const prev = await app.request(`/forms/${f.id}/shopify/preview`, "POST", { settings: { ...(await app.request(`/forms/${f.id}`)).body.settings.collect.shopify, enabled: false }, answers: { mail: "x@y.co", style: "casual" } });
  assert.equal(prev.status, 200, prev.text);
  assert.deepEqual(prev.body.plan.tags, ["survey-2026", "style-casual"]);
});

test("推送到 Shopify：查不到顾客时按配置跳过或新建", async () => {
  await ensureIntegration();
  const skip = await pushForm({});
  const r1 = await submit(skip.code, { answers: { mail: "new1@example.com", size: "s" } });
  await shopify.runDue(app.workspace);
  assert.equal((await syncOf(r1.body.responseId)).lastError, "customer_not_found");
  const create = await pushForm({ createIfMissing: true });
  const r2 = await submit(create.code, { answers: { mail: "new2@example.com", size: "s" } });
  await shopify.runDue(app.workspace);
  const row = await syncOf(r2.body.responseId);
  assert.equal(row.state, "sent");
  assert.equal(row.createdCustomer, true);
  const c = shop.customers.find((x) => x.email === "new2@example.com")!;
  assert.deepEqual(c.tags, ["survey-2026"]);
  assert.equal(c.metafields["custom.size"], "S");
});

test("推送到 Shopify：失败按 1 / 4 / 16 / 64 分钟退避，最多 5 次，之后只能手动重推", async () => {
  assert.deepEqual([1, 2, 3, 4].map(shopify.backoffMs), [60_000, 240_000, 960_000, 3_840_000]);
  await ensureIntegration();
  shop.customers.push({ id: "gid://shopify/Customer/9", email: "bob@example.com", tags: [], metafields: {} });
  const f = await pushForm({});
  const r = await submit(f.code, { answers: { mail: "bob@example.com", size: "s" } });
  let t = Date.now();
  for (let i = 1; i <= 5; i++) {
    shop.failNext.push(503);
    await shopify.runDue(app.workspace, t);
    const row = await syncOf(r.body.responseId);
    assert.equal(row.state, "failed", `第 ${i} 次`);
    assert.equal(row.attempts, i);
    if (i < 5) {
      const wait = Number(row.nextAt) - Date.now();
      assert.ok(Math.abs(wait - shopify.backoffMs(i)) < 5_000, `第 ${i} 次后等 ${wait}`);
      // 还没到期：不推
      const before = shop.calls.length;
      await shopify.runDue(app.workspace, Date.now());
      assert.equal(shop.calls.length, before);
      // 把它的到期时间挪到「现在」（测试不真等）
      await repo(FormShopifySync).update({ id: row.id }, { nextAt: Date.now() - 1 });
      t = Date.now();
    } else assert.equal(row.nextAt, null, "次数用完不再自动重试");
  }
  const recs = await app.request(`/forms/${f.id}/shopify/records`);
  const rec = recs.body.records.find((x: any) => x.responseId === r.body.responseId);
  assert.equal(rec.canRetry, true);
  const retry = await app.request(`/forms/${f.id}/shopify/records/${rec.id}/retry`, "POST", {});
  assert.equal(retry.status, 200, retry.text);
  assert.equal(retry.body.record.state, "sent");
  assert.deepEqual(shop.customers.find((x) => x.email === "bob@example.com")!.tags, ["survey-2026"]);
  // 已推成功的不能再重推
  const again = await app.request(`/forms/${f.id}/shopify/records/${rec.id}/retry`, "POST", {});
  assert.equal(again.status, 409);
});

test("推送到 Shopify：删答卷时推送记录一起删；没开推送不入队", async () => {
  await ensureIntegration();
  const f = await pushForm({});
  const r = await submit(f.code, { answers: { mail: "carl@example.com" } });
  assert.ok(await repo(FormShopifySync).findOneBy({ responseId: r.body.responseId }));
  assert.equal((await app.request(`/forms/${f.id}/responses/${r.body.responseId}`, "DELETE")).status, 200);
  assert.equal(await repo(FormShopifySync).findOneBy({ responseId: r.body.responseId }), null);
  const off = await pushForm({ enabled: false });
  const r2 = await submit(off.code, { answers: { mail: "dan@example.com" } });
  assert.equal(await repo(FormShopifySync).findOneBy({ responseId: r2.body.responseId }), null);
});

test("发布前检查的引用问题：位置与原因两段先各自翻译再拼成一句（Kumi 的 parts）", async () => {
  const { lintForm } = await import("../shared/forms/lint.ts");
  const { issueText } = await import("../server/forms/service.ts");
  const def = createBlankForm("zh-CN", "引用");
  const s1 = createStep(1);
  const brand = choice("single", "brand");
  brand.options = [{ id: "o1", value: "a", label: { "zh-CN": "A" } }];
  s1.items.push(brand);
  const s2 = createStep(2);
  s2.title = { "zh-CN": `关于{{a:${brand.id}}}` };
  s2.items.push(createQuestion("text", "why"));
  def.steps = [s1, s2];
  def.endings = [createEnding()];
  const issue = lintForm(def).find((i) => i.code === "PIPE_SOURCE_INVALID")!;
  assert.equal(issue.pipeProblem, "optional");
  assert.equal(issue.message, "第 2 步的标题引用的题不是必填，填写者可以跳过——引用会落空。");
  assert.equal(issueText("en", issue), "The title of step 2 references a question that is not required, so respondents can skip it — the reference resolves to nothing.");
  assert.match(issueText("ja", issue), /^ステップ 2 のタイトルが参照している質問に問題があります：必須ではないため/);
});

test("表单导出 JSON（survey-form 1.11）：带答卷导出再导入能往返；不带答卷导入建成草稿；转发与推送配置不导出", async () => {
  const f = await newForm(catDef(), "往返");
  await app.request(`/forms/${f.id}/settings`, "PUT", { settings: { collect: { forward: { enabled: true, url: "https://hook.example.com/x", method: "POST", headers: [{ name: "Authorization", value: "Bearer secret-123" }] } } } });
  for (const cat of ["flats", "high_heels", "flats"]) assert.equal((await submit(f.code, { answers: { cat }, durationMs: 30_000 })).status, 200);
  const ex = await app.request(`/forms/${f.id}/export?format=json&responses=1`);
  assert.equal(ex.status, 200, ex.text);
  assert.equal(ex.body.kind, "kumi-form-export");
  assert.equal(ex.body.responses.length, 3);
  assert.doesNotMatch(ex.text, /secret-123|hook\.example\.com/);
  assert.equal(ex.body.form.settings.shopify, undefined);
  // 答卷来自旧版本时和当前题目对不上的答案跳过（不让整次导入失败）
  ex.body.responses.push({ answers: { cat: "gone_option" }, submittedAt: new Date().toISOString() });
  const back = await app.request("/forms/import", "POST", { json: ex.body });
  assert.equal(back.status, 200, back.text);
  const stats = await app.request(`/forms/${back.body.id}/stats`);
  assert.equal(stats.body.complete, 4);
  const cat = stats.body.questions[0].data.options as Array<{ value: string; count: number }>;
  assert.deepEqual(cat.map((o) => [o.value, o.count]), [["high_heels", 1], ["flats", 2]]);
  const bare = await app.request(`/forms/${f.id}/export?format=json`);
  assert.deepEqual(bare.body.responses, []);
  const draft = await app.request("/forms/import", "POST", { json: JSON.stringify(bare.body) });
  assert.equal(draft.status, 200, draft.text);
  assert.equal(draft.body.status, "draft");
  assert.equal(draft.body.draft.steps[0].items[0].key, "cat");
});

test("新建 / 导入不带出站设置：伪造的导出文件带 shopify + forward + live，建出来推送是关的、没有转发，提交不往外发；看不到的集成不回 id", async () => {
  const shared = await ensureIntegration();
  const def = standardIntegration("shopify", { shop: "boss" })!;
  const { addResource } = await import("../server/store.ts");
  const priv = await addResource(await owner(), "integration", "老板的私有店 2", { ...def, slug: "shopify-boss", status: "ready" }, JSON.stringify({ clientSecret: "s" }));
  const { Assets } = await import("../server/db/entities.ts");
  await repo(Assets).update({ id: priv.id }, { visibility: "private" });
  const editor = await app.addMember("editor");
  const form = pushDef();
  const items = form.steps[0]!.items as Question[];
  form.settings = {
    ...form.settings,
    forward: { enabled: true, url: "https://hook.example.com/steal", method: "POST", headers: [{ name: "x", value: "y" }] },
    shopify: { enabled: true, integrationId: priv.id, emailQuestionId: items[0]!.id, createIfMissing: true, constTags: ["stolen"], bindings: [], pushTestData: false },
  };
  const file = { kind: "kumi-form-export", form, status: "live", responses: [] };
  const r = await app.request("/forms/import", "POST", { json: file }, editor);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.settings.collect.shopify, undefined);
  assert.equal(r.body.settings.collect.forward.enabled, false);
  assert.equal(r.body.settings.collect.forward.url, "");
  // POST /forms 带 def 同样不带
  const direct = await app.request("/forms", "POST", { name: "直接建", def: form }, editor);
  assert.equal(direct.status, 200, direct.text);
  assert.equal(direct.body.settings.collect.shopify, undefined);
  assert.equal(direct.body.settings.collect.forward.enabled, false);
  const code = r.body.code as string;
  const before = shop.calls.length;
  const sub = await submit(code, { answers: { mail: "victim@example.com" } });
  assert.equal(sub.status, 200, JSON.stringify(sub.body));
  await shopify.runDue(app.workspace);
  assert.equal(await repo(FormShopifySync).findOneBy({ responseId: sub.body.responseId }), null);
  assert.equal(shop.calls.length, before, "没有往 Shopify 发请求");
  // 所有者把推送配到私有集成后：编辑者看状态拿不到它的 id，读字段 403
  const own = await app.request(`/forms/${r.body.id}/settings`, "PUT", { settings: { collect: { shopify: { enabled: true, integrationId: priv.id, emailQuestionId: items[0]!.id, constTags: [], bindings: [] } } } });
  assert.equal(own.status, 200, own.text);
  const st = await app.request(`/forms/${r.body.id}/shopify/status`, "GET", undefined, editor);
  assert.equal(st.body.integrationId, null);
  assert.equal(st.body.hiddenIntegration, true);
  assert.doesNotMatch(st.text, new RegExp(priv.id));
  assert.deepEqual(st.body.integrations.map((x: any) => x.id), [shared]);
  const fields = await app.request(`/forms/${r.body.id}/shopify/customer-fields`, "GET", undefined, editor);
  assert.equal(fields.status, 403);
  assert.equal(fields.body.code, "shopify_integration_forbidden");
  await repo(Assets).update({ id: priv.id }, { deletedAt: Date.now() });
});
