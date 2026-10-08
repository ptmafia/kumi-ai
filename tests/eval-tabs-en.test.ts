/** 走查 K-47：英文评估页的页签单复数一致（Quality overview / Eval runs / Eval sets）。 */
import test from "node:test";
import assert from "node:assert/strict";
import { translate } from "../shared/i18n/index.ts";
import { EVAL_TAB_SOURCE } from "../src/features/evals/tabs.ts";

test("评估页签的英文：任务、评估集都是复数", () => {
  assert.deepEqual(
    Object.values(EVAL_TAB_SOURCE).map((k) => translate("en", k)),
    ["Quality overview", "Eval runs", "Eval sets"],
  );
  assert.equal(translate("ja", EVAL_TAB_SOURCE.sets), "評価セット");
});
