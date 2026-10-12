import { PenLine } from "lucide-react";
import { StatusPill } from "@/components/StatusPill";
import { STATUS_LABEL } from "./model";

/** 已发布 / 草稿（三重编码）。「连接与能力 → Agent」的行和编辑器页头共用；文字取自 STATUS_LABEL。 */
export function AgentStatusPill({ status }: { status?: string }) {
  return status === "ready" ? (
    <StatusPill tone="ok">{STATUS_LABEL.ready}</StatusPill>
  ) : (
    <StatusPill tone="neutral" icon={PenLine}>
      {STATUS_LABEL.draft}
    </StatusPill>
  );
}
