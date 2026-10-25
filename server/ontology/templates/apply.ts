/**
 * 一键起步（计划 M2-8）与它的配套接口：
 * - templatesOverview：两个模板 + 每个平台的接入情况（platformSources：已接通 / 缺动作 / 没有集成 / 未连接 / 缺设置，带下一步）+ 公共本体的设置；
 * - applyTemplate：把模板（已就绪平台的数据包 + 模板自己的部分）合并进公共本体草稿（只增不删、不发布），写设置（平台默认值、
 *   用户在对话框里点选的账户等）、默认基准问题（已有的题保留）、场景「大促复盘」草稿（还没有时）；
 * - settingOptions：「从标准动作结果里选设置」——用调用者自己的凭据调一次集成的标准读动作（例如 Meta 的 list_ad_accounts），
 *   列出可选的账户，不用手填 ID（模板对话框与本体设置抽屉共用）；
 * - dataAccess：概览「数据接入」——按「接通后能多回答哪些基准问题」排序的清单，每项带一步就能完成的下一步。
 * 集成一律由接入数据（Kumi）建（下一步 build_integration / add_actions），这里不建集成、不存凭据。
 */
import { IsNull } from "typeorm";
import { repo } from "../../db/data-source.ts";
import { Assets, OntoObjects, OntoRules } from "../../db/entities.ts";
import { ApiError, audit, fail, type Context } from "../../store";
import { getAsset } from "../../assets/repo";
import { callIntegration, engineMaxResponseBytes } from "../../integrations/engine.ts";
import { callSource } from "../mcp-source.ts";
import { msg, translate, type Locale } from "../../../shared/i18n/index.ts";
import { answerability, type BenchmarkCase } from "../../../shared/ontology/answerability.ts";
import { applyMap, applyMapExpr, getPointer } from "../../../shared/ontology/map-expr.ts";
import { log } from "../../log";
import { mergeDefs, mergeIntoExisting } from "../../../shared/ontology/merge.ts";
import { platformLabel } from "../../../shared/ontology/labels.ts";
import { renderInput } from "../../../shared/ontology/template.ts";
import { isMcpPlatform, STANDARD_PLATFORMS, standardAction, type StandardPlatform } from "../../../shared/ontology/standard-actions.ts";
import type { StepNext } from "../../../shared/ontology/step-next.ts";
import { emptyDef, type OntologyDef } from "../../../shared/ontology/types.ts";
import { boundAgents, createScenario, getOntology, listOntologies, ontologyData, patchOntology, presentOntology, saveDraft, type OntologyDetail } from "../defs.ts";
import { availabilityOf, saveBenchmarkQuestions } from "../benchmark.ts";
import { connectUrlOf } from "../live.ts";
import { PACKS, packOf, packSettingDefaults, type PackProblemCode } from "../packs/index.ts";
import { platformCandidates, platformSources, type PlatformSource } from "../packs/sources.ts";
import { questionPlatforms, templateCore, templateOf, templateQuestions, TEMPLATES, type MarketingTemplate, type TemplateBuild } from "./index.ts";
import type { TemplateObject } from "./types.ts";

/** 这些问题没解决前，平台不放进公共本体（集成不存在 / 没发布 / 缺动作时发布检查会拦住） */
const BLOCKING: PackProblemCode[] = ["integration_missing", "integration_draft", "actions_missing", "actions_mismatch"];
export const platformUsable = (s: Pick<PlatformSource, "problems">) => !s.problems.some((p) => BLOCKING.includes(p.code));

type CoreState = { id: string; draft: OntologyDef; published: OntologyDef | null; draftHash: string; values: Record<string, string>; timezone: string; currency: string; benchmarkSetId: string | null };

async function coreState(ctx: Context, locale: Locale, need: "view" | "edit" = "view"): Promise<CoreState> {
  const a = await getOntology(ctx, "core", { need, locale });
  const d = ontologyData(a);
  return { id: a.id, draft: d.draft ?? emptyDef(), published: d.published, draftHash: d.draftHash, values: { ...(d.settings?.values ?? {}) }, timezone: d.settings?.timezone || "UTC", currency: d.settings?.currency || "USD", benchmarkSetId: d.settings?.benchmarkSetId ?? null };
}

async function benchmarkCases(ctx: Context, setId: string | null): Promise<(BenchmarkCase & Record<string, unknown>)[]> {
  if (!setId) return [];
  try {
    const set = await getAsset(ctx, setId, { kinds: ["evalset"] });
    return ((set.data as { cases?: (BenchmarkCase & Record<string, unknown>)[] }).cases ?? []).map((c) => ({ ...c }));
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------- 模板列表

export type TemplatesOverview = {
  templates: { id: string; title: string; line: string; description: string; platforms: { platform: StandardPlatform; role: string; brings: string }[]; questions: number; decisions: string[] }[];
  sources: (PlatformSource & { usable: boolean })[];
  core: { empty: boolean; published: boolean; draftHash: string; timezone: string; currency: string; values: Record<string, string> };
};

export async function templatesOverview(ctx: Context, locale: Locale): Promise<TemplatesOverview> {
  const core = await coreState(ctx, locale);
  const sources = await platformSources(ctx, { settings: core.values, locale });
  return {
    templates: TEMPLATES.map((t) => ({
      id: t.id,
      title: translate(locale, t.title),
      line: translate(locale, t.line),
      description: translate(locale, t.description),
      platforms: t.platforms.map((p) => ({ platform: p.platform, role: p.role, brings: translate(locale, p.brings) })),
      questions: t.questions.length,
      decisions: t.decisions.map((d) => translate(locale, d)),
    })),
    sources: sources.map((s) => ({ ...s, usable: platformUsable(s) })),
    core: { empty: !core.draft.types.length, published: !!core.published, draftHash: core.draftHash, timezone: core.timezone, currency: core.currency, values: core.values },
  };
}

// ---------------------------------------------------------------- 一键起步

export type ApplyTemplateInput = { timezone?: string; currency?: string; settings?: Record<string, string>; expectedDraftHash?: string };
export type ApplyTemplateResult = {
  detail: OntologyDetail;
  /** 合并进公共本体草稿的变更条数 */
  changes: number;
  /** 放进公共本体的平台 */
  included: StandardPlatform[];
  /** 还没接通、没放进公共本体的平台，与接通它们的下一步 */
  missing: { platform: StandardPlatform; label: string; next: StepNext | null }[];
  /** 新加的基准问题条数、基准问题总数 */
  questions: { added: number; total: number };
  scenario: { id: string; name: string; created: boolean } | null;
};

const clean = (v: Record<string, string> | undefined) => Object.fromEntries(Object.entries(v ?? {}).map(([k, x]) => [k, String(x ?? "").trim()]).filter(([, x]) => x));

/** 套用模板：写公共本体草稿、设置、基准问题、场景草稿；不发布 */
export async function applyTemplate(ctx: Context, id: string, input: ApplyTemplateInput, locale: Locale): Promise<ApplyTemplateResult> {
  const t = templateOf(id);
  const core = await coreState(ctx, locale, "edit");
  const values = { ...core.values, ...clean(input.settings) };
  const timezone = input.timezone?.trim() || core.timezone;
  const currency = input.currency?.trim().toUpperCase() || core.currency;
  const wanted = t.platforms.map((p) => p.platform);
  const sources = await platformSources(ctx, { settings: values, locale, platforms: wanted });
  const usable = sources.filter(platformUsable);
  if (!usable.length) fail(400, "还没有能用的平台：先让 Kumi 接入至少一个平台，再从模板起步", undefined, { code: "no_platform" });
  // 平台的默认设置（例如 Meta 的购买转化口径）；用户已经填过的不动
  for (const s of usable) for (const [k, v] of Object.entries(packSettingDefaults(s.platform))) if (!values[k]) values[k] = v;
  const build: TemplateBuild = { platforms: Object.fromEntries(usable.map((s) => [s.platform, s.integration!.slug])), skipActions: Object.fromEntries(usable.map((s) => [s.platform, s.optionalMissing ?? []])), settings: values, locale, timezone, currency };
  const fragment = templateCore(t, build);

  // 设置先写（时区 / 币种要先合法；保存后立即生效，不进草稿）
  const settingsChanged = JSON.stringify(values) !== JSON.stringify(core.values) || timezone !== core.timezone || currency !== core.currency;
  if (settingsChanged) await patchOntology(ctx, "core", { settings: { values, timezone, currency } });
  const { asset, changes } = await saveDraft(ctx, "core", { definition: mergeIntoExisting(core.draft, fragment), expectedDraftHash: input.expectedDraftHash ?? core.draftHash });
  const nextDraft = ontologyData(asset).draft;

  // 基准问题：已有的保留，模板的题按 id / 题目去重后补上
  const existing = await benchmarkCases(ctx, ontologyData(asset).settings?.benchmarkSetId ?? null);
  const seen = new Set(existing.flatMap((c) => [c.id, c.input.trim()]));
  // 动作题按工作空间里真实的广告活动生成（取不到就不放动作题）
  const objects = t.questions.some((q) => q.action?.pick) ? await campaignSamples(ctx, fragment, build, values) : [];
  const fresh = templateQuestions(t, locale, objects).filter((q) => !seen.has(q.id) && !seen.has(q.input.trim()));
  let total = existing.length;
  if (fresh.length) total = (await saveBenchmarkQuestions(ctx, "core", [...existing, ...fresh], locale, { origin: "generated" })).count;

  // 场景（还没有这个标识的场景时才建；公共本体里没有要用的类型时不建）
  let scenario: ApplyTemplateResult["scenario"] = null;
  if (t.scenario) {
    const list = await listOntologies(ctx, locale);
    const found = list.scenarios.find((s) => s.slug === t.scenario!.slug);
    if (found) scenario = { id: found.id, name: found.name, created: false };
    else {
      const def = t.scenario.def(nextDraft, build);
      if (def) {
        const name = translate(locale, t.scenario.name);
        const s = await createScenario(ctx, { name, slug: t.scenario.slug, description: translate(locale, t.scenario.description) }, locale);
        await saveDraft(ctx, s.id, { definition: def, expectedDraftHash: ontologyData(s).draftHash });
        scenario = { id: s.id, name, created: true };
      }
    }
  }
  await audit(ctx, "ontology.template", asset.id, { template: t.id, platforms: usable.map((s) => s.platform), changes: changes.length, questions: fresh.length, ...(scenario?.created ? { scenario: scenario.id } : {}) });
  return {
    detail: await presentOntology(ctx, await getOntology(ctx, "core", { locale })),
    changes: changes.length,
    included: usable.map((s) => s.platform),
    missing: sources.filter((s) => !platformUsable(s)).map((s) => ({ platform: s.platform, label: s.label, next: s.problems.find((p) => p.next)?.next ?? null })),
    questions: { added: fresh.length, total },
    scenario,
  };
}

/** 动作题用的真实对象：按刚套上的数据包，用调用者自己的凭据取一页广告活动（名字与状态）；取不到（没连接、出错）是空的，不影响起步 */
async function campaignSamples(ctx: Context, fragment: OntologyDef, build: TemplateBuild, values: Record<string, string>): Promise<TemplateObject[]> {
  const campaign = fragment.types.find((x) => x.name === "campaign");
  if (!campaign?.sources?.length) return [];
  const { integrations } = await platformCandidates(ctx);
  const bySlug = new Map([...integrations.values()].map((i) => [i.data?.slug, i]));
  const out: TemplateObject[] = [];
  for (const src of campaign.sources) {
    if (!Object.values(build.platforms).includes(src.integration)) continue;
    const integ = bySlug.get(src.integration);
    if (!integ) continue;
    try {
      const input = renderInput(structuredClone(src.input), { setting: values, page: { size: 50 } });
      const res = await callIntegration(ctx, integ, src.action, input as Record<string, unknown>, { maxBytes: engineMaxResponseBytes() });
      if (!res.ok) continue;
      const raw = getPointer(res.data, src.items);
      for (const item of Array.isArray(raw) ? raw.slice(0, 50) : []) {
        const v = applyMap(item, src.map).value;
        const title = v[campaign.titleProperty];
        if (title === null || title === undefined || title === "") continue;
        out.push({ title: String(title).slice(0, 120), status: v.status === null || v.status === undefined ? null : String(v.status) });
      }
    } catch (e) {
      log.warn("起步时取广告活动样本失败（动作题先不放）", { integration: src.integration, err: e instanceof Error ? e.message : String(e) });
    }
  }
  return out;
}

// ---------------------------------------------------------------- 从标准动作结果里选设置

export type SettingOption = { value: string; label: string; /** 同一条记录上的其他设置（例如选 Meta 广告账户时一起带上账户币种） */ also?: Record<string, string>; /** 列表里跟在名字后面的补充（Ptengine 站点的域名，方便核对） */ detail?: string };
/** suggested：推荐的那一项（Ptengine 站点和广告落地页同一个域名，server/ontology/landing-hosts.ts）；没有就不带 */
export type SettingOptions = { key: string; platform: StandardPlatform; integration: { id: string; name: string }; options: SettingOption[]; truncated: boolean; suggested?: { value: string; domain: string } };

const OPTIONS_MAX = 200;

/** 能从标准动作结果里选的设置项：key → 平台与动作 */
export function pickableSettings(): { key: string; platform: StandardPlatform; action: string }[] {
  // 跟着别的设置带上的网站域名（siteDomain）不单独点选
  return PACKS.flatMap((p) => p.settings.filter((s) => s.from && !s.siteDomain).map((s) => ({ key: s.key, platform: p.platform, action: s.from!.action })));
}

const notConnected = (id: string, name: string): never =>
  fail(409, "你还没有连接「{name}」的账号：连接后才能列出可选的账户", { name }, { code: "integration_not_connected", details: { next: { kind: "connect", integrationId: id, connectUrl: connectUrlOf(id) } satisfies StepNext } }) as never;

/** values：列候选要用到的别的设置（对话框里还没保存的值），盖在本体设置上 */
export async function settingOptions(ctx: Context, key: string, values: Record<string, string> = {}, locale: Locale = "zh"): Promise<SettingOptions> {
  const pack = PACKS.find((p) => p.settings.some((s) => s.key === key && s.from));
  if (!pack) fail(404, "设置「{key}」不能从平台里选，请直接填写", { key }, { code: "not_pickable" });
  const setting = pack!.settings.find((s) => s.key === key)!;
  const from = setting.from!;
  const { byPlatform, integrations } = await platformCandidates(ctx);
  const cand = byPlatform[pack!.platform].find((c) => c.ready && !c.missing.includes(from.action)) ?? null;
  if (!cand)
    fail(409, "还没有能用的 {platform} 集成：先让 Kumi 接入，再回来选", { platform: platformLabel(pack!.platform, pack!.platform) }, {
      code: "integration_missing",
      details: {
        next: (isMcpPlatform(pack!.platform)
          ? { kind: "build_mcp", integration: STANDARD_PLATFORMS[pack!.platform].slug, platform: pack!.platform }
          : { kind: "build_integration", integration: STANDARD_PLATFORMS[pack!.platform].slug, platform: pack!.platform, actions: [...pack!.requiredActions] }) satisfies StepNext,
      },
    });
  if (!cand!.connected) notConnected(cand!.id, cand!.name);
  const integ = integrations.get(cand!.id)!;
  // 入参：数据包里用同一个动作的来源（例如 Meta 账户列表要 fields）；页大小按标准动作约定
  const frag = pack!.fragment({ integration: integ.data.slug, settings: {} });
  const src = frag.types.flatMap((x) => x.sources ?? []).find((s) => s.action === from.action);
  const size = standardAction(pack!.platform, from.action)?.page.size?.value ?? 100;
  // 参数可以引用别的设置（Ptengine 的目标列表要站点）：本体设置 + 对话框里还没保存的值；缺了就先请用户填那一项
  const base = from.input ?? src?.input;
  const known: Record<string, string> = { ...(await coreState(ctx, locale).then((c) => c.values).catch(() => ({}) as Record<string, string>)), ...values };
  let input: Record<string, unknown> = {};
  try {
    input = base ? (renderInput(structuredClone(base), { setting: known, page: { size: Math.min(size, 100) } }) as Record<string, unknown>) : {};
  } catch {
    const need = [...JSON.stringify(base ?? {}).matchAll(/\{\{\s*setting\.([\w.-]+)\s*\}\}/g)].map((m) => m[1]).find((k) => !known[k]?.trim()) ?? "";
    const title = packSettingTitle(need);
    fail(409, "先选好「{setting}」，再从列表里选这一项", { setting: title ? translate(locale, title) : need }, { code: "setting_missing", details: { next: { kind: "settings", setting: need } satisfies StepNext } });
  }
  // 带网站域名的设置（Ptengine 站点）：广告落地页的主机和平台列表同时取，不让推荐拖慢列表（代码复核 m6）；取不到是 []
  const domainKey = pack!.settings.find((x) => x.key !== key && x.siteDomain && x.from?.action === from.action && x.from.items === from.items)?.key;
  const hostsP = domainKey ? import("../landing-hosts.ts").then((m) => m.adLandingHosts(ctx, known)).catch(() => [] as string[]) : null;
  let res;
  try {
    res = await callSource(ctx, integ, from.action, input, { maxBytes: engineMaxResponseBytes() });
  } catch (e) {
    if (e instanceof ApiError && e.code === "integration_not_connected") notConnected(integ.id, integ.name);
    throw e;
  }
  if (!res.ok) fail(502, "「{name}」返回了错误（HTTP {status}），这次没列出可选的账户；可以先直接填写", { name: integ.name, status: res.status }, { code: "platform_error" });
  const raw = getPointer(res.data, from.items);
  const items = Array.isArray(raw) ? raw : [];
  const siblings = pack!.settings.filter((s) => s.key !== key && s.from?.action === from.action && s.from.items === from.items);
  const seen = new Set<string>();
  const options: SettingOption[] = [];
  for (const item of items) {
    const value = applyMapExpr(item, from.value);
    if (value === null || value === undefined || value === "") continue;
    const v = String(value);
    if (seen.has(v)) continue;
    seen.add(v);
    const lb = applyMapExpr(item, from.label);
    const also = Object.fromEntries(siblings.map((s) => [s.key, applyMapExpr(item, s.from!.value)]).filter(([, x]) => x !== null && x !== undefined && x !== "").map(([k, x]) => [k, String(x)]));
    options.push({ value: v, label: lb === null || lb === undefined || lb === "" ? v : String(lb), ...(Object.keys(also).length ? { also } : {}) });
    if (options.length >= OPTIONS_MAX) break;
  }
  // 同一条记录上带着网站域名（Ptengine 站点）：几个候选里和广告落地页同域名的那一个标成推荐
  let suggested: SettingOptions["suggested"];
  if (domainKey) for (const o of options) if (o.also?.[domainKey]) o.detail = o.also[domainKey];
  if (domainKey && hostsP && options.length > 1) {
    const { suggestSite } = await import("../landing-hosts.ts");
    suggested = suggestSite(options, domainKey, await hostsP) ?? undefined;
  }
  return { key, platform: pack!.platform, integration: { id: integ.id, name: integ.name }, options, truncated: items.length > options.length && options.length >= OPTIONS_MAX, ...(suggested ? { suggested } : {}) };
}

const packSettingTitle = (key: string) => PACKS.flatMap((p) => p.settings).find((s) => s.key === key)?.title;

// ---------------------------------------------------------------- 数据接入清单

export type DataAccessItem = {
  key: string;
  kind: "platform" | "upload";
  platform?: StandardPlatform;
  /** 平台名或类型标题 */
  label: string;
  /** 缺什么：没有集成 / 集成是草稿 / 缺动作 / 未连接 / 缺设置 / 已接通但还没放进本体 / 还没有数据 / 能读不能改（P1 N3：本体动作要的写动作或授权缺了） */
  status: "missing_integration" | "integration_draft" | "missing_actions" | "not_connected" | "missing_settings" | "not_in_core" | "empty" | "read_only";
  /** 一步就能完成的下一步：接入数据（Kumi） / 去连接 / 去填写 / 再套一次模板 / 上传文件 */
  next: StepNext | { kind: "template"; template: string } | { kind: "upload"; type: string } | null;
  /** 接通后能多回答的基准问题；later = 还要先同意存储数据（之后提供） */
  questions: string[];
  later: string[];
  /** 接通后带来什么（没有基准问题时也说得清） */
  brings?: string;
};

const STATUS_OF: Record<PackProblemCode, DataAccessItem["status"]> = {
  integration_missing: "missing_integration",
  integration_draft: "integration_draft",
  actions_missing: "missing_actions",
  actions_mismatch: "missing_actions",
  not_connected: "not_connected",
  setting_missing: "missing_settings",
};

/** 草稿像哪个模板：有交易是 B2B，有营销活动是 DTC */
export function templateOfDef(def: OntologyDef): MarketingTemplate | null {
  if (def.types.some((x) => x.name === "deal")) return templateOf("b2b");
  if (def.types.some((x) => x.name === "marketing_initiative")) return templateOf("dtc");
  return null;
}

/** 一份定义里来自某个平台的类型 */
const typesFrom = (def: OntologyDef, p: StandardPlatform) => def.types.filter((x) => (x.sources ?? []).some((s) => s.pack?.platform === p)).map((x) => x.name);

/**
 * 已经打开在用的本体动作（全名）：工作空间里绑定了本体的 Agent 选中的动作（AgentConfig.ontology.actions），
 * 加上没过期的自动规则里要执行的动作。「能读，不能改」只看这些——模板默认带的集成动作没人打开时不提（不给首次使用加噪音）。
 */
export async function enabledOntologyActions(ctx: Context): Promise<Set<string>> {
  const ids = (await repo(Assets).find({ where: { workspaceId: ctx.workspaceId, kind: "ontology", deletedAt: IsNull() }, select: { id: true } })).map((a) => a.id);
  const out = new Set((await boundAgents({ ...ctx, system: true }, ids)).flatMap((a) => a.actions));
  for (const r of await repo(OntoRules).find({ where: { workspaceId: ctx.workspaceId }, select: { id: true, then: true, status: true } })) {
    if (r.status === "expired") continue;
    try {
      for (const x of JSON.parse(r.then || "[]") as { action?: unknown }[]) if (typeof x?.action === "string") out.add(x.action);
    } catch {
      /* 坏数据：跳过 */
    }
  }
  return out;
}

/**
 * 能读，不能改（P1 N3）：本体里绑在这个平台上、已经打开在用的集成动作要的标准写动作，选中的集成里没按约定建（→ 让接入数据（Kumi）补上），
 * 或建了但授权范围不够（→ 去连接重新授权）。没有集成动作、或都齐了：null。
 */
function readOnlyOf(def: OntologyDef, p: StandardPlatform, s: PlatformSource, enabled: Set<string>): { next: StepNext; titles: string[] } | null {
  const cand = s.integration;
  if (!cand) return null;
  // 只看已经打开在用的集成动作（Agent 选中、自动规则用到）；公共本体动作的全名就是短名
  const used = (def.actions ?? []).filter((a) => a.kind === "integration" && enabled.has(a.name) && (a.integration ?? []).some((b) => b.standard.startsWith(`${p}.`)));
  const lacking = [...new Set(used.flatMap((a) => (a.integration ?? []).map((b) => b.standard)).filter((w) => w.startsWith(`${p}.`) && !cand.writes.includes(w)))];
  if (!lacking.length) return null;
  const names = lacking.map((w) => w.slice(p.length + 1));
  const titles = used.filter((a) => (a.integration ?? []).some((b) => lacking.includes(b.standard))).map((a) => a.title);
  const built = names.every((n) => cand.writeActions.includes(n));
  // 走 MCP 的平台（Ptengine）：写类工具由平台开放，开放后在 MCP 连接页连接测试刷新工具清单就有（不让集成构建去补）
  if (cand.id.startsWith("mcp_")) return { next: { kind: "fix_integration", integrationId: cand.id, integration: cand.slug, action: names[0] }, titles };
  return {
    next: built ? { kind: "connect", integrationId: cand.id, connectUrl: connectUrlOf(cand.id) } : { kind: "add_actions", integrationId: cand.id, integration: cand.slug, name: cand.name, platform: p, actions: names, write: true },
    titles,
  };
}

export async function dataAccess(ctx: Context, locale: Locale): Promise<{ items: DataAccessItem[]; questions: number }> {
  const core = await coreState(ctx, locale);
  const def = core.draft;
  const cases = await benchmarkCases(ctx, core.benchmarkSetId);
  const sources = await platformSources(ctx, { settings: core.values, locale });
  const t = templateOfDef(def);
  const scope = { layer: "core" as const, slug: "core", core: null };
  const verdicts = (d: OntologyDef) => new Map(answerability(d, scope, cases, availabilityOf(d, scope)).cases.map((c) => [c.caseId, c.status]));
  const now = verdicts(def);
  const inCore = (p: StandardPlatform) => typesFrom(def, p).length > 0;
  const items: DataAccessItem[] = [];
  let enabled: Set<string> | undefined;
  for (const s of sources) {
    const p = s.platform;
    // 只列这套本体用到的、或者按它的模板可能要接的平台；从零搭建的本体（不像任何模板）只列已经在用的平台（走查 8：处处是 DTC 的平台）
    if (!inCore(p) && (!t || !t.platforms.some((x) => x.platform === p))) continue;
    const brings = t?.platforms.find((x) => x.platform === p)?.brings;
    const problem = s.problems[0];
    let status: DataAccessItem["status"];
    let next: DataAccessItem["next"];
    let questions: string[] = [];
    let later: string[] = [];
    if (inCore(p)) {
      if (!problem) {
        // 读数都通了：看本体动作要的写动作（P1 N3）——缺了是「能读，不能改」，一步补上
        const ro = readOnlyOf(core.published ?? def, p, s, (enabled ??= await enabledOntologyActions(ctx)));
        if (ro) items.push({ key: `platform:${p}`, kind: "platform", platform: p, label: s.label, status: "read_only", next: ro.next, questions: [], later: [], brings: translate(locale, msg("补上后，本体动作「{actions}」就能改 {platform} 里的设置"), { actions: ro.titles.join(locale === "en" ? ", " : "、"), platform: s.label }) });
        continue;
      }
      status = STATUS_OF[problem.code];
      next = s.problems.find((x) => x.next)?.next ?? null;
      // 已经在本体里、但数据接不通：用到这个平台类型的题现在拿不到数
      const own = new Set(typesFrom(def, p));
      for (const c of cases) {
        const refs = [...(c.ontologyRefs?.types ?? [])];
        const ps = t ? questionPlatforms(t, refs, c.ontologyRefs?.metrics ?? [], def) : refs.filter((r) => own.has(r)).length ? [p] : [];
        if (!ps.includes(p)) continue;
        if (now.get(c.id) === "answerable") questions.push(c.input);
        else if (now.get(c.id) === "needs_stored") later.push(c.input);
      }
    } else {
      // 还不在本体里：假设接通后按模板（或只按数据包）补上，看能多回答哪些题
      const usable = platformUsable(s);
      status = usable ? "not_in_core" : STATUS_OF[problem!.code];
      next = usable ? { kind: "template", template: t?.id ?? "dtc" } : (s.problems.find((x) => x.next)?.next ?? null);
      const present = sources.filter((x) => inCore(x.platform)).map((x) => x.platform);
      const settings = { ...core.values, ...packSettingDefaults(p) };
      const extra = t
        ? templateCore(t, { platforms: Object.fromEntries([...present, p].map((x) => [x, sources.find((y) => y.platform === x)?.integration?.slug ?? x])), skipActions: Object.fromEntries([...present, p].map((x) => [x, sources.find((y) => y.platform === x)?.optionalMissing ?? []])), settings, locale, timezone: core.timezone, currency: core.currency })
        : packOf(p).fragment({ integration: s.integration?.slug ?? p, settings, locale, timezone: core.timezone, currency: core.currency });
      const merged = mergeDefs(def, extra);
      const after = verdicts(merged);
      // 只算真要用到这个平台数据的题：模板里别的平台的部分（例如 Shopify 的净销售额）一起补上时，不能记在 GA4 头上
      const needs = (c: (typeof cases)[number]) => !t || questionPlatforms(t, c.ontologyRefs?.types ?? [], c.ontologyRefs?.metrics ?? [], merged).includes(p);
      for (const c of cases) {
        if (now.get(c.id) === "answerable") continue;
        if (after.get(c.id) === "answerable" && needs(c)) questions.push(c.input);
        else if (c.needsStored && t && questionPlatforms(t, c.ontologyRefs?.types ?? [], c.ontologyRefs?.metrics ?? [], mergeDefs(def, extra)).includes(p)) later.push(c.input);
      }
      if (!t) later = [];
    }
    items.push({ key: `platform:${p}`, kind: "platform", platform: p, label: s.label, status, next, questions, later, ...(brings ? { brings: translate(locale, brings) } : {}) });
  }
  // 团队维护的类型：已发布、还没有数据的，上传文件后能回答的题
  for (const ty of (core.published?.types ?? []).filter((x) => x.origin === "native" && !x.retired)) {
    const n = await repo(OntoObjects).count({ where: { workspaceId: ctx.workspaceId, ontologyId: core.id, type: ty.name, deletedAt: IsNull() } });
    if (n > 0) continue;
    const questions = cases.filter((c) => (c.ontologyRefs?.types ?? []).includes(ty.name) && now.get(c.id) === "answerable").map((c) => c.input);
    items.push({ key: `upload:${ty.name}`, kind: "upload", label: ty.title || ty.name, status: "empty", next: { kind: "upload", type: ty.name }, questions, later: [] });
  }
  const order = (x: DataAccessItem) => [-x.questions.length, -x.later.length, x.kind === "upload" ? 1 : 0];
  items.sort((a, b) => {
    const oa = order(a);
    const ob = order(b);
    for (let i = 0; i < oa.length; i++) if (oa[i] !== ob[i]) return oa[i] - ob[i];
    return 0;
  });
  return { items, questions: cases.length };
}

