/**
 * integration-creator 的 references 与本体标准读动作（计划 M2-1、§A.9）：
 * 每个标准动作都写进了对应平台的参考文件与 SKILL.md；参考文件里的示例定义带齐该平台的标准动作（方法、路径、关键入参、分页参数），
 * 并能过集成定义的结构校验与规则（validateIntegration 去掉 DNS 那一步：测试不联网）；Shopify 的固定查询与 const 一致、没有 mutation；
 * 内置技能的生成文件与源文件同步。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { STANDARD_ACTIONS, STANDARD_PLATFORMS, STANDARD_WRITE_ACTIONS, SHOPIFY_QUERIES, checkStandardActions, hasStandardWriteAction, type StandardPlatform } from "../shared/ontology/standard-actions.ts";
import { integrationSchema, assertIntegrationRules, applyConstInputs } from "../server/integrations/schema.ts";
import { parse } from "../server/store";

const DIR = join(import.meta.dirname, "../server/engine/builtin-skills/integration-creator");
const read = (f: string) => readFileSync(join(DIR, f), "utf8");
// 走 MCP 的平台（Ptengine）不建系统集成，不在 integration-creator 的参考里（接入走 mcp-creator 的 references/ptengine.md）
type RestPlatform = Exclude<StandardPlatform, "ptengine">;
const REF: Record<RestPlatform, string> = { meta: "references/meta.md", google_ads: "references/google.md", shopify: "references/shopify.md", ga4: "references/ga4.md" };
const REST_ACTIONS = STANDARD_ACTIONS.filter((a): a is typeof a & { platform: RestPlatform } => a.method !== "MCP");
const FILES = ["SKILL.md", "references/meta.md", "references/google.md", "references/shopify.md", "references/ga4.md", "references/email.md", "references/slack.md", "references/github.md", "references/notion.md"];

/** 文件里的完整集成定义（```json 代码块里带 slug 与 actions 的对象） */
const examples = (file: string) =>
  [...read(file).matchAll(/```json\n([\s\S]*?)```/g)]
    .map((m) => {
      try {
        return JSON.parse(m[1]);
      } catch {
        return null; // 片段（只有 auth、preview 之类）不是完整定义
      }
    })
    .filter((d) => d && typeof d === "object" && typeof d.slug === "string" && Array.isArray(d.actions));
const standardExample = (p: RestPlatform) => {
  const all = examples(REF[p]).filter((d) => d.slug === STANDARD_PLATFORMS[p].slug && d.actions.length);
  assert.equal(all.length, 1, `${REF[p]} 里应有一份 ${STANDARD_PLATFORMS[p].slug} 的标准定义`);
  return all[0];
};
/** 去掉 description（给人看的说明不进约定） */
const noDesc = (x: any): any =>
  Array.isArray(x) ? x.map(noDesc) : x && typeof x === "object" ? Object.fromEntries(Object.entries(x).filter(([k]) => k !== "description").map(([k, v]) => [k, noDesc(v)])) : x;
/** JSON Pointer 指向的属性在参数 schema 里声明了 */
const declared = (schema: any, pointer: string) =>
  pointer
    .split("/")
    .slice(1)
    .reduce((s: any, key) => (s && s.properties && s.properties[key] ? s.properties[key] : null), schema) !== null;

test("每个标准读动作都写进了对应平台的参考文件与 SKILL.md，SKILL.md 版本至少 1.7（1.6：在本体构建对话里接通后直接回到本体构建；1.7：本体标准写动作；之后的改动只递增，不写死）", () => {
  const skill = read("SKILL.md");
  const version = /version: "(\d+)\.(\d+)"/.exec(skill);
  assert.ok(version && (Number(version[1]) > 1 || Number(version[2]) >= 7), `SKILL.md 版本至少 1.7：${version?.[0]}`);
  for (const a of REST_ACTIONS) {
    assert.ok(read(REF[a.platform]).includes("`" + a.name + "`"), `${REF[a.platform]} 缺 ${a.name}`);
    assert.ok(skill.includes("`" + a.name + "`"), `SKILL.md 缺 ${a.name}`);
  }
  for (const f of ["references/shopify.md", "references/ga4.md"]) assert.ok(skill.includes(f), `SKILL.md 的常见平台缺 ${f}`);
});

test("参考文件里的示例定义都能过结构校验与规则", () => {
  let n = 0;
  for (const f of FILES)
    for (const d of examples(f)) {
      const cfg = parse(integrationSchema, d) as any;
      assert.doesNotThrow(() => assertIntegrationRules(cfg), `${f} · ${d.slug}`);
      n++;
    }
  assert.ok(n >= 6, "至少有 6 份完整定义");
});

test("每个平台的标准定义带齐标准动作：方法、路径、关键入参、分页参数都对得上，且都是读操作", () => {
  for (const p of Object.keys(REF) as RestPlatform[]) {
    const d = standardExample(p);
    for (const spec of REST_ACTIONS.filter((a) => a.platform === p)) {
      const a = d.actions.find((x: any) => x.name === spec.name);
      assert.ok(a, `${p} 缺动作 ${spec.name}`);
      assert.equal(a.method, spec.method, spec.name);
      assert.equal(a.path, spec.path, spec.name);
      assert.equal(a.effect, "read", spec.name);
      assert.deepEqual(noDesc(a.input), spec.input, `${spec.name} 的参数 schema 与 standard-actions.ts 的 STANDARD_INPUTS 不一致`);
      for (const raw of spec.inputs) {
        const name = raw.replace(/\?$/, "").replace(/\s*\(.*\)$/, "");
        assert.ok(a.input.properties?.[name], `${spec.name} 缺参数 ${name}`);
      }
      if (spec.page.style !== "none") {
        assert.ok(declared(a.input, spec.page.param), `${spec.name} 的分页参数 ${spec.page.param} 没声明`);
        if (spec.page.size) assert.ok(declared(a.input, spec.page.size.param), `${spec.name} 的页大小参数 ${spec.page.size.param} 没声明`);
      }
    }
  }
});

test("Shopify：每个动作的 query 是 const 固定查询（与文中的 GraphQL 原文一致、没有 mutation），没有通用 graphql 动作", () => {
  const md = read(REF.shopify);
  const blocks = [...md.matchAll(/```graphql\n([\s\S]*?)```/g)].map((m) => m[1].replace(/\s+/g, " ").trim());
  const d = standardExample("shopify");
  assert.ok(!d.actions.some((a: any) => a.name === "graphql"));
  for (const a of d.actions) {
    const q = a.input.properties?.query;
    assert.equal(typeof q?.const, "string", `${a.name} 的 query 要写成 const`);
    assert.doesNotMatch(q.const, /\bmutation\b/i);
    assert.ok(blocks.includes(q.const.replace(/\s+/g, " ").trim()), `${a.name} 的 const 与文中的 GraphQL 原文不一致`);
    // 调用时传别的查询也会被覆盖成 const
    assert.equal(applyConstInputs(a.input, { query: "mutation { x }", variables: { first: 1 } }).query, q.const);
  }
  // 认证（M2-1b）：开发者后台应用的客户端凭据，令牌由引擎自动换取、续期，放在 X-Shopify-Access-Token（Shopify 不认 Authorization: Bearer）；
  // 令牌地址与 baseUrl 是同一家店。后台旧自定义应用的 shpat_ 令牌（api_key）是备选
  assert.equal(d.auth.type, "oauth2");
  assert.equal(d.auth.oauth.grantType, "client_credentials");
  assert.equal(d.auth.oauth.tokenHeader, "X-Shopify-Access-Token");
  assert.equal(d.auth.oauth.tokenPrefix, "");
  assert.equal(d.auth.oauth.clientId, "");
  assert.equal(new URL(d.auth.oauth.tokenUrl).origin, new URL(d.baseUrl).origin);
  assert.equal(new URL(d.auth.oauth.tokenUrl).pathname, "/admin/oauth/access_token");
  assert.equal(d.credentialScope, "workspace");
  assert.match(md, /"type": "api_key", "in": "header", "name": "X-Shopify-Access-Token"/);
  assert.match(md, /shpat_/);
});

test("applyConstInputs：顶层与嵌套的 const 覆盖、补上没传的；不改调用方的输入；没有 const 原样返回", () => {
  const schema = { type: "object", properties: { q: { type: "string", const: "fixed" }, v: { type: "object", properties: { m: { const: 1 }, n: { type: "integer" } } }, x: { type: "string" } } };
  const input = { q: "other", v: { m: 2, n: 3 }, x: "keep" };
  assert.deepEqual(applyConstInputs(schema, input), { q: "fixed", v: { m: 1, n: 3 }, x: "keep" });
  assert.deepEqual(input, { q: "other", v: { m: 2, n: 3 }, x: "keep" });
  assert.deepEqual(applyConstInputs(schema, {}), { q: "fixed" });
  assert.deepEqual(applyConstInputs({ type: "object" }, { a: 1 }), { a: 1 });
});

test("内置技能的生成文件与源文件同步（gen:skills --check）", () => {
  assert.doesNotThrow(() => execFileSync(process.execPath, ["scripts/gen-builtin-skills.mjs", "--check"], { stdio: "pipe", cwd: join(import.meta.dirname, "..") }));
});

test("checkStandardActions：参考定义全部符合；缺动作、方法 / 路径 / 写操作 / 少参数 / Shopify 换了查询都能指出来", () => {
  for (const p of Object.keys(REF) as RestPlatform[]) assert.deepEqual(checkStandardActions(p, standardExample(p).actions), { missing: [], mismatched: [] }, p);
  const meta = standardExample("meta").actions;
  assert.deepEqual(checkStandardActions("meta", meta.slice(0, 1)).missing, ["list_campaigns", "get_insights"]);
  const bad = meta.map((a: any) =>
    a.name === "list_campaigns" ? { ...a, path: "/act_{ad_account_id}/campaigns" } : a.name === "get_insights" ? { ...a, input: { type: "object", properties: { ad_account_id: { type: "string" } } } } : { ...a, method: "POST" },
  );
  assert.deepEqual(checkStandardActions("meta", bad).mismatched, [
    { name: "list_ad_accounts", reason: "method" },
    { name: "list_campaigns", reason: "path" },
    { name: "get_insights", reason: "input" },
  ]);
  const shop = standardExample("shopify").actions.map((a: any) => (a.name === "list_orders" ? { ...a, input: { ...a.input, properties: { ...a.input.properties, query: { type: "string" } } } } : a));
  assert.deepEqual(checkStandardActions("shopify", shop).mismatched, [{ name: "list_orders", reason: "query" }]);
  assert.deepEqual(checkStandardActions("ga4", [{ ...standardExample("ga4").actions[0], effect: "write" }]).mismatched, [{ name: "run_report", reason: "effect" }]);
  assert.equal(Object.keys(SHOPIFY_QUERIES).length, 7);
});

test("本体标准写动作（P1 N3）：Meta / Google Ads 的参考文件与 SKILL.md 写齐；示例与 STANDARD_WRITE_ACTIONS 一致（方法、路径、参数、写操作、带预览），并入标准定义后能过结构校验与规则", () => {
  const skill = read("SKILL.md");
  for (const p of ["meta", "google_ads"] as const) {
    const md = read(REF[p]);
    const blocks = [...md.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => {
      try {
        return JSON.parse(m[1]);
      } catch {
        return null;
      }
    });
    const writes = blocks.find((b) => Array.isArray(b) && b.every((a: any) => a?.effect === "write")) as any[];
    assert.ok(writes, `${REF[p]} 缺本体标准写动作的示例`);
    const specs = STANDARD_WRITE_ACTIONS.filter((w) => w.platform === p);
    assert.deepEqual(writes.map((a) => a.name), specs.map((w) => w.name));
    for (const spec of specs) {
      const a = writes.find((x) => x.name === spec.name);
      assert.ok(skill.includes("`" + spec.name + "`"), `SKILL.md 缺 ${spec.name}`);
      assert.equal(a.method, spec.method, spec.name);
      assert.equal(a.path, spec.path, spec.name);
      assert.deepEqual(noDesc(a.input), spec.input, `${spec.name} 的参数 schema 与 STANDARD_WRITE_ACTIONS 不一致`);
      assert.ok(a.preview, `${spec.name} 要带预览`);
      assert.equal(a.approval, undefined, `${spec.name} 不能关掉确认`);
      assert.ok(hasStandardWriteAction(spec, [a]));
    }
    const base = standardExample(p);
    const cfg = parse(integrationSchema, { ...base, actions: [...base.actions, ...writes] }) as any;
    assert.doesNotThrow(() => assertIntegrationRules(cfg), REF[p]);
  }
});
