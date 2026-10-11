// 改进建议的每日步骤与自动规则的事件来源（P1 E1）：server/ontology/jobs.ts 导入，和其他定时任务一起登记。
// - gaps：processGaps（每个已发布的本体每天 08:30，本体时区；公共本体「检查变化」也会跑一次）
// - benchmark：从真实提问补基准题（E5 的 supplementBenchmark），结果写成一条提醒
// - 自动规则 when.gap：newProposedGaps
import { registerDailyStep, setGapSource } from "./rules.ts";
import { newProposedGaps, processGaps, supplementAndReport } from "./gaps.ts";

registerDailyStep("gaps", (ctx, ontologyId, now) => processGaps(ctx, ontologyId, now));
registerDailyStep("benchmark", (ctx, ontologyId, now) => supplementAndReport(ctx, ontologyId, now));
setGapSource(newProposedGaps);
