import type { KeyboardEvent, ReactNode } from "react";
import { CircleAlert, CircleCheck, CircleSlash, Clock, ExternalLink, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { ApprovalCard, type ApprovalDecisionApi } from "@/features/conversation/ApprovalCard";
import { t } from "@/lib/i18n";
import { canDecideInline, cardApproval, hostDisplayName, type CardState, type ConfirmCardView } from "./model";

/** Enter 不自动提交（要显式点击或按空格）：焦点从「允许」开始，误按回车不会批准 */
export function blockEnter(e: KeyboardEvent<HTMLButtonElement>): void {
  if (e.key === "Enter") e.preventDefault();
}

/** 卡片里能直接决定时的按钮区：在 Kumi 里确认 · 拒绝 · 允许 */
function InlineDecision({ api: d, autoFocusAllow, onOpenKumi }: { api: ApprovalDecisionApi; autoFocusAllow: boolean; onOpenKumi: () => void }) {
  return (
    <div className="flex flex-wrap items-center justify-end gap-2" data-inline-decision>
      <Button variant="ghost" size="sm" disabled={!!d.busy} onClick={onOpenKumi}>
        {t("在 Kumi 里确认")}
      </Button>
      <Button variant="secondary" size="sm" disabled={!!d.busy} onKeyDown={blockEnter} onClick={() => void d.decide(false)} data-card-deny>
        {d.busy === "deny" && <Spinner label={t("处理中…")} />}
        {t("拒绝")}
      </Button>
      <Button size="sm" autoFocus={autoFocusAllow} disabled={!!d.busy || d.blocked} onKeyDown={blockEnter} onClick={() => void d.decide(true)} data-card-allow>
        {d.busy === "allow" && <Spinner label={t("处理中…")} />}
        {d.allowLabel}
      </Button>
    </div>
  );
}

/** 不能在卡片里决定：只给「在 Kumi 里确认」，并说明为什么 */
function KumiOnly({ reason, onOpenKumi }: { reason: string; onOpenKumi: () => void }) {
  return (
    <div className="flex flex-col gap-2 border-t border-warn-border pt-2.5" data-kumi-only>
      <p className="m-0 flex items-start gap-1.5 text-caption break-words text-ink-2">
        <Lock aria-hidden className="mt-0.5 size-3.5 shrink-0 text-ink-3" />
        {reason}
      </p>
      <div className="flex justify-end">
        <Button size="sm" onClick={onOpenKumi} data-open-kumi>
          <ExternalLink />
          {t("在 Kumi 里确认")}
        </Button>
      </div>
    </div>
  );
}

function kumiOnlyReason(view: ConfirmCardView, hasToken: boolean): string {
  if (view.risk === "high") return t("这是高风险操作，只能在 Kumi 里由你本人确认。");
  if (!hasToken || !view.inline) return t("这个客户端里不能直接确认，请在 Kumi 里确认。确认之前什么都不会执行。");
  return t("请在 Kumi 里确认。");
}

/** 处理过之后：结果一句话 + 在 Kumi 里查看 */
function Outcome({ view, message, onOpenKumi }: { view: ConfirmCardView; message: string | null; onOpenKumi: () => void }) {
  const s = view.status;
  const icon = s === "executed" ? <CircleCheck className="size-4 text-ok-fg" /> : s === "failed" ? <CircleAlert className="size-4 text-err-fg" /> : s === "approved" ? <Spinner className="size-4" label={t("正在执行…")} /> : s === "expired" ? <Clock className="size-4 text-ink-3" /> : <CircleSlash className="size-4 text-ink-3" />;
  const title = s === "executed" ? t("已允许并执行") : s === "failed" ? t("执行失败") : s === "approved" ? t("已允许，正在执行…") : s === "expired" ? t("已过期，没有执行") : t("已拒绝，没有执行");
  const text = message ?? view.outcome?.message ?? null;
  return (
    <section aria-live="polite" data-card-outcome={s} className="flex flex-col gap-2 rounded-lg border border-border-soft bg-surface px-4 py-3">
      <div className="flex items-start gap-2">
        <span className="mt-0.5 shrink-0">{icon}</span>
        <div className="min-w-0">
          <p className="m-0 text-ui font-semibold text-ink">{title}</p>
          <p className="m-0 text-caption break-words text-ink-3">{view.name}</p>
        </div>
      </div>
      {text && <p className={s === "failed" ? "m-0 text-ui break-words text-err-fg" : "m-0 text-ui break-words text-ink-2"}>{text}</p>}
      {view.confirmUrl && (
        <div className="flex justify-end">
          <Button variant="ghost" size="sm" onClick={onOpenKumi}>
            <ExternalLink />
            {t("在 Kumi 里查看")}
          </Button>
        </div>
      )}
    </section>
  );
}

function Notice({ icon, title, body, action }: { icon: ReactNode; title: string; body?: string | null; action?: ReactNode }) {
  return (
    <section role="status" className="flex flex-col gap-2 rounded-lg border border-border-soft bg-surface px-4 py-3">
      <div className="flex items-start gap-2">
        <span className="mt-0.5 shrink-0">{icon}</span>
        <div className="min-w-0">
          <p className="m-0 text-ui font-semibold text-ink">{title}</p>
          {body && <p className="m-0 text-caption break-words text-ink-2">{body}</p>}
        </div>
      </div>
      {action && <div className="flex justify-end">{action}</div>}
    </section>
  );
}

/**
 * MCP Apps 确认卡（纯展示，可静态渲染测试）。hasToken 只是「有没有凭据」，凭据本身不进这里。
 * 主体复用会话里的确认卡（ApprovalCard + PreviewPanel）；能直接决定时按钮区换成 InlineDecision，不能时整块换成「在 Kumi 里确认」。
 */
export function McpConfirmCard({
  state,
  hasToken,
  message = null,
  autoFocusAllow = false,
  answerer,
  onDecide,
  onOpenKumi,
}: {
  state: CardState;
  hasToken: boolean;
  /** 刚做完决定时服务端给的结果一句话 */
  message?: string | null;
  autoFocusAllow?: boolean;
  /** 理由写「会一并告诉 X」的 X：宿主的名字（ChatGPT…） */
  answerer?: string;
  onDecide: (d: { approved: boolean; reason: string; args?: Record<string, unknown> }) => Promise<void>;
  onOpenKumi: () => void;
}) {
  const openButton = (
    <Button size="sm" onClick={onOpenKumi} data-open-kumi>
      <ExternalLink />
      {t("在 Kumi 里确认")}
    </Button>
  );
  if (state.kind === "waiting" || state.kind === "loading")
    return (
      <section className="flex items-center gap-2 rounded-lg border border-border-soft bg-surface px-4 py-3 text-ui text-ink-2" aria-busy="true">
        <Spinner label={t("正在读取要确认的内容")} />
        <span className="min-w-0 truncate">{state.kind === "loading" && state.info.title ? state.info.title : t("正在读取要确认的内容…")}</span>
      </section>
    );
  if (state.kind === "unavailable")
    return <Notice icon={<Lock className="size-4 text-ink-3" />} title={t("没有确认权限")} body={state.message || t("这张卡片读不到要确认的内容。请在 Kumi 里查看。")} action={state.info?.confirmUrl ? openButton : null} />;
  if (state.kind === "noPermission")
    return <Notice icon={<Lock className="size-4 text-ink-3" />} title={t("这张卡片上不能再确认")} body={state.message || t("请在 Kumi 里确认。")} action={state.view.confirmUrl ? openButton : null} />;
  const view = state.view;
  if (view.status !== "awaiting_confirmation") return <Outcome view={view} message={message} onOpenKumi={onOpenKumi} />;
  const inline = canDecideInline(view, hasToken);
  const summary = state.info.summary || state.info.title || view.name;
  return (
    <ApprovalCard
      approval={cardApproval(view)}
      source={null}
      label={view.name}
      summary={{ title: summary, facts: [], code: [] }}
      timeoutSeconds={0}
      canEdit={inline}
      canAutoApprove={false}
      answerer={answerer ?? hostDisplayName(null)}
      onDecide={onDecide}
      renderDecision={inline ? (d) => <InlineDecision api={d} autoFocusAllow={autoFocusAllow} onOpenKumi={onOpenKumi} /> : undefined}
      footer={inline ? undefined : <KumiOnly reason={kumiOnlyReason(view, hasToken)} onOpenKumi={onOpenKumi} />}
    />
  );
}
