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
  CircleCheck,
  PenLine,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button, PageTitle, Empty, time } from "./common";
import { cn } from "@/lib/utils";
import type { Bootstrap, Resource } from "../../shared/types";

// Agent 标识色。与 AgentEditor.tsx 的 AGENT_COLORS/agentSwatch 同一约定
// （Tailwind 内置调色板类名，不是硬编码色值，design-lint 的十六进制门禁不会命中）——
// 各文件各自持有一份，不跨文件共享私有实现。样式清理时 .agent-icon 的配色 CSS
// （.blue/.violet/.teal）被整体删除，这里顺带补上：之前每张 Agent 卡片的标识色图标
// 都是无色的（灰底），现在换成库 Card 的同时一并修好。
const AGENT_SWATCH: Record<string, string> = {
  blue: "bg-blue-500",
  violet: "bg-violet-500",
  teal: "bg-teal-500",
};
const agentSwatch = (color: string) =>
  AGENT_SWATCH[color] || "bg-muted-foreground";

// 状态三重编码（图标 + 文字 + 颜色），与 Resources.tsx / AgentEditor.tsx 里同名的
// 本地组件同一约定，各文件各自持有一份，不跨文件共享私有实现。
function StatusBadge({ ready }: { ready: boolean }) {
  return ready ? (
    <Badge variant="success" className="gap-1">
      <CircleCheck size={12} />
      已就绪
    </Badge>
  ) : (
    <Badge variant="secondary" className="gap-1">
      <PenLine size={12} />
      草稿
    </Badge>
  );
}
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
          <Card className="stat" key={label}>
            <div className="stat-top">
              {label}
              <Icon size={17} />
            </div>
            <strong>{n}</strong>
            <small>{caption}</small>
          </Card>
        ))}
      </div>
      <div className="work-grid">
        <div>
          <div className="section-bar">
            <h2>
              全部 Agent{" "}
              <span className="text-sm font-normal text-muted-foreground">
                {count("agent")}
              </span>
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
              <Card className="agent-card group relative" key={a.id}>
                {/* 悬浮态：状态层叠加中性 8% + 边框加深，不用阴影表达浮起（阴影在
                    暗色模式下失效）。库 Card 组件不吃观感 className，所以用一层
                    绝对定位的纯 div 叠在上面——与 Conversations.tsx 会话列表项的
                    悬浮叠层是同一手法。 */}
                <div
                  aria-hidden
                  className="pointer-events-none absolute inset-0 rounded-[inherit] border border-transparent transition-colors group-hover:border-foreground/20 group-hover:bg-foreground/[0.08]"
                />
                <div className="agent-top">
                  <div
                    className={cn(
                      "agent-icon rounded-full text-white",
                      agentSwatch(a.data.color),
                    )}
                  >
                    <Bot size={24} />
                  </div>
                  <div>
                    <h3>{a.name}</h3>
                    <StatusBadge ready={a.data.status === "ready"} />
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
                    variant="secondary"
                    onClick={() => run(a.id)}
                    disabled={data.workspace.role === "viewer"}
                  >
                    <Play size={13} />
                    运行
                  </Button>
                </div>
              </Card>
            ))}
            {data.workspace.role !== "viewer" && (
              <button
                className="add-agent rounded-xl border border-dashed text-muted-foreground transition-colors hover:border-foreground/30 hover:bg-foreground/[0.04] hover:text-foreground"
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
          <Card className="quickstart">
            <Boxes size={27} />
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
          </Card>
          <Card className="panel">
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
                    <MessageSquare
                      size={15}
                      className="mt-1 text-muted-foreground"
                    />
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
          </Card>
        </aside>
      </div>
    </div>
  );
}
