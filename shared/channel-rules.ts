// 渠道规则（docs/superpowers/specs/2026-10-08-interactive-ui-design.md §3.4.3）：卡片与写操作的预览共用。
// 超出是提示（warn），卡片上、确认卡上标出来，不阻止展示或执行；Google 广告的条数是硬性规则，在卡片结构里校验。
// 以后加渠道 = 加一个组件 + 这里加一组规则。
import type { ChannelWarning } from "./cards/types.ts";

/**
 * Google 广告的计数宽度：中日韩文字、全角字符按 2 计（与 Google Ads 编辑器一致），其余按 1。
 * 半角片假名（U+FF61–U+FF9F）按 1。
 */
export function googleWidth(s: string): number {
  let n = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    const wide =
      (c >= 0x1100 && c <= 0x115f) || // 谚文字母
      (c >= 0x2e80 && c <= 0x303e) || // 中日韩部首、标点
      (c >= 0x3041 && c <= 0x33ff) || // 平假名、片假名、注音、兼容字符
      (c >= 0x3400 && c <= 0x4dbf) ||
      (c >= 0x4e00 && c <= 0x9fff) ||
      (c >= 0xa960 && c <= 0xa97f) ||
      (c >= 0xac00 && c <= 0xd7a3) || // 谚文音节
      (c >= 0xf900 && c <= 0xfaff) ||
      (c >= 0xfe30 && c <= 0xfe4f) ||
      (c >= 0xff00 && c <= 0xff60) || // 全角 ASCII 与标点
      (c >= 0xffe0 && c <= 0xffe6) ||
      (c >= 0x20000 && c <= 0x3fffd);
    n += wide ? 2 : 1;
  }
  return n;
}

const chars = (s: string) => [...s].length;

/**
 * 退订链接按结构认（语言无关设计 3.2，审计 #109）：不看链接文字是哪种语言（「Darse de baja」「Abmelden」「수신거부」都一样），只看
 * - 发送平台的退订占位符：{{unsubscribe_url}}、*|UNSUB|*、<%asm_group_unsubscribe_raw_url%>、[unsubscribe]、List-Unsubscribe；
 * - 链接地址：<a href> 或纯文本里的 http(s) 地址，地址里带 unsub / opt-out（地址是结构，不是给人看的文字）。
 * 邮件卡片声明了 unsubscribeUrl 时直接算有（见 channelWarnings）。
 */
// i18n-ignore：发送平台的退订占位符与链接地址里的路径（结构：没命中只多一条「没有退订链接」的提示，模型可声明 unsubscribeUrl）
const UNSUB_TOKEN = /\{\{\s*[^}]*unsub[^}]*\}\}|\*\|UNSUB\|\*|<%\s*asm_[a-z_]*unsubscribe[a-z_]*\s*%>|\[unsubscribe\]|list-unsubscribe/i;
// i18n-ignore：同上（结构）。没命中的后果同上
const UNSUB_URL = /unsub|opt-?out/i;
const HREF = /<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
const URL_IN_TEXT = /\b(?:https?:\/\/|mailto:)[^\s<>"')]+/gi;
export function hasUnsubscribe(s: string | undefined): boolean {
  if (!s) return false;
  if (UNSUB_TOKEN.test(s)) return true;
  for (const m of s.matchAll(HREF)) if (UNSUB_URL.test(m[1] ?? m[2] ?? m[3] ?? "")) return true;
  for (const m of s.matchAll(URL_IN_TEXT)) if (UNSUB_URL.test(m[0])) return true;
  return false;
}

const str = (v: unknown) => (typeof v === "string" ? v : "");

/** 组件数据 → 渠道提示。不是渠道组件时返回空 */
export function channelWarnings(component: string, data: Record<string, unknown>): ChannelWarning[] {
  const out: ChannelWarning[] = [];
  const over = (path: string, rule: ChannelWarning["rule"], max: number, actual: number) => {
    if (actual > max) out.push({ path, rule, max, actual });
  };
  if (component === "google_ad") {
    const list = (v: unknown) => (Array.isArray(v) ? v.map(str) : []);
    list(data.headlines).forEach((h, i) => over(`headlines/${i}`, "google_headline_length", 30, googleWidth(h)));
    list(data.descriptions).forEach((d, i) => over(`descriptions/${i}`, "google_description_length", 90, googleWidth(d)));
    for (const p of ["path1", "path2"]) if (str(data[p])) over(p, "google_path_length", 15, googleWidth(str(data[p])));
  } else if (component === "meta_ad") {
    over("primaryText", "meta_primary_text_length", 125, chars(str(data.primaryText)));
    if (str(data.headline)) over("headline", "meta_headline_length", 40, chars(str(data.headline)));
    if (str(data.description)) over("description", "meta_description_length", 30, chars(str(data.description)));
  } else if (component === "email") {
    over("subject", "email_subject_length", 60, chars(str(data.subject)));
    if (str(data.preheader)) over("preheader", "email_preheader_length", 90, chars(str(data.preheader)));
    if (!str(data.unsubscribeUrl).trim() && !hasUnsubscribe(str(data.html)) && !hasUnsubscribe(str(data.text))) out.push({ path: str(data.html) ? "html" : "text", rule: "email_unsubscribe_missing" });
  }
  return out;
}

/** 给模型看的一句话（中文，show_card 的结果里用） */
export function warningText(w: ChannelWarning): string {
  // i18n-ignore：给模型看的说明，不是界面文案
  if (w.rule === "email_unsubscribe_missing") return "No unsubscribe link found in the email (an <a href> to the unsubscribe page, or the sending platform's placeholder such as {{unsubscribe_url}}); if it has one, declare it in data.unsubscribeUrl";
  // i18n-ignore：同上
  return `${w.path} 超出建议长度（${w.actual}/${w.max}）`;
}
