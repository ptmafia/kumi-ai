// 短步骤编号（feat/card-speed；格式与约定见 shared/step-marker.ts）：一个会话一张「真实调用号 ↔ 短编号」表。
//
// - 分配：kumi-sources 的 afterTool 给成功的工具结果（含 show_card）分配下一个 s<N>，写进结果开头的步骤标记 [step:s<N>]。
//   同一个工具任务重跑（崩溃恢复）用 api.memo 拿回第一次的编号（首写者胜），不会一次调用两个编号。
// - 唯一：编号按会话递增（主分支、各分支、子 Agent 共用一张表——卡片能引用子 Agent 的结果，编号不能撞）。
//   本进程第一次给这个会话分配时，先从会话记录里全部工具结果的步骤标记还原已有的编号，接着往下编（重启后不重号）。
// - 映射：卡片 / 评审收到短编号时换回真实调用号（cards/sources.ts 读会话记录时按步骤标记认，不依赖这张表）；
//   给模型看的文字（退回原因、对正说明）里的真实调用号用 shorten 换成短编号。
// 会话关闭时（kumi-run.ts 的 onSessionClosed）丢掉这张表。
import { markerIdOf, isShortStepId, shortStepId, shortStepNumber, shortenIds } from "../../shared/step-marker.ts";

type Table = { toShort: Map<string, string>; toLong: Map<string, string>; next: number; ready: Promise<void> | null };

const tables = new Map<string, Table>();

/** 会话里已有的工具结果（还原编号用）：真实调用号与结果内容 */
export type ExistingResults = () => Promise<Iterable<{ toolCallId: string; content: unknown }>>;

function tableOf(sessionId: string): Table {
  let t = tables.get(sessionId);
  if (!t) {
    t = { toShort: new Map(), toLong: new Map(), next: 1, ready: null };
    tables.set(sessionId, t);
  }
  return t;
}

function note(t: Table, long: string, short: string): void {
  if (!long || !isShortStepId(short) || t.toLong.has(short)) return;
  t.toShort.set(long, short);
  t.toLong.set(short, long);
  t.next = Math.max(t.next, shortStepNumber(short) + 1);
}

async function ready(sessionId: string, existing: ExistingResults): Promise<Table> {
  const t = tableOf(sessionId);
  t.ready ??= existing()
    .then((rs) => {
      for (const r of rs) {
        const id = markerIdOf(r.content);
        if (id) note(t, r.toolCallId, id);
      }
    })
    .catch((e) => {
      // 读不到记录：从现有的最大号往后编（本进程内仍唯一），下次再试着还原
      console.warn("[step-ids] 还原短步骤编号失败：" + (e instanceof Error ? e.message : String(e)));
      t.ready = null;
    });
  await t.ready;
  return t;
}

/** 编号表已经从会话记录还原好（给模型的历史换编号之前调用：本进程还没分配过时先还原） */
export async function stepIdsReady(sessionId: string, existing: ExistingResults): Promise<void> {
  await ready(sessionId, existing);
}

/**
 * 给一次成功的工具调用分配短编号（已经有的直接返回）。memo：同一工具任务的首写者胜（崩溃重跑拿回第一次的编号）
 */
export async function assignStepId(sessionId: string, callId: string, existing: ExistingResults, memo?: (candidate: string) => Promise<string>): Promise<string> {
  const t = await ready(sessionId, existing);
  const known = t.toShort.get(callId);
  if (known) return known;
  const candidate = shortStepId(t.next++);
  const id = memo ? await memo(candidate).catch(() => candidate) : candidate;
  const taken = t.toLong.get(id);
  // 记下的编号已经被别的调用占了（极少：重跑前那次结果没落库、编号又分给了别人）：换一个新的
  note(t, callId, isShortStepId(id) && (!taken || taken === callId) ? id : shortStepId(t.next++));
  return t.toShort.get(callId) ?? callId;
}

/** 给模型看的文字里出现的真实调用号换成短编号（只换这个会话分配过的） */
export function shortenStepIds(sessionId: string, text: string): string {
  const t = tables.get(sessionId);
  return t && t.toShort.size ? shortenIds(text, t.toShort) : text;
}

/** 短编号 → 真实调用号（这个进程分配 / 还原过的）；不认识时 undefined */
export function longStepId(sessionId: string, id: string): string | undefined {
  return tables.get(sessionId)?.toLong.get(id);
}

export function forgetStepIds(sessionId: string): void {
  tables.delete(sessionId);
}

/** 测试用 */
export const _stepIdTables = tables;
