import { forwardRef, useImperativeHandle, useRef } from "react";
import { Plus } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dot } from "@/features/domains/DomainStatus";
import { t } from "@/lib/i18n";
import type { AddressOption } from "./addressModel";

/** 下拉里「Kumi 地址」与「添加域名…」的取值（域名 id 都以 domain_ 开头，不会撞） */
export const KUMI = "__kumi";
const ADD = "__add";

/**
 * 发布页地址行 `[域名 ▾] / [路径]`（设计 2026-11-22-domains.md §3.3、§7 E；静态稿 p1-05）：
 *   - 下拉：Kumi 地址（默认）/ 你的域名（可用的，右边写所属档案）/ 接入中的（置灰 + 状态，不能选）/「添加域名…」（原地打开添加对话框）；
 *   - 右边：选 Kumi 地址时是地址里的名字（slug），选了域名是路径（留空 = 根路径）。
 * 键盘：下拉用方向键 / 回车；输入框回车 = 保存，Esc = 改回去（由外面处理 onKeyDown）。
 */
export const DomainPathField = forwardRef<
  HTMLInputElement,
  {
    options: { usable: AddressOption[]; pending: AddressOption[] };
    value: string | null;
    onValue: (id: string | null) => void;
    /** 不给 = 不能添加（没有编辑权限、到上限） */
    onAdd?: () => void;
    kumiHint?: string;
    profileName: (id: string | null) => string | null;
    input: string;
    onInput: (v: string) => void;
    onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => void;
    invalid: boolean;
    describedBy: string;
    disabled?: boolean;
    /** 选 Kumi 地址时右边没有可改的名字（导入审阅：页面还没建好）：输入框只读、写这句 */
    kumiPlaceholder?: string;
    /** 下拉开合（发布页「发布到我的域名」从外面展开）；不给 = 自己管 */
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    /** 选好之后焦点给谁：返回 true = 调用方已放好焦点（例如「发到新地址」按钮），不再落到路径格 */
    focusAfterPick?: () => boolean;
  }
>(function DomainPathField({ options, value, onValue, onAdd, kumiHint, profileName, input, onInput, onKeyDown, invalid, describedBy, disabled, kumiPlaceholder, open, onOpenChange, focusAfterPick }, ref) {
  const selected = value ? [...options.usable, ...options.pending].find((o) => o.id === value) : null;
  // 选好之后焦点落到路径格（下拉关闭时 Radix 默认把焦点还给触发器）；选「添加域名…」时不抢（对话框自己管焦点）
  const inputRef = useRef<HTMLInputElement>(null);
  useImperativeHandle(ref, () => inputRef.current!, []);
  const picked = useRef(false);
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1.15fr)_auto_minmax(0,1fr)] items-center gap-1.5" data-lp-address-row>
      <Select
        value={value ?? KUMI}
        disabled={disabled}
        {...(onOpenChange ? { open: !!open, onOpenChange } : {})}
        onValueChange={(v) => {
          if (v === ADD) return onAdd?.();
          picked.current = true;
          onValue(v === KUMI ? null : v);
        }}
      >
        <SelectTrigger aria-label={t("发布到哪个域名")} className="w-full min-w-0" title={selected?.host} data-lp-domain-picker>
          <SelectValue />
        </SelectTrigger>
        <SelectContent
          className="max-w-[min(26rem,calc(100vw-2rem))]"
          collisionPadding={16}
          onCloseAutoFocus={(e) => {
            if (!picked.current) return;
            picked.current = false;
            e.preventDefault();
            if (!focusAfterPick?.()) inputRef.current?.focus();
          }}
        >
          <SelectGroup>
            <SelectLabel>{t("Kumi 提供")}</SelectLabel>
            <SelectItem value={KUMI} hint={kumiHint} data-lp-domain-option="kumi">
              {t("Kumi 地址")}
            </SelectItem>
          </SelectGroup>
          {(options.usable.length > 0 || options.pending.length > 0) && (
            <>
              <SelectSeparator />
              <SelectGroup>
                <SelectLabel>{t("你的域名")}</SelectLabel>
                {options.usable.map((o) => (
                  <SelectItem key={o.id} value={o.id} hint={o.tone === "ok" ? (profileName(o.profileAssetId) ?? undefined) : o.status} data-lp-domain-option={o.id}>
                    <span className="block max-w-[16rem] truncate" title={o.host} data-user-content>
                      {o.label}
                    </span>
                  </SelectItem>
                ))}
                {options.pending.map((o) => (
                  <SelectItem
                    key={o.id}
                    value={o.id}
                    disabled
                    hint={
                      <span className="inline-flex items-center gap-1.5">
                        <Dot tone={o.tone} />
                        {o.status}
                      </span>
                    }
                    data-lp-domain-option={o.id}
                    data-pending
                  >
                    <span className="block max-w-[14rem] truncate" title={o.host} data-user-content>
                      {o.label}
                    </span>
                  </SelectItem>
                ))}
              </SelectGroup>
            </>
          )}
          {onAdd && (
            <>
              <SelectSeparator />
              <SelectItem value={ADD} data-lp-domain-add>
                <span className="inline-flex items-center gap-1.5">
                  <Plus aria-hidden className="size-3.5" />
                  {t("添加域名…")}
                </span>
              </SelectItem>
            </>
          )}
        </SelectContent>
      </Select>
      <span aria-hidden className="text-ui text-ink-3">
        /
      </span>
      <Input
        ref={inputRef}
        value={!value && kumiPlaceholder ? "" : input}
        disabled={disabled || (!value && !!kumiPlaceholder)}
        maxLength={value ? 255 : 50}
        spellCheck={false}
        autoCapitalize="off"
        autoComplete="off"
        placeholder={value ? t("留空 = 根路径") : (kumiPlaceholder ?? t("地址里的名字"))}
        aria-label={value ? t("路径") : t("地址里的名字")}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        onChange={(e) => onInput(e.target.value)}
        onKeyDown={onKeyDown}
        className="min-w-0 font-mono"
        data-lp-path-input
      />
    </div>
  );
});
