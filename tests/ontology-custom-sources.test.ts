// 本体搭建找得到自定义集成（走查 2026-10-15 P2-3：list_sources 只列四个平台，sample_source 只认 id / slug，
// 自定义集成在本体搭建里取样 3/3 报「还没有集成」）：
// - 来源清单（customSources）带上工作空间里已发布、调用者看得到、不是四个平台的集成；未发布的不列；看不到的不列；
// - 取样按显示名也能找到（唯一匹配时）；多个同名时报歧义并列出候选 id，不猜；未发布的不能取样（按名字、按 id 都是）；
// - 平台集成（像 Meta 的）不受「要先发布」影响（第 3 步照旧可以先取样）。sqlite / pg 都跑。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow } from "./helpers/db.ts";

await setupTestDb("ontology-custom-sources");
await import("../server/assets/hooks");
const { addMember } = await import("./helpers/apps.ts");
const { handleApi } = await import("../server/api.ts");
const { sha, addResource, ApiError } = await import("../server/store");
const { sampleSource } = await import("../server/ontology/build/sample.ts");
const { customSources } = await import("../server/ontology/build/custom-sources.ts");
const { startFakePlatforms } = await import("./helpers/fake-ad-platforms.ts");

const fake = await startFakePlatforms();
const platform: Server = createServer((_req, res) => {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ result: "success", base: "USD", rates: [{ code: "CNY", rate: 6.7 }, { code: "JPY", rate: 158.3 }] }));
});
await new Promise<void>((r) => platform.listen(0, "127.0.0.1", r));
const PLATFORM = "http://127.0.0.1:" + (platform.address() as any).port;
const server: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (server.address() as any).port;
after(async () => {
  for (const s of [server, platform]) {
    s.closeAllConnections();
    s.close();
  }
  await fake.close();
  await teardownTestDb();
});

const ws = "ws_custom_src";
const { ctx: owner } = await seedWorkspace({ workspaceId: ws, userId: "u_cs_owner", name: "CS" });
const alice = await addMember(ws, "u_cs_alice", "editor");
await insertRow("auth_sessions", { token: sha("tok_u_cs_owner"), userId: "u_cs_owner", expiresAt: Date.now() + 3600_000 });
const call = async (path: string, method = "GET", body?: unknown) => {
  const r = await fetch(base + "/api" + path, { method, headers: { cookie: "kumi_session=tok_u_cs_owner", "x-workspace-id": ws, "content-type": "application/json", origin: base }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: await r.json().catch(() => null) };
};

const rateDef = (slug: string, status: "ready" | "draft") => ({
  slug,
  description: "汇率",
  baseUrl: PLATFORM + "/v6",
  auth: { type: "none" },
  credentialScope: "workspace",
  headers: {},
  status,
  actions: [
    { name: "get_latest_rates", title: "查最新汇率", description: "", method: "GET", path: "/latest/USD", input: { type: "object", properties: {} }, effect: "read" },
    { name: "set_alert", title: "设提醒", description: "", method: "POST", path: "/alerts", input: { type: "object", properties: {} }, effect: "write" },
  ],
});
const rates = await addResource(owner, "integration", "汇率", rateDef("rates-1", "ready"));
const holiday = await addResource(owner, "integration", "节假日", rateDef("holiday-1", "draft"));
const coinA = await addResource(owner, "integration", "币价", rateDef("coin-a", "ready"));
const coinB = await addResource(owner, "integration", "币价", rateDef("coin-b", "ready"));
// 像 Meta 的平台集成（还没发布）：归在四个平台里，不进自定义来源；取样不受「要先发布」影响
const metaDef = fake.integrations().meta;
const meta = await addResource(owner, "integration", metaDef.name, { ...metaDef.data, status: "draft" }, metaDef.secret);
// 所有者私有目录里的：别人看不到
const secret = await addResource(owner, "integration", "内部报表", rateDef("internal-1", "ready"));
const folder = await call("/assets/folders", "POST", { name: "私有集成" });
assert.equal(folder.status, 201, JSON.stringify(folder.body));
assert.equal((await call(`/assets/${secret.id}`, "PATCH", { parentId: folder.body.id })).status, 200);

const sample = (who: typeof owner, integration: string, publishedOnly = true) => sampleSource({ ...who, trusted: false }, { integration, action: "get_latest_rates", publishedOnly });
const codeOf = (e: unknown) => (e instanceof ApiError ? e.code : String(e));

test("来源清单：已发布、看得到、不是四个平台的自定义集成；带读动作与连接状态；未发布的、平台的、看不到的不列", async () => {
  const mine = await customSources({ ...owner, trusted: false });
  const names = mine.map((x) => `${x.name}:${x.slug}`).sort();
  assert.deepEqual(names, ["内部报表:internal-1", "币价:coin-a", "币价:coin-b", "汇率:rates-1"]);
  const r = mine.find((x) => x.id === rates.id)!;
  assert.deepEqual(r.readActions, [{ name: "get_latest_rates", title: "查最新汇率" }], "只列读动作（取样用）");
  assert.equal(r.connected, true, "不要凭据的集成算已连接");
  assert.ok(!mine.some((x) => x.id === holiday.id), "未发布的不列");
  assert.ok(!mine.some((x) => x.id === meta.id), "平台集成在 platforms 里，不重复列");
  const forAlice = await customSources({ ...alice, trusted: false });
  assert.ok(!forAlice.some((x) => x.id === secret.id), "看不到的不列");
  assert.ok(forAlice.some((x) => x.id === rates.id));
});

test("取样：按显示名唯一匹配时找得到（与 id、slug 同一个集成）", async () => {
  for (const ref of [rates.id, "rates-1", "汇率", " 汇率 "]) {
    const s = await sample(alice, ref);
    assert.equal(s.integration.id, rates.id, ref);
    assert.equal(s.count, 2, ref);
  }
});

test("取样：多个同名时报歧义并列出候选 id，不猜；用 id 指定后照常", async () => {
  await assert.rejects(sample(alice, "币价"), (e: any) => {
    assert.equal(codeOf(e), "integration_ambiguous");
    assert.match(String(e.params?.candidates), new RegExp(coinA.id));
    assert.match(String(e.params?.candidates), new RegExp(coinB.id));
    return true;
  });
  assert.equal((await sample(alice, coinB.id)).integration.id, coinB.id);
});

test("取样：未发布的自定义集成按名字、按 id、按 slug 都不能取样，说清要先发布", async () => {
  for (const ref of ["节假日", holiday.id, "holiday-1"]) {
    await assert.rejects(sample(alice, ref), (e: any) => {
      assert.equal(codeOf(e), "integration_unpublished", ref);
      assert.match(e.message, /还没发布/);
      return true;
    });
  }
});

test("取样：看不到的集成按名字、id 都找不到；平台集成没发布也照旧能按 slug 取样流程走到动作检查", async () => {
  for (const ref of ["内部报表", secret.id]) await assert.rejects(sample(alice, ref), (e: any) => codeOf(e) === "integration_missing");
  // 平台集成：不因「未发布」被拦（这里动作名不对，走到动作检查）
  await assert.rejects(sampleSource({ ...owner, trusted: false }, { integration: String(metaDef.data.slug), action: "nope", publishedOnly: true }), (e: any) => codeOf(e) === "action_missing");
});
