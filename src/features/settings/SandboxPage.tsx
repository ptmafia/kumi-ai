import { useRef, useState } from "react";
import { toast } from "sonner";
import { patch } from "@/api";
import type { Bootstrap } from "../../../shared/types";
import { useDiscardGuard } from "@/components/useDiscardGuard";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import { SettingsHeader } from "./SettingsHeader";
import { SandboxFields } from "./SandboxFields";
import { sandboxPayload, validateSandboxForm, type SandboxForm } from "./sandboxForm";

/**
 * 设置 · 执行服务（沙箱）：三种模式选一（sandboxForm.ts）。
 *   - E2B（内置）：只填 E2B API Key 与可选模板，Agent 的沙箱工具与技能脚本直接在 E2B 云沙箱里执行；
 *   - Cloudflare（内置）：平台在服务端配好了桥接 Worker，工作空间选中即用，不填任何东西；
 *   - 自建执行服务：URL + Token（docs/SANDBOX.md 协议）。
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
      const problem = validateSandboxForm(form, { hasKey: data.settings.hasSandboxKey });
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
        title={t("执行服务（沙箱）")}
        description={t("Agent 的沙箱工具（bash / 读写文件）与 Skills 脚本都在这里配置的沙箱里执行。留空时仍可使用技能正文和引用文件。")}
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
        <SandboxFields form={form} hasKey={data.settings.hasSandboxKey} cloudflareAvailable={!!data.settings.cloudflare?.sandbox} error={error} onChange={set} />
        <p className="m-0 rounded-md bg-surface-2 px-3 py-2 text-ui text-ink-2">
          {t("bash、写文件、编辑文件与脚本执行每次都需要在会话中确认；读文件免确认。工作台自身不执行上传的 Shell、Python 或 JavaScript。")}
        </p>
        <div className="flex items-center gap-3">
          <Button type="submit" disabled={!canSubmit}>
            {saving && <Spinner label={t("保存中")} className="size-3.5" />}
            {t("保存执行设置")}
          </Button>
          {!dirty && <span className="text-caption text-ink-3">{t("没有需要保存的更改")}</span>}
        </div>
      </form>
      {guard.dialog}
    </>
  );
}
