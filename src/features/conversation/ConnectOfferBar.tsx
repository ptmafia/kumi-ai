/**
 * 问到没接的平台（如 TikTok）时回答下面的两个按钮（乔布斯评审 P1-3）：不再让回答写一段「两个办法…要走哪条？」。
 * 「连接 X」：不发消息（真实复测 r15 第 9 项：替你说一句话再等模型 42 秒才给「去连接」）——POST /sessions/:id/connect，服务端按内置只读模板建好
 *   （或复用同平台的草稿）、进入接入模式，这里直接打开填凭据的抽屉（带「回到对话」；填好、试调用通过自动发布，回到对话接着答原问题）。
 *   没有内置模板的平台（服务端回 fallback）照旧替你说一句「帮我接入 X 的数据」（服务端按提问的语言写好，运行事件 connect_offer / 会话详情 runs[].connectOffer），
 *   由 Kumi 按接入技能接着做；不能接入的人（成员以下）不给这个按钮。点过、已经有集成的平台不再给按钮：回答下面换成集成卡片（Transcript）。
 * 「上传表格」：打开输入框的选文件（和「+」菜单里的「添加文件」是同一个），选好就作为附件放进输入框。
 * 只挂在最后一轮、运行结束之后；不能发消息时不显示。
 * 按钮前面固定一行「X 的数据还没接入」（服务端认出缺哪个平台就写，不靠模型的回答里写没写；任何语言都一样，乔布斯评审跟进 Q6-missing）。
 */
import { useState } from "react";
import { Loader2, Plug, Upload } from "lucide-react";
import { toast } from "sonner";
import type { ConnectOffer } from "../../../shared/connect-first";
import { post } from "@/api";
import { t } from "@/lib/i18n";
import { useCardEnv } from "../cards/CardImage";
import { IntegrationCard, markIntegrationWaiting, openIntegration } from "./IntegrationCard";
import { conversationReload } from "./inlineIntegration";
import { startOAuth } from "@/features/connections/integrations/api";
import { oneClickHosted, openAuthWindow } from "@/features/connections/integrations/hosted";

type ConnectOutcome = { integration: { id: string; name: string; status: "draft" | "ready"; connected: boolean }; connectUrl: string } | { fallback: "ask"; prompt: string };

const BTN =
  "relative hit-area inline-flex max-w-full items-center gap-1.5 rounded-full border px-3 py-0.5 text-left text-ui break-words outline-none transition-colors duration-fast ease-standard focus-visible:shadow-focus";

export function ConnectOfferBar({ offers, onAsk }: { offers: readonly ConnectOffer[]; onAsk: (text: string) => void }) {
  const { sessionId } = useCardEnv();
  const [busy, setBusy] = useState<string | null>(null);
  const pending = offers.filter((o) => !o.integration);
  // 点过的平台都换成了集成卡片：整行不再显示（只剩一个「上传表格」没有上下文，设计复核 I10）
  if (!pending.length) return null;
  const connect = async (o: ConnectOffer) => {
    if (busy) return;
    if (!sessionId) return onAsk(o.prompt);
    // 用 Kumi 的平台应用授权（托管）、自己是所有者：点击的那一刻先开窗口，建好集成后直接跳到平台的同意页——人只做「点允许」这一件事
    const win = oneClickHosted(o.key) ? openAuthWindow() : null;
    setBusy(o.key);
    try {
      const r = await post<ConnectOutcome>(`/sessions/${encodeURIComponent(sessionId)}/connect`, { platform: o.key });
      if ("fallback" in r) {
        win?.close();
        return onAsk(r.prompt || o.prompt);
      }
      const ready = r.integration.status === "ready" && r.integration.connected;
      if (!ready) markIntegrationWaiting(r.integration.id);
      let authorizing = false;
      // 已经连上（只是还没发布）时不再去授权一次
      if (win && !r.integration.connected) {
        // 托管不成（例如这个集成改用了自带凭据）：关掉空窗口，照旧打开抽屉
        authorizing = !!(await startOAuth(r.integration.id, "workspace", win).catch(() => null));
      } else win?.close();
      if (!authorizing) openIntegration(r.integration.id);
      // 那一轮记上了这个集成：重读会话，回答下面换成集成卡片（接好后由它出第一个数、接着答）
      conversationReload();
    } catch (e) {
      win?.close();
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const upload = () => {
    const input = document.querySelector<HTMLInputElement>("input[data-composer-file]");
    if (input) input.click();
    else document.querySelector<HTMLElement>("[data-composer] textarea, textarea")?.focus();
  };
  return (
    <nav
      aria-label={t("把数据接进来")}
      data-connect-offer
      className="flex min-w-0 flex-wrap items-center gap-1.5 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-base motion-safe:ease-standard"
    >
      {/* 只写还没点过「连接」的平台：点过的下面换成集成卡片（接好后写着「已连接」），不再说它「还没接入」 */}
      {pending.length > 0 && (
        <span data-connect-offer-note className="min-w-0 text-ui break-words text-ink-2">
          {t("{names} 的数据还没接入", { names: pending.map((o) => o.label).join(t("、")) })}
        </span>
      )}
      {offers
        .filter((o) => o.canConnect && !o.integration)
        .map((o) => (
          <button
            key={o.key}
            type="button"
            data-connect-offer-platform={o.key}
            aria-busy={busy === o.key || undefined}
            disabled={!!busy}
            onClick={() => void connect(o)}
            className={`${BTN} border-transparent bg-ink text-ink-inverse hover:bg-ink/90 disabled:cursor-wait disabled:opacity-80`}
          >
            {busy === o.key ? <Loader2 aria-hidden className="size-3.5 shrink-0 animate-spin" /> : <Plug aria-hidden className="size-3.5 shrink-0" />}
            <span>{t("连接 {name}", { name: o.label })}</span>
          </button>
        ))}
      <button type="button" data-connect-offer-upload onClick={upload} className={`${BTN} border-border-strong bg-surface text-ink-2 hover:bg-hover hover:text-ink`}>
        <Upload aria-hidden className="size-3.5 shrink-0" />
        <span>{t("上传表格")}</span>
      </button>
    </nav>
  );
}

/**
 * 点过「连接 X」、服务端建好 / 复用的集成（connect_offer.offers[].integration）：回答下面挂同一张集成卡片——去连接、填好凭据自动发布后替用户接着答
 * （onContinue：最后一轮、能发消息时）。这一轮里已经有它的集成卡片（模型自己 save_integration 的）时不重复
 */
export function OfferIntegrationCards({ offers, shownIds, canPublish, onContinue }: { offers: readonly ConnectOffer[]; shownIds: readonly string[]; canPublish: boolean; onContinue?: (text: string) => void }) {
  const list = offers.flatMap((o) => (o.integration && !shownIds.includes(o.integration.id) ? [o.integration] : []));
  return (
    <>
      {list.map((i) => (
        <IntegrationCard key={`offer-${i.id}`} integration={{ id: i.id, name: i.name, status: "draft" }} canPublish={canPublish} onContinue={onContinue} />
      ))}
    </>
  );
}
