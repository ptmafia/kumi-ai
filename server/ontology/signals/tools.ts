// 外部信号与背景信息的 Kumi 工具：
//   - setup_external_signals：接入天气 / 节假日 / 新闻热点 / X（确认卡写明会访问的外部来源、投放地区、关键词、每天几点自动采集）；
//   - collect_external_signals：现在去采一次（对话里要确认、卡上写会访问哪些来源；按时间的自动化自己的会话里不再确认——建自动化时已经确认过）；
//   查背景信息不在这里：外部事件和团队记的背景信息统一用 find_context（server/ontology/context/tools.ts → signals/find.ts），
//   按时间 / 地区 / 关键词查，附时段说明、可附实时天气，结果标明出处、外部内容只当资料。
// 只给 Kumi 自己回答的顶层运行（评估、API Key 没有）；读到的外部内容算外部内容（之后写记忆要确认）。
import { Type, type Static } from "typebox";
import type { KumiTool, ChordContext } from "../../engine/agent-types.ts";
import type { ToolContext } from "../../engine/tools.ts";
import type { OntologyToolKit } from "../tools.ts";
import type { PreviewView } from "../../../shared/cards/types.ts";
import { ApiError } from "../../store";
import { repo } from "../../db/data-source.ts";
import { Sessions } from "../../db/entities.ts";
import { CallRefused } from "../../engine/approval.ts";
import { isKumiConfig } from "../../../shared/assistant.ts";
import { translate, type Locale, type Params } from "../../../shared/i18n/index.ts";
import { backgroundRoles, backgroundTypes } from "./background.ts";
import { collectSignals, readSignalSettings, setupSignals, sourceHosts, SIGNAL_SOURCES, type CollectReport, type SignalSource } from "./service.ts";
import { findXSearch, metaTargetRegions, regionKey } from "./providers.ts";
import { sessionUserTexts } from "../../engine/user-quote.ts";
import { verifyQuote } from "../../../shared/declared/quote.ts";
import { declaredError, declaredRefusalText } from "../../../shared/declared/validate.ts";
import type { InstanceRuntime } from "../catalog.ts";
import type { OntologyRuntime } from "../runtime.ts";

export const SIGNAL_TOOL_LABELS = {
  setup_external_signals: "接入外部信号",
  collect_external_signals: "采集外部信号",
} as const;

import { UNTRUSTED_NOTE } from "./find.ts";
export { UNTRUSTED_NOTE };

const sourceEnum = Type.Union(SIGNAL_SOURCES.map((s) => Type.Literal(s)), { description: "weather 天气；holidays 公共节假日；news 新闻热点（无需密钥）；x 用工作空间里已有的 X 集成搜近期帖子（权限不够会自动改用新闻）" });
const setupParams = Type.Object({
  sources: Type.Array(sourceEnum, { minItems: 1, maxItems: 4, description: "要接哪些外部信号；用户没说就用 weather、holidays、news（有 X 集成时加 x）" }),
  regions: Type.Array(
    Type.Object({
      name: Type.String({ maxLength: 60, description: "城市名，用当地写法或英文更准：東京 / Tokyo、上海、Seoul" }),
      userQuote: Type.Optional(Type.String({ maxLength: 120, description: "Where the user named this place: their exact words copied from their message, in their language (for example 서울 when name is Seoul). Leave it out only for regions taken from the Meta ad set targeting or the previous settings." })),
    }),
    { maxItems: 5, description: "投放地区。用户没说时传空数组：先用 Meta 广告组的定向地区，读不到会退回、再用 ask_user 问，不要猜" },
  ),
  country: Type.Optional(Type.String({ maxLength: 2, description: "节假日按哪个国家（两位代码，例如 JP、CN、US）；不写 = 第一个地区所在的国家" })),
  keywords: Type.Array(Type.String({ maxLength: 40 }), { maxItems: 8, description: "找热点用的关键词：品牌、品类、主推商品（例如「运动鞋」「スニーカー」）。用户没说就先问" }),
  time: Type.Optional(Type.String({ description: "每天几点自动采集（工作空间时区 HH:mm），默认 07:30" })),
});
const collectParams = Type.Object({
  sources: Type.Optional(Type.Array(sourceEnum, { maxItems: 4, description: "只采这几种；不写 = 按外部信号设置全部采" })),
  keywords: Type.Optional(Type.Array(Type.String({ maxLength: 40 }), { maxItems: 8, description: "这次换用的关键词（例如用户说「看看竞品新品有没有新闻」）；不写 = 设置里的关键词" })),
  target: Type.Optional(Type.String({ maxLength: 80, description: "写进哪个背景信息类型（名字或标题）；不写 = 外部事件" })),
});
type SetupArgs = Static<typeof setupParams>;
type CollectArgs = Static<typeof collectParams>;

const localeOf = async (tc: ToolContext): Promise<Locale> => {
  const { runOf } = await import("../../engine/run-context.ts");
  return runOf(tc.runId)?.locale ?? "zh";
};
const zh = (m: string, p?: Params) => translate("zh", m, p);
const errZh = (e: unknown) => (e instanceof ApiError ? zh(e.source, e.params as Params) : e instanceof Error ? e.message : String(e));

export type RegionFrom = "user" | "meta" | "previous";

/** setup_external_signals 的一个地区：模型给的名字 + 用户原话（旧写法只给名字也收，名字本身当原话核对） */
export type RegionArg = { name: string; userQuote?: string };
export const regionArgs = (raw: unknown): RegionArg[] =>
  (Array.isArray(raw) ? raw : [])
    .map((r) => (typeof r === "string" ? { name: r } : r && typeof r === "object" ? { name: String((r as RegionArg).name ?? ""), ...(typeof (r as RegionArg).userQuote === "string" ? { userQuote: (r as RegionArg).userQuote } : {}) } : { name: "" }))
    .map((r) => ({ ...r, name: r.name.trim() }))
    .filter((r) => r.name);

/** 哪些地区是用户说的：userQuote（没写时用名字本身）确实出现在用户的话里（与语言无关，WP12 #83：「서울」→ Seoul 不再判成没说过） */
export function regionsFromUser(regions: RegionArg[], texts: string[]): Set<string> {
  return new Set(regions.filter((r) => verifyQuote(r.userQuote ?? r.name, texts) || (!!r.userQuote && verifyQuote(r.name, texts))).map((r) => r.name));
}

/**
 * 投放地区不能超出用户说过的（这个对话里的话、提问卡上的回答）、Meta 广告组定向里读到的、之前设置里已有的
 * （演示走查：用户只说了日本 / 东京，Kumi 自己加了「大阪」）。超出的退回：要扩大范围先问用户。返回每个地区的来源。
 * 「用户说过」看 userQuote 原话核对，不按地名词表互译。
 */
export async function checkRegionScope(tc: ToolContext, regions: RegionArg[]): Promise<Record<string, RegionFrom>> {
  const from: Record<string, RegionFrom> = {};
  if (!regions.length) return from;
  const said = regionsFromUser(regions, await sessionUserTexts(tc));
  const rest = regions.filter((r) => {
    if (!said.has(r.name)) return true;
    from[r.name] = "user";
    return false;
  });
  if (rest.length) {
    const prev = await readSignalSettings(tc.ctx).catch(() => null);
    const prevKeys = new Set((prev?.regions ?? []).map((r) => regionKey(r.name)));
    let meta: Set<string> | null = null;
    for (const { name: n } of rest) {
      if (prevKeys.has(regionKey(n))) {
        from[n] = "previous";
        continue;
      }
      if (!meta) {
        const { coreSettings } = await import("../defs.ts");
        const m = await metaTargetRegions(tc.ctx, (await coreSettings(tc.ctx))?.values?.meta_account_id).catch(() => null);
        meta = new Set((m?.regions ?? []).map(regionKey));
      }
      if (meta.has(regionKey(n))) from[n] = "meta";
    }
  }
  const outside = regions.filter((r) => !from[r.name]);
  if (outside.length) {
    const errs = outside.map((r, i) => declaredError(r.userQuote ? "quote_not_found" : "missing", `regions[${regions.indexOf(r) >= 0 ? regions.indexOf(r) : i}].userQuote`, "Copy the user's exact words naming this place, in their language; a translation or a place the user never named does not count."));
    throw new CallRefused(
      `没出确认卡：地区「${outside.map((r) => r.name).join("、")}」找不到用户说过它的原话（userQuote），Meta 广告组的定向里也没有。只用用户说过的地区${Object.keys(from).length ? `（${Object.keys(from).join("、")}）` : ""}，每个地区的 userQuote 照抄用户的原话（用户的语言）；要扩大范围（加别的城市），先用 ask_user 问用户，用户选了再调。\n${declaredRefusalText(errs)}`,
    );
  }
  return from;
}

/** 确认卡数据（component external_signals：没有面板，摘要见 src/features/conversation/approvalSummary.ts） */
export type ExternalSignalsCardData = { mode: "setup" | "collect"; hosts: string[]; regions: string[]; regionsFrom?: "meta"; keywords: string[]; sources: SignalSource[]; time?: string; target?: string };

function card(data: ExternalSignalsCardData): PreviewView {
  return { component: "external_signals", data: data as unknown as Record<string, unknown>, impact: [], editable: [], schema: {}, fields: {}, warnings: [] };
}

/** 采集结果给模型看的样子：每个来源的情况（中文）、写了几条、事件（最多 15 条，带出处） */
/** 每个来源的情况写成一句（给模型照说）：取到了没有、几条、少了几条为什么 */
const STATUS_TEXT: Record<CollectReport["sources"][number]["status"], string> = { ok: "取到了", degraded: "部分取到（已降级）", failed: "没取到", skipped: "没去取" };

function collectView(r: CollectReport) {
  const duplicates = r.sources.reduce((n, s) => n + (s.duplicates ?? 0), 0);
  return {
    target: r.target,
    sources: r.sources.map((s) => ({
      source: s.source,
      status: s.status,
      fetched: STATUS_TEXT[s.status],
      events: s.events,
      ...(s.duplicates ? { duplicates: s.duplicates, written: s.events - s.duplicates } : {}),
      ...(s.message ? { note: zh(s.message, s.params) } : {}),
      ...(s.details?.length ? { details: s.details.map((d) => zh(d.message, d.params)) } : {}),
    })),
    written: { inserted: r.written.inserted, updated: r.written.updated, unchanged: r.written.unchanged, failed: r.written.failed },
    // 各来源的条数加起来比写入的多：同一个链接（不同关注词、X 与新闻搜到同一篇）只记一次
    ...(duplicates ? { duplicatesNote: `各来源合计 ${r.sources.reduce((n, s) => n + s.events, 0)} 条，其中 ${duplicates} 条和别的关注词 / 来源是同一篇（同一链接），只记一次；实际写入 ${r.events.length} 条（新增 ${r.written.inserted}、更新 ${r.written.updated}、没变 ${r.written.unchanged}${r.written.failed ? `、失败 ${r.written.failed}` : ""}）。` } : {}),
    reading: "status 是 ok、events 是 0 的来源是「取到了、没有值得注意的」，不是没取到；只有 status 是 failed / skipped 才说没取到。条数照 events、duplicates、written 和 details 说，不要自己估。",
    events: r.events.slice(0, 15).map((e) => ({ kind: e.kind, title: e.title, start: e.start_date, end: e.end_date, region: e.region, source: { name: e.source_name, url: e.source_url } })),
    ...(r.events.length > 15 ? { more: r.events.length - 15 } : {}),
    untrusted: UNTRUSTED_NOTE,
  };
}

/** 运行时里有没有外部事件这类背景表（有才在 compute_metric 的同期提示里数条数） */
export function hasBackground(rt: OntologyRuntime | InstanceRuntime | null | undefined): boolean {
  if (!rt) return false;
  const units = [...(rt.core ? [rt.core.def] : []), ...rt.scenarios.map((s) => s.def)];
  return units.some((d) => d.types.some((t) => !!backgroundRoles(t)));
}

async function sessionKind(tc: ToolContext): Promise<string | null> {
  const s = await repo(Sessions).findOne({ where: { id: tc.sessionId, workspaceId: tc.ctx.workspaceId }, select: { id: true, kind: true } });
  return s ? String(s.kind ?? "") : null;
}

export async function compileSignalTools(tc: ToolContext, kit: OntologyToolKit): Promise<KumiTool<ToolContext>[]> {
  if (tc.ontologyEval || tc.ctx.apiKeyId || !tc.effectiveCfg || !isKumiConfig(tc.effectiveCfg)) return [];
  const kind = await sessionKind(tc);
  if (!kind || kind === "eval") return [];
  const unattended = kind === "automation";
  const settings = await readSignalSettings(tc.ctx).catch(() => null);
  const tools: KumiTool<ToolContext>[] = [];
  const previews = (tc.previews ??= new Map());
  const external = (tc.externalTools ??= new Set());

  // ---- 接入（只在有人的对话里）
  if (!unattended) {
    const name = "setup_external_signals";
    tc.labels.set(name, SIGNAL_TOOL_LABELS[name]);
    tc.approvalPolicy.set(name, () => true);
    (tc.forced ??= new Map()).set(name, async () => "会访问外部来源，并新建每天运行的自动化");
    kit.markIdempotent(tc, name, false);
    previews.set(name, async (raw: unknown) => {
      const a = (raw ?? {}) as SetupArgs;
      const sources = ((a.sources ?? []) as string[]).filter((s): s is SignalSource => (SIGNAL_SOURCES as readonly string[]).includes(s));
      if (!sources.length) throw new CallRefused("sources 至少选一种（weather / holidays / news / x）。");
      const asked = regionArgs(a.regions);
      let regions = asked.map((r) => r.name);
      let regionsFrom: "user" | "meta" = "user";
      if (asked.length) {
        const from = await checkRegionScope(tc, asked);
        if (Object.values(from).every((f) => f === "meta")) regionsFrom = "meta";
      } else {
        const { coreSettings } = await import("../defs.ts");
        const meta = await metaTargetRegions(tc.ctx, (await coreSettings(tc.ctx))?.values?.meta_account_id).catch(() => null);
        if (meta?.regions.length) {
          regions = meta.regions;
          regionsFrom = "meta";
        }
      }
      if (sources.includes("weather") && !regions.length) throw new CallRefused("要天气就要有投放地区：Meta 广告组里读不到定向地区，先用 ask_user 问用户在哪些城市投放，再调用。");
      if ((sources.includes("news") || sources.includes("x")) && !(a.keywords ?? []).some((k) => k.trim())) throw new CallRefused("找热点要关键词：先用 ask_user 问用户关注的品牌、品类或商品，再调用。");
      const x = sources.includes("x") ? await findXSearch(tc.ctx).catch(() => null) : null;
      const hosts = [...new Set(sourceHosts(sources, x ? x.integration.name : null).map((h) => h.host))];
      return card({ mode: "setup", hosts, regions, ...(regionsFrom === "meta" ? { regionsFrom } : {}), keywords: a.keywords ?? [], sources, time: a.time || "07:30" });
    });
    tools.push({
      name,
      label: SIGNAL_TOOL_LABELS[name],
      description:
        "接入外部信号（天气、公共节假日、新闻热点、X 帖子），回答「为什么转化低」这类问题时能对照同期的外部情况。用户说「接入天气 / 节假日 / 热点」「把天气和节假日也考虑进来」时用它。" +
        "要用户确认：确认卡写明会访问哪些外部来源、投放地区、关键词、每天几点自动采集。确认后：公共本体里加「外部事件」类型、记下设置、建一个每天采集的自动化，并马上采一次。" +
        "投放地区和关键词用户没说时先用 ask_user 问（一张卡最多 3 题），不要猜。regions 只写用户说过的城市（或 Meta 广告组定向里的），每个用户说的城市带 userQuote（用户原话里的地名，照抄）：用户说「日本、东京」就只写东京，不要自己加大阪等别的城市；想扩大范围先问用户。参数不合法时不会出卡，按原因改好再调。",
      parameters: setupParams,
      executionMode: "sequential",
      async execute(_id: string, p: SetupArgs, _u: unknown, t: ToolContext, _inv: unknown, context: ChordContext) {
        await kit.check(t, context);
        const locale = await localeOf(t);
        // 地区不超出用户说过的（预览时核对过；这里再核一次，自动允许时不经过预览）
        const asked = regionArgs(p.regions);
        const regionFrom = await checkRegionScope(t, asked).catch((e) => {
          // i18n-ignore：给模型看的工具错误
          throw new Error(e instanceof CallRefused ? e.message : String(e));
        });
        let r;
        try {
          r = await setupSignals({ ...t.ctx, trusted: false }, { sources: p.sources as SignalSource[], regions: asked.map((r) => r.name), country: p.country ?? null, keywords: p.keywords ?? [], time: p.time, locale, signal: context.abortSignal });
        } catch (e) {
          if (e instanceof ApiError && e.status < 500) throw new CallRefused(errZh(e));
          throw e;
        }
        if (r.collected) {
          const { markExternalSeen } = await import("../../engine/external-content.ts");
          markExternalSeen(t.runId);
        }
        const typeNote =
          r.type.status === "draft"
            ? r.type.reason === "cannot_publish"
              ? "「外部事件」已放进公共本体草稿，要能发布公共本体的人发布后才开始存（告诉用户请谁发布）"
              : r.type.reason === "not_published"
                ? "公共本体还没发布过：「外部事件」已放进草稿，和公共本体一起发布后才开始存"
                : "「外部事件」已放进公共本体草稿，但这次没能直接生效（发布检查没过），请用户在本体页处理后发布"
            : "公共本体里已有「外部事件」（已生效）";
        return kit.textResult({
          regions: r.regions.map((g) => ({ name: g.name, resolvedAs: g.label, country: g.country, from: r.regionsFrom === "meta" ? "Meta 广告组的定向" : regionFrom[g.name] === "meta" ? "Meta 广告组的定向" : regionFrom[g.name] === "previous" ? "之前的设置" : "用户说的" })),
          ...(r.regionsFrom === "meta" ? { regionsFrom: "来自 Meta 广告组的定向地区" } : {}),
          ...(r.unresolved.length ? { unresolved: r.unresolved } : {}),
          country: r.country,
          keywords: r.keywords,
          sources: r.sources,
          type: typeNote,
          automation: r.automation ? { id: r.automation.id, status: r.automation.status, time: r.automation.time, nextRunAt: r.automation.nextRunAt ? new Date(r.automation.nextRunAt).toISOString() : null } : null,
          ...(r.automationError ? { automationError: r.automationError } : {}),
          ...(r.collected ? { firstCollection: collectView(r.collected) } : {}),
          ...(r.collectError ? { collectError: r.collectError } : {}),
          next:
            "用两三句话告诉用户：接了哪些（地区写解析出的地名，没认出的照实说）、每天几点自动采集（在侧栏「自动化」里能看到、暂停）、第一次采到了什么（挑 2–3 条值得注意的，带出处链接）；某个来源没取到或降级的照 note 如实说。之后问「为什么」时会对照同期的外部情况。",
        });
      },
    } as unknown as KumiTool<ToolContext>);
  }

  // ---- 现在采集（设置过才有）
  if (settings) {
    const name = "collect_external_signals";
    tc.labels.set(name, SIGNAL_TOOL_LABELS[name]);
    // 自动化自己的会话：建自动化时确认过会访问哪些来源，到点不再等人；对话里每次都确认
    tc.approvalPolicy.set(name, () => !unattended);
    kit.markIdempotent(tc, name, false);
    external.add(name);
    if (!unattended)
      previews.set(name, async (raw: unknown) => {
        const a = (raw ?? {}) as CollectArgs;
        const s = (await readSignalSettings(tc.ctx)) ?? settings;
        const sources = (a.sources?.length ? a.sources : s.sources) as SignalSource[];
        const x = sources.includes("x") ? await findXSearch(tc.ctx).catch(() => null) : null;
        const hosts = [...new Set(sourceHosts([...sources, ...(sources.includes("x") ? (["news"] as const) : [])], x ? x.integration.name : null).map((h) => h.host))];
        return card({ mode: "collect", hosts, regions: s.regions.map((r) => r.name), keywords: a.keywords?.length ? a.keywords : s.keywords, sources, ...(a.target ? { target: a.target } : {}) });
      });
    tools.push({
      name,
      label: SIGNAL_TOOL_LABELS[name],
      description:
        "现在去采一次外部信号（天气、节假日、新闻热点、X），写进外部事件（或 target 指定的背景信息类型），去重、保留来源链接。用户说「现在去看看有没有相关热点」「查一下这周天气有没有异常」时用它；按时间的自动化每天也调它。" +
        "对话里要用户确认（卡上写会访问哪些外部来源）。结果里每个来源的 status / note 照实告诉用户（X 权限不够会降级到新闻）；只说 events 里有的，不要编。",
      parameters: collectParams,
      executionMode: "sequential",
      async execute(_id: string, p: CollectArgs, _u: unknown, t: ToolContext, _inv: unknown, context: ChordContext) {
        await kit.check(t, context);
        const locale = await localeOf(t);
        let r: CollectReport;
        try {
          r = await collectSignals({ ...t.ctx, trusted: false }, { sources: p.sources as SignalSource[] | undefined, keywords: p.keywords, target: p.target, locale, signal: context.abortSignal });
        } catch (e) {
          if (e instanceof ApiError && e.status < 500) throw new CallRefused(errZh(e));
          throw e;
        }
        return kit.textResult({ ...collectView(r), next: "用两三句话说采到了哪些值得注意的（每条带出处链接）；没有新情况就说没有。" });
      },
    } as unknown as KumiTool<ToolContext>);
  }

  return tools;
}

/** 用户在问原因（为什么高 / 低、怎么回事）：compute_metric 才附同期背景提示 */
// i18n-ignore：按用户的话认问法（三语）
const WHY = /为什么|为何|原因|怎么回事|怎么会|why|reason|cause|なぜ|どうして|原因|理由/i;
export const asksWhy = (text: string) => WHY.test(text);

/** compute_metric 的「同期背景」提示：这段时间有背景信息时，告诉模型问原因时去查（只数条数，不读内容） */
export async function backgroundMetricNote(ctx: ToolContext["ctx"], rt: OntologyRuntime, period: { from: string; to: string }): Promise<string | null> {
  if (!hasBackground(rt)) return null;
  const { countBackground } = await import("./background.ts");
  const counts = await countBackground({ ...ctx, trusted: false }, rt as unknown as InstanceRuntime, period);
  if (!counts.length) return null;
  const list = counts.map((c) => `${c.title} ${c.count} 条`).join("、");
  return `同期（${period.from} 至 ${period.to}）有背景信息：${list}。用户在问原因：用 find_context 按这段时间、地区（region）和相关活动查（团队记的背景和外部事件一起），引用时写出处链接；查不到就只按数字回答，不要推测外部因素`;
}

export const _test = { collectView, card, backgroundTypes };
