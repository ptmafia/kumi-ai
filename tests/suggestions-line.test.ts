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

test("过了门槛：别人看到已提给谁、这周第几次（主语是名词）；所有者能「现在补上」，先展开三行再补；连接类不写", async () => {
  for (const k of ["connection", "report"] as const) await S.recordSuggestion({ workspaceId: ws, userId: "u_x", sessionId: "s_x", runId: "r_x_" + k }, { kind: k, term: k === "connection" ? "Google Ads" : "各渠道周对比", platform: "google_ads" }, at + 1);
  const m = (await lineOf(member, "connection"))!;
  assert.equal(m.state, "proposed");
  assert.deepEqual(m.owners, ["Nathan"]);
  assert.equal(m.week, 2);
  assert.equal(m.canFill, false);
  assert.equal(m.offer, undefined, "成员没有三行");
  assert.equal(suggestionNote(m), "Google Ads 数据：已提给 Nathan（这周第 2 次有人问到） · 补上后这里会写一句");
  assert.equal(suggestionNote(m, { merged: true }), "已提给 Nathan（这周第 2 次有人问到） · 补上后这里会写一句", "紧跟在「还没接入」下面不重复主语");
  assert.doesNotMatch(renderToStaticMarkup(h(SuggestionLine, { items: [m] })), /<button/, "成员的这一行没有按钮");
  assert.equal(await lineOf(owner, "connection"), undefined, "所有者的连接类：回答下面已有「连接 X」");
  const o = (await lineOf(owner, "report"))!;
  assert.equal(o.canFill, true);
  assert.equal(suggestionNote(o), "「各渠道周对比」周报：已放进「等你处理」");
  assert.match(o.offer!.cost.m, /每次发送约 \{n\} 积分/, "现在补上之前写清花多少");
  assert.match(o.offer!.after.m, /补上之后/);
  const html = renderToStaticMarkup(h(SuggestionLine, { items: [o] }));
  assert.match(html, /现在补上/);
  assert.match(html, /aria-expanded="false"/, "点了先展开，不是直接开工");
  assert.doesNotMatch(html, /data-suggestion-confirm/);
});

test("正在补：拍板的人看得到搭建会话与「停下」，别人写谁同意的；补上了写谁、哪天；连接类「带上它再答一次」（不能发消息时没有）；先不了给别人留一句", async () => {
  await repo(Suggestions).update({ id: rep.id }, { status: "building", fillSessionId: "s_fill", decidedBy: ownerId, decidedAt: at, receiptId: "dr_x" });
  const ob = (await lineOf(owner, "report"))!;
  assert.equal(ob.state, "building");
  assert.equal(ob.fillSessionId, "s_fill");
  assert.equal(ob.receiptId, "dr_x");
  assert.equal(ob.by, "", "看的人就是拍板的人：不写自己的名字");
  assert.equal(suggestionNote(ob), "Kumi 正在补上「各渠道周对比」周报");
  const obHtml = renderToStaticMarkup(h(SuggestionLine, { items: [ob] }));
  assert.match(obHtml, /看过程/);
  assert.match(obHtml, /撤回/, "停下与 toast 同一个叫法：撤回");
  const mb = (await lineOf(member, "report"))!;
  assert.equal(mb.fillSessionId, undefined);
  assert.equal(mb.receiptId, undefined);
  assert.equal(suggestionNote(mb), "Kumi 正在补上「各渠道周对比」周报（Nathan 同意的）");
  await repo(Suggestions).update({ id: rep.id }, { result: JSON.stringify({ automationId: "auto_x" }) });
  assert.equal(suggestionNote((await lineOf(owner, "report"))!), "「各渠道周对比」周报已建好，正在跑第一份", "报告建好了就不写「正在补上」");
  await repo(Suggestions).update({ id: rep.id }, { status: "done", doneAt: Date.UTC(new Date().getFullYear(), 9, 27, 3), result: JSON.stringify({ automationId: "auto_x" }) });
  const md = (await lineOf(member, "report"))!;
  assert.equal(md.state, "done");
  assert.equal(md.by, "Nathan");
  assert.deepEqual(md.target, { name: "automation", id: "auto_x" });
  assert.equal(suggestionNote(md), "「各渠道周对比」周报已补上");
  const htmlR = renderToStaticMarkup(h(SuggestionLine, { items: [md], question: "q", onAsk: () => {} }));
  assert.match(htmlR, /看自动化/);
  assert.doesNotMatch(htmlR, /再答一次/, "报告补上后不是再问一次，而是去看自动化");
  await repo(Suggestions).update({ id: conn.id }, { status: "done", decidedBy: ownerId, doneAt: Date.UTC(new Date().getFullYear(), 9, 27, 3), result: null });
  const mc = (await lineOf(member, "connection"))!;
  assert.match(renderToStaticMarkup(h(SuggestionLine, { items: [mc], question: "上周 Google Ads 和 Meta 哪个 ROAS 高", onAsk: () => {} })), /带上 Google Ads 数据再答一次/);
  assert.doesNotMatch(renderToStaticMarkup(h(SuggestionLine, { items: [mc], question: "q" })), /再答一次/, "不能发消息：只有说明");
  assert.match(renderToStaticMarkup(h(SuggestionLine, { items: [mc] })), /whitespace-nowrap[^>]*> · <!-- -->Nathan 10\/27|Nathan 10\/27/);
  await repo(Suggestions).update({ id: conn.id }, { status: "dismissed", until: at + 1e10, decidedBy: ownerId });
  const declined = (await lineOf(member, "connection"))!;
  assert.equal(declined.state, "declined");
  assert.equal(suggestionNote(declined), "Google Ads 数据：Nathan 这次先不补");
  assert.equal(await lineOf(owner, "connection"), undefined, "所有者自己先不的，不写");
});

test("走查修复：补上了的平台回答下面不再写「还没接入」；没建成带主语与原因、所有者能再试", async () => {
  const { visibleConnectOffers } = await import("../src/features/conversation/SuggestionLine.tsx");
  const offers = [{ key: "google_ads" }, { key: "tiktok" }];
  const done = { id: "x", itemId: "suggestion:x", kind: "connection", platform: "google_ads", state: "done", subject: { m: "{platform} 数据", p: { platform: "Google Ads" } }, owners: [], week: 0, canFill: false } as SuggestionLineView;
  assert.deepEqual(visibleConnectOffers(offers, [done]).map((o) => o.key), ["tiktok"]);
  assert.equal(visibleConnectOffers(offers, [{ ...done, state: "building" }]).length, 2);
  const failed = { ...done, kind: "skill", platform: undefined, state: "failed", subject: { m: "技能「{term}」", p: { term: "周报整理" } }, reason: { m: "没建成：搭建会话里那一轮出错了" }, canFill: true, offer: { after: { m: "补上之后" }, todo: { m: "你要做的" }, cost: { m: "约 15 积分" } }, fillSessionId: "s1" } as SuggestionLineView;
  assert.equal(suggestionNote({ ...failed, reason: { m: "没建成：搭建会话里那一轮出错了" } }), "技能「周报整理」· 没建成：搭建会话里那一轮出错了", "」后不留空格、原因里不再重复「看原因」");
  assert.equal(suggestionNote({ ...failed, reason: undefined, owners: ["Nathan"] }), "技能「周报整理」：这次没补成，Nathan 可以再试", "成员看到的没建成");
  const waiting = { ...done, state: "building", by: "Nathan" } as SuggestionLineView;
  assert.equal(suggestionNote(waiting), "Google Ads 数据：等 Nathan 在平台上完成授权", "连接类在等人授权，不说 Kumi 在忙");
  const html = renderToStaticMarkup(h(SuggestionLine, { items: [failed] }));
  assert.match(html, /再试/);
  assert.match(html, /看原因/);
  assert.doesNotMatch(html, /看过程/);
});

test("走查修复：点过「再答一次」后不再给", async () => {
  const { reaskedLater } = await import("../src/features/conversation/SuggestionLine.tsx");
  const turns = [{ user: { text: "上周 Google Ads 和 Meta 哪个 ROAS 高？" } }, { user: { text: "上周 Google Ads 和 Meta 哪个 ROAS 高？ " } }];
  assert.equal(reaskedLater(turns, 0), true);
  assert.equal(reaskedLater(turns, 1), false);
});
