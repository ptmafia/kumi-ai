import { useEffect, useState } from "react";
import { ArrowUpRight, Link2, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { api, put } from "@/api";
import type { Resource } from "../../../../shared/types";
import type { Role } from "@/app/permissions";
import { Drawer } from "@/components/Drawer";
import { FormRow } from "@/components/FormRow";
import { useDiscardGuard } from "@/components/useDiscardGuard";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { safeExternalUrl } from "@/lib/url";
import { t } from "@/lib/i18n";
import { HistoryPanel } from "../HistoryPanel";
import { openIntegrationAssistant } from "./api";
import { IntegrationActionList, IntegrationTestPanel } from "./IntegrationActions";
import { IntegrationCredentials } from "./IntegrationCredentials";
import { BindAgentsDialog } from "./BindAgentsDialog";
import { basicsDirty, basicsError, basicsOf, configOf, integrationAbilities, refinePrompt, type BasicsDraft, type Connection } from "./model";

export type IntegrationDrawerTab = "overview" | "actions" | "test" | "history";

/**
 * 系统集成的详情抽屉（docs/superpowers/specs/2026-10-07-integrations-design.md §5）：
 * 「概览」说明、文档链接、可编辑的名称 / 说明 / 状态（完整定义交给 AI）、认证与连接；「动作」；「试调用」；「历史」。
 * 底部「让 AI 接着完善」打开集成构建助手的新会话并预填；有 manage 权限时可以删除（由列表的确认框处理）。
 */
export function IntegrationDrawer({
  resource,
  open,
  role,
  connection,
  onConnection,
  refresh,
  onClose,
  onDelete,
}: {
  resource: Resource;
  open: boolean;
  role: Role;
  connection: Connection | undefined;
  onConnection: (c: Connection) => void;
  refresh: () => Promise<void>;
  onClose: () => void;
  onDelete: (r: Resource) => void;
}) {
  const [tab, setTab] = useState<IntegrationDrawerTab>("overview");
  const can = integrationAbilities(resource, role);
  const owner = role === "owner";
  const d = configOf(resource);
  const [base, setBase] = useState<BasicsDraft>(() => basicsOf(resource));
  const [draft, setDraft] = useState<BasicsDraft>(base);
  const [saving, setSaving] = useState(false);
  const [opening, setOpening] = useState(false);
  const [binding, setBinding] = useState(false);
  // OAuth 回调地址由服务端给（与发起授权时实际用的一致），不按浏览器地址自己拼
  const [redirectUri, setRedirectUri] = useState<string | undefined>(undefined);
  const dirty = can.edit && open && basicsDirty(draft, base);
  const guard = useDiscardGuard({ active: dirty, onDiscard: onClose });
  const error = basicsError(draft);
  const docs = safeExternalUrl(d.docsUrl);

  // 别处（AI、别的成员）改了名称、说明、状态：表单没有改动时跟上最新的
  useEffect(() => {
    const next = basicsOf(resource);
    if (!basicsDirty(next, base)) return;
    if (!basicsDirty(draft, base)) setDraft(next);
    setBase(next);
  }, [resource.updatedAt]);

  // 连接状态以单个接口为准（打开时取一次；认证方式变了再取）：批量结果可能是刚才的
  useEffect(() => {
    let live = true;
    api<Connection>(`/integrations/${resource.id}/connection`)
      .then((c) => {
        if (!live) return;
        setRedirectUri(c.redirectUri);
        const { redirectUri: _uri, ...rest } = c;
        onConnection(rest);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [resource.id, d.auth?.type]);

  const saveBasics = async () => {
    if (!dirty || error || saving) return;
    setSaving(true);
    try {
      // 按服务端最新的定义改这三项，不覆盖 AI 刚改过的动作、认证等
      const latest = await api<Resource>(`/resources/${resource.id}`);
      const saved = await put<Resource>(`/resources/${resource.id}`, {
        kind: "integration",
        name: draft.name.trim(),
        data: { ...latest.data, description: draft.description.trim(), status: draft.status },
      });
      const next = basicsOf(saved);
      setBase(next);
      setDraft(next);
      await refresh().catch(() => {});
      toast.success(t("已保存"));
    } catch (e) {
      toast.error(t("保存失败：{error}", { error: (e as Error).message }));
    } finally {
      setSaving(false);
    }
  };

  const refine = async () => {
    setOpening(true);
    try {
      await openIntegrationAssistant(refresh, refinePrompt(resource));
    } finally {
      setOpening(false);
    }
  };

  const footer = (
    <div className="flex w-full items-center gap-2">
      {can.edit && (
        <Button variant="ghost" disabled={opening} onClick={() => void refine()}>
          {opening ? <Spinner label={t("处理中…")} className="size-3.5" /> : <Sparkles />}
          {t("让集成构建助手接着完善")}
        </Button>
      )}
      {role !== "viewer" && (
        <Button variant="ghost" onClick={() => setBinding(true)}>
          <Link2 />
          {t("绑定到 Agent…")}
        </Button>
      )}
      <span className="ml-auto" />
      {can.remove && (
        <Button variant="ghost" className="text-err-fg" onClick={() => onDelete(resource)}>
          {t("删除")}
        </Button>
      )}
      <Button variant="secondary" onClick={guard.requestClose}>
        {t("关闭")}
      </Button>
    </div>
  );

  return (
    <>
      <Drawer open={open} onClose={guard.requestClose} busy={saving} eyebrow={t("系统集成")} title={resource.name} width={560} footer={footer}>
        <Tabs value={tab} onValueChange={(v) => setTab(v as IntegrationDrawerTab)}>
          <TabsList aria-label={t("详情分页")} className="-mx-5 mb-4 px-3">
            <TabsTrigger value="overview">{t("概览")}</TabsTrigger>
            <TabsTrigger value="actions">
              {t("动作")}
              <span className="text-micro tabular-nums text-ink-3">{d.actions?.length ?? 0}</span>
            </TabsTrigger>
            <TabsTrigger value="test">{t("试调用")}</TabsTrigger>
            <TabsTrigger value="history">{t("历史")}</TabsTrigger>
          </TabsList>
          <TabsContent value="overview">
            <div className="flex flex-col gap-5">
              <div className="flex flex-col gap-1">
                <p className="m-0 text-caption text-ink-3">
                  <code className="font-mono">{d.slug}</code>
                  {" · "}
                  <code className="font-mono">{d.baseUrl}</code>
                </p>
                {docs && (
                  <a href={docs} target="_blank" rel="noopener noreferrer" className="inline-flex w-fit items-center gap-0.5 text-caption text-accent-ink underline underline-offset-4">
                    {t("平台文档")}
                    <ArrowUpRight className="size-3" />
                  </a>
                )}
              </div>
              {can.edit ? (
                <form
                  noValidate
                  className="flex flex-col gap-3"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void saveBasics();
                  }}
                >
                  <FormRow id="int-name" label={t("名称")} error={draft.name !== base.name ? error : null}>
                    {(a11y) => <Input {...a11y} value={draft.name} maxLength={80} onChange={(e) => setDraft((x) => ({ ...x, name: e.target.value }))} />}
                  </FormRow>
                  <FormRow id="int-description" label={t("说明")}>
                    {(a11y) => <Textarea {...a11y} rows={3} value={draft.description} onChange={(e) => setDraft((x) => ({ ...x, description: e.target.value }))} />}
                  </FormRow>
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="text-ui font-medium text-ink">{t("状态")}</span>
                    <Segmented
                      aria-label={t("状态")}
                      value={draft.status}
                      onChange={(status) => setDraft((x) => ({ ...x, status }))}
                      options={[
                        { value: "draft", label: t("草稿") },
                        { value: "ready", label: t("可用") },
                      ]}
                    />
                    <span className="text-caption text-ink-3">{draft.status === "ready" ? t("绑定的 Agent 和应用可以调用。") : t("Agent 和应用还不能调用它的动作。")}</span>
                  </div>
                  <p className="m-0 text-caption text-ink-3">{t("地址、认证和动作请让集成构建助手修改。")}</p>
                  <div>
                    <Button type="submit" size="sm" disabled={!dirty || !!error || saving}>
                      {saving && <Spinner label={t("保存中")} className="size-3.5" />}
                      {t("保存")}
                    </Button>
                  </div>
                </form>
              ) : (
                d.description && <p className="m-0 text-ui whitespace-pre-wrap text-ink-2">{d.description}</p>
              )}
              <section className="flex flex-col gap-2" aria-labelledby="int-auth-title">
                <h3 id="int-auth-title" className="m-0 text-ui font-semibold text-ink">
                  {t("认证与连接")}
                </h3>
                <IntegrationCredentials resource={resource} connection={connection} redirectUri={redirectUri} owner={owner} onConnection={onConnection} refresh={refresh} />
              </section>
            </div>
          </TabsContent>
          <TabsContent value="actions">
            <IntegrationActionList resource={resource} />
          </TabsContent>
          <TabsContent value="test">
            <IntegrationTestPanel key={resource.updatedAt} resource={resource} canWrite={role !== "viewer"} />
          </TabsContent>
          <TabsContent value="history">
            <HistoryPanel
              kind="integration"
              resource={resource}
              canRollback={can.edit}
              blockedReason={dirty ? t("有未保存的更改：先保存或放弃，再回滚。") : null}
              onRolledBack={async () => {
                await refresh().catch(() => {});
              }}
            />
          </TabsContent>
        </Tabs>
      </Drawer>
      {guard.dialog}
      {role !== "viewer" && (
        <BindAgentsDialog integration={resource} open={binding} onClose={() => setBinding(false)} onBound={() => refresh().catch(() => {})} />
      )}
    </>
  );
}
