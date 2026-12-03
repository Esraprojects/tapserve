import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type Actor, billCounterOrder, createOrder, getMenu, getTenantAccess, listBills, onboardBusiness, openShift,
  saveCategory, saveItem, settleOfflineSale, signUpWithEmail, type Sql, withTenant,
} from "@tapserve/db";
import { freshDatabase } from "./db";

let admin: Sql;
let app: Sql;
let owner: Actor;
let branchId: string;
let buna: string;

const errorCode = (p: Promise<unknown>) => p.then(() => "ok", (e: { code?: string }) => e.code ?? String(e));

/** What the POS action does with a counter sale that arrives from a device's outbox. */
async function sendOfflineSale(clientUuid: string, quantity: number, payment: Parameters<typeof settleOfflineSale>[3]) {
  const orderId = await createOrder(app, owner, { branchId, type: "counter", clientUuid, items: [{ variantId: buna, quantity }] });
  await billCounterOrder(app, owner, orderId);
  return { orderId, bill: await settleOfflineSale(app, owner, orderId, payment) };
}

beforeAll(async () => {
  ({ admin, app } = await freshDatabase());
  const u = await signUpWithEmail(app, { email: "owner@offline.et", password: "password-1", fullName: "Owner" });
  const tenantId = await onboardBusiness(app, u.id, { name: "Café", businessType: "cafe", city: "Addis Ababa", subCity: "Bole", branchName: "Bole", locale: "en" });
  const access = await getTenantAccess(app, u.id, tenantId);
  owner = { tenantId, userId: u.id, permissions: access!.permissions };
  branchId = access!.branches[0]!.id;
  const cat = await saveCategory(app, owner, { nameAm: "ቡና", nameEn: "Coffee", station: "barista" });
  await saveItem(app, owner, { categoryId: cat, nameAm: "ቡና", nameEn: "Buna", isFasting: true, variants: [{ nameAm: "", nameEn: "", priceSantim: 4_000 }] });
  buna = (await getMenu(app, owner, branchId)).categories[0]!.items[0]!.variants[0]!.id;
});

afterAll(async () => {
  await app?.end();
  await admin?.end();
});

describe("sales paid while offline", () => {
  it("needs an open shift, and keeps the order so the sale can be sent again", async () => {
    const uuid = "00000000-0000-4000-8000-0000000000a1";
    expect(await errorCode(sendOfflineSale(uuid, 1, { methodCode: "cash", expectedTotalSantim: 4_000 }))).toBe("no_open_shift");
    await openShift(app, owner, branchId, 0);
    const { bill } = await sendOfflineSale(uuid, 1, { methodCode: "cash", expectedTotalSantim: 4_000 });
    expect(bill).toMatchObject({ status: "paid", total_santim: 4_000, paid_santim: 4_000 });
  });

  it("records the payment once when the same sale is sent twice", async () => {
    const uuid = "00000000-0000-4000-8000-0000000000a2";
    const pay = { methodCode: "telebirr", reference: "TB991", expectedTotalSantim: 8_000 };
    const first = await sendOfflineSale(uuid, 2, pay);
    const again = await sendOfflineSale(uuid, 2, pay);
    expect(again.orderId).toBe(first.orderId);
    const [count] = await withTenant(app, owner, (tx) => tx<{ n: number }[]>`
      select count(*)::int as n from payments p join bills b on b.id = p.bill_id where b.order_id = ${first.orderId}`);
    expect(count!.n).toBe(1);
  });

  it("pays once when two sends of the same sale arrive at the same moment", async () => {
    const uuid = "00000000-0000-4000-8000-0000000000a3";
    const pay = { methodCode: "cash", expectedTotalSantim: 12_000 };
    const [a, b] = await Promise.allSettled([sendOfflineSale(uuid, 3, pay), sendOfflineSale(uuid, 3, pay)]);
    expect([a.status, b.status].filter((s) => s === "fulfilled").length).toBeGreaterThanOrEqual(1);
    const orderId = (a.status === "fulfilled" ? a.value : (b as PromiseFulfilledResult<{ orderId: string }>).value).orderId;
    const bills = await listBills(app, owner, orderId);
    expect(bills).toHaveLength(1);
    expect(bills[0]).toMatchObject({ status: "paid", paid_santim: 12_000 });
  });

  it("charges nothing when the price changed, until the cashier accepts the new total", async () => {
    const uuid = "00000000-0000-4000-8000-0000000000a4";
    // The device still had the old price (35 birr) when the customer paid.
    expect(await errorCode(sendOfflineSale(uuid, 1, { methodCode: "cash", expectedTotalSantim: 3_500 }))).toBe("price_changed");
    const { bill } = await sendOfflineSale(uuid, 1, { methodCode: "cash", expectedTotalSantim: 3_500, acceptServerTotal: true });
    expect(bill).toMatchObject({ status: "paid", paid_santim: 4_000 });
  });

  it("still asks for the mobile-money reference", async () => {
    const uuid = "00000000-0000-4000-8000-0000000000a5";
    expect(await errorCode(sendOfflineSale(uuid, 1, { methodCode: "telebirr", expectedTotalSantim: 4_000 }))).toBe("reference_required");
  });
});
