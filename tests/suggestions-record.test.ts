// 缺什么自己提（流 g，设计 §3）：记与门槛——每次运行只算一次、这周第 2 次 / 2 个人 / 明说想要才提、同时最多 3 条、先不 30 天、
// 不再提、补上了不再记；认不出标准平台的连接不记；「学一下」的入口（proposeSuggestion）算明说想要。sqlite / pg 都跑。
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";

await setupTestDb("suggestions-record");
after(teardownTestDb);
const { repo } = await import("../server/db/data-source.ts");
const { Suggestions, SuggestionHits } = await import("../server/db/entities.ts");
const S = await import("../server/suggestions/service.ts");

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 9, 26, 3);
let runN = 0;
const at = (ws: string, userId: string, sessionId = "s_" + userId) => ({ workspaceId: ws, userId, sessionId, runId: `run_${++runN}` });

test("每次运行同一件事只算一次；同一人这周 1 次不提、第 2 次提；两个人各 1 次也提；明说想要一次就提", async () => {
  const ws = "ws_rec_1";
  const w = at(ws, "u1");
  const a = await S.recordSuggestion(w, { kind: "connection", term: "Google Ads", platform: "google_ads" }, T0);
  const b = await S.recordSuggestion(w, { kind: "connection", term: "google ads", platform: "google_ads" }, T0 + 1);
  assert.ok(a && b && a.id === b.id);
  assert.equal(await repo(SuggestionHits).countBy({ suggestionId: a!.id }), 1, "同一运行只算一次");
  assert.equal((await S.openSuggestions(ws, T0)).length, 0, "这周第 1 次不提");
  await S.recordSuggestion(at(ws, "u1"), { kind: "connection", term: "Google Ads", platform: "google_ads" }, T0 + DAY);
  const open = await S.openSuggestions(ws, T0 + DAY);
  assert.equal(open.length, 1);
  assert.deepEqual(open[0].facts, { week: 2, users: 1, total: 2 });

  const ws2 = "ws_rec_2";
  await S.recordSuggestion(at(ws2, "u1"), { kind: "dashboard", term: "各渠道周对比", need: "每周看各渠道花费与 ROAS" }, T0);
  await S.recordSuggestion(at(ws2, "u2"), { kind: "dashboard", term: "各渠道 周对比" }, T0 + 2 * DAY);
  const o2 = await S.openSuggestions(ws2, T0 + 2 * DAY);
  assert.equal(o2.length, 1, "两个人各 1 次也提（叫法规范化后同一件）");
  assert.equal(o2[0].detail.need, "每周看各渠道花费与 ROAS", "后来没写 need 时保留之前的");

  const ws3 = "ws_rec_3";
  await S.recordSuggestion(at(ws3, "u1"), { kind: "report", term: "各渠道周对比", wished: true }, T0);
  const o3 = await S.openSuggestions(ws3, T0);
  assert.equal(o3.length, 1);
  assert.equal(o3[0].row.wishedBy, "u1");
});

test("同时最多 3 条，按次数 × 人数排", async () => {
  const ws = "ws_rec_max";
  for (const [term, n] of [["A", 2], ["B", 5], ["C", 3], ["D", 4]] as const)
    for (let i = 0; i < n; i++) await S.recordSuggestion(at(ws, "u" + i), { kind: "skill", term }, T0 + i);
  const o = await S.openSuggestions(ws, T0 + 10);
  assert.deepEqual(
    o.map((x) => x.row.term),
    ["B", "D", "C"],
  );
});

test("先不：30 天内只累计、不提；过了 30 天再碰到从头算；不再提、补上了的不再记", async () => {
  const ws = "ws_rec_cool";
  const r = (await S.recordSuggestion(at(ws, "u1"), { kind: "skill", term: "周报整理", wished: true }, T0))!;
  await repo(Suggestions).update({ id: r.id }, { status: "dismissed", until: T0 + 30 * DAY });
  await S.recordSuggestion(at(ws, "u2"), { kind: "skill", term: "周报整理" }, T0 + DAY);
  assert.equal((await S.openSuggestions(ws, T0 + DAY)).length, 0, "冷却中不提");
  assert.equal((await repo(Suggestions).findOneByOrFail({ id: r.id })).status, "dismissed");
  await S.recordSuggestion(at(ws, "u3"), { kind: "skill", term: "周报整理" }, T0 + 31 * DAY);
  const row = await repo(Suggestions).findOneByOrFail({ id: r.id });
  assert.equal(row.status, "open");
  assert.equal(row.since, T0 + 31 * DAY);
  assert.equal(row.wishedBy, null, "从头算：之前的「想要」也清掉");
  assert.equal((await S.openSuggestions(ws, T0 + 31 * DAY)).length, 0, "从头算：只有 1 次 1 个人");

  await repo(Suggestions).update({ id: r.id }, { status: "muted" });
  assert.equal(await S.recordSuggestion(at(ws, "u4"), { kind: "skill", term: "周报整理" }, T0 + 32 * DAY), null);
  await repo(Suggestions).update({ id: r.id }, { status: "done" });
  assert.equal(await S.recordSuggestion(at(ws, "u4"), { kind: "skill", term: "周报整理" }, T0 + 32 * DAY), null);
});

test("正在补时再碰到：记一次（对话里写「正在补上」），不回到清单", async () => {
  const ws = "ws_rec_building";
  const r = (await S.recordSuggestion(at(ws, "u1"), { kind: "report", term: "周报", wished: true }, T0))!;
  await repo(Suggestions).update({ id: r.id }, { status: "building" });
  const again = await S.recordSuggestion(at(ws, "u2"), { kind: "report", term: "周报" }, T0 + 1);
  assert.equal(again?.status, "building");
  assert.equal((await S.openSuggestions(ws, T0 + 1)).length, 0);
});

test("连接只认有内置模板的平台；动作按集成 + 操作；叫法为空不记", async () => {
  assert.equal(S.standardPlatformOf("Google Ads"), "google_ads");
  assert.equal(S.standardPlatformOf("脸书"), "meta");
  assert.equal(S.standardPlatformOf("TikTok"), null);
  assert.equal(S.standardPlatformOf("Ptengine"), "ptengine");
  const ws = "ws_rec_v";
  assert.equal(await S.recordSuggestion(at(ws, "u1"), { kind: "connection", term: "TikTok" }, T0), null);
  const c = await S.recordSuggestion(at(ws, "u1"), { kind: "connection", term: "谷歌广告" }, T0);
  assert.ok(c, "按平台名认出 Google Ads");
  assert.equal((await repo(Suggestions).findOneByOrFail({ id: c!.id })).key, "google_ads");
  assert.equal(await S.recordSuggestion(at(ws, "u1"), { kind: "dashboard", term: "  " }, T0), null);
  const x = await S.recordSuggestion(at(ws, "u1"), { kind: "action", term: "Meta 改预算", platform: "meta", integrationId: "int_1", integrationName: "Meta 广告", actionTitle: "调整日预算" }, T0);
  assert.equal((await repo(Suggestions).findOneByOrFail({ id: x!.id })).key, "int_1:调整日预算");
});

test("「学一下」的入口：算明说想要（一次就提），记下出处", async () => {
  const ws = "ws_rec_learn";
  const r = await S.proposeSuggestion({ workspaceId: ws, userId: "u_learn", role: "member" }, { kind: "report", term: "毛利 ROAS 周报", need: "按毛利算 ROAS", via: { kind: "learn", title: "双 11 复盘会纪要", sessionId: "s_learn" } }, T0);
  assert.ok(r);
  assert.equal(r!.eligible, true);
  const o = await S.openSuggestions(ws, T0);
  assert.equal(o[0].detail.via?.title, "双 11 复盘会纪要");
});
