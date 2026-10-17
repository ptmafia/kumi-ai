import { useEffect, useRef, useState } from "react";
import { ArrowLeftRight, Cable } from "lucide-react";
import { toast } from "sonner";
import { del } from "@/api";
import type { Bootstrap, Resource } from "../../../../shared/types";
import { canEdit as canEditRole, isOwner } from "@/app/permissions";
import { agentsUsing, inUseReason } from "@/app/usage";
import { go, replaceRoute } from "@/app/useRoute";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { EmptyState } from "@/components/EmptyState";
import { PermissionNote } from "@/components/PermissionNote";
import { ResourceRow } from "@/components/ResourceRow";
import { StickyBar } from "@/components/PageHeader";
import { SearchInput } from "@/components/SearchInput";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import { buildIntegration, useIntegrationConnections } from "./api";
import { IntegrationDrawer } from "./IntegrationDrawer";
import { scopedAgents } from "./scoped";
import { useHiddenAgentIds } from "@/app/hiddenAgents";
import { useFullResource } from "@/lib/useFullResource";
import { configOf, copyTargets, filterIntegrations, integrationAbilities, integrationPills, integrationUsageText, primaryIntegrationAction } from "./model";

/** Sheet 的退场动画时长（同 ConnectionsTab） */
const DRAWER_EXIT_MS = 180;

/**
 * 「连接与能力 → 系统集成」页签（docs/superpowers/specs/2026-10-07-integrations-design.md §5）：
 * 列表（名称、slug、状态、我的连接状态、认证方式、动作数）、「接入数据」（打开 Kumi 的搭建模式，设计 §4.6）、详情抽屉。
 * 抽屉由路由的 id 决定（#/connections/integrations?id=…）：资产库、会话卡片、通知都能直接打开某一个；关掉时换回不带 id 的地址。
 */
export function IntegrationsTab({ data, refresh, routeId, initialQuery = "", back }: { data: Bootstrap; refresh: () => Promise<void>; routeId?: string; initialQuery?: string; /** 从哪里来（会话、模板对话框）：抽屉里给「回到…」 */ back?: string }) {
  const role = data.workspace.role;
  const owner = isOwner(role);
  const editor = canEditRole(role);
  const hidden = useHiddenAgentIds();
  const [query, setQuery] = useState(initialQuery);
  const all = data.resources.filter((r) => r.kind === "integration");
  const list = filterIntegrations(all, query);
  const conns = useIntegrationConnections(all.map((r) => r.id));
  // 「复制到其他工作空间」：当前空间与目标空间都要是所有者
  const targets = copyTargets(data.workspaces, data.workspace);
  // 从列表的「⋯ → 复制到其他工作空间」来：打开详情后直接弹出复制对话框
  const [copyFor, setCopyFor] = useState<string | null>(null);

  // 抽屉：开着的是路由里的 id；关掉后再留 180ms 播退场动画
  const current = routeId ? (all.find((r) => r.id === routeId) ?? null) : null;
  const last = useRef<Resource | null>(null);
  if (current) last.current = current;
  const [mounted, setMounted] = useState(!!current);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    if (current) setMounted(true);
    else timer.current = setTimeout(() => setMounted(false), DRAWER_EXIT_MS);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [!!current]);
  // 路由里的 id 找不到：可能是刚由 AI 建好、页面数据还没刷新，先刷新一次；仍然没有（被删除、没有权限）就提示一句并换回列表
  const reloadedFor = useRef<string | null>(null);
  const [reloaded, setReloaded] = useState(0);
  useEffect(() => {
    if (!routeId || current) return;
    if (reloadedFor.current !== routeId) {
      reloadedFor.current = routeId;
      void refresh()
        .catch(() => {})
        .finally(() => setReloaded((n) => n + 1));
      return;
    }
    toast.info(t("找不到这个系统集成，可能已被删除或你没有查看权限"));
    replaceRoute({ name: "connections", tab: "integrations" });
  }, [routeId, !!current, reloaded]);
  const open = (id: string) => go({ name: "connections", tab: "integrations", id });
  const close = () => replaceRoute({ name: "connections", tab: "integrations" });

  const [deleting, setDeleting] = useState<Resource | null>(null);
  const shownDelete = useRef<Resource | null>(null);
  if (deleting) shownDelete.current = deleting;
  const target = deleting ?? shownDelete.current;

  const add = editor ? (
    <Button onClick={() => buildIntegration()} data-integration-connect-data>
      <ArrowLeftRight />
      {t("接入数据")}
    </Button>
  ) : null;

  // 列表里是摘要（动作不带参数定义）：抽屉要全文，按需取回（规模化审查 S-81）
  const drawerResource = useFullResource(current ?? last.current ?? undefined).resource;
  return (
    <>
      {/* 搜索与「添加」贴在页头下面（docs/ui-patterns.md「页头与表头吸顶」） */}
      <StickyBar className="flex items-center gap-2 px-4 md:px-8 pt-4 pb-3">
        <SearchInput value={query} onChange={setQuery} placeholder={t("搜索系统集成")} className="w-60" />
        <span className="ml-auto" />
        {add}
      </StickyBar>
      {!editor && <PermissionNote className="mx-4 md:mx-8 mb-3">{role === "member" ? t("你是成员：可以查看集成、连接自己的账号、试调用读操作；新建和修改需要所有者或编辑者权限。") : t("你是查看者：可以查看集成、连接自己的账号、试调用读操作；新建和修改需要所有者或编辑者权限。")}</PermissionNote>}
      {all.length === 0 ? (
        <EmptyState
          icon={Cable}
          title={t("还没有系统集成")}
          description={
            t("点「接入数据」，告诉 Kumi 你要接哪个平台，剩下的它在对话里带你做完。") +
            (editor ? "" : t("请联系所有者或编辑者新建。"))
          }
          action={add ?? undefined}
        />
      ) : list.length === 0 ? (
        <EmptyState
          compact
          title={t("没有匹配「{query}」的系统集成", { query: query.trim() })}
          description={t("换个关键词，或者清空搜索查看全部。")}
          action={
            <Button variant="secondary" size="sm" onClick={() => setQuery("")}>
              {t("清空搜索")}
            </Button>
          }
        />
      ) : (
        <ul aria-label={t("系统集成")} className="mx-4 md:mx-8 mt-0 mb-6 list-none overflow-hidden rounded-lg border border-border-soft bg-surface p-0">
          {list.map((r) => {
            const c = conns.map[r.id];
            const primary = primaryIntegrationAction(r, c, owner);
            const can = integrationAbilities(r, role);
            return (
              <ResourceRow
                key={r.id}
                icon={<Cable />}
                name={r.name}
                // 卡片只留「Meta · 已连接 · 最近一次取数 11:29」（乔布斯评审 P2-9）：slug、说明里的 API 版本、认证方式、动作数都在详情里
                description={{ text: "", tone: "muted", mono: false }}
                pills={integrationPills(r, c)}
                // 不按绑定的 Agent 数写「未使用」：Kumi 与本体取数直接用集成、从不绑定（server/integrations/usage.ts）
                usage={integrationUsageText(c)}
                primary={{ label: primary === "connect" ? t("连接") : t("查看"), onClick: () => open(r.id), strong: primary === "connect" }}
                menu={[
                  { key: "open", label: t("查看"), onSelect: () => open(r.id) },
                  // 复制在详情里做（要看结果、可以切换过去）：从列表点了就打开详情
                  ...(targets.length ? [{ key: "copy", label: t("复制到其他工作空间"), onSelect: () => {
                            setCopyFor(r.id);
                            open(r.id);
                          } }] : []),
                  ...(can.remove ? [{ key: "delete", label: t("删除"), onSelect: () => setDeleting(r), destructive: true }] : []),
                ].filter((m) => !(m.key === "open" && primary === "open"))}
                menuLabel={t("更多操作 · {name}", { name: r.name })}
              />
            );
          })}
        </ul>
      )}
      {mounted && drawerResource && (
        <IntegrationDrawer
          key={drawerResource.id}
          resource={drawerResource}
          open={!!current}
          role={role}
          connection={conns.map[drawerResource.id]}
          onConnection={(c) => conns.setOne(drawerResource.id, c)}
          refresh={refresh}
          onClose={close}
          onDelete={(r) => setDeleting(r)}
          back={back}
          scoped={scopedAgents(data.resources, drawerResource.id, hidden)}
          copyTargets={targets}
          startCopy={copyFor === drawerResource.id}
          onCopyStarted={() => setCopyFor(null)}
        />
      )}
      <ConfirmDialog
        open={!!deleting}
        onClose={() => setDeleting(null)}
        title={t("删除系统集成「{name}」？", { name: target?.name ?? "" })}
        description={t("定义、工作空间凭据和每个人连接的账号会一起删除，无法撤销。用到这个标识（{slug}）的应用会失效。", { slug: target ? (configOf(target).slug ?? "") : "" })}
        blockedReason={target ? inUseReason(agentsUsing(target, data.resources)) : null}
        errorPrefix={t("删除失败：")}
        successMessage={t("系统集成已删除")}
        onConfirm={async () => {
          const id = deleting!.id;
          await del(`/resources/${id}`);
          if (routeId === id) close();
          await refresh().catch(() => {});
        }}
      />
    </>
  );
}
