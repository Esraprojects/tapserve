import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type Actor, createBill, createOrder, DEMO_EMAIL, DEMO_PASSWORD, getMenu, getTenantAccess, loginWithEmail,
  onboardBusiness, openShift, recordPayments, resetDemo, saveCategory, saveItem, signUpWithEmail, type Sql, withTenant,
} from "@tapserve/db";
import { freshDatabase } from "./db";

let admin: Sql;
let app: Sql;
let demo: Actor;
let real: Actor;

async function businessWithASale(email: string, name: string): Promise<Actor> {
  const user = await signUpWithEmail(app, { email, password: email === DEMO_EMAIL ? DEMO_PASSWORD : "password-1", fullName: name });
  const tenantId = await onboardBusiness(app, user.id, { name, businessType: "cafe", city: "Addis Ababa", subCity: "Bole", branchName: "Main", locale: "en" });
  const access = await getTenantAccess(app, user.id, tenantId);
  const actor = { tenantId, userId: user.id, permissions: access!.permissions };
  const [branch] = await withTenant(app, actor, (tx) => tx<{ id: string }[]>`select id from branches`);
  const categoryId = await saveCategory(app, actor, { nameAm: "መጠጥ", nameEn: "Drinks", station: "barista" });
  await saveItem(app, actor, { categoryId, nameAm: "ቡና", nameEn: "Buna", isFasting: true, variants: [{ nameAm: "", nameEn: "", priceSantim: 4_000 }] });
  const variantId = (await getMenu(app, actor, branch!.id)).categories[0]!.items[0]!.variants[0]!.id;
  await openShift(app, actor, branch!.id, 0);
  const orderId = await createOrder(app, actor, { branchId: branch!.id, type: "takeaway", items: [{ variantId, quantity: 2 }] });
  await recordPayments(app, actor, await createBill(app, actor, orderId), [{ methodCode: "cash", amountSantim: 8_000 }]);
  return actor;
}

const count = (tenantId: string, table: string) =>
  admin<{ n: number }[]>`select count(*)::int as n from ${admin(table)} where tenant_id = ${tenantId}`.then((r) => r[0]!.n);

beforeAll(async () => {
  ({ admin, app } = await freshDatabase());
  demo = await businessWithASale(DEMO_EMAIL, "Demo Café");
  real = await businessWithASale("owner@real.et", "Real Café");
});

afterAll(async () => {
  await app?.end();
  await admin?.end();
});

describe("demo reset", () => {
  it("removes the demo businesses and owner, even with orders, bills and payments", async () => {
    expect(await resetDemo(admin)).toEqual({ tenants: 1 });
    expect(await admin`select 1 from tenants where id = ${demo.tenantId}`).toHaveLength(0);
    expect(await admin`select 1 from users where email = ${DEMO_EMAIL}`).toHaveLength(0);
    for (const table of ["orders", "bills", "payments", "audit_logs"]) expect(await count(demo.tenantId, table)).toBe(0);
  });

  it("leaves every other business untouched", async () => {
    for (const table of ["orders", "bills", "payments", "memberships"]) expect(await count(real.tenantId, table)).toBeGreaterThan(0);
    await expect(loginWithEmail(app, "owner@real.et", "password-1")).resolves.toMatchObject({ email: "owner@real.et" });
  });

  it("does nothing when there is no demo", async () => {
    expect(await resetDemo(admin)).toEqual({ tenants: 0 });
  });

  it("lets the demo be loaded again afterwards", async () => {
    demo = await businessWithASale(DEMO_EMAIL, "Demo Café");
    expect(await count(demo.tenantId, "payments")).toBe(1);
  });
});
