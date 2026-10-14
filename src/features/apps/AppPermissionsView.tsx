import { ShieldAlert, X } from "lucide-react";
import type { AppDetail } from "../../../shared/types";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import type { DeniedScope, permissionFixFor } from "./model";

/**
 * 权限管理（spec 2026-10-06 §3，审查 I6）：每项权限的说明与状态。撤销立即生效，且确认新版本时不会被重新授予；
 * 撤销过的可以在这里恢复。
 */
export function AppPermissionsView({ detail, busy, onRevoke, onGrant }: { detail: AppDetail; busy: boolean; onRevoke: (scope: string) => void; onGrant: (scope: string) => void }) {
  if (detail.permissions.length === 0) return <p className="m-0 text-ui text-ink-3">{t("这个应用不需要任何权限。")}</p>;
  return (
    <ul className="m-0 flex list-none flex-col gap-1 p-0">
      {detail.permissions.map((p) => {
        const granted = detail.install.grantedScopes.includes(p.scope);
        const revoked = detail.install.revokedScopes.includes(p.scope);
        return (
          <li key={p.scope} className="flex items-center gap-3 rounded-md px-2 py-1.5 hover:bg-surface-2">
            <span className={granted ? "min-w-0 flex-1 text-ui text-ink" : "min-w-0 flex-1 text-ui text-ink-3"}>{p.label}</span>
            <span className="text-caption text-ink-3">{granted ? t("已授权") : revoked ? t("已撤销") : t("未授权")}</span>
            {granted ? (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => onRevoke(p.scope)}>
                {t("撤销")}
              </Button>
            ) : (
              <Button size="sm" variant="secondary" disabled={busy} onClick={() => onGrant(p.scope)}>
                {revoked ? t("grant::恢复") : t("grant::授权")}
              </Button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * 应用调用撞上缺权限时的提示条（走查周报助手 s4-weekly）：说清缺什么，并给一键的下一步（授予 / 补上并授予 / 让 Kumi 修好），
 * 不能自己处理时写明找谁。fix 由 permissionFixFor 算好。
 */
export function MissingPermissionBar({
  detail,
  denied,
  fix,
  busy,
  onAct,
  onDismiss,
}: {
  detail: Pick<AppDetail, "name" | "ownerName">;
  denied: DeniedScope;
  fix: ReturnType<typeof permissionFixFor>;
  busy: boolean;
  onAct: () => void;
  onDismiss: () => void;
}) {
  const text =
    fix === "grant"
      ? t("「{app}」要用「{scope}」，你还没有授予这项权限。", { app: detail.name, scope: denied.label })
      : fix === "ask_owner"
        ? t("「{app}」用到了「{scope}」，但应用还没有申请这项权限。请联系作者 {owner} 补上。", { app: detail.name, scope: denied.label, owner: detail.ownerName || t("未知作者") })
        : t("「{app}」用到了「{scope}」，但应用还没有申请这项权限，所以这部分用不了。", { app: detail.name, scope: denied.label });
  const label = fix === "grant" ? t("授予并重新加载") : fix === "declare" ? t("补上权限并重新加载") : fix === "iterate" ? t("让 Kumi 修好") : null;
  return (
    <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-divider bg-warn-bg px-4 py-2 text-ui text-warn-fg">
      <ShieldAlert aria-hidden className="size-4 shrink-0" />
      <span className="min-w-0 flex-1 basis-60">{text}</span>
      <span className="flex shrink-0 items-center gap-1">
        {label && (
          <Button size="sm" disabled={busy} onClick={onAct}>
            {busy && <Spinner label={t("处理中…")} className="size-3.5" />}
            {label}
          </Button>
        )}
        <Button size="icon-sm" variant="ghost" aria-label={t("关闭提示")} onClick={onDismiss}>
          <X />
        </Button>
      </span>
    </div>
  );
}
