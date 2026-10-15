import { useCallback, useEffect, useState } from "react";
import { ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import { consentText } from "../../../shared/ontology/import.ts";
import type { Issue } from "../../../shared/ontology/issues.ts";
import { splitIssuePath } from "../../../shared/ontology/issue-titles.ts";
import type { OntologyDef } from "../../../shared/ontology/types.ts";
import { approveImport, grantTypeConsent, listConsents, listImports, rejectImport, requestTypeConsent, revokeConsent } from "./importApi";
import { consentInScope, consentLine, consentLineText, consentsWaiting, countsLine, notifyConsentChanged, notifyDataChanged, ONTOLOGY_CONSENT_EVENT, pendingLine, revokeText, type ConsentRecord, type ImportRun } from "./importModel";
import { ManageRow } from "./parts";

/** 同意书里给人看的几句（等待同意的导入：按导入记录写） */
function pendingConsentLines(r: ImportRun, ontologyTitle: string): string[] {
  return consentText(
    { kind: "upload_import", ontologyId: r.ontologyId, type: r.type, typeTitle: r.typeTitle, properties: r.pii.map((c) => c.property), file: r.file.name, rows: r.rows },
    r.pii,
    ontologyTitle,
  ).map(consentLineText);
}

/**
 * 发布检查里「团队维护的类型有个人信息属性，要所有者先同意」：所有者就地同意（确认框写清存什么、存哪、谁能看、Agent 只看打码值），
 * 别人一键请所有者同意（站内通知）。
 */
/** 类型级同意的同意书（哪些列、存在哪、谁能看、Agent 只看打码值）：「管理」与「待处理」的同意确认框共用 */
export function typeConsentLines(def: OntologyDef, name: string, ontologyTitle: string): string[] {
  const tdef = def.types.find((x) => x.name === name);
  const props = (tdef?.properties ?? []).filter((p) => !p.retired && (p.pii === "contact" || p.pii === "personal"));
  return consentText(
    { kind: "type", ontologyId: "", type: name, typeTitle: tdef?.title || name, properties: props.map((p) => p.name) },
    props.map((p) => ({ column: p.title || p.name, property: p.name, propertyTitle: p.title || p.name, level: p.pii as "contact" | "personal" })),
    ontologyTitle,
  ).map(consentLineText);
}

export function PiiConsentActions({ problems, ontologyRef, ontologyTitle, def, isOwner, onGranted }: { problems: Issue[]; ontologyRef: string; ontologyTitle: string; def: OntologyDef; isOwner: boolean; onGranted: () => void }) {
  // 类型名取路径（types.<名字>.properties.<属性>）：发布检查返回的 params 已换成给人看的标题（shared/ontology/issue-titles.ts），拿它去同意会对不上类型
  // 场景里的类型名带点（member_points.member）：按路径规则拆，不能按点切（走查 10：同意按钮拿到「member_points」，同意接口 400）
  const typeOf = (p: Issue) => (p.path.startsWith("types.") ? splitIssuePath(p.path).entity : String(p.params?.type ?? ""));
  const types = [...new Set(problems.filter((p) => p.code === "native_pii").map(typeOf))].filter(Boolean);
  const [asking, setAsking] = useState<string | null>(null);
  if (!types.length) return null;
  const ty = (name: string) => def.types.find((x) => x.name === name);
  const linesOf = (name: string) => typeConsentLines(def, name, ontologyTitle);
  return (
    <div className="flex flex-col gap-2" data-ontology-pii-consent>
      {types.map((name) => (
        <div key={name} className="flex flex-wrap items-center gap-2 rounded-md border border-warn-border bg-warn-surface px-3 py-2">
          <ShieldCheck aria-hidden className="size-4 shrink-0 text-warn-fg" />
          <span className="min-w-0 flex-1 text-ui text-ink">{t("「{type}」要保存个人信息，需要工作空间所有者同意", { type: ty(name)?.title || name })}</span>
          {isOwner ? (
            <Button size="sm" onClick={() => setAsking(name)} data-ontology-pii-consent-grant={name}>
              {t("查看并同意")}
            </Button>
          ) : (
            <Button
              size="sm"
              variant="secondary"
              onClick={() =>
                void requestTypeConsent(ontologyRef, name).then(
                  (r) => toast.success(r.sent ? t("已通知工作空间所有者") : t("已经通知过所有者了，等 TA 处理")),
                  (e) => toast.error((e as Error).message),
                )
              }
            >
              {t("请所有者同意")}
            </Button>
          )}
        </div>
      ))}
      {asking && (
        <ConfirmDialog
          open
          onClose={() => setAsking(null)}
          tone="primary"
          title={t("同意保存「{type}」的个人信息？", { type: ty(asking)?.title || asking })}
          description={
            <ul className="m-0 flex list-disc flex-col gap-0.5 pl-5">
              {linesOf(asking).map((l, k) => (
                <li key={k}>{l}</li>
              ))}
            </ul>
          }
          confirmLabel={t("同意")}
          errorPrefix={t("没能保存同意：")}
          successMessage={t("已同意，可以发布了")}
          onConfirm={async () => {
            await grantTypeConsent(ontologyRef, asking);
            onGranted();
            notifyConsentChanged();
          }}
        />
      )}
    </div>
  );
}

/**
 * 概览页「个人信息与同意」：等所有者同意的导入（所有者能同意 / 不同意，别人看到自己的进度），已同意的个人信息（所有者能撤回）。
 * 没有任何记录时不显示。
 */
export function ConsentsSection({
  isOwner,
  canImport = true,
  ontologyId,
  ontologyRef,
  ontologyTitle,
  def,
  propTitle,
  propMarked,
  core,
  onChanged,
}: {
  isOwner: boolean;
  /** 能不能看上传导入（查看者不能：GET /ontology/imports 对查看者是 403，不去请求它；界面扫描 M1） */
  canImport?: boolean;
  /** 本体资产 id（同意记录里的 ontologyId） */
  ontologyId: string;
  ontologyRef: string;
  ontologyTitle: string;
  /** 草稿：里面含个人信息属性、还没同意的团队维护类型，在这里就地同意 */
  def: OntologyDef;
  propTitle: (type: string, prop: string) => string;
  /** 属性现在标没标成个人信息（同意记录里没标的写明按原样保存；走查 12 S5） */
  propMarked?: (type: string, prop: string) => boolean;
  /** 场景：引用的公共本体（id 与引用的类型）——数据导进公共类型，那几条同意也在这里列 */
  core?: { id: string; types: string[] } | null;
  onChanged: () => void;
}) {
  const coreId = core?.id ?? "";
  const coreTypes = core?.types.join("\n") ?? "";
  const [pending, setPending] = useState<ImportRun[] | null>(null);
  const [consents, setConsents] = useState<ConsentRecord[] | null>(null);
  const [confirm, setConfirm] = useState<{ kind: "approve" | "reject"; run: ImportRun } | { kind: "revoke"; consent: ConsentRecord } | null>(null);
  const load = useCallback(() => {
    // 只列当前本体的条目（走查 11 S5：场景页列出了别的本体的同意）
    const scope = { ontologyId, core: coreId ? { id: coreId, types: coreTypes.split("\n") } : null };
    if (canImport) listImports({ status: "pending_consent" }).then((r) => setPending(r.imports.filter((x) => consentInScope(x, scope))), () => setPending([]));
    else setPending([]);
    listConsents().then((r) => setConsents(r.consents.filter((c) => !c.revokedAt && consentInScope(c.scope, scope))), () => setConsents([]));
  }, [ontologyId, coreId, coreTypes, canImport]);
  useEffect(load, [load]);
  // 别处（「待处理」的同意保存、发布对话框）同意或撤回后立即重新查
  useEffect(() => {
    window.addEventListener(ONTOLOGY_CONSENT_EVENT, load);
    return () => window.removeEventListener(ONTOLOGY_CONSENT_EVENT, load);
  }, [load]);
  // 草稿里含个人信息属性、还没被同意覆盖的团队维护类型（发布会被拦）：当成发布检查的问题交给 PiiConsentActions
  const uncovered: Issue[] = consents
    ? def.types
        .filter((ty) => ty.origin === "native" && !ty.retired)
        .flatMap((ty) =>
          ty.properties
            .filter((p) => !p.retired && (p.pii === "contact" || p.pii === "personal"))
            .filter((p) => !consents.some((c) => c.scope.ontologyId === ontologyId && c.scope.type === ty.name && c.scope.properties.includes(p.name)))
            .map((p) => ({ code: "native_pii", severity: "error" as const, path: `types.${ty.name}.properties.${p.name}`, message: "", params: { type: ty.name, name: p.name } })),
        )
    : [];
  if (!pending || !consents || (!pending.length && !consents.length && !uncovered.length)) return null;
  /** 要所有者处理的：等同意的导入 + 草稿里还没同意的个人信息（按类型，和下面列出的行数一致；走查 12：写 2 项只列 1 项） */
  const waiting = consentsWaiting(pending.length, uncovered);
  const anyRaw = !!propMarked && consents.some((c) => c.scope.properties.some((p) => !propMarked(c.scope.type, p)));
  return (
    <ManageRow
      title={t("个人信息与同意")}
      status={waiting ? t("{n} 项等所有者同意", { n: waiting }) : t("已同意保存 {n} 项", { n: consents.length })}
      tone={waiting ? "warn" : "neutral"}
      defaultOpen={waiting > 0}
      data-ontology-consents
    >
      <p className="m-0 text-caption text-ink-3">
        {t("含个人信息的数据要工作空间所有者同意才能保存。标成个人信息的属性在界面、导出和 Agent 里都只显示打码后的值。")}
        {anyRaw && t("没标成个人信息的属性按原样保存，界面和 Agent 都能看到原值；要打码，先在类型里把它标成个人信息。")}
      </p>
      {uncovered.length > 0 && <PiiConsentActions problems={uncovered} ontologyRef={ontologyRef} ontologyTitle={ontologyTitle} def={def} isOwner={isOwner} onGranted={load} />}
      {pending.length > 0 && (
        <ul aria-label={t("等你同意的导入")} className="m-0 flex list-none flex-col gap-2 p-0">
          {pending.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-2 rounded-md border border-warn-border bg-warn-surface px-3 py-2" data-ontology-pending-import={r.id}>
              <StatusPill tone="warn">{t("等所有者同意")}</StatusPill>
              <span data-user-content className="min-w-0 flex-1 text-ui text-ink">
                {pendingLine(r)}
              </span>
              {isOwner && (
                <span className="flex gap-2">
                  <Button size="sm" variant="secondary" onClick={() => setConfirm({ kind: "reject", run: r })}>
                    {t("不同意")}
                  </Button>
                  <Button size="sm" onClick={() => setConfirm({ kind: "approve", run: r })} data-ontology-approve-import={r.id}>
                    {t("查看并同意")}
                  </Button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {consents.length > 0 && (
        <ul aria-label={t("已同意保存的个人信息")} className="m-0 flex list-none flex-col rounded-md border border-border-soft p-0">
          {consents.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center gap-2 border-b border-divider px-3 py-2 last:border-b-0" data-ontology-consent={c.id}>
              <ShieldCheck aria-hidden className="size-4 shrink-0 text-ok-fg" />
              <span data-user-content className="min-w-0 flex-1 text-ui text-ink-2">
                {consentLine(c, propTitle, propMarked)}
              </span>
              {isOwner && (
                <Button size="sm" variant="ghost" onClick={() => setConfirm({ kind: "revoke", consent: c })}>
                  {t("撤回")}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {confirm?.kind === "approve" && (
        <ConfirmDialog
          open
          onClose={() => setConfirm(null)}
          tone="primary"
          title={t("同意导入并保存这些个人信息？")}
          description={
            <ul className="m-0 flex list-disc flex-col gap-0.5 pl-5">
              {pendingConsentLines(confirm.run, ontologyTitle).map((l, k) => (
                <li key={k}>{l}</li>
              ))}
            </ul>
          }
          confirmLabel={t("同意并导入")}
          errorPrefix={t("没能导入：")}
          onConfirm={async () => {
            const done = await approveImport(confirm.run.id);
            toast.success(done.status === "done" ? t("已导入「{type}」：{counts}", { type: done.typeTitle, counts: countsLine(done.counts) }) : t("已同意，正在导入"));
            load();
            notifyDataChanged();
            notifyConsentChanged();
            onChanged();
          }}
        />
      )}
      {confirm?.kind === "reject" && (
        <ConfirmDialog
          open
          onClose={() => setConfirm(null)}
          title={t("不同意这次导入？")}
          description={t("「{file}」不会导入，也不会保存其中的任何数据。发起人可以去掉个人信息的列后重新导入。", { file: confirm.run.file.name })}
          confirmLabel={t("不同意")}
          errorPrefix={t("操作失败：")}
          onConfirm={async () => {
            await rejectImport(confirm.run.id);
            load();
          }}
        />
      )}
      {confirm?.kind === "revoke" && (
        <ConfirmDialog
          open
          onClose={() => setConfirm(null)}
          title={t("撤回这项同意？")}
          description={revokeText(confirm.consent, propTitle)}
          confirmLabel={t("撤回")}
          errorPrefix={t("撤回失败：")}
          successMessage={t("已撤回，相关的个人信息已清掉")}
          onConfirm={async () => {
            await revokeConsent(confirm.consent.id);
            load();
            notifyDataChanged();
            notifyConsentChanged();
            onChanged();
          }}
        />
      )}
    </ManageRow>
  );
}
