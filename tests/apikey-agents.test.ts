// API Key 的「可访问的 Agent」：207 个 Agent 时用共用的多选列表（搜索、已选在前、已选 n / 共 m、最多 50 个、限高）。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";

(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {} };
const { ApiKeyAgentScope } = await import("../src/features/settings/apiKeys/ApiKeysPage.tsx");

const agents = Array.from({ length: 207 }, (_, i) => ({ id: "a" + i, kind: "agent", name: "Agent " + i, data: { description: "描述 " + i, status: i % 3 ? "ready" : "draft" } }));

test("ApiKeyAgentScope：搜索框、已选 n / 共 m、上限说明、限高；已勾选的排在最前", () => {
  const html = renderToStaticMarkup(h(ApiKeyAgentScope, { agents: agents as any, value: ["a100", "a5"], onChange: () => {} }));
  assert.match(html, /type="search"/);
  assert.match(html, /已选 2 \/ 共 207/);
  assert.match(html, /最多 50 个/);
  assert.match(html, /max-h-/);
  assert.match(html, /不勾选表示可访问全部 Agent/);
  assert.ok(html.indexOf("Agent 100") < html.indexOf("Agent 0<") || html.indexOf("Agent 100") < html.indexOf(">Agent 0"), "已选的排在最前");
});

test("ApiKeyAgentScope：选满 50 个后没勾的禁用并说明", () => {
  const full = renderToStaticMarkup(h(ApiKeyAgentScope, { agents: agents as any, value: agents.slice(0, 50).map((a) => a.id), onChange: () => {} }));
  assert.match(full, /已选满 50 个/);
  assert.match(full, /aria-checked="false"[^>]*disabled=""/);
});
