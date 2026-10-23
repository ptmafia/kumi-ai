import { useEffect, useState } from "react";
import { Download } from "lucide-react";
import { toast } from "sonner";
import { api, download } from "@/api";
import type { Resource, SkillConfig } from "../../../../shared/types";
import { Drawer } from "@/components/Drawer";
import { Pick } from "@/components/Field";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatTime } from "@/lib/format";
import { joinList } from "../model";
import { baseName, fileKind, sortedFiles } from "./skills";
import { t } from "@/lib/i18n";
import { skillDescription, skillDisplayName } from "./builtin";
import { declaredEnvOf } from "../../../../shared/skill-env";
import { SkillEnvPanel } from "./SkillEnvPanel";

type Content = { status: "loading" } | { status: "ready"; text: string } | { status: "error"; message: string };

const downloadFile = (skill: Resource, path: string) =>
  download(`/skills/${skill.id}/file?path=${encodeURIComponent(path)}`, baseName(path)).catch((e) => toast.error(t("下载失败：{error}", { error: (e as Error).message })));

/**
 * Skill 抽屉（spec §10.3，宽 480px）：「文件」页上方用下拉选文件，下面是内容，正文占满宽度（裁定 M3-13：480px 放不下
 * 文件列表和正文并排）；每个文件都能单独下载（GET /skills/:id/file?path=，server/skills.ts 已有这个路由）。
 * 「信息」页是元信息。所有角色都能看。技能声明了环境变量时多一页「环境变量」（SkillEnvPanel，各自独立保存，值只写不读）。
 *
 * 修复第 1 轮 F3：`open` 由 SkillsTab 传入——关闭后 SkillsTab 会把这个组件继续挂载 180ms 播 Sheet 的退场
 * 动画（对齐 ConnectionsTab.tsx，spec §4.4）。这个抽屉没有表单、没有能重复提交的操作（「下载」只是发起一次
 * GET，重复点击不会有副作用或状态错乱），所以不需要 ConnectionDrawer/MemoryDrawer 那样的 canSubmit 判断。
 *
 * 读取失败（终审 M3）：内容区写明原因并给「重试」，写法同 HistoryPanel；在下拉里重新选同一个文件也重新读——Radix 的 Select
 * 选中当前值时不调用 onChange，所以看的是下拉收起：收起时还是读取失败的状态，就再读一次。
 */
export function SkillDrawer({ skill, usedBy, open, onClose }: { skill: Resource<SkillConfig>; usedBy: string[]; open: boolean; onClose: () => void }) {
  const files = sortedFiles(skill.data.files);
  // 技能声明了环境变量（SKILL.md 的 metadata.env）才有「环境变量」页（feat/skill-env）
  const envNames = declaredEnvOf(skill);
  const [tab, setTab] = useState<"files" | "info" | "env">("files");
  const [path, setPath] = useState(files[0]?.path ?? "SKILL.md");
  const [content, setContent] = useState<Content>({ status: "loading" });
  // 第几次读取：「重试」、重新选同一个文件时加一，让下面的 effect 再请求一次
  const [attempt, setAttempt] = useState(0);
  const retry = () => setAttempt((n) => n + 1);
  const file = files.find((f) => f.path === path);
  const kind = file ? fileKind(file) : "text";

  useEffect(() => {
    if (kind !== "text") return;
    let live = true;
    setContent({ status: "loading" });
    api<{ content: string }>(`/skills/${skill.id}/content?path=${encodeURIComponent(path)}`)
      .then((r) => live && setContent({ status: "ready", text: r.content }))
      // 读取出错时直接显示在内容区，不弹 toast（基线 §4）
      .catch((e) => live && setContent({ status: "error", message: (e as Error).message }));
    return () => {
      live = false;
    };
  }, [skill.id, path, kind, attempt]);

  return (
    <Drawer
      open={open}
      onClose={onClose}
      eyebrow={t("kind::技能")}
      title={skillDisplayName(skill)}
      description={skillDescription(skill)}
      footer={
        <Button variant="secondary" onClick={onClose}>
          {t("关闭")}
        </Button>
      }
    >
      <Tabs value={tab} onValueChange={(v) => setTab(v as "files" | "info" | "env")}>
        <TabsList aria-label={t("详情分页")} className="-mx-5 mb-4 px-3">
          <TabsTrigger value="files">{t("文件")}</TabsTrigger>
          <TabsTrigger value="info">{t("信息")}</TabsTrigger>
          {envNames.length > 0 && <TabsTrigger value="env">{t("环境变量")}</TabsTrigger>}
        </TabsList>
        <TabsContent value="files">
          <div className="flex min-h-80 flex-col gap-2">
            <div className="flex items-center gap-2">
              <div className="min-w-0 flex-1">
                <Pick
                  label={t("选择文件")}
                  value={path}
                  onChange={setPath}
                  onOpenChange={(open) => !open && content.status === "error" && retry()}
                  options={files.map((f) => ({ value: f.path, label: f.path }))}
                />
              </div>
              <Button size="sm" variant="ghost" onClick={() => void downloadFile(skill, path)}>
                <Download />
                {t("下载")}
              </Button>
            </div>
            <p className="m-0 text-caption text-ink-3">{files.length === 1 ? t("共 1 个文件") : t("共 {n} 个文件", { n: files.length })}</p>
            {kind === "image" ? (
              <p className="m-0 rounded-md bg-surface-2 px-3 py-6 text-center text-ui text-ink-3">{t("图片文件，下载后查看")}</p>
            ) : kind === "binary" ? (
              <p className="m-0 rounded-md bg-surface-2 px-3 py-6 text-center text-ui text-ink-3">{t("二进制文件，下载后查看")}</p>
            ) : content.status === "loading" ? (
              <Skeleton className="h-60" aria-label={t("正在读取文件…")} />
            ) : content.status === "error" ? (
              <div role="alert" className="flex items-center gap-2 rounded-md bg-err-surface px-3 py-2 text-ui text-err-fg">
                <span className="min-w-0 flex-1">{t("读取失败：{error}", { error: content.message })}</span>
                <Button size="sm" variant="secondary" onClick={retry}>
                  {t("重试")}
                </Button>
              </div>
            ) : (
              <pre className="m-0 max-h-[60vh] overflow-auto rounded-md bg-surface-2 p-3 font-mono text-caption break-all whitespace-pre-wrap text-ink-2">{content.text}</pre>
            )}
          </div>
        </TabsContent>
        {envNames.length > 0 && (
          <TabsContent value="env">
            {tab === "env" && <SkillEnvPanel skillId={skill.id} />}
          </TabsContent>
        )}
        <TabsContent value="info">
          <dl className="m-0 grid grid-cols-[120px_1fr] gap-x-3 gap-y-2 text-ui">
            {/* 标识（SKILL.md 的 name）只在详情里出现（走查 K-21）：在会话里用「/标识」调用 */}
            <dt className="text-ink-3">{t("标识")}</dt>
            <dd className="m-0 font-mono">{skill.name}</dd>
            <dt className="text-ink-3">{t("版本")}</dt>
            <dd className="m-0 font-mono">v{skill.data.version}</dd>
            <dt className="text-ink-3">{t("兼容性")}</dt>
            <dd className="m-0">{skill.data.frontmatter?.compatibility || t("没有额外的环境要求")}</dd>
            <dt className="text-ink-3">{t("文件")}</dt>
            <dd className="m-0">{skill.data.files.length === 1 ? t("1 个") : t("{n} 个", { n: skill.data.files.length })}</dd>
            {/* 没有 Agent 绑定时不写「未使用」：Kumi 做相关任务时照样会用（UX 审查 #12） */}
            {usedBy.length > 0 && (
              <>
                <dt className="text-ink-3">{t("使用它的 Agent")}</dt>
                <dd className="m-0">{joinList(usedBy)}</dd>
              </>
            )}
            <dt className="text-ink-3">{t("上传时间")}</dt>
            <dd className="m-0">{formatTime(skill.createdAt)}</dd>
            <dt className="text-ink-3">{t("digest::摘要")}</dt>
            <dd className="m-0 font-mono text-caption break-all text-ink-3">{skill.data.digest}</dd>
          </dl>
        </TabsContent>
      </Tabs>
    </Drawer>
  );
}
