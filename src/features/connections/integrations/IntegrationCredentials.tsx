import { useState } from "react";
import { ChevronRight } from "lucide-react";
import { useConfirm } from "@/components/useConfirm";
import { toast } from "sonner";
import { api, del, put } from "@/api";
import type { Resource } from "../../../../shared/types";
import { CopyButton } from "@/components/CopyButton";
import { FormRow } from "@/components/FormRow";
import { StatusPill } from "@/components/StatusPill";
import { FormActions } from "@/components/FormActions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { integrationTags } from "@/features/agents/capabilities";
import { t } from "@/lib/i18n";
import { requestIntegrationSetup, startOAuth, useOAuthDone } from "./api";
import { openAuthWindow } from "./hosted";
import { OAuthSetupSteps } from "./IntegrationOAuthSetup";
import { templatePlatformOf } from "../../../../shared/platform-guides";
import {
  CREDENTIAL_HELP,
  CREDENTIAL_LABEL,
  PLAIN_FIELDS,
  canSaveCredentials,
  configOf,
  isClientCredentials,
  connectionPill,
  connectionState,
  credentialEnvelope,
  credentialFields,
  credentialUseLine,
  readOnlyHint,
  secretHeaderPatches,
  secretHeaderRows,
  type Connection,
  type CredentialField,
  type CredentialScope,
} from "./model";

/**
 * 一张凭据表单（全空间或每个人）：输入框都是密码框，保存后清空，已存的值永不回显（服务端也不返回）。
 */
function CredentialForm({
  id,
  name,
  fields,
  submitLabel,
  busy,
  onSubmit,
  hint,
}: {
  id: string;
  /** 集成名：输入框说明里写「在「X」后台…」 */
  name: string;
  fields: CredentialField[];
  /** 补在令牌 / 密钥说明后的一句（只读集成：只给读权限就够） */
  hint?: string | null;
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
        <FormRow key={f} id={`${id}-${f}`} label={CREDENTIAL_LABEL[f]()} help={hint && (f === "token" || f === "apiKey") ? `${CREDENTIAL_HELP[f](name)}${hint}` : CREDENTIAL_HELP[f](name)}>
          {(a11y) => (
            <Input
              {...a11y}
              type={PLAIN_FIELDS.includes(f) ? "text" : "password"}
              autoComplete={PLAIN_FIELDS.includes(f) ? "off" : "new-password"}
              spellCheck={false}
              value={values[f] ?? ""}
              onChange={(e) => setValues((v) => ({ ...v, [f]: e.target.value }))}
            />
          )}
        </FormRow>
      ))}
      <FormActions hint={!ok && !busy ? t("填写必填项后才能保存") : undefined}>
        <Button type="submit" size="sm" disabled={!ok}>
          {busy && <Spinner aria-hidden className="size-3.5" />}
          {busy ? t("保存中…") : submitLabel}
        </Button>
      </FormActions>
    </form>
  );
}

const box = "flex flex-col gap-3 rounded-lg border border-border-soft bg-surface p-3";

/**
 * 额外请求头（定义的 secretHeaders，例如 Google Ads 的 developer-token）：每次调用都会带上。
 * 每行是名字、必填 / 可选、已配置 / 未配置、说明；能填的人看到密码框（已存的值不回显），填了的可以清除。
 * 工作空间范围的头由所有者填；每个人凭据的集成里非共享的头每人填自己的。
 */
function SecretHeadersSection({
  resource,
  connection,
  owner,
  onConnection,
  refresh,
}: {
  resource: Resource;
  connection: Connection | undefined;
  owner: boolean;
  onConnection: (c: Connection) => void;
  refresh: () => Promise<void>;
}) {
  const rows = secretHeaderRows(resource, connection, owner);
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  if (!rows.length) return null;
  const patches = secretHeaderPatches(rows, values);
  const dirty = Object.keys(patches).length > 0;
  const anyEditable = rows.some((r) => r.editable);
  // 填齐后对话里按内置模板接入的集成会自动发布（autoPublished）；没发布时写明原因
  const auto = { published: false, note: "" };
  const put_ = async (scope: CredentialScope, headers: Record<string, string>) => {
    const { autoPublished, autoPublishNote, ...c } = await put<Connection & { autoPublished?: true; autoPublishNote?: string }>(`/integrations/${resource.id}/credentials/headers`, { scope, headers });
    if (autoPublished) auto.published = true;
    if (autoPublishNote) auto.note = autoPublishNote;
    onConnection(c);
  };
  const save = async () => {
    if (!dirty || busy) return;
    setBusy("save");
    try {
      for (const [scope, headers] of Object.entries(patches) as [CredentialScope, Record<string, string>][]) await put_(scope, headers);
      setValues({});
      await refresh().catch(() => {});
      toast.success(auto.published ? t("请求头已保存，试调用通过，已自动发布") : t("请求头已保存"));
      if (auto.note) toast.error(t("还没发布：{reason}", { reason: auto.note }));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const clearNow = async (name: string, scope: CredentialScope) => {
    setBusy(`clear-${name}`);
    try {
      await put_(scope, { [name]: "" });
      await refresh().catch(() => {});
      toast.success(t("已清除请求头「{name}」", { name }));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  // 工作空间的请求头影响所有人，清除前先确认（与「断开工作空间的连接」同一规则）；自己的直接清除
  const [confirmEl, ask] = useConfirm();
  const clear = (name: string, scope: CredentialScope) => {
    if (scope === "user") return void clearNow(name, scope);
    ask({
      title: t("清除请求头「{name}」？", { name }),
      description: t("清除后，经这个集成的调用都不会再带上它，必填的请求头清除后所有成员的调用都会失败，直到重新填写。"),
      confirmLabel: t("清除"),
      errorPrefix: t("清除失败："),
      onConfirm: () => clearNow(name, scope),
    });
  };
  return (
    <section className={box} aria-labelledby={`int-headers-${resource.id}`}>
      <div className="flex flex-col gap-1">
        <h4 id={`int-headers-${resource.id}`} className="m-0 text-ui font-semibold text-ink">
          {t("额外请求头")}
        </h4>
        <p className="m-0 text-caption text-ink-3">{t("每次调用都会带上。必填的没填齐时，这个集成算「未连接」、用不了。已保存的值不会显示，重新填写会替换。")}</p>
      </div>
      {/* form-submit: only-if anyEditable — 没有能改的请求头时没有保存，回车也不该提交 */}
      <form
        noValidate
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        {rows.map((row) => {
          const id = `int-hdr-${resource.id}-${row.name}`;
          const status = (
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <code className="min-w-0 break-all font-mono text-ui text-ink">{row.name}</code>
              <span className="text-caption text-ink-3">{row.required ? t("必填") : t("可选")}</span>
              {row.configured !== undefined && (
                <StatusPill tone={row.configured ? "ok" : "neutral"} className="ml-auto">
                  {row.configured ? t("已配置") : t("未配置")}
                </StatusPill>
              )}
            </div>
          );
          const help = [row.description, !row.editable ? (row.scope === "workspace" ? t("由工作空间所有者设置。") : "") : row.scope === "workspace" && resourceScope(resource) === "user" ? t("所有人共用这一个值。") : ""]
            .filter(Boolean)
            .join(" ");
          if (!row.editable)
            return (
              <div key={row.name} className="flex flex-col gap-1">
                {status}
                {help && <p className="m-0 text-caption text-ink-3">{help}</p>}
              </div>
            );
          return (
            <div key={row.name} className="flex flex-col gap-1.5">
              <FormRow id={id} label={status} help={help || undefined}>
                {(a11y) => (
                  <Input
                    {...a11y}
                    type="password"
                    autoComplete="new-password"
                    spellCheck={false}
                    value={values[row.name] ?? ""}
                    onChange={(e) => setValues((v) => ({ ...v, [row.name]: e.target.value }))}
                  />
                )}
              </FormRow>
              {row.configured && (
                <div>
                  <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => void clear(row.name, row.scope)}>
                    {busy === `clear-${row.name}` && <Spinner aria-hidden className="size-3.5" />}
                    {busy === `clear-${row.name}` ? t("处理中…") : t("清除")}
                  </Button>
                </div>
              )}
            </div>
          );
        })}
        {anyEditable && (
          <FormActions hint={!dirty ? t("填写后才能保存") : undefined}>
            <Button type="submit" size="sm" disabled={!dirty || !!busy}>
              {busy === "save" && <Spinner aria-hidden className="size-3.5" />}
              {busy === "save" ? t("保存中…") : t("保存请求头")}
            </Button>
          </FormActions>
        )}
      </form>
      {confirmEl}
    </section>
  );
}

const resourceScope = (r: Resource): CredentialScope => (configOf(r).credentialScope === "user" ? "user" : "workspace");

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
  canEditDefinition,
  onConnection,
  refresh,
}: {
  resource: Resource;
  connection: Connection | undefined;
  redirectUri: string | undefined;
  owner: boolean;
  /** 能改集成定义（对它有编辑权限、角色是编辑者以上）：Shopify 店铺地址要它（成员看到表单再被拒，代码复核 Minor） */
  canEditDefinition?: boolean;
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
  const pill = connectionPill(connection, resource);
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
      const c = await put<Connection & { autoPublished?: true; autoPublishNote?: string }>(`/integrations/${resource.id}/credentials`, { scope: formScope, credentials: credentialEnvelope(fields, values) });
      const { autoPublished, autoPublishNote, ...conn } = c;
      if (formScope === scope) onConnection(conn);
      await refresh().catch(() => {});
      // 对话里按标准接入的只读集成：试调用通过就自动发布了（不用再点「发布」）；没通过时写明原因
      if (autoPublished) toast.success(t("凭据已保存，试调用通过，已自动发布"));
      else {
        toast.success(formScope === "user" ? t("已连接你的账号") : t("凭据已保存"));
        if (autoPublishNote) toast.error(t("还没发布：{reason}", { reason: autoPublishNote }));
      }
      saved = true;
    });
    return saved;
  };
  const clear = async (formScope: CredentialScope) => {
    const c = await del(`/integrations/${resource.id}/credentials?scope=${formScope}`);
    if (formScope === scope) onConnection(c as Connection);
    await refresh().catch(() => {});
    toast.success(formScope === "user" ? t("已断开你的账号") : t("工作空间凭据已清除"));
  };
  // 断开工作空间的连接影响所有人，先确认（设计走查 D-08）；断开自己的账号只影响自己，直接执行
  const [confirmEl, ask] = useConfirm();
  const disconnect = async (formScope: CredentialScope) => {
    if (formScope === "user") return run("clear-user", () => clear("user"));
    // 托管（Kumi 的平台应用）：Kumi 这边的授权删掉；要在平台那边彻底撤销，写明去哪（不替用户去撤销：Google 的撤销会连带同一个账号在别的工作空间的连接）
    const revoke = connection?.hosted ? (templatePlatformOf(d as never) === "shopify" ? t("要彻底撤销，在 Shopify 后台的应用列表里卸载 Kumi。") : t("要彻底撤销，到 Google 账号「安全 → 第三方应用」里移除 Kumi。")) : "";
    ask({
      title: connection?.hosted ? t("断开「{name}」？", { name: resource.name }) : t("断开工作空间的连接？"),
      description: connection?.hosted
        ? [t("断开后，工作空间里所有人都问不到「{name}」的数，直到所有者重新授权。", { name: resource.name }), revoke].join("")
        : t("断开后，所有成员经这个集成的调用都会失败，直到所有者重新填写凭据或授权。"),
      confirmLabel: t("断开"),
      errorPrefix: t("断开失败："),
      onConfirm: () => clear("workspace"),
    });
  };
  const authorize = (formScope: CredentialScope) =>
    run(`oauth-${formScope}`, async () => {
      // 托管授权：点击的那一刻先开窗口（授权地址回来再跳过去，不会被当成弹窗拦下）
      const url = await startOAuth(resource.id, formScope, connection?.hosted ? openAuthWindow() : undefined);
      if (url) {
        setAuthUrl(url);
        toast(t("授权页已在新窗口打开，完成后这里会自动刷新"));
      }
    });

  // OAuth 应用登记（K-02 第 2 步）：Client ID 写进定义（不是密钥），Client Secret 进工作空间凭据。
  // 客户端凭据：服务端保存后立即换一次访问令牌；令牌地址拒绝时报错，但 Client ID / Secret 已经存下，重新取连接状态显示「请检查后重新填写」
  const clientCredentials = isClientCredentials(resource);
  const saveApp = async (v: { clientId: string; clientSecret: string }) => {
    let saved = false;
    await run("oauth-app", async () => {
      try {
        const c = await put<Connection & { autoPublished?: true; autoPublishNote?: string }>(`/integrations/${resource.id}/oauth-app`, { clientId: v.clientId, ...(v.clientSecret ? { clientSecret: v.clientSecret } : {}) });
        const { redirectUri: _uri, autoPublished, autoPublishNote, ...rest } = c;
        onConnection(rest);
        toast.success(autoPublished ? t("已连接，试调用通过，已自动发布") : clientCredentials ? (c.connected ? t("已连接") : t("Client ID 已保存")) : t("OAuth 应用已登记"));
        if (autoPublishNote) toast.error(t("还没发布：{reason}", { reason: autoPublishNote }));
        saved = true;
      } catch (e) {
        if (clientCredentials) {
          const c = await api<Connection>(`/integrations/${resource.id}/connection`).catch(() => null);
          if (c) onConnection(c);
        }
        throw e;
      } finally {
        await refresh().catch(() => {});
      }
    });
    return saved;
  };
  const requestSetup = () => run("request", () => requestIntegrationSetup(resource.id));
  // 改回用 Kumi 的平台应用（托管）：自带的 Client ID 与 Secret、已有的授权都会清掉，要重新授权——先确认
  const useHosted = () =>
    ask({
      title: t("改回用 Kumi 的应用？"),
      description: t("你们自己的 Client ID、Client Secret 和现在的授权会清掉，之后由所有者用 Kumi 的应用重新授权一次。"),
      confirmLabel: t("改回"),
      errorPrefix: t("没能改回："),
      onConfirm: () =>
        run("use-hosted", async () => {
          const c = (await del(`/integrations/${resource.id}/oauth-app`)) as Connection;
          onConnection(c);
          await refresh().catch(() => {});
          toast.success(t("已改回用 Kumi 的应用，请重新授权"));
        }),
    });

  const hasHeaders = (d.secretHeaders?.length ?? 0) > 0;
  // 我的主凭据填了没有（声明了额外请求头时 connected 还要求请求头填齐，这里只看主凭据）
  const mineConnected = connection ? !!(connection.authorized ?? connection.connected) && !connection.needsReauth : false;
  const headersBlock = <SecretHeadersSection resource={resource} connection={connection} owner={owner} onConnection={onConnection} refresh={refresh} />;
  // 托管（Kumi 的平台应用）：剩下的请求头只有经理账号代管才要（login-customer-id），收进折叠的「高级」，不让每个人都先读一遍请求头
  const headersSection =
    connection?.hosted && secretHeaderRows(resource, connection, owner).length > 0 ? (
      <details data-hosted-headers className="group rounded-lg border border-border-soft px-3 py-2">
        <summary className="relative hit-area flex cursor-pointer list-none items-center gap-1.5 rounded-xs text-caption text-ink-2 outline-none focus-visible:shadow-focus [&::-webkit-details-marker]:hidden">
          <ChevronRight aria-hidden className="size-3.5 shrink-0 text-ink-3 transition-transform duration-fast group-open:rotate-90 motion-reduce:transition-none" />
          {t("高级：通过经理账号（MCC）访问")}
        </summary>
        <div className="mt-2">{headersBlock}</div>
      </details>
    ) : (
      headersBlock
    );
  const wsFields = credentialFields(auth, scope, "workspace");
  const userFields = credentialFields(auth, scope, "user");
  const oauth = auth === "oauth2";
  const showWorkspace = auth !== "none" && scope === "workspace";
  const callback = redirectUri ?? "";

  const header = (
    <div className="flex flex-wrap items-center gap-2">
      <StatusPill tone="neutral" icon={null}>
        {connection?.hosted ? "OAuth 2.0" : integrationTags(resource).authLabel}
      </StatusPill>
      <span className="text-caption text-ink-3">
        {auth === "none" && !hasHeaders ? t("不需要凭据") : scope === "user" ? t("每个人连接自己的账号，只给自己用") : t("整个工作空间共用一份凭据")}
      </span>
      {pill && (auth !== "none" || hasHeaders) && (
        <StatusPill tone={pill.tone} className="ml-auto">
          {pill.label}
        </StatusPill>
      )}
    </div>
  );
  // 主认证齐了、必填请求头没填齐：状态是「未连接」，写明差的是哪几个（设置清晰度走查 C-03）
  const missingHeaders = connection?.authorized && !connection.connected ? (d.secretHeaders ?? []).filter((h) => h.required && !connection.headers?.[h.name]).map((h) => h.name) : [];
  const headersGap = missingHeaders.length > 0 && (
    <p className="m-0 rounded-md bg-warn-bg px-3 py-2 text-caption text-warn-fg">{t("还差必填的请求头：{names}。填好之后才算连接完成。", { names: missingHeaders.join("、") })}</p>
  );
  const authHint = authUrl && (
    <p className="m-0 text-caption text-ink-3">
      {t("授权页已在新窗口打开。没有看到？")}{" "}
      <a href={authUrl} target="_blank" rel="noopener noreferrer" className="text-accent-ink underline underline-offset-4">
        {t("打开授权页 ↗")}
      </a>
    </p>
  );
  // OAuth：分步设置（K-02）
  if (oauth)
    return (
      <div className="flex flex-col gap-3">
        {header}
        <OAuthSetupSteps
          resource={resource}
          connection={connection}
          redirectUri={callback || undefined}
          owner={owner}
          busy={busy}
          onSaveApp={saveApp}
          onAuthorize={(s) => void authorize(s)}
          onDisconnect={(s) => void disconnect(s)}
          onRequestSetup={() => void requestSetup()}
          onUseHosted={useHosted}
          onChanged={refresh}
          canEdit={canEditDefinition ?? (resource.permission === "edit" || resource.permission === "manage")}
        />
        {authHint}
        {headersGap}
        {headersSection}
        {confirmEl}
      </div>
    );

  // AWS SigV4：区域与服务名写在定义里（不是密钥），表单上方显示出来，填的人知道这组 Access Key 要能用在哪里
  const awsInfo = auth === "aws_sigv4" && d.auth?.aws && (
    <p className="m-0 text-caption text-ink-3">
      {t("这个平台用 AWS 访问密钥验证身份（区域 {region}，服务 {service}）。请填一组有这个服务权限的访问密钥。", { region: d.auth.aws.region, service: d.auth.aws.service })}
    </p>
  );
  // 其余认证方式（API Key、Bearer、Basic、AWS SigV4）：全空间凭据由所有者填；每个人凭据各自填
  return (
    <div className="flex flex-col gap-3">
      {header}
      {showWorkspace && scope === "workspace" && (
        <section className={box} aria-label={t("工作空间凭据")}>
          <div className="flex items-center gap-2">
            <h4 className="m-0 text-ui font-semibold text-ink">{t("工作空间凭据")}</h4>
            {resource.hasSecret && <span className="text-caption text-ink-3">{t("已保存")}</span>}
          </div>
          {/* 后果写在这一块里（标题行放不下）：所有人的 Agent 都以这个账号读写（设置清晰度走查 C-08） */}
          <p className="m-0 text-caption text-ink-3">{credentialUseLine(d.actions ?? [])}</p>
          {!owner ? (
            // 只有所有者能填工作空间凭据：写清楚，并给「通知所有者」（与 OAuth 的设置步骤同一个入口，K-02）
            <p className="m-0 flex flex-wrap items-center gap-2 text-caption text-ink-3">
              {resource.hasSecret ? t("工作空间凭据只能由所有者填写。") : t("还没有填。工作空间凭据只能由所有者填写，填好之前这个集成用不了。")}
              {!resource.hasSecret && (
                <Button size="sm" variant="link" disabled={!!busy} onClick={() => void requestSetup()}>
                  {t("通知所有者")}
                </Button>
              )}
            </p>
          ) : (
            <>
              {awsInfo}
              {resource.hasSecret && wsFields.length > 0 && <p className="m-0 text-caption text-ink-3">{t("已保存的内容不会显示。重新填写会替换。")}</p>}
              {wsFields.length > 0 && (
                <CredentialForm
                  id={`int-ws-${resource.id}`}
                  name={resource.name}
                  hint={readOnlyHint(d.actions ?? [])}
                  fields={wsFields}
                  submitLabel={t("保存凭据")}
                  busy={busy === "save-workspace"}
                  onSubmit={(v) => save("workspace", wsFields, v)}
                />
              )}
              {resource.hasSecret && (
                <div>
                  <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => void disconnect("workspace")}>
                    {busy === "clear-workspace" && <Spinner aria-hidden className="size-3.5" />}
                    {busy === "clear-workspace" ? t("处理中…") : t("断开")}
                  </Button>
                </div>
              )}
            </>
          )}
        </section>
      )}

      {scope === "user" && auth !== "none" && (
        <section className={box} aria-label={t("我的账号")}>
          <h4 className="m-0 text-ui font-semibold text-ink">{t("我的账号")}</h4>
          {awsInfo}
          {mineConnected && <p className="m-0 text-caption text-ink-3">{t("已连接。Kumi 和应用以你的身份调用时会用这个账号。")}</p>}
          <CredentialForm
            id={`int-user-${resource.id}`}
            name={resource.name}
            hint={readOnlyHint(d.actions ?? [])}
            fields={userFields}
            submitLabel={mineConnected ? t("更新我的凭据") : t("连接我的账号")}
            busy={busy === "save-user"}
            onSubmit={(v) => save("user", userFields, v)}
          />
          {(mineConnected || state === "reauth") && (
            <div>
              <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => void disconnect("user")}>
                {busy === "clear-user" && <Spinner aria-hidden className="size-3.5" />}
                {busy === "clear-user" ? t("处理中…") : t("断开")}
              </Button>
            </div>
          )}
        </section>
      )}
      {headersGap}
      {headersSection}
      {confirmEl}
    </div>
  );
}
