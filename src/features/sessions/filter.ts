import type { Session } from "../../../shared/types";

export function filterSessions(sessions: Session[], opts: { archived: boolean; query: string }): Session[] {
  const q = opts.query.trim().toLowerCase();
  return sessions
    .filter((s) => !!s.archived === opts.archived)
    .filter((s) => !q || s.name.toLowerCase().includes(q))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}
