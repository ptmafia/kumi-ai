import { useState } from "react";
import { toast } from "sonner";
import { Eye, RefreshCw } from "lucide-react";
import type { FormRecord } from "../../../../shared/forms/api.ts";
import { useConfirm } from "@/components/useConfirm";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Segmented } from "@/components/ui/segmented";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { t } from "@/lib/i18n";
import { previewLink } from "../api";
import { DEFAULT_POPUP, embedSnippet, manualSnippet, popupSnippet, type PopupConfig, type PopupFrequency, type PopupTrigger } from "./snippets";
import { CodeBlock, CopyField, Hint, QrCode, Section } from "./ui";

type Place = "embed" | "popup" | "manual";

/**
 * 分享（静态稿 04 左栏）：公开链接 + 二维码、预览链接（不计数、不存答卷）、放到网站上（网页内嵌 / 弹窗 / 手动触发）。
 * 链接在第一次发布时定下，之后发布新版本不变。
 */
export function ShareSection({ record, canEdit }: { record: FormRecord; canEdit: boolean }) {
  const links = record.links;
  const code = record.code;
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Section title={t("公开链接")} description={t("把链接或二维码发给填写者。地址在第一次发布时定下，之后发布新版本也不变。")}>
        {links ? (
          <div className="flex min-w-0 flex-wrap items-start gap-4">
            <div className="flex min-w-[16rem] flex-1 flex-col gap-2">
              <CopyField value={links.page} label={t("公开链接")} />
              <Hint>{t("默认按访客浏览器的语言显示；链接后加 ?lang=en-US 可以指定语言。")}</Hint>
              {record.status === "paused" && <Hint className="text-warn-fg">{t("收集已暂停：现在打开链接会看到「已暂停」。")}</Hint>}
            </div>
            <QrCode text={links.page} name={record.name} />
          </div>
        ) : (
          <Hint>{t("第一次发布后，这里给出公开链接和二维码。")}</Hint>
        )}
        <PreviewLink formId={record.id} canEdit={canEdit} />
      </Section>
      <Section title={t("放到网站上")} description={t("把表单放进你自己的网页：网页内嵌、弹窗，或用你自己的按钮打开。三种方式和链接共用一份答卷，分析里可以按来源筛选。")}>
        {links && code ? <Placement page={links.page} code={code} /> : <Hint>{t("第一次发布后，这里给出可以直接粘贴的代码。")}</Hint>}
      </Section>
    </div>
  );
}

function PreviewLink({ formId, canEdit }: { formId: string; canEdit: boolean }) {
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmEl, ask] = useConfirm();
  const get = async () => {
    setBusy(true);
    try {
      setUrl((await previewLink(formId)).url);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex min-w-0 flex-col gap-2 border-t border-divider pt-3">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1">
          <p className="m-0 text-ui text-ink">{t("预览链接")}</p>
          <Hint>{t("给同事看草稿：显示编辑器里的最新内容，提交不计数、不存答卷。")}</Hint>
        </div>
        {!url && canEdit && (
          <Button variant="secondary" size="sm" disabled={busy} onClick={() => void get()}>
            <Eye />
            {t("拿预览链接")}
          </Button>
        )}
      </div>
      {url && (
        <div className="flex min-w-0 items-center gap-2">
          <div className="min-w-0 flex-1">
            <CopyField value={url} label={t("预览链接")} />
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={() =>
              ask({
                title: t("换一个预览链接？"),
                description: t("旧的预览链接会立即失效，拿到它的人打不开了。"),
                confirmLabel: t("换新链接"),
                tone: "primary",
                successMessage: t("已换成新的预览链接"),
                onConfirm: async () => setUrl((await previewLink(formId, true)).url),
              })
            }
          >
            <RefreshCw />
            {t("换新链接")}
          </Button>
        </div>
      )}
      {confirmEl}
    </div>
  );
}

function Placement({ page, code }: { page: string; code: string }) {
  const [place, setPlace] = useState<Place>("embed");
  const [popup, setPopup] = useState<PopupConfig>(DEFAULT_POPUP);
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div>
        <Segmented
          aria-label={t("放法")}
          value={place}
          onChange={setPlace}
          options={[
            { value: "embed", label: t("网页内嵌") },
            { value: "popup", label: t("弹窗") },
            { value: "manual", label: t("手动触发") },
          ]}
        />
      </div>
      {place === "embed" && (
        <>
          <Hint>{t("把代码放到网页里想显示表单的位置。表单高度跟着内容自动伸缩，不用设置高度。")}</Hint>
          <CodeBlock code={embedSnippet(page, code)} label={t("网页内嵌代码")} />
        </>
      )}
      {place === "popup" && (
        <>
          <PopupOptions value={popup} onChange={setPopup} />
          <CodeBlock code={popupSnippet(page, code, popup)} label={t("弹窗代码")} />
          <Hint>{t("访客按 Esc、点遮罩或表单里的关闭按钮都能关掉弹窗。")}</Hint>
        </>
      )}
      {place === "manual" && (
        <>
          <Hint>{t("页面上不自动弹出；访客点你的按钮（或你的代码调用 KumiForm.open()）时才打开表单弹窗。示例里的按钮可以换成你自己的。")}</Hint>
          <CodeBlock code={manualSnippet(page, code)} label={t("手动触发代码")} />
        </>
      )}
    </div>
  );
}

function PopupOptions({ value, onChange }: { value: PopupConfig; onChange: (v: PopupConfig) => void }) {
  const set = (p: Partial<PopupConfig>) => onChange({ ...value, ...p });
  const triggers: Array<{ value: PopupTrigger; label: string }> = [
    { value: "immediate", label: t("打开页面就弹") },
    { value: "delay", label: t("停留几秒后") },
    { value: "scroll", label: t("滚动到一定位置") },
    { value: "exit", label: t("要离开页面时（电脑）") },
  ];
  const freqs: Array<{ value: PopupFrequency; label: string }> = [
    { value: "once", label: t("每位访客只弹一次") },
    { value: "session", label: t("每次访问弹一次") },
    { value: "always", label: t("每次打开页面都弹") },
  ];
  return (
    <div className="grid min-w-0 gap-3 sm:grid-cols-2">
      <div className="flex min-w-0 flex-col gap-1">
        <Label htmlFor="popup-trigger" className="text-caption text-ink-2">
          {t("什么时候弹")}
        </Label>
        <div className="flex min-w-0 items-center gap-2">
          <Select value={value.trigger} onValueChange={(v) => set({ trigger: v as PopupTrigger })}>
            <SelectTrigger id="popup-trigger" className="min-w-0 flex-1">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {triggers.map((o) => (
                <SelectItem key={o.value} value={o.value}>
                  {o.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {value.trigger === "delay" && (
            <NumberUnit label={t("秒")} value={value.delay} min={0} max={600} onChange={(n) => set({ delay: n })} aria={t("延时秒数")} />
          )}
          {value.trigger === "scroll" && (
            <NumberUnit label="%" value={value.scroll} min={1} max={100} onChange={(n) => set({ scroll: n })} aria={t("滚动到页面的百分比")} />
          )}
        </div>
      </div>
      <div className="flex min-w-0 flex-col gap-1">
        <Label htmlFor="popup-frequency" className="text-caption text-ink-2">
          {t("弹几次")}
        </Label>
        <Select value={value.frequency} onValueChange={(v) => set({ frequency: v as PopupFrequency })}>
          <SelectTrigger id="popup-frequency">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {freqs.map((o) => (
              <SelectItem key={o.value} value={o.value}>
                {o.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </div>
  );
}

function NumberUnit({ label, value, min, max, onChange, aria }: { label: string; value: number; min: number; max: number; onChange: (n: number) => void; aria: string }) {
  return (
    <div className="flex shrink-0 items-center gap-1">
      <Input
        type="number"
        aria-label={aria}
        className="w-20 tabular-nums"
        min={min}
        max={max}
        value={value}
        onChange={(e) => onChange(Math.min(max, Math.max(min, Math.round(Number(e.target.value) || 0))))}
      />
      <span className="text-caption text-ink-3">{label}</span>
    </div>
  );
}
