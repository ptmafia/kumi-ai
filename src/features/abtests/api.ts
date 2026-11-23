/**
 * A/B 测试接口的前端封装（契约 shared/abtests/api.ts 文件头，服务端 server/abtests/api.ts；计划 2026-11-22-ptengine-native Task 19–20）。
 * 错误照 api() 的约定抛出 { status, code, message, details }：409 abtest_prereq 带 details.prereq、409 abtest_page_busy 带 details.id、
 * 409 abtest_shell_changed 带 details.what（版本 B 只保存区块）。回收站走资产接口。
 */
import { api, del, patch, post, put } from "@/api";
import type { AbAlignResult, AbChangedBlock, AbTestPrereq, AbTestSummary, AbTestView, AbVariantSource } from "../../../shared/abtests/api.ts";
import type { AbDiffProblem } from "../../../shared/abtests/diff.ts";
import type { LandingPageIssue } from "../../../shared/landing-pages/api.ts";
import type { AbTestSettingsPatch } from "../../../shared/abtests/schema.ts";
import type { AbStopPlan, AbTestReport, AbTrafficPlan } from "../../../shared/abtests/report.ts";
import type { AbDeletePlan, AbKeepPlan, AbPromotePlan, AbUndoPromotePlan } from "../../../shared/abtests/promote.ts";

const enc = encodeURIComponent;

/** 第 2 期 AI 区块建议（「做成 A/B 测试」）：版本 B 预填这条建议的改动，名称与假设取它的标题与依据 */
export type AbFromSuggestion = { sessionId: string; stepId: string; key: string };

export const abTestPrereq = (pageId: string) => api<AbTestPrereq>(`/landing-pages/${enc(pageId)}/ab-test-prereq`);
/** 动作 recheck_plan 带的 api（/landing-pages/:id/ab-test-prereq/recheck）：重新读档案套餐，回新的前提 */
export const recheckAbTestPrereq = (path: string) => post<AbTestPrereq>(path, {});
export const listPageAbTests = (pageId: string) => api<{ tests: AbTestSummary[] }>(`/landing-pages/${enc(pageId)}/ab-tests`);
export const createAbTest = (pageId: string, from?: AbFromSuggestion) => post<AbTestView>(`/landing-pages/${enc(pageId)}/ab-tests`, from ? { from } : {});
export const getAbTest = (id: string) => api<AbTestView>(`/ab-tests/${enc(id)}`);
export const updateAbTest = (id: string, body: { name?: string; settings?: AbTestSettingsPatch }) => patch<AbTestView>(`/ab-tests/${enc(id)}`, body);
export const getAbVariant = (id: string) => api<AbVariantSource>(`/ab-tests/${enc(id)}/variant`);
export const saveAbVariant = (id: string, baseRev: number, source: string) => put<{ rev: number; source?: string }>(`/ab-tests/${enc(id)}/variant`, { baseRev, source });
/** 「B 改了」与版本 B 现在发布不了的原因（problems 改动清单的问题 / issues 版本 B 自己的阻止项）；对照组过时（baseOutdated）时先对齐 */
export type AbChanges = { blocks: AbChangedBlock[]; /** 版本 B 新加 / 挪了的块挨着的原版块（for = 挨着它的那几块的名字） */ anchors: { id: string; name: string; for: string[] }[]; baseOutdated: boolean; publishedVersion: number | null; problems: AbDiffProblem[]; issues: LandingPageIssue[] };
export const abTestChanges = (id: string) => api<AbChanges>(`/ab-tests/${enc(id)}/changes`);
/** 把版本 B 对齐到新的线上版本（冲突块给 keep_b / take_live；有没决定的冲突时什么都不写、返回冲突清单） */
export const alignAbTest = (id: string, resolutions: Record<string, "keep_b" | "take_live"> = {}) => post<AbAlignResult>(`/ab-tests/${enc(id)}/align`, { resolutions });
/** 撤回版本 B 的一笔修订（对齐那一笔撤回时对照组一起回到旧的） */
export const undoVariantRevision = (id: string, rev: number) => post<AbVariantSource>(`/ab-tests/${enc(id)}/variant/revisions/${rev}/undo`, {});
/** 建测试时的线上版本的源（「还原成原版」「和原版对照」取那一块；发布时的对照组就是它） */
export const landingVersionSource = (pageId: string, version: number) => api<{ source: string }>(`/landing-pages/${enc(pageId)}/versions/${version}/source`);
/** 草稿状态的测试进回收站（可恢复）；进行中的服务端 409 abtest_running */
export const trashAbTest = (id: string) => del(`/assets/${enc(id)}`);
/** 刚建好就撤回：彻底删掉（不留回收站条目） */
export const purgeAbTest = (id: string) => del(`/assets/${enc(id)}?purge=1`);
export const restoreAbTest = (id: string) => post(`/assets/${enc(id)}/restore`);

// ── 进行中（Task 23；契约 shared/abtests/report.ts） ──
export const getAbTestReport = (id: string, refresh = false) => api<AbTestReport>(`/ab-tests/${enc(id)}/report${refresh ? "?refresh=1" : ""}`);
/** 在网站上看版本 B：测试中时 Ptengine 签的预览地址（只给打开的人看，访客分流不受影响） */
export const abTestPreviewLink = (id: string) => post<{ url: string }>(`/ab-tests/${enc(id)}/preview`, {});
export const abTrafficPlan = (id: string, b: number) => api<AbTrafficPlan>(`/ab-tests/${enc(id)}/traffic-plan?b=${b}`);
export const startAbTraffic = (id: string, b: number, fingerprint: string) => post<AbTestView>(`/ab-tests/${enc(id)}/traffic`, { b, fingerprint });
export const cancelAbTraffic = (id: string) => post<AbTestView>(`/ab-tests/${enc(id)}/traffic/cancel`, {});
export const abStopPlan = (id: string) => api<AbStopPlan>(`/ab-tests/${enc(id)}/stop-plan`);
export const startAbStop = (id: string, fingerprint: string, conclusion: boolean) => post<AbTestView>(`/ab-tests/${enc(id)}/stop`, { fingerprint, conclusion });
export const retryAbRunning = (id: string) => post<AbTestView>(`/ab-tests/${enc(id)}/running/retry`, {});

// ── 收尾（Task 24；契约 shared/abtests/promote.ts） ──
export const abPromotePlan = (id: string) => api<AbPromotePlan>(`/ab-tests/${enc(id)}/promote-plan`);
export const startAbPromote = (id: string, fingerprint: string) => post<AbTestView>(`/ab-tests/${enc(id)}/promote`, { fingerprint });
export const abKeepPlan = (id: string) => api<AbKeepPlan>(`/ab-tests/${enc(id)}/keep-plan`);
export const startAbKeep = (id: string, fingerprint: string) => post<AbTestView>(`/ab-tests/${enc(id)}/keep`, { fingerprint });
export const abUndoPlan = (id: string) => api<AbUndoPromotePlan>(`/ab-tests/${enc(id)}/undo-plan`);
export const startAbUndo = (id: string, fingerprint: string) => post<AbTestView>(`/ab-tests/${enc(id)}/promote/undo`, { fingerprint });
export const retryAbEnd = (id: string) => post<AbTestView>(`/ab-tests/${enc(id)}/end/retry`, {});
/** 收尾失败时的其他出口（AbEndProgress.exits）：跳过等待 / 放弃推全 / 不撤回了 */
export const exitAbEnd = (id: string, exit: "skip-wait" | "abandon" | "cancel-undo") => post<AbTestView>(`/ab-tests/${enc(id)}/end/${exit}`, {});
export const abDeletePlan = (id: string) => api<AbDeletePlan>(`/ab-tests/${enc(id)}/delete-plan`);
export const deleteAbTestNow = (id: string, fingerprint: string) => post<{ deleted: true }>(`/ab-tests/${enc(id)}/delete`, { fingerprint });
