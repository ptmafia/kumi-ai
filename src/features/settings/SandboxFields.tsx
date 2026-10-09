import { useState } from "react";
import { CheckCircle2 } from "lucide-react";
import { FormRow } from "@/components/FormRow";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import { t } from "@/lib/i18n";
import { SANDBOX_MODE_OPTIONS, sandboxModeOptions, type SandboxForm, type SandboxMode } from "./sandboxForm";

/**
 * 执行服务表单的纯展示部分（不碰 @/api，可静态渲染测试）。平台开通了托管执行环境时（K-22）它是默认：上面一张
 * 「已开启 · 平台托管」卡片，自带 E2B / 自建收进「高级」（已经在用它们时展开）；平台没开通时就是两种自带方式选一。
 */
export function SandboxFields({
  form,
  hasKey,
  keyFromOtherMode,
  cloudflareAvailable,
  error,
  onChange,
}: {
  form: SandboxForm;
  /** 当前这种方式已经存了密钥（E2B 与自建共用一份，换了方式就不算，SandboxPage 按保存过的方式判断） */
  hasKey: boolean;
  /** 换了方式（E2B ↔ 自建）而之前存过密钥：提醒要重新填 */
  keyFromOtherMode?: boolean;
  /** 平台（服务端 env）开通了 Cloudflare 沙箱 */
  cloudflareAvailable: boolean;
  error: string | null;
  onChange: <K extends keyof SandboxForm>(k: K, v: SandboxForm[K]) => void;
}) {
  const modeOption = SANDBOX_MODE_OPTIONS.find((o) => o.value === form.mode)!;
  const hosted = SANDBOX_MODE_OPTIONS.find((o) => o.value === "cloudflare")!;
  const [advanced, setAdvanced] = useState(form.mode !== "cloudflare");
  const showAdvanced = !cloudflareAvailable || advanced || form.mode !== "cloudflare";
  // 没有任何执行服务时不悄悄失效：写明哪些能力用不了（设置清晰度走查 W-04）
  const none = (form.mode === "external" && !form.url.trim()) || (form.mode === "cloudflare" && !cloudflareAvailable);
  const keyHelp = (fresh: string) => (hasKey ? t("密钥已保存，留空则不变。") : keyFromOtherMode ? t("换了方式，需要重新填写密钥。") : fresh);
  return (
    <>
      {none && (
        <p role="status" className="m-0 rounded-md bg-warn-bg px-3 py-2 text-ui text-warn-fg">
          {t("现在没有执行服务：Agent 不能执行命令、处理文件或运行技能里的脚本，也做不了应用。")}
        </p>
      )}
      {cloudflareAvailable && (
        <div className="flex flex-col gap-1.5 rounded-md border border-border-soft bg-surface px-3 py-2.5">
          <p className="m-0 flex items-center gap-1.5 text-ui font-medium text-ink">
            {form.mode === "cloudflare" && <CheckCircle2 aria-hidden className="size-4 text-ok-fg" />}
            {form.mode === "cloudflare" ? t("已开启 · 平台托管的执行环境") : t("平台托管的执行环境")}
          </p>
          <p className="m-0 text-caption text-ink-3">{hosted.description}</p>
          {form.mode !== "cloudflare" && (
            <Button type="button" variant="secondary" size="sm" className="self-start" onClick={() => onChange("mode", "cloudflare")}>
              {t("改用平台托管（保存后生效）")}
            </Button>
          )}
        </div>
      )}
      {!showAdvanced ? (
        <Button type="button" variant="ghost" size="sm" className="self-start" onClick={() => setAdvanced(true)}>
          {t("高级：使用自己的执行服务")}
        </Button>
      ) : (
        <div className="flex flex-col gap-2">
          {cloudflareAvailable && <p className="m-0 text-ui font-medium text-ink">{t("高级：使用自己的执行服务")}</p>}
          <Segmented<SandboxMode> value={form.mode} onChange={(v) => onChange("mode", v)} options={sandboxModeOptions({ cloudflareAvailable, current: form.mode }).map((o) => ({ value: o.value, label: o.label }))} />
          {form.mode !== "cloudflare" && <p className="m-0 text-caption text-ink-3">{modeOption.description}</p>}
        </div>
      )}
      {form.mode === "e2b" ? (
        <>
          <FormRow id="sandbox-key" label="E2B API Key" error={error} help={keyHelp(t("在 e2b.dev 控制台创建；只保存在服务端，已加密。"))}>
            {(a) => <Input {...a} type="password" autoComplete="new-password" value={form.key} onChange={(e) => onChange("key", e.target.value)} placeholder="e2b_…" />}
          </FormRow>
          <FormRow id="sandbox-template" label={t("E2B 模板")} help={t("留空用 E2B 的默认环境。需要预装特定软件时，填你们在 E2B 里做好的模板名或 ID。")}>
            {(a) => <Input {...a} className="font-mono" value={form.template} onChange={(e) => onChange("template", e.target.value)} placeholder="base" />}
          </FormRow>
        </>
      ) : form.mode === "cloudflare" ? (
        cloudflareAvailable ? null : <p className="m-0 text-ui text-warn-fg">{t("已不再提供平台托管的执行环境，请换成其他执行服务。")}</p>
      ) : (
        <>
          <FormRow id="sandbox-url" label={t("执行服务地址")} error={error} help={t("留空表示不使用执行服务。")}>
            {(a) => <Input {...a} type="url" className="font-mono" value={form.url} onChange={(e) => onChange("url", e.target.value)} placeholder="https://sandbox.example.com/execute" />}
          </FormRow>
          <FormRow id="sandbox-key" label={t("访问令牌")} help={keyHelp(t("填执行服务提供的访问令牌。"))}>
            {(a) => <Input {...a} type="password" autoComplete="new-password" value={form.key} onChange={(e) => onChange("key", e.target.value)} />}
          </FormRow>
        </>
      )}
    </>
  );
}
