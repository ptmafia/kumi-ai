// 个人记忆的规则（shared/personal-memory.ts，设计 docs/superpowers/specs/2026-10-12-personal-memory-design.md §4）：
// 哪些内容不记（密钥、个人信息、业务数字、一次性请求、别人的个人信息）、去重相似度、关键词切分、注入时的裁剪。纯函数，不碰库。
import test from "node:test";
import assert from "node:assert/strict";
import {
  MEMORY_CATEGORIES,
  memoryRejectReason,
  memorySimilarity,
  normalizeCategory,
  pickForPrompt,
  queryTokens,
  scoreText,
  topicShifted,
} from "../shared/personal-memory.ts";

test("类别：五类，认得中英文别名，认不出归「其他」", () => {
  assert.deepEqual([...MEMORY_CATEGORIES], ["role", "project", "preference", "routine", "other"]);
  assert.equal(normalizeCategory("preference"), "preference");
  assert.equal(normalizeCategory("偏好"), "preference");
  assert.equal(normalizeCategory("角色"), "role");
  assert.equal(normalizeCategory("常做的事"), "routine");
  assert.equal(normalizeCategory("workflow"), "routine");
  assert.equal(normalizeCategory("???"), "other");
});

test("正常的偏好与角色可以记", () => {
  for (const ok of ["用户负责小红书和抖音的投放", "用户的周报喜欢用表格，先给结论", "The user prefers tables in weekly reports", "用户在做 2026 年双十一的活动复盘项目"]) assert.equal(memoryRejectReason(ok), null, ok);
});

test("像密钥、Token、密码的不记", () => {
  for (const bad of [
    "用户的 API Key 是 sk-abcdefghijklmnop1234",
    "token: ghp_ABCDEFGHIJKLMNOPQRSTUVWX12345",
    "用户的数据库密码是 hunter2hunter2",
    "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abcdefgh",
    "password = P@ssw0rd!",
    "AKIAIOSFODNN7EXAMPLE 是用户的访问密钥",
  ])
    assert.equal(memoryRejectReason(bad), "secret", bad);
});

test("个人信息（邮箱、手机号、证件号、银行卡）不记", () => {
  for (const bad of ["用户的邮箱是 alice@example.com", "用户手机 13812345678", "身份证号 11010519491231002X", "卡号 6222021234567890123"]) assert.equal(memoryRejectReason(bad), "pii", bad);
});

test("别人的个人信息不记", () => {
  for (const bad of ["用户的老板的生日是 5 月", "同事小王的手机号要保密", "她的住址在上海", "The user's manager's home address is downtown"]) assert.equal(memoryRejectReason(bad), "others_pii", bad);
});

test("本体里会变的业务数字不记（以本体为准）", () => {
  for (const bad of ["上周小红书花费 32,000 元", "抖音 ROAS 是 3.2", "转化率 2.5%", "本月预算 ¥50000", "GMV 1.2 亿"]) assert.equal(memoryRejectReason(bad), "business_number", bad);
});

test("一次性的临时请求不记", () => {
  for (const bad of ["帮我写本周投放周报", "这次报告先发给老板", "今天下午三点前交", "Please draft this week's report"]) assert.equal(memoryRejectReason(bad), "one_off", bad);
});

test("空的、过长的不记", () => {
  assert.equal(memoryRejectReason("  "), "empty");
  assert.equal(memoryRejectReason("用户".repeat(400)), "too_long");
});

test("相似度：同一件事换个说法算重复，不同的事不算", () => {
  assert.ok(memorySimilarity("用户的周报喜欢用表格，先给结论", "周报喜欢用表格、先给结论") > 0.6);
  assert.ok(memorySimilarity("用户负责小红书和抖音的投放", "用户负责小红书、抖音投放") > 0.6);
  assert.ok(memorySimilarity("用户负责小红书和抖音的投放", "周报喜欢用表格") < 0.2);
  assert.equal(memorySimilarity("", "x"), 0);
});

test("关键词：中文切成词对、去掉虚词，英文按词；打分看命中几个", () => {
  const q = queryTokens("帮我写本周投放周报");
  assert.ok(q.includes("投放") && q.includes("周报"), q.join(","));
  assert.ok(!q.some((t) => t.includes("我")), "虚字不进关键词");
  assert.ok(queryTokens("Draft the weekly ROAS report").includes("weekly"));
  assert.ok(!queryTokens("Draft the weekly report").includes("the"));
  assert.ok(scoreText(q, "小红书和抖音投放的周报：先给结论，用表格") >= 2);
  assert.equal(scoreText(q, "整理客户名单"), 0);
});

test("话题变化：新一句与之前说的几乎没有共同关键词才算", () => {
  assert.equal(topicShifted("再把抖音的部分展开", ["帮我写本周小红书和抖音的投放周报"]), false);
  assert.equal(topicShifted("另外，帮我看看下个月招聘计划怎么排", ["帮我写本周小红书和抖音的投放周报"]), true);
  // 太短的一句（「好的」「继续」）不算换话题
  assert.equal(topicShifted("好的", ["帮我写本周投放周报"]), false);
});

test("注入裁剪：按类别优先级与新近度，超出字数的丢掉", () => {
  const t0 = 1_760_000_000_000;
  const items = [
    { id: "a", category: "other" as const, content: "其他".repeat(5), confirmedAt: t0 + 5 },
    { id: "b", category: "preference" as const, content: "偏好旧", confirmedAt: t0 },
    { id: "c", category: "preference" as const, content: "偏好新", confirmedAt: t0 + 9 },
    { id: "d", category: "role" as const, content: "角色", confirmedAt: t0 + 1 },
    { id: "e", category: "project" as const, content: "项目".repeat(50), confirmedAt: t0 + 2 },
  ];
  const all = pickForPrompt(items, { maxChars: 10_000, maxItems: 50 });
  assert.deepEqual(all.kept.map((x) => x.id), ["d", "c", "b", "e", "a"]);
  const cut = pickForPrompt(items, { maxChars: 30, maxItems: 50 });
  assert.deepEqual(cut.kept.map((x) => x.id), ["d", "c", "b", "a"]);
  assert.equal(cut.omitted, 1);
  assert.deepEqual(pickForPrompt(items, { maxChars: 10_000, maxItems: 2 }).kept.map((x) => x.id), ["d", "c"]);
});
