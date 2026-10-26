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
const { repo } = await import("../server/db/data-source.ts");
const { Onboarding } = await import("../server/db/entities.ts");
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
  assert.equal(r.body.state.hatch.name, "增长小队", "确认的名字记进状态（确认过的卡片显示新名字）");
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

test("「直接开始」也孵化（h 流）：通用模板的确认卡，空白画布照旧等确认", async () => {
  const { as, sid } = await freshWorkspace("直接开始的空间");
  assert.equal((await boot(as)).hatch.phase, "empty");
  const r = await act({ step: "role", choice: "skip" }, as);
  assert.equal(r.body.state.current, "hatch");
  const n = (await notes(sid, as)).at(-1);
  assert.equal(n.step, "hatch");
  assert.equal(n.hatch.via, "generic");
  assert.equal(n.hatch.platform, null);
  assert.equal((await boot(as)).hatch.phase, "empty");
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
  assert.equal(b.hatch.lit, 1, "示例不算进度");
  assert.deepEqual(b.hatch.skipped, [], "示例点亮的不是跳过");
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
  assert.deepEqual(b.hatch.skipped, ["connection"], "跳过了接数据：连接画虚线、写「还差连接」");
  assert.ok(b.hatch.startedAt > 0);
  assert.ok(b.hatch.detail.uiAssetId);
  assert.equal(b.hatch.detail.uiVersion, 1);
  assert.deepEqual(b.ui.effective, ROLE_TEMPLATES.content);
});

test("「改一改」：界面先写成 v1，停在接数据，把一句话放进输入框让人说怎么改", async () => {
  const { as } = await freshWorkspace("改一改的空间");
  await act({ step: "role", choice: "pick", role: "lead" }, as);
  const r = await act({ step: "hatch", choice: "accept", name: "改一改的空间", then: "edit" }, as);
  assert.equal(r.body.state.current, "connect");
  assert.match(r.body.draft, /团队的界面/, "改一改改的是团队默认（所有者孵化的就是团队的），不是个人界面");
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

const waitRun = async (runId: string, done = (r: any) => !["running", "awaiting_approval", "queued"].includes(r.status)) => {
  for (let n = 0; n < 600; n++) {
    const r = (await app.request("/runs/" + runId)).body;
    if (done(r)) return r;
    await new Promise((res) => setTimeout(res, 25));
  }
  assert.fail("运行没结束");
};

test("接上 Meta → 连接、本体、第一个答案亮；建好第一条规则 → 规则亮；邀请前一条是诞生记录（用时、按时间顺序的资产，每项能点开）", async () => {
  const integId = (await view()).state.await.integrationId;
  const full = (await app.request(`/resources/${integId}`)).body;
  await app.request(`/resources/${integId}`, "PUT", { kind: "integration", name: full.name, data: { ...full.data, baseUrl: fake.integrations().meta.data.baseUrl } });
  const cred = await app.request(`/integrations/${integId}/credentials`, "PUT", { scope: "workspace", credentials: JSON.parse(fake.integrations().meta.secret) });
  assert.equal(cred.status, 200, cred.text);
  await until(async () => (await view()).state.current === "today", "接好后到「今天」这一步");
  let b = await boot();
  assert.deepEqual(b.hatch.cells, { ui: "lit", connection: "lit", ontology: "lit", rule: "waiting" });
  assert.equal(b.hatch.lit, 3);
  assert.deepEqual(b.hatch.platforms, ["Meta 广告"], "格子里写集成的显示名（按界面语言）");
  const st = (await view()).state;
  assert.ok(st.hatch.connectedAt >= st.hatch.confirmedAt);
  assert.equal(st.hatch.integrationId, integId);

  const r = await act({ step: "today", choice: "accept", time: "09:00" });
  const run = await app.request(`/sessions/${ownerSession}/runs`, "POST", { input: r.body.send });
  assert.equal(run.status, 201, run.text);
  const waiting = await waitRun(run.body.runId, (x) => x.status === "awaiting_approval" || !["running", "queued"].includes(x.status));
  const action = waiting.actions.find((a: any) => a.status === "awaiting_approval");
  assert.ok(action, JSON.stringify(waiting).slice(0, 400));
  await app.request(`/actions/${action.id}/decision`, "POST", { approved: true });
  await app.waitRun(run.body.runId);
  await until(async () => (await view()).state.current === "invite", "建好规则后到「叫上同事」");

  const ns = await notes(ownerSession);
  assert.equal(ns.at(-1).step, "invite");
  const birth = ns.at(-2);
  assert.equal(birth.step, "birth");
  assert.equal(birth.birth.name, "增长小队");
  assert.ok(birth.birth.ms > 0);
  assert.deepEqual(birth.birth.items.map((x: any) => x.kind), ["ui", "connection", "ontology", "answer", "rule"]);
  const ats = birth.birth.items.map((x: any) => x.at);
  assert.deepEqual([...ats].sort((x: number, y: number) => x - y), ats, "按时间顺序");
  assert.equal(birth.birth.items[0].route.name, "asset");
  assert.equal(birth.birth.items[0].label, "团队默认 v1");
  assert.deepEqual(birth.birth.items[1].route, { name: "connection", id: integId });
  assert.equal(birth.birth.items[1].label, "Meta 广告", "连接写集成的显示名");
  assert.equal(birth.birth.items[3].label, "上周花费和 ROAS", "第一个答案写答案的主题（按角色、实际算的指标）");
  assert.equal(birth.birth.items[4].route.name, "rule");
  assert.equal(birth.birth.items[4].label, "广告活动的 ROAS（平台口径）跌破 1.5", "规则名按上手时的那句、按界面语言写（英文、日文界面不出中文标题）");
  assert.ok(birth.birth.items[4].route.ruleId);
  assert.ok(birth.birth.next.length <= 2);
  assert.ok(birth.birth.next.every((n: any) => !n.resume), "接好了：不用再回到接数据");
  assert.deepEqual(birth.birth.cells, { ui: "lit", connection: "lit", ontology: "lit", rule: "lit" }, "合上的记录：标题前画合上的环");
  assert.equal((await view()).state.hatch.birthClosed, true, "在对话里合上：记下最近那份是合上的，bootstrap 不再重写");
  // 读 bootstrap 不改上手状态（以前全亮时在读里写 hatchedAt，会和运行结束钩子的比较后写撞上，「今天」那一步卡住）
  const before = (await repo(Onboarding).findOneByOrFail({ sessionId: ownerSession })).state;
  b = await boot();
  assert.equal(b.hatch.phase, "hatched");
  assert.ok(b.hatch.hatchedAt);
  assert.equal(b.hatch.detail.rule, "广告活动的 ROAS（平台口径）跌破 1.5");
  assert.equal((await repo(Onboarding).findOneByOrFail({ sessionId: ownerSession })).state, before, "bootstrap 只读");
  // 再走一次（重复的 invite 推进）不会再写一份
  await act({ step: "invite", choice: "skip" });
  assert.equal((await notes(ownerSession)).filter((n) => n.step === "birth").length, 1);
});

test("四格全亮后读 bootstrap：「已孵化」的时间现算，不往上手状态里写（不和运行结束钩子的比较后写抢）", async () => {
  const row = await repo(Onboarding).findOneByOrFail({ sessionId: ownerSession });
  const st = JSON.parse(row.state);
  delete st.hatch.hatchedAt;
  await repo(Onboarding).update({ workspaceId: row.workspaceId, userId: row.userId }, { state: JSON.stringify(st) });
  const before = (await repo(Onboarding).findOneByOrFail({ sessionId: ownerSession })).state;
  const b = await boot();
  assert.equal(b.hatch.phase, "hatched");
  assert.ok(b.hatch.hatchedAt >= st.hatch.confirmedAt);
  assert.equal((await repo(Onboarding).findOneByOrFail({ sessionId: ownerSession })).state, before);
});

test("示例数据走到邀请：诞生记录只列长出来的（界面、示例的第一个答案），「接上真实数据」排第一；接上我的数据后再走完重写一份", async () => {
  const { as, sid } = await freshWorkspace("示例诞生的空间");
  await act({ step: "role", choice: "pick", role: "ads" }, as);
  await act({ step: "hatch", choice: "accept", name: "示例诞生的空间", then: "sample" }, as);
  assert.equal((await view(as)).state.current, "invite");
  let ns = await notes(sid, as);
  const birth = ns.at(-2);
  assert.equal(birth.step, "birth");
  assert.deepEqual(birth.birth.items.map((x: any) => [x.kind, !!x.sample]), [["ui", false], ["answer", true]]);
  assert.equal(birth.birth.next[0].resume, true);
  assert.equal(birth.birth.next[0].label, "接上真实数据");
  const back = await act({ step: "connect", choice: "resume" }, as);
  assert.equal(back.body.state.current, "connect");
  assert.equal(back.body.state.hatch.birthAt, undefined, "回到接数据：之后再写一份诞生记录");
  await act({ step: "connect", choice: "skip" }, as);
  ns = await notes(sid, as);
  assert.equal(ns.filter((n) => n.step === "birth").length, 2);
});

test("被邀请的成员：第一句说明是谁孵化的；角色和团队默认不同 → 个人微调卡（现有对比卡），确认后只改个人补丁", async () => {
  const m = await app.addMember("member");
  const r = await app.request("/onboarding/start", "POST", {}, m);
  assert.equal(r.body.created, true, r.text);
  let ns = await notes(r.body.sessionId, m);
  assert.match(ns[0].text, /增长小队 是 owner 孵化的，这是团队的界面/);
  assert.equal((await boot(m)).hatch ?? null, null, "成员不孵化");
  const pick = await act({ step: "role", choice: "pick", role: "ecommerce" }, m);
  assert.equal(pick.body.state.current, "tune");
  ns = await notes(r.body.sessionId, m);
  const tune = ns.at(-1);
  assert.equal(tune.step, "tune");
  assert.deepEqual(tune.tune.before, ROLE_TEMPLATES.ads);
  assert.ok(tune.tune.after.sidebar.promoted.some((x: any) => x.key === "ontology"));
  const ok = await act({ step: "tune", choice: "accept" }, m);
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.body.state.current, "try");
  const ui = (await app.request("/ui-config", "GET", undefined, m)).body;
  assert.equal(ui.personal.customized, true);
  assert.equal(ui.team.version, 1, "团队默认不变");
  assert.equal((await notes(r.body.sessionId, m)).find((n) => n.step === "rules").reply, "只改我的");
});

test("角色和团队默认一样的成员：不出微调卡（编号跳过）；查看者不孵化、不改界面", async () => {
  const m = await app.addMember("member");
  const r = await app.request("/onboarding/start", "POST", {}, m);
  const pick = await act({ step: "role", choice: "pick", role: "ads" }, m);
  assert.ok(pick.body.state.na.includes("tune"));
  assert.ok(!(await notes(r.body.sessionId, m)).some((n) => n.step === "tune"));
  const v = await app.addMember("viewer");
  const vr = await app.request("/onboarding/start", "POST", {}, v);
  await act({ step: "role", choice: "pick", role: "ecommerce" }, v);
  assert.deepEqual((await notes(vr.body.sessionId, v)).map((n) => n.step), ["role", "rules", "needs"]);
  assert.equal((await act({ step: "tune", choice: "accept" }, v)).body.state.current, null);
});

test("两个标签页同时确认孵化：只写一版团队默认、只改一次名、只接一次平台", async () => {
  const { as } = await freshWorkspace("并发确认的空间");
  await act({ step: "role", choice: "pick", role: "ads" }, as);
  const [a, b2] = await Promise.all([
    act({ step: "hatch", choice: "accept", name: "名字甲", then: "platform" }, as),
    act({ step: "hatch", choice: "accept", name: "名字乙", then: "platform" }, as),
  ]);
  assert.equal(a.status, 200, a.text);
  assert.equal(b2.status, 200, b2.text);
  assert.equal((await app.request("/ui-config", "GET", undefined, as)).body.team.version, 1, "只写一版");
  assert.equal([a, b2].filter((x) => x.body.connect).length, 1, "只接一次");
  const name = (await boot(as)).workspace.name;
  assert.ok(name === "名字甲" || name === "名字乙");
});

test("确认卡开着时团队默认已经被改过（说一句话改了界面）：确认不覆盖它", async () => {
  const { as } = await freshWorkspace("确认前改过界面的空间");
  await act({ step: "role", choice: "pick", role: "ads" }, as);
  const custom = { sidebar: { promoted: [{ kind: "nav", key: "assets" }] }, today: { sections: ["pending", "connection"] } };
  assert.equal((await app.request("/ui-config", "PUT", { scope: "team", config: custom }, as)).status, 200);
  const r = await act({ step: "hatch", choice: "accept", name: "确认前改过界面的空间", then: "choose" }, as);
  assert.equal(r.status, 200, r.text);
  const ui = (await app.request("/ui-config", "GET", undefined, as)).body;
  assert.equal(ui.team.version, 1);
  assert.deepEqual(ui.effective, custom);
});

test("示例数据 → 叫上同事点了「以后再说」（上手走完）→ 接上真实数据：走到最后重写一份诞生记录", async () => {
  const { as, sid } = await freshWorkspace("示例后走完的空间");
  await act({ step: "role", choice: "pick", role: "ads" }, as);
  await act({ step: "hatch", choice: "accept", name: "示例后走完的空间", then: "sample" }, as);
  const ns0 = await notes(sid, as);
  assert.equal(ns0.find((n) => n.step === "birth").birth.items.find((x: any) => x.kind === "answer").label, "上周花费和 ROAS（示例）".replace("（示例）", ""), "示例答案也按主题写");
  await act({ step: "invite", choice: "skip" }, as);
  assert.equal((await view(as)).state.current, null);
  const back = await act({ step: "connect", choice: "resume" }, as);
  assert.equal(back.body.state.current, "connect");
  await act({ step: "connect", choice: "skip" }, as);
  const ns = await notes(sid, as);
  assert.equal(ns.filter((n) => n.step === "birth").length, 2, "重写一份");
  assert.equal(ns.at(-1).step, "invite", "又问一次叫上同事");
});

test("对话以外合上：跳过了规则走完上手 → 过几天在别处建了第一条规则 → 读 bootstrap 时按当时的资产重写一份合上的诞生记录，只写一次", async () => {
  const { as, sid } = await freshWorkspace("后来合上的空间");
  await act({ step: "role", choice: "pick", role: "ads" }, as);
  const r = await act({ step: "hatch", choice: "accept", name: "后来合上的空间", then: "platform" }, as);
  const integId = r.body.connect.integrationId;
  const full = (await app.request(`/resources/${integId}`, "GET", undefined, as)).body;
  await app.request(`/resources/${integId}`, "PUT", { kind: "integration", name: full.name, data: { ...full.data, baseUrl: fake.integrations().meta.data.baseUrl } }, as);
  const cred = await app.request(`/integrations/${integId}/credentials`, "PUT", { scope: "workspace", credentials: JSON.parse(fake.integrations().meta.secret) }, as);
  assert.equal(cred.status, 200, cred.text);
  await until(async () => (await view(as)).state.current === "today", "接好后到「今天」");
  await act({ step: "today", choice: "skip" }, as);
  assert.equal((await view(as)).state.current, "invite");
  let b = await boot(as);
  assert.deepEqual(b.hatch.skipped, ["rule"], "跳过了规则：环上画虚线、写「还差规则」");
  await act({ step: "invite", choice: "skip" }, as);
  let ns = await notes(sid, as);
  assert.equal(ns.filter((n) => n.step === "birth").length, 1);
  assert.equal(ns.find((n) => n.step === "birth").birth.cells.rule, "waiting");
  // 在别处（本体页、另一段对话）建了第一条规则：复制一条现成的规则到这个工作空间
  const { OntoRules } = await import("../server/db/entities.ts");
  const wsId = (await repo(Onboarding).findOneByOrFail({ sessionId: sid })).workspaceId;
  const src = await repo(OntoRules).findOneOrFail({ where: {}, order: { createdAt: "ASC" } });
  await repo(OntoRules).insert({ ...src, id: "rule_outside_" + Date.now(), workspaceId: wsId, createdAt: Date.now() });
  b = await boot(as);
  assert.equal(b.hatch.phase, "hatched");
  ns = await notes(sid, as);
  const births = ns.filter((n) => n.step === "birth");
  assert.equal(births.length, 2, "按当时的资产重写一份");
  assert.deepEqual(births[1].birth.cells, { ui: "lit", connection: "lit", ontology: "lit", rule: "lit" });
  assert.ok(births[1].birth.items.some((x: any) => x.kind === "rule"));
  assert.equal(ns.at(-1).step, "birth", "只写诞生记录，不再问叫上同事");
  assert.equal((await view(as)).state.hatch.birthClosed, true);
  await Promise.all([boot(as), boot(as)]);
  assert.equal((await notes(sid, as)).filter((n) => n.step === "birth").length, 2, "再读、并发读都不再写");
});

test("复核 I1：上手停在「今天」那一步没点、在别处建了规则 → 环合上时诞生记录当场写一份（不等回去点），之后走到叫上同事不再重写；第一次合上时并发读 bootstrap 只写一份", async () => {
  const { as, sid } = await freshWorkspace("停在今天的空间");
  await act({ step: "role", choice: "pick", role: "ads" }, as);
  const r = await act({ step: "hatch", choice: "accept", name: "停在今天的空间", then: "platform" }, as);
  const integId = r.body.connect.integrationId;
  const full = (await app.request(`/resources/${integId}`, "GET", undefined, as)).body;
  await app.request(`/resources/${integId}`, "PUT", { kind: "integration", name: full.name, data: { ...full.data, baseUrl: fake.integrations().meta.data.baseUrl } }, as);
  await app.request(`/integrations/${integId}/credentials`, "PUT", { scope: "workspace", credentials: JSON.parse(fake.integrations().meta.secret) }, as);
  await until(async () => (await view(as)).state.current === "today", "接好后到「今天」");
  const { OntoRules } = await import("../server/db/entities.ts");
  const wsId = (await repo(Onboarding).findOneByOrFail({ sessionId: sid })).workspaceId;
  const src = await repo(OntoRules).findOneOrFail({ where: {}, order: { createdAt: "ASC" } });
  await repo(OntoRules).insert({ ...src, id: "rule_today_" + Date.now(), workspaceId: wsId, createdAt: Date.now() });
  const bs = await Promise.all([boot(as), boot(as), boot(as)]);
  assert.ok(bs.every((b) => b.hatch.phase === "hatched"));
  let births = (await notes(sid, as)).filter((n) => n.step === "birth");
  assert.equal(births.length, 1, "合上的同一刻就有诞生记录（并发读只写一份）");
  assert.equal(births[0].birth.cells.rule, "lit");
  assert.equal((await view(as)).state.current, "today", "上手停在原来那一步，不改状态机");
  await act({ step: "today", choice: "skip" }, as);
  births = (await notes(sid, as)).filter((n) => n.step === "birth");
  assert.equal(births.length, 1, "走到叫上同事不再重写");
});

/** 在别的工作空间里等运行（as 带 x-workspace-id） */
const waitRunIn = async (runId: string, as: As, done = (r: any) => !["running", "awaiting_approval", "queued"].includes(r.status)) => {
  for (let n = 0; n < 600; n++) {
    const r = (await app.request("/runs/" + runId, "GET", undefined, as)).body;
    if (done(r)) return r;
    await new Promise((res) => setTimeout(res, 25));
  }
  assert.fail("运行没结束");
};

test("以后再接 →「今天」只讲清楚 → 接上我的数据：「今天」一起撤回；接通、出第一个答案后接着提议建「今天」的规则，建好后规则格亮", async () => {
  const { as, sid } = await freshWorkspace("以后再接后接上的空间");
  await act({ step: "role", choice: "pick", role: "ads" }, as);
  const later = await act({ step: "hatch", choice: "accept", name: "以后再接后接上的空间", then: "later" }, as);
  assert.equal(later.status, 200, later.text);
  assert.equal(later.body.state.current, "invite");
  assert.ok(later.body.state.done.includes("today"), "以后再接：「今天」只讲清楚就记为完成");
  assert.ok((await notes(sid, as)).some((n) => n.step === "today" && !n.rule));
  const back = await act({ step: "connect", choice: "resume" }, as);
  assert.equal(back.body.state.current, "connect");
  assert.ok(!back.body.state.done.includes("today"), "「今天」当初只讲清楚、没建规则：一起撤回");
  const r = await act({ step: "connect", choice: "platform", platform: "meta" }, as);
  const integId = r.body.connect.integrationId;
  assert.ok(integId, r.text);
  const full = (await app.request(`/resources/${integId}`, "GET", undefined, as)).body;
  await app.request(`/resources/${integId}`, "PUT", { kind: "integration", name: full.name, data: { ...full.data, baseUrl: fake.integrations().meta.data.baseUrl } }, as);
  const cred = await app.request(`/integrations/${integId}/credentials`, "PUT", { scope: "workspace", credentials: JSON.parse(fake.integrations().meta.secret) }, as);
  assert.equal(cred.status, 200, cred.text);
  await until(async () => (await view(as)).state.current === "today", "接通、出第一个答案后停在「今天」");
  const ns = await notes(sid, as);
  assert.equal(ns.filter((n) => n.step === "answer").at(-1).answer.kind, "result");
  const today = ns.at(-1);
  assert.equal(today.step, "today");
  assert.equal(today.rule.time, "09:00", "这次提议建规则");
  const ok = await act({ step: "today", choice: "accept", time: "09:00" }, as);
  const run = await app.request(`/sessions/${sid}/runs`, "POST", { input: ok.body.send }, as);
  assert.equal(run.status, 201, run.text);
  const waiting = await waitRunIn(run.body.runId, as, (x) => x.status === "awaiting_approval" || !["running", "queued"].includes(x.status));
  const action = waiting.actions.find((a: any) => a.status === "awaiting_approval");
  assert.ok(action, JSON.stringify(waiting).slice(0, 400));
  await app.request(`/actions/${action.id}/decision`, "POST", { approved: true }, as);
  await waitRunIn(run.body.runId, as);
  await until(async () => (await view(as)).state.current === "invite", "建好规则后到「叫上同事」");
  assert.ok((await view(as)).state.hatch.ruleAt);
  assert.equal((await boot(as)).hatch.cells.rule, "lit");
});

test("以后再接 → 已经在别处建过规则 → 接上我的数据：「今天」不撤回（不再提议建规则）", async () => {
  const { as, sid } = await freshWorkspace("建过规则再接的空间");
  await act({ step: "role", choice: "pick", role: "ads" }, as);
  await act({ step: "hatch", choice: "accept", name: "建过规则再接的空间", then: "later" }, as);
  const { OntoRules } = await import("../server/db/entities.ts");
  const wsId = (await repo(Onboarding).findOneByOrFail({ sessionId: sid })).workspaceId;
  const src = await repo(OntoRules).findOneOrFail({ where: {}, order: { createdAt: "ASC" } });
  await repo(OntoRules).insert({ ...src, id: "rule_before_resume_" + Date.now(), workspaceId: wsId, createdAt: Date.now() });
  const back = await act({ step: "connect", choice: "resume" }, as);
  assert.equal(back.body.state.current, "connect");
  assert.ok(back.body.state.done.includes("today"), "已经有规则：「今天」仍算完成");
});

test("孵化里建过「今天」的规则（hatch.ruleAt）：接上我的数据时「今天」不撤回", async () => {
  const { as, sid } = await freshWorkspace("记过规则时间的空间");
  await act({ step: "role", choice: "pick", role: "ads" }, as);
  await act({ step: "hatch", choice: "accept", name: "记过规则时间的空间", then: "later" }, as);
  const row = await repo(Onboarding).findOneByOrFail({ sessionId: sid });
  const st = JSON.parse(row.state);
  st.hatch.ruleAt = Date.now();
  await repo(Onboarding).update({ workspaceId: row.workspaceId, userId: row.userId }, { state: JSON.stringify(st) });
  const back = await act({ step: "connect", choice: "resume" }, as);
  assert.equal(back.body.state.current, "connect");
  assert.ok(back.body.state.done.includes("today"));
});
