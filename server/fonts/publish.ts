/**
 * 发布产物里的字体（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §7「发布时服务端子集化」）：
 *
 * - 源里字体段声明的上传 / 字体库字体（@font-face 指向字体资产地址）逐个子集化：保留这款字体在页面上覆盖的文字（textForFont）+ 语言包
 *   （subsetCodepoints），出 WOFF2，存进对象存储（按内容哈希），发布产物里是 `fonts/<子集 sha>.woff2`。
 *   同一份字体字节被几款声明共用时用字取并集。Google 字体不动（照常走 head 里的 css2 链接，Google 自己按 unicode-range 分片）。
 * - 子集化失败（坏字体、超时、worker 不在）回退为整字体 `fonts/<原 sha>.<扩展名>` 并记日志，不挡发布；字体字节读不到（资产彻底删了）跳过并记日志
 *   （那款字体在线上按回退栈显示）。
 * - 结果记在版本行 landing_page_versions.fonts（小 JSON；只在还是空时写，条件更新，多节点并发发布同一版只算一次的结果生效）：
 *   托管页每次出页按它改写地址与出字体文件，回滚 / 重新发布 / 下载 ZIP 不重算。草稿现编（ZIP 不给版本）时现算不落库。
 */
import { IsNull } from "typeorm";
import { repo } from "../db/data-source.ts";
import { LandingPageVersions, type LandingPageVersionRow } from "../db/entities.ts";
import { log } from "../log";
import { declaredOf } from "../../shared/fonts/declaration.ts";
import { fontFileRefsIn, type PublishedFont } from "../../shared/fonts/files.ts";
import { subsetCodepoints, textForFont } from "../../shared/fonts/usage.ts";

/** 版本行里记的字体清单；没算过 null */
export function versionFonts(v: Pick<LandingPageVersionRow, "fonts">): PublishedFont[] | null {
  if (v.fonts === null || v.fonts === undefined) return null;
  try {
    const a = JSON.parse(v.fonts) as PublishedFont[];
    return Array.isArray(a) ? a.filter((f) => f && typeof f.src === "string" && typeof f.file === "string") : [];
  } catch {
    return [];
  }
}

/** 一次发布子集化的总时限：到点还没出来的字体回退整字体（并行受 worker 池限，server/fonts/subset.ts） */
let totalMs = 60_000;
/** 测试用：改总时限（null 恢复） */
export function _setPublishFontsDeadlineForTests(ms: number | null): void {
  totalMs = ms ?? 60_000;
}

/**
 * 源 → 发布要带的字体（子集化，规则见文件头）。have：这份页面登记引用着的字节（module_media；没登记的字体不带，与图片同一条规则）。
 * compiled：成品文档（库组件已展开）——从它收字，别名 / 样式从源的主题块看；不给就用源。
 */
export async function computeFonts(workspaceId: string, source: string, have: Set<string>, compiled?: string | null): Promise<PublishedFont[]> {
  const { core } = await import("../landing-pages/core.ts");
  const doc = core.parse(source);
  const declared = (declaredOf(doc) ?? []).filter((d) => d.source !== "google" && d.faces.length);
  if (!declared.length) return [];
  const textDoc = compiled ? new (await import("jsdom")).JSDOM(compiled).window.document : doc;
  // 字体字节 → 覆盖的文字（几款声明共用一份字节时取并集）
  const bySha = new Map<string, { ext: string; text: string }>();
  for (const d of declared) {
    const text = textForFont(doc, d.token, d.family, textDoc);
    for (const f of d.faces) {
      const ref = fontFileRefsIn(f.url)[0];
      if (!ref) continue;
      const cur = bySha.get(ref.sha);
      bySha.set(ref.sha, { ext: ref.ext, text: (cur?.text ?? "") + " " + text });
    }
  }
  const { subsetForPublish } = await import("./subset.ts");
  const { hasBlob, getBlob } = await import("../blobs/store.ts");
  const whole = async (sha: string, ext: string): Promise<PublishedFont> => ({ src: sha, file: `${sha}.${ext}`, subset: false, bytes: (await getBlob(workspaceId, sha)).byteLength });
  const deadline = new Promise<"timeout">((r) => {
    const t = setTimeout(() => r("timeout"), totalMs);
    t.unref?.();
  });
  // 各字体并行（worker 池限并发），整次有总时限：到点还没好的用整字体
  const results = await Promise.all(
    [...bySha].map(async ([sha, { ext, text }]): Promise<PublishedFont | null> => {
      if (!have.has(sha) || !(await hasBlob(workspaceId, sha).catch(() => false))) {
        log.warn("发布时字体文件找不到，这款字体在线上用回退字体显示", { workspaceId, sha });
        return null;
      }
      const r = await Promise.race([subsetForPublish(workspaceId, sha, subsetCodepoints(text)), deadline]);
      if (r === "timeout") log.warn("字体子集化超过发布总时限，改用整个字体", { workspaceId, sha });
      return r && r !== "timeout" ? { src: sha, file: `${r.sha}.woff2`, subset: true, bytes: r.bytes } : whole(sha, ext);
    }),
  );
  return results.filter((x): x is PublishedFont => !!x);
}

/** 这一版发布要带的字体：版本行里记过就用，没有就算一次并记下（条件写：已经有人记了就用他的） */
export async function fontsForVersion(workspaceId: string, v: LandingPageVersionRow, source: string, have: Set<string>): Promise<PublishedFont[]> {
  const known = versionFonts(v);
  if (known) return known;
  const { versionCompiled } = await import("../landing-pages/service.ts");
  const fonts = await computeFonts(workspaceId, source, have, await versionCompiled(v).catch(() => null));
  const text = JSON.stringify(fonts);
  const r = await repo(LandingPageVersions).update({ pageId: v.pageId, version: v.version, workspaceId, fonts: IsNull() }, { fonts: text });
  if (!r.affected) {
    const again = await repo(LandingPageVersions).findOne({ where: { pageId: v.pageId, version: v.version }, select: { pageId: true, version: true, fonts: true } });
    const theirs = again ? versionFonts(again) : null;
    if (theirs) return theirs;
  }
  v.fonts = text;
  return fonts;
}

/** 发布产物要带上的字体文件（/fonts/<文件>），字节从对象存储读；读不到的跳过 */
export async function fontFiles(workspaceId: string, fonts: PublishedFont[]): Promise<Record<string, Uint8Array>> {
  const { getBlob } = await import("../blobs/store.ts");
  const out: Record<string, Uint8Array> = {};
  for (const f of fonts) {
    const sha = f.file.split(".")[0]!;
    const bytes = await getBlob(workspaceId, sha).catch(() => null);
    if (bytes) out[`/fonts/${f.file}`] = new Uint8Array(bytes);
  }
  return out;
}
