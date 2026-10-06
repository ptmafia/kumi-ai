import test from "node:test";
import assert from "node:assert/strict";
import { agentSchema } from "../server/store.ts";

const base = { prompt: "p" };

test("M3：agentSchema 拒绝重复的模板名与只有空白的模板正文（与前端 validateAgent 一致）", () => {
  const dup = agentSchema.safeParse({ ...base, promptTemplates: [{ name: "a", content: "x" }, { name: "a", content: "y" }] });
  assert.equal(dup.success, false);
  const blank = agentSchema.safeParse({ ...base, promptTemplates: [{ name: "a", content: "   " }] });
  assert.equal(blank.success, false);
  const ok = agentSchema.safeParse({ ...base, promptTemplates: [{ name: "a", content: "给 $1 写周报" }] });
  assert.equal(ok.success, true);
});

test("Phase 9：agentSchema 的 sandboxTools 默认 false，且只接受布尔", () => {
  assert.equal(agentSchema.parse(base).sandboxTools, false);
  assert.equal(agentSchema.parse({ ...base, sandboxTools: true }).sandboxTools, true);
  assert.equal(agentSchema.safeParse({ ...base, sandboxTools: "yes" }).success, false);
});

test("agentSchema 的 skillCreator 默认 false，只接受布尔", () => {
  assert.equal(agentSchema.parse(base).skillCreator, false);
  assert.equal(agentSchema.parse({ ...base, skillCreator: true }).skillCreator, true);
  assert.equal(agentSchema.safeParse({ ...base, skillCreator: "1" }).success, false);
});
