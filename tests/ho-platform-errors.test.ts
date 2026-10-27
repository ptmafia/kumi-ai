/**
 * 托管授权时的修法（docs/superpowers/specs/2026-10-27-ho-design.md §4）：卡在 Kumi 那边（Kumi 的 Cloud 项目没有生产权限、没开 API）不让用户去改
 * 自己没有的设置；Shopify 授权失效 / 缺权限说「重新安装」。自带凭据时原来的说法不变。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { accountCheckError, platformFix } from "../shared/ontology/platform-errors.ts";
import { translate } from "../shared/i18n/index.ts";

const gErr = (codes: Record<string, string>, message = "x") => ({ error: { code: 403, status: "PERMISSION_DENIED", message, details: [{ "@type": "type.googleapis.com/google.ads.googleads.v25.errors.GoogleAdsFailure", errors: [{ errorCode: codes, message }] }] } });
const text = (v: { key: string; params?: Record<string, string | number> } | null) => (v ? translate("zh", v.key, v.params) : "");

test("Google Ads：Kumi 的 Cloud 项目没有生产权限 / 没开 API——托管时说是 Kumi 这边，给「改用自己的项目」的出路；自带时说去申请", () => {
  const notApproved = gErr({ authorizationError: "CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION" });
  const hosted = platformFix("google_ads", 403, notApproved, { hosted: true });
  assert.equal(hosted?.kind, "setup");
  assert.match(text(hosted), /Kumi/);
  assert.match(text(hosted), /不是你这边/);
  const own = platformFix("google_ads", 403, notApproved);
  assert.match(text(own), /Google Ads API/);
  assert.match(text(own), /基本权限/);
  assert.doesNotMatch(text(own), /不是你这边/);
  const disabled = { error: { code: 403, status: "PERMISSION_DENIED", message: "Google Ads API has not been used in project 123 before or it is disabled.", details: [{ reason: "SERVICE_DISABLED" }] } };
  assert.match(text(platformFix("google_ads", 403, disabled, { hosted: true })), /不是你这边/);
  assert.match(text(platformFix("ga4", 403, disabled, { hosted: true })), /不是你这边/);
  assert.match(text(platformFix("ga4", 403, disabled)), /启用/, "自带时照旧叫人去启用");
  // 用户这边的问题照旧（账号没有 Google Ads、选了经理账号）
  assert.match(text(platformFix("google_ads", 403, gErr({ authorizationError: "NOT_ADS_USER" }), { hosted: true })), /没有关联任何 Google Ads 账号/);
  // 填编号验证时同一套
  assert.match(text(accountCheckError("google_ads", 403, notApproved, { hosted: true })), /不是你这边/);
});

test("Shopify：托管时 401 / 缺权限说重新安装 Kumi；自带时照旧说 Client ID / 开发者后台", () => {
  assert.match(text(platformFix("shopify", 401, { errors: "Invalid API key or access token" }, { hosted: true })), /重新安装/);
  assert.match(text(platformFix("shopify", 401, { errors: "Invalid API key or access token" })), /Client Secret/);
  const denied = { errors: [{ message: "Access denied for customers field. Required access: `read_customers` access scope.", extensions: { code: "ACCESS_DENIED" } }] };
  const h = text(platformFix("shopify", 200, denied, { hosted: true }));
  assert.match(h, /read_customers/);
  assert.match(h, /重新安装/);
  assert.doesNotMatch(h, /开发者后台/);
  assert.match(text(platformFix("shopify", 200, denied)), /开发者后台/);
});
