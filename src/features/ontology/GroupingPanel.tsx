import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Eye, FolderTree, Plus } from "lucide-react";
import { Field } from "@/components/Field";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { useDialogGuard } from "@/components/useDialogGuard";
import { t } from "@/lib/i18n";
import { msg } from "../../../shared/i18n/index.ts";
import type { BuildNote } from "../../../shared/ontology/build/profile.ts";
import { groupableLinks, groupingRuleSentence, ruleMatchProblem } from "../../../shared/ontology/grouping.ts";
import type { GroupingRuleDef, ObjectTypeDef, OntologyDef } from "../../../shared/ontology/types.ts";
import { queryObjects } from "./api";
import { confirmGrouping, previewGrouping, type GroupingPreview, type RuleInput } from "./driftApi";
import { ManageRow, Say } from "./parts";
import { notePhrase } from "./driftModel";
import type { ObjectRow, OntologyDetail } from "./types";

const titleOfRow = (ty: ObjectTypeDef, r: ObjectRow) => {
  const v = r[ty.titleProperty];
  return typeof v === "string" && v.trim() ? v : r._key;
};

/** 规则写成句子（目标对象的标题按 key 查，查不到写 key） */
function ruleText(def: OntologyDef, r: GroupingRuleDef, targetTitle: (key: string) => string): BuildNote {
  const ends = groupableLinks(def).find((g) => g.link.name === r.link && g.target.name === r.target.type);
  const member = ends?.member;
  const prop = member?.properties.find((p) => p.name === r.match.property)?.title ?? r.match.property;
  return groupingRuleSentence(r, { member: member?.title ?? "", prop, target: ends?.target.title ?? r.target.type, targetName: targetTitle(r.target.key) });
}

/**
 * 概览「分组规则」（计划 M2-7）：例如「名称以 2611_ 开头的广告活动 → 归入营销活动『双 11』」。
 * 规则写成句子；新建时先预览命中哪些，勾选后确认才生效（关联勾选的，规则写进草稿，发布后新活动自动归进来）。
 * 只在公共本体里有「团队维护的类型 ← 来自平台的类型」这种手动关联时出现。
 */
export function GroupingSection({ detail, onChanged, open, onOpenChange }: { detail: OntologyDetail; onChanged: () => void; open: boolean; onOpenChange: (v: boolean) => void }) {
  const def = detail.data.published ?? detail.data.draft;
  const group = groupableLinks(def)[0];
  const [targets, setTargets] = useState<ObjectRow[] | null>(null);
  /** 展开细节：有还没发布的规则时默认展开 */
  const [expanded, setExpanded] = useState<boolean | null>(null);
  useEffect(() => {
    if (!group) return;
    queryObjects(group.target.name, { limit: 200 }).then((r) => setTargets(r.rows), () => setTargets([]));
  }, [group?.target.name, detail.data.v]);
  if (!group) return null;
  const published = detail.data.published?.groupingRules ?? [];
  const drafts = (detail.data.draft.groupingRules ?? []).filter((r) => !published.some((p) => p.name === r.name && JSON.stringify(p) === JSON.stringify(r)));
  const titleOf = (key: string) => {
    const row = targets?.find((r) => r._key === key);
    return row ? titleOfRow(group.target, row) : key;
  };
  const count = published.length + drafts.length;
  return (
    <>
    <ManageRow
      title={t("分组规则")}
      status={!count ? t("还没有规则") : drafts.length ? t("{n} 条规则，{d} 条还没发布", { n: count, d: drafts.length }) : t("{n} 条规则", { n: count })}
      tone={drafts.length ? "warn" : "neutral"}
      open={expanded ?? drafts.length > 0}
      onOpenChange={setExpanded}
      data-ontology-grouping
      actions={
        detail.canEdit ? (
          <Button variant="secondary" size="sm" onClick={() => onOpenChange(true)} data-ontology-grouping-new>
            <Plus />
            {t("新建分组规则")}
          </Button>
        ) : undefined
      }
    >
      <p className="m-0 text-caption text-ink-3">
        <Say p={{ source: msg("按名称把{member}归进{target}。新规则先预览命中哪些，确认后才关联；发布后，新出现的{member}会在检查变化时自动归进来。"), params: { member: group.member.title, target: group.target.title } }} />
      </p>
      {!published.length && !drafts.length ? (
        <p className="m-0 text-ui text-ink-3">
          <Say p={{ source: msg("还没有分组规则。例如：名称以同一个前缀开头的{member}，都归进同一个{target}。"), params: { member: group.member.title, target: group.target.title } }} />
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
          {published.map((r) => (
            <li key={r.name} className="flex items-start gap-2 text-ui text-ink-2" data-ontology-grouping-rule>
              <FolderTree aria-hidden className="mt-0.5 size-4 shrink-0 text-ink-3" />
              <Say p={notePhrase(ruleText(def, r, titleOf))} />
            </li>
          ))}
          {drafts.map((r) => (
            <li key={r.name} className="flex items-start gap-2 text-ui text-ink-2" data-ontology-grouping-rule="draft">
              <FolderTree aria-hidden className="mt-0.5 size-4 shrink-0 text-ink-3" />
              <span>
                <Say p={notePhrase(ruleText(detail.data.draft, r, titleOf))} />
                <span className="text-caption text-warn-fg"> · {t("未发布")}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </ManageRow>
    {open && <GroupingRuleDialog def={def} member={group.member} target={group.target} targets={targets ?? []} onClose={() => onOpenChange(false)} onDone={onChanged} />}
    </>
  );
}

function GroupingRuleDialog({ def, member, target, targets, onClose, onDone }: { def: OntologyDef; member: ObjectTypeDef; target: ObjectTypeDef; targets: ObjectRow[]; onClose: () => void; onDone: () => void }) {
  const textProps = member.properties.filter((p) => !p.retired && (p.type === "text" || p.type === "long_text" || p.type === "single_select"));
  const [targetKey, setTargetKey] = useState(targets[0]?._key ?? "");
  const [prop, setProp] = useState(textProps.some((p) => p.name === member.titleProperty) ? member.titleProperty : (textProps[0]?.name ?? ""));
  const [mode, setMode] = useState<"prefix" | "regex">("prefix");
  const [value, setValue] = useState("");
  const [preview, setPreview] = useState<GroupingPreview | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<"preview" | "confirm" | null>(null);
  const [error, setError] = useState("");
  const guard = useDialogGuard({ busy: busy === "confirm", dirty: !!value.trim(), onClose });
  const rule: RuleInput = { target: { type: target.name, key: targetKey }, match: { property: prop, ...(mode === "prefix" ? { prefix: value } : { regex: value }) } };
  const problem = value.trim() ? ruleMatchProblem(rule.match) : null;
  const targetTitle = (key: string) => {
    const row = targets.find((r) => r._key === key);
    return row ? titleOfRow(target, row) : key;
  };
  const sentence = useMemo(
    () => (value.trim() && targetKey ? notePhrase(groupingRuleSentence({ match: rule.match as GroupingRuleDef["match"] }, { member: member.title, prop: member.properties.find((p) => p.name === prop)?.title ?? prop, target: target.title, targetName: targetTitle(targetKey) })) : null),
    [value, targetKey, prop, mode],
  );
  // 改了条件，旧的预览作废
  useEffect(() => setPreview(null), [value, targetKey, prop, mode]);

  const runPreview = async () => {
    setBusy("preview");
    setError("");
    try {
      const p = await previewGrouping(rule);
      setPreview(p);
      setPicked(new Set(p.matches.map((m) => m.oid)));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const confirm = async () => {
    setBusy("confirm");
    setError("");
    try {
      const r = await confirmGrouping(rule, [...picked]);
      toast.success(r.ruleSaved ? t("已关联 {n} 个；规则发布后，新出现的也会自动归进来", { n: r.linked }) : t("已关联 {n} 个", { n: r.linked }));
      if (r.failed.length) toast.warning(t("{n} 个没关联上：{reason}", { n: r.failed.length, reason: r.failed[0].reason ? t(r.failed[0].reason) : "" }));
      onDone();
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog open onOpenChange={guard.onOpenChange}>
      {guard.dialog}
      <DialogContent size="md" data-ontology-grouping-dialog>
        <DialogHeader>
          <DialogTitle>{t("新建分组规则")}</DialogTitle>
          <DialogDescription>
            <Say p={{ source: msg("按名称把{member}归进{target}。先预览命中哪些，确认后才关联。"), params: { member: member.title, target: target.title } }} />
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          {!targets.length ? (
            <p className="m-0 text-ui text-ink-2">
              <Say p={{ source: msg("还没有{target}。先在「对象」页签里新建一个，例如「双 11」，再回来设规则。"), params: { target: target.title } }} />
            </p>
          ) : (
            <>
              <Field label={t("归入到")}>
                <Select value={targetKey} onValueChange={setTargetKey}>
                  <SelectTrigger aria-label={t("归入到")} data-ontology-grouping-target>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {targets.map((r) => (
                      <SelectItem key={r._key} value={r._key}>
                        <span data-user-content>{titleOfRow(target, r)}</span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <div className="flex flex-wrap items-end gap-2">
                <Field label={t("按哪一项判断")}>
                  <Select value={prop} onValueChange={setProp}>
                    <SelectTrigger className="w-40" aria-label={t("按哪一项判断")}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {textProps.map((p) => (
                        <SelectItem key={p.name} value={p.name}>
                          <span data-user-content>{p.title || p.name}</span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
                <Segmented
                  aria-label={t("怎么匹配")}
                  value={mode}
                  onChange={setMode}
                  options={[
                    { value: "prefix", label: t("开头是") },
                    { value: "regex", label: t("符合写法（正则）") },
                  ]}
                />
              </div>
              <Field label={mode === "prefix" ? t("开头的文字") : t("写法（正则）")} help={problem ? t(problem.message, problem.params) : mode === "prefix" ? t("例如 2611_：名称以它开头的都算") : t("例如 ^26(11|12)_：高级用法，写法不对会提示")}>
                <Input value={value} maxLength={200} className={mode === "regex" ? "font-mono" : undefined} placeholder={mode === "prefix" ? "2611_" : "^2611_"} aria-invalid={!!problem || undefined} onChange={(e) => setValue(e.target.value)} data-ontology-grouping-value />
              </Field>
              {sentence && (
                <p className="m-0 rounded-md bg-surface-2 px-3 py-2 text-ui text-ink" data-ontology-grouping-sentence>
                  <Say p={sentence} />
                </p>
              )}
              {preview && (
                <div className="flex flex-col gap-2" data-ontology-grouping-preview>
                  <p className="m-0 text-ui font-medium text-ink">
                    {preview.matches.length ? t("会关联 {n} 个（共查了 {total} 个）", { n: preview.matches.length, total: preview.total }) : t("没有新命中的（共查了 {total} 个）", { total: preview.total })}
                  </p>
                  {preview.matches.length > 0 && (
                    <ul className="m-0 flex max-h-56 list-none flex-col gap-1 overflow-y-auto rounded-md border border-border-soft p-2">
                      {preview.matches.map((m) => (
                        <li key={m.oid}>
                          <label className="flex items-center gap-2 text-ui text-ink-2">
                            <Checkbox
                              checked={picked.has(m.oid)}
                              onCheckedChange={(v) => {
                                const next = new Set(picked);
                                if (v) next.add(m.oid);
                                else next.delete(m.oid);
                                setPicked(next);
                              }}
                            />
                            <span className="min-w-0 truncate" data-user-content>
                              {m.title}
                            </span>
                          </label>
                        </li>
                      ))}
                    </ul>
                  )}
                  {preview.already.length > 0 && <p className="m-0 text-caption text-ink-3">{t("{n} 个已经在里面了", { n: preview.already.length })}</p>}
                  {preview.elsewhere.length > 0 && <p className="m-0 text-caption text-ink-3"><Say p={{ source: msg("{n} 个已经归到别处（{names}），不动"), params: { n: preview.elsewhere.length, names: [...new Set(preview.elsewhere.map((x) => x.current))].join("、") } }} /></p>}
                  {preview.conflicts.length > 0 && <p className="m-0 text-caption text-warn-fg"><Say p={{ source: msg("{n} 个同时符合别的规则（{names}），不会自动归类"), params: { n: preview.conflicts.length, names: preview.conflicts.slice(0, 3).map((c) => c.title).join("、") } }} /></p>}
                  {preview.truncated && <p className="m-0 text-caption text-warn-fg">{t("只查了前 1,000 个，其余的发布后在检查变化时归类")}</p>}
                </div>
              )}
              {error && (
                <p role="alert" className="m-0 text-ui text-err-fg">
                  {error}
                </p>
              )}
            </>
          )}
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="secondary" disabled={busy === "confirm"} onClick={guard.requestClose}>
            {t("取消")}
          </Button>
          {targets.length > 0 &&
            (preview ? (
              <Button type="button" disabled={!!busy} onClick={() => void confirm()} data-ontology-grouping-confirm>
                {busy === "confirm" && <Spinner />}
                {picked.size ? t("确认，关联 {n} 个", { n: picked.size }) : t("只保存规则")}
              </Button>
            ) : (
              <Button type="button" disabled={!value.trim() || !!problem || !targetKey || !!busy} onClick={() => void runPreview()} data-ontology-grouping-preview-run>
                {busy === "preview" ? <Spinner /> : <Eye />}
                {t("预览命中")}
              </Button>
            ))}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
