import { useCallback, useEffect, useState } from "react";
import { ClipboardList, ExternalLink, Puzzle, Save } from "lucide-react";
import type { LpEditorHandle } from "@ptengine/lp-editor";
import { go } from "@/app/useRoute";
import { Button } from "@/components/ui/button";
import { SearchInput } from "@/components/SearchInput";
import { Skeleton } from "@/components/ui/skeleton";
import { t } from "@/lib/i18n";
import { listLpComponents, type LpComponentSummary } from "../../api";
import { insertItems } from "../controller";
import { libShellHtml } from "../editorHost";
import { FORM_COMPONENT_ID } from "../kumiFormComponent";

/**
 * 组件（静态稿 06 左栏「组件库」，设计 §16）：
 *   - 内置：Kumi 表单（答卷进表单与本体）与 v4 的选项卡 / 轮播 / 常见问题 / 页内表单 / 倒计时；
 *   - 组件库：你看得到的组件资产（自己的 + 分享到工作空间的），点一下按选区落点插入引用它的壳（源里只有壳，渲染时交付目录项）；
 *   - 「把选中的保存到组件库」：选中区块或容器时可用。
 */
export function ComponentsPanel({ handle, locked, refreshKey, onSaveSelection }: { handle: LpEditorHandle; locked: boolean; refreshKey: number; onSaveSelection: (ptId: string) => void }) {
  const [q, setQ] = useState("");
  const [list, setList] = useState<LpComponentSummary[] | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    try {
      setError("");
      setList((await listLpComponents(q.trim() || undefined)).components);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [q]);
  useEffect(() => {
    const timer = setTimeout(() => void load(), q ? 250 : 0);
    return () => clearTimeout(timer);
  }, [load, refreshKey, q]);
  const sel = handle.describe();
  const savable = sel.length === 1 && (sel[0]!.kind === "section" || sel[0]!.kind === "container") ? sel[0]! : null;
  const builtins = insertItems().filter((i) => i.group === "component");
  const insertLib = (id: string) => handle.insertFragment(libShellHtml(id));
  return (
    <div className="flex flex-col gap-4 px-3 py-3" data-lp-components>
      <section className="flex flex-col gap-1.5">
        <h3 className="m-0 text-micro font-medium text-ink-3">{t("内置")}</h3>
        <button
          type="button"
          disabled={locked}
          onClick={() => insertLib(FORM_COMPONENT_ID)}
          data-lp-component-insert={FORM_COMPONENT_ID}
          className="relative hit-area flex items-start gap-2 rounded-md border border-border-soft px-2.5 py-2 text-left outline-none transition-colors duration-fast hover:bg-hover focus-visible:shadow-focus disabled:pointer-events-none disabled:opacity-50"
        >
          <ClipboardList aria-hidden className="mt-0.5 size-4 shrink-0 text-accent-ink" />
          <span className="min-w-0">
            <span className="block text-caption font-medium text-ink">{t("Kumi 表单")}</span>
            <span className="block text-micro text-ink-3">{t("把一份 Kumi 表单放进页面，答卷照常进表单和本体。")}</span>
          </span>
        </button>
        <div className="grid grid-cols-2 gap-1.5">
          {builtins.map((b) => (
            <Button key={b.key} variant="secondary" size="sm" disabled={locked} className="justify-start" onClick={() => b.group !== "shape" && handle.insertAt(b.kind)} data-lp-component-insert={b.key}>
              {b.label}
            </Button>
          ))}
        </div>
      </section>
      <section className="flex flex-col gap-1.5">
        <div className="flex items-center gap-2">
          <h3 className="m-0 flex-1 text-micro font-medium text-ink-3">{t("组件库")}</h3>
        </div>
        <SearchInput value={q} onChange={setQ} placeholder={t("搜组件")} aria-label={t("搜组件")} />
        {error ? (
          <p role="alert" className="m-0 text-micro text-err-fg">
            {error}
          </p>
        ) : !list ? (
          <Skeleton className="h-16 w-full" />
        ) : list.length === 0 ? (
          <p className="m-0 rounded-md bg-surface-2 px-2.5 py-2 text-micro text-ink-3">{q ? t("没有找到。") : t("还没有组件。选中一个区块，点下面的「保存到组件库」，别的落地页就能直接用。")}</p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {list.map((c) => (
              <li key={c.id} className="group flex items-center gap-1 rounded-md border border-border-soft pr-1 hover:bg-hover">
                <button
                  type="button"
                  disabled={locked}
                  onClick={() => insertLib(c.id)}
                  className="relative hit-area flex min-w-0 flex-1 items-center gap-2 px-2.5 py-1.5 text-left outline-none focus-visible:shadow-focus disabled:pointer-events-none disabled:opacity-50"
                  title={t("插入「{name}」", { name: c.name })}
                  data-lp-component-insert={c.id}
                >
                  <Puzzle aria-hidden className="size-3.5 shrink-0 text-ink-3" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-caption text-ink">{c.name}</span>
                    <span className="block truncate text-micro text-ink-3">{c.ownerName}</span>
                  </span>
                </button>
                <Button variant="ghost" size="icon-sm" className="size-6 opacity-0 group-hover:opacity-100 focus-visible:opacity-100" aria-label={t("打开组件")} title={t("打开组件")} onClick={() => go({ name: "asset", assetId: c.id })}>
                  <ExternalLink className="size-3.5" />
                </Button>
              </li>
            ))}
          </ul>
        )}
        <Button variant="secondary" size="sm" disabled={locked || !savable} onClick={() => savable && onSaveSelection(savable.ptId)} title={savable ? undefined : t("先在画布上选中一个区块或容器")} data-lp-save-component>
          <Save />
          {t("把选中的保存到组件库")}
        </Button>
      </section>
    </div>
  );
}
