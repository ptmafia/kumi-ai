/**
 * 前端 Agent 模型与服务端 agentSchema（server/store.ts）的契约（终审 Minor 8）：
 * 后端改了默认值或上下限，这里会报红，而不是等到用户保存时才 400。
 * 名称的上限不在 agentSchema 里，而是 /resources 路由里的内联 schema（server/api.ts），只能静态核对。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "kumi-agent-contract-"));
const { agentSchema } = await import("../server/store");
const { LIMITS, NUMBER_FIELDS, normalizeAgent } = await import("../src/features/agents/model.ts");

const accepts = (patch: Record<string, unknown>) => agentSchema.safeParse({ prompt: "x", ...patch }).success;
const ids = (n: number) => Array.from({ length: n }, (_, i) => `id_${i}`);

test("normalizeAgent 补的默认值与 agentSchema.parse 完全一致", () => {
  assert.deepEqual(normalizeAgent({ prompt: "x" }), agentSchema.parse({ prompt: "x" }));
});

test("NUMBER_FIELDS 的上下界、整数要求与 agentSchema 一致：边界值能过，越界一步被拒", () => {
  for (const [key, s] of Object.entries(NUMBER_FIELDS)) {
    const step = s.integer ? 1 : 0.1;
    assert.ok(accepts({ [key]: s.min }), `${key} = ${s.min} 应当能过`);
    assert.ok(accepts({ [key]: s.max }), `${key} = ${s.max} 应当能过`);
    assert.ok(!accepts({ [key]: s.min - step }), `${key} = ${s.min - step} 应当被拒`);
    assert.ok(!accepts({ [key]: s.max + step }), `${key} = ${s.max + step} 应当被拒`);
    if (s.integer) assert.ok(!accepts({ [key]: s.min + 0.5 }), `${key} 只接受整数`);
    else assert.ok(accepts({ [key]: s.min + 0.5 }), `${key} 接受小数`);
  }
});

test("LIMITS 的字数与条数上限与 agentSchema 一致：到上限能过，多一个被拒", () => {
  const text = (n: number) => "字".repeat(n);
  const cases: [string, (n: number) => Record<string, unknown>, number][] = [
    ["description", (n) => ({ description: text(n) }), LIMITS.description],
    ["prompt", (n) => ({ prompt: text(n) }), LIMITS.prompt],
    ["model", (n) => ({ model: text(n) }), LIMITS.model],
    ["starter", (n) => ({ starters: [text(n)] }), LIMITS.starter],
    ["starters", (n) => ({ starters: ids(n) }), LIMITS.starters],
    ["skillIds", (n) => ({ skillIds: ids(n) }), LIMITS.skillIds],
    ["toolIds", (n) => ({ toolIds: ids(n) }), LIMITS.toolIds],
    ["mcpIds", (n) => ({ mcpIds: ids(n) }), LIMITS.mcpIds],
    ["subAgentIds", (n) => ({ subAgentIds: ids(n) }), LIMITS.subAgentIds],
  ];
  for (const [name, make, limit] of cases) {
    assert.ok(accepts(make(limit)), `${name} = ${limit} 应当能过`);
    assert.ok(!accepts(make(limit + 1)), `${name} = ${limit + 1} 应当被拒`);
  }
});

test("LIMITS.name 与 /resources 路由里名称的上限一致（server/api.ts 的内联 schema，静态核对）", () => {
  const api = readFileSync(new URL("../server/api.ts", import.meta.url), "utf8");
  const route = api.slice(api.indexOf('"integration",\n            ]),'), api.indexOf("secret: z.string().max(12000)"));
  assert.match(route, new RegExp(`name: z\\.string\\(\\)\\.trim\\(\\)\\.min\\(1\\)\\.max\\(${LIMITS.name}\\)`));
});
