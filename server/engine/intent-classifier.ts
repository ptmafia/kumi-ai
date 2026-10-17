// 意图判断分类器的 Key 解析与连接池（决策服务 server/engine/decide/ 用，原 feat/jev-ontology-pick 的 intent-classifier 已泛化成 decide/；评估 docs/product-review/jev-decisions/README.md）。
// 题目、预算、开关、计量与 span 在 decide/ 里；这里只回答「这次能不能问、用哪把 Key、走哪个出口」。
//
// 模型：Jev（TypeSafe System One，经 OpenRouter 的 /systemone；只回答带概率的 choice / bool / score，不生成文字，按输入 tokens 计价）。
//   KUMI_JEV_MODEL 可改，默认 typesafe/jev-1.14（评估用的版本；~typesafe/jev-latest 跟最新版，换版本前应重跑 eval-a-ontology.ts）。
// Key 从哪来（谁也没有时 status = unavailable，调用方交给主模型）：
//   1. 平台托管（优先）：global 区配了 KUMI_MODEL_KEY_OPENROUTER，且这个工作空间现在能用 Kumi 模型（canStart：没暂停、没逾期、还有积分）。
//      Key 只在 kumi-catalog.ts 的 kumiClassify 里现取（与 Kumi 模型同一条例外）；按目录价折积分扣（managed）。
//   2. 这次运行用的模型连接本身是 OpenRouter：用它的 Key（服务端进程内解密，只在这次调用的闭包里）；计量照记、不扣积分（自带 Key）。
//   3. 工作空间里发起人看得到的其他 OpenRouter 连接（按建立先后取第一个），同 2。
// 计量：每次调用一行 usage_events，来源 intent（界面名「意图判断」），成本按 Jev 目录价（0.042 美元 / 百万输入 tokens）直接算。
// Key 不进日志：错误文本先去掉 Key 再往外给；span / 计量里只有模型名、耗时、tokens。
import type { ClassifierApi, ClassifierContext, ClassifierModel, ClassifierOptions, ClassifierResult } from "@earendil-works/pi-ai";
import type { Context } from "../store.ts";
import type { ClassifyFn } from "./durable/classifier.ts";
import https from "node:https";
import { decideMode } from "./decide/index.ts";

/**
 * 意图判断专用的长连接池：Node 全局连接池空闲 5 秒就关，两条消息之间通常更久，每次都要重新握手（实测冷连接多约 200ms，
 * 评估 p50 380ms → 线上 570ms、过半超 600ms 预算）。这里空闲 60 秒才关，再配合运行开始时的预热（warmIntentConnection）。
 */
export const intentAgent = new https.Agent({ keepAlive: true, keepAliveMsecs: 15_000, timeout: 60_000, maxSockets: 16, scheduling: "lifo" });

export const INTENT_MODEL_DEFAULT = "typesafe/jev-1.14";
/** Jev 的目录价（美元 / 百万输入 tokens；输出免费），与 pi-ai 内置 OpenRouter 目录的 ~typesafe/jev-latest 一致 */
export const JEV_INPUT_PRICE = 0.042;
const OPENROUTER_BASE = "https://openrouter.ai/api/v1";

/** 这次用哪个分类模型（KUMI_JEV_MODEL，默认 typesafe/jev-1.14） */
export const intentModelId = (): string => (process.env.KUMI_JEV_MODEL ?? "").trim() || INTENT_MODEL_DEFAULT;

export function intentModel(id = intentModelId(), baseUrl = OPENROUTER_BASE): ClassifierModel<ClassifierApi> {
  return {
    type: "classifier",
    id,
    name: id,
    api: "typesafe-system-one",
    provider: "openrouter",
    baseUrl,
    input: ["text"],
    cost: { input: JEV_INPUT_PRICE, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 32000,
  } as ClassifierModel<ClassifierApi>;
}

/** 一个能用的分类器：classify 里已经绑好 Key（调用方拿不到）；managed = 平台托管、按积分扣 */
export type IntentClassifier = {
  classify: ClassifyFn;
  model: ClassifierModel<ClassifierApi>;
  via: "platform" | "connection" | "test";
  managed: boolean;
  /** 计量记在哪条连接上（平台托管没有连接：null） */
  providerId: string | null;
};

let testClassifier: ((ctx: Context) => IntentClassifier | null) | null = null;
/** 测试用：换成假分类器（返回 null = 这个工作空间没有分类器）；传 null 恢复 */
export function _setIntentClassifierForTests(fn: ((ctx: Context) => IntentClassifier | null) | null): void {
  testClassifier = fn;
}

/** 用连接的 Key 调 System One（Key 只在这个闭包里；错误文本里出现 Key 时去掉） */
function connectionClassify(key: string): ClassifyFn {
  return async (model, context, options) => {
    const [{ classify }, { llmFetch }] = await Promise.all([import("@earendil-works/pi-ai/api/typesafe-system-one"), import("../network.ts")]);
    const { apiKey: _ignored, fetch: _fetch, ...rest } = (options ?? {}) as ClassifierOptions;
    const f = ((u: string, init: RequestInit) => llmFetch(u, { ...(init as object), agent: intentAgent })) as typeof fetch;
    const r: ClassifierResult = await classify({ ...model, api: "typesafe-system-one" } as ClassifierModel<"typesafe-system-one">, context as ClassifierContext, { ...rest, apiKey: key, fetch: f });
    if (r.errorMessage) r.errorMessage = r.errorMessage.split(key).join("[redacted]");
    return r;
  };
}

/** 连接上的 OpenRouter 地址（自定义了 baseUrl 的照用；空 = 官方地址） */
const openrouterBase = (data: { baseUrl?: unknown } | undefined) => String(data?.baseUrl ?? "").trim().replace(/\/+$/, "") || OPENROUTER_BASE;

/**
 * 这次运行能用的分类器（顺序见文件头）；没有返回 null。runProviderId 是这次运行用的模型连接。
 * 不抛错：读连接、查积分出错都当作这一档不可用。
 */
export async function resolveIntentClassifier(ctx: Context, runProviderId?: string | null): Promise<IntentClassifier | null> {
  if (testClassifier) return testClassifier(ctx);
  const id = intentModelId();
  const { managedClassifierAvailable, managedClassifierBaseUrl, kumiClassify } = await import("../billing/kumi-catalog.ts");
  if (managedClassifierAvailable()) {
    const { canStart } = await import("../billing/credits.ts");
    const ok = await canStart(ctx, { managed: true }).then(
      () => true,
      () => false,
    );
    if (ok) return { classify: kumiClassify, model: intentModel(id, managedClassifierBaseUrl()), via: "platform", managed: true, providerId: null };
  }
  const { resource, resources, resourceSecret } = await import("../store.ts");
  const trusted = { ...ctx, trusted: true };
  const candidates: { id: string; data?: { protocol?: unknown; baseUrl?: unknown } }[] = [];
  if (runProviderId && runProviderId !== "demo") {
    const p = await resource(trusted, runProviderId, "provider").catch(() => null);
    if (p?.data?.protocol === "openrouter") candidates.push(p);
  }
  if (!candidates.length) {
    const list = await resources(ctx, "provider").catch(() => []);
    const ors = list.filter((p) => p.data?.protocol === "openrouter").sort((a, b) => Number(a.createdAt ?? 0) - Number(b.createdAt ?? 0));
    candidates.push(...ors);
  }
  for (const p of candidates) {
    const key = await resourceSecret(trusted, p.id).catch(() => "");
    if (key) return { classify: connectionClassify(key), model: intentModel(id, openrouterBase(p.data)), via: "connection", managed: false, providerId: p.id };
  }
  return null;
}

const lastWarm = new Map<string, number>();
/**
 * 运行开始时预热到分类器的连接（wiring 在 resolveKumiConfig 之后调用，和其余启动步骤并行）：提交时要问决策服务（intent / route 没关，
 * 或看得到的本体至少两套、可能要选场景）、有分类器时，经 intentAgent 发一个 HEAD 把 DNS / TCP / TLS 先做掉；同一地址 20 秒内只预热一次。
 * 不带 Key、不计量，失败忽略。
 */
export function warmIntentConnection(ctx: Context, cfg: { providerId?: string; ontology?: { ids?: string[] } }): void {
  if (testClassifier) return;
  const pick = decideMode("ontology_pick") !== "off" && (cfg.ontology?.ids?.length ?? 0) >= 2;
  if (!pick && decideMode("intent") === "off" && decideMode("route") === "off") return;
  void (async () => {
    const c = await resolveIntentClassifier(ctx, cfg.providerId);
    if (!c) return;
    const origin = new URL(c.model.baseUrl).origin;
    const now = Date.now();
    if (now - (lastWarm.get(origin) ?? 0) < 20_000) return;
    lastWarm.set(origin, now);
    const { llmFetch } = await import("../network.ts");
    const res = await llmFetch(origin + "/api/v1", { method: "HEAD", agent: intentAgent, timeoutMs: 3000 });
    await res.arrayBuffer().catch(() => undefined);
  })().catch(() => undefined);
}

/** 一次分类的成本（微美元，向上取整）：Jev 只按输入 tokens 计价 */
export function intentCostMicros(model: Pick<ClassifierModel<ClassifierApi>, "cost">, usage: { input: number; output?: number } | undefined): number {
  if (!usage) return 0;
  return Math.ceil(Math.max(0, usage.input) * model.cost.input + Math.max(0, usage.output ?? 0) * model.cost.output);
}
