// 测试用的意图判断（server/engine/decide/kinds/intent.ts）：按用户的这句话回答 intent 这道题，别的题不答（读成拿不准，等同交给主模型）。
// 用法：const fi = await useFakeIntent(); fi.set("帮我把 Meta 接上", { "connect_platform:meta": 0.95 }); … fi.clear();
import type { ClassifierContext, ClassifierResult } from "@earendil-works/pi-ai";

export async function useFakeIntent(): Promise<{ set: (message: string, probs: Record<string, number>) => void; clear: () => void; asked: string[]; uninstall: () => void }> {
  const ic = await import("../../server/engine/intent-classifier.ts");
  const answers = new Map<string, Record<string, number>>();
  const asked: string[] = [];
  const classify = async (m: { id: string }, context: ClassifierContext): Promise<ClassifierResult> => {
    const message = String((context.state as { message?: unknown }).message ?? "");
    const out: ClassifierResult["answers"] = {};
    if (context.questions.intent) {
      asked.push(message);
      const probs = answers.get(message.trim());
      if (probs) {
        const choice = Object.entries(probs).sort((a, b) => b[1] - a[1])[0][0];
        out.intent = { type: "choice", choice, probabilities: probs, confidence: 0.9 } as never;
      }
    }
    return { api: "typesafe-system-one", provider: "openrouter", model: m.id, answers: out, stopReason: "stop", usage: { input: 100, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 100, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, timestamp: Date.now() } as ClassifierResult;
  };
  ic._setIntentClassifierForTests(() => ({ classify: classify as never, model: ic.intentModel(), via: "test", managed: false, providerId: null }));
  return {
    set: (message, probs) => void answers.set(message.trim(), probs),
    clear: () => answers.clear(),
    asked,
    uninstall: () => ic._setIntentClassifierForTests(null),
  };
}
