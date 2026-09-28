import { useState, useEffect } from "react";
import {
  Bot,
  MessageSquare,
  BookOpen,
  Wrench,
  Plug,
  Brain,
  Settings as SettingsIcon,
  Layers,
  ChevronDown,
  ChevronRight,
  Plus,
  LogOut,
  Loader2,
  FileCode,
} from "lucide-react";
import {
  SidebarProvider,
  Sidebar,
  SidebarHeader,
  SidebarContent,
  SidebarFooter,
  SidebarMenu,
  SidebarMenuItem,
  SidebarMenuButton,
  SidebarInset,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Toaster } from "@/components/ui/sonner";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Button, Modal, Field, Submit, Empty } from "@/components/common";
import Auth from "@/components/Auth";
import Dashboard from "@/components/Dashboard";
import AgentEditor from "@/components/AgentEditor";
import {
  Skills,
  Connections,
  Memories,
  Artifacts,
} from "@/components/Resources";
import Conversations from "@/components/Conversations";
import Settings from "@/components/Settings";
import { api, post, setWorkspace, workspaceId } from "./api";
import type { Bootstrap } from "../shared/types";

// 设计稿把工具 / MCP / Skills / 记忆合成一张「连接与资源」页（页内用 Tab
// 切换），所以导航里也是一个入口，不再是四条。四个路由都还在，深链接与
// Dashboard 的跳转不受影响；resourceViews 用来让这一条在其中任意一个路由下
// 都保持选中。
// 「资产库」不在其中：资产是 Agent 的【产出物】，不是"能调用的外部能力"，
// 也不需要绑定到 Agent。把它塞进这张表会让它跟工具/MCP/Skills/记忆共用
// 「连接与资源」那个页头和 Tab 栏，概念上是错的，用户也找不到它。
const resourceViews = ["tools", "mcp", "skills", "memory"];
const nav = [
  { key: "agents", label: "Agent 构建", icon: Bot },
  { key: "sessions", label: "会话管理", icon: MessageSquare },
  { key: "tools", label: "连接与资源", icon: Plug },
  { key: "artifacts", label: "资产库", icon: FileCode },
];
export default function App() {
  const [data, setData] = useState<Bootstrap | null>(null),
    [auth, setAuth] = useState<any>(null),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(""),
    [route, setRoute] = useState(() => location.hash.slice(1).split("/")),
    [workspaceOpen, setWorkspaceOpen] = useState(false),
    [newName, setNewName] = useState(""),
    [creating, setCreating] = useState(false);
  const view = route[0] || "agents",
    selectedId = route[1] || "";
  const navigate = (v: string, id = "") => {
    location.hash = v + (id ? "/" + id : "");
  };
  const refresh = async () => {
    try {
      const r = await api<Bootstrap>("/bootstrap");
      setData(r);
      setWorkspace(r.workspace.id);
      setError("");
    } catch (e: any) {
      if (e.status === 403 && workspaceId) {
        setWorkspace("");
        const r = await api<Bootstrap>("/bootstrap");
        setData(r);
        setWorkspace(r.workspace.id);
      } else if (e.status === 401) {
        setData(null);
        const status = await api("/auth/status");
        setAuth(status);
      } else throw e;
    }
  };
  const init = async () => {
    setLoading(true);
    setError("");
    try {
      const a = await api("/auth/status");
      setAuth(a);
      if (a.user) await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void init();
    const fn = () => setRoute(location.hash.slice(1).split("/"));
    window.addEventListener("hashchange", fn);
    return () => window.removeEventListener("hashchange", fn);
  }, []);
  const start = async (aid: string) => {
    try {
      const s = await post("/sessions", { agentId: aid });
      await refresh();
      navigate("sessions", s.id);
    } catch (e) {
      toast.error(
        `启动会话失败：${(e as Error).message}，请检查网络连接后重试。`,
      );
    }
  };
  if (loading)
    return (
      <div className="boot">
        <div className="brandmark">π</div>
        <Loader2 className="spin" size={20} />
        <p>正在打开 Pi Studio…</p>
      </div>
    );
  if (!data)
    return (
      <>
        <Toaster richColors position="top-right" />
        {error ? (
          <Empty title="暂时无法连接本地服务" description={error}>
            <Button onClick={init}>重新连接</Button>
          </Empty>
        ) : (
          <Auth
            setup={!!auth?.setupRequired}
            done={() => {
              setWorkspace("");
              void init();
            }}
          />
        )}
      </>
    );
  const currentLabel =
    view === "agent"
      ? "Agent 配置"
      : view === "settings"
        ? "模型与设置"
        : // 四个资源路由共用一条导航项，nav 里只有 "tools" 一条，所以
          // 其余三个要显式落到同一个标签上，否则会掉进兜底值。
          resourceViews.includes(view)
          ? "连接与资源"
          : nav.find((x) => x.key === view)?.label || "Agent 构建";
  return (
    <SidebarProvider
      style={{ "--sidebar-width": "236px" } as React.CSSProperties}
    >
      <Sidebar>
        <SidebarHeader className="p-0">
          <div className="brand">
            <span className="brandmark">π</span>
            <div>
              Pi Studio<small>AGENT WORKSPACE</small>
            </div>
          </div>
          <button
            className="workspace-button"
            onClick={() => setWorkspaceOpen(true)}
          >
            <Layers size={16} />
            <div>
              <strong>{data.workspace.name}</strong>
              <small>
                {
                  { owner: "所有者", editor: "编辑者", viewer: "查看者" }[
                    data.workspace.role
                  ]
                }{" "}
                · 本地工作空间
              </small>
            </div>
            <ChevronDown size={14} className="ml-auto" />
          </button>
        </SidebarHeader>
        <SidebarContent className="app-nav">
          <div className="nav-label">工作台</div>
          <SidebarMenu>
            {nav.map((n) => (
              <NavigationButton
                key={n.key}
                active={
                  view === n.key ||
                  (view === "agent" && n.key === "agents") ||
                  (n.key === "tools" && resourceViews.includes(view))
                }
                onClick={() => navigate(n.key)}
              >
                <n.icon size={16} />
                <span>{n.label}</span>
                {n.key === "agents" && (
                  <span className="nav-count">
                    {data.resources.filter((r) => r.kind === "agent").length}
                  </span>
                )}
              </NavigationButton>
            ))}
          </SidebarMenu>
          <div className="nav-label">工作空间</div>
          <SidebarMenu>
            <NavigationButton
              active={view === "settings"}
              onClick={() => navigate("settings")}
            >
              <SettingsIcon size={16} />
              模型与设置
            </NavigationButton>
          </SidebarMenu>
        </SidebarContent>
        <SidebarFooter className="p-0">
          <div className="side-footer">
            <strong>Pi Core</strong> · Agent runtime
            <br />
            <span>你的工具，你的工作流。</span>
          </div>
          <div className="side-user">
            <div className="avatar">{data.user.name[0]}</div>
            <div>
              <strong>{data.user.name}</strong>
              <small>本地账户</small>
            </div>
            <Button
              variant="ghost"
              size="icon-sm"
              className="app-signout"
              aria-label="退出登录"
              onClick={async () => {
                await post("/auth/logout");
                setData(null);
                await init();
              }}
            >
              <LogOut size={16} />
            </Button>
          </div>
        </SidebarFooter>
      </Sidebar>
      {/* B8: `bg-background` used to be silently ignored — SidebarInset is
          a library component and appearance className overrides on library
          components don't take effect (only layout classes like min-w-0
          do); the design-lint gate just couldn't see it because ui/
          sidebar.tsx used `export *`, which put the whole Sidebar family
          outside rule 4's component list. Dropped rather than kept, since
          it was dead weight — the library's own default background is
          already correct here. */}
      <SidebarInset className="min-w-0">
        <header className="topbar">
          <SidebarTrigger className="mobile-only" label="切换侧边栏" />
          <div className="breadcrumb">
            工作空间
            <ChevronRight size={13} />
            <strong>{currentLabel}</strong>
          </div>
          <div className="topbar-right">
            <span className="workspace-pill">{data.workspace.name}</span>
            <span className="avatar">{data.user.name[0]}</span>
          </div>
        </header>
        {view === "agent" ? (
          <AgentEditor
            key={selectedId}
            agentId={selectedId || "new"}
            data={data}
            navigate={navigate}
            refresh={refresh}
            run={start}
          />
        ) : view === "sessions" ? (
          <Conversations
            key={data.workspace.id}
            data={data}
            sessionId={selectedId}
            navigate={navigate}
            refresh={refresh}
            run={start}
          />
        ) : view === "skills" ? (
          <Skills data={data} refresh={refresh} navigate={navigate} />
        ) : view === "tools" || view === "mcp" ? (
          <Connections
            key={view + data.workspace.id}
            kind={view === "tools" ? "tool" : "mcp"}
            data={data}
            refresh={refresh}
            navigate={navigate}
          />
        ) : view === "memory" ? (
          <Memories data={data} refresh={refresh} navigate={navigate} />
        ) : view === "artifacts" ? (
          <Artifacts data={data} refresh={refresh} navigate={navigate} />
        ) : view === "settings" ? (
          <Settings key={data.workspace.id} data={data} refresh={refresh} />
        ) : (
          <Dashboard data={data} navigate={navigate} run={start} />
        )}
      </SidebarInset>
      <Modal
        open={workspaceOpen}
        onClose={() => setWorkspaceOpen(false)}
        title="工作空间"
        description="每个工作空间独立保存 Agent、凭证、记忆与会话。"
      >
        <div className="form-section">
          <div className="workspace-list">
            {data.workspaces.map((w) => {
              const active = w.id === data.workspace.id;
              return (
                <button
                  className={cn(
                    "workspace-choice rounded-md transition-colors",
                    active
                      ? "bg-foreground/[0.08]"
                      : "hover:bg-foreground/[0.08]",
                  )}
                  key={w.id}
                  aria-current={active ? "true" : undefined}
                  onClick={async () => {
                    setWorkspace(w.id);
                    try {
                      await refresh();
                      navigate("agents");
                      setWorkspaceOpen(false);
                    } catch (e) {
                      toast.error(
                        `切换工作空间失败：${(e as Error).message}，请重试或刷新页面。`,
                      );
                    }
                  }}
                >
                  <Layers size={18} />
                  <span className={active ? "font-semibold" : undefined}>
                    {w.name}
                  </span>
                  <Badge variant="secondary" className="ml-auto">
                    {
                      { owner: "所有者", editor: "编辑者", viewer: "查看者" }[
                        w.role
                      ]
                    }
                  </Badge>
                </button>
              );
            })}
          </div>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setCreating(true);
              try {
                const w = await post("/workspaces", { name: newName });
                setWorkspace(w.id);
                await refresh();
                navigate("agents");
                setWorkspaceOpen(false);
                setNewName("");
              } catch (e) {
                toast.error(
                  `创建工作空间失败：${(e as Error).message}，请检查名称后重试。`,
                );
              } finally {
                setCreating(false);
              }
            }}
          >
            <Field label="创建新的工作空间">
              <Input
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                required
                maxLength={60}
                placeholder="工作空间名称"
              />
            </Field>
            <div className="form-actions">
              <Submit busy={creating} label="创建工作空间" />
            </div>
          </form>
        </div>
      </Modal>
      <Toaster richColors position="top-right" />
    </SidebarProvider>
  );
}
function NavigationButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  const { setOpenMobile } = useSidebar();
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        isActive={active}
        // 导航项按同类工具的密度：36px 行高、13px、500 字重。
        // 内边距走 .app-nav-item（见 style.css）：库的 ptx- reset 会把
        // 这里传的 px-* 清零，只有类名本身留得住。
        className="app-nav-item h-9 gap-2.5 text-xs font-medium"
        onClick={() => {
          onClick();
          setOpenMobile(false);
        }}
      >
        {children}
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}
