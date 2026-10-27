/**
 * 回答下面的「这条回答不对」（试点的反馈通道，server/pilot/service.ts）：点踩 → 一个小弹层，写一句哪里不对（可以不写）→ 发送。
 * 附上这条回答的开头和对话的链接，交给 Kumi 团队（平台管理 · 试点）；同一条回答发过以后图标是实心的，还能再补一句。
 * 发过的记在本机（按运行），重开会话也是实心的。
 * 弹层开在按钮下方（下面放不下时 Radix 翻到上方）：不盖住正在说哪里不对的那条回答；离屏幕边留 16px。
 */
import { useState } from "react";
import { ThumbsDown } from "lucide-react";
import { toast } from "sonner";
import { post } from "@/api";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { t } from "@/lib/i18n";
import { readStorage, writeStorage } from "@/lib/storage";
import { cn } from "@/lib/utils";

const SENT_KEY = "kumi-feedback-sent";
const SENT_MAX = 300;
const sentRuns = (): string[] => {
  try {
    const v = JSON.parse(readStorage(SENT_KEY) || "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
};
export const feedbackSent = (runId: string) => sentRuns().includes(runId);
const markSent = (runId: string) => writeStorage(SENT_KEY, JSON.stringify([...sentRuns().filter((x) => x !== runId), runId].slice(-SENT_MAX)));

/** 发一条反馈（回答的开头由服务端再截一次、脱敏） */
export async function sendAnswerFeedback(runId: string, answer: string, note: string): Promise<void> {
  await post("/feedback", { runId, note, answer: answer.slice(0, 1500) });
  markSent(runId);
}

export function FeedbackButton({ runId, answer }: { runId: string; answer: string }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(() => feedbackSent(runId));
  const send = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await sendAnswerFeedback(runId, answer, note.trim());
      setSent(true);
      setOpen(false);
      setNote("");
      toast.success(t("收到了，Kumi 团队会尽快看"));
    } catch (e) {
      toast.error(t("没发出去：{message}", { message: (e as Error).message }));
    } finally {
      setBusy(false);
    }
  };
  const label = sent ? t("已反馈这条回答不对，可以再补一句") : t("这条回答不对");
  return (
    <Popover open={open} onOpenChange={(v) => !busy && setOpen(v)}>
      <PopoverTrigger asChild>
        <button type="button" aria-label={label} title={label} data-answer-feedback={sent ? "sent" : ""} className="relative hit-area inline-flex h-6 items-center gap-1 rounded-md px-1.5 whitespace-nowrap text-ink-3 outline-none hover:bg-hover hover:text-ink focus-visible:shadow-focus">
          <ThumbsDown className={cn("size-3.5", sent && "fill-current")} />
        </button>
      </PopoverTrigger>
      <PopoverContent side="bottom" align="start" collisionPadding={16} className="w-80 max-w-[calc(100vw-2rem)]" data-answer-feedback-form>
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          <label htmlFor={`fb-${runId}`} className="text-ui font-medium text-ink">
            {t("哪里不对？")}
          </label>
          <Textarea
            id={`fb-${runId}`}
            autoFocus
            rows={3}
            maxLength={2000}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send();
              }
            }}
            placeholder={t("比如：花费和广告后台对不上、ROAS 口径不对、漏了一个渠道（可以不写）")}
          />
          <p className="m-0 text-caption text-ink-3">{t("会附上这条回答的开头和这段对话的链接，交给 Kumi 团队。")}</p>
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setOpen(false)}>
              {t("取消")}
            </Button>
            <Button type="submit" size="sm" disabled={busy}>
              {busy ? t("正在发送…") : t("发送")}
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}
