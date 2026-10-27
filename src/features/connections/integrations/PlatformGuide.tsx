import { ArrowUpRight, ChevronRight } from "lucide-react";
import type { Resource } from "../../../../shared/types";
import { platformGuide, templatePlatformOf } from "../../../../shared/platform-guides";
import { safeExternalUrl } from "@/lib/url";
import { t } from "@/lib/i18n";
import { configOf } from "./model";

/**
 * 「在 X 上要做的事」（C 成熟连接）：按内置模板建的集成（Meta、Google Ads、GA4、Shopify）在「认证与连接」最上面给出平台那边的步骤与入口。
 * 没连上时展开、连上后收起（还能点开再看）；用 details / summary，键盘可以展开收起。长尾集成不显示
 */
export function PlatformGuidePanel({ resource, connected, hosted = false, hostedAvailable = false }: { resource: Resource; connected: boolean; /** 用 Kumi 的平台应用授权（托管）：平台那边什么都不用建，这一块不显示（步骤就在下面的「授权」里） */ hosted?: boolean; /** 自带凭据、但可以改回用 Kumi 的应用：默认收起，让下面「改回用 Kumi 的应用」那一行露在前面 */ hostedAvailable?: boolean }) {
  const g = platformGuide(templatePlatformOf(configOf(resource) as never));
  if (!g || hosted) return null;
  return (
    <details data-platform-guide={g.platform} open={!connected && !hostedAvailable} className="group rounded-lg border border-border-soft bg-surface-2 px-3 py-2.5">
      <summary className="relative hit-area flex cursor-pointer list-none items-center gap-1.5 rounded-xs text-ui font-medium text-ink outline-none focus-visible:shadow-focus [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden className="size-4 shrink-0 text-ink-3 transition-transform duration-fast group-open:rotate-90 motion-reduce:transition-none" />
        {t("在 {platform} 上要做的事", { platform: g.label })}
        {connected && <span className="ml-auto text-caption font-normal text-ok-fg">{t("已按这些步骤接好")}</span>}
      </summary>
      {g.needs && <p className="m-0 mt-2 pl-5.5 text-caption text-ink-2">{t(g.needs)}</p>}
      <ol className="m-0 mt-2 flex list-decimal flex-col gap-1.5 pl-9 text-caption text-ink-2">
        {g.steps.map((s) => (
          <li key={s}>{t(s)}</li>
        ))}
      </ol>
      {g.links.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 pl-5.5">
          {g.links.map((l) => {
            const url = safeExternalUrl(l.url);
            return url ? (
              <a key={l.url} href={url} target="_blank" rel="noopener noreferrer" className="relative hit-area inline-flex items-center gap-0.5 text-caption text-accent-ink underline underline-offset-4">
                {t(l.label)}
                <ArrowUpRight aria-hidden className="size-3" />
              </a>
            ) : null;
          })}
        </div>
      )}
    </details>
  );
}
