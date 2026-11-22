import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Download, Search, X } from "lucide-react";
import { LOCALE_NAMES, allQuestions, hasOptions, tx, type FormDef } from "../../../../shared/forms/form.ts";
import { download } from "@/api";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { t } from "@/lib/i18n";
import { exportPath } from "../api";
import { filterQuery, type Filters, type RangePreset } from "./filters";

export const sourceLabel = (s: string) =>
  ({ link: t("链接"), embed: t("网页内嵌"), popup: t("弹窗"), api: t("提交接口"), import: t("导入") })[s] ?? s;
export const deviceLabel = (d: string) => ({ desktop: t("电脑"), mobile: t("手机"), tablet: t("平板") })[d] ?? (d || t("未知"));
const ALL = "__all";

/**
 * 分析页的筛选条（概览与答卷列表共用）：时间、完成状态、来源、语言、按答案、答案文字检索；右边导出（按当前筛选）。
 */
export function FilterBar({ formId, name, def, filters, onChange }: { formId: string; name: string; def: FormDef; filters: Filters; onChange: (f: Filters) => void }) {
  const set = (p: Partial<Filters>) => onChange({ ...filters, ...p });
  const [q, setQ] = useState(filters.q);
  useEffect(() => setQ(filters.q), [filters.q]);
  const choiceQs = allQuestions(def)
    .map((x) => x.q)
    .filter(hasOptions);
  const answer = filters.answers[0];
  const answerQ = choiceQs.find((x) => x.key === answer?.key);
  const presets: Array<{ value: RangePreset; label: string }> = [
    { value: "7d", label: t("最近 7 天") },
    { value: "30d", label: t("最近 30 天") },
    { value: "90d", label: t("最近 90 天") },
    { value: "all", label: t("全部时间") },
    { value: "custom", label: t("自定义") },
  ];
  const exportAs = async (format: "csv" | "xlsx" | "json") => {
    const file = `${name || "form"}.${format}`;
    try {
      await download(format === "json" ? `/forms/${encodeURIComponent(formId)}/export?format=json&responses=1` : exportPath(formId, format, filterQuery(filters)), file);
      toast.success(t("已开始下载 {name}", { name: file }));
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2" data-analytics-filters>
      <Select value={filters.preset} onValueChange={(v) => set({ preset: v as RangePreset })}>
        <SelectTrigger aria-label={t("时间")} className="w-36">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {presets.map((p) => (
            <SelectItem key={p.value} value={p.value}>
              {p.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {filters.preset === "custom" && (
        <>
          <Input type="date" aria-label={t("开始日期")} className="w-40" value={filters.from} onChange={(e) => set({ from: e.target.value })} />
          <span className="text-caption text-ink-3">–</span>
          <Input type="date" aria-label={t("结束日期")} className="w-40" value={filters.to} onChange={(e) => set({ to: e.target.value })} />
        </>
      )}
      <Select value={filters.status} onValueChange={(v) => set({ status: v as Filters["status"] })}>
        <SelectTrigger aria-label={t("完成状态")} className="w-32">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="complete">{t("已完成")}</SelectItem>
          <SelectItem value="partial">{t("未完成")}</SelectItem>
          <SelectItem value="all">{t("全部答卷")}</SelectItem>
        </SelectContent>
      </Select>
      <Select value={filters.source || ALL} onValueChange={(v) => set({ source: v === ALL ? "" : v })}>
        <SelectTrigger aria-label={t("来源")} className="w-32">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ALL}>{t("全部来源")}</SelectItem>
          {["link", "embed", "popup", "api", "import"].map((s) => (
            <SelectItem key={s} value={s}>
              {sourceLabel(s)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {def.locales.length > 1 && (
        <Select value={filters.locale || ALL} onValueChange={(v) => set({ locale: v === ALL ? "" : v })}>
          <SelectTrigger aria-label={t("语言")} className="w-32">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>{t("全部语言")}</SelectItem>
            {def.locales.map((l) => (
              <SelectItem key={l} value={l}>
                {LOCALE_NAMES[l]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {choiceQs.length > 0 && (
        <Select value={answer?.key ?? ALL} onValueChange={(v) => set({ answers: v === ALL ? [] : [{ key: v, value: choiceQs.find((x) => x.key === v)!.options[0]?.value ?? "" }] })}>
          <SelectTrigger aria-label={t("按答案筛选")} className="w-44">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>{t("不按答案筛选")}</SelectItem>
            {choiceQs.map((x) => (
              <SelectItem key={x.id} value={x.key}>
                {tx(x.title, def.defaultLocale, def.defaultLocale) || x.key}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {answer && answerQ && (
        <Select value={answer.value} onValueChange={(v) => set({ answers: [{ key: answer.key, value: v }] })}>
          <SelectTrigger aria-label={t("答案")} className="w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {answerQ.options.map((o) => (
              <SelectItem key={o.id} value={o.value}>
                {tx(o.label, def.defaultLocale, def.defaultLocale) || o.value}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {/* form-submit: 只有一个搜索框，按占位提示回车隐式提交，不放提交按钮 */}
      <form
        className="relative flex min-w-[10rem] flex-1 items-center"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          set({ q });
        }}
      >
        <Search aria-hidden className="pointer-events-none absolute left-2.5 size-3.5 text-ink-3" />
        <Input aria-label={t("在答案里搜索")} placeholder={t("在答案里搜索，回车")} className="pl-8" value={q} onChange={(e) => setQ(e.target.value)} onBlur={() => q !== filters.q && set({ q })} />
        {filters.q && (
          <Button variant="ghost" size="icon-sm" aria-label={t("清除搜索")} className="absolute right-0.5" onClick={() => set({ q: "" })}>
            <X />
          </Button>
        )}
      </form>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="secondary" size="sm" data-analytics-export>
            <Download />
            {t("导出")}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => void exportAs("csv")}>{t("CSV（按当前筛选）")}</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void exportAs("xlsx")}>{t("Excel（按当前筛选）")}</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void exportAs("json")}>{t("JSON（整份表单与全部完成答卷）")}</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
