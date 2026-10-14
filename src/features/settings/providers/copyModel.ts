import { t } from "@/lib/i18n";
import type { Role } from "@/app/permissions";

/**
 * 模型连接「复制到其他工作空间」与「这个工作空间还没有接模型」提示的纯逻辑（server/provider-copy.ts）。
 * 候选工作空间与集成复制同一个判断（connections/integrations/model.ts copyTargets）。
 */
export { copyTargets } from "@/features/connections/integrations/model";

/** POST /providers/:id/copy 的结果（server/provider-copy.ts CopyProviderResult；文案服务端已按语言翻译） */
export type CopyProviderResult = {
  id: string;
  name: string;
  workspaceId: string;
  workspaceName: string;
  renamed: boolean;
  credentials: { apiKey: boolean };
  madeDefault: boolean;
  test: { ok: boolean | null; message: string };
  notes: string[];
};
/** GET /providers/:id/copy-preview：会带走哪几类凭据（只有类别） */
export type ProviderCopyPreview = { credentials: { kinds: "api_key"[] } };
/** GET /providers/copy-sources：自己是所有者的其他工作空间里能复制的模型连接（没有 Key、没有地址） */
export type ProviderCopySource = { workspaceId: string; workspaceName: string; providers: { id: string; name: string; model: string; hasSecret: boolean }[] };

/** 下拉里一项的值：工作空间 id 与连接 id（连接 id 里没有「/」） */
export const sourceValue = (workspaceId: string, providerId: string) => `${workspaceId}/${providerId}`;
export function parseSourceValue(v: string): { workspaceId: string; providerId: string } | null {
  const i = v.lastIndexOf("/");
  return i > 0 && i < v.length - 1 ? { workspaceId: v.slice(0, i), providerId: v.slice(i + 1) } : null;
}
/** 候选只有一个时直接选中 */
export function onlySource(sources: ProviderCopySource[]): string {
  const all = sources.flatMap((w) => w.providers.map((p) => sourceValue(w.workspaceId, p.id)));
  return all.length === 1 ? all[0]! : "";
}

/** 结果的语气：试连通过 / 没通过 / 没测 */
export function copyProviderTone(r: Pick<CopyProviderResult, "test">): "ok" | "warn" | "neutral" {
  return r.test.ok === true ? "ok" : r.test.ok === false ? "warn" : "neutral";
}

/** 「设为默认」设上了时结果里的那一句（没设上的原因服务端写在 notes 里） */
export function madeDefaultText(r: Pick<CopyProviderResult, "madeDefault" | "workspaceName">): string | null {
  return r.madeDefault ? t("已设为「{workspace}」的默认模型，Kumi 会用它回答。", { workspace: r.workspaceName }) : null;
}

/**
 * 首页与对话输入框上方的「还没有接模型」提示（bootstrap 的 assistant.demoModel：Kumi 实际会落到演示模型时才有）。
 * 所有者：「添加模型连接」，自己还是别的工作空间的所有者时再给「从其他工作空间复制」；其他角色只写请联系所有者，没有按钮。
 * 不置灰任何东西，有真实模型的空间不显示。
 */
export type NoModelBanner = { text: string; actions: ("add" | "copy")[] };
export function noModelBanner(o: { demoModel: boolean | undefined; role: Role; canCopy: boolean }): NoModelBanner | null {
  if (!o.demoModel) return null;
  if (o.role !== "owner") return { text: t("这个工作空间还没有接模型，Kumi 只能回示例话术。请联系所有者添加模型连接。"), actions: [] };
  return { text: t("这个工作空间还没有接模型，Kumi 只能回示例话术。"), actions: o.canCopy ? ["add", "copy"] : ["add"] };
}
