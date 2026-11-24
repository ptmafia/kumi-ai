import type { LandingPageRecord } from "../../../../shared/landing-pages/api.ts";
import { AbTestSection } from "@/features/abtests/AbTestSection";
import { useAbTests } from "@/features/abtests/useAbTests";
import { useDomainList } from "@/features/domains/DomainList";
import { OnsitePageSection } from "@/features/onsite/Touchpoints";
import { connectPending, PtengineConnect, useLandingAnalysis } from "../analytics/PtengineSection";

/**
 * 落地页的「优化」页签（#/landing-pages/:id/optimize）：让这页转化更好的两件事放在一起——
 *   顶部：页面还没接上 Ptengine 时的前提卡（发布到你的域名 → 域名归到档案 → 档案开始采集；与「数据」页签同一张卡、同一组动作），接上了不显示；
 *   下面：「A/B 测试」与「站内触达」并排（lg 两栏，窄时一栏），各自一句场景说明、进行中 / 草稿 / 已结束、新建。
 * 「发布」「发布到我的域名」交给外层：切到发布页签，打开发布框 / 滚到地址行并展开域名下拉。
 */
export function LandingPageOptimizePage({ record, canEdit, onPublish, onPickDomain }: { record: LandingPageRecord; canEdit: boolean; onPublish: () => void; onPickDomain: () => void }) {
  const ab = useAbTests(record.id);
  const domains = useDomainList(false);
  const analysis = useLandingAnalysis(record);
  // 前提卡在时它的按钮是这一页的主按钮，两块里的按钮（新建、改版本 B……）都退成次按钮；
  // 接 Ptengine 的情况还没取到（null）时两块按加载中，取不到时（前提卡写原因给重试）按没有前提卡
  const pending = analysis.state ? connectPending(analysis) : analysis.error ? false : null;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto" data-lp-optimize-page>
      <div className="mx-auto flex w-full max-w-[1120px] min-w-0 flex-col gap-4 px-4 pt-5 pb-16 md:px-6">
        <PtengineConnect record={record} analysis={analysis} domainsEnabled={domains.data ? domains.enabled : domains.error ? false : null} onPublish={onPublish} onPickDomain={onPickDomain} />
        <div className="grid min-w-0 grid-cols-1 items-start gap-4 lg:grid-cols-2">
          <AbTestSection ab={ab} record={record} canEdit={canEdit} yieldPrimary={pending} connectKey={analysis.state ? `${analysis.state.state}:${analysis.state.profile?.id ?? ""}` : undefined} onPublish={onPublish} onPickDomain={onPickDomain} />
          <OnsitePageSection record={record} canEdit={canEdit} yieldPrimary={pending} />
        </div>
      </div>
    </div>
  );
}
