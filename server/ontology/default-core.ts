/**
 * 先答后建（docs/ARCHITECTURE.md「默认本体」）：公共本体还是空的时候，接好有数据包的平台（Meta、Shopify、Ptengine……）后，
 * 按数据包的默认口径直接生成一份公共本体并发布（PublishKind = default），马上就能问数；口径状态记在公共本体设置的 defaultBasis。
 *
 * 人只出现在两种地方：
 *   - 卡点：连接的账号能看到几个广告账户 / 站点时选一个（只有一个时直接用）；
 *   - 确认：能发布公共本体的人点「确认」（或之后正常发布一版），口径从「默认口径」变成「已确认」。
 * 其余都自动：认平台、套数据包、取设置（时区取创建者的，币种取平台返回的）、发布、算第一个数。
 *
 * 评审规则不绕过：
 *   - 默认发布只用在「还没发布过、草稿也是空的」或「仍是没确认的默认本体、草稿没有未发布的改动」；确认过 / 人搭过的公共本体一律不碰；
 *   - 发布的定义只有数据包片段（Kumi 维护的确定性规格），不带助手提出的改动；change-review 的「助手提出、必须评审」检查对 default 照跑；
 *   - 只有能发布公共本体的人（manage）触发时才发，确认也一样；之后任何口径改动走原来的草稿 → 评审 → 发布。
 */
import { ApiError, audit, fail, transaction, type Context } from "../store";
import { log } from "../log";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { platformLabel } from "../../shared/ontology/labels.ts";
import { mergeDefs } from "../../shared/ontology/merge.ts";
import { applyMap, getPointer } from "../../shared/ontology/map-expr.ts";
import type { StandardPlatform } from "../../shared/ontology/standard-actions.ts";
import { emptyDef, type DefaultBasis, type OntologyDef } from "../../shared/ontology/types.ts";
import { moduleOnlyDef, modulePart, type AnswerFirstBlock, type AnswerFirstChoice, type AnswerFirstState, type BasisDecision, type FirstAnswer } from "../../shared/ontology/answer-first.ts";
import { canPublishOf, getOntology, lockOntology, ontologyData, patchOntology, writeOntology } from "./defs.ts";
import { PACKS, packOf } from "./packs/index.ts";
import { applyPackFor, platformCandidates, platformSources, type PlatformSource } from "./packs/sources.ts";
import { platformUsable, settingOptions, type SettingOption } from "./templates/apply.ts";
import { withSiteLinks, withSiteMetrics, withStoreMetrics } from "./templates/index.ts";
import { callSource } from "./mcp-source.ts";
import { engineMaxResponseBytes } from "../integrations/engine.ts";

export type { AnswerFirstChoice, AnswerFirstState, AnswerFirstStateName, BasisDecision, FirstAnswer } from "../../shared/ontology/answer-first.ts";

/** KUMI_ANSWER_FIRST=off：关掉先答后建（只在老的「先搭后答」走查、演示里用；默认开） */
export const answerFirstEnabled = (): boolean => (process.env.KUMI_ANSWER_FIRST ?? "").trim().toLowerCase() !== "off";

/**
 * draftEmpty：草稿里没有人搭的东西（空的，或只有官方模块自动加的落地页 / 表单类型）；
 * moduleOnly：发布过、但发布的和草稿里都只有官方模块的类型、没有口径状态——仍按「还没人搭过」处理（可以按默认口径生成）；
 * modules：官方模块的类型（生成默认本体时原样带上，不丢）
 */
type CoreSnapshot = { id: string; v: number; draftEmpty: boolean; moduleOnly: boolean; modules: OntologyDef | null; synced: boolean; basis: DefaultBasis | null; values: Record<string, string>; timezone: string; currency: string; weekStart?: string; canPublish: boolean };

async function snapshot(ctx: Context): Promise<CoreSnapshot | null> {
  let a;
  try {
    a = await getOntology(ctx, "core", { need: "view" });
  } catch {
    return null;
  }
  const d = ontologyData(a);
  const draftEmpty = moduleOnlyDef(d.draft);
  const parts = [modulePart(d.published), modulePart(d.draft)].filter((x) => !!x);
  return {
    id: a.id,
    v: d.v ?? 0,
    draftEmpty,
    moduleOnly: (d.v ?? 0) > 0 && !d.settings?.defaultBasis && draftEmpty && moduleOnlyDef(d.published),
    modules: parts.length ? parts.reduce<OntologyDef>((acc, x) => mergeDefs(acc, { ...emptyDef(), ...x }), emptyDef()) : null,
    synced: !!d.publishedHash && d.draftHash === d.publishedHash,
    basis: d.settings?.defaultBasis ?? null,
    values: { ...(d.settings?.values ?? {}) },
    timezone: d.settings?.timezone || "UTC",
    currency: d.settings?.currency || "USD",
    ...(d.settings?.weekStart ? { weekStart: d.settings.weekStart } : {}),
    canPublish: !ctx.apiKeyId && canPublishOf("core", a.permission),
  };
}

/** 可以按默认口径（重新）生成：从没发布过、草稿是空的；只有官方模块的类型；或仍是没确认的默认本体、草稿没有未发布的改动 */
const eligible = (c: CoreSnapshot) => (c.v === 0 && c.draftEmpty) || c.moduleOnly || (c.basis?.state === "default" && c.synced);

/** 接好了、能直接取数的平台：数据包能用（集成存在、已发布、动作齐）而且连上了 */
const connectedUsable = (s: PlatformSource) => platformUsable(s) && !s.problems.some((p) => p.code === "not_connected");

/** 规范化人填的编号：Meta 广告账户只写数字时补上 act_；去掉首尾空白 */
export function normalizeManual(value: string, how?: "meta_act" | "digits"): string {
  const v = value.trim();
  if (how === "meta_act" && /^[0-9]+$/.test(v)) return `act_${v}`;
  // Google Ads 客户编号：后台显示成 123-456-7890
  if (how === "digits" && /^[0-9][0-9 -]*[0-9]$/.test(v)) return v.replace(/[ -]/g, "");
  return v;
}

/**
 * 人填的设置值先用一次只读试调用验证：数据包里用到这个设置的来源（例如 Meta 的广告活动列表 list_campaigns），按这个值、页大小 1 调一次。
 * 通过返回 null；没通过返回给人看的原因（按语言）
 */
async function verifyManual(ctx: Context, platform: StandardPlatform, key: string, value: string, values: Record<string, string>, locale: Locale): Promise<{ error: string; detail?: string; kind?: "value" | "setup"; integrationId?: string } | null> {
  const { renderInput } = await import("../../shared/ontology/template.ts");
  const pack = packOf(platform);
  const { byPlatform, integrations } = await platformCandidates(ctx);
  const cand = byPlatform[platform].find((c) => c.ready) ?? byPlatform[platform][0];
  const integ = cand ? integrations.get(cand.id) : undefined;
  if (!integ) return { error: translate(locale, msg("还没有能用的 {platform} 集成"), { platform: platformLabel(platform, platform) }) };
  const frag = pack.fragment({ integration: integ.data.slug, settings: { ...values, [key]: value } });
  const ref = `{{setting.${key}}}`;
  const uses = frag.types.flatMap((t) => t.sources ?? []).filter((x) => JSON.stringify(x.input ?? {}).includes(ref));
  // 优先不带日期的来源（列表）；只有按日期取的（GA4 报表）时按昨天一天取一页
  const src = uses.find((x) => !/\{\{range\./.test(JSON.stringify(x.input ?? {}))) ?? uses[0];
  if (!src) return null;
  const day = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  let input: Record<string, unknown>;
  try {
    input = renderInput(structuredClone(src.input ?? {}), { setting: { ...values, [key]: value }, page: { size: 1 }, range: { from: day, to: day } }) as Record<string, unknown>;
  } catch {
    // 拼不出验证用的参数：不放过没核对的值（代码复核 Minor）
    return { error: translate(locale, msg("「{value}」暂时没法验证，请稍后再试"), { value }), kind: "setup" };
  }
  try {
    const res = await callSource(ctx, integ, src.action, input, { maxBytes: engineMaxResponseBytes() });
    if (res.ok) return null;
    // 平台的错误按错误码写成人话（r12：英文原文夹在提示里、链接被截断）；原文完整收进技术细节
    const { accountCheckError } = await import("../../shared/ontology/platform-errors.ts");
    const { hostedPlatformOf } = await import("../integrations/hosted.ts");
    const v = accountCheckError(platform, res.status, res.data, { hosted: !!hostedPlatformOf(integ.data as never) });
    // 卡在平台那边（凭据、权限、开通、限流）：不说编号没通过——编号多半没错（设计复核 C4）
    if (v.kind === "setup") return { error: translate(locale, v.key, v.params), kind: "setup", integrationId: integ.id, ...(v.detail ? { detail: v.detail } : {}) };
    return { error: translate(locale, msg("「{value}」没通过验证：{reason}"), { value, reason: translate(locale, v.key, v.params) }), kind: "value", ...(v.detail ? { detail: v.detail } : {}) };
  } catch (e) {
    return { error: translate(locale, msg("「{value}」没通过验证：{reason}"), { value, reason: e instanceof ApiError ? e.localized(locale) : translate(locale, msg("暂时连不上平台，请稍后再试")) }), ...(e instanceof Error && !(e instanceof ApiError) ? { detail: e.message } : {}) };
  }
}

type Resolved = { ok: true } | { ok: false; choice?: AnswerFirstChoice; block?: AnswerFirstBlock };

/**
 * 一个平台必填、还没值的设置：能从平台里选的列出候选（只有一个就直接用，多个让人选）；
 * 列不出候选（列表是空的、取不到）时让人直接填（manual，格式校验 + 只读试调用验证）；都不行就如实给出卡在哪里（block），不悄悄跳过。
 */
async function resolveSettings(ctx: Context, platform: StandardPlatform, values: Record<string, string>, picks: Record<string, string>, locale: Locale): Promise<Resolved> {
  const pack = packOf(platform);
  const label = platformLabel(platform, platform);
  for (const s of pack.settings) {
    if (values[s.key]?.trim()) continue;
    if (!s.required && !s.from) continue;
    if (!s.from && !s.manual) {
      if (s.default !== undefined) values[s.key] = s.default;
      else if (s.required)
        return { ok: false, block: { platform, label, message: translate(locale, msg("{platform} 还要填「{setting}」：{help}"), { platform: label, setting: translate(locale, s.title), help: translate(locale, s.help) }), next: { kind: "settings", setting: s.key } } };
      continue;
    }
    // 可选、能选的设置（例如 Meta 账户币种）通常跟着必填的那一项一起带上（also），这里不单独问
    if (!s.required) continue;
    let opts: SettingOption[] = [];
    let suggested: string | undefined;
    let listError: string | null = null;
    // 没有可选列表、只能填的（GA4 媒体资源编号）：不列候选，直接填
    if (s.from)
      try {
        const r = await settingOptions(ctx, s.key, values, locale);
        opts = r.options;
        suggested = r.suggested?.value;
      } catch (e) {
        listError = e instanceof ApiError ? e.localized(locale) : e instanceof Error ? e.message : String(e);
      }
    // 同一条记录上的其他设置：空的才补（币种这类人可能改过）；网站域名跟着站点走，总是覆盖、没有就清掉（代码复核 m7）
    const take = (o: SettingOption) => {
      values[s.key] = o.value;
      for (const [k, v] of Object.entries(o.also ?? {})) if (!values[k]?.trim()) values[k] = v;
      for (const x of pack.settings) if (x.siteDomain && x.from?.action === s.from!.action) values[x.key] = o.also?.[x.key] ?? "";
    };
    const base: AnswerFirstChoice = { key: s.key, platform, label, title: translate(locale, s.title), options: opts };
    const manualChoice = (extra: { error?: string; errorDetail?: string; value?: string; errorKind?: "value" | "setup"; integrationId?: string } = {}): Resolved =>
      s.manual
        ? {
            ok: false,
            choice: {
              ...base,
              manual: {
                reason: !s.from ? "enter" : listError ? "unavailable" : "empty",
                example: s.manual.example,
                pattern: s.manual.pattern,
                ...(s.manual.normalize ? { normalize: s.manual.normalize } : {}),
                help: translate(locale, s.manual.help),
                ...(listError ? { detail: listError } : {}),
                ...extra,
              },
            },
          }
        : { ok: false, block: { platform, label, message: listError ?? translate(locale, msg("{platform} 列不出可选的「{setting}」，请在本体设置里填写"), { platform: label, setting: translate(locale, s.title) }), next: { kind: "settings", setting: s.key } } };
    const pick = picks[s.key]?.trim();
    const picked = pick ? opts.find((o) => o.value === pick) : undefined;
    if (picked) take(picked);
    else if (pick && s.manual) {
      // 人填的：先查格式，再只读试调用验证，通过了才用
      const v = normalizeManual(pick, s.manual.normalize);
      if (!new RegExp(s.manual.pattern).test(v)) return manualChoice({ value: pick, error: translate(locale, msg("格式不对：要写成 {example} 这样"), { example: s.manual.example }) });
      const bad = await verifyManual(ctx, platform, s.key, v, values, locale);
      if (bad) return manualChoice({ value: v, error: bad.error, ...(bad.detail ? { errorDetail: bad.detail } : {}), ...(bad.kind ? { errorKind: bad.kind } : {}), ...(bad.integrationId ? { integrationId: bad.integrationId } : {}) });
      values[s.key] = v;
    } else if (opts.length === 1) take(opts[0]);
    // 几个候选里有推荐的（Ptengine 站点和广告落地页同一个域名）：直接用，口径说明里写清是哪个站点，不对随时在本体设置里改
    else if (suggested && opts.some((o) => o.value === suggested)) take(opts.find((o) => o.value === suggested)!);
    else if (!opts.length) return manualChoice();
    else return { ok: false, choice: base };
  }
  return { ok: true };
}

/** Shopify 店铺的币种（只接了 Shopify、没有广告账户币种时用）：按数据包的店铺来源取一次；取不到 null */
async function shopCurrency(ctx: Context, fragment: OntologyDef): Promise<string | null> {
  const shop = fragment.types.find((t) => t.name === "shop");
  const src = shop?.sources?.[0];
  if (!src) return null;
  try {
    const { integrations } = await platformCandidates(ctx);
    const integ = [...integrations.values()].find((i) => i.data?.slug === src.integration);
    if (!integ) return null;
    const res = await callSource(ctx, integ, src.action, (src.input ?? {}) as Record<string, unknown>, { maxBytes: engineMaxResponseBytes() });
    if (!res.ok) return null;
    const raw = getPointer(res.data, src.items);
    const rec = Array.isArray(raw) ? raw[0] : raw;
    const cur = rec ? applyMap(rec, src.map).value.currency : null;
    return typeof cur === "string" && /^[A-Z]{3}$/.test(cur) ? cur : null;
  } catch {
    return null;
  }
}

/** 默认本体的定义：各平台数据包片段合并（缺了可选动作的类型不带），加上平台之间的关系（两边都接了才有） */
async function defaultDefinition(ctx: Context, platforms: StandardPlatform[], values: Record<string, string>, locale: Locale, timezone: string, currency: string): Promise<OntologyDef> {
  let def = emptyDef();
  for (const p of platforms) {
    const r = await applyPackFor(ctx, p, { settings: values, locale, timezone, currency });
    def = mergeDefs(def, r.fragment);
  }
  def = withSiteMetrics(withStoreMetrics(withSiteLinks(def, locale), { locale, timezone, currency }), { locale, timezone, currency });
  def.description = translate(locale, msg("按 {platforms} 数据包的默认口径自动生成，接上就能问；确认口径后全团队都按这个算，要定制就在这里接着搭。"), {
    platforms: platforms.map((p) => platformLabel(p, p)).join(locale === "en" ? ", " : "、"),
  });
  return def;
}

/** 平台按数据包顺序排（Meta → Google Ads → Shopify → GA4 → Ptengine） */
const ordered = (xs: StandardPlatform[]) => PACKS.map((p) => p.platform).filter((p) => xs.includes(p));

/**
 * 需要人定的口径（确认提示上列出，按语言写）：平台口径、改口径的数据包设置（Meta 购买转化按哪种）、时区、币种、一周从哪天开始。
 * 纯函数（测试与界面共用同一份说法）
 */
export function basisDecisions(platforms: StandardPlatform[], values: Record<string, string>, o: { timezone: string; currency: string; weekStart?: string }, locale: Locale): BasisDecision[] {
  const tr = (s: string, p?: Record<string, string>) => translate(locale, s, p);
  const out: BasisDecision[] = [];
  const ads = platforms.filter((p) => p === "meta" || p === "google_ads");
  if (ads.length) out.push({ id: "roas", text: tr(msg("ROAS、转化、花费用平台口径（{platforms} 自己报告的数）"), { platforms: ads.map((p) => platformLabel(p, p)).join(locale === "en" ? ", " : "、") }) });
  for (const p of platforms)
    for (const s of packOf(p).settings) {
      if (!s.metric) continue;
      const v = values[s.key] ?? s.default;
      if (!v) continue;
      out.push({ id: `setting:${s.key}`, text: tr(msg("{setting}：{value}"), { setting: tr(s.title), value: s.words?.[v] ? tr(s.words[v]) : v }) });
    }
  if (platforms.includes("shopify")) out.push({ id: "sales", text: tr(msg("销售额按 Shopify 有效订单的实付金额（含运费和税，不含测试单和已取消的单）")) });
  if (platforms.includes("ptengine")) {
    const domain = values.ptengine_site_domain?.trim();
    out.push({ id: "visits", text: domain ? tr(msg("网站访问按 Ptengine 站点 {domain} 统计的访问次数"), { domain }) : tr(msg("网站访问按 Ptengine 统计的访问次数")) });
  }
  out.push({ id: "timezone", text: tr(msg("日期按{timezone}划分"), { timezone: timezoneName(o.timezone, locale) }) });
  out.push({ id: "currency", text: tr(msg("金额按 {currency} 记"), { currency: o.currency }) });
  out.push({ id: "week", text: tr(o.weekStart === "sunday" ? msg("一周从周日开始") : msg("一周从周一开始")) });
  return out;
}

/** 时区的叫法：Asia/Shanghai →「中国标准时间（Asia/Shanghai）」；取不到时原样 */
export function timezoneName(tz: string, locale: Locale): string {
  try {
    const lang = locale === "en" ? "en-US" : locale === "ja" ? "ja-JP" : "zh-CN";
    const part = new Intl.DateTimeFormat(lang, { timeZone: tz, timeZoneName: "longGeneric" }).formatToParts(new Date()).find((x) => x.type === "timeZoneName")?.value;
    return part && part !== tz ? `${part}（${tz}）`.replace("（", locale === "en" ? " (" : "（").replace("）", locale === "en" ? ")" : "）") : tz;
  } catch {
    return tz;
  }
}

/** 接着问的问题（按接好的平台；点一下就是一句话） */
export function followUps(platforms: StandardPlatform[], locale: Locale): string[] {
  const q: string[] = [];
  const ads = platforms.some((p) => p === "meta" || p === "google_ads");
  if (ads) q.push(msg("上周哪些活动在亏？"));
  // 广告 × 网站（Ptengine 按活动参数分开的跳出率，单一来源、实时可算）：两边都接了才问
  if (ads && platforms.includes("ptengine")) q.push(msg("上周各广告活动带来的访问，跳出率多少？"));
  // 接了店铺的问题排在第二个广告问题前面：三个平台都接时也留得下（代码复核 m8）
  if (platforms.includes("shopify")) q.push(msg("上周卖了多少，客单价多少？"));
  if (ads) q.push(msg("最近 7 天每天花了多少？"));
  if (platforms.includes("ptengine")) q.push(msg("上周网站的访问从哪些来源来？"));
  return q.slice(0, 3).map((s) => translate(locale, s));
}

/** 第一个数用哪个指标：广告花费 → 订单金额 → 网站访问次数（Ptengine / GA4）（默认本体里有的第一个） */
const FIRST_METRICS = ["spend", "order_total", "site_visits", "sessions"];
/** 刚接好的是哪个平台时用它的指标（C 成熟连接：接上 GA4 时第一个数是访问次数，不是早就接着的广告花费） */
const PLATFORM_FIRST: Partial<Record<StandardPlatform, string>> = { meta: "spend", google_ads: "spend", shopify: "order_total", ga4: "sessions", ptengine: "site_visits" };

/**
 * 第一个真实的数：昨天，对比前一天。取不到（平台出错、没连上）返回错误说明，不挡别的。
 * platform：刚接好的平台——用它的指标；本体里还没有这个平台的来源时不给（不拿别的平台的数冒充）。广告平台按平台筛
 */
export async function firstAnswer(ctx: Context, locale: Locale, platform?: StandardPlatform): Promise<{ answer: FirstAnswer | null; error?: string }> {
  const { loadRuntime } = await import("./runtime.ts");
  const { computeMetric } = await import("./metrics.ts");
  try {
    const rt = await loadRuntime(ctx, { ids: ["core"] });
    if (!rt.core) return { answer: null };
    const { sourcePlatform } = await import("../../shared/ontology/standard-actions.ts");
    const hasPlatform = (p: StandardPlatform) => [...rt.types.values()].some((t) => (t.sources ?? []).some((x) => sourcePlatform(x) === p));
    const name = platform ? (PLATFORM_FIRST[platform] && rt.metrics.has(PLATFORM_FIRST[platform]!) && hasPlatform(platform) ? PLATFORM_FIRST[platform] : undefined) : FIRST_METRICS.find((n) => rt.metrics.has(n));
    if (!name) return { answer: null };
    const filters = platform === "meta" || platform === "google_ads" ? { filters: { platform } } : {};
    const r = await computeMetric(ctx, rt, { metric: name, period: "yesterday", compare: "previous_period", locale, ...filters });
    const value = r.total.value ?? null;
    // 指标名按看的人的语言写（本体按生成时的语言存；英文、日文用术语词典的译名，和对话里卡片的出处一致）
    const { displayName } = await import("../../shared/ontology/term-dictionary.ts");
    const title = displayName(r.metric.title, locale);
    const previous = r.previous?.total.value ?? null;
    return {
      answer: {
        metric: name,
        title,
        format: r.metric.format,
        value,
        ...(r.currency || r.total.currency ? { currency: r.currency ?? r.total.currency } : {}),
        previous,
        change: value !== null && previous ? (value - previous) / previous : null,
        period: r.period,
        periodLabel: translate(locale, msg("昨天")),
        provenance: { ...r.provenance, title },
        ontologyId: rt.core.id,
      },
    };
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    log.warn("先答后建：第一个数没算出来", { err: m });
    return { answer: null, error: translate(locale, msg("这次没取到数：平台暂时没有响应，稍后刷新，或直接在下面问 Kumi")) };
  }
}

/**
 * 首页「接上就答」的状态；ensure = true 时（能发布公共本体的人打开首页、接好平台之后）该生成就生成。
 * picks：用户在首屏选的设置（多个广告账户时选的那个）。
 */
export async function answerFirst(ctx: Context, locale: Locale, o: { ensure?: boolean; picks?: Record<string, string>; answer?: boolean; platform?: StandardPlatform } = {}): Promise<AnswerFirstState> {
  if (!answerFirstEnabled()) return { state: "unavailable", canConfirm: false, platforms: [] };
  const c = await snapshot(ctx);
  if (!c) return { state: "unavailable", canConfirm: false, platforms: [] };
  const labelled = (xs: string[]) => ordered(xs as StandardPlatform[]).map((p) => ({ platform: p, label: platformLabel(p, p) }));
  const withAnswer = async (s: AnswerFirstState, platforms: StandardPlatform[], snap: CoreSnapshot): Promise<AnswerFirstState> => {
    const decisions = basisDecisions(platforms, { ...snap.values }, { timezone: snap.timezone, currency: snap.currency, weekStart: snap.weekStart }, locale);
    if (o.answer === false) return { ...s, decisions, questions: followUps(platforms, locale) };
    const a = await firstAnswer(ctx, locale, o.platform);
    return { ...s, decisions, answer: a.answer, ...(a.error ? { answerError: a.error } : {}), questions: followUps(platforms, locale) };
  };
  if (c.basis?.state === "confirmed") {
    const s: AnswerFirstState = { state: "confirmed", canConfirm: c.canPublish, platforms: labelled(c.basis.platforms), ontologyId: c.id };
    // 口径早就确认了、又接好一个平台（对话里的集成卡片带着它来）：照样给这个平台的第一个数（本体里还没有它时不给）
    if (!o.platform || o.answer === false) return s;
    const a = await firstAnswer(ctx, locale, o.platform);
    return { ...s, answer: a.answer, ...(a.error ? { answerError: a.error } : {}) };
  }
  if (c.v > 0 && !c.basis && !c.moduleOnly) return { state: "custom", canConfirm: c.canPublish, platforms: [], ontologyId: c.id };
  if (c.v === 0 && !c.draftEmpty) return { state: "building", canConfirm: c.canPublish, platforms: [], ontologyId: c.id };

  let created: AnswerFirstState["published"];
  let choices: AnswerFirstChoice[] = [];
  let blocked: AnswerFirstBlock[] | null = null;
  let snap = c;
  if (o.ensure && c.canPublish && eligible(c)) {
    const r = await ensureDefault(ctx, c, o.picks ?? {}, locale);
    choices = r.choices;
    blocked = r.blocked;
    if (r.published) created = r.published;
    // 并发的另一次（接好平台后的后台生成）已经发了：重读库里的状态，不按旧快照报「还没生成」（pg 下偶发）
    if (r.published || r.conflict) snap = (await snapshot(ctx)) ?? c;
  }
  const sources = await platformSources(ctx, { settings: snap.values, locale });
  // 没走生成（只读查看、不能发布的人）时也照实写出接了但用不了的平台
  blocked ??= sourceBlocks(sources, locale);
  const extra = { ...(choices.length ? { choices } : {}), ...(blocked.length ? { blocked } : {}) };
  if (snap.basis?.state === "default") {
    const platforms = ordered(snap.basis.platforms as StandardPlatform[]);
    return withAnswer({ state: "default", canConfirm: snap.canPublish, platforms: labelled(platforms), ...extra, ...(created ? { published: created } : {}), ontologyId: snap.id }, platforms, snap);
  }
  if (choices.length) return { state: "choose", canConfirm: c.canPublish, platforms: [], ...extra, ontologyId: c.id };
  // 还没生成：有没有接好的平台；接了却生成不了的写明卡在哪里（blocked），不悄悄停在「接上平台」
  const usable = sources.filter(connectedUsable);
  if (blocked.length && (!usable.length || o.ensure)) return { state: "blocked", canConfirm: c.canPublish, platforms: labelled(blocked.map((b) => b.platform)), blocked, ontologyId: c.id };
  if (!usable.length) return { state: "no_platform", canConfirm: c.canPublish, platforms: [], ontologyId: c.id };
  return { state: c.canPublish ? "ready" : "waiting", canConfirm: c.canPublish, platforms: labelled(usable.map((s) => s.platform)), ontologyId: c.id };
}

/** 生成并发布默认本体（调用方已判断 eligible、能发布）。要人选的设置先返回候选，选好的平台照样先发 */
async function ensureDefault(ctx: Context, c: CoreSnapshot, picks: Record<string, string>, locale: Locale): Promise<{ choices: AnswerFirstChoice[]; blocked: AnswerFirstBlock[]; published?: { v: number; created: boolean }; conflict?: boolean }> {
  const values = { ...c.values };
  const sources = await platformSources(ctx, { settings: values, locale });
  const choices: AnswerFirstChoice[] = [];
  const blocked: AnswerFirstBlock[] = sourceBlocks(sources, locale);
  const ready: StandardPlatform[] = [];
  for (const s of sources.filter(connectedUsable)) {
    const r = await resolveSettings(ctx, s.platform, values, picks, locale);
    if (r.ok) ready.push(s.platform);
    else if (r.choice) choices.push(r.choice);
    else if (r.block) blocked.push(r.block);
  }
  if (!ready.length) return { choices, blocked };
  const platforms = ordered(ready);
  // 已经是默认本体、平台和设置都没变：不用再发一版
  if (c.basis?.state === "default" && platforms.join() === ordered(c.basis.platforms as StandardPlatform[]).join() && JSON.stringify(values) === JSON.stringify(c.values)) return { choices, blocked };
  const { storedWorkspaceTimezone, validTimeZone } = await import("../workspace-timezone.ts");
  // 时区取创建者的（建工作空间时记下的浏览器时区）；公共本体已经改过时区就用它
  const tz0 = c.timezone !== "UTC" ? c.timezone : ((await storedWorkspaceTimezone(ctx.workspaceId)) ?? "UTC");
  const timezone = validTimeZone(tz0) ? tz0 : "UTC";
  // 官方模块的类型（落地页、表单答卷、线索）原样带上：先建落地页 / 表单、再接平台的空间不丢它们
  const withModules = (d: OntologyDef) => (c.modules ? mergeDefs(d, c.modules) : d);
  let def = withModules(await defaultDefinition(ctx, platforms, values, locale, timezone, c.currency));
  // 币种取平台返回的：广告账户的币种 → Shopify 店铺的币种 → 原来的
  const currency = values.meta_account_currency?.trim().toUpperCase() || (platforms.includes("shopify") ? await shopCurrency(ctx, def) : null) || c.currency;
  if (currency !== c.currency) def = withModules(await defaultDefinition(ctx, platforms, values, locale, timezone, currency));
  const settingsChanged = JSON.stringify(values) !== JSON.stringify(c.values) || timezone !== c.timezone || currency !== c.currency;
  try {
    if (settingsChanged) await patchOntology(ctx, "core", { settings: { values, timezone, currency } });
    const { publishDefault } = await import("./publish.ts");
    let r;
    try {
      r = await publishDefault(ctx, def, { platforms, expectV: c.v });
    } catch (e) {
      // 只卡在官方模块的类型上（线索有个人信息属性，要工作空间所有者先同意）：这几个类型留在草稿里照原来的确认走，平台的数据包先发
      const held = heldModuleTypes(e, def);
      if (!held.length) throw e;
      r = await publishDefault(ctx, withoutTypes(def, held), { platforms, expectV: c.v, keepDraft: def });
    }
    return { choices, blocked, published: { v: r.v, created: c.v === 0 } };
  } catch (e) {
    // 并发的另一次已经发了（conflict）：按库里的状态给；发布检查拦下：写明卡在哪里，不悄悄吞掉
    const code = (e as { code?: string }).code;
    log.warn("先答后建：默认本体没有发布", { err: e instanceof Error ? e.message : String(e), code });
    if (code === "conflict") return { choices, blocked, conflict: true };
    const problems = ((e as { details?: { problems?: { message?: string; params?: Record<string, string | number> }[] } }).details?.problems ?? []).map((p) => translate(locale, p.message ?? "", p.params));
    const why = problems.length ? problems.slice(0, 3).join("；") : e instanceof ApiError ? e.localized(locale) : e instanceof Error ? e.message : String(e);
    for (const p of platforms) blocked.push({ platform: p, label: platformLabel(p, p), message: translate(locale, msg("按默认口径生成本体没通过检查：{why}"), { why }) });
    return { choices, blocked };
  }
}

/** 发布检查只拦在官方模块的类型上时，是哪几个（别的问题一律不算，照常失败）；不是这种情况返回 [] */
function heldModuleTypes(e: unknown, def: OntologyDef): string[] {
  if ((e as { code?: string }).code !== "publish_blocked") return [];
  const problems = (e as { details?: { problems?: { path?: string }[] } }).details?.problems ?? [];
  const mods = new Set(modulePart(def)?.types.map((t) => t.name) ?? []);
  const names = problems.map((p) => /^types\.([^.]+)/.exec(p.path ?? "")?.[1]);
  return problems.length && names.every((n) => !!n && mods.has(n)) ? [...new Set(names as string[])] : [];
}

const withoutTypes = (def: OntologyDef, names: string[]): OntologyDef => ({ ...def, types: def.types.filter((t) => !names.includes(t.name)), links: def.links.filter((l) => !names.includes(l.from) && !names.includes(l.to)) });

/** 接了但还不能用的平台（没连上、集成是草稿、缺动作）：写成给人看的一句话和下一步 */
function sourceBlocks(sources: PlatformSource[], locale: Locale): AnswerFirstBlock[] {
  const out: AnswerFirstBlock[] = [];
  for (const s of sources) {
    if (!s.integration || connectedUsable(s)) continue;
    const p = s.problems.find((x) => x.code !== "setting_missing");
    if (!p) continue;
    const id = s.integration.id;
    out.push({ platform: s.platform, label: s.label, message: translate(locale, p.message, p.params), next: p.code === "not_connected" ? { kind: "connect", integrationId: id } : { kind: "integration", integrationId: id } });
  }
  return out;
}

/** 确认默认口径：能发布公共本体的人；只改口径状态（定义不变，版本不变），记审计 */
export async function confirmDefaultBasis(ctx: Context, locale: Locale): Promise<AnswerFirstState> {
  await transaction(async () => {
    const a0 = await getOntology(ctx, "core", { need: "view" });
    await lockOntology(ctx, a0.id);
    const a = await getOntology(ctx, "core", { need: "view" });
    if (ctx.apiKeyId || !canPublishOf("core", a.permission)) fail(403, "只有能发布公共本体的人可以确认口径");
    const d = ontologyData(a);
    const basis = d.settings?.defaultBasis;
    if (!basis || basis.state !== "default") fail(409, "公共本体的口径已经确认过了", undefined, { code: "basis_not_default" });
    const t = Date.now();
    await writeOntology(ctx, a, { settings: { ...d.settings, defaultBasis: { ...basis!, state: "confirmed", confirmedAt: t, confirmedBy: ctx.userId, confirmedVia: "confirm" } } }, "edit");
    await audit(ctx, "ontology.basis.confirm", a.id, { name: a.name, v: d.v, platforms: basis!.platforms });
  });
  return answerFirst(ctx, locale, { answer: false });
}

/**
 * 撤回刚才的确认（T 可信与可控：「认证为团队口径」可撤回）：能发布公共本体的人；只撤「点确认」得来的、而且之后没有发布过新版本
 * （发布过就算正常发布认证了，409）。回到默认口径，记审计。
 */
export async function unconfirmDefaultBasis(ctx: Context, locale: Locale): Promise<AnswerFirstState> {
  await transaction(async () => {
    const a0 = await getOntology(ctx, "core", { need: "view" });
    await lockOntology(ctx, a0.id);
    const a = await getOntology(ctx, "core", { need: "view" });
    if (ctx.apiKeyId || !canPublishOf("core", a.permission)) fail(403, "只有能发布公共本体的人可以撤回认证");
    const d = ontologyData(a);
    const basis = d.settings?.defaultBasis;
    if (!basis || basis.state !== "confirmed" || basis.confirmedVia !== "confirm" || d.v !== basis.v) fail(409, "这次认证已经不能撤回了：之后发布过新版本，或不是在这里认证的", undefined, { code: "basis_not_undoable" });
    const { confirmedAt: _a, confirmedBy: _b, confirmedVia: _c, ...rest } = basis!;
    await writeOntology(ctx, a, { settings: { ...d.settings, defaultBasis: { ...rest, state: "default" } } }, "edit");
    await audit(ctx, "ontology.basis.unconfirm", a.id, { name: a.name, v: d.v });
  });
  return answerFirst(ctx, locale, { answer: false });
}

/** 接好平台之后（OAuth 回调、填好凭据、MCP 授权、Kumi 运行开始前）：该生成就在后台生成，失败只记日志 */
export async function ensureDefaultQuietly(ctx: Context, locale: Locale = "zh"): Promise<void> {
  try {
    if (!answerFirstEnabled()) return;
    const c = await snapshot(ctx);
    if (!c || !c.canPublish || !eligible(c)) return;
    await answerFirst(ctx, locale, { ensure: true, answer: false });
  } catch (e) {
    log.warn("先答后建：后台生成默认本体失败", { err: e instanceof Error ? e.message : String(e) });
  }
}

/** 待发布的改动有几项：和本体页、发布对话框的摘要同一个数法（同一批里有指标时，计算方式并进指标不另计，src/features/ontology/model.ts changeSummary） */
const reviewCount = (ops: { kind: string }[]) => {
  const withMetrics = ops.some((c) => c.kind === "metric");
  return ops.filter((c) => !(c.kind === "measure" && withMetrics)).length;
};

export type PlatformPackResult = { status: "ready" } | { status: "review"; changes: number } | { status: "skipped" } | { status: "failed" };

/**
 * 只读：公共本体里这个平台的数据包现在怎样（导入后初始化清单按它推导，server/integrations/ptengine/init.ts）。
 * ready 已发布；review 在草稿里（changes 与本体页、ensurePlatformPack 同一个数法）；empty 公共本体还空着（之后按默认口径生成时带上）；
 * missing 本体有内容却没有这个平台的类型；none 没有公共本体或看不到。
 */
export async function platformPackState(ctx: Context, platform: StandardPlatform): Promise<{ state: "ready" } | { state: "review"; changes: number } | { state: "empty" } | { state: "missing" } | { state: "none" }> {
  const c = await snapshot(ctx);
  if (!c) return { state: "none" };
  const { sourcePlatform } = await import("../../shared/ontology/standard-actions.ts");
  const { diffDefs } = await import("../../shared/ontology/diff.ts");
  const has = (d: OntologyDef | null | undefined) => (d?.types ?? []).some((t) => !t.retired && (t.sources ?? []).some((x) => sourcePlatform(x) === platform));
  const d0 = ontologyData(await getOntology(ctx, "core", { need: "view" }));
  if (has(d0.published)) return { state: "ready" };
  if (has(d0.draft)) return { state: "review", changes: reviewCount(diffDefs(d0.published, d0.draft ?? emptyDef())) };
  if (c.v === 0 && !(d0.draft?.types?.length ?? 0)) return { state: "empty" };
  return { state: "missing" };
}

export type PackUpgradeResult = { status: "none" } | { status: "published"; from: string; to: string } | { status: "draft"; from: string; to: string; changes: number } | { status: "failed" };

/**
 * 数据包升级路径。版本只认公共本体设置里的记录 settings.packs[platform].version（不从来源上的 pack 标记推：来源会被人改、自建来源也可能带标记）。
 * 记录不是现在的版本、本体里又有这个平台的来源时，按现在的片段合并（shared/ontology/merge.ts mergeIntoExisting：数据包管的来源换成新的；
 * 新类型、新属性、新度量 / 指标、说明补上；已有的指标、度量、关系、分群一律不覆盖——口径由人定），再补跨平台关系（withSiteLinks）。
 * - 合并后与已发布的一样：不发布，只记版本 → none；
 * - 还是没人确认过的默认本体（defaultBasis.state = default）、调用者能发布：直接发布（auto_apply）→ published；
 * - 其余（人确认过 / 人搭过、调用者不能发布、发布被检查拦下）：合并进草稿等人评审 → draft，记 upgrade { from, to, changes }（本体页「待处理」、「等你处理」据此说明）；
 * 升级过、尝试过都记版本（进草稿也记）：草稿被拒掉后不会反复加回。并发时（conflict）重读，别人已经升级好就返回 none。
 * 没有这个平台、看不到或不能改公共本体：什么都不做。导入档案（ensurePlatformPack）、发布落地页（landing-pages/ontology.ts onPagePublished）时调用。
 */
export async function upgradePlatformPack(ctx: Context, platform: StandardPlatform, locale: Locale): Promise<PackUpgradeResult> {
  const pack = packOf(platform);
  const { sourcePlatform } = await import("../../shared/ontology/standard-actions.ts");
  const hasPlatform = (d: OntologyDef | null | undefined) => (d?.types ?? []).some((t) => !t.retired && (t.sources ?? []).some((x) => sourcePlatform(x) === platform));
  const recorded = (d: ReturnType<typeof ontologyData>) => d.settings?.packs?.[platform]?.version ?? null;
  let a: Awaited<ReturnType<typeof getOntology>>;
  try {
    a = await getOntology(ctx, "core", { need: "view" });
  } catch {
    return { status: "none" };
  }
  {
    const d0 = ontologyData(a);
    if (!hasPlatform(d0.published) || recorded(d0) === pack.version) return { status: "none" };
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      try {
        a = await getOntology(ctx, "core", { need: "edit" });
      } catch (e) {
        if (e instanceof ApiError && (e.status === 403 || e.status === 404)) return { status: "none" };
        throw e;
      }
      const data = ontologyData(a);
      if (!data.published || !data.v || recorded(data) === pack.version) return { status: "none" };
      const from = recorded(data) ?? "";
      const r = await applyPackFor(ctx, platform, { settings: { ...(data.settings?.values ?? {}) }, locale, timezone: data.settings?.timezone || "UTC", currency: data.settings?.currency || "USD" });
      const { mergeIntoExisting } = await import("../../shared/ontology/merge.ts");
      const { sameJson } = await import("../../shared/ontology/hash.ts");
      const upgrade = (cur: OntologyDef) => withSiteLinks(mergeIntoExisting(cur, r.fragment), locale);
      const next = upgrade(data.published);
      const t = Date.now();
      /** 记版本（与写草稿 / 发布不在同一次写里：先做事再记，中途失败下次再试，合并本身是幂等的） */
      const record = async (upgradeNote?: { from: string; to: string; changes: number }) => {
        const { defaultSettings } = await import("./defs.ts");
        await transaction(async () => {
          await lockOntology(ctx, a.id);
          const cur = await getOntology(ctx, "core", { need: "edit" });
          const s0 = ontologyData(cur).settings ?? defaultSettings();
          await writeOntology(ctx, cur, { settings: { ...s0, packs: { ...(s0.packs ?? {}), [platform]: { version: pack.version, at: t, ...(upgradeNote ? { upgrade: { ...upgradeNote, at: t } } : {}) } } } }, "edit");
        });
      };
      if (sameJson(next, data.published)) {
        await record();
        return { status: "none" };
      }
      const { updateDraft } = await import("./auto-apply.ts");
      const { diffDefs } = await import("../../shared/ontology/diff.ts");
      const toDraft = async (): Promise<PackUpgradeResult> => {
        const d = await updateDraft(ctx, a.id, (cur) => upgrade(cur));
        const changes = reviewCount(diffDefs(data.published, d));
        await record({ from, to: pack.version, changes });
        return { status: "draft", from, to: pack.version, changes };
      };
      // 人确认过 / 人搭过的本体：升级一律进草稿评审（与 ensurePlatformPack 同一口径）；只有还没人确认过的默认本体直接生效
      const fresh = data.settings?.defaultBasis?.state === "default";
      if (!fresh || ctx.apiKeyId || !canPublishOf("core", a.permission)) return await toDraft();
      const { publishDefinition } = await import("./publish.ts");
      try {
        await publishDefinition(ctx, a.id, { definition: { ...next, build: data.draft?.build }, keepDraft: (cur) => upgrade(cur), kind: "auto_apply", expectV: data.v });
      } catch (e) {
        if (e instanceof ApiError && e.code === "conflict") continue;
        if (e instanceof ApiError && e.code === "publish_blocked") return await toDraft();
        throw e;
      }
      await record();
      log.info("数据包已升级", { platform, from, to: pack.version });
      return { status: "published", from, to: pack.version };
    } catch (e) {
      if (e instanceof ApiError && e.code === "conflict" && attempt === 0) continue;
      log.warn("数据包升级失败", { platform, err: e instanceof ApiError ? (e.code ?? e.message) : e instanceof Error ? e.message : String(e) });
      return { status: "failed" };
    }
  }
  return { status: "none" };
}

/**
 * 接好一个有数据包的平台之后（导入 Ptengine 档案）：公共本体里还没有这个平台的类型时补上数据包，用户不用再回对话里说一次。
 * - 还没人搭过（只有官方模块自动加的落地页 / 表单类型）或仍是没确认的默认本体，调用者能发布：按默认口径生成并发布（同首页「接上就答」，
 *   之后首页照常显示「接好了」、口径照常等人确认）→ ready；
 * - 人搭过 / 确认过、调用者不能发布、或生成没通过检查：把数据包片段合并进公共本体草稿（只增不删、不发布），
 *   由能发布的人在本体里评审后发布 → review（changes = 草稿里待发布的改动数，与本体页的说法一致）；
 * - 本体里已经有这个平台的类型：已发布 ready（数据包有新版本时顺带升级，upgradePlatformPack；升级只能进草稿时 review），只在草稿里 review；
 * - 公共本体完全是空的：不在这里生成（首页打开、对话开始前照旧按默认口径生成）→ skipped。
 */
export async function ensurePlatformPack(ctx: Context, platform: StandardPlatform, locale: Locale): Promise<PlatformPackResult> {
  try {
    const c = await snapshot(ctx);
    if (!c) return { status: "skipped" };
    const { sourcePlatform } = await import("../../shared/ontology/standard-actions.ts");
    const { diffDefs } = await import("../../shared/ontology/diff.ts");
    const has = (d: OntologyDef | null | undefined) => (d?.types ?? []).some((t) => !t.retired && (t.sources ?? []).some((x) => sourcePlatform(x) === platform));
    const d0 = ontologyData(await getOntology(ctx, "core", { need: "view" }));
    if (has(d0.published)) {
      // 已经有这个平台：数据包有新版本时顺带升级（只增不删，已有的指标不动）；升级只能进草稿时如实说「待确认」
      const up = await upgradePlatformPack(ctx, platform, locale);
      return up.status === "draft" ? { status: "review", changes: up.changes } : { status: "ready" };
    }
    if (has(d0.draft)) return { status: "review", changes: reviewCount(diffDefs(d0.published, d0.draft ?? emptyDef())) };
    if (c.v === 0 && !(d0.draft?.types?.length ?? 0)) return { status: "skipped" };
    if (answerFirstEnabled() && c.canPublish && eligible(c)) {
      const s = await answerFirst(ctx, locale, { ensure: true, answer: false });
      if ((s.state === "default" || s.state === "confirmed") && s.platforms.some((p) => p.platform === platform)) return { status: "ready" };
    }
    const d = ontologyData(await getOntology(ctx, "core", { need: "edit" }));
    if (has(d.published)) return { status: "ready" };
    const r = await applyPackFor(ctx, platform, { settings: { ...(d.settings?.values ?? {}) }, locale, timezone: d.settings?.timezone || "UTC", currency: d.settings?.currency || "USD" });
    const { updateDraft } = await import("./auto-apply.ts");
    const { mergeIntoExisting } = await import("../../shared/ontology/merge.ts");
    const next = await updateDraft(ctx, c.id, (cur) => (has(cur) ? cur : mergeIntoExisting(cur, r.fragment)));
    return { status: "review", changes: reviewCount(diffDefs(d.published, next)) };
  } catch (e) {
    log.warn("接好平台后没能把数据包补进公共本体", { platform, err: e instanceof ApiError ? (e.code ?? e.message) : e instanceof Error ? e.message : String(e) });
    return { status: "failed" };
  }
}
