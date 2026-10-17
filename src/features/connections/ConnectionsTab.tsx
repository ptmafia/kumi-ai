import { createElement, useEffect, useRef, useState } from "react";
import { MoreHorizontal, Plus, Sparkles } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { openKumiBuild } from "@/features/home/openKumi";
import { KIND_ICON } from "@/features/assets/assetIcon";
import { toast } from "sonner";
import { api, del } from "@/api";
import type { Bootstrap, Resource } from "../../../shared/types";
import { isOwner } from "@/app/permissions";
import { agentsUsing, inUseReason, usageText } from "@/app/usage";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { EmptyState } from "@/components/EmptyState";
import { PermissionNote } from "@/components/PermissionNote";
import { StickyBar } from "@/components/PageHeader";
import { SearchInput } from "@/components/SearchInput";
import { Button } from "@/components/ui/button";
import { ConnectionDrawer, type DrawerTab } from "./ConnectionDrawer";
import { ResourceRow } from "@/components/ResourceRow";
import {
  actionLabel,
  connectionDescription,
  connectionPills,
  currentMcpHealth,
  filterConnections,
  menuConnectionActions,
  oauthHint,
  primaryConnectionAction,
  type ConnKind,
  type ConnectionAction,
} from "./model";
import { useConnectionActions } from "./useConnectionActions";
import { t } from "@/lib/i18n";
import { useOAuthDone } from "./integrations/api";
import type { McpHealthInfo } from "../../../shared/mcp-health";

/**
 * MCP 连接在运行里用到时连不上的记录（GET /mcp/health，server/mcp-health.ts）：打开页面、列表刷新、回到页面、授权完成时再取。
 * 取不到时当作没有（不挡列表）。
 */
function useMcpHealth(enabled: boolean, version: unknown): Record<string, McpHealthInfo> {
  const [health, setHealth] = useState<Record<string, McpHealthInfo>>({});
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    api<Record<string, McpHealthInfo>>("/mcp/health")
      .then((h) => live && setHealth(h ?? {}))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [enabled, version, tick]);
  useEffect(() => {
    if (!enabled) return;
    const onVisible = () => document.visibilityState === "visible" && setTick((n) => n + 1);
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [enabled]);
  useOAuthDone((m) => m.kind === "mcp" && setTick((n) => n + 1));
  return health;
}


/** Sheet 的退场动画时长（src/components/ui/sheet.tsx 的 duration-base（180ms））。F5：抽屉关闭后先播完动画再卸载。 */
const DRAWER_EXIT_MS = 180;

/**
 * 连接与能力页的「工具」「MCP」两个 Tab（spec §10.1–§10.5）。只有所有者能改；其他人看到页顶说明和只读抽屉。
 * 两个 Tab 各挂一个实例（ConnectionsPage 用 key={tab}）：路由离开不调 onDiscard，草稿靠卸载丢掉。
 */
export function ConnectionsTab({ kind, data, refresh, routeId }: { kind: ConnKind; data: Bootstrap; refresh: () => Promise<void>; /** 地址里带的 id：打开这一条的详情（本体的「去授权」「去检查连接」） */ routeId?: string }) {
  const role = data.workspace.role;
  const owner = isOwner(role);
  const [query, setQuery] = useState("");
  // key 用打开次数，只在 openDrawer 时递增：新建的连接保存后抽屉换成这一条（onShow 只改 id），不重新挂载，
  // 抽屉里的测试结果和表单都保留（C1）
  const opened = useRef(0);
  const [drawer, setDrawer] = useState<{ key: number; id: string | null; tab: DrawerTab } | null>(null);
  // 关闭后是否仍然渲染 ConnectionDrawer：open={!!drawer} 先触发 Sheet 的退场动画，
  // mounted 延迟 180ms 才变 false，动画播完再真正卸载（F5，spec §4.4）。用 ref 记的定时器，
  // 不依赖 useEffect 追 drawer 的变化，避免开抽屉时多一帧才显示、切 Tab 时多一帧才更新的问题。
  // 这 180ms 里又打开抽屉：openDrawer 清掉定时器、拿新的 key，旧实例随之卸载。
  const [mounted, setMounted] = useState(false);
  const unmountTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearUnmountTimer = () => {
    if (unmountTimer.current) {
      clearTimeout(unmountTimer.current);
      unmountTimer.current = null;
    }
  };
  useEffect(() => clearUnmountTimer, []);
  const openDrawer = (id: string | null, tab: DrawerTab) => {
    clearUnmountTimer();
    setMounted(true);
    setDrawer({ key: ++opened.current, id, tab });
  };
  const closeDrawer = () => {
    setDrawer(null);
    clearUnmountTimer();
    unmountTimer.current = setTimeout(() => setMounted(false), DRAWER_EXIT_MS);
  };
  // 关闭动画期间 drawer 已经是 null，标题和正文要继续显示刚才那一项（与下面删除确认框的 shown 同一个办法）
  const lastDrawer = useRef<typeof drawer>(null);
  if (drawer) lastDrawer.current = drawer;
  const slot = drawer ?? lastDrawer.current;
  const [deleting, setDeleting] = useState<Resource | null>(null);
  // 关闭动画期间 deleting 已经是 null，标题和正文要继续显示刚才那一项
  const shown = useRef<Resource | null>(null);
  const actions = useConnectionActions(refresh);
  // 当前抽屉有没有未保存的内容（ConnectionDrawer 的 onDirtyChange 报上来）：列表行的连接测试返回时据此决定能不能切过去（F1）
  const drawerDirty = useRef(false);
  const all = data.resources.filter((r) => r.kind === kind);
  // 列表（资源）变了就重取：连接测试、授权后 refresh() 换了 data.resources
  const health = useMcpHealth(kind === "mcp", data.resources);
  const list = filterConnections(all, query);
  const drawerResource = slot?.id ? (data.resources.find((r) => r.id === slot.id) ?? null) : null;

  // 抽屉开着时这一项在别处被删掉了（别的标签页、别的成员）。终审 I1：所有者的抽屉不关，由 ConnectionDrawer 留住草稿、
  // 写明"已在别处被删除"、禁用保存（照记忆抽屉的预检 M9）；只读抽屉没有草稿可留，关掉并提示一句（与 Skill 抽屉一致）
  useEffect(() => {
    if (!drawer?.id || drawerResource || owner) return;
    closeDrawer();
    toast.info(t("这条连接已在别处被删除"));
  }, [drawer?.id, drawerResource, owner]);

  /**
   * 连接测试成功后切到这一条的「工具」页（F1）：抽屉里有没保存的内容时不替换它（新建的草稿、勾了一半的工具都会丢），
   * 返回 false，由 actions.discover 把成功提示换成带「查看工具」的"连接测试完成"。
   */
  const showTools = (id: string) => {
    if (drawerDirty.current) return false;
    openDrawer(id, "tools");
    return true;
  };

  const run = (a: ConnectionAction, r: Resource) => {
    if (a === "authorize") void actions.authorize(r);
    else if (a === "discover") void actions.discover(r, () => showTools(r.id));
    else if (a === "tools") openDrawer(r.id, "tools");
    else if (a === "history") openDrawer(r.id, "history");
    else if (a === "delete") {
      shown.current = r;
      setDeleting(r);
    } else openDrawer(r.id, "config");
  };

  // 从别处带 id 进来（本体里 Ptengine 来源的「去授权」）：打开这一条的详情，一次
  const routed = useRef(false);
  useEffect(() => {
    if (routed.current || !routeId || !all.some((r) => r.id === routeId)) return;
    routed.current = true;
    openDrawer(routeId, "config");
  }, [routeId, all.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const target = deleting ?? shown.current;
  // MCP：唯一的主入口是「接入 MCP」，让 Kumi 一步步接（找地址 → 建连接 → 授权 → 选工具）；手动填表收进「⋯ → 手动填写」
  // （一致性审查附录 A-11：不再并列两套做同一件事的入口）
  const add = owner ? (
    kind === "mcp" ? (
      <>
        <Button onClick={() => openKumiBuild("mcp")} data-mcp-connect>
          <Sparkles />
          {t("接入 MCP")}
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" aria-label={t("更多添加方式")} data-mcp-more>
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => openDrawer(null, "config")}>{t("手动填写")}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </>
    ) : (
      <Button onClick={() => openDrawer(null, "config")}>
        <Plus />
        {t("添加工具")}
      </Button>
    )
  ) : null;

  return (
    <>
      {/* 搜索与「添加」贴在页头下面（docs/ui-patterns.md「页头与表头吸顶」） */}
      <StickyBar className="flex items-center gap-2 px-4 md:px-8 pt-4 pb-3">
        <SearchInput value={query} onChange={setQuery} placeholder={kind === "mcp" ? t("搜索 MCP 服务") : t("搜索工具")} className="w-60" />
        <span className="ml-auto" />
        {add}
      </StickyBar>
      {!owner && <PermissionNote className="mx-4 md:mx-8 mb-3">{t("只有工作空间所有者可以修改连接。你可以查看配置、可用工具和历史版本。")}</PermissionNote>}
      {all.length === 0 ? (
        <EmptyState
          icon={KIND_ICON[kind]}
          title={kind === "tool" ? t("还没有工具") : t("还没有 MCP 服务")}
          description={
            kind === "tool"
              ? t("添加一个带参数定义的 HTTP 工具，Agent 就能调用你的业务接口。") + (owner ? "" : t("请联系工作空间所有者添加。"))
              : owner
                ? // MCP 空状态只说一句怎么开始，主按钮就在上面的工具栏里，不再重复（UX 审查 #15）
                  t("点「接入 MCP」，告诉 Kumi 你要接哪个服务。")
                : t("请联系工作空间所有者接入 MCP 服务。")
          }
          action={kind === "mcp" ? undefined : (add ?? undefined)}
        />
      ) : list.length === 0 ? (
        <EmptyState
          compact
          title={kind === "mcp" ? t("没有匹配「{query}」的 MCP 服务", { query: query.trim() }) : t("没有匹配「{query}」的工具", { query: query.trim() })}
          description={t("换个关键词，或者清空搜索查看全部。")}
          action={
            <Button variant="secondary" size="sm" onClick={() => setQuery("")}>
              {t("清空搜索")}
            </Button>
          }
        />
      ) : (
        <ul aria-label={kind === "mcp" ? t("MCP 服务") : t("工具")} className="mx-4 md:mx-8 mt-0 mb-6 list-none overflow-hidden rounded-lg border border-border-soft bg-surface p-0">
          {list.map((r) => {
            const h = currentMcpHealth(r, health[r.id]);
            const primary = primaryConnectionAction(r, role, h);
            // 这一行有任何进行中的动作（包括从 ⋯ 点的）：主按钮禁用并转圈（F1.5、F7）
            const busy = (actions.busy[r.id]?.length ?? 0) > 0;
            const hint = oauthHint(r, !!actions.authStarted[r.id], role);
            const link = actions.authStarted[r.id];
            return (
              <ResourceRow
                key={r.id}
                icon={createElement(KIND_ICON[kind])}
                name={r.name}
                description={connectionDescription(r, actions.lastError[r.id], !owner, h)}
                pills={connectionPills(r, h)}
                hint={
                  hint && (
                    <>
                      {hint}
                      {link && (
                        <>
                          {" "}
                          {t("没有看到授权页？")}
                          <a href={link} target="_blank" rel="noopener noreferrer" className="text-accent-ink underline underline-offset-4">
                            {t("打开授权页 ↗")}
                          </a>
                        </>
                      )}
                    </>
                  )
                }
                // 没有 Agent 绑定时不写「未使用」：Kumi 直接用工作空间里的 MCP 与工具（同技能页 UX 审查 #12；乔布斯评审 P2-9）
                usage={((n) => (n ? usageText(n) : undefined))(agentsUsing(r, data.resources).length)}
                primary={{
                  label: actionLabel(primary, r, role, h),
                  onClick: () => run(primary, r),
                  busy,
                  strong: primary === "authorize",
                }}
                menu={menuConnectionActions(r, role, h).map((a) => ({
                  key: a,
                  label: actionLabel(a, r, role, h),
                  onSelect: () => run(a, r),
                  destructive: a === "delete",
                  disabled: busy && (a === "discover" || a === "authorize"),
                }))}
                menuLabel={t("更多操作 · {name}", { name: r.name })}
              />
            );
          })}
        </ul>
      )}
      {mounted && slot && (
        <ConnectionDrawer
          key={slot.key}
          kind={kind}
          resource={drawerResource}
          open={!!drawer}
          tab={slot.tab}
          onTab={(tab) => setDrawer((d) => (d ? { ...d, tab } : d))}
          readOnly={!owner}
          refresh={refresh}
          onClose={closeDrawer}
          onShow={(id, tab) => setDrawer((d) => (d ? { ...d, id, tab } : d))}
          onDirtyChange={(dirty) => {
            drawerDirty.current = dirty;
          }}
          discover={kind === "mcp" ? actions.discover : undefined}
        />
      )}
      <ConfirmDialog
        open={!!deleting}
        onClose={() => setDeleting(null)}
        title={kind === "mcp" ? t("删除 MCP 服务「{name}」？", { name: target?.name ?? "" }) : t("删除工具「{name}」？", { name: target?.name ?? "" })}
        description={t("连接配置和已保存的密钥会一起删除，无法撤销。")}
        blockedReason={target ? inUseReason(agentsUsing(target, data.resources)) : null}
        errorPrefix={t("删除连接失败：")}
        successMessage={t("连接已删除")}
        onConfirm={async () => {
          const id = deleting!.id;
          await del(`/resources/${id}`);
          if (drawer?.id === id) closeDrawer();
          await refresh().catch(() => {});
        }}
      />
    </>
  );
}
