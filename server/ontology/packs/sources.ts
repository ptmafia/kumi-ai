/**
 * 工作空间里的平台来源（计划 M2-2；给 M2-4 的 list_sources / apply_platform_pack 与 M2-8 的一键起步用）：
 * 看调用者看得到的集成，按地址与动作指纹认出平台（不看名字），挑每个平台最合适的那个集成，
 * 结合连接状态与本体设置给出「接通前还缺什么、下一步点哪里」。不调用平台、不读凭据内容。
 */
import { resources, type Context } from "../../store";
import { connectionsOf } from "../../integrations/credentials.ts";
import { translate, type Locale } from "../../../shared/i18n/index.ts";
import { platformLabel } from "../../../shared/ontology/labels.ts";
import { checkStandardActions, hasStandardWriteAction, STANDARD_WRITE_ACTIONS, writeScopeGranted, type StandardMismatch, type StandardPlatform } from "../../../shared/ontology/standard-actions.ts";
import type { IntegrationConfig, Resource } from "../../../shared/types.ts";
import { applyPack, detectScore, DETECT_THRESHOLD, PACKS, packOf, type ApplyPackOptions, type ApplyPackResult, type PackIntegration, type PackProblem } from "./index.ts";

export type PlatformCandidate = {
  id: string;
  name: string;
  slug: string;
  confidence: number;
  /** 已发布 */
  ready: boolean;
  /** 调用者连上了没有（不需要凭据的集成是 true） */
  connected: boolean;
  /** 数据包要用、集成里还没有的标准读动作；同名但写法不对的 */
  missing: string[];
  mismatched: StandardMismatch[];
  /** 按约定建好、授权范围也够的标准写动作（"<platform>.<name>"，P1 N3「能读，不能改」）；writeActions = 集成里有的写动作名 */
  writes: string[];
  writeActions: string[];
};

export type PlatformSource = {
  platform: StandardPlatform;
  /** 显示名（Meta、Google Ads、Shopify、GA4） */
  label: string;
  pack: { version: string; apiVersion: string; verifiedAt: string };
  requiredActions: string[];
  /** 本体设置项（标题、说明已按 locale 翻译） */
  settings: { key: string; title: string; help: string; required: boolean; default?: string; from?: { action: string } }[];
  /** 选中的集成（没有为 null）与其他候选 */
  integration: PlatformCandidate | null;
  candidates: PlatformCandidate[];
  /** 接通前还缺什么（按处理顺序）；空 = 已就绪 */
  problems: PackProblem[];
  ready: boolean;
  /** 选中的集成里没有的可选标准读动作（不挡套用；用到它们的类型不放进本体，补上后再套一次就有） */
  optionalMissing: string[];
};

type Integ = Resource<IntegrationConfig>;

/** 本体设置（公共本体上的 values）；没有公共本体时是空的 */
async function coreSettingValues(ctx: Context): Promise<Record<string, string>> {
  try {
    const { getOntology } = await import("../defs.ts");
    const a = await getOntology(ctx, "core");
    return { ...((a.data as { settings?: { values?: Record<string, string> } }).settings?.values ?? {}) };
  } catch {
    return {};
  }
}

const rank = (c: PlatformCandidate) => [c.ready ? 0 : 1, c.missing.length + c.mismatched.length, c.connected ? 0 : 1, -c.confidence];
const better = (a: PlatformCandidate, b: PlatformCandidate) => {
  const ra = rank(a);
  const rb = rank(b);
  for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return ra[i] - rb[i];
  return a.name.localeCompare(b.name);
};

/** 每个平台的候选集成：调用者看得到、像这个平台（分数够）的，按「已发布 → 缺得少 → 已连接 → 更像」排 */
export async function platformCandidates(ctx: Context): Promise<{ byPlatform: Record<StandardPlatform, PlatformCandidate[]>; integrations: Map<string, Integ> }> {
  const list = (await resources(ctx, "integration")) as Integ[];
  const conns = list.length ? await connectionsOf(ctx, list) : {};
  const byPlatform = Object.fromEntries(PACKS.map((p) => [p.platform, [] as PlatformCandidate[]])) as Record<StandardPlatform, PlatformCandidate[]>;
  for (const r of list) {
    const cfg = r.data;
    if (!cfg) continue;
    const scores = PACKS.map((p) => ({ p, score: detectScore(p.platform, cfg) })).sort((a, b) => b.score - a.score);
    const best = scores[0];
    if (!best || best.score < DETECT_THRESHOLD) continue;
    const pack = best.p;
    const chk = checkStandardActions(pack.platform, cfg.actions ?? []);
    byPlatform[pack.platform].push({
      id: r.id,
      name: r.name,
      slug: cfg.slug,
      confidence: best.score,
      ready: cfg.status === "ready",
      connected: conns[r.id]?.connected !== false,
      missing: chk.missing.filter((a) => pack.requiredActions.includes(a)).sort(),
      mismatched: chk.mismatched.filter((m) => pack.requiredActions.includes(m.name)),
      writes: STANDARD_WRITE_ACTIONS.filter((w) => w.platform === pack.platform && hasStandardWriteAction(w, cfg.actions ?? []) && writeScopeGranted(w, cfg.auth)).map((w) => `${w.platform}.${w.name}`),
      writeActions: (cfg.actions ?? []).filter((a) => a.effect === "write").map((a) => a.name),
    });
  }
  for (const k of Object.keys(byPlatform) as StandardPlatform[]) byPlatform[k].sort(better);
  return { byPlatform, integrations: new Map(list.map((r) => [r.id, r])) };
}

export type PlatformSourcesOptions = { settings?: Record<string, string>; locale?: Locale; platforms?: StandardPlatform[] };

/** 四个平台各自的接入情况（顺序同 PACKS） */
export async function platformSources(ctx: Context, opts: PlatformSourcesOptions = {}): Promise<PlatformSource[]> {
  const locale = opts.locale ?? "zh";
  const settings = opts.settings ?? (await coreSettingValues(ctx));
  const { byPlatform, integrations } = await platformCandidates(ctx);
  return PACKS.filter((p) => !opts.platforms || opts.platforms.includes(p.platform)).map((pack) => {
    const candidates = byPlatform[pack.platform];
    const chosen = candidates[0] ?? null;
    const integ = chosen ? integrations.get(chosen.id)! : null;
    const r = applyPack(pack.platform, integ ? { id: integ.id, name: integ.name, data: integ.data } : null, settings, { connected: chosen ? chosen.connected : null, locale });
    return {
      platform: pack.platform,
      label: platformLabel(pack.platform, pack.platform),
      pack: { version: pack.version, apiVersion: pack.apiVersion, verifiedAt: pack.verifiedAt },
      requiredActions: [...pack.requiredActions],
      settings: pack.settings.map((s) => ({
        key: s.key,
        title: translate(locale, s.title),
        help: translate(locale, s.help),
        required: s.required,
        ...(s.default !== undefined ? { default: s.default } : {}),
        ...(s.from ? { from: { action: s.from.action } } : {}),
      })),
      integration: chosen,
      candidates,
      problems: r.problems,
      ready: r.problems.length === 0,
      optionalMissing: r.optionalMissing,
    };
  });
}

/**
 * 给一个平台套用数据包：挑这个平台最合适的集成（或指定 integrationId），返回片段、要写回的设置、问题与下一步。
 * 片段合并进公共本体草稿用 shared/ontology/merge.ts 的 mergeDefs / mergeFragment。
 */
export async function applyPackFor(
  ctx: Context,
  platform: StandardPlatform,
  opts: Omit<ApplyPackOptions, "connected"> & { settings?: Record<string, string>; integrationId?: string } = {},
): Promise<ApplyPackResult & { integration: PlatformCandidate | null }> {
  packOf(platform);
  const settings = opts.settings ?? (await coreSettingValues(ctx));
  const { byPlatform, integrations } = await platformCandidates(ctx);
  const candidates = byPlatform[platform];
  // 指定的集成：认 id，也认标识和名字（模型常把 list_sources 里的标识「shopify-gate」当成 id 传）——认不出时退回最合适的那个，
  // 不当成「没有集成」（否则片段按默认标识引用，和已有来源对不上，冒出一堆改数据源的变更）
  const ref = opts.integrationId?.trim();
  const chosen = (ref ? (candidates.find((c) => c.id === ref) ?? candidates.find((c) => c.slug === ref) ?? candidates.find((c) => c.name === ref) ?? candidates[0]) : candidates[0]) ?? null;
  const integ = chosen ? integrations.get(chosen.id)! : null;
  const pi: PackIntegration | null = integ ? { id: integ.id, name: integ.name, data: integ.data } : null;
  const r = applyPack(platform, pi, settings, { ...opts, connected: chosen ? chosen.connected : null });
  return { ...r, integration: chosen };
}
