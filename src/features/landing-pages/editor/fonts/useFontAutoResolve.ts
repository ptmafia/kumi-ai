/**
 * 打开编辑器时（以及 AI 改完一轮、代码栏换了源之后）自动解析页面引用了却没加载的字体（设计 2026-11-19 §7「打开编辑器时自动解析：
 * 资产库有就绑、Google 有就写 link、都没有才算缺」，照 Ptengine fonts/useAutoAttachFonts.ts）：
 * 一个编辑器事务（进撤销栈），提示里给「撤回」；都没有的留给字体面板的「替换字体」。没有要补的不写、不提示（主线不变）。
 * 只有能编辑的人、编辑器没被 AI 锁着、草稿没冲突时做；同一组缺的字体只试一次（写不进去时不反复弹）。
 */
import { useEffect, useRef } from "react";
import { toast } from "sonner";
import type { LpEditorHandle } from "@ptengine/lp-editor";
import { joinList, t } from "@/lib/i18n";
import { libraryFamiliesOf, missingFontsOf } from "../../../../../shared/fonts/usage.ts";
import { loadGoogleFonts } from "../../fonts/googleFonts";
import { autoResolve, docOf, libraryLookup } from "./declare";
import { loadFontLibrary } from "./useFontLibrary";

const IDLE_MS = 1200;

export function useFontAutoResolve({ handle, canEdit, busy, rev }: { handle: LpEditorHandle | null; canEdit: boolean; busy: boolean; rev: number }) {
  const tried = useRef("");
  const busyRef = useRef(busy);
  busyRef.current = busy;
  useEffect(() => {
    if (!handle || !canEdit || busy) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      if (cancelled || busyRef.current || handle.aiLocked()) return;
      const missing = missingFontsOf(docOf(handle));
      const key = missing.map((m) => m.family.toLowerCase()).sort().join("|");
      if (!missing.length || key === tried.current) return;
      tried.current = key;
      void (async () => {
        const [catalog, items] = await Promise.all([loadGoogleFonts(), loadFontLibrary().catch(() => [])]);
        if (cancelled || busyRef.current || handle.aiLocked()) return void (tried.current = "");
        const r = autoResolve(handle, { library: libraryLookup(libraryFamiliesOf(items)), catalog });
        if (!r.outcome) return;
        if (!r.outcome.ok) {
          if (r.outcome.reason === "insecure") toast.warning(t("这个环境不是从 https 地址打开的，编辑器写不进上传的字体。从 https 地址打开 Kumi 再试（本地开发：配 KUMI_DEV_HTTPS_PORT 与证书后从 https 入口打开，见部署文档「本地 https」）"));
          return;
        }
        if (!r.outcome.changed) return;
        const names = [...r.library, ...r.google];
        const v = handle.history().version;
        toast.success(t("已加载页面用到的字体：{names}", { names: joinList(names) }), {
          ...(r.unresolved.length ? { description: t("还有字体没找到，在左栏「字体」里替换：{names}", { names: joinList(r.unresolved.map((u) => u.family)) }) } : {}),
          action: { label: t("撤回"), onClick: () => (handle.history().version === v ? handle.undo() : toast.info(t("之后又改过了，用 ⌘Z 一步步撤回"))) },
        });
      })();
    }, IDLE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [handle, canEdit, busy, rev]);
}
