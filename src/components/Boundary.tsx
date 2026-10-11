import { Component, type ErrorInfo, type ReactNode } from "react";
import { AlertTriangle, CircleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { KumiLogo } from "@/components/brand/KumiLogo";
import { reportError } from "@/lib/errorReporting";
import { t } from "@/lib/i18n";

/** 兜底界面的文案（集中放） */
export const BOUNDARY_TEXT = {
  root: { title: t("Kumi 出错了"), description: t("页面遇到了意外错误，刷新后通常就能恢复。"), reload: t("刷新") },
  sidebar: { title: t("侧栏加载失败"), retry: t("重试") },
  message: t("这条消息无法显示"),
  section: { title: t("这部分内容显示不出来"), retry: t("重试") },
} as const;

type Props = {
  /** 上报时标明出错的位置 */
  source: string;
  fallback: (error: Error, reset: () => void) => ReactNode;
  /** 变了就重置（例如消息内容更新了，重新试着渲染） */
  resetKey?: string;
  children: ReactNode;
};
type State = { resetKey: string | undefined; error: Error | null };

/**
 * 通用错误边界（F3）：子树渲染出错时换成 fallback，并交给 reportError。
 * 根（main.tsx）、侧栏（Shell）、会话里的每条消息（Transcript）、页面里的一块（SectionBoundary，例如本体详情页的每个页签）各套一层，一处坏了不连累其他部分。
 */
export class Boundary extends Component<Props, State> {
  state: State = { resetKey: this.props.resetKey, error: null };

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    return props.resetKey === state.resetKey ? null : { resetKey: props.resetKey, error: null };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    reportError(error, { source: this.props.source, componentStack: info.componentStack ?? undefined });
  }

  render() {
    const { error } = this.state;
    return error ? this.props.fallback(error, () => this.setState({ error: null })) : this.props.children;
  }
}

/** 根边界的兜底：整个应用都渲染不出来时，给一个刷新按钮 */
export function RootCrash({ error }: { error: Error }) {
  return (
    <div className="flex h-dvh flex-col items-center justify-center gap-6 bg-canvas p-6">
      <KumiLogo height={24} />
      <div role="alert" className="flex w-[360px] max-w-full flex-col items-center gap-3 rounded-lg border border-border-soft bg-surface p-6 text-center">
        <AlertTriangle className="size-6 text-ink-3" aria-hidden />
        <h1 className="m-0 font-serif text-title-sm font-semibold">{BOUNDARY_TEXT.root.title}</h1>
        <p className="m-0 text-ui text-ink-3">{BOUNDARY_TEXT.root.description}</p>
        {error.message && <p className="m-0 text-caption break-all text-ink-3">{error.message}</p>}
        <Button onClick={() => window.location.reload()}>{BOUNDARY_TEXT.root.reload}</Button>
      </div>
    </div>
  );
}

export function RootErrorBoundary({ children }: { children: ReactNode }) {
  return (
    <Boundary source="root" fallback={(e) => <RootCrash error={e} />}>
      {children}
    </Boundary>
  );
}

/** 侧栏的兜底：占住侧栏的位置，主区照常可用 */
export function SidebarFallback({ onRetry }: { onRetry: () => void }) {
  return (
    <aside role="alert" className="flex h-full w-[252px] shrink-0 flex-col items-center justify-center gap-3 bg-surface-2 p-4 text-center">
      <p className="m-0 text-ui text-ink-3">{BOUNDARY_TEXT.sidebar.title}</p>
      <Button variant="secondary" size="sm" onClick={onRetry}>
        {BOUNDARY_TEXT.sidebar.retry}
      </Button>
    </aside>
  );
}

/** 一条消息渲染不出来（例如异常的 Markdown）：显示原文，会话的其余部分照常 */
export function MessageFallback({ raw }: { raw: string }) {
  return (
    <div role="alert" className="flex flex-col gap-2 rounded-md border border-border-soft bg-surface-2 px-3 py-2 text-ui text-ink-3">
      <span className="flex items-center gap-2">
        <CircleAlert className="size-4 shrink-0" aria-hidden />
        {BOUNDARY_TEXT.message}
      </span>
      <pre className="m-0 max-h-60 overflow-auto font-mono text-caption whitespace-pre-wrap break-words text-ink-2">{raw}</pre>
    </div>
  );
}

export function MessageBoundary({ raw, children }: { raw: string; children: ReactNode }) {
  return (
    <Boundary source="message" resetKey={raw} fallback={() => <MessageFallback raw={raw} />}>
      {children}
    </Boundary>
  );
}

/** 页面里的一块渲染不出来（例如本体某个页签遇到不规范的定义）：只换掉这一块，页头、页签与侧栏照常可用 */
export function SectionFallback({ error, onRetry }: { error: Error; onRetry: () => void }) {
  return (
    <div role="alert" data-section-error className="flex flex-col items-start gap-2 rounded-lg border border-border-soft bg-surface-2 px-4 py-3 text-ui text-ink-3">
      <span className="flex items-center gap-2 text-ink-2">
        <CircleAlert className="size-4 shrink-0" aria-hidden />
        {BOUNDARY_TEXT.section.title}
      </span>
      {error.message && <span className="text-caption break-all">{error.message}</span>}
      <Button variant="secondary" size="sm" onClick={onRetry}>
        {BOUNDARY_TEXT.section.retry}
      </Button>
    </div>
  );
}

/** 一块内容的错误边界；resetKey 变了（例如数据刷新了）自动重新试着渲染 */
export function SectionBoundary({ source, resetKey, children }: { source: string; resetKey?: string; children: ReactNode }) {
  return (
    <Boundary source={source} resetKey={resetKey} fallback={(e, reset) => <SectionFallback error={e} onRetry={reset} />}>
      {children}
    </Boundary>
  );
}
