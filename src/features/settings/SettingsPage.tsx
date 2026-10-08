import { useEffect } from "react";
import type { Bootstrap } from "../../../shared/types";
import type { SettingsTab } from "@/app/routes";
import { isOwner, ROLE_LABEL } from "@/app/permissions";
import { go, replaceRoute } from "@/app/useRoute";
import { PermissionNote } from "@/components/PermissionNote";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { ApiKeysPage } from "./apiKeys/ApiKeysPage";
import { AuditPage } from "./audit/AuditPage";
import { DataPage } from "./DataPage";
import { MembersPage } from "./members/MembersPage";
import { ProvidersPage } from "./providers/ProvidersPage";
import { SandboxPage } from "./SandboxPage";
import { PublishPage } from "./PublishPage";
import { SharingPage } from "./SharingPage";
import { SETTINGS_LABEL, resolveSettingsTab, visibleSettingsTabs } from "./nav";

/**
 * 工作空间设置 #/settings/:tab（spec §12.1）：左侧二级导航，顶部是工作空间名称。
 * 非所有者只看得到"模型连接"和"数据与存储"，页顶有一条说明；直接访问其他子页时就地换成"模型连接"（不留历史）。
 */
export function SettingsPage({ tab, add, data, refresh }: { tab: SettingsTab; add?: true; data: Bootstrap; refresh: () => Promise<void> }) {
  const role = data.workspace.role;
  const tabs = visibleSettingsTabs(role);
  const shown = resolveSettingsTab(tab, role);
  useEffect(() => {
    if (shown !== tab) replaceRoute({ name: "settings", tab: shown });
  }, [shown, tab]);

  return (
    <div className="flex min-h-0 flex-1 flex-col md:flex-row">
      <nav
        aria-label={t("设置分区")}
        className="flex w-full shrink-0 flex-row gap-px overflow-x-auto border-b border-divider px-3 py-2 md:w-48 md:flex-col md:border-r md:border-b-0 md:py-6"
      >
        <p className="m-0 hidden truncate px-2.5 pb-1.5 text-micro text-ink-3 md:block">{data.workspace.name}</p>
        {tabs.map((item) => (
          <button
            key={item}
            type="button"
            aria-current={item === shown ? "page" : undefined}
            onClick={() => go({ name: "settings", tab: item })}
            className={cn(
              "flex min-h-8 w-auto shrink-0 md:w-full items-center rounded-md px-2.5 whitespace-nowrap py-1.5 text-left text-ui text-ink-2 outline-none transition-colors hover:bg-hover hover:text-ink focus-visible:shadow-focus",
              item === shown && "bg-selected font-medium text-ink hover:bg-selected",
            )}
          >
            {SETTINGS_LABEL[item]}
          </button>
        ))}
      </nav>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
        {!isOwner(role) && (
          <PermissionNote className="mx-4 mt-6 md:mx-8">
            {t("你是{role}：可以查看模型连接和数据与存储，其他设置只有工作空间所有者可以管理。", { role: ROLE_LABEL[role] })}
          </PermissionNote>
        )}
        {shown === "models" ? (
          <ProvidersPage data={data} refresh={refresh} openAdd={add} />
        ) : shown === "members" ? (
          <MembersPage data={data} />
        ) : shown === "api-keys" ? (
          <ApiKeysPage data={data} />
        ) : shown === "sandbox" ? (
          <SandboxPage data={data} refresh={refresh} />
        ) : shown === "publish" ? (
          <PublishPage data={data} refresh={refresh} />
        ) : shown === "sharing" ? (
          <SharingPage data={data} refresh={refresh} />
        ) : shown === "audit" ? (
          <AuditPage data={data} />
        ) : (
          <DataPage data={data} />
        )}
      </div>
    </div>
  );
}
