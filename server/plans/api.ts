// 企划的管理接口（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §5、§5.4；契约见 docs/API.md「/plans」）。
// 登录或 API Key + 工作空间；读按资产权限，写 = 编辑者以上。AI 的一次性能力是后台任务（server/plans/oneshot.ts）：发起 202，轮询 GET。
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { fail, parse, type Context } from "../store";
import { requestLocale } from "../locale.ts";
import { translate } from "../../shared/i18n/index.ts";
import { isPlanAct, type PlanAct } from "../../shared/plans/schema.ts";
import { METHODOLOGY_PRESETS } from "../../shared/plans/methodology.ts";

type Helpers = { send: (res: ServerResponse, data: unknown, status?: number) => void; json: (req: IncomingMessage, max?: number) => Promise<any> };

const DRAFT_MAX = 5 * 1024 * 1024;
const actOf = (s: string | undefined): PlanAct => {
  if (!isPlanAct(s)) fail(404, "没有这一幕（messaging / outline / wireframe）", undefined, { code: "invalid_act" });
  return s as PlanAct;
};

export async function handlePlansApi(req: IncomingMessage, res: ServerResponse, ctx: Context, parts: string[], method: string, h: Helpers): Promise<boolean> {
  const { send, json } = h;
  const ui = requestLocale(req);
  const S = await import("./service.ts");
  const url = new URL(req.url || "/", "http://localhost");
  if (parts.length === 1 && method === "GET") return send(res, { plans: await S.listPlans(ctx) }), true;
  if (parts.length === 1 && method === "POST") {
    const b = parse(z.object({ name: z.string().max(200).optional(), initial: z.unknown().optional(), copyFrom: z.string().max(80).optional(), parentId: z.string().max(80).nullable().optional(), uploads: z.array(z.string().regex(/^up_[a-f0-9]{20}$/)).max(8).optional() }).strict(), (await json(req, 256 * 1024)) ?? {});
    const r = await S.createPlan(ctx, b, ui);
    return send(res, await S.getPlan(ctx, r.id), 201), true;
  }
  // 方法预设（构成幕的选择器）：名字按请求语言
  if (parts.length === 2 && parts[1] === "methodologies" && method === "GET")
    return send(res, { presets: METHODOLOGY_PRESETS.map((m) => ({ id: `preset:${m.slug}`, slug: m.slug, name: translate(ui, m.name) })) }), true;
  // 新建时按名字跨类型找本体对象（槽位选择器的搜索）
  if (parts.length === 2 && parts[1] === "sources" && method === "GET") {
    // 换了搜索词（前端取消旧请求）就不再查
    const ac = new AbortController();
    res.on("close", () => !res.writableEnded && ac.abort());
    const objects = url.searchParams.get("recent") === "1" ? await S.recentContext(ctx) : await S.searchSources(ctx, url.searchParams.get("q") ?? "", ac.signal);
    if (!ac.signal.aborted) send(res, { objects });
    return true;
  }
  if (!parts[1]) return false;
  const id = decodeURIComponent(parts[1]);
  const sub = parts[2];
  if (parts.length === 2 && method === "GET") return send(res, await S.getPlan(ctx, id)), true;
  if (parts.length === 3 && sub === "draft" && method === "PUT") {
    const b = parse(z.object({ baseRev: z.number().int().nonnegative(), intake: z.unknown().optional(), messaging: z.unknown().optional(), outline: z.unknown().optional(), wireframe: z.unknown().optional() }).strict(), await json(req, DRAFT_MAX));
    const { baseRev, ...patch } = b;
    return send(res, await S.saveDraftParts(ctx, id, baseRev, patch, ui)), true;
  }
  if (parts.length === 3 && sub === "outdated" && method === "GET") {
    const p = await S.loadPlan(ctx, id);
    const { outdatedOf } = await import("./refs.ts");
    return send(res, outdatedOf(p.draft, (await S.planContext(ctx, p.draft)).digests)), true;
  }
  // 待采用候选：读、采用（全部 / 逐项）、丢弃
  if (sub === "candidates" && parts.length >= 4) {
    const act = actOf(parts[3]);
    if (parts.length === 4 && method === "GET") {
      const p = await S.loadPlan(ctx, id);
      const row = await S.candidateRow(ctx, p.row.id, act);
      if (!row) fail(404, "这一幕没有待采用的候选（可能已经采用或丢弃了）", undefined, { code: "candidate_missing", details: { act } });
      return send(res, await S.candidateView(ctx, p.draft, row!, await S.planContext(ctx, p.draft))), true;
    }
    if (parts.length === 4 && method === "DELETE") {
      await S.discardCandidate(ctx, id, act, url.searchParams.get("hash") || undefined);
      return send(res, { ok: true }), true;
    }
    if (parts.length === 5 && parts[4] === "adopt" && method === "POST") {
      const b = parse(z.object({ hash: z.string().min(8).max(128), items: z.array(z.string().max(200)).max(80).optional() }).strict(), await json(req, 16 * 1024));
      const r = await S.adoptCandidate(ctx, id, { act, hash: b.hash, ...(b.items ? { items: b.items } : {}) }, { source: "user" }, ui);
      return send(res, { rev: r.rev, draft: r.draft, adopted: r.adopted }), true;
    }
  }
  // 修订：列表、回到某一笔之前（= 再写一笔）
  if (parts.length === 3 && sub === "revisions" && method === "GET") return send(res, { revisions: await S.listRevisions(ctx, id) }), true;
  if (parts.length === 5 && sub === "revisions" && parts[4] === "restore" && method === "POST") {
    const rev = Number(parts[3]);
    if (!Number.isInteger(rev) || rev <= 0) fail(400, "修订号不对", undefined, { code: "invalid_rev" });
    const b = parse(z.object({ baseRev: z.number().int().nonnegative(), chain: z.boolean().optional() }).strict(), await json(req, 1024));
    return send(res, await S.restoreRevision(ctx, id, rev, b.baseRev, ui, b.chain === true)), true;
  }
  // 一次性 AI 能力（后台任务）
  if (sub === "ai" && parts.length >= 3) {
    const O = await import("./oneshot.ts");
    if (parts.length === 3 && method === "GET") return send(res, { tasks: await O.listPlanAi(ctx, id, ui) }), true;
    if (parts.length === 4 && method === "POST" && O.isPlanAiOp(parts[3])) return send(res, await O.startPlanAi(ctx, id, parts[3], (await json(req, 64 * 1024)) ?? {}, ui), 202), true;
    if (parts.length === 4 && method === "GET") return send(res, await O.planAiState(ctx, id, decodeURIComponent(parts[3]), ui)), true;
    if (parts.length === 5 && parts[4] === "apply" && method === "POST") {
      const b = parse(z.object({ variant: z.number().int().min(0).max(2).default(0) }).strict(), (await json(req, 1024)) ?? {});
      return send(res, await O.applyPlanAi(ctx, id, decodeURIComponent(parts[3]), b.variant ?? 0, ui)), true;
    }
    if (parts.length === 4 && method === "POST") fail(404, "没有这种 AI 能力", undefined, { code: "plan_ai_unknown" });
  }
  // 前提信息卡存回本体
  if (parts.length === 3 && sub === "save-context" && method === "POST") {
    const b = parse(z.union([z.object({ kind: z.literal("persona"), name: z.string().min(1).max(120) }).strict(), z.object({ kind: z.literal("card"), facet: z.enum(["competitor", "channel", "goal", "data"]) }).strict(), z.object({ kind: z.literal("section_metrics") }).strict()]), await json(req, 4096));
    const { saveCardToOntology } = await import("./context.ts");
    return send(res, await saveCardToOntology(ctx, id, b, ui)), true;
  }
  // 做成页面（§5.4-3）：mode new 建一份新落地页（有线框 = 线框整页转 v4 套设计规范；没有 = 空白页 + 开场指令）；mode update 往之前做的那页写一笔新修订（企划没变时不写）
  if (parts.length === 3 && sub === "handoff" && method === "POST") {
    const b = parse(z.object({ mode: z.enum(["new", "update"]).optional(), pageId: z.string().max(80).optional() }).strict(), (await json(req, 1024)) ?? {});
    const { handoffPlan } = await import("./handoff.ts");
    const r = await handoffPlan(ctx, id, b, ui);
    return send(res, { ...r, plan: await S.getPlan(ctx, id) }), true;
  }
  // 构成的上线数据（Task 17）：做成的页面上线、区块数据接上后每个企划段落的曝光率与平均停留；没有时 metrics = null
  if (parts.length === 3 && sub === "section-metrics" && method === "GET") {
    const { planSectionMetrics } = await import("./handoff.ts");
    return send(res, { metrics: await planSectionMetrics(ctx, id) }), true;
  }
  // 前提信息摘要（交接后的回流：落地页详情的「企划案信息」卡、落地页 AI 与数据分析）
  if (parts.length === 3 && sub === "basics" && method === "GET") return send(res, { basics: await S.planBasics(ctx, id) }), true;
  // 线框整页（公共骨架 + 各块）：导出 HTML、预览
  // compiled=1：编译好的单文件（导出 HTML）+ 画布用的样式（草稿与线框提案各块合起来编译）+ 画布附加样式
  if (parts.length === 3 && sub === "wireframe-html" && method === "GET") {
    const p = await S.loadPlan(ctx, id);
    const W = await import("./wireframe.ts");
    const o = { lang: p.draft.intake.language, title: p.asset.name };
    if (url.searchParams.get("compiled") !== "1") return send(res, { html: W.wireframeDocument(p.draft.wireframe.sections, o) }), true;
    const row = await S.candidateRow(ctx, p.row.id, "wireframe");
    const extra = row ? ((await S.loadCandidate(ctx, row)).content as { sections?: { html: string }[] }).sections ?? [] : [];
    const r = await W.renderWireframe(p.draft.wireframe.sections, extra, o);
    return send(res, { html: r.document, css: r.css, canvasCss: W.WF_CANVAS_CSS, bodyClass: W.WF_BODY_CLASS }), true;
  }
  return false;
}
