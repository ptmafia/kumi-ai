/**
 * 工作空间里的平台来源（计划 M2-2；给 M2-4 的 list_sources / apply_platform_pack 与 M2-8 的一键起步用）：
 * 看调用者看得到的集成，按地址与动作指纹认出平台（不看名字），挑每个平台最合适的那个集成，
 * 结合连接状态与本体设置给出「接通前还缺什么、下一步点哪里」。不调用平台、不读凭据内容。
 */
import { resources, type Context } from "../../store";
import { connectionsOf } from "../../integrations/credentials.ts";
import { isProfileSourceId, mcpSourceIntegrations } from "../mcp-source.ts";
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

// 同样可用时导入的 Ptengine 档案（走代理）排在 Ptengine MCP 连接前面（设计 §14：优先走代理，MCP 作回退）
const rank = (c: PlatformCandidate) => [c.ready ? 0 : 1, c.missing.length + c.mismatched.length, c.connected ? 0 : 1, isProfileSourceId(c.id) ? 0 : 1, -c.confidence];
const better = (a: PlatformCandidate, b: PlatformCandidate) => {
  const ra = rank(a);
  const rb = rank(b);
  for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return ra[i] - rb[i];
  return a.name.localeCompare(b.name);
};

/**
 * 每个平台的候选集成：调用者看得到、像这个平台（分数够）的，按「已发布 → 缺得少 → 已连接 → 更像」排。
 * 走 MCP 的平台（Ptengine）的候选是地址对得上的 MCP 连接（mcp-source.ts 当成集成；已连接 = 授权过）
 */
export async function platformCandidates(ctx: Context): Promise<{ byPlatform: Record<StandardPlatform, PlatformCandidate[]>; integrations: Map<string, Integ> }> {
  const integs = (await resources(ctx, "integration")) as Integ[];
  const conns: Record<string, { connected?: boolean }> = integs.length ? await connectionsOf(ctx, integs) : {};
  const mcps = await mcpSourceIntegrations(ctx);
  for (const m of mcps) conns[m.id] = { connected: m.connected };
  const list: Integ[] = [...integs, ...mcps];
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
      // MCP 连接：写类工具（服务没声明只读、又不是数据包的读工具）就是能绑成本体动作的写能力（ptengine.<工具名>）
      writes:
        cfg.transport === "mcp"
          ? (cfg.actions ?? []).filter((a) => a.effect === "write").map((a) => `${pack.platform}.${a.name}`)
          : STANDARD_WRITE_ACTIONS.filter((w) => w.platform === pack.platform && hasStandardWriteAction(w, cfg.actions ?? []) && writeScopeGranted(w, cfg.auth)).map((w) => `${w.platform}.${w.name}`),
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
): Promise<ApplyPackResult & { integration: PlatformCandidate | null; integrationNote?: string }> {
  packOf(platform);
  const settings = opts.settings ?? (await coreSettingValues(ctx));
  const { byPlatform, integrations } = await platformCandidates(ctx);
  const candidates = byPlatform[platform];
  const picked = opts.integrationId ? pickCandidate(candidates, opts.integrationId, platform) : { chosen: candidates[0] ?? null };
  const chosen = picked.chosen;
  const integ = chosen ? integrations.get(chosen.id)! : null;
  const pi: PackIntegration | null = integ ? { id: integ.id, name: integ.name, data: integ.data } : null;
  const r = applyPack(platform, pi, settings, { ...opts, connected: chosen ? chosen.connected : null });
  return { ...r, integration: chosen, ...(picked.note ? { integrationNote: picked.note } : {}) };
}

/** 指定的集成对不上（不是这个平台的集成、写错了）：不能套用，原因与候选交给调用方 */
export class PackIntegrationRefused extends Error {
  constructor(
    message: string,
    readonly candidates: { id: string; name: string; slug: string }[],
  ) {
    super(message);
  }
}

const norm = (s: string) => s.normalize("NFKC").trim().toLowerCase();

/**
 * 按调用方给的集成（id、标识或显示名都认，演示主线缺陷 2：复制来的集成标识是 meta-ads-walkthrough8，只按 id 找不到就退回了标准标识 meta-ads，
 * 来源绑到不存在的集成上）挑候选。对不上时：这个平台只有一个候选就用它（note 写明），有多个时拒绝并列出候选让模型选，一个都没有时拒绝——
 * 不把不存在的集成标识写进来源。
 */
export function pickCandidate(candidates: PlatformCandidate[], ref: string, platform: StandardPlatform): { chosen: PlatformCandidate | null; note?: string } {
  const r = norm(ref);
  const hit = candidates.find((c) => c.id === ref) ?? candidates.find((c) => norm(c.slug) === r) ?? candidates.find((c) => norm(c.name) === r);
  if (hit) return { chosen: hit };
  const label = platformLabel(platform, platform);
  const list = candidates.map((c) => ({ id: c.id, name: c.name, slug: c.slug }));
  // i18n-ignore：给模型看的说明
  if (candidates.length === 1) return { chosen: candidates[0], note: `没有叫「${ref}」的 ${label} 集成，用了工作空间里唯一的 ${label} 集成「${candidates[0].name}」（标识 ${candidates[0].slug}）。` };
  // i18n-ignore：给模型看的工具错误
  if (!candidates.length) throw new PackIntegrationRefused(`工作空间里没有「${ref}」这个集成，也没有别的 ${label} 集成：没有套用（不把不存在的集成写进来源）。先在这个对话里接入 ${label}（start_build，kind: "integration"），接好再套用；或者不传 integration，按数据包的建议标识先搭、接入后就能用。`, list);
  // i18n-ignore：给模型看的工具错误
  throw new PackIntegrationRefused(`工作空间里没有「${ref}」这个集成（id、标识、名字都对不上）；${label} 集成有 ${candidates.length} 个：${list.map((c) => `「${c.name}」（id ${c.id}，标识 ${c.slug}）`).join("、")}。按用户要用的那个重新调用（integration 写它的 id）；不确定是哪个就用 ask_user 让用户选。`, list);
}
