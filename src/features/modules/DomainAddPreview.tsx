import { CircleCheck, Info, TriangleAlert } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { CopyButton } from "@/components/CopyButton";
import { t } from "@/lib/i18n";
import type { DomainAddPreviewData } from "../../../shared/domains/agent-card";
import { DOMAIN_VERIFY_WINDOW_MS } from "../../../shared/domains/api";

/** 一行「标签 · 值 · 复制」：值可能很长（TXT 的 token、CNAME 目标），断行不撑宽；复制按钮的名称带记录类型（读屏能分清两条） */
function RecordField({ type, label, value }: { type: string; label: string; value: string }) {
  return (
    <div className="flex min-w-0 items-start gap-2">
      <span className="w-16 shrink-0 pt-0.5 text-caption text-ink-3">{label}</span>
      <code className="min-w-0 flex-1 break-all pt-0.5 font-mono text-caption text-ink">{value}</code>
      <CopyButton text={value} label={t("复制 {type} {label}", { type, label })} labelClassName="sr-only" className="-my-1 shrink-0" />
    </div>
  );
}

/**
 * 对话里「添加域名」的确认卡正文（server/domains/tools.ts domain_add）：主机名、绑定的 Ptengine 档案、要加的两条 DNS 记录（可以先复制）、
 * Ptengine 登记情况。记录值由服务端下发，与资产库的接入指引同一份。
 * （之后可换成资产库域名的接入指引组件 SetupGuide，确认后在原地显示实时检测状态。）
 */
export function DomainAddPreview({ data }: { data: DomainAddPreviewData }) {
  const days = Math.round(DOMAIN_VERIFY_WINDOW_MS / 86_400_000);
  const reg = data.registration;
  return (
    <div className="flex min-w-0 flex-col gap-2.5 rounded-md border border-warn-border bg-surface p-3" data-domain-add-preview>
      <dl className="m-0 grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-caption">
        <dt className="text-ink-3">{t("域名")}</dt>
        <dd className="m-0 min-w-0 break-all font-mono text-ink">
          {data.unicode}
          {data.unicode !== data.host && <span className="ml-1.5 text-ink-3">({data.host})</span>}
        </dd>
        <dt className="text-ink-3">{t("Ptengine 档案")}</dt>
        <dd className="m-0 min-w-0 break-words text-ink">{data.profile ? data.profile.name || t("（看不到名字的档案）") : <span className="text-ink-3">{t("不绑定：发布到这个域名的页面不装追踪代码")}</span>}</dd>
      </dl>
      <div className="flex min-w-0 flex-col gap-1.5">
        <span className="text-caption text-ink-3">{t("添加后，请在域名的 DNS 服务商那里加这两条记录：")}</span>
        <ul className="m-0 flex min-w-0 list-none flex-col gap-1.5 p-0">
          {data.records.map((r) => (
            <li key={r.type} className="flex min-w-0 flex-col gap-1 rounded-md border border-border-soft bg-surface-2 px-2.5 py-2" data-record={r.type}>
              <div className="flex min-w-0 items-center gap-2">
                <Badge variant="outline" className="font-mono">
                  {r.type}
                </Badge>
                <span className="min-w-0 text-caption text-ink-3">{r.type === "TXT" ? t("证明这个域名归你") : t("把访问指向 Kumi")}</span>
              </div>
              <RecordField type={r.type} label={t("主机记录")} value={r.hostLabel} />
              <RecordField type={r.type} label={t("记录值")} value={r.value} />
            </li>
          ))}
        </ul>
        {data.isApex && (
          <p className="m-0 flex items-start gap-1.5 break-words text-caption text-warn-fg">
            <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
            {t("这是根域名：DNS 服务商要支持 CNAME 拉平（也叫 ALIAS / ANAME），不支持时建议改用子域名，例如 lp.{host}", { host: data.unicode })}
          </p>
        )}
      </div>
      {reg.state === "covered" && reg.domain && (
        <p className="m-0 flex items-start gap-1.5 break-words text-caption text-ink-2" data-registration="covered">
          <CircleCheck aria-hidden className="mt-0.5 size-3.5 shrink-0 text-ok-fg" />
          {t("Ptengine 档案设置里已经有 {domain}，访问数据会进这个档案", { domain: reg.domain })}
        </p>
      )}
      {reg.state === "needs_action" && reg.domain && (
        <p className="m-0 flex items-start gap-1.5 break-words text-caption text-warn-fg" data-registration="needs_action">
          <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          {t("还要在 Ptengine 档案设置里加上 {domain}，访问数据才会进这个档案", { domain: reg.domain })}
        </p>
      )}
      <p className="m-0 flex items-start gap-1.5 break-words text-caption text-ink-3">
        <Info aria-hidden className="mt-0.5 size-3.5 shrink-0" />
        {t("记录生效后 Kumi 会自动检测并签发 HTTPS 证书；{days} 天内没连上会自动释放这个域名", { days })}
      </p>
    </div>
  );
}
