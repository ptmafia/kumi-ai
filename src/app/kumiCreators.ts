/**
 * Kumi 的创建能力（「Kumi 助手 → 权限与执行」，bootstrap.assistant.creators；2026-10-13 更正）：关掉的搭建模式进不去，
 * 入口按钮置灰并说明。Shell 每次拿到 bootstrap 时 setKumiCreators；openKumiBuild 兜底再查一次（置灰漏掉的入口点了只提示、不跳转）。
 * 没有这个字段（旧服务端）时按全开。
 */
import type { KumiCreators, SessionBuildKind } from "../../shared/types";
import { t } from "@/lib/i18n";

let creators: Partial<KumiCreators> | undefined;
export const setKumiCreators = (c: Partial<KumiCreators> | undefined): void => void (creators = c);

/** 这种搭建关掉了没有（纯函数，按传入的或 Shell 记下的创建能力） */
export const creatorOff = (kind: SessionBuildKind, c: Partial<KumiCreators> | undefined = creators): boolean => c?.[kind] === false;

/** 关掉时按钮旁 / 悬停的说明；没关返回 undefined */
export const creatorOffReason = (kind: SessionBuildKind, c?: Partial<KumiCreators>): string | undefined =>
  creatorOff(kind, c ?? creators) ? t("「Kumi 助手」设置里关掉了这项创建能力，请工作空间所有者在「权限与执行」里打开") : undefined;
