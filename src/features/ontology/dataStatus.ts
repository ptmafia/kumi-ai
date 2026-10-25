/**
 * 数据状态（计划 §F.1 关系图的节点状态，F.2 会再完善；node 测试直接加载）：每个对象类型、每个指标现在能不能拿到数据，
 * 不能的话缺什么、下一步点哪里。只用界面上已有的信息判断，不额外调用平台：
 * - 来源类型：集成建了没有、发布了没有、有没有这个动作（集成列表）→ 账号连上了没有（GET /integrations/connections）→
 *   来源要用的本体设置填了没有（settingsModel）；多个来源时取最差的那个，并写明是哪个平台；
 * - 团队维护的类型：有没有对象（查一条）。
 * 状态：已接通 / 缺集成 / 未连接 / 缺设置 / 有数据 / 空；指标取它用到的类型里最差的，另有「暂不可算」。
 * P1 N3：来源类型上有正在用的集成动作（暂停、调预算…，被 Agent 选中或被没过期的自动规则用到）、集成里却没有对应的标准写动作
 * 或授权不够时是「能读，不能改」——读数照常（指标不受影响），按钮是「让 Kumi 补上」（预填标准写动作）或「去连接」重新授权。
 */
import { joinList, t } from "@/lib/i18n";
import { msg } from "../../../shared/i18n/index.ts";
import type { Tone } from "@/components/StatusPill";
import { isMcpPlatform, sourcePlatform } from "../../../shared/ontology/standard-actions.ts";
import type { ActionDef, MetricDef, ObjectTypeDef, OntologyDef } from "../../../shared/ontology/types.ts";
import type { LiveNext } from "./metricsModel";
import { metricTypes, sourceName } from "./readable";
import { settingKeysOfSource } from "./settingsModel";

/** 集成的「去连接」地址（与服务端 live.ts 的 connectUrlOf 同一个形状）；MCP 连接（mcp_ 开头）去 MCP 连接页 */
const connectUrlOf = (id: string) => (id.startsWith("mcp_") ? `#/connections/mcp?id=${encodeURIComponent(id)}` : `#/connections/integrations?id=${encodeURIComponent(id)}`);

/** writes：按约定建好、授权也够的标准写动作（"<platform>.<name>"）；不给 = 不判断能不能改。mcp：走 MCP 的平台（Ptengine）的 MCP 连接 */
export type IntegrationLite = { id: string; slug: string; ready: boolean; actions: string[]; writes?: string[]; mcp?: boolean };

export type DataStatusKey = "live" | "read_only" | "missing_integration" | "not_connected" | "missing_settings" | "has_data" | "empty" | "unavailable";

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
  /** 本体设置（公共本体上的 values） */
  settings: Record<string, string>;
  /** 已发布的动作（看来源类型上的集成动作能不能执行）；不给 = 不判断 */
  actions?: ActionDef[];
  /**
   * 正在用的集成动作（定义里的名字）：被绑定的 Agent 选中，或被没过期的自动规则用到。「能读，不能改」只看这些——
   * 和概览「数据接入」同一条判断（server/ontology/templates/apply.ts enabledOntologyActions）；不给 = 都没在用。
   */
  inUse?: string[];
  /** 团队维护的类型有没有对象（还没查到为 undefined） */
  hasData?: (type: string) => boolean | undefined;
  /** 已同步到 Kumi 的来源类型（S 按需同步）；不给 = 没有 */
  synced?: string[];
};

/** 「要先把数据同步到 Kumi 才能算」（server/ontology/publish.ts STORAGE_REASON 的源文案；前端不引服务端模块） */
const STORAGE_REASON_TEXT = msg("要先把数据同步到 Kumi 才能算");

export const STATUS_LABEL: Record<DataStatusKey, string> = {
  live: t("data-status::已接通"),
  read_only: t("data-status::能读，不能改"),
  missing_integration: t("data-status::缺集成"),
  not_connected: t("data-status::未连接"),
  missing_settings: t("data-status::缺设置"),
  has_data: t("data-status::有数据"),
  empty: t("data-status::空"),
  unavailable: t("data-status::暂不可算"),
};
const TONE: Record<DataStatusKey, Tone> = { live: "ok", read_only: "warn", missing_integration: "warn", not_connected: "warn", missing_settings: "warn", has_data: "ok", empty: "neutral", unavailable: "warn" };
/** 越大越差（同一个类型多个来源、指标多个类型时取最差的） */
const RANK: Record<DataStatusKey, number> = { live: 0, has_data: 0, read_only: 1, empty: 1, missing_settings: 2, not_connected: 3, missing_integration: 4, unavailable: 5 };

const status = (key: DataStatusKey, detail: string, next?: LiveNext): DataStatus => ({ key, label: STATUS_LABEL[key], tone: TONE[key], detail, ...(next ? { next } : {}) });

/** 一个来源绑定的状态；writes = 这个类型上的集成动作要用的标准写动作 */
function sourceStatus(s: NonNullable<ObjectTypeDef["sources"]>[number], env: StatusEnv, writes: string[] = []): DataStatus {
  const name = sourceName(s);
  const integ = env.integrations!.find((x) => x.slug === s.integration);
  if (!integ)
    return status(
      "missing_integration",
      t("还没有接入 {platform}", { platform: name }),
      isMcpPlatform(sourcePlatform(s)) ? { kind: "build_mcp", integration: s.integration, platform: sourcePlatform(s) } : { kind: "build_integration", integration: s.integration, platform: sourcePlatform(s) },
    );
  // MCP 连接（Ptengine）：没有草稿、不用补动作——连接测试刷新工具、在 MCP 连接页授权
  if (integ.mcp) {
    const fix = { kind: "fix_integration" as const, integrationId: integ.id, integration: s.integration, action: s.action };
    if (!integ.ready) return status("missing_integration", t("{platform} 的 MCP 连接上次连接测试没通过，重新连接测试后才能用", { platform: name }), fix);
    if (!integ.actions.includes(s.action)) return status("missing_integration", t("{platform} 的 MCP 连接里还没有这份数据要用的工具，连接测试刷新一下", { platform: name }), fix);
    if (env.connections[integ.id]?.connected === false) return status("not_connected", t("还没有授权 {platform} 的 MCP 连接", { platform: name }), { kind: "connect", integrationId: integ.id, connectUrl: connectUrlOf(integ.id) });
  }
  if (!integ.ready) return status("missing_integration", t("{platform} 的集成还是草稿，发布后才能用", { platform: name }), { kind: "fix_integration", integrationId: integ.id, integration: s.integration, action: s.action });
  // 集成已有、只是少了标准读动作：让 Kumi 给这个集成补上，不另建（M2-2）
  if (!integ.actions.includes(s.action)) return status("missing_integration", t("{platform} 的集成里还没有这份数据要用的动作", { platform: name }), { kind: "add_actions", integrationId: integ.id, integration: s.integration, platform: sourcePlatform(s), actions: [s.action] });
  if (env.connections[integ.id]?.connected === false) return status("not_connected", t("你还没有连接 {platform} 的账号", { platform: name }), { kind: "connect", integrationId: integ.id, connectUrl: connectUrlOf(integ.id) });
  const missing = settingKeysOfSource(s).filter((k) => !env.settings[k]?.trim());
  if (missing.length) return status("missing_settings", t("{platform} 要用的本体设置还没填：{keys}", { platform: name, keys: joinList(missing) }), { kind: "settings", setting: missing[0] });
  // 能读，不能改：这个平台的集成动作要的写动作没建（让 Kumi 补上），或建了但授权范围不够（重新授权）
  const platform = sourcePlatform(s);
  const need = writes.filter((w) => w.startsWith(`${platform}.`));
  const lacking = integ.writes ? need.filter((w) => !integ.writes!.includes(w)) : [];
  if (lacking.length) {
    const names = lacking.map((w) => w.slice(platform.length + 1));
    const built = names.filter((n) => integ.actions.includes(n));
    if (integ.mcp) return status("read_only", t("{platform} 能读，不能改：MCP 连接里还没有这个动作要用的工具，平台开放后在 MCP 连接页连接测试刷新一下", { platform: name }), { kind: "fix_integration", integrationId: integ.id, integration: s.integration, action: names[0] });
    return built.length === names.length
      ? status("read_only", t("{platform} 能读，不能改：授权范围里没有改广告的权限，重新授权后本体动作才能改那里的设置", { platform: name }), { kind: "connect", integrationId: integ.id, connectUrl: connectUrlOf(integ.id) })
      : status("read_only", t("{platform} 能读，不能改：集成里还没有写动作，补上后本体动作才能改那里的设置", { platform: name }), { kind: "add_actions", integrationId: integ.id, integration: s.integration, platform, actions: names, write: true });
  }
  return status("live", t("实时 · 来自 {platform}", { platform: name }));
}

/** 取最差的；都好时把各来源的平台合在一起写 */
function worst(list: DataStatus[], platforms: string[]): DataStatus {
  const bad = [...list].sort((a, b) => RANK[b.key] - RANK[a.key])[0];
  if (bad && RANK[bad.key] > 0) return bad;
  return status("live", t("实时 · 来自 {platforms}", { platforms: joinList(platforms) }));
}

/** 对象类型的数据状态；还判断不了（集成列表、对象数还没取到）时返回 null */
export function typeDataStatus(ty: Pick<ObjectTypeDef, "name" | "origin" | "sources">, env: StatusEnv, fullName = ty.name): DataStatus | null {
  if (ty.origin === "native") {
    const has = env.hasData?.(fullName);
    if (has === undefined) return null;
    return has ? status("has_data", t("团队在 Kumi 里维护")) : status("empty", t("还没有数据：上传文件导入，或者在「对象」页签里新建"));
  }
  if (!env.integrations) return null;
  const sources = ty.sources ?? [];
  if (!sources.length) return status("missing_integration", t("还没有配置来源"));
  // 这个类型上的集成动作要用的标准写动作
  // 只看正在用的（Agent 选中、没过期的自动规则用到）：模板默认带的集成动作没人打开时不提，不给首次使用加噪音
  const inUse = new Set(env.inUse ?? []);
  const writes = [...new Set((env.actions ?? []).filter((a) => a.kind === "integration" && inUse.has(a.name) && (a.on === ty.name || (a.on && fullName.endsWith(`.${a.on}`)))).flatMap((a) => (a.integration ?? []).map((b) => b.standard)))];
  return worst(
    sources.map((s) => sourceStatus(s, env, writes)),
    [...new Set(sources.map(sourceName))],
  );
}

/** 指标的数据状态：暂不可算优先；否则取它用到的类型里最差的 */
export function metricDataStatus(m: MetricDef, def: OntologyDef, core: OntologyDef | null, env: StatusEnv, availability?: { live: boolean; reason?: string }): DataStatus | null {
  const types = metricTypes(m, def, core)
    .map((n) => def.types.find((x) => x.name === n) ?? core?.types.find((x) => x.name === n))
    .filter((x): x is ObjectTypeDef => !!x);
  // 要先同步才能算（S 按需同步）：用到的来源类型都已同步到 Kumi 时可以算
  const sources = types.filter((x) => x.origin === "source");
  if (availability && !availability.live && availability.reason === STORAGE_REASON_TEXT && sources.length && sources.every((x) => env.synced?.includes(x.name))) return status("live", t("读同步到 Kumi 的数据"));
  if (availability && !availability.live) return status("unavailable", availability.reason ? t(availability.reason) : t("暂时算不了"));
  const list = types.map((ty) => typeDataStatus(ty, env));
  if (list.some((x) => x === null)) return null;
  // 能读不能改不影响指标：按已接通算
  const all = (list as DataStatus[]).map((x) => (x.key === "read_only" ? status("live", x.detail) : x));
  const bad = [...all].sort((a, b) => RANK[b.key] - RANK[a.key])[0];
  if (!bad) return null;
  if (RANK[bad.key] > 0) return bad;
  return status("live", t("可以计算"));
}
