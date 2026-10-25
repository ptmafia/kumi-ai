// 孵化：模板对不上时，端到端（docs/superpowers/specs/2026-10-25-h-design.md 第三节）：角色页用一句话说你做什么 → 模型声明（脚本化模型）
// → 按声明长出界面；不是在说自己做什么 → 当普通消息；读不了 / 超时 → 通用模板；「直接开始」也孵化；来源不在内置平台里 → 在对话里接或上传表格。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel } from "./helpers/scripted-model.ts";

await setupTestDb("hatch-describe-flow");
await import("../server/assets/hooks");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});
const { ONBOARDING_NOTE_TYPE } = await import("../shared/onboarding.ts");
const { GENERIC_TEMPLATE } = await import("../shared/hatch.ts");
const { _setDeclareForTests } = await import("../server/onboarding/describe.ts");

let declared: string = "";
let declareCalls = 0;
model.setScript("kumi-hd", (i) => {
  if (/describes_work/.test(i.system)) {
    declareCalls++;
    return { text: declared };
  }
  return /你是 Kumi/.test(i.system) ? { text: "这是回答。" } : { text: "标题" };
});
const p = await app.request("/resources", "POST", { kind: "provider", name: "m", data: { protocol: "openai", baseUrl: model.base, model: "kumi-hd", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(p.status, 201, p.text);

type As = { headers: Record<string, string> };
const notes = async (sid: string, as: As) => {
  const d = (await app.request(`/sessions/${sid}`, "GET", undefined, as)).body;
  return (d.messages as any[]).filter((m) => m.data?.customType === ONBOARDING_NOTE_TYPE).map((m) => m.data.details);
};
const act = async (body: unknown, as: As) => app.request("/onboarding/act", "POST", body, as);
const boot = async (as: As) => (await app.request("/bootstrap", "GET", undefined, as)).body;
const fresh = async (name: string) => {
  const w = await app.request("/workspaces", "POST", { name });
  const as = { headers: { "x-workspace-id": (w.body.id ?? w.body.workspace?.id) as string } };
  const r = await app.request("/onboarding/start", "POST", {}, as);
  assert.equal(r.body.created, true, r.text);
  return { as, sid: r.body.sessionId as string };
};
const XHS = { describes_work: true, role: "content", summary: "护肤品牌的小红书和抖音投放", sidebar: ["assets", "automations"], today: ["anomaly", "pending", "rule", "connection"], source: "other", source_name: "小红书" };

test("角色页说了一句 → 按声明长出界面（概括、来源小红书）；「就用这个，在对话里接上 小红书」写团队默认并替用户说接入", async () => {
  const { as, sid } = await fresh("护肤空间");
  declared = JSON.stringify(XHS);
  const r = await act({ step: "role", choice: "describe", text: "我负责一家护肤品牌的小红书和抖音投放" }, as);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.state.current, "hatch");
  assert.equal(r.body.state.role, "content");
  const n = (await notes(sid, as)).at(-1);
  assert.equal(n.step, "hatch");
  assert.equal(n.reply, "我负责一家护肤品牌的小红书和抖音投放");
  assert.equal(n.hatch.summary, "护肤品牌的小红书和抖音投放");
  assert.equal(n.hatch.source, "小红书");
  assert.equal(n.hatch.platform, null);
  assert.equal(n.hatch.via, "describe");
  assert.match(n.text, /按你说的（护肤品牌的小红书和抖音投放）/);
  assert.match(n.text, /接上小红书就开始/);
  const ok = await act({ step: "hatch", choice: "accept", name: "护肤空间", then: "platform" }, as);
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.body.send, "帮我接入小红书的数据");
  assert.equal(ok.body.state.current, "connect");
  assert.equal(ok.body.state.await.kind, "connect");
  assert.equal(ok.body.state.await.source, "小红书");
  const ui = (await app.request("/ui-config", "GET", undefined, as)).body;
  // 模型只挑四个板块；「广告落地页」按孵化模板的位置补在「等你处理」后面（shared/hatch.ts planFromDeclared）
  assert.deepEqual(ui.effective.today.sections, ["anomaly", "pending", "site", "rule", "connection"]);
  assert.deepEqual(ui.sidebar.map((e: any) => e.id), ["nav:assets", "nav:automations"]);
  const last = (await notes(sid, as)).at(-1);
  assert.equal(last.reply, "就用这个，在对话里接上小红书");
  const b = await boot(as);
  assert.equal(b.hatch.source, "小红书");
  assert.equal(b.hatch.platform, null);
});

test("接数据那一步也给声明的来源一块：点了替用户说接入；也能上传表格", async () => {
  const { as, sid } = await fresh("换平台的空间");
  declared = JSON.stringify(XHS);
  await act({ step: "role", choice: "describe", text: "小红书和抖音" }, as);
  const c = await act({ step: "hatch", choice: "accept", name: "换平台的空间", then: "choose" }, as);
  assert.equal(c.body.state.current, "connect");
  const n = (await notes(sid, as)).at(-1);
  assert.equal(n.step, "connect");
  assert.equal(n.source, "小红书");
  const s = await act({ step: "connect", choice: "source" }, as);
  assert.equal(s.body.send, "帮我接入小红书的数据");
});

test("确认卡「上传表格」：界面照样写，停在接数据，打开选文件", async () => {
  const { as } = await fresh("上传的空间");
  declared = JSON.stringify(XHS);
  await act({ step: "role", choice: "describe", text: "小红书和抖音" }, as);
  const u = await act({ step: "hatch", choice: "accept", name: "上传的空间", then: "upload" }, as);
  assert.equal(u.status, 200, u.text);
  assert.equal(u.body.state.current, "connect");
  assert.equal(u.body.state.await.kind, "upload");
  assert.match(u.body.prefill, /我上传了一份表格/);
  assert.equal((await app.request("/ui-config", "GET", undefined, as)).body.team.version, 1);
});

test("不是在说自己做什么：当普通消息发给 Kumi（返回 send），角色那一步留着", async () => {
  const { as, sid } = await fresh("提问的空间");
  declared = JSON.stringify({ describes_work: false });
  const r = await act({ step: "role", choice: "describe", text: "你能帮我做什么？" }, as);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.send, "你能帮我做什么？");
  assert.equal(r.body.state.current, "role");
  assert.ok(!(await notes(sid, as)).some((n) => n.step === "hatch"));
});

test("模型回了读不了的东西：通用模板，确认卡上一句「没来得及细调」；主按钮选数据来源（停在接数据，不替用户接）", async () => {
  const { as, sid } = await fresh("没读准的空间");
  declared = "嗯，我想想";
  const r = await act({ step: "role", choice: "describe", text: "我做 B2B 线索" }, as);
  assert.equal(r.body.state.current, "hatch");
  assert.equal(r.body.state.role, null);
  const n = (await notes(sid, as)).at(-1);
  assert.equal(n.hatch.via, "fallback");
  assert.match(n.text, /没来得及按你说的细调/);
  assert.deepEqual(n.hatch.config, GENERIC_TEMPLATE);
  const ok = await act({ step: "hatch", choice: "accept", name: "没读准的空间", then: "platform" }, as);
  assert.equal(ok.body.send, undefined);
  assert.equal(ok.body.connect, undefined);
  assert.equal(ok.body.state.current, "connect");
});

test("模型超时：同样退回通用模板（不卡住上手）", async () => {
  const { as, sid } = await fresh("超时的空间");
  _setDeclareForTests(async () => {
    throw new Error("timeout");
  });
  try {
    const r = await act({ step: "role", choice: "describe", text: "我做 B2B 线索" }, as);
    assert.equal(r.body.state.current, "hatch");
    assert.equal((await notes(sid, as)).at(-1).hatch.via, "fallback");
  } finally {
    _setDeclareForTests(null);
  }
});

test("「直接开始」也孵化：通用模板的确认卡，确认后团队默认就是通用模板", async () => {
  const { as, sid } = await fresh("直接开始的空间");
  const r = await act({ step: "role", choice: "skip" }, as);
  assert.equal(r.body.state.current, "hatch");
  const n = (await notes(sid, as)).at(-1);
  assert.equal(n.reply, "直接开始");
  assert.equal(n.hatch.via, "generic");
  assert.equal(n.hatch.role, null);
  assert.match(n.text, /通用的样子/);
  const ok = await act({ step: "hatch", choice: "accept", name: "直接开始的空间", then: "platform" }, as);
  assert.equal(ok.body.state.current, "connect");
  assert.deepEqual((await app.request("/ui-config", "GET", undefined, as)).body.effective, GENERIC_TEMPLATE);
  assert.equal((await boot(as)).hatch.phase, "hatching");
});

test("一句话：空的、太长的 400；两个标签页同时说只推进一次", async () => {
  const { as, sid } = await fresh("并发的空间");
  assert.equal((await act({ step: "role", choice: "describe", text: "   " }, as)).status, 400);
  assert.equal((await act({ step: "role", choice: "describe", text: "长".repeat(501) }, as)).status, 400);
  declared = JSON.stringify(XHS);
  const [a, b] = await Promise.all([act({ step: "role", choice: "describe", text: "小红书" }, as), act({ step: "role", choice: "describe", text: "小红书" }, as)]);
  assert.equal(a.body.state.current, "hatch");
  assert.equal(b.body.state.current, "hatch");
  assert.equal((await notes(sid, as)).filter((n) => n.step === "hatch").length, 1);
});

test("被邀请的成员在角色页说一句：只取最接近的角色，不孵化", async () => {
  const m = await app.addMember("editor");
  const s = await app.request("/onboarding/start", "POST", {}, m);
  assert.equal(s.body.created, true, s.text);
  declared = JSON.stringify({ ...XHS, role: "ecommerce" });
  const r = await act({ step: "role", choice: "describe", text: "我管店铺的订单和库存" }, m as never);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.state.role, "ecommerce");
  assert.notEqual(r.body.state.current, "role");
  assert.equal(r.body.state.hatch, undefined);
});

test("复核：另一个标签页已经选了角色，这边说的那句话不丢——当普通消息发给 Kumi", async () => {
  const { as } = await fresh("两个标签页的空间");
  await act({ step: "role", choice: "pick", role: "ads" }, as);
  declared = JSON.stringify(XHS);
  const r = await act({ step: "role", choice: "describe", text: "昨天花了多少？" }, as);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.send, "昨天花了多少？");
});

test("复核：查看者不走孵化声明（不白花一次模型调用）；成员声明出「管团队」时不记成成员没有的角色", async () => {
  const v = await app.addMember("viewer");
  await app.request("/onboarding/start", "POST", {}, v);
  const calls = declareCalls;
  const r = await act({ step: "role", choice: "describe", text: "我负责投放" }, v as never);
  assert.ok(r.status === 403 || r.status === 400, r.text);
  assert.equal(declareCalls, calls);
  const m = await app.addMember("editor");
  await app.request("/onboarding/start", "POST", {}, m);
  declared = JSON.stringify({ ...XHS, role: "lead" });
  const r2 = await act({ step: "role", choice: "describe", text: "我管团队" }, m as never);
  assert.equal(r2.body.state.role, null);
});

test("复核：声明出了「是在说工作」但没有概括、也没有认得的角色时，不写空括号，用通用的话", async () => {
  const { as, sid } = await fresh("没有概括的空间");
  declared = JSON.stringify({ describes_work: true, role: "ceo", summary: "x".repeat(80) });
  await act({ step: "role", choice: "describe", text: "嗯我做很多事" }, as);
  const n = (await notes(sid, as)).at(-1);
  assert.doesNotMatch(n.text, /（）|\(\)/);
});

test("复核：声明的孵化不写死「先看等你拍板的事」（顺序是模型排的，预览可能不一样）；接数据那一步用概括说话，不套角色话术", async () => {
  const { as, sid } = await fresh("顺序的空间");
  declared = JSON.stringify(XHS);
  await act({ step: "role", choice: "describe", text: "小红书和抖音投放" }, as);
  const n = (await notes(sid, as)).at(-1);
  assert.doesNotMatch(n.text, /先看等你拍板的事/);
  await act({ step: "hatch", choice: "accept", name: "顺序的空间", then: "choose" }, as);
  const c = (await notes(sid, as)).at(-1);
  assert.equal(c.step, "connect");
  assert.match(c.text, /护肤品牌的小红书和抖音投放/);
  assert.doesNotMatch(c.text, /哪些页面留不住人/);
});

test("复核：诞生记录里「接上数据」（没有首选来源、没跳过接数据）替用户说一句接入，不是点了没反应", async () => {
  const { birthRecord } = await import("../server/onboarding/hatch.ts");
  const { as } = await fresh("诞生记录的空间");
  await act({ step: "role", choice: "skip" }, as);
  const ws = as.headers["x-workspace-id"];
  const { repo } = await import("../server/db/data-source.ts");
  const { Onboarding, Memberships } = await import("../server/db/entities.ts");
  const own = await repo(Memberships).findOneByOrFail({ workspaceId: ws, role: "owner" });
  const row = await repo(Onboarding).findOneByOrFail({ workspaceId: ws, userId: own.userId });
  const s = { ...JSON.parse(row.state), hatch: { ...JSON.parse(row.state).hatch, confirmedAt: Date.now() }, via: "upload", skipped: [] };
  const rec = await birthRecord({ workspaceId: ws, userId: own.userId, role: "owner" }, row, s, "zh");
  const n = rec.next.find((x: any) => /接上数据/.test(x.label));
  assert.ok(n, JSON.stringify(rec.next));
  assert.equal(n!.resume, undefined);
  assert.match(n!.send ?? "", /帮我接入数据/);
});
