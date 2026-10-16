// 回答正文里的数有没有出处（真实复测 r5，shared/cards/text-grounding.ts）：每一轮的最终回答和「到这一轮为止」的工具结果、用户说的话对照，
// 明显不在任何结果里、也不是简单换算得到的数，在回答下面写一行提醒。界面自己算，不改模型看到的内容；服务端另有一次重写提醒。
import { numberPool, ungroundedNumbers, type NumberPool as Pool, type PoolEntry } from "../../../shared/cards/text-grounding.ts";
import { humanText } from "../../../shared/human-text.ts";
import { turnStepsInOrder } from "./workLayout";
import type { Turn } from "./types";

export type NumberPool = Pool;

/** 每一步收进出处池的数：按步骤编号 + 状态 + 结果长度缓存（流式更新时每次重建 turns，不重新解析每个工具结果） */
const cache = new Map<string, NumberPool>();
function stepPool(entry: PoolEntry, key: string): NumberPool {
  const hit = cache.get(key);
  if (hit) return hit;
  const got = numberPool([entry]);
  if (cache.size > 3000) cache.clear();
  cache.set(key, got);
  return got;
}

/** 每一轮的出处池：这一轮和之前几轮的工具结果（出错的、出卡片的不算）与用户说的话 */
export function poolsByTurn(turns: readonly Turn[]): Map<string, NumberPool> {
  const out = new Map<string, NumberPool>();
  const pool: number[] = [];
  const heads: number[] = [];
  const rows: NonNullable<NumberPool["rows"]> = [];
  const free: number[] = [];
  let tools = 0;
  const add = (n: NumberPool) => {
    for (const x of n.pool) pool.push(x);
    for (const x of n.heads) heads.push(x);
    for (const x of n.rows ?? []) rows.push(x);
    for (const x of n.free ?? []) free.push(x);
    tools += n.tools;
  };
  for (const t of turns) {
    if (t.user?.text) add(stepPool({ role: "user", text: t.user.text }, `u:${t.user.id}:${t.user.text.length}`));
    for (const s of turnStepsInOrder(t)) {
      if (s.status !== "done") continue;
      const text = typeof s.result === "string" ? s.result : undefined;
      add(stepPool({ role: "tool", tool: s.toolName, text, ...(text === undefined ? { value: s.result } : {}), details: s.details }, `s:${s.id}:${text?.length ?? JSON.stringify(s.result ?? null).length}`));
    }
    out.set(t.id, { pool: [...pool], heads: [...heads], tools, rows: [...rows], free: [...free] });
  }
  return out;
}

/** 回答里找不到出处的数（原样的写法，去重）；没取过数时空数组 */
export function answerUngrounded(markdown: string, n: NumberPool | undefined): string[] {
  if (!n?.tools || !n.pool.length || !markdown.trim()) return [];
  return ungroundedNumbers(humanText(markdown), n.pool, n.heads, { rows: n.rows ?? [], free: n.free ?? [] }).map((x) => x.raw);
}
