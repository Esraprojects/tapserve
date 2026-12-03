import postgres from "postgres";

export type Sql = postgres.Sql;
export type Tx = postgres.TransactionSql;

export function createSql(url: string, options: postgres.Options<{}> = {}): Sql {
  return postgres(url, { max: 10, idle_timeout: 20, ...options });
}

export interface TenantContext {
  tenantId: string;
  userId: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A UUID, or empty for "nobody" (a public receipt has no signed-in user). */
function uuid(value: string): string {
  if (value !== "" && !UUID.test(value)) throw new Error("Expected a UUID");
  return value;
}

/**
 * Opens a transaction and sets the row-level-security context in ONE message to the database
 * ("begin; select set_config(...)"), instead of three round trips. Behind Supabase's transaction
 * pooler, where every parameterised query costs two round trips, this is the cheapest safe way.
 * The ids are strictly checked to be UUIDs before they are placed in the text, so nothing else
 * can reach the statement.
 */
async function inTransaction<T>(sql: Sql, settings: Record<string, string>, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const sets = Object.entries(settings).map(([key, value]) => `set_config('${key}', '${uuid(value)}', true)`);
  const tx = await sql.reserve();
  try {
    await tx.unsafe(`begin; select ${sets.join(", ")}`).simple();
    let result: T;
    try {
      result = await fn(tx as unknown as Tx);
    } catch (err) {
      await tx`rollback`.catch(() => undefined);
      throw err;
    }
    await tx`commit`;
    return result;
  } finally {
    tx.release();
  }
}

/**
 * Run queries for one business. Row-level security reads app.tenant_id, so every
 * statement in fn can only see and change that tenant's rows.
 */
export function withTenant<T>(sql: Sql, ctx: TenantContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return inTransaction(sql, { "app.tenant_id": ctx.tenantId, "app.user_id": ctx.userId }, fn);
}

/** Run queries as a signed-in user before a business is chosen (no tenant rows visible). */
export function withUser<T>(sql: Sql, userId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return inTransaction(sql, { "app.user_id": userId }, fn);
}
