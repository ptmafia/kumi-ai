import { useEffect, useState } from "react";
import type { LpEditorHandle, SectionFloat } from "@ptengine/lp-editor";
import type { FormSummary } from "../../../../../shared/forms/api.ts";
import { api } from "@/api";
import { go } from "@/app/useRoute";
import { Button } from "@/components/ui/button";
import { SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Select } from "./locked";
import { t } from "@/lib/i18n";
import { FORM_COMPONENT_ID } from "../kumiFormComponent";
import { Commit } from "./Commit";
import { ComponentFields } from "./ComponentFields";

/**
 * 设置页签（inspectorSlot 的 settings）：名称与说明（图层里显示名称，说明给 AI 和同事看）；区块另有锚点（按钮「跳到页面里的位置」用）与浮动；
 * 组件（内置件 / 库组件）按组件契约列设置项；Kumi 表单组件的设置是选一份表单。
 */
export function SettingsPanel({ handle }: { handle: LpEditorHandle }) {
  const id = handle.inspector().targetId;
  if (!id) return null;
  const general = handle.generalSettings(id);
  const info = handle.describe([id])[0];
  const section = info?.kind === "section" ? handle.sectionSettings(id) : null;
  const comp = info?.kind === "component" ? handle.componentSettings(id) : null;
  return (
    <div className="flex flex-col gap-4 px-3 py-3" data-lp-settings-panel key={id}>
      {comp && (comp.type === "lib" && comp.componentId === FORM_COMPONENT_ID ? <KumiFormSettings handle={handle} id={id} current={String(comp.settings.form ?? "")} /> : <ComponentFields handle={handle} id={id} view={comp} />)}
      <section className="flex flex-col gap-2">
        <h3 className="m-0 text-micro font-medium text-ink-3">{t("名称与说明")}</h3>
        <Commit label={t("名称")} value={general?.name ?? ""} placeholder={t("在图层里显示的名字")} onCommit={(v) => handle.rename(id, v.trim() || null)} data="name" />
        <Commit label={t("说明")} multiline value={general?.description ?? ""} placeholder={t("这一块是做什么的（给 AI 和同事看）")} onCommit={(v) => handle.setDescription(id, v.trim() || null)} data="description" />
      </section>
      {section && (
        <section className="flex flex-col gap-2">
          <h3 className="m-0 text-micro font-medium text-ink-3">{t("区块")}</h3>
          <Commit
            label={t("锚点")}
            value={section.anchorId ?? ""}
            placeholder={t("例如 pricing")}
            help={t("按钮选「跳到页面里的位置」时用它。")}
            onCommit={(v) => handle.setAnchorId(id, v.trim() || null)}
            data="anchor"
          />
          <label className="flex flex-col gap-1 text-caption text-ink-2">
            {t("滚动时")}
            <Select value={section.float} onValueChange={(v) => handle.setSectionFloat(id, v as SectionFloat)}>
              <SelectTrigger className="h-7 text-caption">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">{t("跟着页面滚动")}</SelectItem>
                <SelectItem value="sticky-top">{t("滚到顶部时吸顶")}</SelectItem>
                <SelectItem value="sticky-bottom">{t("滚到底部时吸底")}</SelectItem>
                <SelectItem value="fixed-top">{t("一直固定在顶部")}</SelectItem>
                <SelectItem value="fixed-bottom">{t("一直固定在底部")}</SelectItem>
              </SelectContent>
            </Select>
          </label>
        </section>
      )}
    </div>
  );
}

/** Kumi 表单组件：选一份表单（列出看得到的表单，没发布的标出来——发布落地页前要先发布表单） */
function KumiFormSettings({ handle, id, current }: { handle: LpEditorHandle; id: string; current: string }) {
  const [forms, setForms] = useState<FormSummary[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    api<{ forms: FormSummary[] }>("/forms").then(
      (r) => alive && setForms(r.forms),
      (e) => alive && setError((e as Error).message),
    );
    return () => {
      alive = false;
    };
  }, []);
  const picked = forms?.find((f) => f.id === current);
  return (
    <section className="flex flex-col gap-2" data-lp-kumi-form-settings>
      <h3 className="m-0 text-micro font-medium text-ink-3">{t("Kumi 表单")}</h3>
      <p className="m-0 text-micro text-ink-3">{t("发布后这里换成表单本身，答卷照常进表单和本体。")}</p>
      {error ? (
        <p className="m-0 text-micro text-err-fg">{error}</p>
      ) : (
        <Select value={current} onValueChange={(v) => handle.setComponentSettings(id, { form: v })} disabled={!forms}>
          <SelectTrigger className="h-7 text-caption" aria-label={t("表单")} data-lp-kumi-form-pick>
            <SelectValue placeholder={forms ? t("选一份表单") : t("正在加载…")} />
          </SelectTrigger>
          <SelectContent>
            {(forms ?? []).map((f) => (
              <SelectItem key={f.id} value={f.id} hint={f.publishedVersion ? undefined : t("未发布")}>
                {f.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {forms && forms.length === 0 && (
        <Button variant="secondary" size="sm" onClick={() => go({ name: "formNew" })}>
          {t("先去建一份表单")}
        </Button>
      )}
      {picked && !picked.publishedVersion && (
        <p className="m-0 rounded-md bg-warn-bg px-2 py-1.5 text-micro text-warn-fg">
          {t("这份表单还没发布：发布表单后落地页才能发布。")}{" "}
          <button type="button" className="relative hit-area underline underline-offset-2" onClick={() => go({ name: "formEdit", id: picked.id, tab: "publish" })}>
            {t("去发布表单")}
          </button>
        </p>
      )}
    </section>
  );
}
