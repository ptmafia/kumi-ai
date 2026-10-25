/**
 * 帮助站覆盖检查（help/PLAN-v2.md §5.5）：几处「会长出新功能」的清单，每一项都要在 help/coverage.yaml 的 sources 里对应到一个能力——
 * 新加一个页面路由、设置分区、连接与能力的页签、MCP 工具、计费错误码或套餐权益而没写文档时，这里失败。
 * 只检查这几处清单，不做更细的追踪。能力有没有页面、页面 frontmatter 对不对，由帮助站构建时的 help/scripts/check-coverage.mjs 检查。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";

const ROOT = join(import.meta.dirname, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
const cov = parseYaml(read("help/coverage.yaml")) as { capabilities: { id: string; excluded?: boolean }[]; sources: Record<string, Record<string, string>> };
const ids = new Set(cov.capabilities.map((c) => c.id));

await setupTestDb("help-coverage");
test.after(() => teardownTestDb());

/** 一处清单里的每一项都在 sources[list] 里，且指向存在的能力；sources 里也没有清单里已经没有的项 */
function covered(list: string, items: string[], where: string) {
  const map = cov.sources[list] ?? {};
  const missing = items.filter((i) => !(i in map));
  assert.deepEqual(missing, [], `${where} 里的 ${missing.join("、")} 没写进 help/coverage.yaml 的 sources.${list}：先写帮助文档，再把它对应到一个能力 ID`);
  const stale = Object.keys(map).filter((k) => !items.includes(k));
  assert.deepEqual(stale, [], `help/coverage.yaml 的 sources.${list} 里的 ${stale.join("、")} 在 ${where} 里已经没有了：删掉`);
  for (const [k, id] of Object.entries(map)) assert.ok(ids.has(id), `sources.${list}.${k} 指向不存在的能力 ${id}`);
}

const routesSrc = read("src/app/routes.ts");
const constList = (name: string) => {
  const m = new RegExp(`export const ${name} = \\[([^\\]]*)\\]`).exec(routesSrc);
  assert.ok(m, `src/app/routes.ts 里找不到 ${name}`);
  return [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
};

test("页面路由都有文档（src/app/routes.ts 的 Route）", () => {
  const block = /export type Route =([\s\S]*?)\n(?:const|export|function)\b/.exec(routesSrc);
  assert.ok(block, "src/app/routes.ts 里找不到 export type Route");
  const names = [...new Set([...block[1].matchAll(/\bname: "([A-Za-z]+)"/g)].map((m) => m[1]))];
  assert.ok(names.length > 10, "Route 名解析不到");
  covered("routes", names, "src/app/routes.ts 的 Route");
});

test("工作空间设置的分区都有文档（SETTINGS_TABS）", () => covered("settings", constList("SETTINGS_TABS"), "SETTINGS_TABS"));

test("连接与能力的页签都有文档（CONNECTION_TABS）", () => covered("connection_tabs", constList("CONNECTION_TABS"), "CONNECTION_TABS"));

test("Kumi MCP 的工具都有文档", async () => {
  const { ALL_TOOLS } = await import("../server/mcp-server/server.ts");
  covered("mcp_tools", ALL_TOOLS.map((t) => t.name), "server/mcp-server 的 ALL_TOOLS");
});

test("计费错误码都有文档（BILLING_ERROR_CODES）", async () => {
  const { BILLING_ERROR_CODES } = await import("../shared/billing/errors.ts");
  covered("billing_errors", [...BILLING_ERROR_CODES], "BILLING_ERROR_CODES");
});

test("套餐权益都有文档（ENTITLEMENT_FIELDS）", async () => {
  const { ENTITLEMENT_FIELDS } = await import("../shared/billing/entitlements.ts");
  covered("entitlements", ENTITLEMENT_FIELDS.map((f) => f.key), "ENTITLEMENT_FIELDS");
});
