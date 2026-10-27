/**
 * 先接后答的收尾话按托管选（docs/superpowers/specs/2026-10-27-ho-design.md §5）：托管时所有者只要点卡片上的「授权 X / 在 Shopify 安装」、
 * 在平台页面点「允许 / 安装」；编辑者请所有者授权；不提 OAuth 客户端、developer token、Client ID。没托管时原话不变（c-connect-flow 守着）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { connectFinalText, connectReuseText } from "../server/engine/connect-first.ts";

const base = { input: "接上 X", locale: "zh" as const, asked: "connect" as const };
const NOT = /OAuth 客户端|developer token|Client ID|Client Secret|开发者后台/;

test("托管 · 所有者：Google Ads / GA4 点「授权 X」、在 Google 页面点「允许」", () => {
  const g = connectFinalText({ ...base, label: "Google Ads", platform: "google_ads", hosted: true, owner: true }, true, "Google Ads");
  assert.match(g, /「授权 Google Ads」/);
  assert.match(g, /允许/);
  assert.doesNotMatch(g, NOT);
  const ga = connectFinalText({ ...base, label: "GA4", platform: "ga4", hosted: true, owner: true }, true, "Google Analytics 4");
  assert.match(ga, /「授权 GA4」/);
  assert.match(ga, /查看者/);
  assert.doesNotMatch(ga, NOT);
});

test("托管 · Shopify：店铺已知直接「在 Shopify 安装」；不知道时先填店铺地址", () => {
  const known = connectFinalText({ ...base, label: "Shopify", platform: "shopify", hosted: true, owner: true, integration: { baseUrl: "https://acme.myshopify.com/admin/api/2026-10" } }, true, "Shopify");
  assert.match(known, /「在 Shopify 安装」/);
  assert.doesNotMatch(known, /店铺地址/);
  assert.doesNotMatch(known, NOT);
  const unknown = connectFinalText({ ...base, label: "Shopify", platform: "shopify", hosted: true, owner: true, integration: { baseUrl: "https://your-store.myshopify.com/admin/api/2026-10" } }, true, "Shopify");
  assert.match(unknown, /店铺地址/);
  assert.match(unknown, /「在 Shopify 安装」/);
});

test("托管 · 编辑者：请工作空间所有者授权；复用没连上的集成时同样按托管说", () => {
  const g = connectFinalText({ ...base, label: "Google Ads", platform: "google_ads", hosted: true, owner: false }, true, "Google Ads");
  assert.match(g, /所有者/);
  assert.doesNotMatch(g, NOT);
  const r = connectReuseText({ ...base, label: "GA4", platform: "ga4", hosted: true, owner: true }, { id: "i", name: "GA4", reauth: false, probe: null });
  assert.match(r, /「授权 GA4」/);
  assert.doesNotMatch(r, NOT);
  const re = connectReuseText({ ...base, label: "GA4", platform: "ga4", hosted: true, owner: true }, { id: "i", name: "GA4", reauth: true, probe: null });
  assert.match(re, /重新授权/);
  assert.doesNotMatch(re, /访问令牌/);
});

test("没托管：原话（还是建 OAuth 客户端）", () => {
  assert.match(connectFinalText({ ...base, label: "Google Ads", platform: "google_ads" }, true, "Google Ads"), /OAuth 客户端/);
});

test("代码复核 Minor 5：复用的托管 Shopify 已有真实店铺时，收尾直接说「在 Shopify 安装」，不再叫人填店铺", () => {
  const r = connectReuseText({ ...base, label: "Shopify", platform: "shopify", hosted: true, owner: true }, { id: "i", name: "Shopify", reauth: false, probe: null, baseUrl: "https://acme.myshopify.com/admin/api/2026-10" });
  assert.match(r, /「在 Shopify 安装」/);
  assert.doesNotMatch(r, /店铺地址/);
});
