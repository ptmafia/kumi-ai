// 真实复测 r11（kumi-research/real-tests/r11/b）A：复制来的 Meta 集成试连成功，但令牌列不出广告账户（/me/adaccounts 返回空列表）——
// 原来 POST /ontology/answer-first 一直返回 ready、什么都不生成，只记日志。夹具：3008 只读备份里那个空间的集成定义（tests/fixtures/answer-first-real/r11-workspaces.json，
// 不含凭据；地址换成假平台）与公共本体状态（v0、草稿为空、时区 Asia/Shanghai）。
// 要的行为：首屏出卡点「请填广告账户编号（act_ 开头）」+ 说明 + 格式校验；填好先只读试调用验证，通过了才生成并马上出第一个数；
// 任何生成不了的原因都写明（blocked）；复制时试连成功但列表为空要照实说。三库都跑。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { startFakePlatforms, FAKE_IDS } from "./helpers/fake-ad-platforms.ts";

await setupTestDb("answer-first-real-r11");
await import("../server/assets/hooks");
await import("../server/ontology/benchmark.ts");
await import("../server/ontology/change-review.ts");
const fake = await startFakePlatforms();
after(async () => {
  await fake.close();
  await teardownTestDb();
});
const FIX = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures/answer-first-real/r11-workspaces.json"), "utf8"));
const { answerFirst } = await import("../server/ontology/default-core.ts");
const { getOntology, ontologyData, patchOntology } = await import("../server/ontology/defs.ts");
const { addResource } = await import("../server/store.ts");
const { setStoredWorkspaceTimezone } = await import("../server/workspace-timezone.ts");

const ymd = (offsetDays: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() + offsetDays * 86_400_000));
fake.meta.campaigns.splice(0, Infinity, { id: "238500000301", name: "秋季拉新", status: "ACTIVE" });
fake.meta.insights.push({ campaign_id: "238500000301", campaign_name: "秋季拉新", date_start: ymd(-1), date_stop: ymd(-1), spend: "880.00", account_currency: "USD", action_values: [{ action_type: "omni_purchase", value: "2000" }] });

/** 按真实空间的状态建：复制来的 Meta 集成（标识 meta-ads-walkthrough8、已发布、工作空间凭据），公共本体 v0、时区 Asia/Shanghai */
async function realWorkspaceA(id: string) {
  const w = await seedWorkspace({ workspaceId: id, userId: `u_${id}`, name: "[走查] 先答后建 10-17" });
  await setStoredWorkspaceTimezone(w.workspaceId, "Asia/Shanghai");
  const real = FIX.wsA.integration.data;
  const fakeMeta = fake.integrations().meta;
  // 定义照真实的来（动作、参数、标识、说明），只把地址换到假平台；凭据用假平台的
  const r = await addResource(w.ctx, "integration", FIX.wsA.integration.name, { ...real, baseUrl: fakeMeta.data.baseUrl, status: "ready" }, fakeMeta.secret);
  await patchOntology(w.ctx, "core", { settings: { timezone: FIX.wsA.core.settings.timezone } as never });
  return { ...w, integrationId: r.id };
}

test("夹具是真实空间的状态：Meta 集成（标准读动作三个、已发布）、公共本体 v0 且草稿为空", () => {
  assert.equal(FIX.wsA.core.v, 0);
  assert.equal(FIX.wsA.core.draft.types.length, 0);
  assert.deepEqual(FIX.wsA.integration.data.actions.map((a: { name: string }) => a.name), ["list_ad_accounts", "list_campaigns", "get_insights"]);
  assert.equal(FIX.wsA.integration.data.status, "ready");
});

test("广告账户列表为空：不再停在 ready——首屏出卡点「填广告账户编号」（说明 + 格式），不悄悄跳过", async () => {
  fake.meta.accounts = [];
  try {
    const A = await realWorkspaceA("ws_r11_a1");
    const s = await answerFirst(A.ctx, "zh", { ensure: true });
    assert.equal(s.state, "choose", JSON.stringify(s));
    const c = s.choices![0];
    assert.equal(c.key, "meta_account_id");
    assert.deepEqual(c.options, []);
    assert.equal(c.manual?.reason, "empty");
    assert.equal(c.manual?.example, "act_1234567890");
    assert.match(c.manual!.pattern, /act_/);
    assert.match(c.manual!.help, /Ads Manager|act=/);
    assert.equal((await getOntology(A.ctx, "core")).data.v, 0, "填之前不生成");

    // 格式不对：不试调用，写明要怎么写
    const bad = await answerFirst(A.ctx, "zh", { ensure: true, picks: { meta_account_id: "123abc" } });
    assert.equal(bad.state, "choose");
    assert.match(bad.choices![0].manual!.error!, /格式不对：要写成 act_1234567890 这样/);

    // 格式对、但令牌访问不了这个账户：试调用没通过，写明原因，不生成
    const denied = await answerFirst(A.ctx, "zh", { ensure: true, picks: { meta_account_id: "act_99999999" } });
    assert.equal(denied.state, "choose");
    // 平台的错误写成人话（r12），原文进技术细节
    assert.match(denied.choices![0].manual!.error!, /「act_99999999」没通过验证：找不到这个广告账户/);
    assert.match(denied.choices![0].manual!.errorDetail!, /HTTP 400/);
    assert.equal(denied.choices![0].manual!.value, "act_99999999", "填的值留着改");
    assert.equal((await getOntology(A.ctx, "core")).data.v, 0);

    // 只写数字也行（补上 act_）；试调用通过 → 生成默认本体、马上出第一个数
    const okState = await answerFirst(A.ctx, "zh", { ensure: true, picks: { meta_account_id: FAKE_IDS.metaAccount.slice(4) } });
    assert.equal(okState.state, "default", JSON.stringify(okState));
    assert.equal(okState.answer?.value, 880);
    const d = ontologyData(await getOntology(A.ctx, "core"));
    assert.equal(d.v, 1);
    assert.equal(d.settings.values.meta_account_id, FAKE_IDS.metaAccount);
    assert.equal(d.settings.timezone, "Asia/Shanghai");
  } finally {
    fake.meta.accounts = undefined;
  }
});

test("账户列表取不到（平台报错）：同样出卡点，写明取不到的原因", async () => {
  const A = await realWorkspaceA("ws_r11_a2");
  fake.fail.meta = { status: 500, match: (c) => c.path.endsWith("/me/adaccounts") };
  try {
    const s = await answerFirst(A.ctx, "zh", { ensure: true });
    assert.equal(s.state, "choose");
    assert.equal(s.choices![0].manual?.reason, "unavailable");
    assert.ok(s.choices![0].manual?.detail, "带上取不到的原因");
  } finally {
    fake.reset();
  }
});

test("生成不了的原因不悄悄吞掉：集成没连上（没有凭据）→ blocked，写明卡在哪里、下一步去连接", async () => {
  const w = await seedWorkspace({ workspaceId: "ws_r11_a3", userId: "u_r11_a3", name: "r11 a3" });
  const real = FIX.wsA.integration.data;
  const r = await addResource(w.ctx, "integration", "Meta", { ...real, baseUrl: fake.integrations().meta.data.baseUrl, status: "ready" });
  const s = await answerFirst(w.ctx, "zh", { ensure: true });
  assert.equal(s.state, "blocked", JSON.stringify(s));
  assert.equal(s.blocked![0].platform, "meta");
  assert.match(s.blocked![0].message, /连接/);
  assert.deepEqual(s.blocked![0].next, { kind: "connect", integrationId: r.id });
  // 只读查看（GET）也照实写
  assert.equal((await answerFirst(w.ctx, "zh", { ensure: false })).state, "blocked");
});

test("复制集成时试连成功、但广告账户列表为空：照实说列不出账户、要填编号，不说「可以直接用了」", async () => {
  const { copyIntegration } = await import("../server/integrations/copy.ts");
  const src = await seedWorkspace({ workspaceId: "ws_r11_src", userId: "u_r11_owner", name: "演示" });
  const { repo } = await import("../server/db/data-source.ts");
  const { Workspaces, Memberships } = await import("../server/db/entities.ts");
  await repo(Workspaces).insert({ id: "ws_r11_dst", name: "[走查] 先答后建 10-17", createdAt: Date.now(), settings: "{}" });
  await repo(Memberships).insert({ workspaceId: "ws_r11_dst", userId: "u_r11_owner", role: "owner" });
  const fakeMeta = fake.integrations().meta;
  const r = await addResource(src.ctx, "integration", "Meta", { ...FIX.wsA.integration.data, baseUrl: fakeMeta.data.baseUrl, status: "ready" }, fakeMeta.secret);
  fake.meta.accounts = [];
  try {
    const out = await copyIntegration(src.ctx, r.id, "ws_r11_dst", "zh", { confirmCredentials: true });
    assert.equal(out.test.ok, true);
    assert.equal(out.test.empty, true);
    assert.doesNotMatch(out.test.message, /可以直接用了/);
    assert.match(out.test.message, /列不出任何 Meta 广告账户/);
  } finally {
    fake.meta.accounts = undefined;
  }
});
