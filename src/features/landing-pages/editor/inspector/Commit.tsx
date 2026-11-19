import { useEffect, useState } from "react";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

/** 失焦或回车时才写入的输入框（每次写入是一步撤销，不按字写） */
export function Commit({ label, value, placeholder, help, multiline, onCommit, data }: { label: string; value: string; placeholder?: string; help?: string; multiline?: boolean; onCommit: (v: string) => void; data?: string }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => draft !== value && onCommit(draft);
  const common = {
    value: draft,
    placeholder,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setDraft(e.target.value),
    onBlur: commit,
    "data-lp-setting": data,
  };
  return (
    <label className="flex flex-col gap-1 text-caption text-ink-2">
      {label}
      {multiline ? (
        <Textarea {...common} rows={2} className="min-h-0 text-caption" />
      ) : (
        <Input
          {...common}
          className="h-7 text-caption"
          onKeyDown={(e) => {
            if (e.key === "Enter") commit();
            if (e.key === "Escape") setDraft(value);
          }}
        />
      )}
      {help && <span className="text-micro text-ink-3">{help}</span>}
    </label>
  );
}
