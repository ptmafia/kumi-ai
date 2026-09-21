import { useState, useEffect, type ReactNode } from "react";
import {
  Plus,
  Server,
  KeyRound,
  Pencil,
  Trash2,
  FlaskConical,
  ShieldCheck,
  Terminal,
  FolderLock,
  ScrollText,
  AlertTriangle,
  Check,
  Ban,
  HardDrive,
  Copy,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import {
  Field as UiField,
  FieldLabel,
  FieldDescription,
} from "@/components/ui/field";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
  AlertDialogAction,
} from "@/components/ui/alert-dialog";
import { buttonVariants } from "@/components/ui/button";
import { Button, Pick, Submit, Notice, Empty, Modal, PageTitle } from "./common";
import { api, post, put, patch, del } from "@/api";
import type { Bootstrap, OpenRouterModel, Resource } from "../../shared/types";

// Badge variant + inline lucide icon, so state is never carried by color
// alone (design-system rule: color is a third layer, never the only one).
function StatusBadge({
  icon: Icon,
  variant,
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
  children: ReactNode;
}) {
  return (
    <Badge variant={variant} className="gap-1">
      <Icon size={12} />
      {children}
    </Badge>
  );
}

// Thin wrapper over the library's Field/FieldLabel/FieldDescription trio so
// every call site below keeps the same {label, help, children} shape the
// file already used. `htmlFor` wires real label<->control association for
// plain <Input>/<Checkbox> children; Select-based fields (`Pick`, from
// common.tsx) don't forward an id, so those omit it — label stays adjacent
// text rather than a clickable association until Pick grows id support.
function Field({
  label,
  help,
  htmlFor,
  children,
}: {
  label: string;
  help?: string;
  htmlFor?: string;
  children: ReactNode;
}) {
  return (
    <UiField>
      <FieldLabel htmlFor={htmlFor}>{label}</FieldLabel>
      {children}
      {help && <FieldDescription>{help}</FieldDescription>}
    </UiField>
  );
}

// Two-tier destructive confirmation: both revoking an API Key and deleting a
// model connection are permanent server-side (hard DELETE / a revokedAt that
// the UI never offers to undo), so they keep an AlertDialog gate instead of
// the "act now + undo toast" pattern used for reversible actions. The confirm
// button uses the library's own `buttonVariants({variant:"destructive"})` —
// AlertDialogAction has no `variant` prop of its own (verified against the
// compiled source: it always calls `buttonVariants()` with no arguments and
// only merges className), so buttonVariants() is the *only* way to get the
// real destructive skin here. A hand-written `bg-destructive` className on
// AlertDialogAction was verified (real browser, this task) to render a fully
// transparent, invisible button — see task-7-report for the reproduction.
function DestructiveConfirm({
  open,
  title,
  description,
  errorPrefix,
  confirmLabel = "确认删除",
  onClose,
  onConfirm,
}: {
  open: boolean;
  title: string;
  description: string;
  errorPrefix: string;
  confirmLabel?: string;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <AlertDialog open={open} onOpenChange={(v) => !v && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>取消</AlertDialogCancel>
          <AlertDialogAction
            disabled={busy}
            className={buttonVariants({ variant: "destructive" })}
            onClick={async (e) => {
              e.preventDefault();
              setBusy(true);
              try {
                await onConfirm();
                onClose();
              } catch (err) {
                toast.error(errorPrefix + (err as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? "处理中…" : confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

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
          .catch((e) =>
            toast.error("成员列表加载失败：" + e.message + "，请刷新页面重试"),
          )
      : Promise.resolve();
  const loadKeys = () =>
    owner
      ? api("/api-keys")
          .then(setKeys)
          .catch((e) =>
            toast.error(
              "API Key 列表加载失败：" + e.message + "，请刷新页面重试",
            ),
          )
      : Promise.resolve();
  const loadAudit = () =>
    owner
      ? api("/audit?limit=100")
          .then((r) => setAuditLog(r.entries))
          .catch((e) =>
            toast.error("审计日志加载失败：" + e.message + "，请刷新页面重试"),
          )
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
        <StatusBadge icon={HardDrive} variant="secondary">
          本地存储
        </StatusBadge>
      </PageTitle>
      <Card className="mb-6">
        <CardHeader className="flex-row items-center justify-between space-y-0">
          <CardTitle>模型连接</CardTitle>
          <Button size="sm" onClick={() => setEdit(null)} disabled={!owner}>
            <Plus size={14} />
            添加模型
          </Button>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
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
                    <Badge variant="secondary">
                      {p.data.protocol === "anthropic"
                        ? "Anthropic"
                        : p.data.protocol === "openrouter"
                          ? "OpenRouter"
                          : "OpenAI 兼容"}
                    </Badge>
                    {p.hasSecret ? (
                      <StatusBadge icon={ShieldCheck} variant="success">
                        密钥已加密保存
                      </StatusBadge>
                    ) : (
                      <StatusBadge icon={AlertTriangle} variant="warning">
                        尚未设置密钥
                      </StatusBadge>
                    )}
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
                        toast.error(
                          "连接测试失败：" +
                            (e as Error).message +
                            "，请检查 Base URL、API Key 与网络连通性",
                        );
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
        </CardContent>
      </Card>
      <div className="settings-grid">
        <Card>
          <CardHeader className="flex-row items-center justify-between space-y-0">
            <CardTitle>技能脚本执行</CardTitle>
            <Terminal size={18} className="muted" />
          </CardHeader>
          <CardContent>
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
                  toast.error(
                    "执行服务保存失败：" +
                      (e as Error).message +
                      "，请检查 URL 格式后重试",
                  );
                } finally {
                  setSaving(false);
                }
              }}
            >
              <p className="muted small leading-7 m-0">
                Agent Skills
                中的脚本通过独立服务执行。留空时仍可使用技能正文和引用文件。
              </p>
              <Field label="执行服务 URL" htmlFor="settings-sandbox-url">
                <Input
                  id="settings-sandbox-url"
                  value={sandboxUrl}
                  onChange={(e) => setSandboxUrl(e.target.value)}
                  placeholder="https://sandbox.example.com/execute"
                  type="url"
                  disabled={!owner}
                />
              </Field>
              <Field
                label="认证 Token"
                htmlFor="settings-sandbox-key"
                help={
                  data.settings.hasSandboxKey
                    ? "密钥已保存，留空保持不变。"
                    : "执行协议与隔离要求见项目 README。"
                }
              >
                <Input
                  id="settings-sandbox-key"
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
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex-row items-center justify-between space-y-0">
            <CardTitle>API Key</CardTitle>
            <KeyRound size={18} className="muted" />
          </CardHeader>
          <CardContent>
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
                    <Badge variant="secondary">
                      {k.role === "editor" ? "可编辑" : "只读"}
                    </Badge>
                    {k.revokedAt ? (
                      <StatusBadge icon={Ban} variant="destructive">
                        已吊销
                      </StatusBadge>
                    ) : (
                      <StatusBadge icon={Check} variant="success">
                        启用中
                      </StatusBadge>
                    )}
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
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex-row items-center justify-between space-y-0">
            <CardTitle>操作审计</CardTitle>
            <ScrollText size={18} className="muted" />
          </CardHeader>
          <CardContent>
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
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex-row items-center justify-between space-y-0">
            <CardTitle>工作空间与数据</CardTitle>
            <FolderLock size={18} className="muted" />
          </CardHeader>
          <CardContent>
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
          </CardContent>
        </Card>
      </div>
      {owner && (
        <Card className="mt-6">
          <CardHeader className="flex-row items-center justify-between space-y-0">
            <CardTitle>工作空间成员</CardTitle>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setMemberOpen(true)}
            >
              <Plus size={14} />
              添加成员
            </Button>
          </CardHeader>
          <CardContent>
            <div className="resource-list">
              {members.map((m) => (
                <div className="member-row" key={m.id}>
                  <div className="avatar">{m.name[0]}</div>
                  <div className="grow">
                    <strong>{m.name}</strong>
                    <span>{m.email}</span>
                  </div>
                  <Badge variant="secondary">
                    {
                      { owner: "所有者", editor: "编辑者", viewer: "查看者" }[
                        m.role as "owner"
                      ]
                    }
                  </Badge>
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
          </CardContent>
        </Card>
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
      <DestructiveConfirm
        open={!!remove}
        onClose={() => setRemove(null)}
        title={`删除模型连接『${remove?.name ?? ""}』？`}
        description="删除后无法恢复。若仍有 Agent 引用这个连接，删除会被拒绝并提示具体是哪些 Agent；请先在它们的运行设置里切换到其他连接，再回来删除。"
        errorPrefix="删除模型连接失败："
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
      <DestructiveConfirm
        open={!!memberRemove}
        onClose={() => setMemberRemove(null)}
        title={`移除成员『${memberRemove?.name ?? ""}』？`}
        description="移除后该账户立刻失去当前工作空间的访问权；需要恢复时可以用同一邮箱重新添加。"
        errorPrefix="移除成员失败："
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
      <Dialog open={!!freshKey} onOpenChange={(v) => !v && setFreshKey("")}>
        <DialogContent closeLabel="关闭">
          <DialogHeader>
            <DialogTitle>保存好这个 API Key</DialogTitle>
            <DialogDescription>
              这是唯一一次显示明文。关闭后无法再次查看，请立刻存进你的密钥管理器。
            </DialogDescription>
          </DialogHeader>
          <div className="form-section">
            <pre className="code">{freshKey}</pre>
            <DialogFooter>
              <Button
                onClick={() => {
                  void navigator.clipboard
                    ?.writeText(freshKey)
                    .then(() =>
                      toast.success("已复制到剪贴板", { duration: 2500 }),
                    )
                    .catch(() =>
                      toast.error(
                        "复制失败，浏览器拒绝了剪贴板权限，请手动选中文本后按 Cmd/Ctrl+C 复制",
                      ),
                    );
                }}
              >
                <Copy size={15} />
                复制
              </Button>
              <Button variant="secondary" onClick={() => setFreshKey("")}>
                我已保存
              </Button>
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>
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
      <DestructiveConfirm
        open={!!keyRevoke}
        onClose={() => setKeyRevoke(null)}
        title={`吊销 API Key『${keyRevoke?.name ?? ""}』？`}
        description="吊销立刻生效且无法恢复，使用这个 Key 的外部集成会马上开始收到 401。之后需要继续使用时，只能创建一个新的 Key 并更新调用方的配置。"
        errorPrefix="吊销 API Key 失败："
        confirmLabel="确认吊销"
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
            toast.error("创建 API Key 失败：" + (e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <Field
          label="用途名称"
          htmlFor="apikey-name"
          help="写清楚谁在用，方便日后吊销。"
        >
          <Input
            id="apikey-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            maxLength={80}
            placeholder="例如：CI 流水线"
          />
        </Field>
        <Field label="权限" help="只读 Key 无法发起运行。">
          <Pick
            label="权限"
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
        <Field label="有效天数" htmlFor="apikey-expires" help="填 0 表示长期有效。">
          <Input
            id="apikey-expires"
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
            toast.error("保存模型连接失败：" + (e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <Field label="连接名称" htmlFor="provider-name">
          <Input
            id="provider-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            placeholder="例如：团队默认模型"
            maxLength={80}
          />
        </Field>
        <Field label="接口协议">
          <Pick
            label="接口协议"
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
        <Field
          label="Base URL"
          htmlFor="provider-baseurl"
          help="OpenAI 兼容接口通常以 /v1 结尾。"
        >
          <Input
            id="provider-baseurl"
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            type="url"
            required
          />
        </Field>
        <Field
          label="模型 ID"
          htmlFor="provider-model"
          help={
            protocol === "openrouter"
              ? catalogue.length
                ? "可从 OpenRouter 模型列表中选择，也可以直接输入任意模型 ID。"
                : "直接输入 OpenRouter 模型 ID，例如 anthropic/claude-sonnet-4.5。"
              : "填写模型服务提供的准确名称。"
          }
        >
          <Input
            id="provider-model"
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
          htmlFor="provider-secret"
          help={
            r?.hasSecret
              ? "已保存，留空保持原密钥。"
              : protocol === "openrouter"
                ? "在 openrouter.ai/keys 创建 Key 后填入。"
                : "无密钥的本地兼容服务可以填写 local。"
          }
        >
          <Input
            id="provider-secret"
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
          htmlFor="provider-context"
          help="用于限制传给模型的历史上下文，请按实际模型填写。"
        >
          <Input
            id="provider-context"
            type="number"
            min={4096}
            max={2000000}
            value={contextWindow}
            onChange={(e) => setContextWindow(Number(e.target.value))}
          />
        </Field>
        <Field
          label="输入单价"
          htmlFor="provider-input-cost"
          help="每百万 token 的价格，用于成本统计。不清楚可留 0。"
        >
          <Input
            id="provider-input-cost"
            type="number"
            min={0}
            max={10000}
            step="0.01"
            value={inputCost}
            onChange={(e) => setInputCost(Number(e.target.value))}
          />
        </Field>
        <Field
          label="输出单价"
          htmlFor="provider-output-cost"
          help="每百万 token 的价格。"
        >
          <Input
            id="provider-output-cost"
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
            label="提示词缓存"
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
          htmlFor="provider-max-retries"
          help="遇到限流或服务端错误时自动重试，0 表示立即失败。"
        >
          <Input
            id="provider-max-retries"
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
            toast.error("添加成员失败：" + (e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <Field label="姓名" htmlFor="member-name">
          <Input
            id="member-name"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Field label="邮箱" htmlFor="member-email">
          <Input
            id="member-email"
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </Field>
        <Field
          label="初始密码"
          htmlFor="member-password"
          help="至少 10 个字符。如果邮箱已存在，不会修改其原密码。"
        >
          <Input
            id="member-password"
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
            label="角色"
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
