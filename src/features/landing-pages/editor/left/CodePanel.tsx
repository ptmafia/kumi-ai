import { useState } from "react";
import { Code2, PencilLine } from "lucide-react";
import type { LpEditorHandle } from "@ptengine/lp-editor";
import { CopyButton } from "@/components/CopyButton";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { t } from "@/lib/i18n";

/**
 * 代码（静态稿 06 左栏「代码」）：这个页面的 v4 源（HTML + Tailwind class + 主题块），可以复制；编辑后「应用」整份换上
 * （先过编辑器的打开校验：要有格式标记、不能有内联样式和脚本，不合格不换、原样保留）。应用后撤销栈重新开始。
 */
export function CodePanel({ handle, locked, onApply }: { handle: LpEditorHandle; locked: boolean; onApply: (source: string) => string | null }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState("");
  const source = handle.getHtml();
  if (draft === null)
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-2 px-3 py-3" data-lp-code>
        <div className="flex items-center gap-1.5">
          <Code2 aria-hidden className="size-3.5 text-ink-3" />
          <span className="flex-1 text-micro text-ink-3">{t("页面源码（{n} 字）", { n: source.length })}</span>
          <CopyButton text={source} label={t("复制")} />
          <Button variant="secondary" size="sm" disabled={locked} onClick={() => (setDraft(source), setError(""))} data-lp-code-edit>
            <PencilLine />
            {t("编辑")}
          </Button>
        </div>
        <pre className="m-0 min-h-0 flex-1 overflow-auto rounded-md bg-surface-2 p-2 font-mono text-micro whitespace-pre-wrap text-ink-2">{source}</pre>
      </div>
    );
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 px-3 py-3" data-lp-code>
      <p className="m-0 text-micro text-ink-3">{t("改完点「应用」：整页换成这份源码，撤销记录会清空。不能写内联样式和脚本。")}</p>
      <Textarea value={draft} onChange={(e) => setDraft(e.target.value)} spellCheck={false} className="min-h-0 flex-1 resize-none font-mono text-micro" aria-label={t("页面源码")} data-lp-code-input />
      {error && (
        <p role="alert" className="m-0 text-micro text-err-fg">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={() => setDraft(null)}>
          {t("取消")}
        </Button>
        <Button
          size="sm"
          disabled={draft === source}
          onClick={() => {
            const err = onApply(draft);
            if (err) setError(err);
            else setDraft(null);
          }}
          data-lp-code-apply
        >
          {t("应用")}
        </Button>
      </div>
    </div>
  );
}
