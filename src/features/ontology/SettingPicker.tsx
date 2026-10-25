import { useState } from "react";
import { ListChecks, RotateCw } from "lucide-react";
import { Pick } from "@/components/Field";
import { Button } from "@/components/ui/button";
import type { ApiError } from "@/lib/apiClient";
import { t } from "@/lib/i18n";
import { isStepNext, type StepNext } from "../../../shared/ontology/step-next.ts";
import { NextButton } from "./ProblemNote";
import { loadSettingOptions, type SettingOption, type SettingOptions } from "./templateModel";

/**
 * 「从账号里选」（计划 M2-8，修 M2-2 遗留）：用你自己连接的账号调一次集成的标准读动作（Meta 的广告账户列表、Google Ads 能访问的客户账号、
 * Ptengine 的站点与目标——Ptengine 走 MCP 连接），
 * 列出来点选，不用手填 ID。选中时把同一条记录上的其他设置一起带上（例如 Meta 账户的币种）。
 * 模板对话框与本体设置抽屉共用；拿不到列表时写明原因并给下一步（去连接 / 接入数据），仍然可以手填。
 */
export function SettingPicker({
  settingKey,
  value,
  label,
  disabled,
  context,
  onPick,
}: {
  settingKey: string;
  value: string;
  label: string;
  disabled?: boolean;
  /** 别的设置的当前值（Ptengine 的目标列表要先有站点）：列候选时带上 */
  context?: Record<string, string>;
  onPick: (value: string, also: Record<string, string>) => void;
}) {
  const [state, setState] = useState<{ loading: boolean; options: SettingOption[] | null; error: string; next: StepNext | null; suggested: SettingOptions["suggested"] | null; auto: boolean }>({ loading: false, options: null, error: "", next: null, suggested: null, auto: false });
  const load = async () => {
    setState({ loading: true, options: null, error: "", next: null, suggested: null, auto: false });
    try {
      const r = await loadSettingOptions(settingKey, context);
      // 推荐的那一项（Ptengine 站点和广告落地页同域名）：还没选时预先选好
      const hit = r.suggested ? r.options.find((o) => o.value === r.suggested!.value) : undefined;
      const auto = !value && (r.options.length === 1 || !!hit);
      setState({ loading: false, options: r.options, error: r.options.length ? "" : t("连接的账号里没有可选的账户，可以直接填写"), next: null, suggested: hit ? r.suggested! : null, auto: auto && !!hit });
      if (r.options.length === 1 && !value) onPick(r.options[0].value, r.options[0].also ?? {});
      else if (hit && !value) onPick(hit.value, hit.also ?? {});
    } catch (e) {
      const next = (e as ApiError).details?.next;
      setState({ loading: false, options: null, error: (e as Error).message, next: isStepNext(next) ? next : null, suggested: null, auto: false });
    }
  };
  if (!state.options?.length)
    return (
      <div className="flex flex-col items-start gap-1.5" data-ontology-setting-picker={settingKey}>
        <Button type="button" size="sm" variant="secondary" disabled={disabled || state.loading} onClick={() => void load()} data-ontology-setting-pick={settingKey}>
          {state.error ? <RotateCw /> : <ListChecks />}
          {state.loading ? t("正在读取账户…") : state.error ? t("重新读取") : t("从账号里选")}
        </Button>
        {state.error && (
          <p role="alert" className="m-0 text-caption text-warn-fg">
            {state.error}
          </p>
        )}
        {state.next && <NextButton next={state.next} def={null} core={null} />}
      </div>
    );
  // 有补充（站点域名）时写补充，方便核对；否则名字后面写编号
  const options = state.options.map((o) => ({ value: o.value, label: o.detail ? `${o.label} · ${o.detail}` : o.label === o.value ? o.value : `${o.label} · ${o.value}`, keywords: [o.label, o.value, ...(o.detail ? [o.detail] : [])] }));
  const sug = state.suggested;
  const sugName = sug ? (state.options.find((o) => o.value === sug.value)?.label ?? sug.value) : "";
  const hint = !sug
    ? ""
    : value === sug.value
      ? state.auto
        ? t("和广告落地页同一个域名（{domain}），已帮你选好", { domain: sug.domain })
        : t("和广告落地页同一个域名（{domain}）", { domain: sug.domain })
      : value
        ? t("广告落地页在 {domain}，和这个站点不是同一个域名", { domain: sug.domain })
        : "";
  return (
    <div className="flex min-w-0 flex-col gap-1" data-ontology-setting-picker={settingKey}>
      <Pick
        label={label}
        placeholder={t("从列表里选")}
        value={state.options.some((o) => o.value === value) ? value : ""}
        options={options}
        disabled={disabled}
        data-ontology-setting-options={settingKey}
        onChange={(v) => {
          const hit = state.options!.find((o) => o.value === v);
          onPick(v, hit?.also ?? {});
        }}
      />
      {hint && (
        <p className={`m-0 flex flex-wrap items-center gap-x-2 gap-y-1 text-caption ${value === sug?.value ? "text-ink-3" : "text-warn-fg"}`} data-ontology-setting-hint={settingKey}>
          <span>{hint}</span>
          {/* 选了别的站点：提示后面直接给「换成 …」，不用再去下拉里找（设计复核 I13） */}
          {sug && value && value !== sug.value && (
            <Button
              type="button"
              variant="link"
              size="sm"
              className="h-auto p-0 text-caption"
              disabled={disabled}
              data-ontology-setting-switch={settingKey}
              onClick={() => {
                const hit = state.options!.find((o) => o.value === sug.value);
                if (hit) onPick(hit.value, hit.also ?? {});
              }}
            >
              {t("换成「{name}」", { name: sugName })}
            </Button>
          )}
        </p>
      )}
    </div>
  );
}
