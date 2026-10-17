// 冒烟：确认决策模型可用、记录实际 model id 与延迟（不打印 key）
// 用法：npx tsx smoke.ts "<model,model,...>"
import "./env.ts";
import { jev } from "./jev.ts";

const ctx = {
  state: { message: "上周各渠道的花费是多少？" },
  questions: {
    kind: { type: "choice" as const, instructions: "What does the user ask for?", criteria: { metric: "A single number or metric lookup", analysis: "An open-ended analysis or explanation", build: "Build something" } },
    simple: { type: "bool" as const, instructions: "Is this a simple lookup?", criteria: { true: "Simple lookup", false: "Needs reasoning" } },
    difficulty: { type: "score" as const, instructions: "How hard is this question to answer well?", criteria: ["trivial", "easy", "moderate", "hard", "very hard"] },
  },
};
for (const model of (process.argv[2] || "~typesafe/jev-latest,typesafe/jev-1.14,typesafe/jev-1.13").split(",")) {
  for (let i = 0; i < Number(process.argv[3] || 4); i++) {
    const c = await jev(ctx, { model });
    console.log(JSON.stringify({ requested: model, served: c.servedModel, ms: Math.round(c.ms), stop: c.result.stopReason, err: c.result.errorMessage?.slice(0, 900), tokens: c.inputTokens, usd: c.usd, credits: c.credits, answers: c.result.answers }));
  }
}
process.exit(0);
