/**
 * 落地页成品（设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §8「发布」、§14-2）：一律在服务端用 core 的 exportDocument + jsdom 编译，
 * Agent 不开编辑器也能发布。步骤照 frontend-base 的 compileVersion.ts：parse → normalize → validate（同编辑器的口径：已知组件、class 能否编译）→ exportDocument。
 *
 * - compileSource：源 → 单文件成品（document，图片仍是 Kumi 同源地址，不含信标）+ core 的校验条目。版本表 compiled 存的就是它。
 *   顶层区块带 data-pt-block="<块 id>"（blocks.ts：从 <body> 穿过普通包裹层；Ptengine 区块配置的选择器），成品比不标记时只多这一个属性；blocks 是这些区块（存版本时进区块清单）。
 *   引用的组件（components.ts）按调用者可见、现在的内容展开进成品；缺的组件、没发布的 Kumi 表单阻止发布。compileFor = 按 ctx 取好组件再编译。
 * - finalizeHtml：成品 → 对外的 index.html（缺 alt 的图片用图片资产的替代文字补上、图片改成相对路径 img/<sha>.<ext>，</head> 前注入数据信标）。只在发布产物里，不进源。
 * - pageIssues：Kumi 自己的检查——源里引用的图片在媒体库里找不到（阻止发布）、外链图片没能存进 Kumi（提醒）。
 * - compilePage：以上合起来，外加 files（/index.html 与 /img/*），边缘发布、Kumi 托管、ZIP 都用它。给了 code（代码标签，code.ts）就注入，预览不给。
 * 阻止项 = core 的 PUBLISH_BLOCKING_RULES（逐条 blocking）+ MEDIA_MISSING + COMPILE_FAILED。
 */
import { getBlobText } from "../blobs/store.ts";
import { COMPILER_VERSION, compile as twCompile, themeOf } from "@ptengine/lp-editor-core";
import { repo } from "../db/data-source.ts";
import { LandingPages, LandingPageVersions, ModuleRevisions } from "../db/entities.ts";
import { readStoredBytes } from "../engine/assets.ts";
import { publicBaseUrl } from "../oauth.ts";
import type { Context } from "../store";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { fillImageAlts, imageRefsIn, rewriteImagesForPublish } from "../../shared/images.ts";
import { altsOf, referencedShas, syncReferences } from "../images/service.ts";
import type { LandingPageCheck, LandingPageIssue } from "../../shared/landing-pages/api.ts";
import { core, requireGolden } from "./core.ts";
import { componentDeps, componentIssues, prepareForms, type ComponentDeps } from "./components.ts";
import { ICON_FILES, injectSeo, type IconFiles } from "./seo.ts";
import type { SeoSnapshot } from "../../shared/landing-pages/seo.ts";
import { fontFileRefsIn, rewriteFontsForPublish, type PublishedFont } from "../../shared/fonts/files.ts";
import { injectCode, type CodeParts } from "../../shared/landing-pages/code.ts";
import { markExported, type BlockMark } from "./blocks.ts";
import type { UnionParts } from "../abtests/union.ts";

export { COMPILER_VERSION };

/** blocks：成品里加了 data-pt-block 的顶层区块（server/landing-pages/blocks.ts；拼不出成品时为空） */
export type CompiledSource = { document: string; issues: LandingPageIssue[]; blocks: BlockMark[] };

const plainIssue = (i: { rule: string; ptId?: string; params?: Readonly<Record<string, string | number>>; blocking: boolean; severity: "error" | "warning" }): LandingPageIssue => ({
  rule: i.rule,
  ...(i.ptId ? { ptId: i.ptId } : {}),
  ...(i.params ? { params: { ...i.params } } : {}),
  blocking: i.blocking,
  severity: i.severity,
});

/** 源 → 成品 + 校验条目。不是 v4 格式、或拼不出成品时 document 为空串、带一条阻止发布的 COMPILE_FAILED */
export async function compileSource(source: string, deps: ComponentDeps): Promise<CompiledSource> {
  await requireGolden();
  const doc = core.parse(source);
  if (core.validate(doc).issues.some((i) => i.rule === "FORMAT_MISSING")) return { document: "", issues: [{ rule: "COMPILE_FAILED", params: { reason: "FORMAT_MISSING" }, blocking: true, severity: "error" }], blocks: [] };
  core.normalize(doc);
  const answers = await core.compile.canCompile([...core.collectClasses(doc)], themeOf(doc));
  const comp = componentIssues(doc, deps);
  const issues = [
    // 缺的库组件由 componentIssues 报成 COMPONENT_MISSING（阻止发布）
    ...core.validate(doc, { knownComponentsOnly: true, canCompileClass: (c) => answers.get(c) === true, components: { catalog: deps.catalog } }).issues.filter((i) => !(i.rule === "COMPONENT_UNKNOWN" && i.params?.component === "lib")).map(plainIssue),
    ...comp,
  ];
  if (comp.some((i) => i.rule === "COMPONENT_MISSING")) return { document: "", issues, blocks: [] };
  prepareForms(doc, deps.forms);
  try {
    const out = await core.exportDocument(doc, { components: { catalog: deps.catalog } });
    // 顶层区块加 data-pt-block（按成品的计算样式穿过普通包裹层，blocks.ts；成品除这个属性外逐字不变）
    const marked = await markExported(out.document, doc);
    return { document: marked.document, issues, blocks: marked.blocks };
  } catch (e) {
    const reason = (e as { code?: unknown })?.code ?? (e instanceof Error ? e.message : String(e));
    return { document: "", issues: [...issues, { rule: "COMPILE_FAILED", params: { reason: String(reason).slice(0, 200) }, blocking: true, severity: "error" }], blocks: [] };
  }
}

/**
 * 站内触达的弹窗 / 悬浮条（计划 2026-11-22-ptengine-native Task 27）：同一条编译链，源是片段型文档（core.wrap 过的三层树）。
 * 校验同落地页（已知组件、class 能否编译、组件依赖），另按片段型宿主开两条——整份只有一个区块（singleSection）、不许视口单位（allowVhUnits: false：
 * 弹窗比视口小，vh 按整个浏览器算会全错）；用了弹窗组件集以外的东西由调用方（server/onsite/envelope.ts）按 shared/onsite/creative.ts 拦。
 * 导出前 unwrap（去掉合成的 section / container 两层），成品不加区块标记；样式是 Tailwind 按用到的 class 现编的子集。
 * html 是导出的整份文档（调用方取 body），css / js 原样给出（调用方查脚本、改写 :root）。
 */
export type CompiledPopup = { html: string; css: string; js: string; issues: LandingPageIssue[] };
export async function compilePopupSource(source: string, deps: ComponentDeps): Promise<CompiledPopup> {
  await requireGolden();
  const failed = (issues: LandingPageIssue[], reason: string): CompiledPopup => ({ html: "", css: "", js: "", issues: [...issues, { rule: "COMPILE_FAILED", params: { reason: reason.slice(0, 200) }, blocking: true, severity: "error" }] });
  const doc = core.parse(source);
  if (core.validate(doc).issues.some((i) => i.rule === "FORMAT_MISSING")) return failed([], "FORMAT_MISSING");
  core.normalize(doc);
  const answers = await core.compile.canCompile([...core.collectClasses(doc)], themeOf(doc));
  const comp = componentIssues(doc, deps);
  const issues = [
    ...core
      .validate(doc, { knownComponentsOnly: true, singleSection: true, allowVhUnits: false, canCompileClass: (c) => answers.get(c) === true, components: { catalog: deps.catalog } })
      .issues.filter((i) => !(i.rule === "COMPONENT_UNKNOWN" && i.params?.component === "lib"))
      .map(plainIssue),
    ...comp,
  ];
  if (comp.some((i) => i.rule === "COMPONENT_MISSING")) return { html: "", css: "", js: "", issues };
  prepareForms(doc, deps.forms);
  try {
    const fragment = core.parse(core.serialize(core.unwrap(doc)));
    const out = await core.exportDocument(fragment, { components: { catalog: deps.catalog } });
    return { html: out.html, css: out.css, js: out.js, issues };
  } catch (e) {
    return failed(issues, String((e as { code?: unknown })?.code ?? (e instanceof Error ? e.message : String(e))));
  }
}

/**
 * 按 ctx 的可见性取好引用的组件，再编译。编译吃 CPU（jsdom + 样式编译）：本节点有 worker 角色（默认 all）时就地编译，
 * 否则交给 worker 节点（server/cluster/heavy.ts，入参是源与取好的组件，结果与就地编译相同）。
 */
export async function compileFor(ctx: Context, source: string): Promise<CompiledSource> {
  const deps = await componentDeps(ctx, source);
  const { heavyHere, runHeavy } = await import("../cluster/heavy.ts");
  if (heavyHere()) return compileSource(source, deps);
  return runHeavy<CompiledSource>("lp_compile", ctx.workspaceId, { source, deps: { catalog: deps.catalog, missing: deps.missing, forms: [...deps.forms] } } satisfies CompileWire);
}

type CompileWire = { source: string; deps: { catalog: ComponentDeps["catalog"]; missing: string[]; forms: [string, string | null][] } };

/** worker 节点上的编译（server/cluster/heavy.ts 的 lp_compile） */
export async function compileWire(i: CompileWire): Promise<CompiledSource> {
  return compileSource(i.source, { catalog: i.deps.catalog, missing: i.deps.missing, forms: new Map(i.deps.forms) });
}

/** 这份页面登记引用的图片 sha（module_media） */
export const mediaShasOf = (workspaceId: string, pageId: string): Promise<Set<string>> => referencedShas(workspaceId, pageId);

/** 这份页面各版本与修订快照里用到的图片 sha（重算引用时不删：托管、回滚、下载 ZIP、撤销 / 恢复要用） */
export async function versionImageShas(workspaceId: string, pageId: string): Promise<Set<string>> {
  const rows = await repo(LandingPageVersions).find({ where: { workspaceId, pageId }, select: { pageId: true, version: true, sourceSha: true, settingsSha: true } });
  const revs = await repo(ModuleRevisions).find({ where: { workspaceId, assetId: pageId }, select: { assetId: true, rev: true, snapshotSha: true } });
  // 内容在对象存储里：同一份内容只读一次（按 sha 去重，读有进程内缓存）。读失败直接抛：syncReferences 接住后这次只登记新引用、
  // 不删旧引用（少算了要保留的图会删掉引用、线上页图片 404）
  // 各版本 SEO 快照里的网站图标、分享图也算（托管与回滚要用）
  const shas = [...new Set([...rows.map((r) => r.sourceSha), ...rows.map((r) => r.settingsSha ?? ""), ...revs.map((r) => r.snapshotSha)].filter(Boolean))];
  const texts = await Promise.all(shas.map((sha) => getBlobText(workspaceId, sha)));
  // 字体文件（同一套 file 资产与引用）也算
  return new Set(texts.flatMap((t) => [...imageRefsIn(t).map((x) => x.sha), ...fontFileRefsIn(t).map((x) => x.sha)]));
}

/**
 * 按源重算这份页面引用的图片（保存草稿、AI 改动、恢复、存版本、改 SEO 与分享设置时）：源里的图，加上设置里的网站图标、分享图与默认网站图标（设计规范 Logo）
 */
export async function syncPageImages(ctx: Context, pageId: string, source: string): Promise<void> {
  const row = await repo(LandingPages).findOne({ where: { id: pageId, workspaceId: ctx.workspaceId }, select: { id: true, settings: true } });
  let extra = "";
  if (row) {
    const S = await import("./seo.ts");
    const s = S.settingsOf(row);
    extra = S.settingsImageText(s, [s.seo.faviconUrl ? null : await S.designSpecLogoUrl(ctx, row.settings).catch(() => null)]);
    // 这一页没结束的 A/B 测试的版本 B 用到的图片也登记在页面名下（编辑器画布能读、发布时并集编译要带上；server/abtests/variant.ts）
    const variant = await (await import("../abtests/variant.ts")).variantImageText(ctx.workspaceId, pageId);
    if (variant) extra = extra ? `${extra}\n${variant}` : variant;
  }
  return syncReferences(ctx, pageId, extra ? `${source}\n${extra}` : source, { keep: () => versionImageShas(ctx.workspaceId, pageId) });
}

// i18n-ignore：结构 · 图片地址属性里的 https 外链（与语言无关）；没命中就是没有外链图片
const EXTERNAL_IMG = /<(?:img|source|video)\b[^>]*?\s(?:src|srcset|poster)="(https:\/\/[^"]+)"/gi;

/** Kumi 自己的检查：引用的图片找不到（阻止发布）、外链图片（提醒：发布后仍从原地址加载）、字体文件找不到（提醒：线上按回退字体显示） */
export function pageIssues(source: string, have: Set<string>): LandingPageIssue[] {
  const out: LandingPageIssue[] = [];
  for (const r of imageRefsIn(source)) if (!have.has(r.sha)) out.push({ rule: "MEDIA_MISSING", params: { file: `${r.sha}.${r.ext}` }, blocking: true, severity: "error" });
  // 字体文件没登记成这份页面的引用（字体资产彻底删了、或拿不到读权限）：发布时不带它——提醒，不挡发布
  for (const r of fontFileRefsIn(source)) if (!have.has(r.sha)) out.push({ rule: "FONT_FILE_MISSING", params: { file: `${r.sha}.${r.ext}` }, blocking: false, severity: "warning" });
  const seen = new Set<string>();
  for (const m of source.matchAll(EXTERNAL_IMG)) {
    const url = m[1]!.split(/\s+/)[0]!;
    if (seen.has(url)) continue;
    seen.add(url);
    out.push({ rule: "IMAGE_EXTERNAL", params: { url: url.slice(0, 300) }, blocking: false, severity: "warning" });
  }
  return out;
}

export const blockingRules = (issues: LandingPageIssue[]) => [...new Set(issues.filter((i) => i.blocking).map((i) => i.rule))];

const BLOCKER_TEXT: Record<string, string> = {
  PLACEHOLDER_UNRESOLVED: msg("页面里还有未上传的图片占位"),
  INLINE_STYLE: msg("页面里还有写在元素上的内联样式"),
  MEDIA_MISSING: msg("页面里有图片文件找不到了，请重新上传"),
  COMPILE_FAILED: msg("页面没能生成成品，请在编辑器里检查页面结构"),
  COMPONENT_MISSING: msg("页面用到的组件找不到了（已删除或你没有权限）"),
  FORM_NOT_PUBLISHED: msg("表单还没发布"),
  SEO_TITLE_MISSING: msg("页面标题没填（在「SEO 与分享」里填，或发布时填上）"),
};

/** 一条阻止项给人看的说明（按界面语言） */
export function blockerText(ui: Locale, rule: string): string {
  const s = BLOCKER_TEXT[rule];
  return s ? translate(ui, s) : translate(ui, msg("没通过页面检查（{rule}）"), { rule });
}

export function checkOf(rev: number, issues: LandingPageIssue[], ui: Locale): LandingPageCheck {
  const counts = new Map<string, number>();
  for (const i of issues) if (i.blocking) counts.set(i.rule, (counts.get(i.rule) ?? 0) + 1);
  return { rev, issues, blocking: [...counts].map(([rule, count]) => ({ rule, text: blockerText(ui, rule), count })) };
}

// ── 发布产物 ───────────────────────────────────────────────────────────

/**
 * 埋点名：data-pt-track 按编辑器包的契约是 JSON { eventName, properties[] }，取 eventName；老的 / 手写的纯名字原样（去首尾空白）。
 * 信标白名单（service.trackKeysOf）与信标脚本里的同一个口径（脚本里是 try{JSON.parse(a).eventName}catch{a}）。
 */
export function trackName(raw: string | null | undefined): string {
  const v = (raw ?? "").trim();
  if (!v) return "";
  try {
    const p = JSON.parse(v) as { eventName?: unknown };
    if (p && typeof p === "object" && typeof p.eventName === "string") return p.eventName.trim();
  } catch {
    /* 不是 JSON：就是名字本身 */
  }
  return v;
}

/** 数据信标的地址 */
export const beaconUrl = (base: string, pageId: string) => `${base.replace(/\/+$/, "")}/api/public/landing-pages/${encodeURIComponent(pageId)}/events`;

/**
 * 数据信标（只在发布产物里）：打开记一次 view；点到带 data-pt-track 的元素记一次 click（key = 埋点名，取法同 trackName）；
 * 页面里的 Kumi 表单提交了（表单 iframe 发来不带答案的 { __kumiform: 1, type: "submitted", code }，只认页面里 iframe 发的）记一次 submit（key = 表单公开码）。
 * 不听 kumi_form_submit：Kumi 托管页带 CSP sandbox（不透明源），表单不会把带答案的事件发给不知道 origin 的宿主。
 * text/plain 正文、不带凭据：跨域时不触发预检，也不带任何 Cookie。
 *
 * 页面上有 Ptengine 追踪代码（window.ptengine.track，发到绑了档案的客户域名时注入）时，埋点点击同时 ptengine.track(<埋点名>, 属性)：
 * 属性与 Ptengine 落地页运行时（lp-sdk event-tracker）同一口径——data-pt-track 里写死的属性（变量类不解析）、label（元素文字，最多 100 字）、id（data-pt-id），
 * 同一个埋点名在 Kumi 与 Ptengine 里是同一个事件（A/B 测试目标可以绑它，检查点 CP-8）。追踪代码还没加载完就不发（不排队）。
 * 表单提交不在这里发：页面里的表单经 embed.js 在宿主页面上派发 kumi_form_submit（带 form_id / response_id，server/forms/runtime/src/index.ts emitBuiltin），
 * 与表单放在任何外部网站上一致；这里再发一次就重复了。
 */
export function beaconScript(endpoint: string): string {
  const u = JSON.stringify(endpoint).replace(/</g, "\\u003c");
  return (
    `(function(){var u=${u};function s(k,key){try{var b={kind:k};if(key)b.key=String(key).slice(0,128);` +
    `fetch(u,{method:"POST",mode:"cors",credentials:"omit",keepalive:true,headers:{"content-type":"text/plain"},body:JSON.stringify(b)}).catch(function(){})}catch(e){}}` +
    `s("view");document.addEventListener("click",function(e){var t=e.target&&e.target.closest?e.target.closest("[data-pt-track]"):null;if(!t)return;var a=t.getAttribute("data-pt-track")||"",n=a,q={};try{var p=JSON.parse(a);if(p&&typeof p.eventName==="string"){n=p.eventName;if(Array.isArray(p.properties))p.properties.forEach(function(r){if(r&&typeof r.key==="string"&&r.key&&r.valueType!=="variable")q[r.key]=r.value==null?"":String(r.value)})}}catch(x){}n=String(n).trim();if(!n)return;s("click",n);` +
    `var g=window.ptengine;if(!g||typeof g.track!=="function")return;if(!q.label)q.label=String(t.textContent||"").replace(/\\s+/g," ").trim().slice(0,100);var d=t.getAttribute("data-pt-id");if(!q.id&&d)q.id=d;try{g.track(n,q)}catch(x){}},true);` +
    `window.addEventListener("message",function(e){var d=e.data;if(!d||d.__kumiform!==1||d.type!=="submitted")return;var f=document.querySelectorAll("iframe");for(var i=0;i<f.length;i++)if(f[i].contentWindow===e.source)return s("submit",d.code||"")})})();`
  );
}

/**
 * 动效的运行时（只在用到动效的成品里）：core 的 exportDocument 只保留 data-pt-anim / -emph / -loop / -hover 属性与 --pt-* 变量，
 * 不带关键帧与触发脚本（编辑器画布里由包回放）。这里补上 core 的动效样式（ANIMATION_CSS，与画布同一份），
 * 再用 IntersectionObserver 在元素进入视口时加触发类：入场 pt-anim-in（播完 pt-anim-done）、强调 pt-emph-in（入场之后）、循环 pt-loop-active；
 * 悬停是纯 CSS。退场在落地页里没有触发时机，编辑器不提供。
 */
// i18n-ignore：结构——匹配成品里的动效属性名（不是自然语言）；没命中就不注入动效运行时，页面照常显示、只是不动
const ANIMATED = /\sdata-pt-(?:anim|emph|loop|hover)=/;
export function animationRuntime(watch = false): string {
  return (
    `(function(){var d=document.documentElement;d.classList.add("pt-anim-ready");var q="[data-pt-anim],[data-pt-emph],[data-pt-loop]";` +
    `function go(el){if(el.hasAttribute("data-pt-anim")){el.classList.add("pt-anim-in");el.addEventListener("animationend",function(){el.classList.add("pt-anim-done")},{once:true})}` +
    `if(el.hasAttribute("data-pt-emph")){var w=el.hasAttribute("data-pt-anim")?(parseFloat(getComputedStyle(el).getPropertyValue("--pt-d"))||500)+(parseFloat(getComputedStyle(el).getPropertyValue("--pt-dl"))||0):0;setTimeout(function(){el.classList.add("pt-emph-in")},w)}` +
    `if(el.hasAttribute("data-pt-loop"))el.classList.add("pt-loop-active")}` +
    `var els=document.querySelectorAll(q);` +
    (watch ? ANIMATION_WATCH : "") +
    `if(!("IntersectionObserver" in window)){els.forEach(go);return}` +
    `var io=new IntersectionObserver(function(es){es.forEach(function(e){if(e.isIntersecting){io.unobserve(e.target);go(e.target)}})},{threshold:0.15});els.forEach(function(el){io.observe(el)})})();`
  );
}

/**
 * 动效运行时的补看（只在挂着 A/B 测试的并集产物里）：Ptengine SDK 在页面加载后才把版本 B 的区块换进来，加载时那一遍没看到它们——
 * 4 分钟内（覆盖 SDK 约 3 分 20 秒的重试窗口，与组件脚本的补扫同一机制，server/abtests/union.ts）插进来的带动效元素也交给视口观察（没有 IntersectionObserver 时直接触发）。
 * io 是下面 var 声明的（提升），回调执行时已赋值。
 */
const ANIMATION_WATCH =
  `if(window.MutationObserver){var mo=new MutationObserver(function(m){for(var i=0;i<m.length;i++)for(var j=0;j<m[i].addedNodes.length;j++){var n=m[i].addedNodes[j];if(n.nodeType!==1)continue;` +
  `var l=Array.prototype.slice.call(n.querySelectorAll(q));if(n.matches(q))l.unshift(n);l.forEach(function(el){if(io)io.observe(el);else go(el)})}});` +
  `mo.observe(d,{childList:true,subtree:true});setTimeout(function(){mo.disconnect()},240000)}`;

/** 发布产物的 SEO 部分：版本里的快照、页面对外地址（og:image 绝对化、canonical）、有没有生成两档网站图标 */
export type FinalizeSeo = { snapshot: SeoSnapshot | null; pageUrl: string | null; icons: IconFiles };

/**
 * 成品 → 对外的 index.html：按版本的 SEO 快照改 head（标题、描述、分享卡片、网站图标、canonical、robots、JSON-LD、一键优化的修补）、
 * 缺 alt 的图片补替代文字（alts 按 sha，altsOf）、图片与字体改成相对路径（字体按 fonts 清单换成子集）、用到动效时补动效样式与触发脚本、注入信标
 */
export function finalizeHtml(document: string, pageId: string, base: string, alts: ReadonlyMap<string, string> = new Map(), seo: FinalizeSeo | null = null, fonts: PublishedFont[] = [], code: CodeParts | null = null, union: { variantDocument: string } | null = null): string {
  const withSeo = seo ? injectSeo(document, seo.snapshot, { pageUrl: seo.pageUrl, icons: seo.icons }) : document;
  // 字体资产地址 → fonts/<子集或整字体>（server/fonts/publish.ts 算好的清单）
  const html = rewriteImagesForPublish(fillImageAlts(rewriteFontsForPublish(withSeo, fonts), alts));
  // 并集产物（union）：原版或版本 B 任一用到动效就注入，运行时补看后插进来的元素；不是并集时与原来逐字节一致
  const animated = ANIMATED.test(html) || (!!union && ANIMATED.test(union.variantDocument));
  const anim = animated ? `<style>${twCompile.ANIMATION_CSS}</style><script>${animationRuntime(!!union)}</script>` : "";
  const tag = `${anim}<script>${beaconScript(beaconUrl(base, pageId))}</script>`;
  const at = html.search(/<\/head>/i);
  const out = at >= 0 ? html.slice(0, at) + tag + html.slice(at) : tag + html;
  // 文件夹与页面的代码标签（server/landing-pages/code.ts effectiveCodeFor）：只在发布产物、托管页与导出里注入，预览与编辑器画布不带
  return code ? injectCode(out, code) : out;
}

/** 发布产物要带上的图片文件（/img/<sha>.<ext>），字节从媒体库读；找不到的跳过（发布前已按 MEDIA_MISSING 拦下）。extra：SEO 快照里的图（网站图标、分享图） */
export async function mediaFiles(workspaceId: string, pageId: string, document: string, extra = ""): Promise<Record<string, Uint8Array>> {
  const have = await mediaShasOf(workspaceId, pageId);
  const files: Record<string, Uint8Array> = {};
  const ctx = { workspaceId, userId: "", role: "owner" } as Context;
  for (const r of imageRefsIn(extra ? `${document}\n${extra}` : document)) {
    if (!have.has(r.sha)) continue;
    const bytes = await readStoredBytes(ctx, r.sha).catch(() => null);
    if (bytes) files[`/img/${r.sha}.${r.ext}`] = new Uint8Array(bytes);
  }
  return files;
}

export type CompiledPage = { html: string; files: Record<string, Uint8Array>; issues: LandingPageIssue[]; blocking: string[]; document: string };

/** 发布产物的 SEO 输入：版本快照（老版本没有时 null）、两档图标的 sha（对象存储里） */
export type PageSeoInput = { snapshot: SeoSnapshot | null; pageUrl: string | null; icon32Sha?: string | null; icon180Sha?: string | null };

/** 源 → 发布产物（files 含 /index.html、/img/*、网站图标两档与 /fonts/*，信标与 SEO 已注入）+ 全部检查结果 + 阻止项（规则去重）。fonts：server/fonts/publish.ts 算好的字体清单 */
/**
 * 在 <head> 的最前面插一段（发到客户域名时的 Ptengine 追踪代码，publish.ts）；没有 <head> 时放在文档最前面。
 * 只在发布产物里，不进源；托管页与预览不调。
 */
export function injectHeadStart(html: string, text: string): string {
  // i18n-ignore：结构 · <head> 开始标签（与语言无关；没命中就放在文档最前面）
  const m = /<head\b[^>]*>/i.exec(html);
  if (!m) return `${text}\n${html}`;
  const at = m.index + m[0].length;
  return `${html.slice(0, at)}\n${text}\n${html.slice(at)}`;
}

/**
 * 在 </body> 前插一段（发到客户域名、有投放中的「页面事件」站内触达时的触发脚本，server/onsite/trigger.ts）；没有 </body> 时放在文档最后。
 * 只在发布产物里，不进源；托管页与预览不调。
 */
export function injectBodyEnd(html: string, text: string): string {
  const at = html.toLowerCase().lastIndexOf("</body>");
  return at < 0 ? `${html}\n${text}` : `${html.slice(0, at)}${text}\n${html.slice(at)}`;
}

/**
 * headStart：插在 <head> 最前面的代码（客户域名上的 Ptengine 追踪代码）；不给就和原来完全一样。
 * bodyEnd：插在 </body> 前的代码（站内触达的页面事件触发脚本，Task 29）；不给就和原来完全一样。
 * union：页面挂着进入发布的 A/B 测试时的并集编译（server/abtests/union.ts）——成品换成样式段并了版本 B 的那份、图片文件带上版本 B 用到的、
 * 动效按两版任一注入（版本 B 的阻止项由调用方先拦，publish.ts edgePage）；不给就和原来完全一样。
 */
export async function compilePage(source: string, pageId: string, o: { base?: string; document: string; issues: LandingPageIssue[]; seo?: PageSeoInput; fonts?: PublishedFont[]; code?: CodeParts | null; headStart?: string | null; bodyEnd?: string | null; union?: UnionParts | null }): Promise<CompiledPage> {
  const page = await repo(LandingPages).findOne({ where: { id: pageId }, select: { id: true, workspaceId: true } });
  const workspaceId = page?.workspaceId ?? "";
  const c = { document: o.union ? o.union.document : o.document, issues: o.issues };
  const issues = [...c.issues.filter((i) => i.rule !== "MEDIA_MISSING" && i.rule !== "IMAGE_EXTERNAL" && i.rule !== "FONT_FILE_MISSING"), ...pageIssues(source, await mediaShasOf(workspaceId, pageId))];
  const blocking = blockingRules(issues);
  if (!c.document) return { html: "", files: {}, issues, blocking, document: "" };
  const icons: Record<string, Uint8Array> = {};
  if (o.seo?.icon32Sha && o.seo.icon180Sha) {
    const ctx = { workspaceId, userId: "", role: "owner" } as Context;
    const [a, b] = await Promise.all([readStoredBytes(ctx, o.seo.icon32Sha).catch(() => null), readStoredBytes(ctx, o.seo.icon180Sha).catch(() => null)]);
    if (a && b) Object.assign(icons, { [`/${ICON_FILES.s32}`]: new Uint8Array(a), [`/${ICON_FILES.s180}`]: new Uint8Array(b) });
  }
  const seo: FinalizeSeo | null = o.seo ? { snapshot: o.seo.snapshot, pageUrl: o.seo.pageUrl, icons: Object.keys(icons).length ? { s32: o.seo.icon32Sha!, s180: o.seo.icon180Sha! } : null } : null;
  const fonts = o.fonts ?? [];
  const finalized = finalizeHtml(c.document, pageId, o.base ?? publicBaseUrl(), await altsOf(workspaceId, pageId), seo, fonts, o.code ?? null, o.union ? { variantDocument: o.union.variantDocument } : null);
  const withHead = o.headStart ? injectHeadStart(finalized, o.headStart) : finalized;
  const html = o.bodyEnd ? injectBodyEnd(withHead, o.bodyEnd) : withHead;
  const extra = [...(o.seo?.snapshot ? [o.seo.snapshot.favicon, o.seo.snapshot.seo.og.imageUrl] : []), o.union?.variantDocument].filter(Boolean).join("\n");
  const { fontFiles } = await import("../fonts/publish.ts");
  return { html, files: { "/index.html": new TextEncoder().encode(html), ...(await mediaFiles(workspaceId, pageId, c.document, extra)), ...icons, ...(await fontFiles(workspaceId, fonts)) }, issues, blocking, document: c.document };
}
