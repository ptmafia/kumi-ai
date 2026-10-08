/**
 * 走查 K-20：首页默认选哪个 Agent——上次用的；没有就选团队推荐（最近 30 天用的人最多的）；再没有选第一个用了真实模型的就绪 Agent；
 * 内置构建助手（应用 / 集成构建助手）不当默认。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow } from "./helpers/db.ts";
import { pickAgent } from "../src/features/home/lastAgent.ts";

const a = (id: string, o: { status?: string; providerId?: string; starters?: string[] } = {}) =>
  ({ id, kind: "agent", name: id, data: { status: o.status ?? "ready", providerId: o.providerId ?? "p1", starters: o.starters ?? [] } }) as any;

test("pickAgent：上次用的 → 团队推荐 → 第一个用了真实模型的就绪 Agent；构建助手不当默认", () => {
  const builder = a("builder");
  const demo = a("demo_ready", { providerId: "demo" });
  const real = a("real_ready");
  const draft = a("draft_real", { status: "draft" });
  const agents = [builder, demo, draft, real];
  const builderIds = ["builder"];
  assert.equal(pickAgent(agents, { lastAgentId: "draft_real", recommendedAgentId: "demo_ready", builderIds })?.id, "draft_real");
  assert.equal(pickAgent(agents, { lastAgentId: "gone", recommendedAgentId: "demo_ready", builderIds })?.id, "demo_ready");
  assert.equal(pickAgent(agents, { recommendedAgentId: "builder", builderIds })?.id, "real_ready", "推荐的是构建助手时不用它");
  assert.equal(pickAgent(agents, { builderIds })?.id, "real_ready");
  assert.equal(pickAgent([builder, demo], { builderIds })?.id, "demo_ready");
  assert.equal(pickAgent([builder], { builderIds })?.id, "builder", "只有构建助手时还是选它");
  assert.equal(pickAgent(agents, { routeAgentId: "builder", builderIds })?.id, "builder", "路由指定的照样打开");
});

await setupTestDb("home-default-agent");
const { handleApi } = await import("../server/api.ts");
const app: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (app.address() as any).port;
after(async () => {
  app.closeAllConnections();
  app.close();
  await teardownTestDb();
});
const { sha } = await import("../server/store");
const { addMember, addAgent } = await import("./helpers/apps.ts");
const { createSession } = await import("../server/engine/sessions.ts");
const ws = "ws_home_default";
const { ctx: owner } = await seedWorkspace({ workspaceId: ws, userId: "u_hd_owner", name: "HD" });
const sato = await addMember(ws, "u_hd_sato", "editor");
const tanaka = await addMember(ws, "u_hd_tanaka", "editor");
await addMember(ws, "u_hd_new", "editor");
const token = "tok_hd_new";
await insertRow("auth_sessions", { token: sha(token), userId: "u_hd_new", expiresAt: Date.now() + 3600_000 });
const bootstrap = async () => (await (await fetch(base + "/api/bootstrap", { headers: { cookie: `kumi_session=${token}`, "x-workspace-id": ws, origin: base } })).json()) as any;

test("bootstrap.recommendedAgentId：最近 30 天用的人最多的 Agent（不数调试会话、不推荐构建助手）", async () => {
  const solo = await addAgent(owner, "落地页诊断助手");
  const team = await addAgent(owner, "周报助手");
  // 一个人开了很多会话的 Agent，比不上两个人都在用的
  for (let i = 0; i < 3; i++) await createSession(owner, solo, `诊断 ${i}`);
  await createSession(sato, team, "本周投放复盘");
  await createSession(tanaka, team, "周报");
  // 调试会话不算
  for (const who of [owner, sato, tanaka]) await createSession(who, solo, "调试 · 落地页诊断助手", { kind: "debug" });
  assert.equal((await bootstrap()).recommendedAgentId, team);
});

test("bootstrap.popularAgentIds / recentAgentIds：团队常用按 30 天使用人数（只含已发布、不含构建助手，≤5）；最近用过是本人最近发起会话的 Agent（去重、新的在前，≤5）", async () => {
  const { addResource } = await import("../server/store");
  const { defaultAgent } = await import("../shared/types");
  const ready = async (name: string) => (await addResource({ ...owner, role: "owner" }, "agent", name, { ...defaultAgent, providerId: "demo", status: "ready" })).id;
  const satoToken = "tok_hd_sato";
  await insertRow("auth_sessions", { token: sha(satoToken), userId: "u_hd_sato", expiresAt: Date.now() + 3600_000 });
  const boot = async (tok: string) => (await (await fetch(base + "/api/bootstrap", { headers: { cookie: `kumi_session=${tok}`, "x-workspace-id": ws, origin: base } })).json()) as any;
  const draftAgent = await addAgent(owner, "草稿助手");
  const popular = await ready("翻译助手");
  const other = await ready("摘要助手");
  // 草稿三个人都用过，也不进「团队常用」
  const tick = () => new Promise((r) => setTimeout(r, 5));
  for (const who of [owner, sato, tanaka]) await createSession(who, draftAgent, "草稿试用");
  await tick();
  for (const who of [owner, sato, tanaka]) await createSession(who, popular, "翻译一段");
  await tick();
  await createSession(sato, other, "摘要一下");
  const all = await boot(token);
  assert.ok(Array.isArray(all.popularAgentIds) && all.popularAgentIds.length <= 5);
  assert.deepEqual(all.popularAgentIds.slice(0, 2), [popular, other], "按使用人数排");
  assert.ok(!all.popularAgentIds.includes(draftAgent), "草稿不进团队常用");
  assert.deepEqual(all.recentAgentIds, [], "新成员还没有发起过会话");
  const mine = await boot(satoToken);
  assert.deepEqual(mine.recentAgentIds.slice(0, 3), [other, popular, draftAgent], "本人最近发起会话的 Agent，新的在前、去重");
  assert.ok(mine.recentAgentIds.length <= 5);
});
