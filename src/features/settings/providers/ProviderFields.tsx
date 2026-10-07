import type { CatalogProvider, OpenRouterModel } from "../../../../shared/types";
import { Pick } from "@/components/Field";
import { FormRow } from "@/components/FormRow";
import { readOnlyGuard } from "@/components/readOnly";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { t } from "@/lib/i18n";
import { PROTOCOL_OPTIONS, withBuiltinModel, withModel, withProtocol, type Protocol, type ProviderDraft, type ProviderErrors } from "./providerForm";

/** 模型连接表单的字段（字段、帮助文字、联动与基线 §6 一致）。只负责显示和改 draft。 */
export function ProviderFields({
  draft: d,
  errors,
  onChange,
  isNew,
  hasSecret,
  readOnly,
  catalogue,
  builtinCatalog = [],
}: {
  draft: ProviderDraft;
  errors: ProviderErrors;
  onChange: (d: ProviderDraft) => void;
  isNew: boolean;
  hasSecret: boolean;
  readOnly: boolean;
  catalogue: OpenRouterModel[];
  /** pi-ai 内置目录（protocol=builtin 时用） */
  builtinCatalog?: CatalogProvider[];
}) {
  const set = <K extends keyof ProviderDraft>(k: K, v: ProviderDraft[K]) => onChange({ ...d, [k]: v });
  const guard = readOnlyGuard(readOnly);
  const numberInput = (k: "contextWindow" | "inputCost" | "outputCost" | "maxRetries", a: object, step?: string) => (
    <Input {...a} type="number" inputMode="decimal" step={step} className="tabular-nums" value={d[k]} readOnly={readOnly} onChange={(e) => set(k, e.target.value)} />
  );
  return (
    <div className="flex flex-col gap-4">
      <FormRow id="provider-name" label={t("连接名称")} error={errors.name}>
        {(a) => <Input {...a} value={d.name} readOnly={readOnly} onChange={(e) => set("name", e.target.value)} placeholder={t("例如：团队默认模型")} />}
      </FormRow>
      <FormRow id="provider-protocol" label={t("接口协议")} help={isNew ? t("切换协议时会换成该协议的默认 Base URL。") : undefined}>
        {(a) => <Pick {...a} {...guard} label={t("接口协议")} value={d.protocol} onChange={(v) => onChange(withProtocol(d, v as Protocol, isNew))} options={PROTOCOL_OPTIONS} />}
      </FormRow>
      {d.protocol === "builtin" ? (
        <>
          <FormRow id="provider-builtin-provider" label={t("模型服务商")} help={t("来自 pi-ai 内置目录：Base URL、上下文窗口、价格与能力自动带出。")} error={errors.builtinProvider}>
            {(a) => (
              <Pick
                {...a}
                {...guard}
                label={t("模型服务商")}
                value={d.builtinProvider}
                onChange={(v) => onChange(withBuiltinModel(d, v, "", builtinCatalog))}
                options={builtinCatalog.map((p) => ({ value: p.id, label: t("{name}（{id}）", { name: p.name, id: p.id }) }))}
              />
            )}
          </FormRow>
          <FormRow id="provider-builtin-model" label={t("模型")} help={t("选中后自动填上下文窗口、价格与能力；下方数值仍可手改。")} error={errors.model}>
            {(a) => (
              <Pick
                {...a}
                {...guard}
                label={t("模型")}
                value={d.model}
                onChange={(v) => onChange(withBuiltinModel(d, d.builtinProvider, v, builtinCatalog))}
                options={(builtinCatalog.find((p) => p.id === d.builtinProvider)?.models ?? []).map((m) => ({ value: m.id, label: t("{name}（{id}）", { name: m.name, id: m.id }) }))}
              />
            )}
          </FormRow>
        </>
      ) : (
      <FormRow id="provider-baseurl" label="Base URL" help={t("OpenAI 兼容接口通常以 /v1 结尾。")} error={errors.baseUrl}>
        {(a) => <Input {...a} type="url" className="font-mono" value={d.baseUrl} readOnly={readOnly} onChange={(e) => set("baseUrl", e.target.value)} />}
      </FormRow>
      )}
      {d.protocol !== "builtin" && (
      <FormRow
        id="provider-model"
        label={t("模型 ID")}
        help={
          d.protocol === "openrouter"
            ? catalogue.length
              ? t("可从 OpenRouter 模型列表中选择，也可以直接输入任意模型 ID。")
              : t("直接输入 OpenRouter 模型 ID，例如 anthropic/claude-sonnet-4.5。")
            : t("填写模型服务提供的准确名称。")
        }
        error={errors.model}
      >
        {(a) => (
          <>
            <Input
              {...a}
              className="font-mono"
              value={d.model}
              readOnly={readOnly}
              list={d.protocol === "openrouter" && !readOnly ? "openrouter-models" : undefined}
              onChange={(e) => onChange(withModel(d, e.target.value, catalogue))}
              placeholder={d.protocol === "openrouter" ? "anthropic/claude-sonnet-4.5" : t("模型服务中的 model ID")}
            />
            {d.protocol === "openrouter" && !readOnly && (
              <datalist id="openrouter-models">
                {catalogue.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </datalist>
            )}
          </>
        )}
      </FormRow>
      )}
      {readOnly ? (
        <p className="m-0 text-caption text-ink-3">{hasSecret ? t("API Key 已加密保存。") : t("还没有保存 API Key。")}</p>
      ) : (
        <FormRow
          id="provider-secret"
          label="API Key"
          help={hasSecret ? t("已保存，留空保持原密钥。") : d.protocol === "openrouter" ? t("在 openrouter.ai/keys 创建 Key 后填入。") : t("无密钥的本地兼容服务可以填写 local。")}
          error={errors.secret}
        >
          {(a) => (
            <Input {...a} type="password" autoComplete="new-password" value={d.secret} onChange={(e) => set("secret", e.target.value)} placeholder={hasSecret ? t("密钥已保存") : t("输入 API Key")} />
          )}
        </FormRow>
      )}
      <FormRow id="provider-context" label={t("上下文窗口 Tokens")} help={t("用于限制传给模型的历史上下文，请按实际模型填写。4096–2000000。")} error={errors.contextWindow}>
        {(a) => numberInput("contextWindow", a)}
      </FormRow>
      <div className="grid grid-cols-2 gap-3">
        <FormRow id="provider-input-cost" label={t("输入单价")} help={t("每百万 token 的价格，用于成本统计。不清楚可留 0。")} error={errors.inputCost}>
          {(a) => numberInput("inputCost", a, "0.01")}
        </FormRow>
        <FormRow id="provider-output-cost" label={t("输出单价")} help={t("每百万 token 的价格。")} error={errors.outputCost}>
          {(a) => numberInput("outputCost", a, "0.01")}
        </FormRow>
      </div>
      <FormRow id="provider-cache" label={t("提示词缓存")} help={t("系统提示词、技能和记忆每轮重复发送，开启缓存能显著降低成本。服务不支持时会被忽略。")}>
        {(a) => (
          <Pick
            {...a}
            {...guard}
            label={t("提示词缓存")}
            value={d.cacheRetention}
            onChange={(v) => set("cacheRetention", v as ProviderDraft["cacheRetention"])}
            options={[
              { value: "short", label: t("短期缓存（推荐）") },
              { value: "long", label: t("长期缓存") },
              { value: "none", label: t("不缓存") },
            ]}
          />
        )}
      </FormRow>
      <FormRow id="provider-max-retries" label={t("失败重试次数")} help={t("遇到限流或服务端错误时自动重试，0 表示立即失败。0–5。")} error={errors.maxRetries}>
        {(a) => numberInput("maxRetries", a)}
      </FormRow>
      <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
        <legend className="mb-1.5 p-0 text-ui font-medium text-ink">{t("模型能力")}</legend>
        <label className="flex items-center gap-2 text-ui text-ink-2">
          <Checkbox {...guard} checked={d.supportsReasoning} onCheckedChange={(v) => set("supportsReasoning", !!v)} />
          {t("支持推理/思考（Agent 才能设置推理档位）")}
        </label>
        <label className="flex items-center gap-2 text-ui text-ink-2">
          <Checkbox {...guard} checked={d.supportsImages} onCheckedChange={(v) => set("supportsImages", !!v)} />
          {t("支持图片输入")}
        </label>
      </fieldset>
    </div>
  );
}
