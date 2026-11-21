import { useEffect, useRef, useState } from "react";
import { AlertTriangle, CircleAlert, CircleCheck, CircleDashed, Sparkles, X } from "lucide-react";
import type { InspectKind, InspectRow, LpEditorHandle } from "@ptengine/lp-editor";
import type { LandingPageCheck } from "../../../../shared/landing-pages/api.ts";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { trackNameOf } from "./inspector/ActionPanel";
import { FORM_COMPONENT_ID } from "./kumiFormComponent";
import { riskText } from "../import/importText";
import type { ImportRiskKind } from "../../../../shared/landing-pages/import.ts";

type Tab = InspectKind;

/** 一行的状态说明（包给的 detail 是机器口径：url-empty、anchor-missing · #x 之类） */
export function rowDetail(row: InspectRow, kind: InspectKind): string {
  const d = row.detail ?? "";
  if (kind === "track") return row.status === "configured" ? d : row.status === "misconfigured" ? t("埋点格式不对，重新填一次名字") : t("还没起埋点名");
  if (kind === "form") return t("页内表单");
  if (row.status === "unconfigured") return d.startsWith("anchor") ? t("还没选跳到哪里") : t("还没设点了去哪");
  if (row.status === "misconfigured") {
    if (d.startsWith("anchor-missing")) return t("要跳到的位置不存在了");
    if (d.startsWith("mailto-invalid")) return t("邮箱地址不对");
    return t("链接地址不对");
  }
  const [kindOf, value = ""] = d.split(" · ");
  if (kindOf === "anchor") return t("跳到页内 {target}", { target: value });
  if (kindOf === "tel") return t("拨打 {number}", { number: value });
  if (kindOf === "mailto") return t("发邮件给 {address}", { address: value });
  return value || d;
}

/** 源里的 Kumi 表单组件壳（ptId 与选的表单 id） */
export function kumiFormShells(source: string): { ptId: string; form: string }[] {
  const doc = new DOMParser().parseFromString(source, "text/html");
  return Array.from(doc.querySelectorAll(`[data-pt-component="lib"][data-pt-component-id="${FORM_COMPONENT_ID}"]`)).map((el) => {
    let form = "";
    try {
      form = String(JSON.parse(el.getAttribute("data-pt-component-settings") || "{}").form ?? "");
    } catch {
      /* 坏设置按空 */
    }
    return { ptId: el.getAttribute("data-pt-id") ?? "", form };
  });
}

const STATUS_ICON = { configured: CircleCheck, unconfigured: CircleDashed, misconfigured: CircleAlert };

/**
 * 页面检查（静态稿 06 顶栏「页面检查」，参照 v4 宿主的三个抽屉）：盖在右栏上、不挡画布（可以边看边改）。
 *   - 上面：阻止发布的项（服务端检查：未上传的图片占位、内联样式、找不到的组件与图片、没发布的表单…），点一条定位到元素；
 *   - CTA：页面里的按钮与链接点了去哪；可以在画布上高亮所有 CTA（带状态角标）；
 *   - 表单：Kumi 表单组件选了哪份表单、发布了没有；页内表单不把答卷交给 Kumi（说明）；
 *   - 埋点：每个 CTA 有没有埋点名；「AI 命名埋点」交给 AI 面板一次起好。
 */
export function PageCheck({ handle, check, source, onClose, onAskAi, locked, openInspector, onDismissImport }: { handle: LpEditorHandle; check: LandingPageCheck | null; source: string; onClose: () => void; onAskAi: (text: string) => void; locked: boolean; openInspector: boolean; onDismissImport?: () => Promise<void> }) {
  const [tab, setTab] = useState<Tab>("cta");
  const [highlight, setHighlight] = useState(handle.ctaHighlight());
  // 打开时焦点移进抽屉（Esc 能关、键盘接着往下走）；关掉时还给打开它的按钮
  const root = useRef<HTMLElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const el = root.current;
    el?.focus({ preventScroll: true });
    return () => {
      // 抽屉拿走时焦点落回了 body（或还在抽屉里）：还给原来的按钮；用户已经点去别处的不抢
      const now = document.activeElement;
      if (before?.isConnected && (!now || now === document.body || el?.contains(now))) before.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    // Esc 只在焦点在页面检查里时关（画布、输入框里的 Esc 各有各的用处）
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !e.defaultPrevented && (e.target as HTMLElement | null)?.closest?.("[data-lp-page-check]") && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  // 关掉抽屉时把高亮关掉（高亮不是编辑，不进历史）
  useEffect(() => () => handle.setCtaHighlight(false), [handle]);
  const reports = { cta: handle.inspectPage("cta"), form: handle.inspectPage("form"), track: handle.inspectPage("track") };
  const report = reports[tab];
  const goTo = (ptId: string, inspector?: "action" | "settings") => {
    handle.select(ptId);
    handle.reveal(ptId);
    // 窄时检视面板和页面检查抢同一块地方：只选中、转过去，面板从工具条打开
    if (inspector && openInspector) handle.openInspector(inspector);
  };
  const shells = kumiFormShells(source);
  const unpublished = new Set((check?.issues ?? []).filter((i) => i.rule === "FORM_NOT_PUBLISHED" && i.ptId).map((i) => i.ptId!));
  const blocking = check?.blocking ?? [];
  // 导入网页时没还原的地方（非阻止；区块删掉了的服务端已经不列）
  const importRisks = (check?.issues ?? []).filter((i) => i.rule === "IMPORT_RISK");
  const [dismissing, setDismissing] = useState(false);
  const issueAt = (rule: string) => check?.issues.find((i) => i.rule === rule && i.ptId)?.ptId;
  const unnamed = reports.track.rows.filter((r) => r.status !== "configured");
  const tabs: [Tab, string, number][] = [
    ["cta", "CTA", reports.cta.unconfigured + reports.cta.misconfigured],
    ["form", t("表单"), shells.filter((s) => !s.form || unpublished.has(s.ptId)).length],
    ["track", t("埋点"), unnamed.length],
  ];
  return (
    <aside ref={root} tabIndex={-1} aria-label={t("页面检查")} className="flex min-h-0 w-full flex-1 flex-col bg-surface outline-none" data-lp-page-check>
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-divider pr-2 pl-4">
        <span className="flex-1 text-ui font-medium text-ink">{t("页面检查")}</span>
        <Button variant="ghost" size="icon-sm" aria-label={t("关闭页面检查")} onClick={onClose}>
          <X />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <section className="border-b border-divider px-4 py-3" data-lp-check-blocking>
          {blocking.length === 0 ? (
            <p className="m-0 flex items-center gap-1.5 text-caption text-ok-fg">
              <CircleCheck aria-hidden className="size-4" />
              {t("没有阻止发布的问题")}
            </p>
          ) : (
            <>
              <p className="m-0 mb-1.5 text-caption font-medium text-warn-fg">{t("{n} 项阻止发布", { n: blocking.length })}</p>
              <ul className="m-0 flex list-none flex-col gap-1 p-0">
                {blocking.map((b) => {
                  const at = issueAt(b.rule);
                  return (
                    <li key={b.rule}>
                      <button type="button" disabled={!at} onClick={() => at && goTo(at)} className="relative hit-area flex w-full items-start gap-1.5 rounded-md px-1.5 py-1 text-left text-caption text-ink-2 hover:bg-hover disabled:hover:bg-transparent">
                        <CircleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0 text-warn-fg" />
                        <span className="flex-1">{b.text}</span>
                        {b.count > 1 && <span className="text-micro text-ink-3 tabular-nums">×{b.count}</span>}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </section>
        {importRisks.length > 0 && (
          <section aria-labelledby="lp-check-import" className="border-b border-divider px-4 py-3" data-lp-check-import>
            <div className="mb-1.5 flex items-center gap-2">
              <p id="lp-check-import" className="m-0 flex-1 text-caption font-medium text-ink-2">
                {t("导入时没还原的（{n}）", { n: importRisks.length })}
              </p>
              {onDismissImport && !locked && (
                <Button size="sm" variant="ghost" disabled={dismissing} onClick={() => (setDismissing(true), void onDismissImport().finally(() => setDismissing(false)))} data-lp-check-import-dismiss>
                  {t("知道了")}
                </Button>
              )}
            </div>
            <ul className="m-0 flex list-none flex-col gap-1 p-0">
              {importRisks.map((r, i) => {
                const p = r.params ?? {};
                const text = riskText({ kind: String(p.kind) as ImportRiskKind, count: Number(p.count) || 1, ...(p.detail ? { detail: String(p.detail) } : {}) });
                return (
                  <li key={i}>
                    <button type="button" disabled={!r.ptId} onClick={() => r.ptId && goTo(r.ptId)} className="relative hit-area flex w-full items-start gap-1.5 rounded-md px-1.5 py-1 text-left text-caption text-ink-2 hover:bg-hover disabled:hover:bg-transparent">
                      <AlertTriangle aria-hidden className="mt-0.5 size-3.5 shrink-0 text-warn-fg" />
                      <span className="flex-1">
                        {text}
                        {p.section ? <span className="text-ink-3">{t("（{section}）", { section: String(p.section) })}</span> : null}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
            <p className="m-0 mt-1.5 text-caption text-ink-3">{t("不挡发布。可以请 AI 换成内置组件或 Kumi 表单。")}</p>
          </section>
        )}
        <div role="tablist" aria-label={t("检查项")} className="flex gap-1 border-b border-divider px-3">
          {tabs.map(([k, label, n]) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={tab === k}
              onClick={() => setTab(k)}
              data-lp-check-tab={k}
              className={cn("relative hit-area -mb-px flex items-center gap-1 border-b-2 border-transparent px-2 py-2 text-caption text-ink-3 outline-none hover:text-ink focus-visible:shadow-focus", tab === k && "border-ink font-medium text-ink")}
            >
              {label}
              {n > 0 && <span className="rounded-full bg-warn-bg px-1.5 text-micro text-warn-fg tabular-nums">{n}</span>}
            </button>
          ))}
        </div>
        <div className="flex flex-col gap-3 px-4 py-3" role="tabpanel">
          {tab === "cta" && (
            <label className="flex items-center gap-2 text-caption text-ink-2">
              <Switch
                checked={highlight}
                onCheckedChange={(on) => {
                  handle.setCtaHighlight(on);
                  setHighlight(on);
                }}
                data-lp-cta-highlight
              />
              {t("在画布上标出所有 CTA")}
            </label>
          )}
          {tab === "track" && (
            <div className="flex flex-col gap-1.5 rounded-md bg-surface-2 px-2.5 py-2">
              <p className="m-0 text-micro text-ink-3">{t("埋点名决定数据页怎么统计点击。可以让 AI 按每个按钮的作用一次起好。")}</p>
              <Button
                variant="secondary"
                size="sm"
                disabled={locked || unnamed.length === 0}
                onClick={() => onAskAi(t("给这个落地页里还没有埋点名的 {n} 个按钮和链接起埋点名：用简短的英文小写加下划线（例如 hero_cta），按它在页面里的作用起，同一个作用的按钮可以用同一个名字。直接改好。", { n: unnamed.length }))}
                data-lp-ai-track
              >
                <Sparkles />
                {t("AI 命名埋点")}
              </Button>
            </div>
          )}
          {tab === "form" && (
            <>
              {shells.length === 0 && report.total === 0 && <p className="m-0 text-caption text-ink-3">{t("页面里没有表单。要收线索，从左栏「组件」插入 Kumi 表单。")}</p>}
              {shells.map((s) => (
                <button key={s.ptId} type="button" onClick={() => goTo(s.ptId, "settings")} className="relative hit-area flex items-start gap-2 rounded-md border border-border-soft px-2.5 py-2 text-left hover:bg-hover" data-lp-check-row={s.ptId}>
                  {!s.form || unpublished.has(s.ptId) ? <CircleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0 text-warn-fg" /> : <CircleCheck aria-hidden className="mt-0.5 size-3.5 shrink-0 text-ok-fg" />}
                  <span className="min-w-0 flex-1">
                    <span className="block text-caption text-ink">{t("Kumi 表单")}</span>
                    <span className="block text-micro text-ink-3">{!s.form ? t("还没选表单") : unpublished.has(s.ptId) ? t("表单还没发布") : t("发布后答卷进表单和本体")}</span>
                  </span>
                </button>
              ))}
              {report.total > 0 && <p className="m-0 rounded-md bg-surface-2 px-2.5 py-2 text-micro text-ink-3">{t("页内表单把填写内容提交到你在组件设置里填的地址，Kumi 收不到这些答卷。要在 Kumi 里收答卷、写进本体，换成 Kumi 表单组件。")}</p>}
            </>
          )}
          {tab !== "form" && report.rows.length === 0 && <p className="m-0 text-caption text-ink-3">{t("页面里还没有按钮或链接。")}</p>}
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {report.rows.map((r) => {
              const Icon = STATUS_ICON[r.status];
              return (
                <li key={r.ptId}>
                  <button type="button" onClick={() => goTo(r.ptId, tab === "form" ? "settings" : "action")} className="relative hit-area flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left hover:bg-hover" data-lp-check-row={r.ptId} data-status={r.status}>
                    <Icon aria-hidden className={cn("mt-0.5 size-3.5 shrink-0", r.status === "configured" ? "text-ok-fg" : r.status === "misconfigured" ? "text-err-fg" : "text-ink-4")} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-caption text-ink">{r.label}</span>
                      <span className="block truncate text-micro text-ink-3">{tab === "track" && r.status === "configured" ? trackNameOf(handle.actionAttrs(r.ptId)?.attrs["data-pt-track"]) || rowDetail(r, tab) : rowDetail(r, tab)}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </aside>
  );
}
