// 外部信号的数据来源（数据包，Kumi 预置并维护；都是公开、免密钥的接口，不带任何凭据）：
//   - 天气：Open-Meteo（预报 + 最近 92 天：api.open-meteo.com；更早：archive-api.open-meteo.com；地名 → 经纬度：geocoding-api.open-meteo.com）
//   - 公共节假日：date.nager.at（按国家、按年）
//   - 新闻热点：Google News RSS（按关键词与国家 / 语言；XML 经 server/integrations/xml.ts 安全转换）
//   - X 近期帖子：只用工作空间里已有的 X 集成（GET …/tweets/search/recent），经集成引擎调用（凭据、审计、私网保护都在那里）
// 出站一律 safeFetch（私网保护、DNS 固定、不跟随重定向），单次 15 秒、响应最多 4 MB。地址可以用环境变量换（测试指向假平台），
// 只认 http(s)、不带用户名密码；私网地址仍要 ALLOW_PRIVATE_INTEGRATIONS 放行。
import { safeFetch } from "../../network.ts";
import { ApiError, resources, type Context } from "../../store";
import { callIntegration } from "../../integrations/engine.ts";
import { feedItems, parseXml, type FeedItem } from "../../integrations/xml.ts";
import type { IntegrationConfig, Resource } from "../../../shared/types.ts";

export const SIGNAL_ENV = {
  weather: "SIGNALS_OPEN_METEO_URL",
  archive: "SIGNALS_OPEN_METEO_ARCHIVE_URL",
  geocoding: "SIGNALS_GEOCODING_URL",
  holidays: "SIGNALS_HOLIDAYS_URL",
  news: "SIGNALS_NEWS_URL",
} as const;
const DEFAULT_URLS: Record<keyof typeof SIGNAL_ENV, string> = {
  weather: "https://api.open-meteo.com/v1",
  archive: "https://archive-api.open-meteo.com/v1",
  geocoding: "https://geocoding-api.open-meteo.com/v1",
  holidays: "https://date.nager.at/api/v3",
  news: "https://news.google.com/rss",
};
/** 每个来源的访问地址（确认卡上写「会访问哪些外部来源」用它的主机名） */
export function signalBase(k: keyof typeof SIGNAL_ENV): string {
  const raw = String(process.env[SIGNAL_ENV[k]] ?? "").trim();
  if (raw) {
    try {
      const u = new URL(raw);
      if ((u.protocol === "https:" || u.protocol === "http:") && !u.username && !u.password && !u.search && !u.hash) return u.toString().replace(/\/+$/, "");
    } catch {
      /* 不合法就用默认 */
    }
  }
  return DEFAULT_URLS[k];
}
export const signalHost = (k: keyof typeof SIGNAL_ENV) => new URL(signalBase(k)).host;

const TIMEOUT_MS = 15_000;
const MAX_BYTES = 4 * 1024 * 1024;

export class SignalFetchError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
  ) {
    super(message);
  }
}

async function readText(res: Response): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_BYTES) {
        await reader.cancel().catch(() => {});
        throw new SignalFetchError("响应太大", res.status);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** GET 一个公开地址：非 2xx、连不上、超时都抛 SignalFetchError（不带响应正文） */
export async function fetchPublic(url: string, o: { signal?: AbortSignal; accept?: string } = {}): Promise<string> {
  const deadline = AbortSignal.timeout(TIMEOUT_MS);
  const signal = o.signal ? AbortSignal.any([o.signal, deadline]) : deadline;
  let res: Response;
  try {
    res = await safeFetch(url, { method: "GET", headers: { Accept: o.accept ?? "application/json", "User-Agent": "Kumi-Signals/1.0" }, signal, timeoutMs: TIMEOUT_MS });
  } catch (e) {
    if (o.signal?.aborted) throw o.signal.reason ?? e;
    if (e instanceof ApiError) throw new SignalFetchError(e.message, e.status);
    throw new SignalFetchError(deadline.aborted ? "超时" : "连不上", null);
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new SignalFetchError(`HTTP ${res.status}`, res.status);
  }
  return readText(res);
}

const json = (s: string): unknown => {
  try {
    return JSON.parse(s);
  } catch {
    throw new SignalFetchError("返回的不是 JSON", null);
  }
};

// ---------------------------------------------------------------- 地名 → 经纬度

export type GeoRegion = { name: string; lat: number; lon: number; country: string; countryName: string; label: string };

// i18n-ignore：常见城市的中文写法（地名库按当地写法 / 英文认，简体中文的外国城市名认不出）
const CITY_ALIASES: Record<string, string> = {
  东京: "Tokyo", 大阪: "Osaka", 京都: "Kyoto", 名古屋: "Nagoya", 福冈: "Fukuoka", 札幌: "Sapporo", 横滨: "Yokohama", 神户: "Kobe", 冲绳: "Okinawa", 那霸: "Naha",
  首尔: "Seoul", 釜山: "Busan", 纽约: "New York", 洛杉矶: "Los Angeles", 旧金山: "San Francisco", 芝加哥: "Chicago", 西雅图: "Seattle", 伦敦: "London", 巴黎: "Paris",
  柏林: "Berlin", 悉尼: "Sydney", 墨尔本: "Melbourne", 新加坡: "Singapore", 曼谷: "Bangkok", 吉隆坡: "Kuala Lumpur", 雅加达: "Jakarta", 河内: "Hanoi", 胡志明市: "Ho Chi Minh City",
  马尼拉: "Manila", 多伦多: "Toronto", 温哥华: "Vancouver", 迪拜: "Dubai", 台北: "Taipei", 香港: "Hong Kong", 澳门: "Macau",
};

/** 日文写法（和中文简体不同的）→ 英文 */
// i18n-ignore：地名
const JA_CITY_ALIASES: Record<string, string> = { 東京: "Tokyo", 横浜: "Yokohama", 神戸: "Kobe", 福岡: "Fukuoka", 沖縄: "Okinawa", 那覇: "Naha", 釜山: "Busan", 台北: "Taipei", 香港: "Hong Kong" };

/** 地名的规范写法（同一座城市的中文、日文、英文写法对成一个）：常见城市换成英文、小写 */
export function regionKey(name: string): string {
  const q = name.trim();
  return (CITY_ALIASES[q] ?? JA_CITY_ALIASES[q] ?? q).toLowerCase();
}

/** 这个地名（任何一种写法）在这些话里出现过没有 */
export function regionMentioned(name: string, texts: string[]): boolean {
  const key = regionKey(name);
  if (!key) return false;
  const forms = new Set([name.trim().toLowerCase(), key]);
  for (const [k, v] of [...Object.entries(CITY_ALIASES), ...Object.entries(JA_CITY_ALIASES)]) if (v.toLowerCase() === key) forms.add(k.toLowerCase());
  const all = texts.join("\n").toLowerCase();
  return [...forms].some((f) => f.length >= 2 && all.includes(f));
}

/** 国家代码 → 按语言的国家名（不访问网络） */
export function countryName(code: string, language = "zh"): string {
  try {
    return new Intl.DisplayNames([language], { type: "region" }).of(code.toUpperCase()) ?? code;
  } catch {
    return code;
  }
}

/**
 * 地名 → 经纬度：常见城市的中文写法先换成英文；英文 / 拉丁字母的地名按英文查（地名库按别的语言查英文名会认错），其余按给的语言查；
 * 按人口最多、再按首都 / 省会挑；给了国家代码只在那个国家里找。国家名按 language 写。找不到返回 null
 */
export async function geocode(name: string, o: { country?: string; language?: string; signal?: AbortSignal } = {}): Promise<GeoRegion | null> {
  const q = name.trim();
  if (!q) return null;
  const query = CITY_ALIASES[q] ?? q;
  const latin = /^[\x20-\x7e\u00c0-\u024f]+$/.test(query);
  const u = new URL(signalBase("geocoding") + "/search");
  u.searchParams.set("name", query);
  u.searchParams.set("count", "10");
  u.searchParams.set("language", latin ? "en" : (o.language ?? "zh"));
  u.searchParams.set("format", "json");
  if (o.country && /^[A-Za-z]{2}$/.test(o.country)) u.searchParams.set("countryCode", o.country.toUpperCase());
  const data = json(await fetchPublic(u.toString(), { signal: o.signal })) as { results?: Record<string, unknown>[] };
  const list = (data.results ?? []).filter((r) => typeof r.latitude === "number" && typeof r.longitude === "number");
  if (!list.length) return null;
  const rank = (r: Record<string, unknown>) => [Number(r.population ?? 0), r.feature_code === "PPLC" ? 2 : String(r.feature_code ?? "").startsWith("PPLA") ? 1 : 0];
  const best = [...list].sort((a, b) => {
    const ra = rank(a);
    const rb = rank(b);
    return rb[0] - ra[0] || rb[1] - ra[1];
  })[0];
  const country = String(best.country_code ?? "").toUpperCase();
  const cname = country ? countryName(country, o.language ?? "zh") : String(best.country ?? "");
  return {
    name: q,
    lat: Math.round(Number(best.latitude) * 1e4) / 1e4,
    lon: Math.round(Number(best.longitude) * 1e4) / 1e4,
    country,
    countryName: cname,
    label: [best.name, best.admin1, cname].filter((x, i, a) => x && a.indexOf(x) === i).join(", "),
  };
}

// ---------------------------------------------------------------- 天气

const DAILY = "temperature_2m_max,temperature_2m_min,precipitation_sum,snowfall_sum,wind_speed_10m_max,weather_code";
/** 预报接口能回看多少天（Open-Meteo：92 天），再早的用历史接口 */
export const FORECAST_PAST_DAYS = 92;
export const FORECAST_AHEAD_DAYS = 16;

/** 一个地区某段日期的日值地址（不带凭据，可以直接当出处） */
export function weatherUrl(r: Pick<GeoRegion, "lat" | "lon">, range: { from: string; to: string }, today: string, tz = "auto"): string {
  const pastLimit = addDaysUtc(today, -FORECAST_PAST_DAYS);
  const archive = range.from < pastLimit;
  const u = new URL(signalBase(archive ? "archive" : "weather") + (archive ? "/archive" : "/forecast"));
  u.searchParams.set("latitude", String(r.lat));
  u.searchParams.set("longitude", String(r.lon));
  u.searchParams.set("daily", DAILY);
  u.searchParams.set("timezone", tz);
  u.searchParams.set("start_date", range.from);
  // 历史接口最多到前几天；预报接口最多往后 16 天
  const maxTo = archive ? addDaysUtc(today, -2) : addDaysUtc(today, FORECAST_AHEAD_DAYS - 1);
  u.searchParams.set("end_date", range.to > maxTo ? maxTo : range.to);
  return u.toString();
}

export async function fetchWeather(url: string, signal?: AbortSignal): Promise<unknown> {
  return json(await fetchPublic(url, { signal }));
}

export function addDaysUtc(ymd: string, n: number): string {
  return new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

// ---------------------------------------------------------------- 节假日

export const holidaysUrl = (year: number, country: string) => `${signalBase("holidays")}/PublicHolidays/${year}/${encodeURIComponent(country.toUpperCase())}`;

export async function fetchHolidays(url: string, signal?: AbortSignal): Promise<unknown> {
  // 不支持的国家返回 404：当作没有
  try {
    return json(await fetchPublic(url, { signal }));
  } catch (e) {
    if (e instanceof SignalFetchError && e.status === 404) return [];
    throw e;
  }
}

// ---------------------------------------------------------------- 新闻（RSS）

/** 国家 → 新闻的语言（hl）；没列出的用英文 */
// i18n-ignore：语言代码表
const NEWS_LANG: Record<string, string> = { JP: "ja", CN: "zh-CN", TW: "zh-TW", HK: "zh-HK", KR: "ko", US: "en-US", GB: "en-GB", AU: "en-AU", CA: "en-CA", SG: "en-SG", DE: "de", FR: "fr", ES: "es", IT: "it", TH: "th", VN: "vi", ID: "id", MY: "ms" };

export function newsUrl(keyword: string, country: string): string {
  // 只用有新闻版本的国家（表里的）；别的用国际版
  const gl = NEWS_LANG[country] ? country : "US";
  const hl = NEWS_LANG[gl] ?? "en-US";
  const u = new URL(signalBase("news") + "/search");
  // 只要最近 7 天的
  u.searchParams.set("q", `${keyword} when:7d`);
  u.searchParams.set("hl", hl);
  u.searchParams.set("gl", gl);
  // ceid 的语言用 Google News 自己的写法（简体 zh-Hans、繁体 zh-Hant、英文 en）；写错会被 302 重定向（不跟随，等于取不到）
  const lang = hl === "zh-CN" ? "zh-Hans" : hl.startsWith("zh-") ? "zh-Hant" : hl.split("-")[0];
  u.searchParams.set("ceid", `${gl}:${lang}`);
  return u.toString();
}

export async function fetchNews(url: string, signal?: AbortSignal): Promise<FeedItem[]> {
  const text = await fetchPublic(url, { signal, accept: "application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.8" });
  try {
    return feedItems(parseXml(text));
  } catch {
    throw new SignalFetchError("RSS 格式不对", null);
  }
}

// ---------------------------------------------------------------- X（只用已有的集成）

/** 工作空间里能用的 X 集成与它的近期搜索动作（已发布、GET、路径以 /tweets/search/recent 结尾——X API v2 的近期搜索）；没有返回 null */
export async function findXSearch(ctx: Context): Promise<{ integration: Resource<IntegrationConfig>; action: string } | null> {
  const list = (await resources(ctx, "integration")) as Resource<IntegrationConfig>[];
  for (const r of list) {
    const cfg = r.data;
    if (!cfg) continue;
    const a = (cfg.actions ?? []).find((x) => String(x.method).toUpperCase() === "GET" && x.effect !== "write" && /\/tweets\/search\/recent\/?$/.test(x.path));
    if (a && cfg.status === "ready") return { integration: r, action: a.name };
  }
  return null;
}

export type XSearchResult = { ok: true; data: unknown } | { ok: false; status: number | null; reason: "no_access" | "rate_limited" | "not_connected" | "failed" };

/** 调 X 近期搜索；权限不够（401 / 403）、限流（429）、没连接都如实交回原因，由调用方降级到 RSS */
export async function searchX(ctx: Context, x: { integration: Resource<IntegrationConfig>; action: string }, query: string, startTime: string, signal?: AbortSignal): Promise<XSearchResult> {
  try {
    const r = await callIntegration(ctx, x.integration, x.action, { query, max_results: 25, start_time: startTime, "tweet.fields": "created_at,public_metrics,lang" }, { signal, timeoutMs: TIMEOUT_MS });
    if (r.ok) return { ok: true, data: r.data };
    if (r.status === 401 || r.status === 403) return { ok: false, status: r.status, reason: "no_access" };
    if (r.status === 429) return { ok: false, status: r.status, reason: "rate_limited" };
    return { ok: false, status: r.status, reason: "failed" };
  } catch (e) {
    if (signal?.aborted) throw e;
    if (e instanceof ApiError && e.code === "integration_not_connected") return { ok: false, status: 409, reason: "not_connected" };
    return { ok: false, status: e instanceof ApiError ? e.status : null, reason: "failed" };
  }
}

// ---------------------------------------------------------------- Meta 广告组的定向地区（投放地区的默认来源）

/**
 * 从 Meta 集成读广告组的定向地区（targeting.geo_locations）：集成里要有读广告组的动作（GET …/adsets），账户编号用公共本体设置
 * meta_account_id。城市优先，其次省 / 州，国家代码单独给（节假日用）。没有这样的动作、没连接、调不通都返回 null（调用方再问用户）。
 */
export async function metaTargetRegions(ctx: Context, account: string | undefined, signal?: AbortSignal): Promise<{ regions: string[]; countries: string[]; integration: string } | null> {
  const list = (await resources(ctx, "integration")) as Resource<IntegrationConfig>[];
  for (const r of list) {
    const cfg = r.data;
    if (!cfg || cfg.status !== "ready") continue;
    const a = (cfg.actions ?? []).find((x) => String(x.method).toUpperCase() === "GET" && x.effect !== "write" && /\/adsets\/?$/.test(x.path));
    if (!a) continue;
    const params = [...a.path.matchAll(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g)].map((m) => m[1]);
    if (params.length && !account) continue;
    const id = String(account ?? "").replace(/^act_/, "");
    const input: Record<string, unknown> = { fields: "name,targeting", limit: 100 };
    for (const p of params) input[p] = /act_\{/.test(a.path) ? id : `act_${id}`;
    try {
      const res = await callIntegration(ctx, r, a.name, input, { signal, timeoutMs: TIMEOUT_MS });
      if (!res.ok) continue;
      const rows = ((res.data as { data?: { targeting?: { geo_locations?: Record<string, unknown> } }[] } | null)?.data ?? []).map((x) => x?.targeting?.geo_locations ?? {});
      const names = (k: string) => rows.flatMap((g) => (Array.isArray(g[k]) ? (g[k] as { name?: unknown }[]) : [])).map((x) => (typeof x?.name === "string" ? x.name.trim() : "")).filter(Boolean);
      const cities = names("cities");
      const regions = names("regions");
      const countries = rows.flatMap((g) => (Array.isArray(g.countries) ? (g.countries as unknown[]) : [])).filter((c): c is string => typeof c === "string" && /^[A-Za-z]{2}$/.test(c)).map((c) => c.toUpperCase());
      const picked = [...new Set(cities.length ? cities : regions)].slice(0, 5);
      if (picked.length || countries.length) return { regions: picked, countries: [...new Set(countries)], integration: r.name };
    } catch (e) {
      if (signal?.aborted) throw e;
    }
  }
  return null;
}
