/**
 * 数据状态（计划 §F.1 业务地图的节点状态，F.2 会再完善；node 测试直接加载）：每个对象类型、每个指标现在能不能拿到数据，
 * 不能的话缺什么、下一步点哪里。只用界面上已有的信息判断，不额外调用平台：
 * - 来源类型：集成建了没有、发布了没有、有没有这个动作（集成列表）→ 账号连上了没有（GET /integrations/connections）→
 *   来源要用的本体设置填了没有（settingsModel）；多个来源时取最差的那个，并写明是哪个平台；
 * - 人工维护的类型：有没有实例（查一条）。
 * 状态：已接通 / 缺集成 / 未连接 / 缺设置 / 有数据 / 空；指标取它用到的类型里最差的，另有「暂不可算」。
 */
import { joinList, t } from "@/lib/i18n";
import type { Tone } from "@/components/StatusPill";
import { sourcePlatform } from "../../../shared/ontology/standard-actions.ts";
import type { MetricDef, ObjectTypeDef, OntologyDef } from "../../../shared/ontology/types.ts";
import type { LiveNext } from "./metricsModel";
import { metricTypes, sourceName } from "./readable";
import { settingKeysOfSource } from "./settingsModel";

/** 集成的「去连接」地址（与服务端 live.ts 的 connectUrlOf 同一个形状） */
const connectUrlOf = (id: string) => `#/connections/integrations?id=${encodeURIComponent(id)}`;

export type IntegrationLite = { id: string; slug: string; ready: boolean; actions: string[] };

export type DataStatusKey = "live" | "missing_integration" | "not_connected" | "missing_settings" | "has_data" | "empty" | "unavailable";

export type DataStatus = {
  key: DataStatusKey;
  /** 节点上的短标签：已接通 / 缺集成 / 未连接 / 缺设置 / 有数据 / 空 / 暂不可算 */
  label: string;
  tone: Tone;
  /** 一句话：缺的是哪个平台、为什么 */
  detail: string;
  next?: LiveNext;
};

export type StatusEnv = {
  /** 看得到的集成（还没取到时为 null：来源类型不下结论） */
  integrations: IntegrationLite[] | null;
  /** 集成 id → 当前用户连上了没有（没有这一项 = 不知道，按已连接算） */
  connections: Record<string, { connected: boolean } | undefined>;
  /** 本体设置（共享核心上的 values） */
  settings: Record<string, string>;
  /** 人工维护的类型有没有实例（还没查到为 undefined） */
  hasData?: (type: string) => boolean | undefined;
};

export const STATUS_LABEL: Record<DataStatusKey, string> = {
  live: t("data-status::已接通"),
  missing_integration: t("data-status::缺集成"),
  not_connected: t("data-status::未连接"),
  missing_settings: t("data-status::缺设置"),
  has_data: t("data-status::有数据"),
  empty: t("data-status::空"),
  unavailable: t("data-status::暂不可算"),
};
const TONE: Record<DataStatusKey, Tone> = { live: "ok", missing_integration: "warn", not_connected: "warn", missing_settings: "warn", has_data: "ok", empty: "neutral", unavailable: "warn" };
/** 越大越差（同一个类型多个来源、指标多个类型时取最差的） */
const RANK: Record<DataStatusKey, number> = { live: 0, has_data: 0, empty: 1, missing_settings: 2, not_connected: 3, missing_integration: 4, unavailable: 5 };

const status = (key: DataStatusKey, detail: string, next?: LiveNext): DataStatus => ({ key, label: STATUS_LABEL[key], tone: TONE[key], detail, ...(next ? { next } : {}) });

/** 一个来源绑定的状态 */
function sourceStatus(s: NonNullable<ObjectTypeDef["sources"]>[number], env: StatusEnv): DataStatus {
  const name = sourceName(s);
  const integ = env.integrations!.find((x) => x.slug === s.integration);
  if (!integ) return status("missing_integration", t("还没有接入 {platform}", { platform: name }), { kind: "build_integration", integration: s.integration, platform: sourcePlatform(s) });
  if (!integ.ready) return status("missing_integration", t("{platform} 的集成还是草稿，发布后才能用", { platform: name }), { kind: "fix_integration", integrationId: integ.id, integration: s.integration, action: s.action });
  // 集成已有、只是少了标准读动作：让集成构建助手给这个集成补上，不另建（M2-2）
  if (!integ.actions.includes(s.action)) return status("missing_integration", t("{platform} 的集成里还没有这份数据要用的动作", { platform: name }), { kind: "add_actions", integrationId: integ.id, integration: s.integration, platform: sourcePlatform(s), actions: [s.action] });
  if (env.connections[integ.id]?.connected === false) return status("not_connected", t("你还没有连接 {platform} 的账号", { platform: name }), { kind: "connect", integrationId: integ.id, connectUrl: connectUrlOf(integ.id) });
  const missing = settingKeysOfSource(s).filter((k) => !env.settings[k]?.trim());
  if (missing.length) return status("missing_settings", t("{platform} 要用的本体设置还没填：{keys}", { platform: name, keys: joinList(missing) }), { kind: "settings", setting: missing[0] });
  return status("live", t("实时 · 来自 {platform}", { platform: name }));
}

/** 取最差的；都好时把各来源的平台合在一起写 */
function worst(list: DataStatus[], platforms: string[]): DataStatus {
  const bad = [...list].sort((a, b) => RANK[b.key] - RANK[a.key])[0];
  if (bad && RANK[bad.key] > 0) return bad;
  return status("live", t("实时 · 来自 {platforms}", { platforms: joinList(platforms) }));
}

/** 对象类型的数据状态；还判断不了（集成列表、实例数还没取到）时返回 null */
export function typeDataStatus(ty: Pick<ObjectTypeDef, "name" | "origin" | "sources">, env: StatusEnv, fullName = ty.name): DataStatus | null {
  if (ty.origin === "native") {
    const has = env.hasData?.(fullName);
    if (has === undefined) return null;
    return has ? status("has_data", t("团队在 Kumi 里维护")) : status("empty", t("还没有数据：在实例里新建，或者让 Agent 帮你录入"));
  }
  if (!env.integrations) return null;
  const sources = ty.sources ?? [];
  if (!sources.length) return status("missing_integration", t("还没有配置来源"));
  return worst(
    sources.map((s) => sourceStatus(s, env)),
    [...new Set(sources.map(sourceName))],
  );
}

/** 指标的数据状态：暂不可算优先；否则取它用到的类型里最差的 */
export function metricDataStatus(m: MetricDef, def: OntologyDef, core: OntologyDef | null, env: StatusEnv, availability?: { live: boolean; reason?: string }): DataStatus | null {
  if (availability && !availability.live) return status("unavailable", availability.reason ? t(availability.reason) : t("暂时算不了"));
  const types = metricTypes(m, def, core)
    .map((n) => def.types.find((x) => x.name === n) ?? core?.types.find((x) => x.name === n))
    .filter((x): x is ObjectTypeDef => !!x);
  const list = types.map((ty) => typeDataStatus(ty, env));
  if (list.some((x) => x === null)) return null;
  const all = list as DataStatus[];
  const bad = [...all].sort((a, b) => RANK[b.key] - RANK[a.key])[0];
  if (!bad) return null;
  if (RANK[bad.key] > 0) return bad;
  return status("live", t("可以计算"));
}
