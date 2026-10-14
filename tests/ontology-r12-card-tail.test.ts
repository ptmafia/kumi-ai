// 走查 12 N4（卡头卡尾）：场景里改的全是公共本体时，卡头写「改的是公共本体」，卡尾却写「写进本体「场景」的草稿」；
// 负责人卡（propose_ontology_changes）同样矛盾。卡尾要和拆分一致。
import test from "node:test";
import assert from "node:assert/strict";
import { summarizeApproval } from "../src/features/conversation/approvalSummary.ts";
import type { PreviewView } from "../shared/cards/types.ts";

const item = { id: "x", hash: "h", op: "update", kind: "metric", section: "metric", name: "cost_per_visitor", title: "单客成本", classification: "review", mustReview: true, rows: [] };
const view = (groups: unknown[], split: unknown): PreviewView =>
  ({ component: "ontology_changes", data: { ontologyId: "o1", ontologyName: "走查 12 · 门店活动", layer: "scenario", target: "store_event_12", groups, counts: { total: 1, mustReview: 1, autoApply: 0, owner: 0, blocking: 0, reviewed: 0, rejected: 0 }, ...(split ? { split } : {}) }, impact: [], editable: [], schema: {}, fields: {}, warnings: [] }) as unknown as PreviewView;
const split = { coreId: "c1", coreName: "公共本体", groups: [{ section: "metric", items: [item] }] };

test("全部拆进公共本体：卡尾写公共本体，不写场景草稿", () => {
  const s = summarizeApproval("save_ontology", {}, [], view([], split))!;
  assert.match(s.title, /公共本体/);
  assert.doesNotMatch(s.title, /门店活动/);
  const p = summarizeApproval("propose_ontology_changes", {}, [], view([], split))!;
  assert.match(p.title, /公共本体/);
  assert.doesNotMatch(p.title, /门店活动/);
});

test("场景和公共本体都有：卡尾两边都写", () => {
  const s = summarizeApproval("save_ontology", {}, [], view([{ section: "metric", items: [{ ...item, name: "roi" }] }], split))!;
  assert.match(s.title, /门店活动/);
  assert.match(s.title, /公共本体/);
});

test("公共本体有自己的名字：卡尾写「公共本体「名字」」", () => {
  const s = summarizeApproval("save_ontology", {}, [], view([], { ...split, coreName: "集团主数据" }))!;
  assert.match(s.title, /公共本体「集团主数据」/);
});

test("没有拆分：照旧写场景", () => {
  const s = summarizeApproval("save_ontology", {}, [], view([{ section: "metric", items: [item] }], null))!;
  assert.match(s.title, /写进本体「走查 12 · 门店活动」的草稿/);
});

test("稳定性 S3：改公共本体、工作空间里有场景时，卡尾先写「改公共本体（会影响所有场景）」，原来的说法放进说明；没有场景时照旧", () => {
  const core = (affectsScenarios?: number) =>
    ({ component: "ontology_changes", data: { ontologyId: "c1", ontologyName: "公共本体", layer: "core", target: "core", groups: [{ section: "metric", items: [item] }], counts: { total: 1, mustReview: 1, autoApply: 0, owner: 0, blocking: 0, reviewed: 0, rejected: 0 }, ...(affectsScenarios ? { affectsScenarios } : {}) }, impact: [], editable: [], schema: {}, fields: {}, warnings: [] }) as unknown as PreviewView;
  const s = summarizeApproval("save_ontology", {}, [], core(3))!;
  assert.equal(s.title, "改公共本体（会影响所有场景）");
  assert.match(s.facts.join("\n"), /写进本体「公共本体」的草稿/);
  const none = summarizeApproval("save_ontology", {}, [], core())!;
  assert.match(none.title, /写进本体「公共本体」的草稿/, "不该变：没有场景时照旧");
  const scen = summarizeApproval("save_ontology", {}, [], view([{ section: "metric", items: [item] }], null))!;
  assert.doesNotMatch(scen.title, /会影响所有场景/, "不该变：场景的卡不写");
});
