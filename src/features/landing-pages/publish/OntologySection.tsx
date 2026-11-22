import { useEffect, useState } from "react";
import { toast } from "sonner";
import { ArrowUpRight } from "lucide-react";
import type { LandingPageRecord } from "../../../../shared/landing-pages/api.ts";
import { go } from "@/app/useRoute";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { useOntologyTypes } from "@/features/forms/publish/DataSection";
import { Section, SettingRow } from "@/features/forms/publish/ui";
import { updateLandingSettings } from "../api";
import { displayHost } from "@/features/domains/model";
import { adMatchRow, lpOntologyStatus } from "../model";

/**
 * 这页在本体里（静态稿 07 右上，设计 §8「本体」、§14-4）：
 *   - 对象：发布时写「落地页」对象，每天的数据写「落地页每日数据」；类型还在本体草稿里时说清楚并给去本体的入口；
 *   - 转化目标：一句话，写进对象（「今天」和规则说「提交率」时知道转化指什么）；
 *   - 广告落地页匹配：只在本体里真有地址对上这页的广告对象时显示（没有就不放这一行）。
 */
export function OntologySection({ record, canEdit, onRecord }: { record: LandingPageRecord; canEdit: boolean; onRecord: (r: LandingPageRecord) => void }) {
  const published = record.publishedVersion !== null;
  const onto = useOntologyTypes(`${record.publishedVersion}:${record.updatedAt}`);
  const status = lpOntologyStatus({ published, onto: onto ?? null });
  const ad = adMatchRow(record.adMatch);
  const tone = status.state === "live" ? "text-ok-fg" : status.state === "draft" || status.state === "missing" ? "text-warn-fg" : "text-ink-3";
  return (
    <Section title={t("这页在本体里")} description={t("发布后这页和它每天的数据进本体，「今天」、指标和自动规则能直接用。")}>
      <div className="flex min-w-0 flex-col gap-3" data-lp-ontology={status.state}>
        <SettingRow
          label={t("对象")}
          hint={<span className={cn(onto === undefined && published ? "text-ink-3" : tone)}>{onto === undefined && published ? t("正在查看本体…") : status.text}</span>}
        >
          {status.state === "live" && (
            <Button variant="ghost" size="sm" onClick={() => go({ name: "ontologyCore", tab: "objects", type: "landing_page" })} data-lp-onto-open>
              <ArrowUpRight />
              {t("在本体里看")}
            </Button>
          )}
          {(status.state === "draft" || status.state === "missing") && (
            <Button variant="secondary" size="sm" onClick={() => go({ name: "ontologyCore", open: "pending" })}>
              <ArrowUpRight />
              {t("去本体")}
            </Button>
          )}
        </SettingRow>
        <GoalRow record={record} canEdit={canEdit} onRecord={onRecord} />
        {ad && (
          <>
            <SettingRow label={t("广告落地页匹配")} hint={ad.text}>
              <span className="rounded-full bg-ok-bg px-2 py-0.5 text-micro text-ok-fg" data-lp-ad-match>
                {t("已对上")}
              </span>
            </SettingRow>
            <p className="m-0 border-l-2 border-accent-ink pl-3 text-caption text-ink-2">
              {t("对上之后，「今天」能说「这页昨天的提交率比上周低 30%」，自动规则可以「提交率骤降时提醒并准备暂停广告」。")}
            </p>
          </>
        )}
      </div>
    </Section>
  );
}

/** 转化目标：失焦或回车时保存（立即生效，下次写本体时带上） */
function GoalRow({ record, canEdit, onRecord }: { record: LandingPageRecord; canEdit: boolean; onRecord: (r: LandingPageRecord) => void }) {
  const [goal, setGoal] = useState(record.settings.goal ?? "");
  useEffect(() => setGoal(record.settings.goal ?? ""), [record.settings.goal]);
  const save = async () => {
    const v = goal.trim();
    if (v === (record.settings.goal ?? "")) return;
    try {
      onRecord(await updateLandingSettings(record.id, { goal: v }));
      toast.success(t("转化目标已保存"));
    } catch (e) {
      toast.error((e as Error).message);
      setGoal(record.settings.goal ?? "");
    }
  };
  return (
    <SettingRow label={t("转化目标")} hint={t("访客做了什么算转化，写一句话，例如「领取试用装 = 提交表单」")} htmlFor="lp-goal">
      <Input
        id="lp-goal"
        className="h-8 w-56"
        value={goal}
        maxLength={200}
        disabled={!canEdit}
        placeholder={t("例：领取试用装")}
        onChange={(e) => setGoal(e.target.value)}
        onBlur={() => void save()}
        onKeyDown={(e) => e.key === "Enter" && (e.currentTarget as HTMLInputElement).blur()}
        data-lp-goal
      />
    </SettingRow>
  );
}

/**
 * 网站数据：「数据」页是 Kumi 自己记的打开、CTA 点击与表单提交；访问、点击、热图在 Ptengine 里看——页面发到绑了档案的客户域名就自动带上追踪代码
 * （采集状态写在「地址」里）。
 */
export function SiteData({ record }: { record: LandingPageRecord }) {
  return (
    <section aria-labelledby="lp-site-data" className="flex min-w-0 flex-col gap-1.5 rounded-lg border border-border-soft bg-surface px-4 py-3" data-lp-site-data={record.domain ? "domain" : "kumi"}>
      <h3 id="lp-site-data" className="m-0 text-ui font-medium text-ink">
        {t("网站数据")}
      </h3>
      <p className="m-0 text-caption text-ink-3">
        {record.domain
          ? t("页面在 {host} 上，自动带着域名所属 Ptengine 档案的追踪代码：访问、点击、热图在 Ptengine 里看。这里的「数据」是 Kumi 自己记的打开、CTA 点击和表单提交。", { host: displayHost(record.domain.host).primary })
          : t("「数据」里是 Kumi 自己记的打开、CTA 点击和表单提交。把页面发到绑了 Ptengine 档案的域名后，自动带上追踪代码，访问、点击、热图在 Ptengine 里看。")}
      </p>
    </section>
  );
}
