import { Plus, Trash2 } from "lucide-react";
import type { ComponentSettingsView, LpEditorHandle } from "@ptengine/lp-editor";
import type { components } from "@ptengine/lp-editor-core";
import { Button } from "@/components/ui/button";
import { SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Select } from "./locked";
import { Switch } from "@/components/ui/switch";
import { t } from "@/lib/i18n";
import { Commit } from "./Commit";

type Spec = components.ComponentSettingSpec;
type Settings = Record<string, unknown>;

/** 设置项的显示名（契约里只有 id；常见的给人话，其余显示 id） */
export function fieldLabel(id: string): string {
  const map: Record<string, () => string> = {
    title: () => t("标题"),
    subtitle: () => t("副标题"),
    question: () => t("问题"),
    answer: () => t("回答"),
    content: () => t("内容"),
    image: () => t("图片"),
    label: () => t("文字"),
    text: () => t("文字"),
    buttonText: () => t("按钮文字"),
    buttonUrl: () => t("按钮链接"),
    layout: () => t("版式"),
    style: () => t("样式"),
    autoplay: () => t("自动播放"),
    interval: () => t("间隔（毫秒）"),
    showDots: () => t("显示圆点"),
    showArrows: () => t("显示箭头"),
    defaultOpen: () => t("默认展开"),
    defaultTab: () => t("默认页签"),
    endDate: () => t("结束时间"),
    formName: () => t("表单名"),
    submitText: () => t("提交按钮文字"),
    successMessage: () => t("提交成功提示"),
    formAction: () => t("提交到"),
    placeholder: () => t("占位文字"),
    required: () => t("必填"),
    options: () => t("选项（一行一个）"),
    name: () => t("字段名"),
    fieldType: () => t("类型"),
  };
  return map[id]?.() ?? id;
}

function blockLabel(type: string): string {
  switch (type) {
    case "slide":
      return t("一张");
    case "item":
      return t("一问");
    case "tab":
      return t("一页");
    case "field":
      return t("一个字段");
    default:
      return type;
  }
}

/**
 * 组件设置（内置件按 core 组件契约，库组件按目录项的设置项）：逐项编辑，可重复的块（轮播的每张、FAQ 的每问、选项卡的每页、表单的每个字段）可增删。
 * 一次写入整份设置（setComponentSettings 校验后替换，进撤销栈）。
 */
export function ComponentFields({ handle, id, view }: { handle: LpEditorHandle; id: string; view: ComponentSettingsView }) {
  const settings = view.settings as Settings;
  const write = (next: Settings) => handle.setComponentSettings(id, next);
  const blocks = (settings._blocks as (Settings & { type: string })[] | undefined) ?? [];
  const blockSpecs = view.contract.blocks ?? [];
  return (
    <section className="flex flex-col gap-2" data-lp-component-settings={view.type}>
      <h3 className="m-0 text-micro font-medium text-ink-3">{t("组件设置")}</h3>
      {view.contract.fields
        .filter((f) => !(view.type === "form" && f.id === "formAction"))
        .map((f) => (
          <Field key={f.id} spec={f} value={settings[f.id]} onChange={(v) => write({ ...settings, [f.id]: v })} />
        ))}
      {view.type === "form" && (
        <p className="m-0 rounded-md bg-surface-2 px-2 py-1.5 text-micro text-ink-3">{t("页内表单不把答卷交给 Kumi。要在 Kumi 里收答卷、写进本体，请用组件库里的「Kumi 表单」。")}</p>
      )}
      {blockSpecs.map((bs) => (
        <div key={bs.type} className="flex flex-col gap-2">
          {blocks
            .map((b, i) => ({ b, i }))
            .filter(({ b }) => b.type === bs.type)
            .map(({ b, i }, n) => (
              <div key={i} className="flex flex-col gap-2 rounded-md border border-border-soft px-2 py-2">
                <div className="flex items-center">
                  <span className="flex-1 text-micro text-ink-3">
                    {blockLabel(bs.type)} · {n + 1}
                  </span>
                  <Button variant="ghost" size="icon-sm" className="size-6" aria-label={t("删掉这一项")} onClick={() => write({ ...settings, _blocks: blocks.filter((_, j) => j !== i) })}>
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
                {bs.fields.map((f) => (
                  <Field key={f.id} spec={f} value={b[f.id]} onChange={(v) => write({ ...settings, _blocks: blocks.map((x, j) => (j === i ? { ...x, [f.id]: v } : x)) })} />
                ))}
              </div>
            ))}
          <Button
            variant="secondary"
            size="sm"
            onClick={() => write({ ...settings, _blocks: [...blocks, { type: bs.type, ...Object.fromEntries(bs.fields.map((f) => [f.id, f.default])) }] })}
          >
            <Plus />
            {t("加{what}", { what: blockLabel(bs.type) })}
          </Button>
        </div>
      ))}
    </section>
  );
}

function Field({ spec, value, onChange }: { spec: Spec; value: unknown; onChange: (v: unknown) => void }) {
  const label = fieldLabel(spec.id);
  switch (spec.type) {
    case "boolean":
      return (
        <label className="flex items-center gap-2 text-caption text-ink-2">
          <Switch checked={value === true} onCheckedChange={onChange} />
          {label}
        </label>
      );
    case "enum":
      return (
        <label className="flex flex-col gap-1 text-caption text-ink-2">
          {label}
          <Select value={String(value ?? spec.default) || "__empty"} onValueChange={(v) => onChange(v === "__empty" ? "" : v)}>
            <SelectTrigger className="h-7 text-caption">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {spec.values.map((v) => (
                <SelectItem key={v || "__empty"} value={v || "__empty"}>
                  {v || t("无")}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </label>
      );
    case "number":
      return <Commit label={label} value={String(value ?? spec.default)} onCommit={(v) => onChange(Number(v) || 0)} />;
    case "list":
      return <Commit label={label} multiline value={(Array.isArray(value) ? value : []).join("\n")} onCommit={(v) => onChange(v.split("\n").map((s) => s.trim()).filter(Boolean))} />;
    case "json":
      return (
        <Commit
          label={label}
          multiline
          value={JSON.stringify(value ?? spec.default)}
          onCommit={(v) => {
            try {
              onChange(JSON.parse(v));
            } catch {
              /* 不是 JSON：不写 */
            }
          }}
        />
      );
    default:
      return <Commit label={label} multiline={spec.type === "richtext"} value={String(value ?? "")} placeholder={spec.type === "url" || spec.type === "image" ? "https://" : undefined} onCommit={onChange} />;
  }
}
