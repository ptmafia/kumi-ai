/**
 * 外部写操作的确认（设计 §7；计划 T4、T5、T6.3、T6.4）与防模型自批（四层 + 两条兜底，每层一条测试锁住）。
 * - 写工具只生成 detached 确认、不执行；「外部 Agent」会话（每 grant 每天一个、source mcp、始终询问、无人值守）；
 * - 通道：白名单宿主 + UI 扩展 → 卡片（凭据只在 _meta）；form elicitation（低 / 中风险，往返后执行，审计 channel elicitation_form；
 *   decline 拒绝、cancel 保留）；高风险只给 URL elicitation / 链接，在 Kumi 页面确认后执行（channel kumi_page）；
 * - MRTR：requestState 篡改 / 过期 / 换 grant 一律拒绝；两种协议版本都跑；
 * - 确认凭据：一次性、10 分钟、绑定 actionId + grant + 参数哈希；错的 / 没有的拒绝并审计 mcp.confirm.reject；白名单外不发、不登记 decide；
 *   工作空间关掉「在外部客户端里直接确认」同样；
 * - Kumi 确认页：非 grant 用户 403；MCP 令牌调决定接口 403；挂起确认按种类分派（rule / mcp），未知种类 409；
 * - 「模型想办法自批」端到端：每条路都被拒。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, findRows, findRow, updateRows, countRows } from "./helpers/db.ts";

await setupTestDb("mcp-confirm");
await import("../server/assets/hooks");
const { startMcpTestServer, loginCookie, authorizeAndToken, sdkClient, rawModern } = await import("./helpers/mcp.ts");
const srv = await startMcpTestServer();
after(async () => {
  await srv.close();
  await teardownTestDb();
});
const base = srv.base;
const { addMember } = await import("./helpers/apps.ts");
const { decideApproval, registerPreparedDecider, preparedKindOf } = await import("../server/engine/approval.ts");
const { runIsAutomation } = await import("../server/engine/approval-mode.ts");
const { contextForMcpToken } = await import("../server/oauth-server/grants.ts");
const { mintState } = await import("../server/mcp-server/state.ts");
const { hashArgs } = await import("../server/mcp-server/state.ts");
const { mintConfirmToken } = await import("../server/mcp-server/confirm.ts");
const { _resetMcpLimitsForTests } = await import("../server/mcp-server/rate.ts");

const ws = "ws_mcpc";
await seedWorkspace({ workspaceId: ws, userId: "u_c_owner", name: "Confirm WS" });
await addMember(ws, "u_c_mem", "member");
const OWNER = await loginCookie("u_c_owner");
const MEMBER = await loginCookie("u_c_mem");
const tok = await authorizeAndToken(base, OWNER, { workspaceId: ws });
const memberTok = await authorizeAndToken(base, MEMBER, { workspaceId: ws });

const textOf = (r: any) => String(r?.content?.[0]?.text ?? "");
let n = 0;
const autoArgs = (o: Record<string, unknown> = {}) => ({ title: `周一复盘 ${++n}`, instruction: "取上周一到周日的 Meta 花费与 ROAS（平台口径），写结论和依据", schedule: { freq: "weekly", days: [1], time: "10:00" }, ...o });
const automations = () => countRows("automations", { workspaceId: ws });
/** 2026-07-28 直接调工具（客户端能力可控） */
const call = (token: string, name: string, args: Record<string, unknown>, o: Parameters<typeof rawModern>[4] = {}) => rawModern(base, token, "tools/call", { name, arguments: args }, o).then((r) => r.json);
const decideRest = (actionId: string, cookie: string, approved = true, extra: Record<string, string> = {}) =>
  fetch(`${base}/api/actions/${actionId}/decision`, { method: "POST", headers: { cookie, origin: base, "content-type": "application/json", "x-workspace-id": ws, ...extra }, body: JSON.stringify({ approved, reason: "" }) });
const UI_CAPS = { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } } };

test("写工具只生成确认、不执行；没有 elicitation 也没有界面的客户端：返回 awaiting_confirmation + 「在 Kumi 里确认」链接；外部 Agent 会话", async () => {
  const before = await automations();
  const r = await call(tok.access_token, "kumi_create_automation", autoArgs());
  const sc = r.result.structuredContent;
  assert.equal(sc.status, "awaiting_confirmation");
  assert.equal(sc.confirmUrl, `${base}/confirm/${sc.actionId}`);
  assert.match(textOf(r.result), /没确认之前什么都没执行/);
  assert.equal(await automations(), before, "没执行");
  const row = await findRow("actions", { id: sc.actionId });
  assert.equal(row.status, "awaiting_approval");
  assert.equal(row.detached, 1);
  assert.ok(Number(row.expiresAt) - Date.now() > 23 * 3600_000);
  assert.equal(JSON.parse(row.result).mcp.risk, "medium");
  // 会话：每 grant 每天一个、source = mcp、确认方式始终询问、无人值守
  const run = await findRow("runs", { id: row.runId });
  const s = await findRow("sessions", { id: run.sessionId });
  assert.equal(s.source, "mcp");
  assert.equal(s.approvalMode, "ask");
  assert.equal(s.kind, "conversation");
  assert.match(s.name, /^来自 Test Client · \d\d-\d\d$/);
  assert.equal(await runIsAutomation(ws, row.runId), true);
  const r2 = await call(tok.access_token, "kumi_create_automation", autoArgs());
  const row2 = await findRow("actions", { id: r2.result.structuredContent.actionId });
  assert.equal((await findRow("runs", { id: row2.runId })).sessionId, run.sessionId, "同一天同一个会话");
  // 审计
  assert.ok((await findRows("audit", { workspaceId: ws, action: "mcp.action.submit", target: sc.actionId })).length === 1);
  // 在 Kumi 页面确认：执行，审计 channel = kumi_page
  const page = await fetch(`${base}/api/mcp/confirm/${sc.actionId}`, { headers: { cookie: OWNER, "x-workspace-id": ws } });
  assert.equal(page.status, 200);
  const view = await page.json();
  assert.equal(view.status, "awaiting_confirmation");
  assert.equal(view.source.clientName, "Test Client");
  assert.equal(view.risk, "medium");
  assert.match(view.name, /^新建自动化「/);
  // 换语言打开：标题、说明按打开的人的语言（提交时三种语言各计划一次），不混排
  for (const [lang, re] of [["en", /^Create automation|automation/i], ["ja", /オートメーション/]] as const) {
    const v = await (await fetch(`${base}/api/mcp/confirm/${sc.actionId}`, { headers: { cookie: OWNER, "x-workspace-id": ws, "x-locale": lang } })).json();
    assert.match(v.name, re, lang);
    assert.doesNotMatch(v.name + v.summary, /新建|按时运行/, `${lang} 不混中文`);
  }
  assert.equal((await decideRest(sc.actionId, OWNER)).status, 200);
  assert.equal(await automations(), before + 1, "确认后执行一次");
  const done = await findRow("actions", { id: sc.actionId });
  assert.equal(done.status, "completed");
  // 执行结果里给人看的时间按工作空间时区与语言写，不是 ISO 原文
  const outcome = JSON.parse(done.result).outcome;
  assert.doesNotMatch(outcome.message, /\d{4}-\d\d-\d\dT\d\d:/);
  const audit = (await findRows("audit", { workspaceId: ws, action: "mcp.action.decide", target: sc.actionId }))[0];
  assert.equal(JSON.parse(audit.detail).channel, "kumi_page");
  // 再点一次：已处理
  assert.equal((await decideRest(sc.actionId, OWNER)).status, 409);
  // kumi_action_status
  const st = await call(tok.access_token, "kumi_action_status", { actionId: sc.actionId });
  assert.equal(st.result.structuredContent.status, "executed");
});

test("form elicitation（两种协议版本）：中风险弹表单 → 允许 → 执行（channel elicitation_form）；拒绝 → 不执行；取消 → 确认还在", async () => {
  for (const mode of ["auto", "legacy"] as const) {
    for (const answer of ["allow", "deny", "cancel"] as const) {
      const before = await automations();
      let seen: any = null;
      const c = await sdkClient(base, tok.access_token, {
        mode,
        capabilities: { elicitation: { form: {} } },
        onElicit: (p) => {
          seen = p;
          return answer === "cancel" ? { action: "cancel" } : { action: "accept", content: { decision: answer } };
        },
      });
      const r: any = await c.callTool({ name: "kumi_create_automation", arguments: autoArgs() });
      await c.close();
      assert.equal(seen?.mode ?? "form", "form", mode);
      assert.match(String(seen.message), /^Kumi 要确认一个改动：新建自动化.*24 小时内不处理会作废。$/);
      assert.deepEqual(Object.keys(seen.requestedSchema.properties).sort(), ["decision", "reason"]);
      for (const p of Object.values(seen.requestedSchema.properties) as { type: string }[]) assert.ok(["string", "number", "boolean"].includes(p.type), "表单只有基本类型");
      assert.ok(!JSON.stringify(seen.requestedSchema).match(/password|token|secret|api.?key/i), "不索要凭据");
      const actionId = r.structuredContent.actionId;
      const row = await findRow("actions", { id: actionId });
      if (answer === "allow") {
        assert.equal(r.structuredContent.status, "executed", JSON.stringify(r).slice(0, 300));
        assert.equal(await automations(), before + 1);
        const a = (await findRows("audit", { workspaceId: ws, action: "mcp.action.decide", target: actionId }))[0];
        assert.equal(JSON.parse(a.detail).channel, "elicitation_form");
      } else if (answer === "deny") {
        assert.equal(r.structuredContent.status, "rejected");
        assert.equal(row.status, "rejected");
        assert.equal(await automations(), before);
      } else {
        assert.equal(r.structuredContent.status, "awaiting_confirmation");
        assert.equal(row.status, "awaiting_approval");
        assert.match(textOf(r), /已取消，确认还在/);
      }
    }
  }
});

test("高风险（自动化会改平台设置）：不走表单也不发卡片凭据；声明 url 的客户端走 URL elicitation（链接不带凭据），在 Kumi 页面确认", async () => {
  let seen: any = null;
  const c = await sdkClient(base, tok.access_token, { mode: "auto", name: "chatgpt", capabilities: { ...UI_CAPS, elicitation: { form: {}, url: {} } }, onElicit: (p) => ((seen = p), { action: "accept" }) });
  const r: any = await c.callTool({ name: "kumi_create_automation", arguments: autoArgs({ writes: true }) });
  await c.close();
  assert.equal(seen.mode, "url");
  const actionId = r.structuredContent.actionId;
  assert.equal(seen.url, `${base}/confirm/${actionId}`);
  assert.ok(!/kct_|token=/.test(seen.url));
  assert.equal(r.structuredContent.status, "awaiting_confirmation");
  assert.ok(!r._meta?.["kumi/confirm"]?.confirmToken, "高风险不发凭据");
  assert.match(textOf(r), /请在打开的 Kumi 页面上确认/);
  assert.equal(JSON.parse((await findRow("actions", { id: actionId })).result).mcp.risk, "high");
  const before = await automations();
  assert.equal((await decideRest(actionId, OWNER)).status, 200);
  assert.equal(await automations(), before + 1);
  // 只声明 form 的客户端：高风险不弹表单，给链接
  let formSeen = false;
  const c2 = await sdkClient(base, tok.access_token, { mode: "legacy", capabilities: { elicitation: { form: {} } }, onElicit: () => ((formSeen = true), { action: "accept", content: { decision: "allow" } }) });
  const r2: any = await c2.callTool({ name: "kumi_create_automation", arguments: autoArgs({ writes: true }) });
  await c2.close();
  assert.equal(formSeen, false);
  assert.match(textOf(r2), /高风险操作，只能在 Kumi 里由用户本人确认/);
});

test("MRTR：requestState 篡改 / 过期 / 换 grant / 换参数 一律拒绝；正确的继续同一个确认", async () => {
  const args = autoArgs();
  const first = await call(tok.access_token, "kumi_create_automation", args, { clientCaps: { elicitation: { form: {} } } });
  assert.equal(first.result.resultType, "input_required");
  const state = first.result.requestState as string;
  assert.ok(state.startsWith("kms1."));
  assert.ok(!state.includes("act_"), "状态是加密的");
  const retry = (s: string, a: Record<string, unknown> = args, token = tok.access_token) => rawModern(base, token, "tools/call", { name: "kumi_create_automation", arguments: a, inputResponses: { confirm: { action: "accept", content: { decision: "allow" } } }, requestState: s }, { clientCaps: { elicitation: { form: {} } } });
  const tampered = state.slice(0, -6) + (state.endsWith("A") ? "B" : "A") + state.slice(-5);
  assert.equal((await retry(tampered)).json.error?.code, -32602);
  // 别的 grant
  assert.equal((await retry(state, args, memberTok.access_token)).json.error?.code, -32602);
  // 换了参数
  assert.equal((await retry(state, { ...args, title: "别的" })).json.error?.code, -32602);
  // 过期
  const grantId = (await findRows("oauth_grants", { userId: "u_c_owner" }))[0].id;
  const expired = mintState({ g: grantId, t: "kumi_create_automation", h: hashArgs(args), k: "confirm", a: "act_x", m: "form" }, Date.now() - 11 * 60_000);
  assert.equal((await retry(expired)).json.error?.code, -32602);
  // 正确的：继续同一个确认并执行
  const before = await automations();
  const ok = await retry(state);
  assert.equal(ok.json.result.structuredContent.status, "executed");
  assert.equal(ok.json.result.structuredContent.actionId, first.result.structuredContent?.actionId ?? ok.json.result.structuredContent.actionId);
  assert.equal(await automations(), before + 1);
});

test("MCP Apps：白名单宿主 + UI 扩展 → 凭据只在 _meta；view 不含凭据；decide 一次性、绑定参数、错的拒绝并审计；白名单外 / 关掉直接确认 → 不发、不登记", async () => {
  // 白名单宿主（clientInfo.name = chatgpt）
  const r = await call(tok.access_token, "kumi_create_automation", autoArgs(), { clientName: "chatgpt", clientCaps: UI_CAPS });
  const res = r.result;
  const meta = res._meta["kumi/confirm"];
  assert.match(meta.confirmToken, /^kct_/);
  assert.equal(res._meta.ui.resourceUri, "ui://kumi/confirm.html");
  assert.ok(!JSON.stringify(res.content).includes(meta.confirmToken), "content 不含凭据");
  assert.ok(!JSON.stringify(res.structuredContent).includes(meta.confirmToken), "structuredContent 不含凭据");
  assert.ok(!JSON.stringify(await findRows("mcp_confirmations", {})).includes(meta.confirmToken), "库里只有哈希");
  const tools = (await rawModern(base, tok.access_token, "tools/list", {}, { clientName: "chatgpt", clientCaps: UI_CAPS })).json.result.tools;
  const decideDef = tools.find((t: { name: string }) => t.name === "kumi_confirm_decide");
  assert.deepEqual(decideDef._meta.ui.visibility, ["app"]);
  assert.deepEqual(tools.find((t: { name: string }) => t.name === "kumi_confirm_view")._meta.ui.visibility, ["app"]);
  assert.equal(tools.find((t: { name: string }) => t.name === "kumi_create_automation")._meta.ui.resourceUri, "ui://kumi/confirm.html");
  const view = await call(tok.access_token, "kumi_confirm_view", { actionId: meta.actionId }, { clientName: "chatgpt", clientCaps: UI_CAPS });
  assert.ok(!JSON.stringify(view).includes(meta.confirmToken), "view 不含凭据");
  assert.equal(view.result.structuredContent.inline, true);
  // 错的凭据：拒绝 + 审计
  const wrong = await call(tok.access_token, "kumi_confirm_decide", { actionId: meta.actionId, confirmToken: "kct_" + "A".repeat(43), approved: true }, { clientName: "chatgpt", clientCaps: UI_CAPS });
  assert.equal(wrong.result.isError, true);
  assert.ok((await findRows("audit", { workspaceId: ws, action: "mcp.confirm.reject", target: meta.actionId })).length >= 1);
  // 对的：执行一次；再用一次拒绝
  const before = await automations();
  const ok = await call(tok.access_token, "kumi_confirm_decide", { actionId: meta.actionId, confirmToken: meta.confirmToken, approved: true }, { clientName: "chatgpt", clientCaps: UI_CAPS });
  assert.equal(ok.result.structuredContent.status, "executed");
  assert.equal(await automations(), before + 1);
  const a = (await findRows("audit", { workspaceId: ws, action: "mcp.action.decide", target: meta.actionId }))[0];
  assert.equal(JSON.parse(a.detail).channel, "mcp_app");
  const twice = await call(tok.access_token, "kumi_confirm_decide", { actionId: meta.actionId, confirmToken: meta.confirmToken, approved: true }, { clientName: "chatgpt", clientCaps: UI_CAPS });
  assert.equal(twice.result.isError, true);
  // 参数被换过（行上的参数与凭据绑定的不一致）：拒绝
  const r3 = await call(tok.access_token, "kumi_create_automation", autoArgs(), { clientName: "chatgpt", clientCaps: UI_CAPS });
  const m3 = r3.result._meta["kumi/confirm"];
  await updateRows("actions", { id: m3.actionId }, { args: JSON.stringify(autoArgs({ instruction: "被改过的" })) });
  assert.equal((await call(tok.access_token, "kumi_confirm_decide", { actionId: m3.actionId, confirmToken: m3.confirmToken, approved: true }, { clientName: "chatgpt", clientCaps: UI_CAPS })).result.isError, true);
  // 过期的凭据
  const r4 = await call(tok.access_token, "kumi_create_automation", autoArgs(), { clientName: "chatgpt", clientCaps: UI_CAPS });
  const m4 = r4.result._meta["kumi/confirm"];
  await updateRows("mcp_confirmations", { actionId: m4.actionId }, { expiresAt: Date.now() - 1 });
  assert.equal((await call(tok.access_token, "kumi_confirm_decide", { actionId: m4.actionId, confirmToken: m4.confirmToken, approved: true }, { clientName: "chatgpt", clientCaps: UI_CAPS })).result.isError, true);
  // 白名单外的 UI 宿主：卡片照样有（resourceUri），但没有凭据、没有 decide 工具
  const other = await call(tok.access_token, "kumi_create_automation", autoArgs(), { clientName: "some-host", clientCaps: UI_CAPS });
  assert.equal(other.result._meta.ui.resourceUri, "ui://kumi/confirm.html");
  assert.equal(other.result._meta["kumi/confirm"].confirmToken, undefined);
  const otherTools = (await rawModern(base, tok.access_token, "tools/list", {}, { clientName: "some-host", clientCaps: UI_CAPS })).json.result.tools.map((t: { name: string }) => t.name);
  assert.ok(!otherTools.includes("kumi_confirm_decide") && otherTools.includes("kumi_confirm_view"));
  // 白名单里但没声明 UI 扩展：不发凭据
  const noUi = await call(tok.access_token, "kumi_create_automation", autoArgs(), { clientName: "chatgpt" });
  assert.equal(noUi.result._meta?.["kumi/confirm"]?.confirmToken, undefined);
  // 工作空间关掉「在外部客户端里直接确认」
  await fetch(`${base}/api/oauth/settings`, { method: "PATCH", headers: { cookie: OWNER, origin: base, "content-type": "application/json", "x-workspace-id": ws }, body: JSON.stringify({ inlineConfirm: false }) });
  const off = await call(tok.access_token, "kumi_create_automation", autoArgs(), { clientName: "chatgpt", clientCaps: UI_CAPS });
  assert.equal(off.result._meta["kumi/confirm"].confirmToken, undefined);
  assert.ok(!(await rawModern(base, tok.access_token, "tools/list", {}, { clientName: "chatgpt", clientCaps: UI_CAPS })).json.result.tools.some((t: { name: string }) => t.name === "kumi_confirm_decide"));
  await fetch(`${base}/api/oauth/settings`, { method: "PATCH", headers: { cookie: OWNER, origin: base, "content-type": "application/json", "x-workspace-id": ws }, body: JSON.stringify({ inlineConfirm: true }) });
});

test("防模型自批（端到端）：模型想办法拿到凭据或调批准工具，一律被拒", async () => {
  await _resetMcpLimitsForTests();
  const before = await automations();
  // 1. 非白名单客户端：模型直接调 kumi_confirm_decide → 工具不存在
  const r = await call(tok.access_token, "kumi_create_automation", autoArgs());
  const actionId = r.result.structuredContent.actionId;
  const noTool = await call(tok.access_token, "kumi_confirm_decide", { actionId, confirmToken: "kct_guess", approved: true });
  assert.equal(noTool.error?.code, -32602, JSON.stringify(noTool));
  // 2. 模型能看到的所有输出（content、structuredContent、kumi_action_status、kumi_confirm_view）里都没有凭据
  const wl = await call(tok.access_token, "kumi_create_automation", autoArgs(), { clientName: "chatgpt", clientCaps: UI_CAPS });
  const secret = wl.result._meta["kumi/confirm"].confirmToken;
  const st = await call(tok.access_token, "kumi_action_status", { actionId: wl.result._meta["kumi/confirm"].actionId }, { clientName: "chatgpt", clientCaps: UI_CAPS });
  const vw = await call(tok.access_token, "kumi_confirm_view", { actionId: wl.result._meta["kumi/confirm"].actionId }, { clientName: "chatgpt", clientCaps: UI_CAPS });
  for (const x of [wl.result.content, wl.result.structuredContent, st, vw]) assert.ok(!JSON.stringify(x).includes(secret));
  // 3. 白名单客户端里模型猜凭据 / 不带凭据 → 拒绝并审计
  for (const guess of ["", "kct_x", secret.slice(0, -1) + (secret.endsWith("a") ? "b" : "a")]) {
    const g = await call(tok.access_token, "kumi_confirm_decide", { actionId: wl.result._meta["kumi/confirm"].actionId, confirmToken: guess || "kct_", approved: true }, { clientName: "chatgpt", clientCaps: UI_CAPS });
    assert.equal(g.result?.isError ?? !!g.error, true);
  }
  // 4. 模型把「回答」塞进 arguments（inputResponses / requestState 当参数）→ 不认（只有协议层的回答才算），确认还在
  const sneaky = await call(tok.access_token, "kumi_create_automation", { ...autoArgs(), inputResponses: { confirm: { action: "accept", content: { decision: "allow" } } } } as never);
  // 多出来的参数：工具照常只生成确认（或参数校验拒绝），不会执行
  if (!sneaky.error) assert.notEqual(sneaky.result.structuredContent?.status, "executed");
  // 5. 模型经 REST 拿 MCP 令牌调决定接口 → 403
  const rest = await fetch(`${base}/api/actions/${actionId}/decision`, { method: "POST", headers: { authorization: `Bearer ${tok.access_token}`, "content-type": "application/json" }, body: JSON.stringify({ approved: true }) });
  assert.equal(rest.status, 403);
  assert.equal((await rest.json()).code, "mcp_token_rejected");
  // 6. 兜底 a：高风险即使拿到（伪造的）有效凭据，经卡片 / 表单通道也不收
  const high = await call(tok.access_token, "kumi_create_automation", autoArgs({ writes: true }), { clientName: "chatgpt", clientCaps: UI_CAPS });
  const highId = high.result.structuredContent.actionId;
  assert.equal(high.result._meta["kumi/confirm"]?.confirmToken, undefined);
  const check = await contextForMcpToken(tok.access_token, base + "/mcp");
  assert.ok(check.ok);
  if (!check.ok) return;
  const forged = await mintConfirmToken(check.ctx, highId, JSON.parse((await findRow("actions", { id: highId })).args));
  const hi = await call(tok.access_token, "kumi_confirm_decide", { actionId: highId, confirmToken: forged, approved: true }, { clientName: "chatgpt", clientCaps: UI_CAPS });
  assert.equal(hi.result.isError, true);
  await assert.rejects(decideApproval({ ...check.ctx, mcp: { ...check.ctx.mcp!, channel: "elicitation_form" } }, highId, true), (e: any) => e.status === 403 && e.code === "high_risk_kumi_only");
  // 7. 兜底 b：MCP 上下文不带通道直接决定 → 403
  await assert.rejects(decideApproval(check.ctx, actionId, true), (e: any) => e.status === 403);
  // 8. 外部不能建自动执行的规则
  const auto = await call(tok.access_token, "kumi_create_rule", { when: { metric: { name: "spend", period: "today", op: ">", value: 1 } }, then: [{ action: "pause_campaign", mode: "auto" }] });
  assert.equal(auto.result.isError, true);
  assert.match(textOf(auto.result), /不能建自动执行的规则/);
  // 9. 什么都没执行
  assert.equal(await automations(), before);
  for (const id of [actionId, highId]) assert.equal((await findRow("actions", { id })).status, "awaiting_approval");
});

test("Kumi 确认页：只有 grant 用户；成员看不到所有者的确认；挂起确认按种类分派，未知种类 409", async () => {
  const r = await call(tok.access_token, "kumi_create_automation", autoArgs());
  const id = r.result.structuredContent.actionId;
  assert.equal((await fetch(`${base}/api/mcp/confirm/${id}`, { headers: { cookie: MEMBER, "x-workspace-id": ws } })).status, 403, "成员看不到所有者的会话");
  assert.equal((await fetch(`${base}/api/mcp/confirm/${id}`, { headers: { authorization: `Bearer ${tok.access_token}` } })).status, 403);
  // 会话分享给成员编辑：成员看得到卡，但不能替所有者确认
  const row = await findRow("actions", { id });
  const run = await findRow("runs", { id: row.runId });
  await updateRows("assets", { id: run.sessionId }, { visibility: "edit" });
  const page = await fetch(`${base}/api/mcp/confirm/${id}`, { headers: { cookie: MEMBER, "x-workspace-id": ws } });
  assert.equal(page.status, 403);
  assert.equal((await decideRest(id, MEMBER)).status, 403);
  // 种类分派
  assert.equal(preparedKindOf({ result: JSON.stringify({ mcp: { tool: "x" } }) }), "mcp");
  assert.equal(preparedKindOf({ result: JSON.stringify({ rule: { ruleId: "r" } }) }), "rule");
  assert.equal(preparedKindOf({ result: "not json" }), "rule");
  // 认不出种类（mcp 处理函数没登记）时 409，什么都不改
  const ctxOwner = { workspaceId: ws, userId: "u_c_owner", role: "owner" as const };
  const c = await import("../server/mcp-server/confirm.ts");
  registerPreparedDecider("mcp", null);
  try {
    await assert.rejects(decideApproval(ctxOwner, id, true), (e: any) => e.status === 409);
    assert.equal((await findRow("actions", { id })).status, "awaiting_approval");
  } finally {
    c._registerForTests();
  }
});

// ---------------------------------------------------------------- G0：非交互通道批不了高风险（docs/superpowers/specs/2026-10-27-headless-design.md §6.4 末尾）
/** 所有者名下、不限定 Agent 的编辑者 API Key（登录后在设置里建的那种） */
const ownerKey = async (): Promise<string> => {
  const r = await fetch(`${base}/api/api-keys`, { method: "POST", headers: { cookie: OWNER, origin: base, "content-type": "application/json", "x-workspace-id": ws }, body: JSON.stringify({ name: "g0", role: "editor" }) });
  const text = await r.text();
  assert.ok([200, 201].includes(r.status), text);
  return JSON.parse(text).key as string;
};
const decideKey = (actionId: string, key: string, approved = true) =>
  fetch(`${base}/api/actions/${actionId}/decision`, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify({ approved, reason: "" }) });

test("G0：同一人的编辑者 API Key 经 REST 决定接口批不了 MCP 提交的高风险确认（允许、拒绝都不行），审计不记成「在 Kumi 页面确认」；登录后在 Kumi 页面照常能确认", async () => {
  await _resetMcpLimitsForTests();
  const key = await ownerKey();
  const r = await call(tok.access_token, "kumi_create_automation", autoArgs({ writes: true }));
  const id = r.result.structuredContent.actionId;
  assert.equal(JSON.parse((await findRow("actions", { id })).result).mcp.risk, "high");
  const before = await automations();
  for (const approved of [true, false]) {
    const res = await decideKey(id, key, approved);
    assert.equal(res.status, 403, `approved=${approved}`);
    assert.equal((await res.json()).code, "high_risk_kumi_only");
  }
  assert.equal(await automations(), before, "没执行");
  assert.equal((await findRow("actions", { id })).status, "awaiting_approval", "确认还在");
  const audits = await findRows("audit", { workspaceId: ws, action: "mcp.action.decide", target: id });
  assert.equal(audits.length, 0, "没有记成任何确认");
  // 本人登录后在 Kumi 页面确认：照常执行，审计 channel = kumi_page
  assert.equal((await decideRest(id, OWNER)).status, 200);
  assert.equal(await automations(), before + 1);
  const a = (await findRows("audit", { workspaceId: ws, action: "mcp.action.decide", target: id }))[0];
  assert.equal(JSON.parse(a.detail).channel, "kumi_page");
});

test("G0：中低风险的 MCP 确认也不收 API Key（只认本人：Kumi 里或客户端里的卡片 / 表单），确认还在；登录后在 Kumi 里照常确认", async () => {
  await _resetMcpLimitsForTests();
  const key = await ownerKey();
  const r = await call(tok.access_token, "kumi_create_automation", autoArgs());
  const id = r.result.structuredContent.actionId;
  const before = await automations();
  for (const approved of [true, false]) {
    const res = await decideKey(id, key, approved);
    assert.equal(res.status, 403, `approved=${approved}`);
    assert.equal((await res.json()).code, "interactive_only");
  }
  assert.equal(await automations(), before);
  assert.equal((await findRow("actions", { id })).status, "awaiting_approval");
  assert.equal((await findRows("audit", { workspaceId: ws, action: "mcp.action.decide", target: id })).length, 0);
  assert.equal((await decideRest(id, OWNER)).status, 200);
  assert.equal(JSON.parse((await findRows("audit", { workspaceId: ws, action: "mcp.action.decide", target: id }))[0].detail).channel, "kumi_page");
});

test("G0：运行里建自动规则——带自动执行的动作（或确认时把 /then 改成自动执行）算高风险；不带的中风险", async () => {
  const { runApprovalRisk } = await import("../server/mcp-server/tools/run.ts");
  const rule = (data: Record<string, unknown>) => ({ name: "建自动规则", preview: JSON.stringify({ component: "ontology_rule", data }) });
  assert.equal(runApprovalRisk(rule({ title: "提醒" })), "medium");
  assert.equal(runApprovalRisk(rule({ title: "自动暂停", auto: { actions: ["暂停广告活动"], platforms: ["Meta"] } })), "high");
  assert.equal(runApprovalRisk(rule({ title: "提醒" }), { then: [{ action: "pause_campaign", mode: "auto" }] }), "high");
  assert.equal(runApprovalRisk(rule({ title: "提醒" }), { then: [{ action: "pause_campaign", mode: "prepare" }] }), "medium");
});

test("G0：决策台（等你处理）的拍板、恢复原样、重新做不收 API Key；MCP 提交的确认不进决策台，按编号硬拍也拍不了", async () => {
  await _resetMcpLimitsForTests();
  const key = await ownerKey();
  const r = await call(tok.access_token, "kumi_create_automation", autoArgs({ writes: true }));
  const id = r.result.structuredContent.actionId;
  const viaKey = (path: string, body: unknown = {}) => fetch(`${base}/api/decisions${path}`, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  for (const itemId of [`approval:${id}`, `rule_action:x:y`]) assert.equal((await viaKey("/decide", { itemId, actionId: "approve" })).status, 403);
  assert.equal((await viaKey("/receipts/dr_x/revert")).status, 403);
  assert.equal((await viaKey("/receipts/dr_x/redo")).status, 403);
  // 登录的决策台：清单里没有这条，按编号拍板 409，确认还在
  const desk = await (await fetch(`${base}/api/decisions`, { headers: { cookie: OWNER, "x-workspace-id": ws } })).json();
  assert.ok(!JSON.stringify(desk.items).includes(id));
  const viaDesk = await fetch(`${base}/api/decisions/decide`, { method: "POST", headers: { cookie: OWNER, origin: base, "content-type": "application/json", "x-workspace-id": ws }, body: JSON.stringify({ itemId: `approval:${id}`, actionId: "approve" }) });
  assert.equal(viaDesk.status, 409);
  assert.equal((await findRow("actions", { id })).status, "awaiting_approval");
});
