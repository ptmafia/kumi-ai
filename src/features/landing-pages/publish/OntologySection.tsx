import { useEffect, useState } from "react";
import { toast } from "sonner";
import { ArrowUpRight, BellPlus } from "lucide-react";
import type { LandingPageRecord } from "../../../../shared/landing-pages/api.ts";
import { go } from "@/app/useRoute";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { useOntologyTypes } from "@/features/forms/publish/DataSection";
import { Section, SettingRow } from "@/features/forms/publish/ui";
import { landingAnalysis, updateLandingSettings } from "../api";
import { adMatchRow, lpOntologyStatus } from "../model";

/**
 * 这页在本体里（静态稿 07 右上，设计 §8「本体」、§14-4）：
 *   - 对象：发布时写「落地页」对象，每天的数据写「落地页每日数据」；类型还在本体草稿里时说清楚并给去本体的入口；
 *   - 转化目标：一句话，写进对象（「今天」和规则说「提交率」时知道转化指什么）；
 *   - 区块指标：本体里有「落地页区块」、这页的区块数据接上了才显示「已接上 N 个区块」（Task 17）；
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
        <BlockMetricsRow record={record} hasType={!!onto?.published.includes(BLOCK_TYPE_NAME)} canEdit={canEdit} />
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

/** 本体里的「落地页区块」类型（Ptengine 数据包 v3，server/ontology/packs/ptengine.ts BLOCK_TYPE） */
const BLOCK_TYPE_NAME = "landing_page_block";

/**
 * 区块指标（Task 17）：本体里有「落地页区块」、这页的区块数据接上了（分析状态到了区块级，Ptengine 里放着线上这一版的区块配置）才显示，
 * 写接上了几个区块；没接上时不放这一行（「Ptengine 分析」那一区说清楚差什么），不放假数据。
 */
function BlockMetricsRow({ record, hasType, canEdit }: { record: LandingPageRecord; hasType: boolean; canEdit: boolean }) {
  const published = record.publishedVersion !== null;
  const [n, setN] = useState<number | null>(null);
  useEffect(() => {
    if (!hasType || !published) return setN(null);
    let alive = true;
    landingAnalysis(record.id).then(
      (s) => alive && setN(s.level === "blocks" && s.blocks ? s.blocks : null),
      () => alive && setN(null),
    );
    return () => {
      alive = false;
    };
  }, [record.id, record.publishedVersion, hasType, published]);
  if (n === null) return null;
  // 建提醒：和别处一样在对话里建（create_rule 出确认卡），这里替他把那句话写好、预填进首页输入框（不自动发送）。
  // 条件：这页任何一块流失率比上一版高 10 个百分点以上、且这一版曝光不少于 100 次（样本不足的不提醒）
  const ask = t("落地页「{name}」任何一块的流失率比上一版高 10 个百分点以上、且这一版曝光不少于 100 次时提醒我（落地页区块：metric('block_exit_rate_change') >= 10 && impressions >= 100 && page_id == \"{id}\"）", { name: record.name, id: record.id });
  return (
    <SettingRow label={t("区块指标")} hint={t("已接上 {n} 个区块：每块的曝光率、平均停留、流失率和与上一版的对比都在本体里，「今天」和自动规则能直接用（例如：哪一块流失率比上一版高 10 个百分点以上就提醒）。", { n })}>
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
        {canEdit && (
          <Button variant="secondary" size="sm" onClick={() => go({ name: "home", ask })} data-lp-onto-blocks-rule>
            <BellPlus />
            {t("建一条提醒")}
          </Button>
        )}
        <Button variant="ghost" size="sm" onClick={() => go({ name: "ontologyCore", tab: "objects", type: BLOCK_TYPE_NAME, eq: ["page_id", record.id] })} data-lp-onto-blocks={n}>
          <ArrowUpRight />
          {t("在本体里看")}
        </Button>
      </div>
    </SettingRow>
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
