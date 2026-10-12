/**
 * 场景里提到公共本体时的显示名（真实模型走查 11 G6）：
 * - 公共本体资产的默认名就是「公共本体」这个词本身（按建的时候的语言翻译）：拼「公共本体「{name}」」会重复，名字是默认名时只写词；
 * - 场景的变更条目里，引用的公共类型、公共类型的负责人 / 扩展属性只在公共本体里找得到标题：用公共类型的标题，不露 store 这类标识。
 */
import { LOCALES, msg, translate, type Locale } from "../i18n/index.ts";
import type { ChangeItem } from "./changes.ts";
import type { OntologyDef } from "./types.ts";

const CORE_WORD = msg("公共本体");

/** 名字就是「公共本体」这个默认名（任一语言）：不用再在词后面拼名字 */
export function isDefaultCoreName(name: string | null | undefined): boolean {
  const n = (name ?? "").trim();
  return !n || LOCALES.some((l) => translate(l, CORE_WORD) === n);
}

/** 变更条目里只在公共本体里有标题的类型（引用、负责人、扩展属性、挂在公共类型下的属性）：换成公共类型的标题 */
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

/**
 * 公共本体的显示名（走查 12 N13）：名字是默认名（任一语言的「公共本体」）时按界面语言显示——en / ja 界面里不再是中文「公共本体」；
 * 用户改过的名字原样。资产列表、本体总览、页头、引用卡都用它。
 */
export function coreDisplayName(name: string | null | undefined, locale: Locale): string {
  return isDefaultCoreName(name) ? translate(locale, CORE_WORD) : (name ?? "").trim();
}

/** 资产（本体）的显示名：本体资产且是默认名时按界面语言；别的资产原样 */
export function assetDisplayName(a: { kind?: string | null; name: string }, locale: Locale): string {
  return a.kind === "ontology" && a.name && isDefaultCoreName(a.name) ? coreDisplayName(a.name, locale) : a.name;
}
