// 请求语言（docs/superpowers/specs/2026-10-07-i18n-design.md §2）：独立成小模块，index.ts / metrics.ts 不必为此引入整个 api.ts。
import type { IncomingMessage } from "node:http";
import { validTimeZone } from "./engine/language-reminder.ts";
import { normalizeLocale, parseAcceptLanguage, pickLocale, type Locale } from "../shared/i18n/index.ts";

/** 这个请求要用的语言：前端每个请求带 x-locale；其他客户端看 Accept-Language；都没有用中文（源语言） */
export function requestLocale(req: IncomingMessage): Locale {
  return normalizeLocale(String(req.headers["x-locale"] ?? "")) ?? pickLocale(parseAcceptLanguage(String(req.headers["accept-language"] ?? "")), "zh");
}

/** 这个请求的时区（前端每个请求带 x-time-zone，浏览器的 IANA 时区名）；没有或不认识时为 undefined */
export function requestTimeZone(req: IncomingMessage): string | undefined {
  const tz = String(req.headers["x-time-zone"] ?? "").trim();
  return validTimeZone(tz) ? tz : undefined;
}
