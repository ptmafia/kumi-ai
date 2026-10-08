import { useEffect, useState } from "react";
import { ImageIcon } from "lucide-react";
import type { BodyProps } from "./props";
import { AssetFrame } from "@/components/AssetFrame";
import { apiFetch } from "@/api";
import { useCardEnv } from "../CardImage";
import { Warned } from "./channel";
import { formatDateText, formatNumber } from "../format";
import { Segmented } from "@/components/ui/segmented";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";

const IMG_SRC = /(<img\b[^>]*?\ssrc\s*=\s*)(["'])(https:\/\/[^"']+)\2/gi;

/** 邮件 HTML 里的外部图片经服务端代取、换成 data: 地址（无脚本的 iframe 自己不能加载外部资源） */
async function inlineImages(html: string, sessionId: string): Promise<string> {
  const urls = [...new Set([...html.matchAll(IMG_SRC)].map((m) => m[3]))].slice(0, 30);
  const map = new Map<string, string>();
  await Promise.all(
    urls.map(async (u) => {
      try {
        const r = await apiFetch(`/sessions/${encodeURIComponent(sessionId)}/card-image?url=${encodeURIComponent(u)}`);
        if (!r.ok) return;
        const blob = await r.blob();
        map.set(
          u,
          await new Promise<string>((res) => {
            const fr = new FileReader();
            fr.onload = () => res(String(fr.result));
            fr.readAsDataURL(blob);
          }),
        );
      } catch {
        /* 取不到的图片保持不显示 */
      }
    }),
  );
  return html.replace(IMG_SRC, (all, pre, q, u) => (map.has(u) ? `${pre}${q}${map.get(u)}${q}` : all));
}

/** 邮件：发件人、主题、预览文本；HTML 在无脚本的沙箱里渲染（外部图片默认不加载）；桌面 / 手机、HTML / 纯文本切换 */
export function EmailBody({ card, warnAt }: BodyProps<"email">) {
  const d = card.data;
  const { sessionId } = useCardEnv();
  const [device, setDevice] = useState<"desktop" | "mobile">("desktop");
  const [mode, setMode] = useState<"html" | "text">(d.html ? "html" : "text");
  const [images, setImages] = useState(false);
  const [html, setHtml] = useState(d.html ?? "");
  const external = !!d.html && IMG_SRC.test(d.html);
  IMG_SRC.lastIndex = 0;
  useEffect(() => {
    setHtml(d.html ?? "");
    if (!images || !d.html || !sessionId) return;
    let alive = true;
    void inlineImages(d.html, sessionId).then((h) => alive && setHtml(h));
    return () => {
      alive = false;
    };
  }, [images, d.html, sessionId]);
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <dl className="m-0 grid grid-cols-[minmax(0,max-content)_minmax(0,1fr)] gap-x-3 gap-y-1 text-ui">
        <dt className="text-ink-3">{t("发件人")}</dt>
        <dd className="m-0 break-all text-ink">{t("{name} <{address}>", { name: d.fromName, address: d.fromAddress })}</dd>
        <dt className="text-ink-3">{t("主题")}</dt>
        <dd className="m-0 break-words font-medium text-ink">
          <Warned w={warnAt?.("subject")}>{d.subject}</Warned>
        </dd>
        {d.preheader && (
          <>
            <dt className="text-ink-3">{t("预览文本")}</dt>
            <dd className="m-0 break-words text-ink-2">
              <Warned w={warnAt?.("preheader")}>{d.preheader}</Warned>
            </dd>
          </>
        )}
        {d.recipients !== undefined && (
          <>
            <dt className="text-ink-3">{t("收件人数")}</dt>
            <dd className="m-0 text-ink tabular-nums">{formatNumber(d.recipients)}</dd>
          </>
        )}
        {d.sendAt && (
          <>
            <dt className="text-ink-3">{t("发送时间")}</dt>
            <dd className="m-0 text-ink">{formatDateText(d.sendAt, true)}</dd>
          </>
        )}
      </dl>
      <div className="flex flex-wrap items-center gap-2">
        {d.html && d.text && <Segmented aria-label={t("邮件格式")} value={mode} onChange={setMode} options={[{ value: "html", label: "HTML" }, { value: "text", label: t("纯文本") }]} />}
        <Segmented aria-label={t("预览设备")} value={device} onChange={setDevice} options={[{ value: "desktop", label: t("桌面") }, { value: "mobile", label: t("手机") }]} />
        {mode === "html" && external && !images && sessionId && (
          <Button variant="ghost" size="sm" onClick={() => setImages(true)}>
            <ImageIcon />
            {t("显示图片")}
          </Button>
        )}
      </div>
      <div className={cn("mx-auto w-full min-w-0 overflow-hidden rounded-md border border-border-soft", device === "mobile" ? "max-w-[360px]" : "")}>
        {mode === "html" && d.html ? (
          <AssetFrame title={d.subject} content={html} scripts={false} className="h-[420px]" />
        ) : (
          <pre className="m-0 max-h-[420px] overflow-auto px-3 py-2 font-sans text-ui break-words whitespace-pre-wrap text-ink">{d.text}</pre>
        )}
      </div>
    </div>
  );
}
