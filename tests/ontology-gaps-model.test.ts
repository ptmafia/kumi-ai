// 改进建议的纯函数（本体 P1 E1）：依据句子三语、评判模型回答的解析（只认五种、字段按种类、触发词截断）、处理结果的读取、
// 待处理并进检查变化的待处理、评审卡的依据一行、交给助手的预填。
import test from "node:test";
import assert from "node:assert/strict";
import { gapEvidenceText, gapReportOf, gapEvidenceOf, parseGapProposal, GAP_TEXT } from "../shared/ontology/gaps.ts";
import { pendingDriftItems } from "../shared/ontology/drift.ts";
import { noteText } from "../shared/ontology/build/profile.ts";
import { emptyDef } from "../shared/ontology/types.ts";

test("依据句子：五种、三语，叫法原样", () => {
  const g = { term: "复购", count: 4, users: 3 };
  assert.equal(gapEvidenceText({ ...g, kind: "resolve_none" }, "zh"), "最近 30 天有 4 次问到「复购」没找到 · 3 个人");
  assert.equal(gapEvidenceText({ ...g, kind: "resolve_none" }, "en"), 'Asked about "复购" 4 times in the last 30 days with no match · 3 people');
  assert.equal(gapEvidenceText({ ...g, kind: "resolve_none" }, "ja"), "過去 30 日間に「复购」が見つからなかったことが 4 回 · 3 人");
  for (const kind of ["resolve_partial", "metric_missing", "correction", "asked"] as const)
    for (const l of ["zh", "en", "ja"] as const) {
      const s = gapEvidenceText({ ...g, kind }, l);
      assert.ok(s.includes("4") && s.includes("3") && !s.includes("{"), `${kind} ${l}: ${s}`);
    }
});

test("评判模型的回答：只认五种，字段不全的返回 null；触发词去重截断", () => {
  assert.deepEqual(parseGapProposal({ kind: "synonym", targetRef: "metric", targetName: "roas", reason: "r" }), { kind: "synonym", target: { ref: "metric", name: "roas" }, reason: "r" });
  assert.deepEqual(parseGapProposal({ kind: "synonym", targetRef: "property", targetName: "status", targetType: "campaign", reason: "r" }), { kind: "synonym", target: { ref: "property", name: "status", type: "campaign" }, reason: "r" });
  assert.equal(parseGapProposal({ kind: "synonym", targetRef: "property", targetName: "status" }), null, "属性要带类型");
  assert.equal(parseGapProposal({ kind: "synonym", targetRef: "table", targetName: "x" }), null);
  assert.deepEqual(parseGapProposal({ kind: "alias", objectId: "o1", objectType: "campaign" }), { kind: "alias", objectId: "o1", type: "campaign", reason: "" });
  assert.equal(parseGapProposal({ kind: "alias", objectId: "o1" }), null);
  const g = parseGapProposal({ kind: "guidance", text: "净额扣掉退款", triggers: ["净额", "净额", "一个非常非常非常非常非常非常长的触发词超过二十个字", "a", "b", "c", "d", "e", "f", "g", "h"] });
  assert.equal(g?.kind, "guidance");
  assert.equal((g as { triggers: string[] }).triggers.length, 8);
  assert.ok((g as { triggers: string[] }).triggers.every((t) => t.length <= 20));
  assert.equal(parseGapProposal({ kind: "guidance", text: " " }), null);
  assert.deepEqual(parseGapProposal({ kind: "metric", need: "缺复购率" }), { kind: "metric", need: "缺复购率", reason: "" });
  assert.equal(parseGapProposal({ kind: "metric" }), null);
  assert.deepEqual(parseGapProposal({ kind: "none", reason: "不相关" }), { kind: "none", reason: "不相关" });
  assert.equal(parseGapProposal({ kind: "rename" }), null);
  assert.equal(parseGapProposal("synonym"), null);
});

test("处理结果并进待处理：不带变更的一直算；带变更的草稿里还有才算；评审卡依据按变更 id 读", () => {
  const def = emptyDef();
  const build = {
    gaps: {
      report: {
        at: 1,
        items: [
          { id: "gap:a", kind: "usage_gap", status: "pending", gap: "g1", text: { message: GAP_TEXT.metricPending, params: { term: "复购率", need: "缺", days: 30, count: 5, users: 3 } }, next: { kind: "assistant" } },
          { id: "gap:b", kind: "usage_gap", status: "pending", gap: "g2", changes: ["c_gone"], text: { message: GAP_TEXT.guidancePending, params: {} } },
          { id: "gap:c", kind: "usage_alias", status: "applied", alias: "alias_1", text: { message: GAP_TEXT.aliasApplied, params: {} } },
        ],
      },
      evidence: { c1: { hash: "h", usage: { gapId: "g1", kind: "resolve_none", term: "复购", count: 4, users: 3, lastSeenAt: 1 } }, bad: { hash: 1 } },
    },
  };
  const draft = { ...def, build };
  assert.equal(gapReportOf(build)!.items.length, 3);
  assert.deepEqual(Object.keys(gapEvidenceOf(build)), ["c1"]);
  assert.deepEqual(pendingDriftItems({ draft, published: def }).map((i) => i.id), ["gap:a"]);
  assert.equal(noteText(pendingDriftItems({ draft, published: def })[0].text, "zh"), "还没有「复购率」这个指标：缺（最近 30 天问到 5 次 · 3 个人）");
  assert.equal(gapReportOf({}), null);
});
