// 每页的 Markdown 版：/zh/start/first-answer.md（给 Kumi 产品内的 read_help、外部 Agent，以及想复制原文的人）
import type { APIRoute, GetStaticPaths } from "astro";
import { getCollection, type CollectionEntry } from "astro:content";
import { toMarkdown } from "../markdown";

export const getStaticPaths: GetStaticPaths = async () => {
  const docs = await getCollection("docs");
  const all = new Map(docs.map((d) => [d.id, d]));
  return docs.map((entry) => ({ params: { slug: entry.id }, props: { entry, all } }));
};

export const GET: APIRoute = ({ props }) => {
  const { entry, all } = props as { entry: CollectionEntry<"docs">; all: Map<string, CollectionEntry<"docs">> };
  return new Response(toMarkdown(entry, all), { headers: { "Content-Type": "text/markdown; charset=utf-8" } });
};
