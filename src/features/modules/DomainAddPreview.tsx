import { useEffect, useMemo, useState } from "react";
import { CircleCheck, Info, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/Combobox";
import { t } from "@/lib/i18n";
import type { DomainAddPreviewData } from "../../../shared/domains/agent-card";
import { DOMAIN_VERIFY_WINDOW_MS } from "../../../shared/domains/api";
import { listProfiles } from "@/features/domains/api";
import { RecordsTable } from "@/features/domains/SetupGuide";
import { coverageOf, type ProfileOption } from "@/features/domains/model";

/** 不绑定档案（参数 profileAssetId 写空串，执行时按不绑处理） */
const NONE = "__none";

/**
 * 对话里「添加域名」的确认卡正文（server/domains/tools.ts domain_add）：主机名、绑定的 Ptengine 档案（可以「换一个」）、要加的两条 DNS 记录（可以先复制，
 * 与资产库接入指引同一张表）、Ptengine 登记情况。记录值由服务端下发。
 * 换档案：确认卡的「修改后执行」（只这一项可改，editable /profileAssetId），只列能编辑的档案；登记情况按新档案的采集域名当场重算（与添加对话框同一套预判）。
 */
export function DomainAddPreview({ data, args, onArgs }: { data: DomainAddPreviewData; args?: Record<string, unknown>; onArgs?: (next: Record<string, unknown>) => void }) {
  const days = Math.round(DOMAIN_VERIFY_WINDOW_MS / 86_400_000);
  const [picking, setPicking] = useState(false);
  const [profiles, setProfiles] = useState<ProfileOption[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  useEffect(() => {
    if (!picking || profiles) return;
    listProfiles().then(setProfiles, () => setLoadError(true));
  }, [picking, profiles]);
  // 卡上现在选的档案：改过就按参数，没改按预览
  const edited = !!args && Object.prototype.hasOwnProperty.call(args, "profileAssetId") && String(args.profileAssetId ?? "") !== (data.profile?.id ?? "");
  const pickedId = edited ? String(args!.profileAssetId ?? "") || null : (data.profile?.id ?? null);
  const picked = edited && pickedId ? (profiles?.find((p) => p.id === pickedId) ?? null) : null;
  const profileName = edited ? (picked?.name ?? null) : (data.profile?.name ?? null);
  const options = useMemo(
    () => [
      { value: NONE, label: t("不绑定"), description: t("页面不带追踪代码、不计入 Ptengine 数据") },
      ...(profiles ?? []).map((p) => ({ value: p.id, label: p.name, description: p.domains.slice(0, 3).join(" · "), keywords: p.domains, disabled: !p.editable, aside: !p.editable ? <span className="text-micro text-ink-3">{t("只有查看权限")}</span> : undefined })),
    ],
    [profiles],
  );
  // 登记情况：没改用服务端算好的；改了按新档案的采集域名当场算（主域只有服务端知道，没覆盖时写「它或它的上级域名」）
  const cover = picked ? coverageOf(data.host, picked.domains) : null;
  const reg = !edited ? data.registration : cover ? (cover.covered ? { state: "covered" as const, domain: cover.domain } : { state: "needs_action" as const, domain: null }) : { state: "none" as const, domain: null };
  return (
    <div className="flex min-w-0 flex-col gap-2.5 rounded-md border border-warn-border bg-surface p-3" data-domain-add-preview>
      <dl className="m-0 grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-caption">
        <dt className="text-ink-3">{t("域名")}</dt>
        <dd className="m-0 min-w-0 break-all font-mono text-ink">
          {data.unicode}
          {data.unicode !== data.host && <span className="ml-1.5 text-ink-3">({data.host})</span>}
        </dd>
        <dt className="text-ink-3">{t("Ptengine 档案")}</dt>
        <dd className="m-0 flex min-w-0 flex-col gap-1.5 text-ink" data-domain-add-profile={pickedId ?? "none"}>
          <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
            {pickedId ? <span className="break-words">{profileName || t("（看不到名字的档案）")}</span> : <span className="text-ink-3">{t("不绑定：发布到这个域名的页面不装追踪代码")}</span>}
            {onArgs && !picking && (
              <Button type="button" variant="link" size="sm" onClick={() => setPicking(true)} data-domain-add-change-profile>
                {t("换一个")}
              </Button>
            )}
          </span>
          {onArgs && picking &&
            (loadError ? (
              <span className="flex flex-wrap items-center gap-2 text-err-fg">
                {t("档案列表没取到，稍后再试")}
                <Button type="button" variant="ghost" size="sm" onClick={() => setPicking(false)}>
                  {t("取消")}
                </Button>
              </span>
            ) : (
              <span className="flex min-w-0 items-center gap-2">
                <span className="min-w-0 flex-1">
                  <Combobox
                    id="domain-add-profile"
                    label={t("Ptengine 档案")}
                    searchPlaceholder={t("搜索档案（名称、域名）")}
                    options={options}
                    value={pickedId ?? NONE}
                    disabled={!profiles}
                    onChange={(v) => {
                      onArgs({ ...(args ?? {}), profileAssetId: v === NONE ? "" : v });
                      setPicking(false);
                    }}
                  />
                </span>
                <Button type="button" variant="ghost" size="sm" onClick={() => setPicking(false)} data-domain-add-change-cancel>
                  {t("取消")}
                </Button>
              </span>
            ))}
        </dd>
      </dl>
      <div className="flex min-w-0 flex-col gap-1.5">
        <span className="text-caption text-ink-3">{t("添加后，请在域名的 DNS 服务商那里加这两条记录：")}</span>
        <RecordsTable records={data.records} />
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
      {reg.state === "needs_action" && (
        <p className="m-0 flex items-start gap-1.5 break-words text-caption text-warn-fg" data-registration="needs_action">
          <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          {reg.domain
            ? t("还要在 Ptengine 档案设置里加上 {domain}，访问数据才会进这个档案", { domain: reg.domain })
            : t("档案的采集范围里还没有 {host} 或它的上级域名：添加后要在 Ptengine 档案设置里加上，访问数据才会进这个档案", { host: data.unicode })}
        </p>
      )}
      <p className="m-0 flex items-start gap-1.5 break-words text-caption text-ink-3">
        <Info aria-hidden className="mt-0.5 size-3.5 shrink-0" />
        {t("记录生效后 Kumi 会自动检测并签发 HTTPS 证书；{days} 天内没连上会自动释放这个域名", { days })}
      </p>
    </div>
  );
}
