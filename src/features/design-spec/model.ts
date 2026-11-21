// 设计规范页的草稿模型（纯函数，方便测试）：进入编辑时从读到的内容建草稿；保存前归一与校验沿用 shared/design-spec/schema.ts。
import { emptySpec, normalizeSpec, specErrors, type DesignSpecFields, type SpecError } from "../../../shared/design-spec/schema.ts";
import type { DesignSpecRecord } from "./api";

export type Draft = { name: string; spec: DesignSpecFields };

/** 读到的规范 → 编辑草稿（深拷贝，缺的字段补齐） */
export function toDraft(rec: DesignSpecRecord): Draft {
  const { id: _i, name, status: _s, error: _e, version: _v, logoUrl: _l, permission: _p, updatedAt: _u, usedBy: _b, usedByHidden: _h, ...fields } = rec;
  const spec = structuredClone({ ...emptySpec(), ...fields }) as DesignSpecFields;
  spec.logoRules = { ...spec.logoRules, donts: spec.logoRules?.donts ?? [] };
  return { name, spec };
}

/** 草稿归一后的内容与校验结果（保存按钮用；归一会丢掉非法 hex 的颜色行与空字体行） */
export function checkDraft(d: Draft): { spec: DesignSpecFields; errors: SpecError[] } {
  const spec = normalizeSpec(d.spec);
  return { spec, errors: specErrors(spec, d.name) };
}

/** 草稿和读到的比有没有改过（离开时确认用） */
export function draftDirty(d: Draft, rec: DesignSpecRecord): boolean {
  const a = toDraft(rec);
  return a.name.trim() !== d.name.trim() || JSON.stringify(normalizeSpec(a.spec)) !== JSON.stringify(normalizeSpec(d.spec));
}

/** 有没有能看的内容（读态：全空时给「还没有内容」） */
export const hasAnyContent = (s: DesignSpecFields): boolean =>
  !!(s.brandName || s.logoText || s.logoImageAssetId || s.colors.length || s.fonts.length || s.imageryStyle || s.tone || s.logoRules.donts.length || s.logoRules.clearSpace || s.logoRules.minSize);

/** 版本列表里能回去的（有品牌名或颜色；空白草稿那一版不列） */
export const restorableVersion = (data: Partial<DesignSpecFields> | undefined): boolean => !!(data?.brandName || data?.colors?.length);
