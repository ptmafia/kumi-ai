import { Pick } from "@/components/Field";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { t } from "@/lib/i18n";
import { ENTITLEMENT_FIELDS } from "../../../../shared/billing/entitlements";
import { TIER_LABEL } from "../../../../shared/billing/models";
import type { Entitlements, ModelTier } from "../../../../shared/billing/types";
import { num } from "./parts";

const MB = 1024 * 1024;
const TIER_SETS: ModelTier[][] = [["economy"], ["economy", "standard"], ["economy", "standard", "premium"], ["economy", "standard", "premium", "flagship"]];
const tiersText = (v: ModelTier[]) => v.map((x) => t(TIER_LABEL[x])).join(" · ");

/** 一项权益的值怎么显示：不限、开 / 关、MB、档位 */
export function entitlementText(key: keyof Entitlements, v: unknown): string {
  const f = ENTITLEMENT_FIELDS.find((x) => x.key === key);
  if (v === null || v === undefined) return t("不限");
  if (f?.kind === "bool") return v ? t("有") : t("没有");
  if (f?.kind === "tiers") return tiersText(v as ModelTier[]);
  if (f?.kind === "bytes") return `${num(Math.round(Number(v) / MB))} MB`;
  return num(Number(v));
}

/**
 * 权益的键值表格（只列 Entitlements 的键，带中文名）：每一行左边是名字和套餐本身的值，右边填「改成」的值；不填 = 沿用套餐。
 * 数量项可以勾「不限」；容量按 MB 填；档位从四种组合里选。value 只含改了的键（null = 不限）。
 */
export function EntitlementsEditor({ idPrefix, base, value, onChange, disabled }: { idPrefix: string; base: Entitlements; value: Partial<Entitlements>; onChange: (v: Partial<Entitlements>) => void; disabled?: boolean }) {
  const set = (key: keyof Entitlements, v: unknown | undefined) => {
    const next = { ...value } as Record<string, unknown>;
    if (v === undefined) delete next[key];
    else next[key] = v;
    onChange(next as Partial<Entitlements>);
  };
  return (
    <div className="flex flex-col divide-y divide-divider rounded-md border border-border-soft bg-surface" data-entitlements-editor={idPrefix}>
      {ENTITLEMENT_FIELDS.map((f) => {
        const id = `${idPrefix}-${f.key}`;
        const has = Object.prototype.hasOwnProperty.call(value, f.key);
        const cur = (value as Record<string, unknown>)[f.key];
        return (
          <div key={f.key} className="grid grid-cols-1 items-center gap-2 px-3 py-2 sm:grid-cols-[minmax(0,1fr)_14rem]">
            <div className="min-w-0">
              <label htmlFor={id} className="block text-ui text-ink">
                {t(f.label)}
              </label>
              <p className="m-0 text-caption text-ink-3">{t("套餐：{value}", { value: entitlementText(f.key, base[f.key]) })}</p>
            </div>
            {f.kind === "bool" ? (
              <Pick
                id={id}
                label={t(f.label)}
                disabled={disabled}
                value={has ? (cur ? "on" : "off") : "same"}
                onChange={(v) => set(f.key, v === "same" ? undefined : v === "on")}
                options={[
                  { value: "same", label: t("沿用套餐") },
                  { value: "on", label: t("有") },
                  { value: "off", label: t("没有") },
                ]}
              />
            ) : f.kind === "tiers" ? (
              <Pick
                id={id}
                label={t(f.label)}
                disabled={disabled}
                value={has ? String((cur as ModelTier[]).length) : "same"}
                onChange={(v) => set(f.key, v === "same" ? undefined : TIER_SETS[Number(v) - 1])}
                options={[{ value: "same", label: t("沿用套餐") }, ...TIER_SETS.map((s) => ({ value: String(s.length), label: tiersText(s) }))]}
              />
            ) : (
              <div className="flex items-center gap-2">
                <Input
                  id={id}
                  inputMode="numeric"
                  disabled={disabled || (has && cur === null)}
                  placeholder={t("沿用套餐")}
                  value={has && cur !== null ? String(f.kind === "bytes" ? Math.round(Number(cur) / MB) : cur) : ""}
                  onChange={(e) => {
                    const s = e.target.value.trim();
                    if (!s) return set(f.key, undefined);
                    if (!/^\d+$/.test(s)) return;
                    set(f.key, f.kind === "bytes" ? Number(s) * MB : Number(s));
                  }}
                />
                <label className="flex shrink-0 items-center gap-1.5 text-caption text-ink-2">
                  <Checkbox disabled={disabled} checked={has && cur === null} onCheckedChange={(v) => set(f.key, v ? null : undefined)} aria-label={t("{name}不限", { name: t(f.label) })} />
                  {t("不限")}
                </label>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
