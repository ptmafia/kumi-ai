import { useEffect, useState } from "react";
import { toast } from "sonner";
import { collectClasses, compile, themeOf } from "@ptengine/lp-editor-core";
import type { LpEditorHandle } from "@ptengine/lp-editor";
import { go } from "@/app/useRoute";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import { createLpComponent } from "../api";
import { inlineMedia } from "./PreviewPane";

/** 组件 HTML 的上限（服务端 200KB）：图片内联成 data: 后要放得下 */
const HTML_LIMIT = 190 * 1024;

/** 页内片段 → 组件内容：去掉编辑器的 id 与图层名（组件里不需要），样式按片段里用到的 class 编译成独立 CSS（组件在自己的沙箱里渲染，拿不到页面样式） */
export async function componentFromElement(source: string, ptId: string): Promise<{ html: string; css: string } | null> {
  const doc = new DOMParser().parseFromString(source, "text/html");
  const el = doc.querySelector(`[data-pt-id="${CSS.escape(ptId)}"]`);
  if (!el) return null;
  const css = await compile.fresh(collectClasses(el), themeOf(doc));
  const clone = el.cloneNode(true) as Element;
  for (const n of [clone, ...Array.from(clone.querySelectorAll("*"))]) {
    n.removeAttribute("data-pt-id");
    n.removeAttribute("data-pt-name");
  }
  return { html: clone.outerHTML, css };
}

/**
 * 「保存到组件库」（设计 §16）：把选中的区块 / 容器存成一个组件资产（默认只有自己看得到，分享到工作空间后整个空间的落地页都能用）。
 * 存的是一份拷贝：页面里这一块不变；别的页面从左栏「组件」插入它。
 */
export function SaveComponentDialog({ handle, ptId, onClose, onSaved }: { handle: LpEditorHandle; ptId: string | null; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!ptId) return;
    setError("");
    setName(handle.generalSettings(ptId)?.name ?? "");
  }, [ptId, handle]);
  const save = async () => {
    if (!ptId || !name.trim()) return;
    setBusy(true);
    setError("");
    try {
      const content = await componentFromElement(handle.getHtml(), ptId);
      if (!content) throw new Error(t("选中的元素不在页面里了"));
      // 页面里上传的图片只属于这个页面（登录才看得到）：存进组件时换成内联图片，别的页面、发布出去都能显示
      const html = await inlineMedia(content.html);
      if (new Blob([html]).size > HTML_LIMIT) throw new Error(t("这一块里的图片太大，组件放不下（上限 200KB）。换小一点的图片，或者不带图片再存。"));
      const r = await createLpComponent({ name: name.trim(), html, css: content.css });
      onSaved();
      onClose();
      toast.success(t("已存进组件库：{name}", { name: name.trim() }), { action: { label: t("打开"), onClick: () => go({ name: "asset", assetId: r.id }) } });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={!!ptId} onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent size="sm" data-lp-save-component-dialog>
        <DialogHeader>
          <DialogTitle>{t("保存到组件库")}</DialogTitle>
          <DialogDescription>{t("存一份拷贝，页面里这一块不变。别的落地页从左栏「组件」里插入它；分享到工作空间后同事也能用。")}</DialogDescription>
        </DialogHeader>
        <form
          className="contents"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <DialogBody>
            <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder={t("组件名，例如 信赖徽章条")} aria-label={t("组件名")} maxLength={120} disabled={busy} data-lp-component-name />
            {error && (
              <p role="alert" className="m-0 text-caption text-err-fg">
                {error}
              </p>
            )}
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={onClose} disabled={busy}>
              {t("取消")}
            </Button>
            <Button type="submit" disabled={busy || !name.trim()} data-lp-component-save>
              {busy && <Spinner className="size-3.5" />}
              {t("保存")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
