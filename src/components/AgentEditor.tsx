import { useState, type ReactNode } from "react";
import {
  ArrowLeft,
  Bot,
  BookOpen,
  Wrench,
  Brain,
  Users,
  ShieldCheck,
  Settings,
  FileText,
  Play,
  Trash2,
  Check,
  PenLine,
  ExternalLink,
  AlertTriangle,
  type LucideIcon,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardHeader,
  CardTitle,
  CardContent,
} from "@/components/ui/card";
import {
  Button,
  Field,
  Pick,
  Submit,
  Notice,
  Empty,
  Confirm,
  time,
} from "./common";
import { post, put, del } from "@/api";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import {
  defaultAgent,
  type AgentConfig,
  type Bootstrap,
  type Resource,
} from "../../shared/types";

const SECTIONS: { value: string; label: string; icon: LucideIcon }[] = [
  { value: "prompt", label: "提示词", icon: FileText },
  { value: "skills", label: "Skills", icon: BookOpen },
  { value: "tools", label: "工具与 MCP", icon: Wrench },
  { value: "agents", label: "子 Agent", icon: Users },
  { value: "approvals", label: "审批", icon: ShieldCheck },
  { value: "memory", label: "记忆", icon: Brain },
  { value: "settings", label: "运行设置", icon: Settings },
];

// blue/violet/teal 是标识色选择器真正要展示的功能性内容（用户要在三个选项里挑一个
// 看得出差异的颜色），不是状态指示，所以不受「颜色不能单独承载含义」限制——这三个
// 颜色本身就是要传达的信息。Tailwind 内置调色板类名，不是硬编码色值，design-lint
// 的「不得硬编码十六进制色值」门禁不会命中（正则只找字面量 #xxxxxx）。
const AGENT_COLORS: { value: string; label: string; swatch: string }[] = [
  { value: "blue", label: "蓝色", swatch: "bg-blue-500" },
  { value: "violet", label: "紫色", swatch: "bg-violet-500" },
  { value: "teal", label: "青色", swatch: "bg-teal-500" },
];
const agentSwatch = (color: string) =>
  AGENT_COLORS.find((c) => c.value === color)?.swatch || "bg-muted-foreground";

// 状态三重编码（图标 + 文字 + 颜色），与 Resources.tsx 里同名的本地组件同一约定，
// 各文件各自持有一份，不跨文件共享私有实现。
function StatusBadge({
  icon: Icon,
  variant,
  className,
  children,
}: {
  icon: LucideIcon;
  variant:
    | "default"
    | "secondary"
    | "destructive"
    | "success"
    | "warning"
    | "information"
    | "ai";
  className?: string;
  children: ReactNode;
}) {
  return (
    <Badge variant={variant} className={cn("gap-1", className)}>
      <Icon size={12} />
      {children}
    </Badge>
  );
}

// 只读 ≠ 禁用：viewer 角色不能用 disabled（那表达「有权用但条件不满足」）。
// Select/Switch/Checkbox 库组件没有 readOnly 概念，这里用 aria-disabled 声明
// 语义，并在捕获阶段拦截指针/键盘事件——事件在到达库组件自身的处理函数之前就被
// stopPropagation，交互被真正挡住，但控件的视觉与可聚焦性保持正常（不是一直不会
// 亮的灰色按钮）。Input/Textarea 走原生 readOnly，不需要这个函数。
function readOnlyGuard(active: boolean) {
  const stop = (e: { preventDefault(): void; stopPropagation(): void }) => {
    e.preventDefault();
    e.stopPropagation();
  };
  return active
    ? {
        "aria-disabled": true as const,
        onPointerDownCapture: stop,
        onClickCapture: stop,
        onKeyDownCapture: stop,
      }
    : {};
}

export default function AgentEditor({
  agentId,
  data,
  navigate,
  refresh,
  run,
}: {
  agentId: string;
  data: Bootstrap;
  navigate: (v: string, id?: string) => void;
  refresh: () => Promise<void>;
  run: (id: string) => void;
}) {
  const original = data.resources.find(
    (a) => a.id === agentId && a.kind === "agent",
  );
  const [name, setName] = useState(original?.name || ""),
    [config, setConfig] = useState<AgentConfig>(
      structuredClone(original?.data || defaultAgent),
    ),
    [busy, setBusy] = useState(false),
    [confirm, setConfirm] = useState(false),
    [tab, setTab] = useState("prompt");
  const readOnly = data.workspace.role === "viewer";
  const guard = readOnlyGuard(readOnly);
  const set = (key: keyof AgentConfig, value: any) =>
    setConfig((c) => ({ ...c, [key]: value }));
  const list = (kind: string) => data.resources.filter((r) => r.kind === kind);
  // 左侧分区导航右侧的计数（设计稿有），全部从当前表单值派生
  const sectionCount = (value: string) =>
    value === "skills"
      ? config.skillIds.length
      : value === "tools"
        ? config.toolIds.length + config.mcpIds.length
        : value === "agents"
          ? config.subAgentIds.length
          : value === "approvals"
            ? (config.autoApprove || []).length
            : 0;
  const toggle = (
    key: "skillIds" | "toolIds" | "mcpIds" | "subAgentIds",
    id: string,
  ) =>
    set(
      key,
      config[key].includes(id)
        ? config[key].filter((x) => x !== id)
        : [...config[key], id],
    );
  const save = async (start = false) => {
    if (!name.trim()) {
      toast.error("请输入 Agent 名称");
      return;
    }
    setBusy(true);
    try {
      const result = await (original
        ? put("/resources/" + original.id, {
            kind: "agent",
            name,
            data: config,
          })
        : post("/resources", { kind: "agent", name, data: config }));
      await refresh();
      toast.success("Agent 已保存");
      if (start) run(result.id);
      else if (!original) navigate("agent", result.id);
    } catch (e) {
      toast.error(
        "保存 Agent 失败：" + (e as Error).message + "，请检查填写内容后重试",
      );
    } finally {
      setBusy(false);
    }
  };

  // 右栏摘要（交付项 B）。全部从现有 Bootstrap props 派生，不编造数据。
  const autoApproveCount = (config.autoApprove || []).length;
  const subAgentCount = (config.subAgentIds || []).length;
  const sevenDaysAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const agentSessionIds = new Set(
    data.sessions.filter((s) => s.agentId === agentId).map((s) => s.id),
  );
  const recentRunCount = data.runs.filter(
    (r) => agentSessionIds.has(r.sessionId) && r.createdAt >= sevenDaysAgo,
  ).length;
  // 近 7 天成本：shared/types.ts 的 Run 只有 inputTokens/outputTokens，没有落库
  // 的每次运行成本字段，Bootstrap 也没有把 provider 的 inputCost/outputCost 费率
  // 随 run 一起下发到前端。取不到就不展示这一项——不拿 tokens 乘一个猜的单价充数。
  // 需要的接口：要么 runs 表新增 cost 列（运行时按 modelFor() 里已有的
  // provider.data.inputCost/outputCost 计算后落库），要么 Bootstrap 把
  // provider 费率也下发，由前端按 run 的 inputTokens/outputTokens 现算。

  if (agentId !== "new" && !original)
    return (
      <div className="page">
        <Empty title="Agent 不存在" description="它可能已被移除。">
          <Button onClick={() => navigate("agents")}>返回 Agent 列表</Button>
        </Empty>
      </div>
    );
  return (
    <div className="page">
      <div className="page-title editor-title">
        <div className="flex items-start gap-3">
          <Button
            variant="ghost"
            size="icon"
            aria-label="返回 Agent 列表"
            onClick={() => navigate("agents")}
          >
            <ArrowLeft size={19} />
          </Button>
          {/* 设计稿的 Agent 配置顶栏是「正在编辑的 Agent 名（16/600）+ 状态
              徽章 + 保存信息」，不是通用的页面大标题 + 一句说明。 */}
          <div className="editor-heading">
            <h1>
              {original ? name || "未命名 Agent" : "创建 Agent"}
            </h1>
            {original && (
              <Badge
                variant={config.status === "ready" ? "success" : "secondary"}
              >
                {config.status === "ready" ? (
                  <Check size={12} />
                ) : (
                  <PenLine size={12} />
                )}
                {config.status === "ready" ? "已就绪" : "草稿"}
              </Badge>
            )}
            <p>
              {original
                ? "上次保存 " + time(original.updatedAt)
                : "定义职责，连接能力，让 Agent 按你的方式工作。"}
            </p>
          </div>
        </div>
        <div className="actions">
          {original && !readOnly && (
            <Button
              variant="ghost"
              size="icon"
              aria-label="删除 Agent"
              onClick={() => setConfirm(true)}
            >
              <Trash2 size={17} />
            </Button>
          )}
          {/* viewer 没有编辑权限：藏起这两个永远点不亮的按钮，而不是显示成灰色
              disabled——右栏顶部的说明已经解释了原因。 */}
          {!readOnly && (
            <Button
              variant="secondary"
              onClick={() => save(true)}
              disabled={busy}
            >
              <Play size={15} />
              保存并运行
            </Button>
          )}
          {!readOnly && (
            <Submit busy={busy} onClick={() => save()} label="保存 Agent" />
          )}
        </div>
      </div>
      <div className="flex flex-col gap-6 lg:flex-row lg:items-start">
        <nav
          className="flex shrink-0 flex-row gap-1 overflow-x-auto lg:w-[196px] lg:flex-col lg:overflow-visible"
          aria-label="Agent 配置分区"
        >
          {SECTIONS.map(({ value, label, icon: Icon }) => {
            const active = tab === value;
            return (
              <button
                type="button"
                key={value}
                onClick={() => setTab(value)}
                aria-current={active ? "page" : undefined}
                // 设计稿的分区导航是 32px 行高、13px 文字、8px 圆角
                className={cn(
                  "flex h-[32px] shrink-0 items-center gap-2 rounded-lg px-[10px] text-left transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring lg:w-full",
                  active
                    ? "bg-foreground/[0.08]"
                    : "text-muted-foreground hover:bg-foreground/[0.08]",
                )}
              >
                <Icon size={16} className="shrink-0" />
                <span
                  className={cn(
                    "text-xs",
                    active ? "font-medium text-foreground" : "font-normal",
                  )}
                >
                  {label}
                </span>
                {/* 设计稿在分区名右侧带一个已配置数量的计数，12px 次要色 */}
                {sectionCount(value) > 0 && (
                  <span className="ml-auto text-[12px] leading-4 text-subtle-foreground">
                    {sectionCount(value)}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
        <Card className="min-w-0 flex-1">
          <CardContent className="pt-6">
            <Tabs value={tab} onValueChange={setTab}>
              <TabsContent value="prompt">
                <div className="form-section">
                  <div className="form-row">
                    <Field label="Agent 名称">
                      <Input
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        readOnly={readOnly}
                        maxLength={80}
                        placeholder="例如：增长分析助手"
                      />
                    </Field>
                    <Field label="状态">
                      <Pick
                        label="状态"
                        value={config.status}
                        onChange={(v) => set("status", v)}
                        options={[
                          { value: "draft", label: "草稿" },
                          { value: "ready", label: "已就绪" },
                        ]}
                        {...guard}
                      />
                    </Field>
                  </div>
                  <Field label="描述" help="用一句话说明它能完成什么任务。">
                    <Input
                      value={config.description}
                      onChange={(e) => set("description", e.target.value)}
                      readOnly={readOnly}
                      maxLength={600}
                      placeholder="分析业务数据，给出可执行的增长建议"
                    />
                  </Field>
                  <Field
                    label="系统提示词"
                    help="说明职责、工作步骤、输出要求和边界。技能正文将在运行时按需加载。"
                  >
                    <Textarea
                      className="prompt"
                      value={config.prompt}
                      onChange={(e) => set("prompt", e.target.value)}
                      readOnly={readOnly}
                      maxLength={40000}
                      rows={14}
                    />
                  </Field>
                  <Field label="标识颜色">
                    <div className="color-choices">
                      {AGENT_COLORS.map(({ value: c, label, swatch }) => {
                        const chosen = config.color === c;
                        return (
                          <button
                            type="button"
                            key={c}
                            className={cn(
                              "agent-icon rounded-full",
                              swatch,
                            )}
                            onClick={() => !readOnly && set("color", c)}
                            aria-label={label}
                            aria-pressed={chosen}
                            {...guard}
                          >
                            <Bot size={21} className="text-white" />
                            {chosen && (
                              <Check
                                className="color-check rounded-full border border-border bg-card text-foreground"
                                size={12}
                              />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </Field>
                </div>
              </TabsContent>
              <TabsContent value="skills">
                <Notice>
                  先向 Agent 提供技能名称和描述，匹配任务后再加载完整 SKILL.md
                  与引用文件。技能不会自动扩大工具权限。
                </Notice>
                <div className="section-bar">
                  <h3 className="section-h3">绑定 Agent Skills</h3>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => navigate("skills")}
                  >
                    <BookOpen size={14} />
                    管理技能库
                  </Button>
                </div>
                {list("skill").map((s) => (
                  <label className="choice-row" key={s.id}>
                    <Checkbox
                      checked={config.skillIds.includes(s.id)}
                      onCheckedChange={() => toggle("skillIds", s.id)}
                      aria-label={s.name}
                      {...guard}
                    />
                    <div className="grow">
                      <h4>
                        {s.name}
                        <Badge variant="secondary" className="ml-2">
                          v{s.data.version}
                        </Badge>
                      </h4>
                      <p>{s.data.description}</p>
                      <span className="field-help">
                        {s.data.files.length} 个文件 · 按需加载
                      </span>
                    </div>
                  </label>
                ))}
                {!list("skill").length && (
                  <Empty
                    title="技能库为空"
                    description="先上传 SKILL.md 或完整 ZIP 技能包，再绑定给 Agent。"
                  />
                )}
              </TabsContent>
              <TabsContent value="tools">
                <Notice>
                  只开放任务需要的工具。HTTP 和 MCP
                  工具可设置为每次调用前确认，确认内容包含本次实际参数。
                </Notice>
                <h3 className="section-h3">业务工具</h3>
                {list("tool").map((t) => (
                  <label className="choice-row" key={t.id}>
                    <Checkbox
                      checked={config.toolIds.includes(t.id)}
                      onCheckedChange={() => toggle("toolIds", t.id)}
                      aria-label={t.name}
                      {...guard}
                    />
                    <div className="grow">
                      <h4>{t.name}</h4>
                      <p>{t.data.description}</p>
                      <Badge variant="secondary" className="mt-2">
                        {t.data.type === "builtin"
                          ? "内置工具"
                          : t.data.method + " API"}
                      </Badge>
                      {t.data.approval && (
                        <StatusBadge
                          icon={AlertTriangle}
                          variant="warning"
                          className="ml-2"
                        >
                          调用前确认
                        </StatusBadge>
                      )}
                    </div>
                  </label>
                ))}
                {!list("tool").length && <Empty compact title="还没有工具" />}
                <div className="section-bar mt-7">
                  <h3 className="section-h3">MCP 服务</h3>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => navigate("mcp")}
                  >
                    管理连接
                    <ExternalLink size={13} />
                  </Button>
                </div>
                {list("mcp").map((m) => (
                  <label className="choice-row" key={m.id}>
                    <Checkbox
                      checked={config.mcpIds.includes(m.id)}
                      onCheckedChange={() => toggle("mcpIds", m.id)}
                      aria-label={m.name}
                      {...guard}
                    />
                    <div className="grow">
                      <h4>{m.name}</h4>
                      <p>{m.data.description || m.data.url}</p>
                      <span className="field-help">
                        已启用 {m.data.enabledTools?.length || 0} 个远程工具
                      </span>
                    </div>
                  </label>
                ))}
                {!list("mcp").length && (
                  <Empty
                    compact
                    title="尚未添加 MCP 服务"
                    description="支持 Streamable HTTP 与 SSE 连接。"
                  />
                )}
              </TabsContent>
              <TabsContent value="agents">
                <Notice>
                  子 Agent 会作为 call_agent 工具暴露给本 Agent。调用链最多 3
                  层，出现环会被自动阻止，子运行的 token 计入本次运行。
                </Notice>
                {list("agent")
                  .filter((a) => a.id !== agentId)
                  .map((a) => (
                    <label className="choice-row" key={a.id}>
                      <Checkbox
                        checked={(config.subAgentIds || []).includes(a.id)}
                        onCheckedChange={() => toggle("subAgentIds", a.id)}
                        aria-label={a.name}
                        disabled={
                          !(config.subAgentIds || []).includes(a.id) &&
                          (config.subAgentIds || []).length >= 5
                        }
                        {...guard}
                      />
                      <div className="grow">
                        <h4>{a.name}</h4>
                        <p>{a.data.description || "没有填写描述"}</p>
                      </div>
                    </label>
                  ))}
                {list("agent").filter((a) => a.id !== agentId).length ===
                  0 && (
                  <Notice>
                    还没有其他 Agent 可以作为子 Agent。先创建一个专职 Agent
                    再回来绑定。
                  </Notice>
                )}
              </TabsContent>
              <TabsContent value="approvals">
                <Notice>
                  白名单里的工具不再逐次询问，直接执行。会话中勾选「以后自动允许」也会写到这里。
                </Notice>
                {(config.autoApprove || []).length === 0 && (
                  <Notice>
                    当前没有免审批工具，所有标记了「调用前确认」的工具都会逐次询问。
                  </Notice>
                )}
                {(config.autoApprove || []).map((name) => (
                  <div className="choice-row" key={name}>
                    <div className="grow">
                      <h4>{name}</h4>
                      <p>调用此工具时不再询问</p>
                    </div>
                    {!readOnly && (
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() =>
                          set(
                            "autoApprove",
                            (config.autoApprove || []).filter(
                              (x) => x !== name,
                            ),
                          )
                        }
                      >
                        恢复询问
                      </Button>
                    )}
                  </div>
                ))}
              </TabsContent>
              <TabsContent value="memory">
                <div className="form-section">
                  <div className="choice-row">
                    <Brain size={21} className="text-muted-foreground" />
                    <div className="grow">
                      <h4>使用长期记忆</h4>
                      <p>
                        加载工作空间记忆与当前 Agent
                        专属记忆。会话历史会独立保存。
                      </p>
                    </div>
                    <Switch
                      checked={config.memoryEnabled}
                      onCheckedChange={(v) => set("memoryEnabled", v)}
                      aria-label="使用长期记忆"
                      {...guard}
                    />
                  </div>
                  <div className="choice-row">
                    <div className="grow">
                      <h4>允许 Agent 保存记忆</h4>
                      <p>
                        允许 Agent
                        将用户明确要求记住的事实写入专属记忆，你可以随时查看和删除。
                      </p>
                    </div>
                    <Switch
                      checked={config.memoryWrite}
                      disabled={!config.memoryEnabled}
                      onCheckedChange={(v) => set("memoryWrite", v)}
                      aria-label="允许 Agent 保存记忆"
                      {...guard}
                    />
                  </div>
                  <Notice>
                    关闭长期记忆不会删除已有记忆。需要移除内容时，请前往记忆管理。
                  </Notice>
                  <div className="choice-row">
                    <div className="grow">
                      <h4>允许 Agent 产出资产</h4>
                      <p>
                        允许 Agent 把它生成的 HTML
                        页面（图表、报表、看板等）直接存进资产库，你可以在那里预览、下载和长期保管。
                      </p>
                    </div>
                    <Switch
                      checked={config.artifactEnabled !== false}
                      onCheckedChange={(v) => set("artifactEnabled", v)}
                      aria-label="允许 Agent 产出资产"
                      {...guard}
                    />
                  </div>
                  <Button
                    variant="secondary"
                    className="self-start"
                    onClick={() => navigate("memory")}
                  >
                    <Brain size={15} />
                    管理记忆
                  </Button>
                </div>
              </TabsContent>
              <TabsContent value="settings">
                <div className="form-section">
                  <Field label="模型连接">
                    <Pick
                      label="模型连接"
                      value={config.providerId}
                      onChange={(v) => set("providerId", v)}
                      options={[
                        {
                          value: "demo",
                          label: "演示模型 · 固定流程，无真实模型调用",
                        },
                        ...list("provider").map((p) => ({
                          value: p.id,
                          label: p.name + " · " + p.data.model,
                        })),
                      ]}
                      {...guard}
                    />
                  </Field>
                  {config.providerId === "demo" ? (
                    <Notice>
                      演示模式只用于验证技能加载、工具调用和会话流程。要处理真实任务，请选择已配置的模型连接。
                    </Notice>
                  ) : (
                    <Field
                      label="模型名称覆盖（可选）"
                      help="留空时使用模型连接中的默认名称。"
                    >
                      <Input
                        value={config.model}
                        onChange={(e) => set("model", e.target.value)}
                        readOnly={readOnly}
                        placeholder="使用连接的默认模型"
                      />
                    </Field>
                  )}
                  <div className="form-row">
                    <Field
                      label="最大推理轮数"
                      help="一轮包含一次模型响应及其工具调用。"
                    >
                      <Input
                        type="number"
                        min={1}
                        max={40}
                        value={config.maxTurns}
                        onChange={(e) =>
                          set("maxTurns", Number(e.target.value))
                        }
                        readOnly={readOnly}
                      />
                    </Field>
                    <Field label="单轮最大输出 Tokens">
                      <Input
                        type="number"
                        min={256}
                        max={32000}
                        step={256}
                        value={config.maxTokens}
                        onChange={(e) =>
                          set("maxTokens", Number(e.target.value))
                        }
                        readOnly={readOnly}
                      />
                    </Field>
                  </div>
                  <div className="form-row">
                    <Field
                      label="运行时限（秒）"
                      help="包含等待工具确认的时间。"
                    >
                      <Input
                        type="number"
                        min={15}
                        max={900}
                        value={config.timeoutSeconds}
                        onChange={(e) =>
                          set("timeoutSeconds", Number(e.target.value))
                        }
                        readOnly={readOnly}
                      />
                    </Field>
                    <Field
                      label="推理档位"
                      help="仅在模型连接勾选了「支持推理」时生效。档位越高思考越久、成本越高。"
                    >
                      <Pick
                        label="推理档位"
                        value={config.reasoningLevel || "off"}
                        onChange={(v) => set("reasoningLevel", v)}
                        options={[
                          { value: "off", label: "关闭" },
                          { value: "minimal", label: "最少" },
                          { value: "low", label: "低" },
                          { value: "medium", label: "中" },
                          { value: "high", label: "高" },
                          { value: "xhigh", label: "很高" },
                          { value: "max", label: "最大" },
                        ]}
                        {...guard}
                      />
                    </Field>
                    <Field
                      label="单次审批等待上限（秒）"
                      help="超过后只终止这一个待批动作，运行继续。"
                    >
                      <Input
                        type="number"
                        min={30}
                        max={3600}
                        value={config.approvalTimeoutSeconds ?? 300}
                        onChange={(e) =>
                          set(
                            "approvalTimeoutSeconds",
                            Number(e.target.value),
                          )
                        }
                        readOnly={readOnly}
                      />
                    </Field>
                    <Field
                      label="Temperature"
                      help="模型支持时生效，较低值更稳定。"
                    >
                      <Input
                        type="number"
                        min={0}
                        max={2}
                        step={0.1}
                        value={config.temperature}
                        onChange={(e) =>
                          set("temperature", Number(e.target.value))
                        }
                        readOnly={readOnly}
                      />
                    </Field>
                  </div>
                  <Button
                    variant="secondary"
                    className="self-start"
                    onClick={() => navigate("settings")}
                  >
                    <Settings size={15} />
                    管理模型连接
                  </Button>
                </div>
              </TabsContent>
            </Tabs>
          </CardContent>
        </Card>
        <aside className="flex w-full flex-col gap-4 lg:w-[300px] lg:shrink-0">
          {readOnly && (
            <Notice>
              <strong>你是查看者</strong>{" "}
              ——
              可以查看全部配置，但不能修改。需要编辑请联系工作空间所有者。
            </Notice>
          )}
          <Card>
            <CardHeader className="flex-row items-center justify-between space-y-0">
              <CardTitle>Agent 概览</CardTitle>
              <Bot size={18} className="text-muted-foreground" />
            </CardHeader>
            <CardContent>
              <div className={cn("agent-icon mb-4 rounded-full", agentSwatch(config.color))}>
                <Bot size={25} className="text-white" />
              </div>
              <h3 className="section-h3">{name || "未命名 Agent"}</h3>
              <p className="text-sm text-muted-foreground leading-7">
                {config.description || "填写描述，让团队了解它的用途。"}
              </p>
              <div className="config-list mt-5">
                <div className="config-row">
                  <span>Agent Skills</span>
                  <strong>{config.skillIds.length} 个</strong>
                </div>
                <div className="config-row">
                  <span>业务工具</span>
                  <strong>{config.toolIds.length} 个</strong>
                </div>
                <div className="config-row">
                  <span>MCP 服务</span>
                  <strong>{config.mcpIds.length} 个</strong>
                </div>
                <div className="config-row">
                  <span>免审批工具</span>
                  <strong>{autoApproveCount} 个</strong>
                </div>
                <div className="config-row">
                  <span>子 Agent</span>
                  <strong>{subAgentCount} 个</strong>
                </div>
                <div className="config-row">
                  <span>近 7 天运行次数</span>
                  <strong>{recentRunCount} 次</strong>
                </div>
                <div className="config-row">
                  <span>长期记忆</span>
                  <strong>{config.memoryEnabled ? "已开启" : "未开启"}</strong>
                </div>
                <div className="config-row">
                  <span>产出资产</span>
                  <strong>
                    {config.artifactEnabled !== false ? "已开启" : "未开启"}
                  </strong>
                </div>
                <div className="config-row">
                  <span>运行模式</span>
                  <strong>
                    {config.providerId === "demo" ? "演示" : "真实模型"}
                  </strong>
                </div>
                <div className="config-row">
                  <span>最大轮数</span>
                  <strong>{config.maxTurns}</strong>
                </div>
              </div>
            </CardContent>
          </Card>
          <div className="aside-tip">
            <BookOpen size={19} />
            <h4>让提示词聚焦职责</h4>
            <p>
              详细方法放进 Skill，外部操作交给工具。Agent
              会按任务需要组合这些能力。
            </p>
          </div>
        </aside>
      </div>
      <Confirm
        open={confirm}
        onClose={() => setConfirm(false)}
        title={`删除 Agent『${name}』？`}
        description="它的专属记忆和全部会话也会被删除。此操作无法撤销。"
        errorPrefix="删除 Agent 失败："
        onConfirm={async () => {
          await del("/resources/" + original!.id);
          await refresh();
          navigate("agents");
        }}
      />
    </div>
  );
}
