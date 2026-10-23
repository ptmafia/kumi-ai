import { useCallback, useEffect, useId, useState } from "react";
import { toast } from "sonner";
import { api, del, put } from "@/api";
import type {
  SkillEnvScope,
  SkillEnvStatus,
  SkillEnvVar,
} from "../../../../shared/skill-env";
import { useConfirm } from "@/components/useConfirm";
import { FormRow } from "@/components/FormRow";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { formatTime } from "@/lib/format";
import { t } from "@/lib/i18n";

/** 这个变量执行时有没有值（自己的或共用的） */
export const envVarSet = (v: SkillEnvVar) => !!(v.user || v.workspace);

/**
 * 技能的「环境变量」（feat/skill-env，命名同 Vercel / GitHub 的 Environment Variables）：列出技能在 SKILL.md 里声明的变量、
 * 各自有没有值，可以填写 / 替换 / 删除。值只写不读——保存后界面上不再显示，接口也不返回（server/skill-env.ts）。
 * 工作空间共用的值只有所有者能填（同系统集成的全空间凭据）；每个人都能填自己的，执行时自己的优先。
 * 技能详情抽屉的「环境变量」页与对话里「这个技能需要 X」的填写抽屉（SkillEnvBar）共用。onStatus：每次读到 / 改完的状态。
 */
export function SkillEnvPanel({
  skillId,
  focus,
  onStatus,
}: {
  skillId: string;
  focus?: readonly string[];
  onStatus?: (s: SkillEnvStatus) => void;
}) {
  const [status, setStatus] = useState<SkillEnvStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const apply = useCallback(
    (s: SkillEnvStatus) => {
      setStatus(s);
      onStatus?.(s);
    },
    [onStatus],
  );
  useEffect(() => {
    let live = true;
    setError(null);
    api<SkillEnvStatus>(`/skills/${encodeURIComponent(skillId)}/env`)
      .then((s) => live && apply(s))
      .catch((e) => live && setError((e as Error).message));
    return () => {
      live = false;
    };
  }, [skillId, attempt, apply]);

  if (error)
    return (
      <div
        role="alert"
        className="flex items-center gap-2 rounded-md bg-err-surface px-3 py-2 text-ui text-err-fg"
      >
        <span className="min-w-0 flex-1">
          {t("读取失败：{error}", { error })}
        </span>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => setAttempt((n) => n + 1)}
        >
          {t("重试")}
        </Button>
      </div>
    );
  if (!status)
    return <Skeleton className="h-40" aria-label={t("正在读取环境变量…")} />;
  // 对话里点进来的：缺的变量排在前面、默认打开填写
  const vars = focus?.length
    ? [...status.vars].sort(
        (a, b) =>
          Number(focus.includes(b.name)) - Number(focus.includes(a.name)),
      )
    : status.vars;
  return (
    <div className="flex flex-col gap-3">
      <p className="m-0 text-caption text-ink-3">
        {t(
          "这个技能的脚本运行时会读取这些环境变量（例如第三方服务的 API Key）。值加密保存，保存后不再显示；只在执行这个技能的脚本时交给脚本，对话里和 Kumi 都看不到。",
        )}
      </p>
      {vars.map((v) => {
        const startOpen = !!focus?.includes(v.name) && !envVarSet(v);
        // 一起打开的几个输入框只让第一个拿到焦点
        const first =
          startOpen &&
          vars.find((x) => !!focus?.includes(x.name) && !envVarSet(x))?.name ===
            v.name;
        return (
          <EnvRow
            key={v.name}
            skillId={skillId}
            v={v}
            canEditWorkspace={status.canEditWorkspace}
            startOpen={startOpen}
            focusFirst={first}
            onStatus={apply}
          />
        );
      })}
    </div>
  );
}

function EnvRow({
  skillId,
  v,
  canEditWorkspace,
  startOpen,
  focusFirst,
  onStatus,
}: {
  skillId: string;
  v: SkillEnvVar;
  canEditWorkspace: boolean;
  startOpen: boolean;
  focusFirst: boolean;
  onStatus: (s: SkillEnvStatus) => void;
}) {
  const id = useId();
  const [editing, setEditing] = useState(startOpen);
  // 自己点「填写」打开的、或一起打开的第一个：直接可以输入
  const [autoFocus, setAutoFocus] = useState(focusFirst);
  const [value, setValue] = useState("");
  // 所有者默认填共用的（团队一把），没有共用值时其他人只能填自己的
  const [scope, setScope] = useState<SkillEnvScope>(
    canEditWorkspace ? "workspace" : "user",
  );
  const [busy, setBusy] = useState<
    null | "save" | "clear-user" | "clear-workspace"
  >(null);
  const [confirmEl, ask] = useConfirm();
  const base = `/skills/${encodeURIComponent(skillId)}/env/${encodeURIComponent(v.name)}`;

  const save = async () => {
    if (!value.trim() || busy) return;
    setBusy("save");
    try {
      onStatus(await put<SkillEnvStatus>(base, { scope, value }));
      setValue("");
      setEditing(false);
      toast.success(t("已保存 {name}，值不会再显示", { name: v.name }));
    } catch (e) {
      toast.error(t("保存失败：{error}", { error: (e as Error).message }));
    } finally {
      setBusy(null);
    }
  };
  const clearNow = async (s: SkillEnvScope) => {
    setBusy(s === "user" ? "clear-user" : "clear-workspace");
    try {
      onStatus(await del(`${base}?scope=${s}`));
      toast.success(t("已删除"));
    } finally {
      setBusy(null);
    }
  };
  // 共用的值影响所有人：删前确认；自己的直接删
  const clear = (s: SkillEnvScope) => {
    if (s === "user")
      return void clearNow(s).catch((e) =>
        toast.error(t("删除失败：{error}", { error: (e as Error).message })),
      );
    ask({
      title: t("删除共用的 {name}？", { name: v.name }),
      description: t(
        "删除后，没有填自己的值的成员再执行这个技能的脚本时会提示需要填写。",
      ),
      confirmLabel: t("删除"),
      errorPrefix: t("删除失败："),
      onConfirm: () => clearNow(s),
    });
  };
  const who = (i: NonNullable<SkillEnvVar["workspace"]>) =>
    i.updatedBy.name
      ? t("{name} 更新于 {time}", {
          name: i.updatedBy.name,
          time: formatTime(i.updatedAt),
        })
      : t("更新于 {time}", { time: formatTime(i.updatedAt) });
  const set = envVarSet(v);
  // 成员只有共用值时点它是加上自己的值，不是替换共用的
  const openLabel = canEditWorkspace
    ? set
      ? t("替换")
      : t("填写")
    : v.user
      ? t("替换")
      : v.workspace
        ? t("换成我自己的")
        : t("填写");
  const targetHas = scope === "workspace" ? !!v.workspace : !!v.user;

  return (
    <section
      data-skill-env={v.name}
      aria-labelledby={`${id}-name`}
      className="flex flex-col gap-2 rounded-md border border-border-soft bg-surface p-3"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <code
          id={`${id}-name`}
          className="min-w-0 break-all font-mono text-ui text-ink"
        >
          {v.name}
        </code>
        <StatusPill tone={set ? "ok" : "warn"} className="ml-auto">
          {set ? t("已设置") : t("未设置")}
        </StatusPill>
      </div>
      {(v.workspace || v.user) && (
        <ul className="m-0 flex list-none flex-col gap-1 p-0 text-caption text-ink-3">
          {v.workspace && (
            <li className="flex min-w-0 flex-wrap items-center gap-x-2">
              <span className="min-w-0 break-words">
                {t("工作空间共用")} · {who(v.workspace)}
              </span>
              {canEditWorkspace && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="ml-auto"
                  disabled={!!busy}
                  onClick={() => clear("workspace")}
                >
                  {busy === "clear-workspace" && (
                    <Spinner aria-hidden className="size-3.5" />
                  )}
                  {t("删除")}
                </Button>
              )}
            </li>
          )}
          {v.user && (
            <li className="flex min-w-0 flex-wrap items-center gap-x-2">
              <span className="min-w-0 break-words">
                {t("我自己的")} · {who(v.user)}
                {v.workspace && <> · {t("执行时优先用它")}</>}
              </span>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="ml-auto"
                disabled={!!busy}
                onClick={() => clear("user")}
              >
                {busy === "clear-user" && (
                  <Spinner aria-hidden className="size-3.5" />
                )}
                {t("删除")}
              </Button>
            </li>
          )}
        </ul>
      )}
      {editing ? (
        <form
          noValidate
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape" && !busy) {
              e.stopPropagation();
              setEditing(false);
              setValue("");
            }
          }}
        >
          <FormRow
            id={`${id}-value`}
            label={targetHas ? t("新的值（替换原来的）") : t("值")}
            help={
              scope === "workspace"
                ? t(
                    "工作空间里每个人执行这个技能的脚本时都用它（自己填了的人用自己的）。",
                  )
                : t("只在你自己执行这个技能的脚本时用。")
            }
          >
            {(a11y) => (
              <Input
                {...a11y}
                autoFocus={autoFocus}
                type="password"
                autoComplete="new-password"
                spellCheck={false}
                value={value}
                onChange={(e) => setValue(e.target.value)}
              />
            )}
          </FormRow>
          <div className="flex flex-wrap items-center gap-2">
            {canEditWorkspace ? (
              <Segmented<SkillEnvScope>
                aria-label={t("谁用这个值")}
                value={scope}
                onChange={setScope}
                options={[
                  { value: "workspace", label: t("工作空间共用") },
                  { value: "user", label: t("只给自己") },
                ]}
              />
            ) : (
              <span className="text-caption text-ink-3">
                {t("只给自己用；工作空间共用的值由所有者填写。")}
              </span>
            )}
            <div className="ml-auto flex gap-2">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={!!busy}
                onClick={() => {
                  setEditing(false);
                  setValue("");
                }}
              >
                {t("取消")}
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={!value.trim() || !!busy}
              >
                {busy === "save" && (
                  <Spinner aria-hidden className="size-3.5" />
                )}
                {busy === "save" ? t("保存中…") : t("保存")}
              </Button>
            </div>
          </div>
        </form>
      ) : (
        <div>
          <Button
            type="button"
            size="sm"
            variant={set ? "secondary" : "primary"}
            disabled={!!busy}
            onClick={() => {
              setAutoFocus(true);
              setEditing(true);
            }}
          >
            {openLabel}
          </Button>
        </div>
      )}
      {confirmEl}
    </section>
  );
}
