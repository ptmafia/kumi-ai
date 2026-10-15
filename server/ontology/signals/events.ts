// 外部信号 → 背景事件（纯函数，不访问网络）：天气日值 → 极端天气 / 连续降雨；公共节假日；新闻（RSS / Atom）；X 近期帖子。
// 每条事件带确定性的 key（同一件事重复采集只更新、不重复），文字一律打码（手机号、邮箱、证件号；帖子里的 @账号）。
// 不判断影响方向（impact 留空）：天气、节假日对转化是好是坏要看业务，由人或 Kumi 在回答里结合数字说，不在采集时编。
import { createHash } from "node:crypto";
import { maskPersonalText } from "../../../shared/pii-text.ts";
import { msg, translate, type Locale, type Params } from "../../../shared/i18n/index.ts";
import type { FeedItem } from "../../integrations/xml.ts";

export const SIGNAL_KINDS = ["weather", "holiday", "hot_topic", "local_event"] as const;
export type SignalKind = (typeof SIGNAL_KINDS)[number];

/** 采集到的一条事件（属性名与「外部事件」类型一致；写进别的背景信息类型时按角色映射，见 background.ts） */
export type SignalEvent = {
  event_key: string;
  kind: SignalKind;
  title: string;
  summary: string;
  start_date: string;
  end_date: string;
  region: string;
  country: string;
  keywords: string;
  related: string;
  source_url: string;
  source_name: string;
};

const TEXT_MAX = { title: 200, summary: 1000 } as const;

const hash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 24);
const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
/** 外部文字的打码：个人联系方式 + 社交账号（@名字） */
export const maskExternal = (s: string) =>
  maskPersonalText(s)
    .replace(/(?<![\w*])0\d{1,4}[- ]\d{1,4}[- ]\d{3,4}(?![\d-])/g, "***")
    .replace(/(^|[^\w@])@[A-Za-z0-9_]{1,30}/g, "$1@***");
const clean = (s: string, n: number) => cut(maskExternal(String(s ?? "").replace(/\s+/g, " ").trim()), n);

/** 事件和哪些关注词有关（标题 / 摘要里出现的词，不分大小写） */
export function relatedTerms(text: string, terms: string[]): string[] {
  const t = text.toLowerCase();
  return [...new Set(terms.map((x) => x.trim()).filter((x) => x.length >= 2 && t.includes(x.toLowerCase())))];
}

// ---------------------------------------------------------------- 天气

/** Open-Meteo 的 daily（按列）→ 按天的行 */
export type WeatherDay = { date: string; tMax: number | null; tMin: number | null; precip: number | null; snow: number | null; wind: number | null; code: number | null };

export function weatherDays(json: unknown): WeatherDay[] {
  const d = (json as { daily?: Record<string, unknown[]> } | null)?.daily;
  if (!d || !Array.isArray(d.time)) return [];
  const num = (k: string, i: number) => {
    const v = (d[k] as unknown[] | undefined)?.[i];
    return typeof v === "number" && Number.isFinite(v) ? v : null;
  };
  return (d.time as unknown[]).map((t, i) => ({
    date: String(t).slice(0, 10),
    tMax: num("temperature_2m_max", i),
    tMin: num("temperature_2m_min", i),
    precip: num("precipitation_sum", i),
    snow: num("snowfall_sum", i),
    wind: num("wind_speed_10m_max", i),
    code: num("weather_code", i),
  }));
}

/** 判定阈值（日值）：连续降雨 = 连续 ≥3 天、每天 ≥1 mm；暴雨 ≥30 mm；高温 ≥35°C；低温 ≤-5°C；大风 ≥60 km/h；降雪 ≥5 cm；雷暴天气代码 95–99 */
export const WEATHER_RULES = { rainDayMm: 1, rainRunDays: 3, heavyRainMm: 30, hotC: 35, coldC: -5, windKmh: 60, snowCm: 5 } as const;

const fmt = (n: number) => String(Math.round(n * 10) / 10);

/**
 * 一个地区的日值 → 天气事件。只出值得注意的：连续降雨（合成一条，起止日期）、单日暴雨 / 高温 / 低温 / 大风 / 降雪 / 雷暴。
 * sourceUrl 是取数用的公开地址（不带任何凭据），回答里可以直接给出处。
 */
export function weatherEvents(region: { name: string; country: string }, days: WeatherDay[], sourceUrl: string, terms: string[] = [], locale: Locale = "zh"): SignalEvent[] {
  const R = WEATHER_RULES;
  const T = (m: string, p: Params) => translate(locale, m, p);
  const r = region.name;
  const out: SignalEvent[] = [];
  const base = (kindKey: string, start: string, end: string, title: string, summary: string): SignalEvent => ({
    event_key: `weather:${hash(`${region.name}|${kindKey}|${start}`)}`,
    kind: "weather",
    title: clean(title, TEXT_MAX.title),
    summary: clean(summary, TEXT_MAX.summary),
    start_date: start,
    end_date: end,
    region: region.name,
    country: region.country,
    keywords: translate(locale, kindKey),
    related: relatedTerms(`${region.name}`, terms).join(", "),
    source_url: sourceUrl,
    source_name: "Open-Meteo",
  });
  const sorted = [...days].sort((a, b) => a.date.localeCompare(b.date));
  // 连续降雨
  let run: WeatherDay[] = [];
  const flush = () => {
    if (run.length >= R.rainRunDays) {
      const total = run.reduce((s, d) => s + (d.precip ?? 0), 0);
      const p = { region: r, n: run.length, from: run[0].date, to: run[run.length - 1].date, mm: fmt(total), min: R.rainDayMm };
      out.push(base(msg("连续降雨"), p.from, p.to, T(msg("{region}连续 {n} 天降雨"), p), T(msg("{from} 至 {to}，{region}连续 {n} 天降雨，累计约 {mm} mm（每天 ≥{min} mm）。"), p)));
    }
    run = [];
  };
  for (const d of sorted) {
    if ((d.precip ?? 0) >= R.rainDayMm && (!run.length || nextDay(run[run.length - 1].date) === d.date)) run.push(d);
    else {
      flush();
      if ((d.precip ?? 0) >= R.rainDayMm) run.push(d);
    }
  }
  flush();
  for (const d of sorted) {
    const p = { region: r, date: d.date };
    if (d.precip !== null && d.precip >= R.heavyRainMm) out.push(base(msg("暴雨"), d.date, d.date, T(msg("{region}暴雨（{mm} mm）"), { ...p, mm: fmt(d.precip) }), T(msg("{date}，{region}日降水约 {mm} mm。"), { ...p, mm: fmt(d.precip) })));
    if (d.tMax !== null && d.tMax >= R.hotC) out.push(base(msg("高温"), d.date, d.date, T(msg("{region}高温（最高 {c}°C）"), { ...p, c: fmt(d.tMax) }), T(msg("{date}，{region}最高气温约 {c}°C。"), { ...p, c: fmt(d.tMax) })));
    if (d.tMin !== null && d.tMin <= R.coldC) out.push(base(msg("低温"), d.date, d.date, T(msg("{region}低温（最低 {c}°C）"), { ...p, c: fmt(d.tMin) }), T(msg("{date}，{region}最低气温约 {c}°C。"), { ...p, c: fmt(d.tMin) })));
    if (d.wind !== null && d.wind >= R.windKmh) out.push(base(msg("大风"), d.date, d.date, T(msg("{region}大风（最大风速 {v} km/h）"), { ...p, v: fmt(d.wind) }), T(msg("{date}，{region}最大风速约 {v} km/h。"), { ...p, v: fmt(d.wind) })));
    if (d.snow !== null && d.snow >= R.snowCm) out.push(base(msg("降雪"), d.date, d.date, T(msg("{region}降雪（{cm} cm）"), { ...p, cm: fmt(d.snow) }), T(msg("{date}，{region}降雪约 {cm} cm。"), { ...p, cm: fmt(d.snow) })));
    if (d.code !== null && d.code >= 95 && d.code <= 99) out.push(base(msg("雷暴"), d.date, d.date, T(msg("{region}雷暴"), p), T(msg("{date}，{region}出现雷暴天气。"), p)));
  }
  return out;
}

export function nextDay(ymd: string): string {
  const t = Date.parse(`${ymd}T00:00:00Z`);
  return new Date(t + 86_400_000).toISOString().slice(0, 10);
}

// ---------------------------------------------------------------- 节假日

export type NagerHoliday = { date: string; localName?: string; name?: string; countryCode?: string; global?: boolean; counties?: string[] | null; types?: string[] };

/** date.nager.at 的公共节假日 → 节假日事件（只留 from–to 之间的；地区写国家名，局部节假日写适用的地区代码） */
export function holidayEvents(list: unknown, country: { code: string; name: string }, range: { from: string; to: string }, sourceUrl: string, locale: Locale = "zh"): SignalEvent[] {
  if (!Array.isArray(list)) return [];
  const out: SignalEvent[] = [];
  for (const raw of list as NagerHoliday[]) {
    const date = String(raw?.date ?? "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < range.from || date > range.to) continue;
    const local = String(raw.localName ?? "").trim();
    const en = String(raw.name ?? "").trim();
    const title = local && en && local !== en ? `${local}（${en}）` : local || en;
    if (!title) continue;
    const counties = Array.isArray(raw.counties) ? raw.counties.filter((x) => typeof x === "string").slice(0, 20) : [];
    const scope = raw.global === false && counties.length ? counties.join(", ") : country.name;
    out.push({
      event_key: `holiday:${country.code}:${date}:${hash(title)}`,
      kind: "holiday",
      title: clean(title, TEXT_MAX.title),
      summary: clean(
        translate(locale, raw.global === false && counties.length ? msg("{date} 是{scope}的公共节假日「{title}」（只在部分地区放假）。") : msg("{date} 是{scope}的公共节假日「{title}」。"), { date, scope, title }),
        TEXT_MAX.summary,
      ),
      start_date: date,
      end_date: date,
      region: scope,
      country: country.code,
      keywords: [local, en].filter(Boolean).join(", "),
      related: "",
      source_url: sourceUrl,
      source_name: "Nager.Date",
    });
  }
  return out;
}

// ---------------------------------------------------------------- 新闻 / 热点

/** RFC 822 / ISO 时间 → 时区里的日期（解析不了返回 null） */
export function feedDate(s: string | null, tz = "UTC"): string | null {
  if (!s) return null;
  const t = Date.parse(s);
  if (!Number.isFinite(t)) return null;
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(t));
}

/** 只认 http(s) 链接（javascript: 之类一律丢掉） */
export function safeLink(u: string): string {
  try {
    const x = new URL(u);
    return x.protocol === "https:" || x.protocol === "http:" ? x.toString() : "";
  } catch {
    return "";
  }
}

/** RSS 条目 → 热点事件：只留 from–to 之间、有链接的；同一链接去重 */
export function newsEvents(items: FeedItem[], o: { keyword: string; region: string; country: string; range: { from: string; to: string }; tz?: string; terms?: string[]; sourceName: string }): SignalEvent[] {
  const out: SignalEvent[] = [];
  const seen = new Set<string>();
  for (const it of items) {
    const link = safeLink(it.link);
    const date = feedDate(it.published, o.tz);
    if (!link || !date || date < o.range.from || date > o.range.to || seen.has(link)) continue;
    seen.add(link);
    const title = clean(it.title, TEXT_MAX.title);
    if (!title) continue;
    const summary = clean(it.summary && it.summary !== it.title ? it.summary : it.title, TEXT_MAX.summary);
    out.push({
      event_key: `news:${hash(it.guid || link)}`,
      kind: "hot_topic",
      title,
      summary,
      start_date: date,
      end_date: date,
      region: o.region,
      country: o.country,
      keywords: o.keyword,
      related: relatedTerms(`${it.title} ${it.summary}`, [o.keyword, ...(o.terms ?? [])]).join(", "),
      source_url: link,
      source_name: clean(it.source || o.sourceName, 80),
    });
  }
  return out;
}

export type Tweet = { id?: string; text?: string; created_at?: string; lang?: string; public_metrics?: { like_count?: number; retweet_count?: number; reply_count?: number; quote_count?: number } };

/** X 近期搜索结果 → 热点事件：按互动数取前 top 条；不存作者（个人信息），文字打码，链接用帖子地址 */
export function tweetEvents(json: unknown, o: { keyword: string; region: string; country: string; range: { from: string; to: string }; tz?: string; terms?: string[]; top?: number; locale?: Locale }): SignalEvent[] {
  const list = ((json as { data?: Tweet[] } | null)?.data ?? []).filter((t) => t && typeof t.id === "string" && /^\d{1,25}$/.test(t.id) && typeof t.text === "string");
  const score = (t: Tweet) => {
    const m = t.public_metrics ?? {};
    return (m.like_count ?? 0) + 2 * (m.retweet_count ?? 0) + (m.quote_count ?? 0) + (m.reply_count ?? 0);
  };
  const out: SignalEvent[] = [];
  for (const t of [...list].sort((a, b) => score(b) - score(a)).slice(0, o.top ?? 5)) {
    const date = feedDate(t.created_at ?? null, o.tz);
    if (!date || date < o.range.from || date > o.range.to) continue;
    const text = clean(t.text!, TEXT_MAX.summary);
    const m = t.public_metrics ?? {};
    out.push({
      event_key: `x:${t.id}`,
      kind: "hot_topic",
      title: cut(text, 80),
      summary: `${text}${translate(o.locale ?? "zh", msg("（点赞 {likes}、转发 {reposts}）"), { likes: m.like_count ?? 0, reposts: m.retweet_count ?? 0 })}`,
      start_date: date,
      end_date: date,
      region: o.region,
      country: o.country,
      keywords: o.keyword,
      related: relatedTerms(t.text!, [o.keyword, ...(o.terms ?? [])]).join(", "),
      source_url: `https://x.com/i/web/status/${t.id}`,
      source_name: "X",
    });
  }
  return out;
}
