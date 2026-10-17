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
/** GET /providers/copy-sources：自己是所有者的其他工作空间里能复制的模型连接（没有 Key、没有地址、没有服务商 / 模型名） */
export type ProviderCopySource = { workspaceId: string; workspaceName: string; providers: { id: string; name: string; /** 那个空间正在用的 */ inUse: boolean; hasSecret: boolean }[] };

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
 * 首页与对话输入框上方的「Kumi 还没有可用的模型」提示（bootstrap 的 assistant.demoModel：Kumi 实际会落到演示模型时才有；乔布斯评审 P0-2）。
 * 新空间默认沿用创建者别的空间在用的模型（server/provider-inherit.ts），所以它只在真没有模型时出现，而且只给一个下一步：
 * 所有者、自己管着的别的空间有在用的模型（assistant.inheritFrom）→ 一键沿用；所有者、哪里都没有 → 「接上模型」；其他角色只写请所有者接上。
 * 不写服务商名，不置灰任何东西，有真实模型的空间不显示。
 */
export type NoModelAction = { kind: "inherit" | "add"; label: string };
export type NoModelBanner = { text: string; actions: NoModelAction[] };
export function noModelBanner(o: { demoModel: boolean | undefined; role: Role; inheritFrom?: string | null }): NoModelBanner | null {
  if (!o.demoModel) return null;
  if (o.role !== "owner") return { text: t("Kumi 还没有可用的模型，请工作空间所有者接上。"), actions: [] };
  if (o.inheritFrom) return { text: t("Kumi 还没有可用的模型。"), actions: [{ kind: "inherit", label: t("用「{workspace}」在用的模型", { workspace: o.inheritFrom }) }] };
  return { text: t("Kumi 还没有可用的模型，接上一个就能回答你的问题。"), actions: [{ kind: "add", label: t("接上模型") }] };
}
