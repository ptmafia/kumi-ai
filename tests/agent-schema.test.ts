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
