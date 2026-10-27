/**
 * 侧栏「等你处理 N」与标签页标题（设计 §3.4）：数字只数卡着的；有卡着的类取不到时「N+」（那一类沿用上次取到的件数）；只剩不急的出项不出数。
 * 还没取到清单时先用会话里在等的确认与提问数（不闪成 0）；运行状态变了（在等的会话增减）就再取一次。
 */
import { useEffect, useRef } from "react";
import type { Bootstrap } from "../../../shared/types";
import { pendingApprovalCount } from "@/app/sessions";
import { badgeView, type BadgeView } from "./model";
import { hiddenIds, refreshDecisions, useDecisions } from "./store";

export function useDecisionBadge(data: Pick<Bootstrap, "activeSessions" | "workspace">): BadgeView {
  const s = useDecisions(60_000);
  const key = data.activeSessions.map((x) => `${x.id}:${x.activeRunStatus ?? ""}:${x.pendingCount ?? ""}`).sort().join("|");
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    void refreshDecisions();
  }, [key, data.workspace.id]);
  return badgeView(s.desk, hiddenIds(s), pendingApprovalCount(data.activeSessions), s.carry);
}
