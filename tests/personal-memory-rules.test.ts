// 个人记忆的规则（shared/personal-memory.ts，设计 docs/superpowers/specs/2026-10-12-personal-memory-design.md §4）：
// 哪些内容不记（格式规则：密钥、个人信息；声明的 flags：密码、别人的个人信息、业务数字、一次性请求）、去重相似度、关键词切分、注入时的裁剪。纯函数，不碰库。
import test from "node:test";
import assert from "node:assert/strict";
import {
  MEMORY_CATEGORIES,
  NO_MEMORY_FLAGS,
  memoryRejectReason,
  memorySimilarity,
  normalizeCategory,
  pickForPrompt,
  queryTokens,
  rankHistory,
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

test("格式像密钥、Token 的不记（与语言无关的格式规则，谁写的都查）", () => {
  for (const bad of [
    "用户的 API Key 是 sk-abcdefghijklmnop1234",
    "token: ghp_ABCDEFGHIJKLMNOPQRSTUVWX12345",
    "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abcdefgh",
    "AKIAIOSFODNN7EXAMPLE 是用户的访问密钥",
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig",
  ])
    assert.equal(memoryRejectReason(bad), "secret", bad);
});

test("格式像个人信息的（邮箱、电话、证件号、银行卡）不记", () => {
  for (const bad of ["用户的邮箱是 alice@example.com", "用户手机 13812345678", "身份证号 11010519491231002X", "卡号 6222021234567890123", "Su número es +34 612 345 678"]) assert.equal(memoryRejectReason(bad), "pii", bad);
});

test("要理解意思的（密码、别人的隐私、业务数字、一次性请求）按写入时声明的 flags 拦，不再按词认", () => {
  const flags = (k: string) => ({ secret: false, others_pii: false, business_number: false, one_off: false, [k]: true });
  for (const [text, k] of [
    ["用户的数据库密码是 hunter2hunter2", "secret"],
    ["el token es xyz123", "secret"],
    ["同事小王的手机号要保密", "others_pii"],
    ["Telefonnummer seines Chefs", "others_pii"],
    ["上周小红书花费 32,000 元", "business_number"],
    ["El ROAS objetivo es 3", "business_number"],
    ["帮我写本周投放周报", "one_off"],
    ["Hoy quiere el informe en PDF", "one_off"],
  ] as const) {
    assert.equal(memoryRejectReason(text, { agentWritten: true, flags: flags(k) }), k, text);
    assert.equal(memoryRejectReason(text, { agentWritten: true, flags: NO_MEMORY_FLAGS }), null, `声明都为否时不按词猜：${text}`);
  }
  // 别人的电话（声明 others_pii）优先于格式规则的 pii
  assert.equal(memoryRejectReason("老板的手机 13812345678", { flags: flags("others_pii") }), "others_pii");
  // 定义里带数字的不再被当成业务数字（「高价值会员指上个月消费超过 1000 元的会员」）
  assert.equal(memoryRejectReason("「高价值会员」指上个月消费超过 1000 元的会员", { agentWritten: true, flags: NO_MEMORY_FLAGS }), null);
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

test("检索词：按整词切（中文按词典、英文按词），单字不当检索词；排序看对上几个整词", () => {
  const q = queryTokens("帮我写本周投放周报");
  assert.ok(q.includes("投放") && q.includes("周报"), q.join(","));
  assert.ok(!q.some((t) => t.includes("我")), "单字不进检索词");
  assert.ok(queryTokens("Draft the weekly ROAS report").includes("weekly"));
  const r = rankHistory("帮我写本周投放周报", [{ id: "a", text: "整理客户名单" }, { id: "b", text: "小红书和抖音投放的周报：先给结论，用表格" }]);
  assert.deepEqual(r.map((h) => h.id), ["b", "a"]);
  assert.ok(r[0].matched.length >= 2 && r[1].matched.length === 0);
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
