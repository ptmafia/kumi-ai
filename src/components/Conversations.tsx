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
  Loader2,
  Download,
  Archive,
  Trash2,
  Pencil,
  Check,
  AlertCircle,
  Brain,
  Menu,
} from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { toast } from "sonner";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Button,
  Pick,
  Field,
  Modal,
  Empty,
  Notice,
  Confirm,
  time,
} from "./common";
import { api, post, patch, del, download, workspaceId } from "@/api";
import type { Bootstrap, ChatMessage, Run, Session } from "../../shared/types";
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
    [rename, setRename] = useState(false),
    [title, setTitle] = useState(""),
    [confirm, setConfirm] = useState(false),
    [mobileSessions, setMobileSessions] = useState(false),
    [pending, setPending] = useState<any[]>([]),
    [reasons, setReasons] = useState<Record<string, string>>({}),
    [alwaysAllow, setAlwaysAllow] = useState<Record<string, boolean>>({}),
    [activeTools, setActiveTools] = useState<Record<string, any>>({}),
    [error, setError] = useState(""),
    [notes, setNotes] = useState<string[]>([]);
  const bottom = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const canEdit = data.workspace.role !== "viewer";
  const agent = data.resources.find((r) => r.id === session?.agentId);
  const list = data.sessions.filter((s) =>
    showArchived ? !!s.archived : !s.archived,
  );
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
    bottom.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, partial, pending, activeTools]);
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
      if (e.type === "approval_required")
        setPending((p) =>
          p.some((x) => x.actionId === d.actionId) ? p : [...p, d],
        );
      if (e.type === "approval_decided")
        setPending((p) => p.filter((x) => x.actionId !== d.actionId));
      if (e.type === "context_trimmed" || e.type === "context_compacted")
        setNotes((p) => (p.includes(d.message) ? p : [...p, d.message]));
      if (e.type === "subagent_finished")
        setNotes((p) => {
          const line = `子 Agent「${d.agent}」已${d.status === "completed" ? "完成" : "结束：" + d.status}`;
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
    if (!menuOpen) return;
    const close = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [menuOpen]);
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
  const chooseSession = (id: string) => {
    navigate("sessions", id);
    setMobileSessions(false);
  };
  const sessionList = (
    <>
      <div className="session-rail-head">
        <Button
          className="w-full"
          variant="secondary"
          disabled={!canEdit}
          onClick={() => setNewOpen(true)}
        >
          <Plus size={15} />
          新建会话
        </Button>
        <div className="session-filter">
          <button
            className={!showArchived ? "active" : ""}
            onClick={() => setShowArchived(false)}
          >
            全部会话
          </button>
          <button
            className={showArchived ? "active" : ""}
            onClick={() => setShowArchived(true)}
          >
            已归档
          </button>
        </div>
      </div>
      <div className="session-list">
        {list.map((s) => (
          <button
            className={"session-item " + (s.id === sessionId ? "active" : "")}
            key={s.id}
            onClick={() => chooseSession(s.id)}
          >
            <strong>
              {s.activeRun && (
                <Loader2 size={12} className="spin inline mr-1" />
              )}
              {s.name}
            </strong>
            <small>
              {data.resources.find((a) => a.id === s.agentId)?.name} ·{" "}
              {time(s.updatedAt)}
            </small>
          </button>
        ))}
        {!list.length && (
          <Empty
            compact
            title={showArchived ? "没有已归档会话" : "还没有会话"}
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
            <div className={"agent-icon " + (agent?.data.color || "")}>
              <Bot size={21} />
            </div>
            <div className="min-w-0">
              <h2>{session?.name || "开始新的会话"}</h2>
              <p>
                {agent?.name || "选择一个 Agent 开始任务"}
                {agent && (
                  <>
                    {" "}
                    ·{" "}
                    {agent.data.providerId === "demo" ? "演示模式" : "真实模型"}
                    {session?.archived ? " · 已归档" : ""}
                  </>
                )}
              </p>
            </div>
            {session && (
              <div className="actions ml-auto">
                <Button
                  variant="ghost"
                  size="icon-sm"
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
                  size="icon-sm"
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
                  size="icon-sm"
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
                  size="icon-sm"
                  aria-label="删除会话"
                  disabled={!canEdit || !!activeRun}
                  onClick={() => setConfirm(true)}
                >
                  <Trash2 size={16} />
                </Button>
              </div>
            )}
          </header>
          <div className="chat-body">
            {loading ? (
              <Empty title="正在读取会话…" />
            ) : !session ? (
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
            ) : (
              <>
                {!messages.length && !activeRun && (
                  <div className="chat-welcome">
                    <div className={"agent-icon " + agent?.data.color}>
                      <Bot size={30} />
                    </div>
                    <h2>{agent?.name}</h2>
                    <p>{agent?.data.description}</p>
                    {agent?.data.providerId === "demo" && (
                      <span className="tag amber">
                        演示模式 · 固定示例流程 · 未调用大模型
                      </span>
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
                )}
                {messages.map((m) =>
                  m.role === "toolResult" ? (
                    <details
                      className={
                        "tool-event " + (m.data.isError ? "error" : "")
                      }
                      key={m.id}
                    >
                      <summary>
                        <Wrench size={13} />
                        {toolLabel(m.data.toolName)}
                        <span className="ml-auto">
                          {m.data.isError ? "失败 / 被阻止" : "已完成"}
                        </span>
                        <ChevronRight size={13} />
                      </summary>
                      <pre>{m.content}</pre>
                    </details>
                  ) : m.content ? (
                    <div className={"message " + m.role} key={m.id}>
                      <div className="message-avatar">
                        {m.role === "user" ? (
                          data.user.name[0]
                        ) : (
                          <Bot size={17} />
                        )}
                      </div>
                      <div className="message-content">
                        <div className="message-author">
                          {m.role === "user"
                            ? data.user.name
                            : agent?.name || "Agent"}
                          <span>{time(m.createdAt)}</span>
                        </div>
                        {m.role === "user" ? (
                          <div className="message-text">{m.content}</div>
                        ) : (
                          <div className="markdown">
                            <ReactMarkdown remarkPlugins={[remarkGfm]}>
                              {m.content}
                            </ReactMarkdown>
                          </div>
                        )}
                      </div>
                    </div>
                  ) : null,
                )}
                {Object.values(activeTools)
                  .filter((t: any) => t.status === "running")
                  .map((t: any) => (
                    <div className="tool-event" key={t.callId}>
                      <summary>
                        <Loader2 size={13} className="spin" />
                        {t.name}
                        <span className="ml-auto">执行中</span>
                      </summary>
                    </div>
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
                  return (
                    <div className="approval-card" key={p.actionId}>
                      <div className="flex items-center gap-2">
                        <AlertCircle size={17} />
                        <strong>确认工具调用</strong>
                      </div>
                      <p>{p.name}</p>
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
                      {p.tool && (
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
                          允许本次执行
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
                    </div>
                  );
                })}
                {partial && (
                  <div className="message">
                    <div className="message-avatar">
                      <Bot size={17} />
                    </div>
                    <div className="message-content">
                      <div className="message-author">{agent?.name}</div>
                      <div className="markdown">
                        <ReactMarkdown remarkPlugins={[remarkGfm]}>
                          {partial}
                        </ReactMarkdown>
                      </div>
                    </div>
                  </div>
                )}
                {activeRun &&
                  !partial &&
                  !pending.length &&
                  !Object.values(activeTools).some(
                    (t: any) => t.status === "running",
                  ) && (
                    <div className="thinking">
                      <Loader2 size={15} className="spin" />
                      Agent 正在处理任务…
                    </div>
                  )}
                {notes.length > 0 && (
                  <div className="run-notes">
                    {notes.map((n, i) => (
                      <span key={i}>
                        <BookOpen size={12} />
                        {n}
                      </span>
                    ))}
                  </div>
                )}
                {error && <Notice warning>{error}</Notice>}
                <div ref={bottom} />
              </>
            )}
          </div>
          {session && (
            <div className="composer">
              <div className="composer-box">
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
                  <div className="composer-send" ref={menuRef}>
                    <Button
                      size="sm"
                      variant={primary.variant}
                      className={hasMenu ? "composer-send-main" : undefined}
                      onClick={primary.run}
                      disabled={primary.disabled}
                      title={primary.hint}
                    >
                      {busy ? (
                        <Loader2 size={15} className="spin" />
                      ) : (
                        primary.icon
                      )}
                      {primary.label}
                    </Button>
                    {hasMenu && (
                      <button
                        type="button"
                        className="composer-send-more"
                        aria-label="其他发送方式"
                        aria-expanded={menuOpen}
                        onClick={() => setMenuOpen((v) => !v)}
                      >
                        <ChevronUp size={14} />
                      </button>
                    )}
                    {hasMenu && menuOpen && (
                      <div className="composer-menu" role="menu">
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setMenuOpen(false);
                            void steer("followUp");
                          }}
                        >
                          <strong>排队</strong>
                          <span>等这次任务收尾之后再执行</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          className="danger"
                          onClick={() => {
                            setMenuOpen(false);
                            post("/runs/" + activeRun + "/cancel").catch((e) =>
                              toast.error(e.message),
                            );
                          }}
                        >
                          <strong>停止运行</strong>
                          <span>立即中断当前任务</span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>
              <div className="run-bar">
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
        </section>
      </div>
      <Modal
        open={newOpen}
        onClose={() => setNewOpen(false)}
        title="新建会话"
        description="选择负责这次任务的 Agent。"
      >
        <div className="form-section">
          <Field label="Agent">
            <Pick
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
        title="删除这段会话？"
        description="消息、运行记录和工具操作记录都将删除，无法撤销。"
        onConfirm={async () => {
          await del("/sessions/" + session!.id);
          await refresh();
          navigate("sessions");
        }}
      />
    </div>
  );
}
