import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Plug } from "lucide-react";
import { api, del, patch } from "@/api";
import { isOwner } from "@/app/permissions";
import type { Bootstrap } from "../../../shared/types";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { CopyButton } from "@/components/CopyButton";
import { EmptyState } from "@/components/EmptyState";
import { SwitchRow } from "@/components/FormRow";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { isMcpScope, scopeShort, MCP_SCOPES } from "@/features/oauth/scopes";
import { formatDay, formatFullTime, formatListTime } from "@/lib/format";
import { joinList, t } from "@/lib/i18n";
import { scrollMotion } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { LoadError, SettingsHeader } from "./SettingsHeader";
import { SETTINGS_LABEL } from "./nav";

/** GET /api/oauth/grants（server/oauth-server/grants.ts GrantView） */
export type GrantView = {
  id: string;
  clientName: string;
  clientId: string;
  workspaceId: string;
  workspaceName: string;
  userId: string;
  userName: string;
  scopes: string[];
  createdAt: number;
  lastUsedAt: number | null;
  expiresAt: number;
};
export type McpSettings = { enabled: boolean; inlineConfirm: boolean };
export type GrantsData = { mine: GrantView[]; team: GrantView[] | null; settings: McpSettings };
export type GrantsLoad = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; data: GrantsData };

/** 权限的短名：「只读、交给 Kumi 做事、提交写操作」 */
export const grantScopesText = (scopes: string[]) => joinList(MCP_SCOPES.filter((s) => scopes.includes(s) && isMcpScope(s)).map(scopeShort));

/** 客户端的种类（每种的连接步骤不同） */
/** 网页端（营销人最常用、从目录来的也是它们）在前，终端命令在后（设计复核 I11） */
export const CONNECT_CLIENTS = ["claude", "chatgpt", "cursor", "vscode", "claude-code", "codex"] as const;
export type ConnectClient = (typeof CONNECT_CLIENTS)[number];
const CLIENT_NAME: Record<ConnectClient, string> = { "claude-code": "Claude Code", codex: "Codex CLI", claude: "Claude", chatgpt: "ChatGPT", cursor: "Cursor", vscode: "VS Code" };

type Step = { text: string; code?: string };

/** 每个客户端怎么连（地址填进命令 / 配置里） */
export function connectSteps(client: ConnectClient, url: string): Step[] {
  const allow = t("浏览器会打开 Kumi 的授权页：选工作空间和权限，点「允许」。");
  switch (client) {
    case "claude-code":
      return [{ text: t("在终端里运行："), code: `claude mcp add --transport http kumi ${url}` }, { text: t("在 Claude Code 里运行 /mcp，选 kumi 完成登录。") }, { text: allow }];
    case "codex":
      return [{ text: t("在终端里运行："), code: `codex mcp add kumi --url ${url}` }, { text: t("再运行下面这行完成登录："), code: "codex mcp login kumi" }, { text: allow }];
    case "claude":
      return [{ text: t("在 Claude（网页或桌面版）的设置里打开「连接器」，点「添加自定义连接器」。") }, { text: t("名称填 Kumi，地址填上面的 MCP 地址，保存后点「连接」。") }, { text: allow }];
    case "chatgpt":
      return [{ text: t("在 ChatGPT 的设置里打开「应用与连接器」，到最下面的「高级设置」打开开发者模式。") }, { text: t("回到「应用与连接器」点「创建」：名称填 Kumi，MCP 地址填上面的地址，认证方式选 OAuth，保存。") }, { text: allow }];
    case "cursor":
      return [{ text: t("在 Cursor 的 MCP 设置里添加服务器，或者把下面这段加进 ~/.cursor/mcp.json："), code: JSON.stringify({ mcpServers: { kumi: { url } } }, null, 2) }, { text: t("Cursor 提示需要登录时点登录。") }, { text: allow }];
    case "vscode":
      return [{ text: t("运行命令「MCP: Add Server」，类型选 HTTP，地址填上面的 MCP 地址，名称填 kumi；或者把下面这段加进 .vscode/mcp.json："), code: JSON.stringify({ servers: { kumi: { type: "http", url } } }, null, 2) }, { text: t("VS Code 提示需要登录时点允许。") }, { text: allow }];
  }
}

/** 一行连接：客户端名、（团队里）成员、工作空间、权限、首次授权、最近使用、断开 */
function GrantRow({ g, team, paused, onDisconnect }: { g: GrantView; team: boolean; paused: boolean; onDisconnect: (g: GrantView) => void }) {
  return (
    <li className="flex items-start gap-3 border-t border-divider px-4 py-3 first:border-t-0" data-grant={g.id}>
      <span className="mt-0.5 inline-flex size-8 shrink-0 items-center justify-center rounded-md bg-surface-2 text-ink-2">
        <Plug aria-hidden className="size-4" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <p className="m-0 min-w-0 truncate text-ui font-medium text-ink">{g.clientName}</p>
          {paused && (
            <StatusPill tone="neutral" title={t("所有者关闭了这个工作空间的外部连接，重新打开后恢复")}>
              {t("已暂停")}
            </StatusPill>
          )}
        </div>
        <p className="m-0 text-caption break-words text-ink-2">
          {team ? t("{member} · {workspace}", { member: g.userName, workspace: g.workspaceName }) : g.workspaceName}
          {" · "}
          {grantScopesText(g.scopes)}
        </p>
        <p className="m-0 text-caption text-ink-3">
          <span title={formatFullTime(g.createdAt)}>{t("{date} 授权", { date: formatDay(g.createdAt) })}</span>
          {" · "}
          {g.lastUsedAt ? <span title={formatFullTime(g.lastUsedAt)}>{t("最近使用 {time}", { time: formatListTime(g.lastUsedAt) })}</span> : t("还没用过")}
        </p>
      </div>
      <Button variant="secondary" size="sm" className="shrink-0" onClick={() => onDisconnect(g)} aria-label={t("断开「{client}」", { client: g.clientName })}>
        {t("断开")}
      </Button>
    </li>
  );
}

function GrantList({ items, team, label, pausedWs, onDisconnect }: { items: GrantView[]; team: boolean; label: string; pausedWs: string | null; onDisconnect: (g: GrantView) => void }) {
  return (
    <ul aria-label={label} className="m-0 list-none overflow-hidden rounded-lg border border-border-soft bg-surface p-0">
      {items.map((g) => (
        <GrantRow key={g.id} g={g} team={team} paused={pausedWs === g.workspaceId} onDisconnect={onDisconnect} />
      ))}
    </ul>
  );
}

function Section({ title, description, children, id }: { title: string; description?: string; children: React.ReactNode; id?: string }) {
  return (
    <section id={id} aria-labelledby={id ? `${id}-title` : undefined} className="flex scroll-mt-20 flex-col gap-2.5">
      <div>
        <h2 id={id ? `${id}-title` : undefined} className="m-0 text-ui font-semibold text-ink">
          {title}
        </h2>
        {description && <p className="m-0 text-caption break-words text-ink-3">{description}</p>}
      </div>
      {children}
    </section>
  );
}

/** 怎么连接：MCP 地址（可复制）+ 按客户端的步骤 */
export function HowToConnect({ url, client, onClient }: { url: string; client: ConnectClient; onClient: (c: ConnectClient) => void }) {
  return (
    <Section id="how-to-connect" title={t("怎么连接")} description={t("连上后，可以在这些客户端里直接问数、建定时报告和提醒、记背景信息，或把复杂的事交给 Kumi 做；要改东西时都会先请你确认。")}>
      <div className="flex min-w-0 flex-col gap-1.5 rounded-lg border border-border-soft bg-surface px-3.5 py-3">
        <p className="m-0 text-caption text-ink-3">{t("MCP 地址")}</p>
        <div className="flex min-w-0 items-center gap-2">
          <code className="min-w-0 flex-1 font-mono text-ui break-all text-ink" data-mcp-url>
            {url}
          </code>
          <CopyButton text={url} className="shrink-0" />
        </div>
      </div>
      <div role="group" aria-label={t("选择客户端")} className="flex flex-wrap gap-1.5">
        {CONNECT_CLIENTS.map((c) => (
          <button
            key={c}
            type="button"
            aria-pressed={c === client}
            onClick={() => onClient(c)}
            className={cn(
              "relative hit-area rounded-md border px-2.5 py-1 text-caption outline-none transition-colors duration-fast ease-standard focus-visible:shadow-focus",
              c === client ? "border-ink bg-ink text-ink-inverse" : "border-border-strong bg-surface text-ink-2 hover:bg-hover hover:text-ink",
            )}
          >
            {CLIENT_NAME[c]}
          </button>
        ))}
      </div>
      <ol className="m-0 flex list-decimal flex-col gap-2 pl-5 text-ui text-ink-2" data-connect-steps={client}>
        {connectSteps(client, url).map((s, i) => (
          <li key={i} className="min-w-0 break-words">
            {s.text}
            {s.code && (
              <div className="mt-1.5 flex min-w-0 items-start gap-1 rounded-md border border-divider bg-surface-2 py-1.5 pr-1 pl-2.5">
                <pre className="m-0 min-w-0 flex-1 py-0.5 font-mono text-caption break-all whitespace-pre-wrap text-ink">{s.code}</pre>
                <CopyButton text={s.code} label={t("复制")} labelClassName="sr-only" className="shrink-0" />
              </div>
            )}
          </li>
        ))}
      </ol>
    </Section>
  );
}

/** 已连接的外部应用（纯展示，可静态渲染测试） */
export function ConnectedAppsView({
  load,
  owner,
  currentWorkspaceId,
  mcpUrl,
  client,
  onClient,
  saving,
  onRetry,
  onDisconnect,
  onToggle,
}: {
  load: GrantsLoad;
  owner: boolean;
  currentWorkspaceId: string;
  mcpUrl: string;
  client: ConnectClient;
  onClient: (c: ConnectClient) => void;
  saving: null | keyof McpSettings;
  onRetry: () => void;
  onDisconnect: (g: GrantView) => void;
  onToggle: (key: keyof McpSettings, value: boolean) => void;
}) {
  const ready = load.status === "ready" ? load.data : null;
  const pausedWs = ready && !ready.settings.enabled ? currentWorkspaceId : null;
  return (
    <>
      <SettingsHeader title={SETTINGS_LABEL["connected-apps"]} description={t("Claude、ChatGPT、Cursor 这类 AI 客户端连接 Kumi 后，按你授权的权限使用你看得到的数据。在这里查看和断开。")} />
      {load.status === "error" && <LoadError what={SETTINGS_LABEL["connected-apps"]} message={load.message} onRetry={onRetry} />}
      <div className="mx-4 mb-10 flex max-w-3xl min-w-0 flex-col gap-8 md:mx-8">
        {load.status === "loading" && (
          <div className="flex flex-col gap-2" aria-label={t("正在加载已连接的外部应用")}>
            <Skeleton className="h-16" />
            <Skeleton className="h-16" />
          </div>
        )}
        {ready && (
          <Section title={t("你的连接")}>
            {ready.mine.length === 0 ? (
              <EmptyState
                compact
                className="flex-none rounded-lg border border-dashed border-border-strong"
                title={t("还没有连接外部应用")}
                description={t("按下面「怎么连接」的步骤，在常用的 AI 客户端里连上 Kumi。")}
                action={
                  <Button variant="secondary" size="sm" onClick={() => document.getElementById("how-to-connect")?.scrollIntoView({ behavior: scrollMotion(), block: "start" })}>
                    {t("查看连接方法")}
                  </Button>
                }
              />
            ) : (
              <GrantList items={ready.mine} team={false} label={t("你的连接")} pausedWs={pausedWs} onDisconnect={onDisconnect} />
            )}
          </Section>
        )}
        {ready && owner && ready.team && (
          <Section title={t("团队成员的连接")} description={t("这个工作空间里其他成员授权的外部应用。作为所有者，你可以断开任何一个。")}>
            {ready.team.length === 0 ? <p className="m-0 text-caption text-ink-3">{t("其他成员还没有连接外部应用。")}</p> : <GrantList items={ready.team} team label={t("团队成员的连接")} pausedWs={pausedWs} onDisconnect={onDisconnect} />}
          </Section>
        )}
        {ready && owner && (
          <Section title={t("外部连接设置")} description={t("只对这个工作空间生效。")}>
            <div className="flex flex-col gap-3">
              <SwitchRow title={t("允许外部 AI 客户端连接")} description={t("关闭后，这个工作空间里所有成员的外部连接立即失效；重新打开后恢复，不用重新授权。")}>
                <Switch checked={ready.settings.enabled} disabled={saving !== null} onCheckedChange={(v) => onToggle("enabled", v)} aria-label={t("允许外部 AI 客户端连接")} />
              </SwitchRow>
              <SwitchRow title={t("在外部客户端里直接确认")} description={t("在支持确认卡的客户端里（例如 ChatGPT），中低风险的操作可以在对话里直接允许；其他客户端会弹出确认表单或给出 Kumi 的确认链接。高风险的始终要到 Kumi 里确认。关闭后都要到 Kumi 里确认。")}>
                <Switch checked={ready.settings.inlineConfirm} disabled={saving !== null || !ready.settings.enabled} onCheckedChange={(v) => onToggle("inlineConfirm", v)} aria-label={t("在外部客户端里直接确认")} />
              </SwitchRow>
            </div>
          </Section>
        )}
        <HowToConnect url={mcpUrl} client={client} onClient={onClient} />
      </div>
    </>
  );
}

/** 断开的确认框文案：自己的 / 成员的；撤回不了，之后要重新授权 */
export function disconnectConfirm(g: GrantView, mine: boolean): { title: string; description: string } {
  return mine
    ? {
        title: t("断开「{client}」？", { client: g.clientName }),
        description: t("{client} 会立即失去访问 Kumi 的权限，正在进行的调用会失败。断开后撤回不了：要再用，需要在 {client} 里重新授权。", { client: g.clientName }),
      }
    : {
        title: t("断开 {member} 的「{client}」？", { member: g.userName, client: g.clientName }),
        description: t("{client} 会立即失去以 {member} 的身份访问这个工作空间的权限。断开后撤回不了：对方要再用，需要重新授权。", { member: g.userName, client: g.clientName }),
      };
}

/** 设置 → 已连接的外部应用（MCP 服务端设计 §4.7）：所有角色都能进；所有者多「团队成员的连接」与两个开关 */
export function ConnectedAppsPage({ data }: { data: Bootstrap }) {
  const owner = isOwner(data.workspace.role);
  const [load, setLoad] = useState<GrantsLoad>({ status: "loading" });
  const [client, setClient] = useState<ConnectClient>("claude");
  const [saving, setSaving] = useState<null | keyof McpSettings>(null);
  const [disconnecting, setDisconnecting] = useState<GrantView | null>(null);
  const [shown, setShown] = useState<GrantView | null>(null);
  const [turningOff, setTurningOff] = useState(false);
  const reload = useCallback(
    () =>
      api<GrantsData>("/oauth/grants")
        .then((d) => setLoad({ status: "ready", data: d }))
        .catch((e) => setLoad({ status: "error", message: (e as Error).message })),
    [],
  );
  useEffect(() => void reload(), [reload]);
  const mcpUrl = typeof location === "undefined" ? "/mcp" : `${location.origin}/mcp`;
  const ready = load.status === "ready" ? load.data : null;
  const save = async (key: keyof McpSettings, value: boolean) => {
    setSaving(key);
    try {
      const next = await patch<McpSettings>("/oauth/settings", { [key]: value });
      setLoad((l) => (l.status === "ready" ? { status: "ready", data: { ...l.data, settings: next && typeof next.enabled === "boolean" ? next : { ...l.data.settings, [key]: value } } } : l));
      toast.success(
        key === "enabled" ? (value ? t("已允许外部 AI 客户端连接，之前的连接已恢复") : t("已关闭外部 AI 客户端连接；重新打开后恢复")) : value ? t("已打开在外部客户端里直接确认") : t("已关闭在外部客户端里直接确认；之后都要到 Kumi 里确认"),
      );
    } finally {
      setSaving(null);
    }
  };
  // 本工作空间里会受影响的连接数（关掉外部连接时写进确认框）
  const affected = ready ? ready.mine.filter((g) => g.workspaceId === data.workspace.id).length + (ready.team?.length ?? 0) : 0;
  const target = disconnecting ?? shown;
  const confirm = target ? disconnectConfirm(target, target.userId === data.user.id) : null;
  return (
    <>
      <ConnectedAppsView
        load={load}
        owner={owner}
        currentWorkspaceId={data.workspace.id}
        mcpUrl={mcpUrl}
        client={client}
        onClient={setClient}
        saving={saving}
        onRetry={() => void reload()}
        onDisconnect={(g) => {
          setShown(g);
          setDisconnecting(g);
        }}
        onToggle={(key, value) => {
          // 关掉外部连接会影响别人：先确认；其余直接保存
          if (key === "enabled" && !value) setTurningOff(true);
          else void save(key, value).catch((e) => toast.error(t("保存失败：{error}", { error: (e as Error).message })));
        }}
      />
      <ConfirmDialog
        open={!!disconnecting}
        onClose={() => setDisconnecting(null)}
        title={confirm?.title ?? ""}
        description={confirm?.description ?? ""}
        confirmLabel={t("断开")}
        errorPrefix={t("没能断开：")}
        successMessage={target ? t("已断开「{client}」", { client: target.clientName }) : undefined}
        onConfirm={async () => {
          await del(`/oauth/grants/${encodeURIComponent(disconnecting!.id)}`);
          await reload();
        }}
      />
      <ConfirmDialog
        open={turningOff}
        onClose={() => setTurningOff(false)}
        title={t("关闭外部 AI 客户端连接？")}
        description={
          affected === 0
            ? t("目前这个工作空间里没有外部连接。关闭后，成员不能再连接外部 AI 客户端。")
            : t("这个工作空间里的 {n} 个外部连接会立即失效，正在进行的调用会失败。重新打开后恢复，不用重新授权。", { n: affected })
        }
        confirmLabel={t("关闭外部连接")}
        errorPrefix={t("保存失败：")}
        onConfirm={() => save("enabled", false)}
      />
    </>
  );
}
