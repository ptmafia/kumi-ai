import { useCallback, useEffect, useState } from "react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useConfirm } from "@/components/useConfirm";
import { Compass, Hammer, LayoutTemplate, MoreHorizontal, Loader2, Plus, X } from "lucide-react";
import { toast } from "sonner";
import { api, del } from "@/api";
import type { AppCreateReadiness } from "../../../shared/types";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { openKumiBuild } from "@/features/home/openKumi";
import type { AppBuild, AppSummary, Workspace } from "../../../shared/types";
import { go } from "@/app/useRoute";
import type { AppTab } from "@/app/routes";
import { canEdit } from "@/app/permissions";
import { EmptyState } from "@/components/EmptyState";
import { FilterChips } from "@/components/FilterChips";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { formatFullTime, formatListTime } from "@/lib/format";
import { ShareDialog } from "../assets/ShareDialog";
import { AppCard } from "./AppCard";
import { AppPreviewDialog } from "./AppPreviewDialog";
import { CreateAppDialog, Readiness } from "./CreateAppDialog";
import { BUILTIN_TEMPLATES, type CreateMode } from "./creation";
import { TEMPLATE_ICONS } from "./CreateAppDialog";
import { APP_TAB_LABEL, appsForTab, discoverSections } from "./model";
import { Badge } from "@/components/ui/badge";
import { MODULE_ICON, exploreModuleCards } from "@/features/modules/entries";
import { useModules } from "@/features/modules/useModules";
import { t } from "@/lib/i18n";

const EMPTY: Record<AppTab, { title: string; description: string }> = {
  discover: { title: t("还没有可以安装的应用"), description: t("应用商店上架的应用，以及工作空间成员分享的应用，都会出现在这里。") },
  mine: { title: t("你还没有做过应用"), description: t("点「新建应用」告诉 Kumi 你要做什么，或从下面的例子开始。它会在会话里把应用做出来，发布后固定在「工作空间」菜单里，之后随时可以接着改。") },
  installed: { title: t("还没有安装应用"), description: t("在「推荐」里挑一个装上，它会固定在「工作空间」菜单里。") },
};

const BUILD_MODE_LABEL: Record<AppBuild["mode"], string> = { describe: t("新应用"), template: t("从模板"), iterate: t("修改") };

type Creating = { mode?: CreateMode; appId?: string; description?: string } | null;

/**
 * 探索应用 #/apps（spec 2026-10-06 §6）：推荐（空间内分享）/ 我的（制作中 + 我做的）/ 已安装。
 * 右上角「新建应用」打开 Kumi 的应用搭建（设计 §4.6）：先查创建前置条件，不满足时照旧说明缺什么。
 * 一致性审查附录 A-12：只留「新建应用」一个主入口；模板是「我的」空状态里的示例（点了预填一句）；
 * 把资产库里现成的页面发布成应用这类少用的做法收进旁边的「⋯ → 从模板或资产创建…」，不再和主按钮并列。
 */
export function ExplorePage({ tab, refresh, role, workspaceId }: { tab: AppTab; refresh: () => Promise<void>; role: Workspace["role"]; workspaceId: string }) {
  // 「探索」最上面一节「Kumi 自带」（静态稿 01）：开着的官方模块，点开进模块列表；随 Kumi 版本更新，不用安装
  const modules = exploreModuleCards(useModules(workspaceId));
  const [list, setList] = useState<AppSummary[] | null>(null);
  const [builds, setBuilds] = useState<AppBuild[]>([]);
  const [creating, setCreating] = useState<Creating>(null);
  const editable = canEdit(role);
  /** 新建应用前查到的前置条件没满足：说明缺什么 */
  const [notReady, setNotReady] = useState<AppCreateReadiness | null>(null);
  const newApp = async (prefill?: string) => {
    try {
      const r = await api<AppCreateReadiness>("/apps/create/readiness");
      if (!r.canCreate) return setNotReady(r);
      openKumiBuild("app", prefill ? { prefill } : {});
    } catch (e) {
      toast.error(t("加载失败：{error}", { error: (e as Error).message }));
    }
  };
  // 加载失败：就地说明原因 + 「重试」（门槛 M01），不当成「还没有应用」
  const [loadError, setLoadError] = useState("");
  const load = useCallback(async () => {
    try {
      setLoadError("");
      setList(await api<AppSummary[]>("/apps"));
    } catch (e) {
      setLoadError((e as Error).message);
      setList(null);
    }
  }, []);
  const loadBuilds = useCallback(async () => {
    if (!editable) return;
    // 制作中只是辅助信息：加载失败不打扰
    setBuilds(await api<AppBuild[]>("/apps/builds").catch(() => []));
  }, [editable]);
  useEffect(() => void load(), [load]);
  useEffect(() => {
    if (tab === "mine") void loadBuilds();
  }, [tab, loadBuilds]);

  // 分享：应用的可见性 / 授权即资产的（spec 2026-10-07-asset-governance-design.md §9.3）；只有空间应用（res:）能分享
  const [sharing, setSharing] = useState<AppSummary | null>(null);
  const [previewing, setPreviewing] = useState<AppSummary | null>(null);
  // 卸载先确认（与应用页 ⋯ 菜单一致，设计走查 D-07）
  const [confirmEl, ask] = useConfirm();
  const uninstall = (a: AppSummary) =>
    ask({
      title: t("卸载「{name}」？", { name: a.name }),
      description: t("会从侧边栏移除，并清除你给它的授权、Agent 绑定和工具设置；你在应用里的数据会保留，重新安装时需要再次授权。"),
      confirmLabel: t("卸载"),
      errorPrefix: t("卸载失败："),
      successMessage: t("已卸载"),
      onConfirm: async () => {
        await del(`/apps/${encodeURIComponent(a.ref)}/install`);
        await Promise.all([load(), refresh().catch(() => {})]);
      },
    });
  const dismiss = async (b: AppBuild) => {
    try {
      await del(`/apps/builds/${encodeURIComponent(b.sessionId)}`);
      setBuilds((list) => list.filter((x) => x.sessionId !== b.sessionId));
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const shown = list ? appsForTab(list, tab) : [];
  const showBuilds = tab === "mine" && builds.length > 0;
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <PageHeader
        title={t("全部应用")}
        description={t("应用是 Kumi 的扩展：告诉 Kumi 你要做什么就能做出来，装上后固定在「工作空间」菜单里，以你的身份使用数据、资产和 Agent。")}
        actions={
          editable ? (
            <div className="flex items-center gap-1">
              {/* 「新建应用」与 ⋯ 始终在页头同一行（UX 审查 #27）；空状态里只放示例芯片，不再重复主按钮 */}
              <Button onClick={() => void newApp()} data-apps-new>
                <Plus />
                {t("entry::新建应用")}
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon" aria-label={t("更多新建方式")} data-apps-more>
                    <MoreHorizontal />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onSelect={() => setCreating({})} data-apps-from-template>
                    <LayoutTemplate />
                    {t("从模板或资产创建…")}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          ) : undefined
        }
      >
        <FilterChips
          aria-label={t("应用分类")}
          value={tab}
          onChange={(k) => go({ name: "apps", tab: k })}
          options={(Object.keys(APP_TAB_LABEL) as AppTab[]).map((k) => ({ value: k, label: APP_TAB_LABEL[k] }))}
        />
      </PageHeader>
      {showBuilds && (
        <section className="mx-4 mb-6 md:mx-8">
          <h2 className="mt-1 mb-2.5 text-ui font-semibold text-ink-2">{t("制作中")}</h2>
          <ul aria-label={t("制作中")} className="m-0 flex list-none flex-col rounded-lg border border-border-soft bg-surface p-0">
            {builds.map((b) => (
              <li key={b.sessionId} className="flex items-center gap-3 border-b border-divider px-4 py-2.5 last:border-b-0">
                {b.running ? <Loader2 className="size-4 shrink-0 animate-spin text-ink-3" aria-label={t("Kumi 正在做")} /> : <Hammer className="size-4 shrink-0 text-ink-3" aria-hidden />}
                <button type="button" className="relative hit-area min-w-0 flex-1 text-left outline-none focus-visible:shadow-focus" onClick={() => go({ name: "chat", sessionId: b.sessionId })}>
                  <span className="block truncate text-ui font-medium text-ink">{b.title || t("未命名")}</span>
                  <span className="block truncate text-caption text-ink-3">
                    {BUILD_MODE_LABEL[b.mode]} · {b.running ? t("Kumi 正在做") : t("还没有发布")} ·{" "}
                    <span title={formatFullTime(b.updatedAt)}>{formatListTime(b.updatedAt)}</span>
                  </span>
                </button>
                <Button size="sm" variant="secondary" onClick={() => go({ name: "chat", sessionId: b.sessionId })}>
                  {t("回到会话")}
                </Button>
                <Button size="icon-sm" variant="ghost" aria-label={t("从制作中移除「{name}」", { name: b.title })} title={t("从制作中移除（会话保留）")} onClick={() => void dismiss(b)}>
                  <X />
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {tab === "discover" && modules.length > 0 && (
        <section data-kumi-modules className="mx-4 mb-6 md:mx-8">
          <h2 className="mt-1 mb-2.5 flex items-center gap-2 text-ui font-semibold text-ink-2">
            {t("Kumi 自带")}
            <Badge variant="info">{t("官方")}</Badge>
          </h2>
          <ul aria-label={t("Kumi 自带")} className="m-0 grid list-none grid-cols-1 gap-3.5 p-0 sm:grid-cols-2 xl:grid-cols-3">
            {modules.map((m) => {
              const Icon = MODULE_ICON[m.id];
              return (
                <li key={m.id}>
                  <button
                    type="button"
                    data-module-card={m.id}
                    onClick={() => go(m.route)}
                    className="flex h-full w-full items-start gap-3 rounded-lg border border-border-soft bg-surface p-4 text-left outline-none transition-colors duration-fast ease-standard hover:border-border-strong hover:bg-hover/60 focus-visible:shadow-focus"
                  >
                    <span aria-hidden className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent-ink">
                      <Icon className="size-5" />
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="truncate text-ui font-semibold text-ink">{m.label}</span>
                      <span className="line-clamp-2 text-caption text-ink-2">{m.description}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {loadError ? (
        <div role="alert" className="mx-4 md:mx-8 flex flex-wrap items-center gap-3 rounded-md bg-err-surface px-3 py-2 text-ui text-err-fg">
          <span className="min-w-0 flex-1">{t("应用列表加载失败：{error}", { error: loadError })}</span>
          <Button size="sm" variant="secondary" onClick={() => void load()}>
            {t("重试")}
          </Button>
        </div>
      ) : !list ? (
        <div className="mx-4 md:mx-8 grid grid-cols-1 gap-3.5 sm:grid-cols-2 xl:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-36" />
          ))}
        </div>
      ) : shown.length === 0 ? (
        showBuilds ? null : (
          <EmptyState
            className="flex-none"
            icon={Compass}
            title={EMPTY[tab].title}
            description={EMPTY[tab].description}
            action={
              tab === "mine" && editable ? (
                // 示例做成带图标的可点芯片（UX 审查 #27）：点了带着这句需求去新建
                <div className="flex max-w-xl flex-wrap justify-center gap-2" data-apps-templates>
                  {BUILTIN_TEMPLATES.slice(0, 4).map((tpl) => {
                    const Icon = TEMPLATE_ICONS[tpl.icon] ?? LayoutTemplate;
                    return (
                      <button
                        key={tpl.id}
                        type="button"
                        title={tpl.summary}
                        onClick={() => void newApp(tpl.prompt)}
                        className="inline-flex items-center gap-1.5 rounded-full border border-border-soft bg-surface px-3 py-1.5 text-ui text-ink-2 outline-none transition-colors duration-fast hover:border-border-strong hover:bg-hover hover:text-ink focus-visible:shadow-focus"
                      >
                        <Icon aria-hidden className="size-4 text-ink-3" />
                        {tpl.title}
                      </button>
                    );
                  })}
                </div>
              ) : undefined
            }
          />
        )
      ) : (
        (tab === "discover" ? discoverSections(list) : [{ title: showBuilds ? t("已发布") : "", apps: shown }]).map((section) => (
          <section key={section.title || tab} className="mx-4 md:mx-8 mb-6">
            {section.title && <h2 className="mt-1 mb-2.5 text-ui font-semibold text-ink-2">{section.title}</h2>}
            <ul aria-label={section.title || t("nav::应用")} className="m-0 grid list-none grid-cols-1 gap-3.5 p-0 sm:grid-cols-2 xl:grid-cols-3">
              {section.apps.map((a) => (
                <li key={a.ref}>
                  <AppCard
                    app={a}
                    onOpen={() => go({ name: "app", ref: a.ref })}
                    onShare={a.mine && a.ref.startsWith("res:") ? () => setSharing(a) : undefined}
                    onUninstall={() => uninstall(a)}
                    onPreview={() => setPreviewing(a)}
                    onIterate={editable && a.canEdit && a.source === "workspace" && a.available ? () => setCreating({ mode: "iterate", appId: a.ref.slice(4) }) : undefined}
                  />
                </li>
              ))}
            </ul>
          </section>
        ))
      )}
      {previewing && <AppPreviewDialog app={previewing} onClose={() => setPreviewing(null)} onOpen={() => go({ name: "app", ref: previewing.ref })} />}
      {sharing && (
        <ShareDialog
          assetId={sharing.ref.slice(4)}
          name={sharing.name}
          kind="app"
          onClose={() => setSharing(null)}
          onSaved={() => void Promise.all([load(), refresh().catch(() => {})])}
        />
      )}
      {creating && (
        <CreateAppDialog
          initial={creating}
          onClose={() => setCreating(null)}
          onPublished={() => void Promise.all([load(), refresh().catch(() => {})])}
        />
      )}
      {notReady && (
        <Dialog open onOpenChange={(o) => !o && setNotReady(null)}>
          <DialogContent size="sm">
            <DialogHeader>
              <DialogTitle>{t("entry::新建应用")}</DialogTitle>
            </DialogHeader>
            <DialogBody>
              <Readiness ready={notReady} onClose={() => setNotReady(null)} />
            </DialogBody>
            <DialogFooter>
              <Button variant="secondary" onClick={() => setNotReady(null)}>
                {t("关闭")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
      {confirmEl}
    </div>
  );
}
