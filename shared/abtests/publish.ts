/**
 * 发布 A/B 测试（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 22；设计 §4.2、§4.6；检查点 CP-8、CP-11、CP-15）的共用契约：
 * 发布确认卡的数据（界面的发布对话框与 Agent 的 forced 确认卡是同一份，src/features/abtests/PublishCard.tsx）、后台编排的步骤与它们的叫法。
 *
 * 编排（server/abtests/publish.ts，后台任务 lp_abtest_publish，可恢复）一步步记在 ab_tests.stage 上：
 *   deploy  按两个版本的并集重新部署页面（页面照常显示原版：只多了版本 B 要用的样式、图片、组件脚本）；
 *   changes 生成改动清单（按 data-pt-id 的块级差分）；
 *   create  在 Ptengine 建 A/B 测试的草稿（幂等键 = 测试 + 版本 B 修订号 + 这次发布的编号；崩溃 / 超时后按幂等键找回，不重复建）；
 *   verify  回读 Ptengine 里版本 B 的改动条数（对不上先重写一次改动，还对不上就停在这一步，不发布）；
 *   goal    绑定转化目标（CP-8：页面目标映射成 ptengine.track 事件对应的 Ptengine 目标；没有时用档案已有的目标；都没有在发布前就拦下）；
 *   publish 发布（对真实访客生效），之后测试进入「测试中」。
 * 任一步失败：停在那一步，记下原因，等人「重试」（从这一步接着做）或「放弃发布」（删掉 Ptengine 里的草稿、页面恢复单版、测试回到草稿）。
 * 界面只叫「A/B 测试 / 测试」。
 */
import { msg, translate, type Locale } from "../i18n/index.ts";
import type { AbDiffProblem } from "./diff.ts";
import type { AbEngageVersion, AbGoal } from "./schema.ts";

export const AB_PUBLISH_STAGES = ["deploy", "changes", "create", "verify", "goal", "publish"] as const;
export type AbPublishStage = (typeof AB_PUBLISH_STAGES)[number];
/** 放弃发布的两步：删 Ptengine 里的草稿 → 页面恢复单版编译（测试先回到草稿再重新部署） */
export const AB_DISCARD_STAGES = ["discard_delete", "discard_redeploy"] as const;
export type AbDiscardStage = (typeof AB_DISCARD_STAGES)[number];
export const isPublishStage = (s: unknown): s is AbPublishStage => AB_PUBLISH_STAGES.includes(s as AbPublishStage);

/** 步骤的叫法（进度条与失败说明；界面按语言翻译） */
export const AB_STAGE_LABEL: Record<AbPublishStage | AbDiscardStage, string> = {
  deploy: msg("abtest-stage::按两个版本重新部署页面"),
  changes: msg("abtest-stage::生成版本 B 的改动"),
  create: msg("abtest-stage::在 Ptengine 建测试草稿"),
  verify: msg("abtest-stage::核对 Ptengine 里的改动"),
  goal: msg("abtest-stage::绑定转化目标"),
  publish: msg("abtest-stage::发布给真实访客"),
  discard_delete: msg("abtest-stage::删掉 Ptengine 里的草稿"),
  discard_redeploy: msg("abtest-stage::页面恢复成只有原版"),
};

/** 生效文案（CP-11：Ptengine 答复前不写具体分钟数） */
export const AB_EFFECT_NOTE = msg("发布后通常几分钟内生效。");

/** 目标映射的结论（CP-8） */
export type AbGoalBinding = {
  /** 设置里选的目标 */
  goal: AbGoal;
  /** 给人看的名字（「Kumi 表单提交」「点击『立即领取』」或 Ptengine 目标名） */
  label: string;
  /** 绑定的 Ptengine 目标（档案 List-Catalog kind=goals 的 goal_id 与来源） */
  ptengine: { id: string; name: string; source: "ptx" | "pti" };
  /** event：页面目标按 ptengine.track 事件对上了档案里的目标；existing：直接选的档案已有目标 */
  via: "event" | "existing";
  /** 页面目标对应的事件名（via = event 时） */
  event: string | null;
};

/** 发布被拦下的原因（阻止项）：code 给程序判断，text 按界面语言写好 */
export type AbPublishBlock = { code: string; text: string; details?: Record<string, unknown> };

/**
 * 发布确认卡（GET /ab-tests/:id/publish-plan；Agent 的 abtest_publish 确认卡 preview.data 是同一份）。
 * fingerprint：卡上内容的指纹（版本 B 修订号、设置、档案、改动清单、目标）；确认时带回，期间变了就不按旧卡发布（409 abtest_plan_changed）。
 */
export type AbPublishPlan = {
  testId: string;
  name: string;
  pageId: string;
  pageName: string;
  /** 被测页面的地址（客户域名） */
  url: string | null;
  profile: { id: string; name: string; sid: string };
  engageVersion: AbEngageVersion;
  traffic: { control: number; b: number };
  antiFlicker: boolean;
  goal: AbGoalBinding | null;
  /** 选着的目标的叫法（对上了 Ptengine 目标时就是 goal.label；没对上时也写出来，卡上标「还没对上」；还没选为 null） */
  goalLabel: string | null;
  /** 改了哪几块（人话，shared/abtests/diff.ts summaryLines） */
  summary: string[];
  changeCount: number;
  /** 提醒（不挡发布）：原版有没发布的改动、没写假设、防闪烁关着、胜率门槛低、目标用的是档案已有目标而不是页面事件…… */
  warnings: string[];
  /** 阻止项：非空时不能发布（卡上写原因，不给发布按钮；Agent 不出确认卡、原因交给模型） */
  blocking: AbPublishBlock[];
  /** 是不是接着上次没做完的发布（失败后重试）：确认卡写「从『…』这一步接着做」 */
  resumeFrom: AbPublishStage | null;
  fingerprint: string;
};

/** 测试视图里的发布进度（AbTestView.publish；只在发布中 / 放弃发布中有） */
export type AbPublishProgress = {
  action: "publish" | "discard";
  /** 现在在哪一步（失败时 = 失败的那一步） */
  stage: AbPublishStage | AbDiscardStage | null;
  /** 做完了的步骤 */
  done: (AbPublishStage | AbDiscardStage)[];
  /** 失败：哪一步、原因（按界面语言）、错误码；null = 还在做。失败时界面一律给「重试」（从这一步接着做）与「放弃发布」 */
  failed: { stage: AbPublishStage | AbDiscardStage; code: string; message: string; /** 停在「发布」这一步但 Ptengine 里其实已在投放：只给「重试」（跳过发布进入测试中），不给放弃 */ liveInPtengine: boolean } | null;
  /** 后台还在跑（失败后等人决定时 false） */
  running: boolean;
};

const PROBLEM = {
  block_too_large: msg("「{name}」太大（{kb} KB，上限 {limit} KB）：把这一块拆小一些"),
  changes_too_large: msg("版本 B 的改动合计太大（{kb} KB，上限 {limit} KB）：一次少改几块"),
  block_unaddressable: msg("「{name}」在页面里定位不到（编号重复或不合规）：在版本 B 里重新放一次这一块"),
  no_anchor: msg("「{name}」前后没有能对齐的区块，Ptengine 不知道把它放在哪：把它挪到两个版本都有的区块旁边"),
  block_has_script: msg("「{name}」里有脚本，Ptengine 换进去的块不会执行脚本：去掉脚本或换成组件"),
  no_changes: msg("版本 B 和原版一样：先在版本 B 里改要测的块"),
};

/** 改动清单的问题 → 一句人话（确认卡的阻止项） */
export function problemText(p: AbDiffProblem, ui: Locale): string {
  const kb = (n: number) => Math.ceil(n / 1024);
  switch (p.kind) {
    case "block_too_large":
      return translate(ui, PROBLEM.block_too_large, { name: p.name, kb: kb(p.bytes), limit: kb(p.limit) });
    case "changes_too_large":
      return translate(ui, PROBLEM.changes_too_large, { kb: kb(p.bytes), limit: kb(p.limit) });
    case "no_changes":
      return translate(ui, PROBLEM.no_changes);
    default:
      return translate(ui, PROBLEM[p.kind], { name: p.name });
  }
}
