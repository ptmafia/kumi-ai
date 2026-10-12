import { useEffect, useRef } from "react";
import type { Bootstrap } from "../../../shared/types";
import { CONNECTION_TABS, type ConnectionTab } from "@/app/routes";
import { go } from "@/app/useRoute";
import { PageHeader } from "@/components/PageHeader";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ConnectionsTab } from "./ConnectionsTab";
import { IntegrationsTab } from "./integrations/IntegrationsTab";
import { MemoryTab } from "./memory/MemoryTab";
import { SkillsTab } from "./skills/SkillsTab";
import { AgentsTab } from "./agents/AgentsTab";
import { hiddenAgentIds } from "./agents/model";
import { TAB_DESCRIPTION, TAB_LABEL, tabCounts } from "./model";
import { t } from "@/lib/i18n";

/** 连接与能力 #/connections/:tab（spec §10.1）：衬线页头、带总数的 Tab；切换 Tab 就是切换路由。系统集成页签带可选的 id（打开某个集成的详情）。 */
export function ConnectionsPage({ tab, id, q, back, data, refresh }: { tab: ConnectionTab; id?: string; q?: string; back?: string; data: Bootstrap; refresh: () => Promise<void> }) {
  const counts = tabCounts(data.resources, hiddenAgentIds(data));
  // 窄屏页签一行放不下、横向滚动：当前页签滚进视野（排在最后的「Agent」从侧栏、⌘K 进来时不能被切在右边；与设置页同一做法）
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const reveal = () => listRef.current?.querySelector<HTMLElement>('[data-state="active"]')?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    reveal();
    window.addEventListener("resize", reveal);
    return () => window.removeEventListener("resize", reveal);
  }, [tab]);
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      {/* 页签在吸顶页头里；各页签的搜索与「添加」是页头下面的 StickyBar（docs/ui-patterns.md「页头与表头吸顶」） */}
      <Tabs value={tab} onValueChange={(v) => go({ name: "connections", tab: v as ConnectionTab })}>
        <PageHeader title={t("连接与能力")} description={t("Kumi 和 Agent 能用的工具、技能、记忆和系统集成。")} className="border-b-0 pb-0">
          <TabsList ref={listRef} aria-label={t("连接类型")} className="-mx-4 px-6 md:-mx-8">
            {CONNECTION_TABS.map((t) => (
              <TabsTrigger key={t} value={t}>
                {TAB_LABEL[t]}
                <span className="text-micro tabular-nums text-ink-3">{counts[t]}</span>
              </TabsTrigger>
            ))}
          </TabsList>
        </PageHeader>
        <TabsContent value={tab}>
          <p className="mx-4 mt-3 mb-0 text-caption text-ink-3 md:mx-8">{TAB_DESCRIPTION[tab]}</p>
          {tab === "tools" || tab === "mcp" ? (
            <ConnectionsTab key={tab} kind={tab === "tools" ? "tool" : "mcp"} data={data} refresh={refresh} />
          ) : tab === "skills" ? (
            <SkillsTab data={data} refresh={refresh} />
          ) : tab === "memory" ? (
            <MemoryTab data={data} refresh={refresh} />
          ) : tab === "integrations" ? (
            <IntegrationsTab data={data} refresh={refresh} routeId={id} initialQuery={q} back={back} />
          ) : tab === "agents" ? (
            <AgentsTab data={data} refresh={refresh} initialQuery={q} />
          ) : null}
        </TabsContent>
      </Tabs>
    </div>
  );
}
