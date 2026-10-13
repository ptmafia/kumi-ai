import { useEffect, useState } from "react";
import { Inbox } from "lucide-react";
import { api } from "@/api";
import { assetRoute, ASSET_KIND_LABEL } from "@/app/assetRoute";
import type { Role } from "@/app/permissions";
import { go } from "@/app/useRoute";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { withLocalNames, type LibraryItem } from "@/features/assets/library";
import { AssetTypeIcon } from "@/features/assets/assetIcon";
import { formatFullTime, formatListTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import { greeting } from "./greeting";
import type { AssetKind } from "../../../shared/types";

/** 会话页的空状态：查看者不能发起会话，告诉对方能做什么（K-24） */
export const sessionsEmptyText = (role: Role) => (role === "viewer" ? t("你是查看者，可以浏览会话和本体") : t("在首页问 Kumi，开始第一个会话。"));

/** 配置类（Agent、技能、工具、连接…）对全员可见，不算「共享给我的」内容：只列产出与会话 */
const CONFIG_KINDS = new Set(["agent", "skill", "tool", "mcp", "provider", "memory", "integration"]);
export const sharedContent = (items: LibraryItem[]) => items.filter((a) => !CONFIG_KINDS.has(a.kind)).slice(0, 30);

/** 共享给我的列表（纯展示，可静态渲染测试）：类型 · 名称 · 谁共享的 · 更新时间，点开去资产 / 会话 */
export function SharedList({ items }: { items: LibraryItem[] }) {
  if (!items.length)
    return <EmptyState compact className="flex-none" icon={Inbox} title={t("还没有共享给你的内容")} description={t("同事把资产或会话分享给你、或分享给工作空间成员后，会出现在这里。")} />;
  return (
    <ul aria-label={t("共享给我的")} className="m-0 flex list-none flex-col overflow-hidden rounded-lg border border-border-soft bg-surface p-0">
      {items.map((a) => (
        <li key={a.id} className="border-b border-divider last:border-b-0">
          <button type="button" onClick={() => go(assetRoute(a.kind, a.id))} className="flex w-full items-center gap-3 px-4 py-3 text-left outline-none hover:bg-hover focus-visible:shadow-focus">
            <AssetTypeIcon item={a} />
            <span className="w-14 shrink-0 text-caption text-ink-3">{ASSET_KIND_LABEL[a.kind as AssetKind] ?? a.kind}</span>
            <span className="min-w-0 flex-1 truncate text-ui text-ink">{a.name}</span>
            <span className="shrink-0 text-caption text-ink-3">
              {a.ownerName ? `${a.ownerName} · ` : ""}
              <span title={formatFullTime(a.updatedAt)}>{formatListTime(a.updatedAt)}</span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/**
 * 查看者的首页（K-24；门槛 M11）：不能发起会话（侧栏也不显示「新会话」），首页写明能做什么——「你是查看者，可以浏览会话和本体」，
 * 列出最近共享给对方的资产与会话，并给去本体、资产库的入口。
 */
export function SharedHome({ name }: { name: string }) {
  const [items, setItems] = useState<LibraryItem[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    api<{ items: LibraryItem[] }>("/assets?scope=shared&flat=1&limit=60")
      .then((p) => setItems(sharedContent(withLocalNames(p.items))))
      .catch((e) => setError((e as Error).message));
  }, []);
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 py-10 md:px-8">
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-48 flex-1">
          <h1 className="m-0 font-serif text-title-sm font-semibold text-ink">{t("{greeting}，{name}", { greeting: greeting(new Date()), name })}</h1>
          <p className="m-0 text-caption text-ink-3">{t("你是查看者，可以浏览会话和本体")}</p>
        </div>
        <Button variant="secondary" size="sm" onClick={() => go({ name: "ontology" })}>
          {t("看本体")}
        </Button>
        <Button variant="secondary" size="sm" onClick={() => go({ name: "assets" })}>
          {t("打开资产库")}
        </Button>
      </div>
      <h2 className="m-0 text-ui font-semibold text-ink-2">{t("共享给我的")}</h2>
      {error ? <p role="alert" className="m-0 text-ui text-err-fg">{t("加载失败：{error}", { error })}</p> : !items ? <Skeleton className="h-40" /> : <SharedList items={items} />}
    </div>
  );
}
