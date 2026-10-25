// 每页的 Markdown 版与 llms 系列共用：把一篇文章写成「# 标题 + 一句话 + 正文」，站内链接换成绝对地址。
// MDX 里的组件按同一份数据换成 Markdown（参考表、示例 JSON、场景组合表、分区卡片……），Agent 读 .md 也能拿到完整内容。
import type { CollectionEntry } from "astro:content";
import { errorTable, exampleText, limitTable, mcpResourceSections, mcpToolSections, oauthSections, planTable, restSections, schemaSections, sectionsMd, tableMd } from "./reference";
import { assetCardMd, loopMd, scenarioMd, sectionMd, sectionSlugs } from "./components-data";
import { langOf, ui, type Lang } from "./ui";

export const SITE = (import.meta.env.SITE ?? "").replace(/\/+$/, "");

/** 页面地址（带语言前缀、以 / 结尾）。entry.id 形如 zh/start/first-answer，首页是 zh */
export const pageUrl = (id: string) => `${SITE}/${id}/`;
export const mdUrl = (id: string) => `${SITE}/${id}.md`;

/** 正文里的站内链接（/zh/...、/screenshots/...）换成绝对地址，脱离站点也能用 */
const absolutize = (body: string) => body.replace(/\]\((\/[^)\s]*)\)/g, (_m, p: string) => `](${SITE}${p})`);

type Docs = Map<string, CollectionEntry<"docs">>;
type Props = Record<string, string | undefined>;

/** `a="x" b={3}` → { a: "x", b: "3" } */
function propsOf(src: string): Props {
  const out: Props = {};
  for (const m of src.matchAll(/(\w+)=(?:"([^"]*)"|\{([^}]*)\})/g)) out[m[1]] = m[2] ?? m[3]?.trim().replace(/^["'`]|["'`]$/g, "");
  return out;
}

/** 参考页对应的机器可读文件（页尾那一行） */
const MACHINE: Record<string, string[]> = {
  "dev/ref/mcp-tools": ["mcp.json"],
  "dev/ref/mcp-resources": ["mcp.json"],
  "dev/ref/oauth": ["oauth.json"],
  "dev/ref/rest": ["openapi.json"],
  "dev/ref/skill-format": ["skill-format.json"],
  "dev/ref/app-manifest": ["app-manifest.schema.json"],
  "dev/ref/cards": ["cards.schema.json"],
  "dev/ref/integration": ["integration.schema.json"],
  "dev/ref/ontology-schema": ["ontology.schema.json"],
  "dev/ref/errors": ["errors.json"],
  "dev/ref/limits": ["limits.json", "plans.json"],
};

/** 一个组件 → Markdown；不认识的组件原样去掉标签 */
function componentMd(name: string, p: Props, lang: Lang, docs: Docs, self: string): string {
  switch (name) {
    case "McpToolTable":
      return sectionsMd(mcpToolSections(lang));
    case "McpResources":
      return sectionsMd(mcpResourceSections(lang));
    case "OAuthRef":
      return sectionsMd(oauthSections(lang));
    case "RestRef":
      return sectionsMd(restSections(lang));
    case "SchemaDoc":
      return sectionsMd(schemaSections(p.schema ?? "", lang));
    case "ErrorTable":
      return tableMd(errorTable(lang, { kind: p.kind }));
    case "LimitTable":
      return tableMd(limitTable(lang, { group: p.group }));
    case "PlanTable":
      return tableMd(planTable(lang));
    case "Example": {
      const text = exampleText(p.file ?? "");
      return text === null ? "" : `${p.title ?? p.file}:\n\n\`\`\`json\n${text.trim()}\n\`\`\``;
    }
    case "GeneratedNote":
      return `Generated from code (npm run gen:help-ref). Machine-readable: ${(p.files ?? "").split(",").map((f) => `${SITE}/agent/${f.trim()}`).join(" ")}`;
    case "Anchor":
      return `<a id="${p.id}"></a>`;
    case "ScenarioAssets":
      return `**${ui(lang, "scenarioAssets")}**\n\n${scenarioMd(p, lang)}`;
    case "AssetCard":
      return assetCardMd(p, lang);
    case "LoopDiagram":
      return loopMd(lang);
    case "SectionCards":
      return sectionMd(sectionSlugs(p, self), lang, docs);
    default:
      return "";
  }
}

export function toMarkdown(entry: CollectionEntry<"docs">, docs: Docs = new Map()): string {
  const { title, description } = entry.data;
  const lang = langOf(entry.id.split("/")[0]);
  const slug = entry.id.replace(/^(zh|en|ja)\/?/, "");
  const head = [`# ${title}`, "", description ? `> ${description}` : "", "", `${ui(lang, "sourceLine")} / Source: ${pageUrl(entry.id)}`, ""].join("\n");
  let body = (entry.body ?? "").replace(/^import .*$/gm, "").trim();
  // 自闭合组件 <Name a="x" />；成对的 <Name …>…</Name>（例如 <CardGrid>）只去掉标签、保留里面的内容
  body = body.replace(/<([A-Z][A-Za-z]*)((?:\s+\w+=(?:"[^"]*"|\{[^}]*\}))*)\s*\/>/g, (_m, name: string, attrs: string) => componentMd(name, propsOf(attrs), lang, docs, slug));
  body = body.replace(/<\/?[A-Z][A-Za-z]*(?:\s+\w+=(?:"[^"]*"|\{[^}]*\}))*\s*>/g, "");
  const tail: string[] = [];
  const phil = ((entry.data.philosophy ?? []) as string[]).filter((p) => `philosophy/${p}` !== slug && !body.includes(`/philosophy/${p}/`) && !body.includes(`/philosophy/${p})`));
  if (phil.length)
    tail.push(
      `## ${ui(lang, "relatedPhilosophy")}`,
      "",
      ...phil.map((p) => {
        const d = docs.get(`${lang}/philosophy/${p}`) ?? docs.get(`zh/philosophy/${p}`);
        return `- [${d?.data.title ?? p}](/${lang}/philosophy/${p}/)`;
      }),
      "",
    );
  const machine = MACHINE[slug] ?? [];
  tail.push(`${ui(lang, "machineReadable")}: ${(machine.length ? machine : ["index.json"]).map((f) => `${SITE}/agent/${f}`).join(" ")}`);
  return `${head}\n${absolutize(body.replace(/\n{3,}/g, "\n\n"))}\n\n${absolutize(tail.join("\n"))}\n`;
}
