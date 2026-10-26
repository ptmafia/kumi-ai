import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronRight, CircleAlert, X } from "lucide-react";
import { toast } from "sonner";
import { api, del, patch, post } from "@/api";
import { LONG_TIMEOUT_MS } from "@/lib/apiClient";
import type { AppSettings, AppSummary, AppVersion, Bootstrap } from "../../../../shared/types";
import type { AppSettingsSection } from "@/app/routes";
import { go } from "@/app/useRoute";
import { usePageTitle } from "@/app/pageTitle";
import { canRun } from "@/app/permissions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { copyText } from "@/components/CopyButton";
import { EmptyState } from "@/components/EmptyState";
import { FormRow } from "@/components/FormRow";
import { MemberPicker } from "@/components/MemberPicker";
import { useDiscardGuard } from "@/components/useDiscardGuard";
import { formatFullTime, formatListTime } from "@/lib/format";
import { scrollMotion } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";
import { AppIcon } from "../AppIcon";
import { AppToolAgentsView } from "../AppToolAgentsView";
import { AppAddressDialog } from "../AppAddressDialog";
import { CreateAppDialog } from "../CreateAppDialog";
import { SaveTemplateDialog } from "../AppIterationDialogs";
import { AppIconPicker } from "./AppIconPicker";
import { AppEmbedPanel } from "./AppEmbedPanel";
import {
  APP_DESCRIPTION_MAX,
  APP_NAME_MAX,
  accessChange,
  changedFields,
  draftOf,
  draftProblem,
  moreActions,
  nameError,
  patchOf,
  previewIconUrl,
  unsavedLabel,
  versionTitle,
  type IconDraft,
  type SettingsDraft,
} from "./model";

type Person = { id: string; name: string; email: string; role: string };
/** 版本列表收起时显示几条 */
const VERSIONS_FOLDED = 5;

/** 设置页里的一块：标题 + 说明 + 内容；id 是页内锚点（#sharing / #versions / #permissions） */
function Section({ id, title, description, children, headingRef }: { id: string; title: string; description?: ReactNode; children: ReactNode; headingRef?: (el: HTMLHeadingElement | null) => void }) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="scroll-mt-4 rounded-xl border border-border-soft bg-surface">
      <div className="px-4 pt-4 sm:px-5">
        <h2 id={`${id}-title`} ref={headingRef} tabIndex={-1} className="m-0 text-heading font-semibold text-ink outline-none">
          {title}
        </h2>
        {description && <p className="m-0 mt-0.5 text-caption text-ink-3">{description}</p>}
      </div>
      <div className="px-4 pt-3 pb-4 sm:px-5 sm:pb-5">{children}</div>
    </section>
  );
}

/** 「谁能用」的一个选项（原生 radio，方向键切换） */
function AccessOption({ value, checked, title, description, onSelect, children }: { value: string; checked: boolean; title: string; description: string; onSelect: () => void; children?: ReactNode }) {
  return (
    <div className={cn("rounded-lg border transition-colors duration-fast ease-standard", checked ? "border-ink bg-surface-2" : "border-border-soft hover:bg-hover")}>
      <label className="flex cursor-pointer items-start gap-3 p-3">
        <input type="radio" name="app-access" value={value} checked={checked} onChange={onSelect} className="mt-1 size-4 shrink-0 accent-ink focus-visible:shadow-focus" />
        <span className="min-w-0">
          <span className="block text-ui font-semibold text-ink">{title}</span>
          <span className="block text-caption text-ink-3">{description}</span>
        </span>
      </label>
      {checked && children}
    </div>
  );
}

/**
 * 应用设置 #/apps/<ref>/settings（docs/APPS.md「应用设置」）：基本信息、谁能用、它能做什么、版本（含嵌入到其他网站）、停用与删除。
 * 作者能改基本信息与谁能用（改动集中在底部保存条里保存 / 撤销，离开前提醒）；它能做什么是每个人自己的授权，点了立即生效；
 * 不是作者的人只读看基本信息与谁能用、只看版本，不显示做不了的操作。
 */
export function AppSettingsPage({ appRef, section, data, refresh }: { appRef: `res:${string}` | `store:${string}`; section?: AppSettingsSection; data: Bootstrap; refresh: () => Promise<void> }) {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [error, setError] = useState<{ status?: number; message: string } | null>(null);
  const [versions, setVersions] = useState<AppVersion[] | { error: string } | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [catalog, setCatalog] = useState<AppSummary[]>([]);
  const [draft, setDraft] = useState<SettingsDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState<string | null>(null);
  const [accessConfirm, setAccessConfirm] = useState<"widen" | "narrow" | null>(null);
  const [notifyMembers, setNotifyMembers] = useState(true);
  const [rollbackTo, setRollbackTo] = useState<AppVersion | null>(null);
  const [allVersions, setAllVersions] = useState(false);
  const [embedOpen, setEmbedOpen] = useState(false);
  const [disabling, setDisabling] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [enabling, setEnabling] = useState(false);
  const [permBusy, setPermBusy] = useState<string | null>(null);
  const [iterating, setIterating] = useState(false);
  const [addressing, setAddressing] = useState(false);
  const [adding, setAdding] = useState("");
  const [templating, setTemplating] = useState(false);
  const [listing, setListing] = useState(false);
  const [uninstalling, setUninstalling] = useState(false);
  const headings = useRef<Record<string, HTMLHeadingElement | null>>({});
  const workspaceApp = appRef.startsWith("res:");
  // 标签页标题：「应用设置 · <应用名> · Kumi」（名字没加载出来时用路由给的「应用设置」）
  usePageTitle(settings ? t("应用设置 · {name}", { name: settings.detail.name }) : null);
  const canEditWorkspace = canRun(data.workspace.role);

  const loadVersions = useCallback(async () => {
    if (!workspaceApp) return;
    try {
      setVersions(await api<AppVersion[]>(`/apps/${encodeURIComponent(appRef)}/versions`));
    } catch (e) {
      setVersions({ error: (e as Error).message });
    }
  }, [appRef, workspaceApp]);
  const apply = useCallback((s: AppSettings) => {
    setSettings(s);
    setDraft(draftOf(s));
    setConflict(null);
  }, []);
  const load = useCallback(async () => {
    try {
      const s = await api<AppSettings>(`/apps/${encodeURIComponent(appRef)}/settings`);
      apply(s);
      setError(null);
      if (s.canManage) api<Person[]>("/workspace/people").then(setPeople, () => setPeople([]));
      if (s.canManage) api<AppSummary[]>("/apps").then(setCatalog, () => setCatalog([]));
    } catch (e) {
      setError({ status: (e as { status?: number }).status, message: (e as Error).message });
    }
  }, [appRef, apply]);
  useEffect(() => {
    setSettings(null);
    setDraft(null);
    void load();
    void loadVersions();
  }, [load, loadVersions]);

  // 页内锚点：数据到了以后滚到那一块，焦点给它的标题（读屏读出来到了哪）
  const scrolled = useRef<string | null>(null);
  useEffect(() => {
    if (!settings || !section || scrolled.current === section) return;
    const h = headings.current[section];
    if (!h) return;
    scrolled.current = section;
    h.closest("section")?.scrollIntoView({ behavior: scrollMotion(), block: "start" });
    h.focus({ preventScroll: true });
  }, [settings, section, versions]);

  const base = useMemo(() => (settings ? draftOf(settings) : null), [settings]);
  const fields = base && draft ? changedFields(base, draft) : [];
  const dirty = fields.length > 0;
  const problem = draft ? draftProblem(draft, fields) : null;
  const guard = useDiscardGuard({
    active: dirty,
    onDiscard: () => base && setDraft(base),
    description: t("这次对应用设置的修改不会保存。"),
  });

  if (error)
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <EmptyState
          icon={CircleAlert}
          title={error.status === 404 ? t("找不到这个应用") : t("应用设置加载失败")}
          description={error.status === 404 ? t("它可能已被删除，或作者没有分享给你。") : error.message}
          action={
            error.status === 404 ? (
              <Button onClick={() => go({ name: "apps", tab: "discover" })}>{t("查看全部应用")}</Button>
            ) : (
              <Button variant="secondary" onClick={() => void load()}>
                {t("重试")}
              </Button>
            )
          }
        />
      </div>
    );
  if (!settings || !draft || !base)
    return (
      <div className="flex flex-1 flex-col gap-4 p-6" aria-busy>
        <Skeleton className="h-8 w-56" />
        <Skeleton className="h-48 w-full max-w-(--page-col-reading) self-center" />
        <Skeleton className="h-40 w-full max-w-(--page-col-reading) self-center" />
      </div>
    );

  const d = settings.detail;
  const manage = settings.canManage;
  const canIterate = workspaceApp && d.canEdit && canEditWorkspace;
  const gone = !d.available && !settings.disabled;
  const iconShown = previewIconUrl(draft.icon, d.iconUrl);
  const currentIcon: IconDraft | null = settings.icon && settings.icon.kind !== "image" ? settings.icon : settings.icon ? { kind: "image", data: d.iconUrl ?? "" } : null;
  const sameName = manage && fields.includes("name") && !nameError(draft.name) ? catalog.find((a) => a.ref !== d.ref && a.name.trim().toLowerCase() === draft.name.trim().toLowerCase()) : undefined;
  const nameErr = fields.includes("name") ? nameError(draft.name) : null;

  const save = async (confirmed = false) => {
    if (!dirty || problem || saving) return;
    const change = fields.includes("access") ? accessChange(base.access.mode, draft.access.mode) : "same";
    if (!confirmed && change !== "same") {
      setNotifyMembers(true);
      setAccessConfirm(change);
      return;
    }
    setSaving(true);
    try {
      const s = await patch<AppSettings>(`/apps/${encodeURIComponent(appRef)}/settings`, patchOf(draft, fields, settings.updatedAt, notifyMembers));
      apply(s);
      toast.success(t("应用设置已保存"));
      void refresh().catch(() => {});
    } catch (e) {
      const err = e as { status?: number; message: string };
      if (err.status === 409) setConflict(err.message);
      else toast.error(t("保存失败：{error}", { error: err.message }));
    } finally {
      setSaving(false);
    }
  };
  const reloadAll = async () => {
    await load();
    await loadVersions();
  };
  const setScope = async (scope: string, grant: boolean, label: string) => {
    setPermBusy(scope);
    try {
      await patch(`/apps/${encodeURIComponent(appRef)}/install`, grant ? { grant: [scope] } : { revoke: [scope] });
      const s = await api<AppSettings>(`/apps/${encodeURIComponent(appRef)}/settings`);
      // 只换详情（授权状态），草稿里没保存的修改不动
      setSettings(s);
      if (grant) toast.success(t("已允许「{scope}」", { scope: label }));
      else
        toast.success(t("已撤回「{scope}」：应用再用到这项会被拒绝", { scope: label }), {
          action: { label: t("undo::撤销"), onClick: () => void setScope(scope, true, label) },
        });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setPermBusy(null);
    }
  };
  const setToolAgents = async (toolAgents: string[]) => {
    setPermBusy("tools");
    try {
      await patch(`/apps/${encodeURIComponent(appRef)}/install`, { toolAgents });
      setSettings(await api<AppSettings>(`/apps/${encodeURIComponent(appRef)}/settings`));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setPermBusy(null);
    }
  };
  const copy = async (text: string, done: string) => {
    if (await copyText(text)) toast.success(done);
    else toast.error(t("复制失败，请手动选择后复制"));
  };
  const enable = async () => {
    setEnabling(true);
    try {
      apply(await post<AppSettings>(`/apps/${encodeURIComponent(appRef)}/enable`, {}, { timeoutMs: LONG_TIMEOUT_MS }));
      toast.success(t("已重新启用，大家又能打开了"));
      void refresh().catch(() => {});
    } catch (e) {
      toast.error(t("重新启用失败：{error}", { error: (e as Error).message }));
    } finally {
      setEnabling(false);
    }
  };

  const accessLabel: Record<string, { title: string; description: string }> = {
    private: { title: t("仅自己"), description: t("只有你能打开。") },
    workspace: { title: t("工作空间所有人"), description: t("出现在每个成员的「全部应用」里，大家自己决定要不要固定。") },
    people: { title: t("指定的人"), description: t("只有你选的同事能打开。") },
  };
  const versionList = Array.isArray(versions) ? versions : [];
  const shownVersions = allVersions ? versionList : versionList.slice(0, VERSIONS_FOLDED);
  const peopleById = new Map(people.map((p) => [p.id, p]));
  const knownPeople = new Map((settings.access?.people ?? []).map((p) => [p.userId, p]));
  const addable = people.filter((p) => p.id !== d.ownerId && !draft.access.userIds.includes(p.id));
  const personName = (id: string) => peopleById.get(id)?.name || peopleById.get(id)?.email || knownPeople.get(id)?.name || knownPeople.get(id)?.email || t("未知成员");
  const editors = (settings.access?.people ?? []).filter((p) => p.permission !== "view").length;
  const more = moreActions(d, { isPlatformAdmin: !!data.isPlatformAdmin, canEditWorkspace });

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header data-slot="page-bar" data-page-width="reading" className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-divider px-4 py-3 sm:px-6">
        <div className="min-w-0 flex-1">
          <nav aria-label={t("所在位置")} className="flex min-w-0 items-center text-caption text-ink-3">
            <button type="button" className="relative hit-area flex min-w-0 rounded-xs text-ink-3 outline-none hover:text-ink focus-visible:shadow-focus" onClick={() => go({ name: "app", ref: appRef })} title={d.name}>
              <span className="min-w-0 truncate">{d.name}</span>
            </button>
            <ChevronRight aria-hidden className="size-3.5 shrink-0" />
          </nav>
          <h1 className="m-0 flex items-center gap-2 font-serif text-title-sm font-semibold text-ink">
            {t("应用设置")}
            <Badge>{t("应用")}</Badge>
          </h1>
          {/* 原来应用页外框条上的版本、来源与可见范围 */}
          <p className="m-0 mt-0.5 truncate text-caption text-ink-3">
            {d.source === "store"
              ? t("v{version} · 来自应用商店 · {author}", { version: d.version, author: d.ownerName || t("未知作者") })
              : t("v{version} · {scope}", { version: d.version, scope: d.visibility === "workspace" ? t("已分享到工作空间") : d.visibility === "folder" ? t("跟随目录") : d.mine ? t("仅自己可见") : t("作者：{name}", { name: d.ownerName || t("未知作者") }) })}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {d.available && (
            <Button size="sm" variant="secondary" onClick={() => go({ name: "app", ref: appRef })}>
              {t("打开应用")}
            </Button>
          )}
          {canIterate && (
            <Button size="sm" variant="secondary" onClick={() => setIterating(true)}>
              {t("接着改")}
            </Button>
          )}
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto" data-app-settings-scroll>
        <div className="mx-auto flex w-full max-w-(--page-col-reading) flex-col gap-4 px-3 py-5 sm:gap-5 sm:px-6 sm:py-6">
          {settings.disabled && (
            <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-warn-border bg-warn-surface px-4 py-3 text-ui text-warn-fg">
              <span className="min-w-0 flex-1 basis-60">{manage ? t("应用已停用：大家暂时打不开，数据、安装和版本都还在。") : t("作者暂时停用了这个应用，恢复后就能接着用。")}</span>
              {manage && (
                <Button size="sm" disabled={enabling} onClick={() => void enable()}>
                  {enabling && <Spinner aria-hidden className="size-3.5" />}
                  {enabling ? t("启用中…") : t("重新启用")}
                </Button>
              )}
            </div>
          )}
          {gone && (
            <div role="status" className="rounded-lg border border-border-soft bg-surface-2 px-4 py-3 text-ui text-ink-2">
              {d.unavailableReason ? t(d.unavailableReason) : t("应用不可用")}
            </div>
          )}

          <Section id="basics" title={t("基本信息")} description={t("大家在侧边栏、全部应用和应用页上看到的样子。")}>
            {manage ? (
              <div className="flex flex-col items-center gap-5 sm:flex-row sm:items-start">
                <AppIconPicker
                  name={draft.name.trim() || d.name}
                  iconUrl={iconShown}
                  draft={draft.icon}
                  current={currentIcon}
                  hasCustom={!!settings.icon}
                  onChange={(icon) => setDraft({ ...draft, icon })}
                />
                <div className="flex w-full min-w-0 flex-1 flex-col gap-4">
                  <FormRow
                    id="app-settings-name"
                    label={t("名称")}
                    error={nameErr}
                    help={sameName ? t("工作空间里已经有一个叫「{name}」的应用，大家可能分不清。", { name: sameName.name }) : t("改名不影响访问地址、数据和别人的固定。")}
                  >
                    {(a11y) => <Input {...a11y} value={draft.name} maxLength={APP_NAME_MAX + 20} autoComplete="off" onChange={(e) => setDraft({ ...draft, name: e.target.value })} />}
                  </FormRow>
                  <FormRow
                    id="app-settings-description"
                    label={t("一句话介绍")}
                    help={t("显示在全部应用和应用卡片上。")}
                    error={Array.from(draft.description).length > APP_DESCRIPTION_MAX ? t("一句话介绍最多 {max} 个字符", { max: APP_DESCRIPTION_MAX }) : null}
                    counter={<span className="tabular-nums">{Array.from(draft.description).length}/{APP_DESCRIPTION_MAX}</span>}
                  >
                    {(a11y) => <Textarea {...a11y} rows={2} value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />}
                  </FormRow>
                </div>
              </div>
            ) : (
              <div className="flex items-start gap-4">
                <AppIcon name={d.name} iconUrl={d.iconUrl} className="size-14 shrink-0 rounded-xl text-heading" />
                <div className="min-w-0">
                  <p className="m-0 text-body font-semibold break-words text-ink">{d.name}</p>
                  <p className="m-0 mt-0.5 text-ui break-words text-ink-2">{d.description || t("没有简介")}</p>
                  <p className="m-0 mt-1 text-caption text-ink-3">{d.source === "store" ? t("来自应用商店 · {author}", { author: d.ownerName || t("未知作者") }) : t("作者：{name}", { name: d.ownerName || t("未知作者") })}</p>
                </div>
              </div>
            )}
          </Section>

          {workspaceApp && settings.access && (
            <Section id="sharing" title={t("谁能用")} headingRef={(el) => (headings.current.sharing = el)} description={manage ? undefined : t("只有作者能改。")}>
              {manage ? (
                <div role="radiogroup" aria-labelledby="sharing-title" className="flex flex-col gap-2">
                  {(["private", "workspace", "people"] as const).map((mode) => (
                    <AccessOption key={mode} value={mode} checked={draft.access.mode === mode} title={accessLabel[mode].title} description={accessLabel[mode].description} onSelect={() => setDraft({ ...draft, access: { ...draft.access, mode } })}>
                      {mode === "people" && (
                        <div className="flex flex-col gap-2 border-t border-divider px-3 pt-2.5 pb-3">
                          {draft.access.userIds.length > 0 && (
                            <ul aria-label={t("已选的同事")} className="m-0 flex list-none flex-wrap gap-1.5 p-0">
                              {draft.access.userIds.map((id) => (
                                <li key={id} className="flex max-w-full items-center gap-1 rounded-full border border-border-soft bg-surface py-0.5 pr-0.5 pl-2.5 text-ui text-ink">
                                  <span className="min-w-0 truncate">{personName(id)}</span>
                                  {knownPeople.get(id) && knownPeople.get(id)!.permission !== "view" && <span className="shrink-0 text-caption text-ink-3">· {t("可以修改")}</span>}
                                  <Button
                                    size="icon-sm"
                                    variant="ghost"
                                    className="size-6 shrink-0 rounded-full"
                                    aria-label={t("移除 {name}", { name: personName(id) })}
                                    onClick={() => setDraft({ ...draft, access: { ...draft.access, userIds: draft.access.userIds.filter((x) => x !== id) } })}
                                  >
                                    <X className="size-3.5" />
                                  </Button>
                                </li>
                              ))}
                            </ul>
                          )}
                          {addable.length > 0 ? (
                            <MemberPicker
                              id="app-settings-add-person"
                              people={addable}
                              value={adding}
                              label={t("添加同事")}
                              placeholder={t("搜索名字或邮箱")}
                              onChange={(id) => {
                                if (!id) return;
                                setDraft({ ...draft, access: { ...draft.access, userIds: [...draft.access.userIds, id] } });
                                setAdding("");
                              }}
                            />
                          ) : (
                            <p className="m-0 text-caption text-ink-3">{people.length <= 1 ? t("工作空间里还没有其他成员。") : t("已经选了所有成员。")}</p>
                          )}
                          {!draft.access.userIds.length && <p className="m-0 text-caption text-warn-fg">{t("请至少选一位同事")}</p>}
                        </div>
                      )}
                    </AccessOption>
                  ))}
                  {settings.access.folder && (
                    <p className="m-0 text-caption text-ink-3">{t("应用放在目录「{folder}」里：目录的分享对它同样生效。", { folder: settings.access.folder.name })}</p>
                  )}
                  {draft.access.mode === "workspace" && editors > 0 && <p className="m-0 text-caption text-ink-3">{editors === 1 ? t("另有 1 位同事可以修改这个应用（在分享里给的），保持不变。") : t("另有 {n} 位同事可以修改这个应用（在分享里给的），保持不变。", { n: editors })}</p>}
                </div>
              ) : (
                <p className="m-0 text-ui text-ink-2">
                  <span className="font-semibold text-ink">{accessLabel[settings.access.mode].title}</span>
                  {" · "}
                  {settings.access.mode === "workspace" ? t("工作空间的成员都能打开。") : settings.access.mode === "people" ? t("作者选的同事能打开，你在其中。") : t("只有作者能打开。")}
                </p>
              )}
            </Section>
          )}

          <Section id="permissions" title={t("它能做什么")} headingRef={(el) => (headings.current.permissions = el)} description={t("这个应用打开时会用到的能力。下面是你自己的设置，只影响你，点了立即生效。")}>
            {d.permissions.length === 0 ? (
              <p className="m-0 text-ui text-ink-3">{t("这个应用不需要任何权限，只是一个页面。")}</p>
            ) : (
              <ul className="m-0 flex list-none flex-col p-0">
                {d.permissions.map((p) => {
                  const granted = d.install.grantedScopes.includes(p.scope);
                  const revoked = d.install.revokedScopes.includes(p.scope);
                  return (
                    <li key={p.scope} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-divider py-2.5 first:border-t-0 first:pt-0 last:pb-0">
                      <span className="min-w-0 flex-1 basis-48 text-ui break-words text-ink">{p.label}</span>
                      <Badge variant={granted ? "ok" : "warn"}>{granted ? t("perm::已允许") : revoked ? t("perm::已撤回") : t("perm::还没允许")}</Badge>
                      {d.install.installed && d.available && (
                        <Button size="sm" variant={granted ? "ghost" : "secondary"} disabled={permBusy !== null} onClick={() => void setScope(p.scope, !granted, p.label)}>
                          {permBusy === p.scope && <Spinner aria-hidden className="size-3.5" />}
                          {granted ? t("perm::撤回") : t("perm::允许")}
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            {!d.install.installed && d.permissions.length > 0 && d.available && (
              <p className="m-0 mt-3 flex flex-wrap items-center gap-2 text-caption text-ink-3">
                {t("你还没打开过这个应用：第一次打开时会请你确认这些权限。")}
                <Button size="sm" variant="link" className="h-auto p-0 text-caption" onClick={() => go({ name: "app", ref: appRef })}>
                  {t("打开应用")}
                </Button>
              </p>
            )}
            {d.install.installed && d.manifest.tools.length > 0 && (
              <div className="mt-4 flex flex-col gap-2 border-t border-divider pt-3">
                <p className="m-0 text-ui font-semibold text-ink">{t("给 Agent 用的工具")}</p>
                <AppToolAgentsView detail={d} busy={permBusy !== null} onChange={(ids) => void setToolAgents(ids)} />
              </div>
            )}
          </Section>

          {workspaceApp && (
            <Section id="versions" title={t("版本")} headingRef={(el) => (headings.current.versions = el)} description={d.canEdit ? t("每次发布都会留一个版本。回到某个版本会把它重新发布成新版本，之后的版本都还在。") : t("每次发布都会留一个版本。")}>
              {versions === null ? (
                <Skeleton className="h-24 w-full" />
              ) : "error" in versions ? (
                <p role="alert" className="m-0 flex flex-wrap items-center gap-2 text-ui text-err-fg">
                  {t("版本加载失败：{error}", { error: versions.error })}
                  <Button size="sm" variant="secondary" onClick={() => void loadVersions()}>
                    {t("重试")}
                  </Button>
                </p>
              ) : (
                <>
                  <ul aria-label={t("版本")} className="m-0 flex list-none flex-col p-0">
                    {shownVersions.map((v) => (
                      <li key={v.version} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-divider py-2.5 first:border-t-0 first:pt-0">
                        <span className="w-9 shrink-0 font-mono text-ui font-semibold tabular-nums text-ink">v{v.version}</span>
                        <span className="min-w-0 flex-1 basis-48">
                          <span className="block text-ui break-words text-ink">{versionTitle(v)}</span>
                          <span className="block text-caption text-ink-3" title={formatFullTime(v.publishedAt)}>
                            {[formatListTime(v.publishedAt), v.publishedByName || t("未知成员")].join(" · ")}
                            {!v.restorable && !v.current && <> · {t("构建文件已清理，不能回到这一版")}</>}
                          </span>
                        </span>
                        {v.current ? (
                          <Badge variant="ok">{t("当前版本")}</Badge>
                        ) : (
                          d.canEdit &&
                          canEditWorkspace &&
                          d.available &&
                          v.restorable && (
                            <Button size="sm" variant="ghost" onClick={() => setRollbackTo(v)}>
                              {t("回到这个版本")}
                            </Button>
                          )
                        )}
                      </li>
                    ))}
                  </ul>
                  {versionList.length > VERSIONS_FOLDED && (
                    <Button size="sm" variant="link" className="mt-1 h-auto p-0" aria-expanded={allVersions} onClick={() => setAllVersions((x) => !x)}>
                      {allVersions ? t("收起") : t("显示全部 {n} 个版本", { n: versionList.length })}
                    </Button>
                  )}
                </>
              )}
              {d.available && d.url && (
                <AppEmbedPanel
                  url={d.url}
                  open={embedOpen}
                  onToggle={() => setEmbedOpen((x) => !x)}
                  onCopy={(text, done) => void copy(text, done)}
                  onChangeAddress={d.canEdit && canEditWorkspace && d.address ? () => setAddressing(true) : undefined}
                />
              )}
            </Section>
          )}

          {more.length > 0 && (
            <Section id="more" title={t("更多")}>
              <div className="flex flex-col">
                {more.map((m) => (
                  <div key={m.action} className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-divider py-3 first:border-t-0 first:pt-0 last:pb-0">
                    <p className="m-0 min-w-0 flex-1 basis-64 text-ui text-ink-2">
                      {m.action === "template"
                        ? t("把当前版本的源码存成团队模板，成员能从它起步做自己的应用；这个应用不受影响。")
                        : m.action === "list"
                          ? t("把当前版本的快照放进应用商店，所有工作空间的成员都能安装；之后再发布不影响商店里的那份。")
                          : t("卸载只影响你自己：从侧边栏移除，清除你给它的授权；你在应用里的数据会保留。")}
                    </p>
                    <Button size="sm" variant="secondary" onClick={() => (m.action === "template" ? setTemplating(true) : m.action === "list" ? setListing(true) : setUninstalling(true))}>
                      {m.label}
                    </Button>
                  </div>
                ))}
              </div>
            </Section>
          )}

          {manage && (
            <Section id="danger" title={t("停用与删除")}>
              <div className="flex flex-col gap-3">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                  <p className="m-0 min-w-0 flex-1 basis-64 text-ui text-ink-2">
                    {settings.disabled ? t("应用已停用。重新启用后回到原地址，还是现在这个版本。") : t("停用后大家暂时打不开，数据、安装和版本都保留，随时可以重新启用。")}
                  </p>
                  {settings.disabled ? (
                    <Button size="sm" variant="secondary" disabled={enabling} onClick={() => void enable()}>
                      {enabling ? t("启用中…") : t("重新启用")}
                    </Button>
                  ) : (
                    <Button size="sm" variant="secondary" onClick={() => setDisabling(true)}>
                      {t("停用")}
                    </Button>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-divider pt-3">
                  <p className="m-0 min-w-0 flex-1 basis-64 text-ui text-ink-2">{t("删除后不能恢复。")}</p>
                  <Button size="sm" variant="danger-soft" onClick={() => setDeleting(true)}>
                    {t("删除应用")}
                  </Button>
                </div>
              </div>
            </Section>
          )}
        </div>
      </div>

      {dirty && (
        <div
          role="region"
          aria-label={t("未保存的修改")}
          data-app-settings-savebar
          className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-t border-divider bg-surface px-4 py-2.5 sm:px-6 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-2 motion-safe:duration-base motion-safe:ease-standard"
        >
          <span aria-live="polite" className={cn("min-w-0 flex-1 basis-40 text-caption", conflict || problem ? "text-err-fg" : "text-ink-2")}>
            {conflict ?? problem ?? unsavedLabel(fields.length)}
          </span>
          {conflict ? (
            <Button size="sm" variant="secondary" onClick={() => void reloadAll()}>
              {t("重新载入")}
            </Button>
          ) : (
            <>
              <Button size="sm" variant="ghost" disabled={saving} onClick={() => setDraft(base)}>
                {t("undo::撤销")}
              </Button>
              <Button size="sm" disabled={saving || !!problem} onClick={() => void save()}>
                {saving && <Spinner aria-hidden className="size-3.5" />}
                {saving ? t("保存中…") : t("保存")}
              </Button>
            </>
          )}
        </div>
      )}

      <ConfirmDialog
        open={accessConfirm !== null}
        onClose={() => setAccessConfirm(null)}
        tone="primary"
        title={accessConfirm === "widen" ? t("让更多人能用「{name}」？", { name: draft.name.trim() || d.name }) : t("收紧「{name}」的使用范围？", { name: draft.name.trim() || d.name })}
        description={
          accessConfirm === "widen" ? (
            draft.access.mode === "workspace" ? (
              <span className="flex flex-col gap-3">
                <span>{t("工作空间的每个成员都能在「全部应用」里找到并打开它；应用以每个人自己的权限运行。")}</span>
                <label className="flex items-center gap-2 text-ui text-ink">
                  <Checkbox checked={notifyMembers} onCheckedChange={(v) => setNotifyMembers(v === true)} />
                  {t("通知工作空间成员")}
                </label>
              </span>
            ) : (
              t("选中的同事会收到通知，并能在「全部应用」里找到并打开它。")
            )
          ) : (
            t("不在新范围里的人马上就打不开了（已经固定的会显示「已不再分享」），他们在应用里的数据会保留。")
          )
        }
        confirmLabel={t("保存")}
        errorPrefix={t("保存失败：")}
        onConfirm={async () => {
          setAccessConfirm(null);
          await save(true);
        }}
      />
      <ConfirmDialog
        open={!!rollbackTo}
        onClose={() => setRollbackTo(null)}
        tone="primary"
        title={t("回到 v{version}？", { version: rollbackTo?.version ?? 0 })}
        description={t("会把 v{version} 重新发布成 v{next}，所有人打开的都是这一版的内容；之后的版本都还在，用户的数据不受影响。", { version: rollbackTo?.version ?? 0, next: d.version + 1 })}
        confirmLabel={t("回到这个版本")}
        errorPrefix={t("没能回到这个版本：")}
        successMessage={t("已回到 v{version} 的内容，现在是 v{next}", { version: rollbackTo?.version ?? 0, next: d.version + 1 })}
        onConfirm={async () => {
          await post(`/apps/${encodeURIComponent(appRef)}/rollback`, { version: rollbackTo!.version, from: d.version }, { timeoutMs: LONG_TIMEOUT_MS });
          await reloadAll();
          void refresh().catch(() => {});
        }}
      />
      <ConfirmDialog
        open={disabling}
        onClose={() => setDisabling(false)}
        title={t("停用「{name}」？", { name: d.name })}
        description={t("停用后约 1–2 分钟内地址就打不开了，所有人（包括固定了它的）暂时用不了。数据、安装和版本都保留，随时可以重新启用。")}
        confirmLabel={t("停用")}
        errorPrefix={t("停用失败：")}
        successMessage={t("已停用")}
        onConfirm={async () => {
          apply(await post<AppSettings>(`/apps/${encodeURIComponent(appRef)}/disable`, {}, { timeoutMs: LONG_TIMEOUT_MS }));
          void refresh().catch(() => {});
        }}
      />
      <ConfirmDialog
        open={deleting}
        onClose={() => setDeleting(false)}
        title={t("删除「{name}」？", { name: d.name })}
        description={
          <span className="flex flex-col gap-2">
            <span>{t("会一起删除，不能恢复：")}</span>
            <span className="flex flex-col gap-0.5 pl-3">
              <span>· {d.installs === 1 ? t("1 个人的安装（会从侧边栏消失）") : t("{n} 个人的安装（会从侧边栏消失）", { n: d.installs })}</span>
              <span>· {settings.dataTables === 1 ? t("应用里的 1 张数据表（所有人的应用数据）") : t("应用里的 {n} 张数据表（所有人的应用数据）", { n: settings.dataTables })}</span>
              <span>· {versionList.length === 1 ? t("1 个版本和访问地址") : t("全部 {n} 个版本和访问地址", { n: versionList.length || d.versions })}</span>
            </span>
            {d.listed && <span>{t("应用商店里的那一份不受影响。")}</span>}
          </span>
        }
        confirmLabel={t("删除")}
        errorPrefix={t("删除失败：")}
        successMessage={t("应用已删除")}
        onConfirm={async () => {
          await del(`/assets/${appRef.slice(4)}`);
          guard.release();
          await refresh().catch(() => {});
          go({ name: "apps", tab: "mine" });
        }}
      />
      <ConfirmDialog
        open={listing}
        onClose={() => setListing(false)}
        tone="primary"
        title={t("上架到应用商店？")}
        description={t("「{name}」当前版本的快照会出现在所有工作空间的「全部应用」里，任何成员都能安装。之后作者再发布不会影响商店里的版本。", { name: d.name })}
        confirmLabel={t("上架")}
        errorPrefix={t("上架失败：")}
        successMessage={t("已上架到应用商店，所有工作空间的成员都能在「全部应用」里安装")}
        onConfirm={async () => {
          await post("/store/listings", { ref: appRef }, { timeoutMs: LONG_TIMEOUT_MS });
          await load();
        }}
      />
      <ConfirmDialog
        open={uninstalling}
        onClose={() => setUninstalling(false)}
        title={t("卸载「{name}」？", { name: d.name })}
        description={t("会从侧边栏移除，并清除你给它的授权、Agent 绑定和工具设置；你在应用里的数据会保留，重新安装时需要再次授权。")}
        confirmLabel={t("卸载")}
        errorPrefix={t("卸载失败：")}
        successMessage={t("已卸载")}
        onConfirm={async () => {
          await del(`/apps/${encodeURIComponent(appRef)}/install`);
          guard.release();
          await refresh().catch(() => {});
          go({ name: "apps", tab: "installed" });
        }}
      />
      {templating && <SaveTemplateDialog detail={d} onClose={() => setTemplating(false)} />}
      {guard.dialog}
      {iterating && <CreateAppDialog initial={{ mode: "iterate", appId: appRef.slice(4) }} onClose={() => setIterating(false)} />}
      {addressing && <AppAddressDialog detail={d} onClose={() => setAddressing(false)} onChanged={() => reloadAll()} />}
    </div>
  );
}
