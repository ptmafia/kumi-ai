import { useEffect, useRef, useState } from "react";
import { standardReadOnlyPlatform } from "../../../../shared/connect-first.ts";
import { ArrowLeft, ArrowUpRight, Copy, MessagesSquare, MoreHorizontal } from "lucide-react";
import { toast } from "sonner";
import { api, put } from "@/api";
import type { Resource, Workspace } from "../../../../shared/types";
import { canEdit as canEditRole, type Role } from "@/app/permissions";
import { backLabelKey, parseHash } from "@/app/routes";
import { go } from "@/app/useRoute";
import { Drawer } from "@/components/Drawer";
import { FormRow } from "@/components/FormRow";
import { useDiscardGuard } from "@/components/useDiscardGuard";
import { FormActions } from "@/components/FormActions";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { safeExternalUrl } from "@/lib/url";
import { t } from "@/lib/i18n";
import { HistoryPanel } from "../HistoryPanel";
import { integrationTags } from "@/features/agents/capabilities";
import { buildIntegration } from "./api";
import { IntegrationActionList, IntegrationTestPanel } from "./IntegrationActions";
import { IntegrationCredentials } from "./IntegrationCredentials";
import { PlatformGuidePanel } from "./PlatformGuide";
import { templatePlatformOf } from "../../../../shared/platform-guides";
import { CopyIntegrationDialog } from "./CopyIntegrationDialog";
import { IntegrationPublishDialog, IntegrationStatusBar } from "./IntegrationPublish";
import { basicsDirty, basicsError, basicsOf, configOf, connectionState, integrationAbilities, refinePrompt, type BasicsDraft, type Connection } from "./model";

/** 抽屉顶上「回到…」：会话 / 本体 / 刚才的页面 */
const BACK_LABEL = { chat: () => t("回到对话"), ontology: () => t("回到本体"), page: () => t("回到刚才的页面") } as const;

export type IntegrationDrawerTab = "overview" | "actions" | "test" | "history";

/**
 * 系统集成的详情抽屉（docs/superpowers/specs/2026-10-07-integrations-design.md §5）：
 * 头部是状态（草稿 / 已发布）与「发布 / 改回草稿」；「概览」说明、文档链接、可编辑的名称 / 说明（完整定义交给 AI）、认证与连接；「动作」；「试调用」；「历史」。
 * 底部「让 Kumi 完善」打开 Kumi 的搭建模式（接入数据，目标是这个集成）并预填；有 manage 权限时可以删除（由列表的确认框处理）。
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
  back,
  scoped = [],
  copyTargets = [],
  startCopy = false,
  onCopyStarted,
  inChat = false,
}: {
  resource: Resource;
  open: boolean;
  role: Role;
  connection: Connection | undefined;
  onConnection: (c: Connection) => void;
  refresh: () => Promise<void>;
  onClose: () => void;
  onDelete: (r: Resource) => void;
  /** 从哪里来（站内地址）：抽屉顶上给「回到对话 / 回到本体」，填完凭据一步回去（走查 8） */
  back?: string;
  /** 限定使用它的专用 Agent（只读，单一主助手 S1-4）：发布后 Kumi 就能用，不再「绑定到 Agent」 */
  scoped?: { id: string; name: string }[];
  /** 能复制过去的工作空间（调用者是所有者、当前以外；model.ts copyTargets）：空就不显示「⋯ → 复制到其他工作空间」 */
  copyTargets?: Workspace[];
  /** 列表里点了「复制到其他工作空间」：打开后直接弹出复制对话框 */
  startCopy?: boolean;
  onCopyStarted?: () => void;
  /** 盖在对话上打开（src/features/conversation/InlineIntegrationDrawer.tsx）：接好后由宿主关上，不另外跳转 */
  inChat?: boolean;
}) {
  const [tab, setTab] = useState<IntegrationDrawerTab>("overview");
  const can = integrationAbilities(resource, role);
  const owner = role === "owner";
  const d = configOf(resource);
  const [base, setBase] = useState<BasicsDraft>(() => basicsOf(resource));
  const [draft, setDraft] = useState<BasicsDraft>(base);
  const [saving, setSaving] = useState(false);
  const [publishMode, setPublishMode] = useState<"publish" | "unpublish" | null>(null);
  const [copying, setCopying] = useState(false);
  const [copyKey, setCopyKey] = useState(0);
  const beginCopy = () => {
    setCopyKey((k) => k + 1);
    setCopying(true);
  };
  useEffect(() => {
    if (!startCopy || !copyTargets.length) return;
    beginCopy();
    onCopyStarted?.();
  }, [startCopy]);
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

  // 先答后建（「需要啥很自然接通啥」）：从对话里点「去连接」来的，这次在抽屉里接好了（已发布 + 已连接）就自动回到对话，
  // 对话里的集成卡片接着替用户把刚才的问题答完——不用再点「回到对话」。打开时就已经接好的不跳
  const readyNow = !!connection && connectionState(connection) === "connected" && d.status === "ready";
  const wasReady = useRef<boolean | null>(null);
  useEffect(() => {
    if (!connection || !open) return;
    if (wasReady.current === null) {
      wasReady.current = readyNow;
      return;
    }
    if (!wasReady.current && readyNow && back && backLabelKey(back) === "chat") {
      toast.success(t("「{name}」接好了，回到对话接着答", { name: resource.name }));
      go(parseHash(back));
    }
    wasReady.current = readyNow;
  }, [readyNow, !!connection, open]);

  const saveBasics = async () => {
    if (!dirty || error || saving) return;
    setSaving(true);
    try {
      // 按服务端最新的定义改这三项，不覆盖 AI 刚改过的动作、认证等
      const latest = await api<Resource>(`/resources/${resource.id}`);
      const saved = await put<Resource>(`/resources/${resource.id}`, {
        kind: "integration",
        name: draft.name.trim(),
        // 只保存名称、说明；状态用头部的「发布 / 改回草稿」（明确的操作，带检查与确认）
        data: { ...latest.data, description: draft.description.trim() },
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

  const refine = () => buildIntegration(refinePrompt(resource), { id: resource.id, name: resource.name });

  // 底栏（docs/ui-patterns.md）：让助手接着完善、删除都是辅助操作，靠左；「关闭」靠右
  const footerStart = (
    <>
      {/* 搭建要编辑者以上（成员即使有这个集成的编辑权限，也不能进搭建模式） */}
      {can.edit && canEditRole(role) && (
        <Button variant="ghost" onClick={refine} data-integration-refine>
          <MessagesSquare />
          {t("让 Kumi 完善")}
        </Button>
      )}
      {/* 「⋯」：不常用的操作（复制到其他工作空间）；删除放最后 */}
      {copyTargets.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label={t("更多操作 · {name}", { name: resource.name })} data-integration-more>
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuItem
              onSelect={beginCopy}
              data-integration-copy
            >
              <Copy />
              {t("复制到其他工作空间")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {can.remove && (
        <Button variant="ghost" className="text-err-fg" onClick={() => onDelete(resource)}>
          {t("删除")}
        </Button>
      )}
    </>
  );
  const footer = (
    <Button variant="secondary" onClick={guard.requestClose}>
      {t("关闭")}
    </Button>
  );

  // 「认证与连接」：按内置模板建的集成还没连上时放到最上面（C 成熟连接：从对话点「去连接」来，要做的就是这一步），带平台步骤
  const connected = connectionState(connection) === "connected";
  const authFirst = !!templatePlatformOf(d as never) && !connected;
  const authSection = (
    <section className="flex flex-col gap-2" aria-labelledby="int-auth-title">
      <h3 id="int-auth-title" className="m-0 text-ui font-semibold text-ink">
        {t("认证与连接")}
      </h3>
      <PlatformGuidePanel resource={resource} connected={connected} hosted={!!connection?.hosted} hostedAvailable={!!connection?.hostedAvailable && owner} />
      <IntegrationCredentials resource={resource} connection={connection} redirectUri={redirectUri} owner={owner} canEditDefinition={can.edit && canEditRole(role)} onConnection={onConnection} refresh={refresh} />
    </section>
  );
  return (
    <>
      <Drawer open={open} onClose={guard.requestClose} busy={saving} eyebrow={t("系统集成")} title={resource.name} width={560} footer={footer} footerStart={footerStart}>
        {back && (
          <Button variant="link" size="sm" className="mb-2 h-auto self-start p-0" onClick={() => go(parseHash(back))} data-integration-back>
            <ArrowLeft />
            {BACK_LABEL[backLabelKey(back)]()}
          </Button>
        )}
        <IntegrationStatusBar
          resource={resource}
          canEdit={can.edit}
          onPublish={() => setPublishMode("publish")}
          onUnpublish={() => setPublishMode("unpublish")}
          // 从对话里点「去连接」来的、按标准建的只读集成：填好凭据会自动发布（r13：确认写明，不再让人找「发布」）
          autoPublish={(inChat || (!!back && backLabelKey(back) === "chat")) && !!standardReadOnlyPlatform((d.actions ?? []) as never)}
          // 内置模板还没连上：「发布」不和下面要做的步骤抢第一眼（填好、试调用通过会自动发布，设计复核 I3）
          hidePublish={authFirst}
        />
        <Tabs value={tab} onValueChange={(v) => setTab(v as IntegrationDrawerTab)} className="mt-3">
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
              {authFirst && authSection}
              <div className="flex flex-col gap-1">
                <p className="m-0 text-caption text-ink-3">
                  <code className="font-mono">{d.slug}</code>
                  {" · "}
                  {/* 认证方式从列表卡片挪到这里（乔布斯评审 P2-9：卡片只留人话状态） */}
                  {connection?.hosted ? "OAuth 2.0" : integrationTags(resource).authLabel}
                  {" · "}
                  <code className="font-mono">{d.baseUrl}</code>
                </p>
                {docs && (
                  <a href={docs} target="_blank" rel="noopener noreferrer" className="relative hit-area inline-flex w-fit items-center gap-0.5 text-caption text-accent-ink underline underline-offset-4">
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
                  <p className="m-0 text-caption text-ink-3">{t("地址、认证和动作请让 Kumi 修改（底部「让 Kumi 完善」）。")}</p>
                  <FormActions>
                    <Button type="submit" size="sm" disabled={!dirty || !!error || saving}>
                      {saving && <Spinner aria-hidden className="size-3.5" />}
                      {saving ? t("保存中…") : t("保存")}
                    </Button>
                  </FormActions>
                </form>
              ) : (
                d.description && <p className="m-0 text-ui whitespace-pre-wrap text-ink-2">{d.description}</p>
              )}
              {!authFirst && authSection}
              {/* 限定使用它的 Agent（只读）：发布后 Kumi 按发起人的权限就能用；专用 Agent 的范围在它的设置里改 */}
              <section className="flex flex-col gap-1" aria-labelledby="int-scoped-title" data-integration-scoped-agents>
                <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                  <h3 id="int-scoped-title" className="m-0 text-ui font-semibold text-ink">
                    {t("限定使用它的 Agent")}
                  </h3>
                  <span className="text-caption text-ink-3">{t("在 Agent 的设置里改")}</span>
                </div>
                <p className="m-0 text-caption text-ink-3">
                  {scoped.length ? (
                    <>
                      {scoped.map((a, i) => (
                        <span key={a.id}>
                          {i > 0 && t("、")}
                          <button type="button" className="relative hit-area rounded-xs text-ink-2 underline underline-offset-2 outline-none focus-visible:shadow-focus" onClick={() => go({ name: "agent", agentId: a.id, tab: "scope" })} data-user-content>
                            {a.name}
                          </button>
                        </span>
                      ))}
                      {t("。")}
                    </>
                  ) : (
                    t("还没有 Agent 限定使用它。")
                  )}
                  {t("发布后 Kumi 就能用，不需要另外设置。")}
                </p>
              </section>
            </div>
          </TabsContent>
          <TabsContent value="actions">
            <IntegrationActionList resource={resource} />
          </TabsContent>
          <TabsContent value="test">
            <IntegrationTestPanel key={resource.updatedAt} resource={resource} canWrite={role === "owner" || role === "editor"} />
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
      {copyTargets.length > 0 && <CopyIntegrationDialog key={copyKey} integration={resource} targets={copyTargets} open={copying} onClose={() => setCopying(false)} refresh={refresh} />}
      <IntegrationPublishDialog integration={resource} mode={publishMode} onClose={() => setPublishMode(null)} onDone={() => refresh().catch(() => {})} />
    </>
  );
}
