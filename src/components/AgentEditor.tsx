import { useState, useEffect } from "react";
import {
  ArrowLeft,
  Bot,
  BookOpen,
  Wrench,
  Plug,
  Brain,
  Users,
  ShieldCheck,
  Settings,
  FileText,
  Play,
  Trash2,
  Save,
  Check,
  ExternalLink,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { Button, Field, Pick, Submit, Notice, Empty, Confirm } from "./common";
import { post, put, del } from "@/api";
import { toast } from "sonner";
import {
  defaultAgent,
  type AgentConfig,
  type Bootstrap,
  type Resource,
} from "../../shared/types";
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
  const set = (key: keyof AgentConfig, value: any) =>
    setConfig((c) => ({ ...c, [key]: value }));
  const list = (kind: string) => data.resources.filter((r) => r.kind === kind);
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
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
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
          <div>
            <h1>{original ? "配置 Agent" : "创建 Agent"}</h1>
            <p>定义职责，连接能力，让 Agent 按你的方式工作。</p>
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
          <Button
            variant="secondary"
            onClick={() => save(true)}
            disabled={busy || readOnly}
          >
            <Play size={15} />
            保存并运行
          </Button>
          <Submit
            busy={busy}
            disabled={readOnly}
            onClick={() => save()}
            label="保存 Agent"
          />
        </div>
      </div>
      <div className="editor-grid">
        <div className="panel">
          <Tabs value={tab} onValueChange={setTab}>
            <div className="editor-tabs">
              <TabsList
                variant="line"
                className="w-full justify-start overflow-x-auto"
              >
                {[
                  ["prompt", "提示词", FileText],
                  ["skills", "Skills", BookOpen],
                  ["tools", "工具与 MCP", Wrench],
                  ["agents", "子 Agent", Users],
                  ["approvals", "审批", ShieldCheck],
                  ["memory", "记忆", Brain],
                  ["settings", "运行设置", Settings],
                ].map(([value, label, Icon]: any) => (
                  <TabsTrigger
                    value={value}
                    key={value}
                    className="flex-none px-3 py-4"
                  >
                    <Icon size={15} />
                    {label}
                  </TabsTrigger>
                ))}
              </TabsList>
            </div>
            <div className="panel-body">
              <fieldset disabled={readOnly} className="contents">
                <TabsContent value="prompt">
                  <div className="form-section">
                    <div className="form-row">
                      <Field label="Agent 名称">
                        <Input
                          value={name}
                          onChange={(e) => setName(e.target.value)}
                          maxLength={80}
                          placeholder="例如：增长分析助手"
                        />
                      </Field>
                      <Field label="状态">
                        <Pick
                          value={config.status}
                          onChange={(v) => set("status", v)}
                          options={[
                            { value: "draft", label: "草稿" },
                            { value: "ready", label: "已就绪" },
                          ]}
                        />
                      </Field>
                    </div>
                    <Field label="描述" help="用一句话说明它能完成什么任务。">
                      <Input
                        value={config.description}
                        onChange={(e) => set("description", e.target.value)}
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
                        maxLength={40000}
                        rows={14}
                      />
                    </Field>
                    <Field label="标识颜色">
                      <div className="color-choices">
                        {["blue", "violet", "teal"].map((c) => (
                          <button
                            type="button"
                            key={c}
                            className={
                              "agent-icon " +
                              c +
                              (config.color === c ? " chosen" : "")
                            }
                            onClick={() => set("color", c)}
                            aria-label={c}
                            aria-pressed={config.color === c}
                          >
                            <Bot size={21} />
                            {config.color === c && (
                              <Check className="color-check" size={12} />
                            )}
                          </button>
                        ))}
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
                      />
                      <div className="grow">
                        <h4>
                          {s.name}
                          <span className="tag ml-2">v{s.data.version}</span>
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
                      />
                      <div className="grow">
                        <h4>{t.name}</h4>
                        <p>{t.data.description}</p>
                        <span className="tag mt-2">
                          {t.data.type === "builtin"
                            ? "内置工具"
                            : t.data.method + " API"}
                        </span>
                        {t.data.approval && (
                          <span className="tag amber ml-2">调用前确认</span>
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
                    </div>
                  ))}
                </TabsContent>
                <TabsContent value="memory">
                  <div className="form-section">
                    <div className="choice-row">
                      <Brain size={21} className="muted" />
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
                      />
                    </div>
                    <Notice>
                      关闭长期记忆不会删除已有记忆。需要移除内容时，请前往记忆管理。
                    </Notice>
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
                      />
                    </Field>
                    {config.providerId === "demo" ? (
                      <Notice warning>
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
                        />
                      </Field>
                      <Field
                        label="推理档位"
                        help="仅在模型连接勾选了「支持推理」时生效。档位越高思考越久、成本越高。"
                      >
                        <Pick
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
              </fieldset>
            </div>
          </Tabs>
        </div>
        <aside className="editor-aside">
          <div className="panel">
            <div className="panel-head">
              <h3>Agent 概览</h3>
              <Bot size={18} className="muted" />
            </div>
            <div className="panel-body">
              <div className={"agent-icon mb-4 " + config.color}>
                <Bot size={25} />
              </div>
              <h3 className="section-h3">{name || "未命名 Agent"}</h3>
              <p className="muted small leading-7">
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
                  <span>长期记忆</span>
                  <strong>{config.memoryEnabled ? "已开启" : "未开启"}</strong>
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
            </div>
          </div>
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
        title="删除这个 Agent？"
        description="它的专属记忆和全部会话也会被删除。此操作无法撤销。"
        onConfirm={async () => {
          await del("/resources/" + original!.id);
          await refresh();
          navigate("agents");
        }}
      />
    </div>
  );
}
