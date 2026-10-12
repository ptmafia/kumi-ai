/**
 * 输入框与指定执行（docs/superpowers/specs/2026-10-08-composer-design.md）的服务端部分：
 * - `/` 临时使用技能：发送人看得到、但没绑定在 Agent 上的技能，只对这一条消息生效，不改 Agent 配置；记进运行事件与操作审计；
 * - `/` 与 `@`（以及附件）同用：技能把引用 / 附件块接在补充要求后面；模板在服务端展开成普通消息再带上引用；
 * - 推理深度只覆盖这一条消息（effectiveReasoningLevel）；
 * - 会话的确认方式（approvalMode）：只有能编辑 Agent 的人能改；ask / sandbox / solo 对审批与沙箱工具的影响。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, countRows, findRow, findRows, updateRows, eventsOfRun, actionsOfRun } from "./helpers/db.ts";

await setupTestDb("composer-runs");
await import("../server/assets/hooks");
const { addMember, addAgent } = await import("./helpers/apps.ts");
const { handleApi } = await import("../server/api.ts");
const { sha, resource, updateResource, now, id } = await import("../server/store");
const { createAsset } = await import("../server/assets/repo");
const { saveSkillFiles } = await import("../server/skills");
const { ensureBuiltinSkill } = await import("../server/engine/builtin-skills");
const { whenRunSettles, effectiveReasoningLevel } = await import("../server/engine/wiring");
const { effectiveApprovalMode } = await import("../shared/approval-mode.ts");
const { createApprovalHook, decideApproval } = await import("../server/engine/approval");
const { sandboxNeedsApproval } = await import("../server/engine/sandbox");
const { BACKGROUND_CONTEXT } = await import("../server/engine/agent-types.ts");
import type { Context } from "../server/store";

const server: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (server.address() as any).port;
after(async () => {
  server.closeAllConnections();
  server.close();
  await teardownTestDb();
});

const ws = "ws_composer";
await seedWorkspace({ workspaceId: ws, userId: "u_cp_alice", name: "CP" });
const alice: Context = { workspaceId: ws, userId: "u_cp_alice", role: "owner" };
await addMember(ws, "u_cp_bob", "editor");
await addMember(ws, "u_cp_carol", "member");
const cookieOf = async (userId: string) => {
  await insertRow("auth_sessions", { token: sha("tok_" + userId), userId, expiresAt: Date.now() + 3600_000 });
  return `kumi_session=tok_${userId}`;
};
const ALICE = await cookieOf("u_cp_alice");
const BOB = await cookieOf("u_cp_bob");
const CAROL = await cookieOf("u_cp_carol");
const call = async (cookie: string, path: string, method = "GET", body?: unknown) => {
  const r = await fetch(base + "/api" + path, {
    method,
    headers: { cookie, "x-workspace-id": ws, "content-type": "application/json", origin: base },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await r.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* 非 JSON */
  }
  return { status: r.status, body: json };
};
const agentId = await addAgent(alice, "组合助手");
{
  // 已发布：成员也能用它开始会话
  const a = await resource(alice, agentId, "agent");
  await updateResource(alice, agentId, a.name, { ...a.data, status: "ready" });
}
const newSession = async (cookie: string, body: Record<string, unknown> = {}) => {
  const r = await call(cookie, "/sessions", "POST", { agentId, ...body });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body;
};
const skillMd = (name: string, body: string) => ({ "SKILL.md": Buffer.from(`---\nname: ${name}\ndescription: ${name} 的说明\n---\n${body}\n`) });
const { resource: adhoc } = await saveSkillFiles(alice, skillMd("adhoc-skill", "临时技能正文：先看口径"));
const userMessage = async (sid: string, cookie = ALICE) => {
  const detail = await call(cookie, `/sessions/${sid}`);
  return detail.body.messages.find((m: any) => m.role === "user")?.content as string;
};
const runStarted = async (runId: string) => JSON.parse((await eventsOfRun(runId, "run_started"))[0].data);

// ============================================================ 临时使用技能

test("临时使用技能：发送人看得到的未绑定技能可以直接用；Agent 配置不变；run_started 带 adHocSkill；写操作审计", async () => {
  const before = (await resource(alice, agentId, "agent")).data;
  const { id: sid } = await newSession(BOB);
  const r = await call(BOB, `/sessions/${sid}/runs`, "POST", { skill: "adhoc-skill", input: "只看最近 7 天" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  await whenRunSettles(r.body.runId);
  assert.equal((await findRow("runs", { id: r.body.runId }))!.status, "completed");
  const after = (await resource(alice, agentId, "agent")).data;
  assert.deepEqual(after.skillIds, before.skillIds, "不改 Agent 配置");
  assert.deepEqual((await runStarted(r.body.runId)).adHocSkill, { id: adhoc.id, name: "adhoc-skill" });
  const audits = await findRows("audit", { workspaceId: ws, action: "skill.adhoc" });
  const mine = audits.find((a: any) => JSON.parse(a.detail).runId === r.body.runId);
  assert.ok(mine, "应写一条临时使用技能的审计");
  assert.equal(mine.target, adhoc.id);
  assert.equal(mine.userId, "u_cp_bob");
  assert.deepEqual(JSON.parse(mine.detail), { sessionId: sid, runId: r.body.runId, agentId, name: "adhoc-skill" });
  const text = await userMessage(sid, BOB);
  assert.match(text, /^<skill name="adhoc-skill"[\s\S]*临时技能正文[\s\S]*<\/skill>\n\n只看最近 7 天$/);
});

test("临时使用技能：发送人看不到的技能（别人的私有技能）拒绝（404），不建运行", async () => {
  const { resource: secret } = await saveSkillFiles(alice, skillMd("secret-skill", "机密"));
  await updateRows("assets", { id: secret.id }, { visibility: "private" });
  const { id: sid } = await newSession(BOB);
  const r = await call(BOB, `/sessions/${sid}/runs`, "POST", { skill: "secret-skill" });
  assert.equal(r.status, 404);
  assert.match(r.body.error, /没有这个技能，或你没有查看权限：secret-skill/);
  assert.equal(await countRows("runs", { sessionId: sid }), 0);
  // 所有者自己看得到：可以临时使用
  const { id: own } = await newSession(ALICE);
  const ok = await call(ALICE, `/sessions/${own}/runs`, "POST", { skill: "secret-skill" });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  await whenRunSettles(ok.body.runId);
});

test("临时使用技能：内置技能不能临时使用（Agent 没开对应开关时仍 404）", async () => {
  assert.ok(await ensureBuiltinSkill(alice, "skill-creator"), "内置技能已装进工作空间");
  const { id: sid } = await newSession(ALICE);
  const r = await call(ALICE, `/sessions/${sid}/runs`, "POST", { skill: "skill-creator" });
  assert.equal(r.status, 404);
  assert.equal(await countRows("runs", { sessionId: sid }), 0);
});

// ============================================================ / 与 @ 同用

test("技能 + 引用：发起成功、引用写进会话范围；引用块接在补充要求后面", async () => {
  const p = await createAsset(alice, "page", "Q3 复盘", { content: "<h1>Q3</h1>" });
  const { id: sid } = await newSession(ALICE);
  const r = await call(ALICE, `/sessions/${sid}/runs`, "POST", { skill: "adhoc-skill", input: "总结一下", references: [p.id] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  await whenRunSettles(r.body.runId);
  assert.equal((await findRow("runs", { id: r.body.runId }))!.status, "completed");
  assert.deepEqual((await call(ALICE, `/sessions/${sid}/references`)).body.map((x: any) => x.id), [p.id]);
  const text = await userMessage(sid);
  assert.match(text, /^<skill name="adhoc-skill"[\s\S]*<\/skill>\n\n总结一下\n\n<references>\n[\s\S]*<ref id="[^"]+" kind="page" name="Q3 复盘"[\s\S]*<\/references>$/);
});

test("技能 + 引用（没有补充要求）：引用块直接作为补充内容", async () => {
  const p = await createAsset(alice, "page", "只有引用", { content: "x" });
  const { id: sid } = await newSession(ALICE);
  const r = await call(ALICE, `/sessions/${sid}/runs`, "POST", { skill: "adhoc-skill", references: [p.id] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  await whenRunSettles(r.body.runId);
  assert.match(await userMessage(sid), /<\/skill>\n\n<references>\n/);
});

test("技能 + 看不到的引用：拒绝（404 reference_unavailable），不建运行", async () => {
  const p = await createAsset(alice, "page", "Alice 私有", { content: "x" });
  const { id: sid } = await newSession(BOB);
  const r = await call(BOB, `/sessions/${sid}/runs`, "POST", { skill: "adhoc-skill", references: [p.id] });
  assert.equal(r.status, 404);
  assert.equal(r.body.code, "reference_unavailable");
  assert.equal(await countRows("runs", { sessionId: sid }), 0);
});

test("技能 + 预上传附件：附件块接在补充要求后面", async () => {
  const { id: sid } = await newSession(ALICE);
  const up = await fetch(base + `/api/sessions/${sid}/uploads?name=notes.txt`, {
    method: "POST",
    headers: { cookie: ALICE, "x-workspace-id": ws, "content-type": "text/plain", origin: base },
    body: "附件里的内容",
  });
  assert.equal(up.status, 201);
  const upload = await up.json();
  const r = await call(ALICE, `/sessions/${sid}/runs`, "POST", { skill: "adhoc-skill", input: "看附件", attachments: [upload.id] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  await whenRunSettles(r.body.runId);
  const text = await userMessage(sid);
  assert.match(text, /<\/skill>\n\n看附件\n\n<attachments>[\s\S]*notes\.txt/);
});

test("技能 + 图片附件：模型支持图片时连图片一起发（按同样文字的普通消息），附件块写明已直接看到", async () => {
  const { id: sid } = await newSession(ALICE);
  // 1×1 PNG
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
  const up = await fetch(base + `/api/sessions/${sid}/uploads?name=chart.png`, {
    method: "POST",
    headers: { cookie: ALICE, "x-workspace-id": ws, "content-type": "image/png", origin: base },
    body: png,
  });
  assert.equal(up.status, 201);
  const upload = await up.json();
  const r = await call(ALICE, `/sessions/${sid}/runs`, "POST", { skill: "adhoc-skill", input: "看图", attachments: [upload.id] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  await whenRunSettles(r.body.runId);
  assert.equal((await findRow("runs", { id: r.body.runId }))!.status, "completed");
  const detail = await call(ALICE, `/sessions/${sid}`);
  const user = detail.body.messages.find((m: any) => m.role === "user");
  assert.match(user.content, /^<skill name="adhoc-skill"[\s\S]*<\/skill>\n\n看图\n\n<attachments>[\s\S]*已作为图片内容直接发给你/);
  assert.ok((user.data.content as any[]).some((b) => b.type === "image"), "图片作为内容发给模型");
});

test("模板 + 引用：服务端展开模板（$1 / $ARGUMENTS）成普通消息，引用块接在后面；不带引用时仍走模板", async () => {
  const a = await resource(alice, agentId, "agent");
  await updateResource(alice, agentId, a.name, { ...a.data, promptTemplates: [{ name: "weekly", description: "周报", content: "给 $1 写周报：$ARGUMENTS" }] });
  const p = await createAsset(alice, "page", "周报素材", { content: "素材" });
  const { id: sid } = await newSession(ALICE);
  const r = await call(ALICE, `/sessions/${sid}/runs`, "POST", { template: "weekly", args: ["市场部", "转化率"], references: [p.id] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  await whenRunSettles(r.body.runId);
  assert.equal((await findRow("runs", { id: r.body.runId }))!.status, "completed");
  assert.match(await userMessage(sid), /^给 市场部 写周报：市场部 转化率\n\n<references>\n[\s\S]*name="周报素材"/);
  assert.deepEqual((await call(ALICE, `/sessions/${sid}/references`)).body.map((x: any) => x.id), [p.id]);

  const { id: plain } = await newSession(ALICE);
  const r2 = await call(ALICE, `/sessions/${plain}/runs`, "POST", { template: "weekly", args: ["销售部"] });
  assert.equal(r2.status, 201);
  await whenRunSettles(r2.body.runId);
  assert.equal(await userMessage(plain), "给 销售部 写周报：销售部");
});

test("images / files（base64）仍只能配合 input", async () => {
  const { id: sid } = await newSession(ALICE);
  const img = { data: "aGk=", mimeType: "image/png" };
  assert.equal((await call(ALICE, `/sessions/${sid}/runs`, "POST", { skill: "adhoc-skill", images: [img] })).status, 400);
  assert.equal((await call(ALICE, `/sessions/${sid}/runs`, "POST", { template: "weekly", files: [{ name: "a.txt", mimeType: "text/plain", data: "aGk=" }] })).status, 400);
});

// ============================================================ 推理深度

test("effectiveReasoningLevel：只在模型连接支持推理时生效；覆盖 Agent 默认值；demo 恒为 off", () => {
  const supports = { data: { supportsReasoning: true } };
  const no = { data: { supportsReasoning: false } };
  assert.equal(effectiveReasoningLevel(supports, { providerId: "p", reasoningLevel: "low" }), "low");
  assert.equal(effectiveReasoningLevel(supports, { providerId: "p", reasoningLevel: "low" }, "high"), "high");
  assert.equal(effectiveReasoningLevel(supports, { providerId: "p", reasoningLevel: "high" }, "off"), "off");
  assert.equal(effectiveReasoningLevel(supports, { providerId: "p" }), "off");
  assert.equal(effectiveReasoningLevel(no, { providerId: "p", reasoningLevel: "high" }, "max"), "off");
  assert.equal(effectiveReasoningLevel(null, { providerId: "demo", reasoningLevel: "high" }, "max"), "off");
});

test("运行请求带 reasoningLevel：校验取值；run_started 记下实际生效的推理深度（demo 为 off）", async () => {
  const { id: sid } = await newSession(ALICE);
  assert.equal((await call(ALICE, `/sessions/${sid}/runs`, "POST", { input: "hi", reasoningLevel: "ultra" })).status, 400);
  const r = await call(ALICE, `/sessions/${sid}/runs`, "POST", { input: "hi", reasoningLevel: "high" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  await whenRunSettles(r.body.runId);
  assert.equal((await runStarted(r.body.runId)).reasoningLevel, "off");
});

// ============================================================ 确认方式

test("effectiveApprovalMode：会话设置优先；没设置时跟随 Agent（Solo → solo，沙箱也确认 → ask，否则 sandbox）", () => {
  assert.equal(effectiveApprovalMode(null, {}), "sandbox");
  assert.equal(effectiveApprovalMode(null, { sandboxConfirm: true }), "ask");
  assert.equal(effectiveApprovalMode(null, { soloMode: true, sandboxConfirm: true }), "solo");
  assert.equal(effectiveApprovalMode("ask", { soloMode: true }), "ask");
  assert.equal(effectiveApprovalMode("solo", {}), "solo");
  assert.equal(effectiveApprovalMode("bogus" as any, { sandboxConfirm: true }), "ask", "不认识的值按没设置处理");
});

test("会话的确认方式：详情返回 approvalMode 与 effectiveApprovalMode；能编辑 Agent 的人能改，其他人 403；写审计", async () => {
  const created = await newSession(BOB);
  assert.equal(created.approvalMode, null);
  assert.equal(created.effectiveApprovalMode, "sandbox");
  const sid = created.id;
  const detail = await call(BOB, `/sessions/${sid}`);
  assert.equal(detail.body.session.approvalMode, null);
  assert.equal(detail.body.session.effectiveApprovalMode, "sandbox");

  // Agent 对全体成员只读：编辑者也不能改
  await updateRows("assets", { id: agentId }, { visibility: "view" });
  try {
    const denied = await call(BOB, `/sessions/${sid}`, "PATCH", { approvalMode: "solo" });
    assert.equal(denied.status, 403);
    assert.match(denied.body.error, /只有能编辑这个 Agent 的人能改确认方式/);
    // 只改名不受影响
    assert.equal((await call(BOB, `/sessions/${sid}`, "PATCH", { name: "改个名" })).status, 200);
    // 单独授权编辑这个 Agent 后可以改
    await insertRow("asset_grants", { assetId: agentId, userId: "u_cp_bob", permission: "edit", grantedBy: "u_cp_alice", createdAt: now() });
    const ok = await call(BOB, `/sessions/${sid}`, "PATCH", { approvalMode: "solo" });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.approvalMode, "solo");
    assert.equal(ok.body.effectiveApprovalMode, "solo");
    assert.equal((await findRow("sessions", { id: sid }))!.approvalMode, "solo");
    const aud = (await findRows("audit", { workspaceId: ws, action: "session.approvalMode" })).find((a: any) => a.target === sid);
    assert.ok(aud);
    assert.deepEqual(JSON.parse(aud.detail), { from: null, to: "solo", agentId });
    // 改回跟随 Agent
    const back = await call(BOB, `/sessions/${sid}`, "PATCH", { approvalMode: null });
    assert.equal(back.status, 200);
    assert.equal(back.body.approvalMode, null);
    assert.equal((await call(BOB, `/sessions/${sid}`, "PATCH", { approvalMode: "auto" })).status, 400);
  } finally {
    await updateRows("assets", { id: agentId }, { visibility: "edit" });
  }

  // 成员：不能改配置（哪怕 Agent 对全体可编辑）
  const carolSession = await newSession(CAROL);
  const m = await call(CAROL, `/sessions/${carolSession.id}`, "PATCH", { approvalMode: "ask" });
  assert.equal(m.status, 403);

  // 新建会话时直接带确认方式：同样要求能编辑 Agent
  const withMode = await newSession(ALICE, { approvalMode: "ask" });
  assert.equal(withMode.approvalMode, "ask");
  assert.equal(withMode.effectiveApprovalMode, "ask");
  assert.equal((await call(CAROL, "/sessions", "POST", { agentId, approvalMode: "solo" })).status, 403);
});

test("没设置确认方式时 effectiveApprovalMode 跟随 Agent 的 Solo 设置", async () => {
  const solo = await addAgent(alice, "Solo 助手");
  const a = await resource(alice, solo, "agent");
  await updateResource(alice, solo, a.name, { ...a.data, soloMode: true });
  const r = await call(ALICE, "/sessions", "POST", { agentId: solo });
  assert.equal(r.body.effectiveApprovalMode, "solo");
  assert.equal((await call(ALICE, `/sessions/${r.body.id}`)).body.session.effectiveApprovalMode, "solo");
});

// 审批钩子：确认方式按运行所在会话读，运行中改了下一次工具调用就生效
async function runIn(approvalMode: string | null) {
  const sessionId = id("session");
  const runId = id("run");
  await insertRow("sessions", { id: sessionId, workspaceId: ws, agentId, name: "fixture", createdAt: now(), updatedAt: now(), approvalMode });
  await insertRow("runs", { id: runId, workspaceId: ws, sessionId, status: "running", mode: "live", snapshot: "{}", createdAt: now() });
  return { sessionId, runId };
}
const hookFor = (agent: any) => createApprovalHook(() => ({ ctx: alice, agent, needsApproval: () => true, labelFor: (n) => n }));

test("确认方式 solo：Agent 没开 Solo，需要确认的工具也自动放行（decidedBy=solo）", { timeout: 5000 }, async () => {
  const agent = await resource(alice, agentId, "agent");
  const { runId } = await runIn("solo");
  const r = await hookFor(agent).handler({ lane: "main", runId, toolCallId: "tc1", toolName: "danger_tool", args: { a: 1 } } as any, BACKGROUND_CONTEXT);
  assert.equal(r, undefined);
  assert.equal(((await actionsOfRun(runId))[0] as any).decidedBy, "solo");
});

test("确认方式 ask：Agent 开着 Solo 也要逐次确认", { timeout: 5000 }, async () => {
  const solo = await addAgent(alice, "Solo 但要确认");
  const a = await resource(alice, solo, "agent");
  const agent = await updateResource(alice, solo, a.name, { ...a.data, soloMode: true });
  const { runId } = await runIn("ask");
  const p = hookFor(agent).handler({ lane: "main", runId, toolCallId: "tc2", toolName: "danger_tool", args: { a: 2 } } as any, BACKGROUND_CONTEXT);
  let row: any;
  for (let i = 0; i < 100 && !row; i++) {
    row = (await actionsOfRun(runId)).find((x: any) => x.status === "awaiting_approval");
    if (!row) await new Promise((r) => setTimeout(r, 20));
  }
  assert.ok(row, "应等人确认");
  await decideApproval(alice, row.id, true, "");
  assert.equal(await p, undefined);
});

test("沙箱工具：ask 下 bash / write / edit 要确认，sandbox / solo 下免确认；没设置时按 Agent 的 sandboxConfirm", async () => {
  const strict = await addAgent(alice, "沙箱严格");
  const a = await resource(alice, strict, "agent");
  await updateResource(alice, strict, a.name, { ...a.data, sandboxConfirm: true });
  const tcOf = async (mode: string | null, aid: string) => ({ ctx: alice, agentId: aid, sessionId: (await runIn(mode)).sessionId }) as any;
  assert.equal(await sandboxNeedsApproval(await tcOf("ask", agentId), "bash"), true);
  assert.equal(await sandboxNeedsApproval(await tcOf("ask", agentId), "read"), false);
  assert.equal(await sandboxNeedsApproval(await tcOf("sandbox", strict), "write"), false);
  assert.equal(await sandboxNeedsApproval(await tcOf("solo", strict), "edit"), false);
  assert.equal(await sandboxNeedsApproval(await tcOf(null, strict), "bash"), true);
  assert.equal(await sandboxNeedsApproval(await tcOf(null, agentId), "bash"), false);
});

test("迁移可重复执行（sessions.approvalMode 已存在时跳过）", async () => {
  const { getDataSource } = await import("../server/db/data-source.ts");
  const { SessionApprovalMode1758000028700 } = await import("../server/db/migrations/1758000028700-SessionApprovalMode.ts");
  const q = getDataSource().createQueryRunner();
  try {
    await new SessionApprovalMode1758000028700().up(q);
  } finally {
    await q.release();
  }
});
