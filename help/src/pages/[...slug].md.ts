// 每页的 Markdown 版：/zh/start/first-answer.md（给 Kumi 产品内问答、外部 Agent，以及想复制原文的人）
import type { APIRoute, GetStaticPaths } from "astro";
import { getCollection, type CollectionEntry } from "astro:content";
import { toMarkdown } from "../markdown";

export const getStaticPaths: GetStaticPaths = async () => {
  const docs = await getCollection("docs");
  return docs.map((entry) => ({ params: { slug: entry.id }, props: { entry } }));
};

export const GET: APIRoute = ({ props }) =>
  new Response(toMarkdown((props as { entry: CollectionEntry<"docs"> }).entry), {
    headers: { "Content-Type": "text/markdown; charset=utf-8" },
  });
