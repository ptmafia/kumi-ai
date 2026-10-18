// 常驻的「已接 / 未接平台」（语言无关设计 WP13，审计 #46 #108）：Kumi 的每条新消息都带上工作空间里常见平台的接入状态，
// 主模型按整句话自己判断用户问的是不是没接的平台（任何语言），不靠按词认「在问数」。
//   - 有数据包的标准平台（Meta、Google Ads、GA4、Shopify、Ptengine）：集成可用、连上了、动作齐才算接好（与先接后答同一判断）；
//   - 其余平台（TikTok、抖音、小红书……）：工作空间里有名字 / 标识 / 说明写着它的系统集成就算接了。
// 按发起人本人的权限查（不用运行内部的免检身份：别人的私有集成不算接了）。一次运行只查一次（提交时的判断发起时就开始查，和其余启动步骤并行）。
import type { Context } from "../store.ts";
import { PLATFORM_NAMES, nameMentions, type PlatformName } from "../../shared/platform-names.ts";

export type PlatformStatus = { connected: PlatformName[]; missing: PlatformName[] };

const cache = new WeakMap<object, Promise<PlatformStatus>>();

/** 这次运行看到的平台接入状态（同一个 tc 只查一次；查不到时都按没接，出错不抛） */
export function platformStatus(tc: { ctx: Context }): Promise<PlatformStatus> {
  let p = cache.get(tc);
  if (!p) {
    p = loadStatus(tc.ctx).catch((e) => {
      console.warn("[platform-status] 查平台接入状态失败，按都没接：" + (e instanceof Error ? e.message : String(e)));
      return { connected: [], missing: [...PLATFORM_NAMES] };
    });
    cache.set(tc, p);
  }
  return p;
}

async function loadStatus(ctx: Context): Promise<PlatformStatus> {
  const user = { ...ctx, trusted: false, system: false };
  const [{ platformCandidates }, { resources }] = await Promise.all([import("../ontology/packs/sources.ts"), import("../store.ts")]);
  const [{ byPlatform }, integs] = await Promise.all([platformCandidates(user), resources(user, "integration").catch(() => [])]);
  const have = integs.map((r) => `${r.name} ${(r.data as { slug?: string })?.slug ?? ""} ${(r.data as { description?: string })?.description ?? ""}`).join("\n");
  const connected: PlatformName[] = [];
  const missing: PlatformName[] = [];
  for (const p of PLATFORM_NAMES) {
    const best = p.standard ? byPlatform[p.standard]?.[0] : undefined;
    const ok = p.standard ? !!best && best.ready && best.connected && !best.missing.length && !best.mismatched.length : nameMentions(p, have);
    (ok ? connected : missing).push(p);
  }
  return { connected, missing };
}

/** 给模型的一行常驻信息：哪些接好了、哪些没接，问到没接的平台时怎么答（任何语言由模型判断） */
export function platformStatusLine(s: PlatformStatus): string {
  const names = (xs: PlatformName[]) => xs.map((p) => p.label).join("、") || "无";
  // i18n-ignore：给模型看的提示
  return `数据平台的接入状态（系统集成，系统按工作空间的设置写的）：已接好：${names(s.connected)}；还没接：${names(s.missing)}。用户问到还没接的平台的数时，不要问场景或口径、不要给估算：直说缺这个平台的数据，给出怎么补（在这个对话里接入数据 start_build，或上传它的数据表）；能用现有数据回答的部分照常算。用户没问到的平台不用提。`;
}
