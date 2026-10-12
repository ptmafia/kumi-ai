/**
 * 「工作空间设置 → Kumi 助手」（docs/superpowers/specs/2026-10-12-single-assistant-design.md §4.7；计划 S1-5）：
 *   - GET / PUT /settings/assistant：编辑者及以上能看能改，成员、查看者 403；
 *   - 团队说明 ≤ 4,000 字，默认模型只接受工作空间里的模型连接，关掉的技能 / 工具 / MCP / 集成；
 *   - 保存 version + 1，写审计 assistant.settings.update；带上旧的版本号保存时冲突 409；
 *   - 编辑者看不到的项保留原来的开关（别人关掉的不会被他打开）；
 *   - 下一次运行就生效：系统提示词带新的团队说明，关掉的工具不在这次运行的有效配置里；
 *   - bootstrap：assistant.canEdit 编辑者及以上为真；成员也读得到团队说明（会话页头的只读卡片）。三库都跑。
 *   - 「权限与执行」（2026-10-13 更正）：只有所有者能改（编辑者能看）；规范化（数字夹到范围、委派只收看得到的已发布 Agent）；
 *     有改动 version + 1、审计写改了哪些权限、改成自动运行单独标明；bootstrap 带 creators / approval；
 *     关掉的创建能力进不了搭建（POST /sessions build 403 creator_disabled）；确认卡「以后自动允许」写进免确认名单。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";

await setupTestDb("assistant-settings");
await import("../server/assets/hooks");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { Audit, Memberships, Runs } = await import("../server/db/entities.ts");
const { shareAsset } = await import("../server/assets/repo.ts");
const { importSkill } = await import("../server/skills.ts");
const { ASSISTANT_TEAM_NOTE_MAX } = await import("../shared/assistant.ts");
type Ctx = import("../server/store.ts").Context;

const ws = app.workspace;
const ownerRow = await repo(Memberships).findOneByOrFail({ workspaceId: ws, role: "owner" });
const owner: Ctx = { workspaceId: ws, userId: ownerRow.userId, role: "owner" };
const boot = (await app.request("/bootstrap")).body;
const kumiId: string = boot.assistant.agentId;
const editor = await app.addMember("editor");
const member = await app.addMember("member");
const viewer = await app.addMember("viewer");
const toolIds: string[] = boot.resources.filter((r: any) => r.kind === "tool").map((r: any) => r.id);
const secret = await importSkill(owner, "SKILL.md", Buffer.from("---\nname: secret-playbook\ndescription: 只给所有者的做法\n---\n# 做法\n"));
await shareAsset(owner, secret!.id, { visibility: "private", grants: [] });

const waitRunRow = async (runId: string) => {
  for (let n = 0; n < 600; n++) {
    const row = await repo(Runs).findOneBy({ id: runId });
    if (row && !["running", "awaiting_approval"].includes(row.status)) return row;
    await new Promise((res) => setTimeout(res, 20));
  }
  throw new Error("运行没有结束");
};

test("权限：编辑者及以上能看能改；成员、查看者 403；bootstrap 的 canEdit 跟着角色", async () => {
  const o = await app.request("/settings/assistant");
  assert.equal(o.status, 200, o.text);
  assert.equal(o.body.settings.agentId, kumiId);
  assert.equal(o.body.settings.version, 1);
  assert.deepEqual(o.body.settings.disabled, { skills: [], mcps: [], integrations: [], tools: [] });
  assert.equal(o.body.canEdit, true);
  assert.deepEqual(o.body.catalog.tools.map((x: any) => x.id).sort(), [...toolIds].sort(), "工具：看得到、启用中的");
  assert.ok(o.body.catalog.skills.some((x: any) => x.id === secret!.id), "所有者看得到自己的私有技能");
  const e = await app.request("/settings/assistant", "GET", undefined, editor);
  assert.equal(e.status, 200, e.text);
  assert.ok(!e.body.catalog.skills.some((x: any) => x.id === secret!.id), "编辑者看不到别人的私有技能");
  for (const who of [member, viewer]) {
    assert.equal((await app.request("/settings/assistant", "GET", undefined, who)).status, 403);
    assert.equal((await app.request("/settings/assistant", "PUT", { teamNote: "x" }, who)).status, 403);
  }
  assert.equal((await app.request("/bootstrap", "GET", undefined, editor)).body.assistant.canEdit, true);
  assert.equal((await app.request("/bootstrap", "GET", undefined, member)).body.assistant.canEdit, false);
});

test("保存：version + 1、写审计；团队说明超长 400；模型连接不存在 400；版本号过期 409", async () => {
  const r = await app.request("/settings/assistant", "PUT", { teamNote: "我们是 DTC 护肤品牌的增长团队。", disabled: { tools: [toolIds[0]] }, baseVersion: 1 }, editor);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.settings.version, 2);
  assert.equal(r.body.settings.teamNote, "我们是 DTC 护肤品牌的增长团队。");
  assert.deepEqual(r.body.settings.disabled.tools, [toolIds[0]]);
  const rows = await repo(Audit).findBy({ workspaceId: ws, action: "assistant.settings.update" });
  assert.equal(rows.length, 1);
  const detail = JSON.parse(rows[0].detail);
  assert.equal(detail.version, 2);
  assert.deepEqual(detail.changed.sort(), ["disabled", "teamNote"]);
  // 成员在 bootstrap 里读得到团队说明（会话页头的只读卡片）
  assert.equal((await app.request("/bootstrap", "GET", undefined, member)).body.settings.assistant.teamNote, "我们是 DTC 护肤品牌的增长团队。");
  assert.equal((await app.request("/bootstrap")).body.assistant.version, 2);

  const long = await app.request("/settings/assistant", "PUT", { teamNote: "字".repeat(ASSISTANT_TEAM_NOTE_MAX + 1) });
  assert.equal(long.status, 400, long.text);
  assert.match(long.text, /4000/);
  assert.equal((await app.request("/settings/assistant", "PUT", { providerId: "nope" })).status, 400);
  const stale = await app.request("/settings/assistant", "PUT", { teamNote: "旧页面", baseVersion: 1 });
  assert.equal(stale.status, 409, stale.text);
  // 没改东西：版本号不动、不写审计
  const same = await app.request("/settings/assistant", "PUT", { teamNote: "我们是 DTC 护肤品牌的增长团队。" });
  assert.equal(same.body.settings.version, 2);
  assert.equal(await repo(Audit).countBy({ workspaceId: ws, action: "assistant.settings.update" }), 1);
});

test("编辑者看不到的项保留原来的开关", async () => {
  const o = await app.request("/settings/assistant", "PUT", { disabled: { skills: [secret!.id], tools: [toolIds[0]] } });
  assert.equal(o.status, 200, o.text);
  const e = await app.request("/settings/assistant", "PUT", { disabled: { skills: [], tools: [] } }, editor);
  assert.equal(e.status, 200, e.text);
  assert.deepEqual(e.body.settings.disabled.skills, [secret!.id], "编辑者看不到的技能还是关着");
  assert.deepEqual(e.body.settings.disabled.tools, [], "编辑者看得到的工具按他说的打开");
  const back = await app.request("/settings/assistant", "PUT", { disabled: { tools: [toolIds[0]] } });
  assert.equal(back.status, 200);
});

test("下一次运行就生效：系统提示词带新的团队说明，关掉的工具不在有效配置里", async () => {
  // 先建的那条是工作空间默认模型；设置里选第二条
  const first = await app.request("/resources", "POST", { kind: "provider", name: "默认模型", data: { protocol: "openai", baseUrl: model.base, model: "kumi-default", contextWindow: 32000, maxRetries: 0 }, secret: "k" });
  assert.equal(first.status, 201, first.text);
  const p = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "kumi-test", contextWindow: 32000, maxRetries: 0 }, secret: "k" });
  assert.equal(p.status, 201, p.text);
  const put = await app.request("/settings/assistant", "PUT", { teamNote: "金额一律用人民币，保留整数。", providerId: p.body.id });
  assert.equal(put.status, 200, put.text);
  assert.equal(put.body.settings.providerId, p.body.id);
  let seen = null as ScriptInput | null;
  model.setScript("kumi-test", (i) => {
    if (/你是 Kumi/.test(i.system)) seen ??= i;
    return { text: "好的" };
  });
  const s = await app.request("/sessions", "POST", {}, member);
  assert.equal(s.status, 201, s.text);
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "你好" }, member);
  assert.equal(r.status, 201, r.text);
  const done = await waitRunRow(r.body.runId);
  assert.equal(done.status, "completed", JSON.stringify(done));
  assert.match(seen!.system, /## 团队说明[\s\S]*金额一律用人民币，保留整数。/);
  const snap = JSON.parse(done.snapshot).data;
  assert.equal(snap.providerId, p.body.id, "默认模型用设置里选的连接");
  assert.ok(!snap.toolIds.includes(toolIds[0]), "关掉的工具不在这次运行里");
  assert.ok(snap.toolIds.includes(toolIds[1]), "没关的工具还在");
});

test("权限与执行：只有所有者能改；规范化；version + 1、审计标明改了哪些；bootstrap 带创建能力与默认确认方式", async () => {
  const p = await app.request("/resources", "POST", { kind: "provider", name: "委派用模型", data: { protocol: "openai", baseUrl: model.base, model: "kumi-x", contextWindow: 32000, maxRetries: 0 }, secret: "k" });
  const ag = await app.request("/resources", "POST", { kind: "agent", name: "周报助手", data: { prompt: "p", memoryEnabled: false, providerId: p.body.id } });
  assert.equal(ag.status, 201, ag.text);
  assert.equal((await app.request(`/agents/${ag.body.id}/publish`, "POST", {})).status, 200);
  const draft = await app.request("/resources", "POST", { kind: "agent", name: "草稿助手", data: { prompt: "p" } });

  const o = await app.request("/settings/assistant");
  assert.equal(o.body.canEditPermissions, true);
  assert.equal(o.body.settings.permissions.approval, "ask", "没设过 = 默认");
  assert.deepEqual(o.body.agents.map((x: any) => x.id), [ag.body.id], "委派的选项：已发布的普通 Agent（不含 Kumi、草稿）");
  const e = await app.request("/settings/assistant", "GET", undefined, editor);
  assert.equal(e.body.canEditPermissions, false, "编辑者能看不能改");
  assert.equal(e.body.settings.permissions.creators.app, true);
  const denied = await app.request("/settings/assistant", "PUT", { permissions: { approval: "solo" } }, editor);
  assert.equal(denied.status, 403, denied.text);
  // 原样提交（没改权限）不算改权限：编辑者照样能保存团队说明
  const same = await app.request("/settings/assistant", "PUT", { teamNote: "编辑者改的说明", permissions: e.body.settings.permissions }, editor);
  assert.equal(same.status, 200, same.text);

  const before = (await app.request("/settings/assistant")).body.settings.version;
  const auditsBefore = await repo(Audit).countBy({ workspaceId: ws, action: "assistant.settings.update" });
  const r = await app.request("/settings/assistant", "PUT", {
    permissions: { approval: "solo", creators: { ontology: false }, limits: { maxTurns: 0, approvalTimeoutSeconds: 99999 }, delegate: { mode: "some", agentIds: [ag.body.id, draft.body.id, "agent_nope"] } },
  });
  assert.equal(r.status, 200, r.text);
  const perm = r.body.settings.permissions;
  assert.equal(r.body.settings.version, before + 1);
  assert.equal(perm.approval, "solo");
  assert.deepEqual(perm.creators, { app: true, integration: true, ontology: false, skill: true, mcp: true });
  assert.equal(perm.limits.maxTurns, 1, "夹到下限");
  assert.equal(perm.limits.approvalTimeoutSeconds, 3600, "夹到上限（与 Agent 的确认超时同一范围）");
  assert.deepEqual(perm.delegate, { mode: "some", agentIds: [ag.body.id] }, "只收看得到的已发布 Agent");
  assert.equal(await repo(Audit).countBy({ workspaceId: ws, action: "assistant.settings.update" }), auditsBefore + 1);
  const rows = await repo(Audit).findBy({ workspaceId: ws, action: "assistant.settings.update" });
  const detail = JSON.parse(rows.map((x) => x.detail).find((d) => JSON.parse(d).version === before + 1)!);
  assert.deepEqual(detail.changed, ["permissions"]);
  assert.deepEqual(new Set(detail.permissions), new Set(["approval", "creators.ontology", "limits.maxTurns", "limits.approvalTimeoutSeconds", "delegate.mode", "delegate.agentIds"]));
  assert.equal(detail.soloEnabled, true, "改成自动运行单独标明");
  // 再交一次同样的：不算改动
  const again = await app.request("/settings/assistant", "PUT", { permissions: { approval: "solo", creators: { ontology: false } } });
  assert.equal(again.body.settings.version, before + 1);

  const b = (await app.request("/bootstrap", "GET", undefined, member)).body.assistant;
  assert.equal(b.approval, "solo");
  assert.equal(b.creators.ontology, false);
  // 默认确认方式跟设置：新建的 Kumi 会话是自动运行
  const s = await app.request("/sessions", "POST", {}, member);
  assert.equal(s.body.effectiveApprovalMode, "solo");

  // 关掉的创建能力进不了搭建：403 creator_disabled，不留空会话
  const sessionsBefore = (await app.request("/sessions?limit=200", "GET", undefined, editor)).body.items?.length;
  const build = await app.request("/sessions", "POST", { build: { kind: "ontology" } }, editor);
  assert.equal(build.status, 403, build.text);
  assert.equal(build.body.code, "creator_disabled");
  assert.equal((await app.request("/sessions?limit=200", "GET", undefined, editor)).body.items?.length, sessionsBefore);

  // 确认卡上「以后自动允许」：Kumi 写进免确认名单（只有所有者）
  assert.equal((await app.request(`/agents/${kumiId}/auto-approve`, "POST", { tool: "table_insert" }, editor)).status, 403);
  const aa = await app.request(`/agents/${kumiId}/auto-approve`, "POST", { tool: "table_insert" });
  assert.equal(aa.status, 200, aa.text);
  assert.deepEqual((await app.request("/settings/assistant")).body.settings.permissions.autoApprove, ["table_insert"]);
  assert.equal((await app.request(`/agents/${kumiId}/auto-approve`, "POST", { tool: "table_insert", enabled: false })).status, 200);
  assert.deepEqual((await app.request("/settings/assistant")).body.settings.permissions.autoApprove, []);
});
