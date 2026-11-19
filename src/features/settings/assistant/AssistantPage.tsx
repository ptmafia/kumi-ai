import { useEffect, useState, type ReactNode } from "react";
import { BookOpen, Cable, ChevronRight, Server, Wrench, type LucideIcon } from "lucide-react";
import { PermissionNote } from "@/components/PermissionNote";
import { readOnlyGuard } from "@/components/readOnly";
import { toast } from "sonner";
import { api, patch, put } from "@/api";
import { isOwner } from "@/app/permissions";
import { Pick } from "@/components/Field";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useDiscardGuard } from "@/components/useDiscardGuard";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { go, replaceRoute } from "@/app/useRoute";
import type { EvalTab } from "@/app/routes";
import { QualityTab } from "@/features/evals/EvalsPage";
import { MemoryPanel } from "@/features/connections/memory/MemoryPanel";
import { kumiSkillToggle } from "@/features/connections/skills/skillTools";
import { skillDisplayName } from "@/features/connections/skills/builtin";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { Bootstrap } from "../../../../shared/types";
import { ASSISTANT_TEAM_NOTE_MAX, type AssistantCatalogItem, type AssistantDisabledKind, type AssistantSettingsView } from "../../../../shared/assistant.ts";
import { personalMemoryEnabled } from "../DataPage";
import { LoadError, SettingsHeader } from "../SettingsHeader";
import { assistantModelOptions, draftChanged, draftOf, groupSummary, permissionsValid, savePayload, toggleOff, type AssistantDraft } from "./model";
import { PermissionsSection } from "./PermissionsSection";
import { TimezoneSection } from "./TimezoneSection";
import { ModulesSettings } from "../ModulesSettings";

/**
 * 工作空间设置 → Kumi 助手（设计 §4.7、效果图 10-settings-kumi；计划 S1-5）：团队说明、默认模型、可用的连接与技能、权限与执行（2026-10-13 更正）。
 * 所有者能改，编辑者整页只读、顶上一行「只有所有者能修改」（UX 审查 #19、设计 §4.7；服务端同样拒绝）。成员、查看者没有这个分区，
 * 团队说明在会话页头 Kumi 的小卡片里只读。
 * 保存一次 version + 1，下一次运行就生效。
 * 个人记忆的总开关不在这里（一致性审查附录 A-7：记忆收拢到「个性化」）；团队说明下面是团队记忆（立即生效）。
 * 页签：设置 / 质量（评估，附录 A-6）。Kumi 只在这里配置，资产库与 #/agents/<Kumi> 都转到这里（附录 A-1）。
 */
export function AssistantPage({ data, refresh, quality, focus }: { data: Bootstrap; refresh: () => Promise<void>; /** 「质量」页签（评估，附录 A-6）；不给 = 「设置」页签 */ quality?: { tab: EvalTab; agentId?: string }; /** 定位到「默认模型」（对话里的「换模型」） */ focus?: "model" }) {
  const [view, setView] = useState<AssistantSettingsView | null>(null);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState<AssistantDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const memoryNow = personalMemoryEnabled(data.settings);
  const load = () =>
    api<AssistantSettingsView>("/settings/assistant")
      .then((v) => {
        setView(v);
        setDraft(draftOf(data.resources, v.settings, memoryNow));
        setError("");
      })
      .catch((e) => setError((e as Error).message));
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const save = async () => {
    if (!view || !draft) return;
    setSaving(true);
    try {
      const next = await put<AssistantSettingsView>("/settings/assistant", savePayload(draft, view.settings.version, view.canEditPermissions));
      if (draft.memory !== memoryNow && isOwner(data.workspace.role)) await patch("/settings/personal-memory", { enabled: draft.memory });
      setView(next);
      setDraft(draftOf(data.resources, next.settings, draft.memory));
      toast.success(t("已保存，下一次对话起生效"));
      await refresh();
    } catch (e) {
      toast.error(t("保存失败：{error}", { error: (e as Error).message }));
    } finally {
      setSaving(false);
    }
  };
  // 有没保存的改动时离开（切页、切工作空间、关标签页）先问，与其他设置页同一个拦截
  const base = view && draft ? draftOf(data.resources, view.settings, memoryNow) : null;
  const dirty = !!(view && draft && base && draftChanged(draft, base));
  const guard = useDiscardGuard({ active: dirty && !saving, onDiscard: () => base && setDraft(base) });
  // 带 ?focus=model 打开（对话里「换模型」）：表单出来后滚到「默认模型」、聚焦选择框并高亮 2 秒；换不换、换成哪个由用户选
  const ready = !!(view && draft);
  useEffect(() => {
    if (focus !== "model" || !ready || quality) return;
    requestAnimationFrame(() => {
      const el = document.getElementById(MODEL_PICKER_ID);
      if (!el) return;
      el.scrollIntoView({ block: "center", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
      el.focus({ preventScroll: true });
      el.classList.add(...FOCUS_RING);
      setTimeout(() => el.classList.remove(...FOCUS_RING), 2000);
      // 定位过一次就从地址里去掉：刷新不再重复高亮
      replaceRoute({ name: "settings", tab: "assistant" });
    });
  }, [focus, ready, quality]);
  return (
    <>
      {guard.dialog}
      {/* 两个页签：设置（团队说明、模型、连接与技能、权限与执行）与质量（评估，附录 A-6）；Kumi 只在这里配置（附录 A-1）。
          正文也放在 Tabs 里：吸顶工具条（页签在里面）的 sticky 只在父元素里滑，父元素只包住页头时滚动起来就跟着走了 */}
      <Tabs value={quality ? "quality" : "settings"} onValueChange={(v) => go(v === "quality" ? { name: "settings", tab: "assistant", quality: { tab: "overview" } } : { name: "settings", tab: "assistant" })}>
        <SettingsHeader title={t("Kumi 助手")} description={t("工作空间里每个人默认都和 Kumi 对话。这里的设置对整个工作空间生效。")}>
          <TabsList aria-label={t("Kumi 助手")} className="-mx-4 px-4 md:-mx-8 md:px-8">
            <TabsTrigger value="settings">{t("tab::设置")}</TabsTrigger>
            <TabsTrigger value="quality">{t("tab::质量")}</TabsTrigger>
          </TabsList>
        </SettingsHeader>
        {quality ? (
          <TabsContent value="quality" className="pt-4">
            <QualityTab tab={quality.tab} agentId={quality.agentId} data={data} />
          </TabsContent>
        ) : (
          settingsBody()
        )}
      </Tabs>
    </>
  );

  // 普通函数（不是组件）：每次渲染不换组件类型，表单不会被重新挂载、丢焦点
  function settingsBody() {
    return (
      <TabsContent value="settings" className="pt-4">
      {error && <LoadError what={t("Kumi 助手")} message={error} onRetry={() => void load()} />}
      {!view && !error && (
        <div className="mx-4 md:mx-8 flex items-center gap-2 text-ui text-ink-3">
          <Spinner className="size-3.5" />
          {t("加载中…")}
        </div>
      )}
      {view && draft && (
        <AssistantSettingsForm
          data={data}
          view={view}
          draft={draft}
          onChange={setDraft}
          saving={saving}
          dirty={dirty}
          onSave={() => void save()}
          onDiscard={() => base && setDraft(base)}
          refresh={refresh}
        />
      )}
      </TabsContent>
    );
  }
}

/** 「默认模型」选择框（对话里「换模型」定位到它） */
const MODEL_PICKER_ID = "assistant-model-picker";
const FOCUS_RING = ["ring-2", "ring-accent-ink", "ring-offset-2"];

/** 一节：标题、一句说明、内容；节与节之间一条分隔线（效果图 10） */
function Section({ id, title, description, children }: { id: string; title: string; description?: ReactNode; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3 border-t border-divider pt-5 first:border-t-0 first:pt-1">
      <div className="flex flex-col gap-0.5">
        <h2 id={id} className="m-0 text-ui font-semibold text-ink">
          {title}
        </h2>
        {description && <p className="m-0 text-caption text-ink-3">{description}</p>}
      </div>
      {children}
    </section>
  );
}

/** 列表里的一行：图标、名字、一行说明，右侧放开关或「逐个设置 ›」 */
function Row({ icon: Icon, title, detail, children, inset }: { icon?: LucideIcon; title: string; detail?: string; children?: ReactNode; inset?: boolean }) {
  return (
    <div data-assistant-row className={cn("flex min-h-12 items-center gap-3 px-3 py-2.5 sm:px-4", inset && "pl-12 sm:pl-14")}>
      {Icon && (
        <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-md border border-border-soft bg-surface-2 text-ink-2">
          <Icon className="size-4" />
        </span>
      )}
      <div className="min-w-0 flex-1">
        <p className="m-0 truncate text-ui font-medium text-ink">{title}</p>
        {detail && (
          <p className="m-0 truncate text-caption text-ink-3" title={detail}>
            {detail}
          </p>
        )}
      </div>
      {children}
    </div>
  );
}

/**
 * 技能：一组一行（摘要 +「逐个设置 ›」），展开后逐个开关。工具并进技能（一致性审查附录 A-10）：技能附带的工具跟着技能开关，
 * 不再单独一行；内置工具与没归到技能下的工具排在技能后面，单独开关（items 里 kind = tools）。
 */
type GroupItem = AssistantCatalogItem & { kind: AssistantDisabledKind };
function GroupRow({ id, icon, title, items, off, onToggle, readOnly = false }: { id: string; icon: LucideIcon; title: string; items: GroupItem[]; off: (x: GroupItem) => boolean; onToggle: (x: GroupItem, on: boolean) => void; readOnly?: boolean }) {
  const [open, setOpen] = useState(false);
  const listId = `assistant-${id}-list`;
  return (
    <li className="flex flex-col">
      <Row icon={icon} title={title} detail={groupSummary(items, items.filter(off).map((x) => x.id))}>
        {items.length > 0 && (
          <Button variant="ghost" size="sm" className="shrink-0 text-ink-2" aria-expanded={open} aria-controls={listId} onClick={() => setOpen((v) => !v)}>
            {t("逐个设置")}
            <ChevronRight className={cn("transition-transform duration-fast", open && "rotate-90")} />
          </Button>
        )}
      </Row>
      {open && (
        <ul id={listId} aria-label={title} className="m-0 list-none border-t border-divider bg-surface-2/50 p-0">
          {items.map((x) => (
            <li key={`${x.kind}:${x.id}`}>
              <Row title={x.name} detail={x.description} inset>
                <Switch checked={!off(x)} onCheckedChange={(v) => onToggle(x, v)} aria-label={t("Kumi 使用「{name}」", { name: x.name })} {...readOnlyGuard(readOnly)} />
              </Row>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

/** 表单本体（纯展示，可静态渲染测试） */
export function AssistantSettingsForm({
  data,
  view,
  draft,
  onChange,
  saving,
  dirty,
  onSave,
  onDiscard,
  refresh,
}: {
  /** 团队记忆这类立即生效的改动用 */
  refresh?: () => Promise<void>;
  data: Bootstrap;
  view: AssistantSettingsView;
  draft: AssistantDraft;
  onChange: (d: AssistantDraft) => void;
  saving: boolean;
  dirty: boolean;
  onSave: () => void;
  /** 放弃更改：回到上次保存的设置 */
  onDiscard?: () => void;
}) {
  const { catalog } = view;
  // 只有所有者能改（UX 审查 #19）：其余角色整页只读，控件外观不变、可以聚焦，不能改值
  const readOnly = !view.canEdit;
  const setOff = (kind: AssistantDisabledKind, id: string, on: boolean) => onChange({ ...draft, disabled: { ...draft.disabled, [kind]: toggleOff(draft.disabled[kind], id, on) } });
  const options = assistantModelOptions(data.resources, data.settings.defaultProviderId, view.settings);
  const over = draft.teamNote.length > ASSISTANT_TEAM_NOTE_MAX;
  // 技能显示 SKILL.md 的标题（附录 A-9）；附带在技能下的工具跟着技能走，只把内置的与零散的工具接在后面（附录 A-10）
  const byId = new Map(data.resources.map((r) => [r.id, r]));
  const attached = new Set(data.resources.filter((r) => r.kind === "tool" && r.data?.skillId && byId.has(String(r.data.skillId))).map((r) => r.id));
  // 技能与工具分两行摘要（UX 审查 #14）：一行里混着写「落地页诊断、指标计算器」分不清哪个是技能
  const skillItems: GroupItem[] = catalog.skills.map((x) => ({ ...x, name: byId.get(x.id) ? skillDisplayName(byId.get(x.id)!) : x.name, kind: "skills" as const }));
  const toolItems: GroupItem[] = catalog.tools.filter((x) => !attached.has(x.id)).map((x) => ({ ...x, kind: "tools" as const }));
  const single = (kind: "integrations" | "mcps", x: AssistantCatalogItem, icon: LucideIcon, label: string) => (
    <li key={x.id}>
      <Row icon={icon} title={x.name} detail={x.description ? `${label} · ${x.description}` : label}>
        <Switch checked={!draft.disabled[kind].includes(x.id)} onCheckedChange={(v) => setOff(kind, x.id, v)} aria-label={t("Kumi 使用「{name}」", { name: x.name })} {...readOnlyGuard(readOnly)} />
      </Row>
    </li>
  );
  return (
    <div data-assistant-settings data-readonly={readOnly ? "" : undefined} className="mx-4 md:mx-8 mb-8 flex max-w-2xl flex-col gap-5">
      {readOnly && <PermissionNote>{t("只有所有者能修改。")}</PermissionNote>}
      <Section id="assistant-note" title={t("团队说明")} description={t("Kumi 每次回答前都会读这段话：团队是谁、常用口径、回答习惯。相当于团队的自定义指令。")}>
        <div className="flex flex-col gap-1">
          <Textarea
            value={draft.teamNote}
            rows={5}
            aria-label={t("团队说明")}
            aria-invalid={over || undefined}
            readOnly={readOnly}
            // 只读时不放示例占位（看着像能填）
            placeholder={readOnly ? t("还没有团队说明。") : t("例如：我们是 DTC 护肤品牌的增长团队，主要渠道是 Meta、抖音、小红书。说 ROAS 时默认用平台口径；金额用人民币、保留整数。先给结论，再给数据。")}
            onChange={(e) => onChange({ ...draft, teamNote: e.target.value })}
          />
          <p className={cn("m-0 self-end text-caption tabular-nums", over ? "text-err-fg" : "text-ink-3")} aria-live="polite">
            {over ? t("超出 {n} 字，请删减", { n: draft.teamNote.length - ASSISTANT_TEAM_NOTE_MAX }) : `${draft.teamNote.length} / ${ASSISTANT_TEAM_NOTE_MAX}`}
          </p>
        </div>
        {/* 团队记忆（一致性审查附录 A-7：原「连接与能力 → 记忆」里工作空间共享的那部分）：和团队说明一样是 Kumi 每次都用的团队背景 */}
        <div data-team-memory className="flex flex-col gap-2 pt-2">
          <h3 className="m-0 text-ui font-medium text-ink">{t("团队记忆")}</h3>
          <p className="m-0 text-caption text-ink-3">{t("Kumi 在对话里记下的团队共识，和你添加的品牌背景、口径。每次对话都会用上；改动立即生效，不用点保存。")}</p>
          {refresh && <MemoryPanel data={data} refresh={refresh} of={{ team: true }} readOnly={readOnly} />}
        </div>
      </Section>
      <Section id="assistant-model" title={t("默认模型")} description={t("Kumi 默认用它回答。选「工作空间默认」时跟着「工作空间设置 → 模型连接」里的默认模型走。")}>
        <div className="max-w-sm">
          <Pick id={MODEL_PICKER_ID} label={t("默认模型")} value={draft.model} onChange={(v) => onChange({ ...draft, model: v === "__none" ? "" : v })} options={options} {...readOnlyGuard(readOnly)} />
        </div>
      </Section>
      <Section id="assistant-timezone" title={t("时区")} description={t("自动化、自动规则的时间和报表切日期都按这个时区。新工作空间按创建者浏览器的时区设好。")}>
        <TimezoneSection />
      </Section>
      <Section id="assistant-modules" title={t("Kumi 自带模块")} description={t("关掉后，所有入口都不再出现，Kumi 也不再用它；已经做好的表单、落地页仍在资产库里。")}>
        <ModulesSettings workspaceId={data.workspace.id} canEdit={view.canEdit} />
      </Section>
      <Section id="assistant-sources" title={t("可用的连接与技能")} description={t("默认全开。关掉后 Kumi 不再使用它，专用 Agent 不受影响。每个人仍然只能用到自己有权限的内容。")}>
        <ul aria-labelledby="assistant-sources" className="m-0 list-none divide-y divide-divider overflow-hidden rounded-lg border border-border-soft bg-surface p-0">
          {catalog.integrations.map((x) => single("integrations", x, Cable, t("系统集成")))}
          <GroupRow
            id="skills"
            icon={BookOpen}
            title={t("技能")}
            items={skillItems}
            off={(x) => draft.disabled[x.kind].includes(x.id)}
            onToggle={(x, on) => onChange({ ...draft, disabled: { ...draft.disabled, ...kumiSkillToggle({ skills: draft.disabled.skills, tools: draft.disabled.tools }, data.resources, x.id, on) } })}
            readOnly={readOnly}
          />
          {toolItems.length > 0 && (
            <GroupRow id="tools" icon={Wrench} title={t("内置工具")} items={toolItems} off={(x) => draft.disabled.tools.includes(x.id)} onToggle={(x, on) => setOff("tools", x.id, on)} readOnly={readOnly} />
          )}
          {catalog.mcps.map((x) => single("mcps", x, Server, t("MCP 服务")))}
        </ul>
      </Section>
      <Section id="assistant-permissions" title={t("权限与执行")} description={t("Kumi 在每个人的会话里怎么执行：确认方式、能做什么、能交给哪些 Agent、最多跑多久。")}>
        <PermissionsSection data={data} view={view} draft={draft} onChange={onChange} />
      </Section>
      {/* 吸底操作栏：页面再长，改完随时能保存；有改动时写明还没保存，可以放弃。只读时没有 */}
      {!readOnly && <div data-assistant-savebar data-sticky-actions className="sticky bottom-0 z-10 -mx-4 flex flex-wrap items-center justify-end gap-2 border-t border-divider bg-canvas/95 px-4 py-3 backdrop-blur-sm md:-mx-8 md:px-8">
        {dirty && <span className="mr-auto text-caption text-ink-2" aria-live="polite">{t("有未保存的更改")}</span>}
        {dirty && onDiscard && (
          <Button variant="ghost" onClick={onDiscard} disabled={saving}>
            {t("放弃更改")}
          </Button>
        )}
        <Button onClick={onSave} disabled={!dirty || saving || over || !permissionsValid(draft.permissions)}>
          {saving && <Spinner className="size-3.5" />}
          {saving ? t("保存中…") : t("保存")}
        </Button>
      </div>}
    </div>
  );
}
