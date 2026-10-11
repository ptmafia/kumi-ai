import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api, post, put } from "@/api";
import { useBuilderAgentIds } from "@/app/builderAgents";
import { ChoiceList } from "@/components/ChoiceList";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { refreshAgentList } from "@/features/connections/integrations/assistantEntry";
import { joinList, t } from "@/lib/i18n";
import type { AgentConfig, Resource } from "../../../shared/types";
import type { OntologyDef } from "../../../shared/ontology/types.ts";
import { defaultAgentName, newOntologyAgentPayload, ontologyBindOptions, ontologyBindPayload, type OntologyBindOption } from "./bindModel";
import { UserText } from "./parts";
import { msg } from "../../../shared/i18n/index.ts";

/**
 * 概览「绑定到 Agent」（M2-9 验收）：就地选 Agent 绑定这套本体，不用跳到 Agent 编辑页。
 * 上面一项「新建一个用这套本体回答的 Agent」（默认名称、指令、头像、开场问题；新建的是草稿，能编辑它的人马上就能用），
 * 下面是已有的 Agent（多选；内置构建助手不列，没有编辑权限、已绑满的写原因）。确认后马上绑定，主按钮变成「去问问题」。
 */
export function BindAgentDialog({
  ontologyId,
  ontologyName,
  scenario = false,
  def,
  core = null,
  questions,
  ruleStarters = [],
  defaultProviderId,
  onClose,
  onBound,
}: {
  ontologyId: string;
  ontologyName: string;
  /** 是场景（新建 Agent 的默认名用场景名） */
  scenario?: boolean;
  /** 本体定义（新建 Agent 的说明、指令按它的类型和指标写） */
  def: OntologyDef;
  core?: OntologyDef | null;
  /** 能回答的基准问题：新建的 Agent 拿前 4 道当开场问题 */
  questions: string[];
  /** 推荐规则（P1 N7，已翻译）：绑定时补进开场问题 */
  ruleStarters?: string[];
  defaultProviderId?: string | null;
  onClose: () => void;
  onBound: () => void | Promise<void>;
}) {
  const builders = useBuilderAgentIds();
  const [resources, setResources] = useState<Resource[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const [createNew, setCreateNew] = useState(false);
  const [saving, setSaving] = useState(false);
  /** 新建 Agent 的名字：场景默认「<场景名>助手」，共享核心默认「营销数据助手」，可以改 */
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    api<Resource[]>("/resources").then(
      (list) => {
        setResources(list);
        // 还没有能绑的 Agent：默认就勾上「新建」
        if (!ontologyBindOptions(list, ontologyId, builders).some((o) => o.selectable)) setCreateNew(true);
      },
      (e) => setFailed((e as Error).message),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 打开时取一次
  }, [ontologyId]);
  const options: OntologyBindOption[] = resources ? ontologyBindOptions(resources, ontologyId, builders) : [];
  const taken = (resources ?? []).filter((r) => r.kind === "agent").map((r) => r.name);
  const newName = name ?? (resources ? defaultAgentName(taken, scenario ? ontologyName : undefined) : "");
  const nameMissing = createNew && !newName.trim();
  const count = picked.size + (createNew ? 1 : 0);

  const save = async () => {
    if (!count || saving || !resources || nameMissing) return;
    setSaving(true);
    const done: string[] = [];
    try {
      if (createNew) {
        const p = newOntologyAgentPayload({ resources, defaultProviderId, ontologyId, def, core, questions, ruleStarters, taken, name: newName });
        const created = await post<Resource<AgentConfig>>("/resources", { kind: "agent", ...p });
        done.push(created.name);
      }
      for (const id of picked) {
        const latest = await api<Resource<AgentConfig>>(`/resources/${id}`);
        const body = ontologyBindPayload(latest, ontologyId, ruleStarters);
        if (body) await put(`/resources/${id}`, body);
        done.push(latest.name);
      }
      toast.success(t("已绑定到 {names}，可以去问问题了", { names: joinList(done.map((n) => `「${n}」`)) }));
      refreshAgentList();
      await onBound();
      onClose();
    } catch (e) {
      if (done.length) toast.success(t("已绑定到 {names}", { names: joinList(done.map((n) => `「${n}」`)) }));
      toast.error(t("没能绑定：{error}", { error: (e as Error).message }));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(v) => !v && !saving && onClose()}>
      <DialogContent data-ontology-bind-dialog>
        <DialogHeader>
          <DialogTitle>
            <UserText source={msg("用 Agent 回答「{name}」的问题")} params={{ name: ontologyName }} />
          </DialogTitle>
          <DialogDescription>{t("绑定后，Agent 按这套本体的口径回答，回答里的数字都写明出处。可以新建一个，也可以绑定已有的（只能选你能编辑的）。")}</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-3">
          {failed ? (
            <p role="alert" className="m-0 text-ui text-err-fg">
              {t("没能读取 Agent 列表：{error}", { error: failed })}
            </p>
          ) : !resources ? (
            <Spinner label={t("加载中…")} />
          ) : (
            <>
              <div className="flex flex-col gap-2 rounded-lg border border-border-soft bg-surface px-3 py-2.5" data-ontology-bind-new>
                <label className="flex cursor-pointer items-start gap-2.5">
                  <Checkbox className="mt-0.5" checked={createNew} disabled={saving} onCheckedChange={(v) => setCreateNew(v === true)} aria-label={t("新建一个用这套本体回答的 Agent")} />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="text-ui font-medium text-ink">{t("新建一个用这套本体回答的 Agent")}</span>
                    <span className="text-caption text-ink-3">{t("指令、头像和开场问题按这套本体写好，之后可以在 Agent 编辑页改。新建的是草稿：你马上就能用，要给团队用再发布。")}</span>
                  </span>
                </label>
                {createNew && (
                  <label className="flex flex-col gap-1 pl-6">
                    <span className="text-caption font-medium text-ink-2">{t("Agent 名称")}</span>
                    <Input value={newName} onChange={(e) => setName(e.target.value)} maxLength={60} disabled={saving} aria-invalid={nameMissing || undefined} data-ontology-bind-name />
                    {nameMissing && <span className="text-caption text-err-fg">{t("填一个名称")}</span>}
                  </label>
                )}
              </div>
              {options.length > 0 && (
                <ChoiceList
                  label={t("已有的 Agent")}
                  title={t("或者绑定已有的 Agent")}
                  items={options.map((o) => ({ id: o.id, label: o.name, searchText: o.description, checked: o.bound || picked.has(o.id), disabled: !o.selectable || saving, reason: o.reason }))}
                  onToggle={(id, v) =>
                    setPicked((s) => {
                      const next = new Set(s);
                      if (v) next.add(id);
                      else next.delete(id);
                      return next;
                    })
                  }
                />
              )}
            </>
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" disabled={saving} onClick={onClose}>
            {t("取消")}
          </Button>
          <Button disabled={!count || saving || nameMissing} onClick={() => void save()} data-ontology-bind-confirm>
            {saving && <Spinner aria-hidden className="size-3.5" />}
            {saving ? t("保存中…") : count > 1 ? t("绑定到 {n} 个 Agent", { n: count }) : t("绑定")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
