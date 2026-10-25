// /agent/pages.json：全站页面清单（按侧栏顺序，三种语言），每页的标题、一句话、类型、读者、能力 ID、相关理念、地址与 Markdown 地址。
// 帮助站的覆盖检查（scripts/check-coverage.mjs）在构建后读它。
import type { APIRoute } from "astro";
import { getCollection } from "astro:content";
import { ALL_SLUGS } from "../../nav.mjs";
import { mdUrl, pageUrl } from "../../markdown";

export const GET: APIRoute = async () => {
  const docs = new Map((await getCollection("docs")).map((d) => [d.id, d]));
  const pages = ["zh", "en", "ja"].flatMap((lang) =>
    ["", ...ALL_SLUGS].flatMap((slug: string) => {
      const id = slug ? `${lang}/${slug}` : lang;
      const d = docs.get(id);
      if (!d) return [];
      const placeholder = /^\s*待写。?\s*$/.test(d.body ?? "");
      return [
        {
          lang,
          slug,
          title: d.data.title,
          description: d.data.description ?? "",
          type: d.data.type ?? null,
          audience: d.data.audience ?? null,
          capabilities: d.data.capabilities ?? [],
          philosophy: d.data.philosophy ?? [],
          url: pageUrl(id),
          markdown: mdUrl(id),
          ...(placeholder ? { placeholder: true } : {}),
        },
      ];
    }),
  );
  return new Response(JSON.stringify({ pages }, null, 2), { headers: { "Content-Type": "application/json; charset=utf-8" } });
};
