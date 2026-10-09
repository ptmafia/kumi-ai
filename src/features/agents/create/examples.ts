// 新建页「常见场景」（spec 2026-10-09-agent-create §2.3）：点一下把完整描述填进输入框当起点。示例只是文字，不绑定能力——
// 能力由起草按这个工作空间实际有的挑。
import type { ComponentType } from "react";
import { ChartColumn, Eye, FileText, LayoutTemplate, Megaphone, PenLine } from "lucide-react";
import { msg } from "../../../../shared/i18n/index.ts";

export type Example = { id: string; icon: ComponentType<{ className?: string }>; title: string; blurb: string; text: string };

export const EXAMPLES: Example[] = [
  {
    id: "campaign",
    icon: Megaphone,
    title: msg("活动策划"),
    blurb: msg("按目标和预算出方案、时间线和预算表"),
    text: msg("帮我策划营销活动：先问清活动目标、目标人群、预算和时间，然后给出活动主题、时间线、渠道组合和预算拆分，预算拆分做成表格。"),
  },
  {
    id: "channels",
    icon: ChartColumn,
    title: msg("渠道效果分析"),
    blurb: msg("找出花费高、转化低的渠道"),
    text: msg("每周汇总各投放渠道的花费、点击和转化，算出每个渠道的转化成本和环比变化，找出花费高、转化低的渠道并给出调整建议。"),
  },
  {
    id: "copy",
    icon: PenLine,
    title: msg("文案审核"),
    blurb: msg("按品牌语气和合规要求逐条改"),
    text: msg("审核营销文案：按我们的品牌语气、禁用词和广告法要求逐条检查，标出问题、说明原因，并给出改好的版本。"),
  },
  {
    id: "landing",
    icon: LayoutTemplate,
    title: msg("落地页诊断"),
    blurb: msg("定位转化下降的页面和环节"),
    text: msg("诊断落地页转化：对比最近两周各落地页的访问、跳出和转化，定位转化下降的页面和环节，给出可以马上做的改进清单。"),
  },
  {
    id: "weekly",
    icon: FileText,
    title: msg("周报汇总"),
    blurb: msg("汇总关键指标，生成可分享的周报"),
    text: msg("每周一汇总上周的关键营销指标（流量、线索、转化、花费），和前一周对比，写成一页可以直接分享给团队的周报。"),
  },
  {
    id: "competitors",
    icon: Eye,
    title: msg("竞品监测"),
    blurb: msg("整理竞品活动、价格和内容的变化"),
    text: msg("监测主要竞品：整理它们最近的营销活动、价格调整和社媒内容变化，按影响大小排序，说明我们该怎么应对。"),
  },
];
