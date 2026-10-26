// 缺什么自己提（流 g，设计 §5）：对话里那一行——会话详情 runs[].suggestions 按看的人给（所有者能「现在补上」、看得到搭建会话；
// 别人看到已提给谁、这周第几次）；没过门槛 / 先不 / 不再提不写；所有者的连接类「已提」不写（回答下面已有「连接 X」）；
// 补上了写谁、哪天、「重新回答」（不能发消息时没有按钮）。sqlite / pg 都跑。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel } from "./helpers/scripted-model.ts";
import { addMember } from "./helpers/apps.ts";
import { SuggestionLine, suggestionNote } from "../src/features/conversation/SuggestionLine.tsx";
import type { SuggestionLineView } from "../shared/suggestions.ts";

await setupTestDb("suggestions-line");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});
const { repo } = await import("../server/db/data-source.ts");
const { Memberships, Suggestions, Users } = await import("../server/db/entities.ts");
const S = await import("../server/suggestions/service.ts");
const { readSessionDetail } = await import("../server/engine/session-read.ts");
type Ctx = import("../server/store.ts").Context;

const ws = app.workspace;
const ownerId = (await repo(Memberships).findOneByOrFail({ workspaceId: ws, role: "owner" })).userId;
await repo(Users).update({ id: ownerId }, { name: "Nathan" });
const owner: Ctx = { workspaceId: ws, userId: ownerId, role: "owner" };
const member = (await addMember(ws, "u_line_member", "member")) as Ctx;
const pv = await app.request("/resources", "POST", { kind: "provider", name: "m", data: { protocol: "openai", baseUrl: model.base, model: "kumi-line", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(pv.status, 201, pv.text);
model.setScript("kumi-line", () => ({ text: "Meta 的 ROAS 是 2.4。" }));
const sid = (await app.request("/sessions", "POST", {})).body.id as string;
const run = await app.request(`/sessions/${sid}/runs`, "POST", { input: "上周 Google Ads 和 Meta 哪个 ROAS 高" });
const runId = run.body.runId as string;
await app.waitRun(runId);
const at = Date.now();
const lineOf = async (ctx: Ctx, kind: string) => ((await readSessionDetail(ctx, sid)).runs.find((r: { id: string }) => r.id === runId)?.suggestions ?? []).find((x: SuggestionLineView) => x.kind === kind) as SuggestionLineView | undefined;

const conn = (await S.recordSuggestion({ workspaceId: ws, userId: member.userId, sessionId: sid, runId }, { kind: "connection", term: "Google Ads", platform: "google_ads" }, at))!;
const rep = (await S.recordSuggestion({ workspaceId: ws, userId: member.userId, sessionId: sid, runId }, { kind: "report", term: "各渠道周对比" }, at))!;

test("没过门槛不写", async () => {
  assert.equal(await lineOf(member, "connection"), undefined);
  assert.equal(await lineOf(owner, "report"), undefined);
});

test("过了门槛：别人看到已提给谁、这周第几次；所有者能「现在补上」，连接类不写", async () => {
  for (const k of ["connection", "report"] as const) await S.recordSuggestion({ workspaceId: ws, userId: "u_x", sessionId: "s_x", runId: "r_x_" + k }, { kind: k, term: k === "connection" ? "Google Ads" : "各渠道周对比", platform: "google_ads" }, at + 1);
  const m = (await lineOf(member, "connection"))!;
  assert.equal(m.state, "proposed");
  assert.deepEqual(m.owners, ["Nathan"]);
  assert.equal(m.week, 2);
  assert.equal(m.canFill, false);
  assert.equal(suggestionNote(m), "补上 Google Ads 数据 · 已提给 Nathan：这周第 2 次有人碰到。补上后这里会写一句");
  assert.equal(await lineOf(owner, "connection"), undefined, "所有者的连接类：回答下面已有「连接 X」");
  const o = (await lineOf(owner, "report"))!;
  assert.equal(o.canFill, true);
  assert.equal(suggestionNote(o), "每周一把「各渠道周对比」发给你 · 已放进「等你处理」");
  assert.match(renderToStaticMarkup(h(SuggestionLine, { items: [o] })), /现在补上/);
});

test("正在补：所有者看得到搭建会话；补上了写谁、哪天、「重新回答」（不能发消息时没有按钮）；先不 / 不再提不写", async () => {
  await repo(Suggestions).update({ id: rep.id }, { status: "building", fillSessionId: "s_fill", decidedBy: ownerId, decidedAt: at });
  const ob = (await lineOf(owner, "report"))!;
  assert.equal(ob.state, "building");
  assert.equal(ob.fillSessionId, "s_fill");
  assert.match(renderToStaticMarkup(h(SuggestionLine, { items: [ob] })), /看过程/);
  const mb = (await lineOf(member, "report"))!;
  assert.equal(mb.fillSessionId, undefined);
  assert.equal(suggestionNote(mb), "正在补上：每周一把「各渠道周对比」发给你（Nathan）");
  await repo(Suggestions).update({ id: rep.id }, { status: "done", doneAt: Date.UTC(new Date().getFullYear(), 9, 27, 3) });
  const md = (await lineOf(member, "report"))!;
  assert.equal(md.state, "done");
  assert.equal(md.by, "Nathan");
  assert.match(suggestionNote(md), /^每周一把「各渠道周对比」发给你 · 已补上 · Nathan 10\/27$/);
  const asked: string[] = [];
  const html = renderToStaticMarkup(h(SuggestionLine, { items: [md], question: "上周 Google Ads 和 Meta 哪个 ROAS 高", onAsk: (q: string) => asked.push(q) }));
  assert.match(html, /重新回答/);
  assert.doesNotMatch(renderToStaticMarkup(h(SuggestionLine, { items: [md], question: "q" })), /重新回答/, "不能发消息：只有说明");
  await repo(Suggestions).update({ id: conn.id }, { status: "dismissed", until: at + 1e10 });
  assert.equal(await lineOf(member, "connection"), undefined);
});
