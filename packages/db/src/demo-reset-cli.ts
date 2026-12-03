/**
 * Wipes the demo businesses so `pnpm db:seed` can load them fresh. Run nightly on the public demo.
 * Uses DATABASE_ADMIN_URL (owner connection). Real businesses are never touched.
 */
import { createSql } from "./client";
import { resetDemo } from "./demo";

const url = process.env.DATABASE_ADMIN_URL;
if (!url) {
  console.error("Set DATABASE_ADMIN_URL (see .env.example)");
  process.exit(1);
}
const admin = createSql(url, { max: 1 });
try {
  const { tenants } = await resetDemo(admin);
  console.log(tenants ? `Removed ${tenants} demo business(es).` : "No demo data to remove.");
} finally {
  await admin.end();
}
