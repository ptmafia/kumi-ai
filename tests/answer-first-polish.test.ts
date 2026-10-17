// 真实复测 r12 的两个尾巴（kumi-research/real-tests/r12/b）：
//   1. 填错账户编号时提示里夹着平台英文原文、链接被截断（「(#200) Ad account owner has NOT grant ads_management…」）——
//      改成用人话说清原因（常见错误码映射），平台原文完整收进「技术细节」；
//   2. 先接后答进来的集成，填好令牌后还标着「草稿 · 发布」，要再点一次发布——Kumi 在对话里按标准建的只读集成，填好凭据、试调用通过就自动发布。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel } from "./helpers/scripted-model.ts";
import { startFakePlatforms, FAKE_IDS } from "./helpers/fake-ad-platforms.ts";

await setupTestDb("answer-first-polish");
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
const { accountCheckError } = await import("../shared/ontology/platform-errors.ts");
const { standardReadOnlyPlatform } = await import("../shared/connect-first.ts");
const { translate } = await import("../shared/i18n/index.ts");
const R12 = {
  status: 403,
  body: { error: { message: "(#200) Ad account owner has NOT grant ads_management or ads_read permission, refer to https://developers.facebook.com/docs/marketing-api/get-started/authorization", type: "OAuthException", code: 200, fbtrace_id: "AbCdEf" } },
};
const HAN = /[一-鿿]/;

test("r12 的原样错误：人话说清（没有读取权限 ads_read），不夹英文原文；平台原文完整（链接不截断）收进技术细节", () => {
  const v = accountCheckError("meta", R12.status, R12.body);
  const zh = translate("zh", v.key, v.params);
  assert.match(zh, /没有这个广告账户的读取权限（ads_read）/);
  assert.doesNotMatch(zh, /Ad account owner|grant|https?:/);
  assert.ok(v.detail?.includes("https://developers.facebook.com/docs/marketing-api/get-started/authorization"), v.detail);
  assert.match(v.detail!, /code 200/);
  // 英文、日文也是人话
  assert.ok(!HAN.test(translate("en", v.key, v.params)));
  assert.match(translate("ja", v.key, v.params), /ads_read/);
});

test("常见错误码都映射成人话：100 找不到、190 令牌失效、限流、平台出错、按 HTTP 状态兜底", () => {
  const t = (status: number, body: unknown) => translate("zh", accountCheckError("meta", status, body).key, accountCheckError("meta", status, body).params);
  assert.match(t(400, { error: { message: "Unsupported get request. Object with ID 'act_1' does not exist", code: 100, error_subcode: 33 } }), /找不到这个广告账户/);
  assert.match(t(400, { error: { message: "Error validating access token", code: 190 } }), /令牌已经失效/);
  assert.match(t(400, { error: { message: "User request limit reached", code: 17 } }), /限流/);
  assert.match(t(500, { error: { message: "An unknown error occurred", code: 1 } }), /暂时出错/);
  assert.match(t(403, "forbidden"), /拒绝了这次调用/);
  assert.match(t(418, {}), /试调用没通过（平台返回 418）/);
});

test("首屏填错编号：卡点上写人话，原文进技术细节（manual.error / errorDetail）", async () => {
  const { repo } = await import("../server/db/data-source.ts");
  const { Memberships } = await import("../server/db/entities.ts");
  const ownerRow = await repo(Memberships).findOneByOrFail({ workspaceId: app.workspace, role: "owner" });
  const owner = { workspaceId: app.workspace, userId: ownerRow.userId, role: "owner" as const };
  const { addResource } = await import("../server/store.ts");
  const m = fake.integrations().meta;
  await addResource(owner, "integration", "Meta", m.data, m.secret);
  fake.meta.accounts = [];
  fake.fail.meta = { status: 403, body: R12.body, match: (c) => c.path.endsWith("/act_1/campaigns") };
  try {
    const { answerFirst } = await import("../server/ontology/default-core.ts");
    const s = await answerFirst(owner, "zh", { ensure: true, picks: { meta_account_id: "act_1" } });
    assert.equal(s.state, "choose", JSON.stringify(s).slice(0, 300));
    const man = s.choices![0].manual!;
    assert.match(man.error!, /没有这个广告账户的读取权限（ads_read）/);
    assert.doesNotMatch(man.error!, /Ad account owner|https?:/);
    assert.ok(man.errorDetail?.includes("get-started/authorization"), man.errorDetail);
    const ok = await answerFirst(owner, "zh", { ensure: true, picks: { meta_account_id: FAKE_IDS.metaAccount } });
    assert.equal(ok.state, "default");
  } finally {
    fake.reset();
    fake.meta.accounts = undefined;
  }
});

test("认得出按标准建的只读集成（自动发布的前提）：Meta 标准三个读动作是；多一个写动作或少一个动作不是", async () => {
  const { standardIntegration } = await import("../shared/connect-first.ts");
  const def = standardIntegration("meta")!;
  assert.equal(standardReadOnlyPlatform(def.actions), "meta");
  assert.equal(standardReadOnlyPlatform(def.actions.slice(0, 2)), null);
  assert.equal(standardReadOnlyPlatform([...def.actions, { ...def.actions[1], name: "pause", method: "POST", effect: "write" }]), null);
});

test("先接后答进来的集成：填好令牌、试调用通过就自动发布（不用再点「发布」），会话退出接入模式；人自己建的草稿集成不自动发布", async () => {
  const ws = app.workspace;
  const p = await app.request("/resources", "POST", { kind: "provider", name: "m", data: { protocol: "openai", baseUrl: model.base, model: "kumi-pl", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
  assert.equal(p.status, 201, p.text);
  model.setScript("kumi-pl", (i) => (/你是 Kumi/.test(i.system) ? { text: "好的" } : { text: "标题" }));
  // 换一个干净的工作空间：没有 Meta 集成
  const w = await app.request("/workspaces", "POST", { name: "r12 B" });
  const wsB = (w.body.id ?? w.body.workspace?.id) as string;
  const as = { headers: { "x-workspace-id": wsB } };
  const pb = await app.request("/resources", "POST", { kind: "provider", name: "m", data: { protocol: "openai", baseUrl: model.base, model: "kumi-pl", contextWindow: 64000, maxRetries: 0 }, secret: "k" }, as as never);
  assert.equal(pb.status, 201, pb.text);
  const sid = (await app.request("/sessions", "POST", {}, as as never)).body.id as string;
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input: "昨天 Meta 花了多少" }, as as never);
  assert.equal(r.status, 201, r.text);
  let run: any;
  for (let n = 0; n < 300; n++) {
    run = (await app.request(`/runs/${r.body.runId}`, "GET", undefined, as as never)).body;
    if (run.status === "awaiting_approval") break;
    await new Promise((res) => setTimeout(res, 20));
  }
  const action = (run.actions ?? []).find((a: { status: string }) => a.status === "awaiting_approval");
  assert.ok(action, JSON.stringify(run).slice(0, 400));
  // 确认卡上写明：填好令牌、连上后自动发布（不再说「要在集成详情里点发布」）
  assert.match(JSON.stringify(action.preview ?? {}) + JSON.stringify(action), /save_integration|保存系统集成/);
  assert.equal((await app.request(`/actions/${action.id}/decision`, "POST", { approved: true, reason: "" }, as as never)).status, 200);
  for (let n = 0; n < 300; n++) {
    run = (await app.request(`/runs/${r.body.runId}`, "GET", undefined, as as never)).body;
    if (run.status !== "running" && run.status !== "awaiting_approval") break;
    await new Promise((res) => setTimeout(res, 20));
  }
  const list = (await app.request("/resources?kind=integration", "GET", undefined, as as never)).body;
  const integ = list.find((x: { name: string }) => x.name === "Meta 广告");
  const full = (await app.request(`/resources/${integ.id}`, "GET", undefined, as as never)).body;
  assert.equal(full.data.status, "draft");
  // 测试里把标准地址换到假平台（等同真实网络）
  const put = await app.request(`/resources/${integ.id}`, "PUT", { kind: "integration", name: full.name, data: { ...full.data, baseUrl: fake.integrations().meta.data.baseUrl } }, as as never);
  assert.equal(put.status, 200, put.text);
  const cred = await app.request(`/integrations/${integ.id}/credentials`, "PUT", { scope: "workspace", credentials: JSON.parse(fake.integrations().meta.secret) }, as as never);
  assert.equal(cred.status, 200, cred.text);
  assert.equal(cred.body.autoPublished, true, JSON.stringify(cred.body));
  assert.equal((await app.request(`/resources/${integ.id}`, "GET", undefined, as as never)).body.data.status, "ready", "填好令牌就发布了");
  for (let n = 0; n < 100 && (await app.request(`/sessions/${sid}`, "GET", undefined, as as never)).body.session.build?.active; n++) await new Promise((res) => setTimeout(res, 20));
  assert.equal((await app.request(`/sessions/${sid}`, "GET", undefined, as as never)).body.session.build?.active, false, "接入收尾");

  // 人自己在集成页建的草稿（没有在对话里接入它的会话）：填凭据不自动发布
  const m = fake.integrations().meta;
  const own = await app.request("/resources", "POST", { kind: "integration", name: "Meta 手建", data: { ...m.data, slug: "meta-own", status: "draft" } }, as as never);
  assert.equal(own.status, 201, own.text);
  const c2 = await app.request(`/integrations/${own.body.id}/credentials`, "PUT", { scope: "workspace", credentials: JSON.parse(m.secret) }, as as never);
  assert.equal(c2.body.autoPublished, undefined);
  assert.equal((await app.request(`/resources/${own.body.id}`, "GET", undefined, as as never)).body.data.status, "draft");
  void ws;
});

test("自动发布前先试调用：令牌不对（平台 401）就不发布，照旧等人处理", async () => {
  const w = await app.request("/workspaces", "POST", { name: "r12 B2" });
  const wsB = (w.body.id ?? w.body.workspace?.id) as string;
  const as = { headers: { "x-workspace-id": wsB } } as never;
  const { repo } = await import("../server/db/data-source.ts");
  const { Memberships, Sessions } = await import("../server/db/entities.ts");
  const ownerRow = await repo(Memberships).findOneByOrFail({ workspaceId: wsB, role: "owner" });
  const m = fake.integrations().meta;
  const integ = await app.request("/resources", "POST", { kind: "integration", name: "Meta 广告", data: { ...m.data, status: "draft" } }, as);
  // 一个在接入它的会话（等同先接后答建出来的）
  const sid = (await app.request("/sessions", "POST", {}, as)).body.id as string;
  await repo(Sessions).update({ id: sid }, { build: JSON.stringify({ kind: "integration", target: { id: integ.body.id, name: "Meta 广告" }, active: true, startedAt: Date.now() }) } as never);
  void ownerRow;
  fake.fail.meta = { status: 401, body: { error: { message: "Invalid OAuth access token", code: 190 } } };
  try {
    const c = await app.request(`/integrations/${integ.body.id}/credentials`, "PUT", { scope: "workspace", credentials: { token: "bad" } }, as);
    assert.equal(c.status, 200, c.text);
    assert.equal(c.body.autoPublished, undefined);
    assert.match(String(c.body.autoPublishNote ?? ""), /令牌已经失效/);
    assert.equal((await app.request(`/resources/${integ.body.id}`, "GET", undefined, as)).body.data.status, "draft");
  } finally {
    fake.reset();
  }
});
