import { useState, useEffect, useRef } from "react";
import {
  Bot,
  Plus,
  ArrowUp,
  Square,
  CornerDownLeft,
  ChevronUp,
  MessageSquare,
  BookOpen,
  Wrench,
  ChevronRight,
  Download,
  Archive,
  Trash2,
  Pencil,
  Check,
  FlaskConical,
  AlertCircle,
  AlertTriangle,
  Menu,
  Search,
  Sparkles,
  FileCode,
} from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { toast } from "sonner";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Spinner } from "@/components/ui/spinner";
import { Badge } from "@/components/ui/badge";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from "@/components/ui/collapsible";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import { ButtonGroup } from "@/components/ui/button-group";
import {
  Message,
  MessageAvatar,
  MessageContent,
  MessageHeader,
} from "@/components/ui/message";
import {
  MessageScroller,
  MessageScrollerViewport,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerButton,
  useMessageScroller,
} from "@/components/ui/message-scroller";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { cn } from "@/lib/utils";
import { detectArtifact } from "@/lib/artifact";
import ArtifactPanel from "./ArtifactPanel";
import {
  Button,
  Pick,
  Field,
  Modal,
  Submit,
  Empty,
  Notice,
  Confirm,
  time,
} from "./common";
import { api, post, put, patch, del, download, workspaceId } from "@/api";
import type { Bootstrap, ChatMessage, Run, Session } from "../../shared/types";
/**
 * 流式输出时跟随滚动到底部。
 *
 * 库的 MessageScrollerViewport 自带一套 ResizeObserver 贴底逻辑，但它有竞态：
 * 内容变高的那一帧，浏览器先派发 scroll 事件触发库的 measure()，此时新内容
 * 已撑高 scrollHeight 而 scrollTop 还没动，于是算出「距底部 314px」把
 * stickToEnd 置为 false；随后 ResizeObserver 回调读到 false 就不再贴底——
 * 一旦失手，整轮流式输出都不会再跟随（实测：内容从 593 涨到 907，scrollTop
 * 始终是 0）。
 *
 * 这里自己维护"是否跟随"：只有用户主动上滚离开底部才停下，内容变化一律贴底。
 * 阈值放宽到 64px，避免流式过程中的一两像素抖动误判成"用户想往上看"。
 */
function StickToBottom() {
  const { viewportRef } = useMessageScroller();
  const stick = useRef(true);
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const onScroll = () => {
      stick.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 64;
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [viewportRef]);
  // 无依赖数组：每次渲染后都检查一遍，流式的每个 token 都会走到这里
  useEffect(() => {
    const el = viewportRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  });
  return null;
}

export default function Conversations({
  data,
  sessionId,
  navigate,
  refresh,
  run,
}: {
  data: Bootstrap;
  sessionId: string;
  navigate: (v: string, id?: string) => void;
  refresh: () => Promise<void>;
  run: (id: string) => void;
}) {
  const [session, setSession] = useState<Session | null>(null),
    [messages, setMessages] = useState<ChatMessage[]>([]),
    [runs, setRuns] = useState<Run[]>([]),
    [activeRun, setActiveRun] = useState(""),
    [steering, setSteering] = useState(false),
    [menuOpen, setMenuOpen] = useState(false),
    [partial, setPartial] = useState(""),
    [input, setInput] = useState(""),
    [sending, setSending] = useState(false),
    [loading, setLoading] = useState(false),
    [newOpen, setNewOpen] = useState(false),
    [newAgent, setNewAgent] = useState(
      data.resources.find((r) => r.kind === "agent")?.id || "",
    ),
    [showArchived, setShowArchived] = useState(false),
    [query, setQuery] = useState(""),
    [rename, setRename] = useState(false),
    [title, setTitle] = useState(""),
    [confirm, setConfirm] = useState(false),
    [mobileSessions, setMobileSessions] = useState(false),
    [pending, setPending] = useState<any[]>([]),
    [reasons, setReasons] = useState<Record<string, string>>({}),
    [alwaysAllow, setAlwaysAllow] = useState<Record<string, boolean>>({}),
    [activeTools, setActiveTools] = useState<Record<string, any>>({}),
    [error, setError] = useState(""),
    [notes, setNotes] = useState<string[]>([]),
    [openArtifact, setOpenArtifact] = useState<{
      title: string;
      content: string;
    } | null>(null),
    [saving, setSaving] = useState(false),
    [saveName, setSaveName] = useState(""),
    [saveDesc, setSaveDesc] = useState(""),
    [saveTarget, setSaveTarget] = useState("new"),
    [savingBusy, setSavingBusy] = useState(false);
  const canEdit = data.workspace.role !== "viewer";
  const agent = data.resources.find((r) => r.id === session?.agentId);
  const needle = query.trim().toLowerCase();
  const list = data.sessions
    .filter((s) => (showArchived ? !!s.archived : !s.archived))
    .filter((s) => !needle || s.name.toLowerCase().includes(needle));
  // 设计稿的会话栏按时间分组（「今天」/「更早」），不是一条平铺的列表。
  const dayStart = new Date().setHours(0, 0, 0, 0);
  const groups = [
    { label: "今天", items: list.filter((s) => s.updatedAt >= dayStart) },
    { label: "更早", items: list.filter((s) => s.updatedAt < dayStart) },
  ].filter((g) => g.items.length);
  const load = async () => {
    if (!sessionId) return;
    const r = await api("/sessions/" + sessionId);
    setSession(r.session);
    setMessages(r.messages);
    setRuns(r.runs);
    return r;
  };
  useEffect(() => {
    let cancelled = false;
    setSession(null);
    setMessages([]);
    setPartial("");
    setPending([]);
    setNotes([]);
    setError("");
    setActiveTools({});
    setActiveRun("");
    if (!sessionId) return;
    setLoading(true);
    api("/sessions/" + sessionId)
      .then((r) => {
        if (cancelled) return;
        setSession(r.session);
        setMessages(r.messages);
        setRuns(r.runs);
        setActiveRun(r.session.activeRun || "");
      })
      .catch((e) => !cancelled && setError(e.message))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [sessionId]);
  useEffect(() => {
    if (!activeRun) return;
    const controller = new AbortController();
    let cursor = 0;
    const event = (e: any) => {
      cursor = e.id;
      const d = e.data;
      if (e.type === "assistant_started") setPartial("");
      if (e.type === "text_delta") setPartial((p) => p + d.delta);
      if (e.type === "message_saved") {
        setMessages((m) => (m.some((x) => x.id === d.id) ? m : [...m, d]));
        if (d.role === "assistant") setPartial("");
      }
      if (e.type === "tool_started")
        setActiveTools((t) => ({
          ...t,
          [d.callId]: { ...d, status: "running" },
        }));
      if (e.type === "tool_finished")
        setActiveTools((t) => ({
          ...t,
          [d.callId]: { ...d, status: d.isError ? "error" : "done" },
        }));
      // 工具产出的资产不在消息正文里（detectArtifact 只认正文），所以必须靠这条
      // 事件把它接进来：刷新后 data.resources 里才有内容，下面的卡片才能预览。
      // 后端一直在发这个事件，此前前端完全没有消费它——用户只看得到一张折叠的
      // create_artifact 工具卡片，根本不知道产出了什么。
      if (e.type === "artifact_created") void refresh();
      if (e.type === "approval_required")
        setPending((p) =>
          p.some((x) => x.actionId === d.actionId) ? p : [...p, d],
        );
      if (e.type === "approval_decided")
        setPending((p) => p.filter((x) => x.actionId !== d.actionId));
      if (e.type === "context_trimmed" || e.type === "context_compacted")
        setNotes((p) => (p.includes(d.message) ? p : [...p, d.message]));
      if (e.type === "subagent_started")
        setNotes((p) => {
          const line = `子 Agent「${d.agent}」开始处理`;
          return p.includes(line) ? p : [...p, line];
        });
      if (e.type === "subagent_finished")
        setNotes((p) => {
          const line = `子 Agent「${d.agent}」已${d.status === "completed" ? "完成" : "结束：" + d.status}`;
          return p.includes(line) ? p : [...p, line];
        });
      // 限制 A 的 A-2：崩溃后第一次运行上补发的提示——上次运行里有工具执行到
      // 一半服务就中断了，结果未知。
      if (e.type === "interrupted_effects" && d.interrupted?.length)
        setNotes((p) => {
          const line =
            d.message ||
            `上次运行执行${d.interrupted.map((t: any) => `「${t.label}」`).join("、")}时服务中断，结果未知`;
          return p.includes(line) ? p : [...p, line];
        });
      if (e.type === "skill_loaded")
        setNotes((p) =>
          p.includes("已加载技能：" + d.name)
            ? p
            : [...p, "已加载技能：" + d.name],
        );
      if (e.type === "memory_saved") toast.success("已保存记忆：" + d.name);
      if (e.type === "run_finished") {
        setActiveRun("");
        setActiveTools({});
        setPending([]);
        if (d.error) setError(d.error);
        void load();
        void refresh();
      }
    };
    void (async () => {
      for (
        let attempt = 0;
        attempt < 4 && !controller.signal.aborted;
        attempt++
      ) {
        try {
          const response = await fetch(
            "/api/runs/" + activeRun + "/events?after=" + cursor,
            {
              headers: { "x-workspace-id": workspaceId },
              signal: controller.signal,
            },
          );
          if (!response.ok)
            throw new Error(
              (await response.json()).error || "无法连接运行事件",
            );
          if (!response.body) throw new Error("浏览器不支持流式读取");
          const reader = response.body.getReader(),
            decoder = new TextDecoder();
          let buffer = "";
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const chunks = buffer.split("\n\n");
            buffer = chunks.pop() || "";
            for (const chunk of chunks) {
              const line = chunk
                .split("\n")
                .find((l) => l.startsWith("data: "));
              if (line) event(JSON.parse(line.slice(6)));
            }
          }
          return;
        } catch (e) {
          if (controller.signal.aborted) return;
          if (attempt === 3) {
            setError("事件连接中断，可以重新打开此会话恢复查看。");
            void load();
            return;
          }
          await new Promise((r) => setTimeout(r, 800));
        }
      }
    })();
    return () => controller.abort();
  }, [activeRun]);
  const send = async () => {
    if (!input.trim() || !session || sending || activeRun) return;
    setSending(true);
    setError("");
    setNotes([]);
    setActiveTools({});
    try {
      const r = await post("/sessions/" + session.id + "/runs", { input });
      setInput("");
      setActiveRun(r.runId);
      await refresh();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSending(false);
    }
  };
  const hasDraft = !!input.trim();
  const busy = sending || steering;
  // One primary button whose action follows the current state; the rarer
  // actions live behind the caret so the composer never grows a button row.
  const primary = activeRun
    ? hasDraft
      ? {
          label: "插话",
          icon: <CornerDownLeft size={15} />,
          variant: "default" as const,
          hint: "立刻插入本轮，Agent 会在当前这步之后读到",
          disabled: busy || !canEdit,
          run: () => void steer("steer"),
        }
      : {
          label: "停止运行",
          icon: <Square size={12} />,
          variant: "secondary" as const,
          hint: "立即中断当前任务",
          disabled: !canEdit,
          run: () =>
            void post("/runs/" + activeRun + "/cancel").catch((e) =>
              toast.error((e as Error).message),
            ),
        }
    : {
        label: "发送",
        icon: <ArrowUp size={15} />,
        variant: "default" as const,
        hint: "发送给 Agent",
        disabled: !hasDraft || busy || !canEdit || !!session?.archived,
        run: () => void send(),
      };
  const hasMenu = !!activeRun && hasDraft;
  useEffect(() => {
    if (!hasMenu) setMenuOpen(false);
  }, [hasMenu]);
  const steer = async (mode: "steer" | "followUp") => {
    if (!input.trim() || !activeRun || steering) return;
    setSteering(true);
    try {
      await post("/runs/" + activeRun + "/steer", { input, mode });
      setInput("");
      toast.success(
        mode === "steer" ? "已插入本轮" : "已排队，本次任务收尾后执行",
      );
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSteering(false);
    }
  };
  const toolLabel = (name: string) => {
    if (name === "load_skill") return "加载 Agent Skill";
    if (name === "read_skill_file") return "读取技能文件";
    if (name === "remember") return "保存记忆";
    if (name === "search_memory") return "检索记忆";
    return (
      data.resources.find(
        (r) => r.kind === "tool" && name === "tool_" + r.id.slice(-12),
      )?.name || name
    );
  };
  // 同一会话里已经保存过的资产。版本归属由用户选择而不是自动判断：前端识别方案
  // 下，前端无从知道第二次产出是"上一个的新版本"还是"一个全新的页面"。按会话
  // 自动归并会在一次会话做两个页面时出错；按标题匹配依赖 Agent 随口起的标题。
  const sessionArtifacts = data.resources.filter(
    (r) => r.kind === "artifact" && r.data.sessionId === sessionId,
  );
  const saveArtifact = async () => {
    if (!openArtifact) return;
    if (!saveName.trim()) {
      toast.error("请输入资产名称");
      return;
    }
    setSavingBusy(true);
    try {
      const body = {
        kind: "artifact",
        name: saveName.trim(),
        data: {
          format: "html",
          content: openArtifact.content,
          description: saveDesc.trim(),
          agentId: session?.agentId || "",
          sessionId: sessionId || "",
        },
      };
      if (saveTarget === "new") await post("/resources", body);
      else await put("/resources/" + saveTarget, body);
      await refresh();
      toast.success(saveTarget === "new" ? "已保存到资产库" : "已保存为新版本");
      setSaving(false);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSavingBusy(false);
    }
  };
  const chooseSession = (id: string) => {
    navigate("sessions", id);
    setMobileSessions(false);
  };
  const sessionList = (
    <>
      <div className="session-rail-head">
        {/* 设计稿里「新建会话」是会话栏唯一的主操作，用深色 primary；
            secondary（白底描边）会让它在灰底上退成一个次要按钮。 */}
        <Button
          className="w-full"
          disabled={!canEdit}
          onClick={() => setNewOpen(true)}
        >
          <Plus size={15} />
          新建会话
        </Button>
        <div className="session-filter">
          {/* text-sm lives on the inner span, not the <button>: the
              unlayered "button,textarea,input{font:inherit}" reset in
              style.css hits font-size too (it's the `font` shorthand, not
              just font-weight) and would silently collapse it to the
              inherited size. color utilities (text-foreground /
              text-muted-foreground) aren't part of that shorthand, so
              those stay on the button. */}
          <button
            className={cn(
              "group relative overflow-hidden rounded-md px-2.5 py-1 transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
              !showArchived ? "bg-muted text-foreground" : "text-muted-foreground",
            )}
            onClick={() => setShowArchived(false)}
          >
            {/* Real two-layer state layer, not a background-color swap: a
                separate overlay element composites on hover, so hovering the
                already-selected tab reads visibly darker than either state
                alone (~16% vs ~8%), per the design system's overlay rule. */}
            <span
              aria-hidden
              className="pointer-events-none absolute inset-0 rounded-md bg-foreground/[0.08] opacity-0 transition-opacity group-hover:opacity-100"
            />
            <span
              className={cn(
                "relative text-sm",
                !showArchived && "font-semibold",
              )}
            >
              全部会话
            </span>
          </button>
          <button
            className={cn(
              "group relative overflow-hidden rounded-md px-2.5 py-1 transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
              showArchived ? "bg-muted text-foreground" : "text-muted-foreground",
            )}
            onClick={() => setShowArchived(true)}
          >
            <span
              aria-hidden
              className="pointer-events-none absolute inset-0 rounded-md bg-foreground/[0.08] opacity-0 transition-opacity group-hover:opacity-100"
            />
            <span
              className={cn(
                "relative text-sm",
                showArchived && "font-semibold",
              )}
            >
              已归档
            </span>
          </button>
        </div>
      </div>
      {/* 设计稿的会话栏自带一个 32px 搜索框（图标 + 输入），不是只有列表 */}
      <div className="session-search">
        <Search size={16} aria-hidden />
        <input
          type="search"
          aria-label="搜索会话"
          placeholder="搜索会话"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <div className="session-list">
        {groups.map((g) => (
          <div key={g.label} className="session-group">
            <div className="session-group-label">{g.label}</div>
            {g.items.map((s) => (
          <button
            className={cn(
              "session-item group relative overflow-hidden rounded-md transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
              // 选中态是"在原底色上叠中性 8%"（--accent），不是 bg-muted：
              // 会话栏本身就是 muted 灰底，用 bg-muted 会和底色同色而消失。
              s.id === sessionId && "bg-accent",
            )}
            key={s.id}
            onClick={() => chooseSession(s.id)}
          >
            <span
              aria-hidden
              className="pointer-events-none absolute inset-0 rounded-md bg-foreground/[0.08] opacity-0 transition-opacity group-hover:opacity-100"
            />
            <span className="relative block">
              {/* Kept as <strong> (style.css's ".session-item strong" owns
                  the block/ellipsis layout) but weight is now conditional:
                  the UA default bolds every <strong> regardless of
                  selection, which erased the "selected = bg-muted + text
                  加重" distinction the design system asks for. font-normal/
                  font-semibold here are author-origin rules, so they
                  override the user-agent <strong> default cleanly — no
                  button{font:inherit} trap, this isn't a button/input. */}
              <strong
                className={s.id === sessionId ? "font-semibold" : "font-normal"}
              >
                {/* 设计稿用一个 6px 的品牌绿圆点标运行中；颜色不单独承载
                    含义——次要行同时写出「运行中」三个字。 */}
                {s.activeRun && <span className="session-dot" aria-hidden />}
                {s.name}
              </strong>
              <small>
                {s.activeRun
                  ? "运行中"
                  : data.resources.find((a) => a.id === s.agentId)?.name}{" "}
                · {time(s.updatedAt)}
              </small>
            </span>
          </button>
            ))}
          </div>
        ))}
        {!list.length && (
          <Empty
            compact
            title={
              needle
                ? "没有匹配的会话"
                : showArchived
                  ? "没有已归档会话"
                  : "还没有会话"
            }
          />
        )}
      </div>
    </>
  );
  return (
    <div className="page chat-page">
      <div className="chat-layout">
        <aside className="session-rail">{sessionList}</aside>
        <section className="chat-main">
          <header className="chat-head">
            <Button
              className="mobile-only"
              variant="ghost"
              size="icon-sm"
              aria-label="会话列表"
              onClick={() => setMobileSessions(true)}
            >
              <Menu size={18} />
            </Button>
            {/* 设计稿的会话顶栏只有标题 + Agent 名 + 状态徽章 + 操作，
                没有 Agent 图标块 */}
            <div className="chat-head-title min-w-0">
              <h2>{session?.name || "开始新的会话"}</h2>
              <p>
                {agent?.name || "选择一个 Agent 开始任务"}
                {agent && session?.archived ? " · 已归档" : ""}
              </p>
            </div>
            {/* 运行模式按设计稿是徽章，不是标题下那行灰字里的一段：状态要
                「图标 + 文字 + 颜色」三重编码，拿掉颜色信息仍在。 */}
            {agent && (
              <Badge
                variant={
                  agent.data.providerId === "demo" ? "secondary" : "success"
                }
              >
                {agent.data.providerId === "demo" ? (
                  <FlaskConical size={12} />
                ) : (
                  <Check size={12} />
                )}
                {agent.data.providerId === "demo" ? "演示模式" : "真实模型"}
              </Badge>
            )}
            {session && (
              <div className="actions chat-head-actions">
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="导出会话"
                  onClick={() =>
                    download(
                      "/sessions/" + session.id + "/export",
                      "conversation-" + session.id.slice(-6) + ".json",
                    ).catch((e) => toast.error(e.message))
                  }
                >
                  <Download size={16} />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="重命名会话"
                  disabled={!canEdit}
                  onClick={() => {
                    setTitle(session.name);
                    setRename(true);
                  }}
                >
                  <Pencil size={15} />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={session.archived ? "取消归档" : "归档会话"}
                  disabled={!canEdit || !!activeRun}
                  onClick={async () => {
                    try {
                      await patch("/sessions/" + session.id, {
                        archived: !session.archived,
                      });
                      await load();
                      await refresh();
                      toast.success(session.archived ? "已取消归档" : "已归档");
                    } catch (e) {
                      toast.error((e as Error).message);
                    }
                  }}
                >
                  <Archive size={16} />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="删除会话"
                  disabled={!canEdit || !!activeRun}
                  onClick={() => setConfirm(true)}
                >
                  <Trash2 size={16} />
                </Button>
              </div>
            )}
          </header>
          {loading ? (
            <div className="chat-body flex-1 min-h-0 overflow-y-auto px-[30px] py-[25px]">
              <Empty title="正在读取会话…" />
            </div>
          ) : !session ? (
            <div className="chat-body flex-1 min-h-0 overflow-y-auto px-[30px] py-[25px]">
              <div className="chat-welcome">
                <div className="agent-icon">
                  <MessageSquare size={28} />
                </div>
                <h2>让 Agent 开始工作</h2>
                <p>
                  会话中的消息、技能加载与工具执行记录都会保存。随时回来，继续上一次任务。
                </p>
                <Button onClick={() => setNewOpen(true)} disabled={!canEdit}>
                  <Plus size={16} />
                  新建会话
                </Button>
              </div>
            </div>
          ) : (
            <MessageScroller className="flex-1 min-h-0">
              <MessageScrollerViewport>
                <MessageScrollerContent className="mx-auto w-full max-w-[760px] px-[30px] py-[25px]">
                  {!messages.length && !activeRun && (
                    <MessageScrollerItem>
                      <div className="chat-welcome">
                        <div className={"agent-icon " + agent?.data.color}>
                          <Bot size={30} />
                        </div>
                        <h2>{agent?.name}</h2>
                        <p>{agent?.data.description}</p>
                        {agent?.data.providerId === "demo" && (
                          <Badge variant="warning" className="gap-1">
                            <AlertTriangle size={12} />
                            演示模式 · 固定示例流程 · 未调用大模型
                          </Badge>
                        )}
                        <div className="suggestions">
                          {[
                            "帮我分析落地页转化率下降的原因",
                            "你有哪些技能和工具？",
                            "如何验证这次营销优化有效？",
                          ].map((s) => (
                            <button
                              key={s}
                              onClick={() => setInput(s)}
                              disabled={!canEdit}
                            >
                              {s}
                            </button>
                          ))}
                        </div>
                      </div>
                    </MessageScrollerItem>
                  )}
                  {messages.map((m) =>
                    m.role === "toolResult" ? (
                      <MessageScrollerItem key={m.id}>
                        <Collapsible className="tool-event">
                          {/* text-sm moved off the trigger itself: Radix
                              CollapsibleTrigger renders a native <button>,
                              which style.css's unlayered
                              "button,textarea,input{font:inherit}" reset
                              hits (font shorthand also resets font-size /
                              line-height, not just weight) — text-align
                              (text-left) is unaffected so it stays here. */}
                          {/* 这里原本带 `rounded-md border`：Tailwind v4 的裸
                              `border` 只设宽度，颜色取 currentColor，于是描出
                              一圈近黑边框，套在 .tool-event 自己的浅灰边框里成
                              了双层框。外框由 .tool-event 提供，触发器不再自带
                              边框与圆角。 */}
                          <CollapsibleTrigger className="group flex w-full items-center gap-2 px-3 py-2.5 text-left transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring">
                            <Wrench size={13} />
                            <span>{toolLabel(m.data.toolName)}</span>
                            {/* 成功是默认预期，不值得占一个文字标签——一个次要色
                                的勾就够了（保留 aria-label 给读屏）。失败才需要
                                文字 + 警示色把注意力拉过来。 */}
                            {m.data.isError ? (
                              <span className="tool-event-status is-error">
                                <AlertTriangle size={12} />
                                失败
                              </span>
                            ) : (
                              <Check
                                size={13}
                                className="tool-event-done"
                                aria-label="已完成"
                              />
                            )}
                            <ChevronRight
                              size={13}
                              className="transition-transform group-data-[state=open]:rotate-90"
                            />
                          </CollapsibleTrigger>
                          <CollapsibleContent>
                            <pre>{m.content}</pre>
                          </CollapsibleContent>
                        </Collapsible>
                      </MessageScrollerItem>
                    ) : m.content ? (
                      <MessageScrollerItem key={m.id}>
                        {/* 设计稿里两种消息都是左对齐、头像在左：用户消息
                            靠"灰底气泡"区分，不是靠换边。 */}
                        <Message align="start">
                          <MessageAvatar
                            className={
                              m.role === "user" ? undefined : "avatar-ai"
                            }
                          >
                            {m.role === "user" ? (
                              data.user.name[0]
                            ) : (
                              <Sparkles size={15} />
                            )}
                          </MessageAvatar>
                          <MessageContent>
                            <MessageHeader>
                              {m.role === "user"
                                ? data.user.name
                                : agent?.name || "Agent"}
                              <span className="ml-2">
                                {time(m.createdAt)}
                              </span>
                            </MessageHeader>
                            {m.role === "user" ? (
                              <Bubble variant="muted" align="start">
                                <BubbleContent className="whitespace-pre-wrap">
                                  {m.content}
                                </BubbleContent>
                              </Bubble>
                            ) : (
                              <>
                                <div className="markdown">
                                  <ReactMarkdown remarkPlugins={[remarkGfm]}>
                                    {m.content}
                                  </ReactMarkdown>
                                </div>
                                {(() => {
                                  // 只在消息落库后识别。流式过程中半截 HTML 会
                                  // 反复触发渲染，等完整内容到位再判定。
                                  const art = detectArtifact(m.content);
                                  if (!art) return null;
                                  return (
                                    <button
                                      type="button"
                                      className="artifact-card"
                                      onClick={() => setOpenArtifact(art)}
                                    >
                                      <FileCode size={16} />
                                      <span className="artifact-card-title">
                                        {art.title}
                                      </span>
                                      <span className="artifact-card-meta">
                                        HTML ·{" "}
                                        {Math.ceil(art.content.length / 1024)} KB
                                      </span>
                                      <span className="artifact-card-open">
                                        打开
                                      </span>
                                    </button>
                                  );
                                })()}
                              </>
                            )}
                          </MessageContent>
                        </Message>
                      </MessageScrollerItem>
                    ) : null,
                  )}
                  {sessionArtifacts.map((r: any) => (
                    <MessageScrollerItem key={r.id}>
                      <button
                        type="button"
                        className="artifact-card"
                        onClick={() =>
                          setOpenArtifact({
                            title: r.name,
                            content: r.data.content,
                          })
                        }
                      >
                        <FileCode size={16} />
                        <span className="artifact-card-title">{r.name}</span>
                        <span className="artifact-card-meta">
                          HTML · {Math.ceil(r.data.content.length / 1024)} KB
                        </span>
                      </button>
                    </MessageScrollerItem>
                  ))}
                  {Object.values(activeTools)
                    .filter((t: any) => t.status === "running")
                    .map((t: any) => (
                      <MessageScrollerItem key={t.callId}>
                        {/* 同上：边框与圆角由 .tool-event 提供，裸 `border`
                            会描出 currentColor 的近黑边。 */}
                        <div className="tool-event flex items-center gap-2 px-3 py-2.5">
                          <Spinner className="size-[13px]" label="执行中" />
                          {t.name}
                          <span className="tool-event-status">执行中</span>
                        </div>
                      </MessageScrollerItem>
                    ))}
                  {pending.map((p) => {
                    const decide = async (approved: boolean) => {
                      try {
                        if (approved && alwaysAllow[p.actionId] && p.tool)
                          await post("/agents/" + p.agentId + "/auto-approve", {
                            tool: p.tool,
                            enabled: true,
                          });
                        await post("/actions/" + p.actionId + "/decision", {
                          approved,
                          reason: (reasons[p.actionId] || "").trim(),
                        });
                        setPending((q) =>
                          q.filter((x) => x.actionId !== p.actionId),
                        );
                      } catch (e) {
                        toast.error((e as Error).message);
                      }
                    };
                    // 限制 A 的 A-2：同样参数的调用上次执行到一半服务中断了，
                    // 结果未知——这张卡片是系统强制要求的确认，不是工具本身的审批配置。
                    const retry = p.reason === "retry_after_interrupt";
                    return (
                      <MessageScrollerItem key={p.actionId}>
                        <Card className="approval-card overflow-hidden">
                          {/* 头部的警示底与图标色在 style.css 的
                              .approval-card 里给（设计稿是橙 6% 的一层淡底，
                              不是中性灰）。项目没有 dark mode，所以不用
                              Tailwind 的 dark: 变体——它会退到系统媒体查询，
                              让这块在浅色页面里独自变近黑。语义仍由图标 +
                              措辞承担，颜色只是第三重。 */}
                          <CardHeader className="flex-row items-center gap-2 space-y-0 py-3">
                            <AlertCircle size={17} />
                            <CardTitle className="text-xs">
                              {retry ? "上次执行结果未知，确认再执行一次？" : "确认工具调用"}
                            </CardTitle>
                          </CardHeader>
                          <CardContent className="flex flex-col gap-3 pt-4">
                            {retry && (
                              <Notice variant="destructive">
                                上次执行结果未知（服务中断
                                {p.interruptedAt ? `，${time(p.interruptedAt)}` : ""}
                                ）：这个工具用同样的参数执行到一半就中断了，可能已经生效。
                                请先核实，确认要再执行一次吗？
                              </Notice>
                            )}
                            <p className="m-0 font-medium">{p.name}</p>
                            <pre className="code">
                              {JSON.stringify(p.args, null, 2)}
                            </pre>
                            <Textarea
                              rows={2}
                              maxLength={500}
                              disabled={!canEdit}
                              value={reasons[p.actionId] || ""}
                              placeholder="可选：说明批准或拒绝的理由，模型会看到"
                              onChange={(e) =>
                                setReasons((r) => ({
                                  ...r,
                                  [p.actionId]: e.target.value,
                                }))
                              }
                            />
                            {/* 自动允许对"结果未知的重试"不生效，不在这里给这个选项 */}
                            {p.tool && !retry && (
                              <label className="approval-remember">
                                <Checkbox
                                  disabled={!canEdit}
                                  checked={!!alwaysAllow[p.actionId]}
                                  onCheckedChange={(v) =>
                                    setAlwaysAllow((a) => ({
                                      ...a,
                                      [p.actionId]: !!v,
                                    }))
                                  }
                                />
                                <span>以后自动允许这个工具，不再询问</span>
                              </label>
                            )}
                            <div className="actions">
                              <Button
                                size="sm"
                                disabled={!canEdit}
                                onClick={() => void decide(true)}
                              >
                                <Check size={14} />
                                {retry ? "确认再执行一次" : "允许本次执行"}
                              </Button>
                              <Button
                                size="sm"
                                variant="secondary"
                                disabled={!canEdit}
                                onClick={() => void decide(false)}
                              >
                                拒绝
                              </Button>
                            </div>
                          </CardContent>
                        </Card>
                      </MessageScrollerItem>
                    );
                  })}
                  {partial && (
                    <MessageScrollerItem>
                      <Message align="start">
                        <MessageAvatar>
                          <Bot size={16} />
                        </MessageAvatar>
                        <MessageContent>
                          <MessageHeader>{agent?.name}</MessageHeader>
                          <div className="markdown">
                            <ReactMarkdown remarkPlugins={[remarkGfm]}>
                              {partial}
                            </ReactMarkdown>
                          </div>
                        </MessageContent>
                      </Message>
                    </MessageScrollerItem>
                  )}
                  {activeRun &&
                    !partial &&
                    !pending.length &&
                    !Object.values(activeTools).some(
                      (t: any) => t.status === "running",
                    ) && (
                      <MessageScrollerItem>
                        <div className="thinking">
                          <Spinner
                            className="size-[15px]"
                            label="Agent 正在处理任务"
                          />
                          Agent 正在处理任务…
                        </div>
                      </MessageScrollerItem>
                    )}
                  {notes.length > 0 && (
                    <MessageScrollerItem>
                      <div className="run-notes">
                        {notes.map((n, i) => (
                          <span key={i}>
                            <BookOpen size={12} />
                            {n}
                          </span>
                        ))}
                      </div>
                    </MessageScrollerItem>
                  )}
                  {error && (
                    <MessageScrollerItem>
                      <Notice variant="destructive">{error}</Notice>
                    </MessageScrollerItem>
                  )}
                  <StickToBottom />
                </MessageScrollerContent>
              </MessageScrollerViewport>
              <MessageScrollerButton label="回到底部" />
            </MessageScroller>
          )}
          {session && (
            <div className="composer">
              {/* 设计稿的输入区是"一张 12px 圆角的卡片，里面是无边框的
                  textarea + 底部一行"，而不是"一个带边框的 textarea 外加
                  下面一排按钮"。边框、圆角、focus 态都由 .composer-shell
                  供给（见 style.css）。不叫 .composer-box：那个旧选择器
                  残留的 ".composer-box textarea" 会把内边距压成 2px/4px。 */}
              <div className="composer-shell">
                <Textarea
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  aria-label="发送给 Agent 的消息"
                  placeholder={
                    session.archived
                      ? "请先取消归档，再继续会话"
                      : activeRun
                        ? "Agent 正在运行，可以直接插话补充要求…"
                        : "描述你希望 Agent 完成的任务…"
                  }
                  disabled={!canEdit || !!session.archived}
                  onKeyDown={(e) => {
                    if (
                      e.key === "Enter" &&
                      !e.shiftKey &&
                      !e.nativeEvent.isComposing
                    ) {
                      e.preventDefault();
                      if (activeRun) void steer("steer");
                      else void send();
                    }
                  }}
                />
                <div className="composer-footer">
                  <span className="composer-hint">
                    {activeRun
                      ? hasDraft
                        ? "Enter 插话 · 其他方式见右侧箭头"
                        : "Agent 运行中，可以直接输入补充要求"
                      : "Enter 发送 · Shift + Enter 换行"}
                  </span>
                  <ButtonGroup>
                    {/* 设计稿的发送按钮是 32px 主控件档，不是 24px */}
                    <Button
                      variant={primary.variant}
                      onClick={primary.run}
                      disabled={primary.disabled}
                      title={primary.hint}
                    >
                      {busy ? (
                        <Spinner className="size-[15px]" label="处理中" />
                      ) : (
                        primary.icon
                      )}
                      {primary.label}
                    </Button>
                    {hasMenu && (
                      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
                        <DropdownMenuTrigger asChild>
                          <Button
                            type="button"
                            variant={primary.variant}
                            aria-label="其他发送方式"
                            aria-expanded={menuOpen}
                          >
                            <ChevronUp size={14} />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" side="top">
                          <DropdownMenuItem
                            onSelect={() => void steer("followUp")}
                          >
                            <div className="flex flex-col gap-0.5">
                              <span className="text-sm font-medium">
                                排队
                              </span>
                              <span className="text-xs text-muted-foreground">
                                等这次任务收尾之后再执行
                              </span>
                            </div>
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            className="text-destructive focus:text-destructive"
                            onSelect={() => {
                              post("/runs/" + activeRun + "/cancel").catch(
                                (e) => toast.error((e as Error).message),
                              );
                            }}
                          >
                            停止运行
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}
                  </ButtonGroup>
                </div>
              </div>
              <div className="run-bar mx-auto max-w-[760px]">
                <span>
                  {agent?.data.providerId === "demo"
                    ? "演示模型 · 无真实 API 调用"
                    : "Pi Core · 工具调用按配置执行"}
                </span>
                {runs.at(-1) && (
                  <>
                    <span>最近运行 {runs.at(-1)!.turns} 轮</span>
                    <span>{runs.at(-1)!.toolCalls} 次工具调用</span>
                    {runs.at(-1)!.mode === "live" && (
                      <span>
                        {runs.at(-1)!.inputTokens + runs.at(-1)!.outputTokens}{" "}
                        tokens
                      </span>
                    )}
                  </>
                )}
              </div>
            </div>
          )}
          {openArtifact && (
            <ArtifactPanel
              title={openArtifact.title}
              content={openArtifact.content}
              onClose={() => setOpenArtifact(null)}
              onSave={
                canEdit
                  ? () => {
                      setSaveName(openArtifact.title);
                      setSaveDesc("");
                      setSaveTarget("new");
                      setSaving(true);
                    }
                  : undefined
              }
            />
          )}
        </section>
      </div>
      <Modal
        open={saving}
        onClose={() => setSaving(false)}
        title="保存到资产库"
        description="留存这份产出，之后可以在「资产库」里找到它。"
      >
        <div className="form-section">
          {sessionArtifacts.length > 0 && (
            <Field label="保存方式">
              <Pick
                label="保存方式"
                value={saveTarget}
                onChange={setSaveTarget}
                options={[
                  { value: "new", label: "新建资产" },
                  ...sessionArtifacts.map((r) => ({
                    value: r.id,
                    label: "更新到「" + r.name + "」",
                  })),
                ]}
              />
            </Field>
          )}
          <Field label="名称">
            <Input
              value={saveName}
              onChange={(e) => setSaveName(e.target.value)}
              placeholder="给这份资产起个名字"
            />
          </Field>
          <Field label="描述" help="一句话说明它是什么，方便以后找到它。">
            <Input
              value={saveDesc}
              onChange={(e) => setSaveDesc(e.target.value)}
              placeholder="可留空"
            />
          </Field>
          <div className="form-actions">
            <Submit busy={savingBusy} onClick={saveArtifact} label="保存" />
          </div>
        </div>
      </Modal>
      <Modal
        open={newOpen}
        onClose={() => setNewOpen(false)}
        title="新建会话"
        description="选择负责这次任务的 Agent。"
      >
        <div className="form-section">
          <Field label="Agent">
            <Pick
              label="Agent"
              value={newAgent}
              onChange={setNewAgent}
              options={data.resources
                .filter((a) => a.kind === "agent")
                .map((a) => ({ value: a.id, label: a.name }))}
            />
          </Field>
          <div className="form-actions">
            <Button
              disabled={!newAgent}
              onClick={() => {
                setNewOpen(false);
                run(newAgent);
              }}
            >
              开始会话
            </Button>
          </div>
        </div>
      </Modal>
      <Modal open={rename} onClose={() => setRename(false)} title="重命名会话">
        <form
          className="form-section"
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              await patch("/sessions/" + session!.id, { name: title });
              await load();
              await refresh();
              setRename(false);
            } catch (e) {
              toast.error((e as Error).message);
            }
          }}
        >
          <Field label="会话名称">
            <Input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              required
              maxLength={120}
            />
          </Field>
          <div className="form-actions">
            <Button type="submit">保存</Button>
          </div>
        </form>
      </Modal>
      <Modal
        open={mobileSessions}
        onClose={() => setMobileSessions(false)}
        title="会话列表"
      >
        {sessionList}
      </Modal>
      <Confirm
        open={confirm}
        onClose={() => setConfirm(false)}
        title={`删除会话『${session?.name ?? ""}』？`}
        description="消息、运行记录和工具操作记录都将删除，无法撤销。"
        errorPrefix="删除会话失败："
        onConfirm={async () => {
          await del("/sessions/" + session!.id);
          await refresh();
          navigate("sessions");
        }}
      />
    </div>
  );
}
