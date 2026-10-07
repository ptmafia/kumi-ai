/**
 * 项目预览的轮询间隔（F7）：启动中每 2 秒、就绪后每 60 秒（服务端借此给预览沙箱续期）。
 * 查询暂时失败（网络、超时、5xx——滚动发布时旧实例下线那一下）不判失败：按退避更快地再查，
 * 不让续期断掉；只有服务端明确给出结论（4xx）时才显示失败。
 */
import { backoffDelay } from "@/lib/backoff";
import type { ProjectPreviewState } from "./FileAsset";

export const PREVIEW_POLL_MS = { starting: 2000, ready: 60_000 } as const;

/** 下一次查询前等多久；null = 不需要轮询。failures：连续暂时失败的次数 */
export function nextPollDelay(status: ProjectPreviewState["status"], failures: number, random: () => number = Math.random): number | null {
  if (status !== "starting" && status !== "ready") return null;
  if (!failures) return PREVIEW_POLL_MS[status];
  return Math.max(PREVIEW_POLL_MS.starting, backoffDelay(failures - 1, random, 2000, 30_000));
}
