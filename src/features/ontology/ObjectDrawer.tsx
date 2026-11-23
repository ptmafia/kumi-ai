import { useCallback, useEffect, useMemo, useState } from "react";
import { Link2, Network, Pencil, Plus, ShieldAlert, Trash2, Unlink, X } from "lucide-react";
import { parseHash } from "@/app/routes";
import { go } from "@/app/useRoute";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Drawer } from "@/components/Drawer";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Cell } from "@/features/assets/TableParts";
import { formatFullTime, formatListTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import { PLATFORM_LABELS } from "../../../shared/ontology/labels.ts";
import type { OntologyDef, Platform } from "../../../shared/ontology/types.ts";
import { deleteLink, deleteObject, getObject, liveQuery, objectRelated, objectVersions, objectViolations, setObjectOwner } from "./api";
import { Combobox } from "@/components/Combobox";
import { memberOptions } from "@/components/MemberPicker";
import { ownerFromPeer } from "../../../shared/ontology/readable.ts";
import { LinkPicker } from "./LinkPicker";
import { loadAliases, removeAlias, type AliasView } from "./driftApi";
import { SEVERITY_LABEL } from "./model";
import { problemOf, type Problem } from "./metricsModel";
import { ObjectForm } from "./ObjectForm";
import { COUNT_OBJ, VERSION_OP_LABEL, columnsOf, manualLinksFor, objectTitle, versionLine, type BrowseType, type ManualLink, type VersionLine } from "./objectsModel";
import { TechDetails, UserText } from "./parts";
import { msg } from "../../../shared/i18n/index.ts";
import { ProblemNote } from "./ProblemNote";
import { OnsiteSegmentSection } from "@/features/onsite/Touchpoints";

/** Ptengine 数据包里的「人群」类型（server/ontology/packs/ptengine.ts AUDIENCE_TYPE） */
const AUDIENCE_SEGMENT_TYPE = "audience_segment";
/** 人群对象里给机器用的编号（档案 sid、分群编号）：收进「技术细节」 */
const AUDIENCE_TECH = ["site", "segment_id"];
import type { ObjectRow, ObjectViolation, OntologyDetail, Person, RelatedGroup } from "./types";

/**
 * 对象抽屉（设计 §5.1 第 7 条，计划 M1-10）：属性（个人信息已打码）、出处（团队维护：谁、什么时候、第几版；实时：来源、外部 ID、取到的时间）、
 * 关系（按关系分组，点了打开那个对象；手动关联能添加、解除）、版本历史、违反。团队维护的能编辑（带版本号）和删除（先确认）。
 */
export function ObjectDrawer({
  detail,
  core,
  people,
  bt,
  oid,
  row: given,
  fetchedAt,
  canWrite,
  scenario,
  onClose,
  onOpen,
  onChanged,
  me = "",
}: {
  detail: OntologyDetail;
  core: OntologyDef | null;
  people: Person[];
  bt: BrowseType;
  oid: string;
  /** 表格里已经有的这一行（实时数据只能从表格里拿；团队维护的总是重新读一次） */
  row: ObjectRow | null;
  fetchedAt?: number;
  canWrite: boolean;
  scenario: string | null;
  onClose: () => void;
  onOpen: (type: string, oid: string) => void;
  onChanged: () => void;
  /** 当前用户（负责人：成员能认领没人负责的、改自己负责的） */
  me?: string;
}) {
  const ty = bt.type;
  const isNative = ty.origin === "native";
  const isAudience = bt.name.split(".").pop() === AUDIENCE_SEGMENT_TYPE;
  const columns = useMemo(() => columnsOf(ty, bt.extension), [ty, bt.extension]);
  const [row, setRow] = useState<ObjectRow | null>(isNative ? null : given);
  const [liveAt, setLiveAt] = useState(fetchedAt);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [related, setRelated] = useState<RelatedGroup[] | null>(null);
  const [relatedError, setRelatedError] = useState("");
  const [versions, setVersions] = useState<VersionLine[] | null>(null);
  const [violations, setViolations] = useState<ObjectViolation[] | null>(null);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [unlinking, setUnlinking] = useState<{
    id: string;
    title: string;
  } | null>(null);
  const [picking, setPicking] = useState<ManualLink | null>(null);
  const users = useMemo(() => Object.fromEntries(people.map((p) => [p.id, p.name || p.email])), [people]);
  /** 负责人跟着谁（「跟着所属营销活动」里的类型名） */
  const ownerPeer = useMemo(() => {
    const def = detail.data.published ?? detail.data.draft;
    const r = ownerFromPeer({ name: bt.name.includes(".") ? bt.name.slice(bt.name.indexOf(".") + 1) : bt.name, owner: ty.owner }, { def, core: detail.data.layer === "core" ? null : core });
    return r?.peer?.title || "";
  }, [detail.data, core, bt.name, ty.owner]);
  const nameOf = (id: string) => (id === "system" ? t("系统") : (people.find((p) => p.id === id)?.name ?? ""));
  const typeTitle = useCallback(
    (name: string) => detail.data.draft.types.find((x) => x.name === name || `${detail.data.slug}.${x.name}` === name)?.title || core?.types.find((x) => x.name === name)?.title || name,
    [detail.data.draft, detail.data.slug, core],
  );
  const links = useMemo(
    () =>
      manualLinksFor({
        layer: detail.data.layer,
        slug: detail.data.slug,
        def: detail.data.published ?? detail.data.draft,
        core,
        type: bt.name,
        typeTitle,
      }),
    [detail.data, core, bt.name, typeTitle],
  );

  const loadRow = useCallback(async () => {
    setProblem(null);
    try {
      if (isNative) setRow(await getObject(bt.name, oid, scenario));
      else if (!given) {
        // 从别处（关系、地址）点进来的实时对象：按 _oid 实时取一次
        const r = await liveQuery(bt.name, {
          where: { _oid: oid },
          limit: 1000,
        });
        setLiveAt(r.fetchedAt);
        if (r.rows[0]) setRow(r.rows[0]);
        else
          setProblem({
            message: t("在来源里没找到这个对象：可能已被删除，或者不在这次实时查询的范围里。"),
          });
      }
    } catch (e) {
      setProblem(problemOf(e as never));
    }
  }, [isNative, bt.name, oid, scenario, given]);
  const loadRelated = useCallback(() => {
    setRelatedError("");
    objectRelated(bt.name, oid).then(
      (r) => setRelated(r.groups),
      (e) => setRelatedError((e as Error).message),
    );
  }, [bt.name, oid]);
  useEffect(() => {
    void loadRow();
    loadRelated();
    if (isNative) {
      objectVersions(bt.name, oid).then(
        (r) => setVersions(r.versions.map((v) => versionLine(v, columns))),
        () => setVersions([]),
      );
      objectViolations(bt.name, oid).then(
        (r) => setViolations(r.violations),
        () => setViolations([]),
      );
    }
  }, [loadRow, loadRelated, isNative, bt.name, oid, columns]);

  const title = row ? objectTitle(ty, row) : "";
  /** 数据视图：关系页签从这个对象出发（关联的对象与关键指标） */
  const viewOnMap = () => {
    const cur = parseHash(window.location.hash);
    if (cur.name === "ontologyScene") go({ name: "ontologyScene", id: cur.id, tab: "links", type: bt.name, oid });
    else go({ name: "ontologyCore", tab: "links", type: bt.name, oid });
  };
  const platform = row?._platform ? PLATFORM_LABELS[row._platform as Platform] || String(row._platform) : "";

  return (
    <>
      <Drawer
        open
        onClose={onClose}
        width={560}
        eyebrow={<span data-user-content>{bt.title}</span>}
        title={row ? <span data-user-content>{title || "—"}</span> : problem ? t("打不开这个对象") : t("正在加载…")}
        description={
          row
            ? isNative
              ? t("团队维护 · v{version} · {user} 更新于 {time}", {
                  version: row._version ?? 1,
                  user: nameOf(row._updatedBy ?? "") || t("系统"),
                  time: formatFullTime(row._updatedAt ?? 0),
                })
              : t("实时 · 来自 {source}", {
                  source: platform || String(row._source ?? ""),
                })
            : undefined
        }
        footerStart={
          row ? (
            <>
              <Button variant="ghost" onClick={viewOnMap} data-ontology-view-on-map>
                <Network />
                {t("在图上查看")}
              </Button>
              {canWrite && (
                <Button variant="ghost" className="text-err-fg" onClick={() => setDeleting(true)} data-ontology-object-delete>
                  <Trash2 />
                  {t("删除")}
                </Button>
              )}
            </>
          ) : undefined
        }
        footer={
          <>
            <Button variant="secondary" onClick={onClose}>
              {t("关闭")}
            </Button>
            {canWrite && row && (
              <Button onClick={() => setEditing(true)} data-ontology-object-edit>
                <Pencil />
                {t("编辑")}
              </Button>
            )}
          </>
        }
      >
        <div data-ontology-object-drawer={oid} className="flex flex-col gap-6">
          {problem && <ProblemNote tone="error" problems={[problem]} def={detail.data.draft} core={core} onRetry={() => void loadRow()} />}
          {!row && !problem && <Skeleton className="h-40" />}
          {row && (
            <>
              {/* 属性 */}
              <section className="flex flex-col gap-2">
                <h3 className="m-0 text-ui font-semibold text-ink">{t("属性")}</h3>
                <dl className="m-0 grid grid-cols-[minmax(6rem,max-content)_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-ui">
                  {ty.owner && <OwnerRow bt={bt} row={row} people={people} me={me} canEdit={detail.canEdit} peerTitle={ownerPeer} onChanged={(r) => { setRow(r); onChanged(); }} />}
                  <AliasRow oid={oid} />
                  {columns.filter((c) => !(ty.owner?.property && c.name === ty.owner.property) && !(isAudience && AUDIENCE_TECH.includes(c.name))).map((c) => (
                    <div key={c.name} className="contents">
                      <dt data-user-content className="text-ink-3">
                        {isAudience && c.name === "site_name" ? t("档案") : c.title}
                      </dt>
                      <dd data-user-content className="m-0 min-w-0 break-words text-ink">
                        <Cell col={c} value={row[c.name]} users={users} />
                      </dd>
                    </div>
                  ))}
                </dl>
                {ty.properties.some((p) => p.pii === "contact" || p.pii === "personal") && <p className="m-0 text-caption text-ink-3">{t("联系方式和个人信息已打码。")}</p>}
              </section>

              {/* 人群对象（Ptengine 分群）：对这个人群做站内触达 + 投给它的站内触达（计划 2026-11-22-ptengine-native Task 30） */}
              {isAudience && <OnsiteSegmentSection oid={oid} name={title} sid={typeof row.site === "string" ? row.site : null} />}

              {/* 出处 */}
              <section className="flex flex-col gap-2">
                <h3 className="m-0 text-ui font-semibold text-ink">{t("出处")}</h3>
                <dl className="m-0 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-ui">
                  {isNative ? (
                    <>
                      <dt className="text-ink-3">{t("来源")}</dt>
                      <dd className="m-0">{t("团队在 Kumi 里维护")}</dd>
                      <dt className="text-ink-3">{t("创建")}</dt>
                      <dd className="m-0">{[nameOf(row._createdBy ?? ""), formatFullTime(row._createdAt ?? 0)].filter(Boolean).join(" · ")}</dd>
                      <dt className="text-ink-3">{t("版本")}</dt>
                      <dd className="m-0 font-mono">v{row._version ?? 1}</dd>
                    </>
                  ) : (
                    <>
                      <dt className="text-ink-3">{t("来源")}</dt>
                      <dd className="m-0">{t("实时 · 来自 {platform}", { platform: platform || String(row._source ?? "") })}</dd>
                      {liveAt && (
                        <>
                          <dt className="text-ink-3">{t("取到的时间")}</dt>
                          <dd className="m-0">{formatFullTime(liveAt)}</dd>
                        </>
                      )}
                    </>
                  )}
                </dl>
                <TechDetails
                  rows={[
                    ...(isAudience ? columns.filter((c) => AUDIENCE_TECH.includes(c.name)).map((c) => ({ label: c.title, value: String(row[c.name] ?? "") })) : []),
                    { label: t("来源里的编号"), value: isNative ? "" : String(row._key ?? "") },
                    { label: t("来源标识"), value: isNative ? "" : String(row._source ?? "") },
                    { label: t("对象 ID"), value: row._oid },
                  ]}
                />
              </section>
            </>
          )}

          {/* 关系 */}
          <section className="flex flex-col gap-2" data-ontology-object-related>
            <h3 className="m-0 text-ui font-semibold text-ink">{t("关系")}</h3>
            {relatedError ? (
              <p className="m-0 text-ui text-err-fg">{t("加载失败：{error}", { error: relatedError })}</p>
            ) : related === null ? (
              <Skeleton className="h-12" />
            ) : (
              <>
                {!related.length && !links.length && <p className="m-0 text-ui text-ink-3">{t("这个类型没有关系。")}</p>}
                {links
                  .map((l) => ({
                    l,
                    g: related.find((g) => g.link === l.link && g.dir === l.dir),
                  }))
                  .concat(related.filter((g) => !links.some((l) => l.link === g.link && l.dir === g.dir)).map((g) => ({ l: null as unknown as ManualLink, g })))
                  .map(({ l, g }) => {
                    const titleOf = l?.title ?? g?.title ?? "";
                    const peerTitle = l?.peerTitle ?? g?.peerTitle ?? "";
                    const items = g?.items ?? [];
                    return (
                      <div
                        key={(l?.link ?? g!.link) + (l?.dir ?? g!.dir)}
                        className="flex flex-col gap-1.5 rounded-lg border border-border-soft px-3 py-2.5"
                        data-ontology-relation={l?.link ?? g!.link}
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="min-w-0 flex-1 text-ui font-medium text-ink" data-user-content>
                            {COUNT_OBJ.linked(items.length, titleOf, peerTitle)}
                          </span>
                          {l && canWrite && (
                            <Button variant="ghost" size="sm" onClick={() => setPicking(l)} data-ontology-add-link={l.link}>
                              <Plus />
                              {t("添加关联")}
                            </Button>
                          )}
                        </div>
                        {g?.partial && <p className="m-0 text-caption text-ink-3">{t("有些对端是实时数据，这次没取到名字，先显示 ID。")}</p>}
                        {items.length > 0 ? (
                          <ul className="m-0 flex list-none flex-col p-0">
                            {items.map((it) => (
                              <li key={it.linkId} className="flex min-w-0 items-center gap-1">
                                <Button variant="link" size="sm" className="h-auto min-w-0 justify-start truncate p-0" onClick={() => onOpen(g!.peerType, it.oid)}>
                                  <Link2 className="size-3.5" />
                                  <span data-user-content className="truncate">
                                    {it.found ? it.title : it.oid}
                                  </span>
                                </Button>
                                {canWrite && g!.manual && (
                                  <Button
                                    variant="ghost"
                                    size="icon-sm"
                                    className="ml-auto shrink-0"
                                    aria-label={t("解除关联")}
                                    title={t("解除关联")}
                                    onClick={() =>
                                      setUnlinking({
                                        id: it.linkId,
                                        title: it.found ? it.title : it.oid,
                                      })
                                    }
                                  >
                                    <Unlink />
                                  </Button>
                                )}
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p className="m-0 text-caption text-ink-3">
                            {canWrite && l ? <UserText source={msg("还没有关联。用「添加关联」把{peer}连进来。")} params={{ peer: peerTitle }} /> : t("还没有关联。")}
                          </p>
                        )}
                      </div>
                    );
                  })}
              </>
            )}
          </section>

          {isNative && (
            <>
              {/* 违反 */}
              <section className="flex flex-col gap-2">
                <h3 className="m-0 text-ui font-semibold text-ink">{t("违反")}</h3>
                {violations === null ? null : !violations.length ? (
                  <p className="m-0 text-ui text-ink-3">{t("没有违反验证规则。")}</p>
                ) : (
                  <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
                    {violations.map((v) => (
                      <li key={v.constraint} className="flex flex-wrap items-center gap-2 text-ui">
                        <ShieldAlert className="size-4 shrink-0 text-warn-fg" aria-hidden />
                        <span data-user-content className="min-w-0 text-ink">
                          {v.message}
                        </span>
                        <StatusPill tone={v.severity === "error" ? "err" : "warn"} icon={null}>
                          {SEVERITY_LABEL[v.severity]}
                        </StatusPill>
                        <span className="text-caption text-ink-3">
                          {t("发现于 {time}", {
                            time: formatListTime(v.firstSeenAt),
                          })}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              {/* 版本历史 */}
              <section className="flex flex-col gap-2">
                <h3 className="m-0 text-ui font-semibold text-ink">{t("版本历史")}</h3>
                {versions === null ? null : !versions.length ? (
                  <p className="m-0 text-ui text-ink-3">{t("还没有记录。")}</p>
                ) : (
                  <ol className="m-0 flex list-none flex-col p-0">
                    {versions.map((v) => (
                      <li key={v.version} className="flex flex-col gap-0.5 border-b border-divider py-2 last:border-b-0">
                        <span className="flex flex-wrap items-center gap-x-2 text-ui">
                          <span className="font-mono font-semibold text-ink">v{v.version}</span>
                          <span className="text-ink-2">{VERSION_OP_LABEL[v.op]}</span>
                          <span className="text-caption text-ink-3">{[nameOf(v.by), formatListTime(v.at)].filter(Boolean).join(" · ")}</span>
                        </span>
                        {v.changes.length > 0 && (
                          <ul className="m-0 flex list-none flex-col p-0 text-caption text-ink-2">
                            {v.changes.map((c) => {
                              const col = columns.find((x) => x.name === c.name);
                              const show = (x: unknown) => (x === null || x === undefined || x === "" ? "—" : col ? <Cell col={col} value={x} users={{}} /> : String(x));
                              return (
                                <li key={c.name} data-user-content className="flex flex-wrap items-center gap-1">
                                  <span className="text-ink-3">{t("{name}：", { name: c.title })}</span>
                                  {show(c.before)} <span aria-hidden>→</span> {show(c.after)}
                                </li>
                              );
                            })}
                          </ul>
                        )}
                      </li>
                    ))}
                  </ol>
                )}
              </section>
            </>
          )}
        </div>
      </Drawer>
      {editing && row && (
        <ObjectForm
          bt={bt}
          people={people}
          row={row}
          scenario={scenario}
          onClose={() => setEditing(false)}
          onSaved={(o) => {
            setEditing(false);
            setRow(o);
            onChanged();
            objectVersions(bt.name, oid).then(
              (r) => setVersions(r.versions.map((v) => versionLine(v, columns))),
              () => {},
            );
            objectViolations(bt.name, oid).then(
              (r) => setViolations(r.violations),
              () => {},
            );
          }}
        />
      )}
      {picking && row && (
        <LinkPicker
          link={picking}
          self={{ oid, title }}
          linked={related?.find((g) => g.link === picking.link && g.dir === picking.dir)?.items.map((x) => x.oid) ?? []}
          def={detail.data.draft}
          core={core}
          onClose={() => setPicking(null)}
          onDone={() => {
            loadRelated();
            onChanged();
          }}
        />
      )}
      <ConfirmDialog
        open={deleting}
        onClose={() => setDeleting(false)}
        title={t("删除「{name}」？", { name: title })}
        description={t("它的关系一起解除。30 天内数据还在，之后彻底删除。")}
        confirmLabel={t("删除")}
        errorPrefix={t("删除失败：")}
        successMessage={t("已删除")}
        onConfirm={async () => {
          await deleteObject(bt.name, oid);
          onChanged();
          onClose();
        }}
      />
      <ConfirmDialog
        open={!!unlinking}
        onClose={() => setUnlinking(null)}
        title={t("解除和「{name}」的关联？", { name: unlinking?.title ?? "" })}
        description={t("只解除这条关系，两边的对象都还在。")}
        confirmLabel={t("解除关联")}
        errorPrefix={t("解除失败：")}
        onConfirm={async () => {
          await deleteLink(unlinking!.id);
          toast.success(t("已解除关联"));
          loadRelated();
          onChanged();
        }}
      />
    </>
  );
}

/**
 * 负责人一行（P1 N2）：名字（离开的成员标「（已离开）」）+ 从哪来（跟着所属营销活动 / 按规则 / 手动指定）；
 * 编辑者、负责人本人、没人负责时的任何成员（认领给自己）能点「更改」选成员；手动指定过的可以「恢复默认」。服务端按同样的规则再判一次。
 */
function OwnerRow({ bt, row, people, me, canEdit, peerTitle, onChanged }: { bt: BrowseType; row: ObjectRow; people: Person[]; me: string; canEdit: boolean; peerTitle: string; onChanged: (r: ObjectRow) => void }) {
  const owner = typeof row.owner === "string" ? row.owner : null;
  const via = row._ownerVia ?? null;
  const [busy, setBusy] = useState(false);
  const person = owner ? people.find((p) => p.id === owner) : undefined;
  const name = owner ? (person ? person.name || person.email : t("{name}（已离开）", { name: row._ownerName || owner })) : null;
  const mayChange = canEdit || owner === me || (owner === null && !!me);
  /** 成员（非编辑者）认领时只能选自己 */
  const choices = canEdit || owner === me ? people : people.filter((p) => p.id === me);
  const viaText =
    via === "from" ? (peerTitle ? t("跟着所属{peer}", { peer: peerTitle }) : t("跟着所属的对象")) : via === "rule" ? t("按负责人规则") : via === "manual" ? t("手动指定") : via === "name" ? t("按「{prop}」对应成员", { prop: bt.type.properties.find((p) => p.name === bt.type.owner?.byName)?.title || bt.type.owner?.byName || "" }) : null;
  const change = async (userId: string | null) => {
    setBusy(true);
    try {
      const r = await setObjectOwner(bt.name, row._oid, userId);
      onChanged({ ...row, owner: r.userId, _ownerVia: r.via, _ownerName: r.name ?? undefined, _ownerLeft: r.left || undefined, ...(bt.type.owner?.property && bt.type.origin === "native" ? { [bt.type.owner.property]: r.userId } : {}) });
      toast.success(userId ? t("负责人改成了 {name}", { name: r.name ?? userId }) : t("已恢复默认的负责人"));
    } catch (e) {
      toast.error(t("没改成：{error}", { error: (e as Error).message }));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="contents" data-ontology-owner-row>
      <dt className="text-ink-3">{t("负责人")}</dt>
      <dd className="m-0 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-ink">
        {name ? (
          <span className="flex min-w-0 items-center gap-1.5">
            <span aria-hidden className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-selected text-micro font-medium text-ink-2">
              {name.slice(0, 1)}
            </span>
            <span data-user-content className="min-w-0 break-words">
              {name}
            </span>
          </span>
        ) : (
          <span className="text-ink-3">{t("还没有负责人")}</span>
        )}
        {viaText && <span className="text-caption text-ink-3">· {viaText}</span>}
        {mayChange && (
          <Combobox
            options={memberOptions(choices)}
            value={owner ?? ""}
            onChange={(v) => void change(v)}
            label={t("选择负责人")}
            disabled={busy}
            footer={
              via === "manual" && (canEdit || owner === me) ? (
                <Button variant="ghost" size="sm" onClick={() => void change(null)}>
                  {t("恢复默认（不再手动指定）")}
                </Button>
              ) : undefined
            }
            trigger={
              <Button variant="link" size="sm" className="h-auto p-0" disabled={busy} data-ontology-owner-change>
                {owner === null && !canEdit ? t("认领") : t("更改")}
              </Button>
            }
          />
        )}
      </dd>
    </div>
  );
}

/**
 * 同义词（P1 E1）：对象的别名（改进建议自动加的、或以后人加的）。没有别名时整行不出现；能编辑那个本体的人点 × 删掉
 * （自动加的删掉后 30 天内不再自动加）。
 */
function AliasRow({ oid }: { oid: string }) {
  const [aliases, setAliases] = useState<AliasView[]>([]);
  const load = useCallback(() => {
    loadAliases(oid).then(
      (r) => setAliases(r.aliases),
      () => setAliases([]),
    );
  }, [oid]);
  useEffect(load, [load]);
  if (!aliases.length) return null;
  const remove = async (a: AliasView) => {
    try {
      await removeAlias(a.id);
      toast.success(t("已从「同义词」里删掉「{alias}」", { alias: a.alias }));
      load();
    } catch (e) {
      toast.error(t("没能删掉：{error}", { error: (e as Error).message }));
    }
  };
  return (
    <div className="contents" data-ontology-object-aliases>
      <dt className="text-ink-3">{t("同义词")}</dt>
      <dd className="m-0 flex min-w-0 flex-wrap items-center gap-1.5 text-ink">
        {aliases.map((a) => (
          <span key={a.id} className="inline-flex items-center gap-0.5 rounded-md bg-surface-2 px-1.5 py-0.5">
            <span data-user-content className="break-words">
              {a.alias}
            </span>
            {a.canRemove && (
              <button type="button" className="relative hit-area rounded-xs p-0.5 text-ink-3 outline-none hover:text-ink focus-visible:shadow-focus" aria-label={t("删掉同义词「{alias}」", { alias: a.alias })} onClick={() => void remove(a)} data-ontology-alias-remove>
                <X aria-hidden className="size-3.5" />
              </button>
            )}
          </span>
        ))}
      </dd>
    </div>
  );
}
