/**
 * 并集编译（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 21）：页面挂着进入发布的 A/B 测试（发布中 / 测试中 / 推全中）时，
 * 发到客户域名的原版成品要能承载版本 B——Ptengine SDK 在访客浏览器里把版本 B 的区块（Kumi 成品的 outerHTML）换进页面，
 * 这些区块用到的 class 的 CSS、组件的样式与脚本、图片文件都得已经在原版成品里。
 *
 * 做法：原版成品（这一版存下的 compiled，逐字不动）里 exportDocument 追加在 <head> 末尾的那段 <style>（与组件 <script>）换成
 * 「原版源 + 版本 B 的区块」一起编译出来的同一段（同一次 Tailwind 编译：只追加第二份样式表会打乱工具类的先后，原版的 px-2 会被版本 B 那份里的 p-4 盖掉）。
 * 正文、SEO、追踪代码、信标都不变；图片文件把版本 B 引用的也带上；用到动效时（原版或版本 B 任一）注入动效样式与运行时，运行时同样补看后插进来的元素。
 * 草稿阶段不并集（照单版部署，版本 B 的问题不影响原版发布，测试侧 GET /ab-tests/:id/changes 给出版本 B 的问题）；进入发布之后版本 B 的阻止项
 * 以专门的错误 409 abtest_variant_blocked 阻止部署（server/landing-pages/publish.ts），说明是版本 B 的问题。
 * 版本 B 的外壳取这一版的源（composeVariant）：对照组是线上这一版，版本 B 的区块套同一个 <head> 才和访客看到的一致。
 * 没有测试时不走这里，产物与原来逐字节一致（tests/abtests-diff.test.ts「no ab test compiles byte-identical」）。
 * 信标白名单（server/landing-pages/beacon.ts）同样并上版本 B 的埋点名与表单（unionTrackKeys）。
 * 组件脚本（core 的 exportDocument：每种组件一段 IIFE，页面就绪时扫一遍 [data-pt-component=…]、按元素上的标记只初始化一次）在 SDK 稍后才把版本 B 的区块换进来时
 * 已经扫过了——所以样式段后面再跟一小段：页面加载后 4 分钟内（覆盖 SDK 的重试窗口）有带 data-pt-component 的元素插进来，就把组件脚本克隆成新的 <script> 再插一次
 * （同一元素不会重复初始化；不用 eval）。
 */
import { repo } from "../db/data-source.ts";
import { In } from "typeorm";
import { AbTests } from "../db/entities.ts";
import { log } from "../log";
import { AB_TEST_LIVE } from "../../shared/abtests/schema.ts";
import type { Context } from "../store";
import type { LandingPageIssue } from "../../shared/landing-pages/api.ts";
import { core } from "../landing-pages/core.ts";
import { composeVariant, variantStored } from "./variant.ts";

/** 成品里 exportDocument 追加在 </head> 前的那一段：最后一个不带属性的 <style> 起到 </head>（组件脚本紧跟在它后面）；没有时 null */
export function exportTail(document: string): { at: number; end: number } | null {
  // i18n-ignore：结构 · </head> 结束标签（与语言无关；没有 head 的成品不做并集）
  const end = document.search(/<\/head>/i);
  if (end < 0) return null;
  const at = document.lastIndexOf("<style>", end);
  return at < 0 ? null : { at, end };
}

/**
 * 组件脚本的补扫（紧跟在组件 <script> 后面，读它的原文）：有带 data-pt-component 的元素插进页面（SDK 把版本 B 的区块换进来）时再跑一遍。
 * 各组件脚本按元素上的标记只初始化一次（root.__pt_<类型>），重跑不会重复。4 分钟后停（SDK 的 inline 重试约 3 分 20 秒）。
 */
export const COMPONENT_RESCAN =
  `(function(){var s=document.currentScript&&document.currentScript.previousElementSibling;if(!s||s.tagName!=="SCRIPT"||!window.MutationObserver)return;var code=s.textContent,t=0;` +
  `var o=new MutationObserver(function(m){for(var i=0;i<m.length;i++)for(var j=0;j<m[i].addedNodes.length;j++){var n=m[i].addedNodes[j];` +
  `if(n.nodeType===1&&(n.matches("[data-pt-component]")||n.querySelector("[data-pt-component]"))){clearTimeout(t);t=setTimeout(function(){var c=document.createElement("script");c.textContent=code;(document.head||document.documentElement).appendChild(c)},0);return}}});` +
  `o.observe(document.documentElement,{childList:true,subtree:true});setTimeout(function(){o.disconnect()},240000)})();`;

/** 把原版成品的样式 / 组件脚本段换成并集编译出来的那段（有组件脚本时后面跟上补扫） */
export function spliceTail(original: string, union: string): string | null {
  const a = exportTail(original);
  const b = exportTail(union);
  if (!a || !b) return null;
  const tail = union.slice(b.at, b.end);
  const rescan = /<\/script>\s*$/.test(tail) ? `<script>${COMPONENT_RESCAN}</script>` : "";
  return original.slice(0, a.at) + tail + rescan + original.slice(a.end);
}

/** 原版源 + 版本 B 的区块（只用来收齐 class / 组件，产物只取样式段） */
export function unionSourceOf(versionSource: string, variantBody: string): string {
  const o = core.parse(versionSource);
  const v = core.parse(variantBody);
  for (const n of Array.from(v.body.childNodes)) o.body.append(o.importNode(n, true));
  return core.serialize(o);
}

/** 并集编译给发布用的几样：换好样式段的原版成品、版本 B 的成品（图片文件从它收、动效从它判）、版本 B 的阻止项（非空时不部署） */
export type UnionParts = { testId: string; document: string; variantDocument: string; variantSource: string; issues: LandingPageIssue[] };

/** 这一页进入发布的测试（发布中 / 测试中 / 推全中）；草稿不算 */
export async function liveTestOf(workspaceId: string, pageId: string) {
  return repo(AbTests).findOneBy({ workspaceId, activePageId: pageId, status: In([...AB_TEST_LIVE]) });
}

/**
 * 这一页现在要不要并集编译、编出来是什么：没有进入发布的测试 → null（照单版发布）。
 * versionSource / versionDocument / version：要部署的这一版的源、存下的成品与版本号（推全写成的那一版不并集）。编译按 ctx 的可见性取组件（与发布同一套）。
 */
export async function unionPartsFor(ctx: Context, pageId: string, versionSource: string, versionDocument: string, version: number): Promise<UnionParts | null> {
  const t = await liveTestOf(ctx.workspaceId, pageId);
  if (!t || !versionDocument) return null;
  // 推全写成的那一版（版本 B 已经在源里）：按单版部署，带去重样式（server/abtests/promote.ts promoteDedupStyle），不再并集
  if (t.status === "promoting" && t.promotedVersion != null && t.promotedVersion === version) return null;
  const stored = await variantStored(t);
  const variantSource = composeVariant(versionSource, stored);
  const { compileFor, mediaShasOf, pageIssues } = await import("../landing-pages/compile.ts");
  const u = await compileFor(ctx, unionSourceOf(versionSource, stored));
  const v = await compileFor(ctx, variantSource);
  const failed = (reason: string): LandingPageIssue => ({ rule: "COMPILE_FAILED", params: { reason: `abtest_variant:${reason}`.slice(0, 200) }, blocking: true, severity: "error" });
  const issues: LandingPageIssue[] = [
    ...v.issues.filter((i) => i.blocking),
    ...pageIssues(variantSource, await mediaShasOf(ctx.workspaceId, pageId)).filter((i) => i.blocking),
  ];
  const document = u.document && v.document ? spliceTail(versionDocument, u.document) : null;
  if (!document) issues.push(failed(u.document && v.document ? "tail" : "compile"));
  return { testId: t.id, document: document ?? "", variantDocument: v.document, variantSource, issues };
}

/**
 * 信标白名单要并上的版本 B 埋点名与表单公开码（这一页没有进入发布的测试时 null）。只在信标白名单缓存没命中时调（beacon.ts allowedKeys，按页面 + 版本缓存 1 分钟）；
 * 读不到版本 B 时记日志、只收线上那一版的（不让信标请求失败）。
 */
export async function unionTrackKeys(pageId: string): Promise<{ click: string[]; submit: string[] } | null> {
  try {
    const t = await repo(AbTests).findOneBy({ activePageId: pageId, status: In([...AB_TEST_LIVE]) });
    if (!t) return null;
    const { trackKeysOf } = await import("../landing-pages/service.ts");
    return await trackKeysOf(t.workspaceId, await variantStored(t));
  } catch (e) {
    log.warn("[abtests] 信标白名单没能并上版本 B 的埋点（这一分钟只收线上那一版的）", { pageId, err: e instanceof Error ? e.message : String(e) });
    return null;
  }
}
