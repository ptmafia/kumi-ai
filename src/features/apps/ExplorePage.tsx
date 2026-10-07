import { useCallback, useEffect, useState } from "react";
import { Compass } from "lucide-react";
import { toast } from "sonner";
import { api, del } from "@/api";
import type { AppSummary } from "../../../shared/types";
import { go } from "@/app/useRoute";
import type { AppTab } from "@/app/routes";
import { EmptyState } from "@/components/EmptyState";
import { FilterChips } from "@/components/FilterChips";
import { PageHeader } from "@/components/PageHeader";
import { Skeleton } from "@/components/ui/skeleton";
import { ShareDialog } from "../assets/ShareDialog";
import { AppCard } from "./AppCard";
import { APP_TAB_LABEL, appsForTab, discoverSections } from "./model";
import { t } from "@/lib/i18n";

const EMPTY: Record<AppTab, { title: string; description: string }> = {
  discover: { title: t("还没有可以安装的应用"), description: t("应用商店上架的应用，以及同空间成员分享的应用，都会出现在这里。") },
  mine: { title: t("你还没有做过应用"), description: t("在对话里让开了沙箱工具的 Agent「做一个应用」，发布后就会出现在这里，并自动固定到菜单。") },
  installed: { title: t("还没有安装应用"), description: t("在「推荐」里挑一个装上，它会固定到左侧菜单。") },
};

/** 探索应用 #/apps（spec 2026-10-06 §6）：推荐（空间内分享）/ 我的 / 已安装。 */
export function ExplorePage({ tab, refresh }: { tab: AppTab; refresh: () => Promise<void> }) {
  const [list, setList] = useState<AppSummary[] | null>(null);
  const load = useCallback(async () => {
    try {
      setList(await api<AppSummary[]>("/apps"));
    } catch (e) {
      toast.error(t("应用列表加载失败：{error}", { error: (e as Error).message }));
      setList([]);
    }
  }, []);
  useEffect(() => void load(), [load]);

  // 分享：应用的可见性 / 授权即资产的（spec 2026-10-07-asset-governance-design.md §9.3）；只有空间应用（res:）能分享
  const [sharing, setSharing] = useState<AppSummary | null>(null);
  const uninstall = async (a: AppSummary) => {
    try {
      await del(`/apps/${encodeURIComponent(a.ref)}/install`);
      await Promise.all([load(), refresh().catch(() => {})]);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const shown = list ? appsForTab(list, tab) : [];
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <PageHeader title={t("探索应用")} description={t("应用是 Studio 的扩展：由 Agent 做出来，装上后固定在菜单里，以你的身份调用 Agent、数据与资产。")}>
        <FilterChips
          aria-label={t("应用分类")}
          value={tab}
          onChange={(k) => go({ name: "apps", tab: k })}
          options={(Object.keys(APP_TAB_LABEL) as AppTab[]).map((k) => ({ value: k, label: APP_TAB_LABEL[k] }))}
        />
      </PageHeader>
      {!list ? (
        <div className="mx-4 md:mx-8 grid grid-cols-1 gap-3.5 sm:grid-cols-2 xl:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-36" />
          ))}
        </div>
      ) : shown.length === 0 ? (
        <EmptyState className="flex-none" icon={Compass} title={EMPTY[tab].title} description={EMPTY[tab].description} />
      ) : (
        (tab === "discover" ? discoverSections(list) : [{ title: "", apps: shown }]).map((section) => (
          <section key={section.title || tab} className="mx-4 md:mx-8 mb-6">
            {section.title && <h2 className="mt-1 mb-2.5 text-ui font-semibold text-ink-2">{section.title}</h2>}
            <ul aria-label={section.title || t("nav::应用")} className="m-0 grid list-none grid-cols-1 gap-3.5 p-0 sm:grid-cols-2 xl:grid-cols-3">
              {section.apps.map((a) => (
                <li key={a.ref}>
                  <AppCard
                    app={a}
                    onOpen={() => go({ name: "app", ref: a.ref })}
                    onShare={a.mine && a.ref.startsWith("res:") ? () => setSharing(a) : undefined}
                    onUninstall={() => void uninstall(a)}
                  />
                </li>
              ))}
            </ul>
          </section>
        ))
      )}
      {sharing && (
        <ShareDialog
          assetId={sharing.ref.slice(4)}
          name={sharing.name}
          kind="app"
          onClose={() => setSharing(null)}
          onSaved={() => void Promise.all([load(), refresh().catch(() => {})])}
        />
      )}
    </div>
  );
}
