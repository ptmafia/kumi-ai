/**
 * 企划的导出（设计 §5.3「导出」；照 Ptengine wiz/wireframe/{csv,wireframeOutlineExport,exportFile}.ts 与 requirements/requirementsExport.ts）：
 *   - 构成 CSV：标题行 → 「核心价值主张与诉求假设」→ 受众分析 → 区块表（序号、区块名、角色、完稿文案六栏、四条要点）；
 *   - 诉求 CSV：与界面同一套版式——01 前提信息 / 02 策略分析 / 03 价值主张，小节顺序、栏位名都取界面的叫法；
 *   - 线框 HTML 由服务端编译（GET /plans/:id/wireframe-html?compiled=1），这里只管文件名与下载。
 * CSV 带 BOM（Excel 才能按 UTF-8 打开中日文），换行统一 CRLF；以 = + - @ 开头的格子前面加 '，表格软件不会当公式执行。
 * 都是纯函数（下载除外），tests/plans-ui-model.test.ts 覆盖。
 */
import { t } from "@/lib/i18n";
import { resolveCoreCopyId, type FacetCard, type PlanDraft, type PlanPoint } from "../../../shared/plans/schema.ts";
import { COMPETITOR_KIND_LABEL, COPY_USE_LABEL, COPY_ZONE_LABEL, FACET_TITLE, copyState, orderedRows, pointTitle } from "./model";
import { COPY_FIELDS, COPY_FIELD_LABEL, PURPOSE_LABEL } from "./outlineModel";

export const CSV_BOM = "﻿";

/** 一个格子：公式前缀转成字面量；有逗号、引号、换行时加引号并把引号写两遍 */
export function csvCell(value: string): string {
  const v = String(value ?? "").replace(/\r\n?/g, "\n");
  const text = /^[\s]*[=+@-]|^[\t\r\n]/.test(v) ? `'${v}` : v;
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
export const csvRows = (rows: string[][]): string => rows.map((r) => r.map(csvCell).join(",")).join("\r\n");
/** 文件内容（带 BOM） */
export const csvFile = (rows: string[][]): string => CSV_BOM + csvRows(rows);

/** 文件名：去掉系统不允许的字符，最多 100 字 */
export function exportFileName(name: string, suffix: string, ext: "csv" | "html"): string {
  const safe = `${name}${suffix ? ` ${suffix}` : ""}`
    .replace(/[\\/:*?"<>|]/g, " ")
    .replace(/\p{Cc}/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 100)
    .replace(/[. ]+$/, "");
  return `${safe || "export"}.${ext}`;
}

const pointText = (p: PlanPoint) => [p.point, p.details].filter((x) => x && x.trim()).join("\n");

/** 构成 CSV 的行 */
export function outlineCsvRows(d: PlanDraft, name: string): string[][] {
  const o = d.outline;
  const m = d.messaging;
  const rows: string[][] = [[t("页面构成"), name]];
  const coreId = resolveCoreCopyId(m);
  const core = m.copies.find((c) => c.id === coreId);
  if (core || o.storyline) {
    rows.push([], [t("核心价值主张与诉求假设")]);
    if (core) rows.push([t("核心价值主张"), core.text, core.subhead ?? ""]);
    if (o.storyline) rows.push([t("诉求假设"), o.storyline]);
  }
  if (o.audience.length) {
    rows.push([], [t("受众分析")]);
    for (const g of o.audience) {
      rows.push([g.name, ...(g.traffic ? [t("冷流量 {cold}% · 热流量 {warm}%（{source}）", { cold: g.traffic.cold, warm: g.traffic.warm, source: g.traffic.source })] : [])]);
      for (const p of g.analysis) rows.push(["", p.bullet, pointText(p)]);
    }
  }
  rows.push([], [t("页面区块")]);
  // 要点列：按四个标签（AI 写的 bullet）去重排列；同一个标签在一块里有几条就合在一格
  const labels = [...new Set(o.sections.flatMap((s) => s.bullets.map((b) => b.bullet.trim()).filter(Boolean)))];
  rows.push([t("序号"), t("区块名"), t("角色"), ...COPY_FIELDS.map((f) => COPY_FIELD_LABEL[f]()), ...labels]);
  o.sections.forEach((s, i) =>
    rows.push([
      String(i + 1),
      s.name,
      PURPOSE_LABEL[s.purpose].label(),
      ...COPY_FIELDS.map((f) => s.copy[f] ?? ""),
      ...labels.map((l) =>
        s.bullets
          .filter((b) => b.bullet.trim() === l)
          .map(pointText)
          .join("\n"),
      ),
    ]),
  );
  return rows;
}

/** 诉求 CSV 的行（版式同界面：01 / 02 / 03） */
export function messagingCsvRows(d: PlanDraft, name: string): string[][] {
  const m = d.messaging;
  const rows: string[][] = [[t("plan-act::诉求设计"), name]];
  const card = (f: FacetCard["facet"]) => m.overview.find((x) => x.facet === f);
  const facetRows = (f: FacetCard) => orderedRows(f.points, f.facet).forEach((p) => rows.push(["", pointTitle(p), pointText(p)]));
  // 01 前提信息
  const pushPart = (title: string, body: () => boolean) => {
    const start = rows.length;
    rows.push([title]);
    if (!body()) rows.splice(start);
  };
  rows.push([], ["01 " + t("前提信息")]);
  const p01 = rows.length;
  pushPart(t("用户画像"), () => {
    m.personas.forEach((p) => {
      rows.push(["", p.name]);
      orderedRows(p.analysis, "persona").forEach((r) => rows.push(["", pointTitle(r), pointText(r)]));
    });
    return m.personas.length > 0;
  });
  for (const f of ["product", "competitor", "channel", "data", "goal"] as const) {
    const c = card(f);
    pushPart(FACET_TITLE[f](), () => {
      if (!c) return false;
      if (c.summary) rows.push(["", c.summary]);
      if (f === "competitor") c.points.forEach((p) => rows.push(["", p.kind ? COMPETITOR_KIND_LABEL[p.kind]() : "", p.bullet, pointText(p)]));
      else facetRows(c);
      return true;
    });
  }
  if (rows.length === p01) rows.splice(p01 - 2);
  // 02 策略分析
  rows.push([], ["02 " + t("策略分析")]);
  const p02 = rows.length;
  pushPart(t("诉求轴"), () => {
    m.axes.forEach((a, i) => rows.push(["", String(i + 1).padStart(2, "0"), a.bullet, pointText(a)]));
    return m.axes.length > 0;
  });
  const benefit = card("benefit");
  pushPart(FACET_TITLE.benefit(), () => {
    if (!benefit) return false;
    rows.push(["", t("理由"), t("回应的诉求"), t("依据"), t("胜出之处")]);
    benefit.points.forEach((p) => rows.push(["", [p.bullet, p.point].filter(Boolean).join(t("plan-sentence::：")), p.axis ?? "", p.proof ?? p.details, p.edge ?? ""]));
    return true;
  });
  if (rows.length === p02) rows.splice(p02 - 2);
  // 03 价值主张：采用（核心排第一）→ 候选 → 避免
  if (m.copies.length) {
    rows.push([], ["03 " + t("价值主张")]);
    const core = resolveCoreCopyId(m);
    for (const zone of ["adopted", "candidate", "avoided"] as const) {
      m.copies
        .filter((c) => copyState(c, core) === zone)
        .sort((a, b) => Number(b.id === core) - Number(a.id === core))
        .forEach((c) => rows.push(["", c.id === core ? t("核心") : COPY_ZONE_LABEL[zone](), c.use ? COPY_USE_LABEL[c.use]() : "", c.text, c.subhead ?? ""]));
    }
  }
  return rows;
}

/** 浏览器里下载一个文件 */
export function downloadText(content: string, fileName: string, type: string): void {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement("a");
  try {
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
  } finally {
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
