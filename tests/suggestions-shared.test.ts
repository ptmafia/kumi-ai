// 缺什么自己提（流 g，docs/superpowers/specs/2026-10-26-g-design.md §3）：门槛、排序的纯函数。
import test from "node:test";
import assert from "node:assert/strict";
import { isEligible, suggestionFacts, suggestionScore, suggestionTitle, SUGGEST_MAX_OPEN } from "../shared/suggestions.ts";
import { decisionTextRaw } from "../shared/decisions.ts";

const DAY = 86_400_000;
const now = 100 * DAY;

test("次数只数这一轮（since 之后）、最近 7 天；人数按最近 30 天去重", () => {
  const hits = [
    { userId: "a", at: now - 1 * DAY },
    { userId: "a", at: now - 2 * DAY },
    { userId: "b", at: now - 20 * DAY },
    { userId: "c", at: now - 40 * DAY },
    { userId: "d", at: now - 3 * DAY },
  ];
  assert.deepEqual(suggestionFacts(hits, now, 0), { week: 3, users: 3, total: 5 });
  assert.deepEqual(suggestionFacts(hits, now, now - 2.5 * DAY), { week: 2, users: 1, total: 2 }, "since 之前的不算");
});

test("门槛：这周第 2 次、或 2 个人、或有人明说想要；先不冷却中、不再提、正在补、补上了都不提", () => {
  const open = { status: "open", wishedBy: null, until: null } as const;
  assert.equal(isEligible(open, { week: 1, users: 1, total: 1 }, now), false);
  assert.equal(isEligible(open, { week: 2, users: 1, total: 2 }, now), true);
  assert.equal(isEligible(open, { week: 1, users: 2, total: 2 }, now), true);
  assert.equal(isEligible({ ...open, wishedBy: "u" }, { week: 1, users: 1, total: 1 }, now), true);
  assert.equal(isEligible({ ...open, status: "dismissed", until: now + DAY }, { week: 5, users: 5, total: 5 }, now), false);
  assert.equal(isEligible({ ...open, status: "muted" }, { week: 5, users: 5, total: 5 }, now), false);
  assert.equal(isEligible({ ...open, status: "building" }, { week: 5, users: 5, total: 5 }, now), false);
  assert.equal(isEligible({ ...open, status: "done" }, { week: 5, users: 5, total: 5 }, now), false);
  assert.equal(isEligible({ ...open, status: "failed" }, { week: 2, users: 1, total: 2 }, now), true, "没建成的回到清单，能再试");
  assert.equal(SUGGEST_MAX_OPEN, 3);
});

test("分数 40–60：次数 × 人数越多越靠前", () => {
  assert.equal(suggestionScore({ week: 1, users: 1, total: 1 }), 42);
  assert.equal(suggestionScore({ week: 3, users: 2, total: 3 }), 52);
  assert.equal(suggestionScore({ week: 30, users: 9, total: 30 }), 60);
});

test("标题按种类写，用户内容只进参数", () => {
  assert.equal(decisionTextRaw(suggestionTitle("connection", { platform: "google_ads", term: "Google Ads" })), "补上 Google Ads 数据");
  assert.equal(decisionTextRaw(suggestionTitle("dashboard", { term: "各渠道周对比" })), "做一个「各渠道周对比」看板");
  assert.equal(decisionTextRaw(suggestionTitle("report", { term: "各渠道周对比" })), "每周一把「各渠道周对比」发给你");
  assert.equal(decisionTextRaw(suggestionTitle("skill", { term: "周报整理" })), "把「周报整理」存成技能");
  assert.equal(decisionTextRaw(suggestionTitle("action", { integrationName: "Meta 广告", actionTitle: "调整日预算", term: "Meta 改预算" })), "让 Kumi 能在「Meta 广告」上调整日预算");
  assert.equal(decisionTextRaw(suggestionTitle("action", { term: "Meta 改预算" })), "让 Kumi 能做「Meta 改预算」");
});

test("浏览器的译文分块也带上建议补上的字典（src/lib/locale-en / locale-ja，走查发现界面上漏译）", async () => {
  const en = (await import("../src/lib/locale-en.ts")).default;
  const ja = (await import("../src/lib/locale-ja.ts")).default;
  assert.equal(en["补上 {platform} 数据"], "Add {platform} data");
  assert.equal(ja["补上 {platform} 数据"], "{platform} のデータを補う");
});
