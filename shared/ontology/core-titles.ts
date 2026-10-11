/**
 * 场景里提到公共本体（共享核心）时的显示名（真实模型走查 11 G6）：
 * - 公共本体资产的默认名就是「共享核心」这个词本身（按建的时候的语言翻译）：拼「共享核心「{name}」」会重复，名字是默认名时只写词；
 * - 场景的变更条目里，引用的核心类型、核心类型的负责人 / 扩展属性只在核心里找得到标题：用核心类型的标题，不露 store 这类标识。
 */
import { LOCALES, msg, translate } from "../i18n/index.ts";
import type { ChangeItem } from "./changes.ts";
import type { OntologyDef } from "./types.ts";

const CORE_WORD = msg("共享核心");

/** 名字就是「共享核心」这个默认名（任一语言）：不用再在词后面拼名字 */
export function isDefaultCoreName(name: string | null | undefined): boolean {
  const n = (name ?? "").trim();
  return !n || LOCALES.some((l) => translate(l, CORE_WORD) === n);
}

/** 变更条目里只在核心里有标题的类型（引用、负责人、扩展属性、挂在核心类型下的属性）：换成核心类型的标题 */
export function withCoreTitles<T extends Pick<ChangeItem, "kind" | "name" | "type" | "title" | "owner">>(items: T[], core: Pick<OntologyDef, "types"> | null | undefined): T[] {
  if (!core) return items;
  const title = (name: string | undefined) => (name ? core.types.find((x) => x.name === name)?.title : undefined);
  return items.map((i) => {
    if (i.kind === "uses" || i.kind === "owner") {
      const t = title(i.kind === "owner" ? (i.type ?? i.name) : i.name);
      return t && i.title !== t ? { ...i, title: t } : i;
    }
    const o = i.owner && i.owner === i.type ? title(i.type) : undefined;
    return o ? { ...i, owner: o } : i;
  });
}
