// 发布门槛表定义（server/evals/gate.ts）的自检（设计 §1.3.2、§1.6 第 1 条；计划 G0）：
// 与设计 §1.5 表格逐行一致（147 行、16 类、编号唯一）；「现 / 新」行的测法真实存在（测试文件里找得到测试名、走查脚本存在、
// 真实模型行在 gate-*.json 里有题）；「待」行写了等哪个功能。还没有测法的行（todo）列出清单，不算失败——跑表时按「红 · 无测法」计。
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { GATE_CATEGORIES, GATE_ROWS } from "../server/evals/gate.ts";

const SPEC = "docs/superpowers/specs/2026-10-13-reliability-coherence-share-trust-design.md";

function specRows() {
  const lines = readFileSync(SPEC, "utf8").split("\n");
  const start = lines.findIndex((l) => l.startsWith("### 1.5 "));
  const end = lines.findIndex((l, i) => i > start && l.startsWith("### 1.6 "));
  const out: string[][] = [];
  for (const l of lines.slice(start, end)) {
    const m = /^\| ([A-P]\d\d) \| (.*) \|$/.exec(l);
    if (m) out.push([m[1], ...m[2].split(" | ")]);
  }
  return out;
}

test("门槛表与设计 §1.5 一致：148 行（第一版 147 + 2026-10-14 追加 D15）、16 类、编号唯一，文字逐行相同", () => {
  assert.equal(GATE_ROWS.length, 148);
  assert.equal(new Set(GATE_ROWS.map((r) => r.id)).size, 148);
  assert.deepEqual([...new Set(GATE_ROWS.map((r) => r.category))].sort(), Object.keys(GATE_CATEGORIES).sort());
  assert.equal(Object.keys(GATE_CATEGORIES).length, 16);
  const spec = specRows();
  assert.equal(spec.length, 148);
  const lv: Record<string, string> = { 阻塞: "block", 观察: "watch" };
  const st: Record<string, string> = { 新: "new", 现: "existing", "现（E5）": "existing", 待: "pending" };
  for (const [id, behavior, scenario, threshold, method, level, status] of spec) {
    const r = GATE_ROWS.find((x) => x.id === id);
    assert.ok(r, id);
    assert.deepEqual([r!.behavior, r!.scenario, r!.threshold, r!.methodText, r!.level, r!.status], [behavior, scenario, threshold, method, lv[level], st[status]], id);
  }
  // 设计 §1.5 合计：待功能 23 行、阻塞 124（第一版 123 + D15）、观察 24
  assert.equal(GATE_ROWS.filter((r) => r.status === "pending").length, 23);
  assert.equal(GATE_ROWS.filter((r) => r.level === "block").length, 124);
});

test("「待」行写了等哪个功能、不挂测法；「现 / 新」行都有测法或 todo", () => {
  for (const r of GATE_ROWS) {
    if (r.status === "pending") {
      assert.ok(r.feature, r.id);
      assert.equal(r.source.length, 0, r.id);
    } else assert.ok(r.source.length > 0, r.id);
  }
});

test("测法真实存在：测试文件里找得到测试名、走查脚本存在、真实模型行在 gate-*.json 里至少 3 道题", () => {
  const golden = "server/evals/golden";
  const cases = readdirSync(golden)
    .filter((f) => /^gate-.*\.json$/.test(f))
    .flatMap((f) => (JSON.parse(readFileSync(`${golden}/${f}`, "utf8")).cases ?? []) as { gateId: string }[]);
  const missingReal: string[] = [];
  for (const r of GATE_ROWS)
    for (const s of r.source) {
      if (s.kind === "test") {
        assert.ok(existsSync(s.file), `${r.id}：${s.file} 不存在`);
        const text = readFileSync(s.file, "utf8");
        for (const n of s.names ?? []) assert.ok(text.includes(n), `${r.id}：${s.file} 里找不到测试「${n}」`);
      }
      if (s.kind === "walk") assert.ok(existsSync(s.script), `${r.id}：${s.script} 不存在`);
      if (s.kind === "perf") assert.ok(existsSync("scripts/gate/perf.mjs"));
      // K06 按 D06–D08 样本里的 en / ja 部分统计，不单独出题
      if (s.kind === "real" && r.id !== "K06" && cases.filter((c) => c.gateId === r.id).length < 3) missingReal.push(r.id);
    }
  assert.deepEqual(missingReal, [], `真实模型行题数不足 3 道：${missingReal.join("、")}`);
});

test("还没有测法（todo）的行：列出清单", () => {
  const todo = GATE_ROWS.filter((r) => r.source.some((s) => s.kind === "todo"));
  console.log(`还没有完整测法的行 ${todo.length} 行：\n` + todo.map((r) => `  ${r.id} ${r.source.filter((s) => s.kind === "todo").map((s) => (s as { note: string }).note).join("；")}`).join("\n"));
  assert.ok(todo.every((r) => r.status !== "pending"));
});
