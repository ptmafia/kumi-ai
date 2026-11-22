// Ptengine 页面级热图深链（计划 2026-11-22-ptengine-native Task 14；照 Ptengine 自己的做法，前端 ptengine-frontend/packages/hooks/use-heatmap/open-overlay.ts）：
//   1. 生成令牌：区域前缀 + md5(sid + url + 时间 + uuid)（utils.ts generateHeatmapToken；区域前缀按 Ptengine 界面所在环境，HEATMAP_AREA_CONF）；
//   2. 以档案连接凭证调 GraphQL mutation setHeatMapWithToken(input: { token, config })：Ptengine 把这份热图配置（档案、地址、设备、日期）存进
//      ptx 库的 heatmap_config_data_cache（键 = 令牌），并按访问记录换成「原始地址」返回（backend heat-map/userlevel/heatmap-helper.service.ts:383-462）；
//   3. 打开 <原始地址>?ptengine_heatmap_token=<令牌>&pt_sid=<sid>&pt_lang=…&pt_slpo=2：客户页面上的追踪 SDK 认出令牌，凭令牌读热图数据叠加在页面上
//      （pt_slpo=2 = 区块热图，Ptengine 自己的落地页列表 / 看板打开热图时也带，LandingPagesPage.tsx:869）。
// 影响（据 backend 源码）：只往缓存表加一行，不改档案的任何设置；但这是**长期有效的分享链接**——令牌本身就是读这份热图数据的凭据，
// getHeatMapWithToken 不要求登录（heat-map.resolver.ts:133 @SkipAuthentication），缓存行没有过期也没有作废接口：拿到链接的人（转发、Referer、页面上的第三方脚本
// 看到的地址）都能看这页的热图，Kumi 里撤了权限旧链接照样能用（与在 Ptengine 里点「查看热图」生成的链接相同；已请 Ptengine 加 TTL / 作废，设计 §6 PQ-27）。
// 所以 Kumi 侧把生成它当「分享」：要页面 edit + 档案 view、要登录（不收 API Key）、限流、写审计；档案只要 view，因为它不改档案。
import { createHash, randomUUID } from "node:crypto";
import { ptengineAppUrl } from "./profiles.ts";

/** 唯一允许的文档（内部写逐字比对） */
export const HEATMAP_LINK_MUTATION = "mutation SetHeatMap($input: SetHeatMapInput!) { setHeatMapWithToken(input: $input) }";
/** 令牌格式（backend custom-app/heatmap/heatmap-link-config.ts:40 同一条：区域前缀 + 32 位小写十六进制） */
export const HEATMAP_TOKEN_RE = /^[0-9a-z][0-9a-f]{32}$/;
const DEVICES = ["PC", "MOBILE"] as const;
export type HeatmapDevice = (typeof DEVICES)[number];

/** Ptengine 界面主机 → 热图令牌的区域前缀（前端 use-heatmap/utils.ts HEATMAP_AREA_CONF；令牌要落到当前环境的后端实例，否则 SDK 读不到） */
const AREA: Record<string, string> = {
  "x.ptengine.jp": "4",
  "x.ptengine.com": "5",
  "devx.ptengine.cn": "1",
  "devx.ptengine.com": "0",
  "stagingx.ptengine.jp": "2",
  "stagingx.ptengine.com": "2",
};

/** 当前环境的区域前缀：PTENGINE_HEATMAP_AREA 显式给就用它（一位小写字母或数字）；否则按「在 Ptengine 打开」用的界面主机（profiles.ts ptengineAppUrl，同一处推法）查表，查不到用 .com 生产的 5 */
export function heatmapArea(env: NodeJS.ProcessEnv = process.env): string {
  const forced = String(env.PTENGINE_HEATMAP_AREA ?? "").trim();
  if (/^[0-9a-z]$/.test(forced)) return forced;
  let app = "";
  try {
    app = new URL(ptengineAppUrl("_", env)).host;
  } catch {
    app = "";
  }
  return AREA[app] ?? "5";
}

export function heatmapToken(sid: string, url: string, env: NodeJS.ProcessEnv = process.env): string {
  return (
    heatmapArea(env) +
    createHash("md5")
      .update(sid + url + Date.now() + randomUUID())
      .digest("hex")
  );
}

/**
 * 热图配置（前端 utils.ts buildHeatmapConfig 同一形状）：点击热图、档案时区下的起止时间（毫秒）、地址不带查询串时按「合并地址」（MERGE_URL）。
 * authType 用 Ptengine 默认的 MEMBER（界面 base.config.ts HEATMAP_DEFAULT_SHARE_AUTH_TYPE）。
 */
export function heatmapConfig(o: { sid: string; url: string; device: HeatmapDevice; startTime: number; endTime: number; timeZone: string; profileName: string; days: number }) {
  const merge = !o.url.includes("?");
  const currentUrl = o.url;
  return {
    dataParameter: {
      startTime: o.startTime,
      endTime: o.endTime,
      timeZone: o.timeZone,
      urlParam: currentUrl,
      rangeType: merge ? "MERGE_URL" : "URL",
      filter: [],
      sid: o.sid,
      deviceType: o.device,
      paramList: [],
    },
    pageInfo: {
      display: { readline: true, showHide: false },
      heatmapType: "click",
      currentUrl,
      fromCampaign: false,
      deviceTypeName: o.device,
      pageOrientation: "ALL",
      pageGroupInfo: {},
      filterInfo: [],
      authType: "MEMBER",
      profileName: o.profileName,
      shortcutType: { label: [`Past ${o.days} days`, `过去${o.days}天`, `過去${o.days}日間`], value: { type: "custom_day", includeToday: true, number: o.days } },
    },
  };
}

const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const exactKeys = (o: Record<string, unknown>, keys: string[]) => Object.keys(o).every((k) => keys.includes(k));

/** 内部写的正文检查：只收这个文档、只收 heatmapConfig 生成的字段（不合格返回原因，代理回 403 ptengine_denied） */
export function heatmapLinkInputProblem(query: string, variables: Record<string, unknown>, expect?: { url: string }): string | null {
  if (query !== HEATMAP_LINK_MUTATION) return "document";
  if (Object.keys(variables).length !== 1 || !plain(variables.input)) return "variables";
  const input = variables.input;
  if (!exactKeys(input, ["token", "config"]) || typeof input.token !== "string" || !HEATMAP_TOKEN_RE.test(input.token)) return "token";
  if (!plain(input.config) || !exactKeys(input.config, ["dataParameter", "pageInfo"])) return "config";
  const d = input.config.dataParameter;
  if (!plain(d) || !exactKeys(d, ["startTime", "endTime", "timeZone", "urlParam", "rangeType", "filter", "sid", "deviceType", "paramList"])) return "dataParameter";
  if (!Number.isSafeInteger(d.startTime) || !Number.isSafeInteger(d.endTime) || (d.endTime as number) <= (d.startTime as number)) return "time";
  if (typeof d.urlParam !== "string" || !/^https?:\/\//.test(d.urlParam) || d.urlParam.length > 2048) return "url";
  if (d.rangeType !== "MERGE_URL" && d.rangeType !== "URL") return "range";
  if (!(DEVICES as readonly unknown[]).includes(d.deviceType)) return "device";
  if (!Array.isArray(d.filter) || d.filter.length || !Array.isArray(d.paramList) || d.paramList.length) return "filter";
  const p = input.config.pageInfo;
  if (!plain(p) || !exactKeys(p, ["display", "heatmapType", "currentUrl", "fromCampaign", "deviceTypeName", "pageOrientation", "pageGroupInfo", "filterInfo", "authType", "profileName", "shortcutType"])) return "pageInfo";
  if (p.heatmapType !== "click" || p.currentUrl !== d.urlParam || p.fromCampaign !== false || p.deviceTypeName !== d.deviceType || p.authType !== "MEMBER" || typeof p.profileName !== "string") return "pageInfo";
  // 调用方给了这页的地址时，热图只能是这一页（不能借一个页面的权限生成别的地址的分享链接）
  if (expect?.url !== undefined && d.urlParam !== expect.url) return "url";
  return null;
}

/** 叠加热图的打开地址（前端 urlInsertParam + ptEncodeURI：原始地址编码一层，查询串追加令牌、站点、界面语言与 pt_slpo=2 区块热图） */
export function overlayUrl(originUrl: string, token: string, sid: string, lang: "zh" | "en" | "ja"): string {
  let raw = /^https?:\/\//i.test(originUrl) ? originUrl : `https://${originUrl}`;
  try {
    if (decodeURI(raw) === raw) raw = encodeURI(raw);
  } catch {
    /* 已编码或不合法：原样 */
  }
  const u = new URL(raw);
  const param = `ptengine_heatmap_token=${token}&pt_sid=${encodeURIComponent(sid)}&pt_lang=${lang === "zh" ? "zh-cn" : lang}&pt_slpo=2`;
  return `${u.protocol}//${u.host}${u.pathname}${u.search ? `${u.search}&` : "?"}${param}${u.hash}`;
}
