// 一种语言的全部文章拼成一份 Markdown（llms-full.txt），按侧栏顺序；生成参考的表格以 Markdown 输出。
import type { APIRoute, GetStaticPaths } from "astro";
import { getCollection } from "astro:content";
import { ALL_SLUGS } from "../../nav.mjs";
import { toMarkdown } from "../../markdown";

export const getStaticPaths: GetStaticPaths = () => ["zh", "en", "ja"].map((lang) => ({ params: { lang } }));

export const GET: APIRoute = async ({ params }) => {
  const docs = new Map((await getCollection("docs")).map((d) => [d.id, d]));
  const parts = ALL_SLUGS.map((slug: string) => docs.get(`${params.lang}/${slug}`))
    .filter((d) => d !== undefined)
    .map((d) => toMarkdown(d, docs));
  return new Response(parts.join("\n\n---\n\n"), { headers: { "Content-Type": "text/plain; charset=utf-8" } });
};
