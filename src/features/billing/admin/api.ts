// 平台管理「订阅」的接口（计划 §A.8 的 admin 部分；服务端 server/billing/admin.ts、catalog.ts、offline.ts）。类型与服务端返回的形状一致。
import { api, post, put } from "@/api";
import type { CatalogEntry, CatalogKind } from "../../../../shared/billing/catalog";
import type { PlanDef } from "../../../../shared/billing/plans";
import type { BalanceView, CreditPackDef, Currency, Entitlements, PlanId, SubscriptionStatus, SubscriptionView } from "../../../../shared/billing/types";

export type AdminFilter = "all" | "awaiting" | "past_due" | "paused";
export type AdminWorkspaceRow = {
  id: string;
  name: string;
  ownerEmail: string | null;
  plan: PlanId;
  status: SubscriptionStatus;
  used: number;
  total: number | null;
  awaiting: boolean;
  pastDue: boolean;
  paused: boolean;
  createdAt: number;
};
export type InvoiceLine =
  | { kind: "plan" | "seat"; plan: PlanId; interval: "month" | "year"; quantity: number; unitAmount: number; amount: number }
  | { kind: "pack"; pack: string; credits: number; quantity: number; unitAmount: number; amount: number }
  | { kind: "proration" | "tax"; amount: number }
  | { kind: "manual"; description: string; quantity: number; unitAmount: number; amount: number };
export type AdminInvoice = {
  id: string;
  number: string;
  kind: "subscription" | "credits" | "seats" | "manual";
  channel: string;
  status: "open" | "paid" | "void" | "uncollectible";
  currency: Currency;
  subtotal: number;
  tax: number;
  total: number;
  lines: InvoiceLine[];
  applies: { type: "subscription"; plan: PlanId; interval: "month" | "year" } | { type: "credits"; pack: string; credits: number } | { type: "none" };
  reference: string | null;
  dueAt: number | null;
  paidAt: number | null;
  taxInvoice: { number?: string; issuedAt?: number } | null;
  note: string | null;
  createdAt: number;
};
export type AdminLedgerRow = { at: number; credits: number; reason: string; note: string | null; by: string | null };
export type AdminWorkspaceDetail = {
  workspace: { id: string; name: string; createdAt: number };
  owners: { id: string; email: string; name: string }[];
  subscription: SubscriptionView;
  planEntitlements: Entitlements;
  overrides: Partial<Entitlements>;
  balance: BalanceView;
  grantedThisPeriod: number;
  ledger: AdminLedgerRow[];
  invoices: AdminInvoice[];
  cards: { bound: number; blocked: number };
};
export type CatalogVersionItem = CatalogEntry & { isDefault: boolean; current: boolean; resolved: PlanDef | CreditPackDef };
export type CatalogGroup = { kind: CatalogKind; key: string; current: string | null; versions: CatalogVersionItem[] };
export type CatalogListing = { plans: CatalogGroup[]; packs: CatalogGroup[] };

const enc = encodeURIComponent;
export const adminApi = {
  list: (q: string, filter: AdminFilter) => api<AdminWorkspaceRow[]>(`/admin/billing/workspaces?q=${enc(q)}&filter=${filter}`),
  detail: (id: string) => api<AdminWorkspaceDetail>(`/admin/billing/workspaces/${enc(id)}`),
  update: (id: string, body: { plan: PlanId; interval?: "none" | "month" | "year"; seats?: number; periodEnd?: number | null; overrides?: Partial<Entitlements> | null; reason: string }) =>
    put<AdminWorkspaceDetail>(`/admin/billing/workspaces/${enc(id)}`, body),
  grant: (id: string, body: { credits: number; validDays?: number; reason: string }) => post<BalanceView>(`/admin/billing/workspaces/${enc(id)}/grant`, body),
  clawback: (id: string, body: { credits: number; reason: string }) => post<BalanceView>(`/admin/billing/workspaces/${enc(id)}/clawback`, body),
  resume: (id: string, reason: string) => post<BalanceView>(`/admin/billing/workspaces/${enc(id)}/resume-models`, { reason }),
  registerInvoice: (id: string, body: unknown) => post<AdminInvoice>(`/admin/billing/workspaces/${enc(id)}/invoices`, body),
  markPaid: (invoiceId: string, body: { paidAt?: number; channelRef?: string; note?: string }) => post<AdminInvoice>(`/admin/billing/invoices/${enc(invoiceId)}/paid`, body),
  voidInvoice: (invoiceId: string, reason: string) => post<AdminInvoice>(`/admin/billing/invoices/${enc(invoiceId)}/void`, { reason }),
  setTax: (invoiceId: string, body: { number: string; reason: string }) => put<AdminInvoice>(`/admin/billing/invoices/${enc(invoiceId)}/tax`, body),
  catalog: () => api<CatalogListing>("/admin/billing/catalog"),
  saveVersion: (body: { kind: CatalogKind; key: string; version: string; data: unknown; note?: string }) => post<CatalogEntry>("/admin/billing/catalog", body),
  setStatus: (id: string, status: "active" | "retired", reason: string) => put<CatalogEntry>(`/admin/billing/catalog/${enc(id)}/status`, { status, reason }),
};
