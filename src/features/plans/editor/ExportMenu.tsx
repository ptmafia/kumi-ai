import { useState } from "react";
import { toast } from "sonner";
import { ChevronDown, Download, FileCode2, FileSpreadsheet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import { inlineMedia } from "@/features/landing-pages/editor/PreviewPane";
import { wireframeRender } from "../api";
import { csvFile, downloadText, exportFileName, messagingCsvRows, outlineCsvRows } from "../exportModel";
import { usePlanEditor } from "./context";

type Kind = "html" | "outline" | "messaging";

/** 三种导出（线框 HTML / 构成 CSV / 诉求 CSV）：哪一种还没有内容时不可点并说明 */
export function useExport() {
  const { record } = usePlanEditor();
  const [busy, setBusy] = useState<Kind | null>(null);
  const d = record.draft;
  const disabled: Record<Kind, string | null> = {
    html: d.wireframe.sections.length ? null : t("还没有线框"),
    outline: d.outline.sections.length ? null : t("还没有构成"),
    messaging: d.messaging.personas.length || d.messaging.copies.length ? null : t("还没有诉求设计"),
  };
  const run = async (kind: Kind) => {
    if (busy || disabled[kind]) return;
    setBusy(kind);
    try {
      if (kind === "html") {
        const r = await wireframeRender(record.id);
        // 图片资产地址要登录才能取：导出的文件里换成 data: 地址，离线打开也看得到图
        downloadText(await inlineMedia(r.html), exportFileName(record.name, t("线框"), "html"), "text/html;charset=utf-8");
      } else if (kind === "outline") downloadText(csvFile(outlineCsvRows(d, record.name)), exportFileName(record.name, t("plan-act::构成"), "csv"), "text/csv;charset=utf-8");
      else downloadText(csvFile(messagingCsvRows(d, record.name)), exportFileName(record.name, t("plan-act::诉求设计"), "csv"), "text/csv;charset=utf-8");
    } catch (e) {
      toast.error(t("没导出来：{error}", { error: (e as Error).message }));
    } finally {
      setBusy(null);
    }
  };
  return { busy, disabled, run };
}

/** 菜单项（线框工具条的「导出」与顶栏「更多」共用） */
export function ExportItems({ ex }: { ex: ReturnType<typeof useExport> }) {
  const item = (kind: Kind, Icon: typeof FileCode2, label: string) => (
    <DropdownMenuItem key={kind} disabled={!!ex.disabled[kind] || !!ex.busy} onSelect={() => void ex.run(kind)} data-export={kind} title={ex.disabled[kind] ?? undefined}>
      {ex.busy === kind ? <Spinner className="size-3.5" /> : <Icon />}
      <span className="flex min-w-0 flex-col">
        <span>{label}</span>
        {ex.disabled[kind] && <span className="text-micro text-ink-3">{ex.disabled[kind]}</span>}
      </span>
    </DropdownMenuItem>
  );
  return (
    <>
      <DropdownMenuLabel>{t("导出")}</DropdownMenuLabel>
      {item("html", FileCode2, t("线框 HTML"))}
      {item("outline", FileSpreadsheet, t("构成 CSV"))}
      {item("messaging", FileSpreadsheet, t("诉求设计 CSV"))}
    </>
  );
}

/** 放进别的菜单里用（顶栏「更多」） */
export function ExportSection() {
  const ex = useExport();
  return <ExportItems ex={ex} />;
}

export function ExportMenu() {
  const ex = useExport();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="secondary" size="sm" data-export-menu>
          {ex.busy ? <Spinner className="size-3.5" /> : <Download />}
          {t("导出")}
          <ChevronDown className="size-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <ExportItems ex={ex} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
