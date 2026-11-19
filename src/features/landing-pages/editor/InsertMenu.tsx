import { ChevronDown, Heading, Image, LayoutTemplate, MousePointerClick, Plus, Shapes, Square, Type } from "lucide-react";
import type { InsertKind, LpEditorHandle } from "@ptengine/lp-editor";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { t } from "@/lib/i18n";
import { insertItems, type InsertItem } from "./controller";

export type MediaKind = "image" | "video" | "gif";

/** 落点预告（insertPlacement）：插在选中元素后面 / 选中容器的末尾 / 新起一个区块 */
function placementHint(handle: LpEditorHandle | null, kind: InsertKind): string {
  if (!handle) return "";
  const p = handle.insertPlacement(kind);
  if (p.position === "new-section") return t("会新起一个区块放在页尾");
  if (p.position === "inside-end") return t("会放进选中容器的末尾");
  return t("会放在选中元素后面");
}

/**
 * 顶栏的插入组（静态稿 06：标题 ▾ / 正文 / 区块 / 容器 / 按钮 / 图片 / 图形 ▾，其余在「更多」）：
 * 一律按选区落点插入（lp-editor insertAt，落点由包算），插完选中新元素；图片 / 视频 / 动图先问地址（上传或链接）；图形进拖画模式。
 * 窄时（compact）整组收成一个「插入」菜单。
 */
export function InsertMenu({ handle, disabled, compact, onMedia }: { handle: LpEditorHandle | null; disabled: boolean; compact: boolean; onMedia: (kind: MediaKind) => void }) {
  const items = insertItems();
  const run = (item: InsertItem) => {
    if (!handle) return;
    if (item.group === "shape") return handle.startDraw(item.shape);
    if (item.needsSrc) return onMedia(item.kind as MediaKind);
    handle.insertAt(item.kind);
  };
  const byKey = (k: string) => items.find((i) => i.key === k)!;
  const menuItems = (list: InsertItem[]) =>
    list.map((i) => (
      <DropdownMenuItem key={i.key} data-lp-insert={i.key} onSelect={() => run(i)} title={i.group === "shape" ? t("在画布上拖出图形") : placementHint(handle, i.kind)}>
        {i.label}
      </DropdownMenuItem>
    ));
  const textItems = items.filter((i) => i.group === "text" && i.key !== "p");
  const shapeItems = items.filter((i) => i.group === "shape");
  const more = items.filter((i) => ["link", "video", "gif"].includes(i.key) || i.group === "component");

  if (compact)
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="secondary" size="sm" disabled={disabled} data-lp-insert-menu>
            <Plus />
            {t("插入")}
            <ChevronDown className="size-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="max-h-[70vh] w-52 overflow-y-auto">
          <DropdownMenuLabel className="text-micro font-medium text-ink-3">{t("文字")}</DropdownMenuLabel>
          {menuItems(items.filter((i) => i.group === "text"))}
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="text-micro font-medium text-ink-3">{t("布局与元素")}</DropdownMenuLabel>
          {menuItems(items.filter((i) => i.group === "basic" || i.group === "media"))}
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="text-micro font-medium text-ink-3">{t("组件")}</DropdownMenuLabel>
          {menuItems(items.filter((i) => i.group === "component"))}
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="text-micro font-medium text-ink-3">{t("图形")}</DropdownMenuLabel>
          {menuItems(shapeItems)}
        </DropdownMenuContent>
      </DropdownMenu>
    );

  const flat = (key: string, Icon: typeof Type) => {
    const i = byKey(key);
    return (
      <Button key={key} variant="ghost" size="sm" disabled={disabled} data-lp-insert={key} onClick={() => run(i)} title={i.group !== "shape" ? placementHint(handle, i.kind) : undefined}>
        <Icon />
        {i.label}
      </Button>
    );
  };
  return (
    <div role="group" aria-label={t("插入")} className="flex shrink-0 items-center rounded-md bg-surface-2 p-0.5" data-lp-insert-group>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="sm" disabled={disabled} data-lp-insert-menu="heading">
            <Heading />
            {t("标题")}
            <ChevronDown className="size-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-44">
          {menuItems(textItems)}
        </DropdownMenuContent>
      </DropdownMenu>
      {flat("p", Type)}
      {flat("section", LayoutTemplate)}
      {flat("container", Square)}
      {flat("button", MousePointerClick)}
      {flat("image", Image)}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="sm" disabled={disabled} data-lp-insert-menu="shape">
            <Shapes />
            {t("图形")}
            <ChevronDown className="size-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-40">
          {menuItems(shapeItems)}
        </DropdownMenuContent>
      </DropdownMenu>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-sm" disabled={disabled} aria-label={t("更多元素")} title={t("更多元素")} data-lp-insert-menu="more">
            <Plus />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-48">
          {menuItems(more.filter((i) => i.group !== "component"))}
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="text-micro font-medium text-ink-3">{t("组件")}</DropdownMenuLabel>
          {menuItems(more.filter((i) => i.group === "component"))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
