// /agent/index.json：机器可读参考的目录，加上全站页面清单（/agent/pages.json）与 llms 系列的地址。
import type { APIRoute } from "astro";
import { AGENT_FILES } from "../../reference";
import { SITE } from "../../markdown";

const ABOUT: Record<string, string> = {
  "mcp.json": "Kumi MCP server: tools (input/output schema, scope, confirmation), resources, resource templates, prompts, skills, scopes, instructions",
  "oauth.json": "OAuth discovery endpoints, scopes, token lifetimes, rate limits",
  "openapi.json": "Public REST API (OpenAPI 3.1, API key)",
  "errors.json": "Error codes: HTTP status, meaning and what to do (zh/en/ja), troubleshooting page",
  "limits.json": "Limits and quotas with their current values",
  "plans.json": "Plan entitlements (USD)",
  "skill-format.json": "Skill package format: SKILL.md frontmatter, metadata.env, size limits",
  "ontology.schema.json": "JSON Schema of the ontology export format kumi.ontology/1",
  "app-manifest.schema.json": "JSON Schema of kumi-app.json and its permission scopes",
  "integration.schema.json": "JSON Schema of an integration definition",
  "cards.schema.json": "JSON Schema of interactive cards (show_card) and each card type's data",
};

export const GET: APIRoute = () =>
  new Response(
    JSON.stringify(
      {
        files: Object.keys(AGENT_FILES).map((f) => ({ url: `${SITE}/agent/${f}`, about: ABOUT[f] ?? "" })),
        pages: `${SITE}/agent/pages.json`,
        llms: `${SITE}/llms.txt`,
        llmsFull: ["zh", "en", "ja"].map((l) => `${SITE}/${l}/llms-full.txt`),
        llmsDev: ["zh", "en", "ja"].map((l) => `${SITE}/${l}/llms-dev.txt`),
      },
      null,
      2,
    ),
    { headers: { "Content-Type": "application/json; charset=utf-8" } },
  );
