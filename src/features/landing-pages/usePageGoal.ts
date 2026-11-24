import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import type { LandingPageRecord } from "../../../shared/landing-pages/api.ts";
import { t } from "@/lib/i18n";
import { profileGoals, updateLandingSettings } from "./api";
import { defaultGoal, goalLabel } from "./publish/ptengineModel";

export type PageGoalOption = { id: string; name: string };
export type PageGoal = {
  /** 档案的转化目标：null 还在取，"error" 取不到（只读代理 / Ptengine 出错），数组为空 = 档案里还没有 */
  goals: PageGoalOption[] | null | "error";
  /** 现在按哪个目标算（页面设置 settings.analysisGoal；没设时默认档案里的 kumi_form_submit；都没有为 null） */
  goal: string | null;
  /** 显示名（kumi_form_submit 写「Kumi 表单提交」） */
  label: string | null;
  /** 能不能换（对页面有 edit） */
  canPick: boolean;
  saving: boolean;
  /** 换目标：存进页面设置（大家看到同一个），toast 可撤回 */
  pick: (id: string) => Promise<void>;
};

/**
 * 这一页算转化率用哪个 Ptengine 转化目标（「数据」页签「Ptengine 分析」与编辑器数据层共用）：存在页面设置 settings.analysisGoal（服务端，有页面 edit 才能改，
 * 其他人看到同一个）；没设时默认档案里名为 kumi_form_submit 的目标。目标列表经只读代理取档案的 List-Catalog（kind=goals）。
 * record：页面记录（取 id 与 settings.analysisGoal）；profile：分析状态里的档案（没有时不取）；onRecord：存好后交回新的页面记录。
 */
export function usePageGoal(
  record: Pick<LandingPageRecord, "id" | "settings">,
  profile: { id: string; sid: string } | null,
  o: { canEdit: boolean; onRecord: (r: LandingPageRecord) => void },
): PageGoal {
  const [goals, setGoals] = useState<PageGoalOption[] | null | "error">(null);
  const [saving, setSaving] = useState(false);
  const profileId = profile?.id ?? null;
  const sid = profile?.sid ?? null;
  useEffect(() => {
    if (!profileId || !sid) return setGoals(null);
    let live = true;
    setGoals(null);
    void profileGoals(profileId, sid).then(
      (g) => live && setGoals(g),
      () => live && setGoals("error"),
    );
    return () => void (live = false);
  }, [profileId, sid]);
  const saved = record.settings.analysisGoal ?? null;
  const list = Array.isArray(goals) ? goals : [];
  const goal = Array.isArray(goals) ? defaultGoal(list, saved) : saved;
  const current = list.find((g) => g.id === goal);
  const { onRecord } = o;
  const pick = useCallback(
    async (id: string) => {
      if (id === goal) return;
      const before = saved;
      setSaving(true);
      try {
        onRecord(await updateLandingSettings(record.id, { analysisGoal: id }));
        const name = list.find((g) => g.id === id);
        toast.success(t("转化率改按「{name}」算", { name: name ? goalLabel(name) : id }), {
          action: {
            label: t("撤回"),
            onClick: () => void updateLandingSettings(record.id, { analysisGoal: before }).then(onRecord, (e) => toast.error((e as Error).message)),
          },
        });
      } catch (e) {
        toast.error(t("没能换 Ptengine 转化目标：{error}", { error: (e as Error).message }));
      } finally {
        setSaving(false);
      }
    },
    [goal, saved, record.id, onRecord, list],
  );
  return { goals, goal, label: current ? goalLabel(current) : null, canPick: o.canEdit, saving, pick };
}
