import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/**
 * Lightweight NTP-style time endpoint.
 * Client performs the classic 4-timestamp offset calculation:
 *   offset = ((t1 - t0) + (t2 - t3)) / 2
 */
export async function GET(request: Request) {
  const t1 = Date.now();
  const { searchParams } = new URL(request.url);
  const t0 = Number(searchParams.get("t0") ?? t1);
  const t2 = Date.now();
  return NextResponse.json(
    {
      ok: true,
      t0,
      t1,
      t2,
      iso: new Date(t2).toISOString(),
      stratum: 2,
      source: "ARGUS-EDGE-CLOCK",
    },
    { headers: { "cache-control": "no-store" } },
  );
}
