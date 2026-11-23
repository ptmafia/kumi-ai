// A/B 测试的管理接口（契约见 shared/abtests/api.ts 文件头；计划 2026-11-22-ptengine-native Task 19）。登录或 API Key + 工作空间；
// 可见范围跟随落地页（读要能看页面，写要能改页面且编辑者以上）。回收站与彻底删除走资产接口。
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { fail, parse, type Context } from "../store";
import { requestLocale } from "../locale.ts";

type Helpers = { send: (res: ServerResponse, data: unknown, status?: number) => void; json: (req: IncomingMessage, max?: number) => Promise<any> };

const VARIANT_MAX = 3 * 1024 * 1024;
const fromSchema = z.object({ sessionId: z.string().min(1).max(80), stepId: z.string().min(1).max(200), key: z.string().min(1).max(20) }).strict();

/** 落地页下的：/api/landing-pages/:id/ab-test-prereq(/recheck)、/api/landing-pages/:id/ab-tests；不是这几个返回 false */
export async function handlePageAbTests(req: IncomingMessage, res: ServerResponse, ctx: Context, pageId: string, rest: string[], method: string, h: Helpers): Promise<boolean> {
  const { send, json } = h;
  const P = await import("./prereq.ts");
  const S = await import("./service.ts");
  if (rest[0] === "ab-test-prereq" && rest.length === 1 && method === "GET") return send(res, await P.abTestPrereq(ctx, pageId)), true;
  if (rest[0] === "ab-test-prereq" && rest[1] === "recheck" && rest.length === 2 && method === "POST") {
    parse(z.object({}).strict(), (await json(req, 1024)) ?? {});
    return send(res, await P.recheckAbPlan(ctx, pageId)), true;
  }
  if (rest[0] === "ab-tests" && rest.length === 1 && method === "GET") return send(res, { tests: await S.listPageAbTests(ctx, pageId) }), true;
  if (rest[0] === "ab-tests" && rest.length === 1 && method === "POST") {
    const b = parse(z.object({ from: fromSchema.optional() }).strict(), (await json(req, 4096)) ?? {});
    return send(res, await S.createAbTest(ctx, pageId, b.from ? { from: b.from } : {}, requestLocale(req))), true;
  }
  return false;
}

/** /api/ab-tests/:id… */
export async function handleAbTestsApi(req: IncomingMessage, res: ServerResponse, ctx: Context, parts: string[], method: string, h: Helpers): Promise<boolean> {
  const { send, json } = h;
  if (!parts[1]) return false;
  const id = decodeURIComponent(parts[1]);
  const sub = parts[2];
  const S = await import("./service.ts");
  if (parts.length === 2 && method === "GET") return send(res, await S.abTestView(ctx, id, requestLocale(req))), true;
  if (parts.length === 2 && method === "PATCH") {
    // 设置 schema 是 strict 的、没有受众：带 audience 之类多余的键 400（service 里再按 shared/abtests/schema.ts 校验每一项）
    const b = parse(z.object({ name: z.string().max(200).optional(), settings: z.record(z.unknown()).optional() }).strict(), await json(req, 16 * 1024));
    const { abTestSettingsPatchSchema } = await import("../../shared/abtests/schema.ts");
    const settings = b.settings ? parse(abTestSettingsPatchSchema, b.settings) : undefined;
    await S.updateAbTest(ctx, id, { ...(b.name !== undefined ? { name: b.name } : {}), ...(settings ? { settings } : {}) });
    return send(res, await S.abTestView(ctx, id, requestLocale(req))), true;
  }
  if (parts.length === 3 && sub === "variant" && method === "GET") return send(res, await S.getVariant(ctx, id)), true;
  if (parts.length === 3 && sub === "variant" && method === "PUT") {
    const b = parse(z.object({ baseRev: z.number().int().nonnegative(), source: z.string().max(VARIANT_MAX) }).strict(), await json(req, VARIANT_MAX + 4096));
    const saved = await S.saveVariant(ctx, id, b.baseRev, b.source, requestLocale(req));
    if (saved.source === undefined) return send(res, saved), true;
    const { rebaseFontUrls } = await import("../../shared/fonts/files.ts");
    const { publicBaseUrl } = await import("../oauth.ts");
    return send(res, { ...saved, source: rebaseFontUrls(saved.source, publicBaseUrl(req)) }), true;
  }
  if (parts.length === 6 && sub === "variant" && parts[3] === "revisions" && parts[5] === "undo" && method === "POST") {
    const rev = Number(parts[4]);
    if (!Number.isInteger(rev) || rev <= 0) fail(400, "修订号不对", undefined, { code: "invalid_rev" });
    return send(res, await S.undoVariantRevision(ctx, id, rev)), true;
  }
  if (parts.length === 3 && sub === "changes" && method === "GET") return send(res, await S.abTestChanges(ctx, id)), true;
  // 发布（Task 22，server/abtests/publish.ts）：确认卡 → 人确认后开始 → 失败时重试 / 放弃
  if (parts.length === 3 && sub === "publish-plan" && method === "GET") {
    const { publishPlan } = await import("./publish.ts");
    return send(res, await publishPlan(ctx, id, requestLocale(req))), true;
  }
  if (sub === "publish" && method === "POST" && (parts.length === 3 || (parts.length === 4 && (parts[3] === "retry" || parts[3] === "discard")))) {
    const P = await import("./publish.ts");
    const ui = requestLocale(req);
    if (parts.length === 3) {
      const b = parse(z.object({ fingerprint: z.string().min(8).max(64) }).strict(), await json(req, 1024));
      await P.startPublish(ctx, id, b.fingerprint, ui);
    } else {
      parse(z.object({}).strict(), (await json(req, 1024)) ?? {});
      await (parts[3] === "retry" ? P.retryPublish(ctx, id, ui) : P.discardPublish(ctx, id, ui));
    }
    return send(res, await S.abTestView(ctx, id, ui)), true;
  }
  // 进行中（Task 23，server/abtests/report.ts、running.ts）：报告、改流量、停止
  if (parts.length === 3 && sub === "report" && method === "GET") {
    const { abTestReport } = await import("./report.ts");
    const url = new URL(req.url || "/", "http://x");
    return send(res, await abTestReport(ctx, id, requestLocale(req), { refresh: url.searchParams.get("refresh") === "1" })), true;
  }
  if (parts.length === 3 && sub === "preview" && method === "POST") {
    parse(z.object({}).strict(), (await json(req, 1024)) ?? {});
    const { abTestPreviewLink } = await import("./report.ts");
    return send(res, await abTestPreviewLink(ctx, id)), true;
  }
  if (parts.length === 3 && sub === "traffic-plan" && method === "GET") {
    const { trafficPlan } = await import("./running.ts");
    const b = Number(new URL(req.url || "/", "http://x").searchParams.get("b"));
    return send(res, await trafficPlan(ctx, id, b, requestLocale(req))), true;
  }
  if (parts.length === 3 && sub === "stop-plan" && method === "GET") {
    const { stopPlan } = await import("./running.ts");
    return send(res, await stopPlan(ctx, id, requestLocale(req))), true;
  }
  if (method === "POST" && ((parts.length === 3 && (sub === "traffic" || sub === "stop")) || (parts.length === 4 && ((sub === "traffic" && parts[3] === "cancel") || (sub === "running" && parts[3] === "retry"))))) {
    const R = await import("./running.ts");
    const ui = requestLocale(req);
    if (parts.length === 3 && sub === "traffic") {
      const b = parse(z.object({ b: z.number().int().min(1).max(99), fingerprint: z.string().min(8).max(64) }).strict(), await json(req, 1024));
      await R.startTraffic(ctx, id, b.b, b.fingerprint, ui);
    } else if (parts.length === 3) {
      const b = parse(z.object({ fingerprint: z.string().min(8).max(64), conclusion: z.boolean() }).strict(), await json(req, 1024));
      await R.startStop(ctx, id, b.fingerprint, b.conclusion, ui);
    } else {
      parse(z.object({}).strict(), (await json(req, 1024)) ?? {});
      await (sub === "traffic" ? R.cancelTraffic(ctx, id) : R.retryRunning(ctx, id, ui));
    }
    return send(res, await S.abTestView(ctx, id, ui)), true;
  }
  // 收尾（Task 24，server/abtests/promote.ts）：推全、保留原版并结束、撤回推全、删除测试——都是确认卡 → 带指纹确认
  if (parts.length === 3 && method === "GET" && (sub === "promote-plan" || sub === "keep-plan" || sub === "undo-plan" || sub === "delete-plan")) {
    const E = await import("./promote.ts");
    const ui = requestLocale(req);
    return send(res, await (sub === "promote-plan" ? E.promotePlan(ctx, id, ui) : sub === "keep-plan" ? E.keepPlan(ctx, id, ui) : sub === "undo-plan" ? E.undoPlan(ctx, id, ui) : E.deletePlan(ctx, id, ui))), true;
  }
  if (method === "POST" && ((parts.length === 3 && (sub === "promote" || sub === "keep" || sub === "delete")) || (parts.length === 4 && ((sub === "promote" && parts[3] === "undo") || (sub === "end" && ["retry", "skip-wait", "abandon", "cancel-undo"].includes(parts[3]!)))))) {
    const E = await import("./promote.ts");
    const ui = requestLocale(req);
    if (sub === "end") {
      parse(z.object({}).strict(), (await json(req, 1024)) ?? {});
      await (parts[3] === "retry" ? E.retryEnd(ctx, id, ui) : parts[3] === "skip-wait" ? E.skipWait(ctx, id, ui) : parts[3] === "abandon" ? E.abandonPromote(ctx, id, ui) : E.cancelUndo(ctx, id, ui));
      return send(res, await S.abTestView(ctx, id, ui)), true;
    }
    const b = parse(z.object({ fingerprint: z.string().min(8).max(64) }).strict(), await json(req, 1024));
    if (sub === "delete") {
      await E.deleteAbTest(ctx, id, b.fingerprint, ui);
      return send(res, { deleted: true }), true;
    }
    await (sub === "keep" ? E.startKeep(ctx, id, b.fingerprint, ui) : parts.length === 4 ? E.startUndo(ctx, id, b.fingerprint, ui) : E.startPromote(ctx, id, b.fingerprint, ui));
    return send(res, await S.abTestView(ctx, id, ui)), true;
  }
  if (parts.length === 3 && sub === "align" && method === "POST") {
    const b = parse(z.object({ resolutions: z.record(z.string().max(64), z.enum(["keep_b", "take_live"])).optional() }).strict(), (await json(req, 64 * 1024)) ?? {});
    const { alignAbTest } = await import("./align.ts");
    return send(res, await alignAbTest(ctx, id, b.resolutions ?? {}, requestLocale(req))), true;
  }
  return false;
}
