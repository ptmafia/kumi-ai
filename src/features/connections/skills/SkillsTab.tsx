import { useEffect, useRef, useState } from "react";
import { creatorOffReason } from "@/app/kumiCreators";
import { useFullResource } from "@/lib/useFullResource";
import { BookOpen, Download, Sparkles, Upload } from "lucide-react";
import { openKumiBuild } from "@/features/home/openKumi";
import { toast } from "sonner";
import { del, download } from "@/api";
import type { Bootstrap, Resource, SkillConfig } from "../../../../shared/types";
import { canEdit as canEditRole } from "@/app/permissions";
import { agentsUsing, inUseReason, usageText } from "@/app/usage";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { EmptyState } from "@/components/EmptyState";
import { PermissionNote } from "@/components/PermissionNote";
import { StickyBar } from "@/components/PageHeader";
import { SearchInput } from "@/components/SearchInput";
import { Button } from "@/components/ui/button";
import { ResourceRow } from "@/components/ResourceRow";
import { SkillDrawer } from "./SkillDrawer";
import { SkillUploadDialog } from "./SkillUploadDialog";
import { filterSkills, skillPills } from "./skills";
import { isBuiltinSkill, skillDescription, skillDisplayName } from "./builtin";
import { t } from "@/lib/i18n";

const downloadZip = (s: Resource) => download(`/skills/${s.id}/download`, `${s.name}.zip`).catch((e) => toast.error(t("下载失败：{error}", { error: (e as Error).message })));

/** Sheet 的退场动画时长（src/components/ui/sheet.tsx 的 duration-base（180ms））。修复第 1 轮 F3：抽屉关闭后先播完动画再卸载，对齐 ConnectionsTab.tsx 的做法。 */
const DRAWER_EXIT_MS = 180;

/** 「Skills」Tab（spec §10.1、基线 §4）：编辑者及以上可以上传、删除；所有角色都能查看、下载、拿示例。 */
export function SkillsTab({ data, refresh }: { data: Bootstrap; refresh: () => Promise<void> }) {
  const canEdit = canEditRole(data.workspace.role);
  const [query, setQuery] = useState("");
  // key 用打开次数，只在 openViewer 时递增：180ms 退场动画期间重新打开，拿到的是新实例（F3）
  const opened = useRef(0);
  const [viewing, setViewing] = useState<{ key: number; id: string } | null>(null);
  // 关闭后是否仍然渲染 SkillDrawer：open={!!viewing} 先触发 Sheet 的退场动画，
  // mounted 延迟 180ms 才变 false，动画播完再真正卸载（F3，spec §4.4，做法对齐 ConnectionsTab.tsx）。
  const [mounted, setMounted] = useState(false);
  const unmountTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearUnmountTimer = () => {
    if (unmountTimer.current) {
      clearTimeout(unmountTimer.current);
      unmountTimer.current = null;
    }
  };
  useEffect(() => clearUnmountTimer, []);
  const openViewer = (id: string) => {
    clearUnmountTimer();
    setMounted(true);
    setViewing({ key: ++opened.current, id });
  };
  const closeViewer = () => {
    setViewing(null);
    clearUnmountTimer();
    unmountTimer.current = setTimeout(() => setMounted(false), DRAWER_EXIT_MS);
  };
  // 关闭动画期间 viewing 已经是 null，正文要继续显示刚才那一项（与下面删除确认框的 shown 同一个办法）
  const lastViewing = useRef<typeof viewing>(null);
  if (viewing) lastViewing.current = viewing;
  const slot = viewing ?? lastViewing.current;
  const [uploading, setUploading] = useState(false);
  const [deleting, setDeleting] = useState<Resource | null>(null);
  const shown = useRef<Resource | null>(null);
  const all = data.resources.filter((r) => r.kind === "skill") as Resource<SkillConfig>[];
  const list = filterSkills(all, query) as Resource<SkillConfig>[];
  // 这一项在别处被删掉了：关掉查看器并提示一句（终审 I1：Skill 抽屉只读、没有草稿，维持直接关闭，但不能不声不响）。
  // 只看 viewing（当前是不是真的打开着），不用 slot——退场动画期间 slot 还留着最后一项，不该被这个 effect 影响。
  const viewingSkill = viewing?.id ? all.find((s) => s.id === viewing.id) : undefined;
  useEffect(() => {
    if (!viewing?.id || viewingSkill) return;
    closeViewer();
    toast.info(t("这个技能已在别处被删除"));
  }, [viewing?.id, viewingSkill]);
  // 渲染 / 传给抽屉用 slot：退场动画期间继续显示刚才那一项，不会因为 viewing 变 null 而内容突然消失。
  // 在别处被删掉的那一项已经不在 all 里：用最后见到的那一份播完退场动画，不直接卸载
  const lastViewed = useRef<Resource<SkillConfig> | undefined>(undefined);
  const found = slot?.id ? all.find((s) => s.id === slot.id) : undefined;
  if (found) lastViewed.current = found;
  // 列表里是摘要（不带正文与哈希）：抽屉要全文，按需取回（规模化审查 S-81）
  const viewed = useFullResource(found ?? (slot?.id && lastViewed.current?.id === slot.id ? lastViewed.current : undefined)).resource;
  const target = deleting ?? shown.current;
  const upload = canEdit ? (
    <Button variant="secondary" onClick={() => setUploading(true)}>
      <Upload />
      {t("上传技能")}
    </Button>
  ) : null;

  return (
    <>
      {/* 搜索与「添加」贴在页头下面（docs/ui-patterns.md「页头与表头吸顶」） */}
      <StickyBar className="flex flex-wrap items-center gap-2 px-4 md:px-8 pt-4 pb-3">
        <SearchInput value={query} onChange={setQuery} placeholder={t("搜索技能")} className="w-full sm:w-60" />
        <span className="ml-auto" />
        <Button variant="secondary" onClick={() => download("/skills/example", "SKILL.md").catch((e) => toast.error(t("下载失败：{error}", { error: (e as Error).message })))}>
          <Download />
          {t("示例 SKILL.md")}
        </Button>
        {upload}
        {canEdit && (
          <Button disabled={!!creatorOffReason("skill")} title={creatorOffReason("skill")} onClick={() => openKumiBuild("skill")} data-skill-create>
            <Sparkles />
            {t("创建技能")}
          </Button>
        )}
      </StickyBar>
      {!canEdit && <PermissionNote className="mx-4 md:mx-8 mb-3">{data.workspace.role === "member" ? t("你是成员：可以查看和下载技能；上传和删除需要所有者或编辑者权限。") : t("你是查看者：可以查看和下载技能；上传和删除需要所有者或编辑者权限。")}</PermissionNote>}
      <p className="mx-4 md:mx-8 mt-0 mb-3 text-caption text-ink-3">{t("支持标准 SKILL.md 和 ZIP 技能包，保留 references/、assets/ 与 scripts/。")}</p>
      {all.length === 0 ? (
        <EmptyState
          icon={BookOpen}
          title={t("上传第一个技能")}
          description={canEdit ? t("把团队的分析方法、业务知识或操作规范整理成 SKILL.md，上传后绑定给 Agent。") : t("这个工作空间还没有技能，请联系所有者或编辑者上传。")}
          action={upload ?? undefined}
        />
      ) : list.length === 0 ? (
        <EmptyState
          compact
          title={t("没有匹配「{query}」的技能", { query: query.trim() })}
          description={t("换个关键词，或者清空搜索查看全部 {n} 个技能。", { n: all.length })}
          action={
            <Button variant="secondary" size="sm" onClick={() => setQuery("")}>
              {t("清空搜索")}
            </Button>
          }
        />
      ) : (
        <ul aria-label={t("技能")} className="mx-4 md:mx-8 mt-0 mb-6 list-none overflow-hidden rounded-lg border border-border-soft bg-surface p-0">
          {list.map((s) => (
            <ResourceRow
              key={s.id}
              icon={<BookOpen />}
              name={skillDisplayName(s)}
              description={{ text: skillDescription(s), tone: "muted", mono: false }}
              pills={isBuiltinSkill(s) ? [{ tone: "neutral", icon: null, label: t("内置") }, ...skillPills(s)] : skillPills(s)}
              usage={usageText(agentsUsing(s, data.resources).length)}
              primary={{ label: t("查看"), onClick: () => openViewer(s.id) }}
              menu={[
                { key: "download", label: t("下载 ZIP"), onSelect: () => void downloadZip(s) },
                ...(canEdit
                  ? [
                      {
                        key: "delete",
                        label: t("删除"),
                        destructive: true,
                        onSelect: () => {
                          shown.current = s;
                          setDeleting(s);
                        },
                      },
                    ]
                  : []),
              ]}
              menuLabel={t("更多操作 · {name}", { name: skillDisplayName(s) })}
            />
          ))}
        </ul>
      )}
      {mounted && viewed && <SkillDrawer key={slot?.key} open={!!viewing} skill={viewed} usedBy={agentsUsing(viewed, data.resources).map((a) => a.name)} onClose={closeViewer} />}
      <SkillUploadDialog open={uploading} onClose={() => setUploading(false)} onUploaded={() => refresh().catch(() => {})} />
      <ConfirmDialog
        open={!!deleting}
        onClose={() => setDeleting(null)}
        title={t("删除技能「{name}」？", { name: target?.name ?? "" })}
        description={t("技能包会被删除，无法撤销。")}
        blockedReason={target ? inUseReason(agentsUsing(target, data.resources)) : null}
        errorPrefix={t("删除技能失败：")}
        successMessage={t("技能已删除")}
        onConfirm={async () => {
          await del(`/resources/${deleting!.id}`);
          await refresh().catch(() => {});
        }}
      />
    </>
  );
}
