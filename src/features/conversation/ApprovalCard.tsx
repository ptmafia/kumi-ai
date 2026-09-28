import { Fragment, useState } from "react";
import { AlertTriangle, Plus } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { formatJson } from "@/components/JsonView";
import { StatusPill } from "@/components/StatusPill";
import { formatTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { splitForwardedName } from "./labels";
import type { PendingApproval } from "./types";

export function splitApprovalName(name: string): { source: string | null; name: string } {
  const f = splitForwardedName(name);
  return f ? { source: f.agent, name: f.name } : { source: null, name };
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function timeoutText(seconds: number) {
  return seconds < 120 ? `${seconds} 秒内未处理将自动拒绝` : `${Math.round(seconds / 60)} 分钟内未处理将自动拒绝`;
}

/** 审批卡（spec §7.4）：参数键值表 / 原始 JSON 切换，理由默认收起，标明子 Agent 来源；retry_after_interrupt 是结果未知的重试确认。 */
export function ApprovalCard({
  approval,
  timeoutSeconds,
  canEdit,
  onDecide,
}: {
  approval: PendingApproval;
  timeoutSeconds: number;
  canEdit: boolean;
  onDecide: (d: { approved: boolean; reason: string; alwaysAllow: boolean }) => Promise<void>;
}) {
  const retry = approval.reason === "retry_after_interrupt";
  const { source, name } = splitApprovalName(approval.name);
  const [raw, setRaw] = useState(false);
  const [reasonOpen, setReasonOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [always, setAlways] = useState(false);
  const [busy, setBusy] = useState<null | "allow" | "deny">(null);
  const entries = isPlainObject(approval.args) ? Object.entries(approval.args) : null;

  const decide = async (approved: boolean) => {
    setBusy(approved ? "allow" : "deny");
    try {
      await onDecide({ approved, reason: reason.trim(), alwaysAllow: approved && always && !retry && !!approval.tool });
    } finally {
      setBusy(null);
    }
  };

  return (
    <section
      aria-label={retry ? "上次执行结果未知，确认再执行一次？" : `需要你确认：${name}`}
      data-approval={approval.actionId}
      className={cn("flex flex-col gap-2.5 rounded-lg border px-4 py-3", retry ? "border-err-border bg-err-surface" : "border-warn-border bg-warn-surface")}
    >
      <header className="flex flex-wrap items-center gap-2">
        <span className={cn("inline-flex size-5 items-center justify-center rounded-full", retry ? "bg-err-bg text-err-fg" : "bg-warn-bg text-warn-fg")}>
          <AlertTriangle className="size-3" />
        </span>
        <h3 className="m-0 text-ui font-semibold text-ink">{retry ? "上次执行结果未知，确认再执行一次？" : `需要你确认：${name}`}</h3>
        {source && (
          <StatusPill tone="warn" icon={null}>
            来自子 Agent · {source}
          </StatusPill>
        )}
      </header>
      {retry && (
        <>
          <Alert variant="destructive">
            <AlertTriangle />
            <AlertDescription>
              上次执行结果未知（服务中断{approval.interruptedAt ? `，${formatTime(approval.interruptedAt)}` : ""}）：这个工具用同样的参数执行到一半就中断了，可能已经生效。请先核实，确认要再执行一次吗？
            </AlertDescription>
          </Alert>
          <p className="m-0 text-ui text-ink-2">{name}</p>
        </>
      )}
      <div className="rounded-md border border-warn-border bg-surface">
        <div className="flex items-center border-b border-divider py-0.5 pr-1 pl-2.5 text-caption text-ink-3">
          <span>参数</span>
          {entries && (
            <Button variant="ghost" size="sm" className="ml-auto" onClick={() => setRaw(!raw)}>
              {raw ? "键值视图" : "原始 JSON"}
            </Button>
          )}
        </div>
        {raw || !entries ? (
          <pre className="m-0 max-h-60 overflow-auto px-2.5 py-2 font-mono text-caption break-all whitespace-pre-wrap text-ink-2">{formatJson(approval.args)}</pre>
        ) : (
          <dl className="m-0 grid grid-cols-[minmax(80px,max-content)_1fr] gap-x-3 gap-y-1 px-2.5 py-2 text-caption">
            {entries.map(([k, v]) => (
              <Fragment key={k}>
                <dt className="font-mono text-ink-3">{k}</dt>
                <dd className="m-0 break-all text-ink">{typeof v === "string" ? v : JSON.stringify(v)}</dd>
              </Fragment>
            ))}
          </dl>
        )}
      </div>
      {canEdit ? (
        <>
          {reasonOpen ? (
            <Textarea
              rows={2}
              maxLength={500}
              value={reason}
              autoFocus
              aria-label="审批理由"
              placeholder="说明批准或拒绝的理由，模型会看到"
              onChange={(e) => setReason(e.target.value)}
            />
          ) : (
            <Button variant="ghost" size="sm" className="self-start" onClick={() => setReasonOpen(true)}>
              <Plus />
              附上理由（模型会看到）
            </Button>
          )}
          <div className="flex flex-wrap items-center gap-2">
            {approval.tool && !retry && (
              <label className="flex items-center gap-2 text-caption text-ink-2">
                <Checkbox checked={always} onCheckedChange={(v) => setAlways(!!v)} />
                以后自动允许「{name}」
              </label>
            )}
            <span className="ml-auto text-caption text-ink-3">{timeoutText(timeoutSeconds)}</span>
            <Button variant="secondary" size="sm" disabled={!!busy} onClick={() => void decide(false)}>
              {busy === "deny" && <Spinner label="处理中" />}
              拒绝
            </Button>
            <Button size="sm" disabled={!!busy} onClick={() => void decide(true)}>
              {busy === "allow" && <Spinner label="处理中" />}
              {retry ? "确认再执行一次" : "允许执行"}
            </Button>
          </div>
        </>
      ) : (
        <p className="m-0 text-caption text-ink-3">查看者无法处理审批。</p>
      )}
    </section>
  );
}
