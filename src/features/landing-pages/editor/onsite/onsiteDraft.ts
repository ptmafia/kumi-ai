/**
 * 弹窗画布的草稿值（useLpEditor 的 onsite 模式）：编辑器只有源，信封（弹窗设置）在 handle.envelope()，底图在创意里——
 * 草稿同步（useModuleDraft<string>）要一个字符串，就把三样合成一份 JSON；保存时拆开 PUT /onsite-messages/:id/creative。
 */
import { resolveFrame, type OnsiteBackdrop, type OnsiteFrame } from "../../../../../shared/onsite/creative.ts";

export type OnsiteDraft = { source: string; envelope: OnsiteFrame; backdrop: OnsiteBackdrop | null };

export const encodeOnsiteDraft = (d: { source: string; envelope: unknown; backdrop: OnsiteBackdrop | null }) => JSON.stringify({ source: d.source, envelope: resolveFrame(d.envelope), backdrop: d.backdrop });

export function decodeOnsiteDraft(v: string): OnsiteDraft {
  const p = JSON.parse(v) as { source: string; envelope: unknown; backdrop: OnsiteBackdrop | null };
  return { source: p.source, envelope: resolveFrame(p.envelope), backdrop: p.backdrop ?? null };
}

export const sameEnvelope = (a: unknown, b: unknown) => JSON.stringify(resolveFrame(a)) === JSON.stringify(resolveFrame(b));
