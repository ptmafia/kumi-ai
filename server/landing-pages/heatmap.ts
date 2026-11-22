/**
 * 落地页的页面级热图深链（计划 2026-11-22-ptengine-native Task 14；POST /api/landing-pages/:id/heatmap-link { device }）：
 * 照 Ptengine 自己的做法（server/integrations/ptengine/heatmap.ts 文件头）——服务端以档案连接凭证调 setHeatMapWithToken 存一份热图配置换令牌，
 * 回 <原始地址>?ptengine_heatmap_token=…&pt_sid=…，浏览器打开就是叠加在客户页面上的区块 / 点击热图。日期 = 这一版上线那天（档案时区）到今天，与发布页三项数字同一口径。
 * 这是**长期有效的分享链接**：拿到的人都能看这页热图，Ptengine 目前没有过期与作废。
 * 前提：开关 PTENGINE_HEATMAP_LINK 打开（关着 409 ptengine_heatmap_link_off）；页面发在绑了档案的域名上、档案连着（分析状态的 level 不是 none）。
 * 权限（生成分享链接）：对页面 edit 且编辑者以上、对档案 view；要登录（不收 API Key）；每人每页每分钟 6 次（跨节点）；写审计 landing_page.heatmap_link。
 */
import { ApiError, audit, fail, requireEdit, type Context } from "../store";
import { msg, type Locale } from "../../shared/i18n/index.ts";
import type { BlockDevice, HeatmapLink } from "../../shared/landing-pages/block-metrics.ts";
import { rateLimit } from "../cluster/ratelimit.ts";
import { errorCodeOf } from "../integrations/ptengine/client.ts";
import { HEATMAP_LINK_MUTATION, heatmapConfig, heatmapLinkInputProblem, heatmapToken, overlayUrl } from "../integrations/ptengine/heatmap.ts";
import { loadProfile } from "../integrations/ptengine/profiles.ts";
import { callInternalGraphql, heatmapLinkEnabled } from "../integrations/ptengine/proxy.ts";
import { analysisState, dayIn } from "./block-metrics.ts";

/** 某天（YYYY-MM-DD）在这个时区的零点是哪一刻（毫秒；时区写错按 UTC） */
export function zonedMidnight(day: string, timeZone: string): number {
  const guess = Date.parse(`${day}T00:00:00Z`);
  const offset = (ms: number) => {
    try {
      const f = new Intl.DateTimeFormat("en-US", {
        timeZone: timeZone || "UTC",
        hourCycle: "h23",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      });
      const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
      return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second)) - ms;
    } catch {
      return 0;
    }
  };
  // 两轮：跨夏令时那天第一轮的偏移可能是前一天的
  let t = guess - offset(guess);
  t = guess - offset(t);
  return t;
}

const DAY_MS = 86_400_000;
const HEATMAP_PER_MIN = 6;

export async function heatmapLink(ctx: Context, pageId: string, device: BlockDevice, ui: Locale = "zh"): Promise<HeatmapLink> {
  if (!heatmapLinkEnabled()) fail(409, "Ptengine 热图链接还没有打开", undefined, { code: "ptengine_heatmap_link_off" });
  if (ctx.apiKeyId) fail(403, "打开热图需要登录使用，不接受 API Key");
  // 生成的是长期有效、可转发的分享链接：按分享算，要页面 edit（编辑者以上）
  await (await import("./service.ts")).loadPage(ctx, pageId, "edit");
  requireEdit(ctx);
  const s = await analysisState(ctx, pageId);
  if (s.level === "none" || !s.profile || !s.url) fail(409, "这一页现在还没有可看的 Ptengine 数据", undefined, { code: "ptengine_heatmap_not_ready", details: { state: s.state } });
  const p = await loadProfile(ctx, s.profile!.id, "view");
  const rl = await rateLimit(`lp-heatmap:${ctx.userId}:${pageId}`, HEATMAP_PER_MIN, 60_000);
  if (!rl.ok) fail(429, "打开得太频繁了，{n} 秒后再试", { n: rl.retryAfter }, { code: "lp_heatmap_throttled", details: { retryAfter: rl.retryAfter } });

  const tz = p.row.timeZone || "UTC";
  const today = dayIn(Date.now(), tz);
  const from = s.publishedAt ? dayIn(s.publishedAt, tz) : dayIn(Date.now() - 6 * DAY_MS, tz);
  const startTime = zonedMidnight(from, tz);
  const endTime = zonedMidnight(new Date(Date.parse(`${today}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10), tz) - 1;
  const days = Math.max(1, Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS) + 1);
  const url = s.url!;
  const sid = p.row.sid;
  const token = heatmapToken(sid, url);
  const ptDevice = device === "phone" ? "MOBILE" : "PC";
  const variables = { input: { token, config: heatmapConfig({ sid, url, device: ptDevice, startTime, endTime, timeZone: tz, profileName: p.asset.name, days }) } };
  // 内部写门禁之外再核一次：这份配置只能是这一页的地址
  if (heatmapLinkInputProblem(HEATMAP_LINK_MUTATION, variables, { url })) fail(500, "热图配置不对", undefined, { code: "ptengine_heatmap_failed" });
  const r = await callInternalGraphql(ctx, p, { query: HEATMAP_LINK_MUTATION, variables });
  const body = r.json as { data?: { setHeatMapWithToken?: unknown } | null; errors?: unknown[] } | null;
  const origin = body?.data?.setHeatMapWithToken;
  if (r.status >= 300 || body?.errors?.length || typeof origin !== "string" || !origin) {
    const code = errorCodeOf(body) || `HTTP_${r.status}`;
    throw new ApiError(502, msg("Ptengine 这次没能生成热图链接：{reason}"), {
      params: { reason: code },
      code: "ptengine_heatmap_failed",
      details: { upstream: code, status: r.status },
    });
  }
  await audit(ctx, "landing_page.heatmap_link", pageId, { profileAssetId: p.asset.id, sid, url, device: ptDevice, from, to: today });
  return { url: overlayUrl(origin, token, sid, ui), device, from, to: today };
}
