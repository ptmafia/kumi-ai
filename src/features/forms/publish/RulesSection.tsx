import { useEffect, useState } from "react";
import { toast } from "sonner";
import type { FormRecord } from "../../../../shared/forms/api.ts";
import { PROGRESS_DAY_OPTIONS, type ProgressDays, type Settings } from "../../../../shared/forms/form.ts";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { t } from "@/lib/i18n";
import { updateFormSettings } from "../api";
import { Hint, Section, SettingRow, SwitchRow } from "./ui";

/** ISO → datetime-local 输入框（本地时间） */
export function toLocalInput(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 收集规则改动：立即保存（PUT /settings），立即生效、不用重新发布 */
export function useCollectSaver(record: FormRecord, onRecord: (r: FormRecord) => void) {
  return async (collect: Partial<Settings>, ok?: string) => {
    try {
      onRecord(await updateFormSettings(record.id, { collect }));
      if (ok) toast.success(ok);
      return true;
    } catch (e) {
      toast.error((e as Error).message);
      return false;
    }
  };
}

/**
 * 收集规则（静态稿 04「收集规则」）：截止、上限、同一浏览器一次、逐步 / 最后提交、保存进度、语言、允许的来源域名。
 * 改了立即生效，不用重新发布。
 */
export function RulesSection({ record, canEdit, onRecord }: { record: FormRecord; canEdit: boolean; onRecord: (r: FormRecord) => void }) {
  const s = record.settings.collect;
  const save = useCollectSaver(record, onRecord);
  const [closes, setCloses] = useState(toLocalInput(s.closesAt));
  const [max, setMax] = useState(s.maxResponses === null ? "" : String(s.maxResponses));
  const [origins, setOrigins] = useState(s.allowedOrigins.join("\n"));
  useEffect(() => setCloses(toLocalInput(s.closesAt)), [s.closesAt]);
  useEffect(() => setMax(s.maxResponses === null ? "" : String(s.maxResponses)), [s.maxResponses]);
  useEffect(() => setOrigins(s.allowedOrigins.join("\n")), [s.allowedOrigins]);
  const ro = !canEdit;

  const commitCloses = () => {
    const iso = closes ? new Date(closes).toISOString() : null;
    if (iso !== s.closesAt) void save({ closesAt: iso }, iso ? t("截止时间已保存") : t("已去掉截止时间"));
  };
  const commitMax = () => {
    const n = Math.floor(Number(max));
    const v = max.trim() && n > 0 ? n : null;
    if (v !== s.maxResponses) void save({ maxResponses: v }, v ? t("答卷上限已保存") : t("已去掉答卷上限"));
    else setMax(v === null ? "" : String(v));
  };
  const commitOrigins = () => {
    const list = [...new Set(origins.split(/[\s,]+/).map((x) => x.trim().replace(/\/+$/, "")).filter(Boolean))].slice(0, 50);
    if (JSON.stringify(list) !== JSON.stringify(s.allowedOrigins)) void save({ allowedOrigins: list }, t("允许的来源已保存"));
  };

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Section title={t("收集规则")} description={t("改了立即生效，不用重新发布。")}>
        <SettingRow label={t("截止时间")} hint={t("到期自动停止收集（按你电脑的时区）；留空不截止")} htmlFor="rule-closes">
          <Input id="rule-closes" type="datetime-local" className="w-56" disabled={ro} value={closes} onChange={(e) => setCloses(e.target.value)} onBlur={commitCloses} />
        </SettingRow>
        <SettingRow label={t("答卷上限")} hint={t("完成的答卷到这个数就停止收集；留空不限")} htmlFor="rule-max">
          <Input id="rule-max" type="number" min={1} className="w-32 tabular-nums" placeholder={t("不限")} disabled={ro} value={max} onChange={(e) => setMax(e.target.value)} onBlur={commitMax} onKeyDown={(e) => e.key === "Enter" && commitMax()} />
        </SettingRow>
        <SwitchRow
          label={t("同一浏览器只能提交一次")}
          hint={t("记在访客的浏览器里，换浏览器或清掉浏览器数据可以再填")}
          checked={s.oncePerBrowser}
          disabled={ro}
          onChange={(v) => void save({ oncePerBrowser: v })}
        />
        <SettingRow label={t("提交方式")} hint={s.submitMode === "step" ? t("没填完的答卷也会出现在分析里，用来看在哪一步流失") : t("填到最后一步才提交，没填完的不保存")} htmlFor="rule-submit">
          <Select value={s.submitMode} disabled={ro} onValueChange={(v) => void save({ submitMode: v as Settings["submitMode"] })}>
            <SelectTrigger id="rule-submit" className="w-44">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="step">{t("每完成一步就提交")}</SelectItem>
              <SelectItem value="final">{t("最后一次提交")}</SelectItem>
            </SelectContent>
          </Select>
        </SettingRow>
        <SettingRow label={t("保存填写进度")} hint={t("没填完就离开，在保留期内回来可以接着填。进度存在访客浏览器里，换浏览器、无痕模式或清掉浏览器数据时不保留。")} htmlFor="rule-progress">
          {s.saveProgress && (
            <Select value={String(s.progressDays ?? 7)} disabled={ro} onValueChange={(v) => void save({ progressDays: Number(v) as ProgressDays })}>
              <SelectTrigger aria-label={t("保留期")} className="w-28">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PROGRESS_DAY_OPTIONS.map((d) => (
                  <SelectItem key={d} value={String(d)}>
                    {d === 0 ? t("永久") : t("{n} 天", { n: d })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <Switch id="rule-progress" checked={s.saveProgress} disabled={ro} onCheckedChange={(v) => void save({ saveProgress: v })} />
        </SettingRow>
        <SettingRow label={t("填写语言")} hint={t("表单有多种语言时，填写者看到哪一种；链接上的 ?lang= 总是优先")} htmlFor="rule-locale">
          <Select value={s.localeDetection} disabled={ro} onValueChange={(v) => void save({ localeDetection: v as Settings["localeDetection"] })}>
            <SelectTrigger id="rule-locale" className="w-44">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="browser">{t("跟浏览器语言")}</SelectItem>
              <SelectItem value="page">{t("跟所在网页的语言")}</SelectItem>
              <SelectItem value="fixed">{t("固定用默认语言")}</SelectItem>
            </SelectContent>
          </Select>
        </SettingRow>
      </Section>
      <Section title={t("允许的来源域名")} description={t("表单内嵌或弹窗放在哪些网站上时可以提交答卷。留空 = 任何网站都可以。")}>
        <Textarea
          aria-label={t("允许的来源域名")}
          rows={3}
          className="font-mono text-caption"
          placeholder={"https://shop.example.com\nhttps://*.example.com"}
          disabled={ro}
          value={origins}
          onChange={(e) => setOrigins(e.target.value)}
          onBlur={commitOrigins}
        />
        <Hint>{t("一行一个，带 https://；*.example.com 匹配所有子域名。公开链接页本身总是可以提交。")}</Hint>
      </Section>
    </div>
  );
}
