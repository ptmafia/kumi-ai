import { useCallback, useEffect, useRef, useState } from "react";
import { AppWindow, Bot, ChevronRight, FileText, FileCode, Folder, FolderPlus, MessageSquareText, MessagesSquare, MoreHorizontal, Sparkles, Table2 } from "lucide-react";
import { toast } from "sonner";
import type { Bootstrap, AssetKind } from "../../../shared/types";
import { api, del, patch, post } from "@/api";
import { toHash } from "@/app/routes";
import { go } from "@/app/useRoute";
import { canEdit as canEditRole } from "@/app/permissions";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { EmptyState } from "@/components/EmptyState";
import { FilterChips } from "@/components/FilterChips";
import { PageHeader } from "@/components/PageHeader";
import { SearchInput } from "@/components/SearchInput";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { formatTime } from "@/lib/format";
import { formatBytes } from "../../../shared/attachments";
import { ShareDialog } from "./ShareDialog";
import {
  KIND_OPTIONS,
  SCOPE_OPTIONS,
  TRASHABLE,
  VISIBILITY_SHORT,
  browsing,
  canEditItem,
  canManage,
  deleteCopy,
  itemMeta,
  listPath,
  openRoute,
  type LibraryItem,
  type LibraryKindFilter,
  type LibraryScope,
} from "./library";
import { t } from "@/lib/i18n";

const ICON: Partial<Record<AssetKind, typeof Folder>> = {
  folder: Folder,
  page: FileCode,
  file: FileText,
  app: AppWindow,
  message: MessageSquareText,
  table: Table2,
  conversation: MessagesSquare,
  agent: Bot,
  skill: Sparkles,
};

type Listing = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; items: LibraryItem[]; ancestors: { id: string; name: string }[] };
type Pending = { type: "rename" | "share" | "delete" | "move"; item: LibraryItem } | { type: "folder" } | null;

/**
 * 资产库 #/assets（docs/superpowers/specs/2026-10-07-asset-model-design.md §4）：所有类型的资产在一处——
 * 目录（可嵌套）、页面、文件、应用、存下来的消息、应用数据表、会话、Agent、技能。
 * 按「全部 / 我的 / 共享给我 / 回收站」和类型筛选、搜索；改名、移动、分享、删除、恢复都在每行的 ⋯ 菜单里。
 */
export function AssetsPage({ data, folderId, refresh }: { data: Bootstrap; folderId?: string; refresh: () => Promise<void> }) {
  const [scope, setScope] = useState<LibraryScope>("all");
  const [kind, setKind] = useState<LibraryKindFilter>("all");
  const [query, setQuery] = useState("");
  const [q, setQ] = useState("");
  const [listing, setListing] = useState<Listing>({ status: "loading" });
  const [pending, setPending] = useState<Pending>(null);
  const canWrite = canEditRole(data.workspace.role);

  // 搜索词停顿 250ms 再请求
  useEffect(() => {
    const timer = setTimeout(() => setQ(query), 250);
    return () => clearTimeout(timer);
  }, [query]);

  // 只采用最后一次请求的结果：慢的旧请求（换了筛选、搜索词）回来时不能盖掉新的列表
  const seq = useRef(0);
  const load = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const r = await api<{ items: LibraryItem[]; ancestors: { id: string; name: string }[] }>(listPath({ folderId, scope, kind, q }));
      if (mine === seq.current) setListing({ status: "ready", items: sortItems(r.items), ancestors: r.ancestors });
    } catch (e) {
      if (mine === seq.current) setListing({ status: "error", message: (e as Error).message });
    }
  }, [folderId, scope, kind, q]);
  /** 改动之后：列表重取，全局数据（侧栏会话、资源）也刷新 */
  const reload = useCallback(async () => {
    await load();
    await refresh().catch(() => {});
  }, [load, refresh]);
  useEffect(() => {
    setListing({ status: "loading" });
    void load();
  }, [load]);

  const inFolder = browsing({ scope, q });
  const restore = async (item: LibraryItem) => {
    try {
      await post(`/assets/${item.id}/restore`);
      toast.success(t("已恢复「{name}」", { name: item.name }));
      await reload();
    } catch (e) {
      toast.error(t("恢复失败：{error}", { error: (e as Error).message }));
    }
  };

  const items = listing.status === "ready" ? listing.items : [];
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <PageHeader
        title={t("资产库")}
        description={t("团队的页面、文件、应用、存下来的消息、应用数据、会话与 Agent 都在这里：用目录整理，按需分享给成员。")}
        actions={
          <>
            <SearchInput value={query} onChange={setQuery} placeholder={t("搜索资产")} className="w-56" />
            {canWrite && inFolder && (
              <Button variant="secondary" onClick={() => setPending({ type: "folder" })}>
                <FolderPlus />
                {t("新建目录")}
              </Button>
            )}
          </>
        }
      >
        <div className="flex flex-wrap items-center gap-3">
          <FilterChips aria-label={t("范围")} value={scope} onChange={setScope} options={SCOPE_OPTIONS} />
          <span aria-hidden className="h-4 w-px bg-divider" />
          <FilterChips aria-label={t("类型")} value={kind} onChange={setKind} options={KIND_OPTIONS} />
        </div>
        {inFolder && listing.status === "ready" && (
          <nav aria-label={t("当前位置")} className="flex flex-wrap items-center gap-1 text-ui text-ink-3">
            <a href={toHash({ name: "assets" })} className="text-ink-2 no-underline hover:text-ink">
              {t("全部资产")}
            </a>
            {listing.ancestors.map((a) => (
              <span key={a.id} className="flex items-center gap-1">
                <ChevronRight aria-hidden className="size-3.5" />
                <a href={toHash({ name: "assets", folderId: a.id })} className="text-ink-2 no-underline hover:text-ink">
                  {a.name}
                </a>
              </span>
            ))}
          </nav>
        )}
      </PageHeader>

      {listing.status === "loading" ? (
        <p className="mx-8 my-4 text-ui text-ink-3">{t("正在加载…")}</p>
      ) : listing.status === "error" ? (
        <EmptyState
          compact
          className="flex-none"
          title={t("资产加载失败")}
          description={listing.message}
          action={
            <Button variant="secondary" size="sm" onClick={() => void load()}>
              {t("重试")}
            </Button>
          }
        />
      ) : items.length === 0 ? (
        <EmptyState className="flex-none" icon={FileCode} title={emptyTitle(scope, q, !!folderId)} description={emptyDescription(scope, q)} />
      ) : (
        <ul aria-label={t("资产")} className="mx-8 mt-1 mb-8 flex list-none flex-col rounded-lg border border-border-soft bg-surface p-0">
          {items.map((item) => {
            const Icon = ICON[item.kind] ?? FileText;
            const trashed = !!item.deletedAt;
            return (
              <li key={item.id} className="flex items-center gap-3 border-b border-divider px-4 py-2.5 last:border-b-0">
                <Icon aria-hidden className="size-4 shrink-0 text-ink-3" />
                <span className="flex min-w-0 flex-1 flex-col">
                  {trashed ? (
                    <span className="truncate text-ui font-medium text-ink-2">{item.name}</span>
                  ) : (
                    <a href={toHash(openRoute(item))} className="truncate text-ui font-medium text-ink no-underline hover:underline">
                      {item.name}
                    </a>
                  )}
                  <span className="truncate text-caption text-ink-3">
                    {itemMeta(item)}
                    {item.size > 0 ? ` · ${formatBytes(item.size)}` : ""}
                  </span>
                </span>
                <span className="hidden w-28 truncate text-caption text-ink-3 md:block">{item.ownerName || "—"}</span>
                <span className="hidden w-32 shrink-0 truncate whitespace-nowrap text-caption text-ink-3 md:block">{VISIBILITY_SHORT[item.visibility]}</span>
                <span className="w-32 text-right text-caption text-ink-3">{formatTime(trashed ? item.deletedAt! : item.updatedAt)}</span>
                <RowMenu item={item} onPick={(type) => setPending({ type, item })} onRestore={() => void restore(item)} />
              </li>
            );
          })}
        </ul>
      )}

      {pending?.type === "folder" && (
        <NameDialog
          title={t("新建目录")}
          initial=""
          confirm={t("新建")}
          failure={(error) => t("新建目录失败：{error}", { error })}
          onClose={() => setPending(null)}
          onSubmit={async (name) => {
            await post("/assets/folders", { name, parentId: folderId ?? null });
            await reload();
          }}
        />
      )}
      {pending?.type === "rename" && (
        <NameDialog
          title={t("重命名")}
          initial={pending.item.name}
          confirm={t("保存")}
          failure={(error) => t("重命名失败：{error}", { error })}
          onClose={() => setPending(null)}
          onSubmit={async (name) => {
            await patch(`/assets/${pending.item.id}`, { name });
            await reload();
          }}
        />
      )}
      {pending?.type === "move" && <MoveDialog item={pending.item} onClose={() => setPending(null)} onMoved={reload} />}
      {pending?.type === "share" && <ShareDialog assetId={pending.item.id} name={pending.item.name} onClose={() => setPending(null)} onSaved={() => void reload()} />}
      {pending?.type === "delete" && (
        <ConfirmDialog
          open
          onClose={() => setPending(null)}
          {...deleteCopy(pending.item)}
          errorPrefix={t("删除失败：")}
          successMessage={TRASHABLE.includes(pending.item.kind) && !pending.item.deletedAt ? t("已移到回收站") : t("已删除")}
          onConfirm={async () => {
            await del(`/assets/${pending.item.id}${pending.item.deletedAt ? "?purge=1" : ""}`);
            await reload();
          }}
        />
      )}
    </div>
  );
}

/** 目录排在前面，其余按最近更新 */
function sortItems(items: LibraryItem[]): LibraryItem[] {
  return [...items].sort((a, b) => (a.kind === "folder" ? 0 : 1) - (b.kind === "folder" ? 0 : 1) || b.updatedAt - a.updatedAt);
}

const emptyTitle = (scope: LibraryScope, q: string, inFolder: boolean) =>
  q.trim()
    ? t('没有匹配"{q}"的资产', { q: q.trim() })
    : scope === "trash"
      ? t("回收站是空的")
      : scope === "shared"
        ? t("还没有人分享给你")
        : inFolder
          ? t("这个目录是空的")
          : t("还没有资产");
const emptyDescription = (scope: LibraryScope, q: string) =>
  q.trim()
    ? t("换个关键词，或者清空搜索查看全部。")
    : scope === "trash"
      ? t("删除的页面、文件、消息、会话和目录会在这里保留 30 天。")
      : scope === "all"
        ? t("让 Agent 产出页面、保存文件或发布应用，或者把会话里的一条回复存到资产库，就会出现在这里。")
        : undefined;

function RowMenu({ item, onPick, onRestore }: { item: LibraryItem; onPick: (t: "rename" | "share" | "delete" | "move") => void; onRestore: () => void }) {
  const manage = canManage(item);
  const edit = canEditItem(item);
  if (item.deletedAt) {
    if (!manage) return <span className="size-8" />;
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" aria-label={t("{name} 的操作", { name: item.name })}>
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={onRestore}>{t("恢复")}</DropdownMenuItem>
          <DropdownMenuItem variant="destructive" onSelect={() => onPick("delete")}>
            {t("彻底删除")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" aria-label={t("{name} 的操作", { name: item.name })}>
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => go(openRoute(item))}>{t("打开")}</DropdownMenuItem>
        {edit && <DropdownMenuItem onSelect={() => onPick("rename")}>{t("重命名")}</DropdownMenuItem>}
        {/* 只有目录、页面、文件、消息、会话能放进目录（与服务端 FOLDERABLE 一致） */}
        {manage && TRASHABLE.includes(item.kind) && <DropdownMenuItem onSelect={() => onPick("move")}>{t("移动到…")}</DropdownMenuItem>}
        {manage && <DropdownMenuItem onSelect={() => onPick("share")}>{t("分享…")}</DropdownMenuItem>}
        {manage && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={() => onPick("delete")}>
              {TRASHABLE.includes(item.kind) ? t("移到回收站") : t("删除")}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function NameDialog({
  title,
  initial,
  confirm,
  failure,
  onClose,
  onSubmit,
}: {
  title: string;
  initial: string;
  confirm: string;
  /** 失败提示（整句翻译，不拼接标题） */
  failure: (error: string) => string;
  onClose: () => void;
  onSubmit: (name: string) => Promise<void>;
}) {
  const [name, setName] = useState(initial);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!name.trim() || name.trim() === initial) return;
    setBusy(true);
    try {
      await onSubmit(name.trim());
      onClose();
    } catch (e) {
      toast.error(failure((e as Error).message));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="sr-only">{t("输入名称")}</DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <Input autoFocus aria-label={t("名称")} value={name} maxLength={200} onChange={(e) => setName(e.target.value)} />
        </form>
        <DialogFooter>
          <Button variant="secondary" onClick={onClose}>
            {t("取消")}
          </Button>
          <Button disabled={!name.trim() || busy || name.trim() === initial} onClick={() => void submit()}>
            {busy ? t("保存中…") : confirm}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** 移动：列出我能编辑的全部目录（不含自己——服务端同样拒绝移进自己的子目录） */
function MoveDialog({ item, onClose, onMoved }: { item: LibraryItem; onClose: () => void; onMoved: () => Promise<void> }) {
  const [folders, setFolders] = useState<LibraryItem[] | null>(null);
  const [target, setTarget] = useState<string | null>(item.parentId);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api<{ items: LibraryItem[] }>("/assets?kind=folder&flat=1")
      .then((r) => setFolders(r.items.filter((f) => f.id !== item.id && canEditItem(f))))
      .catch((e) => toast.error(t("目录加载失败：{error}", { error: (e as Error).message })));
  }, [item.id]);
  const submit = async () => {
    setBusy(true);
    try {
      await patch(`/assets/${item.id}`, { parentId: target });
      toast.success(t("已移动"));
      await onMoved();
      onClose();
    } catch (e) {
      toast.error(t("移动失败：{error}", { error: (e as Error).message }));
    } finally {
      setBusy(false);
    }
  };
  const option = (id: string | null, label: string) => (
    <li key={id ?? "root"}>
      <button
        type="button"
        aria-pressed={target === id}
        onClick={() => setTarget(id)}
        className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-ui outline-none hover:bg-hover focus-visible:shadow-focus aria-pressed:bg-hover aria-pressed:font-medium"
      >
        <Folder aria-hidden className="size-4 text-ink-3" />
        {label}
      </button>
    </li>
  );
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("把「{name}」移动到", { name: item.name })}</DialogTitle>
          <DialogDescription>{t("移到目录后，目录的分享设置对它同样生效。")}</DialogDescription>
        </DialogHeader>
        <ul aria-label={t("目标目录")} className="m-0 flex max-h-72 list-none flex-col overflow-y-auto p-0">
          {option(null, t("全部资产（根目录）"))}
          {folders?.map((f) => option(f.id, f.name))}
        </ul>
        <DialogFooter>
          <Button variant="secondary" onClick={onClose}>
            {t("取消")}
          </Button>
          <Button disabled={busy || target === item.parentId} onClick={() => void submit()}>
            {busy ? t("移动中…") : t("移动")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
