/**
 * 平台数据包入口（计划 M2-2）：PACKS、平台识别（detectPlatform：地址 + 动作指纹，不看集成名）、套用（applyPack：片段 + 问题与结构化的下一步）、
 * 样本取值（mapResponse）与样本校验（runSampleChecks）。纯函数：集成、连接状态由调用方给（服务端汇总见 ./sources.ts）。
 *
 * 下一步（shared/ontology/step-next.ts，界面按 kind 出按钮，Agent 按 kind 引导）：
 * - 没有这个平台的集成 → build_integration（预填平台标识与要建的标准读动作，界面走 buildIntegration + integrationPrefill）；
 * - 集成已有、少了或写错了标准读动作 → add_actions（让接入数据（Kumi）给这个集成补上，不另建）；
 * - 集成还是草稿 → fix_integration（去集成页发布）；没连接 → connect；缺设置 → settings。
 */
import { msg, translate, type Locale, type Params } from "../../../shared/i18n/index.ts";
import { applyMap, getPointer } from "../../../shared/ontology/map-expr.ts";
import { checkStandardActions, isMcpPlatform, SHOPIFY_QUERIES, STANDARD_ACTIONS, STANDARD_PLATFORMS, type StandardMismatch, type StandardPlatform } from "../../../shared/ontology/standard-actions.ts";
import { platformLabel } from "../../../shared/ontology/labels.ts";
import type { StepNext } from "../../../shared/ontology/step-next.ts";
import { CHANGE_FIELD_LABEL, type ChangeItem } from "../../../shared/ontology/changes.ts";
import type { OntologyDef, Platform } from "../../../shared/ontology/types.ts";
import type { IntegrationConfig } from "../../../shared/types.ts";
import { coerceLive, connectUrlOf } from "../live.ts";
import { ga4Pack } from "./ga4.ts";
import { isKumiReadAction } from "./ptengine.ts";
import { ptenginePack } from "./ptengine.ts";
import { googleAdsPack } from "./google-ads.ts";
import { metaPack } from "./meta.ts";
import { shopifyPack } from "./shopify.ts";
import type { PlatformPack } from "./types.ts";

export type { PlatformPack, PackSetting, PackFragmentInput, SampleCheck, ReconcileSpec } from "./types.ts";

// ---------------------------------------------------------------- 平台识别

/** 平台的 API 地址（host） */
const HOSTS: Record<StandardPlatform, RegExp> = {
  meta: /(^|\.)facebook\.com$/i,
  google_ads: /^googleads\.googleapis\.com$/i,
  shopify: /\.myshopify\.com$/i,
  ga4: /^analyticsdata\.googleapis\.com$/i,
  // 走 MCP：地址是 MCP 服务的（server/ontology/mcp-source.ts 把 MCP 连接当成集成）
  ptengine: /^mcp\.ptengine\.com$/i,
};
const HOST_WEIGHT = 0.6;
const ACTION_WEIGHT = 0.4;
const SLUG_BONUS = 0.1;
/** 低于这个分数不认 */
export const DETECT_THRESHOLD = 0.2;

const hostOf = (url: string) => {
  try {
    return new URL(url.replace(/\{[^}]*\}/g, "x")).hostname;
  } catch {
    return "";
  }
};

type ActionShape = IntegrationConfig["actions"][number];
const queryConst = (a: ActionShape) => ((a.input as { properties?: { query?: { const?: unknown } } } | undefined)?.properties?.query?.const as string | undefined) ?? undefined;

/** 这个动作是不是某个标准读动作（方法 + 路径一致；Shopify 的路径都是 /graphql.json，还要名字一致或固定查询一致） */
function matchesSpec(a: ActionShape, spec: (typeof STANDARD_ACTIONS)[number]): boolean {
  if (String(a.method).toUpperCase() !== spec.method || a.path !== spec.path) return false;
  if (spec.platform !== "shopify") return true;
  return a.name === spec.name || queryConst(a) === (SHOPIFY_QUERIES as Record<string, string>)[spec.name];
}

/** 一个集成像不像某个平台：0–1 */
export function detectScore(platform: StandardPlatform, cfg: Pick<IntegrationConfig, "baseUrl" | "actions" | "slug">): number {
  const specs = STANDARD_ACTIONS.filter((s) => s.platform === platform);
  const host = HOSTS[platform].test(hostOf(cfg.baseUrl ?? "")) ? HOST_WEIGHT : 0;
  const used = new Set<ActionShape>();
  let matched = 0;
  for (const spec of specs) {
    const hit = (cfg.actions ?? []).find((a) => !used.has(a) && matchesSpec(a, spec));
    if (hit) {
      used.add(hit);
      matched++;
    }
  }
  const actions = specs.length ? (matched / specs.length) * ACTION_WEIGHT : 0;
  const slug = cfg.slug === STANDARD_PLATFORMS[platform].slug ? SLUG_BONUS : 0;
  if (!host && !matched) return 0;
  return Math.min(1, Math.round((host + actions + slug) * 1000) / 1000);
}

export function detectScores(cfg: Pick<IntegrationConfig, "baseUrl" | "actions" | "slug">): Record<StandardPlatform, number> {
  return Object.fromEntries(PACKS.map((p) => [p.platform, detectScore(p.platform, cfg)])) as Record<StandardPlatform, number>;
}

/** 识别平台：分数最高的那个（低于阈值是 unknown，置信度 0） */
export function detectPlatform(cfg: Pick<IntegrationConfig, "baseUrl" | "actions" | "slug">): { platform: StandardPlatform | "unknown"; confidence: number } {
  const best = Object.entries(detectScores(cfg)).sort((a, b) => b[1] - a[1])[0] as [StandardPlatform, number];
  return best && best[1] >= DETECT_THRESHOLD ? { platform: best[0], confidence: best[1] } : { platform: "unknown", confidence: 0 };
}

// ---------------------------------------------------------------- 包

function finish(p: PlatformPack): PlatformPack {
  p.detect = (cfg) => detectScore(p.platform, cfg);
  const sample = p.fragment({ integration: STANDARD_PLATFORMS[p.platform].slug, settings: {} });
  const used = new Set<string>();
  // Kumi 自己答的读动作（落地页区块，KUMI_READ_ACTIONS）不要求集成里有
  for (const t of sample.types) for (const s of t.sources ?? []) if (!isKumiReadAction(s.action)) used.add(s.action);
  for (const s of p.settings) if (s.from) used.add(s.from.action);
  for (const r of p.reconcile ?? []) used.add(r.action);
  const optional = new Set(p.optionalActions ?? []);
  p.requiredActions = [...used].filter((a) => !optional.has(a)).sort();
  return p;
}

/**
 * 片段里去掉用到这些动作的类型（以及连到它们的关系、挂在它们上的度量 / 指标 / 说明 / 验证规则）：
 * 集成里没有可选动作时用（例如老的 Shopify 集成只有订单、客户，不带商品与库存）
 */
export function withoutActions(def: OntologyDef, actions: string[]): OntologyDef {
  if (!actions.length) return def;
  const drop = new Set(def.types.filter((t) => (t.sources ?? []).some((s) => actions.includes(s.action))).map((t) => t.name));
  if (!drop.size) return def;
  const measures = def.measures.filter((m) => !drop.has(m.on));
  const kept = new Set(measures.map((m) => m.name));
  const metricOk = (m: OntologyDef["metrics"][number]) => {
    if ("reuse" in m) return true;
    return [m.measure, m.numerator, m.denominator].every((x) => !x || kept.has(x) || def.metrics.some((o) => !("reuse" in o) && o.name === x && o.name !== m.name));
  };
  return {
    ...def,
    types: def.types.filter((t) => !drop.has(t.name)),
    links: def.links.filter((l) => !drop.has(l.from) && !drop.has(l.to)),
    measures,
    metrics: def.metrics.filter(metricOk),
    guidance: def.guidance.filter((g) => !g.on || !drop.has(g.on)),
    constraints: def.constraints.filter((c) => !drop.has(c.on)),
  };
}

export const PACKS: PlatformPack[] = [metaPack, googleAdsPack, shopifyPack, ga4Pack, ptenginePack].map(finish);

export function packOf(platform: Platform): PlatformPack {
  const p = PACKS.find((x) => x.platform === platform);
  if (!p) throw new Error(`no mapping pack for ${platform}`);
  return p;
}

/** 所有数据包里有默认值的设置（运行时补上没填的，server/ontology/runtime.ts） */
export const packSettingDefaultValues = (): Record<string, string> => Object.fromEntries(PACKS.flatMap((p) => p.settings.filter((s) => s.default !== undefined).map((s) => [s.key, s.default!] as const)));

/** 数据包设置项的标题（msg 源文案；发布前检查写「Meta 广告账户」而不是键名） */
export const packSettingOf = (key: string): { title: string; help: string; default?: string } | null => {
  for (const p of PACKS) for (const s of p.settings) if (s.key === key) return { title: s.title, help: s.help, ...(s.default !== undefined ? { default: s.default } : {}) };
  return null;
};

/**
 * 确认卡上的数据包设置（values.<key>）：标题用业务名，取值写业务话，技术名与原值收进技术细节；
 * 改口径的设置（metric）放进「口径」组并写清影响；写的就是默认值时说明数字不变（演示走查：卡上露出 meta_conversion_action、「空 → omni_purchase」放在「设置」里）
 */
export function withPackSetting(item: ChangeItem, locale: Locale = "zh"): ChangeItem {
  if (item.kind !== "setting" || !item.name.startsWith("values.")) return item;
  const key = item.name.slice("values.".length);
  const s = PACKS.flatMap((p) => p.settings).find((x) => x.key === key);
  if (!s) return item;
  const row = item.rows.find((r) => !r.tech);
  const before = row?.before ?? null;
  const after = row?.after ?? null;
  const unchanged = before === null && s.default !== undefined && s.default === after;
  const word = (v: string | null) => (v !== null && s.words?.[v] ? [s.words[v]] : undefined);
  const words = { ...(word(before) ? { before: word(before) } : {}), ...(word(after) ? { after: word(after) } : {}) };
  const impact = unchanged ? msg("和默认值一样，只是写明：数字不变") : s.impact;
  return {
    ...item,
    title: translate(locale, s.title),
    section: s.metric ? "metric" : "setting",
    rows: [
      { field: CHANGE_FIELD_LABEL.value, before, after, ...(words.before || words.after ? { words } : {}) },
      { field: key, tech: true, before, after },
    ],
    setting: {
      key,
      label: s.title,
      ...(impact ? { impact } : {}),
      ...(before === null && s.default !== undefined ? { default: s.default } : {}),
      ...(s.words ? { words: s.words } : {}),
      ...(unchanged ? { unchanged: true as const } : {}),
    },
  };
}

/** 有默认值的设置（例如 meta_conversion_action = omni_purchase） */
export const packSettingDefaults = (platform: Platform): Record<string, string> =>
  Object.fromEntries(packOf(platform).settings.filter((s) => s.default !== undefined).map((s) => [s.key, s.default!]));

// ---------------------------------------------------------------- 套用

export type PackIntegration = { id: string; name: string; data: IntegrationConfig };

export type PackProblemCode = "integration_missing" | "integration_draft" | "actions_missing" | "actions_mismatch" | "not_connected" | "setting_missing";
/** message 是 msg() 源文案（界面 t(message, params)、Agent 按 locale 翻译）；params 不含凭据 */
export type PackProblem = { code: PackProblemCode; message: string; params?: Params; next?: StepNext };

export type ApplyPackResult = {
  platform: StandardPlatform;
  /** 公共本体草稿片段（合并用 shared/ontology/merge.ts） */
  fragment: OntologyDef;
  /** 设置：调用方给的 + 有默认值的（要写回本体设置） */
  settings: Record<string, string>;
  /** 集成里缺的标准读动作、同名但写法不对的 */
  missing: string[];
  mismatched: StandardMismatch[];
  /** 集成里没有、片段因此没带相应类型的可选动作（补上就能多带，例如 Shopify 的商品与库存） */
  optionalMissing: string[];
  problems: PackProblem[];
};

export type ApplyPackOptions = {
  /** 集成连上了没有（不知道时不填，不报没连接） */
  connected?: boolean | null;
  locale?: Locale;
  timezone?: string;
  currency?: string;
};

/**
 * 套用数据包：给出公共本体片段（集成没有时按建议标识引用，接入后照样能用），以及接通前还缺什么、下一步点哪里。
 * 问题按处理顺序：接入 / 发布 / 补动作 / 连接 / 填设置。
 */
export function applyPack(platform: StandardPlatform, integration: PackIntegration | null, settings: Record<string, string>, opts: ApplyPackOptions = {}): ApplyPackResult {
  const pack = packOf(platform);
  const locale = opts.locale ?? "zh";
  const label = platformLabel(platform, platform);
  const slug = integration?.data.slug || STANDARD_PLATFORMS[platform].slug;
  const merged: Record<string, string> = { ...packSettingDefaults(platform) };
  for (const [k, v] of Object.entries(settings)) if (typeof v === "string" && v.trim()) merged[k] = v;
  let fragment = pack.fragment({ integration: slug, settings: merged, locale, timezone: opts.timezone, currency: opts.currency });
  const problems: PackProblem[] = [];
  const optional = pack.optionalActions ?? [];
  let optionalMissing: string[] = [];
  const actionsText = (xs: string[]) => xs.join(", ");
  let missing: string[] = [...pack.requiredActions];
  let mismatched: StandardMismatch[] = [];

  if (!integration && isMcpPlatform(platform)) {
    // 走 MCP 的平台：接的是平台官方的 MCP 服务（OAuth 授权一次），不建系统集成
    problems.push({
      code: "integration_missing",
      message: msg("还没有接入 {platform}：让 Kumi 接入它的 MCP 服务（登录授权一次就行），接好就能用"),
      params: { platform: label },
      next: { kind: "build_mcp", integration: slug, platform },
    });
  } else if (!integration) {
    problems.push({
      code: "integration_missing",
      message: msg("还没有接入 {platform}：让 Kumi 接入（按标准读动作 {actions} 建），连接账号后就能用"),
      params: { platform: label, actions: actionsText([...pack.requiredActions, ...optional]) },
      next: { kind: "build_integration", integration: slug, platform, actions: [...pack.requiredActions, ...optional] },
    });
  } else if (integration.data.transport === "mcp") {
    // MCP 连接（mcp-source.ts 当成集成）：没有草稿、不用补动作——工具清单由「连接测试」从服务拿；授权在 MCP 连接页
    const chk = checkStandardActions(platform, integration.data.actions ?? []);
    optionalMissing = optional.filter((a) => chk.missing.includes(a)).sort();
    fragment = withoutActions(fragment, optionalMissing);
    missing = chk.missing.filter((a) => pack.requiredActions.includes(a)).sort();
    const name = integration.name;
    const fix = (action: string): StepNext => ({ kind: "fix_integration", integrationId: integration.id, integration: slug, action });
    if (integration.data.status !== "ready")
      problems.push({ code: "integration_draft", message: msg("MCP 连接「{name}」上次连接测试没通过：在 MCP 连接页重新连接测试，通过后本体才能用"), params: { name }, next: fix(pack.requiredActions[0]) });
    if (missing.length)
      problems.push({
        code: "actions_missing",
        message: msg("MCP 连接「{name}」的工具清单里还没有 {actions}：在 MCP 连接页点「连接测试」刷新工具；还是没有就说明这个账号没开通"),
        params: { name, actions: actionsText(missing) },
        next: fix(missing[0]),
      });
    if (opts.connected === false)
      problems.push(
        integration.id.startsWith("ptengine_profile_")
          ? // 导入的 Ptengine 档案（server/integrations/ptengine/source.ts）：连接失效了，在档案详情里重新连接
            { code: "not_connected", message: msg("Ptengine 档案「{name}」的连接已失效：请档案的管理者在档案详情里点「重新连接」，重新登录一次 Ptengine"), params: { name }, next: { kind: "connect", integrationId: integration.id, connectUrl: connectUrlOf(integration.id) } }
          : { code: "not_connected", message: msg("还没有授权 MCP 连接「{name}」：在 MCP 连接页点「授权」登录一次，之后就能实时查询"), params: { name }, next: { kind: "connect", integrationId: integration.id, connectUrl: connectUrlOf(integration.id) } },
      );
  } else {
    const chk = checkStandardActions(platform, integration.data.actions ?? []);
    // 可选动作缺了或写法不对：不挡套用，片段里不带用到它们的类型
    optionalMissing = optional.filter((a) => chk.missing.includes(a) || chk.mismatched.some((m) => m.name === a)).sort();
    fragment = withoutActions(fragment, optionalMissing);
    missing = chk.missing.filter((a) => pack.requiredActions.includes(a)).sort();
    mismatched = chk.mismatched.filter((m) => pack.requiredActions.includes(m.name));
    const name = integration.name;
    const fixActions = (actions: string[]): StepNext => ({ kind: "add_actions", integrationId: integration.id, integration: slug, name, platform, actions });
    if (integration.data.status !== "ready")
      problems.push({
        code: "integration_draft",
        message: msg("集成「{name}」还是草稿，发布后本体才能用"),
        params: { name },
        next: { kind: "fix_integration", integrationId: integration.id, integration: slug, action: pack.requiredActions[0] },
      });
    if (missing.length)
      problems.push({
        code: "actions_missing",
        message: msg("集成「{name}」还少 {platform} 数据包要用的标准读动作：{actions}。让 Kumi 给这个集成补上，不用另建"),
        params: { name, platform: label, actions: actionsText(missing) },
        next: fixActions(missing),
      });
    if (mismatched.length) {
      const names = mismatched.map((m) => m.name);
      problems.push({
        code: "actions_mismatch",
        message: msg("集成「{name}」的标准读动作 {actions} 和约定的写法不一样（方法、路径或参数），数据包取不到数。让 Kumi 按标准改好"),
        params: { name, actions: actionsText(names) },
        next: fixActions(names),
      });
    }
    if (opts.connected === false)
      problems.push({
        code: "not_connected",
        message: msg("还没有连接集成「{name}」的账号，连接后才能实时查询"),
        params: { name },
        next: { kind: "connect", integrationId: integration.id, connectUrl: connectUrlOf(integration.id) },
      });
  }
  for (const s of pack.settings)
    if (s.required && !merged[s.key]?.trim())
      problems.push({
        code: "setting_missing",
        message: msg("{platform} 还要在本体设置里填「{setting}」：{help}"),
        params: { platform: label, setting: translate(locale, s.title), help: translate(locale, s.help) },
        next: { kind: "settings", setting: s.key },
      });
  return { platform, fragment, settings: merged, missing, mismatched, optionalMissing, problems };
}

// ---------------------------------------------------------------- 样本

/** 按片段里的来源把一页原始响应取成属性值（构建时看样本、测试用；不打码，调用方负责） */
export function mapResponse(def: OntologyDef, sourceId: string, response: unknown, settings: Record<string, string> = {}): { rows: Record<string, unknown>[]; issues: number } {
  const t = def.types.find((x) => (x.sources ?? []).some((s) => s.id === sourceId));
  const s = t?.sources?.find((x) => x.id === sourceId);
  if (!t || !s) throw new Error(`no source ${sourceId}`);
  const raw = response && typeof response === "object" ? getPointer(response, s.items) : undefined;
  const items = Array.isArray(raw) ? raw : raw && typeof raw === "object" ? [raw] : [];
  const props = t.properties.filter((p) => !p.retired);
  let issues = 0;
  const rows = items.map((rec) => {
    const { value, errors } = applyMap(rec, s.map, { setting: settings });
    if (errors.length) issues++;
    return Object.fromEntries(props.map((p) => [p.name, coerceLive(p, value[p.name])]));
  });
  return { rows, issues };
}

export type SampleIssue = { source: string; field: string; problem: "missing" | "type"; expected?: string; count: number };

/** 样本校验：原始记录里必须有的字段在不在、类型对不对。只给字段和条数，不带值 */
export function runSampleChecks(platform: StandardPlatform, sourceId: string, response: unknown): SampleIssue[] {
  const chk = packOf(platform).sampleChecks.find((c) => c.source === sourceId);
  if (!chk) return [];
  const raw = response && typeof response === "object" ? getPointer(response, chk.items) : undefined;
  const items = Array.isArray(raw) ? raw : raw && typeof raw === "object" ? [raw] : [];
  const counts = new Map<string, SampleIssue>();
  const bump = (field: string, problem: SampleIssue["problem"], expected?: string) => {
    const k = `${field}\n${problem}`;
    const cur = counts.get(k) ?? { source: sourceId, field, problem, ...(expected ? { expected } : {}), count: 0 };
    cur.count++;
    counts.set(k, cur);
  };
  for (const rec of items) {
    for (const f of chk.required) {
      const v = getPointer(rec, f);
      if (v === undefined || v === null) bump(f, "missing");
    }
    for (const [f, ty] of Object.entries(chk.types)) {
      const v = getPointer(rec, f);
      if (v !== undefined && v !== null && typeof v !== ty) bump(f, "type", ty);
    }
  }
  return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([, v]) => v);
}
