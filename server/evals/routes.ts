// /api/evals/*（docs/superpowers/specs/2026-10-07-agent-eval-design.md §7）。server/api.ts 在 parts[0] === "evals" 时委托过来。
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { audit, parse, requireAgentScope, resource, type Context } from "../store";
import { translate } from "../../shared/i18n/index.ts";
import { DRAFT_EVAL_CASES } from "../../shared/agent-draft.ts";
import {
  agentQuality,
  appendEvalSetCases,
  cancelEvalRun,
  createEvalRun,
  createEvalSet,
  createDraftEvalSet,
  DRAFT_SET_DESCRIPTION,
  DRAFT_SET_NAME,
  deleteEvalRun,
  evalCaseSchema,
  evalCasePatchSchema,
  updateEvalSetCase,
  deleteEvalSetCase,
  evalStatus,
  getEvalRun,
  getEvalSet,
  getPolicy,
  listEvalRuns,
  listGoldenSets,
  overview,
  resultToSet,
  runToSet,
  saveEvalSetCases,
  saveEvalSettings,
  savePolicy,
} from "./service";
import { saveEvalReport } from "./report";
import { requestLocale } from "../locale";
import { EVAL_CASE_LIMIT_MINUTES } from "../../shared/types";

type Helpers = { send: (res: ServerResponse, data: unknown, status?: number) => void; json: (req: IncomingMessage, max?: number) => Promise<any> };
const judgeSchema = z.object({ providerId: z.string().min(1).max(100), model: z.string().max(200).default("") }).strict();
/** 评估设置：默认评判模型 + 每条用例时限（分钟，整数，shared/types.ts 的 EVAL_CASE_LIMIT_MINUTES；不带时保留原值） */
const settingsSchema = judgeSchema
  .extend({ caseTimeoutMinutes: z.number().int().min(EVAL_CASE_LIMIT_MINUTES.min).max(EVAL_CASE_LIMIT_MINUTES.max).optional() })
  .strict();

export async function handleEvalsApi(req: IncomingMessage, res: ServerResponse, ctx: Context, parts: string[], method: string, url: URL, h: Helpers): Promise<boolean> {
  if (parts[0] !== "evals") return false;
  const days = Number(url.searchParams.get("days")) || undefined;
  // 状态与默认评判模型
  if (parts[1] === "status" && parts.length === 2 && method === "GET") return h.send(res, await evalStatus(ctx)), true;
  if (parts[1] === "settings" && parts.length === 2 && method === "PUT") {
    const b = parse(settingsSchema, await h.json(req, 5000));
    const st = await saveEvalSettings(ctx, { providerId: b.providerId, model: b.model ?? "", ...(b.caseTimeoutMinutes !== undefined ? { caseTimeoutMinutes: b.caseTimeoutMinutes } : {}) });
    await audit(ctx, "eval.settings", ctx.workspaceId, { providerId: b.providerId, caseTimeoutMinutes: st.caseTimeoutMinutes });
    return h.send(res, st), true;
  }
  if (parts[1] === "overview" && parts.length === 2 && method === "GET") return h.send(res, await overview(ctx, days ?? 7)), true;

  // Agent 的质量与自动评估策略
  if (parts[1] === "agents" && parts[2]) {
    requireAgentScope(ctx, parts[2]);
    if (parts[3] === "quality" && method === "GET") return h.send(res, await agentQuality(ctx, parts[2], days ?? 30)), true;
    if (parts[3] === "policy" && method === "GET") return h.send(res, await getPolicy(ctx, parts[2])), true;
    // 新建 Agent 时起草生成的评估用例：写进这个 Agent 的默认评估集（没有就建一份）
    if (parts[3] === "draft-set" && parts.length === 4 && method === "POST") {
      const b = parse(
        z
          .object({ cases: z.array(z.object({ input: z.string().trim().min(1).max(DRAFT_EVAL_CASES.inputMax), expected: z.string().max(DRAFT_EVAL_CASES.expectedMax).optional() }).strict()).min(1).max(20) })
          .strict(),
        await h.json(req, 200_000),
      );
      const agent = await resource(ctx, parts[2], "agent");
      const locale = requestLocale(req);
      const set = await createDraftEvalSet(ctx, parts[2], b.cases, translate(locale, DRAFT_SET_NAME, { name: agent.name }), translate(locale, DRAFT_SET_DESCRIPTION));
      await audit(ctx, "eval.set.create", set.id, { cases: b.cases.length, agentId: parts[2], fromDraft: true });
      return h.send(res, set, 201), true;
    }
    if (parts[3] === "policy" && method === "PUT") {
      const b = parse(
        z.object({ enabled: z.boolean(), samplePercent: z.number().min(1).max(100), metrics: z.array(z.unknown()).optional(), judge: judgeSchema.optional() }).strict(),
        await h.json(req, 50_000),
      );
      const p = await savePolicy(ctx, parts[2], b);
      await audit(ctx, "eval.policy", parts[2], { enabled: p.enabled, samplePercent: p.samplePercent });
      return h.send(res, p), true;
    }
    return false;
  }

  // 范例评估集（新建评估集时「从范例导入」）
  if (parts[1] === "golden" && parts.length === 2 && method === "GET") return h.send(res, { items: listGoldenSets() }), true;

  // 评估集
  if (parts[1] === "sets") {
    if (parts.length === 2 && method === "POST") {
      const b = parse(
        z.object({ name: z.string().trim().min(1).max(120), description: z.string().max(2000).optional(), cases: z.array(z.unknown()).max(500).optional(), golden: z.string().min(1).max(64).optional() }).strict(),
        await h.json(req, 8_000_000),
      );
      const set = await createEvalSet(ctx, b);
      await audit(ctx, "eval.set.create", set.id, { cases: ((set.data as { cases?: unknown[] }).cases ?? []).length, ...(b.golden ? { golden: b.golden } : {}) });
      return h.send(res, set, 201), true;
    }
    const id = parts[2];
    if (!id) return false;
    if (parts.length === 3 && method === "GET") return h.send(res, await getEvalSet(ctx, id)), true;
    if (parts.length === 3 && method === "PUT") {
      const b = parse(z.object({ cases: z.array(z.unknown()).max(500) }).strict(), await h.json(req, 8_000_000));
      const set = await saveEvalSetCases(ctx, id, b.cases);
      await audit(ctx, "eval.set.update", id, { cases: b.cases.length });
      return h.send(res, set), true;
    }
    // 按条改、删（不再整份覆盖）：PATCH / DELETE /evals/sets/:id/cases/:caseId
    if (parts[3] === "cases" && parts[4] && parts.length === 5 && method === "PATCH") {
      const b = parse(evalCasePatchSchema.strict(), await h.json(req, 200_000));
      const c = await updateEvalSetCase(ctx, id, parts[4], b);
      await audit(ctx, "eval.set.update", id, { updated: parts[4] });
      return h.send(res, { case: c }), true;
    }
    if (parts[3] === "cases" && parts[4] && parts.length === 5 && method === "DELETE") {
      const r = await deleteEvalSetCase(ctx, id, parts[4]);
      await audit(ctx, "eval.set.update", id, { deleted: parts[4] });
      return h.send(res, r), true;
    }
    if (parts[3] === "cases" && parts.length === 4 && method === "POST") {
      const b = parse(
        z.union([z.object({ cases: z.array(evalCaseSchema).min(1).max(500) }).strict(), z.object({ fromRunId: z.string().min(1).max(64), expectedOutput: z.string().max(20_000).optional() }).strict()]),
        await h.json(req, 8_000_000),
      );
      const set = "fromRunId" in b ? await runToSet(ctx, b.fromRunId, { setId: id, expectedOutput: b.expectedOutput }) : await appendEvalSetCases(ctx, id, b.cases, { duplicates: b.cases.length > 1 ? "skip" : "reject" });
      await audit(ctx, "eval.set.update", id, "fromRunId" in b ? { fromRun: b.fromRunId } : { added: set.added, ...(set.skipped ? { skipped: set.skipped } : {}) });
      return h.send(res, set), true;
    }
    return false;
  }

  // 评估任务
  if (parts[1] === "runs") {
    if (parts.length === 2 && method === "GET") {
      const agentId = url.searchParams.get("agentId") || undefined;
      if (agentId) requireAgentScope(ctx, agentId);
      const p = url.searchParams;
      return h.send(res, await listEvalRuns(ctx, { agentId, kind: p.get("kind") || undefined, status: p.get("status") || undefined, cursor: p.get("cursor"), limit: Number(p.get("limit")) || undefined })), true;
    }
    if (parts.length === 2 && method === "POST") {
      const b = parse(
        z
          .object({
            kind: z.enum(["records", "dataset"]),
            agentId: z.string().min(1).max(100),
            setId: z.string().max(100).optional(),
            runIds: z.array(z.string().max(64)).max(200).optional(),
            since: z.number().int().min(0).optional(),
            until: z.number().int().min(0).optional(),
            limit: z.number().int().min(1).max(200).optional(),
            metrics: z.array(z.unknown()).max(12).optional(),
            judge: judgeSchema.optional(),
          })
          .strict(),
        await h.json(req, 100_000),
      );
      requireAgentScope(ctx, b.agentId);
      const run = await createEvalRun(ctx, b);
      await audit(ctx, "eval.run.start", run.id, { kind: run.kind, agentId: run.agentId, total: run.total });
      return h.send(res, await getEvalRun(ctx, run.id), 201), true;
    }
    const id = parts[2];
    if (!id) return false;
    if (parts.length === 3 && method === "GET") {
      const since = Number(url.searchParams.get("changedSince"));
      return h.send(res, await getEvalRun(ctx, id, Number.isFinite(since) && url.searchParams.has("changedSince") ? { changedSince: since } : {})), true;
    }
    if (parts.length === 3 && method === "DELETE") {
      await deleteEvalRun(ctx, id);
      await audit(ctx, "eval.run.delete", id, {});
      return h.send(res, { ok: true }), true;
    }
    if (parts[3] === "report" && parts.length === 4 && method === "POST") {
      const b = parse(z.object({ name: z.string().trim().max(120).optional() }).strict(), await h.json(req, 5000));
      return h.send(res, await saveEvalReport(ctx, id, b, requestLocale(req)), 201), true;
    }
    if (parts[3] === "cancel" && parts.length === 4 && method === "POST") {
      await cancelEvalRun(ctx, id);
      await audit(ctx, "eval.run.cancel", id, {});
      return h.send(res, await getEvalRun(ctx, id)), true;
    }
    return false;
  }

  // 闭环：评估结果 → 评估集
  if (parts[1] === "results" && parts[2] && parts[3] === "to-set" && method === "POST") {
    const b = parse(z.object({ setId: z.string().min(1).max(100), expectedOutput: z.string().max(20_000).optional() }).strict(), await h.json(req, 100_000));
    const set = await resultToSet(ctx, parts[2], b);
    await audit(ctx, "eval.set.update", b.setId, { fromResult: parts[2] });
    return h.send(res, set), true;
  }
  return false;
}
