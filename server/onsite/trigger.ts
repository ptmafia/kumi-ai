/**
 * Kumi 页主动触发站内触达（计划 2026-11-22-ptengine-native Task 29；设计 §9.9「页面主动触发」）。
 * 出现时机选「页面里发生某件事」的站内触达，Ptengine 侧是 JS 触发（trigger.start = [ShownByJs]，套餐要含 useCampaignJSTrigger）：
 * SDK 对弹窗 / 悬浮条按体验记录 id 监听（ptengine-sdk src/modules/experience/validator/validator.ts:157-170 ShownByJs：POPUP / STICKY_BAR 用 engageId），
 * 页面里调 ptengine.showPopup(<记录 id>)（src/modules/ptengine.ts:286-290）就弹出。
 *
 * 这里给发到客户域名的 Kumi 页编一小段脚本（server/landing-pages/publish.ts edgePage 注入在 </body> 前）：
 *   block_idle  看完某块 N 秒没点：这一块露出一半以上连续 N 秒、期间没点过它里面的东西 → 弹出；
 *   form_idle   开始填表 N 秒没提交：第一次聚焦到页面上的 Kumi 表单开始计时，N 秒内没收到 kumi_form_submit → 弹出。
 *               Kumi 页上的表单是 embed.js 挂的跨源 iframe：点进 iframe 时宿主页上没有 focusin（Chrome 只给宿主 window 一个 blur），
 *               所以同时听 window blur，下一拍看 document.activeElement 是不是 .kumi-form-embed 里的 iframe（Task 33 真实浏览器走查发现只听 focusin 永远不触发）；
 *               focusin 留着给不在 iframe 里的表单；
 *   click       点了某个按钮（data-pt-id）→ 弹出。
 * 每条每次打开页面最多触发一次（之后不再出现由 Ptengine 的频次与收起条件管）；SDK 还没加载好时每 200ms 再试，最多 10 秒。
 * 只在这条投放中（已排期 / 投放中 / 更新投放中，记录 id 已有）时注入，按上一次生效的那一份（publishedSpec：确认了还没生效的更新、放弃了的更新都不影响页面）；
 * 停止后再部署时不再有（发布编排的 redeploy 一步，server/onsite/publish.ts）。
 * 没有这样的站内触达时返回 null：页面产物与原来逐字节一致。
 */
import { In } from "typeorm";
import { repo } from "../db/data-source.ts";
import { OnsiteMessages } from "../db/entities.ts";
import type { OnsitePageEvent } from "../../shared/onsite/rules.ts";
import { parsePublished } from "./publish.ts";

/** 注入脚本时算「在投放」的状态（发布中还没对访客生效；停止后不带） */
const TRIGGER_LIVE = ["scheduled", "live", "updating"];
// i18n-ignore：结构 · Ptengine 记录 uuid 与 data-pt-id 的字符集（与语言无关）；不合格的不进脚本
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// i18n-ignore：同上
const PT_ID = /^[A-Za-z0-9_-]{1,128}$/;

export type PageTrigger = { id: string; event: OnsitePageEvent };

/** 这一页上投放中的「页面事件」站内触达（按记录 id 排好，产物稳定） */
export async function pageTriggers(workspaceId: string, pageId: string): Promise<PageTrigger[]> {
  const rows = await repo(OnsiteMessages).find({ where: { workspaceId, status: In(TRIGGER_LIVE) }, select: { id: true, engageId: true, publishedSpec: true } });
  const out: PageTrigger[] = [];
  for (const r of rows) {
    const ps = parsePublished(r.publishedSpec);
    if (!r.engageId || !UUID.test(r.engageId) || !ps?.eventPages.includes(pageId)) continue;
    if (ps.rules.start.kind !== "page_event") continue;
    const e = ps.rules.start.event;
    if ((e.type === "block_idle" && !PT_ID.test(e.blockId)) || (e.type === "click" && !PT_ID.test(e.elementId))) continue;
    out.push({ id: r.engageId, event: e });
  }
  return out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** 运行时（不含配置）：配置 C = [{ i: 记录 id, t: 类型, b / e: data-pt-id, s: 秒 }] */
const RUNTIME =
  "var w=window,d=document;" +
  "function show(id){var n=0;(function go(){var p=w.ptengine;if(p&&typeof p.showPopup==='function'){p.showPopup(id);return}if(++n<50)setTimeout(go,200)})()}" +
  "function sel(id){return '[data-pt-id=\"'+id+'\"]'}" +
  // 点击、开始填表挂在 document 上，脚本一执行就生效；看某块要等这一块在 DOM 里
  "C.forEach(function(c){var done=false;function fire(){if(done)return;done=true;show(c.i)}" +
  "if(c.t==='click'){d.addEventListener('click',function(ev){var t=ev.target;if(t&&t.closest&&t.closest(sel(c.e)))fire()},true);return}" +
  "if(c.t==='form_idle'){var tm=null;var start=function(t){if(done||tm!==null||!t||!t.closest||!t.closest('.kumi-form-embed'))return;tm=setTimeout(fire,c.s*1000)};" +
  "d.addEventListener('focusin',function(ev){start(ev.target)},true);w.addEventListener('blur',function(){setTimeout(function(){var a=d.activeElement;if(a&&a.tagName==='IFRAME')start(a)},0)});" +
  "w.addEventListener('kumi_form_submit',function(){if(tm!==null)clearTimeout(tm);done=true});return}" +
  "if(c.t==='block_idle'){var watch=function(){var el=d.querySelector(sel(c.b));if(!el||!w.IntersectionObserver)return;var bt=null;" +
  "el.addEventListener('click',function(){done=true;if(bt!==null)clearTimeout(bt)},true);" +
  "new IntersectionObserver(function(es){es.forEach(function(x){if(x.isIntersecting&&x.intersectionRatio>=0.5){if(bt===null&&!done)bt=setTimeout(fire,c.s*1000)}else if(bt!==null){clearTimeout(bt);bt=null}})},{threshold:[0,0.5,1]}).observe(el)};" +
  "if(d.readyState==='loading')d.addEventListener('DOMContentLoaded',watch);else watch()}});";

/** 这一页要注入的脚本（没有页面事件触达时 null） */
export async function pageTriggerScript(workspaceId: string, pageId: string): Promise<string | null> {
  return triggerScript(await pageTriggers(workspaceId, pageId));
}

/** 按这几条编脚本（纯函数；测试在 jsdom 里直接跑它） */
export function triggerScript(list: PageTrigger[]): string | null {
  if (!list.length) return null;
  const cfg = list.map((x) => (x.event.type === "click" ? { i: x.id, t: "click", e: x.event.elementId } : x.event.type === "form_idle" ? { i: x.id, t: "form_idle", s: x.event.seconds } : { i: x.id, t: "block_idle", b: x.event.blockId, s: x.event.seconds }));
  // 配置里只有 uuid、data-pt-id 字符集与数字；JSON 再转义 <，不可能提前结束 <script>
  const json = JSON.stringify(cfg).replace(/</g, "\\u003c");
  return `<script data-kumi-onsite-trigger>(function(){var C=${json};${RUNTIME}})();</script>`;
}
