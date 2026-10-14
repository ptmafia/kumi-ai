import { useEffect, useMemo, useRef, useState } from "react";
import { useDialogGuard } from "@/components/useDialogGuard";
import {
  BadgeCheck,
  BookOpenText,
  CircleAlert,
  ClipboardList,
  Contact,
  KanbanSquare,
  LayoutDashboard,
  LayoutTemplate,
  ListChecks,
  NotebookPen,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { promptUpgrade } from "@/features/billing/useUpgradePrompt";
import { api, post } from "@/api";
import { LONG_TIMEOUT_MS } from "@/lib/apiClient";
import { go } from "@/app/useRoute";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import { AgentCombobox } from "@/components/AgentCombobox";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { isImeComposing } from "@/lib/ime";
import { cn } from "@/lib/utils";
import type { AppCreateReadiness, AppSummary } from "../../../shared/types";
import type { LibraryItem } from "../assets/library";
import { AppIcon } from "./AppIcon";
import { BUILTIN_TEMPLATES, materialsPath, missingInfo, type CreateMode } from "./creation";
import { openKumiBuild } from "@/features/home/openKumi";
import { SearchInput } from "@/components/SearchInput";
import { Spinner } from "@/components/ui/spinner";
import { pageFooter } from "@/lib/pagedList";
import { usePagedList } from "@/lib/usePagedList";
import { t } from "@/lib/i18n";
import { Composer, attachmentsBlocker } from "@/features/conversation/Composer";
import { useComposerAttachments } from "@/features/conversation/useComposerAttachments";
import { addReference, type ReferenceRef } from "@/features/conversation/references";

/** 内置模板的图标（探索应用的空状态芯片也用） */
export const TEMPLATE_ICONS: Record<string, LucideIcon> = { ClipboardList, LayoutDashboard, BadgeCheck, Contact, NotebookPen, KanbanSquare, ListChecks, BookOpenText };
/** 「由谁来做」不选专用 Agent：Kumi 来做（应用搭建模式，服务端 startAppBuild） */
const KUMI = "__kumi__";

type Page = { items: LibraryItem[] };

/**
 * 创建应用（docs/superpowers/specs/2026-10-07-app-creation-design.md §3–§5）：从模板 / 从资产发布 / 修改已有应用。
 * 从一句描述新建应用不在这里：「新建应用」直接打开 Kumi 的应用搭建（openKumiBuild("app")，单一主助手批 2 S2-5）；常用例子同样交给 Kumi。
 * 先查前置条件：缺什么逐条说明，所有者直接去设置，成员请联系所有者。发起后跳到会话，Kumi（或选的 Agent）在那里做。
 */
export function CreateAppDialog({
  initial,
  onClose,
  onPublished,
}: {
  initial?: { mode?: CreateMode; appId?: string; templateId?: string; description?: string };
  onClose: () => void;
  /** 从资产发布成功后（不进会话，直接得到应用） */
  onPublished?: () => void;
}) {
  const [ready, setReady] = useState<AppCreateReadiness | null>(null);
  const [loadError, setLoadError] = useState("");
  const [mode, setMode] = useState<CreateMode>(initial?.mode && initial.mode !== "describe" ? initial.mode : "template");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [agentId, setAgentId] = useState(KUMI);
  const [templateId, setTemplateId] = useState(initial?.templateId ?? "");
  const [appId, setAppId] = useState(initial?.appId ?? "");
  const [assetId, setAssetId] = useState("");
  const [appName, setAppName] = useState("");
  const [busy, setBusy] = useState(false);
  // 迭代：默认回到最近一次发布所在的会话（完整对话上下文还在）；也可以开新会话（Agent 先读项目说明和改动记录）
  const [continueSession, setContinueSession] = useState(true);
  const [teamTemplates, setTeamTemplates] = useState<LibraryItem[] | null>(null);
  /** 选中的素材（列表翻页、搜索后它可能不在当前列表里，名字要记住） */
  const [assetName, setAssetName] = useState("");
  const [apps, setApps] = useState<AppSummary[] | null>(null);
  // 从某个应用的「接着改」进来：已经确定是这个应用，不再给模式切换与应用列表（用户反馈：标题还是「从模板或资产创建应用」）
  const focused = initial?.mode === "iterate" && !!initial.appId;
  // 「要改什么」用会话输入框同一套附件与 @ 资产（用户反馈：只是纯文本框，不能贴截图、设计稿、数据样例）：首页式上传，开始时认领进会话
  const { attachments, attach, remove: removeAttachment, retry: retryAttachment, handOff } = useComposerAttachments("/uploads");
  const [references, setReferences] = useState<ReferenceRef[]>([]);
  const addRef = (r: ReferenceRef) =>
    setReferences((cur) => {
      const out = addReference(cur, r);
      if (out.error) toast.error(out.error);
      return out.list;
    });

  useEffect(() => {
    api<AppCreateReadiness>("/apps/create/readiness")
      .then(setReady)
      .catch((e) => setLoadError((e as Error).message));
  }, []);
  // 各模式的数据按需加载一次
  useEffect(() => {
    if (mode === "template" && !teamTemplates)
      api<Page>("/assets?kind=template&flat=1&limit=100")
        .then((p) => setTeamTemplates(p.items))
        .catch(() => setTeamTemplates([]));
    if (mode === "iterate" && !apps)
      api<AppSummary[]>("/apps")
        .then((list) => setApps(list.filter((a) => a.source === "workspace" && a.canEdit && a.available)))
        .catch(() => setApps([]));
  }, [mode, teamTemplates, apps]);

  const selectedApp = apps?.find((a) => a.ref === `res:${appId}`);
  const continuing = mode === "iterate" && !!selectedApp?.buildSessionId && continueSession;
  const canSubmit = useMemo(() => {
    if (!ready?.canCreate || busy) return false;
    if (mode === "template") return !!templateId;
    if (mode === "iterate") return !!appId && description.trim().length > 0 && !attachmentsBlocker(attachments);
    return !!assetId;
  }, [ready, busy, mode, description, templateId, appId, assetId, attachments]);

  const submit = async () => {
    if (!canSubmit) return;
    setBusy(true);
    try {
      if (mode === "asset") {
        await post(`/assets/${assetId}/publish`, { name: appName.trim() || undefined }, { timeoutMs: LONG_TIMEOUT_MS });
        toast.success(t("已发布为应用，并固定到了侧边栏"));
        onPublished?.();
        onClose();
        return;
      }
      const continuing = mode === "iterate" && !!selectedApp?.buildSessionId && continueSession;
      const sent = mode === "iterate" ? attachments.filter((a) => a.uploadId) : [];
      const r = await post<{ sessionId: string; continued: boolean }>("/apps/create", {
        mode,
        description: description.trim(),
        ...(agentId !== KUMI && !continuing ? { agentId } : {}),
        ...(mode === "iterate" ? { appId, continueSession: continuing } : {}),
        ...(mode === "template" ? { templateId } : {}),
        ...(sent.length ? { attachments: sent.map((a) => a.uploadId!) } : {}),
        ...(mode === "iterate" && references.length ? { references: references.map((x) => x.id) } : {}),
      });
      // 附件已认领进会话：从输入框拿掉，关对话框时不再删服务端那份
      handOff(new Set(sent.map((a) => a.id)));
      if (continuing && !r.continued) toast.info(t("原来的会话已不可用（已归档或已不能修改这个应用），在新会话里继续；Kumi 会先读项目说明和改动记录。"));
      onClose();
      go({ name: "chat", sessionId: r.sessionId });
    } catch (e) {
      // 应用数到了套餐上限（402）：交给统一的升级对话框，不再另弹一条错误提示
      if (promptUpgrade(e)) return;
      toast.error(t("没能开始：{error}", { error: (e as Error).message }));
    } finally {
      setBusy(false);
    }
  };
  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !isImeComposing(e)) {
      e.preventDefault();
      void submit();
    }
  };

  const modes: { value: CreateMode; label: string }[] = [
    { value: "template", label: t("从模板") },
    { value: "asset", label: t("从资产发布") },
    { value: "iterate", label: t("修改已有应用") },
  ];

  // 取消时把还没交出去的附件删掉（否则会出现在首页输入框里「上次没发出去的附件」）
  const close = () => {
    for (const a of attachments) removeAttachment(a.id);
    onClose();
  };
  const guard = useDialogGuard({ busy, dirty: (!!description.trim() && description.trim() !== (initial?.description ?? "").trim()) || attachments.length > 0 || references.length > 0, onClose: close });
  const focusedName = focused ? (selectedApp?.name ?? "") : "";
  return (
    <Dialog open onOpenChange={guard.onOpenChange}>
      {guard.dialog}
      <DialogContent size="xl">
        <DialogHeader>
          <DialogTitle>{focused ? (focusedName ? t("接着改「{name}」", { name: focusedName }) : t("接着改应用")) : t("从模板或资产创建应用")}</DialogTitle>
          <DialogDescription>
            {focused
              ? t("说说要改什么，可以附上截图、设计稿或数据样例，也可以 @ 资产库里的资料；Kumi 在会话里改好、构建并发布新版本。")
              : t("从团队模板开始、把做好的页面发布成应用，或接着改已有应用；Kumi 在会话里开发、构建并发布。")}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          {loadError ? (
            <p role="alert" className="m-0 text-ui text-err-fg">
              {t("加载失败：{error}", { error: loadError })}
            </p>
          ) : !ready ? (
            <div className="flex flex-col gap-2">
              <Skeleton className="h-8 w-64" />
              <Skeleton className="h-28 w-full" />
            </div>
          ) : !ready.canCreate ? (
            <Readiness ready={ready} onClose={onClose} />
          ) : (
            <div className="flex min-w-0 flex-col gap-4">
              {!focused && <Segmented aria-label={t("怎么开始")} value={mode} onChange={setMode} options={modes} />}
              {mode === "template" && (
                <TemplatePicker
                  teamTemplates={teamTemplates}
                  selected={templateId}
                  onTeam={(id) => setTemplateId(id)}
                  onBuiltin={(prompt) => {
                    // 常用例子是从一句描述新建：交给 Kumi 的应用搭建，输入框预填这句描述
                    onClose();
                    openKumiBuild("app", { prefill: prompt });
                  }}
                  description={description}
                  setDescription={setDescription}
                  onKeyDown={onKeyDown}
                />
              )}
              {mode === "asset" && (
                <div className="flex flex-col gap-3">
                  <p className="m-0 text-caption text-ink-3">{t("已经有做好的 HTML 页面或项目包（zip）时，直接发布成应用；之后也能在会话里接着改。")}</p>
                  <MaterialPicker
                    selected={assetId}
                    selectedName={assetName}
                    onSelect={(a) => {
                      setAssetId(a.id);
                      setAssetName(a.name);
                      if (!appName) setAppName(a.name.replace(/\.(zip|html?)$/i, ""));
                    }}
                  />
                  <label className="flex flex-col gap-1.5">
                    <span className="text-caption font-medium text-ink-2">{t("应用名")}</span>
                    <Input value={appName} maxLength={80} onChange={(e) => setAppName(e.target.value)} placeholder={t("英文小写最好，会出现在访问地址里")} />
                  </label>
                </div>
              )}
              {mode === "iterate" && (
                <div className="flex flex-col gap-3">
                  {!apps ? (
                    <Skeleton className="h-20 w-full" />
                  ) : focused ? (
                    !selectedApp && <p role="alert" className="m-0 text-ui text-ink-3">{t("你现在不能修改这个应用（没有编辑权限，或应用已停用）。")}</p>
                  ) : apps.length === 0 ? (
                    <p className="m-0 text-ui text-ink-3">{t("还没有你能编辑的应用。自己做的应用，以及别人设为「可编辑」分享给你的应用会出现在这里。")}</p>
                  ) : (
                    <ChoiceList
                      label={t("选择应用")}
                      items={apps.map((a) => ({
                        id: a.ref.slice(4),
                        title: a.name,
                        meta: [`v${a.version}`, a.ownerName || t("未知作者"), a.hasSource ? "" : t("没有源码，从构建产物起步")].filter(Boolean).join(" · "),
                        iconUrl: a.iconUrl,
                      }))}
                      selected={appId}
                      onSelect={setAppId}
                    />
                  )}
                  {selectedApp &&
                    (selectedApp.buildSessionId ? (
                      // 两种都能选时才给选项；只有新会话一种时只说明 Agent 怎么了解来龙去脉，不做成单选
                      <div role="radiogroup" aria-label={t("在哪里接着改")} className="flex flex-col gap-1.5">
                        <ContextOption
                          checked={continueSession}
                          onSelect={() => setContinueSession(true)}
                          title={t("回到上次制作的会话（推荐）")}
                          hint={t("之前的需求、讨论和做过的决定都在，Kumi 直接接着改。")}
                        />
                        <ContextOption
                          checked={!continueSession}
                          onSelect={() => setContinueSession(false)}
                          title={t("开一个新会话")}
                          hint={selectedApp.hasSource ? t("Kumi 从源码、项目说明和每一版的改动记录了解来龙去脉。") : t("这个应用没有保存源码，Kumi 从已发布的页面起步重建项目。")}
                        />
                      </div>
                    ) : (
                      <p className="m-0 text-caption text-ink-3">
                        {selectedApp.hasSource
                          ? t("会在新会话里接着改：Kumi 从源码、项目说明和每一版的改动记录了解来龙去脉。")
                          : t("会在新会话里接着改：这个应用没有保存源码，Kumi 从已发布的页面起步重建项目，再按你的要求改。")}
                      </p>
                    ))}
                  <div className="flex flex-col gap-1.5">
                    <span id="iterate-request" className="text-caption font-medium text-ink-2">
                      {t("要改什么？")}
                    </span>
                    {/* 与会话输入框同一个组件：拖拽 / 粘贴图片、「+」选文件、@ 资产；附件与引用随这条一起进会话 */}
                    <div data-iterate-composer aria-labelledby="iterate-request">
                      <Composer
                        value={description}
                        onChange={setDescription}
                        mode={busy ? "sending" : "idle"}
                        placeholder={t("例如：列表加一个按月份筛选；导出时带上审批意见。可以贴截图、拖入文件，或 @ 资产。")}
                        onSend={() => void submit()}
                        onSteer={() => {}}
                        onStop={() => {}}
                        sendLabel={t("开始制作")}
                        hint={busy ? t("正在开始…") : undefined}
                        autoFocus
                        attachments={attachments}
                        onAttach={attach}
                        onRemoveAttachment={removeAttachment}
                        onRetryAttachment={retryAttachment}
                        references={references}
                        onAddReference={addRef}
                        onRemoveReference={(id) => setReferences((cur) => cur.filter((x) => x.id !== id))}
                      />
                    </div>
                  </div>
                </div>
              )}
              {mode !== "asset" && !continuing && (
                <div className="flex flex-col gap-1.5">
                  <span className="text-caption font-medium text-ink-2">{t("由谁来做")}</span>
                  <AgentCombobox
                    label={t("由谁来做")}
                    value={agentId}
                    onChange={setAgentId}
                    className="block w-full sm:w-80"
                    leading={[{ value: KUMI, label: t("Kumi（推荐）") }]}
                    agents={ready.agents}
                  />
                  {ready.noProvider && agentId === KUMI && (
                    <p className="m-0 flex items-start gap-1.5 text-caption text-warn-fg">
                      <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
                      {ready.isOwner ? t("还没有模型连接：Kumi 会先用演示模型，做不出真正的应用。请先在「工作空间设置 → 模型连接」里添加。") : t("还没有模型连接：Kumi 会先用演示模型，做不出真正的应用。请联系工作空间所有者添加模型。")}
                    </p>
                  )}
                </div>
              )}
            </div>
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" onClick={guard.requestClose} disabled={busy}>
            {t("取消")}
          </Button>
          {/* 接着改：发送在输入框里（「开始制作」），底部只留取消 */}
          {ready?.canCreate && mode !== "iterate" && (
            <Button disabled={!canSubmit} onClick={() => void submit()} title={t("⌘ / Ctrl + Enter 发送")}>
              {busy ? t("正在开始…") : mode === "asset" ? t("发布") : t("开始制作")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** 成员请所有者开启做应用需要的设置（K-38，与系统集成的「通知所有者」同一机制） */
function NotifyOwnerButton() {
  const [state, setState] = useState<"idle" | "busy" | "done">("idle");
  return (
    <Button
      size="sm"
      variant="secondary"
      disabled={state !== "idle"}
      onClick={() => {
        setState("busy");
        post("/apps/create/setup-request", {})
          .then(() => {
            setState("done");
            toast.success(t("已通知工作空间所有者"));
          })
          .catch((e) => {
            setState("idle");
            toast.error((e as Error).message);
          });
      }}
    >
      {state === "done" ? t("已通知") : t("通知所有者")}
    </Button>
  );
}

/** 前置条件没满足：逐条说明；所有者给「去设置」，成员可以一键通知所有者（「新建应用」不满足时也用它，见 ExplorePage） */
export function Readiness({ ready, onClose }: { ready: AppCreateReadiness; onClose: () => void }) {
  return (
    <div className="flex flex-col gap-3">
      <p className="m-0 text-ui text-ink-2">{t("新建应用之前还差这些：")}</p>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {ready.missing.map((m) => {
          const info = missingInfo(m);
          return (
            <li key={m} className="flex items-start gap-2 rounded-md border border-border-soft bg-surface-2 px-3 py-2 text-ui text-ink">
              <CircleAlert className="mt-0.5 size-4 shrink-0 text-warn-fg" />
              <span className="min-w-0 flex-1">{info.label}</span>
              {ready.isOwner && info.settings && (
                <Button
                  size="sm"
                  variant="secondary"
                  className="shrink-0"
                  onClick={() => {
                    onClose();
                    go({ name: "settings", tab: info.settings! });
                  }}
                >
                  {t("去设置")}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      {/* 查看者、成员（K-23：成员不能做应用）缺的是角色，所有者改设置也没用：不提示联系所有者、不给「通知所有者」 */}
      {!ready.isOwner && !ready.missing.includes("viewer") && !ready.missing.includes("member") && (
        <div className="flex flex-wrap items-center gap-2">
          {/* 平台没开通应用发布、执行服务只能找平台管理员（那几项自己已经写了），这里只在有所有者能补的项（开启应用发布）时说 */}
          {ready.missing.includes("publish_disabled") && <p className="m-0 flex-1 text-caption text-ink-3">{t("这些需要工作空间所有者来设置。")}</p>}
          {ready.missing.includes("publish_disabled") && <NotifyOwnerButton />}
        </div>
      )}
    </div>
  );
}

function TemplatePicker({
  teamTemplates,
  selected,
  onTeam,
  onBuiltin,
  description,
  setDescription,
  onKeyDown,
}: {
  teamTemplates: LibraryItem[] | null;
  selected: string;
  onTeam: (id: string) => void;
  onBuiltin: (prompt: string) => void;
  description: string;
  setDescription: (v: string) => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
}) {
  return (
    <div className="flex flex-col gap-4">
      <section className="flex flex-col gap-2">
        <h3 className="m-0 text-caption font-semibold text-ink-2">{t("团队模板")}</h3>
        {!teamTemplates ? (
          <Skeleton className="h-16 w-full" />
        ) : teamTemplates.length === 0 ? (
          <p className="m-0 text-caption text-ink-3">{t("还没有团队模板。在应用页的「⋯ → 存为团队模板」里，可以把做好的应用存成模板给大家用。")}</p>
        ) : (
          <ChoiceList
            label={t("团队模板")}
            items={teamTemplates.map((tpl) => ({ id: tpl.id, title: tpl.name, meta: tpl.description || tpl.ownerName, iconUrl: tpl.summary?.iconData || undefined }))}
            selected={selected}
            onSelect={onTeam}
          />
        )}
        {selected && (
          <label className="flex flex-col gap-1.5">
            <span className="text-caption font-medium text-ink-2">{t("在模板基础上要改什么？（可选）")}</span>
            <Textarea rows={3} maxLength={8000} value={description} onChange={(e) => setDescription(e.target.value)} onKeyDown={onKeyDown} />
          </label>
        )}
      </section>
      <section className="flex flex-col gap-2">
        <h3 className="m-0 text-caption font-semibold text-ink-2">{t("常用例子")}</h3>
        <ul className="m-0 grid list-none grid-cols-1 gap-2 p-0 sm:grid-cols-2">
          {BUILTIN_TEMPLATES.map((tpl) => {
            const Icon = TEMPLATE_ICONS[tpl.icon] ?? LayoutTemplate;
            return (
              <li key={tpl.id}>
                <button
                  type="button"
                  onClick={() => onBuiltin(tpl.prompt)}
                  className="flex w-full items-start gap-2.5 rounded-md border border-border-soft bg-surface px-3 py-2 text-left outline-none transition-colors duration-fast hover:bg-hover focus-visible:shadow-focus"
                >
                  <Icon className="mt-0.5 size-4 shrink-0 text-ink-3" />
                  <span className="min-w-0">
                    <span className="block truncate text-ui font-medium text-ink">{tpl.title}</span>
                    <span className="block truncate text-caption text-ink-3">{tpl.summary}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}

/** 迭代在哪里接着改的选项 */
function ContextOption({ checked, onSelect, title, hint }: { checked: boolean; onSelect: () => void; title: string; hint: string }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      onClick={onSelect}
      className={cn(
        "flex items-start gap-2.5 rounded-md border px-3 py-2 text-left outline-none transition-colors duration-fast hover:bg-hover focus-visible:shadow-focus",
        checked ? "border-border-strong bg-selected" : "border-border-soft",
      )}
    >
      <span aria-hidden className={cn("mt-1 size-3 shrink-0 rounded-full border", checked ? "border-[5px] border-ink" : "border-border-strong")} />
      <span className="min-w-0">
        <span className="block text-ui font-medium text-ink">{title}</span>
        <span className="block text-caption text-ink-3">{hint}</span>
      </span>
    </button>
  );
}

/**
 * 「选素材」（规模化审查 S-48）：服务端只给我能编辑的 HTML 页面与 zip 项目包，按名称搜索（停顿 250ms）、
 * 滚到底自动加载下一页、「已显示 n / 共 m 项」。以前取前 100 个再在前端筛，之后的素材永远选不到。
 */
function MaterialPicker({ selected, selectedName, onSelect }: { selected: string; selectedName: string; onSelect: (a: LibraryItem) => void }) {
  const [query, setQuery] = useState("");
  const [q, setQ] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setQ(query), 250);
    return () => clearTimeout(timer);
  }, [query]);
  const root = useRef<HTMLUListElement>(null);
  const list = usePagedList<LibraryItem>((cursor) => materialsPath(q, cursor), [q], root);
  const st = list.state;
  const footer = st.status === "ready" ? pageFooter(st.items.length, st.total, !!st.nextCursor) : null;
  return (
    <div className="flex flex-col gap-2">
      <SearchInput value={query} onChange={setQuery} placeholder={t("搜索页面或项目包")} />
      {st.status === "loading" ? (
        <Skeleton className="h-20 w-full" />
      ) : st.status === "error" ? (
        <p role="alert" className="m-0 flex items-center gap-2 text-caption text-err-fg">
          {t("加载失败：{error}", { error: st.message })}
          <Button variant="link" size="sm" onClick={() => void list.reload()}>
            {t("重试")}
          </Button>
        </p>
      ) : st.items.length === 0 ? (
        <p className="m-0 text-ui text-ink-3">{q.trim() ? t("没有匹配「{q}」的页面或项目包", { q: q.trim() }) : t("资产库里没有你能编辑的 HTML 页面或项目包。")}</p>
      ) : (
        <ul ref={root} role="radiogroup" aria-label={t("选择资产")} className="m-0 flex max-h-56 list-none flex-col overflow-y-auto rounded-md border border-border-soft p-0">
          {st.items.map((a) => (
            <li key={a.id} className="border-b border-divider last:border-b-0">
              <button
                type="button"
                role="radio"
                aria-checked={selected === a.id}
                onClick={() => onSelect(a)}
                className={cn("flex w-full items-center gap-2.5 px-3 py-2 text-left outline-none transition-colors duration-fast hover:bg-hover focus-visible:shadow-focus", selected === a.id && "bg-selected")}
              >
                <AppIcon name={a.name} className="size-6 rounded-md text-caption" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-ui font-medium text-ink" title={a.name}>
                    {a.name}
                  </span>
                  <span className="block truncate text-caption text-ink-3">{a.kind === "page" ? t("HTML 页面") : t("项目包（zip）")}</span>
                </span>
              </button>
            </li>
          ))}
          {st.nextCursor && (
            <li ref={(el) => void (list.sentinel.current = el)} className="flex items-center justify-center px-3 py-2 text-caption text-ink-3">
              {st.append.status === "loading" ? (
                <Spinner label={t("正在加载更多…")} className="size-3.5" />
              ) : (
                <Button variant="ghost" size="sm" onClick={() => void list.loadMore()}>
                  {st.append.status === "error" ? t("重试") : t("加载更多")}
                </Button>
              )}
            </li>
          )}
        </ul>
      )}
      <div className="flex items-center justify-between gap-2 text-caption text-ink-3">
        <span className="min-w-0 truncate">{selected && selectedName ? t("已选：{name}", { name: selectedName }) : ""}</span>
        {footer && <span className="shrink-0 tabular-nums">{footer}</span>}
      </div>
    </div>
  );
}

/** 单选列表（应用、团队模板） */
function ChoiceList({ label, items, selected, onSelect }: { label: string; items: { id: string; title: string; meta?: string; iconUrl?: string }[]; selected: string; onSelect: (id: string) => void }) {
  return (
    <ul role="radiogroup" aria-label={label} className="m-0 flex max-h-56 list-none flex-col overflow-y-auto rounded-md border border-border-soft p-0">
      {items.map((it) => (
        <li key={it.id} className="border-b border-divider last:border-b-0">
          <button
            type="button"
            role="radio"
            aria-checked={selected === it.id}
            onClick={() => onSelect(it.id)}
            className={cn(
              "flex w-full items-center gap-2.5 px-3 py-2 text-left outline-none transition-colors duration-fast hover:bg-hover focus-visible:shadow-focus",
              selected === it.id && "bg-selected",
            )}
          >
            <AppIcon name={it.title} iconUrl={it.iconUrl} className="size-6 rounded-md text-caption" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-ui font-medium text-ink">{it.title}</span>
              {it.meta && <span className="block truncate text-caption text-ink-3">{it.meta}</span>}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
