/**
 * 孵化确认卡（上手第 ② 步，server/onboarding/service.ts buildNote hatch；设计 docs/superpowers/specs/2026-10-25-hatch-your-kumi-design.md 方案 C）：
 * 第一行给它起个名字（默认工作空间名，所有者可改）；下面是按角色长出来的界面——迷你侧栏与首页「今天」的板块一块一块长出来
 * （约 1.3 秒，减少动态效果时直接出现），每格写清现在就有还是接上后亮起；主按钮「就用这个，接上 X」把定下界面和点亮第一格合成一步，
 * 次要出口：改一改（说一句话改）、换个平台、先用示例数据看看、以后再接。确认过以后只留结果（名字是文字，不再播动画）。
 */
import { useId, useState, type CSSProperties } from "react";
import { Plus } from "lucide-react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";
import { WORK_ROLE_LABEL, type HatchThen, type OnboardingNoteDetails } from "../../../shared/onboarding";
import { hatchCells, planSource, tightCjk } from "../../../shared/hatch";
import { itemLabel } from "@/features/ui-config/model";
import { sectionLine, sourceText } from "@/features/hatch/model";
import type { OnboardingApi } from "./OnboardingContext";
import { Chip, ChipRow } from "./Chips";

type Hatch = NonNullable<OnboardingNoteDetails["hatch"]>;

const grow = (on: boolean, i: number): { className?: string; style?: CSSProperties } => (on ? { className: "hatch-grow", style: { "--hatch-i": i } as CSSProperties } : {});

function Fixed({ children }: { children: string }) {
  return <li className="truncate px-2 py-0.5 text-micro text-ink-4">{children}</li>;
}

/** 迷你预览：侧栏（提上来的入口标出来）+ 首页「今天」的板块（每格的状态） */
function Preview({ hatch, animate }: { hatch: Hatch; animate: boolean }) {
  const promoted = hatch.config.sidebar.promoted.map((x) => (x.kind === "nav" ? `nav:${x.key}` : `app:${x.ref}`));
  const view = { cells: hatchCells({ ui: false, connected: false, ontology: false, rule: false, sample: false }), platform: hatch.platform, ...(hatch.source ? { source: hatch.source } : {}), platforms: [], sessionId: "", current: "hatch" as const };
  const src = sourceText(view);
  return (
    <div className="@container/hatch min-w-0">
    <div data-hatch-preview className="grid min-w-0 grid-cols-1 gap-2 @min-[34rem]/hatch:grid-cols-[minmax(0,11rem)_minmax(0,1fr)]">
      <figure className="m-0 flex min-w-0 flex-col gap-1 rounded-md border border-border-soft bg-surface-2 p-2">
        <figcaption className="px-2 text-micro font-medium text-ink-3">{t("hatch::侧栏")}</figcaption>
        <ul role="list" className="m-0 flex list-none flex-col gap-0.5 p-0">
          <Fixed>{t("新会话")}</Fixed>
          <Fixed>{t("nav::等你处理")}</Fixed>
          {promoted.map((id, i) => (
            <li key={id} {...grow(animate, i)} className={cn("flex min-w-0 items-center gap-1 rounded-xs bg-ok-bg px-2 py-0.5 text-caption font-medium text-ok-fg", grow(animate, i).className)}>
              <Plus aria-hidden className="size-3 shrink-0" />
              <span className="min-w-0 truncate">{itemLabel(id)}</span>
            </li>
          ))}
          <Fixed>{t("ui::会话…")}</Fixed>
          <Fixed>{t("nav::工作空间")}</Fixed>
        </ul>
      </figure>
      <figure className="m-0 flex min-w-0 flex-col gap-1 rounded-md border border-border-soft bg-surface-2 p-2">
        <figcaption className="px-2 text-micro font-medium text-ink-3">{t("hatch::首页「今天」")}</figcaption>
        <ul role="list" className="m-0 flex list-none flex-col gap-1 p-0">
          {hatch.config.today.sections.map((kind, i) => {
            const line = sectionLine(kind, view);
            if (!line) return null;
            const g = grow(animate, promoted.length + i);
            return (
              <li key={kind} data-hatch-section={kind} style={g.style} className={cn("flex min-w-0 flex-col gap-0.5 rounded-md border bg-surface px-2.5 py-1.5", line.state === "lit" ? "border-border-strong" : "border-dashed border-border-soft", g.className)}>
                <span className="flex min-w-0 items-center gap-2">
                  <span className="min-w-0 flex-1 truncate text-caption font-medium text-ink">{itemLabel(kind)}</span>
                  <span className={cn("shrink-0 rounded-xs px-1.5 text-micro", line.state === "lit" ? "bg-ok-bg text-ok-fg" : "bg-hover text-ink-3")}>{line.state === "lit" ? t("hatch::现在就有") : kind === "rule" ? t("hatch::还没亮") : t("hatch::等接通")}</span>
                </span>
                <span className="text-micro break-words text-ink-3">{kind === "pending" ? t("hatch::现在没有要你拍板的事") : kind === "rule" ? t("hatch::建好第一条自动规则后亮起") : src ? tightCjk(t("hatch::接上 {platform} 后亮起", { platform: src })) : t("hatch::接上数据后亮起")}</span>
              </li>
            );
          })}
        </ul>
      </figure>
    </div>
    </div>
  );
}

export function HatchCard({ hatch, ob, active }: { hatch: Hatch; ob: OnboardingApi | null; active: boolean }) {
  const [name, setName] = useState(hatch.name);
  const formId = useId();
  const src = planSource(hatch);
  const busy = ob?.busy ?? null;
  const ready = !!name.trim() && !busy && !!ob?.canSend;
  const go = (then: HatchThen) => ob && ready && void ob.act({ step: "hatch", choice: "accept", name: name.trim(), then }, then);
  // 「你的 Kumi · X」：一句话的概括 / 角色名 / 通用
  const roleName = hatch.summary ?? (hatch.role ? t(WORK_ROLE_LABEL[hatch.role]) : t("hatch::通用"));
  const primary = tightCjk(src.oneClick ? t("就用这个，接上 {platform}", { platform: src.label! }) : src.chat && src.label ? t("就用这个，在对话里接上 {platform}", { platform: src.label }) : t("就用这个，选数据来源"));
  return (
    <section data-hatch-card aria-label={t("hatch::你的 Kumi · {role}", { role: roleName })} className="flex min-w-0 flex-col gap-3 rounded-xl border border-border-soft bg-surface px-4 py-3">
      {active && ob ? (
        <form
          id={formId}
          className="flex min-w-0 flex-col gap-1"
          onSubmit={(e) => {
            e.preventDefault();
            go("platform");
          }}
        >
          <label htmlFor="hatch-name" className="text-micro font-medium text-ink-3">
            {t("hatch::给它起个名字")}
          </label>
          <Input id="hatch-name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} className="h-9 max-w-80 font-serif text-title" aria-describedby="hatch-name-help" />
          <span id="hatch-name-help" className="text-micro text-ink-3">
            {t("hatch::也是工作空间的名字，同事进来看到的就是它")}
          </span>
        </form>
      ) : (
        <h3 className="m-0 min-w-0 truncate font-serif text-title font-medium text-ink">{ob?.state.hatch?.name ?? hatch.name}</h3>
      )}
      <p className="m-0 text-caption text-ink-3">{t("hatch::你的 Kumi · {role}", { role: roleName })}</p>
      <Preview hatch={hatch} animate={active} />
      <p className="m-0 text-caption text-ink-3">{t("hatch::会存成团队默认的界面（第 1 版）；之后随时说一句就能改、能撤回")}</p>
      {active && ob && (
        <div className="flex flex-col gap-2">
          <ChipRow label={t("hatch::就用这个吗")}>
            <Chip primary label={primary} busy={busy === "platform"} disabled={!ready} form={formId} />
            {/* 在对话里接的来源：也能先上传一份导出的表格，和主按钮放在一起 */}
            {src.chat && <Chip label={t("上传表格")} busy={busy === "upload"} disabled={!ready} onClick={() => go("upload")} />}
            <Chip label={t("改一改")} busy={busy === "edit"} disabled={!ready} onClick={() => go("edit")} />
          </ChipRow>
          <div role="group" aria-label={t("hatch::其他选择")} className="flex flex-wrap items-center gap-1.5">
            {/* 没有首选来源时主按钮就是选数据来源，不再重复「换个平台」 */}
            {src.label && <Chip label={t("换个平台")} busy={busy === "choose"} disabled={!ready} onClick={() => go("choose")} />}
            <Chip label={t("先用示例数据看看")} busy={busy === "sample"} disabled={!ready} onClick={() => go("sample")} />
            <Chip ghost label={t("以后再接")} busy={busy === "later"} disabled={!ready} onClick={() => go("later")} />
          </div>
          <p className="m-0 text-micro text-ink-3">{src.chat ? t("hatch::Kumi 会在这段对话里一步步带你接上，只读，不会改你的任何设置") : t("hatch::只读授权，不会改你的任何设置")}</p>
        </div>
      )}
    </section>
  );
}
