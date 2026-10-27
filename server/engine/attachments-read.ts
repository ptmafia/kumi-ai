// read_attachment：把会话里用户上传的 CSV / TSV / XLSX / JSON 附件解析成结构化的行（spec 2026-10-08-interactive-ui-design.md §16.1 第 8 条）。
// 不需要沙箱；附件按会话存盘（server/engine/uploads.ts），只读本会话已发送的附件。解析与上限在 server/engine/tabular.ts。
import type { Context } from "../store";
import { listUploads, readUpload } from "./uploads";
import { readTable, tableFormatOf } from "./tabular";
import { ATTACHMENT_SNAPSHOT_NOTE } from "./attachment-query.ts";

export async function readAttachment(
  ctx: Context,
  sessionId: string,
  p: { id: string; sheet?: string; offset?: number; limit?: number },
): Promise<Record<string, unknown>> {
  const sent = (await listUploads(ctx, sessionId)).filter((u) => !u.pending);
  const key = String(p.id ?? "").trim();
  const u = sent.find((x) => x.id === key) ?? sent.filter((x) => x.name === key || x.sandboxName === key).at(-1);
  // i18n-ignore：以下错误给模型看（工具错误），不经接口返回
  if (!u) throw new Error(`本会话里没有这个附件：${key}。本会话的附件：${sent.map((x) => `${x.name}（${x.id}）`).join("、") || "（没有）"}`);
  if (!tableFormatOf(u)) throw new Error(`read_attachment 只解析 CSV / TSV / XLSX / JSON 附件；「${u.name}」（${u.mimeType}）不是表格类文件`);
  const { bytes } = await readUpload(ctx, sessionId, u.id);
  try {
    // 附件是上传时的那一份：如实告诉模型只读这一次、不会自动更新（用户说「以后每周传新的」时照实说，2026-10-27 实测）
    return { id: u.id, name: u.name, ...readTable({ name: u.name, mimeType: u.mimeType, bytes }, p), snapshot: ATTACHMENT_SNAPSHOT_NOTE };
  } catch (e) {
    throw new Error(`「${u.name}」解析失败：${(e as Error).message}`);
  }
}
