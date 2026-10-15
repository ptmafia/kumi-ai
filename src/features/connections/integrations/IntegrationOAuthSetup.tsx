import { useState, type ReactNode } from "react";
import { ArrowUpRight, Check } from "lucide-react";
import type { Resource } from "../../../../shared/types";
import { CopyButton } from "@/components/CopyButton";
import { FormRow } from "@/components/FormRow";
import { FormActions } from "@/components/FormActions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { safeExternalUrl } from "@/lib/url";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";
import { clientCredentialsSteps, configOf, isClientCredentials, oauthSteps, type Connection } from "./model";

/** 可复制的一行（回调地址、scope） */
function CopyLine({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-caption text-ink-3">{label}</span>
      <div className="flex items-center gap-1 rounded-md bg-surface-2 py-0.5 pr-1 pl-2.5">
        <code className="min-w-0 flex-1 truncate font-mono text-caption text-ink-2" title={value}>
          {value}
        </code>
        <CopyButton text={value} />
      </div>
    </div>
  );
}

function Step({ n, title, done, active, children }: { n: number; title: string; done: boolean; active: boolean; children: ReactNode }) {
  return (
    <li className={cn("flex gap-3 rounded-lg border p-3", active ? "border-accent-ink bg-surface" : "border-border-soft bg-surface")}>
      <span
        aria-hidden
        className={cn("flex size-6 shrink-0 items-center justify-center rounded-full text-caption font-semibold", done ? "bg-ok-bg text-ok-fg" : active ? "bg-accent-ink text-ink-inverse" : "bg-surface-2 text-ink-3")}
      >
        {done ? <Check className="size-3.5" /> : n}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h4 className="m-0 text-ui font-semibold text-ink">{title}</h4>
          <span className={cn("text-caption", done ? "text-ok-fg" : "text-ink-3")}>{done ? t("已完成") : t("待完成")}</span>
        </div>
        {children}
      </div>
    </li>
  );
}

/**
 * OAuth 集成的分步设置（K-02）：① 在平台创建 OAuth 应用（回调地址、scope 可复制，附平台文档）→ ② 所有者填 Client ID 与
 * Client Secret（Client ID 不是密钥，写进集成定义；换 Client ID 会清空已有连接）→ ③ 授权（工作空间共用）或每个人连接自己的账号。
 * 所有者没完成第 ② 步时，其他成员看到「请工作空间所有者完成设置」并能一键通知所有者。
 */
type SetupProps = {
  resource: Resource;
  connection: Connection | undefined;
  redirectUri: string | undefined;
  owner: boolean;
  busy: string | null;
  onSaveApp: (v: { clientId: string; clientSecret: string }) => Promise<boolean>;
  onAuthorize: (scope: "workspace" | "user") => void;
  onDisconnect: (scope: "workspace" | "user") => void;
  onRequestSetup: () => void;
};

/** 第 2 步的 Client ID / Client Secret 表单（授权码与客户端凭据共用）；secretRequired：客户端凭据必须有 Secret */
function AppCredentialsForm({ resource, busy, saved, secretRequired, onSaveApp }: { resource: Resource; busy: string | null; saved: boolean; secretRequired: boolean; onSaveApp: SetupProps["onSaveApp"] }) {
  const oauth = configOf(resource).auth?.oauth;
  const [clientId, setClientId] = useState(oauth?.clientId ?? "");
  const [clientSecret, setClientSecret] = useState("");
  const changed = clientId.trim() !== (oauth?.clientId ?? "");
  const hasSecret = !!clientSecret.trim() || (resource.hasSecret && !changed);
  const canSave = !!clientId.trim() && (changed || !!clientSecret.trim()) && (!secretRequired || hasSecret) && busy === null;
  return (
    <form
      noValidate
      className="flex flex-col gap-3"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!canSave) return;
        if (await onSaveApp({ clientId: clientId.trim(), clientSecret: clientSecret.trim() })) setClientSecret("");
      }}
    >
      <FormRow
        id={`int-oauth-cid-${resource.id}`}
        label="Client ID"
        help={saved ? (secretRequired ? t("换 Client ID 后，已保存的 Client Secret 会清空，要一起重新填写。") : t("换 Client ID 后，已有的授权和成员的连接都会清空，需要重新连接。")) : undefined}
      >
        {(a11y) => <Input {...a11y} value={clientId} spellCheck={false} autoComplete="off" className="font-mono" onChange={(e) => setClientId(e.target.value)} />}
      </FormRow>
      <FormRow
        id={`int-oauth-secret-${resource.id}`}
        label="Client Secret"
        help={resource.hasSecret ? t("已保存，留空则不变。") : secretRequired ? t("平台给的 Client Secret，与 Client ID 在同一个页面。") : t("平台给了 Client Secret 就填上；平台说明不需要（公开客户端）时可以留空。")}
      >
        {(a11y) => <Input {...a11y} type="password" autoComplete="new-password" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} />}
      </FormRow>
      <FormActions>
        <Button type="submit" size="sm" disabled={!canSave}>
          {busy === "oauth-app" && <Spinner aria-hidden className="size-3.5" />}
          {busy === "oauth-app" ? t("保存中…") : secretRequired ? t("保存并连接") : t("保存")}
        </Button>
      </FormActions>
    </form>
  );
}

/**
 * OAuth 2.0 客户端凭据（client_credentials）的分步设置：① 在平台创建应用（配好权限、装到自己的账号或店铺，附平台文档；没有回调地址）
 * → ② 所有者填 Client ID 与 Client Secret，保存时服务端立即换一次访问令牌（之后自动获取、过期前续期）。没有「授权」这一步。
 */
function ClientCredentialsSteps({ resource, connection, owner, busy, onSaveApp, onDisconnect, onRequestSetup }: SetupProps) {
  const d = configOf(resource);
  const oauth = d.auth?.oauth;
  const steps = clientCredentialsSteps(resource, connection);
  const docs = safeExternalUrl(d.docsUrl);
  return (
    <ol className="m-0 flex list-none flex-col gap-2 p-0" aria-label={t("OAuth 设置步骤")}>
      <Step n={1} title={t("在平台创建应用")} done={steps.app} active={steps.current === "app"}>
        <p className="m-0 text-caption text-ink-2">
          {t("这一步在「{name}」的开发者后台完成（通常要平台管理员）：新建一个应用，勾选需要的权限，安装到你自己的账号或店铺。完成后平台会给出 Client ID 和 Client Secret，填到第 2 步。不需要回调地址。", { name: resource.name })}
        </p>
        {docs && (
          <a href={docs} target="_blank" rel="noopener noreferrer" className="relative hit-area inline-flex w-fit items-center gap-0.5 text-caption text-accent-ink underline underline-offset-4">
            {t("平台文档")}
            <ArrowUpRight className="size-3" />
          </a>
        )}
        {!!oauth?.scopes?.length && <CopyLine label={t("需要勾选的权限（平台里叫 scope，可以整段复制）")} value={oauth.scopes.join(" ")} />}
      </Step>

      <Step n={2} title={t("填写 Client ID 与 Client Secret")} done={steps.credentials} active={steps.current !== null}>
        <p className="m-0 text-caption text-ink-2">{t("保存后 Kumi 用它们自动获取访问令牌，过期前自动续期，不用再手动换。整个工作空间共用。")}</p>
        {connection?.needsReauth && <p className="m-0 rounded-md bg-warn-surface px-3 py-2 text-ui text-warn-fg">{t("令牌地址拒绝了这组 Client ID 与 Client Secret，请检查后重新填写。")}</p>}
        {steps.credentials && <p className="m-0 text-caption text-ok-fg">{t("已连接。")}</p>}
        {owner ? (
          <>
            <AppCredentialsForm resource={resource} busy={busy} saved={steps.app} secretRequired onSaveApp={onSaveApp} />
            {(steps.credentials || connection?.needsReauth) && (
              <div>
                <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => onDisconnect("workspace")}>
                  {busy === "clear-workspace" && <Spinner label={t("处理中…")} className="size-3.5" />}
                  {t("断开")}
                </Button>
              </div>
            )}
          </>
        ) : steps.credentials ? (
          <p className="m-0 text-caption text-ink-3">{t("工作空间所有者已经完成这一步。")}</p>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <p className="m-0 flex-1 text-caption text-ink-2">{t("请工作空间所有者完成设置：这一步要填平台给的 Client ID 与 Client Secret。")}</p>
            <Button size="sm" variant="secondary" disabled={busy !== null} onClick={onRequestSetup}>
              {busy === "request" && <Spinner aria-hidden className="size-3.5" />}
              {busy === "request" ? t("处理中…") : t("通知所有者")}
            </Button>
          </div>
        )}
      </Step>
    </ol>
  );
}

export function OAuthSetupSteps(p: SetupProps) {
  return isClientCredentials(p.resource) ? <ClientCredentialsSteps {...p} /> : <AuthorizationCodeSteps {...p} />;
}

function AuthorizationCodeSteps({
  resource,
  connection,
  redirectUri,
  owner,
  busy,
  onSaveApp,
  onAuthorize,
  onDisconnect,
  onRequestSetup,
}: SetupProps) {
  const d = configOf(resource);
  const oauth = d.auth?.oauth;
  const scope = d.credentialScope === "user" ? "user" : "workspace";
  const steps = oauthSteps(resource, connection);
  const docs = safeExternalUrl(d.docsUrl);
  // 授权本身做没做（额外请求头没填完时 connected 是 false，但授权已经有了）
  const connected = !!(connection?.authorized ?? connection?.connected);

  return (
    <ol className="m-0 flex list-none flex-col gap-2 p-0" aria-label={t("OAuth 设置步骤")}>
      <Step n={1} title={t("在平台创建 OAuth 应用")} done={steps.app} active={steps.current === "app"}>
        <p className="m-0 text-caption text-ink-2">{t("这一步在「{name}」的开发者后台完成（通常要平台管理员）：新建一个应用，把下面的「回调地址」原样粘贴进去，勾选下面列出的权限。完成后平台会给出 Client ID 和 Client Secret，填到第 2 步。", { name: resource.name })}</p>
        {docs && (
          <a href={docs} target="_blank" rel="noopener noreferrer" className="relative hit-area inline-flex w-fit items-center gap-0.5 text-caption text-accent-ink underline underline-offset-4">
            {t("平台文档")}
            <ArrowUpRight className="size-3" />
          </a>
        )}
        {redirectUri && <CopyLine label={t("回调地址")} value={redirectUri} />}
        {!!oauth?.scopes?.length && <CopyLine label={t("需要勾选的权限（平台里叫 scope，可以整段复制）")} value={oauth.scopes.join(" ")} />}
      </Step>

      <Step n={2} title={t("填写 Client ID 与 Client Secret")} done={steps.credentials} active={steps.current === "app" || steps.current === "credentials"}>
        {owner ? (
          <AppCredentialsForm resource={resource} busy={busy} saved={steps.credentials} secretRequired={false} onSaveApp={onSaveApp} />
        ) : steps.credentials ? (
          <p className="m-0 text-caption text-ink-3">{t("工作空间所有者已经完成这一步。")}</p>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <p className="m-0 flex-1 text-caption text-ink-2">{t("请工作空间所有者完成设置：这一步要填平台给的 Client ID 与 Client Secret。")}</p>
            <Button size="sm" variant="secondary" disabled={busy !== null} onClick={onRequestSetup}>
              {busy === "request" && <Spinner aria-hidden className="size-3.5" />}
              {busy === "request" ? t("处理中…") : t("通知所有者")}
            </Button>
          </div>
        )}
      </Step>

      <Step n={3} title={scope === "user" ? t("连接自己的账号") : t("授权")} done={steps.connect} active={steps.current === "connect"}>
        <p className="m-0 text-caption text-ink-2">
          {scope === "user" ? t("每个人用自己的账号授权一次，Kumi 和应用以你的身份调用时用这个账号。") : t("工作空间所有者授权一次，所有人共用这个账号。")}
        </p>
        {connection?.needsReauth && <p className="m-0 rounded-md bg-warn-surface px-3 py-2 text-ui text-warn-fg">{t("授权已失效，请重新授权。")}</p>}
        {scope === "workspace" && !owner ? (
          <p className="m-0 text-caption text-ink-3">{connected ? t("已由工作空间所有者授权。") : t("由工作空间所有者授权。")}</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant={connected ? "secondary" : "primary"} disabled={!steps.credentials || busy !== null} onClick={() => onAuthorize(scope)}>
              {busy === `oauth-${scope}` && <Spinner label={t("处理中…")} className="size-3.5" />}
              {connected ? t("重新授权") : scope === "user" ? t("连接我的账号") : t("授权")}
            </Button>
            {(connected || connection?.needsReauth) && (
              <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => onDisconnect(scope)}>
                {busy === `clear-${scope}` && <Spinner label={t("处理中…")} className="size-3.5" />}
                {t("断开")}
              </Button>
            )}
          </div>
        )}
      </Step>
    </ol>
  );
}
