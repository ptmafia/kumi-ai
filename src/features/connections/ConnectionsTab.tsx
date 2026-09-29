import { useEffect, useRef, useState } from "react";
import { Plug, Plus, Wrench } from "lucide-react";
import { del } from "@/api";
import type { Bootstrap, Resource } from "../../../shared/types";
import { isOwner } from "@/app/permissions";
import { agentsUsing, inUseReason, usageText } from "@/app/usage";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { EmptyState } from "@/components/EmptyState";
import { PermissionNote } from "@/components/PermissionNote";
import { SearchInput } from "@/components/SearchInput";
import { Button } from "@/components/ui/button";
import { ConnectionDrawer, type DrawerTab } from "./ConnectionDrawer";
import { ResourceRow } from "@/components/ResourceRow";
import {
  actionLabel,
  connectionDescription,
  connectionPills,
  filterConnections,
  menuConnectionActions,
  primaryConnectionAction,
  type ConnKind,
  type ConnectionAction,
} from "./model";

/** "添加工具" / "添加 MCP 服务"：中文与英文之间留空格（旧页面的"添加MCP 服务"少一个，M0 报告遗留）。 */
const noun = (prefix: string, kind: ConnKind) => (kind === "mcp" ? `${prefix} MCP 服务` : `${prefix}工具`);

/**
 * 连接与能力页的「工具」Tab（spec §10.1–§10.5）。只有所有者能改；其他人看到页顶说明和只读抽屉。
 * 写成按 kind 参数化，Task 3 接上 MCP 的连接测试与授权后同一个组件也用于「MCP」Tab。
 */
/** Sheet 的退场动画时长（src/components/ui/sheet.tsx 的 duration-180）。F5：抽屉关闭后先播完动画再卸载。 */
const DRAWER_EXIT_MS = 180;

export function ConnectionsTab({ kind, data, refresh }: { kind: ConnKind; data: Bootstrap; refresh: () => Promise<void> }) {
  const role = data.workspace.role;
  const owner = isOwner(role);
  const [query, setQuery] = useState("");
  // key 用打开次数（Task 3 的 onShow 靠它就地换成新建的这一条，不重新挂载）
  const opened = useRef(0);
  const [drawer, setDrawer] = useState<{ key: number; id: string | null; tab: DrawerTab } | null>(null);
  // 关闭后是否仍然渲染 ConnectionDrawer：open={!!drawer} 先触发 Sheet 的退场动画，
  // mounted 延迟 180ms 才变 false，动画播完再真正卸载（F5，spec §4.4）。用 ref 记的定时器，
  // 不依赖 useEffect 追 drawer 的变化，避免开抽屉时多一帧才显示、切 Tab 时多一帧才更新的问题。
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
  const all = data.resources.filter((r) => r.kind === kind);
  const list = filterConnections(all, query);
  const drawerResource = slot?.id ? (data.resources.find((r) => r.id === slot.id) ?? null) : null;

  // 抽屉开着时这一项被删掉了（别的标签页、别的成员）：关掉抽屉
  useEffect(() => {
    if (drawer?.id && !drawerResource) closeDrawer();
  }, [drawer?.id, drawerResource]);

  const run = (a: ConnectionAction, r: Resource) => {
    if (a === "history") openDrawer(r.id, "history");
    else if (a === "delete") {
      shown.current = r;
      setDeleting(r);
    } else openDrawer(r.id, "config");
  };

  const target = deleting ?? shown.current;
  const add = owner ? (
    <Button onClick={() => openDrawer(null, "config")}>
      <Plus />
      {noun("添加", kind)}
    </Button>
  ) : null;

  return (
    <>
      <div className="flex items-center gap-2 px-8 pt-4 pb-3">
        <SearchInput value={query} onChange={setQuery} placeholder={noun("搜索", kind)} className="w-60" />
        <span className="ml-auto" />
        {add}
      </div>
      {!owner && <PermissionNote className="mx-8 mb-3">只有工作空间所有者可以修改连接。你可以查看配置、可用工具和历史版本。</PermissionNote>}
      {kind === "mcp" && (
        <p className="mx-8 mt-0 mb-3 text-caption text-ink-3">支持远程 Streamable HTTP 与 SSE。连接后先选择允许使用的工具，再将服务绑定到 Agent。本地 stdio 服务需要先提供 HTTP 桥接。</p>
      )}
      {all.length === 0 ? (
        <EmptyState
          icon={kind === "tool" ? Wrench : Plug}
          title={kind === "tool" ? "还没有集成工具" : "还没有 MCP 连接"}
          description={
            (kind === "tool"
              ? "添加一个带参数定义的 HTTP 工具，即可让 Agent 调用你的业务接口。"
              : "填写服务地址、连接方式和认证密钥，保存后连接测试即可发现可用工具。") + (owner ? "" : "请联系工作空间所有者添加。")
          }
          action={add ?? undefined}
        />
      ) : list.length === 0 ? (
        <EmptyState
          compact
          title={noun(`没有匹配"${query.trim()}"的`, kind)}
          description="换个关键词，或者清空搜索查看全部。"
          action={
            <Button variant="secondary" size="sm" onClick={() => setQuery("")}>
              清空搜索
            </Button>
          }
        />
      ) : (
        <ul aria-label={kind === "mcp" ? "MCP 服务" : "工具"} className="mx-8 mt-0 mb-6 list-none overflow-hidden rounded-lg border border-border-soft bg-surface p-0">
          {list.map((r) => {
            const primary = primaryConnectionAction(r, role);
            return (
              <ResourceRow
                key={r.id}
                icon={kind === "tool" ? <Wrench /> : <Plug />}
                name={r.name}
                description={connectionDescription(r)}
                pills={connectionPills(r)}
                usage={usageText(agentsUsing(r, data.resources).length)}
                primary={{ label: actionLabel(primary, r, role), onClick: () => run(primary, r), strong: primary === "authorize" }}
                menu={menuConnectionActions(r, role).map((a) => ({ key: a, label: actionLabel(a, r, role), onSelect: () => run(a, r), destructive: a === "delete" }))}
                menuLabel={`更多操作 · ${r.name}`}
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
        />
      )}
      <ConfirmDialog
        open={!!deleting}
        onClose={() => setDeleting(null)}
        title={`${noun("删除", kind)}『${target?.name ?? ""}』？`}
        description="连接配置和已保存的密钥会一起删除，无法撤销。"
        blockedReason={target ? inUseReason(agentsUsing(target, data.resources)) : null}
        errorPrefix="删除连接失败："
        successMessage="连接已删除"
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
