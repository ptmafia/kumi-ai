/**
 * 建议补上的固定写法（流 g，设计 §4）：「补上之后 / 你要做的 / 花多少 / 为什么」。「等你处理」那一条与对话里「现在补上」展开的三行用同一份。
 * 「你要做的」按平台写真实要做的那一步和时间（与连接抽屉里的步骤一致，shared/platform-guides.ts），不夸成「一分钟」。
 */
import { msg } from "../../shared/i18n/index.ts";
import { dt, type DecisionText } from "../../shared/decisions.ts";
import { platformLabel } from "../../shared/ontology/labels.ts";
import type { SuggestionDetail, SuggestionKind } from "../../shared/suggestions.ts";
import type { Context } from "../store.ts";
import { appSlot, estimateCredits } from "./cost.ts";

export const AFTER: Record<SuggestionKind, (d: SuggestionDetail) => DecisionText> = {
  connection: (d) => dt(msg("补上之后：问到 {platform} 的花费、效果能直接答，和别的平台放在一起比"), { platform: platformLabel(d.platform, d.term) }),
  action: (d) => (d.integrationName && d.actionTitle ? dt(msg("补上之后：Kumi 能在「{name}」上{action}，每次仍要你确认"), { name: d.integrationName, action: d.actionTitle }) : dt(msg("补上之后：Kumi 能做「{term}」，每次仍要你确认"), { term: d.term })),
  dashboard: (d) => dt(msg("补上之后：「{term}」做成看板，打开就看到，不用再问"), { term: d.term }),
  report: (d) => dt(msg("补上之后：每周一 9:00 把「{term}」发给你，不用再问"), { term: d.term }),
  skill: (d) => dt(msg("补上之后：以后说一声，Kumi 就按「{term}」这套步骤做"), { term: d.term }),
};

/** 连接：人在平台那边真实要做的那一步（按平台；与连接抽屉里的步骤同一口径） */
const CONNECT_TODO: Record<string, string> = {
  meta: msg("你要做的：在 Meta 商务管理平台生成一个系统用户令牌并填进来，约 5 分钟。接上、加进团队口径、核对一次数，Kumi 来"),
  google_ads: msg("你要做的：在 Google Cloud 建一次 OAuth 凭据并授权，再填 Google Ads 的 developer token，约 15–30 分钟；还没有 token 的话可以先上传表格。其余 Kumi 来"),
  ga4: msg("你要做的：在 Google Cloud 建一次 OAuth 凭据并授权，约 10 分钟。接上、加进团队口径、核对一次数，Kumi 来"),
  shopify: msg("你要做的：在 Shopify 后台建一个只读应用，填店铺地址、Client ID 和 Secret，约 10 分钟。其余 Kumi 来"),
  ptengine: msg("你要做的：在 Ptengine 登录并允许读取，约 1 分钟。接上、加进团队口径、核对一次数，Kumi 来"),
};

export const TODO: Record<SuggestionKind, (d: SuggestionDetail) => DecisionText> = {
  connection: (d) => dt(CONNECT_TODO[String(d.platform)] ?? msg("你要做的：在 {platform} 授权一次。接上、加进团队口径、核对一次数，Kumi 来"), { platform: platformLabel(d.platform, d.term) }),
  action: () => dt(msg("你要做的：平台要更大权限时重新授权一次。补上写动作、预演一次（不真改），Kumi 来")),
  dashboard: () => dt(msg("你要做的：不用做什么。取数、做页面、发布前核对每个数，Kumi 来")),
  report: () => dt(msg("你要做的：不用做什么。建好后先跑一次给你看")),
  skill: () => dt(msg("你要做的：不用做什么。写好技能、按它走一遍，Kumi 来")),
};

/** 花多少；看板另查应用名额（不够时 canFill = false，主推「改成每周一发给你」） */
export async function costOf(ctx: Context, kind: SuggestionKind, now = Date.now()): Promise<{ cost: DecisionText; canFill: boolean }> {
  const n = await estimateCredits(ctx.workspaceId, kind, now);
  if (kind === "dashboard") {
    const slot = await appSlot(ctx);
    if (!slot.ok)
      return {
        canFill: false,
        cost: slot.why === "slots" ? dt(msg("看板要 1 个应用名额，已用 {used} / {limit}；改成每周一发给你不占名额"), { used: slot.used, limit: slot.limit ?? 0 }) : dt(msg("这个空间还做不了看板（应用发布或执行服务还没开）；改成每周一发给你")),
      };
    return { canFill: true, cost: slot.limit === null ? dt(msg("约 {n} 积分，一次性 · 占 1 个应用名额"), { n }) : dt(msg("约 {n} 积分，一次性 · 占 1 个应用名额（已用 {used} / {limit}）"), { n, used: slot.used, limit: slot.limit }) };
  }
  if (kind === "report") return { canFill: true, cost: dt(msg("每次发送约 {n} 积分 · 不占套餐名额"), { n }) };
  return { canFill: true, cost: dt(msg("约 {n} 积分，一次性 · 不占套餐名额"), { n }) };
}

/** 三行（「等你处理」与对话里「现在补上」展开的同一份）；看板做不了时写替代做法（改成每周一发给你）的 */
export async function offerOf(ctx: Context, kind: SuggestionKind, d: SuggestionDetail, now = Date.now()): Promise<{ after: DecisionText; todo: DecisionText; cost: DecisionText; canFill: boolean }> {
  const { cost, canFill } = await costOf(ctx, kind, now);
  return { after: canFill ? AFTER[kind](d) : AFTER.report(d), todo: canFill ? TODO[kind](d) : TODO.report(d), cost, canFill };
}

/** 能不能补（列不列出来）：动作类要有要补的集成 */
export const fillable = (kind: SuggestionKind, d: SuggestionDetail): boolean => kind !== "action" || !!d.integrationId;
