import { useState } from "react";
import type { CatalogProvider, OpenRouterModel } from "../../../../shared/types";
import { Pick } from "@/components/Field";
import { FormRow } from "@/components/FormRow";
import { readOnlyGuard } from "@/components/readOnly";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { locale, t } from "@/lib/i18n";
import { LOCALE_TAG } from "../../../../shared/i18n/index.ts";
import { canGenerateImages, PROTOCOL_OPTIONS, withBuiltinModel, withModel, withProtocol, type Protocol, type ProviderDraft, type ProviderErrors } from "./providerForm";

/**
 * 模型连接表单的字段（字段、帮助文字、联动与基线 §6 一致）。只负责显示和改 draft。
 * 第一屏只放接上模型必须填的（走查 K-29）：名称、接口协议、服务商与模型（或 Base URL 与模型 ID）、API Key；
 * 单价、上下文窗口、缓存、重试、模型能力收进「高级设置」，常用服务商会自动带出这些值。
 */
export function ProviderFields({
  draft: d,
  errors,
  onChange,
  isNew,
  hasSecret,
  secretNote = null,
  readOnly,
  catalogue,
  builtinCatalog = [],
}: {
  draft: ProviderDraft;
  errors: ProviderErrors;
  onChange: (d: ProviderDraft) => void;
  isNew: boolean;
  hasSecret: boolean;
  /** 保存时原来的 Key 会被清除的提示（换了服务地址，providerSecretAfterSave） */
  secretNote?: string | null;
  readOnly: boolean;
  catalogue: OpenRouterModel[];
  /** pi-ai 内置目录（protocol=builtin 时用） */
  builtinCatalog?: CatalogProvider[];
}) {
  const set = <K extends keyof ProviderDraft>(k: K, v: ProviderDraft[K]) => onChange({ ...d, [k]: v });
  const guard = readOnlyGuard(readOnly);
  const numberInput = (k: "contextWindow" | "inputCost" | "outputCost" | "maxRetries", a: object, step?: string) => (
    <NumberInput {...a} step={step} value={d[k]} readOnly={readOnly} onChange={(v) => set(k, v)} />
  );
  // 「高级设置」里的字段出错时自动展开（保存时 ProviderDrawer 会聚焦第一个出错的字段）
  const advancedError = !!(errors.contextWindow || errors.maxRetries || errors.inputCost || errors.outputCost);
  return (
    <div className="flex flex-col gap-4">
      <FormRow id="provider-name" label={t("连接名称")} error={errors.name}>
        {(a) => <Input {...a} value={d.name} readOnly={readOnly} onChange={(e) => set("name", e.target.value)} placeholder={t("例如：团队默认模型")} />}
      </FormRow>
      <FormRow id="provider-protocol" label={t("接口协议")} help={d.protocol === "builtin" ? t("常用服务商直接从列表里选；接自建或其他兼容服务时再换。") : isNew ? t("切换协议时，Base URL 会换成这个协议的默认地址。") : undefined}>
        {(a) => <Pick {...a} {...guard} label={t("接口协议")} value={d.protocol} onChange={(v) => onChange(withProtocol(d, v as Protocol, isNew))} options={PROTOCOL_OPTIONS} />}
      </FormRow>
      {d.protocol === "builtin" ? (
        <>
          <FormRow id="provider-builtin-provider" label={t("模型服务")} help={t("选好服务商，接口地址和价格会自动填好。")} error={errors.builtinProvider}>
            {(a) => (
              <Pick
                {...a}
                {...guard}
                label={t("模型服务")}
                placeholder={t("选择服务商…")}
                value={d.builtinProvider}
                onChange={(v) => onChange(withBuiltinModel(d, v, "", builtinCatalog))}
                options={builtinCatalog.map((p) => ({ value: p.id, label: t("{name}（{id}）", { name: p.name, id: p.id }) }))}
              />
            )}
          </FormRow>
          <FormRow id="provider-builtin-model" label={t("模型")} help={t("选中后，单价、上下文窗口和能力会自动填好，需要时在「高级设置」里改。")} error={errors.model}>
            {(a) => (
              <Pick
                {...a}
                {...guard}
                label={t("模型")}
                placeholder={d.builtinProvider ? t("选择模型…") : t("先选服务商")}
                value={d.model}
                onChange={(v) => onChange(withBuiltinModel(d, d.builtinProvider, v, builtinCatalog))}
                options={(builtinCatalog.find((p) => p.id === d.builtinProvider)?.models ?? []).map((m) => ({ value: m.id, label: t("{name}（{id}）", { name: m.name, id: m.id }) }))}
              />
            )}
          </FormRow>
        </>
      ) : readOnly && !d.baseUrl ? null : (
      // 非所有者拿不到接口地址（服务端不给，界面扫描 M3）：只读时没有地址就不显示这一行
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
              placeholder={d.protocol === "openrouter" ? "anthropic/claude-sonnet-4.5" : t("模型服务里的模型 ID")}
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
      {secretNote && !readOnly && <p className="m-0 rounded-md bg-warn-surface px-3 py-2 text-ui text-warn-fg">{secretNote}</p>}
      {readOnly ? (
        <p className="m-0 text-caption text-ink-3">{hasSecret ? t("API Key 已加密保存。") : t("还没有保存 API Key。")}</p>
      ) : (
        <FormRow
          id="provider-secret"
          label={t("API Key")}
          help={hasSecret ? t("密钥已保存，留空则不变。") : d.protocol === "openrouter" ? t("在 openrouter.ai/keys 创建 Key 后填入。") : t("无密钥的本地兼容服务可以填写 local。连本地或内网的服务，还需要平台管理员开启内网访问。")}
          error={errors.secret}
        >
          {(a) => (
            <Input {...a} type="password" autoComplete="new-password" value={d.secret} onChange={(e) => set("secret", e.target.value)} placeholder={hasSecret ? t("密钥已保存") : t("输入 API Key")} />
          )}
        </FormRow>
      )}
      {canGenerateImages(d) && (
        <fieldset className="m-0 flex flex-col gap-2 border-0 p-0" data-provider-image-gen>
          <legend className="mb-1.5 p-0 text-ui font-medium text-ink">{t("图像生成")}</legend>
          <label className="flex items-center gap-2 text-ui text-ink-2">
            <Checkbox {...guard} checked={d.imageGeneration} onCheckedChange={(v) => set("imageGeneration", !!v)} data-provider-image-gen-toggle />
            {t("也用这条连接出图（编辑器里的 AI 生图、选图器的「生成」、AI 生成分享图）")}
          </label>
          {d.imageGeneration && (
            <FormRow id="provider-image-model" label={t("图像生成模型")} help={t("出图用的模型 ID，和上面的对话模型分开填；要是服务的 images 接口支持的模型。")} error={errors.imageModel}>
              {(a) => <Input {...a} className="font-mono" value={d.imageModel} readOnly={readOnly} onChange={(e) => set("imageModel", e.target.value)} placeholder={t("出图模型的 ID")} />}
            </FormRow>
          )}
        </fieldset>
      )}
      <details open={advancedError || undefined} className="group rounded-lg border border-border-soft bg-surface px-3 py-2 [&[open]]:pb-3">
        <summary className="cursor-pointer rounded-md py-1 text-ui font-medium text-ink outline-none select-none focus-visible:shadow-focus">{t("高级设置")}</summary>
        <div className="mt-3 flex flex-col gap-4">
      {d.protocol === "builtin" && <p className="m-0 text-caption text-ink-3">{t("选好模型后，这些值会按服务商的公开信息自动填好，一般不用改。")}</p>}
      <div className="grid grid-cols-2 gap-3">
        <FormRow id="provider-input-cost" label={t("输入单价（USD / 百万 tokens）")} help={t("用于成本统计。不清楚可留 0，这时成本统计会显示为 0。")} error={errors.inputCost}>
          {(a) => numberInput("inputCost", a, "0.01")}
        </FormRow>
        <FormRow id="provider-output-cost" label={t("输出单价（USD / 百万 tokens）")} error={errors.outputCost}>
          {(a) => numberInput("outputCost", a, "0.01")}
        </FormRow>
      </div>
      <FormRow id="provider-context" label={t("上下文窗口（tokens）")} help={t("模型一次最多能读多少内容，按模型说明填。填大了可能报错，填小了会更早忘掉前面的对话。4096–2000000。")} error={errors.contextWindow}>
        {(a) => numberInput("contextWindow", a)}
      </FormRow>
      <FormRow id="provider-cache" label={t("提示词缓存")} help={t("指令、技能和记忆每一步都会重复发给模型，缓存能明显降低费用。长期缓存保留更久，部分服务商会另外收费；不确定就用推荐值。服务不支持时会被忽略。")}>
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
          {t("推理模型（勾选后可以设置思考等级）")}
        </label>
        <label className="flex items-center gap-2 text-ui text-ink-2">
          <Checkbox {...guard} checked={d.supportsImages} onCheckedChange={(v) => set("supportsImages", !!v)} />
          {t("支持图片输入")}
        </label>
      </fieldset>
        </div>
      </details>
    </div>
  );
}

/** 数字按界面语言加千分位（128,000）；聚焦编辑时显示原样数字，避免光标跳动。值本身始终是不带分隔符的字符串 */
export function formatNumberText(v: string): string {
  if (!/^-?\d+(\.\d+)?$/.test(v.trim())) return v;
  const [, frac = ""] = v.trim().split(".");
  return new Intl.NumberFormat(LOCALE_TAG[locale()], { minimumFractionDigits: frac.length, maximumFractionDigits: Math.max(frac.length, 0) }).format(Number(v));
}
function NumberInput({ value, onChange, readOnly, step, ...a }: { value: string; onChange: (v: string) => void; readOnly: boolean; step?: string } & Record<string, unknown>) {
  const [editing, setEditing] = useState(false);
  return (
    <Input
      {...a}
      type="text"
      inputMode={step ? "decimal" : "numeric"}
      className="tabular-nums"
      value={editing ? value : formatNumberText(value)}
      readOnly={readOnly}
      onFocus={() => setEditing(true)}
      onBlur={() => setEditing(false)}
      // 粘贴进来的千分位、全角数字一并去掉 / 转成半角
      onChange={(e) => onChange(e.target.value.replace(/[０-９．]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/[,，\s]/g, ""))}
    />
  );
}
