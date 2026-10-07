/**
 * 与别处保存的新版本做三方合并（裁定 M2-2）。base 是本地表单打开（或上次合并）时的服务端版本，
 * draft 是本地正在编辑的内容，latest 是服务端现在的版本。
 * - 普通字段逐个判断（终审 Minor 3）：
 *   - 本地一点没动（原始值与 base 相同）→ 取 latest；
 *   - 本地只改了写法（规范值没变，例如刚点「添加开场问题」留下的空行、名称末尾的空格、"12."）→ 别处没改就保留本地原样，
 *     别处改了就取别处的新值——本地没有实质改动，不能算冲突，否则确认覆盖时反而会冲掉别处的修改；
 *   - 本地有实质改动 → 保留本地；两边都改了且结果不同，记为冲突，由调用方决定要不要问用户。
 *   规范值（sameValue）只用来判断"实质改动"与冲突；"本地动没动"看原始值。
 * - id 列表（SET_KEYS）按集合合并：(latest ∪ (draft − base)) − (base − draft)，两边各自的增删都保留。
 *   冲突只可能是"同一个 id 一边加、一边删"；而相对同一个 base，一个 id 不可能在一边是新增、在另一边是删除，
 *   所以集合字段不会产生冲突。典型场景：本地点了「恢复询问」，同时调试栏勾了"以后自动允许"。
 * - adopted：合并后与本地 draft 不同、取了别处新值的字段。调用方据此提示"已载入别处保存的新版本"。
 */
import { locale } from "@/lib/i18n";
import { DRAFT_KEYS, FIELD_LABEL, SET_KEYS, sameValue, type AgentDraft, type DraftKey } from "./model";

function mergeSet(base: string[], draft: string[], latest: string[]): string[] {
  const inBase = new Set(base);
  const inDraft = new Set(draft);
  const inLatest = new Set(latest);
  const removedHere = base.filter((id) => !inDraft.has(id));
  const addedHere = draft.filter((id) => !inBase.has(id) && !inLatest.has(id));
  return [...latest.filter((id) => !removedHere.includes(id)), ...addedHere];
}

export function rebaseDraft(
  base: AgentDraft,
  draft: AgentDraft,
  latest: AgentDraft,
): { draft: AgentDraft; conflicts: DraftKey[]; adopted: DraftKey[] } {
  const next: AgentDraft = { ...draft };
  const set = next as Record<DraftKey, unknown>;
  const conflicts: DraftKey[] = [];
  for (const k of DRAFT_KEYS) {
    if (SET_KEYS.has(k)) set[k] = mergeSet(base[k] as string[], draft[k] as string[], latest[k] as string[]);
    else if (JSON.stringify(draft[k]) === JSON.stringify(base[k])) set[k] = latest[k];
    else if (sameValue(k, draft[k], base[k])) {
      if (!sameValue(k, latest[k], base[k])) set[k] = latest[k];
    } else if (!sameValue(k, latest[k], base[k]) && !sameValue(k, latest[k], draft[k])) conflicts.push(k);
  }
  const adopted = DRAFT_KEYS.filter((k) => !sameValue(k, next[k], draft[k]));
  return { draft: next, conflicts, adopted };
}

/** 「描述」「名称」：每个字段加引号；英文用 "Description", "Name" */
export const conflictLabels = (keys: DraftKey[]): string =>
  locale() === "en" ? keys.map((k) => `"${FIELD_LABEL[k]}"`).join(", ") : keys.map((k) => `「${FIELD_LABEL[k]}」`).join("");
