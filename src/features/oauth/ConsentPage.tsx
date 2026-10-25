import { useCallback, useEffect, useRef, useState } from "react";
import { ExternalLink, ShieldCheck } from "lucide-react";
import { api, post } from "@/api";
import { ROLE_LABEL, type Role } from "@/app/permissions";
import { documentTitle } from "@/app/pageTitle";
import { KumiLogo } from "@/components/brand/KumiLogo";
import { Pick } from "@/components/Field";
import { StatusPill } from "@/components/StatusPill";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Spinner } from "@/components/ui/spinner";
import { LocaleSwitcher } from "@/features/auth/LocaleSwitcher";
import { SETTINGS_ENTRY, SETTINGS_LABEL } from "@/features/settings/nav";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { MCP_SCOPES, isMcpScope, redirectHostText, scopeHelp, scopeName, type McpScope } from "./scopes";

/** GET /api/oauth/requests/:id（server/oauth-server/authorize.ts ConsentView） */
export type ConsentWorkspace = { id: string; name: string; role: Role; enabled: boolean };
export type ConsentData = {
  id: string;
  client: { name: string; kind: "dcr" | "cimd"; verified: boolean; provider: string | null; redirectHost: string };
  requested: string[];
  workspaces: ConsentWorkspace[];
  defaultWorkspace: string | null;
  expiresAt: number;
  /** 隐私政策与服务条款（部署配了才有） */
  legal?: { privacy?: string; terms?: string };
  /** 当前登录的账号 */
  account?: { email: string; name: string };
};

export type ConsentState =
  | { status: "loading" }
  /** 请求过期、用过、或不是在发起授权的那个浏览器里打开（410） */
  | { status: "expired" }
  /** 登录过期（401）：重新登录后回到这一页 */
  | { status: "signedOut" }
  | { status: "error"; message: string }
  | { status: "ready"; data: ConsentData }
  /** 已经提交，正在回到客户端 */
  | { status: "done"; approved: boolean; clientName: string };

/** 同意页的工作空间下拉：关了外部连接的灰掉并写原因（closed：提交时才知道被关了的） */
export function consentWorkspaceOptions(data: ConsentData, closed: readonly string[] = []) {
  return data.workspaces.map((w) => {
    const off = !w.enabled || closed.includes(w.id);
    return { value: w.id, label: w.name, hint: off ? t("所有者关闭了外部连接") : ROLE_LABEL[w.role], disabled: off };
  });
}

/** 默认选中的工作空间：服务端给的（上次给这个客户端授权的 → 当前的），关了外部连接的跳过 */
export function defaultConsentWorkspace(data: ConsentData, closed: readonly string[] = []): string {
  const usable = (id: string | null | undefined) => !!id && data.workspaces.some((w) => w.id === id && w.enabled && !closed.includes(w.id));
  if (usable(data.defaultWorkspace)) return data.defaultWorkspace!;
  return data.workspaces.find((w) => usable(w.id))?.id ?? "";
}

/** 查看者只能授予只读（服务端也会按角色收紧，这里先说清楚） */
export const scopeLockedFor = (role: Role | undefined, s: McpScope) => s !== "kumi:read" && role === "viewer";

/** 默认勾选：只读总在；另外两项看客户端申请了没有（用户可以去掉）；查看者只有只读 */
export function defaultConsentScopes(data: ConsentData, role: Role | undefined): McpScope[] {
  return MCP_SCOPES.filter((s) => s === "kumi:read" || (data.requested.includes(s) && !scopeLockedFor(role, s)));
}

/**
 * 同意页的展示（纯组件，可静态渲染测试）。没有 form：Enter 不会提交（防误触），只能点「允许」「取消」。
 * 焦点默认在工作空间下拉（autoFocus）。
 */
export function ConsentView({
  state,
  workspaceId,
  scopes,
  busy,
  error,
  closed = [],
  onWorkspace,
  onScope,
  onDecide,
  onRetry,
  onSignIn,
  onSwitchAccount,
}: {
  state: ConsentState;
  workspaceId: string;
  scopes: McpScope[];
  busy: null | "allow" | "deny";
  error: string | null;
  /** 提交时才发现被所有者关了外部连接的工作空间 */
  closed?: readonly string[];
  onWorkspace: (id: string) => void;
  onScope: (s: McpScope, on: boolean) => void;
  onDecide: (approve: boolean) => void;
  onRetry: () => void;
  onSignIn: () => void;
  /** 换个账号（登出后回到这一页） */
  onSwitchAccount?: () => void;
}) {
  return (
    <main className="relative flex min-h-dvh justify-center bg-canvas px-5 pt-14 pb-10 sm:items-center sm:py-12">
      <LocaleSwitcher className="absolute top-4 right-4" />
      <div className="flex w-full max-w-[440px] min-w-0 flex-col">
        <div className="mb-6 flex justify-center">
          <KumiLogo height={28} />
        </div>
        {state.status === "loading" && (
          <div className="flex justify-center py-10">
            <Spinner label={t("正在读取连接请求")} className="size-5" />
          </div>
        )}
        {state.status === "expired" && (
          <Notice
            title={t("这个连接请求已失效")}
            body={t("连接请求 10 分钟内有效、只能用一次，也只能在发起连接时打开的浏览器里继续。请回到发起连接的应用，重新连接 Kumi。")}
          />
        )}
        {state.status === "signedOut" && (
          <Notice title={t("请先登录")} body={t("登录已过期。登录后会回到这一页，继续连接。")}>
            <Button onClick={onSignIn}>{t("登录")}</Button>
          </Notice>
        )}
        {state.status === "error" && (
          <Notice title={t("没能读取连接请求")} body={state.message}>
            <Button variant="secondary" onClick={onRetry}>
              {t("重试")}
            </Button>
          </Notice>
        )}
        {state.status === "done" && (
          <Notice
            title={state.approved ? t("已允许连接") : t("已取消连接")}
            body={state.approved ? t("正在回到 {client}。没有自动跳转的话，回到 {client} 继续即可，这个页面可以关掉。", { client: state.clientName }) : t("{client} 没有拿到任何权限。这个页面可以关掉。", { client: state.clientName })}
          />
        )}
        {state.status === "ready" && (
          <ConsentForm data={state.data} workspaceId={workspaceId} scopes={scopes} busy={busy} error={error} closed={closed} onWorkspace={onWorkspace} onScope={onScope} onDecide={onDecide} onSwitchAccount={onSwitchAccount} />
        )}
      </div>
    </main>
  );
}

function Notice({ title, body, children }: { title: string; body: string; children?: React.ReactNode }) {
  return (
    <div role="status" className="flex flex-col items-center gap-3 text-center">
      <h1 className="m-0 font-serif text-title-sm font-semibold text-ink">{title}</h1>
      <p className="m-0 text-ui break-words text-ink-2">{body}</p>
      {children}
    </div>
  );
}

function ConsentForm({
  data,
  workspaceId,
  scopes,
  busy,
  error,
  closed,
  onWorkspace,
  onScope,
  onDecide,
  onSwitchAccount,
}: {
  data: ConsentData;
  workspaceId: string;
  scopes: McpScope[];
  busy: null | "allow" | "deny";
  error: string | null;
  closed: readonly string[];
  onWorkspace: (id: string) => void;
  onScope: (s: McpScope, on: boolean) => void;
  onDecide: (approve: boolean) => void;
  onSwitchAccount?: () => void;
}) {
  const c = data.client;
  const name = c.name || c.redirectHost || t("未命名的应用");
  const ws = data.workspaces.find((w) => w.id === workspaceId);
  const usable = !!ws && ws.enabled && !closed.includes(ws.id);
  const anyUsable = data.workspaces.some((w) => w.enabled && !closed.includes(w.id));
  const redirect = redirectHostText(c.redirectHost);
  return (
    <div className="flex min-w-0 flex-col gap-5" data-consent>
      <header className="flex flex-col items-center gap-2 text-center">
        <h1 className="m-0 font-serif text-title font-semibold break-words text-ink">{t("{client} 想连接你的 Kumi", { client: name })}</h1>
        <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-caption text-ink-3">
          {c.verified ? (
            <StatusPill tone="ok" icon={ShieldCheck}>
              {t("已验证")}
            </StatusPill>
          ) : c.kind === "dcr" ? (
            <span data-consent-self-reported>{t("（自报名称）")}</span>
          ) : null}
          {c.kind === "cimd" && c.provider && <span>{t("由 {provider} 提供", { provider: c.provider })}</span>}
        </div>
        {!c.verified && c.kind === "dcr" && <p className="m-0 text-caption break-words text-ink-3">{t("名称是这个应用自己填的，Kumi 没法核实。请确认是你刚才在用的应用，再允许。")}</p>}
      </header>

      <section aria-label={t("授权后跳回")} className="flex min-w-0 items-start gap-2.5 rounded-lg border border-border-soft bg-surface px-3.5 py-3">
        <ExternalLink aria-hidden className="mt-0.5 size-4 shrink-0 text-ink-3" />
        <div className="min-w-0">
          <p className="m-0 text-caption text-ink-3">{t("允许后会跳回")}</p>
          <p className="m-0 font-mono text-ui font-medium break-all text-ink" data-consent-redirect>
            {redirect.host}
          </p>
          {redirect.note && <p className="m-0 text-caption text-ink-3">{redirect.note}</p>}
        </div>
      </section>

      {data.account?.email && (
        <p className="m-0 flex flex-wrap items-baseline gap-x-2 text-caption text-ink-3" data-consent-account>
          <span className="break-all">{t("以 {account} 登录", { account: data.account.email })}</span>
          {onSwitchAccount && (
            <button type="button" onClick={onSwitchAccount} disabled={!!busy} className="relative hit-area cursor-pointer text-accent-ink underline-offset-2 hover:underline focus-visible:rounded-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-ink disabled:opacity-50">
              {t("换个账号")}
            </button>
          )}
        </p>
      )}

      <div className="flex flex-col gap-1.5">
        <label htmlFor="consent-workspace" className="text-ui font-medium text-ink">
          {t("oauth::工作空间")}
        </label>
        {data.workspaces.length === 0 ? (
          <p className="m-0 text-ui text-ink-2">{t("你还不是任何工作空间的成员，没法连接。")}</p>
        ) : (
          <Pick id="consent-workspace" autoFocus label={t("oauth::工作空间")} value={workspaceId} onChange={onWorkspace} options={consentWorkspaceOptions(data, closed)} disabled={!!busy} />
        )}
        {data.workspaces.length > 0 && !anyUsable ? (
          <p className="m-0 text-caption text-warn-fg">{t("你所在的工作空间都关闭了外部连接。需要的话请联系工作空间所有者。")}</p>
        ) : ws && !usable ? (
          <p className="m-0 text-caption text-warn-fg">{t("这个工作空间的所有者关闭了外部连接，请换一个工作空间。")}</p>
        ) : (
          <p className="m-0 text-caption text-ink-3">{t("{client} 只能用这一个工作空间里你看得到的内容。", { client: name })}</p>
        )}
      </div>

      <fieldset className="m-0 flex flex-col gap-3 border-0 p-0" disabled={!!busy}>
        <legend className="mb-1 p-0 text-ui font-medium text-ink">{t("权限")}</legend>
        {/* 全勾也安全的一句总述（设计复核 I2）：用正文色，不埋在灰字里 */}
        <p className="m-0 mb-1 text-ui break-words text-ink" data-consent-safety>
          {t("{client} 不能自己改任何东西：每一个改动都要你点「允许」才会执行，也都记进操作审计。", { client: name })}
        </p>
        {MCP_SCOPES.map((s) => {
          const locked = s === "kumi:read";
          const viewerLocked = !locked && ws?.role === "viewer";
          const id = `consent-scope-${s.slice(5)}`;
          return (
            <div key={s} className="flex items-start gap-2.5" data-consent-scope={s}>
              <Checkbox id={id} className="mt-0.5" checked={scopes.includes(s)} disabled={locked || viewerLocked || !!busy} onCheckedChange={(v) => onScope(s, !!v)} aria-describedby={`${id}-help`} />
              <div className="min-w-0">
                <label htmlFor={id} className={cn("text-ui text-ink", (locked || viewerLocked) && "cursor-default")}>
                  {scopeName(s)}
                  {locked && <span className="text-ink-3"> · {t("必选")}</span>}
                </label>
                <p id={`${id}-help`} className="m-0 text-caption break-words text-ink-3">
                  {viewerLocked ? t("你在这个工作空间是查看者，只能授予只读权限。") : scopeHelp(s)}
                </p>
              </div>
            </div>
          );
        })}
      </fieldset>

      <p className="m-0 rounded-md bg-surface-2 px-3 py-2 text-caption break-words text-ink-2">{t("你允许的内容会发给 {client}，按它自己的隐私政策处理。", { client: name })}</p>

      {error && (
        <Alert variant="destructive" data-consent-error>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {/* 操作右对齐、取消在主按钮左边（docs/ui-patterns.md「按钮位置」）；不放进 form：Enter 不提交 */}
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-end gap-2">
          <Button type="button" variant="secondary" disabled={!!busy} onClick={() => onDecide(false)} data-consent-cancel>
            {busy === "deny" && <Spinner aria-hidden className="size-3.5" />}
            {t("取消")}
          </Button>
          <Button type="button" disabled={!!busy || !usable} onClick={() => onDecide(true)} data-consent-allow>
            {busy === "allow" && <Spinner aria-hidden className="size-3.5" />}
            {busy === "allow" ? t("正在允许…") : t("允许")}
          </Button>
        </div>
        <p className="m-0 text-center text-caption text-ink-3 sm:text-right">{t("随时可以在「{path}」里断开。", { path: `${SETTINGS_ENTRY} → ${SETTINGS_LABEL["connected-apps"]}` })}</p>
        {data.legal && (
          <p className="m-0 flex justify-center gap-3 text-caption text-ink-3 sm:justify-end" data-consent-legal>
            {data.legal.privacy && (
              <a href={data.legal.privacy} target="_blank" rel="noopener noreferrer" className="underline-offset-2 hover:text-ink hover:underline focus-visible:rounded-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-ink">
                {t("隐私政策")}
              </a>
            )}
            {data.legal.terms && (
              <a href={data.legal.terms} target="_blank" rel="noopener noreferrer" className="underline-offset-2 hover:text-ink hover:underline focus-visible:rounded-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-ink">
                {t("服务条款")}
              </a>
            )}
          </p>
        )}
      </div>
    </div>
  );
}

/** 同意页（/oauth/consent?req=…，外壳外面的整页；没登录时 App 先显示登录页，登录后回到这里） */
export function ConsentPage({ req }: { req: string }) {
  const [state, setState] = useState<ConsentState>({ status: "loading" });
  const [workspaceId, setWorkspaceId] = useState("");
  const [scopes, setScopes] = useState<McpScope[]>(["kumi:read"]);
  const [busy, setBusy] = useState<null | "allow" | "deny">(null);
  const [error, setError] = useState<string | null>(null);
  const [closed, setClosed] = useState<string[]>([]);
  const submitting = useRef(false);
  useEffect(() => {
    document.title = documentTitle(t("连接外部应用"));
  }, []);
  const failState = (e: unknown): ConsentState | null => {
    const status = (e as { status?: number }).status;
    if (status === 410) return { status: "expired" };
    if (status === 401) return { status: "signedOut" };
    return null;
  };
  const load = useCallback(async () => {
    setState({ status: "loading" });
    try {
      const data = await api<ConsentData>(`/oauth/requests/${encodeURIComponent(req)}`);
      data.requested = data.requested.filter(isMcpScope);
      const ws = defaultConsentWorkspace(data);
      setWorkspaceId(ws);
      setScopes(defaultConsentScopes(data, data.workspaces.find((w) => w.id === ws)?.role));
      setState({ status: "ready", data });
    } catch (e) {
      setState(failState(e) ?? { status: "error", message: (e as Error).message });
    }
  }, [req]);
  useEffect(() => void load(), [load]);

  const data = state.status === "ready" ? state.data : null;
  const onWorkspace = (id: string) => {
    if (!data) return;
    const before = data.workspaces.find((w) => w.id === workspaceId)?.role;
    const role = data.workspaces.find((w) => w.id === id)?.role;
    setWorkspaceId(id);
    setError(null);
    // 换到查看者：只剩只读；从查看者换出来：回到默认勾选；其余保留用户自己的勾选
    if (role === "viewer") setScopes(["kumi:read"]);
    else if (before === "viewer") setScopes(defaultConsentScopes(data, role));
  };
  const onScope = (s: McpScope, on: boolean) => {
    if (s === "kumi:read") return;
    setScopes((cur) => MCP_SCOPES.filter((x) => (x === s ? on : cur.includes(x))));
  };
  const onDecide = async (approve: boolean) => {
    if (!data || submitting.current) return;
    submitting.current = true;
    setBusy(approve ? "allow" : "deny");
    setError(null);
    try {
      const r = await post<{ redirect: string }>(`/oauth/requests/${encodeURIComponent(req)}/decision`, approve ? { approve: true, workspaceId, scopes } : { approve: false });
      setState({ status: "done", approved: approve, clientName: data.client.name || data.client.redirectHost });
      window.location.assign(r.redirect);
    } catch (e) {
      const err = e as { status?: number; code?: string; message: string };
      const next = failState(e);
      if (next) setState(next);
      else if (err.code === "mcp_disabled") {
        // 所有者刚关了这个工作空间的外部连接：请求还在，换一个工作空间再允许
        setClosed((c) => [...c, workspaceId]);
        setError(t("这个工作空间的所有者关闭了外部 AI 客户端连接，请换一个工作空间。"));
      } else setError(t("没能完成：{error}", { error: err.message }));
    } finally {
      setBusy(null);
      submitting.current = false;
    }
  };
  return (
    <ConsentView
      state={state}
      workspaceId={workspaceId}
      scopes={scopes}
      busy={busy}
      error={error}
      closed={closed}
      onWorkspace={onWorkspace}
      onScope={onScope}
      onDecide={(a) => void onDecide(a)}
      onRetry={() => void load()}
      onSignIn={() => window.location.reload()}
      onSwitchAccount={() => void post("/auth/logout", {}).finally(() => window.location.reload())}
    />
  );
}
