// 落地页的管理接口（契约见 shared/landing-pages/api.ts 文件头）。登录或 API Key + 工作空间；读按资产权限，写 = 编辑者以上。
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { fail, parse, type Context } from "../store";
import { publicBaseUrl } from "../oauth.ts";
import { requestLocale } from "../locale.ts";
import { log } from "../log";
import { GOAL_ID_RE } from "../../shared/landing-pages/block-metrics.ts";
import { createPage, getPage, listPages, listVersions, loadPage, restoreVersion, saveDraft, saveVersion, updateSettings, versionHtml } from "./service.ts";

type Helpers = { send: (res: ServerResponse, data: unknown, status?: number) => void; json: (req: IncomingMessage, max?: number) => Promise<any> };

const DRAFT_MAX = 3 * 1024 * 1024;
/** 代码标签整份（合计 64KB 上限，JSON 转义后会变大） */
const CODE_BODY_MAX = 256 * 1024;
/** SEO 与分享的一处改动（服务端再按 shared/landing-pages/seo.ts normalizeSeo 归一：长度、去重、只收图片资产地址） */
const seoPatch = z
  .object({
    title: z.string().max(400),
    description: z.string().max(800),
    keywords: z.array(z.string().max(200)).max(60),
    faviconUrl: z.string().max(400),
    og: z.object({ title: z.string().max(400), description: z.string().max(800), imageUrl: z.string().max(400) }).partial().strict(),
    noIndex: z.boolean(),
    canonical: z.string().max(600),
  })
  .partial()
  .strict();
const versionParam = (s: string | null): number | null => {
  if (s === null || s === "") return null;
  const n = Number(s);
  if (!Number.isInteger(n) || n <= 0) fail(400, "版本号不对", undefined, { code: "invalid_version" });
  return n;
};

export async function handleLandingPagesApi(req: IncomingMessage, res: ServerResponse, ctx: Context, parts: string[], method: string, h: Helpers): Promise<boolean> {
  const { send, json } = h;
  const base = publicBaseUrl(req);
  const ui = requestLocale(req);
  const query = new URL(req.url || "/", "http://localhost").searchParams;
  if (parts.length === 1 && method === "GET") return send(res, { pages: await listPages(ctx) }), true;
  if (parts.length === 1 && method === "POST") {
    // designSpecId：新建时选的设计规范（不给 = 工作空间最近的一套，"none" = 不用）
    const b = parse(z.object({ name: z.string().max(200), source: z.string().max(DRAFT_MAX).optional(), lang: z.string().max(20).optional(), designSpecId: z.string().max(80).nullable().optional() }).strict(), await json(req, DRAFT_MAX + 4096));
    // 带着源新建（复制等）且没指定规范时不套规范；空白页不指定 = 工作空间最近的一套
    const r = await createPage(ctx, { ...b, designSpecId: b.designSpecId !== undefined ? b.designSpecId : b.source ? "none" : undefined }, ui);
    return send(res, await getPage(ctx, r.id, base)), true;
  }
  if (!parts[1]) return false;
  // 导入网页（server/landing-pages/import.ts；设计 §7「导入」）：发起 / 查看 / 预览 / 重试 / 提交 / 删除，只给发起的人
  if (parts[1] === "imports") return handleImports(req, res, ctx, parts, method, h, ui, base);
  // 文件夹的代码标签（server/landing-pages/code.ts；设计 §7「代码继承」、§10-4）
  if (parts[1] === "folder-code" && parts[2]) {
    const folderId = decodeURIComponent(parts[2]);
    const C = await import("./code.ts");
    if (parts.length === 3 && method === "GET") return send(res, await C.folderCodeView(ctx, folderId)), true;
    if (parts.length === 3 && method === "PUT") {
      const b = parse(z.object({ snippets: z.array(z.unknown()).max(60), baseSha: z.string().max(64), confirmed: z.boolean().optional() }).strict(), await json(req, CODE_BODY_MAX));
      return send(res, await C.saveFolderCode(ctx, folderId, b, ui)), true;
    }
    if (parts.length === 4 && parts[3] === "redeploy" && method === "POST") {
      const b = parse(z.object({ mode: z.enum(["retry", "continue"]) }).strict(), await json(req, 1024));
      return send(res, await C.retryRedeploy(ctx, folderId, b.mode, ui)), true;
    }
    return false;
  }
  const id = decodeURIComponent(parts[1]);
  const sub = parts[2];
  // A/B 测试的前提检查与新建、这一页的测试列表（server/abtests/api.ts）
  if ((sub === "ab-tests" || sub === "ab-test-prereq") && (await (await import("../abtests/api.ts")).handlePageAbTests(req, res, ctx, id, parts.slice(2), method, h))) return true;
  if (parts.length === 2 && method === "GET") {
    const page = await getPage(ctx, id, base);
    // 类型在页面发布之后才进本体时：打开这页就在后台补写「落地页」对象与每日数据（失败只记日志，不挡读取）
    if (page.status === "published")
      void import("./ontology.ts")
        .then((O) => O.catchUpOntology(ctx.workspaceId, page.id, ctx))
        .catch((e) => log.warn("[landing-pages] 补写本体失败", { err: e instanceof Error ? e.message : String(e) }));
    return send(res, page), true;
  }
  if (parts.length === 3 && sub === "draft" && method === "PUT") {
    const b = parse(z.object({ baseRev: z.number().int().nonnegative(), source: z.string().max(DRAFT_MAX) }).strict(), await json(req, DRAFT_MAX + 4096));
    // 服务端改写过的源（外链图片入库）推回编辑器：字体地址按当前访问地址（shared/fonts/files.ts rebaseFontUrls）
    const saved = await saveDraft(ctx, id, b.baseRev, b.source, ui);
    const { rebaseFontUrls } = await import("../../shared/fonts/files.ts");
    return send(res, saved.source !== undefined ? { ...saved, source: rebaseFontUrls(saved.source, base) } : saved), true;
  }
  // 编辑器「套用设计规范」：一笔 AI 编辑层事务（server/design-spec/landing.ts）；baseRev 过期 409 stale_rev
  if (parts.length === 3 && sub === "design-spec" && method === "POST") {
    const b = parse(z.object({ specId: z.string().min(1).max(80), baseRev: z.number().int().nonnegative() }).strict(), await json(req, 4096));
    const { applySpecToPage } = await import("../design-spec/landing.ts");
    return send(res, await applySpecToPage(ctx, id, b.specId, b.baseRev, ui)), true;
  }
  if (parts.length === 3 && sub === "settings" && method === "PUT") {
    const b = parse(z.object({ settings: z.object({ goal: z.string().max(200), previewFrames: z.array(z.number().int()).max(6), seo: seoPatch, analysisGoal: z.string().regex(GOAL_ID_RE).nullable() }).partial().strict() }).strict(), await json(req, 16 * 1024));
    await updateSettings(ctx, id, b.settings, ui);
    return send(res, await getPage(ctx, id, base)), true;
  }
  // 页面的代码标签：继承来的 + 自己的、本页停用（code.ts）；改了即时对线上生效
  if (parts.length === 3 && sub === "code" && method === "GET") return send(res, await (await import("./code.ts")).pageCodeView(ctx, id)), true;
  if (parts.length === 3 && sub === "code" && method === "PUT") {
    const b = parse(z.object({ snippets: z.array(z.unknown()).max(60).optional(), disabledInherited: z.array(z.string().max(64)).max(200).optional(), baseHash: z.string().max(64).optional() }).strict(), await json(req, CODE_BODY_MAX));
    return send(res, await (await import("./code.ts")).savePageCode(ctx, id, b, ui)), true;
  }
  // 从企划做成的页面：编辑器第一次打开时读走开场指令（预填进 AI 输入框，不自动发送；读一次即清）
  if (parts.length === 3 && sub === "plan-kickoff" && method === "POST") return send(res, await (await import("../plans/handoff.ts")).takeKickoff(ctx, id, ui)), true;
  // 导入网页建的页：页面检查里的还原风险「知道了」
  if (parts.length === 4 && sub === "import-risks" && parts[3] === "dismiss" && method === "POST") {
    await (await import("./import.ts")).dismissImportRisks(ctx, id);
    return send(res, await getPage(ctx, id, base)), true;
  }
  // SEO 与分享（server/landing-pages/seo.ts）、页面体检（audit.ts）
  // AI 写 / AI 体检 / 一键优化都是后台任务（seo-ai.ts）：发起立即 202，进度与结果看 GET …/ai-check
  if (parts.length === 4 && sub === "seo" && parts[3] === "ai-write" && method === "POST") return send(res, await (await import("./seo-ai.ts")).startAiTask(ctx, id, "write", {}, ui), 202), true;
  if (parts.length === 3 && sub === "ai-check" && method === "GET") {
    const { row } = await loadPage(ctx, id);
    return send(res, await (await import("./seo-ai.ts")).aiCheckState(row, ui)), true;
  }
  if (parts.length === 3 && sub === "ai-check" && method === "POST") {
    const b = parse(z.object({ kinds: z.array(z.enum(["seo", "geo"])).max(2).optional() }).strict(), (await json(req, 1024)) ?? {});
    return send(res, await (await import("./seo-ai.ts")).startAiTask(ctx, id, "check", { ...(b.kinds ? { kinds: b.kinds } : {}) }, ui), 202), true;
  }
  if (parts.length === 4 && sub === "ai-check" && parts[3] === "optimize" && method === "POST") {
    const b = parse(z.object({ faq: z.boolean().optional() }).strict(), (await json(req, 1024)) ?? {});
    return send(res, await (await import("./seo-ai.ts")).startAiTask(ctx, id, "optimize", { faq: !!b.faq }, ui), 202), true;
  }
  if (parts.length === 5 && sub === "revisions" && parts[4] === "undo" && method === "POST") {
    const rev = Number(parts[3]);
    if (!Number.isInteger(rev) || rev <= 0) fail(400, "修订号不对", undefined, { code: "invalid_rev" });
    await (await import("./seo.ts")).undoRevisions(ctx, id, [rev]);
    return send(res, await getPage(ctx, id, base)), true;
  }
  // 一次撤回几笔（一键优化 = 修补 + 插入的常见问题）
  if (parts.length === 4 && sub === "revisions" && parts[3] === "undo" && method === "POST") {
    const b = parse(z.object({ revs: z.array(z.number().int().positive()).min(1).max(5) }).strict(), await json(req, 1024));
    await (await import("./seo.ts")).undoRevisions(ctx, id, b.revs);
    return send(res, await getPage(ctx, id, base)), true;
  }
  if (parts.length === 3 && sub === "audit" && method === "GET") return send(res, await (await import("./audit.ts")).pageAudit(ctx, id, { fresh: query.get("fresh") === "1" })), true;
  if (parts.length === 3 && sub === "versions" && method === "POST") {
    const b = parse(z.object({ note: z.string().max(500).optional() }).strict(), (await json(req, 8 * 1024)) ?? {});
    return send(res, await saveVersion(ctx, id, b.note ?? null)), true;
  }
  if (parts.length === 3 && sub === "versions" && method === "GET") return send(res, { versions: await listVersions(ctx, id) }), true;
  if (parts.length === 5 && sub === "versions" && parts[4] === "html" && method === "GET") return send(res, await versionHtml(ctx, id, Number(parts[3]))), true;
  if (parts.length === 5 && sub === "versions" && parts[4] === "source" && method === "GET") return send(res, await (await import("./service.ts")).versionSourceOf(ctx, id, Number(parts[3]))), true;
  if (parts.length === 5 && sub === "versions" && parts[4] === "restore" && method === "POST") return send(res, await restoreVersion(ctx, id, Number(parts[3]), ui)), true;
  if (parts.length === 3 && sub === "check" && method === "GET") return send(res, await (await import("./service.ts")).checkPage(ctx, id, ui)), true;
  if (parts.length === 3 && sub === "publish" && method === "POST") {
    // domainId / path：发到客户域名（null = 回到 Kumi 默认地址；不给 = 照现在的绑定）
    const b = parse(z.object({ version: z.number().int().positive().optional(), note: z.string().max(500).optional(), domainId: z.string().max(80).nullable().optional(), path: z.string().max(1000).optional() }).strict(), (await json(req, 8 * 1024)) ?? {});
    return send(res, await (await import("./publish.ts")).publishPage(ctx, id, b, ui)), true;
  }
  // Ptengine 区块配置冲突时「接管」（这个地址已有不是 Kumi 写的区块；明确操作 + 审计，blocks.ts takeoverBlockConfig）
  if (parts.length === 4 && sub === "block-config" && parts[3] === "takeover" && method === "POST") {
    parse(z.object({ confirm: z.literal(true) }).strict(), await json(req, 1024));
    return send(res, await (await import("./blocks.ts")).takeoverBlockConfig(ctx, id)), true;
  }
  // 冲突时「保留」Ptengine 里原有的区块配置 / 撤回保留（权限同接管；记在服务端、全团队一致，保留期间不写入；blocks.ts keepBlockConfig）
  if (parts.length === 4 && sub === "block-config" && parts[3] === "keep" && method === "POST") {
    const b = parse(z.object({ keep: z.boolean() }).strict(), await json(req, 1024));
    return send(res, await (await import("./blocks.ts")).keepBlockConfig(ctx, id, b.keep)), true;
  }
  // 页面级热图深链（开关 PTENGINE_HEATMAP_LINK；对页面 edit、对档案 view，要登录；heatmap.ts）
  if (parts.length === 3 && sub === "heatmap-link" && method === "POST") {
    const b = parse(z.object({ device: z.enum(["pc", "phone"]) }).strict(), await json(req, 1024));
    return send(res, await (await import("./heatmap.ts")).heatmapLink(ctx, id, b.device, ui)), true;
  }
  // Ptengine 分析状态与区块数据（block-metrics.ts；对页面 view，取数还要对档案 view）。区块配置写不进去时以调用者身份重写一次（denied / failed / 需要触发）
  if (parts.length === 3 && sub === "analysis" && method === "GET") return send(res, await (await import("./block-metrics.ts")).analysisState(ctx, id)), true;
  // 只读重新检查档案的新版分析开通情况（对页面与档案有 view；同一档案每分钟一次，跨节点）
  if (parts.length === 4 && sub === "analysis" && parts[3] === "recheck" && method === "POST") {
    parse(z.object({}).strict(), (await json(req, 1024)) ?? {});
    return send(res, await (await import("./block-metrics.ts")).recheckV5(ctx, id)), true;
  }
  if (parts.length === 3 && sub === "block-metrics" && method === "GET") {
    // 只收这些参数：站点（sid）从页面所在域名的档案推出来，调用方不能指定
    const q = parse(
      z
        .object({
          device: z.enum(["pc", "phone"]),
          range: z.enum(["since_version", "7d", "30d", "custom"]).optional(),
          from: z.string().max(10).optional(),
          to: z.string().max(10).optional(),
          version: z.coerce.number().int().positive().optional(),
          goal: z.string().max(64).optional(),
          fresh: z.enum(["1", "true"]).optional(),
        })
        .strict(),
      Object.fromEntries(query),
    );
    return send(res, await (await import("./block-metrics.ts")).blockMetrics(ctx, id, { ...q, fresh: !!q.fresh })), true;
  }
  if (parts.length === 4 && sub === "block-config" && parts[3] === "retry" && method === "POST") {
    parse(z.object({}).strict(), (await json(req, 1024)) ?? {});
    return send(res, await (await import("./block-metrics.ts")).retryBlockConfig(ctx, id)), true;
  }
  // AI 读区块数据给的改动建议（block-tools.ts）：卡上每条的状态；采用 = 一笔可撤回修订（撤回走 revisions/:rev/undo）
  if (parts.length === 3 && sub === "block-suggestions" && method === "GET") {
    const q = parse(z.object({ session: z.string().min(1).max(80), step: z.string().min(1).max(120) }).strict(), Object.fromEntries(query));
    return send(res, await (await import("./block-tools.ts")).blockSuggestionStates(ctx, id, q.session, q.step, ui)), true;
  }
  if (parts.length === 4 && sub === "block-suggestions" && parts[3] === "adopt" && method === "POST") {
    if (ctx.apiKeyId) fail(403, "采用建议需要登录使用，不接受 API Key");
    const b = parse(z.object({ sessionId: z.string().min(1).max(80), stepId: z.string().min(1).max(120), key: z.string().regex(/^s[1-9]$/) }).strict(), await json(req, 2048));
    return send(res, await (await import("./block-tools.ts")).adoptBlockSuggestion(ctx, id, b, ui)), true;
  }
  if (parts.length === 3 && sub === "unpublish" && method === "POST") {
    await (await import("./publish.ts")).unpublishPage(ctx, id, ui);
    return send(res, await getPage(ctx, id, base)), true;
  }
  if (parts.length === 3 && sub === "address" && method === "POST") {
    // { slug } 改 Kumi 地址标识；{ domainId, path } 换到客户域名（domainId: null 回到 Kumi 默认地址）。返回页面记录，发到了新地址时多一项 publish（PublishResult）
    const b = parse(z.object({ slug: z.string().max(60).optional(), domainId: z.string().max(80).nullable().optional(), path: z.string().max(1000).optional() }).strict(), await json(req, 4096));
    if ((b.slug === undefined) === (b.domainId === undefined)) fail(400, "要给新地址：slug，或 domainId（可为 null）与 path", undefined, { code: "invalid_address" });
    const r = await (await import("./publish.ts")).changeAddress(ctx, id, b, ui);
    return send(res, { ...(await getPage(ctx, id, base)), ...(r ? { publish: r } : {}) }), true;
  }
  // 页面里内嵌表单的「允许来源」是否已含客户域名（发布到域名前后检查；一键加入用表单设置的写接口 PUT /api/forms/:id/settings）
  if (parts.length === 3 && sub === "form-origins" && method === "GET") return send(res, await (await import("../forms/api.ts")).formOriginsCheck(ctx, id, query.get("domainId"))), true;
  if (parts.length === 3 && sub === "media" && method === "POST") {
    const { row } = await loadPage(ctx, id, "edit");
    const M = await import("./media.ts");
    const body = await (await import("../images/api.ts")).uploadOf(req, json);
    return send(res, "url" in body ? await M.storeMediaFromUrl(ctx, row.id, body.url) : await M.storeMedia(ctx, row.id, body.bytes), 201), true;
  }
  if (parts.length === 3 && sub === "zip" && method === "GET") {
    const E = await import("./exports.ts");
    const z2 = await E.zipOf(ctx, id, versionParam(query.get("version")));
    E.sendDownload(res, z2.bytes, "application/zip", z2.name, "zip");
    return true;
  }
  if (parts.length === 3 && sub === "copy-to-assets" && method === "POST") return send(res, await (await import("./exports.ts")).copyToAssets(ctx, id, versionParam(query.get("version")))), true;
  if (parts.length === 3 && sub === "components" && method === "GET") {
    // 编辑器的库组件目录（R1 onLibraryComponentsNeeded → R2 provideLibraryComponents）：按调用者可见性，取不到的记进 missing
    await loadPage(ctx, id);
    const ids = (query.get("ids") ?? "").split(",").map((s) => s.trim()).filter(Boolean).slice(0, 200);
    return send(res, await (await import("./components.ts")).catalogFor(ctx, ids)), true;
  }
  if (parts.length === 3 && sub === "stats" && method === "GET") return send(res, await (await import("./exports.ts")).pageStats(ctx, id, { from: query.get("from"), to: query.get("to"), days: query.has("days") ? Number(query.get("days")) : null })), true;
  return false;
}

const componentBody = z
  .object({ name: z.string().max(120), html: z.string().max(220 * 1024), css: z.string().max(220 * 1024).optional(), js: z.string().max(220 * 1024).optional(), settings: z.array(z.unknown()).max(50).optional(), defaultSettings: z.record(z.string(), z.unknown()).optional() })
  .strict();

/**
 * 落地页组件（资产 lp_component，设计 §16；server/landing-pages/components.ts）：
 *   GET /api/lp-components?q=   → { components }（看得到的，按名字 / 说明搜）
 *   POST /api/lp-components     { name, html, css?, js?, settings?, defaultSettings? } → { id }
 *   GET /api/lp-components/:id  → 组件详情（含 usedBy：用到它的、你看得到的落地页）
 *   PUT /api/lp-components/:id  同 POST 的正文 → { id, version? }（改 = 新版本）
 */
export async function handleLpComponentsApi(req: IncomingMessage, res: ServerResponse, ctx: Context, parts: string[], method: string, h: Helpers): Promise<boolean> {
  const { send, json } = h;
  const C = await import("./components.ts");
  if (parts.length === 1 && method === "GET") return send(res, { components: await C.listComponents(ctx, new URL(req.url || "/", "http://localhost").searchParams.get("q")) }), true;
  if (parts.length === 1 && method === "POST") return send(res, await C.saveComponent(ctx, parse(componentBody, await json(req, 800 * 1024)))), true;
  if (parts.length !== 2) return false;
  const id = decodeURIComponent(parts[1]!);
  if (method === "GET") return send(res, await C.getComponent(ctx, id)), true;
  if (method === "PUT") return send(res, await C.saveComponent(ctx, { ...parse(componentBody, await json(req, 800 * 1024)), id })), true;
  return false;
}

/** 读上传的原始字节（超过 max 立即 413，不读完） */
async function rawBody(req: IncomingMessage, max: number, tooLarge: () => never): Promise<Uint8Array> {
  if (Number(req.headers["content-length"]) > max) tooLarge();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > max) tooLarge();
    chunks.push(chunk as Buffer);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

const commitBody = z.object({ name: z.string().max(200), decisions: z.record(z.string().max(20), z.boolean()).optional(), keepPageScripts: z.boolean().optional(), copyright: z.boolean() }).strict();

/**
 * 导入网页：
 *   GET    /api/landing-pages/imports                     → { imports }（我最近的、没转成页面的）
 *   POST   /api/landing-pages/imports?kind=html|zip&name= 正文是文件原始字节（HTML ≤ 10MB / ZIP ≤ 50MB）；或 JSON { url } → ImportView（立即返回，后台解析）
 *   GET    /api/landing-pages/imports/:id                 → ImportView（状态、进度、结果摘要）
 *   GET    /api/landing-pages/imports/:id/preview         → { html }（原页去掉脚本，图片内联成 data:）
 *   POST   /api/landing-pages/imports/:id/retry           → ImportView
 *   POST   /api/landing-pages/imports/:id/commit          { name, decisions?, keepPageScripts?, copyright } → { pageId }
 *   DELETE /api/landing-pages/imports/:id
 */
async function handleImports(req: IncomingMessage, res: ServerResponse, ctx: Context, parts: string[], method: string, h: Helpers, ui: ReturnType<typeof requestLocale>, base: string): Promise<boolean> {
  const { send, json } = h;
  const I = await import("./import.ts");
  if (parts.length === 2 && method === "GET") return send(res, { imports: await I.listImports(ctx, ui) }), true;
  if (parts.length === 2 && method === "POST") {
    const type = String(req.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
    if (type === "application/json") {
      const b = parse(z.object({ url: z.string().min(1).max(2000) }).strict(), await json(req, 4096));
      return send(res, await I.startImport(ctx, { kind: "url", url: b.url }, ui), 202), true;
    }
    if (ctx.role === "viewer") fail(403, "查看者不能导入网页");
    const q = new URL(req.url || "/", "http://localhost").searchParams;
    const kind = q.get("kind") === "zip" ? "zip" : "html";
    const { IMPORT_LIMITS } = await import("../../shared/landing-pages/import.ts");
    const bytes = await rawBody(req, kind === "zip" ? IMPORT_LIMITS.zipBytes : IMPORT_LIMITS.htmlBytes, () => (kind === "zip" ? fail(413, "ZIP 不能超过 50MB", undefined, { code: "too_large" }) : fail(413, "HTML 文件不能超过 10MB", undefined, { code: "too_large" })));
    return send(res, await I.startImport(ctx, { kind, bytes, name: (q.get("name") ?? "").slice(0, 200) }, ui), 202), true;
  }
  const id = decodeURIComponent(parts[2] ?? "");
  if (parts.length === 3 && method === "GET") return send(res, await I.getImport(ctx, id, ui)), true;
  if (parts.length === 3 && method === "DELETE") return await I.deleteImport(ctx, id), send(res, { ok: true }), true;
  if (parts.length === 4 && parts[3] === "preview" && method === "GET") return send(res, await I.importPreview(ctx, id)), true;
  if (parts.length === 4 && parts[3] === "retry" && method === "POST") return send(res, await I.retryImport(ctx, id, ui), 202), true;
  if (parts.length === 4 && parts[3] === "commit" && method === "POST") return send(res, await I.commitImport(ctx, id, parse(commitBody, await json(req, 16 * 1024)), ui, base)), true;
  return false;
}
