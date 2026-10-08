import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "kumi-starters-"));
const { agentSchema } = await import("../server/store");
const { defaultAgent } = await import("../shared/types");

const base = { prompt: "你是助手" };

test("starters 默认是空数组，老数据没有这个键也能解析", () => {
  assert.deepEqual(agentSchema.parse(base).starters, []);
});

test("starters 去掉首尾空白", () => {
  assert.deepEqual(agentSchema.parse({ ...base, starters: ["  诊断转化漏斗  "] }).starters, ["诊断转化漏斗"]);
});

test("starters 最多 4 条", () => {
  assert.equal(agentSchema.parse({ ...base, starters: ["1", "2", "3", "4"] }).starters.length, 4);
  assert.throws(() => agentSchema.parse({ ...base, starters: ["1", "2", "3", "4", "5"] }));
});

test("starters 每条 1–120 字，空串或纯空白不合法", () => {
  assert.throws(() => agentSchema.parse({ ...base, starters: [""] }));
  assert.throws(() => agentSchema.parse({ ...base, starters: ["   "] }));
  assert.throws(() => agentSchema.parse({ ...base, starters: ["字".repeat(121)] }));
  assert.equal(agentSchema.parse({ ...base, starters: ["字".repeat(120)] }).starters[0].length, 120);
});

test("defaultAgent 带 starters: []", () => {
  assert.deepEqual(defaultAgent.starters, []);
});
