import type { Sql, Tx } from "./client";

/** The public demo account. Its password is not a secret: the "Try the demo" button signs in with it. */
export const DEMO_EMAIL = "demo@tapserve.et";
export const DEMO_PASSWORD = "demo-pass-123";

/**
 * Tables with a tenant_id, ordered so every table comes before the tables it references.
 * Many tenant foreign keys are composite (tenant_id, id) and do not cascade, so a plain
 * `delete from tenants` is refused; deleting children first works with ordinary privileges.
 */
async function tenantTablesChildFirst(tx: Tx): Promise<string[]> {
  const tables = await tx<{ name: string }[]>`
    select c.relname as name from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    join pg_attribute a on a.attrelid = c.oid and a.attname = 'tenant_id' and not a.attisdropped
    where n.nspname = 'public' and c.relkind = 'r'`;
  const edges = await tx<{ child: string; parent: string }[]>`
    select c.conrelid::regclass::text as child, c.confrelid::regclass::text as parent
    from pg_constraint c where c.contype = 'f' and c.conrelid <> c.confrelid`;
  const names = new Set(tables.map((t) => t.name));
  const parentsOf = new Map<string, Set<string>>([...names].map((n) => [n, new Set<string>()]));
  for (const e of edges) if (names.has(e.child) && names.has(e.parent)) parentsOf.get(e.child)!.add(e.parent);

  // Repeatedly take tables that nothing remaining still references.
  const order: string[] = [];
  const left = new Set(names);
  while (left.size) {
    const leaves = [...left].filter((t) => ![...left].some((o) => o !== t && parentsOf.get(o)!.has(t)));
    if (!leaves.length) throw new Error(`Foreign-key cycle between: ${[...left].join(", ")}`);
    for (const t of leaves.sort()) { order.push(t); left.delete(t); }
  }
  return order;
}

/**
 * Removes every business the demo owner belongs to (including any a visitor created while signed in
 * as the demo), then the demo owner. Real businesses are never touched.
 * Needs the owner connection: the app role cannot delete audit logs or stock history.
 * Staff users are kept: they hold no data of their own, and the seed reuses them by phone number.
 */
export async function resetDemo(admin: Sql): Promise<{ tenants: number }> {
  return admin.begin(async (tx) => {
    const [user] = await tx<{ id: string }[]>`select id from users where email = ${DEMO_EMAIL}`;
    if (!user) return { tenants: 0 };
    const ids = (await tx<{ tenant_id: string }[]>`select tenant_id from memberships where user_id = ${user.id}`)
      .map((r) => r.tenant_id);
    if (ids.length) {
      for (const table of await tenantTablesChildFirst(tx)) {
        await tx`delete from ${tx(table)} where tenant_id = any(${ids}::uuid[])`;
      }
      await tx`delete from tenants where id = any(${ids}::uuid[])`;
    }
    await tx`delete from users where id = ${user.id}`;
    return { tenants: ids.length };
  });
}
