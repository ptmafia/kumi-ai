// 入口（规模化审查 S-84）：先按当前语言装好译文字典（中文不用），再加载应用本体（src/boot.tsx）。
// 应用本体与各页面是单独的分块（src/app/RouteView.tsx 按路由拆分），首屏只下载首页要用的。
import { locale } from "./lib/i18n";
import { loadDicts } from "./lib/i18nDicts";

void loadDicts(locale())
  .catch(() => undefined) // 字典下载失败：照样启动，界面显示中文源文案
  .then(() => import("./boot"));
