// 确认卡上同名对象分得清、看得出「不是刚才名单里的那个」（真实复测 r15 P0，pauseact2）：
// 「把上周 ROAS 最差的 3 个还在投放的广告活动准备暂停」——排名（compute_metric）给出的是已暂停的 olqlfn…、oa3sbg…，
// 模型用 resolve_entity 按名字重新定位，换成了同名、在投的 oobm6u…、ow4jpp… 去暂停；确认卡上只有名字，用户分辨不出。
// - 按 _oid 比：要动的对象在本会话某次 compute_metric 的分组行里 = 在名单里；不在名单里、名字却和名单里某一行一样 = 换成了同名的另一个。
//   名字只用来认「同名」（去掉服务端加的区分后缀后完全相等），不按文字判断别的。
// - 区分信息用 sameNameTails（与排名卡上的后缀同一套：状态、日期、预算……），这个对象和名单里那一个各取一份。
// - 只在确认卡上标出来（提醒 + 名单行的后缀），不拦：用户确实要动另一个同名的时照样能确认。
import { msg, type Locale } from "../../shared/i18n/index.ts";
import { baseTitle } from "../../shared/ontology/rank-order.ts";
import type { OntologyActionWarning } from "../../shared/cards/types.ts";
import type { Context } from "../store";
import { sameNameTails } from "./metrics.ts";
import { objectsByIds } from "./traverse.ts";
import type { OntologyRuntime } from "./runtime.ts";

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** 名单里的一行：对象编号与排名卡上的名字（带服务端加的后缀） */
export type ListedRow = { oid: string; title: string };

/** compute_metric 结果里按对象分组的行（group 里的 { id, title }） */
function listedRows(result: unknown): ListedRow[] {
  const rows = isObj(result) && Array.isArray(result.rows) ? result.rows : [];
  const out: ListedRow[] = [];
  for (const r of rows) {
    if (!isObj(r) || !isObj(r.group)) continue;
    for (const v of Object.values(r.group)) if (isObj(v) && typeof v.id === "string" && typeof v.title === "string" && v.id) out.push({ oid: v.id, title: v.title });
  }
  return out;
}

/**
 * 要动的对象里，不在名单里、却和名单里某一行同名的：对象编号 → 名单里那一行（多次计算时取最近一次里的）。
 * results：本会话 compute_metric 的结果，按时间先后。不在任何名单里、也不同名的不算（可能是用户另外点名的）。
 */
export function offListSameName(results: readonly unknown[], objects: readonly { oid: string; title: string }[]): Map<string, ListedRow> {
  const out = new Map<string, ListedRow>();
  const lists = results.map(listedRows).filter((x) => x.length);
  if (!lists.length) return out;
  const inList = new Set(lists.flat().map((x) => x.oid));
  for (const o of objects) {
    if (inList.has(o.oid)) continue;
    const name = o.title.trim();
    if (!name) continue;
    for (const list of [...lists].reverse()) {
      const hit = list.find((x) => x.oid !== o.oid && (x.title.trim() === name || baseTitle(x.title) === name));
      if (hit) {
        out.set(o.oid, hit);
        break;
      }
    }
  }
  return out;
}

const OFF_LIST = msg("「{title}」不是刚才名单里的那个：名单里的是「{listed}」，这是另一个同名的（{tail}）。确认前核对一下");
const OFF_LIST_PLAIN = msg("「{title}」不是刚才名单里的那个：名单里的是「{listed}」，这是另一个同名的。确认前核对一下");

export type ListedCheck = {
  /** 对象编号 → 区分同名对象的说法（与排名卡上的后缀同一套） */
  distinct: Map<string, string>;
  /** 不在名单里、和名单里某一行同名的对象 */
  offList: Set<string>;
  warnings: OntologyActionWarning[];
};

/**
 * 确认卡上的同名区分与「不是名单里那个」的提醒。items：要动的对象（plan.before 是这次实时取到的对象）。
 * 取名单里那几个对象失败时只写提醒、不带区分说法（不影响出卡）。
 */
export async function listedCheck(
  ctx: Context,
  rt: OntologyRuntime,
  typeName: string,
  items: readonly { oid: string; title: string; obj: Record<string, unknown> | null }[],
  results: readonly unknown[],
  locale: Locale,
): Promise<ListedCheck> {
  const out: ListedCheck = { distinct: new Map(), offList: new Set(), warnings: [] };
  const t = rt.types.get(typeName);
  if (!t || !items.length) return out;
  const keyOf = (o: Record<string, unknown> | null | undefined) => (o ? Object.fromEntries(t.primaryKey.map((p) => [p, o[p]])) : null);
  const off = offListSameName(results, items);
  // 名单里那几个对象（区分说法要两边比）
  let peers = new Map<string, Record<string, unknown>>();
  if (off.size)
    try {
      peers = (await objectsByIds(ctx, rt, t.name, [...new Set([...off.values()].map((x) => x.oid))])).objects;
    } catch {
      peers = new Map();
    }
  const objOf = new Map(items.map((x) => [x.oid, x.obj] as const));
  for (const [oid, listed] of off) {
    out.offList.add(oid);
    const item = items.find((x) => x.oid === oid)!;
    const peer = peers.get(listed.oid);
    const tails = peer ? sameNameTails(t, [{ id: oid, key: keyOf(objOf.get(oid)), obj: objOf.get(oid) ?? undefined }, { id: listed.oid, key: keyOf(peer), obj: peer }], locale) : new Map<string, string>();
    const tail = tails.get(oid);
    if (tail) out.distinct.set(oid, tail);
    out.warnings.push(tail ? { message: OFF_LIST, params: { title: item.title, listed: listed.title, tail } } : { message: OFF_LIST_PLAIN, params: { title: item.title, listed: listed.title } });
  }
  // 这次要动的几个之间同名：各自带上区分说法
  const byTitle = new Map<string, string[]>();
  for (const x of items) byTitle.set(x.title, [...(byTitle.get(x.title) ?? []), x.oid]);
  for (const ids of byTitle.values()) {
    if (ids.length < 2) continue;
    const tails = sameNameTails(t, ids.map((id) => ({ id, key: keyOf(objOf.get(id)), obj: objOf.get(id) ?? undefined })), locale);
    for (const id of ids) if (!out.distinct.has(id) && tails.get(id)) out.distinct.set(id, tails.get(id)!);
  }
  return out;
}
