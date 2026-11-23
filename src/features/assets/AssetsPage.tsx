import { useVirtualRows } from "@/lib/useVirtualRows";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Earth, FileCode, Folder, FolderPlus, Images, Megaphone, MoreHorizontal, Palette, Plus, Radar, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { FolderCodeDialog } from "@/features/landing-pages/code/FolderCodeDialog";
import type { Bootstrap, AssetVisibility } from "../../../shared/types";
import { api, del, patch, post, workspaceId } from "@/api";
import { toHash } from "@/app/routes";
import { go } from "@/app/useRoute";
import { canRun as canEditRole } from "@/app/permissions";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { EmptyState } from "@/components/EmptyState";
import { FilterChips } from "@/components/FilterChips";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { PageHeader, FilterRow, useStickyBelow } from "@/components/PageHeader";
import { SearchInput } from "@/components/SearchInput";
import { ComboboxPanel } from "@/components/Combobox";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/ui/segmented";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { formatFullTime, formatListTime } from "@/lib/format";
import { NameDialog } from "@/components/NameDialog";
import { ExposureLabel, NameChip, toastTrashed } from "./assetUi";
import { ProfileTrashDialog, profileDomainsBlock, type ProfileDomainsBlock } from "@/features/domains/ProfileTrashDialog";
import { ShareDialog } from "./ShareDialog";
import { joinList } from "../connections/model";
import { TransferDialog } from "./TransferDialog";
import { useDialogGuard } from "@/components/useDialogGuard";
import { NewDesignSpecDialog } from "@/features/design-spec/NewDesignSpecDialog";
import { PtengineLoginDialog } from "@/features/ptengine/PtengineLoginDialog";
import { DomainList, useDomainList } from "@/features/domains/DomainList";
import { OnsiteList } from "@/features/onsite/OnsiteList";
import { NewOnsiteDialog } from "@/features/onsite/NewOnsiteDialog";
import type { OnsiteTouchpoint } from "@/features/onsite/model";
import { AddDomainDialog } from "@/features/domains/AddDomainDialog";
import { DeleteDomainDialog } from "@/features/domains/DomainActions";
import {
  folderMissing,
  kindOptions,
  PERMISSION_LABEL,
  SCOPE_OPTIONS,
  SCOPE_TITLE,
  TRASHABLE,
  TRASH_DAYS,
  appendPage,
  browsing,
  canTransfer,
  canEditItem,
  canManage,
  daysUntilPurge,
  deleteCopy,
  folderOptionsPath,
  LIBRARY_SORTS,
  type LibrarySort,
  moveTargetOptions,
  pushRecentFolder,
  recentFolderIds,
  ROOT_TARGET,
  type FolderOption,
  itemMetaLine,
  rememberFolder,
  listPath,
  noTransferCandidatesReason,
  openRoute,
  purgeCountdown,
  publicLinksEnabled,
  transferCandidates,
  type LibraryItem,
  type LibraryPage,
  type LibraryKindFilter,
  type LibraryScope,
  trashWithoutConfirm,
  FOLDERABLE,
  followsParentAccess,
  withLocalNames,
} from "./library";
import { AssetTypeIcon } from "./assetIcon";
import { t } from "@/lib/i18n";
import { assetDisplayName } from "@/features/connections/skills/builtin";

/** 追加下一页的状态：idle 可以继续加载；error 显示原因和重试，已加载的内容保留 */
type Append = { status: "idle" } | { status: "loading" } | { status: "error"; message: string };
type Listing =
  | { status: "loading" }
  | { status: "error"; message: string }
  /** 要打开的目录不存在（或进了回收站、没有分享给你） */
  | { status: "missing" }
  | { status: "ready"; items: LibraryItem[]; ancestors: { id: string; name: string }[]; nextCursor: string | null; append: Append; total: number | null };
type RowAction = "rename" | "share" | "delete" | "move" | "transfer" | "code";
type Pending =
  | { type: RowAction; item: LibraryItem }
  | { type: "folder" }
  | { type: "empty-trash"; before: number; count: number | null }
  // Ptengine 档案下还有域名（409 profile_has_domains）：列出域名、处理完接着移到回收站
  | { type: "profile-domains"; item: LibraryItem; block: ProfileDomainsBlock }
  | null;
type Person = { id: string; name: string; email: string; role: string };

/**
 * 资产库 #/assets（docs/superpowers/specs/2026-10-07-asset-model-design.md §4）：所有类型的资产在一处——
 * 目录（可嵌套）、页面、文件、应用、存下来的消息、应用数据表、会话、Agent、技能。
 * 按「全部 / 我的 / 共享给我 / 回收站」和类型筛选、搜索；改名、移动、分享、删除、恢复都在每行的 ⋯ 菜单里。
 */
export function AssetsPage({
  data,
  folderId,
  initialQuery,
  initialKind,
  initialProfile,
  refresh,
}: {
  data: Bootstrap;
  folderId?: string;
  /** ⌘K「查看全部资产」带过来的搜索词 */ initialQuery?: string;
  /** #/assets?kind=domain：打开就是域名列表；kind=onsite_message：站内触达列表 */ initialKind?: "domain" | "onsite_message";
  /** 站内触达列表打开时选中的档案（档案详情「在资产库查看」） */ initialProfile?: string;
  refresh: () => Promise<void>;
}) {
  const [scope, setScope] = useState<LibraryScope>("all");
  const [kind, setKind] = useState<LibraryKindFilter>(initialKind ?? "all");
  const [sort, setSort] = useState<LibrarySort>("updated");
  const [query, setQuery] = useState(initialQuery ?? "");
  const [q, setQ] = useState(initialQuery ?? "");
  const [listing, setListing] = useState<Listing>({ status: "loading" });
  const [pending, setPending] = useState<Pending>(null);
  // 代码标签设置的对象（同一个文件夹时引用不变：对话框按 id 换内容，不因为别的重渲染重新加载）
  const codeItem = pending?.type === "code" ? pending.item : null;
  const codeFolder = useMemo(() => (codeItem ? { id: codeItem.id, name: codeItem.name } : null), [codeItem]);
  const [newSpec, setNewSpec] = useState(false);
  const [importPt, setImportPt] = useState(false);
  const [addDomain, setAddDomain] = useState(false);
  // 「域名」类型（docs/superpowers/specs/2026-11-22-domains.md §7 A）：选中时列表换成域名专用列（按档案分组、状态、下一步）；
  // 平台没配齐自定义域名时整个类型不出现。回收站、我的、共享给我、目录里仍用通用列表
  const domainView = kind === "domain" && scope === "all" && !folderId;
  const domains = useDomainList(domainView);
  // 「站内触达」类型（计划 2026-11-22-ptengine-native Task 30，设计 §9.4）：选中时换成专用列（形式与文案、人群、投放在、近 7 天、状态）；
  // 回收站、我的、共享给我、目录里仍用通用列表
  const onsiteView = kind === "onsite_message" && scope === "all" && !folderId;
  const [newOnsite, setNewOnsite] = useState<OnsiteTouchpoint | null>(null);
  useEffect(() => {
    if (kind === "domain" && domains.data && !domains.enabled) setKind("all");
  }, [kind, domains.data, domains.enabled]);
  const canWrite = canEditRole(data.workspace.role);
  const agentNames = new Map(data.resources.filter((r) => r.kind === "agent").map((r) => [r.id, r.name]));
  const agentName = (id: string) => agentNames.get(id);
  // 成员列表（判断「转移所有权」有没有可以接收的人，日文评审 #18）：只取一次，失败时不禁用（对话框里会再说明）
  const [people, setPeople] = useState<Person[] | null>(null);
  useEffect(() => {
    if (!canWrite) return;
    api<Person[]>("/workspace/people").then(setPeople, () => setPeople(null));
  }, [canWrite]);

  // 搜索词停顿 250ms 再请求
  useEffect(() => {
    const timer = setTimeout(() => setQ(query), 250);
    return () => clearTimeout(timer);
  }, [query]);

  // 只采用最后一次请求的结果：慢的旧请求（换了筛选、搜索词）回来时不能盖掉新的列表。
  // 第一页让序号 +1；追加下一页沿用当前序号——期间换了目录 / 筛选（序号变了）就丢掉这页
  const seq = useRef(0);
  const load = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const r = await api<LibraryPage>(listPath({ folderId, scope, kind, q, sort }));
      if (mine === seq.current) setListing({ status: "ready", items: withLocalNames(r.items), ancestors: r.ancestors ?? [], nextCursor: r.nextCursor, append: { status: "idle" }, total: r.total ?? null });
    } catch (e) {
      if (mine === seq.current) setListing(folderMissing(e, { folderId, scope, q }) ? { status: "missing" } : { status: "error", message: (e as Error).message });
    }
  }, [folderId, scope, kind, q, sort]);
  const cursor = listing.status === "ready" ? listing.nextCursor : null;
  const appendStatus = listing.status === "ready" ? listing.append.status : "idle";
  const loadMore = useCallback(async () => {
    if (!cursor || appendStatus === "loading") return;
    const mine = seq.current;
    const setAppend = (append: Append) => setListing((l) => (l.status === "ready" ? { ...l, append } : l));
    setAppend({ status: "loading" });
    try {
      const r = await api<LibraryPage>(listPath({ folderId, scope, kind, q, cursor, sort }));
      if (mine !== seq.current) return;
      setListing((l) => (l.status === "ready" && l.nextCursor === cursor ? { ...l, items: appendPage(l.items, withLocalNames(r.items)), nextCursor: r.nextCursor, append: { status: "idle" } } : l));
    } catch (e) {
      if (mine === seq.current) setAppend({ status: "error", message: (e as Error).message });
    }
  }, [cursor, appendStatus, folderId, scope, kind, q, sort]);
  /** 改动之后：列表重取，全局数据（侧栏会话、资源）也刷新 */
  const reload = useCallback(async () => {
    await load();
    await refresh().catch(() => {});
  }, [load, refresh]);
  useEffect(() => {
    // 域名列表、站内触达列表自己取数，不再请求通用列表
    if (domainView || onsiteView) return;
    setListing({ status: "loading" });
    void load();
  }, [load, domainView, onsiteView]);

  const inFolder = browsing({ scope, q });
  const trash = scope === "trash";
  // 能恢复的单个资产：直接移到回收站，提示里带「撤销」，不再弹确认
  const trashNow = async (item: LibraryItem) => {
    try {
      await trashItem(item);
    } catch (e) {
      const block = item.kind === "ptengine_profile" ? profileDomainsBlock(e, { id: item.id, name: item.name }) : null;
      if (block) setPending({ type: "profile-domains", item, block });
      else toast.error(t("删除失败：{error}", { error: (e as Error).message }));
    }
  };
  const trashItem = async (item: LibraryItem) => {
    await del(`/assets/${item.id}`);
    toastTrashed(item, reload);
    await reload();
  };
  const restore = async (item: LibraryItem) => {
    try {
      await post(`/assets/${item.id}/restore`);
      toast.success(t("已恢复"), { description: <span className="line-clamp-1 break-all">{item.name}</span> });
      await reload();
    } catch (e) {
      toast.error(t("恢复失败：{error}", { error: (e as Error).message }));
    }
  };

  // 滚到底自动加载下一页：哨兵进入滚动容器的可见区就加载。每次游标变化重新观察——
  // 加载完一页后哨兵仍在可见区（列表不够长）时会马上再触发一次。出错后不自动重试，等用户点「重试」
  const scroller = useRef<HTMLDivElement>(null);
  const sentinel = useRef<HTMLLIElement>(null);
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !cursor || appendStatus !== "idle" || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && void loadMore(), { root: scroller.current, rootMargin: "200px" });
    io.observe(el);
    return () => io.disconnect();
  }, [cursor, appendStatus, loadMore]);

  const items = listing.status === "ready" ? listing.items : [];
  const listRef = useRef<HTMLUListElement>(null);
  // 表头高度算进滚动容器的 scroll-padding：Tab 到某一行时它停在表头下面
  const stickyHead = useStickyBelow<HTMLDivElement>();
  const virtual = useVirtualRows(scroller, listRef, items.length);
  const me = { userId: data.user.id, role: data.workspace.role };
  return (
    // overflow-anchor: none —— 屏外行换成占位后，浏览器的滚动锚定会把视口挪向列表末尾、连锁触发加载下一页
    <div ref={scroller} className="flex min-h-0 flex-1 flex-col overflow-y-auto [overflow-anchor:none]">
      <PageHeader
        title={SCOPE_TITLE[scope]}
        notice={
          trash ? (
            <p role="note" className="m-0 rounded-md bg-surface-2 px-3 py-2 text-ui text-ink-2">
              {t("回收站里的内容在移入 {n} 天后自动彻底删除。", { n: TRASH_DAYS })}
            </p>
          ) : undefined
        }
        description={scope === "all" ? t("团队的资产都在这里，可以用目录整理、分享给成员。页面外链、Figma、AI 生成自动存下的图片在「图片」里看。") : undefined}
        actions={
          <>
            <SearchInput value={query} onChange={setQuery} placeholder={domainView ? t("搜索域名或档案") : onsiteView ? t("搜索文案、人群或页面") : t("搜索资产")} className={domainView || onsiteView ? "w-64" : "w-56"} />
            {/* 资产库的「图片」视图（设计 2026-11-19 §3）：网格、来源筛选、按引用分组、整体替换 */}
            <Button variant="secondary" asChild>
              <a href={toHash({ name: "images" })} data-assets-images>
                <Images />
                {t("图片")}
              </a>
            </Button>
            {trash && items.some(canManage) && (
              <Button variant="secondary" onClick={() => {
                  // 范围定在打开确认框这一刻：之后才进回收站的不会被一起删掉；先显示「全部」，数量取回后再写明
                  const before = Date.now();
                  setPending({ type: "empty-trash", before, count: null });
                  void api<{ count: number }>(`/assets/trash/count?before=${before}`)
                    .then((r) => setPending((p) => (p?.type === "empty-trash" && p.before === before ? { ...p, count: r.count } : p)))
                    .catch(() => undefined);
                }}>
                <Trash2 />
                {t("清空回收站")}
              </Button>
            )}
            {domainView && canWrite && (
              <Button
                onClick={() => setAddDomain(true)}
                disabled={!!domains.data && domains.data.used >= domains.data.limit}
                title={domains.data && domains.data.used >= domains.data.limit ? t("已有 {used} 个域名，达到工作空间上限（{limit} 个）。删掉不用的域名后再添加。", { used: domains.data.used, limit: domains.data.limit }) : undefined}
                data-domains-add
              >
                <Plus />
                {t("添加域名")}
              </Button>
            )}
            {onsiteView && canWrite && (
              <Button onClick={() => setNewOnsite({ from: "library" })} data-onsite-new-button>
                <Plus />
                {t("新建站内触达")}
              </Button>
            )}
            {canWrite && inFolder && listing.status !== "missing" && (
              // 「新建」菜单：目录、设计规范（设计 2026-11-19 §4：设计规范的入口在资产库，不另加导航）、档案（§15：新建档案目前只能从 Ptengine 导入）
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="secondary" data-assets-new>
                    <Plus />
                    {t("新建")}
                    <ChevronDown className="size-3.5 text-ink-3" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="min-w-48">
                  <DropdownMenuItem onSelect={() => setPending({ type: "folder" })} data-assets-new-folder>
                    <FolderPlus />
                    {t("目录")}
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => setNewSpec(true)} data-assets-new-design-spec>
                    <Palette />
                    {t("设计规范…")}
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => setImportPt(true)} data-assets-new-ptengine>
                    <Radar />
                    {t("导入 Ptengine 档案…")}
                  </DropdownMenuItem>
                  {/* 域名不按目录建（添加后在根目录）：浏览目录时不出这一项 */}
                  {domains.enabled && !folderId && (
                    <DropdownMenuItem onSelect={() => setAddDomain(true)} data-assets-new-domain>
                      <Earth />
                      {t("域名…")}
                    </DropdownMenuItem>
                  )}
                  {/* 站内触达建在根目录（与域名一样不按目录建）：浏览目录时不出这一项 */}
                  {!folderId && (
                    <DropdownMenuItem onSelect={() => setNewOnsite({ from: "library" })} data-assets-new-onsite>
                      <Megaphone />
                      {t("站内触达…")}
                    </DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </>
        }
      >
        <FilterRow>
          <FilterChips aria-label={t("范围")} value={scope} onChange={setScope} options={SCOPE_OPTIONS} />
          <span aria-hidden className="h-4 w-px bg-divider" />
          <Select value={kind} onValueChange={(v) => setKind(v as LibraryKindFilter)}>
            <SelectTrigger size="sm" className="w-auto max-w-80" aria-label={t("类型")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {kindOptions({ folderId, scope, q, domains: domains.enabled }).map((o) => (
                <SelectItem key={o.value} value={o.value}>
                  {o.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {/* 域名列表按档案分组、组内按主机名排，不用通用的排序 */}
          {!domainView && !onsiteView && <Select value={sort} onValueChange={(v) => setSort(v as LibrarySort)}>
            <SelectTrigger size="sm" className="w-auto max-w-80" aria-label={t("排序")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {LIBRARY_SORTS.map((o) => (
                <SelectItem key={o.value} value={o.value}>
                  {t("排序：{by}", { by: o.label })}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>}
        </FilterRow>
        {inFolder && listing.status === "ready" && (
          <nav aria-label={t("当前位置")} className="flex flex-wrap items-center gap-1 text-ui text-ink-3">
            <a href={toHash({ name: "assets" })} className="relative hit-area text-ink-2 no-underline hover:text-ink">
              {t("全部资产")}
            </a>
            {listing.ancestors.map((a) => (
              <span key={a.id} className="flex items-center gap-1">
                <ChevronRight aria-hidden className="size-3.5" />
                <a href={toHash({ name: "assets", folderId: a.id })} className="relative hit-area text-ink-2 no-underline hover:text-ink">
                  {a.name}
                </a>
              </span>
            ))}
          </nav>
        )}
      </PageHeader>

      {domainView ? (
        <DomainList domains={domains} query={q} onClearQuery={() => setQuery("")} canWrite={canWrite} onAdd={() => setAddDomain(true)} />
      ) : onsiteView ? (
        <OnsiteList query={q} onClearQuery={() => setQuery("")} canWrite={canWrite} me={data.user.id} initialProfile={initialProfile} onNew={setNewOnsite} />
      ) : listing.status === "loading" ? (
        <p className="mx-4 md:mx-8 my-4 text-ui text-ink-3">{t("正在加载…")}</p>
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
      ) : listing.status === "missing" ? (
        <EmptyState
          className="flex-none"
          icon={Folder}
          title={t("找不到这个目录")}
          description={t("它可能已被删除，或者没有分享给你。")}
          action={
            <Button variant="secondary" onClick={() => go({ name: "assets" })}>
              {t("返回资产库")}
            </Button>
          }
        />
      ) : items.length === 0 ? (
        <EmptyState
          className="flex-none"
          icon={FileCode}
          title={emptyTitle(scope, q, !!folderId)}
          description={emptyDescription(scope, q)}
          action={
            q ? (
              <Button variant="secondary" size="sm" onClick={() => setQuery("")}>
                {t("清空搜索")}
              </Button>
            ) : kind === "design_spec" && canWrite ? (
              <Button variant="secondary" size="sm" onClick={() => setNewSpec(true)}>
                <Palette />
                {t("新建设计规范")}
              </Button>
            ) : kind === "ptengine_profile" && canWrite ? (
              <Button variant="secondary" size="sm" onClick={() => setImportPt(true)}>
                <Radar />
                {t("导入 Ptengine 档案")}
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="mx-4 md:mx-8 mt-1 mb-8 rounded-lg border border-border-soft bg-surface">
          {/* 表头（日文评审 #24）：滚动时贴在顶部；顺序由服务端决定（目录在前、其余按更新时间倒序） */}
          <div ref={stickyHead} aria-hidden className="sticky top-(--page-header-h) z-10 flex items-center gap-3 rounded-t-lg border-b border-divider bg-surface px-4 py-2 text-caption font-medium text-ink-3">
            <span className="w-4 shrink-0" />
            <span className="min-w-0 flex-1">{t("名称")}</span>
            <span className="hidden w-28 shrink-0 min-[1100px]:block">{t("所有者")}</span>
            <span className="hidden w-44 shrink-0 min-[1100px]:block">{t("column::分享")}</span>
            <span className="hidden w-20 shrink-0 min-[1100px]:block">{t("我的权限")}</span>
            <span className="w-36 shrink-0 text-right">{trash ? t("彻底删除倒计时") : t("更新时间")}</span>
            <span className={trash ? "w-40 shrink-0" : "w-8 shrink-0"} />
          </div>
        <ul ref={listRef} aria-label={t("资产")} className="m-0 flex list-none flex-col p-0">
          {/* 滚了很多页之后只渲染可视区附近的行，屏外的换成等高占位（规模化审查 S-40，src/lib/virtualRows.ts） */}
          {virtual.segments.map((seg, si) =>
            "gap" in seg ? (
              <li key={`gap-${si}`} aria-hidden style={{ height: seg.gap * virtual.rowHeight }} />
            ) : (
              items.slice(seg.from, seg.to).map((item, k) => {
            const index = seg.from + k;
            const trashed = !!item.deletedAt;
            const days = trashed ? daysUntilPurge(item) : null;
            const time = trashed ? item.deletedAt! : item.updatedAt;
            const noCandidates = !!people && transferCandidates(people, item.ownerId).length === 0;
            return (
              <li key={item.id} data-row {...virtual.focusProps(index)} className="flex items-center gap-3 border-b border-divider px-4 py-2.5 last:border-b-0">
                {/* 类型图标（assetIcon.ts）：文件按 MIME / 扩展名细分；Agent 也用类型图标，不放它的头像（design-lint 规则 15） */}
                <AssetTypeIcon item={item} />
                <span className="flex min-w-0 flex-1 flex-col">
                  {trashed ? (
                    <span className="truncate text-ui font-medium text-ink-2" title={item.name}>
                      {assetDisplayName(item)}
                    </span>
                  ) : (
                    <a href={toHash(openRoute(item))} className="relative hit-area flex min-w-0 text-ui font-medium text-ink no-underline hover:underline" title={item.name}>
                      <span className="min-w-0 truncate">{assetDisplayName(item)}</span>
                    </a>
                  )}
                  <span className="truncate text-caption text-ink-3">
                    {itemMetaLine(item, agentName)}
                  </span>
                </span>
                <span className="hidden w-28 shrink-0 truncate text-caption text-ink-3 min-[1100px]:block">{item.ownerName || "—"}</span>
                <ExposureLabel item={item} className="hidden w-44 shrink-0 text-caption text-ink-3 min-[1100px]:inline-flex" />
                <span className="hidden w-20 shrink-0 truncate text-caption text-ink-3 min-[1100px]:block" title={t("我的权限：{permission}", { permission: PERMISSION_LABEL[item.permission] })}>
                  {PERMISSION_LABEL[item.permission]}
                </span>
                {trashed && days != null ? (
                  <span className="w-36 shrink-0 text-right text-caption whitespace-nowrap text-ink-3" title={t("移到回收站：{time}", { time: formatFullTime(time) })}>
                    {purgeCountdown(days)}
                  </span>
                ) : (
                  <span className="w-36 shrink-0 text-right text-caption whitespace-nowrap text-ink-3 tabular-nums" title={formatFullTime(time)}>
                    {formatListTime(time)}
                  </span>
                )}
                {trashed ? (
                  <TrashActions item={item} onRestore={() => void restore(item)} onPurge={() => setPending({ type: "delete", item })} />
                ) : (
                  <RowMenu
                    item={item}
                    codeTags={canWrite && item.kind === "folder"}
                    transferable={canWrite && canTransfer(item, me)}
                    transferBlocked={noCandidates ? noTransferCandidatesReason() : null}
                    onPick={(type) => (type === "delete" && trashWithoutConfirm(item) && item.kind !== "domain" ? void trashNow(item) : setPending({ type, item }))}
                  />
                )}
              </li>
            );
              })
            ),
          )}
          {listing.status === "ready" && listing.nextCursor && (
            <li ref={sentinel} className="flex items-center justify-center gap-2 px-4 py-2.5 text-caption text-ink-3">
              {listing.append.status === "loading" ? (
                <>
                  <Spinner label={t("正在加载更多…")} className="size-3.5" />
                  {t("正在加载更多…")}
                </>
              ) : listing.append.status === "error" ? (
                <span role="alert" className="flex items-center gap-2 text-err-fg">
                  {t("加载更多失败：{error}", { error: listing.append.message })}
                  <Button variant="link" size="sm" onClick={() => void loadMore()}>
                    {t("重试")}
                  </Button>
                </span>
              ) : (
                <Button variant="ghost" size="sm" onClick={() => void loadMore()}>
                  {t("加载更多")}
                </Button>
              )}
            </li>
          )}
        </ul>
        {/* 分页说明：符合当前筛选、你看得到的总数，已经显示了多少（滚到底自动加载下一页） */}
        {listing.status === "ready" && listing.total !== null && listing.items.length > 0 && (
          <p className="m-0 px-1 pt-2 text-right text-caption tabular-nums text-ink-3">
            {listing.nextCursor ? t("已显示 {shown} / 共 {total} 项", { shown: listing.items.length, total: listing.total }) : t("共 {total} 项", { total: listing.total })}
          </p>
        )}
        </div>
      )}

      <NewOnsiteDialog open={!!newOnsite} from={newOnsite ?? { from: "library" }} onClose={() => setNewOnsite(null)} onImportProfile={() => setImportPt(true)} />
      <AddDomainDialog
        open={addDomain}
        onClose={() => setAddDomain(false)}
        onAdded={() => {
          void domains.reload();
          if (!domainView) void load();
        }}
        onChanged={() => void domains.reload()}
      />
      <PtengineLoginDialog open={importPt} mode={{ kind: "import", parentId: folderId ?? null }} onClose={() => setImportPt(false)} onDone={(r) => (r?.imported.length ? void load() : undefined)} />
      <NewDesignSpecDialog open={newSpec} onClose={() => setNewSpec(false)} parentId={folderId ?? null} onCreated={(r) => (setNewSpec(false), go({ name: "asset", assetId: r.id }))} />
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
      <FolderCodeDialog folder={codeFolder} onClose={(changed) => (setPending(null), changed && void reload())} />
      {pending?.type === "move" && <MoveDialog item={pending.item} onClose={() => setPending(null)} onMoved={reload} />}
      {pending?.type === "share" && (
        <ShareDialog
          assetId={pending.item.id}
          name={pending.item.name}
          kind={pending.item.kind}
          publicLinksEnabled={publicLinksEnabled(data.settings)} isWorkspaceOwner={data.workspace.role === "owner"}
          onClose={() => setPending(null)}
          onSaved={() => void reload()}
        />
      )}
      {pending?.type === "transfer" && <TransferDialog asset={pending.item} actorIsOwner={pending.item.ownerId === data.user.id} workspaceOwner={data.workspace.role === "owner"} onClose={() => setPending(null)} onDone={reload} />}
      {pending?.type === "delete" && pending.item.kind === "domain" && !pending.item.deletedAt && (
        // 域名删除先看上面有没有已发布页面（列出页面、全部下线后删除）与「同时从档案移除」
        <DeleteDomainDialog domainId={pending.item.id} onClose={() => setPending(null)} onDone={reload} />
      )}
      {pending?.type === "delete" &&
        !(pending.item.kind === "domain" && !pending.item.deletedAt) &&
        (() => {
          const item = pending.item;
          const copy = deleteCopy(item);
          const toTrash = TRASHABLE.includes(item.kind) && !item.deletedAt;
          return (
            <ConfirmDialog
              open
              onClose={() => setPending(null)}
              title={copy.title}
              description={
                <>
                  <NameChip name={item.name} />
                  {copy.description}
                </>
              }
              confirmLabel={copy.confirmLabel}
              errorPrefix={t("删除失败：")}
              successMessage={toTrash ? undefined : t("已删除")}
              onConfirm={async () => {
                await del(`/assets/${item.id}${item.deletedAt ? "?purge=1" : ""}`);
                // 移到回收站：提示带「撤销」（8 秒）
                if (toTrash) toastTrashed(item, reload);
                await reload();
              }}
            />
          );
        })()}
      {pending?.type === "profile-domains" && (
        <ProfileTrashDialog block={pending.block} canWrite={canWrite} onClose={() => setPending(null)} onTrash={() => trashItem(pending.item)} />
      )}
      {pending?.type === "empty-trash" && (
        <ConfirmDialog
          open
          onClose={() => setPending(null)}
          title={t("清空回收站？")}
          description={
            pending.count == null
              ? t("回收站里你放进去的内容会全部彻底删除，无法恢复。")
              : t("回收站里你放进去的 {n} 项会彻底删除，无法恢复。别人放进回收站的内容不受影响。", { n: pending.count })
          }
          confirmLabel={t("彻底删除")}
          errorPrefix={t("清空回收站失败：")}
          onConfirm={async () => {
            const r = (await del(`/assets/trash?before=${pending.before}`)) as { purged: number; skipped: number };
            if (r.skipped) toast.warning(t("已彻底删除 {n} 项，{m} 项没能删除，请稍后重试。", { n: r.purged, m: r.skipped }));
            else toast.success(t("已清空回收站"));
            await reload();
          }}
        />
      )}
    </div>
  );
}

const emptyTitle = (scope: LibraryScope, q: string, inFolder: boolean) =>
  q.trim()
    ? t("没有匹配「{q}」的资产", { q: q.trim() })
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
      ? t("删除的内容会在这里保留 30 天。")
      : scope === "all"
        ? t("让 Agent 产出页面、保存文件或发布应用，或者把会话里的一条回复存到资产库，就会出现在这里。")
        : undefined;

/** 回收站里的一行：「恢复」「彻底删除」直接放在行内（日文评审 #14） */
function TrashActions({ item, onRestore, onPurge }: { item: LibraryItem; onRestore: () => void; onPurge: () => void }) {
  if (!canManage(item)) return <span className="w-40 shrink-0" />;
  return (
    <span className="flex w-40 shrink-0 items-center justify-end gap-1">
      <Button variant="ghost" size="sm" className="whitespace-nowrap" onClick={onRestore} aria-label={t("恢复 {name}", { name: item.name })}>
        {t("恢复")}
      </Button>
      <Button variant="ghost" size="sm" className="whitespace-nowrap text-err-fg" onClick={onPurge} aria-label={t("彻底删除 {name}", { name: item.name })}>
        {t("彻底删除")}
      </Button>
    </span>
  );
}

function RowMenu({ item, codeTags, transferable, transferBlocked, onPick }: { item: LibraryItem; codeTags: boolean; transferable: boolean; transferBlocked: string | null; onPick: (t: RowAction) => void }) {
  const manage = canManage(item);
  const edit = canEditItem(item);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" aria-label={t("{name} 的操作", { name: item.name })}>
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[200px]">
        <DropdownMenuItem onSelect={() => go(openRoute(item))}>{t("打开")}</DropdownMenuItem>
        {edit && <DropdownMenuItem onSelect={() => onPick("rename")}>{t("重命名")}</DropdownMenuItem>}
        {/* 文件夹上的代码标签（GTM、自定义代码，里面所有落地页自动带上；server/landing-pages/code.ts）：对文件夹有编辑权、工作空间编辑者以上 */}
        {edit && codeTags && (
          <DropdownMenuItem onSelect={() => onPick("code")} data-folder-code-menu>
            {t("代码标签设置…")}
          </DropdownMenuItem>
        )}
        {/* 能放进目录的类型（与服务端 FOLDERABLE 一致）：模型连接、记忆、应用数据表不行 */}
        {manage && FOLDERABLE.includes(item.kind) && <DropdownMenuItem onSelect={() => onPick("move")}>{t("移动到…")}</DropdownMenuItem>}
        {/* A/B 测试的可见范围跟随落地页：不单独分享 */}
        {manage && !followsParentAccess(item.kind) && <DropdownMenuItem onSelect={() => onPick("share")}>{t("分享…")}</DropdownMenuItem>}
        {transferable &&
          (transferBlocked ? (
            // 禁用的菜单项收不到悬停：原因直接写在第二行（日文评审 #18）
            <DropdownMenuItem disabled className="flex-col items-start gap-0.5">
              {t("转移所有权…")}
              <span className="text-micro text-ink-3">{transferBlocked}</span>
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem onSelect={() => onPick("transfer")}>{t("转移所有权…")}</DropdownMenuItem>
          ))}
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

/**
 * 移动：我能编辑的目录（不含自己——服务端同样拒绝移进自己的子目录），每个第二行写路径，同名的分得清；
 * 最近移动到的排最前；搜索按名称（含拼音）与路径，在本机过滤。目录超过上限时带关键词让服务端先筛。
 */
type MoveImpact = {
  from: AssetVisibility;
  to: AssetVisibility;
  effectiveBefore: AssetVisibility;
  effectiveAfter: AssetVisibility;
  folder: { id: string; name: string; visibility: AssetVisibility } | null;
  losing: { userId: string; name: string; before: string; after: string }[];
  losingCount: number;
  narrows: boolean;
  widens: boolean;
};
/** 某人能做什么（移动影响的逐人说明） */
const LEVEL_SHORT: Record<string, string> = { none: t("不能访问"), view: t("可查看"), edit: t("可编辑"), manage: t("可管理") };
/** 「全体成员」能做什么 */
const VIS_AUDIENCE: Record<AssetVisibility, string> = { private: t("不可见（只有所有者和被授权的人）"), view: t("可查看"), edit: t("可编辑") };

function MoveDialog({ item, onClose, onMoved }: { item: LibraryItem; onClose: () => void; onMoved: () => Promise<void> }) {
  const [folders, setFolders] = useState<FolderOption[] | null>(null);
  const [more, setMore] = useState(false);
  const [query, setQuery] = useState("");
  // 只有目录超过服务端上限时才把关键词交给服务端（250ms 防抖）；否则全部在本机过滤
  const [serverQ, setServerQ] = useState("");
  const [target, setTarget] = useState<string | null>(item.parentId);
  const [busy, setBusy] = useState(false);
  // 移动后的分享：跟随目标目录（默认）/ 保持现有分享；每次选目录都让服务端算一次对权限的影响
  const [sharing, setSharing] = useState<"follow" | "keep">("follow");
  const [impact, setImpact] = useState<MoveImpact | null>(null);
  // 影响还没算出来（或算失败）时不能提交：不然会绕过收窄确认
  const [impactError, setImpactError] = useState<string | null>(null);
  const [recent] = useState(() => recentFolderIds(workspaceId));
  useEffect(() => {
    setImpact(null);
    setImpactError(null);
    if (target === item.parentId) return;
    let alive = true;
    patch<MoveImpact>(`/assets/${item.id}`, { parentId: target, sharing, dryRun: true })
      .then((r) => alive && setImpact(r))
      .catch((e) => alive && setImpactError((e as Error).message));
    return () => {
      alive = false;
    };
  }, [item.id, item.parentId, target, sharing]);
  useEffect(() => {
    if (!more) return;
    const timer = setTimeout(() => setServerQ(query), 250);
    return () => clearTimeout(timer);
  }, [query, more]);
  const seq = useRef(0);
  useEffect(() => {
    const mine = ++seq.current;
    setFolders(null);
    api<{ items: FolderOption[]; total: number; truncated: boolean }>(folderOptionsPath(serverQ))
      .then((r) => {
        if (mine !== seq.current) return;
        setFolders(r.items);
        if (!serverQ.trim()) setMore(r.truncated);
      })
      .catch((e) => {
        if (mine !== seq.current) return;
        setFolders([]);
        toast.error(t("目录加载失败：{error}", { error: (e as Error).message }));
      });
  }, [serverQ]);
  const picker = useMemo(() => moveTargetOptions(folders ?? [], { recentIds: recent, selfId: item.id }), [folders, recent, item.id]);
  const options = useMemo(() => picker.options.map((o) => ({ ...o, leading: <Folder aria-hidden className="size-4 shrink-0 text-ink-3" /> })), [picker]);
  const submit = async () => {
    setBusy(true);
    try {
      await patch(`/assets/${item.id}`, { parentId: target, sharing });
      // K-33：记住这次移入的目录，之后在会话里「存到资产库」默认放进去
      rememberFolder(workspaceId, target ? { id: target, name: folders?.find((f) => f.id === target)?.name ?? "" } : null);
      if (target) pushRecentFolder(workspaceId, target);
      toast.success(t("已移动"));
      await onMoved();
      onClose();
    } catch (e) {
      toast.error(t("移动失败：{error}", { error: (e as Error).message }));
    } finally {
      setBusy(false);
    }
  };
  const guard = useDialogGuard({ busy, dirty: false, onClose });
  return (
    <Dialog open onOpenChange={guard.onOpenChange}>
      {guard.dialog}
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>{t("移动到")}</DialogTitle>
          <DialogDescription>{t("移到目录后，目录的分享设置对它同样生效。")}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <NameChip name={item.name} className="mb-0" />
          <div className="flex min-h-0 flex-col rounded-lg border border-border-soft">
            {!folders ? (
              <p className="m-0 px-3 py-2 text-caption text-ink-3">{t("正在加载…")}</p>
            ) : (
              <ComboboxPanel
                label={t("目标目录")}
                searchable
                searchPlaceholder={t("搜索目录（名称、路径、拼音）")}
                options={options}
                groups={picker.groups}
                value={target ?? ROOT_TARGET}
                onSelect={(v) => setTarget(v === ROOT_TARGET ? null : v)}
                query={query}
                onQuery={setQuery}
                emptyText={(q) => t("没有匹配「{q}」的目录", { q })}
                listClassName="max-h-72"
              />
            )}
          </div>
          {more && <p className="m-0 text-caption text-ink-3">{t("目录很多，只列出前 {n} 个；输入名称缩小范围。", { n: folders?.length ?? 0 })}</p>}
          {target !== item.parentId && (
            <div className="flex flex-col gap-2 border-t border-divider pt-3">
              <Segmented
                aria-label={t("移动后的分享")}
                value={sharing}
                onChange={setSharing}
                options={[
                  { value: "follow", label: target ? t("跟随目录") : t("恢复默认分享") },
                  { value: "keep", label: t("保持现有分享") },
                ]}
              />
              {impactError && (
                <p role="alert" className="m-0 text-caption text-err-fg">
                  {t("不能移到这里：{error}", { error: impactError })}
                </p>
              )}
              {impact && (
                <>
                  <p className="m-0 text-caption text-ink-2">
                    {sharing === "keep"
                      ? t("保持现有分享；工作空间成员：{who}", { who: VIS_AUDIENCE[impact.effectiveAfter] })
                      : target
                        ? t("移入后跟随目录「{folder}」；工作空间成员：{who}", { folder: impact.folder?.name ?? "", who: VIS_AUDIENCE[impact.effectiveAfter] })
                        : t("移出到根目录后恢复这类资产的默认分享；工作空间成员：{who}", { who: VIS_AUDIENCE[impact.effectiveAfter] })}
                  </p>
                  {impact.narrows && (
                    <div role="alert" className="flex flex-col gap-1 rounded-md bg-warn-surface px-3 py-2 text-caption text-warn-fg">
                      {impact.effectiveAfter !== impact.effectiveBefore && (
                        <p className="m-0">{t("会收窄访问：工作空间成员从「{before}」变为「{after}」。", { before: VIS_AUDIENCE[impact.effectiveBefore], after: VIS_AUDIENCE[impact.effectiveAfter] })}</p>
                      )}
                      {impact.losingCount > 0 && (
                        <p className="m-0">
                          {t("{n} 人会失去访问或权限降低：{who}", {
                            n: impact.losingCount,
                            who: joinList(impact.losing.map((l) => t("{name}（{before} → {after}）", { name: l.name, before: LEVEL_SHORT[l.before] ?? l.before, after: LEVEL_SHORT[l.after] ?? l.after }))) + (impact.losingCount > impact.losing.length ? t("等") : ""),
                          })}
                        </p>
                      )}
                    </div>
                  )}
                  {impact.widens && (
                    <p className="m-0 rounded-md bg-info-bg px-3 py-2 text-caption text-info-fg">
                      {t("会扩大访问：工作空间成员从「{before}」变为「{after}」。", { before: VIS_AUDIENCE[impact.effectiveBefore], after: VIS_AUDIENCE[impact.effectiveAfter] })}
                    </p>
                  )}
                </>
              )}
            </div>
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" onClick={guard.requestClose} disabled={busy}>
            {t("取消")}
          </Button>
          <Button variant={impact?.narrows ? "danger" : "primary"} disabled={busy || target === item.parentId || !impact} onClick={() => void submit()}>
            {busy ? t("移动中…") : impact?.narrows ? t("移动（收窄访问）") : t("移动")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
