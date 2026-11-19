/**
 * 填写端样式（注入 shadow root，与宿主页面互不影响）。
 * 强调色与圆角来自 def.theme，通过 :host 上的 --acc / --r 传入。
 */

export const CSS = /* css */ `
:host { all: initial; display: block; color-scheme: light;
  --ink: 16 28 31;
  --bg: #fff; --surface: #F3F4F4; --line: #E7E8E9; --line-strong: rgb(var(--ink) / .2);
  --fg: rgb(var(--ink) / .9); --fg2: rgb(var(--ink) / .7); --fg3: rgb(var(--ink) / .45); --fg4: rgb(var(--ink) / .3);
  --hover: rgb(var(--ink) / .05); --danger: #CF3E3F; --danger-bg: rgb(207 62 63 / .08);
  --acc: #25AC00; --on-acc: #fff; --r: 8px; --rb: 8px; --rc: 12px;
  font: 400 14px/22px "Inter", "Noto Sans SC", "Noto Sans JP", "PingFang SC", "Hiragino Sans", "Microsoft YaHei", system-ui, -apple-system, sans-serif;
}
@media (prefers-color-scheme: dark) {
  :host { color-scheme: dark;
    --bg: #141C1E; --surface: #1C272A; --line: rgb(255 255 255 / .12); --line-strong: rgb(255 255 255 / .28);
    --fg: rgb(255 255 255 / .92); --fg2: rgb(255 255 255 / .72); --fg3: rgb(255 255 255 / .48); --fg4: rgb(255 255 255 / .3);
    --hover: rgb(255 255 255 / .06); --danger: #F07373; --danger-bg: rgb(240 115 115 / .12);
  }
}
* { box-sizing: border-box; }
button, input, select, textarea { font: inherit; color: inherit; }
:focus-visible { outline: 2px solid var(--acc); outline-offset: 2px; }
@media (prefers-reduced-motion: reduce) { * { transition: none !important; animation: none !important; } }

/* overflow: clip 只裁圆角、不形成滚动容器，进度条的 sticky 才能相对外层滚动吸顶；不支持 clip 的老浏览器退回 hidden（进度条不吸顶）。 */
.sv { position: relative; background: var(--bg); color: var(--fg2); border: 1px solid var(--line); border-radius: var(--rc); overflow: hidden; overflow: clip; }
.sv.bare { border: 0; border-radius: 0; }
/* 滚动时进度条一直在顶部（体验弹窗里表单在 iframe 内滚动、独立填写页整页滚动都适用）。 */
.progress { position: sticky; top: 0; z-index: 2; height: 4px; background: var(--surface); }
.progress i { display: block; height: 100%; background: var(--acc); transition: width .25s; }
.in { padding: 28px 32px; display: grid; gap: 24px; }
@media (max-width: 560px) { .in { padding: 20px 16px; } }
.top { display: flex; justify-content: space-between; align-items: center; gap: 12px; font-size: 12px; color: var(--fg3); min-height: 24px; }
.top-r { display: flex; gap: 8px; align-items: center; }
.lang { height: 28px; border: 1px solid var(--line); border-radius: 6px; background: var(--bg); color: var(--fg2); font-size: 12px; padding: 0 6px; }
.x { width: 28px; height: 28px; border: 0; background: none; border-radius: 6px; cursor: pointer; color: var(--fg3); font-size: 18px; line-height: 1; }
.x:hover { background: var(--hover); color: var(--fg); }
.head h2 { margin: 0; font-size: 20px; line-height: 30px; font-weight: 600; color: var(--fg); }
.head p, .note { margin: 6px 0 0; white-space: pre-wrap; }
.note { margin: 0; color: var(--fg2); }
.note-lg { font-size: 20px; line-height: 30px; font-weight: 600; color: var(--fg); }
.note-sm { font-size: 13px; line-height: 20px; color: var(--fg3); }
.form-title { font-size: 13px; color: var(--fg3); margin: 0 0 4px; }

.q { display: grid; gap: 10px; scroll-margin: 24px; }
.qt { display: flex; gap: 8px; color: var(--fg); font-weight: 500; font-size: 15px; line-height: 22px; }
.qt .n { color: var(--fg3); font-weight: 500; flex: none; }
.qt .req, .consent .req { color: var(--danger); margin-inline-end: 2px; }
/* 只给读屏软件看的文字（必填标记等）：不占位、不可见，但在无障碍树里。 */
.sr { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip-path: inset(50%); white-space: nowrap; border: 0; }
.consent a { color: inherit; text-decoration: underline; text-underline-offset: 2px; }
.qd { color: var(--fg3); font-size: 13px; line-height: 20px; margin-top: -6px; white-space: pre-wrap; }
.err { color: var(--danger); font-size: 13px; line-height: 18px; display: flex; gap: 6px; align-items: center; }
.err::before { content: "!"; width: 16px; height: 16px; border-radius: 50%; background: var(--danger); color: #fff; font-size: 11px; font-weight: 700; display: inline-grid; place-items: center; flex: none; }
.q.bad .opt, .q.bad .ctl, .q.bad .scale button, .q.bad .nps button { border-color: var(--danger); }

.opts { display: grid; gap: 8px; }
.opt { display: flex; align-items: center; gap: 10px; min-height: 44px; padding: 10px 14px; border: 1px solid var(--line); border-radius: var(--r); background: var(--bg); color: var(--fg); cursor: pointer; text-align: start; width: 100%; transition: border-color .12s, background .12s; }
.opt:hover { border-color: var(--line-strong); background: var(--hover); }
.opt .mk { width: 18px; height: 18px; border: 1.5px solid var(--fg4); border-radius: 50%; flex: none; position: relative; }
.opt .mk.sq { border-radius: 4px; }
.opt[aria-checked="true"] { border-color: var(--acc); background: var(--bg); background: color-mix(in srgb, var(--acc) 6%, var(--bg)); }
.opt[aria-checked="true"] .mk { border: 5.5px solid var(--acc); }
.opt[aria-checked="true"] .mk.sq { border: 0; background: var(--acc); }
/* 勾的位置是在小方框里居中，不随方向翻转。 */
.opt[aria-checked="true"] .mk.sq::after { content: ""; position: absolute; left: 6px; top: 2.5px; width: 5px; height: 10px; border: solid var(--on-acc); border-width: 0 2px 2px 0; transform: rotate(45deg); }
.ctl.other { margin-inline-start: 28px; width: calc(100% - 28px); }
.q.bad-other .ctl.other { border-color: var(--danger); }

.imgs { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: 10px; }
/* 图片选项**按原图比例显示，一个像素都不裁**。
   以前是塞进 4/3 的盒子里 background cover —— 竖构图的照片上下各切掉约 22%（3:4 的图只剩 56%），
   而图片题的题干就是那张图，切掉等于把题问废了（实测踩过：品牌视觉风格测试里人头和脚都没了）。
   整齐靠别的办法：同一行的卡片是 grid 项，默认就等高；卡片内用 1fr + place-items 让图垂直居中，
   高矮不一也不会参差。max-height 只是防超长图把卡片撑爆的保险，不是裁切。 */
.img { border: 1px solid var(--line); border-radius: var(--rb); background: var(--bg); padding: 6px; cursor: pointer; display: grid; grid-template-rows: 1fr auto; gap: 6px; text-align: start; color: var(--fg); position: relative; }
.img:hover { border-color: var(--line-strong); }
.img[aria-checked="true"] { border-color: var(--acc); box-shadow: 0 0 0 1px var(--acc); }
.img .pic { border-radius: calc(var(--rb) - 3px); background: var(--surface); display: grid; place-items: center; min-height: 72px; overflow: hidden; }
.img .pic img { display: block; max-width: 100%; max-height: 320px; height: auto; }
/* 加载完才知道这张图多高。在那之前占一块固定高度并轻微呼吸，免得一屏图片同时落位时整页乱跳。 */
.img .pic.loading { min-height: 160px; animation: pic-pulse 1.2s ease-in-out infinite; }
@keyframes pic-pulse { 0%, 100% { opacity: 1; } 50% { opacity: .55; } }
@media (prefers-reduced-motion: reduce) { .img .pic.loading { animation: none; } }
.img .lb { font-size: 13px; padding: 0 4px 2px; }
.img .tick { position: absolute; top: 12px; inset-inline-end: 12px; width: 22px; height: 22px; border-radius: 50%; background: var(--acc); color: var(--on-acc); display: none; place-items: center; font-size: 13px; font-weight: 700; }
.img[aria-checked="true"] .tick { display: grid; }

.ctl { width: 100%; min-height: 40px; border: 1px solid var(--line); border-radius: var(--r); background: var(--bg); color: var(--fg); padding: 8px 12px; }
.ctl:hover { border-color: var(--line-strong); }
.ctl:focus { border-color: var(--acc); outline: none; box-shadow: 0 0 0 2px var(--acc); box-shadow: 0 0 0 3px color-mix(in srgb, var(--acc) 18%, transparent); }
textarea.ctl { border-radius: var(--rb); min-height: 104px; resize: vertical; }
select.ctl { appearance: auto; }
.count { font-size: 12px; color: var(--fg3); text-align: end; margin-top: -4px; }

.nps { display: grid; grid-template-columns: repeat(11, minmax(0, 1fr)); gap: 4px; }
.nps button, .scale button { height: 40px; border: 1px solid var(--line); border-radius: calc(var(--r) - 2px); background: var(--bg); color: var(--fg); font-weight: 500; cursor: pointer; font-variant-numeric: tabular-nums; }
.nps button:hover, .scale button:hover { border-color: var(--line-strong); background: var(--hover); }
.nps button[aria-checked="true"], .scale button[aria-checked="true"] { background: var(--acc); border-color: var(--acc); color: var(--on-acc); }
@media (max-width: 480px) { .nps { grid-template-columns: repeat(6, minmax(0, 1fr)); } }
.scale { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); gap: 6px; }
.ends { display: flex; justify-content: space-between; gap: 12px; font-size: 12px; color: var(--fg3); }

.stars { display: flex; gap: 4px; flex-wrap: wrap; }
.stars button { width: 40px; height: 40px; border: 0; background: none; cursor: pointer; font-size: 30px; line-height: 40px; color: var(--fg4); padding: 0; border-radius: 6px; }
.stars button.on { color: #F5A623; }
.stars button:hover { background: var(--hover); }

.mx-wrap { overflow-x: auto; }
/* 第一列粘住：表格 min-width 420px，手机上一定要横滚才看得到右边的列。不粘住的话
   滚过去行标题整个滚出屏幕，填的人不知道在给哪一行打分，答案会系统性地偏向左边那几列
   （上平台用手机预览实测发现）。 */
.mx th:first-child, .mx td:first-child { position: sticky; inset-inline-start: 0; background: var(--bg); z-index: 1; }
.mx { width: 100%; border-collapse: collapse; font-size: 13px; min-width: 420px; }
.mx th { font-weight: 400; color: var(--fg3); padding: 6px 4px; text-align: center; vertical-align: bottom; }
.mx td { padding: 10px 4px; text-align: center; border-top: 1px solid var(--line); }
.mx td:first-child { text-align: start; color: var(--fg); padding-inline-end: 12px; }
.mx button { width: 22px; height: 22px; border: 1.5px solid var(--fg4); border-radius: 50%; background: var(--bg); cursor: pointer; padding: 0; }
.mx button[aria-checked="true"] { border: 6px solid var(--acc); }
.q.bad .mx tr.miss td:first-child { color: var(--danger); }

.consent { display: flex; gap: 10px; align-items: flex-start; cursor: pointer; color: var(--fg); }
.consent input { width: 18px; height: 18px; margin: 2px 0 0; accent-color: var(--acc); flex: none; }

.actions { display: flex; justify-content: space-between; gap: 8px; }
.btn { height: 40px; padding: 0 20px; border-radius: var(--r); border: 1px solid transparent; font-weight: 500; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; }
.btn-p { background: var(--acc); color: var(--on-acc); margin-inline-start: auto; }
.btn-p:hover { filter: brightness(.95); }
.btn-s { background: var(--bg); border-color: var(--line); color: var(--fg); }
.btn-s:hover { border-color: var(--line-strong); background: var(--hover); }
.btn[disabled] { opacity: .55; cursor: default; }
.banner { border-radius: var(--rb); background: var(--danger-bg); color: var(--danger); padding: 10px 12px; font-size: 13px; line-height: 20px; display: flex; justify-content: space-between; gap: 12px; align-items: center; flex-wrap: wrap; }
.banner b { display: block; font-weight: 600; }

.end { text-align: center; padding: 40px 8px; display: grid; gap: 8px; justify-items: center; }
.end .ic { width: 48px; height: 48px; border-radius: 50%; background: var(--surface); background: color-mix(in srgb, var(--acc) 12%, var(--bg)); color: var(--acc); display: grid; place-items: center; font-size: 24px; font-weight: 700; margin-bottom: 8px; }
.end.muted .ic { background: var(--surface); color: var(--fg3); }
.end-img { display: block; max-width: 100%; max-height: 240px; object-fit: contain; border-radius: var(--rb); margin-bottom: 8px; }
.end h2 { margin: 0; font-size: 20px; line-height: 30px; color: var(--fg); font-weight: 600; }
.end p { margin: 0; max-width: 46ch; white-space: pre-wrap; }
.end .hint { font-size: 12px; color: var(--fg3); }
/* 开始页 / 结束页：文字（大 / 中 / 小）与展示块 */
.hero .tx { margin: 0; max-width: 100%; white-space: pre-wrap; overflow-wrap: anywhere; }
.hero .tx-lg { font-size: 32px; line-height: 40px; font-weight: 800; color: var(--fg); }
.hero .tx-md { font-size: 19px; line-height: 28px; font-weight: 600; color: var(--fg); }
.hero .tx-sm { font-size: 14px; line-height: 22px; color: var(--fg2); }
.hero .coupon { display: inline-flex; flex-wrap: nowrap; align-items: stretch; max-width: 100%; border: 0; border-radius: var(--rb); background: color-mix(in srgb, var(--acc) 12%, var(--bg)); -webkit-mask: radial-gradient(circle 9px at 0 50%, transparent 97%, #000) left / 51% 100% no-repeat, radial-gradient(circle 9px at 100% 50%, transparent 97%, #000) right / 51% 100% no-repeat; mask: radial-gradient(circle 9px at 0 50%, transparent 97%, #000) left / 51% 100% no-repeat, radial-gradient(circle 9px at 100% 50%, transparent 97%, #000) right / 51% 100% no-repeat; }
.hero .coupon .main { display: flex; align-items: center; min-width: 0; padding: 12px 18px 12px 26px; }
.hero .coupon-row { display: flex; flex-direction: column; align-items: center; gap: 6px; margin-top: 28px; max-width: 100%; }
.hero .coupon-row .lbl { font-size: 12px; line-height: 18px; color: var(--fg3); }
.hero .coupon .code { user-select: all; -webkit-user-select: all; min-width: 0; overflow-wrap: anywhere; font-size: 26px; line-height: 34px; font-weight: 800; color: var(--acc); letter-spacing: .04em; }
.hero .coupon .cp { white-space: nowrap; flex: none; padding: 0; padding-inline: 18px 22px; border: 0; border-inline-start: 2px dashed color-mix(in srgb, var(--acc) 45%, transparent); background: transparent; color: var(--acc); font-size: 13px; font-weight: 600; cursor: pointer; }
.hero .coupon .cp { display: grid; place-items: center; }
.hero .coupon .cp > span { grid-area: 1 / 1; }
.hero .coupon .cp-ok { visibility: hidden; font-size: 16px; font-weight: 700; }
.hero .coupon .cp.ok .cp-t { visibility: hidden; }
.hero .coupon .cp.ok .cp-ok { visibility: visible; }
.hero .coupon .cp:hover { background: color-mix(in srgb, var(--acc) 8%, transparent); }
.hero .hero-btn { margin: 20px auto 0; height: 52px; padding: 0 44px; border-radius: 999px; font-size: 17px; font-weight: 700; letter-spacing: .02em; text-decoration: none; justify-content: center; min-width: min(200px, 100%); max-width: 100%; }
.hero .note { margin-top: 8px; font-size: 12px; color: var(--fg3); }
/* 左右分栏：图片占左半边铺满，文字在右边 */
.sv.has-side { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
.sv.has-side > .progress, .sv.has-side > .brand { grid-column: 1 / -1; }
.sv.has-side > .hero-img { background-size: cover; background-position: center; min-height: 460px; }
.sv.has-side > .in { align-content: center; padding: 40px; }
.hero.side { padding: 0; }
/* 按问卷自身的宽度判断（编辑器的手机预览是窄容器、不是窄窗口） */
.pt-wrap { container-type: inline-size; }
@container (max-width: 640px) {
  .sv.has-side { grid-template-columns: 1fr; }
  .sv.has-side > .hero-img { min-height: 0; aspect-ratio: 4 / 3; }
  .hero .tx-lg { font-size: 26px; line-height: 34px; }
  .sv.has-side > .in { padding: 20px 16px 28px; gap: 8px; }
}
.brand { text-align: center; font-size: 12px; line-height: 18px; color: var(--fg4); padding: 14px 16px; border-top: 1px solid var(--line); }
`;
