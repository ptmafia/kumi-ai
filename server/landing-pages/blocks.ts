/**
 * 落地页的区块（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 12 与评审修正；设计 2026-11-22-ptengine-native-design.md §3.1；检查点 CP-4）。
 *
 * - 区块标记：编译时（compile.ts compileSource，导出之后）在成品上找顶层区块——从 <body> 往下穿过只有一个子元素的普通包裹层
 *   （与导入网页找区块同一条规则：wrapper.ts isPlainWrapperStyle，按成品自带样式的计算结果判断）——给它们加 data-pt-block="<块 id>"，
 *   块 id 就是它的 data-pt-id（改版稳定）。按字符串在 data-pt-id 后面插入，成品除这个属性外逐字不变；源与编辑器画布不带。
 * - 区块清单：存版本时算好，JSON 进对象存储，版本行只记 blocksSha：{ v: 1, blocks: [{ id, name, selector, section }] }。
 *   name：元素的 data-pt-name > 对应企划段落 > 块里第一个 h1–h3 的文字 > "#序号"，同一页里重名的加「(2)」之类的后缀（Ptengine 按块名区分区块）；
 *   section：做成页面时记下的企划段落（server/plans/handoff.ts 写进 plan.sections）。
 * - 区块配置（后台任务 lp_block_config，键 = 页面 id）：发布、改地址、域名换档案后的重新部署之后排。页面在绑了档案的客户域名上时：
 *   - 开关 PTENGINE_BLOCK_CONFIG_WRITE 关着（默认）：只按区块清单算出要写的区块（不测坐标、不起浏览器），快照存对象存储，status computed；任何路径都不调 Ptengine。
 *   - 打开：以发布的人的身份（编辑者以上、对档案有 edit；不够 → denied），先量坐标（block-measure.ts：worker 准备资源包，执行服务的离线沙箱里用 Chromium 量
 *     PC 1440、手机 375；页面自己的脚本照常执行——表单 iframe、选项卡 / 折叠 / 轮播等靠脚本定的高度与线上一致——但不在 Kumi 的进程 / 身份 / 容器里，网络层断开），
 *     再写 Ptengine page-analysis 的区块配置（server/integrations/ptengine/blocks.ts）。这个地址已有不是 Kumi 写的区块 → conflict，不写，等人在界面上接管或保留
 *     （takeoverBlockConfig，明确操作 + 审计）。写成 → written（page_block_config 里真有这份配置）+ 审计。
 *   - 只有最终结论落库与审计：Ptengine 暂时不通抛出、按定时任务退避重试；测量超时 / 崩溃（或 Ptengine 保存返回 false）计入连续失败，退避重排，
 *     连续 MEASURE_FAILS_MAX 次才落 failed（measure_timeout / measure_crash / SAVE_REJECTED）+ 审计；测量名额满了立即推迟重排、不计失败；
 *     执行服务没开通 / 不支持离线沙箱 → failed（measure_unavailable）。
 *   - 幂等：输入（档案、地址、版本、区块清单、页面名）摘要 inputSha 没变、已有结论时不再测、不再写；改版再发布整份覆盖。
 *   - 页面换了档案 / 地址、下线、离开域名、彻底删除：旧档案旧地址上 Kumi 写的区块由后台任务 lp_block_cleanup 删掉（可恢复；那个地址又被别的 Kumi 页面用上时不删）。
 */
import { createHash, randomUUID } from "node:crypto";
import { repo } from "../db/data-source.ts";
import { Assets, Domains, LandingPageBlockConfigs, LandingPages, LandingPageVersions, PtengineProfiles, type LandingPageBlockConfigRow, type LandingPageVersionRow } from "../db/entities.ts";
import { getBlobText, putBlob } from "../blobs/store.ts";
import { ApiError, audit, authorize, fail, now, requireEdit, ROLE_RANK, type Context } from "../store";
import { log } from "../log";
import { isPlainWrapperStyle } from "./wrapper.ts";
// 循环依赖：block-metrics.ts 也引用本文件；双方只在函数体里用对方的导出（模块求值时不碰），ESM 的活绑定下静态引用是安全的
import { freezeVersionMetrics, FreezeTransient } from "./block-metrics.ts";
import type { MeasureResult } from "./block-measure.ts";

// ── 区块标记与清单（纯函数） ──────────────────────────────────────────────

/** 编译时记下的一个顶层区块：id（= data-pt-id）、元素自己的名字（源里的 data-pt-name，导出时会被去掉）、第一个标题的文字 */
export type BlockMark = { id: string; label: string | null; heading: string | null };

/** 版本里的一个区块 */
export type PageBlock = { id: string; name: string; selector: string; section: string | null };
export type PageBlockList = { v: 1; blocks: PageBlock[] };

const SKIP_TAGS = new Set(["script", "style", "noscript", "template", "link", "meta", "title", "base", "head"]);
/** 只放文字的块：单独一个时不往里走（与导入网页找区块一致） */
const TEXT_BLOCK = new Set(["h1", "h2", "h3", "h4", "h5", "h6", "p", "blockquote", "pre", "figcaption", "dt", "dd", "caption", "address", "summary", "legend"]);
const clip = (s: string | null | undefined, n: number): string | null => {
  const v = (s ?? "").replace(/\s+/g, " ").trim();
  return v ? v.slice(0, n) : null;
};
/** 计算样式里的颜色看得见（不是透明） */
const visibleColor = (v: string | undefined): boolean => {
  const s = (v ?? "").trim();
  // i18n-ignore：结构 · CSS 颜色写法（transparent、alpha 为 0 的 rgba；与语言无关，没命中按看得见处理）
  return !!s && s !== "transparent" && !/^rgba\([^)]*[,/]\s*0(?:\.0+)?\s*\)$/.test(s);
};

/** 区块的选择器（Ptengine 区块配置 elements 里用；块 id 只会是 [a-z][a-z0-9_-]{1,31}，照样转义引号与反斜杠） */
export const blockSelector = (id: string): string => `[data-pt-block="${id.replace(/["\\]/g, "\\$&")}"]`;

type StyleWin = { getComputedStyle(el: Element): CSSStyleDeclaration };

/**
 * 顶层区块：从 <body> 往下，只有一个子元素且它是普通包裹层（isPlainWrapperStyle）、不是只放文字的块时穿过去；遇到多个子元素时它们就是区块。
 * 只认带 data-pt-id 的元素（v4 成品里结构元素都带）。
 */
export function selectTopBlocks(win: StyleWin, doc: Document): Element[] {
  const body = doc.body;
  if (!body) return [];
  const kidsOf = (el: Element) => Array.from(el.children).filter((c) => !SKIP_TAGS.has(c.localName));
  const plain = (el: Element) => {
    const s = win.getComputedStyle(el);
    return isPlainWrapperStyle({ backgroundColor: s.backgroundColor, backgroundImage: s.backgroundImage, borderTopWidth: s.borderTopWidth, display: s.display }, visibleColor);
  };
  let roots: Element[] = [body];
  for (let guard = 0; guard < 12; guard++) {
    if (roots.length !== 1) break;
    const kids = kidsOf(roots[0]!);
    if (kids.length === 1 && !TEXT_BLOCK.has(kids[0]!.localName) && kids[0]!.getAttribute("data-pt-id") && plain(kids[0]!)) roots = kids;
    else if (kids.length === 1) break;
    else {
      roots = kids;
      break;
    }
  }
  if (roots.length === 1 && roots[0] === body) roots = kidsOf(body);
  return roots.filter((el) => !!el.getAttribute("data-pt-id"));
}

/**
 * 在导出的成品上标顶层区块：按成品（带编译好的样式）找区块，再按字符串在每个 data-pt-id="X" 后面插入 data-pt-block="X"（id 在文档里唯一），
 * 成品除这个属性外逐字不变。source：导出前的文档（取 data-pt-name）。
 */
export async function markExported(exported: string, source: Document): Promise<{ document: string; blocks: BlockMark[] }> {
  const { JSDOM } = await import("jsdom");
  const win = new JSDOM(exported).window;
  try {
    const els = selectTopBlocks(win as unknown as StyleWin, win.document);
    let document = exported;
    const blocks: BlockMark[] = [];
    for (const el of els) {
      const id = el.getAttribute("data-pt-id")!;
      const attr = `data-pt-id="${id}"`;
      const at = document.indexOf(attr);
      if (at < 0 || document.indexOf(attr, at + attr.length) >= 0) continue;
      document = `${document.slice(0, at + attr.length)} data-pt-block="${id}"${document.slice(at + attr.length)}`;
      blocks.push({ id, label: clip(source.querySelector(`[data-pt-id="${id}"]`)?.getAttribute("data-pt-name"), 80), heading: clip(el.querySelector("h1,h2,h3")?.textContent, 60) });
    }
    return { document, blocks };
  } finally {
    win.close();
  }
}

/** 企划段落 ↔ 顶层区块（做成页面时：线框第 i 块就是页面 <body> 下第 i 个区块）；数量对不上时不记 */
export function planSectionsOf(doc: Document, names: readonly string[]): { block: string; name: string }[] {
  const ids = Array.from(doc.body?.children ?? [])
    .filter((el) => !SKIP_TAGS.has(el.localName) && el.getAttribute("data-pt-id"))
    .map((el) => el.getAttribute("data-pt-id")!);
  if (!ids.length || ids.length !== names.length) return [];
  return ids.map((block, i) => ({ block, name: names[i]! }));
}

/** 编译结果的区块 + 企划段落 → 版本里的区块清单（块名在页内唯一） */
export function blockListOf(marks: readonly BlockMark[], sections: readonly { block: string; name: string }[] = []): PageBlockList {
  const byBlock = new Map(sections.map((s) => [s.block, s.name]));
  const used = new Set<string>();
  return {
    v: 1,
    blocks: marks.map((m, i) => {
      const section = byBlock.get(m.id) ?? null;
      const base = (m.label ?? section ?? m.heading ?? `#${i + 1}`).slice(0, 110);
      let name = base;
      for (let k = 2; used.has(name); k++) name = `${base} (${k})`;
      used.add(name);
      return { id: m.id, name, selector: blockSelector(m.id), section };
    }),
  };
}

/** 存版本时：区块清单进对象存储（没有区块不存） */
export async function storeBlockList(workspaceId: string, list: PageBlockList): Promise<string | null> {
  if (!list.blocks.length) return null;
  return (await putBlob(workspaceId, JSON.stringify(list))).sha;
}

/** 一个版本的区块清单（没有 / 读不到为 null） */
export async function versionBlocks(v: Pick<LandingPageVersionRow, "workspaceId" | "blocksSha">): Promise<PageBlockList | null> {
  if (!v.blocksSha) return null;
  try {
    const raw = JSON.parse(await getBlobText(v.workspaceId, v.blocksSha)) as PageBlockList;
    return raw && raw.v === 1 && Array.isArray(raw.blocks) ? raw : null;
  } catch {
    return null;
  }
}

// ── 坐标测量的资源包（在 worker 上准备，交给执行服务的离线沙箱去量，block-measure.ts） ─────────────

/** 资源包里不透传的响应头（逐跳的、长度由沙箱重算、Cookie 不该带进页面） */
const HOP_HEADERS = new Set(["connection", "keep-alive", "transfer-encoding", "content-length", "content-encoding", "set-cookie", "date", "server", "upgrade"]);
const MIME: Record<string, string> = { html: "text/html; charset=utf-8", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif", svg: "image/svg+xml", ico: "image/x-icon", woff2: "font/woff2", woff: "font/woff", ttf: "font/ttf", otf: "font/otf" };

/**
 * 某个版本的测量资源包：与线上同一份成品（图片、字体、组件脚本；不带代码标签与追踪代码，第三方代码不进测量），
 * 按发布地址的路径前缀放（线上静态资源只带 content-type，照样只给它）；页面里的 Kumi 表单由本进程的公开端处理函数事先生成嵌入脚本、
 * 填写页（与访客打开时同一个地址参数）与填写页里的图片，响应头照公开端的原样（CSP 等）透传。
 */
export async function measureInputOf(workspaceId: string, i: { pageId: string; version: number; pageUrl: string; variant?: { source: string; document: string } }): Promise<import("./block-measure.ts").MeasureInput> {
  const v = await repo(LandingPageVersions).findOneBy({ workspaceId, pageId: i.pageId, version: i.version });
  if (!v) throw new Error(`找不到第 ${i.version} 版`);
  const { issuesOf, versionCompiled, versionSource } = await import("./service.ts");
  const { compilePage, mediaShasOf } = await import("./compile.ts");
  const { fontsForVersion } = await import("../fonts/publish.ts");
  const versionSrc = await versionSource(v);
  const fonts = await fontsForVersion(workspaceId, v, versionSrc, await mediaShasOf(workspaceId, i.pageId));
  // A/B 测试的版本 B（Task 23）：版本 B 的整份源与它的成品（外壳、字体与这一版相同），量版本 B 自己的区块坐标
  const source = i.variant?.source ?? versionSrc;
  const page = await compilePage(source, i.pageId, { document: i.variant ? i.variant.document : ((await versionCompiled(v)) ?? ""), issues: i.variant ? [] : issuesOf(v), fonts, code: null, headStart: null });
  if (!page.html) throw new Error("这一版没有成品");
  const base = new URL(i.pageUrl);
  const prefix = base.pathname.endsWith("/") ? base.pathname : `${base.pathname}/`;
  const resources: import("./block-measure.ts").MeasureResource[] = Object.entries(page.files).map(([path, body]) => ({
    url: new URL(`${prefix}${path.replace(/^\//, "")}`, base.origin).toString(),
    status: 200,
    headers: { "content-type": MIME[path.split(".").pop()?.toLowerCase() ?? ""] ?? "application/octet-stream" },
    body,
  }));
  // i18n-ignore：结构 · Kumi 表单组件挂载点的 data-form 公开码（与语言无关；没命中就是页面里没有表单）
  const codes = [...new Set([...page.html.matchAll(/class="kumi-form-embed"[^>]*\sdata-form="([a-z0-9]{10})"|\sdata-form="([a-z0-9]{10})"[^>]*class="kumi-form-embed"/g)].map((m) => m[1] ?? m[2]!))];
  if (codes.length) {
    const { publicBaseUrl } = await import("../oauth.ts");
    const kumi = new URL(publicBaseUrl()).origin;
    const srv = await kumiFormServer();
    try {
      const add = async (path: string) => {
        const r = await srv.fetch(path);
        if (r) resources.push({ url: `${kumi}${path.split("?")[0]}`, status: r.status, headers: r.headers, body: r.body });
        return r;
      };
      await add("/f/embed.js");
      for (const code of codes.slice(0, 10)) {
        const r = await add(`/f/${code}?embed=1&channel=embed`);
        const html = r ? new TextDecoder().decode(r.body) : "";
        // i18n-ignore：结构 · 填写页里引用的表单图片地址（与语言无关；没命中就是表单没有图片）
        for (const img of new Set([...html.matchAll(new RegExp(`/f/${code}/img/[A-Za-z0-9._-]+`, "g"))].map((m) => m[0]))) await add(img);
      }
    } finally {
      await srv.close();
    }
  }
  const lang = /<html\b[^>]*\blang="([A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*)"/i.exec(page.html)?.[1];
  return { pageUrl: base.toString(), ...(lang ? { lang } : {}), resources };
}

/** 本机回环上临时起一个只走公开端处理函数（server/modules/public-router.ts）的 HTTP 服务，给资源包取 Kumi 表单的嵌入脚本、填写页与图片（Kumi 自己的代码，不是页面脚本） */
async function kumiFormServer(): Promise<{ fetch: (path: string) => Promise<{ status: number; headers: Record<string, string>; body: Uint8Array } | null>; close: () => Promise<void> }> {
  const { createServer } = await import("node:http");
  const { handlePublicModules } = await import("../modules/public-router.ts");
  const server = createServer((req, res) => {
    void (async () => {
      if (req.method !== "GET" || !(await handlePublicModules(req, res, new URL(req.url || "/", "http://127.0.0.1")))) res.writeHead(404).end();
    })().catch(() => {
      if (!res.headersSent) res.writeHead(500).end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  return {
    async fetch(path) {
      const r = await fetch(`http://127.0.0.1:${port}${path}`, { redirect: "manual" }).catch(() => null);
      if (!r) return null;
      const headers: Record<string, string> = {};
      r.headers.forEach((v, k) => {
        if (!HOP_HEADERS.has(k.toLowerCase())) headers[k] = v;
      });
      return { status: r.status, headers, body: new Uint8Array(await r.arrayBuffer()) };
    },
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}

// ── 区块配置（后台任务 lp_block_config） ─────────────────────────────────

export const BLOCK_CONFIG_JOB = "lp_block_config";
export const BLOCK_CLEANUP_JOB = "lp_block_cleanup";

/** 区块配置的状态（landing_page_block_configs.status） */
export type BlockConfigStatus = "computed" | "written" | "conflict" | "denied" | "reconnect" | "failed";

/** 快照（对象存储）：开关关着时只有 blocks；写入时多 devices（各设备每块的坐标） */
export type BlockConfigSnapshot = {
  sid: string;
  url: string;
  version: number;
  name: string;
  blocks: { id: string; name: string; selector: string }[];
  devices?: Record<"PC" | "MOBILE", { width: number; height: number; stable: boolean; blocks: { id: string; name: string; yStart: number; yEnd: number }[] }>;
};

/** fails：连续测量失败次数（超时 / 崩溃 / 保存返回 false），新的发布（ensureJob 换 payload）从 0 算 */
type JobPayload = { by?: string | null; seq?: string; fails?: number };
/** engageVersion：A/B 测试版本 B 的那一桶（按 Ptengine 里版本 B 的编号分桶，测试专有） */
type CleanupPayload = { profileAssetId: string; sid: string; url: string; by: string | null; engageVersion?: string };

const parse = <T extends object>(s: string | null | undefined): Partial<T> => {
  try {
    const v = JSON.parse(s || "{}") as T;
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
};
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
/** Ptengine 的地址规范化（lp-optimize.service.ts handleUrl：去空白、协议、www.、?#、尾斜杠）：同一份区块配置的键 */
export const ptengineUrlKey = (url: string): string =>
  // i18n-ignore：结构 · 照 Ptengine handleUrl 的地址规范化（与语言无关）
  url.replace(/\s+/g, "").replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/[?#][\s\S]*/, "").replace(/\/$/, "");

/**
 * 排一次区块配置（发布 / 改地址 / 重新部署之后；失败只记日志，不影响调用方）。by：以谁的身份写——登录用户（API Key / 系统身份不算，沿用上一次记下的发布人）。
 * payload 每次带一个新序号：任务正在跑时再排，跑完会再跑一次。不在客户域名上、也没有状态行的页面不排。
 */
export async function queueBlockConfig(ctx: Context, pageId: string): Promise<void> {
  try {
    const page = await repo(LandingPages).findOne({ where: { id: pageId, workspaceId: ctx.workspaceId }, select: { id: true, domainId: true } });
    const state = await repo(LandingPageBlockConfigs).findOne({ where: { pageId, workspaceId: ctx.workspaceId }, select: { pageId: true, requestedBy: true } });
    if (!page?.domainId && !state) return;
    const { ensureJob, getJob, schedulerNow } = await import("../engine/scheduler.ts");
    let by: string | null = !ctx.system && !ctx.apiKeyId && ctx.userId ? ctx.userId : null;
    if (!by) {
      const prev = await getJob(ctx.workspaceId, BLOCK_CONFIG_JOB, pageId);
      by = (prev ? parse<JobPayload>(prev.payload).by : null) ?? state?.requestedBy ?? null;
    }
    await ensureJob(ctx.workspaceId, BLOCK_CONFIG_JOB, pageId, schedulerNow(), { by, seq: randomUUID() } satisfies JobPayload);
  } catch (e) {
    log.warn("[landing-pages] 排区块配置失败", { pageId, err: e instanceof Error ? e.message : String(e) });
  }
}

/**
 * 清掉 A/B 测试版本 B 在 Ptengine 里的那一桶区块（syncVariantBlockConfig 写的，按版本 B 的编号分桶）：排一次清理任务（与旧地址清理同一个任务种类，可恢复）。
 * 测试结束后这桶留着（结束后报告照样能按版本看区块）；删除测试时调（purgeAbTestRows；Task 24 若有别的删除路径同样调）。没写过返回 false
 */
export async function queueVariantBlockCleanup(workspaceId: string, test: { variantBlocksSha?: string | null; profileAssetId: string; createdBy: string; pageId: string }): Promise<boolean> {
  if (!test.variantBlocksSha) return false;
  let snap: { sid?: string; url?: string; engageVersion?: string };
  try {
    snap = JSON.parse(await getBlobText(workspaceId, test.variantBlocksSha)) as typeof snap;
  } catch {
    return false;
  }
  if (!snap.sid || !snap.url || !snap.engageVersion) return false;
  const cfg = await repo(LandingPageBlockConfigs).findOne({ where: { pageId: test.pageId, workspaceId }, select: { pageId: true, requestedBy: true } });
  const { ensureJob, schedulerNow, kickScheduler } = await import("../engine/scheduler.ts");
  await ensureJob(workspaceId, BLOCK_CLEANUP_JOB, sha(`${snap.sid}\n${ptengineUrlKey(snap.url)}\n${snap.engageVersion}`), schedulerNow(), { profileAssetId: test.profileAssetId, sid: snap.sid, url: snap.url, by: cfg?.requestedBy ?? test.createdBy, engageVersion: snap.engageVersion } satisfies CleanupPayload);
  kickScheduler();
  return true;
}

/** 旧档案旧地址上 Kumi 写的区块：排清理（键按档案 + 地址；同一个目标排多次只跑一次） */
async function queueCleanup(workspaceId: string, row: Pick<LandingPageBlockConfigRow, "profileAssetId" | "sid" | "url" | "requestedBy">): Promise<void> {
  const { ensureJob, schedulerNow } = await import("../engine/scheduler.ts");
  await ensureJob(workspaceId, BLOCK_CLEANUP_JOB, sha(`${row.sid}\n${ptengineUrlKey(row.url)}`), schedulerNow(), { profileAssetId: row.profileAssetId, sid: row.sid, url: row.url, by: row.requestedBy } satisfies CleanupPayload);
}

/** 状态行：有就改、没有就插（任务按页面串行；节点崩了被回收重跑时两次写的是同一份结论） */
async function saveState(row: LandingPageBlockConfigRow): Promise<void> {
  await repo(LandingPageBlockConfigs).createQueryBuilder().insert().values(row).orIgnore().execute();
  const { pageId, workspaceId, ...rest } = row;
  await repo(LandingPageBlockConfigs).update({ pageId, workspaceId }, rest);
}

/** 以 by 的身份能不能写这个档案：编辑者以上、对档案有 edit；能的话给出身份与档案 */
async function writerFor(by: string | null, workspaceId: string, profileAssetId: string) {
  if (!by) return { denied: "no_user" as const };
  const user = await authorize(by, workspaceId).catch(() => null);
  if (!user || ROLE_RANK[user.role] < ROLE_RANK.editor) return { denied: "role" as const };
  const { loadProfile } = await import("../integrations/ptengine/profiles.ts");
  const p = await loadProfile(user, profileAssetId, "edit").catch(() => null);
  if (!p) return { denied: "profile_edit" as const };
  return { user, p };
}

/** 暂时性的（Ptengine 5xx / 限流 / 网络）：抛出交给定时任务退避重试，不落结论、不审计 */
const transient = (e: unknown): boolean => {
  if (e instanceof ApiError) return e.status === 429 || e.status >= 500;
  return !(e instanceof Error && (e.name === "BlockConfigError" || e.name === "MeasureUnavailable" || e.name === "MeasureFailed" || e.name === "MeasureBusy"));
};
/** 连续几次测量超时 / 崩溃（或 Ptengine 保存返回 false）就落最终结论 */
export const MEASURE_FAILS_MAX = 3;
/** 这一次要推迟重排（名额满了、连续失败还没到上限）：at = 下次时间，fails = 连续失败次数（记在任务 payload 里） */
export type BlockConfigRetry = { at: number; fails: number };

/** 跑一次：按页面现在的样子算区块配置，开关开着且需要时量坐标、写进 Ptengine。返回这次的结论（测试与日志用） */
export async function runBlockConfig(workspaceId: string, pageId: string, payload: string | null | undefined): Promise<{ status: BlockConfigStatus | "none" | "retry"; wrote: boolean; retry?: BlockConfigRetry }> {
  const page = await repo(LandingPages).findOne({ where: { id: pageId, workspaceId }, select: { id: true, publishedVersion: true, publishedUrl: true, domainId: true } });
  const dom = page?.publishedVersion && page.domainId && page.publishedUrl ? await repo(Domains).findOne({ where: { id: page.domainId, workspaceId }, select: { id: true, profileAssetId: true } }) : null;
  const prof = dom?.profileAssetId ? await repo(PtengineProfiles).findOne({ where: { id: dom.profileAssetId, workspaceId }, select: { id: true, sid: true } }) : null;
  const prev = await repo(LandingPageBlockConfigs).findOne({ where: { pageId, workspaceId } });
  // 同一个目标：同一个档案、按 Ptengine 的地址规范化是同一个地址（Ptengine 那边就是同一份配置）
  const sameTarget = !!prev && !!prof && !!page?.publishedUrl && prev.sid === prof.sid && ptengineUrlKey(prev.url) === ptengineUrlKey(page.publishedUrl);
  const { blockConfigWriteEnabled, writeBlockConfig } = await import("../integrations/ptengine/blocks.ts");
  const writeOn = blockConfigWriteEnabled();
  let fails = Math.max(0, Math.floor(Number(parse<JobPayload>(payload).fails) || 0));
  const { schedulerNow } = await import("../engine/scheduler.ts");
  // 覆盖 / 离开上一版写进 Ptengine 的配置之前，先冻结那一版的区块数据（block-metrics.ts，Task 13）：Ptengine 按**当前**配置的坐标现算曝光与流失，
  // 配置整份覆盖（或旧地址的 Kumi 区块被清掉）之后就再也算不出上一版的数了。位置：删旧状态行、写新配置都在它之后。
  // - 只在开关打开时冻结：关着时不会覆盖也不会清理 Ptengine 里的配置（同一目标的 writtenVersion 留着，开关打开后第一次写入前再冻结）。
  // - 「上一版写进去的」按 writtenVersion / writtenConfigSha 认（写成之后的 denied / reconnect / conflict 不改它们）：中间落过一次别的结论，下一次照样先冻结。
  // - 冻结幂等；档案要重新连接时它什么都不做（后面写入也停在 reconnect、不覆盖，连上后再冻结）；取不了的原因由它记下、不抛。
  // - 冻结的重试上限由冻结函数按同一个计数（attempt = 任务 payload 的 fails）判断：没到上限抛 FreezeTransient → 这次不删不写，计入 fails 退避重排；
  //   到了上限它记 unavailable: "transient_exhausted" 后正常返回 → 照常往下写（不能让 Ptengine 读接口一直不稳把新版本的区块配置无限期挡住，
  //   代价是上一版的区块级对比缺失，页面级照常）。上游 INTERNAL_ERROR 只重试一次。别的异常原样抛出，交给定时任务重试。
  if (writeOn && prev?.writtenAt && prev.writtenVersion != null && prev.writtenConfigSha && (!sameTarget || prev.writtenVersion !== page?.publishedVersion)) {
    try {
      await freezeVersionMetrics(workspaceId, { pageId, version: prev.writtenVersion, profileAssetId: prev.profileAssetId, sid: prev.sid, url: prev.url, configSha: prev.writtenConfigSha }, { attempt: fails });
    } catch (e) {
      if (!(e instanceof FreezeTransient)) throw e;
      log.warn("[landing-pages] 冻结上一版的区块数据失败，稍后重试（先不覆盖）", { pageId, version: prev.writtenVersion, attempt: fails + 1, err: e.message });
      return { status: "retry", wrote: false, retry: { at: schedulerNow() + Math.min(30_000 * 2 ** fails, 10 * 60_000), fails: fails + 1 } };
    }
    // 冻结这一步了结了（冻上了，或到上限记了 transient_exhausted）：之后测量 / 保存的连续失败从 0 算，不吃冻结用掉的次数
    fails = 0;
  }
  // 离开了上一次的档案 / 地址：先删掉旧状态行（清理任务看到还有 Kumi 页面用着那个地址就不删），写过的再排清理
  if (prev && !sameTarget) {
    await repo(LandingPageBlockConfigs).delete({ pageId, workspaceId });
    if (prev.writtenAt) await queueCleanup(workspaceId, prev);
  }
  if (!page || !prof) return { status: "none", wrote: false };
  const v = await repo(LandingPageVersions).findOne({ where: { pageId, version: page.publishedVersion! }, select: { pageId: true, version: true, workspaceId: true, blocksSha: true } });
  const list = (v ? await versionBlocks(v) : null) ?? { v: 1 as const, blocks: [] };
  const asset = await repo(Assets).findOne({ where: { id: pageId, workspaceId }, select: { id: true, name: true } });
  const base: BlockConfigSnapshot = { sid: prof.sid, url: page.publishedUrl!, version: page.publishedVersion!, name: (asset?.name ?? "").slice(0, 120), blocks: list.blocks.map((b) => ({ id: b.id, name: b.name, selector: b.selector })) };
  const inputSha = sha(JSON.stringify(base));
  const requestedBy = parse<JobPayload>(payload).by ?? prev?.requestedBy ?? null;
  const takeover = sameTarget && !!prev!.takeoverAt;
  const row = (status: BlockConfigStatus, configSha: string, extra: Partial<LandingPageBlockConfigRow> = {}): LandingPageBlockConfigRow => ({
    pageId,
    workspaceId,
    version: base.version,
    profileAssetId: prof.id,
    sid: base.sid,
    url: base.url,
    inputSha,
    configSha,
    blocks: base.blocks.length,
    status,
    reason: null,
    requestedBy,
    writtenAt: sameTarget ? (prev!.writtenAt ?? null) : null,
    writtenVersion: sameTarget ? (prev!.writtenVersion ?? null) : null,
    writtenConfigSha: sameTarget ? (prev!.writtenConfigSha ?? null) : null,
    takeoverBy: sameTarget ? (prev!.takeoverBy ?? null) : null,
    takeoverAt: sameTarget ? (prev!.takeoverAt ?? null) : null,
    keptBy: sameTarget ? (prev!.keptBy ?? null) : null,
    keptAt: sameTarget ? (prev!.keptAt ?? null) : null,
    updatedAt: now(),
    ...extra,
  });
  const baseSha = async () => (await putBlob(workspaceId, JSON.stringify(base))).sha;
  const unchanged = sameTarget && prev!.inputSha === inputSha;
  // 开关关着：只按区块清单算、存快照（不测坐标、不起浏览器），绝不调 Ptengine（CP-4）
  if (!writeOn) {
    if (!(unchanged && prev!.status === "computed")) await saveState(row("computed", await baseSha()));
    return { status: "computed", wrote: false };
  }
  // 已写过 / 冲突等人决定：输入与身份都没变就不再测、不再写（denied 不在此列：权限可能已经补上，每次重查，查权限在测量之前、不花代价）
  if (unchanged && prev!.requestedBy === requestedBy && (prev!.status === "written" || (prev!.status === "conflict" && !takeover))) return { status: prev!.status as BlockConfigStatus, wrote: false };
  // 有人选了「保留」Ptengine 里原有的区块配置（Task 14，keepBlockConfig）：保留期间不测量、不写入，只把状态跟到这一版（仍是 conflict），等人改为接管
  if (sameTarget && prev!.keptAt && !takeover) {
    if (!(unchanged && prev!.status === "conflict")) await saveState(row("conflict", await baseSha()));
    return { status: "conflict", wrote: false };
  }
  const w = await writerFor(requestedBy, workspaceId, prof.id);
  if ("denied" in w) {
    await saveState(row("denied", await baseSha(), { reason: w.denied }));
    return { status: "denied", wrote: false };
  }
  if (w.p.row.status !== "connected" || !w.p.row.secret) {
    await saveState(row("reconnect", await baseSha()));
    return { status: "reconnect", wrote: false };
  }
  /** 计一次连续失败：没到上限就推迟重排（退避），到了就落 failed + 审计（界面看得到原因） */
  const failed = async (reason: string, configSha: string) => {
    if (fails + 1 < MEASURE_FAILS_MAX) return { status: "retry" as const, wrote: false, retry: { at: schedulerNow() + Math.min(30_000 * 2 ** fails, 10 * 60_000), fails: fails + 1 } };
    await saveState(row("failed", configSha, { reason }));
    await audit(w.user, "landing_page.block_config", pageId, { profileAssetId: prof.id, sid: base.sid, url: base.url, version: base.version, blocks: base.blocks.length, result: "failed", code: reason, attempts: fails + 1 });
    return { status: "failed" as const, wrote: false };
  };
  // 量坐标：在执行服务的离线沙箱里（block-measure.ts），worker 只准备资源包、读回坐标
  let measured: MeasureResult;
  try {
    const { measureBlocks } = await import("./block-measure.ts");
    measured = await measureBlocks(() => measureInputOf(workspaceId, { pageId, version: base.version, pageUrl: base.url }));
  } catch (e) {
    const name = e instanceof Error ? e.name : "";
    // 名额满了：不占调度名额，推迟重排（不计失败）
    if (name === "MeasureBusy") return { status: "retry", wrote: false, retry: { at: schedulerNow() + 15_000, fails } };
    if (name === "MeasureUnavailable") {
      log.error("[landing-pages] " + (e as Error).message, { pageId });
      await saveState(row("failed", await baseSha(), { reason: "measure_unavailable" }));
      return { status: "failed", wrote: false };
    }
    if (name === "MeasureFailed") {
      log.warn("[landing-pages] 区块坐标这次没量成", { pageId, attempt: fails + 1, err: (e as Error).message });
      return failed((e as { code: string }).code, await baseSha());
    }
    throw e;
  }
  const byId = new Map(base.blocks.map((b) => [b.id, b]));
  const devices = Object.fromEntries(
    (["PC", "MOBILE"] as const).map((d) => {
      const m = measured[d];
      return [d, { width: m.width, height: m.height, stable: m.stable, blocks: m.blocks.filter((b) => byId.has(b.id)).sort((a, b) => a.yStart - b.yStart).map((b) => ({ id: b.id, name: byId.get(b.id)!.name, yStart: b.yStart, yEnd: b.yEnd })) }];
    }),
  ) as NonNullable<BlockConfigSnapshot["devices"]>;
  const snap: BlockConfigSnapshot = { ...base, devices };
  const configSha = (await putBlob(workspaceId, JSON.stringify(snap))).sha;
  const detail = { profileAssetId: prof.id, sid: snap.sid, url: snap.url, version: snap.version, blocks: snap.blocks.length, takeover };
  try {
    const r = await writeBlockConfig(w.user, w.p, {
      url: snap.url,
      name: snap.name,
      takeover,
      devices: { PC: devices.PC.blocks.map((b) => ({ ...b, selector: blockSelector(b.id) })), MOBILE: devices.MOBILE.blocks.map((b) => ({ ...b, selector: blockSelector(b.id) })) },
    });
    // 接管只算这一次（M5）：写成后清掉，之后再遇到别人配的区块重新进 conflict
    await saveState(row("written", configSha, { writtenAt: now(), writtenVersion: snap.version, writtenConfigSha: configSha, takeoverBy: null, takeoverAt: null, keptBy: null, keptAt: null }));
    await audit(w.user, "landing_page.block_config", pageId, { ...detail, result: "written", configs: r.configs });
    return { status: "written", wrote: true };
  } catch (e) {
    if (transient(e)) throw e;
    const code = (e as { code?: unknown }).code;
    // updateSlpoConfig 返回 false：Ptengine 把所有内部错误（库忙、找不到配置）都吞成 false，分不出是不是暂时的——按连续失败计，到上限才落 failed
    if (code === "SAVE_REJECTED") return failed("SAVE_REJECTED", configSha);
    if (code === "CONFLICT") {
      await saveState(row("conflict", configSha, { takeoverBy: null, takeoverAt: null }));
      await audit(w.user, "landing_page.block_config", pageId, { ...detail, result: "conflict" });
      return { status: "conflict", wrote: false };
    }
    const reconnect = e instanceof ApiError && e.code === "ptengine_reconnect";
    const reason = String(code ?? (e instanceof ApiError ? e.status : e instanceof Error ? e.message : e)).slice(0, 64);
    await saveState(row(reconnect ? "reconnect" : "failed", configSha, { reason: reconnect ? null : reason }));
    await audit(w.user, "landing_page.block_config", pageId, { ...detail, result: reconnect ? "reconnect" : "failed", code: reason });
    return { status: reconnect ? "reconnect" : "failed", wrote: false };
  }
}

/**
 * 版本 B 的区块配置（计划 Task 23「区块成绩按版本切」）：页面挂着测试中的 A/B 测试、页面本身的区块配置已经写进 Ptengine（written）时，
 * 把版本 B 的区块按它自己的坐标写进这条体验记录版本 B 的配置桶（engageVersion = 版本 B 在 Ptengine 里的编号；backend page-analysis.service.ts:388、:594-632 按它分桶，
 * composite-query experience-version-scope.ts：INLINE 的版本 B 读这个桶）。不写的话 Ptengine 拿页面本身的坐标去算版本 B，块高不同就算错。
 * - 以写页面配置的同一个人的身份（writerFor：编辑者以上、对档案 edit），同一个开关 PTENGINE_BLOCK_CONFIG_WRITE；
 * - 幂等：输入（地址、线上版本、版本 B 的编号与区块清单、版本 B 草稿）没变不再测、不再写；快照记在 ab_tests.variantBlocksSha（只在测试还在测试中时写）；
 * - 这个桶里有不是 Kumi 写的区块（有人在 Ptengine 里给这个版本配过）→ 不覆盖、记日志；测量失败只记日志（区块成绩按版本切只是解释层）；Ptengine 暂时不通抛出，交给 lp_block_config 退避重试。
 */
export async function syncVariantBlockConfig(workspaceId: string, pageId: string): Promise<"none" | "unchanged" | "written" | "skipped"> {
  const { AbTests } = await import("../db/entities.ts");
  const test = await repo(AbTests).findOne({ where: { workspaceId, activePageId: pageId, status: "running" } });
  const cfg = await repo(LandingPageBlockConfigs).findOne({ where: { pageId, workspaceId } });
  if (!test?.engageId || cfg?.status !== "written" || cfg.version == null) return "none";
  const page = await repo(LandingPages).findOne({ where: { id: pageId, workspaceId }, select: { id: true, publishedVersion: true, publishedUrl: true } });
  if (!page?.publishedUrl || page.publishedVersion !== cfg.version || test.baseVersion !== cfg.version) return "none";
  const w = await writerFor(cfg.requestedBy, workspaceId, cfg.profileAssetId);
  if ("denied" in w || w.p.row.sid !== test.sid) return "skipped";
  const { engage } = await import("../integrations/ptengine/engage/index.ts");
  const d = await engage.detail(w.user, test);
  const bVer = d.versions.find((x) => !x.control);
  if (!bVer) return "skipped";
  const { versionSource } = await import("./service.ts");
  const { compileFor } = await import("./compile.ts");
  const { composeVariant, variantStored } = await import("../abtests/variant.ts");
  const v = await repo(LandingPageVersions).findOneBy({ workspaceId, pageId, version: cfg.version });
  if (!v) return "none";
  const source = composeVariant(await versionSource(v), await variantStored(test));
  const out = await compileFor(w.user, source);
  if (!out.document) {
    log.warn("[landing-pages] 版本 B 编不出来，没写它的区块配置", { pageId, testId: test.id });
    return "skipped";
  }
  const list = blockListOf(out.blocks);
  const asset = await repo(Assets).findOne({ where: { id: pageId, workspaceId }, select: { id: true, name: true } });
  const base: BlockConfigSnapshot & { engageVersion: string; inputSha?: string } = { sid: test.sid, url: page.publishedUrl, version: cfg.version, name: `${(asset?.name ?? "").slice(0, 110)} · B`, blocks: list.blocks.map((b) => ({ id: b.id, name: b.name, selector: b.selector })), engageVersion: bVer.id };
  const inputSha = sha(JSON.stringify({ ...base, variant: test.variantDraftSha }));
  if (test.variantBlocksSha) {
    try {
      if ((JSON.parse(await getBlobText(workspaceId, test.variantBlocksSha)) as { inputSha?: string }).inputSha === inputSha) return "unchanged";
    } catch {
      /* 快照读不到：重写 */
    }
  }
  let measured: MeasureResult;
  try {
    const { measureBlocks } = await import("./block-measure.ts");
    measured = await measureBlocks(() => measureInputOf(workspaceId, { pageId, version: cfg.version!, pageUrl: page.publishedUrl!, variant: { source, document: out.document } }));
  } catch (e) {
    log.warn("[landing-pages] 版本 B 的区块坐标这次没量成", { pageId, testId: test.id, err: e instanceof Error ? `${e.name}: ${e.message}` : String(e) });
    return "skipped";
  }
  const byId = new Map(base.blocks.map((b) => [b.id, b]));
  const devices = Object.fromEntries(
    (["PC", "MOBILE"] as const).map((dv) => {
      const m = measured[dv];
      return [dv, { width: m.width, height: m.height, stable: m.stable, blocks: m.blocks.filter((b) => byId.has(b.id)).sort((a, b) => a.yStart - b.yStart).map((b) => ({ id: b.id, name: byId.get(b.id)!.name, yStart: b.yStart, yEnd: b.yEnd })) }];
    }),
  ) as NonNullable<BlockConfigSnapshot["devices"]>;
  const { writeBlockConfig, BlockConfigError } = await import("../integrations/ptengine/blocks.ts");
  try {
    await writeBlockConfig(w.user, w.p, {
      url: base.url,
      name: base.name,
      engageVersion: bVer.id,
      devices: { PC: devices.PC.blocks.map((b) => ({ ...b, selector: blockSelector(b.id) })), MOBILE: devices.MOBILE.blocks.map((b) => ({ ...b, selector: blockSelector(b.id) })) },
    });
  } catch (e) {
    if (e instanceof BlockConfigError) {
      log.warn("[landing-pages] 版本 B 的区块配置没写", { pageId, testId: test.id, code: e.code });
      return "skipped";
    }
    throw e;
  }
  const snapSha = (await putBlob(workspaceId, JSON.stringify({ ...base, devices, inputSha }))).sha;
  await repo(AbTests).update({ id: test.id, workspaceId, status: "running" }, { variantBlocksSha: snapSha });
  await audit(w.user, "landing_page.block_config", pageId, { profileAssetId: cfg.profileAssetId, sid: test.sid, url: base.url, version: base.version, blocks: base.blocks.length, result: "written", abTestId: test.id, engageVersion: bVer.id });
  return "written";
}

/**
 * 接管冲突的区块配置（Task 14 的界面「接管」；明确操作 + 审计）：对页面 edit、编辑者以上（不收 API Key）、对档案 edit；只在状态是 conflict 时记下接管并排一次写入，
 * 否则原样返回现在的状态（重复点、别处已处理）。返回状态。
 */
export async function takeoverBlockConfig(ctx: Context, pageId: string): Promise<{ status: string }> {
  const { loadPage } = await import("./service.ts");
  await loadPage(ctx, pageId, "edit");
  if (ctx.apiKeyId) fail(403, "写 Ptengine 档案需要登录使用，不接受 API Key");
  requireEdit(ctx);
  const st = await repo(LandingPageBlockConfigs).findOne({ where: { pageId, workspaceId: ctx.workspaceId } });
  if (!st || st.status !== "conflict") return { status: st?.status ?? "none" };
  const { loadProfile } = await import("../integrations/ptengine/profiles.ts");
  await loadProfile(ctx, st.profileAssetId, "edit");
  const r = await repo(LandingPageBlockConfigs)
    .createQueryBuilder()
    .update()
    .set({ takeoverBy: ctx.userId, takeoverAt: now(), requestedBy: ctx.userId, keptBy: null, keptAt: null, updatedAt: now() })
    .where(`"pageId" = :p AND "workspaceId" = :ws AND status = 'conflict' AND sid = :sid AND url = :url`, { p: pageId, ws: ctx.workspaceId, sid: st.sid, url: st.url })
    .execute();
  if (!r.affected) return { status: (await repo(LandingPageBlockConfigs).findOne({ where: { pageId, workspaceId: ctx.workspaceId } }))?.status ?? "none" };
  await audit(ctx, "landing_page.block_config_takeover", pageId, { profileAssetId: st.profileAssetId, sid: st.sid, url: st.url, version: st.version });
  await queueBlockConfig(ctx, pageId);
  return { status: "conflict" };
}

/**
 * 冲突时「保留」Ptengine 里原有的区块配置 / 撤回保留（Task 14 发布页与编辑器数据层；明确操作 + 审计）：权限同接管（对页面 edit、编辑者以上、不收 API Key、对档案 edit）。
 * 只在状态是 conflict 时记下（keptBy / keptAt，全团队一致）；保留期间 runBlockConfig 不测量、不写入；改为接管时清掉。否则原样返回现在的状态。
 */
export async function keepBlockConfig(ctx: Context, pageId: string, keep: boolean): Promise<{ status: string }> {
  const { loadPage } = await import("./service.ts");
  await loadPage(ctx, pageId, "edit");
  if (ctx.apiKeyId) fail(403, "写 Ptengine 档案需要登录使用，不接受 API Key");
  requireEdit(ctx);
  const st = await repo(LandingPageBlockConfigs).findOne({ where: { pageId, workspaceId: ctx.workspaceId } });
  if (!st || st.status !== "conflict") return { status: st?.status ?? "none" };
  const { loadProfile } = await import("../integrations/ptengine/profiles.ts");
  await loadProfile(ctx, st.profileAssetId, "edit");
  const r = await repo(LandingPageBlockConfigs)
    .createQueryBuilder()
    .update()
    .set(keep ? { keptBy: ctx.userId, keptAt: now(), updatedAt: now() } : { keptBy: null, keptAt: null, updatedAt: now() })
    .where(`"pageId" = :p AND "workspaceId" = :ws AND status = 'conflict' AND sid = :sid AND url = :url`, { p: pageId, ws: ctx.workspaceId, sid: st.sid, url: st.url })
    .execute();
  if (!r.affected) return { status: (await repo(LandingPageBlockConfigs).findOne({ where: { pageId, workspaceId: ctx.workspaceId } }))?.status ?? "none" };
  await audit(ctx, "landing_page.block_config_keep", pageId, { profileAssetId: st.profileAssetId, sid: st.sid, url: st.url, version: st.version, keep });
  return { status: "conflict" };
}

/**
 * 清理一个旧目标（档案 + 地址）上 Kumi 写的区块。开关关着、那个地址又被别的 Kumi 页面用上、档案不在了：什么都不做。
 * 以当时的发布人身份（编辑者 + 档案 edit），不够或档案要重新连接时只记日志（不能替人写别人的档案）。暂时性错误抛出重试。
 */
export async function runBlockCleanup(workspaceId: string, payload: string | null | undefined): Promise<{ deleted: number | null }> {
  const p = parse<CleanupPayload>(payload);
  if (!p.sid || !p.url || !p.profileAssetId) return { deleted: null };
  const { blockConfigWriteEnabled, deleteKumiBlocks } = await import("../integrations/ptengine/blocks.ts");
  if (!blockConfigWriteEnabled()) return { deleted: null };
  // 那个地址（按 Ptengine 的地址规范化比较）还有 Kumi 页面在用（任何工作空间：同一个档案可能导入进了多个工作空间）：不删。
  // 版本 B 的那一桶是测试专有的（键带版本 B 的编号），地址还在用也照删
  const same = p.engageVersion ? [] : await repo(LandingPageBlockConfigs).find({ where: { sid: p.sid }, select: { pageId: true, url: true } });
  if (same.some((r) => ptengineUrlKey(r.url) === ptengineUrlKey(p.url!))) return { deleted: null };
  const prof = await repo(PtengineProfiles).findOne({ where: { id: p.profileAssetId, workspaceId }, select: { id: true, sid: true } });
  if (!prof || prof.sid !== p.sid) return { deleted: null };
  const w = await writerFor(p.by ?? null, workspaceId, prof.id);
  if ("denied" in w || w.p.row.status !== "connected" || !w.p.row.secret) {
    log.warn("[landing-pages] 旧地址上 Kumi 写的区块没能清理（没有写这个档案的身份或档案要重新连接）", { sid: p.sid, url: p.url });
    return { deleted: null };
  }
  try {
    const deleted = await deleteKumiBlocks(w.user, w.p, p.url, p.engageVersion);
    await audit(w.user, "landing_page.block_config_cleanup", prof.id, { sid: p.sid, url: p.url, ...(p.engageVersion ? { engageVersion: p.engageVersion } : {}), result: "deleted", deleted });
    return { deleted };
  } catch (e) {
    if (transient(e)) throw e;
    const code = String((e as { code?: unknown }).code ?? (e instanceof Error ? e.message : e)).slice(0, 64);
    await audit(w.user, "landing_page.block_config_cleanup", prof.id, { sid: p.sid, url: p.url, ...(p.engageVersion ? { engageVersion: p.engageVersion } : {}), result: "failed", code });
    return { deleted: null };
  }
}

/** 页面彻底删除时：写过区块的旧目标排清理，状态行与任务删掉（server/assets/hooks.ts） */
export async function dropBlockConfig(workspaceId: string, pageId: string): Promise<void> {
  const st = await repo(LandingPageBlockConfigs).findOne({ where: { pageId, workspaceId } });
  await repo(LandingPageBlockConfigs).delete({ pageId, workspaceId });
  if (st?.writtenAt) await queueCleanup(workspaceId, st);
  const { removeJob } = await import("../engine/scheduler.ts");
  await removeJob(workspaceId, BLOCK_CONFIG_JOB, pageId);
}

/** 登记任务种类（server/index.ts 启动时调用；worker 节点认领） */
export async function registerBlockConfigJob(): Promise<void> {
  const { registerJobKind } = await import("../engine/scheduler.ts");
  registerJobKind(BLOCK_CONFIG_JOB, {
    timeoutMs: 180_000,
    async handler(ctx, job) {
      const r = await runBlockConfig(ctx.workspaceId, job.key, job.payload);
      // 推迟重排：连续失败数记进 payload；期间又有新的发布（payload 被换）就按新的马上再跑
      if (r.retry) return { nextRunAt: r.retry.at, payload: { ...parse<JobPayload>(job.payload), fails: r.retry.fails }, expectPayload: job.payload };
      // 页面本身的配置写好了、页面挂着测试中的 A/B 测试：版本 B 的配置桶也写上（开关关着时 runBlockConfig 停在 computed，这里什么都不做）
      if (r.status === "written") await syncVariantBlockConfig(ctx.workspaceId, job.key);
      return { nextRunAt: null };
    },
  });
  registerJobKind(BLOCK_CLEANUP_JOB, {
    timeoutMs: 120_000,
    async handler(ctx, job) {
      await runBlockCleanup(ctx.workspaceId, job.payload);
      return { nextRunAt: null };
    },
  });
}
