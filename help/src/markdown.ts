// 每页的 Markdown 版与 llms.txt 共用：把一篇文章写成「# 标题 + 一句话 + 正文」，站内链接换成绝对地址。
import type { CollectionEntry } from "astro:content";

export const SITE = (import.meta.env.SITE ?? "").replace(/\/+$/, "");

/** 页面地址（带语言前缀、以 / 结尾）。entry.id 形如 zh/start/first-answer，首页是 zh */
export const pageUrl = (id: string) => `${SITE}/${id}/`;
export const mdUrl = (id: string) => `${SITE}/${id}.md`;

/** 正文里的站内链接（/zh/...、/screenshots/...）换成绝对地址，脱离站点也能用 */
const absolutize = (body: string) => body.replace(/\]\((\/[^)\s]*)\)/g, (_m, p: string) => `](${SITE}${p})`);

export function toMarkdown(entry: CollectionEntry<"docs">): string {
  const { title, description } = entry.data;
  const head = [`# ${title}`, "", description ? `> ${description}` : "", "", `原文 / Source: ${pageUrl(entry.id)}`, ""].join("\n");
  // 首页是 MDX 组件拼的，没有可读正文
  const body = (entry.body ?? "").replace(/^import .*$/gm, "").trim();
  return `${head}\n${absolutize(body)}\n`;
}
