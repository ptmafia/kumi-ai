import { useRef, useState, type ComponentType, type KeyboardEvent, type ReactNode } from "react";
import { ArrowUpRight, Plus, ShieldCheck, Sparkles, TriangleAlert, X } from "lucide-react";
import { KIND_ICON as ASSET_ICON } from "@/features/assets/assetIcon";
import type { Bootstrap } from "../../../../shared/types";
import { capabilityKey, type CapabilityKind, type CapabilityOption, type CapabilityRef } from "../../../../shared/agent-draft.ts";
import { normalize } from "../../../../shared/match.ts";
import { Pick } from "@/components/Field";
import { SearchInput } from "@/components/SearchInput";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { go } from "@/app/useRoute";
import { useIntegrationConnections } from "@/features/connections/integrations/api";
import { connectionState } from "@/features/connections/integrations/model";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { AvatarPicker } from "../avatar/AvatarPicker";
import { LIMITS } from "../model";
import { applyModelChoice, modelChoiceValue, providerOptions } from "../runtime";
import { StarterChips } from "../StarterChips";
import { Switch } from "@/components/ui/switch";
import { DRAFT_PERMISSION_SWITCHES } from "../../../../shared/agent-draft.ts";
import { FIELD_LABEL } from "../model";
import { AppGapNote, SandboxGapNote, appGapOf } from "../appReadiness";
import { capabilityName, hasCapability, optionalLeft, permissionSummary, reasoningSupported, setPermission, toggleCapability, type CardErrors, type CardState } from "./createModel";
import { EvalCasesRow, RunRow, TemplatesRow } from "./DraftInitRows";

/** 能力的类型图标与资产库同一套（assetIcon.ts）；内置能力另用 Sparkles */
const KIND_ICON: Record<CapabilityKind, ComponentType<{ className?: string }>> = { skill: ASSET_ICON.skill, tool: ASSET_ICON.tool, mcp: ASSET_ICON.mcp, integration: ASSET_ICON.integration, ontology: ASSET_ICON.ontology, agent: ASSET_ICON.agent, builtin: Sparkles };
const KIND_TITLE: Record<CapabilityKind, string> = {
  skill: t("kind::技能"),
  tool: t("kind::工具"),
  mcp: t("MCP 服务"),
  integration: t("系统集成"),
  ontology: t("本体"),
  agent: t("其他 Agent"),
  builtin: t("内置能力"),
};
const KIND_ORDER: CapabilityKind[] = ["builtin", "ontology", "skill", "tool", "integration", "mcp", "agent"];

export const cardFieldId = (f: string) => `agent-create-${f}`;

/**
 * 摘要卡（spec 2026-10-09-agent-create §2.2）：起草的结果或手动填写，每一项原地改。
 * 能力芯片只来自 options（允许用的，与起草目录同一套规则）；没接入的只出现在「建议连接」里。
 */
export function DraftCard({
  card,
  onChange,
  errors,
  options,
  data,
  promptOpen,
  onPromptOpen,
}: {
  card: CardState;
  onChange: (c: CardState) => void;
  errors: CardErrors;
  options: CapabilityOption[];
  data: Bootstrap;
  promptOpen: boolean;
  onPromptOpen: (open: boolean) => void;
}) {
  const set = <K extends keyof CardState>(k: K, v: CardState[K]) => onChange({ ...card, [k]: v });
  const chips = card.capabilities.map((ref) => ({ ref, name: capabilityName(ref, options) })).filter((x): x is { ref: CapabilityRef; name: string } => !!x.name);
  const integrationIds = chips.filter((c) => c.ref.kind === "integration").map((c) => c.ref.id);
  const conns = useIntegrationConnections(integrationIds);
  const more = optionalLeft(card)
    .map((ref) => ({ ref, name: capabilityName(ref, options) }))
    .filter((x): x is { ref: CapabilityRef; name: string } => !!x.name);
  const needConnect = chips.filter((c) => c.ref.kind === "integration" && connectionState(conns.map[c.ref.id]) === "disconnected" && conns.map[c.ref.id]?.scope === "user");
  // 全空间凭据的集成还没设置凭据 / 要重新授权：调用会失败，写明并给「去设置」（建议连接的另一种情况）
  const needSetup = chips.filter((c) => c.ref.kind === "integration" && ((connectionState(conns.map[c.ref.id]) === "disconnected" && conns.map[c.ref.id]?.scope !== "user") || connectionState(conns.map[c.ref.id]) === "reauth"));
  return (
    <article aria-label={t("Agent 草稿")} className="flex flex-col rounded-lg border border-border-soft bg-surface" data-draft-card>
      <header className="flex items-start gap-3 border-b border-divider p-4">
        <AvatarPicker id={cardFieldId("avatar")} name={card.name} value={{ color: card.color, avatar: card.avatar }} onChange={(v) => onChange({ ...card, color: v.color, avatar: v.avatar })} />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <Input
            id={cardFieldId("name")}
            aria-label={t("名称")}
            aria-invalid={errors.name ? true : undefined}
            value={card.name}
            maxLength={LIMITS.name}
            placeholder={t("给它起个名字，例如：活动策划助手")}
            className="h-9 border-transparent bg-transparent px-1.5 font-serif text-heading font-semibold shadow-none hover:border-border-soft focus-visible:border-border-strong"
            onChange={(e) => set("name", e.target.value)}
          />
          {errors.name && <FieldError className="px-1.5">{errors.name}</FieldError>}
          <Input
            id={cardFieldId("description")}
            aria-label={t("一句话介绍")}
            value={card.description}
            maxLength={LIMITS.description}
            placeholder={t("一句话介绍（可选）")}
            className="h-7 border-transparent bg-transparent px-1.5 text-caption text-ink-2 shadow-none hover:border-border-soft focus-visible:border-border-strong"
            onChange={(e) => set("description", e.target.value)}
          />
        </div>
        <StatusPill tone="neutral" icon={null} className="shrink-0">
          {card.source === "draft" ? t("起草稿") : t("手动填写")}
        </StatusPill>
      </header>
      <Row label={FIELD_LABEL.prompt} htmlFor={promptOpen ? cardFieldId("prompt") : undefined}>
        {promptOpen ? (
          <div className="flex flex-col gap-1.5">
            <Textarea
              id={cardFieldId("prompt")}
              autoFocus
              rows={10}
              value={card.prompt}
              maxLength={LIMITS.prompt}
              aria-invalid={errors.prompt ? true : undefined}
              aria-describedby={errors.prompt ? `${cardFieldId("prompt")}-error` : undefined}
              placeholder={t("写一句话说明它要做的事；越具体，结果越好。")}
              onChange={(e) => set("prompt", e.target.value)}
            />
            {errors.prompt && <FieldError id={`${cardFieldId("prompt")}-error`}>{errors.prompt}</FieldError>}
            <Button variant="link" size="sm" className="self-start" onClick={() => onPromptOpen(false)}>
              {t("收起")}
            </Button>
          </div>
        ) : (
          <div className="flex flex-col items-start gap-1">
            {card.prompt.trim() ? (
              <p className="m-0 line-clamp-3 whitespace-pre-line text-ui text-ink-2" data-prompt-preview>
                {card.prompt}
              </p>
            ) : (
              <p className="m-0 text-ui text-ink-3">{t("还没写。")}</p>
            )}
            {errors.prompt && <FieldError>{errors.prompt}</FieldError>}
            <Button variant="link" size="sm" onClick={() => onPromptOpen(true)}>
              {card.prompt.trim() ? t("展开修改") : t("写指令")}
            </Button>
          </div>
        )}
      </Row>
      <Row label={t("tab::能力")}>
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-1.5" data-capability-chips>
            {chips.map(({ ref, name }) => {
              const Icon = KIND_ICON[ref.kind];
              const reason = card.reasons[capabilityKey(ref)];
              return (
                <span
                  key={capabilityKey(ref)}
                  title={reason ? `${KIND_TITLE[ref.kind]} · ${reason}` : KIND_TITLE[ref.kind]}
                  className={cn(
                    "inline-flex h-7 max-w-full min-w-0 items-center gap-1 rounded-full border pr-0.5 pl-2.5 text-caption",
                    ref.kind === "builtin" ? "border-border-soft bg-surface-2 text-ink-2" : "border-transparent bg-accent-soft text-accent-ink",
                  )}
                >
                  <Icon aria-hidden className="size-3.5 shrink-0" />
                  <span className="min-w-0 truncate">{name}</span>
                  <button
                    type="button"
                    aria-label={t("移除「{name}」", { name })}
                    onClick={() => onChange(toggleCapability(card, ref))}
                    className="relative hit-area inline-flex size-6 shrink-0 items-center justify-center rounded-full outline-none hover:bg-hover focus-visible:shadow-focus"
                  >
                    <X aria-hidden className="size-3" />
                  </button>
                </span>
              );
            })}
            <CapabilityAdder card={card} options={options} onChange={onChange} />
          </div>
          {more.length > 0 && (
            // 「可以再加」：适合这个角色、但描述里没提到的能力（会写的、保存到资产库、模型推荐的 alsoUseful），默认不选（spec 2026-10-09-agent-create §3.5）
            <div role="group" aria-labelledby={cardFieldId("more-label")} className="flex flex-wrap items-center gap-1.5" data-capability-more>
              <span id={cardFieldId("more-label")} className="text-caption text-ink-3" title={t("适合这个 Agent，但描述里没提到，所以没有默认选上；点一下加上。")}>
                {t("可以再加")}
              </span>
              {more.map(({ ref, name }) => {
                const Icon = KIND_ICON[ref.kind];
                const reason = card.reasons[capabilityKey(ref)];
                return (
                  <button
                    key={capabilityKey(ref)}
                    type="button"
                    aria-pressed={false}
                    aria-label={t("添加「{name}」", { name })}
                    title={[KIND_TITLE[ref.kind], reason, t("适合这个 Agent，但描述里没提到，所以没有默认选上；点一下加上。")].filter(Boolean).join(" · ")}
                    onClick={() => onChange(toggleCapability(card, ref))}
                    className="relative hit-area inline-flex h-7 max-w-full min-w-0 items-center gap-1 rounded-full border border-dashed border-border-strong bg-transparent px-2.5 text-caption text-ink-2 outline-none hover:bg-hover focus-visible:shadow-focus"
                  >
                    <Plus aria-hidden className="size-3 shrink-0" />
                    <Icon aria-hidden className="size-3.5 shrink-0" />
                    <span className="min-w-0 truncate">{name}</span>
                  </button>
                );
              })}
            </div>
          )}
          {needConnect.map((c) => (
            <p key={c.ref.id} className="m-0 flex items-start gap-1.5 text-caption text-warn-fg">
              <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              {t("「{name}」需要连接你的账号，第一次用到时会提示你。", { name: c.name })}
            </p>
          ))}
          {needSetup.map((c) => (
            <p key={c.ref.id} className="m-0 flex flex-wrap items-center gap-x-1.5 text-caption text-warn-fg" data-need-setup>
              <TriangleAlert aria-hidden className="size-3.5 shrink-0" />
              {connectionState(conns.map[c.ref.id]) === "reauth" ? t("「{name}」需要重新授权，调用会失败。", { name: c.name }) : t("「{name}」还没有设置凭据，调用会失败。", { name: c.name })}
              <Button variant="link" size="sm" onClick={() => go({ name: "connections", tab: "integrations", id: c.ref.id })}>
                {t("去连接")}
                <ArrowUpRight />
              </Button>
            </p>
          ))}
          {card.suggestions.length > 0 && (
            <ul className="m-0 flex list-none flex-col gap-1 p-0" data-suggestions>
              {card.suggestions.map((s) => (
                <li key={s.name} className="flex flex-wrap items-center gap-x-1.5 text-caption text-ink-3">
                  <ASSET_ICON.integration aria-hidden className="size-3.5 shrink-0" />
                  <span>{s.reason ? t("建议连接 {name}：{reason}", { name: s.name, reason: s.reason }) : t("建议连接 {name}", { name: s.name })}</span>
                  <Button variant="link" size="sm" onClick={() => go({ name: "connections", tab: "integrations" })}>
                    {t("去连接")}
                    <ArrowUpRight />
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Row>
      <Row label={t("权限")}>
        <PermissionLine card={card} onChange={onChange} data={data} />
      </Row>
      <Row label={FIELD_LABEL.promptTemplates}>
        <TemplatesRow templates={card.templates} error={errors.templates} onChange={(v) => set("templates", v)} />
      </Row>
      <Row label={t("开场问题")}>
        <StarterChips starters={card.starters} onChange={(s) => set("starters", s)} error={errors.starters} emptyHint={t("首页输入框下方的几个问题，点一下填进输入框。")} />
      </Row>
      <Row label={t("运行设置")}>
        <RunRow
          reasoning={card.reasoning}
          showReasoning={reasoningSupported(card.providerId, data.resources)}
          runLimit={card.runLimit}
          onReasoning={(level) => set("reasoning", { level, reason: card.reasoning?.reason ?? "" })}
          onTier={(tier) => set("runLimit", { ...card.runLimit, tier })}
        />
      </Row>
      <Row label={t("测试用例")}>
        <EvalCasesRow cases={card.evalCases} error={errors.evalCases} onChange={(v) => set("evalCases", v)} />
      </Row>
      <Row label={t("模型")} htmlFor={cardFieldId("model")} last>
        <div className="max-w-sm">
          <Pick id={cardFieldId("model")} label={t("模型")} value={modelChoiceValue(data.resources, card.providerId, card.model ?? "")} onChange={(v) => onChange({ ...card, ...applyModelChoice(v, { providerId: card.providerId, model: card.model ?? "" }) })} options={providerOptions(data.resources, card.providerId, data.settings.defaultProviderId, card.model ?? "")} />
        </div>
      </Row>
    </article>
  );
}

function Row({ label, htmlFor, last, children }: { label: string; htmlFor?: string; last?: boolean; children: ReactNode }) {
  return (
    <div className={cn("grid grid-cols-1 gap-1.5 px-4 py-3 sm:grid-cols-[7.5rem_minmax(0,1fr)] sm:gap-3", !last && "border-b border-divider")}>
      {htmlFor ? (
        <label htmlFor={htmlFor} className="pt-1 text-caption font-medium text-ink-3">
          {label}
        </label>
      ) : (
        <span className="pt-1 text-caption font-medium text-ink-3">{label}</span>
      )}
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** 「+ 添加」：按类型分组、可搜索的勾选列表；只有允许用的（与起草目录同一套规则） */
function CapabilityAdder({ card, options, onChange }: { card: CardState; options: CapabilityOption[]; onChange: (c: CardState) => void }) {
  const [q, setQ] = useState("");
  const n = normalize(q);
  const shown = options.filter((o) => !n || normalize(`${o.kind === "builtin" ? t(o.name) : o.name} ${o.kind === "builtin" ? t(o.description) : o.description}`).includes(n));
  return (
    <Popover onOpenChange={(o) => !o && setQ("")}>
      <PopoverTrigger asChild>
        <Button variant="secondary" size="sm" className="h-7 rounded-full border-dashed">
          <Plus />
          {t("添加")}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="flex w-[min(360px,calc(100vw-16px))] flex-col gap-2 p-2" aria-label={t("添加能力")}>
        {options.length > 8 && <SearchInput value={q} onChange={setQ} autoFocus placeholder={t("搜索能力")} />}
        <div className="flex max-h-80 flex-col overflow-y-auto" data-capability-options>
          {KIND_ORDER.map((kind) => {
            const list = shown.filter((o) => o.kind === kind);
            if (!list.length) return null;
            return (
              <div key={kind} role="group" aria-label={KIND_TITLE[kind]} className="flex flex-col py-1">
                <span className="px-2 py-1 text-caption font-medium text-ink-3">{KIND_TITLE[kind]}</span>
                {list.map((o) => {
                  const ref = { kind: o.kind, id: o.id };
                  const on = hasCapability(card, ref);
                  const name = o.kind === "builtin" ? t(o.name) : o.name;
                  const desc = o.kind === "builtin" ? t(o.description) : o.description;
                  return (
                    <label key={o.id} className="flex cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 hover:bg-hover">
                      <Checkbox className="mt-0.5" checked={on} onCheckedChange={() => onChange(toggleCapability(card, ref))} aria-label={name} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-ui text-ink">{name}</span>
                        {desc && <span className="line-clamp-2 text-caption text-ink-3">{desc}</span>}
                      </span>
                    </label>
                  );
                })}
              </div>
            );
          })}
          {!shown.length && <p className="m-0 px-2 py-3 text-caption text-ink-3">{q ? t("没有匹配「{q}」的能力", { q }) : t("这个工作空间还没有可以添加的能力。")}</p>}
        </div>
        <Button variant="link" size="sm" className="self-start px-2" onClick={() => go({ name: "connections", tab: "integrations" })}>
          {t("连接与能力")}
          <ArrowUpRight />
        </Button>
      </PopoverContent>
    </Popover>
  );
}

/** 权限开关的说明（与编辑页「高级 · 权限」一致） */
const PERMISSION_HELP: Record<(typeof DRAFT_PERMISSION_SWITCHES)[number], string> = {
  memoryWrite: t("跨会话记住你的偏好和背景；打开时会一并打开「记忆」。"),
  sandboxTools: t("能执行命令、读写文件，在隔离的执行环境里运行；平台没有开通执行服务时不生效。"),
  sandboxConfirm: t("打开后，每次运行命令、写入或编辑文件前都要你确认。关着时这些操作只在隔离的执行环境里进行，不会碰到外部系统。"),
  skillCreator: t("让它把一套做法写成技能并绑定给自己，每次保存都要你确认。"),
  appCreator: t("让它按你的需求做成应用并发布，发布前都要你确认。"),
  integrationCreator: t("让它查文档、接入新的外部平台，保存与试调用写操作都要你确认。"),
};

/**
 * 「权限」行（2026-10-09 用户裁定）：编辑页「高级 · 权限」那一组开关的摘要，「修改」里原地开关。
 * Solo 与免确认的工具不在这里：起草与新建永远不开，创建后在编辑页改。
 */
function PermissionLine({ card, onChange, data }: { card: CardState; onChange: (c: CardState) => void; data: Bootstrap }) {
  // 能做应用：工作空间没准备好时不能打开，写明原因（所有者有「去设置」），与编辑页同一份（appReadiness.tsx）
  const appGap = appGapOf(data);
  const memoryOn = card.capabilities.some((x) => x.kind === "builtin" && x.id === "memoryEnabled");
  const shown = DRAFT_PERMISSION_SWITCHES.filter((k) => k !== "sandboxConfirm" || card.permissions.sandboxTools);
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1" data-permission-line>
      <span className="inline-flex min-w-0 items-center gap-1.5 text-ui text-ink-2">
        <ShieldCheck aria-hidden className="size-3.5 shrink-0 text-ink-3" />
        <span data-permission-summary>{permissionSummary(card)}</span>
      </span>
      <Popover>
        <PopoverTrigger asChild>
          <Button variant="link" size="sm" aria-label={t("修改权限")}>
            {t("调整")}
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          collisionPadding={8}
          // 开关多了（能做应用、工作空间缺什么的说明）在矮窗口里放不下：限高、内部滚动，第一项不被顶边裁掉
          className="flex max-h-[var(--radix-popover-content-available-height)] w-[min(360px,calc(100vw-16px))] flex-col gap-1 overflow-y-auto p-2"
          aria-label={t("权限")}
        >
          {shown.map((k) => (
            // 允许保存记忆：打开时一并打开记忆（setPermission），不再灰掉让人去找记忆在哪（第五轮走查）
            <label key={k} className="flex cursor-pointer items-start gap-3 rounded-md px-2 py-1.5 hover:bg-hover">
              <span className="min-w-0 flex-1">
                <span className="block text-ui text-ink">{FIELD_LABEL[k]}</span>
                <span className="block text-caption text-ink-3">{PERMISSION_HELP[k]}</span>
                {k === "appCreator" && appGap && (
                  <span className="block text-caption">
                    <AppGapNote data={data} />
                  </span>
                )}
                {k === "sandboxTools" && card.permissions.sandboxTools && (
                  <span className="block text-caption">
                    <SandboxGapNote data={data} />
                  </span>
                )}
                {k === "sandboxTools" && card.permissions.appCreator && <span className="block text-caption text-ink-3">{t("「{field}」需要它，关掉会一并关掉", { field: FIELD_LABEL.appCreator })}</span>}
              </span>
              <Switch
                className="mt-0.5"
                checked={k === "memoryWrite" ? card.permissions.memoryWrite && memoryOn : card.permissions[k]}
                disabled={k === "appCreator" && !!appGap && !card.permissions.appCreator}
                onCheckedChange={(v) => onChange(setPermission(card, k, v))}
                aria-label={FIELD_LABEL[k]}
              />
            </label>
          ))}
          <p className="m-0 px-2 pt-1 text-caption text-ink-3">{t("需要确认的操作都会先问你。自动运行和自动执行的操作不在这里开，创建后在「高级 · 权限」里改。")}</p>
        </PopoverContent>
      </Popover>
    </div>
  );
}
