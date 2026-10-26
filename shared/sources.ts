// 回答的出处（单一主助手设计 §3.2「出处」、§4.2；计划 S1-2）：服务端 server/engine/sources.ts 汇总、发 sources_used 事件，
// 前端 src/features/conversation/SourcesLine.tsx 在回答上方显示「用到：本体·X vN　资产·Y　记忆·Z」，点开是来源面板。

export type SourceKind = "ontology" | "asset" | "memory" | /** 帮助中心的页面（server/engine/read-help.ts read_help） */ "help" | /** 学一下学来的背景信息（server/learn/、查背景信息时用到） */ "learned";

/**
 * 一条出处。detail 是用到的方式（给界面拼说明）：
 *   本体：「metric:<标题>」「type:<标题>」「describe」；
 *   资产：「read」读取、「query」查询数据表、「mention」用户在消息里 @ 的；
 *   记忆：「profile」注入的「关于你」、「search」检索命中。
 */
export type SourceRef = {
  kind: SourceKind;
  id: string;
  name: string;
  /** 本体：用到的发布版本 */
  version?: number;
  /** 本体：公共本体 / 场景 */
  layer?: "core" | "scenario";
  /** 资产：资产类型（page / file / table …） */
  assetKind?: string;
  /** 帮助中心：页面地址（id 也是它） */
  url?: string;
  /** 学到的（kind learned）：哪一类（shared/learn.ts LearnKind）、原文名、原文资产、原话与段号、哪天学的 */
  learn?: { kind: string; source: string; assetId?: string; quote: string; paragraph?: number; at: number };
  detail?: string[];
};

/** 一次运行最多记几条出处 */
export const MAX_SOURCES = 30;
/** 同类多于这个数时「用到」一行折叠成「本体·N 个」 */
export const SOURCES_FOLD_OVER = 2;

export const SOURCE_KINDS: readonly SourceKind[] = ["ontology", "learned", "asset", "memory", "help"];

/** 事件 / 会话详情里的出处清单（坏数据丢掉） */
export function parseSources(v: unknown): SourceRef[] {
  const items = Array.isArray(v) ? v : Array.isArray((v as { items?: unknown } | null)?.items) ? (v as { items: unknown[] }).items : [];
  return items.filter((x): x is SourceRef => !!x && typeof x === "object" && SOURCE_KINDS.includes((x as SourceRef).kind) && typeof (x as SourceRef).id === "string" && typeof (x as SourceRef).name === "string");
}

/** 「用到」一行的分组：按本体、资产、记忆的顺序；同类多于 SOURCES_FOLD_OVER 个时折叠成一项 */
export type SourceChip = { kind: SourceKind; items: SourceRef[]; folded: boolean };
export function sourceChips(list: SourceRef[]): SourceChip[] {
  const out: SourceChip[] = [];
  for (const kind of SOURCE_KINDS) {
    const items = list.filter((s) => s.kind === kind);
    if (!items.length) continue;
    if (items.length > SOURCES_FOLD_OVER) out.push({ kind, items, folded: true });
    else for (const s of items) out.push({ kind, items: [s], folded: false });
  }
  return out;
}
