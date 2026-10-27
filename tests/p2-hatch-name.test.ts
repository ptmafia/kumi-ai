/**
 * p2 打磨 7：诞生记录标题前已经有环（名字的「头像」），名字开头 / 结尾的 emoji 不再紧挨着环重复一次。
 * 只去首尾的 emoji 与空格；全是 emoji 的名字照写（环心那时放 Kumi 标志，名字就是 emoji 本身）。
 */
import test from "node:test";
import assert from "node:assert/strict";

const { nameBesideRing } = await import("../src/features/hatch/model.ts");

test("名字旁边有环时：去掉首尾的 emoji 与空格", () => {
  assert.equal(nameBesideRing("🚀 增长小队"), "增长小队");
  assert.equal(nameBesideRing("Growth Squad 🚀"), "Growth Squad");
  assert.equal(nameBesideRing("👨‍👩‍👧 家族チーム"), "家族チーム");
  assert.equal(nameBesideRing("🇯🇵🔥 東京"), "東京");
  assert.equal(nameBesideRing("❤️ 小红"), "小红");
});

test("中间的 emoji、全是 emoji、没有 emoji：不动", () => {
  assert.equal(nameBesideRing("增长🚀小队"), "增长🚀小队");
  assert.equal(nameBesideRing("🚀🔥"), "🚀🔥");
  assert.equal(nameBesideRing("增长小队"), "增长小队");
  assert.equal(nameBesideRing("Team #1"), "Team #1");
});

test("诞生记录标题用它", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../src/features/onboarding/BirthCard.tsx", import.meta.url), "utf8");
  assert.match(src, /name: nameBesideRing\(birth\.name\)/);
});

test("设计复核 M7：诞生记录标题里数和单位不断开（手机上不写成「5 / 秒」）", async () => {
  const { keepNumberTogether } = await import("../src/features/hatch/model.ts");
  assert.equal(keepNumberTogether("增长小队 从 0 到 1 用了 5 秒"), "增长小队 从 0\u00a0到 1\u00a0用了 5\u00a0秒");
  const { readFileSync } = await import("node:fs");
  assert.match(readFileSync(new URL("../src/features/onboarding/BirthCard.tsx", import.meta.url), "utf8"), /keepNumberTogether\(/);
});
