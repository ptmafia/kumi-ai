import { useEffect, useState } from "react";
import { toast } from "sonner";
import { ArrowUpRight, KeyRound, Plus, X } from "lucide-react";
import type { FormRecord } from "../../../../shared/forms/api.ts";
import type { FormDef, Settings } from "../../../../shared/forms/form.ts";
import { api } from "@/api";
import { go } from "@/app/useRoute";
import { CopyButton } from "@/components/CopyButton";
import { useConfirm } from "@/components/useConfirm";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import { resetSubmitKey, updateFormSettings } from "../api";
import { ontologyStatus, type OntologyTypeStatus } from "./ontologyStatus";
import { useCollectSaver } from "./RulesSection";
import { apiExample } from "./snippets";
import { CodeBlock, CopyField, Hint, Section, SettingRow, SwitchRow } from "./ui";

type OntoTypes = { published: string[]; draft: string[] } | null;

/** 公共本体里已发布 / 草稿里的类型名（看不到本体时 null） */
function useOntologyTypes(key: unknown): OntoTypes | undefined {
  const [v, setV] = useState<OntoTypes | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    type Def = { types?: Array<{ name: string; retired?: boolean }> } | null;
    api<{ data?: { published?: Def; draft?: Def } }>("/ontology/core")
      .then((r) => {
        const names = (d: Def | undefined) => (d?.types ?? []).filter((x) => !x.retired).map((x) => x.name);
        if (alive) setV({ published: names(r.data?.published), draft: names(r.data?.draft) });
      })
      .catch(() => alive && setV(null));
    return () => {
      alive = false;
    };
  }, [key]);
  return v;
}

/**
 * 答卷去哪（静态稿 04 右栏，设计 §7「本体」、§14-4）：进本体（表单答卷）、留资写成线索、转发到外部地址、提交接口。
 * 本体开关、转发随设置保存，立即生效。
 */
export function DataSection({ record, def, canEdit, onRecord }: { record: FormRecord; def: FormDef; canEdit: boolean; onRecord: (r: FormRecord) => void }) {
  const onto = useOntologyTypes(`${record.publishedVersion}:${record.settings.ontology.responses}:${record.settings.ontology.leads}`);
  const status = ontologyStatus({ settings: record.settings.ontology, def, formPublished: record.publishedVersion !== null, onto: onto ?? null });
  const setOnto = async (p: Partial<FormRecord["settings"]["ontology"]>) => {
    try {
      onRecord(await updateFormSettings(record.id, { ontology: p }));
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Section title={t("进本体")} description={t("答卷进了本体，「今天」、指标和自动规则就能直接用它，例如「NPS 7 日均值低于 30 时提醒」「新线索 10 分钟内没人跟进时通知」。")}>
        <SwitchRow label={t("每份答卷写成「表单答卷」对象")} hint={<OntoLine s={status.responses} loading={onto === undefined} />} checked={record.settings.ontology.responses} disabled={!canEdit} onChange={(v) => void setOnto({ responses: v })} />
        <SwitchRow label={t("留资写成「线索」")} hint={<OntoLine s={status.leads} loading={onto === undefined} />} checked={record.settings.ontology.leads} disabled={!canEdit} onChange={(v) => void setOnto({ leads: v })} />
        {status.needsOntologyPage && (
          <div className="flex flex-wrap items-center gap-2 rounded-md bg-surface-2 px-3 py-2">
            <span className="min-w-0 flex-1 text-caption text-ink-2">{t("本体发布后才开始写入；在本体页的「待处理」里能看到这两个类型。")}</span>
            <Button variant="secondary" size="sm" onClick={() => go({ name: "ontologyCore", open: "pending" })}>
              <ArrowUpRight />
              {t("去本体")}
            </Button>
          </div>
        )}
      </Section>
      <ForwardSection record={record} canEdit={canEdit} onRecord={onRecord} />
      <SubmitApiSection record={record} def={def} canEdit={canEdit} onRecord={onRecord} />
    </div>
  );
}

function OntoLine({ s, loading }: { s: OntologyTypeStatus; loading: boolean }) {
  if (loading && s.state !== "off") return <span className="text-ink-3">{t("正在查看本体…")}</span>;
  const tone = s.state === "live" ? "text-ok-fg" : s.state === "draft" || s.state === "missing" ? "text-warn-fg" : "text-ink-3";
  return (
    <span className={tone} data-onto-state={s.state}>
      {s.text}
    </span>
  );
}

type Forward = Settings["forward"];

/** 答卷转发：完整答卷保存后由 Kumi 服务端在后台再发一份到你的地址（10 秒超时，失败只记日志、不影响保存） */
function ForwardSection({ record, canEdit, onRecord }: { record: FormRecord; canEdit: boolean; onRecord: (r: FormRecord) => void }) {
  const cur = record.settings.collect.forward;
  const [f, setF] = useState<Forward>(cur);
  const [busy, setBusy] = useState(false);
  const save = useCollectSaver(record, onRecord);
  useEffect(() => setF(cur), [cur]);
  const dirty = JSON.stringify(f) !== JSON.stringify(cur);
  const urlOk = !f.url || /^https?:\/\/\S+$/i.test(f.url.trim());
  const commit = async (next: Forward, ok: string) => {
    setBusy(true);
    await save({ forward: { ...next, url: next.url.trim() } }, ok);
    setBusy(false);
  };
  return (
    <Section title={t("转发到外部地址")} description={t("每份完整答卷保存后，由 Kumi 服务端在后台再发一份到你的地址（JSON）。转发地址和请求头不会发给填写者；对方 10 秒没回应或出错只记日志，不影响答卷保存。")}>
      <SwitchRow
        label={t("开启转发")}
        hint={!f.url.trim() ? t("先填好地址再开启") : undefined}
        checked={cur.enabled}
        disabled={!canEdit || busy || (!cur.enabled && (!f.url.trim() || !urlOk))}
        onChange={(v) => void commit({ ...f, enabled: v }, v ? t("已开启转发") : t("已关闭转发"))}
      />
      <SettingRow label={t("地址")} htmlFor="forward-url">
        <Select value={f.method} disabled={!canEdit} onValueChange={(v) => setF({ ...f, method: v as Forward["method"] })}>
          <SelectTrigger aria-label={t("请求方法")} className="w-24">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="POST">POST</SelectItem>
            <SelectItem value="PUT">PUT</SelectItem>
          </SelectContent>
        </Select>
        <Input id="forward-url" className="w-[min(26rem,60vw)] font-mono" placeholder="https://example.com/hooks/form" disabled={!canEdit} aria-invalid={!urlOk || undefined} value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} />
      </SettingRow>
      {!urlOk && <p className="m-0 text-micro text-err-fg">{t("地址要以 https:// 或 http:// 开头。")}</p>}
      <div className="flex flex-col gap-2">
        <p className="m-0 text-caption text-ink-2">{t("请求头（可选，例如鉴权用的 Authorization）")}</p>
        {f.headers.map((h, i) => (
          <div key={i} className="flex min-w-0 items-center gap-2">
            <Input aria-label={t("请求头名字")} className="w-48 font-mono" value={h.name} disabled={!canEdit} onChange={(e) => setF({ ...f, headers: f.headers.map((x, k) => (k === i ? { ...x, name: e.target.value } : x)) })} />
            <Input aria-label={t("请求头的值")} className="min-w-0 flex-1 font-mono" value={h.value} disabled={!canEdit} onChange={(e) => setF({ ...f, headers: f.headers.map((x, k) => (k === i ? { ...x, value: e.target.value } : x)) })} />
            {canEdit && (
              <Button variant="ghost" size="icon-sm" aria-label={t("删除这个请求头")} onClick={() => setF({ ...f, headers: f.headers.filter((_, k) => k !== i) })}>
                <X />
              </Button>
            )}
          </div>
        ))}
        {canEdit && f.headers.length < 20 && (
          <div>
            <Button variant="ghost" size="sm" onClick={() => setF({ ...f, headers: [...f.headers, { name: "", value: "" }] })}>
              <Plus />
              {t("加一个请求头")}
            </Button>
          </div>
        )}
      </div>
      {canEdit && dirty && (
        <div className="flex items-center gap-2">
          <Button size="sm" disabled={busy || !urlOk || (f.enabled && !f.url.trim())} onClick={() => void commit(f, t("转发设置已保存"))}>
            {busy && <Spinner className="size-3.5" />}
            {t("保存转发设置")}
          </Button>
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => setF(cur)}>
            {t("放弃修改")}
          </Button>
        </div>
      )}
    </Section>
  );
}

/** 提交接口：给自己的页面或系统用；密钥只用来认出接口调用，不是访问控制 */
function SubmitApiSection({ record, def, canEdit, onRecord }: { record: FormRecord; def: FormDef; canEdit: boolean; onRecord: (r: FormRecord) => void }) {
  const [key, setKey] = useState<string | null>(null);
  const [confirmEl, ask] = useConfirm();
  const generate = () =>
    ask({
      title: record.hasSubmitKey ? t("换一个提交密钥？") : t("生成提交密钥？"),
      description: record.hasSubmitKey ? t("旧密钥立即失效，用旧密钥的接口调用会被拒绝。新密钥只显示这一次，请马上复制保存。") : t("新密钥只显示这一次，请马上复制保存。"),
      confirmLabel: record.hasSubmitKey ? t("换新密钥") : t("生成密钥"),
      tone: "primary",
      onConfirm: async () => {
        setKey((await resetSubmitKey(record.id)).key);
        onRecord({ ...record, hasSubmitKey: true });
      },
    });
  return (
    <Section
      title={t("提交接口")}
      description={t("从你自己的页面、App 或服务器提交答卷，和填写页的答卷一起统计。")}
      actions={
        canEdit &&
        record.links && (
          <Button variant="secondary" size="sm" onClick={generate}>
            <KeyRound />
            {record.hasSubmitKey ? t("换新密钥") : t("生成密钥")}
          </Button>
        )
      }
    >
      {record.links ? (
        <>
          <CopyField value={record.links.submitApi} label={t("提交接口地址")} />
          {key ? (
            <div className="flex min-w-0 flex-col gap-1 rounded-md border border-warn-border bg-warn-surface px-3 py-2">
              <p className="m-0 text-caption text-warn-fg">{t("新密钥只显示这一次，关掉页面后就看不到了：")}</p>
              <div className="flex min-w-0 items-center gap-2">
                <code className="min-w-0 flex-1 truncate font-mono text-caption text-ink">{key}</code>
                <CopyButton text={key} />
              </div>
            </div>
          ) : (
            <Hint>{record.hasSubmitKey ? t("已经生成过密钥（不再显示）。忘了就换一个新的。") : t("服务器调用（不带 Origin 的请求）要在请求头 x-submit-key 里带上密钥；还没有密钥时先生成一个。")}</Hint>
          )}
          <Hint>{t("提交密钥只用来认出接口调用，不是访问控制：能看到填写页的人都能提交答卷，防滥用靠限流和收集规则。浏览器里的请求按「允许的来源域名」放行，不用密钥。")}</Hint>
          <CodeBlock code={apiExample(record.links.submitApi, def)} label={t("调用示例")} />
          <Hint>{t("answers 按题目的字段名填；选择题填选项值。分步提交时用同一个 responseId 覆盖更新，最后一次带 complete: true。")}</Hint>
        </>
      ) : (
        <Hint>{t("第一次发布后，这里给出提交接口的地址和调用示例。")}</Hint>
      )}
      {confirmEl}
    </Section>
  );
}
