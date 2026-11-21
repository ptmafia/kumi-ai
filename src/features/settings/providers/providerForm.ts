import type { CatalogProvider, OpenRouterModel, Resource } from "../../../../shared/types";
import type { Pill } from "@/components/ResourceRow";
import { t } from "@/lib/i18n";
import { connectionUrlOf, originOf } from "../../../../shared/connection-secret.ts";
import { pickDefaultProvider } from "../../../../shared/default-model.ts";
import { assistantSettingsOf } from "../../../../shared/assistant.ts";

/** 模型连接（spec §12.2、基线 §6）：列表标签与抽屉表单。数字字段在表单里存文本，保存时才转成数字，清空不会变成 0。 */
export type Protocol = "openai" | "anthropic" | "openrouter" | "builtin";
export const PROTOCOL_LABEL: Record<Protocol, string> = { openai: t("OpenAI 兼容"), anthropic: "Anthropic", openrouter: "OpenRouter", builtin: t("内置服务商") };
export const PROTOCOL_OPTIONS: { value: Protocol; label: string }[] = [
  { value: "builtin", label: t("常用服务商（从列表选）") },
  { value: "openai", label: t("OpenAI / OpenAI 兼容接口") },
  { value: "anthropic", label: "Anthropic Messages" },
  { value: "openrouter", label: "OpenRouter" },
];
export const BASE_URL: Record<Protocol, string> = {
  openai: "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com",
  openrouter: "https://openrouter.ai/api/v1",
  // 内置目录：Base URL 由目录决定，表单不填
  builtin: "",
};

export type ProviderDraft = {
  name: string;
  protocol: Protocol;
  /** protocol=builtin：内置目录里的 provider id */
  builtinProvider: string;
  baseUrl: string;
  model: string;
  secret: string;
  contextWindow: string;
  inputCost: string;
  outputCost: string;
  cacheRetention: "short" | "long" | "none";
  maxRetries: string;
  supportsReasoning: boolean;
  supportsImages: boolean;
  /** 能出图（图像生成）与出图用的模型 ID（设计 2026-11-19 §1「生图」） */
  imageGeneration: boolean;
  imageModel: string;
};
export type ProviderField = keyof ProviderDraft;
export type ProviderErrors = Partial<Record<ProviderField, string>>;
/** 会出错的字段按页面顺序排列，值是控件的 DOM id：点「保存」时聚焦第一个出错的字段。 */
export const PROVIDER_FIELD_DOM: [ProviderField, string][] = [
  ["name", "provider-name"],
  ["builtinProvider", "provider-builtin-provider"],
  ["baseUrl", "provider-baseurl"],
  ["model", "provider-model"],
  ["secret", "provider-secret"],
  ["contextWindow", "provider-context"],
  ["inputCost", "provider-input-cost"],
  ["outputCost", "provider-output-cost"],
  ["maxRetries", "provider-max-retries"],
  ["imageModel", "provider-image-model"],
];

/**
 * 能不能提交（与 connections/form.ts 的 canSubmitConnection 同一套判断）：抽屉没有打开（包括正在播退场动画）、
 * 只读、正在保存/测试、或已有连接但没有改动时，按 Enter 或点「保存」都不该发起请求；这条连接在别处被删掉了
 * （终审 I1）时，抽屉留着草稿，但不能再提交。ProviderDrawer 的 onSubmit 和「保存」按钮的 disabled 共用这个判断。
 */
export function canSubmitProvider(state: { deletedElsewhere: boolean; readOnly: boolean; busy: boolean; open: boolean; hasResource: boolean; dirty: boolean }): boolean {
  return state.open && !state.deletedElsewhere && !state.readOnly && !state.busy && (!state.hasResource || state.dirty);
}

const protocolOf = (v: unknown): Protocol => (v === "anthropic" || v === "openrouter" || v === "builtin" ? v : "openai");

export function providerDraftFrom(r: Resource | null): ProviderDraft {
  const d = r?.data ?? {};
  return {
    name: r?.name ?? "",
    protocol: protocolOf(d.protocol),
    builtinProvider: typeof d.builtinProvider === "string" ? d.builtinProvider : "",
    // 新建时给默认地址；已有的连接没带地址（非所有者拿不到，界面扫描 M3）时留空，不能冒出一个默认地址
    baseUrl: d.baseUrl ?? (r ? "" : BASE_URL.openai),
    model: d.model ?? "",
    secret: "",
    contextWindow: String(d.contextWindow ?? 128000),
    inputCost: String(d.inputCost ?? 0),
    outputCost: String(d.outputCost ?? 0),
    cacheRetention: d.cacheRetention === "long" || d.cacheRetention === "none" ? d.cacheRetention : "short",
    maxRetries: String(d.maxRetries ?? 2),
    supportsReasoning: !!d.supportsReasoning,
    supportsImages: !!d.supportsImages,
    imageGeneration: !!d.imageGeneration,
    imageModel: typeof d.imageModel === "string" ? d.imageModel : "",
  };
}

/** 这种连接能不能出图（与服务端 imageGenProtocol 一致）：OpenAI 兼容、OpenRouter，以及内置列表里的这两家 */
export const canGenerateImages = (d: Pick<ProviderDraft, "protocol" | "builtinProvider">): boolean =>
  d.protocol === "openai" || d.protocol === "openrouter" || (d.protocol === "builtin" && (d.builtinProvider === "openai" || d.builtinProvider === "openrouter"));

/**
 * 新建连接的初始表单（走查 K-29）：默认用常用服务商（内置列表）——选服务商和模型、填 API Key 就行，
 * Base URL、上下文窗口、价格、能力都由列表带出。要接自建或别的兼容服务时再切「接口协议」。
 */
export const newProviderDraft = (): ProviderDraft => withProtocol(providerDraftFrom(null), "builtin", true);

/** 只有新建时，切换协议会覆盖 Base URL（基线 §6）；切到内置目录时 Base URL 一律清空。 */
export function withProtocol(d: ProviderDraft, protocol: Protocol, isNew: boolean): ProviderDraft {
  if (protocol === "builtin") return { ...d, protocol, baseUrl: "" };
  return isNew ? { ...d, protocol, baseUrl: BASE_URL[protocol] } : { ...d, protocol };
}

/** 内置目录（spec Phase 6）：选 provider / 模型后自动带出上下文窗口、价格与能力；换 provider 清空模型。 */
export function withBuiltinModel(d: ProviderDraft, providerId: string, modelId: string, catalog: CatalogProvider[]): ProviderDraft {
  const provider = catalog.find((p) => p.id === providerId);
  const model = provider?.models.find((m) => m.id === modelId);
  const base = { ...d, protocol: "builtin" as const, builtinProvider: providerId, baseUrl: "", model: providerId === d.builtinProvider ? modelId : modelId || "" };
  if (!model) return { ...base, model: providerId === d.builtinProvider ? modelId : "" };
  // 连接名称留空（或还是上一次自动填的模型名）时用模型名，少填一项（走查 K-29）；自己写过的名字不动
  const previous = catalog.find((p) => p.id === d.builtinProvider)?.models.find((m) => m.id === d.model)?.name;
  const autoName = !d.name.trim() || d.name === previous;
  return {
    ...base,
    name: autoName ? model.name : d.name,
    model: model.id,
    contextWindow: String(model.contextWindow),
    inputCost: String(model.cost.input),
    outputCost: String(model.cost.output),
    supportsReasoning: model.reasoning,
    supportsImages: model.input.includes("image"),
  };
}

/** 模型 ID 精确匹配 OpenRouter 目录里的某一项时，自动填上下文窗口（基线 §6）。 */
export function withModel(d: ProviderDraft, model: string, catalogue: OpenRouterModel[]): ProviderDraft {
  const hit = d.protocol === "openrouter" ? catalogue.find((m) => m.id === model) : undefined;
  return hit?.contextWindow ? { ...d, model, contextWindow: String(hit.contextWindow) } : { ...d, model };
}

const INT = /^\d+$/;
const DECIMAL = /^\d+(\.\d+)?$/;
function num(text: string, { min, max, integer }: { min: number; max: number; integer: boolean }): number | null {
  const v = text.trim();
  if (!(integer ? INT : DECIMAL).test(v)) return null;
  const n = Number(v);
  return n >= min && n <= max ? n : null;
}
const RANGE = {
  contextWindow: { min: 4096, max: 2000000, integer: true },
  inputCost: { min: 0, max: 10000, integer: false },
  outputCost: { min: 0, max: 10000, integer: false },
  maxRetries: { min: 0, max: 5, integer: true },
} as const;
const RANGE_TEXT: Record<keyof typeof RANGE, string> = {
  contextWindow: t("请输入 4096 到 2000000 之间的整数"),
  inputCost: t("请输入 0 到 10000 之间的数字"),
  outputCost: t("请输入 0 到 10000 之间的数字"),
  maxRetries: t("请输入 0 到 5 之间的整数"),
};

/**
 * 已保存的 API Key 在这次保存之后还在不在（与服务端 shared/connection-secret.ts 同一判定，遗留 b）：Base URL 换了来源
 * （协议 / 主机 / 端口）或内置服务商换了，保存时清掉原来的 Key，表单提示并要求填新的。target 是这次要保存的 data（或只给 Base URL）。
 */
export function providerSecretAfterSave(saved: Pick<Resource, "data" | "hasSecret"> | null, target: string | { protocol?: string; baseUrl?: string; builtinProvider?: string }): { keepsSecret: boolean; note: string | null } {
  const had = !!saved?.hasSecret;
  if (!saved || !had) return { keepsSecret: had, note: null };
  const next = typeof target === "string" ? { ...saved.data, baseUrl: target } : target;
  if (originOf(connectionUrlOf("provider", next)) === originOf(connectionUrlOf("provider", saved.data))) return { keepsSecret: true, note: null };
  return { keepsSecret: false, note: t("换了服务地址：原来的 API Key 会在保存时清除，请为新地址填写 API Key。") };
}

/** 与服务端 providerSchema 一致的校验；没有已存密钥时 API Key 必填（基线 §6）。 */
export function validateProvider(d: ProviderDraft, { hasSecret }: { hasSecret: boolean }): ProviderErrors {
  const e: ProviderErrors = {};
  if (!d.name.trim()) e.name = t("请输入连接名称");
  else if (d.name.trim().length > 80) e.name = t("名称最多 80 个字");
  if (d.protocol === "builtin") {
    if (!d.builtinProvider.trim()) e.builtinProvider = t("请选择模型服务");
  } else if (!d.baseUrl.trim()) e.baseUrl = t("请输入 Base URL");
  else if (!/^https?:\/\//i.test(d.baseUrl.trim())) e.baseUrl = t("Base URL 要以 http:// 或 https:// 开头");
  if (!d.model.trim()) e.model = d.protocol === "builtin" ? t("请选择模型") : t("请输入模型 ID");
  else if (d.model.trim().length > 200) e.model = t("模型 ID 最多 200 个字符");
  if (d.imageGeneration && canGenerateImages(d)) {
    if (!d.imageModel.trim()) e.imageModel = t("请填出图用的模型 ID");
    else if (d.imageModel.trim().length > 200) e.imageModel = t("模型 ID 最多 200 个字符");
  }
  if (!hasSecret && !d.secret.trim()) e.secret = t("请填写 API Key；无密钥的本地兼容服务可以填 local");
  for (const k of Object.keys(RANGE) as (keyof typeof RANGE)[]) if (num(d[k], RANGE[k]) === null) e[k] = RANGE_TEXT[k];
  return e;
}

export function toProviderPayload(d: ProviderDraft) {
  return {
    kind: "provider" as const,
    name: d.name.trim(),
    data: {
      protocol: d.protocol,
      ...(d.protocol === "builtin" ? { builtinProvider: d.builtinProvider.trim() } : {}),
      baseUrl: d.baseUrl.trim(),
      model: d.model.trim(),
      contextWindow: Number(d.contextWindow),
      inputCost: Number(d.inputCost),
      outputCost: Number(d.outputCost),
      cacheRetention: d.cacheRetention,
      supportsReasoning: d.supportsReasoning,
      supportsImages: d.supportsImages,
      maxRetries: Number(d.maxRetries),
      // 换成不能出图的协议时一并关掉（服务端不收这种组合）
      imageGeneration: d.imageGeneration && canGenerateImages(d),
      imageModel: d.imageGeneration && canGenerateImages(d) ? d.imageModel.trim() : "",
    },
    // 留空表示保持原密钥（基线 §6）
    ...(d.secret.trim() ? { secret: d.secret.trim() } : {}),
  };
}

/** "128k 上下文"（spec §12.2 新增）。 */
export const contextLabel = (n: number) => t("{n}k 上下文", { n: Math.round(n / 1000) });

/** withProtocol：列表里不显示协议标签（UX 审查 #29：协议是填表时选的，列表里是实现细节），详情里照旧 */
export function providerPills(r: Resource, { withProtocol = true }: { withProtocol?: boolean } = {}): Pill[] {
  const d = r.data ?? {};
  return [
    ...(withProtocol ? [{ tone: "neutral" as const, icon: null, label: protocolOf(d.protocol) === "builtin" ? t("内置服务商 · {provider}", { provider: d.builtinProvider ?? "" }) : PROTOCOL_LABEL[protocolOf(d.protocol)] }] : []),
    r.hasSecret ? { tone: "ok", icon: "shield", label: t("API Key 已保存") } : { tone: "warn", icon: "alert", label: t("还没填 API Key") },
    ...(d.supportsReasoning ? [{ tone: "neutral" as const, icon: null, label: t("推理模型"), title: t("回答前会先思考；思考等级在「Kumi 助手 → 权限与执行」里设") }] : []),
    ...(d.supportsImages ? [{ tone: "neutral" as const, icon: null, label: t("能看图片"), title: t("会话里发的图片它能看懂") }] : []),
    ...(d.imageGeneration ? [{ tone: "neutral" as const, icon: null, label: t("能出图"), title: t("编辑器、选图器里的 AI 生图用这条连接，出图模型：{model}", { model: String(d.imageModel ?? "") }) }] : []),
    { tone: "neutral", icon: null, label: contextLabel(d.contextWindow ?? 128000), title: t("一次能读进的内容上限（按 token 计，1 个 token 约 1 个汉字）。会话越长、附件越大，越需要它大") },
  ];
}

/**
 * 测试成功：一句结论（走查 K-04：之前是「连接成功：」+ 模型回复原文，原文会是 Markdown、在抽屉里横向溢出）。
 * 回复原文放进抽屉里可展开的「查看测试回复」。
 */
export const testSuccessText = (_message: string) => t("连接成功，模型可以正常回答");
/** 失败原因是服务端给的一句人话（稳定性反馈 I7：已指出该改哪一项），这里只加「连接测试失败」；上游原文见 testFailureDetail */
export const testFailureText = (message: string) => t("连接测试失败：{message}", { message });
/** 上游原文（服务端已去 HTML、脱敏、截断，放在 details.detail）：抽屉里「查看详情」可展开 */
export const testFailureDetail = (e: unknown): string | undefined => {
  const d = (e as { details?: Record<string, unknown> } | null)?.details?.detail;
  return typeof d === "string" && d.trim() ? d : undefined;
};

/**
 * 「测试并保存」（走查 K-32）：先用表单里的配置测试（POST /providers/test，不落库），通过了才保存。
 * 之前是先保存再测，测试失败也留下一条坏连接。error 为 null：测试通过了，但保存没成功（原因由 save 自己提示）。
 */
export async function testThenSave<T>(deps: { test: () => Promise<{ message: string }>; save: () => Promise<T | null> }): Promise<{ ok: true; reply: string; saved: T } | { ok: false; error: string | null; detail?: string }> {
  let reply: string;
  try {
    reply = (await deps.test()).message;
  } catch (e) {
    const detail = testFailureDetail(e);
    return { ok: false, error: (e as Error).message, ...(detail ? { detail } : {}) };
  }
  const saved = await deps.save();
  return saved ? { ok: true, reply, saved } : { ok: false, error: null };
}

/**
 * 抽屉底栏（用户决定 2026-10-09）：新建或有改动时主按钮是「测试并保存」——先测，通过了才保存，失败时说明原因、填的内容留着；
 * 故意先不连通（比如服务还没部署好）时用左下次要的「仍然保存」。没有改动时主按钮是「测试」（测已保存的配置）；
 * 测试通过后给下一步「让 Kumi 用它」。只读时只有「关闭」。
 */
export function providerFooter(s: { readOnly: boolean; testSaves: boolean; done: boolean }): { primary: string | null; secondary: string; start: string | null } {
  if (s.readOnly) return { primary: null, secondary: t("关闭"), start: null };
  if (s.done) return { primary: t("让 Kumi 用它"), secondary: t("完成"), start: null };
  if (s.testSaves) return { primary: t("测试并保存"), secondary: t("取消"), start: t("仍然保存") };
  return { primary: t("测试"), secondary: t("关闭"), start: null };
}

/**
 * 删除确认框里的影响说明（稳定性反馈 M15）：删的是工作空间默认模型、或 Kumi 正在用的连接时，说清删后改用哪条。
 * 与服务端同一个选取规则：删后 defaultProviderId 清掉（server/assets/hooks.ts onPurge("provider")），默认回到最早建的、有密钥的连接；
 * Kumi 在「Kumi 助手」里选的就是这条时也清掉，改跟默认走。无关的连接返回 []。
 */
export function providerDeleteImpact(target: Resource, providers: Resource[], settings: unknown): string[] {
  const nameOf = (p: Resource) => ((p.data as { protocol?: string } | undefined)?.protocol === "kumi" ? t("Kumi 模型") : p.name);
  const s = (settings && typeof settings === "object" ? settings : {}) as { defaultProviderId?: string | null };
  const def = pickDefaultProvider(providers, s.defaultProviderId);
  const chosen = assistantSettingsOf(settings)?.providerId;
  const kumiNow = (chosen && providers.find((p) => p.id === chosen)) || def;
  const isDefault = def?.id === target.id;
  const kumiUses = kumiNow?.id === target.id;
  if (!isDefault && !kumiUses) return [];
  const next = pickDefaultProvider(
    providers.filter((p) => p.id !== target.id),
    s.defaultProviderId === target.id ? null : s.defaultProviderId,
  );
  if (isDefault && kumiUses)
    return [next ? t("这是工作空间的默认模型，Kumi 也在用它。删除后默认模型与 Kumi 都改用「{name}」。", { name: nameOf(next) }) : t("这是工作空间的默认模型，Kumi 也在用它。删除后没有可用的模型连接，Kumi 只能用演示模式回答。")];
  if (isDefault) return [next ? t("这是工作空间的默认模型。删除后默认模型改为「{name}」。", { name: nameOf(next) }) : t("这是工作空间的默认模型。删除后没有可用的默认模型，新建 Agent 时要自己选连接。")];
  return [next ? t("Kumi 正在用它。删除后 Kumi 改用工作空间默认模型「{name}」。", { name: nameOf(next) }) : t("Kumi 正在用它。删除后没有可用的模型连接，Kumi 只能用演示模式回答。")];
}

/** 沿用别的空间的模型（server/provider-inherit.ts；乔布斯评审 P0-2）：data.inherited 有值 */
export const isInheritedResource = (r: Pick<Resource, "kind" | "data">): boolean => r.kind === "provider" && !!(r.data as { inherited?: unknown } | undefined)?.inherited;

/**
 * 模型连接页里沿用来的那一行：人话说明来自哪个空间、Key 留在那边；不写服务商、协议、模型名；用不了时写原因与下一步。
 * 只读：所有者能设为默认、删除（不想再沿用时），不能编辑、测试、复制。
 */
export function inheritedRow(r: Pick<Resource, "data">, o: { isDefault: boolean; owner: boolean; explicitDefault: boolean }): { description: string; pills: Pill[]; menu: ("default" | "delete")[] } {
  const inh = (r.data as { inherited?: { workspaceName?: string; available?: boolean } } | undefined)?.inherited ?? {};
  const workspace = inh.workspaceName ?? "";
  const ok = inh.available !== false;
  return {
    description: ok
      ? t("沿用「{workspace}」在用的模型，Key 留在那边，这里只读", { workspace })
      : t("沿用的模型已经不能在这里用了（可能那边换了模型，或授权的人不再是两边的所有者）。删掉它，或在提示里重新沿用。"),
    pills: [...(o.isDefault ? [{ tone: "ok" as const, icon: "check" as const, label: t("默认模型") }] : []), ok ? { tone: "ok" as const, icon: "check" as const, label: t("可以用") } : { tone: "warn" as const, icon: "alert" as const, label: t("用不了") }],
    menu: o.owner ? [...(o.isDefault && o.explicitDefault ? [] : (["default"] as const)), "delete" as const] : [],
  };
}
