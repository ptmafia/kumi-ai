import { useEffect, useRef, useState } from "react";
import { CircleAlert } from "lucide-react";
import type { FormDef, Locale } from "../../../../shared/forms/form.ts";
import { AssetFrame } from "@/components/AssetFrame";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { t } from "@/lib/i18n";
import { formPreviewHtml } from "../api";

/** 预览要跳到哪：一道题（描边并滚到可见）或一个步骤 / 结束页 / 开始页 */
export type PreviewTarget = { kind: "question"; id: string } | { kind: "goto"; id: string } | null;

/**
 * 编辑器中间的预览（静态稿 03）：填写端同一个渲染器（GET /api/forms/:id/preview-html，runtime/src/editor.ts），放在 AssetFrame 里
 * （沙箱只给 allow-scripts，不透明源）。HTML 只取一次；之后草稿、语言变了用 postMessage 推过去（不重载 iframe，停在当前步骤）。
 * 点预览里的题目 → 选中它（kumi-form:select）；左栏选中 → 预览跳过去并描边（kumi-form:focus / goto）。
 * 消息只认这个 iframe 里那层预览发来的（e.source 核对），发过去的消息只有表单定义，不带别的东西。
 */
export function FormPreview({
  formId,
  def,
  locale,
  target,
  onSelect,
  onKey,
}: {
  formId: string;
  def: FormDef;
  locale: Locale;
  target: PreviewTarget;
  onSelect: (questionId: string) => void;
  /** 焦点在预览里时按了 ⌘Z / ⇧⌘Z */
  onKey?: (key: "undo" | "redo") => void;
}) {
  const [html, setHtml] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const pick = useRef(onSelect);
  pick.current = onSelect;
  const keyed = useRef(onKey);
  keyed.current = onKey;

  const load = () => {
    setError("");
    formPreviewHtml(formId)
      .then((r) => setHtml(r.html))
      .catch((e) => setError((e as Error).message));
  };
  useEffect(load, [formId]); // eslint-disable-line react-hooks/exhaustive-deps

  // AssetFrame 外面一层是无脚本外壳，预览在外壳里那层 iframe
  const inner = (): Window | null => {
    const outer = host.current?.querySelector("iframe")?.contentWindow;
    try {
      return outer && outer.length > 0 ? (outer[0] as Window) : null;
    } catch {
      return null;
    }
  };
  const send = (msg: Record<string, unknown>) => inner()?.postMessage(msg, "*");

  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      const w = inner();
      if (!w || e.source !== w) return;
      const d = e.data as { type?: string; questionId?: unknown; key?: unknown } | null;
      if (d?.type === "kumi-form:ready") setReady(true);
      else if (d?.type === "kumi-form:select" && typeof d.questionId === "string") pick.current(d.questionId);
      else if (d?.type === "kumi-form:key" && (d.key === "undo" || d.key === "redo")) keyed.current?.(d.key);
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, []);
  // iframe 重新挂载（换了 HTML）后要等它再报一次 ready
  useEffect(() => setReady(false), [html]);

  useEffect(() => {
    if (ready) send({ type: "kumi-form:update", def, locale });
  }, [ready, def, locale]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!ready || !target) return;
    if (target.kind === "question") send({ type: "kumi-form:focus", questionId: target.id });
    else send({ type: "kumi-form:goto", id: target.id });
  }, [ready, target]); // eslint-disable-line react-hooks/exhaustive-deps

  if (error)
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center bg-canvas px-6">
        <EmptyState
          compact
          icon={CircleAlert}
          title={t("预览没打开")}
          description={error}
          action={
            <Button size="sm" variant="secondary" onClick={load}>
              {t("重试")}
            </Button>
          }
        />
      </div>
    );
  return (
    <div ref={host} data-form-preview data-preview-ready={ready || undefined} className="relative flex min-h-0 min-w-0 flex-1 bg-canvas">
      {html ? <AssetFrame title={t("表单预览")} content={html} className="bg-transparent" /> : null}
      {(!html || !ready) && (
        <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 mx-auto flex w-full max-w-[640px] flex-col gap-3 px-6 pt-8">
          <Skeleton className="h-7 w-2/3" />
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      )}
    </div>
  );
}
