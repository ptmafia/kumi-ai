// llms.txt（https://llmstxt.org/）：给 Agent 的目录。三种语言各一节，每篇一行「标题 + Markdown 地址 + 一句话」；
// 全文在 /<语言>/llms-full.txt。缺译的页面只列在中文里（中文是源语言）。
import type { APIRoute } from "astro";
import { getCollection } from "astro:content";
import { DEV_GROUPS, TAIL, USE_GROUPS } from "../nav.mjs";
import { mdUrl, SITE } from "../markdown";

const LANGS = [
  { key: "zh", name: "简体中文", col: 0, use: "使用 Kumi", dev: "开发者" },
  { key: "en", name: "English", col: 1, use: "Use Kumi", dev: "Developers" },
  { key: "ja", name: "日本語", col: 2, use: "Kumi を使う", dev: "開発者" },
] as const;

export const GET: APIRoute = async () => {
  const docs = new Map((await getCollection("docs")).map((d) => [d.id, d]));
  const out: string[] = [
    "# Kumi 帮助中心 / Kumi Help Center",
    "",
    "> Kumi 是面向营销与增长团队的 AI 工作空间：一句话问数，Kumi 按团队的口径算出答案和下一步，人只做确认。这里是 Kumi 的使用帮助与开发者文档（简体中文为源语言，另有 English、日本語）。",
    "",
    "Kumi is an AI workspace for marketing and growth teams. Every page below is available as Markdown at the listed URL. Full text per language: " +
      LANGS.map((l) => `${SITE}/${l.key}/llms-full.txt`).join(", "),
    "",
  ];
  for (const l of LANGS) {
    out.push(`## ${l.name}`, "");
    const sections: [string, readonly (readonly [string, string, string, string[]])[]][] = [
      [l.use, USE_GROUPS],
      [l.dev, DEV_GROUPS],
    ];
    for (const [area, groups] of sections) {
      for (const g of groups) {
        const lines = g[3]
          .map((slug) => docs.get(`${l.key}/${slug}`))
          .filter((d) => d !== undefined)
          .map((d) => `- [${d.data.title}](${mdUrl(d.id)})${d.data.description ? `: ${d.data.description}` : ""}`);
        if (lines.length) out.push(`### ${area} · ${g[l.col]}`, "", ...lines, "");
      }
    }
    for (const t of TAIL) {
      const d = docs.get(`${l.key}/${t[3]}`);
      if (d) out.push(`### ${t[l.col]}`, "", `- [${d.data.title}](${mdUrl(d.id)})`, "");
    }
  }
  return new Response(out.join("\n"), { headers: { "Content-Type": "text/plain; charset=utf-8" } });
};
