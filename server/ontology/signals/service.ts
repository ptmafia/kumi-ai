// 外部信号的设置、接入与采集（天气 / 节假日 / 热点 → 背景信息类型，默认「外部事件」）。
// - 设置存在公共本体设置里（setting.signals_*，人能读懂的写法；不放密钥）：来源、投放地区（含解析出的经纬度与国家）、关键词、自动化 id。
// - 接入（setupSignals，确认卡确认后调用）：解析地区 → 公共本体加「外部事件」类型与引用规则（能发布的人直接生效，否则放进草稿）
//   → 写设置 → 建 / 更新「每天采集外部信号」自动化 → 先采一次。
// - 采集（collectSignals）：按来源取数、转事件、去重写入；每个来源单独记结果（成功几条 / 跳过 / 失败 / 降级），一个失败不影响别的。
//   X 只用工作空间里已有的 X 集成，权限不够（401 / 403）、限流、没连接都如实写进结果，热点照常从新闻 RSS 取（不需要密钥）。
// - 不编造：只写采集到的；外部文字打码（联系方式、@账号），检索结果标明来自外部。
import { msg, translate, type Locale, type Params } from "../../../shared/i18n/index.ts";
import { ApiError, type Context } from "../../store";
import { getOntology, patchOntology, canPublishOf, ontologyData, coreSettings, ensureCore } from "../defs.ts";
import { publishDefinition } from "../publish.ts";
import { updateDraft } from "../auto-apply.ts";
import { loadInstanceRuntime } from "../catalog.ts";
import { localDate } from "../../../shared/ontology/time.ts";
import type { OntologyDef } from "../../../shared/ontology/types.ts";
import { backgroundTypes, EXTERNAL_EVENT_GUIDANCE, EXTERNAL_EVENT_TYPE, externalEventGuidance, externalEventType, upsertBackground, type UpsertReport } from "./background.ts";
import { holidayEvents, newsEvents, tweetEvents, weatherDays, weatherEvents, type SignalEvent } from "./events.ts";
import { addDaysUtc, fetchHolidays, fetchNews, fetchWeather, findXSearch, geocode, holidaysUrl, metaTargetRegions, newsUrl, searchX, signalHost, SignalFetchError, weatherUrl, type GeoRegion } from "./providers.ts";

export const SIGNAL_SOURCES = ["weather", "holidays", "news", "x"] as const;
export type SignalSource = (typeof SIGNAL_SOURCES)[number];

export type SignalSettings = {
  sources: SignalSource[];
  regions: GeoRegion[];
  /** 节假日按哪个国家（不填 = 第一个地区所在的国家） */
  country: string | null;
  keywords: string[];
  automationId: string | null;
};

const KEYS = { sources: "signals_sources", regions: "signals_regions", geo: "signals_region_geo", country: "signals_country", keywords: "signals_keywords", automation: "signals_automation" } as const;
export const MAX_REGIONS = 5;
export const MAX_KEYWORDS = 8;

const list = (s: string | undefined, sep = /[,，、;\n]/) => (s ?? "").split(sep).map((x) => x.trim()).filter(Boolean);

/** 读设置（没设过返回 null） */
export async function readSignalSettings(ctx: Pick<Context, "workspaceId">): Promise<SignalSettings | null> {
  const s = await coreSettings(ctx);
  const v = s?.values ?? {};
  if (!v[KEYS.sources]) return null;
  const geo = new Map<string, GeoRegion>();
  for (const part of list(v[KEYS.geo], /;/)) {
    const [name, rest] = part.split("=");
    const [lat, lon, country, ...cn] = (rest ?? "").split(",");
    if (name && Number.isFinite(Number(lat)) && Number.isFinite(Number(lon))) geo.set(name.trim(), { name: name.trim(), lat: Number(lat), lon: Number(lon), country: (country ?? "").trim(), countryName: cn.join(",").trim() || (country ?? "").trim(), label: name.trim() });
  }
  return {
    sources: list(v[KEYS.sources]).filter((x): x is SignalSource => (SIGNAL_SOURCES as readonly string[]).includes(x)),
    regions: list(v[KEYS.regions]).map((n) => geo.get(n)).filter((x): x is GeoRegion => !!x),
    country: v[KEYS.country]?.trim() || null,
    keywords: list(v[KEYS.keywords]),
    automationId: v[KEYS.automation]?.trim() || null,
  };
}

/** 写设置（合并进公共本体设置，别的设置不动；要能编辑公共本体） */
export async function writeSignalSettings(ctx: Context, s: SignalSettings): Promise<void> {
  const cur = (await coreSettings(ctx))?.values ?? {};
  const values: Record<string, string> = {
    ...cur,
    [KEYS.sources]: s.sources.join(","),
    [KEYS.regions]: s.regions.map((r) => r.name).join(", "),
    [KEYS.geo]: s.regions.map((r) => `${r.name}=${r.lat},${r.lon},${r.country},${r.countryName.replace(/[;=]/g, " ")}`).join(";"),
    [KEYS.country]: s.country ?? "",
    [KEYS.keywords]: s.keywords.join(", "),
    [KEYS.automation]: s.automationId ?? "",
  };
  await patchOntology(ctx, "core", { settings: { values } });
}

/** 会访问的外部来源（确认卡与说明用：主机名） */
export function sourceHosts(sources: SignalSource[], xIntegration?: string | null): { source: SignalSource; host: string }[] {
  const out: { source: SignalSource; host: string }[] = [];
  for (const s of sources) {
    if (s === "weather") out.push({ source: s, host: signalHost("geocoding") }, { source: s, host: signalHost("weather") });
    if (s === "holidays") out.push({ source: s, host: signalHost("holidays") });
    if (s === "news") out.push({ source: s, host: signalHost("news") });
    if (s === "x" && xIntegration) out.push({ source: s, host: xIntegration });
  }
  return out;
}

// ---------------------------------------------------------------- 「外部事件」类型进公共本体

export type EnsureTypeResult = { status: "exists" | "published" | "draft"; reason?: "cannot_publish" | "not_published" | "blocked"; v?: number };

const withType = (def: OntologyDef, locale: Locale): OntologyDef => ({
  ...def,
  types: def.types.some((t) => t.name === EXTERNAL_EVENT_TYPE) ? def.types : [...def.types, externalEventType(locale)],
  guidance: (def.guidance ?? []).some((g) => g.name === EXTERNAL_EVENT_GUIDANCE) ? def.guidance : [...(def.guidance ?? []), externalEventGuidance(locale)],
});

/**
 * 公共本体里加「外部事件」类型与引用规则：已发布里有就不动；能发布公共本体的人（且公共本体已发布过）直接发布这一项
 * （草稿里别的未发布改动原样留着）；否则只写进草稿，等能发布的人发布。
 */
export async function ensureEventType(ctx: Context, locale: Locale = "zh"): Promise<EnsureTypeResult> {
  await ensureCore(ctx, locale);
  const a = await getOntology(ctx, "core", { need: "edit" });
  const data = ontologyData(a);
  if (data.published?.types.some((t) => t.name === EXTERNAL_EVENT_TYPE && !t.retired)) return { status: "exists" };
  const toDraft = async (reason: EnsureTypeResult["reason"]): Promise<EnsureTypeResult> => {
    await updateDraft(ctx, a.id, (d) => withType(d, locale));
    return { status: "draft", reason };
  };
  if (!data.published || !data.v) return toDraft("not_published");
  if (!canPublishOf("core", a.permission)) return toDraft("cannot_publish");
  try {
    const r = await publishDefinition(ctx, a.id, { definition: { ...withType(data.published, locale), build: data.draft?.build }, keepDraft: (cur) => withType(cur, locale), kind: "auto_apply", expectV: data.v });
    return { status: "published", v: r.v };
  } catch (e) {
    if (e instanceof ApiError && (e.code === "publish_blocked" || e.code === "conflict")) return toDraft("blocked");
    throw e;
  }
}

// ---------------------------------------------------------------- 采集

export type SourceReport = {
  source: SignalSource;
  status: "ok" | "skipped" | "failed" | "degraded";
  /** 这个来源转出的事件条数（去重前） */
  events: number;
  /** 和前面的来源 / 关键词是同一个链接、同一件事，只记一次的条数（events − duplicates = 这个来源实际写入的） */
  duplicates?: number;
  /** 取数与筛掉的明细（给人看：读到几条、为什么少了几条；msg 源文案 + 参数） */
  details?: { message: string; params?: Params }[];
  /** 给人看的情况（msg 源文案 + 参数，按语言翻译） */
  message?: string;
  params?: Params;
};
export type CollectReport = {
  target: string;
  range: { from: string; to: string };
  sources: SourceReport[];
  written: UpsertReport;
  events: SignalEvent[];
};

export type CollectOptions = {
  sources?: SignalSource[];
  keywords?: string[];
  /** 写进哪个背景信息类型（默认外部事件） */
  target?: string;
  locale?: Locale;
  signal?: AbortSignal;
  /** 测试用：今天（工作空间时区的日期） */
  today?: string;
};

/** 新闻：每个关注词看最新的几条、最多留几条 */
export const NEWS_READ_PER_KEYWORD = 30;
export const NEWS_KEEP_PER_KEYWORD = 10;

/** 往回看 / 往后看几天 */
export const COLLECT_WINDOW = { weatherPast: 14, weatherAhead: 3, holidayPast: 30, holidayAhead: 60, newsDays: 7 } as const;

const errText = (e: unknown) => (e instanceof SignalFetchError ? e.message : e instanceof Error ? e.message : String(e));

/** 按设置采集一次（权限：要能编辑目标类型所在的本体） */
export async function collectSignals(ctx: Context, o: CollectOptions = {}): Promise<CollectReport> {
  const locale = o.locale ?? "zh";
  const settings = await readSignalSettings(ctx);
  if (!settings) throw new ApiError(409, msg("还没有设置外部信号：先告诉 Kumi 投放地区和关注的关键词"), { code: "signals_not_set_up" });
  const rt = await loadInstanceRuntime(ctx.workspaceId);
  const target = o.target?.trim() || EXTERNAL_EVENT_TYPE;
  const t = backgroundTypes(rt).find((x) => x.name === target || x.title === target);
  if (!t)
    throw new ApiError(409, target === EXTERNAL_EVENT_TYPE ? msg("公共本体里还没有已发布的「外部事件」：请能发布公共本体的人发布后再采集") : msg("「{type}」不是能写入背景信息的类型（要有日期、标题和地区 / 关键词 / 摘要之一，且已发布）"), {
      code: "signals_no_target",
      params: { type: target },
    });
  // 写入要能编辑那套本体
  await getOntology(ctx, t.ontologyId, { need: "edit" });
  const tz = rt.settings?.timezone || "UTC";
  const today = o.today ?? localDate(Date.now(), tz) ?? new Date().toISOString().slice(0, 10);
  const sources = (o.sources?.length ? o.sources : settings.sources).filter((s) => (SIGNAL_SOURCES as readonly string[]).includes(s));
  const keywords = (o.keywords?.length ? o.keywords : settings.keywords).slice(0, MAX_KEYWORDS);
  const country = settings.country || settings.regions[0]?.country || "";
  const countryName = settings.regions.find((r) => r.country === country)?.countryName || country;
  const reports: SourceReport[] = [];
  const events: SignalEvent[] = [];
  const W = COLLECT_WINDOW;
  const bySource: { report: SourceReport; events: SignalEvent[] }[] = [];
  const add = (r: SourceReport, es: SignalEvent[]) => {
    const report = { ...r, events: es.length };
    reports.push(report);
    bySource.push({ report, events: es });
    events.push(...es);
  };

  if (sources.includes("weather")) {
    if (!settings.regions.length) add({ source: "weather", status: "skipped", events: 0, message: msg("没有设置投放地区") }, []);
    else {
      const range = { from: addDaysUtc(today, -W.weatherPast), to: addDaysUtc(today, W.weatherAhead) };
      const got: SignalEvent[] = [];
      const failed: string[] = [];
      let fetchedDays = 0;
      for (const r of settings.regions) {
        try {
          const url = weatherUrl(r, range, today);
          const days = weatherDays(await fetchWeather(url, o.signal));
          fetchedDays += days.length;
          got.push(...weatherEvents(r, days, url, keywords, locale).map((e) => (e.start_date > today ? { ...e, title: `${e.title}${translate(locale, msg("（预报）"))}` } : e)));
        } catch (e) {
          if (o.signal?.aborted) throw e;
          failed.push(`${r.name}（${errText(e)}）`);
        }
      }
      add(
        failed.length === settings.regions.length
          ? { source: "weather", status: "failed", events: 0, message: msg("天气没取到：{detail}"), params: { detail: failed.join("、") } }
          : failed.length
            ? { source: "weather", status: "degraded", events: 0, message: msg("部分地区的天气没取到：{detail}"), params: { detail: failed.join("、") } }
            : got.length
              ? { source: "weather", status: "ok", events: 0 }
              : // 取到了、只是没有值得注意的天气：和「没取到」分开说（演示走查：被说成「天气这次没取到内容」）
                {
                  source: "weather",
                  status: "ok",
                  events: 0,
                  message: msg("天气取到了（{regions}，{from} 至 {to} 共 {days} 天的日值），这段时间没有值得注意的天气：没有连续降雨、暴雨、高温、低温、大风、降雪或雷暴"),
                  params: { regions: settings.regions.map((r) => r.name).join("、"), from: range.from, to: range.to, days: fetchedDays },
                },
        got,
      );
    }
  }

  if (sources.includes("holidays")) {
    if (!country) add({ source: "holidays", status: "skipped", events: 0, message: msg("没有设置国家或投放地区") }, []);
    else {
      const range = { from: addDaysUtc(today, -W.holidayPast), to: addDaysUtc(today, W.holidayAhead) };
      const years = [...new Set([range.from.slice(0, 4), range.to.slice(0, 4)])].map(Number);
      try {
        const got: SignalEvent[] = [];
        for (const y of years) {
          const url = holidaysUrl(y, country);
          got.push(...holidayEvents(await fetchHolidays(url, o.signal), { code: country, name: countryName }, range, url, locale));
        }
        add({ source: "holidays", status: "ok", events: 0 }, got);
      } catch (e) {
        if (o.signal?.aborted) throw e;
        add({ source: "holidays", status: "failed", events: 0, message: msg("节假日没取到：{detail}"), params: { detail: errText(e) } }, []);
      }
    }
  }

  const range7 = { from: addDaysUtc(today, -(W.newsDays - 1)), to: today };
  const regionLabel = countryName || country;
  if (sources.includes("x")) {
    if (!keywords.length) add({ source: "x", status: "skipped", events: 0, message: msg("没有设置关注的关键词") }, []);
    else {
      const x = await findXSearch(ctx);
      if (!x) add({ source: "x", status: "skipped", events: 0, message: msg("工作空间里没有能用的 X 集成（要有近期搜索动作 GET /2/tweets/search/recent 并已发布）；热点改从新闻来源取") }, []);
      else {
        const got: SignalEvent[] = [];
        let problem: { reason: string; status: number | null } | null = null;
        const start = new Date(Date.parse(`${range7.from}T00:00:00Z`) + 60_000).toISOString();
        for (const k of keywords) {
          const r = await searchX(ctx, x, `${k} -is:retweet`, start, o.signal);
          if (!r.ok) {
            problem = { reason: r.reason, status: r.status };
            break;
          }
          got.push(...tweetEvents(r.data, { keyword: k, region: regionLabel, country, range: range7, tz, terms: keywords, locale }));
        }
        if (problem?.reason === "no_access")
          add({ source: "x", status: "degraded", events: 0, message: msg("X 接口权限不足（HTTP {status}）：近期搜索要 X API 的付费档位（Basic 及以上）或重新授权；热点改从新闻来源取"), params: { status: problem.status ?? "" } }, got);
        else if (problem?.reason === "rate_limited") add({ source: "x", status: "degraded", events: 0, message: msg("X 接口这会儿限流了（HTTP 429），稍后再试；热点改从新闻来源取") }, got);
        else if (problem?.reason === "not_connected") add({ source: "x", status: "degraded", events: 0, message: msg("X 集成还没有连接账号；热点改从新闻来源取") }, got);
        else if (problem) add({ source: "x", status: "degraded", events: 0, message: msg("X 接口调用失败（{status}）；热点改从新闻来源取"), params: { status: problem.status ?? "?" } }, got);
        else add({ source: "x", status: "ok", events: 0 }, got);
      }
    }
  }

  // 新闻 RSS：不需要密钥，热点的保底来源（X 不可用时也照样有）
  const xDown = reports.some((r) => r.source === "x" && r.status !== "ok");
  if (sources.includes("news") || (sources.includes("x") && xDown)) {
    if (!keywords.length) add({ source: "news", status: "skipped", events: 0, message: msg("没有设置关注的关键词") }, []);
    else {
      const got: SignalEvent[] = [];
      const failed: string[] = [];
      // 读到几条、为什么少了（演示走查：Google News 读到 63 条只写入 56 条，没说少的 7 条去哪了）
      const n = { fetched: 0, unread: 0, outside: 0, capped: 0 };
      for (const k of keywords) {
        try {
          // 这个国家没有新闻版本（重定向 / 404）：退回国际版
          const items = await fetchNews(newsUrl(k, country), o.signal).catch((e) => {
            if (e instanceof SignalFetchError && e.status !== null && e.status >= 300 && e.status < 500 && country !== "US") return fetchNews(newsUrl(k, "US"), o.signal);
            throw e;
          });
          const conv = newsEvents(items.slice(0, NEWS_READ_PER_KEYWORD), { keyword: k, region: regionLabel, country, range: range7, tz, terms: keywords, sourceName: "Google News" });
          n.fetched += items.length;
          n.unread += Math.max(0, items.length - NEWS_READ_PER_KEYWORD);
          n.outside += Math.min(items.length, NEWS_READ_PER_KEYWORD) - conv.length;
          n.capped += Math.max(0, conv.length - NEWS_KEEP_PER_KEYWORD);
          got.push(...conv.slice(0, NEWS_KEEP_PER_KEYWORD));
        } catch (e) {
          if (o.signal?.aborted) throw e;
          failed.push(`${k}（${errText(e)}）`);
        }
      }
      add(
        failed.length === keywords.length
          ? { source: "news", status: "failed", events: 0, message: msg("新闻没取到：{detail}"), params: { detail: failed.join("、") } }
          : failed.length
            ? { source: "news", status: "degraded", events: 0, message: msg("部分关键词的新闻没取到：{detail}"), params: { detail: failed.join("、") } }
            : got.length
              ? { source: "news", status: "ok", events: 0 }
              : { source: "news", status: "ok", events: 0, message: msg("新闻取到了，最近 {days} 天没有和关注词有关的新闻"), params: { days: W.newsDays } },
        got,
      );
      const details: { message: string; params?: Params }[] = [{ message: msg("{keywords} 个关注词共读到 {n} 条"), params: { keywords: keywords.length - failed.length, n: n.fetched } }];
      if (n.unread) details.push({ message: msg("每个关注词只看最新的 {max} 条：没看的 {n} 条"), params: { max: NEWS_READ_PER_KEYWORD, n: n.unread } });
      if (n.outside) details.push({ message: msg("不在最近 {days} 天、或没有日期 / 链接、或同一链接重复的 {n} 条"), params: { days: W.newsDays, n: n.outside } });
      if (n.capped) details.push({ message: msg("每个关注词最多留 {max} 条：多出的 {n} 条"), params: { max: NEWS_KEEP_PER_KEYWORD, n: n.capped } });
      reports[reports.length - 1].details = details;
    }
  }

  // 同一个来源链接只留一条（X 与新闻、不同关键词搜到同一篇）；每个来源记下因此少了几条，结果里写明
  const seen = new Set<string>();
  const unique: SignalEvent[] = [];
  for (const { report, events: es } of bySource) {
    let dup = 0;
    for (const e of es) {
      const keys = e.kind === "weather" || e.kind === "holiday" ? [e.event_key] : [e.source_url, e.event_key];
      if (keys.some((k) => seen.has(k))) {
        dup++;
        continue;
      }
      keys.forEach((k) => seen.add(k));
      unique.push(e);
    }
    if (dup) report.duplicates = dup;
  }
  void events;
  const written = await upsertBackground(ctx, rt, t.name, unique);
  const all = [range7.from, addDaysUtc(today, -W.weatherPast), addDaysUtc(today, -W.holidayPast)].sort()[0];
  return { target: t.name, range: { from: all, to: addDaysUtc(today, W.holidayAhead) }, sources: reports, written, events: unique };
}

// ---------------------------------------------------------------- 接入

export type SetupInput = {
  sources: SignalSource[];
  /** 投放地区；空 = 用 Meta 广告组的定向地区（读得到时） */
  regions: string[];
  country?: string | null;
  keywords: string[];
  /** 每天几点采集（工作空间时区 HH:mm），默认 07:30 */
  time?: string;
  locale?: Locale;
  signal?: AbortSignal;
};

/** 地名解析：解析不出的单独列出（不猜） */
export async function resolveRegions(names: string[], country?: string | null, signal?: AbortSignal, locale: Locale = "zh"): Promise<{ resolved: GeoRegion[]; unresolved: string[]; failed: string[] }> {
  const resolved: GeoRegion[] = [];
  const unresolved: string[] = [];
  const failed: string[] = [];
  for (const n of [...new Set(names.map((x) => x.trim()).filter(Boolean))].slice(0, MAX_REGIONS)) {
    try {
      const g = await geocode(n, { country: country ?? undefined, signal, language: locale });
      if (g) resolved.push(g);
      else unresolved.push(n);
    } catch (e) {
      if (signal?.aborted) throw e;
      failed.push(n);
    }
  }
  return { resolved, unresolved, failed };
}

export const AUTOMATION_TIME_DEFAULT = "07:30";

export function automationInstruction(locale: Locale): string {
  return translate(
    locale,
    msg(
      "采集今天的外部信号：调用 collect_external_signals（不带参数，按外部信号设置采集天气、节假日和热点）。完成后用两三句话说采集到了哪些值得注意的情况（连续降雨、极端天气、节假日、和关注词有关的热点），每条写出处链接；没有新情况就说没有。只说采集结果里有的，不要编。",
    ),
  );
}

export type SetupResult = {
  regions: GeoRegion[];
  /** 地区从哪来：用户给的 / Meta 广告组的定向地区 */
  regionsFrom: "user" | "meta" | null;
  unresolved: string[];
  country: string | null;
  keywords: string[];
  sources: SignalSource[];
  type: EnsureTypeResult;
  automation: { id: string; status: "created" | "updated" | "kept"; time: string; nextRunAt: number | null } | null;
  automationError?: string;
  /** 第一次采集（类型已生效时才采） */
  collected: CollectReport | null;
  collectError?: string;
};

/**
 * 接入外部信号（确认卡确认后）：解析地区 → 「外部事件」类型 → 写设置 → 每天采集的自动化 → 先采一次。
 * 地区一个都解析不出、又要天气时拒绝（不猜）。
 */
export async function setupSignals(ctx: Context, input: SetupInput): Promise<SetupResult> {
  const locale = input.locale ?? "zh";
  const sources = [...new Set(input.sources)].filter((s) => (SIGNAL_SOURCES as readonly string[]).includes(s));
  if (!sources.length) throw new ApiError(400, msg("至少要选一种外部信号（天气、节假日、新闻热点、X）"), { code: "signals_no_source" });
  const keywords = [...new Set(input.keywords.map((k) => k.trim()).filter((k) => k.length >= 1 && k.length <= 40))].slice(0, MAX_KEYWORDS);
  let country = input.country && /^[A-Za-z]{2}$/.test(input.country.trim()) ? input.country.trim().toUpperCase() : null;
  // 没给投放地区：用 Meta 广告组的定向地区（有读广告组的动作时）
  let regionNames = input.regions.map((x) => x.trim()).filter(Boolean);
  let regionsFrom: SetupResult["regionsFrom"] = regionNames.length ? "user" : null;
  if (!regionNames.length) {
    const meta = await metaTargetRegions(ctx, (await coreSettings(ctx))?.values?.meta_account_id, input.signal).catch(() => null);
    if (meta) {
      regionNames = meta.regions;
      country ??= meta.countries[0] ?? null;
      regionsFrom = "meta";
    }
  }
  const { resolved, unresolved, failed } = await resolveRegions(regionNames, country, input.signal, locale);
  if (failed.length && !resolved.length) throw new ApiError(502, msg("地区解析服务这会儿连不上（{host}），稍后再试"), { params: { host: signalHost("geocoding") }, code: "signals_geocode_failed" });
  if ((sources.includes("weather") || (sources.includes("holidays") && !country)) && !resolved.length)
    throw new ApiError(400, msg("没认出投放地区「{names}」：换成城市的当地写法或英文再试（例如 東京 / Tokyo）"), { params: { names: [...unresolved, ...failed].join("、") || "-" }, code: "signals_region_unknown" });
  if ((sources.includes("news") || sources.includes("x")) && !keywords.length) throw new ApiError(400, msg("新闻热点要按关键词找：至少给一个品牌、品类或商品的关键词"), { code: "signals_no_keywords" });

  const type = await ensureEventType(ctx, locale);
  const prev = await readSignalSettings(ctx);
  const settings: SignalSettings = { sources, regions: resolved, country: country ?? resolved[0]?.country ?? null, keywords, automationId: prev?.automationId ?? null };

  // 每天采集的自动化：已有（设置里记着、还在）就更新时间与要求，否则新建
  const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(input.time ?? "") ? input.time! : AUTOMATION_TIME_DEFAULT;
  let automation: SetupResult["automation"] = null;
  let automationError: string | undefined;
  try {
    const svc = await import("../../automations/service.ts");
    const draft = { title: translate(locale, msg("每天采集外部信号")), instruction: automationInstruction(locale), schedule: { freq: "daily", time }, recipients: ["me"], saveToLibrary: false, writes: false };
    let existing = null as Awaited<ReturnType<typeof svc.automationOrFail>> | null;
    if (settings.automationId) existing = await svc.automationOrFail(ctx, settings.automationId, "edit").catch(() => null);
    if (existing) {
      const r = await svc.updateAutomation(ctx, existing.rec.id, { schedule: draft.schedule, instruction: draft.instruction });
      if (r.status === "paused") await svc.setAutomationStatus(ctx, r.id, "active").catch(() => null);
      automation = { id: r.id, status: "updated", time, nextRunAt: r.nextRunAt };
    } else {
      const r = await svc.createAutomation(ctx, draft, { via: "tool" });
      automation = { id: r.id, status: "created", time, nextRunAt: r.nextRunAt };
    }
    settings.automationId = automation.id;
  } catch (e) {
    automationError = e instanceof ApiError ? translate(locale, e.source, e.params as Params) : e instanceof Error ? e.message : String(e);
  }
  await writeSignalSettings(ctx, settings);

  let collected: CollectReport | null = null;
  let collectError: string | undefined;
  if (type.status !== "draft") {
    try {
      collected = await collectSignals(ctx, { locale, signal: input.signal });
    } catch (e) {
      if (input.signal?.aborted) throw e;
      collectError = e instanceof ApiError ? translate(locale, e.source, e.params as Params) : e instanceof Error ? e.message : String(e);
    }
  }
  return { regions: resolved, regionsFrom, unresolved: [...unresolved, ...failed], country: settings.country, keywords, sources, type, automation, ...(automationError ? { automationError } : {}), collected, ...(collectError ? { collectError } : {}) };
}
