import { useEffect, useMemo, useState } from "react";
import { ArrowRight } from "lucide-react";
import { toast } from "sonner";
import type { LpEditorHandle } from "@ptengine/lp-editor";
import type { EditOp } from "@ptengine/lp-editor-core";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { t } from "@/lib/i18n";
import { sameFamilyName, type DeclaredFont, type FontFamilyInput } from "../../../../../shared/fonts/declaration.ts";
import { landingWeights, replaceFonts, type FontRef, type ReplacePlan } from "../../../../../shared/fonts/usage.ts";
import { addFonts, currentDeclared, docOf } from "./declare";
import { FontPickerDialog } from "./FontPickerDialog";
import { weightLabel } from "./FontUploadDialog";

const MORE = "__more__";

type RowState = { to: string | null; weights: Record<number, number> };

/** 改过的文档 → 编辑器 op（主题块整段、元素 class、富文本里没有 id 的节点按所在叶子整段换）；改到了 <head>（字体清单）时 null（只能整份换） */
export function replaceOps(before: Document, after: Document): EditOp[] | null {
  const ops: EditOp[] = [];
  const themeA = before.querySelector('[data-pt-id="theme"]')?.textContent ?? "";
  const themeB = after.querySelector('[data-pt-id="theme"]')?.textContent ?? "";
  if (themeA !== themeB) ops.push({ op: "set", id: "theme", text: themeB });
  const metaA = before.querySelector('meta[name="lpx-font-dependencies"]')?.getAttribute("content") ?? "";
  const metaB = after.querySelector('meta[name="lpx-font-dependencies"]')?.getAttribute("content") ?? "";
  if (metaA !== metaB) return null;
  const a = Array.from(before.body.querySelectorAll("*"));
  const b = Array.from(after.body.querySelectorAll("*"));
  if (a.length !== b.length) return null;
  const leaves = new Set<Element>();
  b.forEach((el, i) => {
    const old = a[i]!;
    const ca = old.getAttribute("class") ?? "";
    const cb = el.getAttribute("class") ?? "";
    if (ca === cb) return;
    const id = el.getAttribute("data-pt-id");
    if (id) {
      const sa = new Set(ca.split(/\s+/).filter(Boolean));
      const sb = new Set(cb.split(/\s+/).filter(Boolean));
      ops.push({ op: "set", id, classes: { add: [...sb].filter((c) => !sa.has(c)), remove: [...sa].filter((c) => !sb.has(c)) } });
    } else {
      const leaf = el.parentElement?.closest("[data-pt-id]");
      if (leaf) leaves.add(leaf);
    }
  });
  for (const leaf of leaves) ops.push({ op: "set", id: leaf.getAttribute("data-pt-id")!, text: leaf.innerHTML });
  return ops;
}

/**
 * 批量替换缺的字体（设计 2026-11-19 §7，照 Ptengine fonts/FontReplaceDialog.tsx + fontReplace.ts）：每种缺的字体一行，选换成本页的哪种字体
 * （或「选其他字体…」从字体库 / Google 字体里加一种）；它用到的每个字重按 CSS Fonts L4 预填落点字重、可改，改过的标出来。
 * 确认后单趟扫描、三处一起改（主题 token、元素 class、页面样式里的 font-family），一笔改动（⌘Z 撤回）。
 */
export function FontReplaceDialog({ open, onClose, handle, missing, onApplySource }: { open: boolean; onClose: () => void; handle: LpEditorHandle; missing: FontRef[]; onApplySource: (src: string) => string | null }) {
  const [declared, setDeclared] = useState<DeclaredFont[]>([]);
  const [rows, setRows] = useState<Record<string, RowState>>({});
  const [picking, setPicking] = useState<string | null>(null);

  const refresh = () => setDeclared(currentDeclared(handle) ?? []);
  useEffect(() => {
    if (!open) return;
    refresh();
    setRows(Object.fromEntries(missing.map((m) => [m.family, { to: null, weights: {} }])));
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const setTarget = (from: FontRef, to: string, list = declared) => {
    const d = list.find((x) => sameFamilyName(x.family, to));
    if (!d) return;
    setRows((cur) => ({ ...cur, [from.family]: { to: d.family, weights: landingWeights(from.weights, d.weights) } }));
  };

  const onPicked = (input: FontFamilyInput) => {
    const from = missing.find((m) => m.family === picking);
    const r = addFonts(handle, [input]);
    if (!r.ok) return void toast.error(r.reason === "insecure" ? t("这个环境不是从 https 地址打开的，编辑器写不进上传的字体。从 https 地址打开 Kumi 再试（本地开发：配 KUMI_DEV_HTTPS_PORT 与证书后从 https 入口打开，见部署文档「本地 https」）") : t("没能加上这个字体"));
    const list = currentDeclared(handle) ?? [];
    setDeclared(list);
    if (from) setTarget(from, input.family, list);
  };

  const plans = useMemo(() => {
    const out: ReplacePlan[] = [];
    for (const m of missing) {
      const r = rows[m.family];
      const d = r?.to ? declared.find((x) => x.family === r.to) : undefined;
      if (d) out.push({ from: m.family, to: { family: d.family, token: d.token }, weights: r!.weights });
    }
    return out;
  }, [rows, missing, declared]);

  const apply = () => {
    if (!plans.length) return;
    const before = docOf(handle);
    const after = docOf(handle);
    const n = replaceFonts(after, plans);
    if (!n) return void toast.info(t("页面里没找到要替换的地方"));
    const ops = replaceOps(before, after);
    const label = t("替换字体：{list}", { list: plans.map((p) => `${p.from} → ${p.to.family}`).join("、") });
    if (ops) {
      const v0 = handle.history().version;
      handle.applyOps(ops);
      if (handle.history().version === v0) return void toast.error(t("替换没有生效，页面没有改"));
      const v1 = handle.history().version;
      toast.success(label, { action: { label: t("撤回"), onClick: () => (handle.history().version === v1 ? handle.undo() : toast.info(t("之后又改过了，用 ⌘Z 一步步撤回"))) } });
    } else {
      // 改到了 <head> 里的字体清单：整份换上（撤销栈清空，与代码栏「应用」一样）
      const html = "<!DOCTYPE html>" + after.documentElement.outerHTML;
      const err = onApplySource(html);
      if (err) return void toast.error(err);
      toast.success(label);
    }
    onClose();
  };

  return (
    <>
      <Dialog open={open && !picking} onOpenChange={(v) => !v && onClose()}>
        <DialogContent size="lg" data-font-replace>
          <DialogHeader>
            <DialogTitle>{t("替换缺的字体")}</DialogTitle>
            <DialogDescription>{t("这些字体页面里用到了，但字体库和 Google 字体里都没有，访客会看到默认字体。换成本页的字体：用到的地方一起改，字重按浏览器的就近规则预填，可以改。")}</DialogDescription>
          </DialogHeader>
          <DialogBody>
            <ul className="m-0 flex list-none flex-col gap-3 p-0">
              {missing.map((m) => {
                const r = rows[m.family] ?? { to: null, weights: {} };
                const d = r.to ? declared.find((x) => x.family === r.to) : undefined;
                return (
                  <li key={m.family} className="flex flex-col gap-2 rounded-md border border-border-soft px-3 py-2.5" data-font-replace-row={m.family}>
                    <div className="flex flex-wrap items-center gap-2">
                      <div className="min-w-0 flex-1">
                        <p className="m-0 truncate text-ui font-medium text-ink">{m.family}</p>
                        <p className="m-0 text-caption text-ink-3">{m.elements ? t("{n} 处在用 · 字重 {w}", { n: m.elements, w: m.weights.join(" / ") }) : t("页面样式里引用")}</p>
                      </div>
                      <ArrowRight className="size-3.5 shrink-0 text-ink-3" aria-hidden />
                      <Select value={r.to ?? ""} onValueChange={(v) => (v === MORE ? setPicking(m.family) : setTarget(m, v))}>
                        <SelectTrigger size="sm" className="w-56" aria-label={t("换成")} data-font-replace-target>
                          <SelectValue placeholder={t("换成…")} />
                        </SelectTrigger>
                        <SelectContent>
                          {declared.map((x) => (
                            <SelectItem key={x.token} value={x.family}>
                              {x.family}
                            </SelectItem>
                          ))}
                          <SelectItem value={MORE}>{t("选其他字体…")}</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    {d && (
                      <div className="flex flex-col gap-1.5 border-t border-divider pt-2">
                        {(m.weights.length ? m.weights : [400]).map((w) => {
                          const to = r.weights[w] ?? w;
                          return (
                            <div key={w} className="flex flex-wrap items-center gap-2 text-caption text-ink-2">
                              <span className="w-24 shrink-0">{weightLabel(w)}</span>
                              <ArrowRight className="size-3 shrink-0 text-ink-3" aria-hidden />
                              <Select value={String(to)} onValueChange={(v) => setRows((cur) => ({ ...cur, [m.family]: { ...r, weights: { ...r.weights, [w]: Number(v) } } }))}>
                                <SelectTrigger size="sm" className="w-36" aria-label={t("{w} 换成的字重", { w })} data-font-replace-weight={w}>
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  {d.weights.map((x) => (
                                    <SelectItem key={x} value={String(x)}>
                                      {weightLabel(x)}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                              {to !== w && <span className="text-ink-3">{t("{family} 没有 {w}，就近用 {to}", { family: d.family, w, to })}</span>}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </DialogBody>
          <DialogFooter start={<span className="text-caption text-ink-3">{t("没选的保持原样")}</span>}>
            <Button variant="ghost" onClick={onClose}>
              {t("取消")}
            </Button>
            <Button disabled={!plans.length} onClick={apply} data-font-replace-apply>
              {plans.length > 1 ? t("替换 {n} 种字体", { n: plans.length }) : t("替换")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <FontPickerDialog open={!!picking} onClose={() => setPicking(null)} onPick={onPicked} declared={declared.map((d) => d.family)} title={t("换成哪种字体")} confirmLabel={t("选这个")} />
    </>
  );
}
