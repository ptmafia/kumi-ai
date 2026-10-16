import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Building2, FileJson, MessagesSquare, Rocket, ShoppingBag, Wand2 } from "lucide-react";
import { toast } from "sonner";
import { Pick } from "@/components/Field";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { joinList, locale, t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { buildOntology } from "./api";
import { ImportDialog } from "./ImportDialog";
import { NextButton } from "./ProblemNote";
import { SettingPicker } from "./SettingPicker";
import { applyTemplate, browserTimezone, canStart, connectFirstPrefill, guessCurrency, loadTemplates, platformRow, type ApplyResult, type SourceView, type TemplateId, type TemplatesOverview } from "./templateModel";
import type { OntologyDetail } from "./types";

const supported = (k: "timeZone" | "currency"): string[] => {
  try {
    return (Intl as unknown as { supportedValuesOf(k: string): string[] }).supportedValuesOf(k);
  } catch {
    return [];
  }
};
const optionsOf = (list: string[], current: string) => [...new Set([current, ...list].filter(Boolean))].sort().map((v) => ({ value: v, label: v }));
const ICON = { dtc: ShoppingBag, b2b: Building2 } as const;

/**
 * 「用营销起步模板开始」（计划 M2-8，设计 §3.1）：一个对话框里完成起步。
 * 1. 选模板（DTC 电商 / B2B）；
 * 2. 逐个平台看接入情况（已接通 / 接入不完整 / 没有集成 / 未连接 / 缺设置），旁边一步就能完成的按钮——交给 Kumi 接入或补动作（带预填）、去连接；
 *    不另做集成流程。已接通平台要填的设置就地填：能从账号里选的（Meta 广告账户、Google Ads 客户账号）点选；
 * 3. 报表时区与币种（预填浏览器时区、按语言猜的币种）；
 * 4. 「用这个模板起步」：已就绪平台的数据包 + 模板进公共本体草稿（不发布），没接全也能起步，缺的部分之后在概览「数据接入」里补。
 * 从别的页面（Kumi 会话、连接页）回来时，窗口回到前台就重新读接入情况。次要路径：导入定义（JSON）。
 * 一个平台都没接时主按钮换成「交给 Kumi 帮我接数据」（不只是灰着）；「去连接 / 去检查集成」带上回来的地址，
 * 集成详情顶上「回到本体」直接回到这个对话框（地址 #/ontology/core?start=1）。打开时焦点落在主按钮上（走查 8）。
 */
const BACK_HERE = "#/ontology/core?start=1";
export function TemplateDialog({ onClose, onStarted }: { onClose: () => void; onStarted: (r: ApplyResult | { detail: OntologyDetail }) => void }) {
  const [data, setData] = useState<TemplatesOverview | null>(null);
  const [error, setError] = useState("");
  const [template, setTemplate] = useState<TemplateId>("dtc");
  const [values, setValues] = useState<Record<string, string>>({});
  const [timezone, setTimezone] = useState("");
  const [currency, setCurrency] = useState("");
  const [busy, setBusy] = useState(false);
  const [importing, setImporting] = useState(false);
  const load = useCallback(() => {
    loadTemplates().then(
      (d) => {
        setError("");
        setData(d);
        setValues((cur) => ({ ...d.core.values, ...cur }));
        // 还是空的公共本体：时区、币种按浏览器与界面语言预填；已有设置的照用
        setTimezone((cur) => cur || (d.core.empty && d.core.timezone === "UTC" ? browserTimezone() : d.core.timezone));
        setCurrency((cur) => cur || (d.core.empty && d.core.currency === "USD" ? guessCurrency(locale()) : d.core.currency));
      },
      (e) => setError((e as Error).message),
    );
  }, []);
  useEffect(() => {
    load();
    const onFocus = () => document.visibilityState === "visible" && load();
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [load]);
  const tpl = data?.templates.find((x) => x.id === template) ?? null;
  const rows = useMemo(() => (tpl && data ? tpl.platforms.map((p) => ({ p, s: data.sources.find((x) => x.platform === p.platform)! })).filter((x) => x.s) : []), [tpl, data]);
  const zones = useMemo(() => optionsOf(supported("timeZone"), timezone), [timezone]);
  const currencies = useMemo(() => optionsOf(supported("currency"), currency), [currency]);
  const startable = !!tpl && !!data && canStart(data.sources, tpl.platforms.map((p) => p.platform));
  const usable = rows.filter((r) => r.s.usable).map((r) => r.s.label);
  /** 主按钮：读到接入情况后焦点落在它上面（不落在「导入定义」） */
  const primary = useRef<HTMLButtonElement>(null);
  const focused = useRef(false);
  useEffect(() => {
    if (!data || focused.current) return;
    focused.current = true;
    requestAnimationFrame(() => primary.current?.focus());
  }, [data]);
  const leaves = rows.some(({ s }) => {
    const n = platformRow(s, values).next;
    return n?.kind === "connect" || n?.kind === "fix_integration";
  });
  const connectFirst = () => {
    if (!tpl) return;
    onClose();
    buildOntology(connectFirstPrefill(tpl.title, rows.map((r) => r.s.label)), { id: "core", layer: "core" });
  };

  if (importing) return <ImportDialog ontologyRef="core" onClose={onClose} onImported={(d) => onStarted({ detail: d })} />;

  const start = async () => {
    if (!tpl || !data) return;
    setBusy(true);
    try {
      const r = await applyTemplate(tpl.id, { timezone, currency, settings: values, expectedDraftHash: data.core.draftHash });
      // 不弹提示：起步后跳到概览，「下一步」与草稿差异就是结果（提示会压住紧接着打开的发布确认）
      onStarted(r);
      onClose();
    } catch (e) {
      toast.error(t("起步失败：{error}", { error: (e as Error).message }));
      load();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent size="lg" data-ontology-template-dialog onOpenAutoFocus={(e) => e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>{t("用营销起步模板开始")}</DialogTitle>
          <DialogDescription>
            {t("模板按营销团队常用的口径，预先放好对象类型、关系、指标和基准问题，再按你接入的平台补齐数据来源。起步后是草稿，检查后再发布。")}
            {data && !data.core.empty && <span className="mt-1 block">{t("公共本体里已有的内容不会被改动，只补上缺的。")}</span>}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-5">
          {error ? (
            <p role="alert" className="m-0 text-ui text-err-fg">
              {t("没能读取模板：{error}", { error })}
            </p>
          ) : !data ? (
            <>
              <Skeleton className="h-20" />
              <Skeleton className="h-40" />
            </>
          ) : (
            <>
              <div role="radiogroup" aria-label={t("营销起步模板")} className="grid gap-2 sm:grid-cols-2">
                {data.templates.map((x) => {
                  const Icon = ICON[x.id];
                  const on = x.id === template;
                  return (
                    <button
                      key={x.id}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      data-ontology-template={x.id}
                      onClick={() => setTemplate(x.id)}
                      className={cn(
                        "flex items-start gap-3 rounded-lg border bg-surface p-3 text-left outline-none transition-colors duration-fast hover:bg-hover focus-visible:shadow-focus",
                        on ? "border-accent-ink" : "border-border-soft",
                      )}
                    >
                      <span aria-hidden className="inline-flex size-8 shrink-0 items-center justify-center rounded-md bg-surface-2 text-neutral-fg">
                        <Icon className="size-4" />
                      </span>
                      <span className="flex min-w-0 flex-col gap-0.5">
                        <span className="text-ui font-medium text-ink">{x.title}</span>
                        <span className="text-caption text-ink-2">{x.line}</span>
                        <span className="text-caption text-ink-3">{x.description}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
              <ScratchOption onPick={onClose} />

              <section className="flex flex-col gap-2" aria-labelledby="ontology-template-platforms">
                <h3 id="ontology-template-platforms" className="m-0 text-ui font-semibold text-ink">
                  {t("需要的平台")}
                </h3>
                <p className="m-0 text-caption text-ink-3">{t("广告平台有一个就能起步；没接的平台之后也能补，概览的「数据接入」会写接上后能多回答哪些问题。")}</p>
                <ul className="m-0 flex list-none flex-col rounded-lg border border-border-soft p-0">
                  {rows.map(({ p, s }) => (
                    <PlatformRow key={p.platform} source={s} brings={p.brings} values={values} onValue={(k, v) => setValues((cur) => ({ ...cur, [k]: v }))} />
                  ))}
                </ul>
                {leaves && <p className="m-0 text-caption text-ink-3" data-ontology-template-back-hint>{t("去连接或检查集成后，在集成详情顶上点「回到本体」，就会回到这里接着起步。")}</p>}
              </section>

              <section className="flex flex-col gap-2">
                <h3 className="m-0 text-ui font-semibold text-ink">{t("报表时区与币种")}</h3>
                <p className="m-0 text-caption text-ink-3">{t("指标按这个时区切日期、按这个币种理解金额；之后在本体设置里能改。")}</p>
                <div className="grid gap-2 sm:grid-cols-2">
                  <Pick label={t("时区")} value={timezone} options={zones} onChange={setTimezone} data-ontology-template-timezone />
                  <Pick label={t("币种")} value={currency} options={currencies} onChange={setCurrency} data-ontology-template-currency />
                </div>
              </section>
            </>
          )}
        </DialogBody>
        <DialogFooter
          start={
            <>
              <Button variant="ghost" onClick={() => setImporting(true)} disabled={busy} data-ontology-import>
                <FileJson />
                {t("导入定义")}
              </Button>
              <span className="min-w-0 text-caption text-ink-3" data-ontology-template-summary>
                {!data ? null : startable ? t("起步时放进本体：{platforms}", { platforms: joinList(usable) }) : t("还没有接入平台：Kumi 在对话里带你接上，再按模板起步")}
              </span>
            </>
          }
        >
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            {t("取消")}
          </Button>
          {!data || startable ? (
            <Button ref={primary} onClick={() => void start()} disabled={!startable || busy} data-ontology-template-start>
              <Rocket />
              {busy ? t("正在起步…") : t("用这个模板起步")}
            </Button>
          ) : (
            <Button ref={primary} onClick={connectFirst} data-ontology-template-connect-first>
              <MessagesSquare />
              {t("交给 Kumi 接入数据")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** 一个平台：名称、带来什么、状态与一步就能完成的按钮；已接通平台要填的设置就地填 */
function PlatformRow({ source: s, brings, values, onValue }: { source: SourceView; brings: string; values: Record<string, string>; onValue: (k: string, v: string) => void }) {
  const row = platformRow(s, values);
  const fields = s.usable ? s.settings.filter((x) => x.required && !x.default) : [];
  return (
    <li className="flex flex-col gap-2 border-b border-divider px-3 py-2.5 last:border-b-0" data-ontology-template-platform={s.platform} data-ontology-template-status={row.status}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className="flex min-w-0 flex-1 basis-48 flex-col">
          <span className="text-ui font-medium text-ink">{s.label}</span>
          <span className="text-caption text-ink-3">{brings}</span>
        </span>
        <StatusPill tone={row.tone} icon={null}>
          {row.label}
        </StatusPill>
        {row.next && <NextButton next={row.next} def={null} core={null} back={BACK_HERE} />}
      </div>
      {fields.map((f) => (
        <div key={f.key} className="flex flex-col gap-1 rounded-md bg-surface-2 p-2">
          <span className="text-caption font-medium text-ink-2">{f.title}</span>
          {f.from && s.integration?.connected ? (
            <SettingPicker settingKey={f.key} value={values[f.key] ?? ""} label={f.title} context={values} onPick={(v, also) => {
              onValue(f.key, v);
              for (const [k, x] of Object.entries(also)) onValue(k, x);
            }} />
          ) : (
            <Input value={values[f.key] ?? ""} onChange={(e) => onValue(f.key, e.target.value)} aria-label={f.title} className="font-mono" spellCheck={false} autoComplete="off" maxLength={500} data-ontology-template-setting={f.key} />
          )}
          <span className="text-caption text-ink-3">{f.help}</span>
        </div>
      ))}
    </li>
  );
}

/** 没有合适的模板（M2-11）：和模板卡一样显眼的入口，交给 Kumi 从零搭建（搭建模式） */
function ScratchOption({ onPick }: { onPick: () => void }) {
  return (
    <button
      type="button"
      data-ontology-scratch
      onClick={() => {
        onPick();
        buildOntology(t("我的场景没有合适的模板，带我从零搭建本体"));
      }}
      className="flex items-start gap-3 rounded-lg border border-dashed border-border-soft bg-surface p-3 text-left outline-none transition-colors duration-fast hover:bg-hover focus-visible:shadow-focus"
    >
      <span aria-hidden className="inline-flex size-8 shrink-0 items-center justify-center rounded-md bg-surface-2 text-neutral-fg">
        <Wand2 className="size-4" />
      </span>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="text-ui font-medium text-ink">{t("我的场景没有合适的模板 → 让 Kumi 从零搭建")}</span>
        <span className="text-caption text-ink-2">{t("达人营销、私域社群、线下门店、小红书 / 抖音、内部 CRM……都可以")}</span>
        <span className="text-caption text-ink-3">{t("Kumi 先问几个选择题，再从你上传的表格或接入的平台里长出对象和指标，每一步都给你确认。")}</span>
      </span>
    </button>
  );
}
