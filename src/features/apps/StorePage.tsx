import { useCallback, useEffect, useState } from "react";
import { Store } from "lucide-react";
import { toast } from "sonner";
import { api, post } from "@/api";
import type { StoreListing } from "../../../shared/types";
import { EmptyState } from "@/components/EmptyState";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { go } from "@/app/useRoute";
import { StoreListingRow } from "./StoreListingRow";
import { useConfirm } from "@/components/useConfirm";
import { t } from "@/lib/i18n";

/**
 * 商店管理 #/store（spec 2026-10-06 §7）：只有平台管理员能进。上架在应用页的 ⋯ 菜单里（「上架到应用商店」），
 * 这里管理已上架的：更新上架版本（重新快照源应用的当前版本）、下架、重新上架。
 */
export function StorePage({ isPlatformAdmin }: { isPlatformAdmin: boolean }) {
  const [list, setList] = useState<StoreListing[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmEl, ask] = useConfirm();
  const load = useCallback(async () => {
    try {
      setList(await api<StoreListing[]>("/store/listings"));
    } catch (e) {
      toast.error(t("商店列表加载失败：{error}", { error: (e as Error).message }));
      setList([]);
    }
  }, []);
  // 不是平台管理员就不请求：接口会拒绝，只会多弹一条「商店列表加载失败」
  useEffect(() => {
    if (isPlatformAdmin) void load();
  }, [isPlatformAdmin, load]);
  const act = async (l: StoreListing, op: "update" | "delist" | "relist", done: string) => {
    setBusy(l.id);
    try {
      await post(`/store/listings/${encodeURIComponent(l.id)}/${op}`);
      toast.success(done);
      await load();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  // 普通成员从旧链接、书签进来：说明这里是什么，并给回到「探索应用」的入口（商店里的应用在那里安装）
  if (!isPlatformAdmin)
    return (
      <EmptyState
        icon={Store}
        title={t("只有平台管理员可以管理应用商店")}
        description={t("商店里的应用可以在「全部应用」里查看和安装。")}
        action={<Button onClick={() => go({ name: "apps", tab: "discover" })}>{t("查看全部应用")}</Button>}
      />
    );
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <PageHeader title={t("商店管理")} description={t("上架的是快照：作者之后再发布不影响商店里的版本，直到你在这里「更新上架版本」。在应用页的 ⋯ 菜单里把应用上架到商店。")} />
      {!list ? (
        <Skeleton className="mx-4 md:mx-8 h-32" />
      ) : list.length === 0 ? (
        <EmptyState className="flex-none" icon={Store} title={t("商店里还没有应用")} description={t("打开一个应用，在顶部 ⋯ 菜单里选「上架到应用商店」。")} />
      ) : (
        <div className="mx-4 md:mx-8 mb-8 overflow-hidden rounded-lg border border-border-soft bg-surface">
          {list.map((l) => (
            <StoreListingRow
              key={l.id}
              listing={l}
              busy={busy === l.id}
              onUpdate={() =>
                ask({
                  title: t("更新上架版本？"),
                  description: t("「{name}」在商店里的版本会换成源应用的当前版本，所有安装者 1–2 分钟后都会用上新版本。", { name: l.name }),
                  confirmLabel: t("更新"),
                  tone: "primary",
                  onConfirm: () => act(l, "update", t("已更新为源应用的当前版本，1–2 分钟后全网生效")),
                })
              }
              onDelist={() =>
                ask({
                  title: t("从商店下架？"),
                  description: t("「{name}」会从所有工作空间的「全部应用」里消失，已安装的人无法再打开它；他们的数据保留，重新上架后恢复。", { name: l.name }),
                  confirmLabel: t("下架"),
                  onConfirm: () => act(l, "delist", t("已下架；安装者的数据保留")),
                })
              }
              onRelist={() => void act(l, "relist", t("已重新上架"))}
            />
          ))}
        </div>
      )}
      {confirmEl}
    </div>
  );
}
