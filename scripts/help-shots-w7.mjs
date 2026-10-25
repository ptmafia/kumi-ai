// 帮助站截图 · W7 团队、账户与排查总览（help/PLAN-v2.md §7；roles-matrix 是自绘表，不截图）：
// Kumi 设置的权限部分、模型连接、操作审计、套餐与账单、用量、升级对话框、账号设置对话框、数据与存储。
// 由 help/scripts/screenshots.mjs 载入，每种语言调一次 run(c)。都是工作空间设置里的页面，核心走完上手后已有审计记录与模型连接；套餐先换成专业版试用（help-shots-w7-trial.ts）。
import { join } from "node:path";
import { ENTITLEMENT_CACHE_MS } from "../shared/billing/types.ts";

export const NAMES = ["kumi-settings-permissions", "model-connections", "audit", "billing", "usage", "upgrade-dialog", "account-dialog", "data-storage"];

export async function run(c) {
  const page = c.page;
  const open = async (tab) => {
    await page.goto(c.base + `/#/settings/${tab}`);
    await page.reload();
    await page.locator("main, [role=main]").first().waitFor({ timeout: 20000 }).catch(() => {});
    await c.sleep(1500);
  };

  // 工作空间设置 → Kumi 助手 →「权限与执行」一节
  if (c.want("kumi-settings-permissions"))
    await c.step("kumi-settings-permissions", async () => {
      await open("assistant");
      await page.locator("#assistant-permissions").waitFor({ timeout: 20000 });
      await c.shot(page, "kumi-settings-permissions", { top: "#assistant-permissions" });
    });

  if (c.want("model-connections"))
    await c.step("model-connections", async () => {
      await open("models");
      await c.shot(page, "model-connections");
    });

  if (c.want("audit"))
    await c.step("audit", async () => {
      await open("audit");
      await c.shot(page, "audit");
    });

  if (c.wantAny(["billing", "upgrade-dialog", "usage"]))
    await c.step("专业版试用", async () => {
      const r = await c.runTs(join(c.ROOT, "scripts/help-shots-w7-trial.ts"), { WALK_WORKSPACE: c.ws, WALK_LOCALE: c.lang });
      if (!r?.ok) throw new Error("没换成试用：" + JSON.stringify(r));
      await c.sleep(ENTITLEMENT_CACHE_MS + 500);
    });

  if (c.wantAny(["billing", "upgrade-dialog"]))
    await c.step("billing", async () => {
      await open("billing");
      await page.locator("[data-billing-plan-title]").waitFor({ timeout: 20000 });
      await c.shot(page, "billing");
      if (c.want("upgrade-dialog")) {
        // 套餐卡片连同权益清单比 800 高（日文尤其长）：截这张时把窗口拉高，截完改回
        await page.setViewportSize({ width: 1280, height: 1100 });
        await page.locator("[data-billing-primary]").first().click();
        await page.getByRole("dialog").waitFor({ timeout: 10000 });
        // 截图服务没接真实付款，对话框底部会写「测试环境：付款页是模拟的」——这行对读帮助的人是误导，截到页脚上沿为止（对话框本身不动）
        await c.shot(page, "upgrade-dialog", {
          settle: 1000,
          clip: async (p) => {
            const d = await p.getByRole("dialog").boundingBox();
            const f = await p.getByRole("dialog").locator('[data-slot="dialog-footer"]').boundingBox();
            const pad = 16;
            return { x: d.x - pad, y: d.y - pad, width: d.width + pad * 2, height: (f ? f.y : d.y + d.height) - d.y + pad };
          },
        });
        await page.keyboard.press("Escape");
        await page.setViewportSize({ width: 1280, height: 800 });
        await c.sleep(400);
      }
    });

  if (c.want("usage"))
    await c.step("usage", async () => {
      await open("usage");
      await c.shot(page, "usage");
    });

  if (c.want("data-storage"))
    await c.step("data-storage", async () => {
      await open("data");
      await c.shot(page, "data-storage");
    });

  // 侧栏底部账号菜单 →「账号设置」
  if (c.want("account-dialog"))
    await c.step("account-dialog", async () => {
      await page.goto(c.base + "/#/");
      await page.reload();
      await page.locator("[data-composer-root]").waitFor({ timeout: 20000 });
      await page.getByRole("button", { name: c.tr("个人菜单 · {name}").replace("{name}", c.demo.owner) }).click();
      await page.getByRole("menuitem", { name: c.tr("账号设置") }).click();
      await page.getByRole("dialog").waitFor({ timeout: 10000 });
      await c.shot(page, "account-dialog", { settle: 800 });
      await page.keyboard.press("Escape");
      await c.sleep(400);
    });
}
