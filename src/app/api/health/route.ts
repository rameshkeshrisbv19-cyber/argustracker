import { getDb, isDbConfigured } from "@/db";
import { sql } from "drizzle-orm";

export const dynamic = "force-dynamic";

export async function GET() {
  // The vision app does not require a database — the routes that use one
  // degrade gracefully. So a missing DATABASE_URL is a HEALTHY state, not a
  // failure; only a configured-but-unreachable database is a real error.
  if (!isDbConfigured()) {
    return Response.json({ ok: true, db: false, note: "DATABASE_URL not configured (optional)" });
  }
  try {
    await getDb().execute(sql`select 1`);
    return Response.json({ ok: true, db: true });
  } catch {
    return Response.json({ ok: false, db: false, error: "database unreachable" }, { status: 500 });
  }
}