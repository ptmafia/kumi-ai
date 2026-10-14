// 不规范 / 旧形状的验证规则（真实数据：公共本体 v2 里模型写的 { condition, type: "exclusion" }、{ type: "note" }，以及缺 on 的）：
// 验证规则页签、类型页签的「相关验证规则」、补说明列表都不能崩，要写出能看懂的降级文案并给出交给构建助手修正的入口。
// 以前 constraintConsequence 对 message 为 undefined 调 .replace，整个本体页白屏成「页面出错了」。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ConstraintDef, OntologyDef } from "../shared/ontology/types.ts";
import {
  constraintConsequence,
  constraintProblem,
  constraintText,
  missingDescriptions,
  say,
  constraintFixPrefill,
  legacyGuidanceFixPrefill,
} from "../src/features/ontology/readable.ts";
import { ConstraintsTab } from "../src/features/ontology/tabs/ConstraintsTab.tsx";
import { upgradeDef } from "../shared/ontology/upgrade.ts";
import {
  Boundary,
  SectionBoundary,
  SectionFallback,
} from "../src/components/Boundary.tsx";

const dtc = JSON.parse(
  readFileSync(
    new URL("./fixtures/ontology/dtc-core.json", import.meta.url),
    "utf8",
  ),
) as OntologyDef;

/** 公共本体 v2（2026-10-11 02:42 发布）里的原样数据 */
const exclusion = {
  condition: "display_name in ('路人甲','小白测试号')",
  description:
    "「路人甲」「小白测试号」这类测试单不算进效果统计，避免把成本算歪。",
  name: "test_rows_excluded",
  on: "marketing_initiative",
  title: "测试单不算进效果",
  type: "exclusion",
} as unknown as ConstraintDef;
const note = {
  description: "对不上达人名单的合作保留在记录里。",
  name: "unmatched_kept",
  on: "marketing_initiative",
  title: "对不上达人的合作归到未关联",
  type: "note",
} as unknown as ConstraintDef;
const noOn = {
  name: "no_on_rule",
  check: "budget >= 0",
  severity: "error",
  message: "预算不能是负数",
} as unknown as ConstraintDef;
const target = {
  name: "t",
  target: "marketing_initiative",
  condition: "budget > 0",
  type: "exclusion",
} as unknown as ConstraintDef;
const bad = [exclusion, note, noOn, target];
const def: OntologyDef = { ...dtc, constraints: [...dtc.constraints, ...bad] };

test("constraintProblem：规范的验证规则没有问题；缺字段的列出缺什么（作用的类型 / 检查条件 / 违反时怎么处理 / 违反时的提示）", () => {
  for (const c of dtc.constraints)
    assert.equal(constraintProblem(c), null, c.name);
  assert.deepEqual(constraintProblem(exclusion)?.missing, [
    "check",
    "severity",
    "message",
  ]);
  assert.deepEqual(constraintProblem(noOn)?.missing, ["on"]);
  assert.deepEqual(constraintProblem(target)?.missing, [
    "on",
    "check",
    "severity",
    "message",
  ]);
  assert.equal(
    constraintProblem(noOn)!.text,
    "这条验证规则写法不完整：缺少作用的类型",
  );
  assert.equal(
    constraintProblem(note)!.text,
    "这条验证规则写法不完整：缺少检查条件、违反时怎么处理（拦下或提醒）、违反时的提示",
  );
});

test("constraintText / constraintConsequence 遇到旧形状不抛错，句子回退到说明 / 标题 / 名字", () => {
  for (const c of bad) {
    const x = constraintText(c, def, null);
    assert.equal(typeof x.sentence, "string", c.name);
    assert.ok(x.sentence.length > 0, c.name);
    assert.equal(x.fromExpr, false);
    assert.doesNotThrow(
      () => say(constraintConsequence(c, x.sentence)),
      c.name,
    );
  }
  // 写了标题（title）的优先用标题，再回退到说明
  assert.equal(constraintText(exclusion, def, null).sentence, "测试单不算进效果");
  assert.equal(
    constraintText({ ...exclusion, title: undefined } as unknown as ConstraintDef, def, null).sentence,
    exclusion.description,
  );
  // 什么名字都没有：和确认卡同一个说法
  assert.equal(constraintText({ type: "note" } as unknown as ConstraintDef, def, null).sentence, "（未命名验证规则）");
  assert.equal(constraintText(target, def, null).sentence, "t");
  // 缺 on 但表达式能翻：不带类型名乱拼，回退到提示语
  assert.equal(constraintText(noOn, def, null).sentence, "预算不能是负数");
  assert.equal(say(constraintConsequence(note, "x")), "违反时：还没写清楚");
});

test("missingDescriptions：旧形状的验证规则不崩，标题回退到名字", () => {
  const items = missingDescriptions({ ...dtc, constraints: [{ ...target }] });
  const it = items.find((x) => x.kind === "constraints");
  assert.equal(it?.title, "t");
});

test("交给构建助手修正的预填：带本体、验证规则名与缺什么", () => {
  const p = constraintFixPrefill("公共本体", "core", exclusion);
  assert.match(p, /公共本体/);
  assert.match(p, /测试单不算进效果（test_rows_excluded）/, "标题给人看、标识给构建助手找");
  assert.match(p, /缺少检查条件/);
});

test("验证规则页签渲染旧形状：不崩，写出降级文案与修正入口；规范的照常", () => {
  const html = renderToStaticMarkup(
    h(ConstraintsTab, {
      def,
      core: null,
      marks: {
        types: new Map(),
        links: new Map(),
        constraints: new Map(),
        guidance: new Map(),
        metrics: new Map(),
        measures: new Map(),
        actions: new Map(),
        properties: new Map(),
      },
      typeTitle: (n: string) => n,
      ontologyRef: "core",
      ontologyName: "公共本体",
      canEdit: true,
      published: true,
      onOpenObject: () => {},
    }),
  );
  assert.match(html, /这条验证规则写法不完整：缺少作用的类型/);
  assert.match(html, /data-ontology-constraint-problem="test_rows_excluded"/);
  assert.match(html, /交给 Kumi 修正/);
  assert.match(
    html,
    /一个营销活动最多包含 50 个广告活动/,
    "规范的验证规则照常翻成句子",
  );
  // 只读的人看到问题，但没有修正按钮
  const ro = renderToStaticMarkup(
    h(ConstraintsTab, {
      def: { ...dtc, constraints: [noOn] },
      core: null,
      marks: {
        types: new Map(),
        links: new Map(),
        constraints: new Map(),
        guidance: new Map(),
        metrics: new Map(),
        measures: new Map(),
        actions: new Map(),
        properties: new Map(),
      },
      typeTitle: (n: string) => n,
      ontologyRef: "core",
      ontologyName: "公共本体",
      canEdit: false,
      published: false,
      onOpenObject: () => {},
    }),
  );
  assert.match(ro, /这条验证规则写法不完整/);
  assert.doesNotMatch(ro, /交给 Kumi 修正/);
});

test("SectionBoundary：没出错时原样渲染；出错时只换成这一块的提示（错误信息 + 重试）", () => {
  const ok = renderToStaticMarkup(
    h(SectionBoundary, {
      source: "ontology:constraints",
      children: h("p", null, "内容"),
    }),
  );
  assert.equal(ok, "<p>内容</p>");
  // 服务端渲染不走错误边界：直接验证 Boundary 出错后的渲染与兜底内容
  const b = new Boundary({
    source: "x",
    fallback: (e: Error, reset: () => void) =>
      h(SectionFallback, { error: e, onRetry: reset }),
    children: null,
  });
  b.state = { resetKey: undefined, error: new Error("boom") };
  const html = renderToStaticMarkup(b.render() as never);
  assert.match(html, /role="alert"/);
  assert.match(html, /这部分内容显示不出来/);
  assert.match(html, /boom/);
  assert.match(html, /重试/);
});

test("本体详情页每个页签都套了 SectionBoundary（某一块出错不整页白屏）", () => {
  const src = readFileSync(
    new URL("../src/features/ontology/OntologyDetailPage.tsx", import.meta.url),
    "utf8",
  );
  for (const tab of [
    "overview",
    "types",
    "links",
    "constraints",
    "metrics",
    "actions",
    "objects",
  ])
    assert.match(
      src,
      new RegExp(`tab === "${tab}" && \\(?\\s*<SectionBoundary`),
      tab,
    );
});

const noMarks = () => ({
  types: new Map(),
  links: new Map(),
  constraints: new Map(),
  guidance: new Map(),
  metrics: new Map(),
  measures: new Map(),
  actions: new Map(),
  properties: new Map(),
});
const renderTab = (d: OntologyDef, canEdit = true) =>
  renderToStaticMarkup(
    h(ConstraintsTab, {
      def: d,
      core: null,
      marks: noMarks(),
      typeTitle: (n: string) => n,
      ontologyRef: "core",
      ontologyName: "公共本体",
      canEdit,
      published: false,
      onOpenObject: () => {},
    } as never),
  );

test("验证规则写了标题：句子用标题，翻出来的规则写在下面；没写标题照常翻成句子", () => {
  const base = dtc.constraints.find((x) => x.name === "max_campaigns")!;
  const titled = { ...base, title: "每个营销活动别挂太多广告" };
  const x = constraintText(titled, dtc, null);
  assert.equal(x.sentence, "每个营销活动别挂太多广告");
  assert.equal(x.rule, "一个营销活动最多包含 50 个广告活动");
  assert.equal(constraintText(base, dtc, null).sentence, "一个营销活动最多包含 50 个广告活动");
  const html = renderTab({ ...dtc, constraints: [titled] });
  assert.match(html, /每个营销活动别挂太多广告/);
  assert.match(html, /data-ontology-constraint-rule[^>]*>一个营销活动最多包含 50 个广告活动/);
});

test("服务端补全（upgradeDef）之后：补得全的验证规则不再显示写法不完整；补不全的成了 legacy 说明，标「旧写法，待处理」并给修正入口", () => {
  const up = upgradeDef(def);
  // 补全后的验证规则都是完整的
  for (const c of up.constraints) assert.equal(constraintProblem(c), null, c.name);
  const legacy = up.guidance.filter((g) => g.legacy);
  assert.ok(legacy.length >= 1, "至少一条补不全的转成 legacy 说明");
  const html = renderTab(up);
  assert.doesNotMatch(html, /这条验证规则写法不完整/);
  for (const g of legacy) {
    assert.match(html, new RegExp(`data-ontology-guidance-legacy="${g.name}"`));
    assert.match(html, new RegExp(`data-ontology-guidance-fix="${g.name}"`));
  }
  assert.match(html, /旧写法，待处理/);
  // 只读的人看到提示，没有修正按钮
  const ro = renderTab(up, false);
  assert.match(ro, /旧写法，待处理/);
  assert.doesNotMatch(ro, /data-ontology-guidance-fix/);
  // 预填写清是哪条、怎么处理
  const p = legacyGuidanceFixPrefill("公共本体", "core", legacy[0]);
  assert.match(p, /公共本体/);
  assert.match(p, new RegExp(legacy[0].name));
  assert.match(p, /度量的筛选条件/);
});

test("发布检查里就地同意个人信息：params 已换成标题时，同意按钮仍按路径里的类型名（R9-int：以前拿标题去同意，400「没有团队维护的类型「达人」」）", async () => {
  const { PiiConsentActions } = await import("../src/features/ontology/ConsentsPanel.tsx");
  const d: OntologyDef = {
    ...dtc,
    types: [
      ...dtc.types,
      { name: "influencer", title: "达人", kind: "entity", origin: "native", storage: "stored", primaryKey: ["handle"], properties: [{ name: "handle", title: "账号", type: "string" }, { name: "email", title: "邮箱", type: "email", pii: "contact" }] } as never,
    ],
  };
  const html = renderToStaticMarkup(
    h(PiiConsentActions, {
      problems: [{ code: "native_pii", severity: "error", path: "types.influencer.properties.email", message: "", params: { type: "达人", name: "邮箱" } }],
      ontologyRef: "core",
      ontologyTitle: "公共本体",
      def: d,
      isOwner: true,
      onGranted: () => {},
    } as never),
  );
  assert.match(html, /data-ontology-pii-consent-grant="influencer"/);
  assert.match(html, /「达人」要保存个人信息/);
});
