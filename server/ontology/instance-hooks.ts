// 对象层挂到发布流程上的检查与钩子（计划 M1-4 registerPublishCheck / onPublished，M1-5）：
// - 发布检查：ontologyDataCheck（加必填 / 收紧取值 / 加唯一且已有数据不合法 → 拒绝；新 error 验证规则有违反、去掉有对象的类型 → 警告）；
// - 发布后（同一个事务里）：去掉的 native 类型把对象连同关系软删（30 天后由保留期彻底删除）；新的 error 验证规则的违反者记进违反清单。
// 由 server/ontology/object-routes.ts 引入（随 /api/ontology 一起加载）；单独调用 publish() 的地方要先 import 本文件。
import { In, IsNull } from "typeorm";
import { repo } from "../db/data-source.ts";
import { OntoLinks, OntoObjects, OntoViolations } from "../db/entities.ts";
import { id as newId, now } from "../store";
import { scopedName } from "../../shared/ontology/names.ts";
import { onPublished, registerPublishCheck, type PublishCheckInput } from "./publish.ts";
import { catalogOf, type InstanceRuntime } from "./catalog.ts";
import { ontologyDataCheck, violators } from "./constraints.ts";

const CORE_PLACEHOLDER = "core";

export async function dataPublishCheck(input: PublishCheckInput) {
  return ontologyDataCheck({
    workspaceId: input.ctx.workspaceId,
    ontologyId: input.ontology.id,
    layer: input.ontology.layer,
    slug: input.ontology.slug,
    prev: input.published,
    next: input.next,
    core: input.core ? { id: CORE_PLACEHOLDER, def: input.core } : null,
  });
}

const VIOLATIONS_MAX = 1000;

export async function afterPublishInstances(input: PublishCheckInput & { v: number }): Promise<void> {
  const ws = input.ctx.workspaceId;
  const { layer, slug, id: ontologyId } = input.ontology;
  const t = now();
  const full = (n: string) => scopedName(layer, slug, n);
  const kept = new Set(input.next.types.filter((x) => !x.retired).map((x) => full(x.name)));
  // 去掉的 native 类型：对象与关系软删
  for (const old of input.published?.types ?? []) {
    const name = full(old.name);
    if (old.origin !== "native" || kept.has(name)) continue;
    for (;;) {
      const rows = await repo(OntoObjects).find({ where: { workspaceId: ws, type: name, deletedAt: IsNull() }, select: { id: true }, take: 500 });
      if (!rows.length) break;
      const ids = rows.map((r) => r.id);
      await repo(OntoLinks).update({ workspaceId: ws, fromId: In(ids), deletedAt: IsNull() }, { deletedAt: t });
      await repo(OntoLinks).update({ workspaceId: ws, toId: In(ids), deletedAt: IsNull() }, { deletedAt: t });
      await repo(OntoObjects).update({ workspaceId: ws, id: In(ids) }, { deletedAt: t, deletedReason: "type_removed", u1: null, u2: null, updatedAt: t });
      if (rows.length < 500) break;
    }
  }
  // 新的或改过的 error 验证规则：违反者进违反清单（已经开着的不重复记）
  const rt: InstanceRuntime =
    layer === "core" ? { core: { id: ontologyId, v: input.v, def: input.next }, scenarios: [] } : { core: input.core ? { id: CORE_PLACEHOLDER, v: 0, def: input.core } : null, scenarios: [{ id: ontologyId, slug, v: input.v, def: input.next }] };
  const cat = catalogOf(rt);
  const prev = new Map((input.published?.constraints ?? []).map((c) => [full(c.name), c]));
  for (const r of cat.rules) {
    if (r.kind !== "constraint" || r.ontologyId !== ontologyId || r.severity !== "error" || !r.def) continue;
    const b = prev.get(r.name);
    if (b && b.check === r.def.check && b.on === r.def.on && b.severity === "error") continue;
    const v = await violators(ws, cat, r, VIOLATIONS_MAX);
    if (!v?.ids.length) continue;
    const open = new Set((await repo(OntoViolations).find({ where: { workspaceId: ws, constraintName: r.name, resolvedAt: IsNull() }, select: { objectId: true } })).map((x) => x.objectId));
    const add = v.ids.filter((id) => !open.has(id));
    if (add.length)
      await repo(OntoViolations).insert(add.map((objectId) => ({ id: newId("ov"), workspaceId: ws, ontologyId, constraintName: r.name, objectId, detail: JSON.stringify({ message: r.message, severity: "error" }), firstSeenAt: t, resolvedAt: null })));
  }
}

registerPublishCheck(dataPublishCheck);
onPublished(afterPublishInstances);
