// 旧会话页的兼容实现。M1 删除，新会话页自己管理滚动。
import * as React from "react";
import { ArrowDown } from "lucide-react";
import { cn } from "@/lib/utils";

type Ctx = {
  viewportRef: React.RefObject<HTMLDivElement | null>;
  atBottom: boolean;
  setAtBottom: (v: boolean) => void;
};
const MessageScrollerContext = React.createContext<Ctx | null>(null);

function useCtx() {
  const c = React.useContext(MessageScrollerContext);
  if (!c) throw new Error("MessageScroller 子组件必须放在 <MessageScroller> 内");
  return c;
}

export function useMessageScroller() {
  const c = useCtx();
  return {
    viewportRef: c.viewportRef,
    atBottom: c.atBottom,
    scrollToBottom: () => {
      const el = c.viewportRef.current;
      if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    },
  };
}

export function MessageScroller({ className, children, ...props }: React.ComponentProps<"div">) {
  const viewportRef = React.useRef<HTMLDivElement | null>(null);
  const [atBottom, setAtBottom] = React.useState(true);
  return (
    <MessageScrollerContext.Provider value={{ viewportRef, atBottom, setAtBottom }}>
      <div data-slot="message-scroller" className={cn("relative flex min-h-0 flex-col", className)} {...props}>
        {children}
      </div>
    </MessageScrollerContext.Provider>
  );
}

export function MessageScrollerViewport({ className, ...props }: React.ComponentProps<"div">) {
  const c = useCtx();
  return (
    <div
      ref={c.viewportRef}
      data-slot="message-scroller-viewport"
      onScroll={(e) => {
        const el = e.currentTarget;
        c.setAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight <= 64);
      }}
      className={cn("min-h-0 flex-1 overflow-y-auto", className)}
      {...props}
    />
  );
}

// 间距 32px 与原 PT 实现一致：style.css 里"相邻工具卡收到 8px"的 -24px 负外边距按 32px 算。
export function MessageScrollerContent({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="message-scroller-content" className={cn("flex flex-col gap-8", className)} {...props} />;
}

export function MessageScrollerItem(props: React.ComponentProps<"div">) {
  return <div data-slot="message-scroller-item" {...props} />;
}

export function MessageScrollerButton({ className, label = "回到底部", ...props }: React.ComponentProps<"button"> & { label?: string }) {
  const s = useMessageScroller();
  if (s.atBottom) return null;
  return (
    <button
      type="button"
      aria-label={label}
      onClick={s.scrollToBottom}
      className={cn("absolute bottom-3 left-1/2 inline-flex size-8 -translate-x-1/2 items-center justify-center rounded-full border border-border-soft bg-surface text-ink-2 shadow-pop hover:bg-hover", className)}
      {...props}
    >
      <ArrowDown className="size-4" />
    </button>
  );
}
