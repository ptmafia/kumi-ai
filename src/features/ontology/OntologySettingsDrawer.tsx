import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Drawer } from "@/components/Drawer";
import { Pick } from "@/components/Field";
import { FormRow } from "@/components/FormRow";
import { useDiscardGuard } from "@/components/useDiscardGuard";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { joinList, t } from "@/lib/i18n";
import { patchOntology } from "./api";
import { Code, SectionHead } from "./parts";
import { companionsOf, settingFields, settingHelp, settingTypes, type SettingField } from "./settingsModel";
import { SettingPicker } from "./SettingPicker";
import { PICKABLE_SETTINGS } from "./templateModel";
import type { OntologyDetail } from "./types";

type WeekStart = "monday" | "sunday";

const supported = (k: "timeZone" | "currency"): string[] => {
  try {
    return (Intl as unknown as { supportedValuesOf(k: string): string[] }).supportedValuesOf(k);
  } catch {
    return [];
  }
};
const optionsOf = (list: string[], current: string) => [...new Set([current, ...list].filter(Boolean))].sort().map((v) => ({ value: v, label: v }));

/** 说明行：集成与参数 · 用于（类型标题是用户内容） */
function SettingHelp({ field }: { field: SettingField }) {
  const types = settingTypes(field);
  const [before, after] = t("用于 {types}", { types: "\u0000" }).split("\u0000");
  return (
    <>
      {settingHelp(field)}
      {types.length > 0 && (
        <>
          {" · "}
          {before}
          <span data-user-content>{joinList(types)}</span>
          {after}
        </>
      )}
    </>
  );
}

/**
 * 本体设置的字段（计划 M1-12 第 1 项）：常规（时区、币种）+ 来源参数（定义里引用的 {{setting.x}}，settingsModel.ts）。
 * 字段名是设置项的键，说明写用在哪个集成的哪个参数、哪些对象类型；有来源用它的是必填，没填时标「还没填」；
 * focus（「去填写」定位的那一项）自动聚焦并标红写明后果。
 */
export function SettingsForm({
  fields,
  values,
  timezone,
  currency,
  weekStart = "monday",
  focus,
  canEdit,
  onValue,
  onTimezone,
  onCurrency,
  onWeekStart,
}: {
  fields: SettingField[];
  values: Record<string, string>;
  timezone: string;
  currency: string;
  focus?: string;
  canEdit: boolean;
  onValue: (key: string, value: string) => void;
  onTimezone: (v: string) => void;
  onCurrency: (v: string) => void;
  /** 一周从哪天开始（「上周」「本周」按它切） */
  weekStart?: WeekStart;
  onWeekStart?: (v: WeekStart) => void;
}) {
  const zones = useMemo(() => optionsOf(supported("timeZone"), timezone), [timezone]);
  const currencies = useMemo(() => optionsOf(supported("currency"), currency), [currency]);
  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-3">
        <SectionHead title={t("来源参数")} description={t("来源调用系统集成时填进去的值，例如广告账户 ID。不放密钥：凭据在系统集成里，每个人连自己的账号。")} />
        {!fields.length && <p className="m-0 text-ui text-ink-3">{t("定义里还没有来源要用设置项。")}</p>}
        {fields.map((f) => {
          const value = values[f.key] ?? "";
          const missing = f.required && !value.trim();
          return (
            <FormRow
              key={f.key}
              id={`ontology-setting-${f.key}`}
              label={
                <span className="inline-flex flex-wrap items-center gap-1.5">
                  <Code>{f.key}</Code>
                  {!f.required && <span className="text-caption font-normal text-ink-3">{t("（可选）")}</span>}
                  {missing && f.key !== focus && (
                    <StatusPill tone="warn" icon={null}>
                      {t("还没填")}
                    </StatusPill>
                  )}
                </span>
              }
              help={<SettingHelp field={f} />}
              error={missing && f.key === focus ? t("还没填：用到它的实时查询现在会失败。{help}", { help: settingHelp(f) }) : null}
            >
              {(a11y) => (
                <div className="flex flex-col gap-2">
                  <Input
                    {...a11y}
                    data-ontology-setting={f.key}
                    className="font-mono"
                    value={value}
                    maxLength={500}
                    autoFocus={f.key === focus}
                    disabled={!canEdit}
                    spellCheck={false}
                    autoComplete="off"
                    onChange={(e) => {
                      onValue(f.key, e.target.value);
                      for (const c of companionsOf(f.key)) if (values[c]) onValue(c, "");
                    }}
                  />
                  {/* 能从连接的账号里选的（Meta 广告账户、Google Ads 客户账号）：点选，不用手填 ID（计划 M2-8） */}
                  {canEdit && PICKABLE_SETTINGS.includes(f.key) && (
                    <SettingPicker
                      settingKey={f.key}
                      value={value}
                      label={f.key}
                      context={values}
                      onPick={(v, also) => {
                        onValue(f.key, v);
                        for (const [k, x] of Object.entries(also)) onValue(k, x);
                        // 跟着这一项带上的值（站点域名）这次没有：清掉旧的，免得口径说明写成上一个站点（代码复核 m7）
                        for (const c of companionsOf(f.key)) if (!(c in also) && values[c]) onValue(c, "");
                      }}
                    />
                  )}
                </div>
              )}
            </FormRow>
          );
        })}
      </section>
      <section className="flex flex-col gap-3">
        <SectionHead title={t("常规")} />
        <FormRow id="ontology-setting-timezone" label={t("时区")} help={t("实时查询和指标按这个时区切日期；指标自己写了时区的按指标的。")}>
          {(a11y) => <Pick {...a11y} label={t("时区")} value={timezone} options={zones} onChange={onTimezone} disabled={!canEdit} data-ontology-setting="timezone" />}
        </FormRow>
        <FormRow id="ontology-setting-currency" label={t("币种")} help={t("指标没写币种时，Kumi 按这个币种理解金额。")}>
          {(a11y) => <Pick {...a11y} label={t("币种")} value={currency} options={currencies} onChange={onCurrency} disabled={!canEdit} data-ontology-setting="currency" />}
        </FormRow>
        {onWeekStart && (
          <FormRow id="ontology-setting-week-start" label={t("每周开始于")} help={t("问「上周」「本周」时按这天切自然周；「最近 7 天」不受影响。")}>
            {(a11y) => (
              <Pick
                {...a11y}
                label={t("每周开始于")}
                value={weekStart}
                options={[
                  { value: "monday", label: t("周一") },
                  { value: "sunday", label: t("周日") },
                ]}
                onChange={(v) => onWeekStart(v === "sunday" ? "sunday" : "monday")}
                disabled={!canEdit}
                data-ontology-setting="weekStart"
              />
            )}
          </FormRow>
        )}
      </section>
    </div>
  );
}

/**
 * 本体设置抽屉（公共本体页「概览 → 设置」、各处「去填写」打开，地址带 ?settings=<设置项>）。
 * 保存走 PATCH /api/ontology/core { settings }：立即生效，不进草稿、不用重新发布，也不进版本历史；场景用公共本体的设置。
 * 只有编辑者能改，成员只读。
 */
export function OntologySettingsDrawer({ detail, focus, onClose, onSaved }: { detail: OntologyDetail; focus?: string; onClose: () => void; onSaved: (d: OntologyDetail) => void }) {
  const saved = detail.data.settings;
  const [values, setValues] = useState<Record<string, string>>(() => ({ ...(saved?.values ?? {}) }));
  const [timezone, setTimezone] = useState(saved?.timezone || "UTC");
  const [currency, setCurrency] = useState(saved?.currency || "USD");
  const [weekStart, setWeekStart] = useState<WeekStart>(saved?.weekStart === "sunday" ? "sunday" : "monday");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const fields = useMemo(() => settingFields([detail.data.draft, detail.data.published], saved?.values ?? {}, focus || undefined), [detail.data.draft, detail.data.published, saved, focus]);
  const clean = (v: Record<string, string>) => Object.fromEntries(Object.entries(v).map(([k, x]) => [k, x.trim()]).filter(([, x]) => x));
  const dirty = JSON.stringify(clean(values)) !== JSON.stringify(clean(saved?.values ?? {})) || timezone !== (saved?.timezone || "UTC") || currency !== (saved?.currency || "USD") || weekStart !== (saved?.weekStart === "sunday" ? "sunday" : "monday");
  const guard = useDiscardGuard({ active: dirty && !busy, onDiscard: onClose });
  const missing = fields.filter((f) => f.required && !(values[f.key] ?? "").trim()).length;
  // 定位的那一项滚进视野（抽屉内容区自己滚）
  useEffect(() => {
    if (!focus) return;
    const el = document.querySelector(`[data-ontology-setting="${CSS.escape(focus)}"]`);
    el?.scrollIntoView({ block: "center" });
  }, [focus]);
  const save = async () => {
    setBusy(true);
    setError("");
    try {
      const d = await patchOntology("core", { settings: { values: clean(values), timezone, currency, weekStart } });
      guard.release();
      toast.success(t("已保存本体设置，立即生效"));
      onSaved(d);
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Drawer
      open
      onClose={guard.requestClose}
      width={560}
      busy={busy}
      title={t("本体设置")}
      description={t("保存后立即生效，不用重新发布，也不进版本历史。场景用公共本体的设置。")}
      footerStart={missing > 0 ? <span className="text-caption text-warn-fg">{t("还有 {n} 项没填", { n: missing })}</span> : undefined}
      footer={
        detail.canEdit ? (
          <>
            <Button variant="secondary" disabled={busy} onClick={guard.requestClose}>
              {t("取消")}
            </Button>
            <Button disabled={!dirty || busy} onClick={() => void save()} data-ontology-settings-save>
              {busy ? t("保存中…") : t("保存")}
            </Button>
          </>
        ) : (
          <Button variant="secondary" onClick={onClose}>
            {t("关闭")}
          </Button>
        )
      }
    >
      <div data-ontology-settings className="flex flex-col gap-4">
        {!detail.canEdit && <p className="m-0 text-ui text-ink-3">{t("你可以查看设置；修改要编辑权限，请联系公共本体的编辑者。")}</p>}
        <SettingsForm
          fields={fields}
          values={values}
          timezone={timezone}
          currency={currency}
          weekStart={weekStart}
          focus={focus || undefined}
          canEdit={detail.canEdit}
          onValue={(k, v) => setValues((cur) => ({ ...cur, [k]: v }))}
          onTimezone={setTimezone}
          onCurrency={setCurrency}
          onWeekStart={setWeekStart}
        />
        {error && (
          <p role="alert" className="m-0 text-ui text-err-fg">
            {t("保存失败：{error}", { error })}
          </p>
        )}
      </div>
      {guard.dialog}
    </Drawer>
  );
}
