/**
 * 本体接口（/api/ontology）：总览、场景、定义（草稿 / 导入导出 / 发布 / 回滚 / 版本）、变更与评审、检查变化、基准问题、
 * 上传导入、试算与实时查询，对象与关系转给 object-routes.ts。:id 是本体资产 id（ontology_…）或别名 core。
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { fail, parse, requireInteractive, type Context } from "../store";
import { requestLocale } from "../locale";
import { createScenario, deleteOntology, exportDefinition, getOntology, importDefinition, isOntologyRef, listOntologies, patchOntology, presentOntology, saveDraft } from "./defs.ts";
import { publish, publishCheck, rollback, versions } from "./publish.ts";
import { handleOntologyObjectsApi } from "./object-routes.ts";
import { benchmarkStatus, runBenchmark, saveBenchmarkQuestions, unverifyBenchmarkQuestion, verifyBenchmarkQuestion } from "./benchmark.ts";
import { handleOntologyUiApi } from "./ui-routes.ts";
import { handleOntologyImportApi } from "./import-routes.ts";
import { applyTemplate, dataAccess, settingOptions, templatesOverview } from "./templates/apply.ts";
import { isTemplateId } from "./templates/index.ts";
import { handleDriftApi } from "./drift-routes.ts";
import { handleChangesApi } from "./change-review.ts";
import { handleCompareApi, scheduleCompareQuietly } from "./compare.ts";
import { aliasesOf, removeAlias, usageStatus } from "./gaps.ts";
// 本体动作的主管评审：注册评审单关闭钩子
import "./action-review.ts";

type Helpers = { send: (res: ServerResponse, data: unknown, status?: number) => void; json: (req: IncomingMessage, max?: number) => Promise<any> };

/** 草稿、导入的请求体上限（定义本身最多 2 MB，留出 JSON 转义的余量） */
const DEF_BODY_MAX = 4_000_000;

const settingsPatch = z
  .object({
    autoApply: z.boolean().optional(),
    values: z.record(z.string(), z.string().max(500)).optional(),
    timezone: z.string().max(64).optional(),
    currency: z.string().max(8).optional(),
    weekStart: z.enum(["monday", "sunday"]).optional(),
    benchmarkSetId: z.string().max(80).optional(),
    piiAccess: z.array(z.string().max(64)).max(100).optional(),
  })
  .strict();

export async function handleOntologyApi(req: IncomingMessage, res: ServerResponse, ctx: Context, parts: string[], method: string, url: URL, h: Helpers): Promise<boolean> {
  const locale = requestLocale(req);

  // ── 总览与场景 ──
  if (parts.length === 1 && method === "GET") {
    h.send(res, await listOntologies(ctx, locale));
    return true;
  }
  // 按需同步（S，server/ontology/sync.ts）：GET /api/ontology/sync 列出同步的类型（能看本体的人都能看）；
  // POST /api/ontology/sync/:type/{pause,resume,refresh,stop,takeover}（所有者、编辑者）
  if (parts[1] === "sync") {
    const sync = await import("./sync.ts");
    if (parts.length === 2 && method === "GET") {
      await getOntology(ctx, "core");
      h.send(res, { syncs: await sync.listSyncs(ctx), canManage: (ctx.role === "owner" || ctx.role === "editor") && !ctx.apiKeyId });
      return true;
    }
    const ops = { pause: sync.pauseSync, resume: sync.resumeSync, refresh: sync.refreshSync, stop: sync.stopSync, takeover: sync.takeoverSync } as const;
    const op = parts[3] as keyof typeof ops;
    if (parts.length === 4 && method === "POST" && op in ops) {
      requireInteractive(ctx);
      h.send(res, { syncs: await ops[op](ctx, decodeURIComponent(parts[2])), canManage: true });
      return true;
    }
  }
  // ⌘K 的本体搜索索引（界面扫描 I3）：看得到的本体、对象类型与指标的名字（server/ontology/search-index.ts），只读
  if (parts[1] === "search-index" && parts.length === 2 && method === "GET") {
    const { ontologySearchIndex } = await import("./search-index.ts");
    h.send(res, await ontologySearchIndex(ctx, locale));
    return true;
  }
  if (parts[1] === "scenarios" && parts.length === 2 && method === "POST") {
    const b = parse(z.object({ name: z.string().trim().min(1).max(80), slug: z.string().max(40), description: z.string().max(2000).optional(), uses: z.array(z.string().max(80)).max(200).optional() }), await h.json(req, 20_000));
    const a = await createScenario(ctx, b, locale);
    h.send(res, await presentOntology(ctx, a), 201);
    return true;
  }

  // ── 撤回一次自动执行（为反向动作准备一张确认卡，返回会话；不直接执行） ──
  if (parts[1] === "rules" && parts[3] === "undo" && parts.length === 4 && method === "POST") {
    requireInteractive(ctx);
    const b = parse(z.object({ runId: z.string().min(1).max(64), objectId: z.string().min(1).max(64) }).strict(), await h.json(req, 2000));
    const { undoRuleAction } = await import("./rule-respond.ts");
    h.send(res, await undoRuleAction(ctx, parts[2], b));
    return true;
  }

  // ── 自动规则的抽屉、开关、静默、改数字、删除、复制、接管、续期、运行记录（server/ontology/rule-routes.ts） ──
  if ((parts[1] === "rules" || parts[2] === "rules") && (await (await import("./rule-routes.ts")).handleRulesApi(req, res, ctx, parts, method, locale, h))) return true;

  // ── 先答后建：接好平台就按数据包的默认口径生成公共本体并给第一个数（server/ontology/default-core.ts） ──
  if (parts[1] === "answer-first" && parts.length === 2 && (method === "GET" || method === "POST")) {
    const { answerFirst } = await import("./default-core.ts");
    if (method === "GET") {
      h.send(res, await answerFirst(ctx, locale, { ensure: false }));
      return true;
    }
    requireInteractive(ctx);
    const b = parse(z.object({ picks: z.record(z.string().max(64), z.string().max(200)).optional(), integrationId: z.string().max(80).optional() }).strict(), await h.json(req, 5000));
    // 对话里的集成卡片带着刚接好的集成来：第一个数用这个平台的指标（C 成熟连接）
    let platform: import("../../shared/ontology/standard-actions.ts").StandardPlatform | undefined;
    if (b.integrationId) {
      const { detectPlatform } = await import("./packs/index.ts");
      const { resource } = await import("../store.ts");
      const integ = await resource(ctx, b.integrationId, "integration").catch(() => null);
      const d = integ ? detectPlatform(integ.data as never).platform : "unknown";
      if (d !== "unknown") platform = d;
    }
    const out = await answerFirst(ctx, locale, { ensure: true, picks: b.picks ?? {}, ...(platform ? { platform } : {}) });
    h.send(res, platform ? { ...out, forPlatform: platform } : out);
    return true;
  }
  // 默认口径的现状（T 可信与可控：卡片上的认证标记、「怎么算的」里的「认证为团队口径」）
  if (parts[1] === "basis" && parts.length === 2 && method === "GET") {
    const { basisStatus } = await import("./certification.ts");
    h.send(res, await basisStatus(ctx));
    return true;
  }
  if (parts[1] === "answer-first" && parts[2] === "unconfirm" && parts.length === 3 && method === "POST") {
    requireInteractive(ctx);
    const { unconfirmDefaultBasis } = await import("./default-core.ts");
    h.send(res, await unconfirmDefaultBasis(ctx, locale));
    return true;
  }
  if (parts[1] === "answer-first" && parts[2] === "confirm" && parts.length === 3 && method === "POST") {
    requireInteractive(ctx);
    const { confirmDefaultBasis } = await import("./default-core.ts");
    h.send(res, await confirmDefaultBasis(ctx, locale));
    return true;
  }

  // ── 营销起步模板与一键起步、从标准动作结果里选设置、数据接入清单（server/ontology/templates/apply.ts） ──
  if (parts[1] === "templates" && parts.length === 2 && method === "GET") {
    h.send(res, await templatesOverview(ctx, locale));
    return true;
  }
  if (parts[1] === "templates" && parts[3] === "apply" && parts.length === 4 && method === "POST") {
    requireInteractive(ctx);
    if (!isTemplateId(parts[2])) fail(404, "没有这个模板");
    const b = parse(
      z.object({ timezone: z.string().max(64).optional(), currency: z.string().max(8).optional(), settings: z.record(z.string(), z.string().max(500)).optional(), expectedDraftHash: z.string().min(1).max(64).optional() }).strict(),
      await h.json(req, 50_000),
    );
    h.send(res, await applyTemplate(ctx, parts[2], b, locale));
    return true;
  }
  if (parts[1] === "setting-options" && parts.length === 3 && method === "GET") {
    // 列候选要用到别的设置（Ptengine 的目标列表要先选站点）：对话框里还没保存的值按 with.<设置键> 带来
    const values: Record<string, string> = {};
    for (const [k, v] of url.searchParams) if (k.startsWith("with.") && Object.keys(values).length < 10 && v.length <= 200) values[k.slice(5)] = v;
    h.send(res, await settingOptions(ctx, parts[2], values, locale));
    return true;
  }
  if (parts[1] === "data-access" && parts.length === 2 && method === "GET") {
    h.send(res, await dataAccess(ctx, locale));
    return true;
  }

  // ── 对象别名（对象抽屉「同义词」；删 = 撤销自动加的别名，30 天内不再自动加） ──
  if (parts[1] === "aliases" && parts.length === 2 && method === "GET") {
    const oid = url.searchParams.get("object") ?? "";
    if (!oid || oid.length > 64) fail(400, "要给出对象（object）");
    h.send(res, { aliases: await aliasesOf(ctx, oid) });
    return true;
  }
  if (parts[1] === "aliases" && parts.length === 3 && method === "DELETE") {
    requireInteractive(ctx);
    h.send(res, await removeAlias(ctx, parts[2]));
    return true;
  }

  // ── 一个本体的定义 ──
  if (isOntologyRef(parts[1])) {
    const ref = parts[1];
    if (parts.length === 2 && method === "GET") {
      h.send(res, await presentOntology(ctx, await getOntology(ctx, ref, { locale })));
      return true;
    }
    if (parts.length === 2 && method === "PATCH") {
      const b = parse(z.object({ name: z.string().max(80).optional(), description: z.string().max(2000).optional(), settings: settingsPatch.optional(), ownerId: z.string().min(1).max(64).optional() }), await h.json(req, 50_000));
      h.send(res, await presentOntology(ctx, await patchOntology(ctx, ref, b)));
      return true;
    }
    if (parts.length === 2 && method === "DELETE") {
      await deleteOntology(ctx, ref);
      h.send(res, { ok: true });
      return true;
    }
    if (parts[2] === "draft" && parts.length === 3 && method === "PUT") {
      const b = parse(z.object({ changes: z.array(z.unknown()).max(2000).optional(), definition: z.unknown().optional(), expectedDraftHash: z.string().min(1).max(64) }), await h.json(req, DEF_BODY_MAX));
      const { asset, changes } = await saveDraft(ctx, ref, b);
      // 口径 / 动作改动：后台排一次变更前后
      await scheduleCompareQuietly(ctx, asset.id);
      h.send(res, { ...(await presentOntology(ctx, asset)), changes });
      return true;
    }
    if (parts[2] === "import" && parts.length === 3 && method === "POST") {
      const b = parse(z.object({ definition: z.unknown(), expectedDraftHash: z.string().min(1).max(64).optional() }), await h.json(req, DEF_BODY_MAX));
      const { asset, changes } = await importDefinition(ctx, ref, b.definition, b.expectedDraftHash);
      h.send(res, { ...(await presentOntology(ctx, asset)), changes });
      return true;
    }
    if (parts[2] === "export" && parts.length === 3 && method === "GET") {
      const raw = url.searchParams.get("v");
      const v = raw === null || raw === "" ? undefined : parse(z.coerce.number().int().min(1), raw);
      h.send(res, await exportDefinition(ctx, ref, v));
      return true;
    }
    if (parts[2] === "publish-check" && parts.length === 3 && method === "GET") {
      h.send(res, await publishCheck(ctx, ref));
      return true;
    }
    if (parts[2] === "publish" && parts.length === 3 && method === "POST") {
      const b = parse(z.object({ expectedDraftHash: z.string().min(1).max(64) }), await h.json(req, 2000));
      const r = await publish(ctx, ref, { expectedDraftHash: b.expectedDraftHash });
      h.send(res, { ...(await presentOntology(ctx, r.asset)), v: r.v, warnings: r.check.warnings, plan: r.check.plan });
      return true;
    }
    if (parts[2] === "rollback" && parts.length === 3 && method === "POST") {
      const b = parse(z.object({ v: z.number().int().min(1) }), await h.json(req, 2000));
      const r = await rollback(ctx, ref, b.v);
      h.send(res, { ...(await presentOntology(ctx, r.asset)), v: r.v, warnings: r.check.warnings, plan: r.check.plan });
      return true;
    }
    if (parts[2] === "versions" && parts.length === 3 && method === "GET") {
      h.send(res, await versions(ctx, ref));
      return true;
    }
    // ── 本体变更清单、评审、直接通过 / 退回、撤回（server/ontology/change-review.ts） ──
    if (await handleChangesApi(req, res, ctx, parts, method, h)) return true;
    // ── 变更前后（server/ontology/compare.ts） ──
    if (await handleCompareApi(req, res, ctx, parts, method, h)) return true;
    // ── 最近一次改进建议处理的结果（公共本体、场景都有；公共本体的同时并进 /drift） ──
    if (parts[2] === "usage" && parts.length === 3 && method === "GET") {
      h.send(res, await usageStatus(ctx, ref));
      return true;
    }
    // ── 检查变化、自动应用撤销、分组规则（server/ontology/drift-routes.ts） ──
    if (await handleDriftApi(req, res, ctx, parts, method, h)) return true;
    // ── 基准问题（server/ontology/benchmark.ts） ──
    if (parts[2] === "benchmark" && parts.length === 3 && method === "GET") {
      h.send(res, await benchmarkStatus(ctx, ref, { draft: url.searchParams.get("draft") === "1" }));
      return true;
    }
    if (parts[2] === "benchmark" && parts.length === 3 && method === "PUT") {
      const b = parse(z.object({ cases: z.array(z.unknown()).max(500) }), await h.json(req, 1_000_000));
      h.send(res, await saveBenchmarkQuestions(ctx, ref, b.cases, locale));
      return true;
    }
    // 「答对了，存为基准问题」与撤回（T 可信与可控）
    if (parts[2] === "benchmark" && parts[3] === "verify" && parts.length === 4 && method === "POST") {
      requireInteractive(ctx);
      const b = parse(z.object({ input: z.string().trim().min(1).max(2000), metrics: z.array(z.string().max(200)).max(20) }).strict(), await h.json(req, 20_000));
      h.send(res, await verifyBenchmarkQuestion(ctx, ref, b, locale));
      return true;
    }
    if (parts[2] === "benchmark" && parts[3] === "verify" && parts[4] === "undo" && parts.length === 5 && method === "POST") {
      requireInteractive(ctx);
      const b = parse(z.object({ caseId: z.string().max(80), added: z.boolean(), prev: z.object({ by: z.string().max(80), at: z.number() }).strict().optional() }).strict(), await h.json(req, 2000));
      h.send(res, await unverifyBenchmarkQuestion(ctx, ref, b));
      return true;
    }
    if (parts[2] === "benchmark" && parts[3] === "run" && parts.length === 4 && method === "POST") {
      const b = parse(z.object({ draft: z.boolean().optional() }), await h.json(req, 2000));
      h.send(res, await runBenchmark(ctx, ref, { draft: b.draft, locale }), 201);
      return true;
    }
  }

  // ── 上传文件导入与个人信息同意（server/ontology/import-routes.ts） ──
  if ((parts[1] === "imports" || parts[1] === "consents") && (await handleOntologyImportApi(req, res, ctx, parts, method, url, h))) return true;

  // ── 指标试算、实时查询、对象的关系与违反、验证规则的违反数（在对象与关系之前：它们的路径更具体） ──
  if (["metrics", "live", "objects", "same-name"].includes(parts[1]) || isOntologyRef(parts[1])) {
    if (await handleOntologyUiApi(req, res, ctx, parts, method, url, h)) return true;
  }

  // ── 对象与关系 ──
  if ((parts[1] === "objects" || parts[1] === "links") && (await handleOntologyObjectsApi(req, res, ctx, parts, method, url, h))) return true;

  return false;
}
