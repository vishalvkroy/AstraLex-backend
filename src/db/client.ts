import { neon } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-http";
import * as schema from "./schema";

export const pgSql = neon(process.env.DATABASE_URL!);
export const db = drizzle(pgSql, { schema });

/**
 * Run a callback inside a tenant-isolated transaction.
 * Sets app.current_org_id so RLS policies activate.
 */
export async function withTenant<T>(
  orgId: string,
  fn: () => Promise<T>
): Promise<T> {
  await pgSql`SET LOCAL app.current_org_id = ${orgId}`;
  return fn();
}
