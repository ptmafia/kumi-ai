import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { ArrowUpRight, Plus, RefreshCw, X } from "lucide-react";
import type { FormRecord } from "../../../../shared/forms/api.ts";
import { allQuestions, tx, type FormDef } from "../../../../shared/forms/form.ts";
import { emptyShopifySync, uniqueTags, type ShopifyBinding, type ShopifyCustomerField, type ShopifyStatus, type ShopifySync, type ShopifySyncRecord } from "../../../../shared/forms/shopify.ts";
import { allowedTargets, bindingIssue, emailQuestions, syncIssues, type SyncIssue } from "../../../../shared/forms/shopifyPush.ts";
import { go } from "@/app/useRoute";
import { StatusPill, type Tone } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { formatFullTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import { retryShopifyRecord, shopifyCustomerFields, shopifyRecords, shopifyStatus, updateFormSettings } from "../api";
import { Hint, Section, SettingRow, SwitchRow } from "./ui";

const ISSUE: Record<SyncIssue, () => string> = {
  no_email_question: () => t("表单里没有「邮箱」题，认不出顾客。先在编辑器里加一道邮箱题。"),
  email_not_chosen: () => t("还没选用哪道邮箱题认顾客。"),
  email_question_missing: () => t("选中的邮箱题已被删除，请重新选择。"),
  nothing_bound: () => t("还没设置要推送的标签或字段。"),
};
const STATE: Record<ShopifySyncRecord["state"], { label: () => string; tone: Tone }> = {
  pending: { label: () => t("等待推送"), tone: "info" },
  sent: { label: () => t("已推送"), tone: "ok" },
  skipped: { label: () => t("已跳过"), tone: "neutral" },
  failed: { label: () => t("失败"), tone: "err" },
};
const REASON: Record<string, () => string> = {
  no_email: () => t("没有填写邮箱"),
  invalid_email: () => t("邮箱格式不对"),
  nothing_to_write: () => t("没有要写入的标签或字段"),
  customer_not_found: () => t("店里没有这个邮箱的顾客"),
  not_connected: () => t("推送时店铺没有连上"),
};

/**
 * 推送到 Shopify（设计 §15）：完整答卷保存后按邮箱题找到店里的顾客，追加标签、写顾客自定义字段。
 * 店铺连接用工作空间里已有的 Shopify 集成；配置随设置保存（collect.shopify），用户在这里显式打开才推送。
 */
export function ShopifySection({ record, def, canEdit, onRecord }: { record: FormRecord; def: FormDef; canEdit: boolean; onRecord: (r: FormRecord) => void }) {
  const saved = record.settings.collect.shopify ?? emptyShopifySync();
  const [cfg, setCfg] = useState<ShopifySync>(saved);
  const [status, setStatus] = useState<ShopifyStatus | null>(null);
  const [statusError, setStatusError] = useState("");
  const [fields, setFields] = useState<ShopifyCustomerField[] | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setCfg(record.settings.collect.shopify ?? emptyShopifySync()), [record.settings.collect.shopify]);
  const loadStatus = useCallback(() => {
    setStatusError("");
    shopifyStatus(record.id)
      .then(setStatus)
      .catch((e) => setStatusError((e as Error).message));
  }, [record.id]);
  useEffect(loadStatus, [loadStatus]);
  useEffect(() => {
    if (!canEdit || !status?.connected) return;
    shopifyCustomerFields(record.id)
      .then((r) => setFields(r.fields))
      .catch(() => setFields([]));
  }, [record.id, canEdit, status?.connected]);

  const dirty = JSON.stringify(cfg) !== JSON.stringify(saved);
  const issues = syncIssues(def, cfg);
  const save = async (next: ShopifySync, ok: string) => {
    setBusy(true);
    try {
      onRecord(await updateFormSettings(record.id, { collect: { shopify: next } }));
      toast.success(ok);
      loadStatus();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const emails = emailQuestions(def);
  const questions = allQuestions(def)
    .map((x) => x.q)
    .filter((q) => {
      const a = allowedTargets(q);
      return a.tag || a.metafieldTypes.length > 0;
    });
  const label = (id: string) => {
    const q = allQuestions(def).find((x) => x.q.id === id)?.q;
    return q ? tx(q.title, def.defaultLocale, def.defaultLocale) || q.key : t("（题目已删除）");
  };

  if (!status && !statusError)
    return (
      <Section title={t("推送到 Shopify")}>
        <Skeleton className="h-16" />
      </Section>
    );
  if (statusError) return <Section title={t("推送到 Shopify")}>{<p className="m-0 text-ui text-err-fg">{statusError}</p>}</Section>;
  const st = status!;
  const noIntegration = st.integrations.length === 0 && !st.hiddenIntegration;
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Section
        title={t("推送到 Shopify")}
        description={t("每份完整答卷保存后，按邮箱题找到店里的顾客，追加标签、写顾客自定义字段。打开后才推送。")}
        actions={
          !noIntegration && (
            <Button variant="ghost" size="sm" onClick={loadStatus}>
              <RefreshCw />
              {t("重新检查连接")}
            </Button>
          )
        }
      >
        {noIntegration ? (
          <div className="flex flex-wrap items-center gap-2 rounded-md bg-surface-2 px-3 py-2">
            <span className="min-w-0 flex-1 text-caption text-ink-2">{t("工作空间里还没有你能用的 Shopify 集成。先在「连接」里接上店铺，再回来打开推送。")}</span>
            <Button variant="secondary" size="sm" onClick={() => go({ name: "connections", tab: "integrations" })}>
              <ArrowUpRight />
              {t("去连接")}
            </Button>
          </div>
        ) : (
          <>
            {st.hiddenIntegration && <Hint className="text-warn-fg">{t("这份表单用的 Shopify 集成你没有权限使用；换成你能用的集成才能改推送设置。")}</Hint>}
            <SettingRow label={t("用哪个店铺")} hint={st.connected ? (st.ok ? t("已连上，推送需要的权限都有") : t("缺少权限：{scopes}", { scopes: st.missing.join(", ") })) : (st.error ?? t("还没连上"))}>
              <Select value={cfg.integrationId || st.integrationId || ""} disabled={!canEdit || busy} onValueChange={(v) => setCfg({ ...cfg, integrationId: v })}>
                <SelectTrigger aria-label={t("用哪个店铺")} className="w-64">
                  <SelectValue placeholder={t("选一个 Shopify 集成")} />
                </SelectTrigger>
                <SelectContent>
                  {st.integrations.map((i) => (
                    <SelectItem key={i.id} value={i.id}>
                      {i.shop ? `${i.name} · ${i.shop}` : i.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </SettingRow>
            <SettingRow label={t("用哪道邮箱题认顾客")} hint={emails.length ? undefined : t("表单里还没有邮箱题")}>
              <Select value={cfg.emailQuestionId} disabled={!canEdit || !emails.length} onValueChange={(v) => setCfg({ ...cfg, emailQuestionId: v })}>
                <SelectTrigger aria-label={t("用哪道邮箱题认顾客")} className="w-64">
                  <SelectValue placeholder={t("选一道邮箱题")} />
                </SelectTrigger>
                <SelectContent>
                  {emails.map((q) => (
                    <SelectItem key={q.id} value={q.id}>
                      {label(q.id)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </SettingRow>
            <SwitchRow label={t("店里没有这个顾客时新建")} hint={t("只带邮箱和标签；关掉时跳过这份答卷")} checked={cfg.createIfMissing} disabled={!canEdit} onChange={(v) => setCfg({ ...cfg, createIfMissing: v })} />
            <SettingRow label={t("固定标签")} hint={t("每位顾客都打上，例如活动名；用逗号分隔")} htmlFor="shopify-tags">
              <Input
                id="shopify-tags"
                className="w-64"
                disabled={!canEdit}
                defaultValue={cfg.constTags.join(", ")}
                key={cfg.constTags.join(",")}
                onBlur={(e) => setCfg({ ...cfg, constTags: uniqueTags(e.target.value.split(",")) })}
              />
            </SettingRow>
            <Bindings cfg={cfg} setCfg={setCfg} def={def} questions={questions} fields={fields} canEdit={canEdit} label={label} />
            {issues.length > 0 && (
              <ul className="m-0 flex flex-col gap-0.5 rounded-md border border-warn-border bg-warn-surface py-2 pr-3 pl-7 text-caption text-warn-fg">
                {issues.map((i) => (
                  <li key={i}>{ISSUE[i]()}</li>
                ))}
              </ul>
            )}
            {canEdit && (
              <div className="flex flex-wrap items-center gap-2 border-t border-divider pt-3">
                {saved.enabled ? (
                  <Button variant="secondary" size="sm" disabled={busy} onClick={() => void save({ ...cfg, enabled: false }, t("已停止推送到 Shopify"))}>
                    {t("停止推送")}
                  </Button>
                ) : (
                  <Button size="sm" disabled={busy || issues.length > 0 || !st.integrations.length} onClick={() => void save({ ...cfg, enabled: true }, t("已打开推送到 Shopify"))} data-shopify-enable>
                    {busy && <Spinner className="size-3.5" />}
                    {t("保存并开始推送")}
                  </Button>
                )}
                {saved.enabled && dirty && (
                  <Button size="sm" disabled={busy || issues.length > 0} onClick={() => void save(cfg, t("推送设置已保存"))}>
                    {t("保存修改")}
                  </Button>
                )}
                {!saved.enabled && dirty && (
                  <Button variant="ghost" size="sm" disabled={busy} onClick={() => void save({ ...cfg, enabled: false }, t("推送设置已保存（还没开始推送）"))}>
                    {t("只保存，先不推送")}
                  </Button>
                )}
                <span className="text-caption text-ink-3">{saved.enabled ? t("正在推送") : t("没有推送")}</span>
              </div>
            )}
          </>
        )}
      </Section>
      {!noIntegration && <Records formId={record.id} canEdit={canEdit} />}
    </div>
  );
}

function Bindings(p: { cfg: ShopifySync; setCfg: (c: ShopifySync) => void; def: FormDef; questions: ReturnType<typeof allQuestions>[number]["q"][]; fields: ShopifyCustomerField[] | null; canEdit: boolean; label: (id: string) => string }) {
  const { cfg, setCfg } = p;
  const set = (i: number, b: ShopifyBinding) => setCfg({ ...cfg, bindings: cfg.bindings.map((x, k) => (k === i ? b : x)) });
  return (
    <div className="flex flex-col gap-2 border-t border-divider pt-3">
      <p className="m-0 text-ui text-ink">{t("按答案推送")}</p>
      <Hint>{t("选择题打成标签（标签 = 前缀 + 选项文字）；数值、文本、日期题可以写进店里建好的顾客自定义字段。")}</Hint>
      {cfg.bindings.map((b, i) => {
        const q = p.questions.find((x) => x.id === b.questionId);
        const allowed = q ? allowedTargets(q) : { tag: false, metafieldTypes: [] };
        const usable = (p.fields ?? []).filter((f) => (allowed.metafieldTypes as string[]).includes(f.type));
        const issue = bindingIssue(p.def, b);
        return (
          <div key={i} className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-border-soft p-2" data-shopify-binding>
            <Select value={b.questionId} disabled={!p.canEdit} onValueChange={(v) => set(i, { questionId: v, target: { kind: "tag", prefix: "" } })}>
              <SelectTrigger aria-label={t("题目")} className="w-52">
                <SelectValue placeholder={t("选一道题")} />
              </SelectTrigger>
              <SelectContent>
                {p.questions.map((x) => (
                  <SelectItem key={x.id} value={x.id}>
                    {p.label(x.id)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <span className="text-caption text-ink-3">→</span>
            <Select
              value={b.target.kind === "tag" ? "tag" : `${b.target.namespace}.${b.target.key}`}
              disabled={!p.canEdit || !q}
              onValueChange={(v) => {
                if (v === "tag") return set(i, { ...b, target: { kind: "tag", prefix: "" } });
                const f = usable.find((x) => `${x.namespace}.${x.key}` === v);
                if (f) set(i, { ...b, target: { kind: "metafield", namespace: f.namespace, key: f.key, type: f.type as never } });
              }}
            >
              <SelectTrigger aria-label={t("写到哪")} className="w-56">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {allowed.tag && <SelectItem value="tag">{t("顾客标签")}</SelectItem>}
                {usable.map((f) => (
                  <SelectItem key={`${f.namespace}.${f.key}`} value={`${f.namespace}.${f.key}`}>
                    {t("字段：{name}", { name: f.name })}
                  </SelectItem>
                ))}
                {b.target.kind === "metafield" && !usable.some((f) => b.target.kind === "metafield" && f.namespace === b.target.namespace && f.key === b.target.key) && (
                  <SelectItem value={`${b.target.namespace}.${b.target.key}`}>{`${b.target.namespace}.${b.target.key}`}</SelectItem>
                )}
              </SelectContent>
            </Select>
            {b.target.kind === "tag" && (
              <Input
                aria-label={t("标签前缀")}
                placeholder={t("前缀（可选），如 nps_")}
                className="w-40 font-mono"
                disabled={!p.canEdit}
                value={b.target.prefix ?? ""}
                onChange={(e) => b.target.kind === "tag" && set(i, { ...b, target: { ...b.target, prefix: e.target.value } })}
              />
            )}
            {issue && <span className="text-micro text-err-fg">{issue === "question_missing" ? t("题目已被删除") : t("题型和推送目标不匹配")}</span>}
            {p.canEdit && (
              <Button variant="ghost" size="icon-sm" aria-label={t("删除这一条")} className="ml-auto" onClick={() => setCfg({ ...cfg, bindings: cfg.bindings.filter((_, k) => k !== i) })}>
                <X />
              </Button>
            )}
          </div>
        );
      })}
      {p.canEdit && p.questions.length > 0 && cfg.bindings.length < 100 && (
        <div>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              const q = p.questions.find((x) => allowedTargets(x).tag) ?? p.questions[0]!;
              setCfg({ ...cfg, bindings: [...cfg.bindings, { questionId: q.id, target: { kind: "tag", prefix: "" } }] });
            }}
          >
            <Plus />
            {t("加一条")}
          </Button>
        </div>
      )}
      {p.fields !== null && p.fields.length === 0 && <Hint>{t("店里还没有建顾客自定义字段（在 Shopify 后台的「设置 → 自定义数据 → 顾客」里建）。")}</Hint>}
    </div>
  );
}

function Records({ formId, canEdit }: { formId: string; canEdit: boolean }) {
  const [records, setRecords] = useState<ShopifySyncRecord[] | null>(null);
  const [retrying, setRetrying] = useState<string | null>(null);
  useEffect(() => {
    shopifyRecords(formId)
      .then((r) => setRecords(r.records))
      .catch(() => setRecords([]));
  }, [formId]);
  const retry = async (rid: string) => {
    setRetrying(rid);
    try {
      const { record } = await retryShopifyRecord(formId, rid);
      setRecords((rs) => rs?.map((x) => (x.id === rid ? record : x)) ?? null);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setRetrying(null);
    }
  };
  return (
    <Section title={t("推送记录")} description={t("最近 50 条。失败的会按 1、4、16、64 分钟自动重试，最多 5 次；之后可以手动重推。")}>
      {!records ? (
        <Skeleton className="h-10" />
      ) : records.length === 0 ? (
        <Hint>{t("还没有推送记录。")}</Hint>
      ) : (
        <ul className="m-0 flex list-none flex-col divide-y divide-divider rounded-md border border-border-soft p-0">
          {records.map((r) => {
            const s = STATE[r.state];
            const reason = r.reason ? (REASON[r.reason]?.() ?? r.reason) : "";
            return (
              <li key={r.id} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                <StatusPill tone={s.tone}>{s.label()}</StatusPill>
                <span className="min-w-0 flex-1 truncate text-caption text-ink">{r.email ?? t("（没有邮箱）")}</span>
                <span className="min-w-0 truncate text-micro text-ink-3">{[r.tags.join(", "), reason].filter(Boolean).join(" · ")}</span>
                <span className="shrink-0 text-micro text-ink-3 tabular-nums">{formatFullTime(r.sentAt ?? r.createdAt)}</span>
                {canEdit && r.canRetry && (
                  <Button variant="ghost" size="sm" disabled={retrying === r.id} onClick={() => void retry(r.id)}>
                    {retrying === r.id ? <Spinner className="size-3.5" /> : <RefreshCw />}
                    {t("重推")}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}
