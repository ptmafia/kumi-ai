import type { AppDetail } from "../../../shared/types";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";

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
