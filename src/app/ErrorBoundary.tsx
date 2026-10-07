import { Component, type ErrorInfo, type ReactNode } from "react";
import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/EmptyState";
import { reportError } from "@/lib/errorReporting";
import { t } from "@/lib/i18n";

type Props = { resetKey: string; children: ReactNode };
type State = { resetKey: string; error: Error | null };

/**
 * 页面级错误边界：一个页面渲染出错时只换掉主区，侧栏照常可用。
 * resetKey 传当前路由的 hash，切换路由时自动重置。这里不用 key：key 会让同一个旧会话页
 * 在每次切换会话时整个重新挂载，丢掉会话栏的搜索词、「已归档」切换和输入框草稿。
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { resetKey: this.props.resetKey, error: null };

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    return props.resetKey === state.resetKey ? null : { resetKey: props.resetKey, error: null };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    reportError(error, { source: "page", route: this.props.resetKey, componentStack: info.componentStack ?? undefined });
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <EmptyState
        icon={AlertTriangle}
        title={t("页面出错了")}
        description={error.message || t("未知错误")}
        action={
          <Button variant="secondary" onClick={() => this.setState({ error: null })}>
            {t("重试")}
          </Button>
        }
      />
    );
  }
}
