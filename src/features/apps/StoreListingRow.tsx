import type { StoreListing } from "../../../shared/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatTime } from "@/lib/format";
import { AppIcon } from "./AppIcon";

/** 商店管理里的一行（spec 2026-10-06 §7）：上架中可更新上架版本 / 下架，已下架可重新上架。 */
export function StoreListingRow({
  listing,
  busy,
  onUpdate,
  onDelist,
  onRelist,
}: {
  listing: StoreListing;
  busy: boolean;
  onUpdate: () => void;
  onDelist: () => void;
  onRelist: () => void;
}) {
  const listed = listing.status === "listed";
  return (
    <div className="flex items-center gap-3 border-b border-divider px-4 py-3 last:border-b-0">
      <AppIcon name={listing.name} iconUrl={listing.iconData} className="size-8 rounded-md" />
      <div className="min-w-0 flex-1">
        <p className="m-0 truncate text-ui font-medium text-ink">
          {listing.name} <span className="text-caption text-ink-4">v{listing.sourceVersion}</span>
        </p>
        <p className="m-0 truncate text-caption text-ink-3">
          作者 {listing.ownerName || "未知"} · {listing.manifest.permissions.length} 项权限 · 更新于 {formatTime(listing.updatedAt)}
        </p>
      </div>
      <Badge variant={listed ? "ok" : listing.status === "pending" ? "info" : "neutral"}>{listed ? "上架中" : listing.status === "pending" ? "正在上架" : "已下架"}</Badge>
      {listing.status === "pending" ? null : listed ? (
        <>
          <Button size="sm" variant="secondary" disabled={busy} onClick={onUpdate}>
            更新上架版本
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={onDelist}>
            下架
          </Button>
        </>
      ) : (
        <Button size="sm" variant="secondary" disabled={busy} onClick={onRelist}>
          重新上架
        </Button>
      )}
    </div>
  );
}
