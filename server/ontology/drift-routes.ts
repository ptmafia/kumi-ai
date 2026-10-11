/**
 * 检查变化、自动应用、分组规则的接口（计划 M2-7）。挂在 /api/ontology/:id 下，只对公共本体（:id = core 或公共本体的资产 id）：
 *   POST /ontology/core/drift-check                 检查变化（编辑者以上），返回这次的结果
 *   GET  /ontology/core/drift                       最近一次检查的结果、待处理、最近一次自动应用
 *   POST /ontology/core/auto-apply/undo { v }       撤销一次自动应用（v 必须是当前版本）
 *   POST /ontology/core/grouping/preview { rule }   分组规则预览命中
 *   POST /ontology/core/grouping { rule, oids? }    确认：关联勾选的命中项，规则写进草稿
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { fail, parse, requireInteractive, type Context } from "../store";
import { requestLocale } from "../locale";
import { getOntology, ontologyData, presentOntology } from "./defs.ts";
import { checkDrift, driftStatus } from "./drift.ts";
import { undoAutoApply } from "./auto-apply.ts";
import { confirmGroupingRule, previewGroupingRule } from "./grouping.ts";

type Helpers = { send: (res: ServerResponse, data: unknown, status?: number) => void; json: (req: IncomingMessage, max?: number) => Promise<any> };

const ruleBody = z.object({
  name: z.string().max(40).optional(),
  link: z.string().max(120).optional(),
  target: z.object({ type: z.string().max(80).optional(), key: z.string().min(1).max(255) }),
  match: z.object({ property: z.string().min(1).max(40), prefix: z.string().max(200).optional(), regex: z.string().max(200).optional(), where: z.string().max(1000).optional() }),
});

export async function handleDriftApi(req: IncomingMessage, res: ServerResponse, ctx: Context, parts: string[], method: string, h: Helpers): Promise<boolean> {
  const sub = parts[2];
  if (!["drift-check", "drift", "auto-apply", "grouping"].includes(sub ?? "")) return false;
  const a = await getOntology(ctx, parts[1]);
  if (ontologyData(a).layer !== "core") fail(400, "检查变化与分组规则只对公共本体", undefined, { code: "core_only" });
  if (sub === "drift-check" && parts.length === 3 && method === "POST") {
    requireInteractive(ctx);
    h.send(res, await checkDrift(ctx, { locale: requestLocale(req) }));
    return true;
  }
  if (sub === "drift" && parts.length === 3 && method === "GET") {
    h.send(res, await driftStatus(ctx));
    return true;
  }
  if (sub === "auto-apply" && parts[3] === "undo" && parts.length === 4 && method === "POST") {
    requireInteractive(ctx);
    const b = parse(z.object({ v: z.number().int().min(2) }), await h.json(req, 2000));
    const r = await undoAutoApply(ctx, a.id, b.v);
    h.send(res, { ...(await presentOntology(ctx, r.asset)), v: r.v });
    return true;
  }
  if (sub === "grouping" && parts[3] === "preview" && parts.length === 4 && method === "POST") {
    const b = parse(z.object({ rule: ruleBody }), await h.json(req, 20_000));
    h.send(res, await previewGroupingRule(ctx, b.rule));
    return true;
  }
  if (sub === "grouping" && parts.length === 3 && method === "POST") {
    requireInteractive(ctx);
    const b = parse(z.object({ rule: ruleBody, oids: z.array(z.string().max(40)).max(1000).optional() }), await h.json(req, 100_000));
    h.send(res, await confirmGroupingRule(ctx, b.rule, b.oids));
    return true;
  }
  return false;
}
