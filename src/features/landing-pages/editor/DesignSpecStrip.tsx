import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Palette } from "lucide-react";
import type { LandingPageDesignSpec } from "../../../../shared/landing-pages/api.ts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { joinList, t } from "@/lib/i18n";
import { applyDesignSpecToPage, getDesignSpec } from "@/features/design-spec/api";
import { DesignSpecPicker, useDesignSpecOptions, type SpecChoice } from "@/features/design-spec/DesignSpecPicker";
import { updateLandingSettings } from "../api";
import { declareSpecFonts } from "./designSpecFonts";
import type { LpEditor } from "./useLpEditor";

type ApiErr = Error & { status?: number; code?: string };
/** 编辑器空闲多久（没有 AI 在跑）才声明新建时套的规范字体 */
const PENDING_FONTS_IDLE_MS = 2500;

/**
 * 编辑器 AI 面板顶上的一行「设计规范」（设计 2026-11-19 §4「编辑器 AI 面板『套用设计规范』」「页面上提示『套用最新规范』」）：
 *   - 页面记着的规范改过了（版本更新）：「「X」改过了 · 套用最新」——不自动改页面；
 *   - 「套用设计规范…」：选一套（默认页面记着的那套，没有就最近的一套）→ 一笔改动：颜色写进主题（服务端 AI 编辑层事务，记一条可撤回的修订，
 *     编辑器应用同一组 op 进撤销栈）+ 字体声明（Google 目录里有的；没找到的提示）；提示里的「撤回」把这两步一起撤掉，⌘Z 也行。
 *   - 新建时套了规范、字体还没声明的页面（designSpecFontsPending）：编辑器第一次打开时声明字体，声明完清掉标记。
 * 工作空间还没有能用的规范、页面也没记着规范时这一行不出现（AI 面板原样）。
 */
export function DesignSpecStrip({ pageId, ed }: { pageId: string; ed: LpEditor }) {
  const { record, handle } = ed;
  const [spec, setSpec] = useState<LandingPageDesignSpec | null>(record?.designSpec ?? null);
  const options = useDesignSpecOptions(ed.canEdit);
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState<SpecChoice>(null);
  const [busy, setBusy] = useState(false);
  const pendingDone = useRef(false);

  useEffect(() => setSpec(record?.designSpec ?? null), [record?.designSpec]);

  // 新建时套了规范：字体等编辑器第一次打开再声明（服务端写不了 Google 字体链接）；只做一次。
  // 从一句话建的主路径上，编辑器打开时 AI 还在逐块写页面（编辑器被 AI 锁着，声明会被拦下；AI 面板接上会话、报「在跑」也要一会儿）：
  // 编辑器空闲一小段时间、确认没在跑之后再声明；AI 一跑就取消，这一轮结束后重新计时
  const aiBusy = ed.locked || ed.aiRunning;
  const busyRef = useRef(aiBusy);
  busyRef.current = aiBusy;
  const draftRef = useRef(ed.draft);
  draftRef.current = ed.draft;
  useEffect(() => {
    if (!handle || !record || pendingDone.current || aiBusy || !ed.canEdit || !record.settings.designSpecFontsPending || !record.settings.designSpecId) return;
    // 卸载 / 依赖变了：在途的这次作废（不提示、不清标记），下次重来
    let cancelled = false;
    const abandon = () => void (pendingDone.current = false);
    const timer = setTimeout(() => {
      if (busyRef.current || handle.aiLocked() || pendingDone.current) return;
      pendingDone.current = true;
      void (async () => {
        try {
          const s = await getDesignSpec(record.settings.designSpecId!);
          if (cancelled || busyRef.current) return abandon();
          const f = await declareSpecFonts(handle, s.fonts.map((x) => x.family));
          // 正好又被 AI 锁上：这次没做，标记留着，解锁后再来
          if (cancelled || f.skipped) return abandon();
          if (f.missed.length) toast.warning(t("设计规范里的这些字体没找到，页面先用默认字体：{names}", { names: joinList(f.missed) }));
          // 字体声明先存进草稿，存好了再清标记（冲突 / 没存上时标记留着，下次打开还会声明）
          await draftRef.current.flush();
          if (cancelled) return abandon();
          await updateLandingSettings(pageId, { designSpecFontsPending: false });
        } catch {
          /* 读不到规范、草稿没存上或设置没写上：标记留着，下次再试 */
          abandon();
        }
      })();
    }, PENDING_FONTS_IDLE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [handle, record, ed.canEdit, pageId, aiBusy]);

  if (!ed.canEdit || !record) return null;
  const usable = options.specs ?? [];
  if (!spec && !usable.length) return null;
  const locked = ed.locked || ed.aiRunning || !handle;

  const apply = async (specId: string) => {
    if (!handle || busy) return;
    setBusy(true);
    try {
      // 先存掉编辑器里没存的改动（与 AI 面板发消息前同一条规则）
      try {
        await ed.draft.flush();
      } catch (e) {
        const conflict = (e as ApiErr).status === 409;
        toast.error(conflict ? t("内容在别处改过了，重新载入后再套用") : t("你的修改还没存好，没有套用：{error}", { error: (e as Error).message }));
        return;
      }
      const baseRev = ed.draft.currentRev();
      const r = await applyDesignSpecToPage(pageId, specId, baseRev);
      const before = handle.history().version;
      if (r.changed) ed.onEdited({ assetId: pageId, module: "landing_page", rev: r.rev, baseRev, label: r.label, ops: r.ops });
      const fonts = await declareSpecFonts(handle, r.fonts);
      const steps = Math.max(0, handle.history().version - before);
      // 「撤回」只撤这次的步数：之后又有改动（版本号变了）就不给，提示用 ⌘Z
      const after = handle.history().version;
      const undo = () => {
        if (handle.history().version !== after) return void toast.info(t("之后又改过了，用 ⌘Z 一步步撤回"));
        Array.from({ length: steps }).forEach(() => handle.undo());
      };
      setSpec(r.designSpec);
      setOpen(false);
      const name = r.designSpec?.name ?? "";
      const nothing = !r.changed && !fonts.declared.length;
      toast.success(nothing ? t("已经是「{name}」的配色和字体，没有要改的", { name }) : t("已套用设计规范「{name}」", { name }), {
        ...(fonts.missed.length ? { description: t("这些字体没找到，页面先用默认字体：{names}", { names: joinList(fonts.missed) }) } : {}),
        ...(steps > 0 ? { action: { label: t("撤回"), onClick: undo } } : {}),
      });
    } catch (e) {
      const err = e as ApiErr;
      toast.error(err.code === "stale_rev" ? t("内容在别处改过了，重新载入后再套用") : t("没能套用设计规范：{error}", { error: err.message }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-9 shrink-0 items-center gap-2 border-b border-divider px-4 py-1.5" data-lp-design-spec={spec?.stale ? "stale" : spec ? "on" : "off"}>
      <Palette aria-hidden className="size-3.5 shrink-0 text-ink-3" />
      <span className="min-w-0 flex-1 truncate text-caption text-ink-2" title={spec?.name}>
        {spec ? (spec.stale ? t("「{name}」改过了", { name: spec.name }) : t("设计规范 · {name}", { name: spec.name })) : t("还没套用设计规范")}
      </span>
      {spec?.stale ? (
        <Button size="sm" variant="secondary" disabled={locked || busy} onClick={() => void apply(spec.id)} data-lp-spec-latest>
          {busy && <Spinner className="size-3" />}
          {t("套用最新")}
        </Button>
      ) : null}
      {usable.length > 0 && (
        <Button
          size="sm"
          variant="ghost"
          disabled={locked || busy}
          onClick={() => {
            setChoice(spec && usable.some((o) => o.id === spec.id) ? spec.id : null);
            setOpen(true);
          }}
          data-lp-spec-open
        >
          {spec ? t("换一套…") : t("套用设计规范…")}
        </Button>
      )}
      <Dialog open={open} onOpenChange={(v) => !busy && setOpen(v)}>
        <DialogContent size="sm" data-lp-spec-dialog>
          <DialogHeader>
            <DialogTitle>{t("套用设计规范")}</DialogTitle>
            <DialogDescription>{t("把规范的颜色写进页面主题（brand-1…N、主色、强调色），声明它的字体。是一笔改动，可以撤回；已发布的页面重新发布后才会变。")}</DialogDescription>
          </DialogHeader>
          <DialogBody>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="lp-spec-pick">{t("设计规范")}</Label>
              <DesignSpecPicker id="lp-spec-pick" value={choice} onChange={setChoice} specs={usable} latestId={options.latestId} />
            </div>
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)} disabled={busy}>
              {t("取消")}
            </Button>
            <Button
              disabled={busy || locked}
              onClick={() => {
                const id = choice && choice !== "none" ? choice : options.latestId && usable.some((o) => o.id === options.latestId) ? options.latestId : usable[0]?.id;
                if (id) void apply(id);
              }}
              data-lp-spec-apply
            >
              {busy && <Spinner className="size-3.5" />}
              {t("套用")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
