// 「去连接」抽屉里按平台写的「在 X 上要做的事」（C 成熟连接，设计 §2.3）：内置模板的四个平台，每步一句「去哪、做什么」，附平台入口。
// 只在按内置模板建的集成上显示（templatePlatformOf：这个平台的标准读动作都在、写法对）；长尾平台不显示。文案是 msg 源文案，界面里 t() 翻译。
// Figma（落地页照设计稿还原，shared/figma.ts）不是本体的数据平台，也有内置模板与接入步骤：个人访问令牌，工作空间所有者填一次。
import { msg } from "./i18n/index.ts";
import { checkStandardActions, STANDARD_PLATFORMS, type ActionLike, type StandardPlatform } from "./ontology/standard-actions.ts";
import { isFigmaTemplate } from "./figma.ts";

/** 有内置模板与接入步骤的平台：本体的标准平台 + Figma */
export type GuidePlatform = StandardPlatform | "figma";
/** label：标题「在 X 上要做的事」里的 X（Google Ads、GA4 的事都在 Google 那边做，写 Google）；needs：开头一行，要准备什么、大约多久 */
export type PlatformGuide = { platform: GuidePlatform; label: string; needs?: string; steps: string[]; links: { label: string; url: string }[] };

const GUIDES: Partial<Record<GuidePlatform, Omit<PlatformGuide, "platform">>> = {
  meta: {
    label: "Meta",
    needs: msg("需要：Meta Business Suite 的管理员权限。大约 5 分钟。"),
    steps: [
      msg("在 Meta Business Suite 的「业务设置 → 用户 → 系统用户」里新建一个系统用户（员工角色就够）。"),
      msg("点「分配资产」，把要看的广告账户分配给它，只读就够。"),
      msg("点「生成令牌」，选一个应用、勾选 ads_read，复制令牌填到下面。"),
    ],
    links: [
      { label: msg("打开系统用户设置"), url: "https://business.facebook.com/settings/system-users" },
      { label: msg("Meta 官方说明"), url: "https://developers.facebook.com/docs/marketing-api/system-users" },
    ],
  },
  google_ads: {
    label: "Google",
    needs: msg("需要：一个 Google Cloud 项目，和一个 Google Ads 经理账号（MCC，用来拿 developer token）。大约 15 分钟；developer token 第一次申请基本权限要等几个工作日，期间可以先上传花费表。"),
    steps: [
      msg("在 Google Cloud Console 新建（或选）一个项目，在「API 和服务 → 库」里启用 Google Ads API。"),
      msg("配置 OAuth 同意屏幕：公司用 Google Workspace 时选「内部」；否则选「外部」，并把发布状态改成「正式版」——停在「测试」时授权 7 天后就会失效。只读权限不用等 Google 审核，授权时提示「应用未经验证」点「继续」即可。"),
      msg("「凭据 → 创建凭据 → OAuth 客户端 ID」，类型选「Web 应用」，把下面的回调地址粘贴进「已获授权的重定向 URI」，再把 Client ID 与 Client Secret 填到下面。"),
      msg("点「授权」，用能看到广告账户的 Google 账号登录。"),
      msg("在 Google Ads 经理账号的「工具 → API 中心」复制 developer token，填到下面「额外请求头」的 developer-token；经理账号代管广告账户时，login-customer-id 填经理账号编号。只有测试权限的 token 只能读测试账号，要申请基本权限。"),
    ],
    links: [
      { label: msg("启用 Google Ads API"), url: "https://console.cloud.google.com/apis/library/googleads.googleapis.com" },
      { label: msg("developer token 说明"), url: "https://developers.google.com/google-ads/api/docs/api-policy/developer-token" },
    ],
  },
  ga4: {
    label: "Google",
    needs: msg("需要：一个 Google Cloud 项目，和一个在 GA4 媒体资源上至少是「查看者」的 Google 账号。大约 10 分钟。"),
    steps: [
      msg("在 Google Cloud Console 新建（或选）一个项目，在「API 和服务 → 库」里启用 Google Analytics Data API。"),
      msg("配置 OAuth 同意屏幕：公司用 Google Workspace 时选「内部」；否则选「外部」，并把发布状态改成「正式版」——停在「测试」时授权 7 天后就会失效。只读权限不用等 Google 审核，授权时提示「应用未经验证」点「继续」即可。"),
      msg("「凭据 → 创建凭据 → OAuth 客户端 ID」，类型选「Web 应用」，把下面的回调地址粘贴进「已获授权的重定向 URI」，再把 Client ID 与 Client Secret 填到下面。"),
      msg("点「授权」，用在 GA4 媒体资源上至少是「查看者」的 Google 账号登录。媒体资源编号接好后在对话里填。"),
    ],
    links: [{ label: msg("启用 Google Analytics Data API"), url: "https://console.cloud.google.com/apis/library/analyticsdata.googleapis.com" }],
  },
  shopify: {
    label: "Shopify",
    needs: msg("需要：店铺所在组织的 Shopify 开发者后台权限。大约 10 分钟。"),
    steps: [
      msg("在下面填店铺地址（xxx.myshopify.com）。"),
      msg("打开 Shopify 开发者后台（Dev Dashboard），新建一个应用（要和店铺属于同一个组织）。"),
      msg("在应用的版本里勾选只读权限 read_orders、read_customers、read_products、read_inventory，发布这个版本。"),
      msg("把应用安装到你的店铺，在应用的「设置」里复制 Client ID 与 Client Secret，填到下面。"),
    ],
    links: [
      { label: msg("打开 Shopify 开发者后台"), url: "https://dev.shopify.com/dashboard" },
      { label: msg("Shopify 官方说明"), url: "https://shopify.dev/docs/apps/build/authentication-authorization/access-tokens/client-credentials-grant" },
    ],
  },
  figma: {
    label: "Figma",
    needs: msg("需要：一个能打开这份设计稿的 Figma 账号。大约 2 分钟。"),
    steps: [
      msg("在 Figma 左上角点头像 →「Settings」→「Security」，找到「Personal access tokens」，点「Generate new token」。"),
      msg("名字随便起（例如 Kumi），权限里「File content」选只读（Read-only），其余不用勾；有效期按公司要求选。"),
      msg("复制生成的令牌（以 figd_ 开头，只显示一次），填到下面。"),
    ],
    links: [
      { label: msg("打开 Figma 设置"), url: "https://www.figma.com/settings" },
      { label: msg("Figma 官方说明"), url: "https://help.figma.com/hc/en-us/articles/8085703771159-Manage-personal-access-tokens" },
    ],
  },
};

/** 集成是按哪个平台的内置模板建的：这个平台的标准读动作都在、写法对（可以另有别的动作，例如补上的写动作）；走 MCP 的平台不算 */
export function templatePlatformOf(cfg: { actions?: ActionLike[] } | null | undefined): GuidePlatform | null {
  const actions = cfg?.actions ?? [];
  if (!actions.length) return null;
  if (isFigmaTemplate(cfg as never)) return "figma";
  for (const p of Object.keys(GUIDES) as GuidePlatform[]) {
    if (p === "figma" || STANDARD_PLATFORMS[p].transport === "mcp") continue;
    const chk = checkStandardActions(p, actions);
    const optional = p === "shopify" ? new Set(["list_products", "list_product_variants", "get_product_inventory"]) : new Set<string>();
    if (!chk.missing.filter((m) => !optional.has(m)).length && !chk.mismatched.length) return p;
  }
  return null;
}

export function platformGuide(p: GuidePlatform | null | undefined): PlatformGuide | null {
  const g = p ? GUIDES[p] : undefined;
  return g ? { platform: p!, ...g } : null;
}
