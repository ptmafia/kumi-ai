// 开发者全文（llms-dev.txt）：只含开发者区（概念、快速开始、指南、参考、配方），给编程 Agent 一次读完。缺译的页面用中文原文。
import type { APIRoute, GetStaticPaths } from "astro";
import { getCollection } from "astro:content";
import { DEV_SLUGS } from "../../nav.mjs";
import { toMarkdown } from "../../markdown";

export const getStaticPaths: GetStaticPaths = () => ["zh", "en", "ja"].map((lang) => ({ params: { lang } }));

export const GET: APIRoute = async ({ params }) => {
  const docs = new Map((await getCollection("docs")).map((d) => [d.id, d]));
  const parts = DEV_SLUGS.map((slug: string) => docs.get(`${params.lang}/${slug}`) ?? docs.get(`zh/${slug}`))
    .filter((d) => d !== undefined)
    .map((d) => toMarkdown(d, docs));
  return new Response(parts.join("\n\n---\n\n"), { headers: { "Content-Type": "text/plain; charset=utf-8" } });
};
