// ChatGPT 深度研究 / 公司知识兼容的只读工具 search 与 fetch（设计 §5.2、§2.3 第 7 条）：用原名。
// search：本体目录（本体、类型、指标）+ 你看得到的工作空间资产（页面、文件、消息、数据表、应用、对话；与 Kumi 的 search_assets 同一套权限检索）。
// fetch：按 search 给的 id 取全文。对话只认 Kumi 主助手的（外部只开放 Kumi，设计 D4）。
import { fail, type Context } from "../../store.ts";
import { repo } from "../../db/data-source.ts";
import { Sessions } from "../../db/entities.ts";
import { msg, translate } from "../../../shared/i18n/index.ts";
import { searchCatalog } from "../../ontology/kumi-scope.ts";
import { ontologySummary, SUMMARY_TOKEN_BUDGET } from "../../ontology/summary.ts";
import { describeOverview, ontologyReadApi } from "../../ontology/tools.ts";
import { fence, kumiLink, result } from "../format.ts";
import { loadCatalog, pickScope } from "../ontology.ts";
import type { McpTool } from "../types.ts";

const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });

/** 对话是不是 Kumi 主助手的（外部只开放 Kumi） */
async function kumiConversation(ctx: Context, id: string): Promise<boolean> {
  const s = await repo(Sessions).findOne({ where: { id, workspaceId: ctx.workspaceId }, select: { id: true, agentId: true } });
  return !!s && (ctx.agentScope ?? []).includes(s.agentId);
}

const search: McpTool = {
  name: "search",
  title: "Search Kumi",
  description: "Search the team's Kumi workspace: business ontologies, metrics and object types, plus pages, files, messages, tables and Kumi conversations you can see. Returns ids for fetch.",
  inputSchema: { type: "object", properties: { query: { type: "string", minLength: 1, maxLength: 200 } }, required: ["query"], additionalProperties: false },
  outputSchema: { type: "object", properties: { results: { type: "array", items: { type: "object", properties: { id: { type: "string" }, title: { type: "string" }, url: { type: "string" } }, required: ["id", "title", "url"] } } }, required: ["results"], additionalProperties: true },
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true },
  scope: "kumi:read",
  data: true,
  async run(c) {
    const q = String(c.args.query ?? "").trim();
    const results: { id: string; title: string; url: string }[] = [];
    const cat = await loadCatalog(c.ctx);
    if (cat.rt) {
      for (const e of searchCatalog(cat.entries, q).slice(0, 5)) results.push({ id: `ontology:${e.slug}`, title: e.title, url: kumiLink(c.base, e.layer === "core" ? "#/ontology/core" : `#/ontology/${encodeURIComponent(e.id)}`) });
      const ov = (await describeOverview(asUser(c.ctx), cat.rt, { q })) as Record<string, { name: string; title: string }[] | unknown>;
      for (const m of ((ov.metrics as { name: string; title: string }[]) ?? []).slice(0, 5)) results.push({ id: `metric:${m.name}`, title: m.title, url: kumiLink(c.base, "#/ontology") });
      for (const t of ((ov.types as { name: string; title: string }[]) ?? []).slice(0, 5)) results.push({ id: `type:${t.name}`, title: t.title, url: kumiLink(c.base, "#/ontology") });
    }
    const { searchAssets } = await import("../../engine/workspace-assets.ts");
    const hits = await searchAssets(asUser(c.ctx), { query: q });
    for (const h of hits.results) {
      if (h.kind === "conversation" && !(await kumiConversation(c.ctx, h.id))) continue;
      if (h.kind === "folder" || h.kind === "ontology") continue;
      results.push({ id: `asset:${h.id}`, title: h.name, url: kumiLink(c.base, h.kind === "conversation" ? `#/c/${encodeURIComponent(h.id)}` : `#/assets/${encodeURIComponent(h.id)}`) });
    }
    const head = results.length ? translate(c.lang, msg("找到 {n} 条结果："), { n: results.length }) : translate(c.lang, msg("没有找到相关的内容。"));
    return result(c.lang, [head, results.length ? fence(c.lang, "Kumi · search", results.map((r) => `- ${r.title} (id: ${r.id})`).join("\n")) : null], { results }, { untrusted: ["/results"] });
  },
};

const fetchTool: McpTool = {
  name: "fetch",
  title: "Read from Kumi",
  description: "Read the full content of a search result by its id.",
  inputSchema: { type: "object", properties: { id: { type: "string", minLength: 1, maxLength: 300 } }, required: ["id"], additionalProperties: false },
  outputSchema: { type: "object", properties: { id: { type: "string" }, title: { type: "string" }, text: { type: "string" }, url: { type: "string" }, metadata: { type: "object" } }, required: ["id", "title", "text", "url"], additionalProperties: true },
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true },
  scope: "kumi:read",
  data: true,
  async run(c) {
    const id = String(c.args.id ?? "");
    const [kind, ...rest] = id.split(":");
    const ref = rest.join(":");
    let title = "";
    let text = "";
    let url = kumiLink(c.base, "#/");
    if (kind === "ontology" || kind === "metric" || kind === "type") {
      const cat = await loadCatalog(c.ctx);
      if (kind === "ontology") {
        const { rt, entry } = await pickScope(c.ctx, cat, ref, undefined);
        title = entry?.title ?? ref;
        text = ontologySummary(rt, c.lang, { budget: SUMMARY_TOKEN_BUDGET });
        url = kumiLink(c.base, "#/ontology");
      } else {
        const { rt } = await pickScope(c.ctx, cat, undefined, ref);
        const out = await ontologyReadApi(asUser(c.ctx), rt).describe(kind === "metric" ? { metric: ref } : { type: ref });
        title = ref;
        text = JSON.stringify(out, null, 1);
        url = kumiLink(c.base, "#/ontology");
      }
    } else if (kind === "asset") {
      const { workspaceAsset } = await import("../../engine/workspace-assets.ts");
      const a = await workspaceAsset(c.ctx, ref);
      if (a.kind === "conversation" && !(await kumiConversation(c.ctx, a.id))) fail(404, "找不到这项内容：它不存在、已被删除，或当前用户没有查看权限");
      const { readReference } = await import("../../engine/references.ts");
      const r = (await readReference(asUser(c.ctx), "", a.id, 0, { access: "workspace" })) as Record<string, unknown>;
      title = a.name;
      text = typeof r.content === "string" ? r.content : typeof r.text === "string" ? r.text : JSON.stringify(r, null, 1);
      url = kumiLink(c.base, a.kind === "conversation" ? `#/c/${encodeURIComponent(a.id)}` : `#/assets/${encodeURIComponent(a.id)}`);
    } else fail(404, "找不到这项内容：它不存在、已被删除，或当前用户没有查看权限");
    return result(c.lang, [`# ${title}`, fence(c.lang, `Kumi · ${title}`, text.slice(0, 60_000))], { id, title, text: text.slice(0, 60_000), url, metadata: { kind } }, { untrusted: ["/text", "/title"] });
  },
};

export const COMPAT_TOOLS: McpTool[] = [search, fetchTool];
