import { useEffect, useState } from "react";
import { Check, Download, Pencil, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { api, del, download, patch, post } from "@/api";
import { go } from "@/app/useRoute";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { SwitchRow } from "@/components/FormRow";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { formatFullTime, formatListTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import { MEMORY_CATEGORIES, MEMORY_CATEGORY_LABEL, MEMORY_CONTENT_MAX, type MemoryCategory, type PersonalMemoryItem, type PersonalMemorySettings } from "../../../shared/personal-memory.ts";
import { LoadError, SettingsHeader } from "./SettingsHeader";
import { MyAutoApprove } from "./assistant/MyAutoApprove";
import { TodaySettings } from "@/features/home/TodaySettings";
import type { Bootstrap } from "../../../shared/types";

type Loaded = { settings: PersonalMemorySettings; items: PersonalMemoryItem[] };

/** 一条记忆的来源说明（纯函数，可测）：来自哪段对话 / 已删除的对话 / 你修改过 */
export function memorySourceText(m: Pick<PersonalMemoryItem, "source" | "origin">): string {
  if (m.origin === "user") return t("你修改过");
  if (!m.source) return m.origin === "agent" ? t("你在对话里让 Kumi 记住的") : "";
  if ("deleted" in m.source) return t("来自已删除的对话");
  return t("来自「{title}」", { title: m.source.title });
}

/** 清空确认框的说法（纯函数，可测） */
export function clearConfirmText(n: number): string {
  return n === 1
    ? t("关于你的 1 条记忆会被删除，以往对话的摘要也会清掉，无法恢复。开关开着时，之后的对话仍会重新整理。")
    : t("关于你的 {n} 条记忆会被删除，以往对话的摘要也会清掉，无法恢复。开关开着时，之后的对话仍会重新整理。", { n });
}

/** 一条「关于你」：类别、内容、来源（能点开那段对话）、更新时间；改（就地编辑）、删 */
export function MemoryRow({ item, onSaved, onDelete }: { item: PersonalMemoryItem; onSaved: (m: PersonalMemoryItem) => void; onDelete: (m: PersonalMemoryItem) => void }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(item.content);
  const [category, setCategory] = useState<MemoryCategory>(item.category);
  const [busy, setBusy] = useState(false);
  const source = memorySourceText(item);
  const save = async () => {
    setBusy(true);
    try {
      const r = await patch<{ content: string; category: MemoryCategory }>(`/me/memory/${item.id}`, { content: text, category });
      onSaved({ ...item, content: r.content, category: r.category, origin: "user", confirmedAt: Date.now() });
      setEditing(false);
      toast.success(t("已保存"));
    } catch (e) {
      toast.error(t("保存失败：{error}", { error: (e as Error).message }));
    } finally {
      setBusy(false);
    }
  };
  return (
    <li data-memory-item className="flex flex-col gap-1.5 border-b border-divider py-3 last:border-b-0">
      {editing ? (
        <>
          <div className="flex flex-wrap gap-1" role="radiogroup" aria-label={t("类别")}>
            {MEMORY_CATEGORIES.map((c) => (
              <button
                key={c}
                type="button"
                role="radio"
                aria-checked={c === category}
                onClick={() => setCategory(c)}
                className={
                  "relative hit-area rounded-full border px-2 py-0.5 text-caption outline-none transition-colors duration-fast focus-visible:shadow-focus " +
                  (c === category ? "border-ink bg-ink text-surface" : "border-border-soft text-ink-2 hover:bg-hover")
                }
              >
                {t(MEMORY_CATEGORY_LABEL[c])}
              </button>
            ))}
          </div>
          <Textarea value={text} maxLength={MEMORY_CONTENT_MAX} rows={2} onChange={(e) => setText(e.target.value)} aria-label={t("记忆内容")} />
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => (setEditing(false), setText(item.content), setCategory(item.category))} disabled={busy}>
              <X />
              {t("取消")}
            </Button>
            <Button size="sm" onClick={() => void save()} disabled={busy || !text.trim()}>
              {busy ? <Spinner className="size-3.5" /> : <Check />}
              {t("保存")}
            </Button>
          </div>
        </>
      ) : (
        <div className="flex items-start gap-2">
          <StatusPill tone="neutral" icon={null} className="mt-0.5 shrink-0">
            {t(MEMORY_CATEGORY_LABEL[item.category])}
          </StatusPill>
          <div className="min-w-0 flex-1">
            <p className="m-0 break-words text-ui text-ink">{item.content}</p>
            <p className="m-0 flex flex-wrap items-center gap-x-2 text-caption text-ink-3">
              {item.source && !("deleted" in item.source) ? (
                <button type="button" className="relative hit-area flex min-w-0 text-left underline-offset-2 outline-none hover:text-ink hover:underline focus-visible:shadow-focus" onClick={() => go({ name: "chat", sessionId: (item.source as { sessionId: string }).sessionId })}>
                  <span className="min-w-0 truncate">{source}</span>
                </button>
              ) : (
                source && <span>{source}</span>
              )}
              <span title={formatFullTime(item.confirmedAt)}>{t("更新于 {time}", { time: formatListTime(item.confirmedAt) })}</span>
            </p>
          </div>
          <div className="flex shrink-0 gap-0.5">
            <Button size="icon-sm" variant="ghost" aria-label={t("修改这条记忆")} onClick={() => setEditing(true)}>
              <Pencil />
            </Button>
            <Button size="icon-sm" variant="ghost" aria-label={t("删除这条记忆")} onClick={() => onDelete(item)}>
              <Trash2 />
            </Button>
          </div>
        </div>
      )}
    </li>
  );
}

/**
 * 不再提的建议（缺什么自己提，流 g）：所有者在「等你处理」里点过「不再提」的建议，在这里能恢复；恢复后从头算，再碰到、过了门槛才提。
 * 没有时整段不出现。
 */
type MutedSuggestion = { id: string; title: { m: string; p?: Record<string, string | number> }; at: number };
export function MutedSuggestions() {
  const [items, setItems] = useState<MutedSuggestion[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    api<{ items: MutedSuggestion[] }>("/suggestions/muted")
      .then((r) => setItems(r.items))
      .catch(() => setItems([]));
  }, []);
  if (!items?.length) return null;
  const restore = async (x: MutedSuggestion) => {
    setBusy(x.id);
    try {
      await post(`/suggestions/${encodeURIComponent(x.id)}/unmute`, {});
      setItems((l) => (l ?? []).filter((y) => y.id !== x.id));
      toast.success(t("已恢复：再碰到时 Kumi 会重新提"));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  return (
    <section aria-labelledby="muted-suggestions" className="flex flex-col gap-2 border-t border-divider pt-5">
      <h2 id="muted-suggestions" className="m-0 text-ui font-semibold text-ink">
        {t("不再提的建议")}
      </h2>
      <p className="m-0 text-caption text-ink-3">{t("你在「等你处理」里点了「不再提」的建议都在这里。恢复后从头算：再有人碰到、过了门槛才会重新提。")}</p>
      <ul aria-label={t("不再提的建议")} className="m-0 list-none rounded-lg border border-border-soft bg-surface px-4">
        {items.map((x) => (
          <li key={x.id} data-muted-suggestion className="flex min-w-0 items-center gap-3 border-b border-divider py-2.5 last:border-b-0">
            <span className="min-w-0 flex-1 text-ui break-words text-ink">{t(x.title.m, x.title.p)}</span>
            <span className="shrink-0 text-caption text-ink-3">{t("{time} 关掉的", { time: formatListTime(x.at) })}</span>
            <Button size="sm" variant="ghost" disabled={busy === x.id} onClick={() => void restore(x)}>
              {t("恢复")}
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * 整个工作空间的个人记忆开关（设计 docs/superpowers/specs/2026-10-12-personal-memory-design.md §6）：只给所有者，放在「个性化」最后。
 * 一致性审查附录 A-7：原来「数据与存储 → 个人记忆」和「Kumi 助手 → 记忆」两处都能改同一个开关，现在只在这里。
 * 关掉后不再整理、不再注入；每个人已有的记忆保留，本人仍能查看、删除。整理用模型，计入用量（「记忆整理」）。
 */
export function WorkspaceMemorySwitch({ enabled, busy, onChange }: { enabled: boolean; busy: boolean; onChange: (v: boolean) => void }) {
  return (
    <section aria-labelledby="memory-workspace" className="flex flex-col gap-3 border-t border-divider pt-5">
      <h2 id="memory-workspace" className="m-0 text-ui font-semibold text-ink">
        {t("整个工作空间")}
      </h2>
      <SwitchRow title={t("个人记忆")} description={t("关掉后，Kumi 不再为工作空间里的任何人整理或使用个人记忆；每个人已有的记忆保留。每个人的记忆只有本人看得到，所有者也看不到内容。整理会用模型，计入用量（「记忆整理」）。")}>
        <Switch checked={enabled} disabled={busy} onCheckedChange={onChange} aria-label={t("整个工作空间的个人记忆")} />
      </SwitchRow>
    </section>
  );
}

/**
 * 个性化（设计 docs/superpowers/specs/2026-10-12-personal-memory-design.md §6；叫法参照常见 AI 助手的「个性化 → 记忆」）：
 * 两个开关（参考已保存的记忆、参考聊天记录）、「关于你」列表（改、删、来源对话的链接）、导出、清空全部（二次确认）；
 * 所有者另有整个工作空间的开关（附录 A-7：个人记忆的入口都收在这一页；账号菜单的「个性化」也打开这一页）。
 * 所有角色都能进；只看得到、改得了自己的。工作空间所有者整体关闭时开关不能用，已有的记忆仍能查看、修改、删除。
 */
export function PersonalizationPage({ owner = false, today = false, refresh, data: boot }: { owner?: boolean; /** 首页「今天」的提醒设置（查看者没有首页输入框，不给） */ today?: boolean; refresh?: () => Promise<void>; /** 自己的「以后自动执行」（UX 审查 #17）从 bootstrap 读 */ data?: Pick<Bootstrap, "assistant" | "resources"> }) {
  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState<PersonalMemoryItem | null>(null);
  const [clearing, setClearing] = useState(false);
  const load = () =>
    api<Loaded>("/me/memory")
      .then((r) => {
        setData(r);
        setError("");
      })
      .catch((e) => setError((e as Error).message));
  useEffect(() => {
    void load();
  }, []);
  const toggle = async (key: "memory" | "chatHistory", v: boolean) => {
    setBusy(true);
    try {
      const settings = await patch<PersonalMemorySettings>("/me/memory/settings", { [key]: v });
      setData((d) => (d ? { ...d, settings } : d));
    } catch (e) {
      toast.error(t("保存失败：{error}", { error: (e as Error).message }));
    } finally {
      setBusy(false);
    }
  };
  const s = data?.settings;
  const off = s ? !s.workspaceEnabled : false;
  const setWorkspace = async (v: boolean) => {
    setBusy(true);
    try {
      await patch("/settings/personal-memory", { enabled: v });
      toast.success(v ? t("已开启个人记忆") : t("已关闭个人记忆"));
      await load();
      await refresh?.().catch(() => {});
    } catch (e) {
      toast.error(t("保存失败：{error}", { error: (e as Error).message }));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <SettingsHeader title={t("个性化")} description={t("让 Kumi 记住你是谁、在做什么、喜欢怎样的回答，并在新对话里自然用上。这些内容只有你自己看得到，只在这个工作空间里生效。")} />
      {error && <LoadError what={t("个性化")} message={error} onRetry={() => void load()} />}
      {!data && !error && (
        <div className="mx-4 md:mx-8 flex items-center gap-2 text-ui text-ink-3">
          <Spinner className="size-3.5" />
          {t("加载中…")}
        </div>
      )}
      {data && (
        <div className="mx-4 md:mx-8 mb-8 flex max-w-2xl flex-col gap-6">
          {off && (
            <p role="note" className="m-0 rounded-md bg-warn-surface px-3 py-2 text-ui text-warn-fg">
              {owner ? t("你关闭了整个工作空间的个人记忆（在本页最下面）：Kumi 不会整理或使用这些内容。已有的记忆保留，你仍可以查看、修改和删除。") : t("工作空间所有者已关闭个人记忆：Kumi 不会整理或使用这些内容。已有的记忆保留，你仍可以查看、修改和删除。")}
            </p>
          )}
          <section aria-labelledby="memory-switches" className="flex flex-col gap-3">
            <h2 id="memory-switches" className="m-0 text-ui font-semibold text-ink">
              {t("记忆")}
            </h2>
            <SwitchRow title={t("参考已保存的记忆")} description={t("对话结束一段时间后，Kumi 会在后台整理关于你的角色、项目和偏好，在你之后的新对话里用上。也可以直接对它说「记住……」「忘掉……」。")}>
              <Switch checked={!off && s!.memory} disabled={busy || off} onCheckedChange={(v) => void toggle("memory", v)} aria-label={t("参考已保存的记忆")} />
            </SwitchRow>
            <SwitchRow title={t("参考聊天记录")} description={t("新对话开始时，Kumi 会参考你以往对话的摘要，接着上次的进度聊。")}>
              <Switch checked={!off && s!.chatHistory} disabled={busy || off} onCheckedChange={(v) => void toggle("chatHistory", v)} aria-label={t("参考聊天记录")} />
            </SwitchRow>
          </section>
          <section aria-labelledby="memory-about" className="flex flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 id="memory-about" className="m-0 flex-1 text-ui font-semibold text-ink">
                {t("关于你")}
                {data.items.length > 0 && <span className="ml-1.5 font-normal text-ink-3 tabular-nums">{data.items.length}</span>}
              </h2>
              <Button size="sm" variant="ghost" onClick={() => void download("/me/memory/export", "kumi-memory.json").catch((e) => toast.error(t("导出失败：{error}", { error: (e as Error).message })))}>
                <Download />
                {t("导出")}
              </Button>
              {data.items.length > 0 && (
                <Button size="sm" variant="ghost" className="text-err-fg hover:text-err-fg" onClick={() => setClearing(true)}>
                  <Trash2 />
                  {t("清空全部记忆")}
                </Button>
              )}
            </div>
            {data.items.length === 0 ? (
              <p className="m-0 rounded-md border border-dashed border-border-strong px-4 py-6 text-center text-ui text-ink-3">
                {t("还没有关于你的记忆。和 Kumi 多聊几次，它会慢慢了解你；也可以直接对它说「记住……」。")}
              </p>
            ) : (
              <ul aria-label={t("关于你")} className="m-0 list-none rounded-lg border border-border-soft bg-surface px-4">
                {data.items.map((m) => (
                  <MemoryRow key={m.id} item={m} onSaved={(n) => setData((d) => (d ? { ...d, items: d.items.map((x) => (x.id === n.id ? n : x)) } : d))} onDelete={setDeleting} />
                ))}
              </ul>
            )}
            <p className="m-0 mt-1 text-caption text-ink-3">{t("Kumi 不会记住密钥和密码、邮箱手机号这类个人信息、别人的个人信息、会变的业务数字和一次性的请求。删除对话时它的摘要一起删除，由它整理出的记忆保留。")}</p>
          </section>
          {today && <TodaySettings />}
          {boot && <MyAutoApprove data={boot} refresh={refresh} />}
          {owner && <MutedSuggestions />}
          {owner && s && <WorkspaceMemorySwitch enabled={s.workspaceEnabled} busy={busy} onChange={(v) => void setWorkspace(v)} />}
        </div>
      )}
      {deleting && (
        <ConfirmDialog
          open
          onClose={() => setDeleting(null)}
          title={t("删除这条记忆？")}
          description={t("删除后，Kumi 在新对话里不再知道这一条：「{content}」", { content: deleting.content })}
          confirmLabel={t("删除")}
          errorPrefix={t("删除失败：")}
          successMessage={t("已删除")}
          onConfirm={async () => {
            await del(`/me/memory/${deleting.id}`);
            setData((d) => (d ? { ...d, items: d.items.filter((x) => x.id !== deleting.id) } : d));
          }}
        />
      )}
      {clearing && data && (
        <ConfirmDialog
          open
          onClose={() => setClearing(false)}
          title={t("清空全部记忆？")}
          description={clearConfirmText(data.items.length)}
          confirmLabel={t("清空")}
          errorPrefix={t("清空失败：")}
          successMessage={t("已清空全部记忆")}
          onConfirm={async () => {
            await del("/me/memory?confirm=1");
            setData((d) => (d ? { ...d, items: [] } : d));
          }}
        />
      )}
    </>
  );
}
