"use server";

import { z } from "zod";
import { addItems, billCounterOrder, createOrder, DomainError, listBills, openOrderForTable, settleOfflineSale } from "@tapserve/db";
import { isLocale } from "@tapserve/i18n";
import { db } from "@/server/db";
import { appContext } from "@/server/context";

const line = z.object({
  variantId: z.string().uuid(),
  quantity: z.number().int().min(1).max(999),
  notes: z.string().max(300).optional(),
  modifierIds: z.array(z.string().uuid()).max(20).optional(),
});

const payload = z.object({
  locale: z.string(),
  clientUuid: z.string().uuid(),
  orderId: z.string().uuid().optional(),
  type: z.enum(["dine_in", "takeaway", "delivery", "counter"]),
  tableId: z.string().uuid().nullable().optional(),
  guestCount: z.number().int().min(1).max(500).nullable().optional(),
  note: z.string().max(300).optional(),
  items: z.array(line).min(1).max(200),
  /** Set when a waiter resolves an offline conflict: the table got an order meanwhile, so add to it. */
  appendIfTableBusy: z.boolean().optional(),
  /** A counter sale the customer paid for while the device was offline. */
  payment: z.object({
    methodCode: z.string().min(1).max(40),
    reference: z.string().max(100).optional(),
    expectedTotalSantim: z.number().int().min(0),
    acceptServerTotal: z.boolean().optional(),
  }).optional(),
});

export type SubmitOrderPayload = z.infer<typeof payload>;
export type SubmitOrderResult =
  | { ok: true; orderId: string }
  /** For "price_changed", orderId and totalSantim say which order was kept and what it now costs. */
  | { ok: false; error: string; orderId?: string; totalSantim?: number };

/**
 * Called by the POS screen and its offline outbox. Prices always come from the server, and the
 * device's clientUuid makes a re-send safe. Counter sales get their bill straight away so the
 * cashier lands on the payment screen.
 */
export async function submitOrderAction(input: SubmitOrderPayload): Promise<SubmitOrderResult> {
  const parsed = payload.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid_input" };
  const data = parsed.data;
  const locale = isLocale(data.locale) ? data.locale : "am";
  try {
    const { actor, branchId, can } = await appContext(locale);
    // Refuse a payment the server cannot take before anything is created, so a refusal leaves nothing behind.
    if (data.payment && (data.orderId || data.type !== "counter" || !can("payment.record"))) return { ok: false, error: "forbidden" };
    if (data.orderId) {
      await addItems(db(), actor, data.orderId, data.items, data.clientUuid);
      return { ok: true, orderId: data.orderId };
    }
    const tableId = data.type === "dine_in" ? data.tableId ?? null : null;
    let orderId: string;
    try {
      orderId = await createOrder(db(), actor, {
        branchId,
        type: data.type,
        tableId,
        guestCount: data.guestCount ?? null,
        note: data.note,
        clientUuid: data.clientUuid,
        items: data.items,
      });
    } catch (err) {
      if (!(err instanceof DomainError && err.code === "table_occupied" && data.appendIfTableBusy && tableId)) throw err;
      const open = await openOrderForTable(db(), actor, tableId);
      if (!open) throw err;
      await addItems(db(), actor, open, data.items, data.clientUuid);
      return { ok: true, orderId: open };
    }
    if (data.type === "counter" && can("payment.record")) {
      await billCounterOrder(db(), actor, orderId);
      if (data.payment) {
        try {
          await settleOfflineSale(db(), actor, orderId, data.payment);
        } catch (err) {
          if (!(err instanceof DomainError && err.code === "price_changed")) throw err;
          const open = (await listBills(db(), actor, orderId)).find((b) => b.status === "open");
          return { ok: false, error: err.code, orderId, totalSantim: open ? open.total_santim - open.paid_santim : undefined };
        }
      }
    }
    return { ok: true, orderId };
  } catch (err) {
    if (err instanceof DomainError) return { ok: false, error: err.code };
    if (err && typeof err === "object" && "digest" in err) throw err;
    console.error(err);
    return { ok: false, error: "unknown" };
  }
}
