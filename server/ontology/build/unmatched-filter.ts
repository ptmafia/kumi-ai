/**
 * 「排除对不上的」不能写死编号（真实模型走查 11 严重 6）：搭建模式把对不上会员名单的会员号写成
 * `!(member_no in ['M3050','M0999','M2007'])`，以后新来的对不上的流水不会被排除，口径悄悄变了。
 * 度量的筛选里「外键那一列 不在 [几个值]」、而这几个值在关系那头的类型里一个都找不到（= 就是对不上的那些）时退回，
 * 给正确写法 exists(link.关系)（只算关联到了的记录）。列出的值在那头找得到（排除某几个真实会员、测试号）不拦。
 */
import { In, IsNull } from "typeorm";
import type { Context } from "../../store";
import { repo } from "../../db/data-source.ts";
import { OntoObjects } from "../../db/entities.ts";
import { tryParseExpr, walkExpr, type Expr } from "../../../shared/ontology/expr.ts";
import { keyOf, objectId } from "../../../shared/ontology/ids.ts";
import { findType, type NameScope } from "../../../shared/ontology/names.ts";
import type { ChangeOp, MeasureDef, OntologyDef } from "../../../shared/ontology/types.ts";

/** 筛选里「!(prop in [字面量…])」的那些：属性名 → 值 */
export function negatedLists(e: Expr): { prop: string; values: string[] }[] {
  const out: { prop: string; values: string[] }[] = [];
  walkExpr(e, (n) => {
    if (n.k !== "un" || n.op !== "!" || n.x.k !== "in") return;
    const x = n.x;
    const prop = x.x.k === "prop" ? x.x.name : x.x.k === "ref" && x.x.root === "this" ? x.x.name : null;
    if (!prop || !x.list.length || !x.list.every((v) => v.k === "lit" && (typeof v.v === "string" || typeof v.v === "number"))) return;
    out.push({ prop, values: x.list.map((v) => String((v as { v: unknown }).v)) });
  });
  return out;
}

const local = (n: string) => n.slice(n.indexOf(".") + 1);

/** 这批变更里有把「对不上的编号」写死的度量：给模型的退回说明；没有返回 null */
export async function hardcodedUnmatchedRefusal(ctx: Context, after: OntologyDef, scope: NameScope, changes: ChangeOp[]): Promise<string | null> {
  const names = new Set(changes.filter((c) => c.kind === "measure" && c.op !== "remove").map((c) => c.name));
  const lines: string[] = [];
  for (const m of after.measures as MeasureDef[]) {
    if (!names.has(m.name) && !names.has(local(m.name))) continue;
    if (!m.filter) continue;
    const parsed = tryParseExpr(m.filter);
    if (!("expr" in parsed)) continue;
    const from = findType(after, scope, m.on);
    if (!from) continue;
    for (const { prop, values } of negatedLists(parsed.expr)) {
      for (const l of [...after.links, ...(scope.core?.links ?? [])]) {
        if (l.basis !== "foreign_key" || l.foreignKey?.from.length !== 1 || l.foreignKey.from[0] !== prop) continue;
        if (findType(after, scope, l.from)?.name !== from.name) continue;
        const to = findType(after, scope, l.to);
        if (!to || to.origin !== "native") continue;
        const toKey = l.foreignKey.to[0];
        const ids = values.map((v) => keyOf(to, { [toKey]: v })).filter((k): k is string => !!k).map((k) => objectId(ctx.workspaceId, to.name, k));
        if (!ids.length) continue;
        const found = await repo(OntoObjects).count({ where: { workspaceId: ctx.workspaceId, id: In(ids), deletedAt: IsNull() } });
        if (found > 0) continue;
        const linkName = local(l.name);
        // i18n-ignore：给模型看的工具错误
        lines.push(
          `度量「${m.name}」的筛选把对不上「${to.title || to.name}」名单的${values.length} 个编号写死了（!(${prop} in [${values.slice(0, 5).map((v) => `'${v}'`).join(", ")}${values.length > 5 ? ", …" : ""}])）：以后新来的对不上的记录不会被排除，口径会悄悄变。` +
            `改成按关系筛：把这一段换成 exists(link.${linkName})（只算关联到了${to.title || to.name}的记录；要只看对不上的写 !exists(link.${linkName})），其余条件照旧。`,
        );
      }
    }
  }
  return lines.length ? `这批变更还不能保存：\n${lines.join("\n")}` : null;
}
