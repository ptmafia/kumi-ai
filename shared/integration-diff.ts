/**
 * save_integration 确认卡：这次保存相对已有集成改了哪些动作（真实模型走查 8 严重 6：卡片只写「更新系统集成「Meta 广告」：5 个动作」，
 * 看不出删掉了 get_ad_insights）。前后端共用的纯函数；服务端的预览（server/integrations/save-preview.ts）另外查出被删动作的使用方。
 *
 * - 同名：方法、路径、参数、读写、确认要求、名称、说明有变就算「修改」，列出改了哪几项；
 * - 旧的没了、新的多了、方法与路径一样：算「改名」（动作名变了，用到旧名字的地方会找不到它）；
 * - 其余旧的没了算「删除」，新的多了算「新增」。
 */
import type { IntegrationAction } from "./types";

export type IntegrationActionBrief = { name: string; title: string; method: string; path: string; effect: "read" | "write" };
/** 修改了哪几项（界面翻译成「地址」「参数」……） */
export type IntegrationActionField = "title" | "description" | "method" | "path" | "input" | "query" | "effect" | "approval" | "preview";
/** 用到某个动作的地方：绑定了这个集成的 Agent（能调它的所有动作）、申请了调用这个集成的应用、数据来源用到这个动作的本体 */
export type IntegrationActionUsers = { agents: string[]; apps: string[]; ontologies: string[] };

export type IntegrationSavePreviewData = {
  mode: "create" | "update";
  /** 保存后的显示名 */
  name: string;
  /** 更新时：现在的名字与状态 */
  current?: { id: string; name: string; status: "draft" | "ready" };
  added: IntegrationActionBrief[];
  removed: (IntegrationActionBrief & { users?: IntegrationActionUsers })[];
  renamed: { from: IntegrationActionBrief; to: IntegrationActionBrief; users?: IntegrationActionUsers }[];
  changed: (IntegrationActionBrief & { fields: IntegrationActionField[] })[];
  /** 没变的动作个数 */
  unchanged: number;
};

type Act = Partial<IntegrationAction> & { name: string };

const FIELDS: IntegrationActionField[] = ["title", "description", "method", "path", "input", "query", "effect", "approval", "preview"];
const canon = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x)) ?? "";
const norm = (a: Act, f: IntegrationActionField): unknown => {
  const v = a[f];
  if (f === "description") return String(v ?? "").trim();
  if (f === "approval") return (v as boolean | undefined) ?? a.effect === "write";
  if (f === "query") return (v as string[] | undefined)?.length ? v : undefined;
  if (f === "input") return v && Object.keys(v as object).length ? v : undefined;
  return v ?? undefined;
};

export const actionBrief = (a: Act): IntegrationActionBrief => ({ name: a.name, title: String(a.title ?? "") || a.name, method: String(a.method ?? ""), path: String(a.path ?? ""), effect: a.effect === "write" ? "write" : "read" });

export function diffIntegrationActions(before: Act[], after: Act[]): Pick<IntegrationSavePreviewData, "added" | "removed" | "renamed" | "changed" | "unchanged"> {
  const oldBy = new Map(before.map((a) => [a.name, a]));
  const newBy = new Map(after.map((a) => [a.name, a]));
  const changed: IntegrationSavePreviewData["changed"] = [];
  let unchanged = 0;
  for (const a of after) {
    const o = oldBy.get(a.name);
    if (!o) continue;
    const fields = FIELDS.filter((f) => canon(norm(o, f)) !== canon(norm(a, f)));
    if (fields.length) changed.push({ ...actionBrief(a), fields });
    else unchanged++;
  }
  let gone = before.filter((a) => !newBy.has(a.name));
  let fresh = after.filter((a) => !oldBy.has(a.name));
  const renamed: IntegrationSavePreviewData["renamed"] = [];
  for (const o of [...gone]) {
    const n = fresh.find((x) => String(x.method ?? "") === String(o.method ?? "") && String(x.path ?? "") === String(o.path ?? ""));
    if (!n) continue;
    renamed.push({ from: actionBrief(o), to: actionBrief(n) });
    gone = gone.filter((x) => x !== o);
    fresh = fresh.filter((x) => x !== n);
  }
  return { added: fresh.map(actionBrief), removed: gone.map(actionBrief), renamed, changed, unchanged };
}

/** 有没有人在用（任何一类非空） */
export const hasUsers = (u?: IntegrationActionUsers): u is IntegrationActionUsers => !!u && (u.agents.length > 0 || u.apps.length > 0 || u.ontologies.length > 0);
