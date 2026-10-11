// 「能读，不能改」（P1 N3）：集成里按约定建好了标准写动作（令牌类集成看不出授权范围、按有算）时，界面拿到的资产数据算出来要是「能改」。
// P1 一体化走查发现：写动作建好了、Agent 也真的改成了，类型抽屉却一直写「Meta 能读，不能改：授权范围里没有改广告的权限」。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";
import { startApp } from "./helpers/scripted-model.ts";
import { startFakePlatforms } from "./helpers/fake-ad-platforms.ts";
import { STANDARD_WRITE_ACTIONS } from "../shared/ontology/standard-actions.ts";

await setupTestDb("ontology-data-status-writes");
const app = await startApp();
const fake = await startFakePlatforms();
after(async () => {
  await app.close();
  await fake.close();
  await teardownTestDb();
});

test("GET /resources 的集成数据 → integrationsOf：按约定建好的 Meta 写动作算「能改」", async () => {
  const { integrationsOf } = await import("../src/features/ontology/useDataStatus.ts");
  const d = fake.integrations().meta;
  const writes = STANDARD_WRITE_ACTIONS.filter((a) => a.platform === "meta").map((a) => ({ name: a.name, title: a.name, description: "", method: a.method, path: a.path, input: a.input, effect: "write" }));
  const r = await app.request("/resources", "POST", { kind: "integration", name: d.name, data: { ...d.data, actions: [...(d.data.actions as unknown[]), ...writes] }, secret: d.secret });
  assert.equal(r.status, 201, r.text);
  const list = (await app.request("/resources", "GET")).body;
  const lite = integrationsOf(list).find((x: { slug: string }) => x.slug === "meta-ads")!;
  assert.deepEqual(lite.writes, ["meta.update_campaign_status", "meta.update_campaign_budget"]);
  // 列表是摘要（动作的参数定义去掉了）：按约定建好了哪些标准写动作由服务端算好放进摘要
  const summary = list.find((x: { kind: string; data: { slug?: string } }) => x.kind === "integration" && x.data.slug === "meta-ads").data;
  assert.equal(summary._summary, true);
  assert.deepEqual(summary.standardWrites, ["meta.update_campaign_status", "meta.update_campaign_budget"]);
});
