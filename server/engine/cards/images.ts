// 卡片与预览里的外链图片（spec §3.4.3 ImageRef、§10）：页面自己的 CSP 不允许加载外部图片（img-src 'self' data: blob:），
// 所以由服务端代取——只取这个会话里出现过的 https 地址（工具结果、用户消息、卡片与确认卡的参数），不是任意地址的代理；
// 经 safeFetch（拒绝内网、绑定 DNS、不跟随重定向），只收位图（不收 SVG），最多 5 MB。
import { repo } from "../../db/data-source.ts";
import { Actions, Runs } from "../../db/entities.ts";
import { In } from "typeorm";
import { fail, type Context } from "../../store";
import { safeFetch } from "../../network";
import { readSessionDetail } from "../session-read";

export const CARD_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"]);

export async function sessionMentionsUrl(ctx: Context, sessionId: string, url: string): Promise<boolean> {
  const detail = await readSessionDetail(ctx, sessionId);
  const all = [...detail.messages, ...detail.subRuns.flatMap((s) => s.messages)];
  if (all.some((m) => JSON.stringify(m.data ?? m.content ?? "").includes(url))) return true;
  const runIds = (await repo(Runs).find({ where: { workspaceId: ctx.workspaceId, sessionId }, select: { id: true } })).map((r) => r.id);
  if (!runIds.length) return false;
  const acts = await repo(Actions).find({ where: { workspaceId: ctx.workspaceId, runId: In(runIds) }, select: { id: true, args: true, preview: true, editedArgs: true } });
  return acts.some((a) => [a.args, a.preview, a.editedArgs].some((x) => typeof x === "string" && x.includes(url)));
}

export async function fetchCardImage(ctx: Context, sessionId: string, url: string): Promise<{ bytes: Buffer; mimeType: string }> {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    fail(400, "图片地址无效");
  }
  if (u!.protocol !== "https:") fail(400, "图片地址无效");
  if (!(await sessionMentionsUrl(ctx, sessionId, url))) fail(404, "这个会话里没有这张图片");
  let res: Response;
  try {
    res = await safeFetch(url, { method: "GET", signal: AbortSignal.timeout(10_000), headers: { accept: "image/*" } });
  } catch {
    fail(502, "没能取到这张图片");
  }
  const type = String(res!.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  if (!res!.ok || !IMAGE_TYPES.has(type)) fail(502, "没能取到这张图片");
  const len = Number(res!.headers.get("content-length") || 0);
  if (len > CARD_IMAGE_MAX_BYTES) fail(413, "图片太大");
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = res!.body!.getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > CARD_IMAGE_MAX_BYTES) {
      await reader.cancel();
      fail(413, "图片太大");
    }
    chunks.push(value);
  }
  return { bytes: Buffer.concat(chunks), mimeType: type };
}
