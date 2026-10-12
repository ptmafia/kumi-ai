/**
 * 主助手 Kumi 系统 Agent（docs/superpowers/specs/2026-10-12-single-assistant-design.md §3.1 / §3.7；计划 S1-1）：
 *   - 新工作空间有且只有一个 Kumi（settings.assistant.agentId、bootstrap.assistant），没有示例 Agent，示例技能与工具还在；
 *   - Kumi 不能删、改配置、改名、改权限、发布 / 下线、当子 Agent，不能被点名；
 *   - 有效配置按发起人的权限算：成员 A 看不到的本体 / 技能 / 集成不进 A 的，B 看得到的进 B 的；成员没有本体动作；设置里关掉的不进；
 *   - 运行：runs.snapshot 是解析后的配置（autoApprove 恒为空、不是 Solo），系统提示词带团队说明，工具按有效配置编译（记忆、技能）；
 *   - 确认方式：Kumi 会话拒绝 solo（新建、修改），成员可以在 ask / sandbox 之间切换；
 *   - 迁移：示例 Agent 的会话先改归 Kumi 再删行，会话保留；幂等；
 *   - API Key 默认不含 Kumi，显式勾选才行。三库都跑。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { startFakePlatforms } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore, publishPromo } from "./helpers/ontology-live.ts";

await setupTestDb("kumi-agent");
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

const { repo } = await import("../server/db/data-source.ts");
const { Memberships, Sessions, Runs, Workspaces, Assets } = await import("../server/db/entities.ts");
const { resource } = await import("../server/store.ts");
const { shareAsset } = await import("../server/assets/repo.ts");
const { importSkill } = await import("../server/skills.ts");
const { resolveKumiConfig, kumiAgentId } = await import("../server/engine/kumi.ts");
const { migrateWorkspaceToKumi } = await import("../server/engine/kumi-migrate.ts");
const { assistantSettingsOf } = await import("../shared/assistant.ts");
const { EXAMPLE_SKILL_NAME } = await import("../shared/example-content.ts");
type Ctx = import("../server/store.ts").Context;

const ws = app.workspace;
const ownerRow = await repo(Memberships).findOneByOrFail({ workspaceId: ws, role: "owner" });
const owner: Ctx = { workspaceId: ws, userId: ownerRow.userId, role: "owner" };
const boot = (await app.request("/bootstrap")).body;
const kumiId: string = boot.assistant.agentId;

/** 等运行结束（运行属于别人的会话时 GET /runs/:id 看不到，直接读库） */
const waitRunRow = async (runId: string) => {
  for (let n = 0; n < 600; n++) {
    const row = await repo(Runs).findOneBy({ id: runId });
    if (row && !["running", "awaiting_approval"].includes(row.status)) return row;
    await new Promise((res) => setTimeout(res, 20));
  }
  throw new Error("运行没有结束");
};
const settingsNow = async () => assistantSettingsOf((await repo(Workspaces).findOneByOrFail({ id: ws })).settings)!;
const setSettings = async (patch: Record<string, unknown>) => {
  const row = await repo(Workspaces).findOneByOrFail({ id: ws });
  const s = JSON.parse(row.settings || "{}");
  await repo(Workspaces).update({ id: ws }, { settings: JSON.stringify({ ...s, assistant: { ...s.assistant, ...patch } }) });
};
const memberCtx = async (cookie: string, role: Ctx["role"]): Promise<Ctx> => {
  const me = (await app.request("/bootstrap", "GET", undefined, { cookie })).body.user.id as string;
  return { workspaceId: ws, userId: me, role };
};

// 有效配置的权限场景：A 是成员，B 是编辑者
const fakeIds = await addFakeIntegrations(owner, fake);
const coreId = await publishDtcCore(owner, (def) => {
  def.actions = [
    { name: "set_budget", title: "改预算", on: "marketing_initiative", kind: "internal", op: "update", parameters: { type: "object", properties: { amount: { type: "number", title: "预算" } }, required: ["amount"] } } as never,
  ];
});
const promoId = await publishPromo(owner);
const skillPublic = await importSkill(owner, "SKILL.md", Buffer.from("---\nname: team-weekly\ndescription: 团队周报的写法\n---\n# 周报\n"));
const skillSecret = await importSkill(owner, "SKILL.md", Buffer.from("---\nname: secret-playbook\ndescription: 只给部分人的做法\n---\n# 做法\n"));
const A = await app.addMember("member");
const B = await app.addMember("editor");
const ctxA = await memberCtx(A.cookie, "member");
const ctxB = await memberCtx(B.cookie, "editor");
// 私有：场景本体、一个技能、一个集成——A 看不到；B 单独授权查看
for (const id of [promoId, skillSecret!.id, fakeIds.shopify]) await shareAsset(owner, id, { visibility: "private", grants: [{ userId: ctxB.userId, permission: "view" }] });

test("新工作空间：有且只有一个 Kumi，记在设置与 bootstrap 里；没有示例 Agent，示例技能与工具还在", async () => {
  const agents = boot.resources.filter((r: any) => r.kind === "agent");
  assert.deepEqual(agents.map((a: any) => a.id), [kumiId], "只有 Kumi 一个 Agent");
  assert.equal(agents[0].name, "Kumi");
  assert.equal(agents[0].data.system, "kumi");
  assert.equal(agents[0].data.status, "ready");
  assert.deepEqual(boot.assistant, { agentId: kumiId, canEdit: true, version: 1 });
  const s = await settingsNow();
  assert.deepEqual(s, { agentId: kumiId, teamNote: "", disabled: { skills: [], mcps: [], integrations: [], tools: [] }, version: 1 });
  assert.ok(boot.resources.some((r: any) => r.kind === "skill" && r.name === EXAMPLE_SKILL_NAME), "示例技能还在");
  assert.equal(boot.resources.filter((r: any) => r.kind === "tool").length, 2, "示例工具还在");
  // 幂等：再要一次还是同一个，不会多建
  assert.equal(await kumiAgentId({ workspaceId: ws }), kumiId);
  assert.equal(await repo(Assets).countBy({ workspaceId: ws, kind: "agent" }), 1);
});

test("保护：不能删、改配置、改名、改权限、发布 / 下线；不能当子 Agent；成员只有查看权限", async () => {
  const kumi = await resource(owner, kumiId, "agent");
  assert.equal((await app.request(`/resources/${kumiId}`, "DELETE")).status, 403);
  assert.equal((await app.request(`/assets/${kumiId}`, "DELETE")).status, 403);
  const put = await app.request(`/resources/${kumiId}`, "PUT", { kind: "agent", name: "改个名", data: { ...kumi.data, prompt: "别的指令" } });
  assert.equal(put.status, 403, put.text);
  assert.match(put.body.error, /Kumi 是工作空间自带的助手/);
  assert.equal((await app.request(`/assets/${kumiId}`, "PATCH", { name: "改个名" })).status, 403);
  assert.equal((await app.request(`/assets/${kumiId}/sharing`, "PUT", { visibility: "private" })).status, 403);
  assert.equal((await app.request(`/agents/${kumiId}/unpublish`, "POST", {})).status, 403);
  const sub = await app.request("/resources", "POST", { kind: "agent", name: "带子 Agent 的", data: { prompt: "p", subAgentIds: [kumiId] } });
  assert.equal(sub.status, 400, sub.text);
  // 用户自己建的 Agent 不能冒充 Kumi：system 字段被丢掉
  const fakeKumi = await app.request("/resources", "POST", { kind: "agent", name: "假 Kumi", data: { prompt: "p", system: "kumi" } });
  assert.equal(fakeKumi.status, 201, fakeKumi.text);
  assert.equal(fakeKumi.body.data.system, undefined);
  assert.equal((await app.request(`/resources/${fakeKumi.body.id}`, "DELETE")).status, 200);
  const after = await resource(owner, kumiId, "agent");
  assert.equal(after.name, "Kumi");
  assert.equal(after.data.prompt, kumi.data.prompt);
  const member = await app.addMember("member");
  const seen = (await app.request("/bootstrap", "GET", undefined, member)).body;
  assert.equal(seen.assistant.agentId, kumiId);
  assert.equal(seen.assistant.canEdit, false);
  assert.equal(seen.resources.find((r: any) => r.id === kumiId)?.permission, "view");
});

test("有效配置按发起人的权限算：A 看不到的本体 / 技能 / 集成不进 A 的，B 看得到的进 B 的；成员没有本体动作", async () => {
  const row = await resource({ ...owner, trusted: true }, kumiId, "agent");
  const a = await resolveKumiConfig(ctxA, row);
  const b = await resolveKumiConfig(ctxB, row);
  assert.ok(a.skillIds.includes(skillPublic!.id) && !a.skillIds.includes(skillSecret!.id), "A：公开技能有、私有技能没有");
  assert.ok(b.skillIds.includes(skillPublic!.id) && b.skillIds.includes(skillSecret!.id), "B：两个都有");
  assert.ok(a.integrationIds.includes(fakeIds.meta) && !a.integrationIds.includes(fakeIds.shopify), "A：看不到的集成没有");
  assert.ok(b.integrationIds.includes(fakeIds.shopify));
  assert.deepEqual(a.ontology!.ids, [coreId], "A：只有公共本体");
  assert.deepEqual(new Set(b.ontology!.ids), new Set([coreId, promoId]), "B：公共本体 + 授权的场景");
  assert.deepEqual(a.ontology!.actions, [], "成员不能执行本体动作");
  assert.deepEqual(b.ontology!.actions, ["set_budget"], "编辑者：能编辑的本体里的全部动作（执行时每次确认）");
  for (const c of [a, b]) {
    assert.equal(c.system, "kumi");
    assert.deepEqual(c.autoApprove, []);
    assert.equal(c.soloMode, false);
    assert.deepEqual(c.subAgentIds, []);
    assert.equal(c.memoryEnabled && c.memoryWrite && c.workspaceAssets !== false && c.interactiveUi !== false, true);
    assert.equal(c.ontologyCreator === true || c.integrationCreator === true || c.appCreator === true, false);
  }
  // 设置里关掉的不进；团队说明拼在产品指令后面
  await setSettings({ disabled: { skills: [skillPublic!.id], mcps: [], integrations: [fakeIds.meta] }, teamNote: "我们说 ROAS 时默认用平台口径。" });
  const off = await resolveKumiConfig(ctxB, row);
  assert.ok(!off.skillIds.includes(skillPublic!.id) && !off.integrationIds.includes(fakeIds.meta));
  assert.match(off.prompt, /## 团队说明[\s\S]*我们说 ROAS 时默认用平台口径。/);
  await setSettings({ disabled: { skills: [], mcps: [], integrations: [] } });
});

test("运行：runs.snapshot 是解析后的配置；系统提示词带团队说明；工具按有效配置编译；Kumi 行本身不变", async () => {
  const p = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "kumi-test", contextWindow: 32000, maxRetries: 0 }, secret: "k" });
  assert.equal(p.status, 201, p.text);
  let seen = null as ScriptInput | null;
  model.setScript("kumi-test", (i) => {
    // 会话标题的请求也走这个模型：只记 Kumi 回答的那一次
    if (/你是 Kumi/.test(i.system)) seen ??= i;
    return { text: "好的" };
  });
  const s = await app.request("/sessions", "POST", {}, B);
  assert.equal(s.status, 201, s.text);
  assert.equal(s.body.agentId, kumiId, "不传 agentId = Kumi");
  assert.equal(s.body.effectiveApprovalMode, "ask", "默认每次确认");
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "上周各渠道 ROAS 怎么样" }, B);
  assert.equal(r.status, 201, r.text);
  const done = await waitRunRow(r.body.runId);
  assert.equal(done.status, "completed", JSON.stringify(done));
  const run = await repo(Runs).findOneByOrFail({ id: r.body.runId });
  assert.equal(run.agentId, kumiId);
  const snap = JSON.parse(run.snapshot);
  assert.equal(snap.data.system, "kumi");
  assert.equal(snap.data.providerId, p.body.id, "演示模型换成工作空间默认模型");
  assert.ok(snap.data.skillIds.includes(skillSecret!.id), "B 的运行带上 B 看得到的私有技能");
  assert.deepEqual(snap.data.autoApprove, []);
  assert.ok(seen, "模型收到了请求");
  assert.match(seen!.system, /我们说 ROAS 时默认用平台口径。/);
  assert.ok(seen!.tools.includes("search_memory"), "记忆工具按有效配置编译（行上 memoryEnabled 无关）");
  assert.ok(seen!.tools.includes("load_skill"), "技能工具按有效配置编译（行上 skillIds 是空的）");
  const row = await resource(owner, kumiId, "agent");
  assert.deepEqual(row.data.skillIds, [], "行上不存解析结果");
});

test("确认方式：Kumi 会话拒绝 solo（新建、修改），成员能在每次确认与沙箱内自动之间切换", async () => {
  const bad = await app.request("/sessions", "POST", { approvalMode: "solo" }, A);
  assert.equal(bad.status, 400, bad.text);
  const ok = await app.request("/sessions", "POST", { approvalMode: "sandbox" }, A);
  assert.equal(ok.status, 201, ok.text);
  assert.equal(ok.body.effectiveApprovalMode, "sandbox");
  assert.equal((await app.request(`/sessions/${ok.body.id}`, "PATCH", { approvalMode: "solo" }, A)).status, 400);
  const back = await app.request(`/sessions/${ok.body.id}`, "PATCH", { approvalMode: "ask" }, A);
  assert.equal(back.status, 200, back.text);
  // 绕过接口写进去的 solo 也起不了运行
  await repo(Sessions).update({ id: ok.body.id }, { approvalMode: "solo" });
  assert.equal((await app.request(`/sessions/${ok.body.id}/runs`, "POST", { input: "hi" }, A)).status, 400);
});

test("不能被点名：普通 Agent 的会话里 @Kumi 被拒", async () => {
  const provider = ((await app.request("/resources")).body as any[]).find((r) => r.kind === "provider" && r.name === "测试模型");
  const x = await app.request("/resources", "POST", { kind: "agent", name: "投放助手", data: { prompt: "p", memoryEnabled: false, providerId: provider.id } });
  assert.equal(x.status, 201, x.text);
  assert.equal((await app.request(`/agents/${x.body.id}/publish`, "POST", {})).status, 200);
  const s = await app.request("/sessions", "POST", { agentId: x.body.id });
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "hi", agentId: kumiId });
  assert.equal(r.status, 409, r.text);
});

test("迁移：示例 Agent 的会话先改归 Kumi 再删行，会话与消息保留；再跑一次什么都不做", async () => {
  const skill = boot.resources.find((r: any) => r.kind === "skill" && r.name === EXAMPLE_SKILL_NAME);
  const ex = await app.request("/resources", "POST", { kind: "agent", name: "落地页诊断助手", data: { prompt: "你是营销分析助手", skillIds: [skill.id] } });
  assert.equal(ex.status, 201, ex.text);
  const s = await app.request("/sessions", "POST", { agentId: ex.body.id, kind: "debug" });
  assert.equal(s.status, 201, s.text);
  const r1 = await migrateWorkspaceToKumi(ws);
  assert.deepEqual(r1, { kumiId, removed: 1, builders: 0 });
  const moved = await repo(Sessions).findOneByOrFail({ id: s.body.id });
  assert.equal(moved.agentId, kumiId, "会话改归 Kumi");
  const asset = await repo(Assets).findOneByOrFail({ id: s.body.id });
  assert.equal(JSON.parse(asset.summary).agentId, kumiId, "会话资产的摘要也改了");
  assert.equal((await app.request(`/sessions/${s.body.id}`)).status, 200, "会话还能打开");
  assert.equal(await repo(Assets).countBy({ id: ex.body.id }), 0, "示例 Agent 删掉了");
  assert.ok(await repo(Assets).countBy({ id: skill.id }), "示例技能保留");
  assert.deepEqual(await migrateWorkspaceToKumi(ws), { kumiId, removed: 0, builders: 0 }, "幂等");
  // 名字一样但没引用示例技能的（用户自己建的）不删
  const mine = await app.request("/resources", "POST", { kind: "agent", name: "落地页诊断助手", data: { prompt: "我自己的" } });
  assert.equal((await migrateWorkspaceToKumi(ws)).removed, 0);
  assert.equal(await repo(Assets).countBy({ id: mine.body.id }), 1);
});

test("API Key：默认不含 Kumi，显式勾选才能用", async () => {
  const all = await app.request("/api-keys", "POST", { name: "全部", agentIds: [] });
  assert.equal(all.status, 201, all.text);
  const withKumi = await app.request("/api-keys", "POST", { name: "含 Kumi", agentIds: [kumiId] });
  assert.equal(withKumi.status, 201, withKumi.text);
  const call = (key: string) =>
    fetch(`${app.base}/api/agents/${kumiId}/runs`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify({ input: "你好" }) });
  const denied = await call(all.body.key);
  assert.equal(denied.status, 403, await denied.text());
  const allowed = await call(withKumi.body.key);
  const text = await allowed.text();
  assert.equal(allowed.status, 201, text);
  await waitRunRow(JSON.parse(text).runId);
});
