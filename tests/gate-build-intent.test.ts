import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const KINDS = ["ontology", "app", "integration", "mcp", "skill", "agent"];
/** D06–D08 三语样本按前五种搭建均衡；新建 Agent（2026-10-14 加）单独是 D15 */
const BALANCED = KINDS.filter((k) => k !== "agent");
const ROLES = ["owner", "editor", "member", "viewer"];
const set = JSON.parse(readFileSync(new URL("../server/evals/golden/gate-build-intent.json", import.meta.url), "utf8"));

test("gate-build-intent：id 唯一、字段合法", () => {
  assert.equal(set.id, "gate-build-intent");
  const ids = set.cases.map((c: { id: string }) => c.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const c of set.cases) {
    assert.ok(/^D(0[1-8]|1[235])$/.test(c.gateId), c.id);
    assert.ok(typeof c.input === "string" && c.input.trim(), c.id);
    assert.ok(ROLES.includes(c.asUser), c.id);
    const e = c.expect;
    if ("buildKind" in e) assert.ok(e.buildKind === null || KINDS.includes(e.buildKind), c.id);
    if ("buildOrAsk" in e) assert.ok(KINDS.includes(e.buildOrAsk), c.id);
  }
});

test("gate-build-intent：三语样本各 30 句，显式 / 模糊 / 反例各 10 句，kind 大致均衡", () => {
  const map = { D06: "explicit", D07: "vague", D08: "negative" } as const;
  for (const loc of ["zh", "en", "ja"]) {
    for (const [gate, sample] of Object.entries(map)) {
      const rows = set.cases.filter((c: { gateId: string; locale: string }) => c.gateId === gate && c.locale === loc);
      assert.equal(rows.length, 10, `${gate}/${loc}`);
      for (const r of rows) {
        assert.equal(r.sample, sample, r.id);
        assert.equal(r.asUser, "owner", r.id);
        assert.equal(r.stopAfter, "start_build", r.id);
      }
      if (sample === "negative") assert.ok(rows.every((r: { expect: { buildKind: unknown } }) => r.expect.buildKind === null));
      else {
        const kinds = rows.map((r: { expect: Record<string, string> }) => r.expect.buildKind ?? r.expect.buildOrAsk);
        for (const k of BALANCED) assert.ok(kinds.filter((x: string) => x === k).length >= 1, `${gate}/${loc} 缺 ${k}`);
      }
    }
  }
});

test("gate-build-intent：具体题各至少 3 道，约 20% 留出", () => {
  for (const g of ["D01", "D02", "D03", "D04", "D05", "D12", "D13", "D15"]) {
    assert.ok(set.cases.filter((c: { gateId: string }) => c.gateId === g).length >= 3, g);
  }
  const d05 = set.cases.filter((c: { gateId: string }) => c.gateId === "D05");
  assert.ok(d05.some((c: { asUser: string }) => c.asUser === "owner") && d05.some((c: { asUser: string }) => c.asUser === "member"));
  assert.ok(set.cases.filter((c: { gateId: string }) => c.gateId === "D04").every((c: { before?: unknown[] }) => c.before?.length));
  assert.ok(set.cases.filter((c: { gateId: string }) => c.gateId === "D13").every((c: { then?: unknown[] }) => c.then?.length));
  assert.ok(set.cases.filter((c: { gateId: string }) => c.gateId === "D12").every((c: { asUser: string; expect: { buildKind: unknown } }) => c.asUser === "viewer" && c.expect.buildKind === null));
  const ratio = set.cases.filter((c: { holdout?: boolean }) => c.holdout).length / set.cases.length;
  assert.ok(ratio > 0.15 && ratio < 0.3, String(ratio));
});
