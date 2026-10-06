import { useRef, useState } from "react";
import { toast } from "sonner";
import { patch } from "@/api";
import type { Bootstrap } from "../../../shared/types";
import { useDiscardGuard } from "@/components/useDiscardGuard";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { SettingsHeader } from "./SettingsHeader";
import { PublishFields } from "./PublishFields";
import { publishPayload, validatePublishForm, type PublishForm } from "./publishForm";

/** 设置 · 应用发布（Cloudflare Workers for Platforms）。只有所有者进得来。 */
export function PublishPage({ data, refresh }: { data: Bootstrap; refresh: () => Promise<void> }) {
  const p = data.settings.publish;
  const saved = (): PublishForm => ({ accountId: p?.accountId ?? "", namespace: p?.namespace ?? "", urlTemplate: p?.urlTemplate ?? "", token: "" });
  const [base, setBase] = useState<PublishForm>(saved);
  const [form, setForm] = useState<PublishForm>(base);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const set = <K extends keyof PublishForm>(k: K, v: PublishForm[K]) => {
    setForm((f) => ({ ...f, [k]: v }));
    setError(null);
  };
  const dirty = (Object.keys(form) as (keyof PublishForm)[]).some((k) => form[k].trim() !== base[k].trim());
  const guard = useDiscardGuard({ active: dirty, onDiscard: () => setForm(base), description: "这次填写的应用发布设置不会保存。" });
  const submitting = useRef(false);
  const save = async () => {
    if (submitting.current) return;
    submitting.current = true;
    try {
      const problem = validatePublishForm(form, { hasToken: !!p?.hasToken });
      if (problem) {
        setError(problem);
        return;
      }
      setSaving(true);
      try {
        await patch("/settings/publish", publishPayload(form));
        const next = { ...form, token: "" };
        setBase(next);
        setForm(next);
        await refresh().catch(() => {});
        toast.success(form.accountId.trim() ? "应用发布已配置" : "已关闭应用发布");
      } catch (e) {
        toast.error(`保存失败：${(e as Error).message}`);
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
        title="应用发布"
        description="把 Agent 做好的 Web 应用发布到你的 Cloudflare（Workers for Platforms），得到可以直接嵌入你自己产品里的地址。资产库里的 HTML 页面与项目包也能一键发布。"
      />
      <form
        noValidate
        className="mx-8 mb-8 flex max-w-xl flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (dirty && !saving) void save();
        }}
      >
        <PublishFields form={form} hasToken={!!p?.hasToken} error={error} onChange={set} />
        <div className="flex items-center gap-3">
          <Button type="submit" disabled={!dirty || saving}>
            {saving && <Spinner label="保存中" className="size-3.5" />}
            保存发布设置
          </Button>
          {!dirty && <span className="text-caption text-ink-4">{p?.configured ? "已配置" : "未配置"}</span>}
        </div>
      </form>
      {guard.dialog}
    </>
  );
}
