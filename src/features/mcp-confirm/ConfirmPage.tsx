import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { CircleAlert, CircleCheck, CircleSlash, Clock, CornerUpLeft, Lock, SearchX } from "lucide-react";
import type { PreviewView } from "../../../shared/cards/types";
import type { Bootstrap } from "../../../shared/types";
import { api, post, setWorkspace, workspaceId as currentWorkspaceId } from "@/api";
import { documentTitle } from "@/app/pageTitle";
import { KumiLogo } from "@/components/brand/KumiLogo";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Spinner } from "@/components/ui/spinner";
import { ApprovalCard, type ApprovalDecisionApi } from "@/features/conversation/ApprovalCard";
import type { PendingApproval } from "@/features/conversation/types";
import { formatDay } from "@/lib/format";
import { t } from "@/lib/i18n";

/** GET /api/mcp/confirm/:id（server/mcp-server/confirm.ts ConfirmPageView） */
export type ConfirmStatus = "awaiting_confirmation" | "approved" | "rejected" | "expired" | "executed" | "failed";
export type McpConfirmView = {
  actionId: string;
  status: ConfirmStatus;
  name: string;
  tool: string;
  agentId: string;
  args: unknown;
  preview?: unknown;
  risk: "low" | "medium" | "high";
  summary: string;
  expiresAt: number | null;
  outcome: { status: string; message: string; data?: unknown } | null;
  source: { clientName: string; grantedAt: number | null };
  sessionId: string;
};

export type ConfirmPageState =
  | { status: "loading" }
  | { status: "ready"; view: McpConfirmView }
  /** 不是授权这个连接的人 / 没有权限（403） */
  | { status: "forbidden"; message: string }
  | { status: "notFound" }
  | { status: "signedOut" }
  | { status: "error"; message: string };

const isPreview = (v: unknown): v is PreviewView => !!v && typeof v === "object" && typeof (v as { component?: unknown }).component === "string" && Array.isArray((v as { editable?: unknown }).editable);

/** 确认页的数据 → 确认卡的数据（与会话里同一张 ApprovalCard）：外部提交的写操作每次都要人确认，不给「以后自动执行」 */
export function confirmApproval(v: McpConfirmView): PendingApproval {
  return {
    actionId: v.actionId,
    name: v.name,
    ...(v.tool ? { tool: v.tool } : {}),
    agentId: v.agentId,
    args: v.args,
    ...(isPreview(v.preview) ? { preview: v.preview } : {}),
    ...(v.expiresAt ? { expiresAt: v.expiresAt } : {}),
    alwaysAsk: true,
  };
}

/** 来源说明：「来自 Claude Code · 你在 10/16 授权的连接」 */
export function confirmSourceText(source: McpConfirmView["source"], workspaceName?: string): string {
  // 对哪个工作空间生效也是要核对的（设计复核 I8）
  if (workspaceName) return source.grantedAt ? t("来自 {client} · 工作空间「{workspace}」 · 你在 {date} 授权的连接", { client: source.clientName, workspace: workspaceName, date: formatDay(source.grantedAt) }) : t("来自 {client} · 工作空间「{workspace}」", { client: source.clientName, workspace: workspaceName });
  return source.grantedAt ? t("来自 {client} · 你在 {date} 授权的连接", { client: source.clientName, date: formatDay(source.grantedAt) }) : t("来自 {client}", { client: source.clientName });
}

/** 高风险（D7）：先勾「我已核对要改的内容」才能点「允许」——防能操作浏览器的 Agent 一键代点 */
export function HighRiskDecision({ api: d, checked, onCheck }: { api: ApprovalDecisionApi; checked: boolean; onCheck: (v: boolean) => void }) {
  return (
    <div className="flex flex-col items-stretch gap-2 @[36rem]/approval:flex-row @[36rem]/approval:items-center @[36rem]/approval:justify-end" data-high-risk-gate>
      <label className="flex items-center gap-2 text-caption text-ink">
        <Checkbox checked={checked} disabled={!!d.busy} onCheckedChange={(v) => onCheck(!!v)} data-confirm-checked />
        {t("我已核对要改的内容")}
      </label>
      <div className="flex items-center justify-end gap-2">
        <Button variant="secondary" size="sm" disabled={!!d.busy} onClick={() => void d.decide(false)}>
          {d.busy === "deny" && <Spinner label={t("处理中…")} />}
          {t("拒绝")}
        </Button>
        <Button size="sm" disabled={!!d.busy || !checked || d.blocked} onClick={() => void d.decide(true)} data-approval-allow>
          {d.busy === "allow" && <Spinner label={t("处理中…")} />}
          {d.allowLabel}
        </Button>
      </div>
    </div>
  );
}

/** 已处理之后的结果（已执行 / 已拒绝 / 已过期 / 失败 / 已允许正在执行） */
function Outcome({ view, onOpenSession }: { view: McpConfirmView; onOpenSession: () => void }) {
  const s = view.status;
  const icon = s === "executed" ? <CircleCheck className="size-5 text-ok-fg" /> : s === "failed" ? <CircleAlert className="size-5 text-err-fg" /> : s === "approved" ? <Spinner className="size-5" label={t("正在执行…")} /> : s === "expired" ? <Clock className="size-5 text-ink-3" /> : <CircleSlash className="size-5 text-ink-3" />;
  const title =
    s === "executed" ? t("已允许并执行") : s === "failed" ? t("执行失败") : s === "approved" ? t("已允许，正在执行…") : s === "expired" ? t("已过期，没有执行") : t("已拒绝，没有执行");
  const fallback =
    s === "executed" ? t("已经按你确认的内容做好了。") : s === "failed" ? t("没有重试。可以回到 {client} 重新提交。", { client: view.source.clientName }) : s === "approved" ? t("执行完会在这里显示结果。") : s === "expired" ? t("24 小时内没有处理，这个请求已失效。需要的话回到 {client} 重新提交。", { client: view.source.clientName }) : t("没有做任何改动。");
  // 下一步：走链接确认时客户端不会自动知道结果，要等它下次查（kumi_action_status）——告诉人回去说一句（设计 2026-10-25-m G11）
  const next =
    s === "executed"
      ? t("下一步：回到 {client}，说一句「好了」。它会查到这次的结果，这个页面可以关掉了。", { client: view.source.clientName })
      : s === "rejected"
        ? t("下一步：回到 {client} 继续就行。它下次查的时候会知道你拒绝了，没有任何改动。", { client: view.source.clientName })
        : null;
  return (
    <>
    <section aria-live="polite" data-confirm-outcome={s} className="flex flex-col gap-3 rounded-lg border border-border-soft bg-surface px-4 py-4">
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 shrink-0">{icon}</span>
        <div className="min-w-0">
          <h2 className="m-0 text-ui font-semibold text-ink">{title}</h2>
          <p className="m-0 text-ui break-words text-ink-2">{view.summary || view.name}</p>
        </div>
      </div>
      <p className={s === "failed" ? "m-0 text-ui break-words text-err-fg" : "m-0 text-ui break-words text-ink-2"} data-confirm-message>
        {view.outcome?.message || fallback}
      </p>
      {view.sessionId && (
        <p className="m-0 text-caption text-ink-3">
          <a href={`/#/c/${encodeURIComponent(view.sessionId)}`} onClick={onOpenSession} className="underline underline-offset-2 hover:text-ink focus-visible:rounded-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-ink">
            {t("在 Kumi 里查看")}
          </a>
        </p>
      )}
    </section>
    {/* 下一步单独一块、最醒目：走链接确认时客户端不会自动知道结果（设计复核 C2） */}
    {next && (
      <div className="flex items-start gap-2.5 rounded-lg border border-accent-ink/30 bg-surface px-4 py-3 text-ui font-medium break-words text-ink" data-confirm-next>
        <CornerUpLeft aria-hidden className="mt-0.5 size-4 shrink-0 text-accent-ink" />
        <span>{next}</span>
      </div>
    )}
    </>
  );
}

/** 「在 Kumi 里确认」页的展示（纯组件，可静态渲染测试） */
export function ConfirmPageView({
  state,
  checked,
  onCheck,
  onDecide,
  onRetry,
  onSignIn,
  onOpenSession,
  workspaceName,
  account,
  onSwitchAccount,
}: {
  state: ConfirmPageState;
  checked: boolean;
  onCheck: (v: boolean) => void;
  onDecide: (d: { approved: boolean; reason: string; args?: Record<string, unknown> }) => Promise<void>;
  onRetry: () => void;
  onSignIn: () => void;
  onOpenSession: () => void;
  /** 这条确认所在的工作空间名（来源一行写出来） */
  workspaceName?: string;
  /** 当前登录的账号（没有权限时写出来） */
  account?: string;
  /** 换个账号登录（登出后回到这一页） */
  onSwitchAccount?: () => void;
}) {
  let body: ReactNode;
  if (state.status === "loading")
    body = (
      <div className="flex justify-center py-10">
        <Spinner label={t("正在读取确认请求")} className="size-5" />
      </div>
    );
  else if (state.status === "forbidden")
    body = (
      <Notice icon={<Lock className="size-5 text-ink-3" />} title={t("这一步只有授权这个连接的人能确认")} body={t("当前登录的账号不是授权这个连接的人。请用授权时的账号登录 Kumi 再打开这个链接。")}>
        {account && <p className="m-0 text-caption break-all text-ink-3">{t("当前登录：{account}", { account })}</p>}
        {onSwitchAccount && <Button onClick={onSwitchAccount}>{t("换个账号登录")}</Button>}
      </Notice>
    );
  else if (state.status === "notFound")
    body = (
      <Notice icon={<SearchX className="size-5 text-ink-3" />} title={t("找不到这个确认请求")} body={t("链接可能不完整，或者这个请求所在的工作空间你已经不在了。需要的话回到发起的 AI 客户端重新提交。")}>
        <Button variant="secondary" asChild>
          <a href="/#/">{t("打开 Kumi")}</a>
        </Button>
      </Notice>
    );
  else if (state.status === "signedOut")
    body = (
      <Notice title={t("请先登录")} body={t("登录已过期。登录后会回到这一页。")}>
        <Button onClick={onSignIn}>{t("登录")}</Button>
      </Notice>
    );
  else if (state.status === "error")
    body = (
      <Notice icon={<CircleAlert className="size-5 text-err-fg" />} title={t("没能读取确认请求")} body={state.message}>
        <Button variant="secondary" onClick={onRetry}>
          {t("重试")}
        </Button>
      </Notice>
    );
  else {
    const v = state.view;
    const high = v.risk === "high";
    body = (
      <div className="flex min-w-0 flex-col gap-4">
        <div className="flex flex-col gap-1">
          <h1 className="m-0 font-serif text-title-sm font-semibold text-ink">{t("确认外部应用提交的操作")}</h1>
          <p className="m-0 text-caption break-words text-ink-3" data-confirm-source>
            {confirmSourceText(v.source, workspaceName)}
          </p>
        </div>
        {v.status === "awaiting_confirmation" ? (
          <>
            {high && (
              <p className="m-0 rounded-md bg-warn-bg px-3 py-2 text-caption break-words text-warn-fg">
                {/* 建 / 改自动化本身不改平台，是它运行时可能改（设计复核 Minor） */}
                {/automation/.test(v.tool) ? t("这个自动化运行时可能改动广告平台，只能在 Kumi 里由你本人确认。请先核对要改的内容。") : t("这一步会改动外部平台上的设置，只能在 Kumi 里由你本人确认。请先核对要改的内容。")}
              </p>
            )}
            <ApprovalCard
              approval={confirmApproval(v)}
              source={null}
              label={v.name}
              summary={{ title: v.summary || v.name, facts: [], code: [] }}
              timeoutSeconds={0}
              canEdit
              canAutoApprove={false}
              answerer={v.source.clientName}
              onDecide={(d) => onDecide({ approved: d.approved, reason: d.reason, ...(d.args ? { args: d.args } : {}) })}
              renderDecision={high ? (d) => <HighRiskDecision api={d} checked={checked} onCheck={onCheck} /> : undefined}
              // 外部 AI 的写操作：改法由外部 AI 重新提交，不给「不，改成…」，照旧用理由框（T 可信与可控不改这一页）
              canRevise={false}
            />
          </>
        ) : (
          <Outcome view={v} onOpenSession={onOpenSession} />
        )}
      </div>
    );
  }
  return (
    <main className="flex min-h-dvh flex-col bg-canvas">
      <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-divider px-5">
        <a href="/#/" className="rounded-md outline-none focus-visible:shadow-focus" aria-label={t("打开 Kumi")}>
          <KumiLogo height={20} />
        </a>
      </header>
      <div className="mx-auto flex w-full max-w-[680px] min-w-0 flex-col px-5 py-8">{body}</div>
    </main>
  );
}

function Notice({ icon, title, body, children }: { icon?: ReactNode; title: string; body: string; children?: ReactNode }) {
  return (
    <div role="status" className="flex flex-col items-center gap-3 py-8 text-center">
      {icon}
      <h1 className="m-0 font-serif text-title-sm font-semibold text-ink">{title}</h1>
      <p className="m-0 max-w-md text-ui break-words text-ink-2">{body}</p>
      {children}
    </div>
  );
}

/** 读确认页数据：先用当前工作空间，找不到再试自己的其他工作空间（链接里没有工作空间） */
async function loadView(actionId: string, workspaces: string[]): Promise<{ view: McpConfirmView; workspaceId: string }> {
  const path = `/mcp/confirm/${encodeURIComponent(actionId)}`;
  let notFound: unknown = null;
  for (const ws of workspaces) {
    try {
      return { view: await api<McpConfirmView>(path, { headers: { "x-workspace-id": ws } }), workspaceId: ws };
    } catch (e) {
      if ((e as { status?: number }).status !== 404) throw e;
      notFound = e;
    }
  }
  throw notFound ?? Object.assign(new Error(""), { status: 404 });
}

/** 「在 Kumi 里确认」页（/confirm/<actionId>，外壳外面的整页；没登录时 App 先显示登录页） */
export function ConfirmPage({ actionId, data }: { actionId: string; data: Bootstrap }) {
  const [state, setState] = useState<ConfirmPageState>({ status: "loading" });
  const [checked, setChecked] = useState(false);
  const ws = useRef("");
  const order = [data.workspace.id || currentWorkspaceId, ...data.workspaces.map((w) => w.id)].filter((x, i, a) => !!x && a.indexOf(x) === i);
  const orderKey = order.join(",");
  useEffect(() => {
    document.title = documentTitle(t("确认操作"));
  }, []);
  const fail = (e: unknown): ConfirmPageState => {
    const err = e as { status?: number; message: string };
    if (err.status === 401) return { status: "signedOut" };
    if (err.status === 403) return { status: "forbidden", message: err.message };
    if (err.status === 404) return { status: "notFound" };
    return { status: "error", message: err.message };
  };
  const load = useCallback(
    async (quiet = false) => {
      if (!quiet) setState({ status: "loading" });
      try {
        const r = await loadView(actionId, ws.current ? [ws.current] : orderKey.split(","));
        ws.current = r.workspaceId;
        setState({ status: "ready", view: r.view });
        return r.view;
      } catch (e) {
        if (!quiet) setState(fail(e));
        return null;
      }
    },
    [actionId, orderKey],
  );
  useEffect(() => void load(), [load]);
  // 已允许、还在执行（Kumi 运行里的确认会接着跑）：每 2 秒看一次，最多 1 分钟
  const polls = useRef(0);
  const status = state.status === "ready" ? state.view.status : null;
  useEffect(() => {
    if (status !== "approved" || polls.current >= 30) return;
    const h = setTimeout(() => {
      polls.current += 1;
      void load(true);
    }, 2000);
    return () => clearTimeout(h);
  }, [status, state, load]);

  const onDecide = async (d: { approved: boolean; reason: string; args?: Record<string, unknown> }) => {
    try {
      await post(`/actions/${encodeURIComponent(actionId)}/decision`, d, { headers: { "x-workspace-id": ws.current } });
    } catch (e) {
      // 别处（卡片、外部客户端）已经处理过：重新读，显示最新状态
      const fresh = await load(true);
      if (!fresh || fresh.status === "awaiting_confirmation") {
        const { toast } = await import("sonner");
        toast.error(t("没能处理这个确认：{error}", { error: (e as Error).message }));
      }
      return;
    }
    await load(true);
  };
  return (
    <ConfirmPageView
      state={state}
      checked={checked}
      onCheck={setChecked}
      onDecide={onDecide}
      onRetry={() => void load()}
      onSignIn={() => window.location.reload()}
      onOpenSession={() => {
        if (ws.current) setWorkspace(ws.current);
      }}
      workspaceName={data.workspaces.find((w) => w.id === ws.current)?.name}
      account={data.user?.email}
      onSwitchAccount={() => void post("/auth/logout", {}).finally(() => window.location.reload())}
    />
  );
}
