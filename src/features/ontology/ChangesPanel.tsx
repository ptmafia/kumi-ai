import { useEffect, useState } from "react";
import { toast } from "sonner";
import { CheckCheck, ClipboardCheck, ExternalLink, History, Sparkles } from "lucide-react";
import { api, post } from "@/api";
import { go } from "@/app/useRoute";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/useConfirm";
import { formatListTime } from "@/lib/format";
import { locale, t } from "@/lib/i18n";
import { noteText, type BuildNote } from "../../../shared/ontology/build/profile.ts";
import type { ChangeCounts, ChangeGroupView, ChangeItem } from "../../../shared/ontology/changes";
import { OntologyChangesView } from "../cards/bodies/OntologyChanges";
import { itemTitle } from "../cards/bodies/ontologyChangesModel";
import { StartReviewDialog } from "../reviews/StartReviewDialog";
import { buildOntology, ontologyTarget } from "./api";
import { SectionHead } from "./parts";
import { typeConsentLines } from "./ConsentsPanel";
import { notifyConsentChanged, ONTOLOGY_CONSENT_EVENT } from "./importModel";
import { ONTOLOGY_PENDING_EVENT, pendingFindingsLine } from "./driftModel";
import type { OntologyDetail, Person } from "./types";
import { packUpgradeNotices } from "../../../shared/ontology/pack-upgrade.ts";
import { platformLabel } from "../../../shared/ontology/labels.ts";
import { ReviewLogDrawer } from "./ReviewLogDrawer";
import { pendingEmptyLine } from "./reviewLogModel";
import type { CompareView } from "../../../shared/ontology/compare";

/** GET /ontology/:id/changes（server/ontology/change-review.ts） */
export type ChangeListView = {
  id: string;
  name: string;
  layer: "core" | "scenario";
  total: number;
  groups: ChangeGroupView[];
  counts: ChangeCounts;
  findings: { id: string; text: string; next?: { kind: string; prefill?: BuildNote } }[];
  pending: number;
  /** 评审记录有几条（空的时候选哪句说明、给不给「查看评审记录」） */
  history: number;
  review: { id: string; status: string; responded: number; total: number; dueAt: number } | null;
  can: { review: boolean; decide: boolean; revert: boolean; consent: boolean };
  /** 变更前后（P1 E2）：口径 / 动作分组下的一行；没有要比较的变更时 null */
  compare?: CompareView | null;
};

/**
 * 概览「待处理」（计划 M2-5，设计 §3.8）：要人处理的本体变更——助手提出的口径等必须评审通过才能发布；含个人信息的要工作空间所有者同意保存；
 * 被退回的带着意见。每条用业务语言写、带依据。可以整批「发起评审」（复用评审单），能发布的人可以直接「通过」，编辑者可以「撤回修改」；
 * 所有者就地「同意保存」，其他人「请所有者同意」（复用个人信息同意，M2-10）。和总览公共本体卡「待处理 N 项」是同一个数。
 * 没有要处理的也不整块消失：一行说明（确认卡上确认过的已记为评审通过 / 还没有要评审的），有评审记录时给「查看评审记录」。
 */
export function ChangesSection({ detail, me, people = [], onChanged, onBlocking }: { detail: OntologyDetail; me: string; people?: Person[]; onChanged: () => void; onBlocking?: (n: number, consent: number) => void }) {
  const ref = detail.data.layer === "core" ? "core" : detail.id;
  const [view, setView] = useState<ChangeListView | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [logOpen, setLogOpen] = useState(false);
  const [confirmEl, ask] = useConfirm();
  const reload = () => api<ChangeListView>(`/ontology/${encodeURIComponent(ref)}/changes`).then(setView, () => setView(null));
  useEffect(() => {
    void reload();
  }, [ref, detail.data.draftHash, detail.data.v]);
  // 变更前后还在比较：每 10 秒刷新一次（后台比较完不会改草稿）
  const comparing = !!view?.compare?.needed && (view.compare.status === null || view.compare.status === "waiting" || view.compare.status === "running");
  useEffect(() => {
    if (!comparing) return;
    const id = setInterval(() => void reload(), 10_000);
    return () => clearInterval(id);
  }, [comparing, ref]); // eslint-disable-line react-hooks/exhaustive-deps
  // 在「管理」里同意 / 撤回个人信息后，这里「需要所有者同意」的条目立即更新
  useEffect(() => {
    const on = () => void reload();
    window.addEventListener(ONTOLOGY_CONSENT_EVENT, on);
    window.addEventListener(ONTOLOGY_PENDING_EVENT, on);
    return () => {
      window.removeEventListener(ONTOLOGY_CONSENT_EVENT, on);
      window.removeEventListener(ONTOLOGY_PENDING_EVENT, on);
    };
  }, [ref]); // eslint-disable-line react-hooks/exhaustive-deps
  const blockingCount = view?.counts.blocking ?? 0;
  // 其中要所有者「同意保存」的条数：主行动区的说明照按钮写（走查 11 G1）
  const consentCount = (view?.groups ?? []).flatMap((g) => g.items).filter((i) => i.classification === "owner" && i.ownerNeed === "consent").length;
  useEffect(() => onBlocking?.(blockingCount, consentCount), [blockingCount, consentCount]); // eslint-disable-line react-hooks/exhaustive-deps
  // 确认框放在清单外面也渲染：「全部通过」之后清单清空、整块不显示，确认框不能跟着被卸掉
  // （开着的确认框被直接卸掉会留下页面不响应点击的遮罩状态，下一次点击没反应——走查 8「全部通过第一次点没反应」）
  // 场景里改公共本体的条目拆进了公共本体草稿：在场景这里也说一声，给入口（走查 10：助手叫用户去场景的待处理，那里是空的）
  const corePending = detail.data.layer === "scenario" ? (detail.corePending ?? 0) : 0;
  const coreNote =
    corePending > 0 ? (
      <div data-ontology-core-pending className="flex flex-wrap items-center gap-2 rounded-lg border border-warn-border bg-warn-surface px-4 py-3">
        <span className="min-w-0 flex-1 text-ui text-ink">{t("有 {n} 项改动在公共本体里：要在公共本体的「待处理」里处理和发布。", { n: corePending })}</span>
        <Button size="sm" variant="secondary" onClick={() => go({ name: "ontologyCore", open: "pending" })} data-ontology-core-pending-open>
          <ExternalLink />
          {t("去公共本体的待处理")}
        </Button>
      </div>
    ) : null;
  // 数据包升级进了草稿（本体人确认过 / 人搭过时一律等人确认，default-core.ts upgradePlatformPack）：说清楚这一批是哪来的、在哪确认
  const packNotes = packUpgradeNotices(detail.data).map((n) => (
    <div key={n.platform} data-ontology-pack-upgrade={n.platform} className="flex flex-wrap items-center gap-2 rounded-lg border border-accent-ink/30 bg-accent-soft px-4 py-3">
      <span className="min-w-0 flex-1 text-ui text-ink">
        {(n.from
          ? t("{platform} 数据包已升级（v{from} → v{to}），新增 {n} 项待确认", { platform: platformLabel(n.platform, n.platform), from: n.from, to: n.to, n: n.changes })
          : t("{platform} 数据包已升级到 v{to}，新增 {n} 项待确认", { platform: platformLabel(n.platform, n.platform), to: n.to, n: n.changes })) +
          t("：新加的类型和指标已放进草稿，已有的口径一项没改；发布后全团队按新的数据包取数。") +
          (n.platform === "ptengine" && Number(n.to) >= 4 && !(n.from && Number(n.from) >= 4) ? t("A/B 测试的日成绩和「判出胜者」提醒也等这次发布，发布后从每个测试的第一天补齐。") : "") +
          (!detail.canPublish ? (detail.packPublishers?.length ? t("请能发布公共本体的人发布：{names}。", { names: detail.packPublishers.join(t("、")) }) : t("请工作空间所有者发布。")) : "")}
      </span>
      {detail.canPublish && (
        <Button size="sm" variant="secondary" onClick={() => go({ name: "ontologyCore", open: "publish" })} data-ontology-pack-upgrade-publish>
          {t("去发布")}
        </Button>
      )}
    </div>
  ));
  const logButton =
    view && view.history > 0 ? (
      <Button size="sm" variant="ghost" onClick={() => setLogOpen(true)} data-ontology-review-log-open>
        <History />
        {t("查看评审记录")}
      </Button>
    ) : null;
  const logDrawer = logOpen && <ReviewLogDrawer refId={ref} name={detail.name} people={people} onClose={() => setLogOpen(false)} />;
  if (!view) return <>{confirmEl}{coreNote}{packNotes}</>;
  if (!view.groups.length && !view.review && !view.findings.length)
    return (
      <>
        {confirmEl}
        {coreNote}
        {packNotes}
        {/* 空的时候也留着入口（方案 A）：确认卡上确认过的口径改动已记为评审通过，谁、何时都查得到 */}
        <section data-ontology-changes-empty aria-labelledby="ontology-pending-empty" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-divider bg-surface px-4 py-3">
          <h2 id="ontology-pending-empty" className="m-0 shrink-0 text-ui font-semibold text-ink">
            {t("待处理")}
          </h2>
          <p className="m-0 min-w-0 flex-[1_1_16rem] text-caption text-ink-3">{pendingEmptyLine(view.history)}</p>
          {logButton}
        </section>
        {logDrawer}
      </>
    );

  const items = view.groups.flatMap((g) => g.items);
  const reviewable = items.filter((i) => i.mustReview && i.review?.verdict !== "approve" && i.classification !== "owner");
  const done = async (key: string, fn: () => Promise<unknown>, ok: string) => {
    setBusy(key);
    try {
      await fn();
      toast.success(ok);
      await reload();
      onChanged();
    } catch (e) {
      toast.error(t("没能完成：{message}", { message: (e as Error).message }));
    } finally {
      setBusy(null);
    }
  };
  /** 能发布的人一次通过全部（一个人的团队不用逐条点，也不用给自己发评审单） */
  const approveAll = () =>
    ask({
      title: t("全部通过这 {n} 条？", { n: reviewable.length }),
      description: t("你能发布这个本体，通过就等于评审过了：这些修改会标为评审通过，之后可以直接发布。想让同事一起看，用「发起评审」。"),
      confirmLabel: t("全部通过"),
      tone: "primary",
      onConfirm: () => done("all", () => post(`/ontology/${encodeURIComponent(ref)}/changes/decide`, { ids: reviewable.map((i) => i.id), verdict: "approve" }), t("已标为评审通过")),
    });
  const approve = (i: ChangeItem) => done(`ok:${i.id}`, () => post(`/ontology/${encodeURIComponent(ref)}/changes/decide`, { ids: [i.id], verdict: "approve" }), t("已标为评审通过"));
  const revert = (i: ChangeItem) =>
    ask({
      title: t("撤回这条修改？"),
      description: t("「{name}」在草稿里恢复成已发布的样子（没发布过的就从草稿里去掉）。", { name: itemTitle(i) }),
      confirmLabel: t("撤回"),
      onConfirm: () => done(`rv:${i.id}`, () => post(`/ontology/${encodeURIComponent(ref)}/changes/revert`, { ids: [i.id] }), t("已撤回")),
    });
  const typeOf = (i: ChangeItem) => (i.kind === "type" ? i.name : (i.type ?? ""));
  // 同意保存：先给所有者看同意书（哪些列、存在哪、谁能看、Agent 只看打码值），确认后才生效（走查 8：一键就同意了）
  const consent = (i: ChangeItem) => {
    const type = typeOf(i);
    const tdef = detail.data.draft?.types.find((x) => x.name === type);
    ask({
      title: t("同意保存「{type}」的个人信息？", { type: tdef?.title || type }),
      description: (
        <ul className="m-0 flex list-disc flex-col gap-0.5 pl-5" data-ontology-consent-summary>
          {typeConsentLines(detail.data.draft ?? { types: [] } as never, type, detail.name).map((l, k) => (
            <li key={k}>{l}</li>
          ))}
        </ul>
      ),
      // 能发布的人同意保存就是看过了：同一步标为评审通过，不用再点「全部通过」（走查 11 G1）
      confirmLabel: view.can.decide && i.mustReview ? t("同意并通过") : t("同意"),
      tone: "primary",
      onConfirm: () =>
        done(
          `cs:${i.id}`,
          async () => {
            await post("/ontology/consents", { ontology: ref, type });
            notifyConsentChanged();
            if (view.can.decide && i.mustReview) await post(`/ontology/${encodeURIComponent(ref)}/changes/decide`, { ids: [i.id], verdict: "approve" });
          },
          view.can.decide && i.mustReview ? t("已同意保存，这条也标为评审通过") : t("已同意保存，这条还要评审通过才能发布"),
        ),
    });
  };
  const requestConsent = (i: ChangeItem) => done(`rq:${i.id}`, () => post("/ontology/consents/request", { ontology: ref, type: typeOf(i) }), t("已通知工作空间所有者"));
  const fixWithAssistant = (i: ChangeItem) =>
    buildOntology(t("按评审意见修改本体「{name}」（{id}）里的「{item}」：{comment}", { name: detail.name, id: detail.id, item: itemTitle(i), comment: i.review?.comment ?? "" }), ontologyTarget(detail));

  const actions = (i: ChangeItem) => (
    <span className="ml-auto flex flex-wrap items-center gap-1">
      {i.classification === "owner" && i.ownerNeed === "consent" && view.can.consent && (
        <Button size="sm" variant="secondary" disabled={!!busy} onClick={() => void consent(i)}>
          {t("同意保存")}
        </Button>
      )}
      {i.classification === "owner" && i.ownerNeed === "consent" && !view.can.consent && view.can.revert && (
        <Button size="sm" variant="secondary" disabled={!!busy} onClick={() => void requestConsent(i)}>
          {t("请所有者同意")}
        </Button>
      )}
      {i.mustReview && i.classification !== "owner" && i.review?.verdict !== "approve" && view.can.decide && (
        <Button size="sm" variant="secondary" disabled={!!busy} onClick={() => void approve(i)}>
          {t("通过")}
        </Button>
      )}
      {i.review?.verdict === "reject" && detail.canEdit && (
        <Button size="sm" variant="ghost" onClick={fixWithAssistant.bind(null, i)}>
          {t("让助手按意见改")}
        </Button>
      )}
      {view.can.revert && (
        <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => revert(i)}>
          {t("撤回")}
        </Button>
      )}
    </span>
  );

  return (
    <section data-ontology-changes-pending className="flex flex-col gap-3 rounded-lg border border-warn-border bg-surface p-4">
      {confirmEl}
      {coreNote}
      {packNotes}
      <SectionHead
        title={t("待处理 · {n} 项", { n: view.pending })}
        description={view.groups.length > 0 || view.review ? t("要人处理的本体变更：助手提出的指标口径、对象识别、分组和动作，评审通过才能发布；含个人信息的要工作空间所有者同意保存。") : undefined}
        actions={
          (reviewable.length > 0 && !view.review && (view.can.review || view.can.decide)) || logButton ? (
            <>
              {logButton}
              {reviewable.length > 0 && !view.review && view.can.decide && (
                <Button size="sm" disabled={!!busy} onClick={approveAll} data-ontology-approve-all>
                  <CheckCheck />
                  {t("全部通过（{n} 条）", { n: reviewable.length })}
                </Button>
              )}
              {reviewable.length > 0 && !view.review && view.can.review && (
                <Button size="sm" variant={view.can.decide ? "secondary" : "primary"} onClick={() => setReviewing(true)} data-ontology-start-review>
                  <ClipboardCheck />
                  {t("发起评审（{n} 条）", { n: reviewable.length })}
                </Button>
              )}
            </>
          ) : undefined
        }
      />
      {view.review && (
        <p className="m-0 flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-ink-2">
          {t("评审中 · {n}/{total} 人提交 · 截止 {time}", { n: view.review.responded, total: view.review.total, time: formatListTime(view.review.dueAt) })}
          <Button variant="link" size="sm" onClick={() => go({ name: "review", reviewId: view.review!.id })}>
            <ExternalLink />
            {t("查看评审单")}
          </Button>
        </p>
      )}
      {view.findings.length > 0 && view.layer === "core" && <p className="m-0 text-caption text-ink-3">{pendingFindingsLine(view.findings.length, view.groups.length > 0)}</p>}
      {view.findings.length > 0 && view.layer !== "core" && (
        // 场景没有「检查变化」：改进建议（P1 E1）要人看的条目直接列在这里，整批「让助手处理」
        <div className="flex flex-col gap-2" data-ontology-findings>
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
            {view.findings.map((f) => (
              <li key={f.id} className="text-ui break-words text-ink-2">
                {f.text}
              </li>
            ))}
          </ul>
          {detail.canEdit && (
            <Button size="sm" variant="secondary" className="self-start" onClick={() => buildOntology(findingsPrefill(detail.name, detail.id, view.findings), ontologyTarget(detail))} data-ontology-findings-assistant>
              <Sparkles />
              {t("让助手处理")}
            </Button>
          )}
        </div>
      )}
      {view.groups.length > 0 && <OntologyChangesView data={{ ontologyId: view.id, ontologyName: view.name, layer: view.layer, target: ref, groups: view.groups, counts: view.counts }} actions={actions} compare={view.compare} />}
      {logDrawer}
      {reviewing && <StartReviewDialog ontology={ref} title={detail.name} me={me} onClose={() => setReviewing(false)} onStarted={() => void reload()} />}
    </section>
  );
}

/** 场景「待处理」里不带变更的条目交给 Kumi 的预填（缺指标的条目用它自己的预填） */
export function findingsPrefill(name: string, id: string, findings: ChangeListView["findings"]): string {
  const list = findings.slice(0, 20).map((f, i) => `${i + 1}. ${f.next?.prefill ? noteText(f.next.prefill, locale()) : f.text}`).join("\n");
  return t("处理「{name}」（{id}）待处理里的 {n} 项：需要改本体的整理成本体变更清单，需要评审的发起评审。\n{list}", { name, id, n: findings.length, list });
}
