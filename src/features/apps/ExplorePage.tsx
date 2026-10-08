import { useCallback, useEffect, useState } from "react";
import { useConfirm } from "@/components/useConfirm";
import { Compass, Hammer, Loader2, Plus, X } from "lucide-react";
import { toast } from "sonner";
import { api, del } from "@/api";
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
import { CreateAppDialog } from "./CreateAppDialog";
import { BUILTIN_TEMPLATES, type CreateMode } from "./creation";
import { APP_TAB_LABEL, appsForTab, discoverSections } from "./model";
import { t } from "@/lib/i18n";

const EMPTY: Record<AppTab, { title: string; description: string }> = {
  discover: { title: t("还没有可以安装的应用"), description: t("应用商店上架的应用，以及工作空间成员分享的应用，都会出现在这里。") },
  mine: { title: t("你还没有做过应用"), description: t("用一句话描述想要的应用，Agent 会在会话里把它做出来，发布后自动固定到侧边栏，之后随时可以接着改。") },
  installed: { title: t("还没有安装应用"), description: t("在「推荐」里挑一个装上，它会固定到侧边栏。") },
};

const BUILD_MODE_LABEL: Record<AppBuild["mode"], string> = { describe: t("新应用"), template: t("从模板"), iterate: t("修改") };

type Creating = { mode?: CreateMode; appId?: string; description?: string } | null;

/** 探索应用 #/apps（spec 2026-10-06 §6）：推荐（空间内分享）/ 我的（制作中 + 我做的）/ 已安装；右上角「创建应用」。 */
export function ExplorePage({ tab, refresh, role }: { tab: AppTab; refresh: () => Promise<void>; role: Workspace["role"] }) {
  const [list, setList] = useState<AppSummary[] | null>(null);
  const [builds, setBuilds] = useState<AppBuild[]>([]);
  const [creating, setCreating] = useState<Creating>(null);
  const editable = canEdit(role);
  const load = useCallback(async () => {
    try {
      setList(await api<AppSummary[]>("/apps"));
    } catch (e) {
      toast.error(t("应用列表加载失败：{error}", { error: (e as Error).message }));
      setList([]);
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
        title={t("探索应用")}
        description={t("应用是 Kumi 的扩展：由 Agent 做出来，装上后固定在侧边栏，以你的身份使用 Agent、数据与资产。")}
        actions={
          editable ? (
            <Button onClick={() => setCreating({})}>
              <Plus />
              {t("创建应用")}
            </Button>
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
                {b.running ? <Loader2 className="size-4 shrink-0 animate-spin text-ink-3" aria-label={t("Agent 正在做")} /> : <Hammer className="size-4 shrink-0 text-ink-3" aria-hidden />}
                <button type="button" className="min-w-0 flex-1 text-left outline-none focus-visible:shadow-focus" onClick={() => go({ name: "chat", sessionId: b.sessionId })}>
                  <span className="block truncate text-ui font-medium text-ink">{b.title || t("未命名")}</span>
                  <span className="block truncate text-caption text-ink-3">
                    {BUILD_MODE_LABEL[b.mode]} · {b.running ? t("Agent 正在做") : t("还没有发布")} ·{" "}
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
      {!list ? (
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
                <div className="flex max-w-xl flex-col items-center gap-3">
                  <Button onClick={() => setCreating({})}>
                    <Plus />
                    {t("创建第一个应用")}
                  </Button>
                  <div className="flex flex-wrap justify-center gap-1.5">
                    {BUILTIN_TEMPLATES.slice(0, 4).map((tpl) => (
                      <Button key={tpl.id} size="sm" variant="ghost" title={tpl.summary} onClick={() => setCreating({ mode: "describe", description: tpl.prompt })}>
                        {tpl.title}
                      </Button>
                    ))}
                  </div>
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
      {confirmEl}
    </div>
  );
}
