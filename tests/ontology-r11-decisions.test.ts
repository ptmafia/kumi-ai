// 真实模型走查 11 严重 1（R11-C）：口径题把「本体暂时算不出这个数」的选项标成推荐，同一题问了 3 次。推荐项必须是算得出来的。
import test from "node:test";
import assert from "node:assert/strict";
import { decisionFormProblems } from "../shared/ontology/decisions.ts";
import type { FormSchema } from "../shared/schema-form.ts";

const form = (recommended: "all_level_members" | "active_members", allText: string, computable?: false): FormSchema =>
  ({
    type: "object",
    "x-kumi-step": 5,
    "x-kumi-accept-recommended": true,
    required: ["avg_order_basis"],
    properties: {
      avg_order_basis: {
        type: "string",
        title: "人均订单金额的分母用哪个",
        "x-kumi-kind": "metric",
        "x-kumi-reason": "按你说的：除以该等级在会员表里的全部人数",
        default: recommended,
        oneOf: [
          { const: "all_level_members", title: "除以该等级在会员表里的全部人数", description: allText, ...(computable === false ? { "x-kumi-computable": false } : {}), ...(recommended === "all_level_members" ? { "x-kumi-recommended": true } : {}) },
          { const: "active_members", title: "除以有积分流水的会员人数", description: "9 月：普通 ¥687、银卡 ¥967、金卡 ¥631", ...(recommended === "active_members" ? { "x-kumi-recommended": true } : {}) },
        ],
      },
    },
  }) as unknown as FormSchema;

test("推荐项声明了算不出来（x-kumi-computable: false）：退回，写明推荐要改到算得出的选项", () => {
  // 看声明，不看说明里写的「算不出」（WP10，审计 #69：只认中文字眼，「계산 불가」「can't compute yet」都漏）
  const p = decisionFormProblems(form("all_level_members", "按你说的算（普通 8、银卡 7、金卡 5）；本体暂时算不出这个数，我会把它做成会员表上的固定人数", false));
  const hit = p.find((x) => /声明了现在算不出来/.test(x.problem));
  assert.ok(hit, JSON.stringify(p));
  assert.match(hit!.fix, /preview_metric/);
});

test("算不出来的选项不推荐、照样列出并写明原因：通过；算得出（带试算数字）的推荐项照常通过", () => {
  assert.deepEqual(decisionFormProblems(form("active_members", "暂时做不到：分子和分母在不同的业务对象上，两者之间没有关系", false)), [], "声明了算不出来的选项不要求数字");
  assert.deepEqual(decisionFormProblems(form("all_level_members", "9 月：普通 ¥515.38、银卡 ¥690.71、金卡 ¥505")), []);
});

test("一般 4：预览里的会员号（M1014）不当成要核对的数，金额照核", async () => {
  const { shownNumbers } = await import("../shared/ontology/build/number-provenance.ts");
  assert.deepEqual(
    shownNumbers("9 月累计订单金额超过 1000 元的会员 6 位（M1014 ¥1,009、M1005 ¥2,068）；CNY1200").map((n) => n.text),
    ["1000", "¥1,009", "¥2,068", "CNY1200"],
  );
});
