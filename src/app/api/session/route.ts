import { NextResponse } from "next/server";
import { tryGetDb } from "@/db";
import { sessions } from "@/db/schema";
import { eq, sql } from "drizzle-orm";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      roomId?: string;
      role?: string;
      status?: string;
      meta?: Record<string, unknown>;
    };

    if (!body.roomId) {
      return NextResponse.json({ error: "roomId required" }, { status: 400 });
    }

    const db = tryGetDb();
    // No database configured (local dev without Postgres): acknowledge the
    // session without persisting, instead of 500-ing.
    if (!db) return NextResponse.json({ ok: true, offline: true, session: null });

    const [row] = await db
      .insert(sessions)
      .values({
        roomId: body.roomId,
        role: body.role ?? "command",
        status: body.status ?? "STANDBY",
        meta: body.meta ?? {},
      })
      .onConflictDoUpdate({
        target: sessions.roomId,
        set: {
          status: body.status ?? "STANDBY",
          lastSeen: sql`now()`,
          meta: body.meta ?? {},
        },
      })
      .returning();

    return NextResponse.json({ ok: true, session: row });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "unknown" },
      { status: 500 },
    );
  }
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const roomId = searchParams.get("roomId");
  if (!roomId) {
    return NextResponse.json({ error: "roomId required" }, { status: 400 });
  }
  try {
    const db = tryGetDb();
    if (!db) return NextResponse.json({ ok: true, offline: true, session: null });

    const rows = await db.select().from(sessions).where(eq(sessions.roomId, roomId)).limit(1);
    return NextResponse.json({ ok: true, session: rows[0] ?? null });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "unknown" },
      { status: 500 },
    );
  }
}