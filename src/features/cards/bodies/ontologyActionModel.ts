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
