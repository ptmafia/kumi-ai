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
  /** 筛选 / 排序行、页签、面包屑：在吸顶工具条里 */
  children?: ReactNode;
  /** 工具条的额外类（例如页签贴底：pb-0） */
  className?: string;
  /** 设置分区用小一号的大标题 */
  size?: "page" | "section";
};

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
  children,
  className,
  size = "page",
  stuck,
  sticky = true,
  titleRef,
  barRef,
}: Props & { stuck: boolean; sticky?: boolean; titleRef?: Ref<HTMLDivElement>; barRef?: Ref<HTMLElement> }) {
  const fade = "transition-opacity duration-fast ease-standard motion-reduce:transition-none";
  return (
    <>
      <div ref={titleRef} data-slot="page-title" className={cn("flex shrink-0 flex-col gap-3 px-4 md:px-8", size === "page" ? "pt-5 md:pt-7" : "pt-6")}>
        <div className="min-w-0">
          <h1 className={cn("m-0 font-serif font-semibold text-ink", size === "page" ? "text-title" : "text-title-sm")}>{title}</h1>
          {description && <p className="mt-1 mb-0 text-ui text-ink-3">{description}</p>}
        </div>
        {notice}
      </div>
      {/* 窄屏（< 768px）内边距收窄；操作放不下时换到下一行（换行只取决于宽度，滚动时不变） */}
      <header
        ref={barRef}
        data-slot="page-toolbar"
        data-stuck={stuck}
        className={cn("top-0 z-20 flex shrink-0 flex-col gap-3 bg-canvas px-4 pt-3 pb-3 md:px-8", sticky ? "sticky" : "relative", className)}
      >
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
  return <PageHeaderView {...props} stuck={stuck} sticky={sticky} titleRef={title} barRef={bar} />;
}

/** 页头下面的工具条（页签里的搜索与「添加」）：贴在页头下面，不随列表滚走 */
export function StickyBar({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn("sticky top-(--page-header-h) z-10 bg-canvas", className)}>{children}</div>;
}

/**
 * 页头里的筛选 / 排序行：宽屏按需换行；窄屏（< 768px）排成一行、横向滑动，吸顶区不被几行筛选撑高。
 */
export function FilterRow({ className, children, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "flex items-center gap-3 md:flex-wrap max-md:-mx-4 max-md:overflow-x-auto max-md:scroll-fade-x max-md:px-4 max-md:[scrollbar-width:none] max-md:*:shrink-0",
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
 */
export function StickyPageBar({ className, children }: { className?: string; children: ReactNode }) {
  const { bar, sticky } = useStickyToolbar();
  return (
    <header ref={bar} data-slot="page-toolbar" className={cn("top-0 z-20 shrink-0 border-b border-divider bg-canvas", sticky ? "sticky" : "relative", className)}>
      {children}
    </header>
  );
}

/**
 * 贴在页头下面的表头：把自己的高度写进滚动容器的 --sticky-below，scroll-padding-top = 页头 + 表头。
 * 键盘 Tab 到某一行（浏览器把焦点元素滚进视野）时，那一行停在表头下面，不被盖住。只在真的吸顶时计入（窄屏审计表头不吸顶）。
 */
export function useStickyBelow<T extends HTMLElement>(): (el: T | null) => void {
  // 回调 ref：表头常常是数据加载完才出现，元素挂上时再开始量
  const [el, setEl] = useState<T | null>(null);
  useEffect(() => {
    const sc = scrollParent(el);
    if (!el || !sc || typeof ResizeObserver === "undefined") return;
    const update = () => sc.style.setProperty("--sticky-below", getComputedStyle(el).position === "sticky" ? `${el.offsetHeight}px` : "0px");
    const ro = new ResizeObserver(update);
    ro.observe(el);
    window.addEventListener("resize", update);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", update);
      sc.style.removeProperty("--sticky-below");
    };
  }, [el]);
  return setEl;
}
