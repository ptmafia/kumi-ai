// llms.txt（https://llmstxt.org/，蓝图 §5.6）：给 Agent 的全站目录。
// - 「For agents: start here」放最前：机器可读参考（/agent/*.json）、配方（每个配方一行：页面地址#标题锚点，附 Markdown 版地址）、开发者全文。
// - 然后三种语言各一节，分区顺序与侧栏一致（理念 → 开始 → 场景 → 各类资产 → 团队与账户 → 排查 → 开发者），
//   每篇一行「[标题](Markdown 地址): 一句话（type · for）」。缺译的页面只列在中文节里（中文是源语言）。
// Kumi 产品内的 read_help 工具读这个文件挑页面（server/engine/read-help.ts）：节标题「## 简体中文 / ## English / ## 日本語」不要改。
import type { APIRoute } from "astro";
import { getCollection, render, type CollectionEntry } from "astro:content";
import { DEV_GROUPS, TAIL, USE_GROUPS } from "../nav.mjs";
import { mdUrl, pageUrl, SITE } from "../markdown";

const LANGS = [
  { key: "zh", name: "简体中文", col: 0, use: "使用 Kumi", dev: "开发者" },
  { key: "en", name: "English", col: 1, use: "Use Kumi", dev: "Developers" },
  { key: "ja", name: "日本語", col: 2, use: "Kumi を使う", dev: "開発者" },
] as const;

const AGENT_FILES: [string, string][] = [
  ["mcp.json", "Kumi MCP server: tools, resources, prompts, skills, required scopes"],
  ["openapi.json", "REST API (OpenAPI 3.1)"],
  ["errors.json", "Error codes"],
  ["limits.json", "Limits and quotas"],
  ["plans.json", "Plan entitlements"],
  ["oauth.json", "OAuth discovery and scopes"],
  ["skill-format.json", "Skill package format"],
  ["ontology.schema.json", "Ontology definition (kumi.ontology/1)"],
  ["app-manifest.schema.json", "App manifest (kumi-app.json)"],
  ["integration.schema.json", "Integration definition"],
  ["cards.schema.json", "Interactive cards"],
];

/** 配方页里每个配方：编号开头的二级标题（「## 12. 建……」「## 7a. ……」），锚点用页面渲染时生成的标题 id（和页面上的一致） */
async function recipes(d: CollectionEntry<"docs">): Promise<{ title: string; id: string }[]> {
  const { headings } = await render(d);
  return headings.filter((h) => h.depth === 2 && /^\d+[a-z]?\.\s/.test(h.text)).map((h) => ({ title: h.text, id: h.slug }));
}

export const GET: APIRoute = async () => {
  const docs = new Map((await getCollection("docs")).map((d) => [d.id, d]));
  const out: string[] = [
    "# Kumi 帮助中心 / Kumi Help Center",
    "",
    "> Kumi 是营销与增长团队的 AI 工作空间。一切都是资产：报告与数据表、会实时取数的本体与指标、会运行的自动化、应用、技能、连接与 Agent；场景由资产组合而成，资产又成为 Kumi 的上下文，所以越用越懂你的业务。Kumi is the AI workspace for marketing and growth teams: everything you build is an asset, scenarios are combinations of assets, and assets become Kumi's context.",
    "",
    "## For agents: start here",
    "",
    ...AGENT_FILES.map(([f, about]) => `- ${about}: ${SITE}/agent/${f}`),
    `- Index of machine-readable files and all pages: ${SITE}/agent/index.json`,
    `- Developer docs in one file: ${SITE}/en/llms-dev.txt (中文 ${SITE}/zh/llms-dev.txt · 日本語 ${SITE}/ja/llms-dev.txt)`,
    `- Full text per language: ${LANGS.map((l) => `${SITE}/${l.key}/llms-full.txt`).join(" ")}`,
  ];
  for (const l of LANGS) {
    const rs: string[] = [];
    for (const s of ["dev/recipes/read", "dev/recipes/write", "dev/recipes/build"]) {
      const d = docs.get(`${l.key}/${s}`);
      if (d) for (const r of await recipes(d)) rs.push(`- ${r.title}: ${pageUrl(d.id)}#${r.id} (Markdown: ${mdUrl(d.id)})`);
    }
    if (rs.length) out.push("", `### Recipes (${l.name})`, "", ...rs);
  }
  out.push("");
  for (const l of LANGS) {
    out.push(`## ${l.name}`, "");
    const line = (d: CollectionEntry<"docs">) =>
      `- [${d.data.title}](${mdUrl(d.id)})${d.data.description ? `: ${d.data.description}` : ""}${d.data.type || d.data.audience ? ` (${[d.data.type, d.data.audience && `for: ${d.data.audience}`].filter(Boolean).join(" · ")})` : ""}`;
    const sections: [string, readonly (readonly [string, string, string, string[]])[]][] = [
      [l.use, USE_GROUPS],
      [l.dev, DEV_GROUPS],
    ];
    for (const [area, groups] of sections)
      for (const g of groups) {
        const lines = g[3]
          .map((slug) => docs.get(`${l.key}/${slug}`))
          .filter((d) => d !== undefined)
          .map(line);
        if (lines.length) out.push(`### ${area} · ${g[l.col]}`, "", ...lines, "");
      }
    const tail = TAIL.map((t) => docs.get(`${l.key}/${t[3]}`)).filter((d) => d !== undefined);
    if (tail.length) out.push(`### ${TAIL.map((t) => t[l.col]).join(" / ")}`, "", ...tail.map(line), "");
  }
  return new Response(out.join("\n"), { headers: { "Content-Type": "text/plain; charset=utf-8" } });
};
