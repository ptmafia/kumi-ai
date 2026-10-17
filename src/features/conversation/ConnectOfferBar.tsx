/**
 * 问到没接的平台（如 TikTok）时回答下面的两个按钮（乔布斯评审 P1-3）：不再让回答写一段「两个办法…要走哪条？」。
 * 「连接 X」：替你说一句「帮我接入 X 的数据」（服务端按提问的语言写好，运行事件 connect_offer / 会话详情 runs[].connectOffer），
 *   接着由 Kumi 走接入（标准平台出「去连接」，只停在填凭据那一步）；不能接入的人（成员以下）不给这个按钮。
 * 「上传表格」：打开输入框的选文件（和「+」菜单里的「添加文件」是同一个），选好就作为附件放进输入框。
 * 只挂在最后一轮、运行结束之后；不能发消息时不显示。
 * 按钮前面固定一行「X 的数据还没接入」（服务端认出缺哪个平台就写，不靠模型的回答里写没写；任何语言都一样，乔布斯评审跟进 Q6-missing）。
 */
import { Plug, Upload } from "lucide-react";
import type { ConnectOffer } from "../../../shared/connect-first";
import { t } from "@/lib/i18n";

const BTN =
  "relative hit-area inline-flex max-w-full items-center gap-1.5 rounded-full border px-3 py-0.5 text-left text-ui break-words outline-none transition-colors duration-fast ease-standard focus-visible:shadow-focus";

export function ConnectOfferBar({ offers, onAsk }: { offers: readonly ConnectOffer[]; onAsk: (text: string) => void }) {
  if (!offers.length) return null;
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
      <span data-connect-offer-note className="min-w-0 text-ui break-words text-ink-2">
        {t("{names} 的数据还没接入", { names: offers.map((o) => o.label).join(t("、")) })}
      </span>
      {offers
        .filter((o) => o.canConnect)
        .map((o) => (
          <button
            key={o.key}
            type="button"
            data-connect-offer-platform={o.key}
            title={o.prompt}
            onClick={() => onAsk(o.prompt)}
            className={`${BTN} border-transparent bg-ink text-ink-inverse hover:bg-ink/90`}
          >
            <Plug aria-hidden className="size-3.5 shrink-0" />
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
