/**
 * 场景里的分组规则（走查 10/14 第 5 条：场景里 save_ontology 提交 groupingRule，连续 5 次「找不到关系「spend_campaign」」，随后转去改公共本体）：
 *   - 结构校验：分组规则只在公共本体里生效，场景里一律给明确的说明与改法（用分群）；用到的关系在公共本体里时说清
 *     是按编号自动对应 / 不在这个场景里，不报「找不到关系」；
 *   - 工具层（save_ontology 的变更计划）：场景里提交分组规则直接退回，写明改用分群的写法，并要求不要换成改公共本体的写法绕过。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { validateDef } from "../shared/ontology/validate.ts";
import { translate } from "../shared/i18n/index.ts";
import { coreDef, scenarioDef } from "./helpers/ontology-defs.ts";
import { scenarioGroupingRefusal } from "../server/ontology/change-set.ts";

const withRule = (link: string) => ({
  ...scenarioDef(),
  groupingRules: [
    {
      name: "by_goal",
      title: "按投放目的归类",
      link,
      target: { type: "campaign", key: "sales" },
      match: { property: "name", where: "contains(name, '销量-合创')" },
    },
  ],
});
const issuesOf = (link: string) =>
  validateDef(withRule(link) as never, {
    layer: "scenario",
    slug: "big_promo",
    core: coreDef(),
  });

test("场景里的分组规则：关系在公共本体里、按编号自动对应 → 说清是外键，不报「找不到」，改用分群", () => {
  const issues = issuesOf("spend_campaign");
  assert.ok(
    !issues.some((i) => i.code === "unknown_link"),
    JSON.stringify(issues),
  );
  const g = issues.find((i) => i.code === "grouping_scenario");
  assert.ok(g, JSON.stringify(issues));
  assert.equal(g!.severity, "error");
  const text = translate("zh", g!.message, g!.params);
  assert.match(text, /按投放目的归类/);
  assert.match(text, /公共本体里/);
  assert.match(text, /按编号自动对应/);
  assert.match(text, /分群/);
  // en / ja 都有译文
  assert.notEqual(translate("en", g!.message, g!.params), text);
  assert.notEqual(translate("ja", g!.message, g!.params), text);
});

test("场景里的分组规则：关系在公共本体里、是手动关联 → 说「不在这个场景里」；场景自己的关系、找不到的关系也一样不能用", () => {
  const manual = issuesOf("initiative_campaigns").find(
    (i) => i.code === "grouping_scenario",
  );
  assert.match(
    translate("zh", manual!.message, manual!.params),
    /不在这个场景里/,
  );
  for (const link of ["target_campaigns", "nope"]) {
    const issues = issuesOf(link);
    assert.ok(!issues.some((i) => i.code === "unknown_link"), link);
    assert.match(
      translate(
        "zh",
        issues.find((i) => i.code === "grouping_scenario")!.message,
        {},
      ),
      /只在公共本体里生效.*分群/,
    );
  }
});

test("公共本体里的分组规则照旧校验（找不到关系、要用手动关联）", () => {
  const d = coreDef();
  assert.ok(
    !validateDef(d, { layer: "core", slug: "core" }).some(
      (i) => i.code === "grouping_scenario" || i.code === "unknown_link",
    ),
  );
  const bad = validateDef(
    { ...d, groupingRules: [{ ...d.groupingRules![0], link: "nope" }] },
    { layer: "core", slug: "core" },
  );
  assert.ok(bad.some((i) => i.code === "unknown_link"));
});

test("工具层退回说明：说清外键 / 改用分群的写法 / 不要转去改公共本体", () => {
  const text = scenarioGroupingRefusal(
    [
      {
        kind: "groupingRule",
        op: "add",
        name: "by_goal",
        value: { title: "按投放目的归类", link: "spend_campaign" },
      } as never,
    ],
    coreDef(),
  );
  assert.match(text, /场景里不能存分组规则「按投放目的归类」/);
  assert.match(
    text,
    /关系「.+」在公共本体里，是按编号自动对应的（外键），不是手动关联/,
  );
  assert.doesNotMatch(text, /找不到关系/);
  assert.match(text, /"kind": "segment"/);
  assert.match(text, /contains\(name, '销量-合创'\)/);
  assert.match(text, /不要换成改公共本体的写法绕过/);
  assert.match(text, /选择题/);
});
