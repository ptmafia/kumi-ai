/**
 * 评审单全流程（交互卡片 §6、§13.2）：
 *   发起（接口与 start_review 工具）→ 授权与通知 → 评审人提交（查看者也能评）→ 通知合并 → 自动关闭 → 写回来源会话
 *   （以发起人身份接着运行 / 只追加「评审结论」消息）→ 手动关闭、撤销、过期关闭 → 运行中关闭排进 nextRun → 审计。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, insertRow, updateRows, findRow, findRows, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";

await setupTestDb("reviews");
const model = await startScriptedModel();
const app = await startApp();
const { harnessRuns, abortRunCascade } = await import("../server/engine/concurrency");
const { sha } = await import("../server/store");
const { addMember } = await import("./helpers/apps.ts");
after(async () => {
  // 停掉还在途的运行并等它们落定（用 requestRunCancel，见 stopInflightRuns 的说明），否则会让测试进程挂住
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});

const me = (await app.request("/bootstrap")).body.user.id as string;
const login = async (userId: string, role: "viewer" | "member" | "editor") => {
  await addMember(app.workspace, userId, role);
  await insertRow("auth_sessions", { token: sha("tok_" + userId), userId, expiresAt: Date.now() + 3600_000 });
  return { cookie: `kumi_session=tok_${userId}` };
};
const viewer = await login("u_rev_viewer", "viewer");
const member = await login("u_rev_member", "member");
const outsider = await login("u_rev_other", "member");

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "rev-model", contextWindow: 16000, maxRetries: 0 }, "k");
const slowTool = await created("tool", "慢工具", { description: "要确认的工具", type: "builtin", builtin: "current_time", url: "", method: "POST", schema: { type: "object", properties: {} }, headers: {}, approval: true, enabled: true });
const agent = await created("agent", "选稿", { prompt: "你帮用户选稿", providerId: provider.id, model: "rev-model", toolIds: [slowTool.id], memoryEnabled: false, status: "draft" });
assert.equal((await app.request(`/agents/${agent.id}/publish`, "POST", {})).status, 200);
await app.request(`/assets/${agent.id}/sharing`, "PUT", { visibility: "edit" });

const compareCard = {
  type: "compare",
  title: "三版标题",
  data: { items: [{ id: "A", title: "版本 A", body: "首单立减 50" }, { id: "B", title: "版本 B", body: "满 300 减 80" }], select: "single", score: "stars" },
  actions: [{ id: "rv", label: "请人评审", kind: "review" }],
};
const kpiCard = { type: "kpi", title: "花费", data: { items: [{ label: "花费", value: 1 }] } };
let script: (i: ScriptInput) => any = () => ({ text: "好" });
model.setScript("rev-model", (i) => script(i));
const lastUserText = () => {
  const sent = model.bodies.at(-1).messages.filter((m: any) => m.role === "user").at(-1);
  return typeof sent.content === "string" ? sent.content : sent.content.map((c: any) => c.text).join("");
};

async function sessionWithCards(as?: { cookie: string }) {
  const s = await app.request("/sessions", "POST", { agentId: agent.id }, as);
  assert.equal(s.status, 201, s.text);
  script = (i) => (i.toolResults.length ? { text: "请选" } : { calls: [{ id: "call_cmp", name: "show_card", args: compareCard }, { id: "call_kpi", name: "show_card", args: kpiCard }] });
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "给我两版标题" }, as);
  for (let n = 0; n < 600; n++) {
    const run = await app.request("/runs/" + r.body.runId, "GET", undefined, as);
    if (!["running", "awaiting_approval"].includes(run.body.status)) {
      assert.equal(run.body.status, "completed");
      break;
    }
    await new Promise((res) => setTimeout(res, 20));
  }
  return s.body.id as string;
}
const notes = async (userId: string, kind: string) => (await findRows("notifications", { userId, kind })) as any[];

const sessionId = await sessionWithCards();

test("show_card：review 动作留在能评审的卡片上", async () => {
  const d = await app.request(`/sessions/${sessionId}`);
  const card = d.body.messages.find((m: any) => m.role === "toolResult" && m.data.toolCallId === "call_cmp").data.details.card;
  assert.deepEqual(card.actions.map((a: any) => a.kind), ["review"]);
});

test("发起评审：校验、授权、通知、审计、状态条；同一张卡片不能同时两张评审单", async () => {
  const post = (b: Record<string, unknown>, as?: { cookie: string }) => app.request("/reviews", "POST", { sessionId, stepId: "call_cmp", reviewers: [{ userId: "u_rev_viewer" }], ...b }, as);
  assert.match((await post({ stepId: "call_kpi" })).body.error, /这类卡片不能发起评审/);
  assert.match((await post({ reviewers: [{ userId: me }] })).body.error, /不能请自己评审/);
  assert.match((await post({ reviewers: [{ userId: "u_nobody" }] })).body.error, /工作空间的成员/);
  assert.match((await post({ dueAt: Date.now() - 1000 })).body.error, /截止时间要晚于现在/);
  assert.ok([403, 404].includes((await post({}, viewer)).status), "查看者不能发起");
  const r = await post({ reviewers: [{ userId: "u_rev_viewer", required: true }, { userId: "u_rev_member", required: true }], instructions: "看语气", continueOnClose: true });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.body.status, "open");
  assert.deepEqual(r.body.items, [{ id: "A", title: "版本 A" }, { id: "B", title: "版本 B" }]);
  assert.equal(r.body.stars, true);
  assert.equal(r.body.name, "三版标题");
  assert.equal((await post({})).status, 409);
  const asset = await findRow("assets", { id: r.body.id });
  assert.equal(asset.kind, "review");
  assert.equal(asset.visibility, "private");
  assert.ok(await findRow("asset_grants", { assetId: r.body.id, userId: "u_rev_viewer", permission: "view" }));
  assert.equal((await notes("u_rev_viewer", "review_requested")).length, 1);
  assert.ok(await findRow("audit", { action: "review.create", target: r.body.id }));
  const bar = await app.request(`/sessions/${sessionId}/reviews`);
  assert.deepEqual(bar.body.reviews.map((x: any) => [x.stepId, x.status, x.responded, x.total]), [["call_cmp", "open", 0, 2]]);
  const detail = await app.request(`/sessions/${sessionId}`);
  assert.equal(detail.body.reviews[0].id, r.body.id);
  // 资产库按类型筛选
  const lib = await app.request("/assets?kind=review");
  assert.ok(lib.body.items.some((x: any) => x.id === r.body.id), lib.text);
  reviewId = r.body.id;
});
let reviewId = "";

test("评审人能看（含查看者），别人看不到；评审人提交、校验、通知 10 分钟内合并；全部提交后自动关闭并以发起人身份接着运行", async () => {
  assert.equal((await app.request(`/reviews/${reviewId}`, "GET", undefined, viewer)).status, 200);
  assert.equal((await app.request(`/reviews/${reviewId}`, "GET", undefined, outsider)).status, 404);
  const put = (responses: unknown, as = viewer) => app.request(`/reviews/${reviewId}/responses`, "PUT", { responses }, as);
  assert.equal((await put([])).status, 400, "一项意见都没有");
  assert.equal((await put([{ itemId: "", verdict: "approve" }], outsider)).status, 404);
  const ok = await put([{ itemId: "", verdict: "approve", comment: "整体可以" }, { itemId: "A", verdict: "reject", score: 2, comment: "太平" }]);
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.body.status, "open");
  assert.equal(ok.body.responses.length, 2, "评审人看到自己的意见");
  // 改一次：整体替换
  assert.equal((await put([{ itemId: "", verdict: "approve", comment: "整体可以" }, { itemId: "A", verdict: "reject", score: 1, comment: "太平了" }])).status, 200);
  assert.equal((await notes(me, "review_responded")).length, 1);
  script = (i) => ({ text: "按评审结论改好了" });
  const before = (await findRows("runs", { sessionId })).length;
  const last = await put([{ itemId: "", verdict: "reject", comment: "B 更好" }, { itemId: "B", verdict: "approve", score: 5 }], member);
  assert.equal(last.status, 200, last.text);
  assert.equal(last.body.status, "closed");
  const merged = await notes(me, "review_responded");
  assert.equal(merged.length, 1, "10 分钟内合并成一条");
  assert.equal(JSON.parse(merged[0].data).count, 2);
  assert.ok((await notes("u_rev_viewer", "review_closed")).length >= 1);
  const summary = (await app.request(`/reviews/${reviewId}`)).body.summary;
  assert.equal(summary.reason, "all_responded");
  const itemA = summary.items.find((x: any) => x.id === "A");
  assert.deepEqual([itemA.approve, itemA.reject, itemA.abstain, itemA.score], [0, 1, 0, 1]);
  assert.deepEqual(itemA.comments.map((c: any) => [c.verdict, c.score, c.comment]), [["reject", 1, "太平了"]]);
  // 以发起人身份接着运行：一次新运行，输入是「评审结束了…」+ 人话一行 + <review_result>
  let runs: any[] = [];
  for (let n = 0; n < 100 && runs.length <= before; n++) {
    runs = await findRows("runs", { sessionId });
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.equal(runs.length, before + 1, "发起了一次运行");
  const newest = runs.sort((a, b) => b.createdAt - a.createdAt)[0];
  await app.waitRun(newest.id);
  const text = lastUserText();
  assert.match(text, /^评审结束了，按评审结论修改。\n评审「三版标题」已结束：2\/2 人提交\n\n<review_result>\n/);
  assert.ok((await findRow("asset_reviews", { id: reviewId })).deliveredAt);
  assert.ok(await findRow("audit", { action: "review.close", target: reviewId }));
  // 关闭后不能再提交
  assert.equal((await put([{ itemId: "", verdict: "approve" }])).status, 409);
  // 前端显示时剥掉块
  const detail = await app.request(`/sessions/${sessionId}`);
  const userMsg = detail.body.messages.filter((m: any) => m.role === "user").at(-1);
  const { splitUserContent } = await import("../shared/references.ts");
  assert.equal(splitUserContent(userMsg.content).reviewResult?.reviewId, reviewId);
});

test("不接着运行时：手动关闭只追加一条可见的「评审结论」消息，模型下一轮看得到；撤销不写回", async () => {
  const s2 = await sessionWithCards();
  const r = await app.request("/reviews", "POST", { sessionId: s2, stepId: "call_cmp", reviewers: [{ userId: "u_rev_member" }], continueOnClose: false });
  assert.equal(r.status, 201, r.text);
  assert.equal((await app.request(`/reviews/${r.body.id}/close`, "POST", {}, member)).status, 403, "评审人不能结束评审");
  const before = (await findRows("runs", { sessionId: s2 })).length;
  const closed = await app.request(`/reviews/${r.body.id}/close`, "POST", {});
  assert.equal(closed.status, 200, closed.text);
  assert.equal(closed.body.summary.reason, "manual");
  assert.equal((await findRows("runs", { sessionId: s2 })).length, before, "没有发起运行");
  const d = await app.request(`/sessions/${s2}`);
  const custom = d.body.messages.find((m: any) => m.role === "custom");
  assert.ok(custom, "有一条 custom 消息");
  assert.equal(custom.data.customType, "kumi.review_result");
  assert.match(custom.content, /^评审「三版标题」已结束：0\/1 人提交\n\n<review_result>/);
  script = () => ({ text: "看到了" });
  const run = await app.request(`/sessions/${s2}/runs`, "POST", { input: "评审怎么说" });
  await app.waitRun(run.body.runId);
  const all = JSON.stringify(model.bodies.at(-1).messages);
  assert.match(all, /review_result/, "模型看到了评审结论");
  // 撤销
  const s3 = await sessionWithCards();
  const r3 = await app.request("/reviews", "POST", { sessionId: s3, stepId: "call_cmp", reviewers: [{ userId: "u_rev_member" }] });
  const cancelled = await app.request(`/reviews/${r3.body.id}/cancel`, "POST", {});
  assert.equal(cancelled.body.status, "cancelled");
  assert.equal((await app.request(`/reviews/${r3.body.id}/responses`, "PUT", { responses: [{ itemId: "", verdict: "approve" }] }, member)).status, 409);
  assert.ok(!(await app.request(`/sessions/${s3}`)).body.messages.some((m: any) => m.role === "custom"));
});

test("过了截止时间：读的时候惰性关闭；保留期任务扫描关闭", async () => {
  const s4 = await sessionWithCards();
  const r = await app.request("/reviews", "POST", { sessionId: s4, stepId: "call_cmp", reviewers: [{ userId: "u_rev_member" }], continueOnClose: false });
  await updateRows("asset_reviews", { id: r.body.id }, { dueAt: Date.now() - 1000 });
  const got = await app.request(`/reviews/${r.body.id}`, "GET", undefined, member);
  assert.equal(got.body.status, "closed");
  assert.equal(got.body.summary.reason, "expired");
  const s5 = await sessionWithCards();
  const r5 = await app.request("/reviews", "POST", { sessionId: s5, stepId: "call_cmp", reviewers: [{ userId: "u_rev_member" }], continueOnClose: false });
  await updateRows("asset_reviews", { id: r5.body.id }, { dueAt: Date.now() - 1000 });
  const { sweepReviews } = await import("../server/engine/reviews.ts");
  assert.ok((await sweepReviews()) >= 1);
  assert.equal((await findRow("asset_reviews", { id: r5.body.id })).status, "closed");
  const d = await app.request(`/sessions/${s5}`);
  assert.match(d.body.messages.find((m: any) => m.role === "custom").content, /已到截止时间/);
});

test("发起人失去会话编辑权限（降为查看者）：只追加结论消息、不接着运行", async () => {
  const s6 = await sessionWithCards(member);
  const r = await app.request("/reviews", "POST", { sessionId: s6, stepId: "call_cmp", reviewers: [{ userId: "u_rev_viewer" }] }, member);
  assert.equal(r.status, 201, r.text);
  await updateRows("memberships", { workspaceId: app.workspace, userId: "u_rev_member" }, { role: "viewer" });
  try {
    const before = (await findRows("runs", { sessionId: s6 })).length;
    const done = await app.request(`/reviews/${r.body.id}/responses`, "PUT", { responses: [{ itemId: "", verdict: "approve" }] }, viewer);
    assert.equal(done.body.status, "closed");
    assert.equal((await findRows("runs", { sessionId: s6 })).length, before);
    assert.ok((await app.request(`/sessions/${s6}`, "GET", undefined, member)).body.messages.some((m: any) => m.role === "custom"));
  } finally {
    await updateRows("memberships", { workspaceId: app.workspace, userId: "u_rev_member" }, { role: "member" });
  }
});

test("运行中关闭：接着运行排进 nextRun，本次运行结束后作为新一轮开始", async () => {
  const s7 = await sessionWithCards();
  const r = await app.request("/reviews", "POST", { sessionId: s7, stepId: "call_cmp", reviewers: [{ userId: "u_rev_member" }] });
  script = (i) => (i.lastUser.includes("<review_result>") ? { text: "按结论改" } : i.toolResults.length ? { text: "完成" } : { calls: [{ id: "call_slow", name: (t: string[]) => t.find((x: string) => x.startsWith("tool_")), args: {} }] });
  const run = await app.request(`/sessions/${s7}/runs`, "POST", { input: "查一下时间" });
  const waiting = await app.waitRun(run.body.runId, (x) => x.status === "awaiting_approval");
  const done = await app.request(`/reviews/${r.body.id}/responses`, "PUT", { responses: [{ itemId: "", verdict: "approve" }] }, member);
  assert.equal(done.body.status, "closed");
  await app.request(`/actions/${waiting.actions[0].id}/decision`, "POST", { approved: true });
  await app.waitRun(run.body.runId);
  let runs: any[] = [];
  for (let n = 0; n < 200; n++) {
    runs = (await findRows("runs", { sessionId: s7 })).sort((a: any, b: any) => a.createdAt - b.createdAt);
    if (runs.length >= 3 && !["running", "awaiting_approval"].includes(runs.at(-1).status)) break;
    await new Promise((res) => setTimeout(res, 25));
  }
  assert.equal(runs.length, 3, "接力发起了新一轮");
  assert.match(lastUserText(), /<review_result>/);
});

test("start_review：需要确认，确认卡是评审单预览；评审人 / 截止时间 / 说明可改，改后的参数生效", async () => {
  const s8 = await sessionWithCards();
  script = (i) => (i.toolResults.length ? { text: "已发出评审" } : { calls: [{ id: "call_sr", name: "start_review", args: { stepId: "call_cmp", reviewerIds: ["u_rev_viewer@example.com"], instructions: "看语气" } }] });
  const run = await app.request(`/sessions/${s8}/runs`, "POST", { input: "请王五评审一下" });
  const waiting = await app.waitRun(run.body.runId, (x) => x.status === "awaiting_approval");
  const act = waiting.actions[0];
  assert.equal(act.name, "发起评审");
  assert.equal(act.preview.component, "review");
  assert.equal(act.preview.data.card.title, "三版标题");
  assert.deepEqual(act.preview.data.reviewers.map((x: any) => x.userId), ["u_rev_viewer"]);
  assert.deepEqual(act.preview.editable, ["/reviewerIds", "/dueAt", "/instructions"]);
  const due = new Date(Date.now() + 3 * 86_400_000).toISOString();
  const bad = await app.request(`/actions/${act.id}/decision`, "POST", { approved: true, args: { ...act.args, stepId: "call_kpi" } });
  assert.equal(bad.status, 400, "stepId 不能改");
  const ok = await app.request(`/actions/${act.id}/decision`, "POST", { approved: true, args: { ...act.args, reviewerIds: ["u_rev_member"], dueAt: due, instructions: "重点看 B" } });
  assert.equal(ok.status, 200, ok.text);
  await app.waitRun(run.body.runId);
  const rows = await findRows("asset_reviews", { sessionId: s8 });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].instructions, "重点看 B");
  assert.equal(Number(rows[0].dueAt), Date.parse(due));
  assert.deepEqual((await findRows("review_reviewers", { reviewId: rows[0].id })).map((x: any) => x.userId), ["u_rev_member"]);
  const audit = await findRow("audit", { action: "review.create", target: rows[0].id });
  assert.equal(JSON.parse(audit.detail).via, "tool");
  assert.ok(await findRow("audit", { action: "action.edit", target: act.id }));
});

test("start_review：确认之前就判定得了的错（卡片不能评审、stepId 不对、截止时间不合法）不弹确认卡，直接把原因告诉模型（界面扫描 I6）", async () => {
  for (const [args, re] of [
    [{ stepId: "call_kpi", reviewerIds: ["u_rev_member"] }, /不能评审/],
    [{ stepId: "call_nope", reviewerIds: ["u_rev_member"] }, /找不到要评审的卡片/],
    [{ stepId: "call_cmp", reviewerIds: ["u_rev_member"], dueAt: "下周五" }, /不是合法的时间/],
  ] as const) {
    const s = await sessionWithCards();
    let seen = "";
    script = (i) => {
      if (i.toolResults.length) {
        seen = String(i.toolResults[0].content);
        return { text: "好的，换一张卡片" };
      }
      return { calls: [{ id: "call_sr_bad", name: "start_review", args }] };
    };
    const run = await app.request(`/sessions/${s}/runs`, "POST", { input: "请王五评审一下" });
    const done = await app.waitRun(run.body.runId);
    assert.equal(done.status, "completed", `${args.stepId}：没有停下来等确认`);
    assert.deepEqual(done.actions ?? [], [], "没有确认卡");
    assert.match(seen, re);
    assert.equal((await findRows("asset_reviews", { sessionId: s })).length, 0);
  }
});

test("没有人能回答的运行（Solo）里没有 start_review", async () => {
  const solo = await created("agent", "Solo 选稿", { prompt: "x", providerId: provider.id, model: "rev-model", memoryEnabled: false, status: "draft", soloMode: true });
  const s = await app.request("/sessions", "POST", { agentId: solo.id });
  let tools: string[] = [];
  script = (i) => {
    tools = i.tools;
    return { text: "好" };
  };
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "hi" });
  await app.waitRun(r.body.runId);
  assert.ok(tools.includes("show_card"));
  assert.ok(!tools.includes("start_review"));
});
