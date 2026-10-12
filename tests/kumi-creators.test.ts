// Kumi 的创建能力（「Kumi 助手 → 权限与执行」，2026-10-13 更正）：关掉的搭建入口置灰并说明；没有字段时按全开。
import test from "node:test";
import assert from "node:assert/strict";
import { creatorOff, creatorOffReason, setKumiCreators } from "../src/app/kumiCreators.ts";
import { buildIntentNote, buildPrefill } from "../src/features/home/kumiBuild.ts";

test("creatorOff：没有字段按全开；关掉的那一种才置灰并给说明", () => {
  setKumiCreators(undefined);
  for (const k of ["ontology", "app", "integration", "mcp", "skill"] as const) assert.equal(creatorOff(k), false);
  setKumiCreators({ app: true, integration: true, ontology: true, skill: true, mcp: false });
  assert.equal(creatorOff("mcp"), true);
  assert.equal(creatorOff("ontology"), false);
  assert.match(creatorOffReason("mcp") ?? "", /权限与执行/);
  assert.equal(creatorOffReason("ontology"), undefined);
  assert.equal(creatorOff("app", { app: false }), true, "也可以传入");
  setKumiCreators(undefined);
});

test("接入 MCP / 创建技能 的预填与说明", () => {
  assert.equal(buildPrefill("mcp"), "帮我接入 MCP 服务：");
  assert.equal(buildPrefill("skill"), "帮我把这套做法写成技能：");
  assert.match(JSON.stringify(buildIntentNote({ kind: "mcp", at: Date.now() } as never)), /MCP/);
});
