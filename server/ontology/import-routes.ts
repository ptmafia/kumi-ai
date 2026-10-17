/**
 * 上传导入与个人信息同意的接口（计划 §F.2，M2-10）：/api/ontology/imports、/api/ontology/consents。由 server/ontology/routes.ts 调用。
 * - 文件只能是自己上传的（POST /uploads 的 id）或资产库里看得到的表格文件；会话附件只给 Agent 工具用。
 * - 写入要目标类型所在本体的编辑权限（import.ts 的 importTarget）；同意、拒绝、撤回只有工作空间所有者（登录用户）。
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { fail, parse, requireInteractive, requireRun, type Context } from "../store";
import { requestOwnerSetup } from "../assets/notifications.ts";
import { consentText, type ConsentScope } from "../../shared/ontology/import.ts";
import type { OntologyDef } from "../../shared/ontology/types.ts";
import { getOntology, ontologyData } from "./defs.ts";
import { approveImport, getImport, listImports, previewImport, rejectImport, resumeImport, runImport, startImport } from "./import.ts";
import { assertConsentOwner, consentCoverage, grantConsent, listConsents, revokeConsent, uncoveredPii } from "./consents.ts";

type Helpers = { send: (res: ServerResponse, data: unknown, status?: number) => void; json: (req: IncomingMessage, max?: number) => Promise<any> };

const fileRef = z.discriminatedUnion("kind", [z.object({ kind: z.literal("upload"), id: z.string().min(1).max(64) }).strict(), z.object({ kind: z.literal("asset"), id: z.string().min(1).max(64) }).strict()]);
const mapping = z.record(z.string().max(200), z.string().max(120).nullable());
const importBody = z.object({ file: fileRef, type: z.string().min(1).max(80), mapping: mapping.optional(), sheet: z.string().max(200).optional(), numberFormats: z.record(z.string().max(500), z.enum([".", ","])).optional() }).strict();
const typeBody = z.object({ ontology: z.string().min(1).max(80), type: z.string().min(1).max(80) }).strict();

/** 草稿（没有就已发布）里的这个类型 */
function draftType(def: OntologyDef | null, type: string) {
  return def?.types.find((t) => t.name === type) ?? null;
}

export async function handleOntologyImportApi(req: IncomingMessage, res: ServerResponse, ctx: Context, parts: string[], method: string, url: URL, h: Helpers): Promise<boolean> {
  if (parts[1] === "imports") {
    requireInteractive(ctx);
    requireRun(ctx);
    if (parts[2] === "preview" && parts.length === 3 && method === "POST") {
      h.send(res, await previewImport(ctx, parse(importBody, await h.json(req, 200_000))));
      return true;
    }
    if (parts.length === 2 && method === "POST") {
      const b = parse(importBody.extend({ consent: z.boolean().optional(), wait: z.boolean().optional() }), await h.json(req, 200_000));
      const { wait, ...input } = b;
      const r = await startImport(ctx, input);
      if (r.waiting) return h.send(res, { run: r.run, waiting: true, notified: r.notified ?? 0 }, 201), true;
      const job = runImport(ctx, r.run.id);
      if (wait) return h.send(res, { run: await job, waiting: false }, 201), true;
      job.catch(() => {});
      h.send(res, { run: r.run, waiting: false }, 201);
      return true;
    }
    if (parts.length === 2 && method === "GET") {
      const status = url.searchParams.get("status") || undefined;
      const type = url.searchParams.get("type") || undefined;
      h.send(res, { imports: await listImports(ctx, { status: status as never, type }) });
      return true;
    }
    const id = parts[2];
    if (id && parts.length === 3 && method === "GET") {
      h.send(res, await getImport(ctx, id));
      return true;
    }
    if (id && parts.length === 4 && method === "POST") {
      const b = parse(z.object({ wait: z.boolean().optional() }).strict(), (await h.json(req, 2000)) ?? {});
      if (parts[3] === "approve") return h.send(res, await approveImport(ctx, id, b)), true;
      if (parts[3] === "reject") return h.send(res, await rejectImport(ctx, id)), true;
      if (parts[3] === "resume") return h.send(res, await resumeImport(ctx, id, b)), true;
    }
    fail(404, "接口不存在");
  }

  if (parts[1] === "consents") {
    requireInteractive(ctx);
    if (parts.length === 2 && method === "GET") {
      h.send(res, { consents: await listConsents(ctx) });
      return true;
    }
    // 所有者同意一个类型保存个人信息（发布含个人信息属性的团队维护类型之前）
    if (parts.length === 2 && method === "POST") {
      assertConsentOwner(ctx);
      const b = parse(typeBody, await h.json(req, 5000));
      const a = await getOntology(ctx, b.ontology, { need: "view" });
      const data = ontologyData(a);
      const t = draftType(data.draft, b.type) ?? draftType(data.published, b.type);
      if (!t || t.origin !== "native") fail(400, "没有团队维护的类型「{type}」", { type: b.type });
      const props = uncoveredPii(await consentCoverage(ctx.workspaceId), a.id, t!);
      if (!props.length) fail(400, "「{type}」没有需要同意的个人信息属性", { type: t!.title || t!.name });
      const scope: ConsentScope = { kind: "type", ontologyId: a.id, type: t!.name, typeTitle: t!.title || t!.name, properties: props };
      const cols = props.map((p) => {
        const d = t!.properties.find((x) => x.name === p)!;
        return { column: d.title || p, property: p, propertyTitle: d.title || p, level: d.pii as "contact" | "personal" };
      });
      h.send(res, await grantConsent(ctx, scope, consentText(scope, cols, a.name)), 201);
      return true;
    }
    // 不是所有者：请所有者同意（站内通知，未读期间不重复发）
    if (parts[2] === "request" && parts.length === 3 && method === "POST") {
      if (ctx.role === "owner") fail(400, "你就是工作空间所有者，可以直接同意");
      const b = parse(typeBody, await h.json(req, 5000));
      const a = await getOntology(ctx, b.ontology, { need: "edit" });
      const t = draftType(ontologyData(a).draft, b.type);
      if (!t) fail(400, "没有团队维护的类型「{type}」", { type: b.type });
      const sent = await requestOwnerSetup(ctx, { assetId: a.id, data: { topic: "ontology_consent", assetKind: "ontology", name: t!.title || t!.name, type: t!.name } });
      h.send(res, { sent });
      return true;
    }
    if (parts[2] && parts[3] === "revoke" && parts.length === 4 && method === "POST") {
      h.send(res, await revokeConsent(ctx, parts[2]));
      return true;
    }
    fail(404, "接口不存在");
  }
  return false;
}
