/**
 * 站内触达的投放设置写成人话（计划 2026-11-22-ptengine-native Task 29：确认卡上的形式、人群、页面、何时出现、频次、设备、排期；Task 30 的「这条会这样投放」可复用）。
 * 纯函数、按语言翻译（服务端写卡时按看卡的人的语言；界面直接调也行）。页面名 / 地址、人群名由调用方查好传进来。
 */
import { msg, translate, type Locale } from "../i18n/index.ts";
import type { OnsiteForm } from "./schema.ts";
import type { OnsiteCondition, OnsiteRules } from "./rules.ts";

const L = {
  popupCenter: msg("弹窗 · 居中"),
  popupCorner: msg("弹窗 · 右下角"),
  stickyTop: msg("悬浮条 · 顶部"),
  stickyBottom: msg("悬浮条 · 底部"),
  now: msg("进入页面立即出现"),
  delay: msg("进入页面 {n} 秒后"),
  scroll: msg("滚动到页面的 {n}%"),
  exitPc: msg("想离开时（只在电脑上）"),
  exitMobile: msg("停留 {n} 秒后（手机判断不了想离开）"),
  exitAll: msg("想离开时；手机上停留 {n} 秒后"),
  idle: msg("{n} 秒没有操作"),
  blockIdle: msg("看完「{block}」{n} 秒没点"),
  formIdle: msg("开始填表 {n} 秒没提交"),
  click: msg("点了「{element}」"),
  perVisit: msg("每次访问最多 1 次"),
  perVisitor: msg("每位访客只看到 1 次"),
  everyView: msg("每次打开页面都出现"),
  stopClosed: msg("关过"),
  stopClicked: msg("点过按钮"),
  stopSubmitted: msg("提交过表单"),
  stopTail: msg("{what}后不再出现"),
  sep: msg("onsite-list::、"),
  devAll: msg("电脑和手机"),
  devPc: msg("只在电脑上"),
  devMobile: msg("只在手机上"),
  schedNow: msg("现在开始，一直投放"),
  schedNowEnd: msg("现在开始，到 {end} 结束"),
  schedStart: msg("{start} 开始，一直投放"),
  schedStartEnd: msg("{start} 开始，到 {end} 结束"),
  tz: msg("（档案时区 {tz}）"),
  pageKumi: msg("{name}（{url}）"),
  pageKumiNoUrl: msg("{name}（还没发布到域名上）"),
  equals: msg("地址等于 {value}"),
  contains: msg("地址包含 {value}"),
  startsWith: msg("地址开头是 {value}"),
  exclude: msg("不含：{list}"),
  all: msg("全部访客"),
  persona: msg("画像「{persona}」· {segment}"),
  personaNone: msg("画像「{persona}」（还没选人群）"),
  condition: msg("条件人群：{list}"),
  cVisitorNew: msg("新访客"),
  cVisitorReturning: msg("回访"),
  cSource: msg("来源{op}{values}"),
  cUtm: msg("{field}{op}{values}"),
  cLanding: msg("着陆页{op}{values}"),
  cDevice: msg("设备是{values}"),
  cCountry: msg("国家 / 地区{op}{values}"),
  opIs: msg("onsite-op::是"),
  opIsNot: msg("onsite-op::不是"),
  opContains: msg("onsite-op::包含"),
  opNotContains: msg("onsite-op::不含"),
  opStartsWith: msg("onsite-op::开头是"),
  sAd: msg("广告"),
  sReferral: msg("外部链接"),
  sSearch: msg("搜索"),
  sSocial: msg("社交媒体"),
  sAiSearch: msg("AI 搜索"),
  sDirect: msg("直接访问"),
  dPc: msg("onsite-device::电脑"),
  dMobile: msg("onsite-device::手机"),
  dTablet: msg("onsite-device::平板"),
  noteMobileDwell: msg("手机判断不了「想离开」，手机上换成停留 {n} 秒后出现"),
  notePcDwell: msg("投到电脑和手机时，电脑上停留 {n} 秒也会出现（取先到的）"),
};

const tr = (ui: Locale, s: string, p?: Record<string, string | number>) => translate(ui, s, p);

export function formLabel(ui: Locale, form: OnsiteForm, placement: string): string {
  if (form === "sticky_bar") return tr(ui, placement === "bottom" ? L.stickyBottom : L.stickyTop);
  return tr(ui, placement === "bottom_right" ? L.popupCorner : L.popupCenter);
}

/** 何时出现；页面事件里的区块 / 元素名由调用方给（找不到时用 id） */
export function startText(ui: Locale, r: Pick<OnsiteRules, "start" | "device">, names: Record<string, string> = {}): string {
  const s = r.start;
  switch (s.kind) {
    case "delay":
      return s.seconds === 0 ? tr(ui, L.now) : tr(ui, L.delay, { n: s.seconds });
    case "scroll":
      return tr(ui, L.scroll, { n: s.percent });
    case "idle":
      return tr(ui, L.idle, { n: s.seconds });
    case "exit_intent":
      return r.device === "pc" ? tr(ui, L.exitPc) : r.device === "mobile" ? tr(ui, L.exitMobile, { n: s.mobileSeconds }) : tr(ui, L.exitAll, { n: s.mobileSeconds });
    case "page_event": {
      const e = s.event;
      if (e.type === "block_idle") return tr(ui, L.blockIdle, { block: names[e.blockId] ?? e.blockId, n: e.seconds });
      if (e.type === "form_idle") return tr(ui, L.formIdle, { n: e.seconds });
      return tr(ui, L.click, { element: names[e.elementId] ?? e.elementId });
    }
  }
}

export function frequencyText(ui: Locale, r: Pick<OnsiteRules, "frequency" | "stop">): string {
  const f = tr(ui, r.frequency === "per_visitor" ? L.perVisitor : r.frequency === "every_view" ? L.everyView : L.perVisit);
  const stops = ([[r.stop.closed, L.stopClosed], [r.stop.clicked, L.stopClicked], [r.stop.submitted, L.stopSubmitted]] as [boolean, string][]).filter(([on]) => on).map(([, x]) => tr(ui, x));
  return stops.length ? `${f} · ${tr(ui, L.stopTail, { what: stops.join(tr(ui, L.sep)) })}` : f;
}

export function deviceText(ui: Locale, device: OnsiteRules["device"]): string {
  return tr(ui, device === "pc" ? L.devPc : device === "mobile" ? L.devMobile : L.devAll);
}

/** 排期：本地时间按 YYYY-MM-DD HH:mm 写，后面注明档案时区 */
export function scheduleText(ui: Locale, r: Pick<OnsiteRules, "schedule">, timeZone: string): string {
  const fmt = (v: string) => v.replace("T", " ");
  const { start, end } = r.schedule;
  const main = start ? (end ? tr(ui, L.schedStartEnd, { start: fmt(start), end: fmt(end) }) : tr(ui, L.schedStart, { start: fmt(start) })) : end ? tr(ui, L.schedNowEnd, { end: fmt(end) }) : tr(ui, L.schedNow);
  return start || end ? `${main}${tr(ui, L.tz, { tz: timeZone })}` : main;
}

/** 页面（逐条）：Kumi 页写页面名 + 现在的地址；客户站写匹配方式；排除写在最后一条 */
export function pageLines(ui: Locale, r: Pick<OnsiteRules, "pages" | "exclude">, pages: Record<string, { name: string; url: string | null }>): string[] {
  const out = r.pages.map((p) => {
    if (p.kind === "kumi_page") {
      const info = pages[p.pageId];
      const name = info?.name ?? p.pageId;
      return info?.url ? tr(ui, L.pageKumi, { name, url: info.url.replace(/^https?:\/\//, "") }) : tr(ui, L.pageKumiNoUrl, { name });
    }
    return tr(ui, p.match === "contains" ? L.contains : p.match === "starts_with" ? L.startsWith : L.equals, { value: p.value });
  });
  if (r.exclude.length) out.push(tr(ui, L.exclude, { list: r.exclude.join(tr(ui, L.sep)) }));
  return out;
}

function conditionText(ui: Locale, c: OnsiteCondition): string {
  const sep = tr(ui, L.sep);
  const op = (o: string) => tr(ui, o === "is_not" ? L.opIsNot : o === "contains" ? L.opContains : o === "not_contains" ? L.opNotContains : o === "starts_with" ? L.opStartsWith : L.opIs);
  const SRC: Record<string, string> = { ad: L.sAd, referral: L.sReferral, search: L.sSearch, social: L.sSocial, ai_search: L.sAiSearch, direct: L.sDirect };
  const DEV: Record<string, string> = { pc: L.dPc, mobile: L.dMobile, tablet: L.dTablet };
  switch (c.field) {
    case "visitor":
      return tr(ui, c.is === "new" ? L.cVisitorNew : L.cVisitorReturning);
    case "source":
      return tr(ui, L.cSource, { op: op(c.op), values: c.values.map((v) => tr(ui, SRC[v]!)).join(sep) });
    case "utm_source":
    case "utm_medium":
    case "utm_campaign":
      return tr(ui, L.cUtm, { field: c.field, op: op(c.op), values: c.values.join(sep) });
    case "landing_page":
      return tr(ui, L.cLanding, { op: op(c.op), values: c.values.join(sep) });
    case "device":
      return tr(ui, L.cDevice, { values: c.values.map((v) => tr(ui, DEV[v]!)).join(sep) });
    case "country":
      return tr(ui, L.cCountry, { op: op(c.op), values: c.values.join(sep) });
  }
}

/** 条件人群的几条条件（列表、选人群时显示，不带「条件人群：」前缀） */
export function conditionsText(ui: Locale, conditions: OnsiteCondition[]): string {
  return conditions.map((c) => conditionText(ui, c)).join(tr(ui, L.sep));
}

/** 人群：segmentName = 本体人群对象的名字（画像关联的人群同样）；规模本体里还没有对应指标，不写数字 */
export function audienceText(ui: Locale, a: { source: string; persona?: { name: string }; conditions?: OnsiteCondition[] }, segmentName: string | null): string {
  if (a.source === "segment") return segmentName ?? "—";
  if (a.source === "persona") return segmentName ? tr(ui, L.persona, { persona: a.persona?.name ?? "", segment: segmentName }) : tr(ui, L.personaNone, { persona: a.persona?.name ?? "" });
  if (a.source === "condition") return tr(ui, L.condition, { list: (a.conditions ?? []).map((c) => conditionText(ui, c)).join(tr(ui, L.sep)) });
  return tr(ui, L.all);
}

/** 翻译时做的替换（shared/onsite/rules.ts engageTargeting 的 notes）→ 卡上一句话 */
export function noteText(ui: Locale, note: string, r: Pick<OnsiteRules, "start">): string {
  const n = r.start.kind === "exit_intent" ? r.start.mobileSeconds : 0;
  if (note === "exit_intent_mobile_dwell") return tr(ui, L.noteMobileDwell, { n });
  if (note === "exit_intent_pc_dwell") return tr(ui, L.notePcDwell, { n });
  return note;
}
