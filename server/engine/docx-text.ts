// Word 文档（.docx）的正文（学一下，docs/superpowers/specs/2026-10-26-l-design.md §1）：docx 是 ZIP，正文在 word/document.xml。
// 只取段落文字（<w:p> 一段一行，<w:t> 是字，<w:tab/> 是制表、<w:br/> 是换行），不管样式、表格结构、页眉页脚与批注。
// 解压走限量的 safeUnzip（只解 document.xml，解压后 ≤ 20 MB）；读不出来返回 null（调用方按「读不出文字」处理）。
import { strFromU8 } from "fflate";
import { safeUnzip } from "./safe-zip.ts";

const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
export const isDocx = (u: { name: string; mimeType: string }) => u.mimeType === DOCX_MIME || /\.docx$/i.test(u.name);

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decode = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => (e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : (ENTITIES[e] ?? m)));

/** document.xml → 段落文字（一段一行，空段去掉） */
export function docxXmlText(xml: string): string {
  return xml
    .split(/<\/w:p>/)
    .map((p) =>
      [...p.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:(tab|br|cr)\b[^>]*\/>/g)]
        .map((m) => (m[2] === "tab" ? "\t" : m[2] ? "\n" : decode(m[1] ?? "")))
        .join("")
        .trim(),
    )
    .filter(Boolean)
    .join("\n");
}

/** .docx 字节 → 正文；不是合法的 docx、没有 document.xml 时 null */
export function docxText(bytes: Uint8Array): string | null {
  try {
    const files = safeUnzip(bytes, { filter: (f) => f.name === "word/document.xml", maxTotalBytes: 20 * 1024 * 1024, maxEntryBytes: 20 * 1024 * 1024 });
    const xml = files["word/document.xml"];
    if (!xml) return null;
    const text = docxXmlText(strFromU8(xml));
    return text || null;
  } catch {
    return null;
  }
}
