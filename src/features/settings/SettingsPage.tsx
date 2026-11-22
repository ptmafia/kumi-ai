import { useEffect, useRef, useState } from "react";
import type { Bootstrap } from "../../../shared/types";
import { isOwner, ROLE_LABEL } from "@/app/permissions";
import { go, replaceRoute } from "@/app/useRoute";
import { PermissionNote } from "@/components/PermissionNote";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { ApiKeysPage } from "./apiKeys/ApiKeysPage";
import { ConnectedAppsPage } from "./ConnectedApps";
import { AssistantPage } from "./assistant/AssistantPage";
import { AuditPage } from "./audit/AuditPage";
import { DataPage } from "./DataPage";
import { PersonalizationPage } from "./PersonalizationPage";
import { MembersPage } from "./members/MembersPage";
import { ProvidersPage } from "./providers/ProvidersPage";
import { PublishPage } from "./PublishPage";
import { SharingPage } from "./SharingPage";
import { StorePage } from "@/features/apps/StorePage";
import { SubscriptionsPage } from "@/features/billing/admin/SubscriptionsPage";
import { AnswerQualityPage } from "@/features/settings/quality/AnswerQualityPage";
import { PilotPage } from "@/features/settings/pilot/PilotPage";
import { DomainHealthPage } from "@/features/settings/domain-health/DomainHealthPage";
import { UsagePage } from "@/features/billing/UsagePage";
import { BillingPage } from "@/features/billing/BillingPage";
import { isPlatformPane, paneLabel, resolveSettingsTab, settingsSections, SETTINGS_LABEL, type SettingsPane } from "./nav";
import { Lock } from "lucide-react";
import type { EvalTab, SettingsTab } from "@/app/routes";

/**
 * 工作空间设置 #/settings/:tab（spec §12.1）：左侧二级导航，顶部是工作空间名称。
 * 非所有者只看得到"模型连接"、"用量"和"数据与存储"（编辑者另有"Kumi 助手"），页顶有一条说明；直接访问其他子页时就地换成"模型连接"（不留历史），
 * 并在页顶写明刚才要去的那页为什么打不开（界面扫描 M2：以前静默跳走，只剩角色横幅）。
 * 平台管理员多一个「平台管理」分区：商店管理（#/store，路由不变，feat/sidebar 从主导航移到这里）。
 */
export function SettingsPage({ tab, add, quality, focus, data, refresh, focusWorkspace }: { tab: SettingsPane; add?: true; /** 「Kumi 助手 → 质量」页签 */ quality?: { tab: EvalTab; agentId?: string }; /** 「Kumi 助手」：定位到默认模型 */ focus?: "model"; data: Bootstrap; refresh: () => Promise<void>; /** 「订阅」：直接打开这个工作空间的抽屉 */ focusWorkspace?: string }) {
  const role = data.workspace.role;
  const admin = !!data.isPlatformAdmin;
  const sections = settingsSections(role, admin);
  // 平台管理的分区（商店管理、订阅）不按工作空间角色收口
  const shown: SettingsPane = isPlatformPane(tab) ? tab : resolveSettingsTab(tab, role);
  // 刚才被挡下的子页：换成「模型连接」后在页顶说明；换到别的分区就不再显示
  const [blockedFrom, setBlockedFrom] = useState<SettingsTab | null>(null);
  // 换过去的那一页：路由落到它时说明还在；之后从别处（⌘K、链接）去了别的分区就收起，不留一句过时的「已为你打开…」
  const redirectedTo = useRef<SettingsPane | null>(null);
  useEffect(() => {
    if (shown !== tab && !isPlatformPane(shown)) {
      if (!isPlatformPane(tab)) setBlockedFrom(tab);
      redirectedTo.current = shown;
      replaceRoute({ name: "settings", tab: shown });
    } else if (redirectedTo.current && tab !== redirectedTo.current) {
      redirectedTo.current = null;
      setBlockedFrom(null);
    }
  }, [shown, tab]);
  // 窄屏的分区是一行横向滚动的页签：当前这一项滚进视野（排在后面的「数据与存储」「个性化」进来时看不见选中的是哪个）
  const navRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const reveal = () => navRef.current?.querySelector<HTMLElement>('[aria-current="page"]')?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    reveal();
    // 窗口从宽变窄（侧栏变成页签行）时也要再滚一次
    window.addEventListener("resize", reveal);
    return () => window.removeEventListener("resize", reveal);
  }, [shown]);
  const open = (p: SettingsPane) => {
    setBlockedFrom(null);
    if (p === "store") go({ name: "store" });
    else if (p === "subscriptions") go({ name: "subscriptions" });
    else if (p === "quality") go({ name: "quality" });
    else if (p === "pilot") go({ name: "pilot" });
    else if (p === "domain-health") go({ name: "domainHealth" });
    else go({ name: "settings", tab: p });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col md:flex-row">
      <nav
        ref={navRef}
        aria-label={t("设置分区")}
        className="flex w-full shrink-0 flex-row gap-px overflow-x-auto max-md:scroll-fade-x border-b border-divider px-3 py-2 md:w-48 md:flex-col md:border-r md:border-b-0 md:py-6"
      >
        {sections.map((sec, i) => (
          <div key={sec.title ?? "workspace"} className={cn("contents md:flex md:flex-col md:gap-px", i > 0 && "md:mt-4")}>
            <p className="m-0 hidden truncate px-2.5 pb-1.5 text-micro text-ink-3 md:block">{sec.title ?? data.workspace.name}</p>
            {sec.items.map((item) => (
              <button
                key={item}
                type="button"
                aria-current={item === shown ? "page" : undefined}
                onClick={() => open(item)}
                className={cn(
                  "flex min-h-8 w-auto shrink-0 md:w-full items-center rounded-md px-2.5 whitespace-nowrap py-1.5 text-left text-ui text-ink-2 outline-none transition-colors duration-fast ease-standard hover:bg-hover hover:text-ink focus-visible:shadow-focus",
                  item === shown && "bg-selected font-medium text-ink hover:bg-selected",
                )}
              >
                {paneLabel(item)}
              </button>
            ))}
          </div>
        ))}
      </nav>
      {/* 内容区是一条标准内容列（docs/design-system.md「页面内容列」）：权限说明、各分区的页头和正文都落在里面，宽屏时在导航右边居中。
          外面多一层不滚的 div：内容列的补白按包含块的宽度算，包含块要和滚动区一样宽（不能把左侧导航算进去） */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div data-page-column="standard" className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        {blockedFrom && shown !== blockedFrom && (
          <p role="status" data-settings-blocked={blockedFrom} className="m-0 mx-4 mt-6 flex items-start gap-2 rounded-md bg-warn-bg px-3 py-2 text-ui text-warn-fg md:mx-8">
            <Lock aria-hidden className="mt-0.5 size-4 shrink-0" />
            <span>
              {blockedFrom === "assistant"
                ? t("「{page}」只有工作空间所有者和编辑者可以打开，已为你打开「{shown}」。需要的话请联系所有者。", { page: SETTINGS_LABEL[blockedFrom], shown: paneLabel(shown) })
                : t("「{page}」只有工作空间所有者可以打开，已为你打开「{shown}」。需要的话请联系所有者。", { page: SETTINGS_LABEL[blockedFrom], shown: paneLabel(shown) })}
            </span>
          </p>
        )}
        {!isOwner(role) && !isPlatformPane(shown) && shown !== "personalization" && shown !== "assistant" && shown !== "connected-apps" && (
          <PermissionNote className="mx-4 mt-6 md:mx-8">
            {/* 编辑者在「用量」里看整个工作空间，成员与查看者只看自己的（计费 B8） */}
            {role === "editor"
              ? t("你是{role}：可以查看 Kumi 助手、模型连接、用量和数据与存储，其他设置只有工作空间所有者可以管理。", { role: ROLE_LABEL[role] })
              : t("你是{role}：可以查看模型连接、自己的用量和数据与存储，其他设置只有工作空间所有者可以管理。", { role: ROLE_LABEL[role] })}
          </PermissionNote>
        )}
        {shown === "store" ? (
          <StorePage isPlatformAdmin={admin} />
        ) : shown === "subscriptions" ? (
          <SubscriptionsPage isPlatformAdmin={admin} focusWorkspace={focusWorkspace} />
        ) : shown === "quality" ? (
          <AnswerQualityPage isPlatformAdmin={admin} />
        ) : shown === "pilot" ? (
          <PilotPage isPlatformAdmin={admin} refresh={refresh} />
        ) : shown === "domain-health" ? (
          <DomainHealthPage isPlatformAdmin={admin} />
        ) : shown === "assistant" ? (
          <AssistantPage data={data} refresh={refresh} quality={quality} focus={focus} />
        ) : shown === "models" ? (
          <ProvidersPage data={data} refresh={refresh} openAdd={add} />
        ) : shown === "members" ? (
          <MembersPage data={data} />
        ) : shown === "billing" ? (
          <BillingPage />
        ) : shown === "usage" ? (
          <UsagePage data={data} />
        ) : shown === "api-keys" ? (
          <ApiKeysPage data={data} />
        ) : shown === "connected-apps" ? (
          <ConnectedAppsPage data={data} />
        ) : shown === "publish" ? (
          <PublishPage data={data} refresh={refresh} />
        ) : shown === "sharing" ? (
          <SharingPage data={data} refresh={refresh} />
        ) : shown === "audit" ? (
          <AuditPage data={data} />
        ) : shown === "personalization" ? (
          <PersonalizationPage owner={isOwner(role)} today={role !== "viewer"} refresh={refresh} data={data} />
        ) : (
          <DataPage data={data} refresh={refresh} />
        )}
      </div>
      </div>
    </div>
  );
}
