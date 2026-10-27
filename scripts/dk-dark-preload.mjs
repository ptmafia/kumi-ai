// 暗色走查（docs/superpowers/specs/2026-10-26-dk-design.md）：把现有走查脚本整个换到暗色下再跑一遍。
// 用法：node --import tsx --import ./scripts/dk-dark-preload.mjs scripts/<某个>-walkthrough.mjs
// 外观默认「跟随系统」，所以只要让浏览器报告系统是深色（colorScheme: "dark"）——不改脚本、不注入样式，走的就是真实的暗色路径。
// KUMI_WALK_COLOR_SCHEME=light 时强制浅色（对照用）。
import { chromium } from "playwright-core";

const scheme = process.env.KUMI_WALK_COLOR_SCHEME === "light" ? "light" : "dark";
const launch = chromium.launch.bind(chromium);
chromium.launch = async (...args) => {
  const browser = await launch(...args);
  const newContext = browser.newContext.bind(browser);
  browser.newContext = (o = {}) => newContext({ ...o, colorScheme: scheme });
  browser.newPage = async (o = {}) => (await browser.newContext(o)).newPage();
  return browser;
};
