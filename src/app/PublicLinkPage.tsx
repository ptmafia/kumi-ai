import { useEffect, useState } from "react";
import { Download, FileText, Link2Off } from "lucide-react";
import { formatBytes } from "../../shared/attachments";
import { AssetFrame } from "@/components/AssetFrame";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { MarkdownBody } from "@/features/conversation/Messages";
import { LocaleSwitcher } from "@/features/auth/LocaleSwitcher";
import { formatTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import { BrandMark } from "./Brand";

export type PublicLink = {
  name: string;
  kind: "page" | "file" | "message";
  description: string;
  updatedAt: number;
  content: string;
  file: { fileName: string; mimeType: string; size: number } | null;
  /** 页脚上下文：哪个工作空间、谁分享的、何时失效（null = 长期有效）。旧服务端没有这几个字段 */
  workspaceName?: string;
  sharedBy?: string;
  expiresAt?: number | null;
};

type State = { status: "loading" } | { status: "ready"; link: PublicLink } | { status: "error"; title: string; description: string; retry: boolean };

export const publicLinkPath = (token: string) => `/api/public/links/${encodeURIComponent(token)}`;

/** 打不开时的说法：404 = 无效 / 过期 / 撤销 / 关闭了公开链接（服务端不区分）；429 = 限流；其余可重试 */
export function publicLinkError(status: number | undefined): { title: string; description: string; retry: boolean } {
  if (status === 404)
    return { title: t("链接无效或已失效"), description: t("链接可能已被撤销、已过期，或者分享者所在的工作空间关闭了公开链接。请联系分享给你的人，请对方重新发一个链接。"), retry: false };
  if (status === 429) return { title: t("访问太频繁，请稍后再试"), description: t("短时间内打开的次数太多，过一会儿再刷新页面。"), retry: true };
  return { title: t("暂时打不开这个链接"), description: t("网络连接失败或服务暂时不可用。"), retry: true };
}

/**
 * 公开分享链接 #/s/:token（spec §9.1）：任何人无需登录、只读打开。这个页面不经过登录与 bootstrap（App.tsx 在最前面分流），
 * 只调公开接口，并且直接用 fetch——不走带 401 重新登录、工作空间头的接口层。
 * 页面经 AssetFrame 沙箱呈现；消息按 Markdown 渲染（不渲染原始 HTML）；文件只给下载（服务端带 attachment）。
 */
export function PublicLinkPage({ token }: { token: string }) {
  const [state, setState] = useState<State>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let alive = true;
    setState({ status: "loading" });
    fetch(publicLinkPath(token), { credentials: "omit", headers: { Accept: "application/json" } })
      .then(async (r) => {
        if (!r.ok) throw Object.assign(new Error(String(r.status)), { status: r.status });
        return (await r.json()) as PublicLink;
      })
      .then((link) => alive && setState({ status: "ready", link }))
      .catch((e) => alive && setState({ status: "error", ...publicLinkError((e as { status?: number }).status) }));
    return () => {
      alive = false;
    };
  }, [token, attempt]);

  useEffect(() => {
    if (state.status === "ready") document.title = `${state.link.name} · Pi Studio`;
  }, [state]);
  // 公开内容不让搜索引擎收录（服务端接口另有 X-Robots-Tag）；离开这个页面时撤掉
  useEffect(() => {
    const meta = document.createElement("meta");
    meta.name = "robots";
    meta.content = "noindex, nofollow";
    document.head.appendChild(meta);
    return () => meta.remove();
  }, []);

  return (
    <div className="flex h-dvh flex-col bg-canvas text-ink">
      <header className="flex shrink-0 items-center gap-2 border-b border-divider px-5 py-2.5">
        <BrandMark />
        <span className="font-brand text-heading font-semibold text-ink">Pi Studio</span>
        <LocaleSwitcher className="ml-auto" />
      </header>
      {state.status === "loading" && (
        <div className="flex flex-1 items-center justify-center gap-2 text-ui text-ink-3">
          <Spinner label={t("正在加载…")} />
          {t("正在加载…")}
        </div>
      )}
      {state.status === "error" && (
        <main className="flex flex-1 items-center justify-center">
          <EmptyState
            icon={Link2Off}
            title={state.title}
            description={state.description}
            action={
              state.retry ? (
                <Button variant="secondary" onClick={() => setAttempt((a) => a + 1)}>
                  {t("重试")}
                </Button>
              ) : undefined
            }
          />
        </main>
      )}
      {state.status === "ready" && <PublicLinkBody token={token} link={state.link} />}
    </div>
  );
}

/** 页脚一行：「{空间} 的 {名字} 分享 · 只读 · 有效期至 …」；缺的部分省掉 */
export function publicLinkFooter(link: Pick<PublicLink, "workspaceName" | "sharedBy" | "expiresAt">): string {
  const ws = link.workspaceName?.trim();
  const by = link.sharedBy?.trim();
  const who = ws && by ? t("{workspace} 的 {name} 分享", { workspace: ws, name: by }) : by ? t("{name} 分享", { name: by }) : ws ? t("来自 {workspace}", { workspace: ws }) : "";
  return [who, t("public::只读"), link.expiresAt ? t("有效期至 {time}", { time: formatTime(link.expiresAt) }) : ""].filter(Boolean).join(" · ");
}

/** 内容区（纯展示，可静态渲染测试） */
export function PublicLinkBody({ token, link }: { token: string; link: PublicLink }) {
  // 描述（消息的是服务端去掉 Markdown 的纯文本摘录）单独一段、最多两行
  const head = (
    <div className="flex flex-col gap-1">
      <h1 className="m-0 font-serif text-title-sm font-semibold text-ink">{link.name}</h1>
      <p className="m-0 text-caption text-ink-3">{t("更新于 {time}", { time: formatTime(link.updatedAt) })}</p>
      {link.description && (
        <p className="m-0 line-clamp-2 text-ui text-ink-2" title={link.description}>
          {link.description}
        </p>
      )}
    </div>
  );
  const footer = <footer className="shrink-0 border-t border-divider px-5 py-2.5 text-center text-caption text-ink-3">{publicLinkFooter(link)}</footer>;
  if (link.kind === "page")
    return (
      <main className="flex min-h-0 flex-1 flex-col">
        <div className="shrink-0 px-5 py-3">{head}</div>
        <div className="min-h-0 flex-1 border-t border-divider">
          <AssetFrame title={link.name} content={link.content} />
        </div>
        {footer}
      </main>
    );
  return (
    <main className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-6 py-8">
        {head}
        {link.kind === "message" ? (
          <article className="rounded-lg border border-border-soft bg-surface px-5 py-4">
            <MarkdownBody markdown={link.content} />
          </article>
        ) : (
          <div className="flex items-center gap-3 rounded-lg border border-border-soft bg-surface px-4 py-3">
            <FileText aria-hidden className="size-5 shrink-0 text-ink-3" />
            <div className="min-w-0 flex-1">
              <p className="m-0 truncate text-ui font-medium text-ink">{link.file?.fileName || link.name}</p>
              <p className="m-0 text-caption text-ink-3">{formatBytes(link.file?.size ?? 0)}</p>
            </div>
            <Button asChild>
              <a href={`${publicLinkPath(token)}/file`} download={link.file?.fileName || link.name} rel="noopener">
                <Download />
                {t("下载")}
              </a>
            </Button>
          </div>
        )}
      </div>
      </div>
      {footer}
    </main>
  );
}
