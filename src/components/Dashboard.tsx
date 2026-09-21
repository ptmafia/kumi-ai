import { useState } from "react";
import {
  Bot,
  BookOpen,
  Wrench,
  MessageSquare,
  Search,
  Plus,
  Play,
  ArrowUpRight,
  Boxes,
  Brain,
  Settings2,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button, PageTitle, Empty, time } from "./common";
import type { Bootstrap, Resource } from "../../shared/types";
export default function Dashboard({
  data,
  navigate,
  run,
}: {
  data: Bootstrap;
  navigate: (view: string, id?: string) => void;
  run: (agentId: string) => void;
}) {
  const [q, setQ] = useState("");
  const agents = data.resources.filter(
    (r) =>
      r.kind === "agent" &&
      (r.name + r.data.description).toLowerCase().includes(q.toLowerCase()),
  );
  const count = (kind: string) =>
    data.resources.filter((r) => r.kind === kind).length;
  return (
    <div className="page">
      <PageTitle
        title="Agent 构建"
        description="把业务经验、工具与知识，组合成可以执行任务的 Agent。"
      >
        <Button
          onClick={() => navigate("agent", "new")}
          disabled={data.workspace.role === "viewer"}
        >
          <Plus size={16} />
          创建 Agent
        </Button>
      </PageTitle>
      <div className="stats">
        {[
          ["我的 Agent", count("agent"), Bot, "配置独立的职责与能力"],
          ["Agent Skills", count("skill"), BookOpen, "按需加载的业务技能"],
          ["可用工具", count("tool"), Wrench, "连接数据与实际操作"],
          [
            "累计会话",
            data.sessions.length,
            MessageSquare,
            "每一次工作的完整记录",
          ],
        ].map(([label, n, Icon, caption]: any) => (
          <div className="stat" key={label}>
            <div className="stat-top">
              {label}
              <Icon size={17} />
            </div>
            <strong>{n}</strong>
            <small>{caption}</small>
          </div>
        ))}
      </div>
      <div className="work-grid">
        <div>
          <div className="section-bar">
            <h2>
              全部 Agent <span className="muted small">{count("agent")}</span>
            </h2>
            <div className="search">
              <Search />
              <Input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="搜索 Agent…"
                aria-label="搜索 Agent"
              />
            </div>
          </div>
          <div className="agent-grid">
            {agents.map((a) => (
              <div className="agent-card" key={a.id}>
                <div className="agent-top">
                  <div className={"agent-icon " + a.data.color}>
                    <Bot size={24} />
                  </div>
                  <div>
                    <h3>{a.name}</h3>
                    <span
                      className={
                        "tag " + (a.data.status === "ready" ? "green" : "")
                      }
                    >
                      {a.data.status === "ready" ? "已就绪" : "草稿"}
                    </span>
                  </div>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="ml-auto"
                    aria-label={"编辑 " + a.name}
                    onClick={() => navigate("agent", a.id)}
                  >
                    <Settings2 size={16} />
                  </Button>
                </div>
                <p className="agent-description">
                  {a.data.description || "为这个 Agent 配置职责、技能与工具。"}
                </p>
                <div className="agent-meta">
                  <span>
                    <BookOpen size={13} />
                    {a.data.skillIds.length} 个技能
                  </span>
                  <span>
                    <Wrench size={13} />
                    {a.data.toolIds.length + a.data.mcpIds.length} 个连接
                  </span>
                  {a.data.memoryEnabled && (
                    <span>
                      <Brain size={13} />
                      记忆
                    </span>
                  )}
                </div>
                <div className="agent-bottom">
                  <span className="model-label">
                    {a.data.providerId === "demo"
                      ? "演示模型 · 无 API 消耗"
                      : a.data.model ||
                        data.resources.find((p) => p.id === a.data.providerId)
                          ?.data.model ||
                        "模型未配置"}
                  </span>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => run(a.id)}
                    disabled={data.workspace.role === "viewer"}
                  >
                    <Play size={13} />
                    运行
                  </Button>
                </div>
              </div>
            ))}
            {data.workspace.role !== "viewer" && (
              <button
                className="add-agent"
                onClick={() => navigate("agent", "new")}
              >
                <Plus size={27} />
                创建新的 Agent<span>从你的业务目标开始</span>
              </button>
            )}
          </div>
          {!agents.length && q && (
            <Empty
              title="没有找到匹配的 Agent"
              description="试试其他名称或描述。"
            />
          )}
        </div>
        <aside className="dashboard-aside">
          <div className="quickstart">
            <Boxes size={27} color="#9bb0ff" />
            <h3>从一个任务开始</h3>
            <p>定义目标、连接能力，然后在对话中验证效果。</p>
            {[
              "写下 Agent 的职责与边界",
              "绑定 Skills 和业务工具",
              "开启会话，查看执行过程",
            ].map((t, i) => (
              <div className="step-item" key={t}>
                <span className="step-no">{i + 1}</span>
                {t}
              </div>
            ))}
            <button
              className="quickstart-link"
              onClick={() => navigate("skills")}
            >
              管理 Agent Skills
              <ArrowUpRight size={14} />
            </button>
          </div>
          <div className="panel">
            <div className="panel-head">
              <h3>最近会话</h3>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="查看全部会话"
                onClick={() => navigate("sessions")}
              >
                <ArrowUpRight size={15} />
              </Button>
            </div>
            <div className="panel-body recent-body">
              {data.sessions
                .filter((s) => !s.archived)
                .slice(0, 5)
                .map((s) => (
                  <button
                    className="recent"
                    key={s.id}
                    onClick={() => navigate("sessions", s.id)}
                  >
                    <MessageSquare size={15} className="mt-1 muted" />
                    <div>
                      <strong>{s.name}</strong>
                      <small>{time(s.updatedAt)}</small>
                    </div>
                  </button>
                ))}
              {!data.sessions.length && (
                <Empty
                  compact
                  title="还没有会话"
                  description="运行一个 Agent，开始第一次任务。"
                />
              )}
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
