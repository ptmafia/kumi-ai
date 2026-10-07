import { useMemo, useState } from "react";
import { CopyButton } from "./CopyButton";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";

/** 把工具参数或结果格式化成可读的 JSON。字符串如果本身是 JSON 就重新缩进，否则原样返回。 */
export function formatJson(value: unknown): string {
  if (typeof value === "string") {
    try {
      return JSON.stringify(JSON.parse(value), null, 2);
    } catch {
      return value;
    }
  }
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

export function JsonView({
  value,
  label,
  collapseBytes = 4096,
  className,
}: {
  value: unknown;
  label?: string;
  collapseBytes?: number;
  className?: string;
}) {
  const text = formatJson(value);
  // 按 UTF-8 字节数判断：中文一个字 3 字节，按字符数算会把 10 KB 的中文结果当成 3 KB
  const bytes = useMemo(() => new Blob([text]).size, [text]);
  const fits = bytes <= collapseBytes;
  // value 变了就按新内容重新决定是否折叠。在渲染时调整而不是等 effect，免得先把大 JSON 整段挂上 DOM
  const [state, setState] = useState({ text, open: fits });
  if (state.text !== text) setState({ text, open: fits });
  const open = state.open;
  const setOpen = (v: boolean) => setState({ text, open: v });
  return (
    <div className={cn("overflow-hidden rounded-md border border-border-soft bg-surface", className)}>
      <div className="flex items-center gap-2 border-b border-divider py-0.5 pr-1 pl-2.5 text-caption text-ink-3">
        {label && <span>{label}</span>}
        <span className="ml-auto" />
        <CopyButton text={text} />
      </div>
      {open ? (
        <pre className="m-0 max-h-80 overflow-auto px-2.5 py-2 font-mono text-caption break-all whitespace-pre-wrap text-ink-2">{text}</pre>
      ) : (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="w-full px-2.5 py-2 text-left text-caption text-accent-ink underline underline-offset-4 hover:bg-hover"
        >
          {t("内容较长（{kb} KB），点击展开", { kb: Math.ceil(bytes / 1024) })}
        </button>
      )}
    </div>
  );
}
