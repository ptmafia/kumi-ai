import { ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";
import { isVendorHostedUrl } from "../../../../shared/hosted-url";
import { embedCodeOf } from "../../assets/model";

/**
 * 应用设置「版本」下面的「嵌入到其他网站」（默认收起）：复制嵌入代码 / 访问链接；能编辑的人可以改访问地址。
 * 说明照事实写：托管地址是公开的，嵌到别处后谁都能打开页面本身，不经过登录与「谁能用」；Kumi 的能力（数据、Agent……）
 * 只在 Kumi 里打开时可用（SDK 在别处握手不上，显示「没有连上 Kumi」）。发布地址是供应商默认域名时不显示地址，复制时给真实地址
 * （shared/hosted-url.ts，走查 s5）。
 */
export function AppEmbedPanel({ url, open, onToggle, onCopy, onChangeAddress }: { url: string; open: boolean; onToggle: () => void; onCopy: (text: string, done: string) => void; onChangeAddress?: () => void }) {
  const masked = isVendorHostedUrl(url);
  return (
    <div className="mt-3 border-t border-divider pt-3">
      <button
        type="button"
        aria-expanded={open}
        aria-controls="app-settings-embed"
        onClick={onToggle}
        className="relative hit-area flex items-center gap-1.5 rounded-xs text-ui text-ink-2 outline-none hover:text-ink focus-visible:shadow-focus"
      >
        <ChevronRight aria-hidden className={cn("size-4 transition-transform duration-fast ease-standard", open && "rotate-90")} />
        {t("嵌入到其他网站")}
      </button>
      {open && (
        <div id="app-settings-embed" className="mt-2 flex flex-col gap-2 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-base motion-safe:ease-standard">
          <p className="m-0 text-caption text-ink-2">
            {t("把应用放进公司内部门户或文档时用。嵌到别的网站后，知道地址的人都能打开页面本身（不用登录，也不受「谁能用」限制）；读写数据、调 Agent 这些要用 Kumi 的功能，只在 Kumi 里打开时可用，嵌在别处会显示「没有连上 Kumi」。")}
          </p>
          {masked ? (
            <p className="m-0 rounded-md bg-surface-2 px-3 py-2 text-caption text-ink-2">{t("地址是 Kumi 托管地址，复制时给完整地址。")}</p>
          ) : (
            <code className="block overflow-x-auto rounded-md bg-surface-2 px-3 py-2 font-mono text-caption whitespace-nowrap text-ink-2">{embedCodeOf(url)}</code>
          )}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" onClick={() => onCopy(embedCodeOf(url), t("已复制嵌入代码"))}>
              {t("复制嵌入代码")}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => onCopy(url, t("已复制访问链接"))}>
              {t("复制访问链接")}
            </Button>
            {onChangeAddress && (
              <Button size="sm" variant="ghost" onClick={onChangeAddress}>
                {t("修改访问地址…")}
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
