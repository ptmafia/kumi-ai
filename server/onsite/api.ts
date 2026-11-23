// 站内触达的管理接口（契约见 shared/onsite/api.ts 文件头；计划 2026-11-22-ptengine-native Task 26）。登录或 API Key + 工作空间；
// 读按这条自己的可见范围，写 = 编辑者以上 + 对这条 edit。回收站与彻底删除走资产接口。
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { fail, parse, type Context } from "../store";
import { requestLocale } from "../locale.ts";
import { createOnsiteSchema } from "../../shared/onsite/schema.ts";
import { onsitePersonaBatchSchema, onsitePersonaLinkSchema, onsiteInterpretSchema, onsitePersonaSuggestSchema, onsiteSitePrecheckSchema, onsiteTargetingSchema, onsiteUpdateSchema } from "../../shared/onsite/api.ts";

type Helpers = { send: (res: ServerResponse, data: unknown, status?: number) => void; json: (req: IncomingMessage, max?: number) => Promise<any> };

/** /api/onsite-messages… */
export async function handleOnsiteApi(req: IncomingMessage, res: ServerResponse, ctx: Context, parts: string[], method: string, url: URL, h: Helpers): Promise<boolean> {
  const { send, json } = h;
  const S = await import("./service.ts");
  if (parts.length === 1 && method === "POST") {
    const b = parse(createOnsiteSchema, await json(req, 16 * 1024));
    return send(res, await S.createOnsiteDraft(ctx, b, requestLocale(req))), true;
  }
  // 资产库列表、新建对话框、各处入口（Task 30，server/onsite/list.ts）
  const L = () => import("./list.ts");
  if (parts.length === 1 && method === "GET") {
    const q = (k: string) => url.searchParams.get(k) || undefined;
    return send(res, await (await L()).listOnsite(ctx, { profileId: q("profileId"), status: q("status"), pageId: q("pageId"), segment: q("segment") }, requestLocale(req))), true;
  }
  if (parts.length === 2 && parts[1] === "profiles" && method === "GET") return send(res, await (await L()).onsiteProfiles(ctx)), true;
  if (parts.length === 2 && parts[1] === "personas" && method === "GET") return send(res, await (await L()).personaOptions(ctx, (url.searchParams.get("q") ?? "").slice(0, 80))), true;
  if (parts.length === 2 && parts[1] === "interpret" && method === "POST") {
    const b = parse(onsiteInterpretSchema, await json(req, 4 * 1024));
    return send(res, await (await import("./interpret.ts")).interpretBrief(ctx, b, requestLocale(req))), true;
  }
  if (parts.length === 2 && parts[1] === "site-check" && method === "POST") {
    const b = parse(onsiteSitePrecheckSchema, await json(req, 4 * 1024));
    return send(res, await (await import("./sitecheck.ts")).precheckSite(ctx, b)), true;
  }
  if (parts.length === 2 && parts[1] === "profile-for" && method === "GET") {
    const pageId = url.searchParams.get("pageId");
    const site = url.searchParams.get("url");
    if (!pageId === !site) fail(400, "要给 pageId 或 url 其中一个", undefined, { code: "onsite_target_required" });
    return send(res, await S.onsiteProfileFor(ctx, pageId ? { pageId } : { url: site! })), true;
  }
  // 人群与规则（Task 28）
  if (parts.length === 2 && parts[1] === "audiences" && method === "GET") {
    const profileId = url.searchParams.get("profileId");
    if (!profileId) fail(400, "要给 profileId", undefined, { code: "onsite_profile_required_param" });
    return send(res, await (await import("./audience.ts")).listProfileAudiences(ctx, profileId!, requestLocale(req))), true;
  }
  if (parts.length === 2 && parts[1] === "personas" && method === "POST") {
    const b = parse(onsitePersonaBatchSchema, await json(req, 16 * 1024));
    return send(res, await (await import("./rules.ts")).createForPersonas(ctx, b, requestLocale(req))), true;
  }
  if (parts.length === 2 && parts[1] === "persona-suggestions" && method === "POST") {
    const b = parse(onsitePersonaSuggestSchema, await json(req, 4 * 1024));
    return send(res, await (await import("./audience.ts")).suggestPersonaAudiences(ctx, b, requestLocale(req))), true;
  }
  if (parts.length === 2 && parts[1] === "persona-link" && method === "POST") {
    const b = parse(onsitePersonaLinkSchema, await json(req, 4 * 1024));
    return send(res, await (await import("./rules.ts")).linkPersonaSegment(ctx, b, requestLocale(req))), true;
  }
  // 发布、更新投放、停止（Task 29，server/onsite/publish.ts）：确认卡 + 带指纹确认；批量发布一张卡列 N 条
  const P = () => import("./publish.ts");
  const idsSchema = z.array(z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)).min(1).max(10);
  if (parts.length === 2 && parts[1] === "publish-plan" && method === "POST") {
    const b = parse(z.object({ ids: idsSchema }).strict(), await json(req, 4 * 1024));
    return send(res, await (await P()).publishPlan(ctx, b.ids, requestLocale(req))), true;
  }
  // 资产库「站内触达」专用列：近 7 天三项（Task 31；读日成绩同步每小时算好的 recentStats，与数据页签近 7 天同一口径；还没同步过时只数 Kumi 答卷；不调 Ptengine）
  if (parts.length === 2 && parts[1] === "stats" && method === "GET") {
    const ids = (url.searchParams.get("ids") ?? "").split(",").filter((x) => /^[A-Za-z0-9_-]{1,64}$/.test(x)).slice(0, 100);
    return send(res, { items: await (await import("./report.ts")).onsiteStats(ctx, ids) }), true;
  }
  // 「今天」方案卡「生成草稿」（Task 31）：按服务端存的那张卡建草稿并生成，不收客户端给的内容
  if (parts.length === 3 && parts[1] === "proposals" && parts[2] === "draft" && method === "POST") {
    const b = parse(z.object({ key: z.string().min(1).max(300) }).strict(), await json(req, 2048));
    return send(res, await (await import("./proposals.ts")).draftFromProposal(ctx, b.key, requestLocale(req))), true;
  }
  if (parts.length === 2 && parts[1] === "publish" && method === "POST") {
    const b = parse(z.object({ ids: idsSchema, fingerprint: z.string().min(1).max(64) }).strict(), await json(req, 4 * 1024));
    await (await P()).startPublish(ctx, b.ids, b.fingerprint, requestLocale(req));
    return send(res, { items: await Promise.all(b.ids.map((id) => S.onsiteView(ctx, id, requestLocale(req)))) }), true;
  }
  if (!parts[1]) return false;
  // 创意、画布底图、AI 生成草稿（Task 27，server/onsite/creative-api.ts）
  if (await (await import("./creative-api.ts")).handleOnsiteCreativeApi(req, res, ctx, parts, method, h)) return true;
  const id = decodeURIComponent(parts[1]);
  if (parts.length === 2 && method === "GET") return send(res, await S.onsiteView(ctx, id, requestLocale(req))), true;
  if (parts.length === 3 && parts[2] === "prereq" && method === "GET") return send(res, await (await import("./prereq.ts")).onsitePrereq(ctx, id)), true;
  if (parts.length === 3 && parts[2] === "targeting" && method === "PUT") {
    const b = parse(onsiteTargetingSchema, await json(req, 64 * 1024));
    return send(res, await (await import("./rules.ts")).setOnsiteTargeting(ctx, id, b, requestLocale(req))), true;
  }
  if (parts.length === 3 && parts[2] === "duplicate" && method === "POST") {
    parse(z.object({}).strict(), (await json(req, 1024)) ?? {});
    return send(res, await (await L()).duplicateOnsite(ctx, id, requestLocale(req))), true;
  }
  if (parts.length === 3 && parts[2] === "site-check" && method === "POST") {
    parse(z.object({}).strict(), (await json(req, 1024)) ?? {});
    return send(res, await (await import("./sitecheck.ts")).checkOnsiteSite(ctx, id)), true;
  }
  if (parts.length === 4 && parts[2] === "site-check" && parts[3] === "manual" && method === "POST") {
    const b = parse(z.object({ installed: z.boolean() }).strict(), await json(req, 1024));
    return send(res, await (await import("./sitecheck.ts")).markOnsiteInstalled(ctx, id, b.installed)), true;
  }
  if (parts.length === 3 && parts[2] === "update-plan" && method === "POST") {
    const b = parse(onsiteUpdateSchema, await json(req, 64 * 1024));
    const { patch: _p, row: _r, name: _n, ...plan } = await (await P()).updatePlan(ctx, id, b, requestLocale(req));
    return send(res, plan), true;
  }
  if (parts.length === 3 && parts[2] === "update" && method === "POST") {
    const b = parse(onsiteUpdateSchema.extend({ fingerprint: z.string().min(1).max(64) }), await json(req, 64 * 1024));
    const { fingerprint, ...input } = b;
    await (await P()).startUpdate(ctx, id, input, fingerprint, requestLocale(req));
    return send(res, await S.onsiteView(ctx, id, requestLocale(req))), true;
  }
  // ?conclusion=1：停止时记结论的那张卡（记不记进指纹；Task 31）
  if (parts.length === 3 && parts[2] === "stop-plan" && method === "GET") return send(res, await (await P()).stopPlan(ctx, id, requestLocale(req), { record: url.searchParams.get("conclusion") === "1" })), true;
  if (parts.length === 3 && parts[2] === "stop" && method === "POST") {
    // conclusion / note（Task 31）：停止时记一条结论（不带 = 不记；要与确认的指纹一致）与一句备注
    const b = parse(z.object({ fingerprint: z.string().min(1).max(64), conclusion: z.boolean().optional(), note: z.string().max(500).nullable().optional() }).strict(), await json(req, 4096));
    const r = await (await P()).startStop(ctx, id, b.fingerprint, requestLocale(req), { conclusion: b.conclusion, note: b.note ?? null });
    return send(res, { ...(await S.onsiteView(ctx, id, requestLocale(req))), learning: r.learning }), true;
  }
  // 数据页签、结论、AI 解读（Task 31，server/onsite/{report,learning,insights}.ts；契约 shared/onsite/report.ts）
  if (parts.length === 3 && parts[2] === "report" && method === "GET") {
    const period = url.searchParams.get("period");
    const { ONSITE_PERIODS } = await import("../../shared/onsite/report.ts");
    if (period && !(ONSITE_PERIODS as readonly string[]).includes(period)) fail(400, "period 只能是 all / 30d / 7d", undefined, { code: "onsite_period_invalid" });
    return send(res, await (await import("./report.ts")).onsiteReport(ctx, id, requestLocale(req), { period: (period ?? "all") as "all", refresh: url.searchParams.get("refresh") === "1" })), true;
  }
  if (parts.length === 3 && parts[2] === "learnings" && method === "POST") {
    const b = parse(z.object({ note: z.string().max(500).nullable().optional() }).strict(), (await json(req, 4096)) ?? {});
    return send(res, await (await import("./learning.ts")).recordLearning(ctx, id, { note: b.note ?? null }, requestLocale(req))), true;
  }
  if (parts.length === 4 && parts[2] === "learnings" && method === "DELETE") {
    await (await import("./learning.ts")).deleteLearning(ctx, id, decodeURIComponent(parts[3]!));
    return send(res, { ok: true }), true;
  }
  if (parts.length === 3 && parts[2] === "insights" && method === "POST") {
    parse(z.object({}).strict(), (await json(req, 1024)) ?? {});
    return send(res, await (await import("./insights.ts")).generateInsights(ctx, id, requestLocale(req))), true;
  }
  if (parts.length === 3 && parts[2] === "insights" && method === "GET") return send(res, await (await import("./insights.ts")).insightsView(ctx, id)), true;
  if (parts.length === 5 && parts[2] === "insights" && (parts[4] === "adopt" || parts[4] === "undo") && method === "POST") {
    const b = parse(z.object({ baseRev: z.number().int().min(0).optional(), rev: z.number().int().positive().optional() }).strict(), (await json(req, 1024)) ?? {});
    const I = await import("./insights.ts");
    const key = decodeURIComponent(parts[3]!);
    return send(res, parts[4] === "adopt" ? await I.adoptInsight(ctx, id, key, b.baseRev ?? -1, requestLocale(req)) : await I.undoInsight(ctx, id, key, requestLocale(req))), true;
  }
  // 可选 A/B（Task 32，server/onsite/abtest.ts、publish.ts endAbPlan / startEndAb；契约 shared/onsite/ab.ts）：进行中面板、结束 A/B（留下一版继续投放）
  if (parts.length === 3 && parts[2] === "ab-report" && method === "GET") return send(res, await (await import("./abtest.ts")).onsiteAbReport(ctx, id, requestLocale(req), { refresh: url.searchParams.get("refresh") === "1" })), true;
  const keepOf = (v: unknown) => parse(z.enum(["control", "b"]), v);
  if (parts.length === 3 && parts[2] === "ab-end-plan" && method === "GET") return send(res, await (await P()).endAbPlan(ctx, id, keepOf(url.searchParams.get("keep")), requestLocale(req))), true;
  if (parts.length === 3 && parts[2] === "ab-end" && method === "POST") {
    const b = parse(z.object({ keep: z.enum(["control", "b"]), fingerprint: z.string().min(1).max(64) }).strict(), await json(req, 1024));
    await (await P()).startEndAb(ctx, id, b.keep, b.fingerprint, requestLocale(req));
    return send(res, await S.onsiteView(ctx, id, requestLocale(req))), true;
  }
  if (parts.length === 4 && parts[2] === "job" && (parts[3] === "retry" || parts[3] === "discard") && method === "POST") {
    parse(z.object({}).strict(), (await json(req, 1024)) ?? {});
    await (await P())[parts[3] === "retry" ? "retryJob" : "discardJob"](ctx, id, requestLocale(req));
    return send(res, await S.onsiteView(ctx, id, requestLocale(req))), true;
  }
  if (parts.length === 3 && parts[2] === "sync" && method === "POST") {
    parse(z.object({}).strict(), (await json(req, 1024)) ?? {});
    return send(res, await (await import("./sync.ts")).syncOnsiteNow(ctx, id, requestLocale(req))), true;
  }
  if (parts.length === 4 && parts[2] === "drift" && parts[3] === "adopt" && method === "POST") {
    parse(z.object({}).strict(), (await json(req, 1024)) ?? {});
    return send(res, await (await import("./sync.ts")).adoptPtengine(ctx, id, requestLocale(req))), true;
  }
  if (parts.length === 4 && parts[2] === "prereq" && parts[3] === "recheck" && method === "POST") {
    parse(z.object({}).strict(), (await json(req, 1024)) ?? {});
    return send(res, await (await import("./prereq.ts")).recheckOnsitePrereq(ctx, id)), true;
  }
  return false;
}
