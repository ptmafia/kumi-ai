import { useState, useEffect } from "react";
import {
  Plus,
  Server,
  KeyRound,
  Pencil,
  Trash2,
  FlaskConical,
  Users,
  ShieldCheck,
  Terminal,
  FolderLock,
  ScrollText,
} from "lucide-react";
import { toast } from "sonner";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Button,
  Field,
  Pick,
  Submit,
  Notice,
  Empty,
  Confirm,
  Modal,
  PageTitle,
} from "./common";
import { api, post, put, patch, del } from "@/api";
import type { Bootstrap, OpenRouterModel, Resource } from "../../shared/types";
export default function Settings({
  data,
  refresh,
}: {
  data: Bootstrap;
  refresh: () => Promise<void>;
}) {
  const [edit, setEdit] = useState<Resource | null | undefined>(undefined),
    [remove, setRemove] = useState<Resource | null>(null),
    [testing, setTesting] = useState(""),
    [sandboxUrl, setSandboxUrl] = useState(data.settings.sandboxUrl || ""),
    [sandboxKey, setSandboxKey] = useState(""),
    [saving, setSaving] = useState(false),
    [members, setMembers] = useState<any[]>([]),
    [memberOpen, setMemberOpen] = useState(false),
    [memberRemove, setMemberRemove] = useState<any>(null),
    [keys, setKeys] = useState<any[]>([]),
    [keyOpen, setKeyOpen] = useState(false),
    [keyRevoke, setKeyRevoke] = useState<any>(null),
    [freshKey, setFreshKey] = useState(""),
    [auditLog, setAuditLog] = useState<any[]>([]),
    [auditOpen, setAuditOpen] = useState(false);
  const owner = data.workspace.role === "owner";
  const providers = data.resources.filter((r) => r.kind === "provider");
  const loadMembers = () =>
    owner
      ? api("/members")
          .then(setMembers)
          .catch((e) => toast.error(e.message))
      : Promise.resolve();
  const loadKeys = () =>
    owner
      ? api("/api-keys")
          .then(setKeys)
          .catch((e) => toast.error(e.message))
      : Promise.resolve();
  const loadAudit = () =>
    owner
      ? api("/audit?limit=100")
          .then((r) => setAuditLog(r.entries))
          .catch((e) => toast.error(e.message))
      : Promise.resolve();
  useEffect(() => {
    void loadMembers();
    void loadKeys();
  }, [data.workspace.id]);
  return (
    <div className="page">
      <PageTitle
        title="模型与设置"
        description="管理模型连接、脚本执行服务和工作空间成员。"
      >
        <span className="tag blue">本地存储</span>
      </PageTitle>
      <div className="panel mb-6">
        <div className="panel-head">
          <h2>模型连接</h2>
          <Button size="sm" onClick={() => setEdit(null)} disabled={!owner}>
            <Plus size={14} />
            添加模型
          </Button>
        </div>
        <div className="panel-body">
          <Notice>
            支持 OpenAI、Anthropic 和 OpenAI 兼容接口。保存后，需要在 Agent
            的运行设置里选择该连接；不会自动切换已有 Agent。
          </Notice>
          <div className="resource-list">
            {providers.map((p) => (
              <div className="resource-row" key={p.id}>
                <div className="resource-mark">
                  <Server size={21} />
                </div>
                <div className="resource-info">
                  <h3>{p.name}</h3>
                  <p>
                    {p.data.model} · {p.data.baseUrl}
                  </p>
                  <div className="tags">
                    <span className="tag">
                      {p.data.protocol === "anthropic"
                        ? "Anthropic"
                        : p.data.protocol === "openrouter"
                          ? "OpenRouter"
                          : "OpenAI 兼容"}
                    </span>
                    <span
                      className={"tag " + (p.hasSecret ? "green" : "amber")}
                    >
                      {p.hasSecret ? "密钥已加密保存" : "尚未设置密钥"}
                    </span>
                  </div>
                </div>
                <div className="actions">
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={!owner || testing === p.id}
                    onClick={async () => {
                      setTesting(p.id);
                      try {
                        const result = await post(
                          "/providers/" + p.id + "/test",
                        );
                        toast.success(
                          "连接成功：" + result.message.slice(0, 70),
                        );
                      } catch (e) {
                        toast.error((e as Error).message);
                      } finally {
                        setTesting("");
                      }
                    }}
                  >
                    <FlaskConical size={14} />
                    {testing === p.id ? "测试中…" : "测试"}
                  </Button>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={"编辑 " + p.name}
                    disabled={!owner}
                    onClick={() => setEdit(p)}
                  >
                    <Pencil size={15} />
                  </Button>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={"删除 " + p.name}
                    disabled={!owner}
                    onClick={() => setRemove(p)}
                  >
                    <Trash2 size={15} />
                  </Button>
                </div>
              </div>
            ))}
          </div>
          {!providers.length && (
            <Empty
              title="添加模型，开始真实运行"
              description="未配置模型时，可以用明确标注的演示模式体验技能加载和会话流程。"
            />
          )}
        </div>
      </div>
      <div className="settings-grid">
        <div className="panel">
          <div className="panel-head">
            <h2>技能脚本执行</h2>
            <Terminal size={18} className="muted" />
          </div>
          <div className="panel-body">
            <form
              className="form-section"
              onSubmit={async (e) => {
                e.preventDefault();
                setSaving(true);
                try {
                  await patch("/settings", {
                    sandboxUrl,
                    ...(sandboxKey ? { sandboxKey } : {}),
                  });
                  setSandboxKey("");
                  await refresh();
                  toast.success("执行服务已保存");
                } catch (e) {
                  toast.error((e as Error).message);
                } finally {
                  setSaving(false);
                }
              }}
            >
              <p className="muted small leading-7 m-0">
                Agent Skills
                中的脚本通过独立服务执行。留空时仍可使用技能正文和引用文件。
              </p>
              <Field label="执行服务 URL">
                <Input
                  value={sandboxUrl}
                  onChange={(e) => setSandboxUrl(e.target.value)}
                  placeholder="https://sandbox.example.com/execute"
                  type="url"
                  disabled={!owner}
                />
              </Field>
              <Field
                label="认证 Token"
                help={
                  data.settings.hasSandboxKey
                    ? "密钥已保存，留空保持不变。"
                    : "执行协议与隔离要求见项目 README。"
                }
              >
                <Input
                  type="password"
                  value={sandboxKey}
                  onChange={(e) => setSandboxKey(e.target.value)}
                  autoComplete="new-password"
                  disabled={!owner}
                />
              </Field>
              <Notice>
                每次脚本调用都需要在会话中确认。工作台自身不执行上传的
                Shell、Python 或 JavaScript。
              </Notice>
              <div className="form-actions">
                <Submit busy={saving} disabled={!owner} label="保存执行设置" />
              </div>
            </form>
          </div>
        </div>
        <div className="panel">
          <div className="panel-head">
            <h2>API Key</h2>
            <KeyRound size={18} className="muted" />
          </div>
          <div className="panel-body">
            <p className="panel-note">
              供外部系统调用 Agent。明文只在创建时显示一次，之后只存哈希。
            </p>
            {!keys.length && (
              <Empty
                title="还没有 API Key"
                description="创建后可用 Bearer 认证从外部驱动 Agent 运行。"
              />
            )}
            {keys.map((k) => (
              <div className="resource-row" key={k.id}>
                <div className="resource-mark">
                  <KeyRound size={21} />
                </div>
                <div className="resource-info">
                  <h3>{k.name}</h3>
                  <p>
                    {k.agentIds.length
                      ? `限定 ${k.agentIds.length} 个 Agent`
                      : "可访问全部 Agent"}
                    {k.lastUsedAt
                      ? " · 最近使用 " +
                        new Date(k.lastUsedAt).toLocaleString("zh-CN")
                      : " · 尚未使用"}
                  </p>
                  <div className="tags">
                    <span className="tag">
                      {k.role === "editor" ? "可编辑" : "只读"}
                    </span>
                    <span
                      className={"tag " + (k.revokedAt ? "amber" : "green")}
                    >
                      {k.revokedAt ? "已吊销" : "启用中"}
                    </span>
                  </div>
                </div>
                {!k.revokedAt && (
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={!owner}
                    onClick={() => setKeyRevoke(k)}
                  >
                    <Trash2 size={14} />
                    吊销
                  </Button>
                )}
              </div>
            ))}
            <div className="form-actions">
              <Button disabled={!owner} onClick={() => setKeyOpen(true)}>
                <Plus size={15} />
                创建 API Key
              </Button>
            </div>
          </div>
        </div>
        <div className="panel">
          <div className="panel-head">
            <h2>操作审计</h2>
            <ScrollText size={18} className="muted" />
          </div>
          <div className="panel-body">
            <p className="panel-note">
              记录资源增删改、成员变更、API Key 与执行服务配置的每一次操作。
            </p>
            <div className="form-actions">
              <Button
                variant="secondary"
                disabled={!owner}
                onClick={async () => {
                  await loadAudit();
                  setAuditOpen(true);
                }}
              >
                <ScrollText size={15} />
                查看审计日志
              </Button>
            </div>
          </div>
        </div>
        <div className="panel">
          <div className="panel-head">
            <h2>工作空间与数据</h2>
            <FolderLock size={18} className="muted" />
          </div>
          <div className="panel-body">
            <div className="config-list">
              <div className="config-row">
                <span>当前工作空间</span>
                <strong>{data.workspace.name}</strong>
              </div>
              <div className="config-row">
                <span>你的角色</span>
                <strong>
                  {
                    { owner: "所有者", editor: "编辑者", viewer: "查看者" }[
                      data.workspace.role
                    ]
                  }
                </strong>
              </div>
              <div className="config-row">
                <span>Agent 运行时</span>
                <strong>Pi Core 0.85.1</strong>
              </div>
              <div className="config-row">
                <span>配置与会话</span>
                <strong>本地 SQLite</strong>
              </div>
              <div className="config-row">
                <span>Skills 文件</span>
                <strong>本地工作空间目录</strong>
              </div>
              <div className="config-row">
                <span>私有网络集成</span>
                <strong>
                  {data.settings.allowPrivateIntegrations
                    ? "按 .env 主机清单允许"
                    : "未开启"}
                </strong>
              </div>
            </div>
            <p className="field-help mt-6">
              备份时停止服务，完整复制 data
              目录，包含数据库、技能文件和加密密钥。密钥文件丢失后无法解密已保存的凭证。
            </p>
            <p className="field-help mt-3">
              连接本地 MCP 或 Ollama 等服务时，在 .env 中设置
              ALLOW_PRIVATE_INTEGRATIONS 与 PRIVATE_INTEGRATION_HOSTS 后重启。
            </p>
          </div>
        </div>
      </div>
      {owner && (
        <div className="panel mt-6">
          <div className="panel-head">
            <h2>工作空间成员</h2>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setMemberOpen(true)}
            >
              <Plus size={14} />
              添加成员
            </Button>
          </div>
          <div className="panel-body">
            <div className="resource-list">
              {members.map((m) => (
                <div className="member-row" key={m.id}>
                  <div className="avatar">{m.name[0]}</div>
                  <div className="grow">
                    <strong>{m.name}</strong>
                    <span>{m.email}</span>
                  </div>
                  <span className="tag">
                    {
                      { owner: "所有者", editor: "编辑者", viewer: "查看者" }[
                        m.role as "owner"
                      ]
                    }
                  </span>
                  {m.role !== "owner" && (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={"移除 " + m.name}
                      onClick={() => setMemberRemove(m)}
                    >
                      <Trash2 size={15} />
                    </Button>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
      {edit !== undefined && (
        <ProviderForm
          resource={edit}
          onClose={() => setEdit(undefined)}
          onSaved={async () => {
            await refresh();
            setEdit(undefined);
          }}
        />
      )}
      <Confirm
        open={!!remove}
        onClose={() => setRemove(null)}
        title="删除模型连接？"
        description="先在引用它的 Agent 中选择其他模型连接。"
        onConfirm={async () => {
          await del("/resources/" + remove!.id);
          await refresh();
        }}
      />
      {memberOpen && (
        <MemberForm
          onClose={() => setMemberOpen(false)}
          onSaved={async () => {
            await loadMembers();
            setMemberOpen(false);
          }}
        />
      )}
      <Confirm
        open={!!memberRemove}
        onClose={() => setMemberRemove(null)}
        title="移除成员？"
        description="该用户将失去当前工作空间的访问权。"
        onConfirm={async () => {
          await del("/members/" + memberRemove.id);
          await loadMembers();
        }}
      />
      {keyOpen && (
        <ApiKeyForm
          agents={data.resources.filter((r) => r.kind === "agent")}
          onClose={() => setKeyOpen(false)}
          onCreated={async (secret) => {
            setFreshKey(secret);
            await loadKeys();
            setKeyOpen(false);
          }}
        />
      )}
      {freshKey && (
        <Modal open onClose={() => setFreshKey("")} title="保存好这个 API Key">
          <div className="form-section">
            <Notice>
              这是唯一一次显示明文。关闭后无法再次查看，请立刻存进你的密钥管理器。
            </Notice>
            <pre className="code">{freshKey}</pre>
            <div className="form-actions">
              <Button
                onClick={() => {
                  void navigator.clipboard
                    ?.writeText(freshKey)
                    .then(() => toast.success("已复制"))
                    .catch(() => toast.error("复制失败，请手动选中"));
                }}
              >
                复制
              </Button>
              <Button variant="secondary" onClick={() => setFreshKey("")}>
                我已保存
              </Button>
            </div>
          </div>
        </Modal>
      )}
      {auditOpen && (
        <Modal open onClose={() => setAuditOpen(false)} title="操作审计">
          <div className="audit-list">
            {!auditLog.length && <Empty title="暂无审计记录" />}
            {auditLog.map((e) => (
              <div className="audit-row" key={e.id}>
                <span className="audit-action">{e.action}</span>
                <span className="audit-target">{e.target}</span>
                <span className="audit-time">
                  {new Date(e.createdAt).toLocaleString("zh-CN")}
                </span>
              </div>
            ))}
          </div>
        </Modal>
      )}
      <Confirm
        open={!!keyRevoke}
        onClose={() => setKeyRevoke(null)}
        title="吊销这个 API Key？"
        description="使用它的外部集成会立刻收到 401，且无法恢复。"
        onConfirm={async () => {
          await del("/api-keys/" + keyRevoke.id);
          await loadKeys();
        }}
      />
    </div>
  );
}
function ApiKeyForm({
  agents,
  onClose,
  onCreated,
}: {
  agents: Resource[];
  onClose: () => void;
  onCreated: (secret: string) => Promise<void>;
}) {
  const [name, setName] = useState(""),
    [role, setRole] = useState("editor"),
    [agentIds, setAgentIds] = useState<string[]>([]),
    [expiresInDays, setExpiresInDays] = useState(0),
    [busy, setBusy] = useState(false);
  return (
    <Modal open onClose={onClose} title="创建 API Key">
      <form
        className="form-section"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            const r = await post("/api-keys", {
              name,
              role,
              agentIds,
              ...(expiresInDays ? { expiresInDays } : {}),
            });
            await onCreated(r.key);
          } catch (e) {
            toast.error((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <Field label="用途名称" help="写清楚谁在用，方便日后吊销。">
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            maxLength={80}
            placeholder="例如：CI 流水线"
          />
        </Field>
        <Field label="权限" help="只读 Key 无法发起运行。">
          <Pick
            value={role}
            onChange={setRole}
            options={[
              { value: "editor", label: "可编辑（可发起运行）" },
              { value: "viewer", label: "只读" },
            ]}
          />
        </Field>
        <Field
          label="可访问的 Agent"
          help="不勾选表示可访问全部 Agent。建议按最小权限勾选。"
        >
          <div className="check-list">
            {agents.map((a) => (
              <label className="check-row" key={a.id}>
                <Checkbox
                  checked={agentIds.includes(a.id)}
                  onCheckedChange={(v) =>
                    setAgentIds((prev) =>
                      v ? [...prev, a.id] : prev.filter((x) => x !== a.id),
                    )
                  }
                />
                <span>{a.name}</span>
              </label>
            ))}
            {!agents.length && <span className="muted">还没有 Agent</span>}
          </div>
        </Field>
        <Field label="有效天数" help="填 0 表示长期有效。">
          <Input
            type="number"
            min={0}
            max={3650}
            value={expiresInDays}
            onChange={(e) => setExpiresInDays(Number(e.target.value))}
          />
        </Field>
        <div className="form-actions">
          <Submit busy={busy} label="创建" />
          <Button type="button" variant="secondary" onClick={onClose}>
            取消
          </Button>
        </div>
      </form>
    </Modal>
  );
}
function ProviderForm({
  resource: r,
  onClose,
  onSaved,
}: {
  resource: Resource | null;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [name, setName] = useState(r?.name || ""),
    [protocol, setProtocol] = useState(r?.data.protocol || "openai"),
    [baseUrl, setBaseUrl] = useState(
      r?.data.baseUrl || "https://api.openai.com/v1",
    ),
    [model, setModel] = useState(r?.data.model || ""),
    [contextWindow, setContextWindow] = useState(
      r?.data.contextWindow || 128000,
    ),
    [secret, setSecret] = useState(""),
    [busy, setBusy] = useState(false),
    [catalogue, setCatalogue] = useState<OpenRouterModel[]>([]),
    [inputCost, setInputCost] = useState(r?.data.inputCost ?? 0),
    [outputCost, setOutputCost] = useState(r?.data.outputCost ?? 0),
    [cacheRetention, setCacheRetention] = useState(
      r?.data.cacheRetention || "short",
    ),
    [supportsReasoning, setSupportsReasoning] = useState(
      !!r?.data.supportsReasoning,
    ),
    [supportsImages, setSupportsImages] = useState(!!r?.data.supportsImages),
    [maxRetries, setMaxRetries] = useState(r?.data.maxRetries ?? 2);
  useEffect(() => {
    if (protocol !== "openrouter" || catalogue.length) return;
    let live = true;
    api<{ models: OpenRouterModel[] }>("/providers/openrouter/models")
      .then((d) => live && setCatalogue(d.models || []))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [protocol]);
  return (
    <Modal open onClose={onClose} title={r ? "编辑模型连接" : "添加模型连接"}>
      <form
        className="form-section"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            const payload = {
              kind: "provider",
              name,
              data: {
                protocol,
                baseUrl,
                model,
                contextWindow,
                inputCost,
                outputCost,
                cacheRetention,
                supportsReasoning,
                supportsImages,
                maxRetries,
              },
              ...(secret ? { secret } : {}),
            };
            if (r) await put("/resources/" + r.id, payload);
            else await post("/resources", payload);
            await onSaved();
            toast.success("模型连接已保存");
          } catch (e) {
            toast.error((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <Field label="连接名称">
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            placeholder="例如：团队默认模型"
            maxLength={80}
          />
        </Field>
        <Field label="接口协议">
          <Pick
            value={protocol}
            onChange={(v) => {
              setProtocol(v);
              if (!r)
                setBaseUrl(
                  v === "anthropic"
                    ? "https://api.anthropic.com"
                    : v === "openrouter"
                      ? "https://openrouter.ai/api/v1"
                      : "https://api.openai.com/v1",
                );
            }}
            options={[
              { value: "openai", label: "OpenAI / OpenAI 兼容接口" },
              { value: "anthropic", label: "Anthropic Messages" },
              { value: "openrouter", label: "OpenRouter" },
            ]}
          />
        </Field>
        <Field label="Base URL" help="OpenAI 兼容接口通常以 /v1 结尾。">
          <Input
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            type="url"
            required
          />
        </Field>
        <Field
          label="模型 ID"
          help={
            protocol === "openrouter"
              ? catalogue.length
                ? "可从 OpenRouter 模型列表中选择，也可以直接输入任意模型 ID。"
                : "直接输入 OpenRouter 模型 ID，例如 anthropic/claude-sonnet-4.5。"
              : "填写模型服务提供的准确名称。"
          }
        >
          <Input
            value={model}
            onChange={(e) => {
              setModel(e.target.value);
              const hit = catalogue.find((m) => m.id === e.target.value);
              if (hit?.contextWindow) setContextWindow(hit.contextWindow);
            }}
            required
            list={protocol === "openrouter" ? "openrouter-models" : undefined}
            placeholder={
              protocol === "openrouter"
                ? "anthropic/claude-sonnet-4.5"
                : "模型服务中的 model ID"
            }
          />
          {protocol === "openrouter" && (
            <datalist id="openrouter-models">
              {catalogue.map((m) => (
                <option value={m.id} key={m.id}>
                  {m.name}
                </option>
              ))}
            </datalist>
          )}
        </Field>
        <Field
          label="API Key"
          help={
            r?.hasSecret
              ? "已保存，留空保持原密钥。"
              : protocol === "openrouter"
                ? "在 openrouter.ai/keys 创建 Key 后填入。"
                : "无密钥的本地兼容服务可以填写 local。"
          }
        >
          <Input
            type="password"
            autoComplete="new-password"
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
            required={!r?.hasSecret}
            placeholder={r?.hasSecret ? "密钥已保存" : "输入 API Key"}
          />
        </Field>
        <Field
          label="上下文窗口 Tokens"
          help="用于限制传给模型的历史上下文，请按实际模型填写。"
        >
          <Input
            type="number"
            min={4096}
            max={2000000}
            value={contextWindow}
            onChange={(e) => setContextWindow(Number(e.target.value))}
          />
        </Field>
        <Field
          label="输入单价"
          help="每百万 token 的价格，用于成本统计。不清楚可留 0。"
        >
          <Input
            type="number"
            min={0}
            max={10000}
            step="0.01"
            value={inputCost}
            onChange={(e) => setInputCost(Number(e.target.value))}
          />
        </Field>
        <Field label="输出单价" help="每百万 token 的价格。">
          <Input
            type="number"
            min={0}
            max={10000}
            step="0.01"
            value={outputCost}
            onChange={(e) => setOutputCost(Number(e.target.value))}
          />
        </Field>
        <Field
          label="提示词缓存"
          help="系统提示词、技能和记忆每轮重复发送，开启缓存能显著降低成本。服务不支持时会被忽略。"
        >
          <Pick
            value={cacheRetention}
            onChange={setCacheRetention}
            options={[
              { value: "short", label: "短期缓存（推荐）" },
              { value: "long", label: "长期缓存" },
              { value: "none", label: "不缓存" },
            ]}
          />
        </Field>
        <Field
          label="失败重试次数"
          help="遇到限流或服务端错误时自动重试，0 表示立即失败。"
        >
          <Input
            type="number"
            min={0}
            max={5}
            value={maxRetries}
            onChange={(e) => setMaxRetries(Number(e.target.value))}
          />
        </Field>
        <Field label="模型能力">
          <div className="check-list">
            <label className="check-row">
              <Checkbox
                checked={supportsReasoning}
                onCheckedChange={(v) => setSupportsReasoning(!!v)}
              />
              <span>支持推理/思考（Agent 才能设置推理档位）</span>
            </label>
            <label className="check-row">
              <Checkbox
                checked={supportsImages}
                onCheckedChange={(v) => setSupportsImages(!!v)}
              />
              <span>支持图片输入</span>
            </label>
          </div>
        </Field>
        <div className="form-actions">
          <Submit busy={busy} />
        </div>
      </form>
    </Modal>
  );
}
function MemberForm({
  onClose,
  onSaved,
}: {
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [name, setName] = useState(""),
    [email, setEmail] = useState(""),
    [password, setPassword] = useState(""),
    [role, setRole] = useState("editor"),
    [busy, setBusy] = useState(false);
  return (
    <Modal
      open
      onClose={onClose}
      title="添加工作空间成员"
      description="已有账户会直接加入；新账户使用你设置的初始密码。不会发送邮件。"
    >
      <form
        className="form-section"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            await post("/members", { name, email, password, role });
            await onSaved();
            toast.success("成员已添加");
          } catch (e) {
            toast.error((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <Field label="姓名">
          <Input
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Field label="邮箱">
          <Input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </Field>
        <Field
          label="初始密码"
          help="至少 10 个字符。如果邮箱已存在，不会修改其原密码。"
        >
          <Input
            type="password"
            required
            minLength={10}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="new-password"
          />
        </Field>
        <Field label="角色">
          <Pick
            value={role}
            onChange={setRole}
            options={[
              {
                value: "editor",
                label: "编辑者：构建 Agent、运行会话、管理技能与记忆",
              },
              { value: "viewer", label: "查看者：只能查看当前工作空间内容" },
            ]}
          />
        </Field>
        <div className="form-actions">
          <Submit busy={busy} label="添加成员" />
        </div>
      </form>
    </Modal>
  );
}
