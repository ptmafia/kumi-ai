// 孵化你的 Kumi 端到端（docs/superpowers/specs/2026-10-25-hatch-your-kumi-design.md）：所有者从空白的 0 → 选角色 → 长出界面 → 起名并
// 「就用这个，接上 Meta」→ 连接、本体、答案、规则逐格亮起 → 诞生记录；「直接开始」、已有团队默认、示例数据、以后再接、改一改；
// 被邀请的成员继承团队界面（角色不同时出个人微调卡）；查看者不孵化。假 Meta + 脚本化模型。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel } from "./helpers/scripted-model.ts";
import { startFakePlatforms } from "./helpers/fake-ad-platforms.ts";

await setupTestDb("hatch-flow");
await import("../server/assets/hooks");
const model = await startScriptedModel();
const app = await startApp();
const fake = await startFakePlatforms();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await fake.close();
  await teardownTestDb();
});
const { ONBOARDING_NOTE_TYPE } = await import("../shared/onboarding.ts");
const { ROLE_TEMPLATES } = await import("../shared/hatch.ts");

const ymd = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
fake.meta.campaigns.splice(0, Infinity, { id: "c_good", name: "春季上新", status: "ACTIVE" }, { id: "c_bad", name: "秋季清仓 F", status: "ACTIVE" });
for (let d = -15; d <= -1; d++)
  fake.meta.insights.push(
    { campaign_id: "c_good", campaign_name: "春季上新", date_start: ymd(d), date_stop: ymd(d), spend: "100", account_currency: "USD", action_values: [{ action_type: "omni_purchase", value: "400" }] },
    { campaign_id: "c_bad", campaign_name: "秋季清仓 F", date_start: ymd(d), date_stop: ymd(d), spend: "100", account_currency: "USD", action_values: [{ action_type: "omni_purchase", value: "50" }] },
  );
model.setScript("kumi-hatch", (i) => (/你是 Kumi/.test(i.system) ? { text: "这是回答。" } : { text: "标题" }));

type As = { cookie?: string; headers?: Record<string, string> } | undefined;
const addProvider = async (as?: As) => {
  const p = await app.request("/resources", "POST", { kind: "provider", name: "m", data: { protocol: "openai", baseUrl: model.base, model: "kumi-hatch", contextWindow: 64000, maxRetries: 0 }, secret: "k" }, as);
  assert.equal(p.status, 201, p.text);
};
await addProvider();
const notes = async (sid: string, as?: As) => {
  const d = (await app.request(`/sessions/${sid}`, "GET", undefined, as)).body;
  return (d.messages as any[]).filter((m) => m.data?.customType === ONBOARDING_NOTE_TYPE).map((m) => m.data.details);
};
const view = async (as?: As) => (await app.request("/onboarding", "GET", undefined, as)).body;
const act = async (body: unknown, as?: As) => app.request("/onboarding/act", "POST", body, as);
const boot = async (as?: As) => (await app.request("/bootstrap", "GET", undefined, as)).body;
const until = async (fn: () => Promise<boolean>, what: string) => {
  for (let n = 0; n < 400; n++) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.fail("没等到：" + what);
};
/** 新工作空间（所有者），并进上手 */
const freshWorkspace = async (name: string) => {
  const w = await app.request("/workspaces", "POST", { name });
  const as = { headers: { "x-workspace-id": (w.body.id ?? w.body.workspace?.id) as string } };
  const r = await app.request("/onboarding/start", "POST", {}, as);
  assert.equal(r.body.created, true, r.text);
  return { as, sid: r.body.sessionId as string };
};

let ownerSession = "";

test("真正的 0：所有者第一次进来，侧栏只有产品保证的部件；bootstrap 带空白的孵化（0 / 4、名字 = 工作空间名）", async () => {
  const r = await app.request("/onboarding/start", "POST", {});
  assert.equal(r.body.created, true, r.text);
  ownerSession = r.body.sessionId;
  const b = await boot();
  assert.equal(b.hatch.phase, "empty");
  assert.equal(b.hatch.lit, 0);
  assert.equal(b.hatch.name, b.workspace.name);
  assert.equal(b.hatch.sessionId, ownerSession);
  assert.deepEqual(b.ui.sidebar, []);
  const role = (await notes(ownerSession))[0];
  assert.match(role.text, /长出一个你自己的 Kumi/);
});

test("选「广告投放」：长出界面（确认卡：名字、首选平台 Meta、按角色的模板），还没写界面资产", async () => {
  const r = await act({ step: "role", choice: "pick", role: "ads" });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.state.current, "hatch");
  const n = (await notes(ownerSession)).at(-1);
  assert.equal(n.step, "hatch");
  assert.equal(n.reply, "广告投放");
  assert.equal(n.hatch.role, "ads");
  assert.equal(n.hatch.platform, "meta");
  assert.deepEqual(n.hatch.config, ROLE_TEMPLATES.ads);
  assert.equal(n.hatch.name, (await boot()).workspace.name);
  assert.equal((await app.request("/ui-config")).body.team.version, 0);
  assert.equal((await boot()).hatch.phase, "empty");
});

test("成员不能替所有者确认孵化，也改不了工作空间名", async () => {
  const m = await app.addMember("editor");
  const before = (await boot()).workspace.name;
  const r = await act({ step: "hatch", choice: "accept", name: "被成员改的名字", then: "choose" }, m);
  assert.ok(r.status === 404 || r.status === 403 || r.body.state?.current !== "connect", r.text);
  assert.equal((await boot()).workspace.name, before);
  assert.equal((await app.request("/ui-config")).body.team.version, 0);
});

test("「就用这个，接上 Meta」：起名、写成团队默认 v1（版本说明：按角色孵化）、当场打开 Meta 的连接；格子「界面」亮", async () => {
  const r = await act({ step: "hatch", choice: "accept", name: "  增长小队  ", then: "platform" });
  assert.equal(r.status, 200, r.text);
  assert.ok(r.body.connect?.integrationId, r.text);
  assert.equal(r.body.state.current, "connect");
  assert.equal(r.body.state.await.kind, "connect");
  assert.ok(r.body.state.hatch.confirmedAt);
  const ui = (await app.request("/ui-config")).body;
  assert.equal(ui.team.version, 1);
  assert.deepEqual(ui.effective, ROLE_TEMPLATES.ads);
  const asset = (await app.request(`/ui-config/assets/${ui.team.assetId}`)).body;
  assert.equal(asset.note.action, "hatch");
  assert.equal(asset.note.role, "ads");
  const b = await boot();
  assert.equal(b.workspace.name, "增长小队");
  assert.equal(b.hatch.name, "增长小队");
  assert.equal(b.hatch.phase, "hatching");
  assert.equal(b.hatch.cells.ui, "lit");
  assert.equal(b.hatch.cells.connection, "waiting");
  assert.equal(b.hatch.lit, 1);
  const n = (await notes(ownerSession)).at(-1);
  assert.equal(n.step, "connect");
  assert.equal(n.reply, "就用这个，接上 Meta");
  // 重复点（另一个标签页）：原样，不再写一版
  const dup = await act({ step: "hatch", choice: "accept", name: "别的名字", then: "platform" });
  assert.equal(dup.body.state.current, "connect");
  assert.equal((await app.request("/ui-config")).body.team.version, 1);
  assert.equal((await boot()).workspace.name, "增长小队");
});

test("「直接开始」：不孵化——没有确认卡、侧栏不出进度、首页不出空白画布", async () => {
  const { as, sid } = await freshWorkspace("直接开始的空间");
  assert.equal((await boot(as)).hatch.phase, "empty");
  const r = await act({ step: "role", choice: "skip" }, as);
  assert.equal(r.body.state.current, "connect");
  assert.ok(r.body.state.na.includes("hatch"));
  assert.ok(!(await notes(sid, as)).some((n) => n.step === "hatch"));
  assert.equal((await boot(as)).hatch, null);
});

test("已经有团队默认界面的所有者：不再孵化", async () => {
  const w = await app.request("/workspaces", "POST", { name: "改过界面的空间" });
  const as = { headers: { "x-workspace-id": (w.body.id ?? w.body.workspace?.id) as string } };
  const put = await app.request("/ui-config", "PUT", { scope: "team", config: { sidebar: { promoted: [{ kind: "nav", key: "assets" }] }, today: { sections: ["pending", "connection"] } } }, as);
  assert.equal(put.status, 200, put.text);
  const r = await app.request("/onboarding/start", "POST", {}, as);
  assert.equal((await boot(as)).hatch, null, "已有团队默认：不出空白画布");
  const pick = await act({ step: "role", choice: "pick", role: "ecommerce" }, as);
  assert.equal(pick.body.state.current, "connect");
  assert.ok(pick.body.state.na.includes("hatch"));
  assert.ok(!(await notes(r.body.sessionId, as)).some((n) => n.step === "hatch"));
  assert.equal((await app.request("/ui-config", "GET", undefined, as)).body.team.version, 1);
});

test("「先用示例数据看看」：界面照样写、接数据跳过；连接与本体用示例点亮", async () => {
  const { as, sid } = await freshWorkspace("示例的空间");
  await act({ step: "role", choice: "pick", role: "ecommerce" }, as);
  const r = await act({ step: "hatch", choice: "accept", name: "示例的空间", then: "sample" }, as);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.state.via, "sample");
  assert.ok(r.body.state.skipped.includes("connect"));
  const b = await boot(as);
  assert.equal(b.workspace.name, "示例的空间", "名字没改：不改名");
  assert.deepEqual(b.hatch.cells, { ui: "lit", connection: "sample", ontology: "sample", rule: "waiting" });
  const ns = await notes(sid, as);
  assert.equal(ns.find((n) => n.step === "answer")?.answer?.sample, true);
  assert.equal((await app.request("/ui-config", "GET", undefined, as)).body.team.version, 1);
});

test("「以后再接」：界面照样启用，格子保持等待", async () => {
  const { as } = await freshWorkspace("以后再接的空间");
  await act({ step: "role", choice: "pick", role: "content" }, as);
  const r = await act({ step: "hatch", choice: "accept", name: "以后再接的空间", then: "later" }, as);
  assert.ok(r.body.state.skipped.includes("connect"));
  const b = await boot(as);
  assert.deepEqual(b.hatch.cells, { ui: "lit", connection: "waiting", ontology: "waiting", rule: "waiting" });
  assert.deepEqual(b.ui.effective, ROLE_TEMPLATES.content);
});

test("「改一改」：界面先写成 v1，停在接数据，把一句话放进输入框让人说怎么改", async () => {
  const { as } = await freshWorkspace("改一改的空间");
  await act({ step: "role", choice: "pick", role: "lead" }, as);
  const r = await act({ step: "hatch", choice: "accept", name: "改一改的空间", then: "edit" }, as);
  assert.equal(r.body.state.current, "connect");
  assert.ok(r.body.draft && r.body.draft.length > 0, r.text);
  assert.equal((await app.request("/ui-config", "GET", undefined, as)).body.team.version, 1);
  // 名字不能是空的
  assert.equal((await act({ step: "hatch", choice: "accept", name: "   ", then: "choose" }, as)).body.state.current, "connect");
});

test("名字是空白：400，不确认", async () => {
  const { as } = await freshWorkspace("空白名字的空间");
  await act({ step: "role", choice: "pick", role: "ads" }, as);
  const r = await act({ step: "hatch", choice: "accept", name: "   ", then: "choose" }, as);
  assert.equal(r.status, 400, r.text);
  assert.equal((await view(as)).state.current, "hatch");
});
