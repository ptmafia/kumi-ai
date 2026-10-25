/**
 * 帮助站的生成参考（help/PLAN-v2.md §5.2、§5.3）：参考从代码生成，靠这里防过期——
 *   - scripts/help-ref/gen.mjs --check：help/src/generated/*.json 与代码一致（工具、资源、OAuth、OpenAPI、错误码、限额、套餐、
 *     技能格式、本体 / 应用 / 集成 / 卡片的 JSON Schema、覆盖矩阵）；
 *   - 错误码静态扫描：代码里的错误码都在 help/api/errors-catalog.yaml 或 errors-ignore.yaml 里，两份清单里的码代码里都还在；
 *   - 示例：help/agent-examples/mcp/ 每个对外 MCP 工具一对示例，请求符合 inputSchema、返回的 structuredContent 符合 outputSchema；
 *     formats/ 里的本体、应用 manifest、系统集成、卡片示例符合生成的 JSON Schema，也能被服务端真实的解析器接受；
 *     skill/ 里的示例技能包，服务端 parseSkill 与 skill-creator 的 validate_skill.py 结论一致（都通过）；
 *   - 顺带：build:mcp-app 的 --check（确认卡产物是最新的），以前没有测试调用它。
 * 对外 REST 的契约测试在 tests/help-openapi.test.ts。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";

const ROOT = join(import.meta.dirname, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
const json = (p: string) => JSON.parse(read(p));
const ajv = new AjvJsonSchemaValidator();
/** 生成的 schema 声明的是 2020-12 方言；这里的校验器按默认方言跑，去掉 $schema / $id 再校验 */
function conforms(schema: Record<string, unknown>, data: unknown): string | undefined {
  const { $schema: _s, $id: _i, ...rest } = schema;
  const r = ajv.getValidator(rest as never)(data);
  return r.valid ? undefined : r.errorMessage;
}

await setupTestDb("help-reference");
test.after(() => teardownTestDb());

test("help/src/generated/ 与代码一致（改了接口、工具、限额或 schema 要跑 npm run gen:help-ref，并更新 help/api/*.yaml）", () => {
  const r = spawnSync(process.execPath, ["--import", "tsx", "scripts/help-ref/gen.mjs", "--check"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, `${r.stderr}\n${r.stdout}\n改了接口要跑 npm run gen:help-ref，并更新 help/api/*.yaml`);
});

test("错误码：代码里的都在 errors-catalog.yaml 或 errors-ignore.yaml 里，清单里的代码里都还在", async () => {
  const scanner = "../scripts/help-ref/scan-errors.mjs";
  const { scanErrorCodes } = (await import(scanner)) as { scanErrorCodes: () => Map<string, { kinds: Set<string>; files: Set<string> }> };
  const scanned = scanErrorCodes();
  const catalog = parseYaml(read("help/api/errors-catalog.yaml")) as { code: string; kind?: string }[];
  const ignore = parseYaml(read("help/api/errors-ignore.yaml")) as { code: string }[];
  const listed = new Map<string, string>();
  for (const e of catalog) listed.set(e.code, "catalog");
  for (const e of ignore) {
    assert.ok(!listed.has(e.code), `${e.code} 同时在 errors-catalog.yaml 和 errors-ignore.yaml 里`);
    listed.set(e.code, "ignore");
  }
  const missing = [...scanned.keys()].filter((c) => !listed.has(c));
  assert.deepEqual(missing, [], `这些错误码不在清单里（对外的写进 help/api/errors-catalog.yaml，内部的写进 errors-ignore.yaml）：${missing.map((c) => `${c}（${[...scanned.get(c)!.files].join("、")}）`).join("；")}`);
  const gone = [...listed.keys()].filter((c) => !scanned.has(c));
  assert.deepEqual(gone, [], `这些错误码代码里已经没有了，从清单里删掉：${gone.join("、")}`);
  for (const e of catalog) assert.ok(scanned.get(e.code)!.kinds.has(e.kind ?? "api"), `${e.code} 的 kind「${e.kind ?? "api"}」和代码里的不一致`);
});

test("MCP 示例：每个对外工具一对，请求符合 inputSchema，structuredContent 符合 outputSchema", () => {
  const mcp = json("help/src/generated/mcp.json") as { tools: { name: string; inputSchema: Record<string, unknown>; outputSchema?: Record<string, unknown> }[] };
  const dir = "help/agent-examples/mcp";
  const files = readdirSync(join(ROOT, dir));
  const tools = new Map(mcp.tools.map((t) => [t.name, t]));
  for (const t of mcp.tools) {
    assert.ok(files.includes(`${t.name}.request.json`) && files.includes(`${t.name}.response.json`), `缺 ${dir}/${t.name}.request.json / .response.json`);
  }
  for (const f of files) {
    const m = /^([a-z_]+)(?:\.[a-z_]+)?\.(request|response)\.json$/.exec(f);
    assert.ok(m, `示例文件名要是 <工具>[.<情形>].request|response.json：${f}`);
    const tool = tools.get(m[1]);
    assert.ok(tool, `${f}：没有这个对外工具`);
    const data = json(`${dir}/${f}`);
    if (m[2] === "request") assert.equal(conforms(tool.inputSchema, data), undefined, `${f} 不符合 ${tool.name} 的 inputSchema`);
    else if (tool.outputSchema && data.structuredContent !== undefined) assert.equal(conforms(tool.outputSchema, data.structuredContent), undefined, `${f} 的 structuredContent 不符合 outputSchema`);
  }
});

test("格式示例：符合生成的 JSON Schema，并被服务端真实的解析器接受", async () => {
  const onto = json("help/agent-examples/formats/ontology.export.json");
  assert.equal(conforms(json("help/src/generated/ontology.schema.json"), onto), undefined, "ontology.export.json 不符合 ontology.schema.json");
  const { parseDefinitionOrFail } = await import("../server/ontology/defs.ts");
  const { validateDef } = await import("../shared/ontology/validate.ts");
  const def = parseDefinitionOrFail(onto.definition);
  const errors = validateDef(def, { layer: "core", slug: "core" } as never).filter((i) => i.severity === "error");
  assert.deepEqual(errors, [], "示例本体定义没通过 validateDef");

  const app = json("help/agent-examples/formats/kumi-app.json");
  assert.equal(conforms(json("help/src/generated/app-manifest.schema.json"), app), undefined, "kumi-app.json 不符合 app-manifest.schema.json");
  const { parseManifest } = await import("../server/engine/apps/manifest.ts");
  assert.doesNotThrow(() => parseManifest(app));

  const integ = json("help/agent-examples/formats/integration.json");
  assert.equal(conforms(json("help/src/generated/integration.schema.json"), integ), undefined, "integration.json 不符合 integration.schema.json");
  const { integrationSchema, assertIntegrationRules } = await import("../server/integrations/schema.ts");
  assert.doesNotThrow(() => assertIntegrationRules(integrationSchema.parse(integ) as never));

  const card = json("help/agent-examples/formats/card.kpi.json");
  const cards = json("help/src/generated/cards.schema.json");
  assert.equal(conforms(cards, card), undefined, "card.kpi.json 不符合 cards.schema.json");
  assert.equal(conforms(cards["x-kumi-card-data"].kpi, card.data), undefined, "card.kpi.json 的 data 不符合 kpi 的 data schema");
  const { parseCardSpec } = await import("../shared/cards/schema.ts");
  const parsed = parseCardSpec(card);
  assert.ok(parsed.ok, parsed.ok ? "" : parsed.error);
});

test("技能示例：服务端 parseSkill 与 validate_skill.py 都接受", async () => {
  const { parseSkill } = await import("../server/skills.ts");
  const dir = join(ROOT, "help/agent-examples/skill/weekly-review");
  const skill = parseSkill(readFileSync(join(dir, "SKILL.md"), "utf8"));
  assert.equal(skill.name, "weekly-review");
  const py = spawnSync("python3", ["--version"]);
  if (py.status !== 0) return; // 没有 python3 的环境只校验服务端
  const r = spawnSync("python3", [join(ROOT, "server/engine/builtin-skills/skill-creator/scripts/validate_skill.py"), dir], { encoding: "utf8" });
  assert.equal(r.status, 0, `validate_skill.py 不接受示例技能：${r.stdout}${r.stderr}`);
});

test("确认卡产物是最新的（改了 src/mcp-app/confirm/ 要跑 npm run build:mcp-app）", () => {
  assert.doesNotThrow(() => execFileSync(process.execPath, ["--import", "tsx", "scripts/build-mcp-app.mjs", "--check"], { cwd: ROOT, stdio: "pipe" }));
});
