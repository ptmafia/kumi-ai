// 资源（设计 §5.7）：技能文件（skill://…，与 Skills 扩展同一批）、本体目录 kumi://ontology、两个资源模板（某一套本体的摘要、某个指标的口径）、
// MCP Apps 确认卡 ui://kumi/confirm.html。读本体都按调用者本人的权限（ACL 与对外工具同一套）。
import { fail, type Context } from "../store.ts";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { ontologySummary, SUMMARY_TOKEN_BUDGET } from "../ontology/summary.ts";
import { ontologyReadApi } from "../ontology/tools.ts";
import { entryView } from "../ontology/kumi-scope.ts";
import { loadCatalog, pickScope } from "./ontology.ts";
import { readSkillFile, skillResources } from "./skills.ts";
import { CONFIRM_RESOURCE } from "./confirm.ts";
import { UI_MIME } from "./hosts.ts";

const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });

export function listResources(o: { ui: boolean }) {
  return [
    ...skillResources(),
    { uri: "kumi://ontology", name: "kumi-ontology", title: "Kumi ontology catalog", description: "The business ontologies you can use (business names, layers, versions).", mimeType: "text/markdown" },
    ...(o.ui ? [{ uri: CONFIRM_RESOURCE, name: "kumi-confirm", title: "Kumi confirmation card", mimeType: UI_MIME }] : []),
  ];
}

export function listTemplates() {
  return [
    { uriTemplate: "kumi://ontology/{id}/summary", name: "kumi-ontology-summary", title: "Ontology summary", description: "Summary of one ontology: object types, metrics and relations with business names. id is the slug from kumi://ontology (\"core\" = shared ontology).", mimeType: "text/markdown" },
    { uriTemplate: "kumi://metric/{ontology}/{name}", name: "kumi-metric", title: "Metric definition", description: "How one metric is defined: formula, scope, dimensions and notes.", mimeType: "application/json" },
  ];
}

/** resources/read：不认得的 URI → null（调用方回 -32602） */
export async function readResource(ctx: Context, uri: string, lang: Locale, confirmHtml: () => Promise<string>, o: { /** 确认卡的专属 origin（ui.domain 只给 ChatGPT） */ uiDomain?: string; /** ChatGPT 专用的旧键，总是给（扫描时的客户端名不一定是 chatgpt；Claude 不认它） */ widgetDomain?: string } = {}): Promise<{ uri: string; mimeType: string; text: string; _meta?: Record<string, unknown> } | null> {
  const skill = readSkillFile(uri);
  if (skill) return { uri, mimeType: skill.mimeType, text: skill.text };
  if (uri === CONFIRM_RESOURCE) return { uri, mimeType: UI_MIME, text: await confirmHtml(), _meta: { ui: { csp: { connectDomains: [], resourceDomains: [] }, prefersBorder: true, ...(o.uiDomain ? { domain: o.uiDomain } : {}) }, ...(o.widgetDomain ? { "openai/widgetDomain": o.widgetDomain } : {}) } };
  if (uri === "kumi://ontology") {
    const cat = await loadCatalog(ctx);
    if (!cat.rt) return { uri, mimeType: "text/markdown", text: translate(lang, msg("这个工作空间还没有你能查看的已发布本体：先在 Kumi 里搭建并发布本体（或请有权限的人分享给你）")) };
    const text = cat.entries.map(entryView).map((e) => `- ${e.title} (\`${e.ontology}\`, v${e.v})${e.summary ? `: ${e.summary}` : ""}`).join("\n");
    return { uri, mimeType: "text/markdown", text: `# ${translate(lang, msg("你能用的本体"))}\n\n${text}` };
  }
  let m = /^kumi:\/\/ontology\/([^/]+)\/summary$/.exec(uri);
  if (m) {
    const cat = await loadCatalog(ctx);
    const { rt, entry } = await pickScope(ctx, cat, decodeURIComponent(m[1]), undefined);
    return { uri, mimeType: "text/markdown", text: `# ${entry?.title ?? ""}\n\n${ontologySummary(rt, lang, { budget: SUMMARY_TOKEN_BUDGET })}` };
  }
  m = /^kumi:\/\/metric\/([^/]+)\/([^/]+)$/.exec(uri);
  if (m) {
    const cat = await loadCatalog(ctx);
    const { rt } = await pickScope(ctx, cat, decodeURIComponent(m[1]), decodeURIComponent(m[2]));
    const out = await ontologyReadApi(asUser(ctx), rt).describe({ metric: decodeURIComponent(m[2]) });
    return { uri, mimeType: "application/json", text: JSON.stringify(out, null, 1) };
  }
  return null;
}

/** 资源读不到时的统一错误（-32602 由调用方转） */
export function unknownResource(uri: string): never {
  fail(404, "没有这个资源：{uri}", { uri: uri.slice(0, 200) });
}
