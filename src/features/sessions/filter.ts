import type { Session } from "../../../shared/types";
import { sessionKind } from "../../../shared/session-kind.ts";

/** 全部会话的类型筛选：conversations 是真实会话与应用发起的会话（默认），debug 调试会话，eval 评估会话 */
export type SessionKindFilter = "conversations" | "debug" | "eval";

const kindOf = (s: Session): SessionKindFilter => {
  const k = sessionKind(s);
  return k === "debug" || k === "eval" ? k : "conversations";
};

export function filterSessions(sessions: Session[], opts: { archived: boolean; query: string; kind?: SessionKindFilter }): Session[] {
  const q = opts.query.trim().toLowerCase();
  const kind = opts.kind ?? "conversations";
  return sessions
    .filter((s) => !!s.archived === opts.archived)
    .filter((s) => kindOf(s) === kind)
    .filter((s) => !q || s.name.toLowerCase().includes(q))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

/** 某个类型的会话（进行中 + 已归档）各有几个：进行中 / 已归档的计数按当前类型算；没有调试 / 评估会话时不显示那个筛选项 */
export const sessionsOfKind = (sessions: Session[], kind: SessionKindFilter): Session[] => sessions.filter((s) => kindOf(s) === kind);
