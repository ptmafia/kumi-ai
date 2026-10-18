// 走查 12 N15：公共本体「规则与指令」页上，旧验证规则写「测试单不算进效果统计」，页面说明却是「不会把数据排除出统计」。
// 实际行为：验证规则只在录入、导入时检查，度量没有筛选时测试单仍算进指标。按实际行为统一：
// - 页签上这类规则下写明「仍算进指标」，能编辑的人交给构建助手修正；
// - 保存时退回新写的这类规则（说明做不到），让构建助手改成度量筛选或改说法。三库都跑（DB 部分）。
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { baseDef } from "./helpers/ontology-changes.ts";
import { unbackedExclusionClaim } from "../shared/ontology/constraint-claims.ts";
import { ConstraintsTab } from "../src/features/ontology/tabs/ConstraintsTab.tsx";
import type { ConstraintDef, OntologyDef } from "../shared/ontology/types.ts";

/** 走查 12 公共本体里的两条旧规则（原文） */
const testRows: ConstraintDef = {
  name: "test_rows_excluded",
  on: "initiative",
  check: "!(name in ['路人甲','小白测试号'])",
  severity: "warn",
  description: "录入合作记录时，如果达人昵称是「路人甲」「小白测试号」这类测试号，会提醒你这条不算进效果统计，防止把成本算歪。",
  message: "「路人甲」「小白测试号」这类测试单不算进效果统计（单次互动成本、千次曝光成本、费用合计都不含），避免把成本算歪；它们仍留在合作记录里，需要时单独看。",
  // 本意是「不算进统计」：由写规则的模型声明（审计 #41），不按说明文字认
  excludeFromStats: true,
} as ConstraintDef;
const unmatchedKept: ConstraintDef = {
  name: "unmatched_kept",
  on: "initiative",
  check: "true",
  severity: "warn",
  description: "录入合作记录时，如果达人昵称在达人名单里找不到，会提醒你这条会归到「未关联」：按活动或整体汇总仍算，按达人拆的时候不出现。",
  message: "对不上达人名单的合作保留在记录里，按达人分组时不出现、归到「未关联」；按活动或整体汇总时仍算进去。",
} as ConstraintDef;

test("unbackedExclusionClaim：声明了 excludeFromStats、度量没有筛选时说法没落地；有带筛选的度量就算落地；没声明不按文字认", () => {
  const def = baseDef();
  assert.equal(unbackedExclusionClaim(testRows, def), true);
  assert.equal(unbackedExclusionClaim(unmatchedKept, def), false);
  const filtered = baseDef();
  filtered.measures[0] = { ...filtered.measures[0], filter: "!(name in ['路人甲','小白测试号'])" } as never;
  assert.equal(unbackedExclusionClaim(testRows, filtered), false);
  // 说明文字写着「不算进统计」、却没声明：不再按文字认（声明由模型负责，任何语言一样）
  assert.equal(unbackedExclusionClaim({ ...testRows, excludeFromStats: undefined }, def), false);
});

const marks = { types: new Map(), links: new Map(), constraints: new Map(), guidance: new Map(), metrics: new Map(), measures: new Map(), actions: new Map(), properties: new Map() };
const render = (def: OntologyDef, canEdit: boolean) =>
  renderToStaticMarkup(h(ConstraintsTab, { def, core: null, marks, typeTitle: (n: string) => n, ontologyRef: "core", ontologyName: "公共本体", canEdit, published: false, onOpenObject: () => {} } as never));

test("规则与指令页：标了「不算进统计」而度量没有筛选的规则下写明仍算进指标；页签说明不变", () => {
  const def = { ...baseDef(), constraints: [testRows, unmatchedKept] } as OntologyDef;
  const html = render(def, true);
  assert.match(html, /不会把数据排除出统计/);
  assert.match(html, /data-ontology-constraint-claim="test_rows_excluded"/);
  assert.match(html, /这些数据现在仍算进指标/);
  assert.doesNotMatch(html, /data-ontology-constraint-claim="unmatched_kept"/);
  assert.match(html, /data-ontology-constraint-claim-fix="test_rows_excluded"/);
  assert.doesNotMatch(render(def, false), /data-ontology-constraint-claim-fix/, "只读的人没有修正按钮");
});

// ── DB：保存时退回 ──

await setupTestDb("ontology-r12-constraint-claims");
after(teardownTestDb);
const { saveDraft, getOntology } = await import("../server/ontology/defs.ts");
const { planChangeSet } = await import("../server/ontology/change-set.ts");
const { ctx } = await seedWorkspace({ workspaceId: "ws_r12_claims", userId: "u_r12_claims", name: "S" });
const core0 = await getOntology(ctx, "core");
await saveDraft(ctx, "core", { definition: baseDef(), expectedDraftHash: core0.data.draftHash });

test("新写的验证规则标了「不算进统计」、度量没有筛选：退回；带上度量筛选一起提交就能保存", async () => {
  const bad = await planChangeSet(ctx, { changes: [{ op: "add", kind: "constraint", name: testRows.name, value: testRows }] });
  assert.equal(bad.ok, false);
  if (!bad.ok) {
    assert.match(bad.refusal, /不会把数据排除出统计/);
    assert.match(bad.refusal, /excludeFromStats/);
    assert.match(bad.refusal, /filter/);
  }
  const m = baseDef().measures[0];
  const good = await planChangeSet(ctx, {
    changes: [
      { op: "add", kind: "constraint", name: testRows.name, value: testRows },
      { op: "update", kind: "measure", name: m.name, value: { ...m, description: "预算加起来（不含测试单）", filter: "!(name in ['路人甲','小白测试号'])" } },
    ],
  });
  assert.ok(good.ok, good.ok ? "" : good.refusal);
  const plain = await planChangeSet(ctx, { changes: [{ op: "add", kind: "constraint", name: unmatchedKept.name, value: { ...unmatchedKept, check: "budget >= 0" } }] });
  assert.ok(plain.ok, plain.ok ? "" : plain.refusal);
});
