/**
 * 自动应用（计划 M2-7；设计 §3.7、§9 Q10）：只新增、不改口径的变更直接发布新版本（kind = auto_apply），不经评审；
 * 每次通知能编辑公共本体的人，可以一键撤销。其余（review / owner）一律写进草稿，待评审——交给本体变更清单（M2-5）。
 *
 * - autoApply(ctx, ref, changes, o)：全部是 auto 且本体设置 autoApply 开着 → 发布（草稿里同样的改动并进去，别的未发布修改留着）；
 *   否则把这批变更写进草稿（status = "pending"）。审计 ontology.auto_apply 由发布写；通知 ontology_auto_apply。
 * - undoAutoApply(ctx, ref, v)：v 必须是当前已发布版本、且是自动应用出来的；把 v-1 的定义再发布一次（版本号继续递增），
 *   草稿里撤出这些改动。之后又发布过就 409（去版本历史回滚）。
 * 调用方在发布事务外准备好变更（取样、比较都在事务外）。
 */
import { getBlobText } from "../blobs/store.ts";
import { In } from "typeorm";
import { repo } from "../db/data-source.ts";
import { Memberships, OntoVersions } from "../db/entities.ts";
import { fail, transaction, type Context } from "../store";
import { getAsset } from "../assets/repo";
import { atLeast, permissionOf } from "../assets/acl";
import { notify } from "../assets/notifications.ts";
import { log } from "../log";
import { classifyChange } from "../../shared/ontology/classify.ts";
import { applyChanges, diffDefs } from "../../shared/ontology/diff.ts";
import { autoApplyRecordOf, changeNote, rebaseOnDraft, unrebaseOnDraft, type AutoApplyRecord } from "../../shared/ontology/drift.ts";
import type { BuildNote } from "../../shared/ontology/build/profile.ts";
import { definitionHash } from "../../shared/ontology/version.ts";
import { emptyDef, type ChangeClass, type ChangeOp, type OntologyDef } from "../../shared/ontology/types.ts";
import { lockOntology, ontologyData, resolveOntologyId, writeOntology } from "./defs.ts";
import { publishDefinition } from "./publish.ts";
import { addKey, piiLooksForAdds } from "./pii-columns.ts";

export type AutoApplyResult =
  | { status: "applied"; v: number; changes: (ChangeOp & { class: ChangeClass })[] }
  | { status: "pending"; reason: "review" | "off"; changes: (ChangeOp & { class: ChangeClass })[] }
  | { status: "noop"; changes: [] };

/** 发布用的上下文：自动应用是系统行为（编辑者发起检查也能发布只新增的变更），审计与版本仍记发起人 */
const systemOf = (ctx: Context): Context => ({ ...ctx, system: true });

/** 改草稿（加锁、在事务里）：fn 拿当前草稿、返回新草稿 */
export async function updateDraft(ctx: Context, id: string, fn: (draft: OntologyDef, data: ReturnType<typeof ontologyData>) => OntologyDef): Promise<OntologyDef> {
  return transaction(async () => {
    await lockOntology(ctx, id);
    const a = await getAsset(ctx, id, { need: "edit", kinds: ["ontology"] });
    const data = ontologyData(a);
    const draft = fn(data.draft ?? emptyDef(), data);
    await writeOntology(ctx, a, { draft, draftHash: definitionHash(draft) }, "edit");
    return draft;
  });
}

/** 能编辑这个本体的人（通知用；最多 200 人） */
async function editorsOf(ctx: Context, assetId: string): Promise<string[]> {
  const a = await getAsset(systemOf(ctx), assetId, { kinds: ["ontology"], withData: false });
  const members = await repo(Memberships).find({ where: { workspaceId: ctx.workspaceId, role: In(["owner", "editor", "member"]) }, take: 200 });
  const out: string[] = [];
  for (const m of members) {
    const level = await permissionOf({ workspaceId: ctx.workspaceId, userId: m.userId, role: m.role as Context["role"] }, { id: a.id, kind: "ontology", ownerId: a.ownerId, visibility: a.visibility, summary: a.summary as Record<string, unknown> });
    if (atLeast(level, "edit")) out.push(m.userId);
  }
  return out;
}

async function notifyEditors(ctx: Context, assetId: string, data: Record<string, unknown>) {
  try {
    for (const userId of await editorsOf(ctx, assetId)) await notify({ workspaceId: ctx.workspaceId, userId, actorId: ctx.userId || "system", kind: "ontology_auto_apply", assetId, data });
  } catch (e) {
    log.warn("自动应用通知失败", { err: e });
  }
}

/**
 * 自动应用一批变更（相对当前已发布版本）。notes：每条变更给人看的句子（按变更 id；没有的用通用句子）。
 * 返回发布了哪个版本，或者为什么放进了草稿。
 */
export async function autoApply(ctx: Context, ref: string, changes: ChangeOp[], o: { notes?: Map<string, BuildNote>; force?: "pending"; /** 能发布的人在确认卡上确认过（确认卡就是评审，§3.3）：不再按分类挡 */ approved?: boolean } = {}): Promise<AutoApplyResult> {
  if (!changes.length) return { status: "noop", changes: [] };
  const id = await resolveOntologyId(ctx, ref);
  const a = await getAsset(ctx, id, { need: "edit", kinds: ["ontology"] });
  const data = ontologyData(a);
  const published = data.published;
  // 新加的属性：决策服务另外判像个人信息、或这次没能确认的，不自动应用（WP3 #104；只升不降，规则认出的 classify 自己挡）
  const looks = await piiLooksForAdds({ ctx }, changes);
  const classified = changes.map((c) => ({ ...c, class: classifyChange(c, published, data.layer, looks.size ? { piiLooks: (t, p) => looks.has(addKey(t, p)) } : {}) }));
  const allAuto = !!published && (o.approved === true ? classified.every((c) => c.class !== "owner") : classified.every((c) => c.class === "auto"));
  const on = data.settings?.autoApply !== false;
  if (!allAuto || !on || o.force === "pending") {
    // 待评审：写进草稿（已经在草稿里的不重复写）
    await updateDraft(ctx, id, (draft) => {
      const open = new Set(diffDefs(published, draft).map((c) => c.id));
      const todo = changes.filter((c) => !open.has(c.id));
      return todo.length ? applyChanges(draft, todo) : draft;
    });
    // 口径 / 动作改动进了草稿：后台排一次变更前后（P1 E2；缺口处理也走这里）
    await (await import("./compare.ts")).scheduleCompareQuietly(ctx, id);
    return { status: "pending", reason: allAuto && !on ? "off" : "review", changes: classified };
  }
  const next = applyChanges(published!, changes);
  const items = changes.map((c) => o.notes?.get(c.id) ?? changeNote(c, published));
  const sys = systemOf(ctx);
  const r = await publishDefinition(sys, id, {
    kind: "auto_apply",
    // 能发布的人在确认卡上确认过（approved）：新增 / 改了的指标按他记认证；纯自动应用不记
    ...(o.approved === true && ctx.userId && !ctx.system ? { certifyBy: ctx.userId } : {}),
    definition: { ...next, build: data.draft?.build },
    expectV: data.v,
    keepDraft: (cur) => {
      const record: AutoApplyRecord = { v: data.v + 1, at: Date.now(), by: ctx.userId || "system", items: dedupeNotes(items) };
      return { ...rebaseOnDraft(cur, changes), build: { ...((cur.build as Record<string, unknown>) ?? {}), autoApply: record } };
    },
  });
  await notifyEditors(ctx, id, { name: a.name, assetKind: "ontology", v: r.v, count: changes.length });
  return { status: "applied", v: r.v, changes: classified };
}

const dedupeNotes = (xs: BuildNote[]) => {
  const seen = new Set<string>();
  return xs.filter((x) => {
    const k = JSON.stringify(x);
    return seen.has(k) ? false : (seen.add(k), true);
  });
};

/** 撤销一次自动应用：把 v-1 的定义再发布（版本号继续递增），草稿里撤出这些改动 */
export async function undoAutoApply(ctx: Context, ref: string, v: number) {
  const id = await resolveOntologyId(ctx, ref);
  const a = await getAsset(ctx, id, { need: "edit", kinds: ["ontology"] });
  const data = ontologyData(a);
  if (data.v !== v) fail(409, "之后又发布过新版本，不能直接撤销这次自动应用：去版本历史回滚", undefined, { code: "not_latest" });
  const rows = await repo(OntoVersions).find({ where: { workspaceId: ctx.workspaceId, ontologyId: id, v: In([v, v - 1]) } });
  const cur = rows.find((r) => Number(r.v) === v);
  const prev = rows.find((r) => Number(r.v) === v - 1);
  if (!cur || cur.kind !== "auto_apply" || !prev) fail(400, "v{v} 不是自动应用出来的版本", { v }, { code: "not_auto_apply" });
  const before = JSON.parse(await getBlobText(prev!.workspaceId, prev!.definitionSha)) as OntologyDef;
  const after = JSON.parse(await getBlobText(cur!.workspaceId, cur!.definitionSha)) as OntologyDef;
  const changes = diffDefs(before, after);
  const r = await publishDefinition(systemOf(ctx), id, {
    kind: "rollback",
    fromV: v - 1,
    expectV: v,
    definition: { ...before, build: data.draft?.build },
    keepDraft: (draft) => {
      const rec = autoApplyRecordOf(draft.build);
      const build = { ...((draft.build as Record<string, unknown>) ?? {}), ...(rec && rec.v === v ? { autoApply: { ...rec, undone: true } } : {}) };
      return { ...unrebaseOnDraft(draft, changes), build };
    },
  });
  return { v: r.v, asset: r.asset };
}
