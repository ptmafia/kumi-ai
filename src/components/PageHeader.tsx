import { useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import type * as React from "react";
import { cn } from "@/lib/utils";

/** 吸顶条最多占视口高度的比例；更高时（窄屏上筛选多）退回普通布局，随内容滚走 */
const MAX_SHARE = 0.4;

function scrollParent(el: HTMLElement | null): HTMLElement | null {
  for (let p = el?.parentElement ?? null; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY;
    if (o === "auto" || o === "scroll") return p;
  }
  return null;
}

/**
 * 吸顶工具条的尺寸约定（docs/ui-patterns.md「页头与表头吸顶」）：工具条从头到尾高度不变；
 * 它的高度写到父元素的 --page-header-h（表头、StickyBar 用 top-(--page-header-h) 贴在它下面），
 * 滚动容器的 scroll-padding-top = 工具条 + 贴在它下面的表头（--sticky-below），Tab 到的行不被盖住。
 */
export function useStickyToolbar() {
  const bar = useRef<HTMLElement>(null);
  const [sticky, setSticky] = useState(true);
  useEffect(() => {
    const el = bar.current;
    const host = el?.parentElement;
    if (!el || !host || typeof ResizeObserver === "undefined") return;
    const sc = scrollParent(el);
    // 页头不在滚动容器里：吸顶与小标题都不会生效。直接报错（走查把 console.error 记为失败），新页面忘了包滚动容器会被发现
    if (!sc) console.error("PageHeader: no scroll container — the page root div must be overflow-y-auto with the header as its first child (docs/ui-patterns.md)");
    const ro = new ResizeObserver(() => {
      const tall = el.offsetHeight > window.innerHeight * MAX_SHARE;
      setSticky(!tall);
      const h = tall ? 0 : el.offsetHeight;
      host.style.setProperty("--page-header-h", `${h}px`);
      if (sc) sc.style.scrollPaddingTop = `calc(${h}px + var(--sticky-below, 0px))`;
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      host.style.removeProperty("--page-header-h");
      if (sc) sc.style.scrollPaddingTop = "";
    };
  }, []);
  return { bar, sticky };
}

/**
 * 「能滚就能滚到吸顶」：页面比视口长、但长出来的不到大标题的高度时（Agent 列表 8 个 Agent、1280×800 只长出 7px），
 * 滚到底大标题还露着一截，工具条既不吸顶、小标题也不淡入，看起来像「这页没有吸顶」。这时在滚动容器底部补足留白，
 * 让大标题正好能完全滚走。本来放得下（不能滚）的页面不补，不为了吸顶凭空出现滚动条；亚像素误差（< 1px）不算能滚。
 * overflow：滚动容器原本能滚的距离；need：大标题完全滚出滚动区要滚的距离。返回要在底部补的像素。
 */
export function collapseRoom({ overflow, need }: { overflow: number; need: number }): number {
  if (overflow < 1 || overflow >= need) return 0;
  return Math.ceil(need - overflow);
}

/**
 * 把 collapseRoom 接到真实的滚动容器上：内容（数据加载完、筛选变化）或视口变了就重算，补的留白写进滚动容器的 padding-bottom。
 * 只在工具条真的吸顶时补（太高退回普通布局时没有可吸的东西）。
 */
function useCollapseRoom(title: React.RefObject<HTMLElement | null>, enabled: boolean) {
  useEffect(() => {
    const el = title.current;
    const sc = scrollParent(el);
    if (!el || !sc || !enabled || typeof ResizeObserver === "undefined") return;
    const inline = sc.style.paddingBottom;
    const base = parseFloat(getComputedStyle(sc).paddingBottom) || 0;
    let added = 0;
    let frame = 0;
    const update = () => {
      frame = 0;
      const overflow = sc.scrollHeight - sc.clientHeight - added;
      // +1：IntersectionObserver 把「刚好贴着边」也算相交，要再多滚 1px 大标题才算滚走
      const need = el.getBoundingClientRect().bottom - sc.getBoundingClientRect().top + sc.scrollTop + 1;
      const next = collapseRoom({ overflow, need });
      if (next === added) return;
      added = next;
      sc.style.paddingBottom = next ? `${base + next}px` : inline;
      // 走查用：补了多少（滚动容器原本能滚的距离 = scrollHeight - clientHeight - 这个值）
      if (next) sc.dataset.collapseRoom = String(next);
      else delete sc.dataset.collapseRoom;
    };
    // 放到下一帧：改 padding 不在 ResizeObserver 回调里同步触发新的尺寸变化
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    const ro = new ResizeObserver(schedule);
    const observeChildren = () => {
      ro.disconnect();
      ro.observe(sc);
      for (const c of Array.from(sc.children)) ro.observe(c);
      schedule();
    };
    const mo = new MutationObserver(observeChildren);
    mo.observe(sc, { childList: true });
    observeChildren();
    return () => {
      ro.disconnect();
      mo.disconnect();
      if (frame) cancelAnimationFrame(frame);
      sc.style.paddingBottom = inline;
      delete sc.dataset.collapseRoom;
    };
  }, [title, enabled]);
}

/**
 * 大标题是否已经完全滚出滚动区（IntersectionObserver，root 是滚动容器，不监听每次滚动）。
 * 工具条紧跟在大标题后面，正好在大标题完全滚出去的那一刻开始吸顶，所以不用再扣工具条的高度。
 */
function useTitleGone(title: React.RefObject<HTMLElement | null>) {
  const [gone, setGone] = useState(false);
  useEffect(() => {
    const el = title.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([e]) => setGone(!e.isIntersecting), { root: scrollParent(el) });
    io.observe(el);
    return () => io.disconnect();
  }, [title]);
  return gone;
}

type Props = {
  title: ReactNode;
  description?: ReactNode;
  /** 搜索与主操作：在吸顶工具条右侧 */
  actions?: ReactNode;
  /** 页顶说明（权限说明、回收站规则）：在大标题下面，随内容滚走 */
  notice?: ReactNode;
  /** 详情页的操作（发布、⋯）：和大标题同一行、在右侧，随内容滚走；工具条里只放页签 / 筛选（不再单独占一行） */
  titleActions?: ReactNode;
  /** 筛选 / 排序行、页签、面包屑：在吸顶工具条里 */
  children?: ReactNode;
  /** 工具条的额外类（例如页签贴底：pb-0） */
  className?: string;
  /** 设置分区用小一号的大标题 */
  size?: "page" | "section";
  /**
   * 页面内容列（docs/design-system.md「页面内容列」）：页头和正文共用的居中列有多宽。
   * wide（默认）：列表、表格、卡片网格；standard：自动化这类正文 1040 的页面（设置各分区由设置内容区统一给）；reading：阅读列。
   * 页头的父元素按它左右补白（src/styles/base.css），正文不用再自己写 max-w。
   */
  width?: PageWidth;
};

/** 页面内容列的三档（宽度在 src/styles/base.css 的 --page-col-*） */
export type PageWidth = "wide" | "standard" | "reading";

/**
 * 页头的样子（stuck 由 PageHeader 按滚动决定；单独导出给渲染测试）。两部分：
 * - 大标题区（标题、说明、notice）：普通内容，随页面滚走，不缩放、不收起；
 * - 吸顶工具条：左边一个小标题（一直占位），右边搜索与主操作，下面筛选 / 页签 / 面包屑。高度从头到尾不变；
 *   大标题完全滚到工具条后面时，小标题与下方分隔线淡入（只改透明度），回到顶部淡出。小标题看不见时 aria-hidden，读屏不重复读标题。
 */
export function PageHeaderView({
  title,
  description,
  actions,
  notice,
  titleActions,
  children,
  className,
  size = "page",
  width = "wide",
  stuck,
  sticky = true,
  titleRef,
  barRef,
}: Props & { stuck: boolean; sticky?: boolean; titleRef?: Ref<HTMLDivElement>; barRef?: Ref<HTMLElement> }) {
  const fade = "transition-opacity duration-fast ease-standard motion-reduce:transition-none";
  const heading = (
    <>
      <h1 className={cn("m-0 font-serif font-semibold text-ink", size === "page" ? "text-title" : "text-title-sm")}>{title}</h1>
      {description && <p className="mt-1 mb-0 text-ui text-ink-3">{description}</p>}
    </>
  );
  return (
    <>
      <div ref={titleRef} data-slot="page-title" data-page-width={width} className={cn("flex shrink-0 flex-col gap-3 px-4 md:px-8", size === "page" ? "pt-5 md:pt-7" : "pt-6")}>
        {titleActions ? (
          <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
            <div className="min-w-0 flex-[1_1_16rem]">{heading}</div>
            <div className="flex max-w-full min-w-0 flex-wrap items-center gap-2">{titleActions}</div>
          </div>
        ) : (
          <div className="min-w-0">{heading}</div>
        )}
        {notice}
      </div>
      {/* 窄屏（< 768px）内边距收窄；操作放不下时换到下一行（换行只取决于宽度，滚动时不变） */}
      <header
        ref={barRef}
        data-slot="page-toolbar"
        data-stuck={stuck}
        className={cn("top-0 z-20 flex shrink-0 flex-col gap-3 bg-canvas px-4 pt-3 pb-3 md:px-8", sticky ? "sticky" : "relative", className)}
      >
        {/* 详情页（titleActions）：操作在大标题行，工具条里只放页签，不再空出一行小标题 */}
        {!(titleActions && !actions) && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <span
              data-slot="page-mini-title"
              aria-hidden={!stuck || undefined}
              className={cn("min-w-0 flex-[1_1_8rem] truncate text-ui font-medium text-ink", fade, stuck ? "opacity-100" : "opacity-0")}
            >
              {title}
            </span>
            {actions && <div className="flex max-w-full min-w-0 flex-wrap items-center justify-end gap-2">{actions}</div>}
          </div>
        )}
        {children}
        <div aria-hidden data-slot="page-toolbar-divider" className={cn("pointer-events-none absolute inset-x-0 bottom-0 h-px bg-divider", fade, stuck ? "opacity-100" : "opacity-0")} />
      </header>
    </>
  );
}

/**
 * 列表页与长页面的页头：大标题随内容滚走；搜索、主操作、筛选 / 排序 / 页签 / 面包屑在吸顶工具条里，始终可见、高度不变。
 * 页面的滚动容器要是页头的祖先（页面根 div 自己 overflow-y-auto，页头是它最前面的子元素）。
 */
export function PageHeader(props: Props) {
  const title = useRef<HTMLDivElement>(null);
  const { bar, sticky } = useStickyToolbar();
  const stuck = useTitleGone(title);
  useCollapseRoom(title, sticky);
  return <PageHeaderView {...props} stuck={stuck} sticky={sticky} titleRef={title} barRef={bar} />;
}

/**
 * 页头下面的工具条（页签里的搜索与「添加」）：贴在页头下面，不随列表滚走。
 * 高度同样算进滚动容器的 scroll-padding（useStickyBelow）：Tab 到 / 定位到第一行时，它停在这条下面，不被盖住。
 */
export function StickyBar({ className, children }: { className?: string; children: ReactNode }) {
  const below = useStickyBelow<HTMLDivElement>();
  return (
    <div ref={below} data-slot="sticky-below" className={cn("sticky top-(--page-header-h) z-10 bg-canvas", className)}>
      {children}
    </div>
  );
}

/**
 * 页头里的筛选 / 排序行：宽屏按需换行；窄屏（< 768px）排成一行、横向滑动，吸顶区不被几行筛选撑高。
 * layout="grid"：筛选是几个表单控件（日期、下拉）时，窄屏改成两列网格——横向滑动里的下拉、日期框露一半或看不见，用户发现不了（稳定性 M18，操作审计）。
 */
export function FilterRow({ className, children, layout = "scroll", ...props }: React.ComponentProps<"div"> & { layout?: "scroll" | "grid" }) {
  return (
    <div
      data-layout={layout}
      className={cn(
        layout === "grid"
          ? // 窄屏两列：每个控件占满一格（子元素自己写 max-md:w-full），按钮单独占一行
            "grid grid-cols-2 gap-3 md:flex md:flex-wrap md:items-center"
          : // 窄屏横向滚动：纵向不滚（max-md:overflow-y-hidden）——里面按钮的命中区（hit-area）往上下多出几像素，不能因此多出一截纵向滚动；
            // 上下各留 6px 内边距（再用负外边距抵掉，不改布局），触屏 40px 的命中区也不被裁
            "flex items-center gap-3 md:flex-wrap max-md:-mx-4 max-md:-my-1.5 max-md:overflow-x-auto max-md:overflow-y-hidden max-md:py-1.5 max-md:scroll-fade-x max-md:px-4 max-md:[scrollbar-width:none] max-md:*:shrink-0",
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}

/**
 * 详情页那种本来就是一行的紧凑页头（评估集、评估任务）：吸顶，同样写 --page-header-h 与滚动容器的 scroll-padding；不收紧。
 * 和 PageHeader 一样落在页面内容列里（width），返回、标题和右侧操作与下面的正文对齐。
 */
export function StickyPageBar({ className, width = "wide", children }: { className?: string; /** 页面内容列，同 PageHeader 的 width */ width?: PageWidth; children: ReactNode }) {
  const { bar, sticky } = useStickyToolbar();
  return (
    <header ref={bar} data-slot="page-toolbar" data-page-width={width} className={cn("top-0 z-20 shrink-0 border-b border-divider bg-canvas", sticky ? "sticky" : "relative", className)}>
      {children}
    </header>
  );
}

/** 每个滚动容器里贴在工具条下面的元素（页签下的 StickyBar、表头）各自的高度；--sticky-below 是它们的和 */
const belowHeights = new WeakMap<HTMLElement, Map<HTMLElement, number>>();
function writeBelow(sc: HTMLElement) {
  const m = belowHeights.get(sc);
  const sum = m ? [...m.values()].reduce((a, b) => a + b, 0) : 0;
  if (sum) sc.style.setProperty("--sticky-below", `${sum}px`);
  else sc.style.removeProperty("--sticky-below");
}

/**
 * 贴在页头下面的元素（表头、StickyBar）：把自己的高度算进滚动容器的 --sticky-below，scroll-padding-top = 页头 + 它们。
 * 键盘 Tab 到某一行（浏览器把焦点元素滚进视野）时，那一行停在它们下面，不被盖住。只在真的吸顶时计入（窄屏审计表头不吸顶）。
 * 同一个滚动容器里可以有几个（连接与能力：页签下的搜索条 + 列表表头），高度相加，互不覆盖。
 */
export function useStickyBelow<T extends HTMLElement>(): (el: T | null) => void {
  // 回调 ref：表头常常是数据加载完才出现，元素挂上时再开始量
  const [el, setEl] = useState<T | null>(null);
  useEffect(() => {
    const sc = scrollParent(el);
    if (!el || !sc || typeof ResizeObserver === "undefined") return;
    const m = belowHeights.get(sc) ?? new Map<HTMLElement, number>();
    belowHeights.set(sc, m);
    const update = () => {
      m.set(el, getComputedStyle(el).position === "sticky" ? el.offsetHeight : 0);
      writeBelow(sc);
    };
    const ro = new ResizeObserver(update);
    ro.observe(el);
    window.addEventListener("resize", update);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", update);
      m.delete(el);
      writeBelow(sc);
    };
  }, [el]);
  return setEl;
}
