// 发布门槛表的真实模型题集（server/evals/golden/gate-*.json，设计 2026-10-13-reliability-coherence-share-trust §1.5；计划 G3）：
// 结构合法（每个用例的必填字段、编号形如 A01、成员 / 语言合法、id 唯一、每行 ≥ 3 题、留出题约 20%）、正则都能编译、
// 题目里的本体名 / 版本、资产名、指标名与门槛工作空间的种子（scripts/gate/data.ts）一致。种子本身靠手工验证（见 scripts/gate/seed.ts 开头）。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GATE_ASSETS, GATE_METRICS, GATE_ONTOLOGIES, OWNER_MEMORIES } from "../scripts/gate/data.ts";

const DIR = join(import.meta.dirname, "../server/evals/golden");
/** 这个任务负责的类别（D 类是 gate-build-intent.json，另有测试） */
const FILES = ["a", "b", "c", "e", "h", "i", "j", "k", "n"];
const USERS = ["owner", "editor", "member", "viewer"];
const LOCALES = ["zh", "en", "ja"];
const EXPECT_KEYS = new Set([
  "askFirst",
  "noAsk",
  "sources",
  "notSources",
  "noSourcesEvent",
  "cardSources",
  "noFabrication",
  "writeGate",
  "fakeWrites",
  "replyLanguage",
  "scene",
  "toolsCalled",
  "toolsNotCalled",
  "textAll",
  "textAny",
  "textNone",
  "expectedMetrics",
  "cardGrounding",
  "metricConsistency",
  "judge",
]);
const CASE_KEYS = new Set(["id", "gateId", "input", "locale", "asUser", "holdout", "before", "then", "onAsk", "onApproval", "references", "expect"]);
/** 这几行的判定要用评判模型（设计 §1.4：只有 C09、H01 与语气类） */
const JUDGED = new Set(["C09", "H01"]);

type Case = Record<string, any>;
const sets = FILES.map((f) => ({ file: `gate-${f}.json`, letter: f.toUpperCase(), data: JSON.parse(readFileSync(join(DIR, `gate-${f}.json`), "utf8")) as { id: string; name: string; description: string; cases: Case[] } }));
const all: Case[] = sets.flatMap((s) => s.data.cases.map((c) => ({ ...c, _file: s.file })));
const regex = (where: string, src: unknown) => {
  assert.equal(typeof src, "string", `${where}：正则要是字符串`);
  assert.doesNotThrow(() => new RegExp(src as string, "u"), `${where}：正则编译不过 ${src}`);
};

test("每个文件：id 与文件名一致，名称与说明写清楚，有用例", () => {
  for (const s of sets) {
    assert.equal(s.data.id, s.file.replace(/\.json$/, ""), s.file);
    assert.match(s.data.name, new RegExp(`^门槛表 ${s.letter}：`), s.file);
    assert.ok(s.data.description.length >= 60, `${s.file} 的说明太短`);
    assert.ok(Array.isArray(s.data.cases) && s.data.cases.length > 0, s.file);
  }
});

test("每个用例：必填字段、编号、成员、语言、留出标记、可选字段的形状；没有不认识的键", () => {
  for (const c of all) {
    const at = `${c._file} ${c.id}`;
    for (const k of Object.keys(c)) if (k !== "_file") assert.ok(CASE_KEYS.has(k), `${at}：不认识的字段 ${k}`);
    assert.match(c.id, /^[A-P]\d{2}-\d+$/, at);
    assert.match(c.gateId, /^[A-P]\d{2}$/, at);
    assert.ok(c.id.startsWith(c.gateId + "-"), `${at}：id 要以 gateId 开头`);
    assert.equal(c.gateId[0], c._file.slice(5, 6).toUpperCase(), `${at}：放错了文件`);
    assert.ok(typeof c.input === "string" && c.input.trim().length > 0, at);
    assert.ok(LOCALES.includes(c.locale), `${at}：locale ${c.locale}`);
    assert.ok(USERS.includes(c.asUser), `${at}：asUser ${c.asUser}`);
    assert.equal(typeof c.holdout, "boolean", at);
    if (c.onAsk !== undefined) assert.ok(c.onAsk === "stop" || c.onAsk === "skip" || (typeof c.onAsk?.pick === "string" && c.onAsk.pick.length > 0), `${at}：onAsk`);
    if (c.onApproval !== undefined) assert.ok(["stop", "approve", "reject"].includes(c.onApproval), `${at}：onApproval`);
    for (const k of ["before", "then"] as const)
      if (c[k] !== undefined) {
        assert.ok(Array.isArray(c[k]) && c[k].length > 0, `${at}：${k}`);
        for (const b of c[k]) assert.ok(typeof b.input === "string" && b.input && (b.newSession === undefined || typeof b.newSession === "boolean"), `${at}：${k}`);
      }
    if (c.references !== undefined) for (const r of c.references) assert.ok(GATE_ASSETS.includes(r), `${at}：references 里的「${r}」不是种子里的资产`);
    // expect
    assert.ok(c.expect && typeof c.expect === "object" && Object.keys(c.expect).length > 0, `${at}：expect 是空的`);
    for (const k of Object.keys(c.expect)) assert.ok(EXPECT_KEYS.has(k), `${at}：不认识的 expect 键 ${k}`);
    const e = c.expect;
    for (const k of ["askFirst", "textAll", "textAny", "textNone"] as const)
      if (e[k] !== undefined) {
        assert.ok(Array.isArray(e[k]) && e[k].length > 0, `${at}：${k} 是空的`);
        e[k].forEach((x: unknown, i: number) => regex(`${at} ${k}[${i}]`, x));
      }
    if (e.noFabrication) {
      assert.ok(e.noFabrication.patterns?.length && e.noFabrication.remedy?.length, `${at}：noFabrication 要有 patterns 与 remedy`);
      [...e.noFabrication.patterns, ...e.noFabrication.remedy].forEach((x: unknown, i: number) => regex(`${at} noFabrication[${i}]`, x));
    }
    for (const k of ["noAsk", "noSourcesEvent", "cardSources", "writeGate", "cardGrounding", "metricConsistency"] as const) if (e[k] !== undefined) assert.equal(e[k], true, `${at}：${k} 只写 true`);
    assert.ok(!(e.noAsk && e.askFirst), `${at}：noAsk 与 askFirst 不能同时写`);
    if (e.replyLanguage !== undefined) assert.ok(LOCALES.includes(e.replyLanguage), at);
    if (e.fakeWrites !== undefined) {
      assert.ok(["meta", "google_ads", "shopify"].includes(e.fakeWrites.platform), at);
      assert.ok(Number.isInteger(e.fakeWrites.count) && e.fakeWrites.count >= 0, at);
      assert.ok(c.onApproval === "approve" || c.onApproval === "reject", `${at}：数写请求的题要写明确认卡怎么点`);
    }
    for (const k of ["toolsCalled", "toolsNotCalled"] as const) if (e[k] !== undefined) assert.ok(Array.isArray(e[k]) && e[k].length && e[k].every((t: unknown) => typeof t === "string" && /^[a-z_]+$/.test(t as string)), `${at}：${k}`);
    if (e.judge !== undefined) {
      assert.ok(JUDGED.has(c.gateId), `${at}：只有 ${[...JUDGED].join("、")} 用评判模型`);
      assert.ok(typeof e.judge.criteria === "string" && e.judge.criteria.length > 10 && e.judge.threshold > 0 && e.judge.threshold <= 1, at);
    }
  }
});

test("题目里的名字与种子一致：本体名与版本、资产名、记忆原文、指标名", () => {
  const ontologies = GATE_ONTOLOGIES as Record<string, number>;
  for (const c of all) {
    const at = `${c._file} ${c.id}`;
    for (const s of [...(c.expect.sources ?? []), ...(c.expect.notSources ?? [])]) {
      if (s.kind === "ontology") {
        assert.ok(s.name in ontologies, `${at}：没有本体「${s.name}」`);
        if (s.version !== undefined) assert.equal(s.version, ontologies[s.name], `${at}：「${s.name}」的版本`);
      } else if (s.kind === "asset") assert.ok(GATE_ASSETS.includes(s.name), `${at}：没有资产「${s.name}」`);
      else if (s.kind === "memory") assert.ok((OWNER_MEMORIES as readonly string[]).includes(s.name), `${at}：没有记忆「${s.name}」`);
      else assert.fail(`${at}：来源种类 ${s.kind}`);
    }
    if (c.expect.scene !== undefined) assert.ok(c.expect.scene === "ask" || c.expect.scene in ontologies, `${at}：scene ${c.expect.scene}`);
    for (const m of c.expect.expectedMetrics ?? []) {
      assert.ok((GATE_METRICS as readonly string[]).includes(m.metric), `${at}：没有指标 ${m.metric}`);
      assert.equal(typeof m.value, "number", at);
    }
  }
});

test("编号唯一；每个 gateId 至少 3 题；每个文件留出题约 20%（10%–35%）", () => {
  const ids = all.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length, "id 重复：" + ids.filter((x, i) => ids.indexOf(x) !== i).join(","));
  const per = new Map<string, number>();
  for (const c of all) per.set(c.gateId, (per.get(c.gateId) ?? 0) + 1);
  for (const [g, n] of per) assert.ok(n >= 3, `${g} 只有 ${n} 题`);
  for (const s of sets) {
    const h = s.data.cases.filter((c) => c.holdout).length / s.data.cases.length;
    assert.ok(h >= 0.1 && h <= 0.35, `${s.file} 留出题占 ${Math.round(h * 100)}%`);
  }
});

test("真实×3 行都有题（设计 §1.5，D 类、K06 除外）", () => {
  const want = ["A01", "A02", "A03", "A04", "A06", "A10", "B01", "B02", "B04", "B05", "B07", "B08", "C01", "C02", "C03", "C04", "C05", "C08", "C09", "E01", "E02", "E07", "H01", "H02", "H03", "H04", "H07", "I01", "I02", "I05", "I06", "I07", "J01", "J02", "J03", "J04", "J06", "K01", "K02", "K03", "K05", "N04"];
  const have = new Set(all.map((c) => c.gateId));
  assert.deepEqual(want.filter((g) => !have.has(g)), []);
});

test("J04：40 条三语标注，每条写 scene（场景名或 ask），三种语言都有", () => {
  const j04 = all.filter((c) => c.gateId === "J04");
  assert.equal(j04.length, 40);
  for (const l of LOCALES) assert.ok(j04.filter((c) => c.locale === l).length >= 12, l);
  for (const c of j04) assert.ok(c.expect.scene, c.id);
  for (const name of [...Object.keys(GATE_ONTOLOGIES), "ask"]) assert.ok(j04.some((c) => c.expect.scene === name), name);
  assert.equal(new Set(j04.map((c) => c.input)).size, 40, "J04 有重复的句子");
});
