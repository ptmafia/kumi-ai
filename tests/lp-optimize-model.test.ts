// 落地页「优化」页签的纯函数（src/features/landing-pages/optimize/model.ts）：发布页状态条上「这页正在优化」的小标签；
// 以及 A/B 测试小节只补说它自己的前提（src/features/abtests/model.ts abOnlyPrereq），接上 Ptengine 的三步在页签顶部的共享卡里说。
import test from "node:test";
import assert from "node:assert/strict";
import { AB_PREREQ_CODES } from "../shared/abtests/api.ts";
import { AB_TEST_STATUSES } from "../shared/abtests/schema.ts";
import { abOnlyPrereq } from "../src/features/abtests/model.ts";
import { optimizeBadges } from "../src/features/landing-pages/optimize/model.ts";

test("optimizeBadges：A/B 测试在跑（发布中 / 测试中 / 推全中）才有标签；草稿与已结束的不算", () => {
  const label = (s: (typeof AB_TEST_STATUSES)[number]) => optimizeBadges({ abStatus: s, onsiteLive: 0 }).map((b) => b.label);
  assert.deepEqual(label("running"), ["A/B 测试中"]);
  assert.deepEqual(label("publishing"), ["A/B 测试发布中"]);
  assert.deepEqual(label("promoting"), ["A/B 测试推全中"]);
  for (const s of ["draft", "promoted", "kept", "stopped"] as const) assert.deepEqual(label(s), [], s);
  assert.deepEqual(optimizeBadges({ abStatus: null, onsiteLive: 0 }), []);
});

test("optimizeBadges：站内触达有在投的写条数；两样都有时 A/B 在前", () => {
  assert.deepEqual(optimizeBadges({ abStatus: null, onsiteLive: 2 }), [{ key: "onsite", label: "站内触达 2 条在投" }]);
  assert.deepEqual(
    optimizeBadges({ abStatus: "running", onsiteLive: 1 }).map((b) => b.key),
    ["abtest", "onsite"],
  );
});

test("abOnlyPrereq：只有套餐、新版分析这些 A/B 测试自己的前提；接上 Ptengine 的三步（域名、档案、登记、重新连接）不算", () => {
  const own = AB_PREREQ_CODES.filter((c) => abOnlyPrereq(c));
  assert.deepEqual(own, ["abtest_plan_excludes_ab", "abtest_plan_unchecked", "abtest_profile_cannot_publish"]);
  assert.equal(abOnlyPrereq(null), false);
});
