import { useState } from "react";
import { Code2, PencilLine } from "lucide-react";
import type { LpEditorHandle } from "@ptengine/lp-editor";
import { CopyButton } from "@/components/CopyButton";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/ui/segmented";
import { Textarea } from "@/components/ui/textarea";
import { t } from "@/lib/i18n";
import { PageCodeSection } from "../../code/PageCodeSection";

/**
 * 左栏「代码」两段（分段切换）：
 * - 代码标签（设计 2026-11-19 §7）：从文件夹继承来的 + 本页自己的跟踪 / 第三方代码（PageCodeSection），改了即时对线上生效；
 * - 页面源码（静态稿 06 左栏「代码」）：这个页面的 v4 源（HTML + Tailwind class + 主题块），可以复制；编辑后「应用」整份换上
 *   （先过编辑器的打开校验：要有格式标记、不能有内联样式和脚本，不合格不换、原样保留）。应用后撤销栈重新开始。
 * 记住上次看的那一段（同一个页面内切换左栏页签不丢）。
 */
export function CodePanel({ pageId, handle, locked, onApply, domainId }: { pageId: string; handle: LpEditorHandle; locked: boolean; onApply: (source: string) => string | null; domainId?: string | null }) {
  const [part, setPart] = useState<"tags" | "source">(() => (sessionStorage.getItem("kumi.lp.codePart") === "source" ? "source" : "tags"));
  const pick = (v: "tags" | "source") => {
    setPart(v);
    try {
      sessionStorage.setItem("kumi.lp.codePart", v);
    } catch {
      /* 存不了就只在这次有效 */
    }
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 px-3 pt-3">
        <Segmented
          aria-label={t("代码")}
          value={part}
          onChange={pick}
          options={[
            { value: "tags", label: t("代码标签") },
            { value: "source", label: t("页面源码") },
          ]}
        />
      </div>
      {part === "tags" ? <PageCodeSection pageId={pageId} locked={locked} domainId={domainId} /> : <SourcePanel handle={handle} locked={locked} onApply={onApply} />}
    </div>
  );
}

function SourcePanel({ handle, locked, onApply }: { handle: LpEditorHandle; locked: boolean; onApply: (source: string) => string | null }) {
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
