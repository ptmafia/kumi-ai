import { useRef, useState } from "react";
import { toast } from "sonner";
import { patch } from "@/api";
import type { Bootstrap } from "../../../shared/types";
import { useDiscardGuard } from "@/components/useDiscardGuard";
import { FormActions } from "@/components/FormActions";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import { SettingsHeader } from "./SettingsHeader";
import { SandboxFields } from "./SandboxFields";
import { sandboxPayload, validateSandboxForm, type SandboxForm } from "./sandboxForm";

/**
 * 设置 · 执行服务（沙箱）：三种模式选一（sandboxForm.ts）。
 *   - 平台托管（Cloudflare）：平台在服务端配好了桥接 Worker，开通时是默认（K-22），不填任何东西；
 *   - E2B（自带 API Key，高级）：只填 E2B API Key 与可选模板；
 *   - 自建执行服务（高级）：URL + Token（docs/SANDBOX.md 协议）。
 * 密钥只写不读，留空表示保持不变。提交门槛、重入保护、离开确认与之前一致。只有所有者进得来。
 */
export function SandboxPage({ data, refresh }: { data: Bootstrap; refresh: () => Promise<void> }) {
  const saved = (): SandboxForm => ({
    mode: data.settings.sandboxMode === "e2b" || data.settings.sandboxMode === "cloudflare" ? data.settings.sandboxMode : "external",
    key: "",
    url: data.settings.sandboxUrl || "",
    template: data.settings.e2bTemplate || "",
  });
  const [base, setBase] = useState<SandboxForm>(saved);
  const [form, setForm] = useState<SandboxForm>(base);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const set = <K extends keyof SandboxForm>(k: K, v: SandboxForm[K]) => {
    setForm((f) => ({ ...f, [k]: v }));
    setError(null);
  };
  const dirty =
    form.mode !== base.mode || form.url.trim() !== base.url || form.template.trim() !== base.template || form.key !== "";
  const canSubmit = dirty && !saving;
  // E2B 与自建执行服务共用一份已存的密钥：换了方式就不算「已保存」，要重新填（设置清晰度走查 W-05）
  const keySaved = data.settings.hasSandboxKey && form.mode === base.mode;
  const guard = useDiscardGuard({
    active: dirty,
    onDiscard: () => setForm(base),
    description: t("这次填写的执行服务设置不会保存。"),
  });
  const submitting = useRef(false);
  const save = async () => {
    if (submitting.current) return;
    submitting.current = true;
    try {
      const problem = validateSandboxForm(form, { hasKey: keySaved });
      if (problem) {
        setError(problem);
        document.getElementById(form.mode === "e2b" ? "sandbox-key" : "sandbox-url")?.focus();
        return;
      }
      setError(null);
      setSaving(true);
      try {
        await patch("/settings", sandboxPayload(form));
        const next: SandboxForm = { ...form, key: "", url: form.url.trim(), template: form.template.trim() };
        setBase(next);
        setForm(next);
        await refresh().catch(() => {});
        toast.success(t("执行服务已保存"));
      } catch (e) {
        toast.error(t("执行服务保存失败：{message}", { message: (e as Error).message }));
      } finally {
        setSaving(false);
      }
    } finally {
      submitting.current = false;
    }
  };
  return (
    <>
      <SettingsHeader
        title={t("执行服务")}
        description={t("Agent 跑命令、处理文件、运行技能里的脚本、做应用，都在这里设置的隔离环境里进行；没有执行服务，这些能力都用不了。")}
      />
      <form
        noValidate
        className="mx-4 md:mx-8 mb-8 flex max-w-xl flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!canSubmit) return;
          void save();
        }}
      >
        <SandboxFields form={form} hasKey={keySaved} keyFromOtherMode={data.settings.hasSandboxKey && !keySaved && form.mode !== "cloudflare"} cloudflareAvailable={!!data.settings.cloudflare?.sandbox} error={error} onChange={set} />
        <p className="m-0 rounded-md bg-surface-2 px-3 py-2 text-ui text-ink-2">
          {t("沙箱里执行命令、读写文件默认不用逐次确认（可以在 Agent 的「沙箱工具」里改），运行技能脚本每次都要确认。Kumi 本身不会运行上传的 Shell、Python 或 JavaScript。")}
        </p>
        <FormActions hint={!dirty ? t("没有需要保存的更改") : undefined}>
          <Button type="submit" disabled={!canSubmit}>
            {saving && <Spinner aria-hidden className="size-3.5" />}
            {saving ? t("保存中…") : t("保存执行服务设置")}
          </Button>
        </FormActions>
      </form>
      {guard.dialog}
    </>
  );
}
