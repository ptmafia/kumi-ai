import { Checkbox } from "@/components/ui/checkbox";
import { mcpAppsAvailable } from "@/features/ui-host/platform";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Pick } from "@/components/Field";
import { FormRow, SwitchRow } from "@/components/FormRow";
import { readOnlyGuard } from "@/components/readOnly";
import {
  BUILTIN_LABEL,
  METHODS,
  withAuth,
  withBuiltin,
  withClearSecret,
  withType,
  type AuthMode,
  type BuiltinId,
  type ConnErrors,
  type ConnectionDraft,
} from "./form";
import type { ConnKind, McpAuthState } from "./model";
import { t } from "@/lib/i18n";

const AUTH_HELP: Record<AuthMode, string> = {
  bearer: t("把令牌填在下方密钥栏，每次请求作为 Bearer 发送。"),
  oauth: t("保存后在列表里点「授权」完成 OAuth，凭据会加密保存并自动续期。"),
  none: t("不发送任何认证信息。"),
};
/** 已授权时不再提"重新授权换账号"：服务端有 refresh_token 时直接刷新，不会再打开授权页（F4）。 */
const AUTHORIZED_NOTE = t("已完成 OAuth 授权，凭据已加密保存，会自动续期。");
const OAUTH_NOTE: Record<Exclude<McpAuthState, "none">, string> = {
  pending: t("保存后回到列表点「授权」，在浏览器里完成一次授权即可，不需要手填令牌；授权完成后再做连接测试。"),
  unconfirmed: t("授权可能还没完成：保存后在列表里点「连接测试」确认；不成功就在 ⋯ 里点「重新授权」。"),
  authorized: AUTHORIZED_NOTE,
};
/** 只读（非所有者）时的说法：只陈述状态、谁来处理，不写"点「…」"这类他们做不了的操作（F3，与 McpToolsPanel 只读空状态一致）。 */
const AUTH_HELP_READONLY: Record<AuthMode, string> = {
  bearer: t("每次请求用已保存的令牌作为 Bearer 发送。"),
  oauth: t("用 OAuth 授权，凭据加密保存并自动续期。"),
  none: t("不发送任何认证信息。"),
};
const OAUTH_NOTE_READONLY: Record<Exclude<McpAuthState, "none">, string> = {
  pending: t("还没有完成 OAuth 授权。所有者完成授权后，Agent 才能调用这个服务。"),
  unconfirmed: t("授权可能还没完成，所有者做过连接测试后才能确认。"),
  authorized: AUTHORIZED_NOTE,
};
const code = "font-mono text-caption";

/**
 * 工具 / MCP 表单的字段（spec §10.4，字段与文案沿用旧 ConnectionForm）。只负责显示和改 draft，不发请求。
 * 查看者：输入框 readOnly、开关和下拉用 readOnlyGuard，外观不变（spec §14.1 规则 3）。
 */
export function ConnectionFields({
  kind,
  draft: d,
  errors,
  onChange,
  readOnly,
  hasSecret,
  authState,
  authSwitchNote = null,
}: {
  kind: ConnKind;
  draft: ConnectionDraft;
  errors: ConnErrors;
  onChange: (next: ConnectionDraft) => void;
  readOnly: boolean;
  /** 保存后仍会沿用的已存密钥（由 form.ts 的 savedSecretAfterSave 按服务端规则算出，不是简单的 resource.hasSecret） */
  hasSecret: boolean;
  authState: McpAuthState;
  /** 切换认证方式会让服务端清掉已存凭证时的提醒 */
  authSwitchNote?: string | null;
}) {
  const set = <K extends keyof ConnectionDraft>(key: K, value: ConnectionDraft[K]) => onChange({ ...d, [key]: value });
  const guard = readOnlyGuard(readOnly);
  const showUrlBlock = kind === "mcp" || d.type === "http";
  const secretBlock = kind === "tool" ? d.type === "http" : d.auth === "bearer";
  const id = (f: string) => `${kind}-${f}`;
  return (
    <div className="flex flex-col gap-4">
      <FormRow id={id("name")} label={t("名称")} error={errors.name} counter={readOnly ? undefined : `${d.name.length} / 80`}>
        {(a) => (
          <Input {...a} value={d.name} readOnly={readOnly} onChange={(e) => set("name", e.target.value)} placeholder={kind === "tool" ? t("例如：查询广告指标") : t("例如：营销数据 MCP")} />
        )}
      </FormRow>
      <FormRow id={id("description")} label={t("描述")} help={kind === "mcp" ? t("可以不填。") : undefined} error={errors.description}>
        {(a) => (
          <Textarea
            {...a}
            rows={2}
            value={d.description}
            readOnly={readOnly}
            onChange={(e) => set("description", e.target.value)}
            placeholder={t("描述用途，以及 Agent 应在什么情况下使用它")}
          />
        )}
      </FormRow>

      {kind === "mcp" ? (
        <div className="grid grid-cols-2 gap-3">
          <FormRow id={id("transport")} label={t("连接方式")}>
            {(a) => (
              <Pick
                {...a}
                {...guard}
                label={t("连接方式")}
                value={d.transport}
                onChange={(v) => set("transport", v as ConnectionDraft["transport"])}
                options={[
                  { value: "streamable-http", label: t("Streamable HTTP（推荐）") },
                  { value: "sse", label: t("SSE（兼容旧版服务）") },
                ]}
              />
            )}
          </FormRow>
          <FormRow id={id("auth")} label={t("认证方式")}>
            {(a) => (
              <Pick
                {...a}
                {...guard}
                label={t("认证方式")}
                value={d.auth}
                onChange={(v) => onChange(withAuth(d, v as AuthMode))}
                options={[
                  { value: "bearer", label: "Bearer Token" },
                  { value: "oauth", label: t("OAuth 2.1（自动续期）") },
                  { value: "none", label: t("无认证") },
                ]}
              />
            )}
          </FormRow>
          <p className="col-span-2 m-0 -mt-2 text-caption text-ink-3">{(readOnly ? AUTH_HELP_READONLY : AUTH_HELP)[d.auth]}</p>
          {authSwitchNote && !readOnly && <p className="col-span-2 m-0 rounded-md bg-warn-surface px-3 py-2 text-ui text-warn-fg">{authSwitchNote}</p>}
        </div>
      ) : (
        <FormRow id={id("type")} label={t("工具类型")}>
          {(a) => (
            <Pick
              {...a}
              {...guard}
              label={t("工具类型")}
              value={d.type}
              onChange={(v) => onChange(withType(d, v as ConnectionDraft["type"]))}
              options={[
                { value: "http", label: t("HTTP API 工具") },
                { value: "builtin", label: t("内置工具") },
              ]}
            />
          )}
        </FormRow>
      )}

      {kind === "tool" && d.type === "builtin" && (
        <FormRow id={id("builtin")} label={t("内置工具")}>
          {(a) => (
            <Pick
              {...a}
              {...guard}
              label={t("内置工具")}
              value={d.builtin}
              onChange={(v) => onChange(withBuiltin(d, v as BuiltinId))}
              options={(Object.keys(BUILTIN_LABEL) as BuiltinId[]).map((v) => ({ value: v, label: BUILTIN_LABEL[v] }))}
            />
          )}
        </FormRow>
      )}

      {showUrlBlock && (
        <>
          <FormRow
            id={id("url")}
            label={kind === "mcp" ? t("服务地址") : "API URL"}
            help={kind === "mcp" ? t("填写完整 MCP 端点地址，例如 https://example.com/mcp") : t("GET 会把参数转为查询字符串，其余方法发送 JSON 正文。")}
            error={errors.url}
          >
            {(a) => <Input {...a} type="url" className="font-mono" value={d.url} readOnly={readOnly} onChange={(e) => set("url", e.target.value)} placeholder="https://api.example.com/..." />}
          </FormRow>
          {kind === "tool" && (
            <FormRow id={id("method")} label={t("请求方法")}>
              {(a) => (
                <Pick {...a} {...guard} label={t("请求方法")} value={d.method} onChange={(v) => set("method", v as ConnectionDraft["method"])} options={METHODS.map((m) => ({ value: m, label: m }))} />
              )}
            </FormRow>
          )}
          {kind === "mcp" && d.auth === "oauth" && authState !== "none" && (
            <p className="m-0 rounded-md bg-surface-2 px-3 py-2 text-ui text-ink-2">{(readOnly ? OAUTH_NOTE_READONLY : OAUTH_NOTE)[authState]}</p>
          )}
          {secretBlock && !readOnly && (
            <FormRow
              id={id("secret")}
              label={t("Bearer Token（可选）")}
              help={hasSecret ? t("密钥已保存，留空则不变。") : t("密钥加密保存，不会发给模型。")}
            >
              {(a) => (
                <Input
                  {...a}
                  type="password"
                  autoComplete="new-password"
                  value={d.secret}
                  disabled={d.clearSecret}
                  onChange={(e) => set("secret", e.target.value)}
                  placeholder={hasSecret ? t("已保存 · 输入新值以替换") : t("输入认证 Token")}
                />
              )}
            </FormRow>
          )}
          {secretBlock && !readOnly && hasSecret && (
            <label className="-mt-2 flex items-center gap-2 text-ui text-ink-2">
              <Checkbox checked={d.clearSecret} onCheckedChange={(v) => onChange(withClearSecret(d, !!v))} />
              {t("移除已保存的密钥")}
            </label>
          )}
          {secretBlock && readOnly && <p className="m-0 text-caption text-ink-3">{hasSecret ? t("密钥已加密保存。") : t("没有保存密钥。")}</p>}
          <FormRow id={id("headers")} label={t("额外请求头（JSON）")} help={t("这里只填写非敏感请求头。认证密钥使用上方独立字段。")} error={errors.headersText}>
            {(a) => <Textarea {...a} rows={3} spellCheck={false} className={code} value={d.headersText} readOnly={readOnly} onChange={(e) => set("headersText", e.target.value)} />}
          </FormRow>
        </>
      )}

      {kind === "tool" && (
        <FormRow id={id("schema")} label={t("参数定义（JSON Schema）")} help={t("根类型必须是 object。模型会按这个定义生成工具参数。")} error={errors.schemaText}>
          {(a) => <Textarea {...a} rows={8} spellCheck={false} className={code} value={d.schemaText} readOnly={readOnly} onChange={(e) => set("schemaText", e.target.value)} />}
        </FormRow>
      )}

      <SwitchRow title={t("调用前确认")} description={t("在会话中展示工具名称与实际参数，确认后执行。")}>
        <Switch {...guard} aria-label={t("调用前确认")} checked={d.approval} onCheckedChange={(v) => set("approval", v)} />
      </SwitchRow>
      {kind === "mcp" && (
        <SwitchRow
          title={t("在会话里显示它的界面")}
          description={
            mcpAppsAvailable()
              ? t("打开后，这个 MCP 服务自带的界面会显示在会话里。界面由服务方提供，在隔离环境里运行，它发起的操作仍需要你确认。")
              : t("平台还没有配置外部界面的隔离环境，暂时不能打开，请联系平台管理员。")
          }
        >
          <Switch {...guard} disabled={!mcpAppsAvailable() && !d.uiEnabled} aria-label={t("在会话里显示它的界面")} checked={d.uiEnabled} onCheckedChange={(v) => set("uiEnabled", v)} />
        </SwitchRow>
      )}
      {kind === "tool" && (
        <SwitchRow title={t("启用工具")} description={t("停用后，已绑定的 Agent 也不能继续调用。")}>
          <Switch {...guard} aria-label={t("启用工具")} checked={d.enabled} onCheckedChange={(v) => set("enabled", v)} />
        </SwitchRow>
      )}
    </div>
  );
}
