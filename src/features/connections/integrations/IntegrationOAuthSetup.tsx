import { useState, type ReactNode } from "react";
import { ArrowUpRight, Check, ChevronRight } from "lucide-react";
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
import { put } from "@/api";
import { SHOPIFY_PLACEHOLDER_SHOP, shopifyShopOf } from "../../../../shared/connect-first";
import { normalizeShop } from "../../../../shared/shopify-shop";
import { platformGuide, templatePlatformOf } from "../../../../shared/platform-guides";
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
  /** 定义改了（Shopify 填了店铺地址）之后重新取集成 */
  onChanged?: () => Promise<void>;
  /** 能改这个集成的定义（编辑者以上）：Shopify 店铺地址要它；不给时按 owner */
  canEdit?: boolean;
  /** 改回用 Kumi 的平台应用（托管）：自带凭据、托管可用时给所有者 */
  onUseHosted?: () => void;
};

/** 第 2 步的 Client ID / Client Secret 表单（授权码与客户端凭据共用）；secretRequired：客户端凭据必须有 Secret */
function AppCredentialsForm({ resource, busy, saved, secretRequired, requireSecret = secretRequired, onSaveApp }: { resource: Resource; busy: string | null; saved: boolean; secretRequired: boolean; /** 授权码模式也必须有 Secret（内置模板的 Google「Web 应用」客户端，设计复核 I6）；只影响校验与说明 */ requireSecret?: boolean; onSaveApp: SetupProps["onSaveApp"] }) {
  const oauth = configOf(resource).auth?.oauth;
  const [clientId, setClientId] = useState(oauth?.clientId ?? "");
  const [clientSecret, setClientSecret] = useState("");
  const changed = clientId.trim() !== (oauth?.clientId ?? "");
  const hasSecret = !!clientSecret.trim() || (resource.hasSecret && !changed);
  const canSave = !!clientId.trim() && (changed || !!clientSecret.trim()) && (!requireSecret || hasSecret) && busy === null;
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
        help={resource.hasSecret ? t("已保存，留空则不变。") : requireSecret ? t("平台给的 Client Secret，与 Client ID 在同一个页面。") : t("平台给了 Client Secret 就填上；平台说明不需要（公开客户端）时可以留空。")}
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

/** 店铺地址的错误说法（与服务端 PUT /integrations/:id/shop 同一套判断） */
const shopError = (v: string): string | null => {
  const n = normalizeShop(v);
  if (!("error" in n)) return null;
  return n.error === "custom_domain" ? t("要填 myshopify.com 地址（在 Shopify 后台「Shopify 设置 → 域名」里能看到），不是店铺的自定义域名") : t("店铺地址写成 你的店铺.myshopify.com，或者直接粘贴 Shopify 后台的网址");
};

/**
 * Shopify 内置模板的第 1 步：店铺地址（C 成熟连接）。占位店铺时是当前步骤；填过的显示 xxx.myshopify.com，能改（改了要重新填 Client Secret）。
 * 能改集成的人（编辑者以上）才有输入框，其余人只看
 */
function ShopStep({ resource, canEdit, onChanged }: { resource: Resource; canEdit: boolean; onChanged?: () => Promise<void> }) {
  const current = shopifyShopOf(configOf(resource).baseUrl);
  const placeholder = current === SHOPIFY_PLACEHOLDER_SHOP;
  const [value, setValue] = useState(placeholder ? "" : `${current}.myshopify.com`);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(placeholder);
  const id = `int-shop-${resource.id}`;
  return (
    <Step n={1} title={t("店铺地址")} done={!placeholder} active={placeholder}>
      {!editing ? (
        <div className="flex flex-wrap items-center gap-2">
          <code className="font-mono text-caption text-ink-2" data-shopify-shop>
            {current}.myshopify.com
          </code>
          {canEdit && (
            <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
              {t("修改")}
            </Button>
          )}
        </div>
      ) : canEdit ? (
        <form
          noValidate
          className="flex flex-col gap-3"
          onSubmit={async (e) => {
            e.preventDefault();
            const bad = shopError(value);
            setError(bad);
            if (bad || busy) return;
            setBusy(true);
            try {
              await put(`/integrations/${resource.id}/shop`, { shop: value });
              await onChanged?.();
              setEditing(false);
            } catch (err) {
              setError((err as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          <FormRow
            id={id}
            label={<span className="sr-only">{t("店铺地址")}</span>}
            error={error}
            help={placeholder ? t("后台网址里的店铺名，或 xxx.myshopify.com；直接粘贴 Shopify 后台的网址也行。") : t("换店铺后要重新填 Client Secret。")}
          >
            {(a11y) => <Input {...a11y} value={value} spellCheck={false} autoComplete="off" placeholder="your-store.myshopify.com" className="font-mono" onChange={(e) => setValue(e.target.value)} />}
          </FormRow>
          <FormActions>
            {!placeholder && (
              <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setEditing(false)}>
                {t("取消")}
              </Button>
            )}
            <Button type="submit" size="sm" disabled={!value.trim() || busy}>
              {busy && <Spinner aria-hidden className="size-3.5" />}
              {busy ? t("保存中…") : t("保存")}
            </Button>
          </FormActions>
        </form>
      ) : (
        <p className="m-0 text-caption text-ink-2">{t("请编辑者或所有者填写店铺地址。")}</p>
      )}
    </Step>
  );
}

/**
 * OAuth 2.0 客户端凭据（client_credentials）的分步设置：① 在平台创建应用（配好权限、装到自己的账号或店铺，附平台文档；没有回调地址）
 * → ② 所有者填 Client ID 与 Client Secret，保存时服务端立即换一次访问令牌（之后自动获取、过期前续期）。没有「授权」这一步。
 */
function ClientCredentialsSteps({ resource, connection, owner, busy, onSaveApp, onDisconnect, onRequestSetup, onChanged, canEdit = owner }: SetupProps) {
  const d = configOf(resource);
  const oauth = d.auth?.oauth;
  const steps = clientCredentialsSteps(resource, connection);
  const docs = safeExternalUrl(d.docsUrl);
  // Shopify 内置模板：先填店铺地址（第 1 步），没填之前后面的表单不出现
  const shop = shopifyShopOf(d.baseUrl) && shopifyShopOf(oauth?.tokenUrl) === shopifyShopOf(d.baseUrl) ? shopifyShopOf(d.baseUrl) : null;
  const needShop = shop === SHOPIFY_PLACEHOLDER_SHOP;
  const k = shop ? 1 : 0;
  // 内置模板：平台那边的步骤写在上面的「在 X 上要做的事」，这里不再重复一遍通用说明
  const guide = platformGuide(templatePlatformOf(d as never));
  return (
    <ol className="m-0 flex list-none flex-col gap-2 p-0" aria-label={t("OAuth 设置步骤")}>
      {shop && <ShopStep resource={resource} canEdit={canEdit} onChanged={onChanged} />}
      <Step n={1 + k} title={t("在平台创建应用")} done={steps.app} active={!needShop && !guide && steps.current === "app"}>
        <p className="m-0 text-caption text-ink-2">
          {guide
            ? t("按上面「在 {platform} 上要做的事」做完，平台会给出 Client ID 和 Client Secret，填到第 {n} 步。不需要回调地址。", { platform: guide.label, n: 2 + k })
            : t("这一步在「{name}」的开发者后台完成（通常要平台管理员）：新建一个应用，勾选需要的权限，安装到你自己的账号或店铺。完成后平台会给出 Client ID 和 Client Secret，填到第 2 步。不需要回调地址。", { name: resource.name })}
        </p>
        {docs && (
          <a href={docs} target="_blank" rel="noopener noreferrer" className="relative hit-area inline-flex w-fit items-center gap-0.5 text-caption text-accent-ink underline underline-offset-4">
            {t("平台文档")}
            <ArrowUpRight className="size-3" />
          </a>
        )}
        {!!oauth?.scopes?.length && <CopyLine label={t("需要勾选的权限（平台里叫 scope，可以整段复制）")} value={oauth.scopes.join(" ")} />}
      </Step>

      <Step n={2 + k} title={t("填写 Client ID 与 Client Secret")} done={steps.credentials} active={!needShop && steps.current !== null}>
        <p className="m-0 text-caption text-ink-2">{t("保存后 Kumi 用它们自动获取访问令牌，过期前自动续期，不用再手动换。整个工作空间共用。")}</p>
        {needShop ? (
          <p className="m-0 text-caption text-ink-3">{t("先在第 1 步填店铺地址。")}</p>
        ) : (
          <>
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
          </>
        )}
      </Step>
    </ol>
  );
}

export function OAuthSetupSteps(p: SetupProps) {
  if (p.connection?.hosted) return <HostedSteps {...p} />;
  const steps = isClientCredentials(p.resource) ? <ClientCredentialsSteps {...p} /> : <AuthorizationCodeSteps {...p} />;
  if (!(p.connection?.hostedAvailable && p.owner && p.onUseHosted)) return steps;
  // 自带凭据、这个部署有 Kumi 的应用：顶上一行告诉所有者可以不用自己建，一键改回
  const platform = templatePlatformOf(configOf(p.resource) as never) === "shopify" ? "Shopify" : "Google";
  return (
    <div className="flex flex-col gap-2">
      <div data-hosted-available className="flex flex-wrap items-center gap-2 rounded-lg border border-border-soft bg-surface-2 px-3 py-2">
        <p className="m-0 min-w-48 flex-1 text-caption text-ink-2">{t("现在用的是你们自己的 OAuth 应用。Kumi 有现成的 {platform} 应用，不用自己建。", { platform })}</p>
        <Button size="sm" variant="secondary" disabled={p.busy !== null} onClick={p.onUseHosted}>
          {p.busy === "use-hosted" && <Spinner aria-hidden className="size-3.5" />}
          {t("改回用 Kumi 的应用")}
        </Button>
      </div>
      {steps}
    </div>
  );
}

/**
 * 用 Kumi 的平台应用授权（托管，docs/superpowers/specs/2026-10-27-ho-design.md §4）：不用建 OAuth 客户端、不用填 Client ID / Secret。
 * Google：一步「授权」；Shopify：① 店铺地址 ② 在 Shopify 安装。所有者做（整个工作空间共用）；其他人看到「由所有者授权」并能通知所有者。
 * 下面折叠一节「改用自己的 OAuth 应用」（企业用自己的 Google Cloud 项目 / Shopify 应用）：填了 Client ID 就改用自带凭据。
 */
function HostedSteps({ resource, connection, redirectUri, owner, busy, onSaveApp, onAuthorize, onDisconnect, onRequestSetup, onChanged, canEdit = owner }: SetupProps) {
  const d = configOf(resource);
  const p = templatePlatformOf(d as never);
  const shopify = p === "shopify";
  const shop = shopify ? shopifyShopOf(d.baseUrl) : null;
  const needShop = shop === SHOPIFY_PLACEHOLDER_SHOP;
  const connected = !!(connection?.authorized ?? connection?.connected);
  const reauth = !!connection?.needsReauth;
  const k = shop ? 1 : 0;
  const action = reauth ? (shopify ? t("重新安装") : t("重新授权")) : connected ? (shopify ? t("重新安装") : t("重新授权")) : shopify ? t("在 Shopify 安装") : t("授权 {platform}", { platform: p === "ga4" ? "GA4" : "Google Ads" });
  return (
    <div className="flex flex-col gap-2" data-hosted-setup>
      <p className="m-0 text-caption text-ink-2">{t("用 Kumi 的 {platform} 应用授权：不用建 OAuth 客户端，也不用填 Client ID 与 Client Secret。Kumi 只读。", { platform: shopify ? "Shopify" : "Google" })}</p>
      <ol className="m-0 flex list-none flex-col gap-2 p-0" aria-label={t("授权步骤")}>
        {shop && <ShopStep resource={resource} canEdit={canEdit} onChanged={onChanged} />}
        <Step n={1 + k} title={shopify ? t("在 Shopify 安装 Kumi") : t("授权")} done={connected && !reauth} active={!needShop && (!connected || reauth)}>
          <p className="m-0 text-caption text-ink-2">
            {shopify
              ? t("在 Shopify 的安装页上点「安装」，回来就接好了。整个工作空间共用这家店的授权。")
              : p === "ga4"
                ? t("用在 GA4 媒体资源上至少是「查看者」的 Google 账号登录，点「允许」，回来就接好了。工作空间所有者授权一次，所有人共用。")
                : t("用能看到广告账户的 Google 账号登录，点「允许」，回来就接好了。工作空间所有者授权一次，所有人共用。")}
          </p>
          {reauth && <p className="m-0 rounded-md bg-warn-surface px-3 py-2 text-ui text-warn-fg">{shopify ? t("这家店上 Kumi 的授权失效了（店铺卸载了 Kumi，或很久没用过期了）：重新安装后就能接着问数。") : t("授权已失效，请重新授权。")}</p>}
          {needShop ? (
            <p className="m-0 text-caption text-ink-3">{t("先在第 1 步填店铺地址。")}</p>
          ) : !owner ? (
            connected ? (
              <p className="m-0 text-caption text-ink-3">{t("已由工作空间所有者授权。")}</p>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <p className="m-0 flex-1 text-caption text-ink-2">{t("由工作空间所有者授权：所有者点一下「允许」就好，不用建任何应用。")}</p>
                <Button size="sm" variant="secondary" disabled={busy !== null} onClick={onRequestSetup}>
                  {busy === "request" && <Spinner aria-hidden className="size-3.5" />}
                  {busy === "request" ? t("处理中…") : t("通知所有者")}
                </Button>
              </div>
            )
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant={connected && !reauth ? "secondary" : "primary"} disabled={busy !== null} onClick={() => onAuthorize("workspace")} data-hosted-authorize>
                {busy === "oauth-workspace" && <Spinner label={t("处理中…")} className="size-3.5" />}
                {action}
              </Button>
              {(connected || reauth) && (
                <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => onDisconnect("workspace")}>
                  {busy === "clear-workspace" && <Spinner label={t("处理中…")} className="size-3.5" />}
                  {t("断开")}
                </Button>
              )}
            </div>
          )}
        </Step>
      </ol>
      {owner && !needShop && (
        <details data-hosted-own className="group rounded-lg border border-border-soft px-3 py-2">
          <summary className="relative hit-area flex cursor-pointer list-none items-center gap-1.5 rounded-xs text-caption text-ink-2 outline-none focus-visible:shadow-focus [&::-webkit-details-marker]:hidden">
            <ChevronRight aria-hidden className="size-3.5 shrink-0 text-ink-3 transition-transform duration-fast group-open:rotate-90 motion-reduce:transition-none" />
            {t("改用自己的 OAuth 应用")}
          </summary>
          <div className="mt-2 flex flex-col gap-3 pl-5">
            <p className="m-0 text-caption text-ink-3">
              {shopify
                ? t("企业要用自己的 Shopify 应用时用这个：在 Shopify 开发者后台建一个只读应用（read_orders、read_customers、read_products、read_inventory），装到这家店，把 Client ID 与 Client Secret 填到下面。改用后 Kumi 应用的授权会清掉。")
                : t("企业要用自己的 Google Cloud 项目时用这个：在项目里建「Web 应用」OAuth 客户端，把下面的回调地址填进去，再把 Client ID 与 Client Secret 填到下面。改用后要重新授权。")}
            </p>
            {!shopify && redirectUri && <CopyLine label={t("回调地址")} value={redirectUri} />}
            <AppCredentialsForm resource={resource} busy={busy} saved={false} secretRequired={shopify} requireSecret onSaveApp={onSaveApp} />
          </div>
        </details>
      )}
    </div>
  );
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
  const guide = platformGuide(templatePlatformOf(d as never));
  // 授权本身做没做（额外请求头没填完时 connected 是 false，但授权已经有了）
  const connected = !!(connection?.authorized ?? connection?.connected);

  return (
    <ol className="m-0 flex list-none flex-col gap-2 p-0" aria-label={t("OAuth 设置步骤")}>
      <Step n={1} title={t("在平台创建 OAuth 应用")} done={steps.app} active={!guide && steps.current === "app"}>
        <p className="m-0 text-caption text-ink-2">{guide ? t("按上面「在 {platform} 上要做的事」做；要复制的回调地址和权限在下面。完成后把 Client ID 和 Client Secret 填到第 2 步。", { platform: guide.label }) : t("这一步在「{name}」的开发者后台完成（通常要平台管理员）：新建一个应用，把下面的「回调地址」原样粘贴进去，勾选下面列出的权限。完成后平台会给出 Client ID 和 Client Secret，填到第 2 步。", { name: resource.name })}</p>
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
          <AppCredentialsForm resource={resource} busy={busy} saved={steps.credentials} secretRequired={false} requireSecret={!!guide} onSaveApp={onSaveApp} />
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
