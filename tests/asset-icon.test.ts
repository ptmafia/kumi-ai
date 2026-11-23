/**
 * 资产类型图标（fix/asset-type-icons，docs/design-system.md「图标」）：资产库、@ 选择、引用芯片、共享给我的、产出卡片
 * 都从 src/features/assets/assetIcon.ts 取同一套 lucide 线性图标；文件按 MIME 与扩展名细分（压缩包、PDF、表格、图片、代码、音视频…）。
 * 「资产类型」处不放 Agent 头像（表情、图片），Agent 自己的头像只用在识别 Agent 本身的地方（侧栏、页头、署名、Agent 列表、点名）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AlarmClock, AppWindow, Blocks, Bot, BookOpen, Brain, Cable, ClipboardCheck, ClipboardList, Cpu, Earth, File, FileArchive, FileAudio, FileCode, FileImage, FileSpreadsheet, FileText, FileVideoCamera, Folder, LayoutPanelTop, LayoutTemplate, Lightbulb, ListChecks, Megaphone, MessageSquareText, MessagesSquare, Network, Palette, PanelLeftDashed, PanelsTopLeft, Presentation, Radar, Server, SquareSplitHorizontal, Table2, Wrench } from "lucide-react";
import { AssetTypeIcon, FILE_ICON, KIND_ICON, assetIcon, fileIconKind } from "../src/features/assets/assetIcon.ts";
import type { AssetKind } from "../shared/types.ts";

const ALL_KINDS: AssetKind[] = ["folder", "page", "file", "app", "message", "table", "conversation", "agent", "skill", "tool", "mcp", "integration", "provider", "memory", "template", "evalset", "review", "ontology", "automation", "ui_config", "form", "landing_page", "lp_component", "plan", "design_spec", "ptengine_profile", "domain", "ab_test", "onsite_message"];

test("每种资产类型都有自己的图标，互不相同", () => {
  assert.deepEqual(Object.keys(KIND_ICON).sort(), [...ALL_KINDS].sort());
  assert.deepEqual(
    { ...KIND_ICON },
    {
      folder: Folder,
      page: PanelsTopLeft,
      file: File,
      app: AppWindow,
      message: MessageSquareText,
      table: Table2,
      conversation: MessagesSquare,
      agent: Bot,
      skill: BookOpen,
      tool: Wrench,
      mcp: Server,
      integration: Cable,
      provider: Cpu,
      memory: Brain,
      template: LayoutTemplate,
      evalset: ListChecks,
      review: ClipboardCheck,
      ontology: Network,
      automation: AlarmClock,
      ui_config: PanelLeftDashed,
      form: ClipboardList,
      landing_page: LayoutPanelTop,
      lp_component: Blocks,
      plan: Lightbulb,
      design_spec: Palette,
      ptengine_profile: Radar,
      domain: Earth,
      ab_test: SquareSplitHorizontal,
      onsite_message: Megaphone,
    },
  );
  assert.equal(new Set(Object.values(KIND_ICON)).size, ALL_KINDS.length, "两种类型用了同一个图标");
});

test("文件按 MIME 与扩展名细分：压缩包、PDF、文档、表格、演示、图片、代码、音频、视频、文本，其余通用", () => {
  const cases: [string, string, ReturnType<typeof fileIconKind>][] = [
    ["landing-src.zip", "application/zip", "archive"],
    ["release.tar.gz", "application/gzip", "archive"],
    ["bundle.7z", "application/octet-stream", "archive"],
    ["report.pdf", "application/pdf", "pdf"],
    ["proposal.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "document"],
    ["sales.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "spreadsheet"],
    ["leads.csv", "text/csv", "spreadsheet"],
    ["leads.tsv", "application/octet-stream", "spreadsheet"],
    ["deck.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation", "presentation"],
    ["hero.png", "image/png", "image"],
    ["logo.svg", "image/svg+xml", "image"],
    ["photo", "image/jpeg", "image"],
    ["main.py", "text/x-python", "code"],
    ["data.json", "application/json", "code"],
    ["index.html", "text/html", "code"],
    ["App.tsx", "application/octet-stream", "code"],
    ["voice.mp3", "audio/mpeg", "audio"],
    ["clip.mp4", "video/mp4", "video"],
    ["clip.mov", "application/octet-stream", "video"],
    ["README.md", "text/markdown", "text"],
    ["notes.txt", "text/plain", "text"],
    ["blob.bin", "application/octet-stream", "generic"],
    ["noext", "", "generic"],
  ];
  for (const [name, mime, want] of cases) assert.equal(fileIconKind(name, mime), want, `${name} (${mime})`);
  assert.equal(FILE_ICON.archive, FileArchive);
  assert.equal(FILE_ICON.pdf, FileText);
  assert.equal(FILE_ICON.document, FileText);
  assert.equal(FILE_ICON.spreadsheet, FileSpreadsheet);
  assert.equal(FILE_ICON.presentation, Presentation);
  assert.equal(FILE_ICON.image, FileImage);
  assert.equal(FILE_ICON.code, FileCode);
  assert.equal(FILE_ICON.audio, FileAudio);
  assert.equal(FILE_ICON.video, FileVideoCamera);
  assert.equal(FILE_ICON.text, FileText);
  assert.equal(FILE_ICON.generic, File);
});

test("assetIcon：文件用摘要里的 MIME + 名字细分；Agent 一律是 Bot，不看头像；其余按类型", () => {
  assert.equal(assetIcon({ kind: "file", name: "landing-src.zip", summary: { mimeType: "application/zip" } }), FileArchive);
  assert.equal(assetIcon({ kind: "file", name: "sales.xlsx", summary: {} }), FileSpreadsheet);
  assert.equal(assetIcon({ kind: "file", name: "x" }), File);
  assert.equal(assetIcon({ kind: "agent", name: "活动策划助手", summary: { color: "teal", avatar: { type: "emoji", value: "🎯" } } }), Bot);
  assert.equal(assetIcon({ kind: "page", name: "a.zip" }), PanelsTopLeft);
  assert.equal(assetIcon({ kind: "nope" as AssetKind, name: "x" }), File);
});

test("AssetTypeIcon：size-4 线性图标、aria-hidden，没有表情与图片", () => {
  const html = renderToStaticMarkup(h(AssetTypeIcon, { item: { kind: "agent", name: "🎯 助手", summary: { avatar: { type: "emoji", value: "🎯" } } } }));
  assert.match(html, /^<svg[^>]*aria-hidden="true"/);
  assert.match(html, /lucide-bot/);
  assert.match(html, /size-4 shrink-0 text-ink-3/);
  assert.doesNotMatch(html, /<img|🎯/);
  const file = renderToStaticMarkup(h(AssetTypeIcon, { item: { kind: "file", name: "a.zip", summary: { mimeType: "application/zip" } }, className: "size-3.5" }));
  assert.match(file, /lucide-file-archive|lucide-file-zip/);
  assert.match(file, /class="[^"]*size-3\.5/);
  assert.doesNotMatch(file, /text-ink-3/, "给了 className 就用调用方的颜色（引用范围里不可用的项是 ink-4）");
  assert.match(file, /aria-hidden="true"/);
});
