// 账单（billing_invoices，设计 6.7；B5）：Kumi 侧每笔应收一行——Stripe 账单的镜像（channelRef = Stripe 的 invoice / checkout session id）
// 与线下原件（付款通知书、日本請求書，channelRef = 外部编号）。编号 KM-<yyMM>-<4 位大写字母数字>，线下付款的识别码 reference = 同一个编号。
// lines / applies 存 JSON：lines 是机器可读的明细（界面按语言渲染），applies 是「付款后要生效的内容」（markInvoicePaid 按它开通）。
import { randomInt } from "node:crypto";
import { In } from "typeorm";
import type { BillingDetails, Currency, InvoiceKind, InvoiceStatus, Interval, PlanId, PriceSnapshot } from "../../shared/billing/types.ts";
import { repo } from "../db/data-source.ts";
import { BillingInvoices, type BillingInvoiceRow } from "../db/entities.ts";
import { id } from "../store.ts";

export type InvoiceRow = BillingInvoiceRow;

export type InvoiceLine =
  | { kind: "plan"; plan: PlanId; interval: Exclude<Interval, "none">; quantity: number; unitAmount: number; amount: number }
  | { kind: "seat"; plan: PlanId; interval: Exclude<Interval, "none">; quantity: number; unitAmount: number; amount: number }
  | { kind: "pack"; pack: string; credits: number; quantity: number; unitAmount: number; amount: number }
  | { kind: "proration"; amount: number }
  | { kind: "tax"; rate: number; amount: number }
  | { kind: "manual"; description: string; quantity: number; unitAmount: number; amount: number };

export type InvoiceApplies =
  | { type: "subscription"; plan: PlanId; interval: Exclude<Interval, "none">; planVersion: string; price: PriceSnapshot | null; seats: number; periodStart: number; periodEnd: number; renewal: boolean }
  | { type: "credits"; pack: string; version: string; credits: number; validDays: number }
  | { type: "none" };

export type InvoiceView = {
  id: string;
  number: string;
  kind: InvoiceKind;
  channel: string;
  status: InvoiceStatus;
  currency: Currency;
  subtotal: number;
  tax: number;
  total: number;
  lines: InvoiceLine[];
  applies: InvoiceApplies;
  reference: string | null;
  dueAt: number | null;
  paidAt: number | null;
  hostedUrl: string | null;
  taxInvoice: unknown;
  note: string | null;
  createdAt: number;
};

const ALNUM = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export function invoiceNumber(at: number): string {
  const d = new Date(at);
  const yymm = `${String(d.getUTCFullYear()).slice(2)}${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  let s = "";
  for (let i = 0; i < 4; i++) s += ALNUM[randomInt(ALNUM.length)];
  return `KM-${yymm}-${s}`;
}

export const parseJson = <T>(s: string | null | undefined, fallback: T): T => {
  if (!s) return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
};

/** 插一张账单：编号先查重再插（撞号的概率是 1 / 32^4 量级，查到了换一个）。可在事务里调 */
export async function insertInvoice(r: {
  workspaceId: string;
  kind: InvoiceKind;
  channel: "stripe" | "offline";
  status: InvoiceStatus;
  currency: Currency;
  subtotal: number;
  tax: number;
  lines: InvoiceLine[];
  applies: InvoiceApplies;
  reference?: boolean;
  dueAt?: number | null;
  paidAt?: number | null;
  channelRef?: string | null;
  hostedUrl?: string | null;
  note?: string | null;
  details?: BillingDetails | null;
  createdBy: string;
  at: number;
}): Promise<InvoiceRow> {
  let number = invoiceNumber(r.at);
  for (let i = 0; i < 5 && (await repo(BillingInvoices).exists({ where: { number } })); i++) number = invoiceNumber(r.at);
  const row: InvoiceRow = {
    id: id("binv"),
    workspaceId: r.workspaceId,
    number,
    kind: r.kind,
    channel: r.channel,
    status: r.status,
    currency: r.currency,
    subtotal: r.subtotal,
    tax: r.tax,
    total: r.subtotal + r.tax,
    lines: JSON.stringify(r.lines),
    applies: JSON.stringify(r.applies),
    reference: r.reference ? number : null,
    dueAt: r.dueAt ?? null,
    paidAt: r.paidAt ?? null,
    channelRef: r.channelRef ?? null,
    hostedUrl: r.hostedUrl ?? null,
    // 线下账单把开票信息一起存下（付款通知书打印时用当时的抬头）
    taxInvoice: r.details ? JSON.stringify({ details: r.details }) : null,
    note: r.note ?? null,
    createdBy: r.createdBy,
    createdAt: r.at,
    updatedAt: r.at,
  };
  await repo(BillingInvoices).insert(row);
  return row;
}

export function invoiceView(r: InvoiceRow): InvoiceView {
  return {
    id: r.id,
    number: r.number,
    kind: r.kind as InvoiceKind,
    channel: r.channel,
    status: r.status as InvoiceStatus,
    currency: r.currency as Currency,
    subtotal: Number(r.subtotal),
    tax: Number(r.tax),
    total: Number(r.total),
    lines: parseJson<InvoiceLine[]>(r.lines, []),
    applies: parseJson<InvoiceApplies>(r.applies, { type: "none" }),
    reference: r.reference ?? null,
    dueAt: r.dueAt == null ? null : Number(r.dueAt),
    paidAt: r.paidAt == null ? null : Number(r.paidAt),
    hostedUrl: r.hostedUrl ?? null,
    taxInvoice: parseJson<unknown>(r.taxInvoice, null),
    note: r.note ?? null,
    createdAt: Number(r.createdAt),
  };
}

/** 工作空间最近的账单（「套餐与账单 → 账单」） */
export async function recentInvoices(workspaceId: string, limit = 24): Promise<InvoiceView[]> {
  const rows = await repo(BillingInvoices).find({ where: { workspaceId }, order: { createdAt: "DESC" }, take: limit });
  return rows.map(invoiceView);
}

/** 工作空间未付的线下账单（付款通知书；每个工作空间同时只能有一张） */
export async function openOfflineInvoices(workspaceIds: string[]): Promise<InvoiceRow[]> {
  if (!workspaceIds.length) return [];
  return repo(BillingInvoices).find({ where: { workspaceId: In(workspaceIds), channel: "offline", status: "open" } });
}

/** 日元加 10% 消费税（设计 6.3：Stripe 固定税率单列）；人民币价格含税、美元 MVP 不算税（Q2） */
export const taxFor = (currency: Currency, subtotal: number): number => (currency === "JPY" ? Math.floor(subtotal / 10) : 0);
