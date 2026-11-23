import { useMemo, useState, type ComponentType } from "react";
import { AlertTriangle, CircleSlash, Plug, ShieldAlert } from "lucide-react";
import type { CardActionState } from "../../../shared/card-action";
import type { OntologyActionPreviewData, OntologyActionWarning, PreviewComponent, PreviewView } from "../../../shared/cards/types";
import { ReviewPreview } from "../reviews/ReviewPreview";
import { previewCard } from "../../../shared/cards/preview";
import { getPointer, setPointer } from "../../../shared/cards/values";
import { CARD_BODIES, warnLookup } from "./CardView";
import type { BodyProps } from "./bodies/props";
import { formatDateText, formatNumber } from "./format";
import { warningText } from "./warnings";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";
import { batchVerb } from "./bodies/ontologyActionModel";
import { OntologyPublishPreview, type OntologyPublishPreviewData } from "@/features/ontology/PublishInChat";
import { Textarea } from "@/components/ui/textarea";
import { joinList, locale, t } from "@/lib/i18n";
import { interpolate } from "../../../shared/i18n/index.ts";
import { integrationActionSentence, preconditionSentence, type PropLite } from "../../../shared/ontology/action-readable.ts";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ImportApprovalNotes, type ImportApprovalData } from "@/features/ontology/ImportApprovalNotes";
import { OntologyChangesView } from "./bodies/OntologyChanges";
import { OntologyRuleView } from "./bodies/OntologyRule";
import type { RulePreviewData } from "../../../shared/ontology/rules";
import type { OntologyChangesData } from "../../../shared/ontology/changes";
import { AutomationCardView } from "./bodies/AutomationCard";
import type { AutomationCardData } from "../../../shared/automations";
import { UiConfigCardView } from "@/features/ui-config/UiConfigCard";
import { SyncCardView } from "./bodies/SyncCard";
import type { SyncCardData } from "../../../shared/ontology/sync-card";
import type { UiConfigCardData } from "../../../shared/ui-config.ts";
import { LearnPreview } from "@/features/learn/LearnCard";
import { ModulePublishPreview, type ModulePublishPreviewData } from "@/features/modules/ModulePublishPreview";
import { DomainAddPreview } from "@/features/modules/DomainAddPreview";
import type { DomainAddPreviewData } from "../../../shared/domains/agent-card";
import { PublishCard } from "@/features/abtests/PublishCard";
import type { AbPublishPlan } from "../../../shared/abtests/publish.ts";
import { StopCard, TrafficCard } from "@/features/abtests/RunningCards";
import type { AbStopPlan, AbTrafficPlan } from "../../../shared/abtests/report.ts";
import { DeleteCard, KeepCard, PromoteCard } from "@/features/abtests/PromoteCard";
import type { AbDeletePlan, AbKeepPlan, AbPromotePlan } from "../../../shared/abtests/promote.ts";
import { PublishCard as OnsitePublishCard } from "@/features/onsite/PublishCard";
import { UpdateCard as OnsiteUpdateCard } from "@/features/onsite/UpdateCard";
import { StopCard as OnsiteStopCard } from "@/features/onsite/StopCard";
import { ActionCard as OnsiteActionCard } from "@/features/onsite/ActionCard";
import type { OnsitePlan } from "../../../shared/onsite/publish.ts";
import type { LearnCardData } from "../../../shared/learn.ts";

/** 影响面的一项：数量、金额、比例、时间按界面语言格式化；查数失败写「没能取到」 */
function impactText(i: PreviewView["impact"][number]): string {
  if (i.failed) return t("没能取到");
  const v = i.value;
  if (v === null || v === undefined || v === "") return "—";
  if (typeof v === "number") return i.format === "percent" ? formatNumber(v, "percent") : formatNumber(v);
  if (i.format === "datetime") return formatDateText(String(v), true);
  return typeof v === "string" ? v : JSON.stringify(v);
}

/** ISO 时间 ↔ 日期时间输入框（保留原来的时区写法：+08:00 / Z） */
const ISO = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;
function editorKind(path: string, value: unknown): "datetime" | "long" | "text" | "number" {
  if (typeof value === "number") return "number";
  const s = typeof value === "string" ? value : "";
  if (ISO.test(s) || /(_at|At|time|date)$/.test(path)) return ISO.test(s) || !s ? "datetime" : "text";
  if (s.length > 80 || s.includes("\n") || /html|body|content|text|description/i.test(path)) return "long";
  return "text";
}

/**
 * 确认卡上的「发出去的样子」（spec §3.7.3）：影响面、渠道组件的预览、渠道规则提示；
 * editing 时 editable 里的字段变成输入框，改动实时重新渲染预览、重新算渠道提示。参数由调用方持有（args / onArgs）。
 */
export function PreviewPanel(p: { preview: PreviewView; args: Record<string, unknown>; editing: boolean; onArgs: (next: Record<string, unknown>) => void }) {
  // 发起评审（start_review）的确认卡：评审单的样子，评审人 / 截止时间 / 说明可改（src/features/reviews/ReviewPreview.tsx）
  if (p.preview.component === "review") return <ReviewPreview {...p} />;
  // 发布应用（publish_app）：预览只用来写确认卡上的摘要（新建 / 更新已有应用），没有单独的面板
  if (p.preview.component === "app_publish" || p.preview.component === "integration_save" || p.preview.component === "agent_save") return null;
  // 给 Agent 打开本体动作（enable_ontology_action）：确认卡只有一句话（approvalSummary），没有面板
  if (p.preview.component === "ontology_enable_action") return null;
  // 接入 / 采集外部信号：会访问的来源、地区、关键词写在确认卡摘要里（approvalSummary），没有面板
  if (p.preview.component === "external_signals") return null;
  // 本体变更清单（save_ontology / propose_ontology_changes）：逐条勾选，修改时名称与业务说明可改
  // 自动规则（create_rule / update_rule / pause_rule，P1 N7）：一句话、试跑、现在符合的；修改时阈值、检查时间、收件人、请 Agent 分析可改
  if (p.preview.component === "ontology_rule") return <OntologyRuleView data={p.preview.data as unknown as RulePreviewData} args={p.args} editing={p.editing} onArgs={p.onArgs} />;
  if (p.preview.component === "ontology_changes") return <OntologyChangesView data={p.preview.data as unknown as OntologyChangesData} args={p.args} editing={p.editing} onArgs={p.onArgs} />;
  // 在会话里发布本体（publish_ontology，效果图 05）：和本体页的发布对话框同一套检查（现取）
  if (p.preview.component === "ontology_publish") return <OntologyPublishPreview data={p.preview.data as unknown as OntologyPublishPreviewData} />;
  // 按时间的自动化（create_automation / update_automation）：时间、每次做什么、发给谁、会不会改投放；修改时名字、要求、时刻、存资产库可改
  if (p.preview.component === "automation") return <AutomationCardView data={p.preview.data as unknown as AutomationCardData} args={p.args} editing={p.editing} onArgs={p.onArgs} />;
  // 修改界面（update_ui_config）：侧栏 / 首页「今天」的迷你前后对比（src/features/ui-config/UiConfigCard.tsx）
  if (p.preview.component === "ui_config") return <UiConfigCardView data={p.preview.data as unknown as UiConfigCardData} />;
  // 把数据同步到 Kumi（sync_data，S 按需同步）：同步什么、回填多久、条数与容量、之后怎么更新
  if (p.preview.component === "ontology_sync") return <SyncCardView data={p.preview.data as unknown as SyncCardData} />;
  // 学一下（save_learnings）：学到的 N 条，勾选直接改参数 skip（src/features/learn/LearnCard.tsx）
  if (p.preview.component === "learn") return <LearnPreview data={p.preview.data as unknown as LearnCardData} args={p.args} onArgs={p.editing ? p.onArgs : () => {}} />;
  // 发布 / 暂停 / 恢复表单或落地页（module_publish，设计 §14-1）：地址、这次的改动、挡着发布的问题
  if (p.preview.component === "module_publish") return <ModulePublishPreview data={p.preview.data as unknown as ModulePublishPreviewData} />;
  // 添加客户自定义域名（domain_add，server/domains/tools.ts）：主机名、档案、两条 DNS 记录、Ptengine 登记情况
  // 卡上可以「换一个」档案（只在能修改时给，editable /profileAssetId）
  if (p.preview.component === "domain_add") return <DomainAddPreview data={p.preview.data as unknown as DomainAddPreviewData} args={p.args} onArgs={p.editing ? p.onArgs : undefined} />;
  // 发布 A/B 测试（abtest_publish，server/abtests/tools.ts）：与编辑器测试设置里的发布对话框同一份正文（并集重新发布、档案、比例、改了哪几块、目标、提醒）
  if (p.preview.component === "abtest_publish") return <PublishCard plan={p.preview.data as unknown as AbPublishPlan} />;
  // 测试中改流量 / 停止（Task 23）：与面板上的对话框同一份正文
  if (p.preview.component === "abtest_traffic") return <TrafficCard plan={p.preview.data as unknown as AbTrafficPlan} />;
  if (p.preview.component === "abtest_stop") return <StopCard plan={p.preview.data as unknown as AbStopPlan} />;
  // A/B 测试收尾（abtest_promote / abtest_keep_original / abtest_delete，Task 24）：与测试面板上的对话框同一份正文
  if (p.preview.component === "abtest_promote") return <PromoteCard plan={p.preview.data as unknown as AbPromotePlan} />;
  if (p.preview.component === "abtest_keep_original") return <KeepCard plan={p.preview.data as unknown as AbKeepPlan} />;
  if (p.preview.component === "abtest_delete") return <DeleteCard plan={p.preview.data as unknown as AbDeletePlan} />;
  // 站内触达的发布 / 更新投放 / 停止（onsite_publish / onsite_update / onsite_stop，Task 29）：与编辑页的对话框同一份正文
  if (p.preview.component === "onsite_publish") return <OnsitePublishCard plan={p.preview.data as unknown as OnsitePlan} />;
  if (p.preview.component === "onsite_update" || p.preview.component === "onsite_ab_end") return <OnsiteUpdateCard plan={p.preview.data as unknown as OnsitePlan} />;
  // 停止卡上「记一条结论」可改（editable /conclusion /note，记不记进指纹）：能改时是勾选，改不了按（改后的）参数只读一行
  if (p.preview.component === "onsite_stop") {
    const plan = p.preview.data as unknown as OnsitePlan;
    const record = p.args.conclusion === true;
    const note = typeof p.args.note === "string" ? p.args.note : "";
    return (
      <OnsiteStopCard
        plan={{ ...plan, conclusion: { record, note: record && note.trim() ? note.trim() : null } }}
        conclusion={p.editing ? { record, note, onChange: (v) => p.onArgs({ ...p.args, conclusion: v.record, note: v.record && v.note ? v.note : undefined }) } : undefined}
      />
    );
  }
  // 停在某一步后接着做 / 放弃、删除（onsite_job / onsite_delete）
  if (p.preview.component === "onsite_job" || p.preview.component === "onsite_delete") return <OnsiteActionCard plan={p.preview.data as unknown as OnsitePlan} />;
  return <ChannelPreview {...p} preview={p.preview as PreviewView & { component: PreviewComponent }} />;
}

function ChannelPreview({ preview, args, editing, onArgs }: { preview: PreviewView & { component: PreviewComponent }; args: Record<string, unknown>; editing: boolean; onArgs: (next: Record<string, unknown>) => void }) {
  // 预览的组件字段：可编辑的按当前参数重新取值，其余保持服务端生成时的值（lookup 的结果不会随修改变）
  const data = useMemo(() => {
    const d = { ...preview.data };
    for (const [field, ptr] of Object.entries(preview.fields)) {
      const v = getPointer(args, ptr);
      if (v !== undefined) d[field] = v;
    }
    // 本体动作：前后对比里「改后」直接来自参数的行，跟着改过的参数变（server/ontology/action-preview.ts 的 rowParams）
    const rowParams = d.rowParams as Record<string, string> | undefined;
    if (rowParams && Array.isArray(d.rows))
      d.rows = (d.rows as Record<string, unknown>[]).map((r, i) => {
        const v = rowParams[String(i)] ? getPointer(args, rowParams[String(i)]) : undefined;
        return v === undefined ? r : { ...r, after: typeof v === "number" || typeof v === "string" ? v : JSON.stringify(v) };
      });
    return d;
  }, [preview, args]);
  const card = useMemo(() => previewCard({ component: preview.component, data }), [preview.component, data]);
  const Body = CARD_BODIES[preview.component] as ComponentType<BodyProps>;
  const [state, setState] = useState<CardActionState>({});
  // 批量确认卡的 /objects 在名单里勾选，不在下面的输入框里
  const editablePaths = preview.editable.filter((ptr) => ptr !== "/objects" || !isObj(preview.data.ontologyAction));
  const set = (ptr: string, v: unknown) => {
    const next = structuredClone(args);
    setPointer(next, ptr, v);
    onArgs(next);
  };
  return (
    <div className="flex min-w-0 flex-col gap-2.5">
      {preview.impact.length > 0 && (
        <dl aria-label={t("影响面")} className="m-0 grid grid-cols-[repeat(auto-fit,minmax(140px,1fr))] gap-2">
          {preview.impact.map((i) => (
            <div key={i.label} className="flex min-w-0 flex-col rounded-md border border-warn-border bg-surface px-3 py-2">
              <dt className="break-words text-caption text-ink-3">{i.label}</dt>
              <dd className="m-0 flex items-center gap-1 break-words text-heading font-semibold text-ink tabular-nums">
                {i.failed && <CircleSlash aria-hidden className="size-3.5 shrink-0 text-ink-4" />}
                <span className={i.failed ? "text-ui font-normal text-ink-3" : ""}>{impactText(i)}</span>
              </dd>
            </div>
          ))}
        </dl>
      )}
      {/* 只有影响面、没有组件数据（例如改预算只列前后两个值）时不画空的组件 */}
      {!((preview.component === "diff" || preview.component === "table") && !(card.data as { rows?: unknown[] }).rows?.length) && (
        <div className="min-w-0 rounded-md border border-warn-border bg-surface p-3">
          <Body card={card} degraded={false} state={state} setState={setState} readOnly warnAt={warnLookup(card.warnings)} />
        </div>
      )}
      {isObj(preview.data.ontologyAction) && (preview.data.ontologyAction as OntologyActionPreviewData).batch && (
        <BatchObjects a={preview.data.ontologyAction as OntologyActionPreviewData} args={args} editing={editing} onArgs={onArgs} />
      )}
      {isObj(preview.data.ontologyAction) && <OntologyActionNotes a={preview.data.ontologyAction as OntologyActionPreviewData} />}
      {isObj(preview.data.ontologyImport) && <ImportApprovalNotes data={preview.data.ontologyImport as ImportApprovalData} args={args} />}
      {card.warnings.length > 0 && (
        <ul aria-label={t("渠道提示")} className="m-0 flex list-none flex-col gap-0.5 p-0">
          {card.warnings.map((w) => (
            <li key={w.path + w.rule} className="flex items-start gap-1.5 text-caption break-words text-warn-fg">
              <AlertTriangle aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              {warningText(w)}
            </li>
          ))}
        </ul>
      )}
      {editing && editablePaths.length > 0 && (
        <fieldset className="m-0 flex min-w-0 flex-col gap-2.5 border-0 p-0">
          <legend className="mb-1 p-0 text-caption text-ink-3">{t("只能修改下面这些内容，其余按原样执行")}</legend>
          {editablePaths.map((ptr) => {
            const value = getPointer(args, ptr);
            if (value !== undefined && value !== null && typeof value === "object") return null;
            const kind = editorKind(ptr, value);
            const label = Object.entries(preview.fields).find(([, p]) => p === ptr)?.[0] ?? ptr.replace(/^\//, "");
            const id = `edit-${ptr.replace(/[^\w-]/g, "_")}`;
            // 参数 schema 在这一项给了选项（oneOf 的 const + title，例如导入的「列 → 属性」）：用下拉
            const choices = choicesAt(preview.schema, ptr);
            return (
              <div key={ptr} className="flex min-w-0 flex-col gap-1">
                <label htmlFor={id} className="text-caption font-medium text-ink-2">
                  {fieldLabel(label)}
                </label>
                {choices ? (
                  <Select value={String(value ?? "") || NONE} onValueChange={(v) => set(ptr, v === NONE ? "" : v)}>
                    <SelectTrigger id={id} size="sm" className="w-full max-w-72">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {choices.map((c) => (
                        <SelectItem key={c.value || NONE} value={c.value || NONE}>
                          <span data-user-content={c.value ? true : undefined}>{c.value ? c.title : t(c.title)}</span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : kind === "long" ? (
                  <Textarea id={id} rows={5} className="font-mono text-caption" value={String(value ?? "")} onChange={(e) => set(ptr, e.target.value)} />
                ) : kind === "datetime" ? (
                  <DateTimeInput id={id} value={typeof value === "string" ? value : ""} onChange={(v) => set(ptr, v)} />
                ) : kind === "number" ? (
                  <Input id={id} type="number" value={String(value ?? "")} onChange={(e) => set(ptr, e.target.value === "" ? undefined : Number(e.target.value))} />
                ) : (
                  <Input id={id} value={String(value ?? "")} onChange={(e) => set(ptr, e.target.value)} />
                )}
              </div>
            );
          })}
        </fieldset>
      )}
    </div>
  );
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** 跳过的原因：不满足前置条件的写成句子（「只在状态不是「已暂停」时才能执行」），不露表达式 */
function skipReason(x: { message: string; params?: Record<string, string | number> }, a: OntologyActionPreviewData): string {
  const cond = x.params?.condition;
  // 前置条件不满足的那句源文案带 {condition}（server/ontology/actions.ts）
  if (x.message.includes("{condition}") && typeof cond === "string") {
    const s = preconditionSentence(cond, (a.props ?? []) as PropLite[], locale());
    if (s) return s;
  }
  return t(x.message, x.params);
}

/** 批量确认卡上勾选 / 取消一个对象：写回 /objects，按卡上的顺序（order）排 */
export function toggleBatchObject(args: Record<string, unknown>, order: string[], oid: string, on: boolean): Record<string, unknown> {
  const cur = new Set(Array.isArray(args.objects) ? (args.objects as string[]) : order);
  if (on) cur.add(oid);
  else cur.delete(oid);
  return { ...args, objects: order.filter((x) => cur.has(x)) };
}

/**
 * 批量确认卡（一次对多个对象做同样的事）：要做的对象（名字 + 编号尾号：同名的靠它分开），跳过的（已经是这个状态了）与原因。
 * 修改时每行一个勾选框（默认全勾），取消勾选写回参数 objects；至少留一个（全取消就点「拒绝」）
 */
function BatchObjects({ a, args, editing, onArgs }: { a: OntologyActionPreviewData; args: Record<string, unknown>; editing: boolean; onArgs: (next: Record<string, unknown>) => void }) {
  const b = a.batch!;
  const order = b.objects.map((x) => x.oid);
  const chosen = new Set(Array.isArray(args.objects) ? (args.objects as string[]) : order);
  const verb = batchVerb(a.title, a.typeTitle);
  // 同名的带区分说法（状态、预算……，与排名卡上的后缀同一套；真实复测 r15 P0）
  const shown = (x: { title: string; distinct?: string }) => (x.distinct ? t("{name}（{distinct}）", { name: x.title, distinct: x.distinct }) : x.title);
  const name = (x: { title: string; tail?: string; distinct?: string }) => (x.tail ? t("{name}（…{tail}）", { name: shown(x), tail: x.tail }) : shown(x));
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <ul data-batch-objects aria-label={t("要{verb}的{type}", { verb, type: a.typeTitle })} className="m-0 flex max-h-64 list-none flex-col gap-1 overflow-y-auto rounded-md border border-warn-border bg-surface p-2.5">
        {b.objects.map((x) => (
          <li data-batch-object key={x.oid} className="flex min-w-0 items-start gap-2 text-ui text-ink">
            {editing && (
              <Checkbox
                className="mt-0.5"
                checked={chosen.has(x.oid)}
                disabled={chosen.has(x.oid) && chosen.size <= 1}
                aria-label={t("{verb}「{name}」", { verb, name: name(x) })}
                onCheckedChange={(v) => onArgs(toggleBatchObject(args, order, x.oid, v === true))}
              />
            )}
            <span data-user-content className={cn("min-w-0 flex-1 break-words", editing && !chosen.has(x.oid) && "text-ink-4 line-through")}>
              {shown(x)}
            </span>
            {x.offList && <span className="shrink-0 text-caption text-warn-fg">{t("不在刚才的名单里")}</span>}
            {x.unknown && <span className="shrink-0 text-caption text-warn-fg">{t("状态未知")}</span>}
            {x.tail && <span className="shrink-0 text-caption text-ink-3 tabular-nums">…{x.tail}</span>}
          </li>
        ))}
      </ul>
      {b.skipped.length > 0 && (
        <div className="flex min-w-0 flex-col gap-0.5 text-caption text-ink-3">
          <p className="m-0">{t("另有 {n} 个跳过了：", { n: b.skipped.length })}</p>
          <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
            {b.skipped.map((x) => (
              <li key={x.oid} data-user-content className="break-words">
                {t("{name}：{reason}", { name: x.title, reason: skipReason(x, a) })}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** 下拉里「空」的值（Radix Select 不能用空串） */
const NONE = "__none__";
/** 参数 schema 里 JSON Pointer 指到的那一项的选项（oneOf: [{ const, title }]，可以包在 anyOf 里）；没有返回 null */
export function choicesAt(schema: unknown, ptr: string): { value: string; title: string }[] | null {
  let node: unknown = schema;
  for (const raw of ptr.split("/").slice(1)) {
    const key = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    node = isObj(node) && isObj(node.properties) ? node.properties[key] : undefined;
  }
  if (!isObj(node)) return null;
  const branches = [node, ...(Array.isArray(node.anyOf) ? node.anyOf : [])];
  for (const b of branches)
    if (isObj(b) && Array.isArray(b.oneOf) && b.oneOf.every((o) => isObj(o) && typeof o.const === "string"))
      return (b.oneOf as { const: string; title?: string }[]).map((o) => ({ value: o.const, title: o.title || o.const }));
  return null;
}

/** 本体动作的确认卡：要关联 / 解除的对象、违反的提醒类验证规则、必须确认的原因（动作名、对象在确认卡标题里） */
/** 确认卡上的一条提醒：验证规则的说明是本体作者写的，原样插值；Kumi 自己的提醒按界面语言翻译（旧数据是拼好的文字） */
export function actionWarningText(w: OntologyActionWarning | string): string {
  if (typeof w === "string") return w;
  return w.author ? interpolate(w.message, w.params) : t(w.message, w.params);
}

function OntologyActionNotes({ a }: { a: OntologyActionPreviewData }) {
  const names = (list: { oid: string; title: string }[]) => joinList(list.map((x) => `「${x.title}」`));
  const link = a.link?.title ?? "";
  const lang = locale();
  const conditions = (a.preconditions ?? []).map((c) => preconditionSentence(c, (a.props ?? []) as PropLite[], lang)).filter((x): x is string => !!x);
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      {/* 集成动作（P1 N3）：会改哪个平台，经哪个集成；前置条件写成句子 */}
      {a.integration && (
        <p className="m-0 flex items-start gap-1.5 text-ui break-words text-ink-2" data-ontology-action-integration={a.integration.platform}>
          <Plug aria-hidden className="mt-0.5 size-3.5 shrink-0 text-ink-3" />
          <span>
            {integrationActionSentence([a.integration.standard], lang)}
            {t("（经集成「{name}」）", { name: a.integration.name })}
          </span>
        </p>
      )}
      {conditions.map((c) => (
        <p key={c} className="m-0 text-caption break-words text-ink-3" data-ontology-action-precondition>
          {c}
        </p>
      ))}
      {a.selfReview && (
        <p className="m-0 flex items-start gap-1.5 text-caption break-words text-warn-fg" data-ontology-action-self-review>
          <ShieldAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          {t("没有别的评审人，改为请你确认：{note}", { note: a.selfReview })}
        </p>
      )}
      {a.forcedNote && (
        <p className="m-0 flex items-start gap-1.5 text-caption break-words text-warn-fg">
          <ShieldAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          {t("这次必须由你确认：{note}", { note: a.forcedNote })}
        </p>
      )}
      {a.linksAdded.length > 0 && (
        <p className="m-0 text-ui break-words text-ink-2">
          {a.linksAdded.length === 1 ? t("关联（{link}）1 个对象：{list}", { link, list: names(a.linksAdded) }) : t("关联（{link}）{n} 个对象：{list}", { link, n: a.linksAdded.length, list: names(a.linksAdded) })}
        </p>
      )}
      {a.linksRemoved.length > 0 && (
        <p className="m-0 text-ui break-words text-ink-2">
          {a.linksRemoved.length === 1 ? t("解除关联（{link}）1 个对象：{list}", { link, list: names(a.linksRemoved) }) : t("解除关联（{link}）{n} 个对象：{list}", { link, n: a.linksRemoved.length, list: names(a.linksRemoved) })}
        </p>
      )}
      {a.op === "delete" && a.object && <p className="m-0 text-ui break-words text-ink-2">{t("删除{type}「{title}」，它的关系一起解除", { type: a.typeTitle, title: a.object.title })}</p>}
      {a.warnings.length > 0 && (
        <ul aria-label={t("违反的提醒类验证规则")} className="m-0 flex list-none flex-col gap-0.5 p-0">
          {a.warnings.map((w, i) => (
            <li key={i} className="flex items-start gap-1.5 text-caption break-words text-warn-fg">
              <AlertTriangle aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              {t("提醒：{message}", { message: actionWarningText(w) })}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** 组件字段名 → 给人看的标签（常见的几个；其余显示参数名） */
function fieldLabel(key: string): string {
  const map: Record<string, () => string> = {
    subject: () => t("主题"),
    preheader: () => t("预览文本"),
    html: () => t("邮件内容（HTML）"),
    text: () => t("正文"),
    sendAt: () => t("发送时间"),
    primaryText: () => t("正文"),
    headline: () => t("标题"),
    description: () => t("描述"),
    linkUrl: () => t("链接"),
    scheduledAt: () => t("计划发布时间"),
  };
  return map[key]?.() ?? key;
}

function DateTimeInput({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  const m = ISO.exec(value);
  const zone = m?.[3] ?? "";
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <Input id={id} type="datetime-local" className="w-auto min-w-0" value={m ? `${m[1]}T${m[2]}` : ""} onChange={(e) => onChange(e.target.value ? `${e.target.value}:00${zone}` : "")} />
      {zone && <span className="text-caption text-ink-3">{t("时区 {zone}", { zone: zone === "Z" ? "UTC" : zone })}</span>}
    </div>
  );
}

