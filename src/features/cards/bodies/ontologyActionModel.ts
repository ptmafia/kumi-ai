import type { OntologyActionCardData } from "../../../../shared/cards/types.ts";

type Preview = OntologyActionCardData["preview"];

/**
 * 交给主管评审的卡片用的预览：去掉「这次必须由你确认：…」（动作自己的强制确认原因）。评审已经替代了本人确认，
 * 评审人在评审单里看到这句会以为要自己再确认一次（P1 走查）。不改原对象。
 */
export function reviewPreview(preview: Preview): Preview {
  const data = (preview as { data?: { ontologyAction?: Record<string, unknown> } } | undefined)?.data;
  if (!data?.ontologyAction || !("forcedNote" in data.ontologyAction)) return preview;
  const { forcedNote: _f, ...rest } = data.ontologyAction;
  return { ...(preview as object), data: { ...data, ontologyAction: rest } } as unknown as Preview;
}

/**
 * 批量确认卡上的动词：动作名去掉类型名（「暂停广告活动」-「广告活动」=「暂停」，「Pause campaign」-「Campaign」=「Pause」）；
 * 去不掉时用整个动作名。按钮写「暂停 13 个」，勾选框读屏念「暂停「A」（…0001）」
 */
export function batchVerb(actionTitle: string, typeTitle: string): string {
  const a = actionTitle.trim();
  const ty = typeTitle.trim();
  if (ty && a.toLowerCase().endsWith(ty.toLowerCase()) && a.length > ty.length) return a.slice(0, a.length - ty.length).trim();
  return a;
}
