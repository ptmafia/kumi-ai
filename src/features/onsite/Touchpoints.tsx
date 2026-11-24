// 站内触达的就地入口（计划 2026-11-22-ptengine-native Task 30；设计 §9.4、§9.15；静态稿 p5-07）——都在已有位置，打开同一个新建对话框并预选：
//   本体 › 人群对象抽屉：「对这个人群做站内触达」+ 投给它的站内触达（OnsiteSegmentSection）；
//   企划 › 诉求设计的画像卡：「⋯」里「给这个画像做站内触达」「给所有画像做站内触达（N 条）」（OnsitePersonaMenu）；
//   落地页「优化」页签：与「A/B 测试」并排的「站内触达」（OnsitePageSection）；
//   档案详情：「这个档案的站内触达」一行计数，链到资产库筛选（OnsiteProfileLine）。
// 工作空间里一个能用的 Ptengine 档案都没有时，这些就地入口不出现；落地页「优化」页签的站内触达照常在（新建对话框里说怎么接档案）。
import { useCallback, useEffect, useState } from "react";
import { ChevronDown, Megaphone, Plus } from "lucide-react";
import { go } from "@/app/useRoute";
import { toHash } from "@/app/routes";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { Section } from "@/features/forms/publish/ui";
import { PtengineLoginDialog } from "@/features/ptengine/PtengineLoginDialog";
import type { LandingPageRecord } from "../../../shared/landing-pages/api.ts";
import type { OnsiteListItem, OnsitePersonaOption, OnsiteProfilesResult } from "../../../shared/onsite/api.ts";
import { listOnsite, onsitePersonaOptions, onsiteProfiles } from "./api";
import { NewOnsiteDialog } from "./NewOnsiteDialog";
import { countByState, formName, listColumns, type OnsiteTouchpoint } from "./model";

// 看得到的档案：同一页里多处入口共用一次请求（1 分钟内）
let cache: { at: number; p: Promise<OnsiteProfilesResult> } | null = null;
export function useOnsiteProfiles(): OnsiteProfilesResult | null {
  const [v, setV] = useState<OnsiteProfilesResult | null>(null);
  useEffect(() => {
    if (!cache || Date.now() - cache.at > 60_000) cache = { at: Date.now(), p: onsiteProfiles().catch(() => ({ items: [], canCreate: false })) };
    let live = true;
    void cache.p.then((x) => live && setV(x));
    return () => void (live = false);
  }, []);
  return v;
}

function StatusDot({ item }: { item: OnsiteListItem }) {
  const c = listColumns(item, { multiProfile: false, creator: false });
  const tone = { ok: "bg-ok-mark", info: "bg-info-fg", warn: "bg-warn-fg", err: "bg-err-fg", neutral: "bg-ink-4" }[c.status.tone];
  return (
    <span className="flex shrink-0 items-center gap-1.5 text-caption text-ink-2">
      <span aria-hidden className={cn("size-1.5 rounded-full", tone)} />
      {c.status.label}
    </span>
  );
}

/** 一条站内触达（抽屉、「优化」页签里的一行）：形式、名字（链到编辑页）、人群、状态 */
function OnsiteLine({ item, audience }: { item: OnsiteListItem; audience?: boolean }) {
  const c = listColumns(item, { multiProfile: false, creator: false });
  return (
    <li className="flex min-w-0 items-center gap-2 rounded-md border border-border-soft px-2.5 py-1.5" data-onsite-line={item.id}>
      <span className="shrink-0 rounded-xs bg-surface-2 px-1.5 py-px text-micro text-ink-3">{formName(item.form)}</span>
      <a href={toHash({ name: "onsiteEdit", id: item.id })} className="relative hit-area flex min-w-0 flex-1 text-ui text-ink no-underline hover:underline" title={item.name} data-user-content>
        <span className="min-w-0 truncate">{item.name}</span>
      </a>
      {audience && (
        <span className="max-w-[40%] shrink truncate rounded-full bg-accent-soft px-2 py-px text-caption text-ink" title={c.audience.label} data-user-content>
          {c.audience.label}
        </span>
      )}
      <StatusDot item={item} />
    </li>
  );
}

/** 本体人群对象抽屉里的一节：对这个人群做站内触达 + 投给它的站内触达 */
export function OnsiteSegmentSection({ oid, name, sid }: { oid: string; name: string; sid: string | null }) {
  const profiles = useOnsiteProfiles();
  const [items, setItems] = useState<OnsiteListItem[] | null>(null);
  const [open, setOpen] = useState(false);
  const [personas, setPersonas] = useState<OnsitePersonaOption[]>([]);
  useEffect(() => {
    let live = true;
    listOnsite({ segment: oid }).then((r) => live && setItems(r.items), () => live && setItems([]));
    onsitePersonaOptions("").then((r) => live && setPersonas(r.items.filter((p) => p.linked?.segment.oid === oid)), () => undefined);
    return () => void (live = false);
  }, [oid]);
  if (!profiles?.items.length) return null;
  const canCreate = profiles.canCreate;
  const profileId = profiles.items.find((p) => p.sid === sid)?.id ?? null;
  return (
    <section className="flex flex-col gap-2" data-onsite-segment-section>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="m-0 min-w-0 flex-1 text-ui font-semibold text-ink">{items ? t("站内触达 · {n} 条", { n: items.length }) : t("kind::站内触达")}</h3>
        {canCreate && (
          <Button size="sm" onClick={() => setOpen(true)} data-onsite-segment-new>
            <Megaphone />
            {t("对这个人群做站内触达")}
          </Button>
        )}
      </div>
      {personas.length > 0 && (
        <p className="m-0 text-caption text-ink-2" data-onsite-segment-personas>
          <span className="text-ink-3">{t("关联画像：")}</span>
          <span data-user-content>{personas.map((p) => t("{persona}（企划 {plan}）", { persona: p.persona, plan: p.planName })).join(t("onsite-list::、"))}</span>
        </p>
      )}
      {items === null ? (
        <Skeleton className="h-8" />
      ) : items.length ? (
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
          {items.map((i) => (
            <OnsiteLine key={i.id} item={i} />
          ))}
        </ul>
      ) : (
        <p className="m-0 text-caption text-ink-3">{t("还没有对这群人说过话。用弹窗或悬浮条，在他们来的页面上提醒一句。")}</p>
      )}
      <NewOnsiteDialog open={open} onClose={() => setOpen(false)} from={{ from: "segment", segment: { oid, name, profileId }, pageId: items?.find((i) => i.pages.length)?.pages[0]?.id ?? null }} />
    </section>
  );
}

/** 企划画像卡右上的「⋯」：给这个画像 / 给所有画像做站内触达 */
export function OnsitePersonaMenu({ planId, persona, all }: { planId: string; persona: string; all: string[] }) {
  const profiles = useOnsiteProfiles();
  const [from, setFrom] = useState<OnsiteTouchpoint | null>(null);
  if (!profiles?.items.length || !profiles.canCreate) return null;
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="sm" className="ml-auto h-6 px-2 text-caption text-ink-3" aria-label={t("给画像「{name}」做站内触达", { name: persona })} data-onsite-persona-menu>
            <Megaphone />
            {t("kind::站内触达")}
            <ChevronDown className="size-3" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-56">
          <DropdownMenuItem onSelect={() => setFrom({ from: "persona", planId, persona })} data-onsite-persona-one>
            <Megaphone />
            {t("给这个画像做站内触达")}
          </DropdownMenuItem>
          {all.length > 1 && (
            <DropdownMenuItem onSelect={() => setFrom({ from: "personas", planId, personas: all })} data-onsite-persona-all>
              <Megaphone />
              <span className="min-w-0 flex-1">{t("给所有画像做站内触达")}</span>
              <span className="text-caption text-ink-3 tabular-nums">{t("{n} 条", { n: all.length })}</span>
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <NewOnsiteDialog open={!!from} onClose={() => setFrom(null)} from={from ?? { from: "library" }} />
    </>
  );
}

/**
 * 落地页「优化」页签里的「站内触达」：一句场景说明 + 右上「新建站内触达」（打开同一个新建对话框、预选这一页；档案、套餐不够时对话框里说）；
 * 下面按状态分组：投放中（含发布中、定时、更新中）、草稿、已停止（收起，点开看）。页面还没发到你的域名时草稿照样能做，投放要等接上 Ptengine。
 */
export function OnsitePageSection({
  record,
  canEdit,
  yieldPrimary,
}: {
  record: LandingPageRecord;
  canEdit: boolean;
  /** 页签顶部前提卡在时主按钮留给它：「新建」是次按钮。null = 页面接 Ptengine 的情况还没取到：按加载中（不先摆出主按钮再改成次按钮） */
  yieldPrimary: boolean | null;
}) {
  const profiles = useOnsiteProfiles();
  const [items, setItems] = useState<OnsiteListItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [more, setMore] = useState(false);
  // 工作空间还没有档案：新建对话框里「导入 Ptengine 档案…」就地导入；导入后对话框换一份（重新取档案）
  const [importPt, setImportPt] = useState(false);
  const [dialogKey, setDialogKey] = useState(0);
  const load = useCallback(() => {
    let live = true;
    setError(null);
    listOnsite({ pageId: record.id }).then(
      (r) => live && setItems(r.items),
      (e: Error) => live && setError(e.message),
    );
    return () => void (live = false);
  }, [record.id]);
  useEffect(() => load(), [load, record.publishedVersion]);
  const waiting = yieldPrimary === null;
  const can = canEdit && !!profiles?.canCreate && !waiting;
  const onDomain = !!record.domain && !!record.publishedVersion;
  const list = items ?? [];
  const live = list.filter((i) => i.status !== "draft" && i.status !== "stopped");
  const drafts = list.filter((i) => i.status === "draft");
  const stopped = list.filter((i) => i.status === "stopped");
  const group = (label: string, rows: OnsiteListItem[], key: string) =>
    rows.length > 0 && (
      <div className="flex min-w-0 flex-col gap-1.5" data-lp-onsite-group={key}>
        <h4 className="m-0 text-caption font-medium text-ink-3">{t("{label} · {n}", { label, n: rows.length })}</h4>
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
          {rows.map((i) => (
            <OnsiteLine key={i.id} item={i} audience />
          ))}
        </ul>
      </div>
    );
  return (
    <Section
      id="lp-onsite"
      title={t("kind::站内触达")}
      description={t("对不同的人说不同的话：比如回访没领取的人，离开时提醒一下。")}
      actions={
        can && (
          <Button size="sm" variant={yieldPrimary ? "secondary" : "primary"} onClick={() => setOpen(true)} data-lp-onsite-new>
            <Plus />
            {t("新建站内触达")}
          </Button>
        )
      }
    >
      <div className="flex min-w-0 flex-col gap-2.5" data-lp-onsite={error && !items ? "error" : items === null || profiles === null || waiting ? "loading" : items.length ? "some" : "none"}>
        {error && !items ? (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-caption text-err-fg">
            <span className="min-w-0 flex-1">{t("站内触达没取到：{error}", { error })}</span>
            <Button size="sm" variant="secondary" onClick={() => void load()}>
              {t("重试")}
            </Button>
          </div>
        ) : items === null || profiles === null || waiting ? (
          <Skeleton className="h-12" />
        ) : (
          <>
            {!items.length && (
              <p className="m-0 text-caption text-ink-2" data-lp-onsite-empty>
                {t("这页上还没有站内触达。")}
              </p>
            )}
            {group(t("onsite-status::投放中"), live, "live")}
            {group(t("onsite-status::草稿"), drafts, "draft")}
            {stopped.length > 0 && (
              <>
                <Button variant="link" size="sm" className="h-auto self-start p-0" aria-expanded={more} onClick={() => setMore((v) => !v)} data-lp-onsite-more>
                  {more ? t("收起已停止的") : t("另有 {n} 条已停止的", { n: stopped.length })}
                </Button>
                {more && group(t("onsite-status::已停止"), stopped, "stopped")}
              </>
            )}
            {!onDomain && !live.length && <p className="m-0 text-caption text-ink-3">{t("草稿可以先做，接上 Ptengine 后才能投放。")}</p>}
            {!canEdit && <p className="m-0 text-caption text-ink-3">{t("新建站内触达要这个页面的编辑权限。")}</p>}
          </>
        )}
      </div>
      <NewOnsiteDialog key={dialogKey} open={open} onClose={() => setOpen(false)} from={{ from: "page", pageId: record.id }} onImportProfile={() => setImportPt(true)} />
      <PtengineLoginDialog
        open={importPt}
        mode={{ kind: "import", parentId: null }}
        onClose={() => setImportPt(false)}
        onDone={(r) => {
          if (!r?.imported.length) return;
          cache = null;
          setDialogKey((k) => k + 1);
        }}
      />
    </Section>
  );
}

/** 档案详情的一行：这个档案的站内触达（投放中 · 草稿 · 已停止），在资产库查看 */
export function OnsiteProfileLine({ profileId, canCreate }: { profileId: string; canCreate: boolean }) {
  const [items, setItems] = useState<OnsiteListItem[] | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let live = true;
    listOnsite({ profileId }).then((r) => live && setItems(r.items), () => live && setItems([]));
    return () => void (live = false);
  }, [profileId]);
  const c = countByState(items ?? []);
  const parts = [c.live ? t("投放中 {n}", { n: c.live }) : null, c.draft ? t("草稿 {n}", { n: c.draft }) : null, c.stopped ? t("已停止 {n}", { n: c.stopped }) : null].filter(Boolean);
  return (
    <section className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-border-soft bg-surface px-4 py-3" data-pt-onsite>
      <h2 className="m-0 text-ui font-medium text-ink">{t("这个档案的站内触达")}</h2>
      {items === null ? <Skeleton className="h-4 w-24" /> : <span className="text-caption text-ink-3 tabular-nums">{parts.length ? parts.join(" · ") : t("还没有")}</span>}
      <span className="ml-auto flex items-center gap-2">
        {items && items.length > 0 && (
          <Button variant="link" size="sm" className="h-auto p-0" onClick={() => go({ name: "assets", kind: "onsite_message", profile: profileId })} data-pt-onsite-view>
            {t("在资产库查看")}
          </Button>
        )}
        {items && !items.length && canCreate && (
          <Button variant="secondary" size="sm" onClick={() => setOpen(true)} data-pt-onsite-new>
            <Plus />
            {t("新建站内触达")}
          </Button>
        )}
      </span>
      <NewOnsiteDialog open={open} onClose={() => setOpen(false)} from={{ from: "profile", profileId }} />
    </section>
  );
}
