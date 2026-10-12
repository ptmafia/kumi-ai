/**
 * 本体搭建入口预填的句子（源文案，界面用 t() / translate 渲染）。原来在本体搭建（Kumi）（已删除）里，
 * 本体页「没有合适的模板？从零搭建」、新建场景等入口带着它打开 Kumi 的本体搭建会话。
 */
import { msg } from "../../i18n/index.ts";

/** 没有合适的模板时：从零搭建 */
export const SCRATCH_STARTER = msg("我的场景没有合适的模板，带我从零搭建本体");
/** 新建场景、没有合适的模板时（{name} = 场景名） */
export const SCENARIO_SCRATCH_STARTER = msg("新建场景「{name}」：我的场景没有合适的模板，带我从零搭建");
