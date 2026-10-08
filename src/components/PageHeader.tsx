import { useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import type * as React from "react";
import { cn } from "@/lib/utils";

/** 内容比视口长出这么多以上才收紧：收紧会让内容变短，太短的页面会被夹回顶部、又展开，来回跳 */
const COMPACT_ROOM = 160;
/** 吸顶区最多占视口高度的比例；更高时退回普通页头 */
const MAX_SHARE = 0.4;
export const compactAllowed = (sc: { scrollHeight: number; clientHeight: number }) => sc.scrollHeight - sc.clientHeight > COMPACT_ROOM;

function scrollParent(el: HTMLElement | null): HTMLElement | null {
  for (let p = el?.parentElement ?? null; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY;
    if (o === "auto" || o === "scroll") return p;
  }
  return null;
}

/**
 * 吸顶页头的行为（docs/ui-patterns.md「页头与表头吸顶」）：
 * - 页头前放一个 24px 高、不占位的哨兵；哨兵滚出可见区（IntersectionObserver，不监听每次滚动）就收紧，滚回顶部恢复；
 * - 页头的实际高度写到父元素的 --page-header-h 上，表头、页签下的工具条用 top-(--page-header-h) 贴在它下面；
 *   滚动容器的 scroll-padding-top 也设成这个高度（Tab 到的行不被页头盖住）。
 */
export function useStickyHeader() {
  const header = useRef<HTMLElement>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  // 吸顶区太高（窄屏上筛选多、换了好几行）时不再吸顶：宁可随内容滚走，也不能挡住大半屏
  const [tooTall, setTooTall] = useState(false);
  useEffect(() => {
    const s = sentinel.current;
    if (!s || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([e]) => {
      if (e.isIntersecting) return setCompact(false);
      const sc = scrollParent(header.current);
      setCompact(!sc || compactAllowed(sc));
    });
    io.observe(s);
    return () => io.disconnect();
  }, []);
  useEffect(() => {
    const el = header.current;
    const host = el?.parentElement;
    if (!el || !host || typeof ResizeObserver === "undefined") return;
    // 滚动容器同时设 scroll-padding-top：键盘 Tab 到某一行、scrollIntoView 时，那一行停在页头下面而不是被它盖住
    const sc = scrollParent(el);
    const ro = new ResizeObserver(() => {
      const tall = el.offsetHeight > window.innerHeight * MAX_SHARE;
      setTooTall(tall);
      const h = tall ? 0 : el.offsetHeight;
      host.style.setProperty("--page-header-h", `${h}px`);
      // 表头这类贴在页头下面的元素把自己的高度写进 --sticky-below（useStickyBelow），一起算进 scroll-padding
      if (sc) sc.style.scrollPaddingTop = `calc(${h}px + var(--sticky-below, 0px))`;
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      host.style.removeProperty("--page-header-h");
      if (sc) sc.style.scrollPaddingTop = "";
    };
  }, []);
  return { header, sentinel, compact, sticky: !tooTall };
}

/** 哨兵：不占位（-mb-6），盖住页头最上面 24px；滚过这一段才算「滚下去了」 */
export function HeaderSentinel({ ref }: { ref: Ref<HTMLDivElement> }) {
  return <div ref={ref} aria-hidden data-slot="page-header-sentinel" className="pointer-events-none -mb-6 h-6 shrink-0" />;
}

type Props = {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  /** 页顶说明（权限说明、回收站规则）：只在完整形态显示，收紧后收起，吸顶区不被它撑高 */
  notice?: ReactNode;
  /** 筛选 / 排序行、页签、面包屑：都在吸顶区里 */
  children?: ReactNode;
  className?: string;
};

/** 页头的样子（compact 由 PageHeader 按滚动决定；单独导出给渲染测试） */
export function PageHeaderView({ title, description, actions, notice, children, className, compact, sticky = true, ref }: Props & { compact: boolean; sticky?: boolean; ref?: Ref<HTMLElement> }) {
  return (
    // 窄屏（< 768px）内边距收窄；标题区至少 15rem，放不下时操作按钮换到下一行，而不是把标题挤成竖排（日文设计评审 #26）
    <header
      ref={ref}
      data-slot="page-header"
      data-compact={compact}
      className={cn(
        "top-0 z-20 flex shrink-0 flex-col border-b bg-canvas px-4 md:px-8",
        sticky ? "sticky" : "relative",
        compact ? "gap-2 border-divider pt-2.5 pb-2.5" : "gap-3 border-transparent pt-5 pb-4 md:pt-7",
        className,
      )}
    >
      <div className={cn("flex flex-wrap gap-x-4", compact ? "items-center gap-y-2" : "items-end gap-y-3")}>
        <div className="min-w-0 flex-[1_1_15rem]">
          <h1 className={cn("m-0 font-serif font-semibold text-ink", compact ? "text-title-sm" : "text-title")}>{title}</h1>
          {description && !compact && <p className="mt-1 mb-0 text-ui text-ink-3">{description}</p>}
        </div>
        {actions && <div className="flex max-w-full min-w-0 flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {!compact && notice}
      {children}
    </header>
  );
}

/**
 * 列表页与长页面的页头：吸顶，滚动后收紧（说明收起、标题变小、下方出现分隔线），回到顶部恢复。
 * 标题、搜索、主操作（actions）与筛选 / 排序 / 页签 / 面包屑（children）始终可见。页面的滚动容器要是页头的祖先。
 */
export function PageHeader(props: Props) {
  const { header, sentinel, compact, sticky } = useStickyHeader();
  return (
    <>
      <HeaderSentinel ref={sentinel} />
      <PageHeaderView {...props} compact={compact} sticky={sticky} ref={header} />
    </>
  );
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
        "flex items-center gap-3 md:flex-wrap max-md:-mx-4 max-md:overflow-x-auto max-md:px-4 max-md:[scrollbar-width:none] max-md:*:shrink-0",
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
  const { header, sticky } = useStickyHeader();
  return (
    <header ref={header} data-slot="page-header" className={cn("top-0 z-20 shrink-0 border-b border-divider bg-canvas", sticky ? "sticky" : "relative", className)}>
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
