import type { LandingPageRecord } from "../../../../shared/landing-pages/api.ts";
import { t } from "@/lib/i18n";

/**
 * 下线 / 换地址 / 离开客户域名前写明投在这一页上的站内触达会怎样（与 module_publish 确认卡同一套说法，server/onsite/publish.ts onsitePageLines）：
 *   follow 换到别的客户域名地址 → 跟着新地址更新；pause 下线 / leave 离开客户域名 → 只投这一页的停止，还投在别的页的从投放页面里去掉这一页。
 * 确认下线 / 换地址就是确认这些后果（之后由发布编排在后台做，可恢复）。没有投在这一页上的站内触达时不渲染。
 */
export function OnsiteImpact({ record, kind, className }: { record: Pick<LandingPageRecord, "onsite">; kind: "follow" | "pause" | "leave"; className?: string }) {
  const list = record.onsite ?? [];
  if (!list.length) return null;
  const names = (xs: typeof list) => {
    const seen = xs.filter((x) => x.name).map((x) => t("「{name}」", { name: x.name! }));
    const hidden = xs.length - seen.length;
    return [...seen, ...(hidden ? [t("{n} 条你看不到的", { n: hidden })] : [])].join(t("onsite-list::、"));
  };
  const stop = list.filter((x) => x.onlyThisPage);
  const keep = list.filter((x) => !x.onlyThisPage);
  const lines =
    kind === "follow"
      ? [t("这一页上有 {n} 条站内触达会跟着新地址更新：{names}", { n: list.length, names: names(list) })]
      : [
          ...(stop.length ? [kind === "pause" ? t("下线会同时停止投在这一页上的 {n} 条站内触达：{names}", { n: stop.length, names: names(stop) }) : t("离开客户域名后，投在这一页上的 {n} 条站内触达会同时停止：{names}", { n: stop.length, names: names(stop) })] : []),
          ...(keep.length ? [t("{names}还投在别的页面：只从投放页面里去掉这一页", { names: names(keep) })] : []),
        ];
  return (
    <div className={className ?? "m-0 flex flex-col gap-1 text-caption text-warn-fg"} data-lp-onsite-impact={kind}>
      {lines.map((l) => (
        <p key={l} className="m-0 [overflow-wrap:anywhere]">
          {l}
        </p>
      ))}
    </div>
  );
}
