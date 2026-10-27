import { useEffect, useRef, useState } from "react";
import { CircleAlert, ShieldAlert } from "lucide-react";
import { toast } from "sonner";
import { post, workspaceId } from "@/api";
import { AppFrame } from "@/components/AppFrame";
import { previewEmbedUrl } from "@/components/PreviewFrame";
import { Button } from "@/components/ui/button";
import { locale, localeTag, t } from "@/lib/i18n";
import { onThemeChange, resolvedTheme } from "@/lib/theme";
import { startPreviewHost } from "./previewHost";
import { useUiPrompts } from "./UiPrompts";

type PendingApproval = { actionId: string; name: string };

/**
 * 发布前的应用预览（右侧分栏，docs/APPS.md「预览里的 SDK」）：与应用页同一个宿主与同一个运行窗口（AppFrame），
 * 预览里的 SDK 以打开预览的人的身份调 Kumi，权限与发布后相同（previewHost.ts）。
 * 宿主先换好令牌、开始监听，再挂运行窗口——否则应用的握手（ui/initialize）可能在宿主就绪前发出、没人应答。
 * 应用经 agents.chat 让 Agent 执行要确认的操作时，在这里由使用者允许或拒绝（与应用页的应用栏相同）。
 */
export function PreviewAppView({ url: rawUrl, handle, title }: { url: string; handle: string; title: string }) {
  // 本地执行器的本机预览换成 preview.localhost 再嵌（PreviewFrame.tsx 的 previewEmbedUrl）；宿主按嵌入地址的源认消息
  const url = previewEmbedUrl(rawUrl);
  const frame = useRef<HTMLIFrameElement>(null);
  const { prompts, confirmTool, confirmLink } = useUiPrompts();
  const latest = useRef({ confirmTool, confirmLink });
  latest.current = { confirmTool, confirmLink };
  const [ready, setReady] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [approvals, setApprovals] = useState<PendingApproval[]>([]);

  useEffect(() => {
    let origin: string;
    try {
      origin = new URL(url).origin;
    } catch {
      return;
    }
    let live = true;
    let dispose: (() => void) | undefined;
    setReady(false);
    setProblem(null);
    setApprovals([]);
    void startPreviewHost({
      handle,
      deps: {
        workspaceId,
        locale: locale(),
        text: { failed: t("调用失败"), interrupted: t("应用调用中断"), needConfirm: t("这个操作需要你确认后才会执行"), rejected: t("你拒绝了这次操作") },
      },
      win: window as unknown as Parameters<typeof startPreviewHost>[0]["win"],
      frameWindow: () => frame.current?.contentWindow,
      origin,
      context: () => ({ theme: resolvedTheme(), locale: localeTag(), containerDimensions: { width: frame.current?.clientWidth ?? 0, height: frame.current?.clientHeight ?? 0 } }),
      confirm: (req) => latest.current.confirmTool(req),
      openLink: async (link) => {
        let u: URL;
        try {
          u = new URL(link);
        } catch {
          throw Object.assign(new Error(t("链接地址不对")), { status: 400 });
        }
        if (u.protocol !== "https:" && u.protocol !== "http:") throw Object.assign(new Error(t("只能打开 http / https 链接")), { status: 400 });
        if (!(await latest.current.confirmLink(u.toString()))) throw Object.assign(new Error(t("你没有打开这个链接")), { status: 403, code: "rejected" });
        window.open(u.toString(), "_blank", "noopener,noreferrer");
      },
      onChunk: (chunk) => {
        const c = chunk as { kind?: string; actionId?: string; name?: string };
        if (c?.kind === "approval_pending" && c.actionId) setApprovals((list) => (list.some((a) => a.actionId === c.actionId) ? list : [...list, { actionId: c.actionId!, name: c.name ?? "" }]));
        if (c?.kind === "approval_decided") setApprovals((list) => list.filter((a) => a.actionId !== c.actionId));
      },
    }).then(({ host, error }) => {
      if (!live) return host.dispose();
      // Kumi 换了外观：告诉预览里的界面（模板跟随时会跟着换）
      const offTheme = onThemeChange((t) => host.setContext({ theme: t }));
      dispose = () => {
        offTheme();
        host.dispose();
      };
      if (error) setProblem(error.message);
      setReady(true);
    });
    return () => {
      live = false;
      dispose?.();
    };
  }, [url, handle]);

  const decide = async (actionId: string, approved: boolean) => {
    try {
      await post(`/actions/${encodeURIComponent(actionId)}/decision`, { approved, reason: approved ? "" : t("在应用里拒绝") });
      setApprovals((list) => list.filter((a) => a.actionId !== actionId));
    } catch (e) {
      toast.error(t("操作失败：{error}", { error: (e as Error).message }));
    }
  };

  return (
    <div className="flex size-full min-h-0 flex-col">
      {prompts}
      {problem && (
        <div role="alert" className="flex items-start gap-2 border-b border-divider bg-warn-bg px-4 py-2 text-caption text-warn-fg">
          <CircleAlert className="mt-0.5 size-4 shrink-0" />
          <span className="min-w-0 flex-1">{t("预览里的应用暂时调不了 Kumi：{reason}", { reason: problem })}</span>
        </div>
      )}
      {approvals.map((a) => (
        <div key={a.actionId} role="alert" className="flex items-center gap-2 border-b border-divider bg-warn-bg px-4 py-2 text-ui text-warn-fg">
          <ShieldAlert className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 truncate">{t("应用让 Agent 执行「{name}」，等待你确认", { name: a.name })}</span>
          <Button size="sm" onClick={() => void decide(a.actionId, true)}>
            {t("允许执行")}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void decide(a.actionId, false)}>
            {t("拒绝")}
          </Button>
        </div>
      ))}
      <div className="min-h-0 flex-1">{ready ? <AppFrame ref={frame} url={url} title={title} preview /> : <p className="m-0 p-6 text-ui text-ink-3">{t("正在连接 Kumi…")}</p>}</div>
    </div>
  );
}
