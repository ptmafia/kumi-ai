// 基准题去重与多样性挑选（本体 P1 E5，设计 §12.5）：benchmarkKey / dedupeCases / pickDiverse，纯函数、表驱动
import { test } from "node:test";
import assert from "node:assert/strict";
import { benchmarkKey, dedupeCases, pickDiverse, benchmarkTopic, type BenchmarkCase, type BenchmarkOrigin } from "../shared/ontology/answerability.ts";

test("benchmarkKey：全角 / 大小写 / 句末标点 / 空白规范成同一个键", () => {
  const same: [string, string][] = [
    ["上周 ROAS 多少？", "上周 roas 多少"],
    ["上周ＲＯＡＳ多少?", "上周roas多少"],
    ["  上周   花了  多少钱。 ", "上周 花了 多少钱"],
    ["What was spend last week?!", "what was spend last week"],
    ["双 11 的 GMV…", "双 11 的 gmv"],
    ["先看一下～", "先看一下"],
    ["上周\t花了\n多少", "上周 花了 多少"],
    ["花费．", "花费"],
  ];
  for (const [a, b] of same) assert.equal(benchmarkKey(a), benchmarkKey(b), `${a} ≡ ${b}`);
  const diff: [string, string][] = [
    ["上周 ROAS", "上周ROAS"], // 中间的空白不去掉（只合并）
    ["ROAS？上周", "ROAS上周"], // 只去句末标点
  ];
  for (const [a, b] of diff) assert.notEqual(benchmarkKey(a), benchmarkKey(b), `${a} ≠ ${b}`);
});

const c = (id: string, input: string, origin?: BenchmarkOrigin, metrics: string[] = [], types: string[] = []): BenchmarkCase => ({
  id,
  input,
  ...(origin ? { origin } : {}),
  ontologyRefs: { types, metrics },
});

test("dedupeCases：同键只留一道，user > history > generated，同级留先写的；没写来源当作人写的（user）", () => {
  const rows: { name: string; cases: BenchmarkCase[]; kept: string[]; removed: string[] }[] = [
    { name: "没有重复", cases: [c("a", "上周花费"), c("b", "上周订单")], kept: ["a", "b"], removed: [] },
    { name: "同级留先写的", cases: [c("a", "上周花费？", "generated"), c("b", "上周花费", "generated")], kept: ["a"], removed: ["b"] },
    { name: "user 胜过 generated（后写的也赢）", cases: [c("a", "上周花费", "generated"), c("b", "上周花费？", "user")], kept: ["b"], removed: ["a"] },
    { name: "history 胜过 generated", cases: [c("a", "上周花费", "generated"), c("b", "上周花费？", "history"), c("x", "上周花费!", "generated")], kept: ["b"], removed: ["a", "x"] },
    { name: "user 胜过 history", cases: [c("a", "ROAS", "history"), c("b", "roas", "user")], kept: ["b"], removed: ["a"] },
    { name: "没写来源 = user", cases: [c("a", "ROAS", "history"), c("b", "roas")], kept: ["b"], removed: ["a"] },
    { name: "保留的题按原顺序", cases: [c("a", "一", "generated"), c("b", "二"), c("c", "一", "user"), c("d", "三")], kept: ["b", "c", "d"], removed: ["a"] },
  ];
  for (const r of rows) {
    const out = dedupeCases(r.cases);
    assert.deepEqual(out.kept.map((x) => x.id), r.kept, r.name);
    assert.deepEqual(out.removed.map((x) => x.id).sort(), [...r.removed].sort(), r.name);
  }
});

test("benchmarkTopic：排序后的指标 + | + 排序后的类型", () => {
  assert.equal(benchmarkTopic(c("a", "x", undefined, ["roas", "cac"], ["campaign"])), "cac,roas|campaign");
  assert.equal(benchmarkTopic(c("a", "x", undefined, ["cac", "roas"], ["campaign"])), "cac,roas|campaign");
  assert.equal(benchmarkTopic({ id: "a", input: "x" }), "|");
});

test("pickDiverse：不超上限原样返回；超了按话题轮流挑（话题按题数降序），话题内按来源优先级再按原顺序；结果保持原顺序", () => {
  const few = [c("a", "1", undefined, ["spend"]), c("b", "2", undefined, ["spend"])];
  assert.deepEqual(pickDiverse(few, 5).map((x) => x.id), ["a", "b"]);

  // 6 道花费、2 道 ROAS、1 道订单；挑 4 道：每个话题先各 1 道，再从最大的话题补
  const cases = [
    c("s1", "s1", "generated", ["spend"]),
    c("s2", "s2", "generated", ["spend"]),
    c("s3", "s3", "user", ["spend"]),
    c("s4", "s4", "history", ["spend"]),
    c("s5", "s5", "generated", ["spend"]),
    c("s6", "s6", "generated", ["spend"]),
    c("r1", "r1", "generated", ["roas"]),
    c("r2", "r2", "user", ["roas"]),
    c("o1", "o1", "generated", ["orders"], ["order"]),
  ];
  // 第 1 轮：spend → s3（user），roas → r2（user），orders → o1；第 2 轮：spend → s4（history）
  assert.deepEqual(pickDiverse(cases, 4).map((x) => x.id), ["s3", "s4", "r2", "o1"]);
  // 挑 2 道：题最多的两个话题各 1 道
  assert.deepEqual(pickDiverse(cases, 2).map((x) => x.id), ["s3", "r2"]);
  // 挑 6 道：第 2 轮 spend → s4、roas → r1；第 3 轮 spend → s1
  assert.deepEqual(pickDiverse(cases, 6).map((x) => x.id), ["s1", "s3", "s4", "r1", "r2", "o1"]);

  // 话题间均匀：30 道里每个话题的题数最多差 1
  const many: BenchmarkCase[] = [];
  for (let t = 0; t < 5; t++) for (let i = 0; i < 6 + t * 4; i++) many.push(c(`t${t}_${i}`, `t${t}_${i}`, "generated", [`m${t}`]));
  const picked = pickDiverse(many, 30);
  assert.equal(picked.length, 30);
  const per = new Map<string, number>();
  for (const p of picked) per.set(benchmarkTopic(p), (per.get(benchmarkTopic(p)) ?? 0) + 1);
  assert.equal(per.size, 5);
  assert.ok(Math.max(...per.values()) - Math.min(...per.values()) <= 1, JSON.stringify([...per]));
  assert.equal(pickDiverse(many, 0).length, 0);
});
