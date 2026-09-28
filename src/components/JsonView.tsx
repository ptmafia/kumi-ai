import { useState } from "react";
import { CopyButton } from "./CopyButton";
import { cn } from "@/lib/utils";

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
  const [open, setOpen] = useState(text.length <= collapseBytes);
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
          className="w-full px-2.5 py-2 text-left text-caption text-accent-ink hover:bg-hover"
        >
          内容较长（{Math.ceil(text.length / 1024)} KB），点击展开
        </button>
      )}
    </div>
  );
}
