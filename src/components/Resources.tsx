import { useState, type ReactNode } from "react";
import {
  BookOpen,
  Upload,
  Plus,
  Download,
  Trash2,
  FileText,
  Wrench,
  Plug,
  Brain,
  Check,
  Clock,
  X,
  CircleSlash,
  AlertTriangle,
  RefreshCw,
  ShieldCheck,
  History,
  Eye,
  FileCode,
  Pencil,
  MoreHorizontal,
  Search,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import {
  Empty,
  EmptyHeader,
  EmptyTitle,
  EmptyDescription,
  EmptyContent,
} from "@/components/ui/empty";
import {
  Button,
  Field,
  Pick,
  Submit,
  Notice,
  Confirm,
  Modal,
  PageTitle,
  time,
} from "./common";
import ArtifactPanel from "./ArtifactPanel";
import { api, post, put, del, download } from "@/api";
import type { Bootstrap, Resource, Kind } from "../../shared/types";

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

// The library Textarea's font-family/size are pinned by the library's own
// triple-repeated-selector CSS and can't be overridden via className (see
// task-6-report for the measurement that proved this). JSON Schema and
// header editors need a monospace font so indentation actually lines up, so
// these two spots use a plain native <textarea> instead, styled with the
// project's own Tailwind semantic tokens (not the library's). No new CSS is
// added to style.css; these are ordinary utility classes already proven to
// work on native form elements elsewhere in this codebase (see
// Conversations.tsx), because style.css already layers the
// `button,textarea,input{font:inherit}` reset under `@layer base` so
// Tailwind's utilities win.
function CodeArea({
  id,
  value,
  onChange,
  rows,
  ariaLabel,
  disabled,
}: {
  id?: string;
  value: string;
  onChange: (v: string) => void;
  rows: number;
  ariaLabel: string;
  disabled?: boolean;
}) {
  return (
    <textarea
      // Mirrors the library Textarea's four interaction states one-for-one
      // (enabled default / enabled:hover / focus-visible / disabled), plus
      // the aria-invalid treatment for whenever inline JSON validation gets
      // wired up later — none of it lives in style.css, all ordinary
      // Tailwind utilities already used elsewhere in this codebase.
      className="flex w-full rounded-md border border-input bg-transparent px-3 py-2 text-xs font-mono placeholder:text-muted-foreground transition-colors enabled:hover:border-foreground/20 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 aria-[invalid=true]:border-destructive aria-[invalid=true]:enabled:hover:border-destructive aria-[invalid=true]:focus-visible:ring-destructive/30"
      id={id}
      rows={rows}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      aria-label={ariaLabel}
      disabled={disabled}
      spellCheck={false}
    />
  );
}

/**
 * 设计稿把工具 / MCP 服务 / Skills / 记忆画成同一张「连接与资源」页，用一排
 * 下划线 Tab 切换，而不是四个各带页头的独立屏。路由仍是 #tools / #mcp /
 * #skills / #memory 四个（深链接与 Dashboard 的跳转都不受影响），只是共用
 * 这层外壳；Tab 切换即导航。
 */
function ResourcesShell({
  view,
  navigate,
  data,
  action,
  children,
}: {
  view: string;
  navigate: (v: string, id?: string) => void;
  data: Bootstrap;
  action?: ReactNode;
  children: ReactNode;
}) {
  const count = (kind: string) =>
    data.resources.filter((r) => r.kind === kind).length;
  const tabs = [
    { key: "tools", label: "工具", n: count("tool") },
    { key: "mcp", label: "MCP 服务", n: count("mcp") },
    { key: "skills", label: "Skills", n: count("skill") },
    { key: "memory", label: "记忆", n: count("memory") },
    { key: "artifacts", label: "资产", n: count("artifact") },
  ];
  return (
    <div className="page">
      <PageTitle
        title="连接与资源"
        description="Agent 能调用的外部能力。绑定到 Agent 后才会生效。"
      >
        {action}
      </PageTitle>
      <div className="resource-tabs" role="tablist">
        {tabs.map((t) => (
          <button
            key={t.key}
            role="tab"
            type="button"
            aria-selected={view === t.key}
            className={view === t.key ? "is-active" : undefined}
            onClick={() => navigate(t.key)}
          >
            {t.label}
            <span>{t.n}</span>
          </button>
        ))}
      </div>
      {children}
    </div>
  );
}

export function Skills({
  data,
  refresh,
  navigate,
}: {
  data: Bootstrap;
  refresh: () => Promise<void>;
  navigate: (v: string, id?: string) => void;
}) {
  const [upload, setUpload] = useState(false),
    [file, setFile] = useState<File | null>(null),
    [busy, setBusy] = useState(false),
    [preview, setPreview] = useState<Resource | null>(null),
    [selectedPath, setSelectedPath] = useState("SKILL.md"),
    [content, setContent] = useState(""),
    [remove, setRemove] = useState<Resource | null>(null),
    [q, setQ] = useState("");
  const items = data.resources.filter(
    (r) =>
      r.kind === "skill" &&
      (r.name + r.data.description).toLowerCase().includes(q.toLowerCase()),
  );
  const totalSkills = data.resources.filter((r) => r.kind === "skill").length;
  const canEdit = data.workspace.role !== "viewer";
  const show = async (s: Resource, path = "SKILL.md") => {
    setPreview(s);
    setSelectedPath(path);
    setContent("正在读取…");
    try {
      const r = await api(
        "/skills/" + s.id + "/content?path=" + encodeURIComponent(path),
      );
      setContent(r.content);
    } catch (e) {
      setContent((e as Error).message);
    }
  };
  return (
    <ResourcesShell
      view="skills"
      navigate={navigate}
      data={data}
      action={
        <>
          <Button
            variant="secondary"
            onClick={() =>
              download("/skills/example", "SKILL.md").catch((e) =>
                toast.error(e.message),
              )
            }
          >
            <Download size={15} />
            示例 SKILL.md
          </Button>
          <Button onClick={() => setUpload(true)} disabled={!canEdit}>
            <Upload size={15} />
            上传技能
          </Button>
        </>
      }
    >
      <Notice>
        支持标准 SKILL.md 和 ZIP 技能包，保留 references/、assets/ 与
        scripts/。先加载目录，再按需读取正文和资源。
      </Notice>
      <div className="section-bar">
        <h2>
          技能库 <span className="muted small">{items.length}</span>
        </h2>
        <div className="search">
          <Search />
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="搜索技能…"
            aria-label="搜索技能"
          />
        </div>
      </div>
      <div className="resource-list">
        {items.map((s) => (
          <div className="resource-row" key={s.id}>
            <div className="resource-mark violet">
              <BookOpen size={22} />
            </div>
            <div className="resource-info">
              <h3>{s.name}</h3>
              <p>{s.data.description}</p>
              <div className="tags">
                <Badge variant="secondary">v{s.data.version}</Badge>
                <Badge variant="secondary">
                  {s.data.files.length} 个文件
                </Badge>
                <Badge variant="information">
                  {
                    data.resources.filter(
                      (a) =>
                        a.kind === "agent" && a.data.skillIds.includes(s.id),
                    ).length
                  }{" "}
                  个 Agent 使用
                </Badge>
                {s.data.files.some((f: any) =>
                  f.path.startsWith("scripts/"),
                ) && (
                  <StatusBadge icon={AlertTriangle} variant="warning">
                    含脚本
                  </StatusBadge>
                )}
              </div>
            </div>
            <div className="actions">
              <Button size="default" variant="secondary" onClick={() => show(s)}>
                <Eye size={14} />
                查看
              </Button>
              <Button
                variant="ghost"
                size="icon"
                aria-label={"下载 " + s.name}
                onClick={() =>
                  download(
                    "/skills/" + s.id + "/download",
                    s.name + ".zip",
                  ).catch((e) => toast.error(e.message))
                }
              >
                <Download size={16} />
              </Button>
              {canEdit && (
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={"删除 " + s.name}
                  onClick={() => setRemove(s)}
                >
                  <Trash2 size={16} />
                </Button>
              )}
            </div>
          </div>
        ))}
      </div>
      {!items.length &&
        (totalSkills === 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>添加你的第一个 Skill</EmptyTitle>
              <EmptyDescription>
                将团队的分析方法、业务知识或操作规范整理为
                SKILL.md，然后上传并绑定给 Agent。
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button onClick={() => setUpload(true)} disabled={!canEdit}>
                上传技能
              </Button>
            </EmptyContent>
          </Empty>
        ) : (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>没有匹配“{q}”的技能</EmptyTitle>
              <EmptyDescription>
                换个关键词，或者清空搜索查看全部 {totalSkills} 个技能。
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button variant="secondary" onClick={() => setQ("")}>
                清空搜索
              </Button>
            </EmptyContent>
          </Empty>
        ))}
      <Modal
        open={upload}
        onClose={() => !busy && setUpload(false)}
        title="上传 Agent Skill"
        description="每次上传一个技能，支持 .md 或 .zip 文件。"
      >
        <form
          className="form-section"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!file) return;
            setBusy(true);
            try {
              if (file.size > 4 * 1024 * 1024)
                throw new Error("上传文件不能超过 4 MB");
              const bytes = new Uint8Array(await file.arrayBuffer());
              let binary = "";
              for (let i = 0; i < bytes.length; i += 8192)
                binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
              await post("/skills", {
                filename: file.name,
                base64: btoa(binary),
              });
              await refresh();
              setUpload(false);
              setFile(null);
              toast.success("技能已导入，可以绑定给 Agent");
            } catch (e) {
              toast.error((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          <div className="upload-area">
            <Upload size={30} className="mx-auto text-primary" />
            <strong>选择技能文件</strong>
            <p>SKILL.md 或 ZIP · 最大 4 MB · 解压后最大 8 MB</p>
            <input
              className="file-picker"
              type="file"
              accept=".md,.zip"
              required
              onChange={(e) => setFile(e.target.files?.[0] || null)}
              aria-label="上传技能文件"
            />
          </div>
          <div className="code">
            {
              "my-skill/\n  SKILL.md          # name、description 与技能正文\n  references/       # 按需读取的参考资料\n  assets/           # 模板和数据\n  scripts/          # 通过隔离执行服务运行"
            }
          </div>
          <Notice>
            ZIP 内目录名需要与 frontmatter 的 name
            一致。技能不能自行授予工具权限，脚本不会直接在宿主机执行。
          </Notice>
          <div className="form-actions">
            <Submit busy={busy} disabled={!file} label="导入技能" />
          </div>
        </form>
      </Modal>
      <Modal
        open={!!preview}
        onClose={() => setPreview(null)}
        title={preview?.name || "技能"}
        description="查看技能正文及其引用文件。"
        wide
      >
        {preview && (
          <>
            <div className="skill-files">
              {preview.data.files.map((f: any) => (
                <Button
                  key={f.path}
                  variant={selectedPath === f.path ? "tertiary" : "ghost"}
                  className={
                    selectedPath === f.path ? "font-medium" : undefined
                  }
                  size="sm"
                  onClick={() => show(preview, f.path)}
                >
                  <FileText size={12} />
                  {f.path}
                </Button>
              ))}
            </div>
            <pre className="code mt-4">{content}</pre>
            <p className="field-help">
              兼容性：
              {preview.data.frontmatter.compatibility || "无额外环境声明"} ·
              版本：{preview.data.version}
            </p>
          </>
        )}
      </Modal>
      <Confirm
        open={!!remove}
        onClose={() => setRemove(null)}
        title={`删除技能『${remove?.name ?? ""}』？`}
        description="技能包文件会从本地移除。已绑定给 Agent 的技能需要先解除绑定。"
        errorPrefix="删除技能失败："
        onConfirm={async () => {
          await del("/resources/" + remove!.id);
          await refresh();
        }}
      />
    </ResourcesShell>
  );
}

const toolDefaults = {
  description: "",
  type: "http",
  url: "",
  method: "POST",
  schema: {
    type: "object",
    properties: { query: { type: "string", description: "查询内容" } },
    required: ["query"],
  },
  headers: {},
  approval: true,
  enabled: true,
};
const mcpDefaults = {
  url: "",
  transport: "streamable-http",
  auth: "bearer",
  description: "",
  headers: {},
  tools: [],
  enabledTools: [],
  approval: true,
  status: "unverified",
};
export function Connections({
  kind,
  data,
  refresh,
  navigate,
}: {
  kind: "tool" | "mcp";
  data: Bootstrap;
  refresh: () => Promise<void>;
  navigate: (v: string, id?: string) => void;
}) {
  const [edit, setEdit] = useState<Resource | null | undefined>(undefined),
    [remove, setRemove] = useState<Resource | null>(null),
    [inspecting, setInspecting] = useState<Resource | null>(null),
    [discovering, setDiscovering] = useState(""),
    [authorizing, setAuthorizing] = useState(""),
    // Server persists only `status: "error"`, not the reason (see
    // server/api.ts's /mcp/:id/discover handler — the catch block saves the
    // status but discards the caught error). This keeps the message from
    // the most recent failed test in this session so the row can show a
    // real cause instead of a generic "operation failed"; it resets on a
    // full page reload since there's nowhere server-side to persist it
    // without a server change, which is out of this task's scope.
    [lastError, setLastError] = useState<Record<string, string>>({}),
    [history, setHistory] = useState<{
      resource: Resource;
      versions: any[];
    } | null>(null),
    [rollingBack, setRollingBack] = useState(0);
  const owner = data.workspace.role === "owner";
  const list = data.resources.filter((r) => r.kind === kind);
  const openHistory = async (r: Resource) => {
    try {
      setHistory({
        resource: r,
        versions: await api("/resources/" + r.id + "/versions"),
      });
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const authorize = async (r: Resource) => {
    setAuthorizing(r.id);
    try {
      const result = await post("/mcp/" + r.id + "/authorize");
      if (result.authorized) {
        toast.success("该连接已经完成授权");
        return;
      }
      // The provider's consent screen has to run in the operator's own browser.
      window.open(result.authorizationUrl, "_blank", "noopener,noreferrer");
      toast.info("已打开授权页面，完成后回到这里点「连接测试」");
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setAuthorizing("");
    }
  };
  const discover = async (r: Resource) => {
    setDiscovering(r.id);
    try {
      const result = await post("/mcp/" + r.id + "/discover");
      await refresh();
      setInspecting(result);
      setLastError((m) => {
        if (!(r.id in m)) return m;
        const { [r.id]: _dropped, ...rest } = m;
        return rest;
      });
      toast.success(`已发现 ${result.data.tools.length} 个工具`);
    } catch (e) {
      setLastError((m) => ({ ...m, [r.id]: (e as Error).message }));
      toast.error((e as Error).message);
      await refresh();
    } finally {
      setDiscovering("");
    }
  };
  return (
    <ResourcesShell
      view={kind === "tool" ? "tools" : "mcp"}
      navigate={navigate}
      data={data}
      action={
        <Button onClick={() => setEdit(null)} disabled={!owner}>
          <Plus size={16} />
          {kind === "tool" ? "添加工具" : "添加 MCP 服务"}
        </Button>
      }
    >
      {kind === "mcp" && (
        <Notice>
          支持远程 Streamable HTTP 与
          SSE。连接后先选择允许使用的工具，再将服务绑定到 Agent。本地 stdio
          服务需要先提供 HTTP 桥接。
        </Notice>
      )}
      <div className="resource-list">
        {list.map((r) => {
          const oauthPending =
            kind === "mcp" && r.data.auth === "oauth" && !r.hasSecret;
          const connFailed = kind === "mcp" && r.data.status === "error";
          const hasTools = kind === "mcp" && r.data.tools.length > 0;
          const isAuthorizing = authorizing === r.id;
          const isDiscovering = discovering === r.id;
          const authorizeAction =
            kind === "mcp" && r.data.auth === "oauth"
              ? {
                  key: "authorize",
                  label: isAuthorizing
                    ? "准备中…"
                    : r.hasSecret
                      ? "重新授权"
                      : "授权",
                  icon: <ShieldCheck size={14} />,
                  onClick: () => void authorize(r),
                  disabled: !owner || isAuthorizing,
                }
              : null;
          const discoverAction =
            kind === "mcp"
              ? {
                  key: "discover",
                  label: isDiscovering
                    ? "连接中…"
                    : connFailed
                      ? "重新测试"
                      : "连接测试",
                  icon: (
                    <RefreshCw
                      size={14}
                      className={isDiscovering ? "spin" : ""}
                    />
                  ),
                  onClick: () => void discover(r),
                  disabled: !owner || isDiscovering,
                }
              : null;
          const toolsAction = hasTools
            ? {
                key: "tools",
                label: "选择工具",
                icon: <Wrench size={14} />,
                onClick: () => setInspecting(r),
                disabled: false,
              }
            : null;
          const editAction = {
            key: "edit",
            label: "编辑",
            icon: <Pencil size={14} />,
            onClick: () => setEdit(r),
            disabled: !owner,
          };
          const historyAction = {
            key: "history",
            label: "历史",
            icon: <History size={14} />,
            onClick: () => void openHistory(r),
            disabled: !owner,
          };
          // 主操作按当前状态选一个：OAuth 待授权 > 连接失败 > 有工具可选 >
          // 其余（mcp 尚未连接过 → 连接测试；tool 没有这套状态 → 编辑）。
          const primaryKey = oauthPending
            ? "authorize"
            : connFailed
              ? "discover"
              : toolsAction
                ? "tools"
                : kind === "mcp"
                  ? "discover"
                  : "edit";
          const primary =
            primaryKey === "authorize"
              ? authorizeAction!
              : primaryKey === "discover"
                ? discoverAction!
                : primaryKey === "tools"
                  ? toolsAction!
                  : editAction;
          const primaryVariant = primaryKey === "authorize" ? "default" : "secondary";
          const menuActions = [
            authorizeAction,
            discoverAction,
            toolsAction,
            editAction,
          ].filter((a) => a && a.key !== primaryKey) as NonNullable<
            typeof authorizeAction
          >[];
          menuActions.push(historyAction);
          return (
            <div className="resource-row" key={r.id}>
              <div className="resource-mark">
                {kind === "tool" ? <Wrench size={22} /> : <Plug size={22} />}
              </div>
              <div className="resource-info">
                <h3>{r.name}</h3>
                <p>
                  {r.data.description ||
                    (kind === "mcp" ? r.data.url : "暂无描述")}
                </p>
                <div className="tags">
                  {kind === "tool" ? (
                    <>
                      <Badge variant="secondary">
                        {r.data.type === "builtin"
                          ? "内置工具"
                          : r.data.method + " API"}
                      </Badge>
                      {r.data.enabled ? (
                        <StatusBadge icon={Check} variant="success">
                          已启用
                        </StatusBadge>
                      ) : (
                        // Deliberately not destructive/X: "已停用" is a
                        // user-chosen off switch, not a detected failure.
                        // Reusing red+X here would read as a broken
                        // connection at a glance and get confused with the
                        // real "连接失败" state below — kept neutral so red
                        // stays reserved for actual faults.
                        <StatusBadge icon={CircleSlash} variant="secondary">
                          已停用
                        </StatusBadge>
                      )}
                    </>
                  ) : (
                    <>
                      <Badge variant="secondary">
                        {r.data.transport === "sse"
                          ? "SSE"
                          : "Streamable HTTP"}
                      </Badge>
                      {r.data.auth === "oauth" &&
                        (r.hasSecret ? (
                          <StatusBadge icon={Check} variant="success">
                            OAuth 已授权
                          </StatusBadge>
                        ) : (
                          <StatusBadge icon={Clock} variant="warning">
                            OAuth 待授权
                          </StatusBadge>
                        ))}
                      {r.data.status === "connected" && (
                        <StatusBadge icon={Check} variant="success">
                          已连接
                        </StatusBadge>
                      )}
                      {r.data.status === "error" && (
                        <StatusBadge icon={X} variant="destructive">
                          连接失败
                        </StatusBadge>
                      )}
                      {r.data.status === "unverified" && (
                        <StatusBadge icon={Clock} variant="secondary">
                          未验证
                        </StatusBadge>
                      )}
                      <Badge variant="information">
                        {r.data.enabledTools?.length || 0} /{" "}
                        {r.data.tools?.length || 0} 个工具已选
                      </Badge>
                    </>
                  )}
                  {r.data.approval && (
                    <StatusBadge icon={AlertTriangle} variant="warning">
                      调用前确认
                    </StatusBadge>
                  )}
                </div>
                {connFailed && (
                  <p className="field-help text-destructive">
                    {lastError[r.id]
                      ? `连接测试失败：${lastError[r.id]}。检查服务地址与认证信息后点击「重新测试」。`
                      : `上次连接测试未通过${r.data.lastChecked ? "（" + time(r.data.lastChecked) + "）" : ""}。检查服务地址与认证信息是否正确，然后点击「重新测试」。`}
                  </p>
                )}
              </div>
              <div className="actions">
                <Button
                  variant={primaryVariant}
                  size="default"
                  disabled={primary.disabled}
                  onClick={primary.onClick}
                >
                  {primary.icon}
                  {primary.label}
                </Button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="secondary"
                      size="icon"
                      aria-label={"更多操作 · " + r.name}
                    >
                      <MoreHorizontal size={16} />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    {menuActions.map((a) => (
                      <DropdownMenuItem
                        key={a.key}
                        disabled={a.disabled}
                        onSelect={a.onClick}
                      >
                        {a.icon}
                        {a.label}
                      </DropdownMenuItem>
                    ))}
                    {owner && (
                      <>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem asChild>
                          <Button
                            variant="ghost-destructive"
                            size="sm"
                            className="w-full justify-start"
                            aria-label={"删除 " + r.name}
                            onClick={() => setRemove(r)}
                          >
                            <Trash2 size={14} />
                            删除
                          </Button>
                        </DropdownMenuItem>
                      </>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </div>
          );
        })}
      </div>
      {!list.length && (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>
              {kind === "tool" ? "还没有集成工具" : "还没有 MCP 连接"}
            </EmptyTitle>
            <EmptyDescription>
              {kind === "tool"
                ? "添加一个带参数定义的 HTTP 工具，即可让 Agent 调用你的业务接口。"
                : "填写服务地址、连接方式和认证密钥，保存后连接测试即可发现可用工具。"}
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button onClick={() => setEdit(null)} disabled={!owner}>
              <Plus size={16} />
              {kind === "tool" ? "添加工具" : "添加 MCP 服务"}
            </Button>
          </EmptyContent>
        </Empty>
      )}
      {edit !== undefined && (
        <ConnectionForm
          kind={kind}
          resource={edit}
          onClose={() => setEdit(undefined)}
          onSaved={async () => {
            await refresh();
            setEdit(undefined);
          }}
        />
      )}
      {history && (
        <Modal
          open
          onClose={() => setHistory(null)}
          title={history.resource.name + " · 修改历史"}
          description="每次保存都会存档改动前的版本，最多保留 20 个。"
          wide
        >
          <div className="resource-list">
            {!history.versions.length && (
              <Empty>
                <EmptyHeader>
                  <EmptyTitle>还没有历史版本</EmptyTitle>
                  <EmptyDescription>
                    这个资源自创建后还没有被修改过。保存一次改动后，这里会出现可以回滚的历史版本。
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            )}
            {history.versions.map((v: any) => (
              <div className="choice-row" key={v.id}>
                <div className="grow">
                  <h4>
                    版本 {v.version} · {v.name}
                  </h4>
                  <p>
                    {new Date(v.createdAt).toLocaleString("zh-CN")} ·
                    {v.data.description ||
                      v.data.model ||
                      v.data.url ||
                      "无摘要"}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={!owner || rollingBack === v.version}
                  onClick={async () => {
                    setRollingBack(v.version);
                    try {
                      await post(
                        "/resources/" + history.resource.id + "/rollback",
                        { version: v.version },
                      );
                      await refresh();
                      toast.success(`已回滚到版本 ${v.version}`);
                      setHistory(null);
                    } catch (e) {
                      toast.error((e as Error).message);
                    } finally {
                      setRollingBack(0);
                    }
                  }}
                >
                  回滚到这个版本
                </Button>
              </div>
            ))}
          </div>
        </Modal>
      )}
      <Modal
        open={!!inspecting}
        onClose={() => setInspecting(null)}
        title={inspecting?.name + " · 可用工具"}
        description="仅选中的工具会暴露给绑定此服务的 Agent。"
        wide
      >
        {inspecting && (
          <>
            <div className="resource-list">
              {inspecting.data.tools.map((t: any) => (
                <label className="choice-row" key={t.name}>
                  <Checkbox
                    disabled={!owner}
                    checked={inspecting.data.enabledTools.includes(t.name)}
                    onCheckedChange={() =>
                      setInspecting({
                        ...inspecting,
                        data: {
                          ...inspecting.data,
                          enabledTools: inspecting.data.enabledTools.includes(
                            t.name,
                          )
                            ? inspecting.data.enabledTools.filter(
                                (n: string) => n !== t.name,
                              )
                            : [...inspecting.data.enabledTools, t.name],
                        },
                      })
                    }
                    aria-label={t.name}
                  />
                  <div className="grow">
                    <h4>{t.name}</h4>
                    <p>{t.description || "无描述"}</p>
                  </div>
                </label>
              ))}
            </div>
            <div className="form-actions">
              <Button
                disabled={!owner}
                onClick={async () => {
                  try {
                    await put("/resources/" + inspecting.id, {
                      kind: "mcp",
                      name: inspecting.name,
                      data: inspecting.data,
                    });
                    await refresh();
                    setInspecting(null);
                    toast.success("工具权限已保存");
                  } catch (e) {
                    toast.error((e as Error).message);
                  }
                }}
              >
                保存选择
              </Button>
            </div>
          </>
        )}
      </Modal>
      <Confirm
        open={!!remove}
        onClose={() => setRemove(null)}
        title={`删除连接『${remove?.name ?? ""}』？`}
        description="需要先从引用它的 Agent 中解除绑定。"
        errorPrefix="删除连接失败："
        onConfirm={async () => {
          await del("/resources/" + remove!.id);
          await refresh();
        }}
      />
    </ResourcesShell>
  );
}
function ConnectionForm({
  kind,
  resource: r,
  onClose,
  onSaved,
}: {
  kind: "tool" | "mcp";
  resource: Resource | null;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [name, setName] = useState(r?.name || ""),
    [config, setConfig] = useState<any>(
      structuredClone(
        r?.data || (kind === "tool" ? toolDefaults : mcpDefaults),
      ),
    ),
    [secret, setSecret] = useState(""),
    [clearSecret, setClearSecret] = useState(false),
    [schema, setSchema] = useState(
      JSON.stringify(r?.data.schema || toolDefaults.schema, null, 2),
    ),
    [headers, setHeaders] = useState(
      JSON.stringify(r?.data.headers || {}, null, 2),
    ),
    [busy, setBusy] = useState(false);
  const set = (key: string, v: any) =>
    setConfig((c: any) => ({ ...c, [key]: v }));
  return (
    <Modal
      open
      onClose={() => !busy && onClose()}
      title={(r ? "编辑" : "添加") + (kind === "tool" ? "工具" : "MCP 服务")}
      wide
    >
      <form
        className="form-section"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            const payload = {
              kind,
              name,
              data: {
                ...config,
                headers: JSON.parse(headers),
                ...(kind === "tool" ? { schema: JSON.parse(schema) } : {}),
              },
              ...(secret || clearSecret ? { secret } : {}),
            };
            if (r) await put("/resources/" + r.id, payload);
            else await post("/resources", payload);
            await onSaved();
            toast.success("连接已保存");
          } catch (e) {
            toast.error((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <Field label="名称">
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            maxLength={80}
            placeholder={
              kind === "tool" ? "例如：查询广告指标" : "例如：营销数据 MCP"
            }
          />
        </Field>
        <Field label="描述">
          <Textarea
            value={config.description}
            onChange={(e) => set("description", e.target.value)}
            required={kind === "tool"}
            rows={2}
            maxLength={1000}
            placeholder="描述用途，以及 Agent 应在什么情况下使用它"
          />
        </Field>
        {kind === "mcp" ? (
          <>
            <Field label="连接方式">
              <Pick
                label="连接方式"
                value={config.transport}
                onChange={(v) => set("transport", v)}
                options={[
                  {
                    value: "streamable-http",
                    label: "Streamable HTTP（推荐）",
                  },
                  { value: "sse", label: "SSE（兼容旧版服务）" },
                ]}
              />
            </Field>
            <Field
              label="认证方式"
              help={
                config.auth === "oauth"
                  ? "保存后在列表里点「授权」完成 OAuth，凭证会加密存储并自动续期。"
                  : config.auth === "bearer"
                    ? "把令牌填在下方密钥栏，每次请求作为 Bearer 发送。"
                    : "不发送任何认证信息。"
              }
            >
              <Pick
                label="认证方式"
                value={config.auth || "bearer"}
                onChange={(v) => set("auth", v)}
                options={[
                  { value: "bearer", label: "Bearer Token" },
                  { value: "oauth", label: "OAuth 2.1（自动续期）" },
                  { value: "none", label: "无认证" },
                ]}
              />
            </Field>
          </>
        ) : (
          <Field label="工具类型">
            <Pick
              label="工具类型"
              value={config.type}
              onChange={(v) => {
                set("type", v);
                if (v === "builtin") {
                  set("builtin", "current_time");
                  setSchema(
                    JSON.stringify(
                      {
                        type: "object",
                        properties: {},
                        additionalProperties: false,
                      },
                      null,
                      2,
                    ),
                  );
                }
              }}
              options={[
                { value: "http", label: "HTTP API 工具" },
                { value: "builtin", label: "内置工具" },
              ]}
            />
          </Field>
        )}
        {kind === "tool" && config.type === "builtin" ? (
          <Field label="内置能力">
            <Pick
              label="内置能力"
              value={config.builtin || "current_time"}
              onChange={(v) => {
                set("builtin", v);
                setSchema(
                  JSON.stringify(
                    v === "calculator"
                      ? {
                          type: "object",
                          properties: {
                            operation: {
                              type: "string",
                              enum: [
                                "add",
                                "subtract",
                                "multiply",
                                "divide",
                                "rate",
                                "change",
                              ],
                            },
                            a: { type: "number" },
                            b: { type: "number" },
                          },
                          required: ["operation", "a", "b"],
                        }
                      : v === "metrics_demo"
                        ? {
                            type: "object",
                            properties: { period: { type: "string" } },
                          }
                        : { type: "object", properties: {} },
                    null,
                    2,
                  ),
                );
              }}
              options={[
                { value: "current_time", label: "当前时间" },
                { value: "calculator", label: "指标计算器" },
                {
                  value: "metrics_demo",
                  label: "示例营销指标（固定演示数据）",
                },
              ]}
            />
          </Field>
        ) : (
          <>
            <Field
              label={kind === "mcp" ? "服务 URL" : "API URL"}
              help={
                kind === "mcp"
                  ? "填写完整 MCP 端点地址，例如 https://example.com/mcp"
                  : "GET 会把参数转为查询字符串，其余方法发送 JSON 正文。"
              }
            >
              <Input
                type="url"
                value={config.url}
                onChange={(e) => set("url", e.target.value)}
                required
                placeholder="https://api.example.com/..."
              />
            </Field>
            {kind === "tool" && (
              <Field label="请求方法">
                <Pick
                  label="请求方法"
                  value={config.method}
                  onChange={(v) => set("method", v)}
                  options={["GET", "POST", "PUT", "PATCH", "DELETE"].map(
                    (x) => ({ value: x, label: x }),
                  )}
                />
              </Field>
            )}
            {kind === "mcp" && config.auth === "oauth" ? (
              <Notice>
                {r?.hasSecret
                  ? "已完成 OAuth 授权，凭证由服务端加密保管并自动续期。需要换账号时，在列表里重新点「授权」。"
                  : "保存后回到列表点「授权」，在浏览器里完成一次授权即可，不需要手填令牌。"}
              </Notice>
            ) : kind === "mcp" && config.auth === "none" ? null : (
              <>
                <Field
                  label="Bearer Token（可选）"
                  help={
                    r?.hasSecret
                      ? "已保存密钥，留空保持不变。"
                      : "密钥在服务端加密保存，不会进入模型上下文。"
                  }
                >
                  <Input
                    type="password"
                    autoComplete="new-password"
                    value={secret}
                    onChange={(e) => setSecret(e.target.value)}
                    placeholder={
                      r?.hasSecret
                        ? "已保存 · 输入新值以替换"
                        : "输入认证 Token"
                    }
                  />
                </Field>
                {r?.hasSecret && (
                  <label className="flex gap-2 items-center text-sm">
                    <Checkbox
                      checked={clearSecret}
                      onCheckedChange={(v) => setClearSecret(!!v)}
                    />
                    移除已保存的密钥
                  </label>
                )}
              </>
            )}
            <Field
              label="额外请求头（JSON）"
              help="这里仅填写非敏感请求头。认证密钥使用上方独立字段。"
            >
              <CodeArea
                rows={3}
                value={headers}
                onChange={setHeaders}
                ariaLabel="额外请求头（JSON）"
                disabled={busy}
              />
            </Field>
          </>
        )}
        {kind === "tool" && (
          <Field
            label="参数定义（JSON Schema）"
            help="根类型必须为 object。模型会根据此定义生成工具参数。"
          >
            <CodeArea
              rows={8}
              value={schema}
              onChange={setSchema}
              ariaLabel="参数定义（JSON Schema）"
              disabled={busy}
            />
          </Field>
        )}
        <div className="choice-row">
          <div className="grow">
            <h4>调用前确认</h4>
            <p>在会话中展示工具名称与实际参数，确认后执行。</p>
          </div>
          <Switch
            checked={config.approval}
            onCheckedChange={(v) => set("approval", v)}
            aria-label="调用前确认"
          />
        </div>
        {kind === "tool" && (
          <div className="choice-row">
            <div className="grow">
              <h4>启用工具</h4>
              <p>停用后，已绑定的 Agent 也不能继续调用。</p>
            </div>
            <Switch
              checked={config.enabled}
              onCheckedChange={(v) => set("enabled", v)}
              aria-label="启用工具"
            />
          </div>
        )}
        <div className="form-actions">
          <Button
            type="button"
            variant="secondary"
            onClick={onClose}
            disabled={busy}
          >
            取消
          </Button>
          <Submit busy={busy} label="保存连接" />
        </div>
      </form>
    </Modal>
  );
}

export function Memories({
  data,
  refresh,
  navigate,
}: {
  data: Bootstrap;
  refresh: () => Promise<void>;
  navigate: (v: string, id?: string) => void;
}) {
  const [edit, setEdit] = useState<Resource | null | undefined>(undefined),
    [remove, setRemove] = useState<Resource | null>(null),
    [q, setQ] = useState("");
  const items = data.resources.filter(
    (r) =>
      r.kind === "memory" &&
      (r.name + r.data.content).toLowerCase().includes(q.toLowerCase()),
  );
  const totalMemories = data.resources.filter(
    (r) => r.kind === "memory",
  ).length;
  const canEdit = data.workspace.role !== "viewer";
  return (
    <ResourcesShell
      view="memory"
      navigate={navigate}
      data={data}
      action={
        <Button disabled={!canEdit} onClick={() => setEdit(null)}>
          <Plus size={16} />
          添加记忆
        </Button>
      }
    >
      <div className="section-bar">
        <div className="notice-inline">
          工作空间记忆可被当前租户的 Agent 使用；专属记忆仅对指定 Agent 生效。
        </div>
        <div className="search">
          <Search />
          <Input
            placeholder="搜索记忆…"
            aria-label="搜索记忆"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
      </div>
      <div className="memory-grid">
        {items.map((m) => (
          <Card className="memory-card" key={m.id}>
            <div className="panel-head">
              <div className="flex items-center gap-2">
                <Brain size={17} className="text-primary" />
                <h3>{m.name}</h3>
              </div>
              <Switch
                disabled={!canEdit}
                checked={m.data.enabled}
                aria-label={"启用 " + m.name}
                onCheckedChange={async (enabled) => {
                  try {
                    await put("/resources/" + m.id, {
                      kind: "memory",
                      name: m.name,
                      data: { ...m.data, enabled },
                    });
                    await refresh();
                  } catch (e) {
                    toast.error((e as Error).message);
                  }
                }}
              />
            </div>
            <div className="panel-body">
              <p className="memory-content">{m.data.content}</p>
              <div className="tags">
                <Badge variant="information">
                  {m.data.scope === "workspace"
                    ? "工作空间共享"
                    : data.resources.find((a) => a.id === m.data.agentId)
                        ?.name || "Agent 专属"}
                </Badge>
                <Badge variant="secondary">
                  {m.data.source === "agent" ? "Agent 保存" : "手动添加"}
                </Badge>
              </div>
              <div className="memory-footer">
                <span className="field-help">{time(m.updatedAt)}</span>
                {canEdit && (
                  <div className="actions">
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={"编辑 " + m.name}
                      onClick={() => setEdit(m)}
                    >
                      <Pencil size={14} />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={"删除 " + m.name}
                      onClick={() => setRemove(m)}
                    >
                      <Trash2 size={14} />
                    </Button>
                  </div>
                )}
              </div>
            </div>
          </Card>
        ))}
      </div>
      {!items.length &&
        (totalMemories === 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>还没有长期记忆</EmptyTitle>
              <EmptyDescription>
                添加品牌背景、指标口径、目标受众或输出偏好。会话历史会单独保存，不会自动变成长期记忆。
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button disabled={!canEdit} onClick={() => setEdit(null)}>
                添加记忆
              </Button>
            </EmptyContent>
          </Empty>
        ) : (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>没有匹配“{q}”的记忆</EmptyTitle>
              <EmptyDescription>
                换个关键词，或者清空搜索查看全部 {totalMemories} 条记忆。
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button variant="secondary" onClick={() => setQ("")}>
                清空搜索
              </Button>
            </EmptyContent>
          </Empty>
        ))}
      {edit !== undefined && (
        <MemoryForm
          resource={edit}
          data={data}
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
        title={`删除记忆『${remove?.name ?? ""}』？`}
        description="删除后将不再注入新的运行。已经存在的历史会话不会被重写。"
        errorPrefix="删除记忆失败："
        onConfirm={async () => {
          await del("/resources/" + remove!.id);
          await refresh();
        }}
      />
    </ResourcesShell>
  );
}
function MemoryForm({
  resource: r,
  data,
  onClose,
  onSaved,
}: {
  resource: Resource | null;
  data: Bootstrap;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [name, setName] = useState(r?.name || ""),
    [content, setContent] = useState(r?.data.content || ""),
    [scope, setScope] = useState(r?.data.scope || "workspace"),
    [agentId, setAgentId] = useState(
      r?.data.agentId ||
        data.resources.find((a) => a.kind === "agent")?.id ||
        "",
    ),
    [busy, setBusy] = useState(false);
  return (
    <Modal open onClose={onClose} title={r ? "编辑记忆" : "添加记忆"}>
      <form
        className="form-section"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            const payload = {
              kind: "memory",
              name,
              data: {
                content,
                scope,
                agentId,
                enabled: r?.data.enabled ?? true,
                source: "manual",
              },
            };
            if (r) await put("/resources/" + r.id, payload);
            else await post("/resources", payload);
            await onSaved();
            toast.success("记忆已保存");
          } catch (e) {
            toast.error((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <Field label="标题">
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            maxLength={80}
            placeholder="例如：品牌与目标受众"
          />
        </Field>
        <Field label="内容">
          <Textarea
            value={content}
            onChange={(e) => setContent(e.target.value)}
            rows={7}
            required
            maxLength={10000}
            placeholder="记录确定的业务事实，避免保存密码、Token 或其他凭证。"
          />
        </Field>
        <Field label="适用范围">
          <Pick
            label="适用范围"
            value={scope}
            onChange={setScope}
            options={[
              { value: "workspace", label: "工作空间共享" },
              { value: "agent", label: "指定 Agent" },
            ]}
          />
        </Field>
        {scope === "agent" && (
          <Field label="选择 Agent">
            <Pick
              label="选择 Agent"
              value={agentId}
              onChange={setAgentId}
              options={data.resources
                .filter((a) => a.kind === "agent")
                .map((a) => ({ value: a.id, label: a.name }))}
            />
          </Field>
        )}
        <div className="form-actions">
          <Submit busy={busy} />
        </div>
      </form>
    </Modal>
  );
}

export function Artifacts({
  data,
  refresh,
  navigate,
}: {
  data: Bootstrap;
  refresh: () => Promise<void>;
  navigate: (v: string, id?: string) => void;
}) {
  const [preview, setPreview] = useState<Resource | null>(null),
    [remove, setRemove] = useState<Resource | null>(null),
    [q, setQ] = useState("");
  const canEdit = data.workspace.role !== "viewer";
  const items = data.resources.filter(
    (r) =>
      r.kind === "artifact" &&
      (r.name + r.data.description).toLowerCase().includes(q.toLowerCase()),
  );
  const agentName = (id: string) =>
    data.resources.find((a) => a.id === id)?.name || "";
  return (
    <ResourcesShell view="artifacts" navigate={navigate} data={data}>
      <Notice>
        Agent 在会话里产出的 HTML 页面。保存后可以反复查看、下载；更新会保留历史
        版本。
      </Notice>
      <div className="section-bar">
        <h2>
          资产 <span className="muted small">{items.length}</span>
        </h2>
        <div className="search">
          <Search />
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="搜索资产…"
            aria-label="搜索资产"
          />
        </div>
      </div>
      <div className="resource-list">
        {items.map((r) => (
          <div className="resource-row" key={r.id}>
            <div className="resource-mark">
              <FileCode size={18} />
            </div>
            <div className="resource-info">
              <h3>{r.name}</h3>
              <p>{r.data.description || "没有描述"}</p>
              <div className="tags">
                <Badge variant="secondary">HTML</Badge>
                <Badge variant="secondary">
                  {Math.ceil((r.data.content || "").length / 1024)} KB
                </Badge>
                {agentName(r.data.agentId) && (
                  <Badge variant="secondary">
                    来自 {agentName(r.data.agentId)}
                  </Badge>
                )}
              </div>
            </div>
            <div className="actions">
              <Button variant="secondary" onClick={() => setPreview(r)}>
                <Eye size={14} />
                查看
              </Button>
              {canEdit && (
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={"删除 " + r.name}
                  onClick={() => setRemove(r)}
                >
                  <Trash2 size={16} />
                </Button>
              )}
            </div>
          </div>
        ))}
        {!items.length && (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>
                {q ? "没有匹配“" + q + "”的资产" : "还没有资产"}
              </EmptyTitle>
              <EmptyDescription>
                {q
                  ? "换个关键词，或者清空搜索查看全部。"
                  : "在会话里让 Agent 产出 HTML 页面，打开后点「保存到资产库」，就会留存在这里。"}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
      </div>
      {preview && (
        <ArtifactPanel
          title={preview.name}
          content={preview.data.content}
          onClose={() => setPreview(null)}
        />
      )}
      <Confirm
        open={!!remove}
        onClose={() => setRemove(null)}
        title={"删除资产「" + (remove?.name || "") + "」？"}
        description="删除后无法恢复，历史版本一并移除。"
        errorPrefix="删除资产失败"
        onConfirm={async () => {
          if (!remove) return;
          await del("/resources/" + remove.id);
          setRemove(null);
          await refresh();
        }}
      />
    </ResourcesShell>
  );
}
