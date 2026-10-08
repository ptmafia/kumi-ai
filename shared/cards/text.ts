// 卡片的文字版（Markdown）：存成资产时的正文（搜索、摘要、导出照常用）、卡片渲染不出来时的兜底原文。
// 只用卡片自己的内容，不加界面文案（存下来的正文不随界面语言变）。
import type { ResolvedCard } from "./types.ts";

const num = (v: unknown) => (typeof v === "number" ? (Number.isInteger(v) ? String(v) : String(Number(v.toFixed(4)))) : v === null || v === undefined ? "—" : String(v));
const cell = (v: unknown) => num(v).replace(/\|/g, "\\|").replace(/\n/g, " ");
const htmlText = (html: string) =>
  html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>|<\/(p|div|h\d|li|tr)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

function table(columns: { key: string; label: string }[], rows: Record<string, unknown>[]): string {
  if (!columns.length) return "";
  return [`| ${columns.map((c) => cell(c.label)).join(" | ")} |`, `| ${columns.map(() => "---").join(" | ")} |`, ...rows.map((r) => `| ${columns.map((c) => cell(r[c.key])).join(" | ")} |`)].join("\n");
}

export function cardToMarkdown(card: ResolvedCard): string {
  const d = card.data as any;
  const out: string[] = [`## ${card.title}`];
  if (card.subtitle) out.push(card.subtitle);
  switch (card.type) {
    case "kpi":
      out.push(d.items.map((i: any) => `- ${i.label}：${num(i.value)}${i.unit && !i.unit.includes(":") && i.unit !== "percent" ? " " + i.unit : ""}${i.compare ? `（${i.compare.label} ${num(i.compare.value)}）` : ""}`).join("\n"));
      break;
    case "table":
      out.push(table(d.columns, d.rows));
      break;
    case "chart":
      out.push(table([d.x, ...d.series], d.rows));
      break;
    case "compare":
      for (const i of d.items) out.push(`### ${i.title}`, i.body, ...(i.meta?.length ? [i.meta.map((m: any) => `${m.label}：${m.value}`).join(" · ")] : []));
      break;
    case "checklist":
      out.push(d.items.map((i: any) => `- ${i.severity ? `[${i.severity}] ` : ""}${i.text}${i.detail ? `：${i.detail}` : ""}`).join("\n"));
      break;
    case "timeline":
      out.push(d.items.map((i: any) => `- ${i.start}${i.end ? `–${i.end}` : ""} ${i.title}${i.channel ? ` · ${i.channel}` : ""}${i.status ? ` · ${i.status}` : ""}`).join("\n"));
      break;
    case "diff":
      out.push(d.rows.map((r: any) => `- ${r.label}：${num(r.before)} → ${num(r.after)}`).join("\n"));
      break;
    case "meta_ad":
      out.push(`**${d.pageName}**`, d.primaryText, ...(d.headline ? [`**${d.headline}**`] : []), ...(d.description ? [d.description] : []), d.linkUrl);
      break;
    case "google_ad":
      out.push(d.headlines.map((h: string) => `- ${h}`).join("\n"), d.descriptions.map((x: string) => `- ${x}`).join("\n"), d.finalUrl);
      break;
    case "email":
      out.push(`${d.fromName} <${d.fromAddress}>`, `**${d.subject}**`, ...(d.preheader ? [d.preheader] : []), d.text || (d.html ? htmlText(d.html) : ""));
      break;
    case "channel_post":
      out.push(`**${d.platform} · ${d.account}**`, d.text, ...(d.link ? [d.link] : []));
      break;
  }
  if (card.note) out.push(card.note);
  return out.filter((x) => x !== "").join("\n\n");
}
