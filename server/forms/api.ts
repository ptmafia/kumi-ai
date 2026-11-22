// 表单的管理接口（契约见 shared/forms/api.ts 文件头；服务在 server/forms/service.ts）。登录或 API Key + 工作空间；写 = 编辑者以上。
import type { IncomingMessage, ServerResponse } from "node:http";
import { domainToASCII } from "node:url";
import { z } from "zod";
import { fail, parse, type Context } from "../store";
import { publicBaseUrl } from "../oauth.ts";
import { requestLocale } from "../locale.ts";
import { LOCALES } from "../../shared/forms/form.ts";
import { TEMPLATES } from "../../shared/forms/templates.ts";
import {
  createForm, formLocaleOf, getForm, listForms, listVersions, previewLink, publishForm, resetSubmitKey, rollbackForm, saveDraft, setFormStatus, updateSettings, versionDiff,
} from "./service.ts";

type Helpers = { send: (res: ServerResponse, data: unknown, status?: number) => void; json: (req: IncomingMessage, max?: number) => Promise<any> };

const DRAFT_MAX = 600 * 1024;
const templateIds = TEMPLATES.map((t) => t.id) as [string, ...string[]];
const localeEnum = z.enum(LOCALES);

const collectSchema = z
  .object({
    localeDetection: z.enum(["browser", "page", "fixed"]),
    closesAt: z.string().max(40).nullable(),
    maxResponses: z.number().int().positive().max(10_000_000).nullable(),
    oncePerBrowser: z.boolean(),
    submitMode: z.enum(["step", "final"]),
    saveProgress: z.boolean(),
    allowedOrigins: z.array(z.string().max(300)).max(50),
    forward: z
      .object({
        enabled: z.boolean(),
        url: z.string().max(2000),
        method: z.enum(["POST", "PUT"]),
        headers: z.array(z.object({ name: z.string().max(100), value: z.string().max(2000) })).max(20),
      })
      .partial(),
    /** 填写进度保留多久：7 / 14 / 30 天，0 = 永久 */
    progressDays: z.union([z.literal(0), z.literal(7), z.literal(14), z.literal(30)]),
    /** 推送到 Shopify（shared/forms/shopify.ts ShopifySync；normalizeShopifySync 清洗，公开端下发前去掉） */
    shopify: z.record(z.string(), z.unknown()).nullable(),
  })
  .partial()
  .strict();

const settingsBody = z
  .object({
    settings: z
      .object({
        collect: collectSchema.optional(),
        events: z.array(z.record(z.string(), z.unknown())).max(50).optional(),
        ontology: z.object({ responses: z.boolean(), leads: z.boolean() }).partial().strict().optional(),
      })
      .strict(),
  })
  .strict();

export async function handleFormsApi(req: IncomingMessage, res: ServerResponse, ctx: Context, parts: string[], method: string, h: Helpers): Promise<boolean> {
  const { send, json } = h;
  const base = publicBaseUrl(req);
  const ui = requestLocale(req);
  if (parts.length === 1 && method === "GET") return send(res, { forms: await listForms(ctx) }), true;
  if (parts.length === 1 && method === "POST") {
    const b = parse(
      z.object({ name: z.string().max(200), template: z.enum(templateIds).optional(), def: z.unknown().optional(), locale: localeEnum.optional() }).strict(),
      await json(req, DRAFT_MAX),
    );
    const r = await createForm(ctx, { name: b.name, template: b.template as never, def: b.def, locale: b.locale ?? formLocaleOf(ui) }, ui);
    return send(res, await getForm(ctx, r.id, base)), true;
  }
  if (!parts[1]) return false;
  if (parts.length === 2 && parts[1] === "import" && method === "POST") {
    const b = parse(z.object({ json: z.union([z.string().max(IMPORT_MAX), z.record(z.string(), z.unknown())]) }).strict(), await json(req, IMPORT_MAX));
    const { importForm } = await import("./import.ts");
    return send(res, await importForm(ctx, b.json, base, ui)), true;
  }
  const id = decodeURIComponent(parts[1]);
  const sub = parts[2];
  if (parts.length === 2 && method === "GET") {
    const f = await getForm(ctx, id, base);
    // 登录用户打开表单：在后台补写还没写进本体的答卷（类型之后才发布、所有者之后才同意保存联系方式的情况；匿名提交不触发）
    void import("./ontology.ts")
      .then((m) => m.backfillFormObjects(ctx.workspaceId, f.id))
      .catch((e) => console.warn("[forms] 补写本体对象失败：" + (e instanceof Error ? e.message : String(e))));
    return send(res, f), true;
  }
  if (parts.length === 3 && sub === "draft" && method === "PUT") {
    const b = parse(z.object({ baseRev: z.number().int().nonnegative(), def: z.unknown() }).strict(), await json(req, DRAFT_MAX));
    return send(res, await saveDraft(ctx, id, b.baseRev, b.def, ui)), true;
  }
  if (parts.length === 3 && sub === "settings" && method === "PUT") {
    const b = parse(settingsBody, await json(req, 128 * 1024));
    await updateSettings(ctx, id, b.settings as never, ui);
    return send(res, await getForm(ctx, id, base)), true;
  }
  if (parts.length === 3 && sub === "allowed-origins" && method === "POST") {
    // 追加一个允许的来源（原子：别人同时改了设置也不覆盖）
    const b = parse(z.object({ origin: z.string().min(1).max(300) }).strict(), await json(req, 2048));
    const { addAllowedOrigin } = await import("./service.ts");
    return send(res, { allowedOrigins: await addAllowedOrigin(ctx, id, b.origin) }), true;
  }
  if (parts.length === 3 && sub === "publish" && method === "POST") {
    const b = parse(z.object({ note: z.string().max(500).optional() }).strict(), (await json(req, 8 * 1024)) ?? {});
    return send(res, await publishForm(ctx, id, base, b.note)), true;
  }
  if (parts.length === 3 && sub === "status" && method === "POST") {
    const b = parse(z.object({ status: z.enum(["collecting", "paused"]) }).strict(), await json(req, 1024));
    await setFormStatus(ctx, id, b.status);
    return send(res, await getForm(ctx, id, base)), true;
  }
  if (parts.length === 3 && sub === "versions" && method === "GET") return send(res, { versions: await listVersions(ctx, id) }), true;
  if (parts.length === 5 && sub === "versions" && parts[4] === "diff" && method === "GET") return send(res, await versionDiff(ctx, id, decodeURIComponent(parts[3]), ui)), true;
  if (parts.length === 3 && sub === "rollback" && method === "POST") {
    const b = parse(z.object({ version: z.number().int().positive() }).strict(), await json(req, 1024));
    return send(res, await rollbackForm(ctx, id, b.version, base, ui)), true;
  }
  if (parts.length === 3 && sub === "preview-link" && (method === "POST" || method === "DELETE")) return send(res, await previewLink(ctx, id, base, method === "DELETE")), true;
  if (parts.length === 3 && sub === "submit-key" && method === "POST") return send(res, await resetSubmitKey(ctx, id)), true;
  if (parts.length === 3 && sub === "test-submit" && method === "POST") {
    const { row } = await (await import("./service.ts")).loadForm(ctx, id, "edit");
    return send(res, await (await import("./public.ts")).testSubmission(row.id, row.workspaceId, ui)), true;
  }
  if (parts.length === 3 && sub === "preview-html" && method === "GET") return send(res, await (await import("./preview.ts")).formPreviewHtml(ctx, id)), true;
  if (sub === "shopify") return handleShopify(req, res, ctx, id, parts, method, h);
  if (parts.length === 3 && sub === "preview-image" && method === "GET") {
    const url = new URL(req.url || "/", "http://localhost").searchParams.get("url") ?? "";
    return send(res, await (await import("./preview.ts")).formPreviewImage(ctx, id, url)), true;
  }
  return handleAnalytics(req, res, ctx, id, parts, method, h, ui);
}

/**
 * 推送到 Shopify（server/forms/shopify.ts）：连接自检、店里的顾客字段、推送预览、推送记录、手动重推。
 * 配置本身随设置保存（PUT /forms/:id/settings 的 collect.shopify）；连接用工作空间里已有的 Shopify 集成。
 */
async function handleShopify(req: IncomingMessage, res: ServerResponse, ctx: Context, id: string, parts: string[], method: string, h: Helpers): Promise<boolean> {
  const { send, json } = h;
  const S = await import("./shopify.ts");
  const { loadForm, settingsOf, draftOf } = await import("./service.ts");
  const query = new URL(req.url || "/", "http://localhost").searchParams;
  if (parts.length === 4 && parts[3] === "status" && method === "GET") {
    const { row } = await loadForm(ctx, id);
    // 真去 Shopify 查权限只给有编辑权限的人
    const canEdit = await loadForm(ctx, id, "edit").then(() => true, () => false);
    return send(res, await S.connectionStatus(ctx, settingsOf(row).collect.shopify, canEdit)), true;
  }
  if (parts.length === 4 && parts[3] === "customer-fields" && method === "GET") {
    const { row } = await loadForm(ctx, id, "edit");
    return send(res, await S.customerFields(ctx, settingsOf(row).collect.shopify)), true;
  }
  if (parts.length === 4 && parts[3] === "preview" && method === "POST") {
    const { row } = await loadForm(ctx, id);
    const b = parse(z.object({ settings: z.record(z.string(), z.unknown()), answers: z.record(z.string(), z.unknown()).optional() }).strict(), await json(req, 64 * 1024));
    return send(res, { plan: S.previewPlan(draftOf(row), b) }), true;
  }
  if (parts.length === 4 && parts[3] === "records" && method === "GET") {
    const { row } = await loadForm(ctx, id);
    return send(res, await S.listRecords(row, query.get("take"))), true;
  }
  if (parts.length === 6 && parts[3] === "records" && parts[5] === "retry" && method === "POST") {
    const { row } = await loadForm(ctx, id, "edit");
    return send(res, { record: await S.retryRecord(row, decodeURIComponent(parts[4]!)) }), true;
  }
  return false;
}

const IMPORT_MAX = 16 * 1024 * 1024;
const askBody = z.object({ ask: z.string().min(1).max(2000) }).strict();

/** 分析：统计、答卷、导出、AI 翻译、AI 报告（server/forms/{analytics,export,translate,report}.ts） */
async function handleAnalytics(req: IncomingMessage, res: ServerResponse, ctx: Context, id: string, parts: string[], method: string, h: Helpers, ui: ReturnType<typeof requestLocale>): Promise<boolean> {
  const { send, json } = h;
  const sub = parts[2];
  const query = new URL(req.url || "/", "http://localhost").searchParams;
  const A = () => import("./analytics.ts");
  const R = () => import("./report.ts");
  if (parts.length === 3 && sub === "stats" && method === "GET") {
    const { formStats, filterFromQuery } = await A();
    const stats = await formStats(ctx, id, filterFromQuery(query), ui);
    // 打开分析页：在后台补写还没写进本体的答卷（同 GET /forms/:id）
    void import("./ontology.ts")
      .then((m) => m.backfillFormObjects(ctx.workspaceId, id))
      .catch((e) => console.warn("[forms] 补写本体对象失败：" + (e instanceof Error ? e.message : String(e))));
    return send(res, stats), true;
  }
  if (parts.length === 3 && sub === "responses" && method === "GET") {
    const { filterFromQuery } = await A();
    return send(res, await (await import("./responses.ts")).listResponses(ctx, id, filterFromQuery(query))), true;
  }
  if (parts.length === 4 && sub === "responses" && method === "GET") return send(res, await (await import("./responses.ts")).responseDetail(ctx, id, decodeURIComponent(parts[3]!), ui)), true;
  if (parts.length === 4 && sub === "responses" && method === "DELETE") {
    await (await import("./responses.ts")).deleteResponse(ctx, id, decodeURIComponent(parts[3]!));
    return send(res, { ok: true }), true;
  }
  if (parts.length === 3 && sub === "export" && method === "GET") {
    const format = query.get("format") ?? "csv";
    if (format === "json") {
      const { exportFormJson } = await import("./export.ts");
      return send(res, (await exportFormJson(ctx, id, query.get("responses") === "1")).file), true;
    }
    if (format !== "csv" && format !== "xlsx") fail(400, "导出格式只支持 CSV、XLSX 或 JSON");
    const { filterFromQuery } = await A();
    const { exportTable, toCsv, toXlsx, sendFile } = await import("./export.ts");
    const t = await exportTable(ctx, id, filterFromQuery(query));
    if (format === "csv") sendFile(res, toCsv(t.header, t.rows), "text/csv; charset=utf-8", t.title, "csv");
    else sendFile(res, toXlsx(t.header, t.rows), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", t.title, "xlsx");
    return true;
  }
  if (parts.length === 3 && sub === "translate" && method === "POST") {
    const b = parse(z.object({ locales: z.array(z.string().max(10)).min(1).max(6), baseRev: z.number().int().nonnegative().optional() }).strict(), await json(req, 4 * 1024));
    const { translateForm } = await import("./translate.ts");
    return send(res, await translateForm(ctx, id, b, ui)), true;
  }
  if (parts.length === 3 && sub === "reports" && method === "GET") return send(res, { reports: await (await R()).listReports(ctx, id) }), true;
  if (parts.length === 3 && sub === "reports" && method === "POST") {
    const b = parse(askBody, await json(req, 16 * 1024));
    return send(res, await (await R()).createReport(ctx, id, b.ask, ui)), true;
  }
  if (parts.length === 4 && sub === "reports" && method === "DELETE") {
    await (await R()).deleteReport(ctx, id, decodeURIComponent(parts[3]!));
    return send(res, { ok: true }), true;
  }
  if (parts.length === 5 && sub === "reports" && parts[4] === "followup" && method === "POST") {
    const b = parse(askBody, await json(req, 16 * 1024));
    return send(res, await (await R()).followupReport(ctx, id, decodeURIComponent(parts[3]!), b.ask, ui)), true;
  }
  if (parts.length === 5 && sub === "reports" && parts[4] === "html" && method === "GET") {
    const { reportHtmlFor } = await R();
    const { sendFile } = await import("./export.ts");
    const r = await reportHtmlFor(ctx, id, decodeURIComponent(parts[3]!), ui);
    sendFile(res, new TextEncoder().encode(r.html), "text/html; charset=utf-8", r.title, "html");
    return true;
  }
  return false;
}

/**
 * GET /api/landing-pages/:id/form-origins?domainId=（设计 2026-11-22-domains.md §3.7「表单内嵌」）：页面（草稿 + 线上那一版）里内嵌的 Kumi 表单，
 * 设了「允许的来源」却不含客户域名的会挡住页面上的提交（embed.js 的 api 模式从页面的源直接提交）。domainId 不给 = 页面现在绑的域名；都没有时 origin 为 null。
 * 只列设了允许来源的表单（没设 = 谁都能提交）；看不到的表单不列。一键加入走表单设置的写接口（PUT /api/forms/:id/settings 的 collect.allowedOrigins）。
 */
export async function formOriginsCheck(ctx: Context, pageId: string, domainId: string | null): Promise<{ origin: string | null; forms: { id: string; name: string; allowedOrigins: string[]; allowed: boolean; canEdit: boolean }[] }> {
  const { loadPage, versionSource } = await import("../landing-pages/service.ts");
  const { row } = await loadPage(ctx, pageId, "view");
  const id = domainId || row.domainId;
  if (!id) return { origin: null, forms: [] };
  const { loadDomain } = await import("../domains/service.ts");
  const { row: d } = await loadDomain(ctx, id, "view");
  const { domainOrigin } = await import("../../shared/domains/path.ts");
  const origin = domainOrigin(d.host, (await import("../engine/cloudflare-platform.ts")).domainEdge());
  const { referencesIn } = await import("../landing-pages/components.ts");
  const ids = new Set(referencesIn(row.draft).forms);
  if (row.publishedVersion) {
    const { repo } = await import("../db/data-source.ts");
    const { LandingPageVersions } = await import("../db/entities.ts");
    const v = await repo(LandingPageVersions).findOne({ where: { pageId: row.id, version: row.publishedVersion } });
    if (v) for (const f of referencesIn(await versionSource(v)).forms) ids.add(f);
  }
  const { loadForm, settingsOf } = await import("./service.ts");
  const { originAllowed } = await import("./public.ts");
  const { atLeast } = await import("../assets/acl.ts");
  const forms: { id: string; name: string; allowedOrigins: string[]; allowed: boolean; canEdit: boolean }[] = [];
  for (const fid of [...ids].slice(0, 50)) {
    const f = await loadForm(ctx, fid, "view").catch(() => null);
    if (!f) continue;
    const list = settingsOf(f.row).collect.allowedOrigins.filter((x) => x.trim());
    if (!list.length) continue;
    // 两边都按 ASCII 主机比（允许来源里可能写的是中文 / 日文域名，客户域名在库里是 punycode）
    forms.push({ id: fid, name: f.asset.name, allowedOrigins: list, allowed: originAllowed(origin, list.map(asciiOrigin)), canEdit: atLeast(f.asset.permission, "edit") && ctx.role !== "viewer" && ctx.role !== "member" });
  }
  return { origin, forms };
}

/** 允许来源的一项 → 主机转成 ASCII（punycode）；通配的 *. 前缀与端口保留，认不出的原样返回 */
function asciiOrigin(raw: string): string {
  // i18n-ignore：结构 · 来源的 scheme://[*.]host[:port] 形状（与语言无关）
  const m = /^(https?:\/\/)(\*\.)?([^/:]+)(:\d+)?\/*$/i.exec(raw.trim());
  if (!m) return raw;
  const ascii = domainToASCII(m[3]!.toLowerCase());
  return ascii ? `${m[1]}${m[2] ?? ""}${ascii}${m[4] ?? ""}` : raw;
}
