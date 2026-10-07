import { useState } from "react";
import { toast } from "sonner";
import { del, put } from "@/api";
import type { Resource } from "../../../../shared/types";
import { CopyButton } from "@/components/CopyButton";
import { FormRow } from "@/components/FormRow";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { integrationTags } from "@/features/agents/capabilities";
import { t } from "@/lib/i18n";
import { startOAuth, useOAuthDone } from "./api";
import {
  CREDENTIAL_LABEL,
  canSaveCredentials,
  configOf,
  connectionPill,
  connectionState,
  credentialEnvelope,
  credentialFields,
  type Connection,
  type CredentialField,
  type CredentialScope,
} from "./model";

/**
 * 一张凭据表单（全空间或每个人）：输入框都是密码框，保存后清空，已存的值永不回显（服务端也不返回）。
 */
function CredentialForm({
  id,
  fields,
  submitLabel,
  busy,
  onSubmit,
}: {
  id: string;
  fields: CredentialField[];
  submitLabel: string;
  busy: boolean;
  onSubmit: (values: Partial<Record<CredentialField, string>>) => Promise<boolean>;
}) {
  const [values, setValues] = useState<Partial<Record<CredentialField, string>>>({});
  const ok = canSaveCredentials(fields, values) && !busy;
  return (
    <form
      noValidate
      className="flex flex-col gap-3"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!ok) return;
        if (await onSubmit(values)) setValues({});
      }}
    >
      {fields.map((f) => (
        <FormRow key={f} id={`${id}-${f}`} label={CREDENTIAL_LABEL[f]()} help={f === "clientSecret" ? t("公开客户端（只用 PKCE）可以不填。") : undefined}>
          {(a11y) => (
            <Input
              {...a11y}
              type={f === "username" ? "text" : "password"}
              autoComplete={f === "username" ? "off" : "new-password"}
              value={values[f] ?? ""}
              onChange={(e) => setValues((v) => ({ ...v, [f]: e.target.value }))}
            />
          )}
        </FormRow>
      ))}
      <div>
        <Button type="submit" size="sm" disabled={!ok}>
          {busy && <Spinner label={t("保存中")} className="size-3.5" />}
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}

const box = "flex flex-col gap-3 rounded-lg border border-border-soft bg-surface p-3";

/**
 * 详情抽屉的「认证与连接」：
 * - 全空间凭据：所有者看到表单（按认证方式）与「断开」；OAuth 是「授权」；其他人看到「由工作空间所有者设置」；
 * - 每个人凭据：「连接我的账号」（表单或 OAuth）与「断开」；OAuth 的 Client Secret 属于集成本身，仍由所有者在全空间里填；
 * - OAuth 显示要在平台登记的回调地址（服务端给的 redirectUri，与发起授权时实际用的一致）。
 */
export function IntegrationCredentials({
  resource,
  connection,
  redirectUri,
  owner,
  onConnection,
  refresh,
}: {
  resource: Resource;
  connection: Connection | undefined;
  redirectUri: string | undefined;
  owner: boolean;
  onConnection: (c: Connection) => void;
  refresh: () => Promise<void>;
}) {
  const d = configOf(resource);
  const auth = d.auth?.type ?? "none";
  const scope: CredentialScope = d.credentialScope === "user" ? "user" : "workspace";
  const [busy, setBusy] = useState<string | null>(null);
  const [authUrl, setAuthUrl] = useState<string | null>(null);
  // 授权窗口完成后（落地页经同源频道通知）：连接状态由列表的批量刷新跟上，这里收起「没有看到？」的链接
  useOAuthDone(() => {
    if (!authUrl) return;
    setAuthUrl(null);
    toast.success(t("授权完成"));
  });
  const pill = connectionPill(connection);
  const state = connectionState(connection);

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try {
      await fn();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const save = async (formScope: CredentialScope, fields: CredentialField[], values: Partial<Record<CredentialField, string>>) => {
    let saved = false;
    await run(`save-${formScope}`, async () => {
      const c = await put<Connection>(`/integrations/${resource.id}/credentials`, { scope: formScope, credentials: credentialEnvelope(fields, values) });
      if (formScope === scope) onConnection(c);
      await refresh().catch(() => {});
      toast.success(formScope === "user" ? t("已连接你的账号") : t("凭据已保存"));
      saved = true;
    });
    return saved;
  };
  const disconnect = (formScope: CredentialScope) =>
    run(`clear-${formScope}`, async () => {
      const c = await del(`/integrations/${resource.id}/credentials?scope=${formScope}`);
      if (formScope === scope) onConnection(c as Connection);
      await refresh().catch(() => {});
      toast.success(formScope === "user" ? t("已断开你的账号") : t("已清除全空间凭据"));
    });
  const authorize = (formScope: CredentialScope) =>
    run(`oauth-${formScope}`, async () => {
      const url = await startOAuth(resource.id, formScope);
      if (url) {
        setAuthUrl(url);
        toast(t("授权页已在新窗口打开，完成后这里会自动刷新"));
      }
    });

  const wsFields = credentialFields(auth, scope, "workspace");
  const userFields = credentialFields(auth, scope, "user");
  const oauth = auth === "oauth2";
  // 全空间这一块：凭据是全空间的（认证方式不是 none），或者每个人 OAuth 需要的 Client Secret
  const showWorkspace = auth !== "none" && (scope === "workspace" || wsFields.length > 0);
  const callback = redirectUri ?? "";

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <StatusPill tone="neutral" icon={null}>
          {integrationTags(resource).authLabel}
        </StatusPill>
        <span className="text-caption text-ink-3">{auth === "none" ? t("不需要凭据") : scope === "user" ? t("每个人连接自己的账号，只给自己用") : t("全空间共用一份凭据")}</span>
        {pill && auth !== "none" && (
          <StatusPill tone={pill.tone} className="ml-auto">
            {pill.label}
          </StatusPill>
        )}
      </div>
      {state === "reauth" && <p className="m-0 rounded-md bg-warn-surface px-3 py-2 text-ui text-warn-fg">{t("授权已失效（刷新令牌没有成功），需要重新授权。")}</p>}

      {showWorkspace && (
        <section className={box} aria-label={t("全空间凭据")}>
          <div className="flex items-center gap-2">
            <h4 className="m-0 text-ui font-semibold text-ink">{scope === "user" ? t("OAuth 应用凭据（全空间）") : t("全空间凭据")}</h4>
            {resource.hasSecret && <span className="text-caption text-ink-3">{t("已保存")}</span>}
          </div>
          {!owner ? (
            <p className="m-0 text-caption text-ink-3">{t("由工作空间所有者设置。")}</p>
          ) : (
            <>
              {resource.hasSecret && wsFields.length > 0 && <p className="m-0 text-caption text-ink-3">{t("已保存的内容不会显示。重新填写会替换。")}</p>}
              {wsFields.length > 0 && (
                <CredentialForm
                  id={`int-ws-${resource.id}`}
                  fields={wsFields}
                  submitLabel={t("保存凭据")}
                  busy={busy === "save-workspace"}
                  onSubmit={(v) => save("workspace", wsFields, v)}
                />
              )}
              <div className="flex flex-wrap gap-2">
                {oauth && scope === "workspace" && (
                  <Button size="sm" variant={state === "connected" ? "secondary" : "primary"} disabled={!!busy} onClick={() => void authorize("workspace")}>
                    {busy === "oauth-workspace" && <Spinner label={t("处理中…")} className="size-3.5" />}
                    {state === "connected" ? t("重新授权") : t("授权")}
                  </Button>
                )}
                {resource.hasSecret && (
                  <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => void disconnect("workspace")}>
                    {busy === "clear-workspace" && <Spinner label={t("处理中…")} className="size-3.5" />}
                    {scope === "workspace" ? t("断开") : t("清除")}
                  </Button>
                )}
              </div>
            </>
          )}
        </section>
      )}

      {scope === "user" && auth !== "none" && (
        <section className={box} aria-label={t("我的账号")}>
          <h4 className="m-0 text-ui font-semibold text-ink">{t("我的账号")}</h4>
          {state === "connected" && <p className="m-0 text-caption text-ink-3">{t("已连接。运行和应用里以你的身份调用时用这份凭据。")}</p>}
          {oauth ? (
            <div>
              <Button size="sm" variant={state === "connected" ? "secondary" : "primary"} disabled={!!busy} onClick={() => void authorize("user")}>
                {busy === "oauth-user" && <Spinner label={t("处理中…")} className="size-3.5" />}
                {state === "connected" ? t("重新授权") : t("连接我的账号")}
              </Button>
            </div>
          ) : (
            <CredentialForm
              id={`int-user-${resource.id}`}
              fields={userFields}
              submitLabel={state === "connected" ? t("更新我的凭据") : t("连接我的账号")}
              busy={busy === "save-user"}
              onSubmit={(v) => save("user", userFields, v)}
            />
          )}
          {(state === "connected" || state === "reauth") && (
            <div>
              <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => void disconnect("user")}>
                {busy === "clear-user" && <Spinner label={t("处理中…")} className="size-3.5" />}
                {t("断开")}
              </Button>
            </div>
          )}
        </section>
      )}

      {authUrl && (
        <p className="m-0 text-caption text-ink-3">
          {t("授权页已在新窗口打开。没有看到？")}{" "}
          <a href={authUrl} target="_blank" rel="noopener noreferrer" className="text-accent-ink underline underline-offset-4">
            {t("打开授权页 ↗")}
          </a>
        </p>
      )}

      {oauth && callback && (
        <div className="flex flex-col gap-1">
          <p className="m-0 text-caption text-ink-3">{t("在平台的应用设置里登记这个回调地址：")}</p>
          <div className="flex items-center gap-1 rounded-md bg-surface-2 py-0.5 pr-1 pl-2.5">
            <code className="min-w-0 flex-1 truncate font-mono text-caption text-ink-2" title={callback}>
              {callback}
            </code>
            <CopyButton text={callback} />
          </div>
        </div>
      )}
    </div>
  );
}
