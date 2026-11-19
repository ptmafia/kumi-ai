import { useState } from "react";
import type { AttrPatch, LpEditorHandle } from "@ptengine/lp-editor";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { t } from "@/lib/i18n";

export type ActionType = "none" | "url" | "anchor" | "tel" | "mailto";

/** href → 动作类型与裸值（tel:/mailto:/# 去掉前缀） */
export function actionOf(href: string | undefined): { type: ActionType; value: string } {
  if (!href || href === "#") return { type: "none", value: "" };
  if (href.startsWith("tel:")) return { type: "tel", value: href.slice(4) };
  if (href.startsWith("mailto:")) return { type: "mailto", value: href.slice(7) };
  if (href.startsWith("#")) return { type: "anchor", value: href.slice(1) };
  return { type: "url", value: href };
}

export function hrefOf(type: ActionType, value: string): string | null {
  const v = value.trim();
  switch (type) {
    case "none":
      return "#";
    case "url":
      return v || "#";
    case "anchor":
      return v ? `#${v}` : "#";
    case "tel":
      return v ? `tel:${v.replace(/\s+/g, "")}` : "#";
    case "mailto":
      return v ? `mailto:${v}` : "#";
  }
}

/** 埋点名 ⇄ data-pt-track（包只收 { eventName, properties[] } 形状的 JSON） */
export function trackNameOf(raw: string | undefined): string {
  if (!raw) return "";
  try {
    const v = JSON.parse(raw) as { eventName?: unknown };
    return typeof v.eventName === "string" ? v.eventName : "";
  } catch {
    return "";
  }
}
export const trackAttr = (name: string): string | null => (name.trim() ? JSON.stringify({ eventName: name.trim(), properties: [] }) : null);

/**
 * 动作页签（inspectorSlot 的 action）：按钮 / 链接点了去哪（网址、页内位置、电话、邮件，可在新窗口打开）、按钮说明、埋点名（数据页按它统计点击，
 * 页面检查的「埋点」看它）。只有按钮与链接（<a>）能设跳转：发布的页面不带额外脚本，别的元素的点击跳转做不到，所以不给。
 */
export function ActionPanel({ handle }: { handle: LpEditorHandle }) {
  const id = handle.inspector().targetId;
  const view = id ? handle.actionAttrs(id) : null;
  // 刚选了类型、还没填值（网址 / 电话 / 邮件 / 位置）：先只在面板里切过去，填了值才写进页面
  const [picked, setPicked] = useState<{ id: string; type: ActionType } | null>(null);
  if (!id || !view) return <p className="m-0 px-3 py-4 text-caption text-ink-3">{t("选中一个元素再设置点击动作。")}</p>;
  const write = (patch: AttrPatch) => {
    setPicked(null);
    handle.setElementAttrs([{ id, patch }]);
  };
  const isLink = view.tag === "a";
  const saved = actionOf(view.attrs.href);
  const action = picked?.id === id && picked.type !== saved.type ? { type: picked.type, value: "" } : saved;
  const anchors = handle.anchorTargets();
  return (
    <div className="flex flex-col gap-4 px-3 py-3" data-lp-action-panel key={id}>
      {isLink ? (
        <section className="flex flex-col gap-2">
          <h3 className="m-0 text-micro font-medium text-ink-3">{t("点击后")}</h3>
          <Select
            value={action.type}
            onValueChange={(v) => {
              const type = v as ActionType;
              if (type === "none") write({ href: "#", target: null, rel: null });
              else setPicked({ id, type });
            }}
          >
            <SelectTrigger className="h-7 text-caption" aria-label={t("点击后")} data-lp-action-type>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">{t("不跳转")}</SelectItem>
              <SelectItem value="url">{t("打开网址")}</SelectItem>
              <SelectItem value="anchor">{t("跳到页面里的位置")}</SelectItem>
              <SelectItem value="tel">{t("拨打电话")}</SelectItem>
              <SelectItem value="mailto">{t("发邮件")}</SelectItem>
            </SelectContent>
          </Select>
          {action.type === "anchor" ? (
            anchors.length ? (
              <Select value={action.value} onValueChange={(v) => write({ href: hrefOf("anchor", v) })}>
                <SelectTrigger className="h-7 text-caption" aria-label={t("跳到哪里")}>
                  <SelectValue placeholder={t("选一个位置")} />
                </SelectTrigger>
                <SelectContent>
                  {anchors.map((a) => (
                    <SelectItem key={a.value} value={a.value}>
                      {a.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <p className="m-0 text-micro text-ink-3">{t("页面里还没有锚点：选中要跳到的区块，在「设置」里填锚点名。")}</p>
            )
          ) : action.type !== "none" ? (
            <CommitInput
              key={`${id}:${action.type}`}
              label={action.type === "url" ? t("网址") : action.type === "tel" ? t("电话号码") : t("邮箱地址")}
              placeholder={action.type === "url" ? "https://" : action.type === "tel" ? "+81 3-1234-5678" : "name@example.com"}
              value={action.value}
              onCommit={(v) => write({ href: hrefOf(action.type, v) })}
              data="href"
            />
          ) : null}
          {action.type === "url" && (
            <label className="flex items-center gap-2 text-caption text-ink-2">
              <Switch checked={view.attrs.target === "_blank"} onCheckedChange={(on) => write({ target: on ? "_blank" : null, rel: on ? "noopener" : null })} />
              {t("在新窗口打开")}
            </label>
          )}
        </section>
      ) : (
        <p className="m-0 rounded-md bg-surface-2 px-2.5 py-2 text-micro text-ink-3">{t("只有按钮和链接能设置点击跳转。图片要能点，可以先放一个按钮，再把图片放进按钮所在的容器。")}</p>
      )}
      {isLink && (
        <CommitInput
          key={`${id}:desc`}
          label={t("按钮说明")}
          placeholder={t("例如：首屏主按钮，领取试用装")}
          value={view.attrs["data-pt-description"] ?? ""}
          onCommit={(v) => write({ "data-pt-description": v.trim() || null })}
          help={t("给 AI 和同事看的，不显示在页面上。")}
          data="description"
        />
      )}
      <CommitInput
        key={`${id}:track`}
        label={t("埋点名")}
        placeholder={t("例如：hero_cta")}
        value={trackNameOf(view.attrs["data-pt-track"])}
        onCommit={(v) => write({ "data-pt-track": trackAttr(v) })}
        help={t("点了就记一次，数据页按这个名字统计点击。")}
        data="track"
      />
    </div>
  );
}

function CommitInput({ label, value, placeholder, help, onCommit, data }: { label: string; value: string; placeholder?: string; help?: string; onCommit: (v: string) => void; data: string }) {
  const [draft, setDraft] = useState(value);
  const commit = () => draft !== value && onCommit(draft);
  return (
    <label className="flex flex-col gap-1 text-caption text-ink-2">
      {label}
      <Input
        className="h-7 text-caption"
        value={draft}
        placeholder={placeholder}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
          if (e.key === "Escape") setDraft(value);
        }}
        data-lp-action-input={data}
      />
      {help && <span className="text-micro text-ink-3">{help}</span>}
    </label>
  );
}
