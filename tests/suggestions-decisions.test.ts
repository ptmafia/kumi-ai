// 缺什么自己提（流 g，设计 §4）：「等你处理」的来源 suggestion——只给所有者；字段写法；先不 30 天、不再提、撤回；
// 看板名额不够时没有「补上」、推荐换成「改成每周一发给你」；在会话里看只指向所有者自己的会话。sqlite / pg 都跑。
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";
import { startApp } from "./helpers/scripted-model.ts";
import { addMember } from "./helpers/apps.ts";
import { decisionText, decisionTextRaw } from "../shared/decisions.ts";

await setupTestDb("suggestions-decisions");
const app = await startApp();
after(async () => {
  await app.close();
  await teardownTestDb();
});
const { repo } = await import("../server/db/data-source.ts");
const { Memberships, Suggestions } = await import("../server/db/entities.ts");
const S = await import("../server/suggestions/service.ts");
const D = await import("../server/decisions/service.ts");
type Ctx = import("../server/store.ts").Context;

const ws = app.workspace;
const owner: Ctx = { workspaceId: ws, userId: (await repo(Memberships).findOneByOrFail({ workspaceId: ws, role: "owner" })).userId, role: "owner" };
const member = await addMember(ws, "u_sg_member", "member");
const DAY = 86_400_000;
const now = Date.now();
let n = 0;
const hit = (userId: string, sessionId = "s_" + userId) => ({ workspaceId: ws, userId, sessionId, runId: `r_${++n}` });
const mine = (desk: Awaited<ReturnType<typeof D.listDecisions>>) => desk.items.filter((x) => x.kind === "suggestion");

test("只给所有者；标题、为什么、补上之后、你要做的、花多少都写好；三语有译文", async () => {
  await S.recordSuggestion(hit(member.userId), { kind: "connection", term: "Google Ads", platform: "google_ads" }, now - 2 * DAY);
  await S.recordSuggestion(hit("u_other"), { kind: "connection", term: "Google Ads", platform: "google_ads" }, now - DAY);
  assert.equal(mine(await D.listDecisions(member as Ctx, { now })).length, 0, "成员看不到");
  const items = mine(await D.listDecisions(owner, { now }));
  assert.equal(items.length, 1);
  const it = items[0];
  assert.equal(it.urgency, "later");
  assert.equal(decisionTextRaw(it.title), "补上 Google Ads 数据");
  assert.match(decisionTextRaw(it.blocker), /^这周 2 次答不了 · /, "为什么：几次、谁问到（名字，不摘原话）");
  assert.match(decisionTextRaw(it.blocker), /u_sg_member/);
  assert.match(decisionTextRaw(it.recommendation!.text), /补上之后：问到 Google Ads/);
  assert.match(decisionTextRaw(it.recommendation!.reason), /你要做的：在 Google Cloud 建一次 OAuth 凭据并授权，再填 Google Ads 的 developer token，约 15–30 分钟/, "按平台写真实要做的那一步与时间");
  assert.equal(decisionTextRaw(it.recommendation!.source), "约 5 积分，一次性 · 不占套餐名额");
  assert.deepEqual(
    it.actions.map((a) => [a.id, !!a.primary]),
    [
      ["fill", true],
      ["not_now", false],
      ["mute", false],
    ],
  );
  assert.equal(it.link, undefined, "都是别人的会话：不给链接");
  for (const t of [it.title, it.blocker, it.recommendation!.text, it.recommendation!.reason, it.recommendation!.source!, ...it.actions.map((a) => a.label)]) {
    assert.doesNotMatch(decisionText("en", t), /[\u4e00-\u9fff]/, `en: ${t.m}`);
    assert.notEqual(decisionText("ja", t), decisionTextRaw(t), `ja: ${t.m}`);
  }
});

test("先不：拍完不在清单，30 天后再碰到从头算；撤销马上回来。不再提：撤销恢复", async () => {
  const [it] = mine(await D.listDecisions(owner, { now }));
  const r = await D.decide(owner, it.id, "not_now", undefined, { now });
  assert.equal(decisionTextRaw(r.done), "先不：30 天内不再提这件");
  assert.equal(mine(await D.listDecisions(owner, { now })).length, 0);
  const row = await repo(Suggestions).findOneByOrFail({ id: it.id.replace("suggestion:", "") });
  assert.equal(row.status, "dismissed");
  assert.ok(row.until! >= now + 30 * DAY - 1000);
  await D.revertDecision(owner, r.id, { now });
  assert.equal(mine(await D.listDecisions(owner, { now })).length, 1, "撤销后马上回来");
  const m = await D.decide(owner, it.id, "mute", undefined, { now });
  assert.equal((await repo(Suggestions).findOneByOrFail({ id: row.id })).status, "muted");
  assert.equal(mine(await D.listDecisions(owner, { now })).length, 0);
  await D.revertDecision(owner, m.id, { now });
  assert.equal(mine(await D.listDecisions(owner, { now })).length, 1);
  await repo(Suggestions).update({ id: row.id }, { status: "muted" });
});

test("看板：名额 / 条件不够时没有「补上」，主按钮换成「改成每周一发给你」并写清为什么", async () => {
  await S.recordSuggestion(hit(owner.userId, "s_owner_dash"), { kind: "dashboard", term: "各渠道周对比", wished: true }, now);
  const it = mine(await D.listDecisions(owner, { now })).find((x) => x.id.startsWith("suggestion:") && decisionTextRaw(x.title).includes("看板"))!;
  assert.ok(it);
  assert.ok(!it.actions.some((a) => a.id === "fill"), "测试环境没开应用发布：不放做不了的按钮");
  assert.equal(it.recommendation!.actionId, "as_report");
  assert.match(decisionTextRaw(it.recommendation!.source), /做不了看板|应用名额/);
  assert.deepEqual(it.link, { name: "chat", sessionId: "s_owner_dash" }, "所有者自己的会话：给链接");
  assert.equal(decisionTextRaw(it.blocker), "你说过想要");
});

test("同时最多 3 条", async () => {
  for (const term of ["A 技能", "B 技能", "C 技能", "D 技能"]) await S.recordSuggestion(hit(owner.userId), { kind: "skill", term, wished: true }, now);
  assert.equal(mine(await D.listDecisions(owner, { now })).length, 3);
});
