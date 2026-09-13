import { NextResponse } from "next/server";
import { tryGetDb } from "@/db";
import { detectionEvents, threatAlerts, envSnapshots } from "@/db/schema";
import { desc, eq, sql } from "drizzle-orm";

export const dynamic = "force-dynamic";

type EventPayload = {
  targetId: string;
  mood?: string;
  moodConfidence?: number;
  speedKmh?: number;
  heading?: string;
  posture?: string;
  activity?: string;
  clothingColor?: string;
  ageRange?: string;
  genderGuess?: string;
  dwellMs?: number;
};

type AlertPayload = { level: string; code: string; message: string };

type EnvPayload = {
  envTime?: string;
  envConfidence?: number;
  lux?: number;
  colorTempK?: number;
  skyState?: string;
  roadState?: string;
};

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      roomId?: string;
      events?: EventPayload[];
      alerts?: AlertPayload[];
      env?: EnvPayload;
    };
    const roomId = body.roomId;
    if (!roomId) return NextResponse.json({ error: "roomId required" }, { status: 400 });

    const db = tryGetDb();
    // No database configured (e.g. running locally without Postgres): accept
    // the telemetry silently instead of 500-ing on every poll.
    if (!db) return NextResponse.json({ ok: true, offline: true });

    if (body.events?.length) {
      await db.insert(detectionEvents).values(
        body.events.slice(0, 80).map((e) => ({
          roomId,
          targetId: e.targetId,
          mood: e.mood ?? null,
          moodConfidence: e.moodConfidence ?? null,
          speedKmh: e.speedKmh ?? null,
          heading: e.heading ?? null,
          posture: e.posture ?? null,
          activity: e.activity ?? null,
          clothingColor: e.clothingColor ?? null,
          ageRange: e.ageRange ?? null,
          genderGuess: e.genderGuess ?? null,
          dwellMs: e.dwellMs != null ? Math.round(e.dwellMs) : null,
        })),
      );
    }

    if (body.alerts?.length) {
      await db.insert(threatAlerts).values(
        body.alerts.slice(0, 20).map((a) => ({
          roomId,
          level: a.level,
          code: a.code,
          message: a.message,
        })),
      );
    }

    if (body.env) {
      await db.insert(envSnapshots).values({
        roomId,
        envTime: body.env.envTime ?? null,
        envConfidence: body.env.envConfidence ?? null,
        lux: body.env.lux ?? null,
        colorTempK: body.env.colorTempK ?? null,
        skyState: body.env.skyState ?? null,
        roadState: body.env.roadState ?? null,
      });
    }

    return NextResponse.json({ ok: true });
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
  if (!roomId) return NextResponse.json({ error: "roomId required" }, { status: 400 });

  try {
    const db = tryGetDb();
    // No database configured: return neutral stats rather than a 500, so the
    // HUD renders zeroes instead of spamming the console every poll.
    if (!db) {
      return NextResponse.json({
        ok: true,
        offline: true,
        totals: { total: 0, uniqueTargets: 0, avgSpeed: 0 },
        moods: [],
        alerts: [],
      });
    }

    const [totals] = await db
      .select({
        total: sql<number>`count(*)::int`,
        uniqueTargets: sql<number>`count(distinct ${detectionEvents.targetId})::int`,
        avgSpeed: sql<number>`coalesce(avg(${detectionEvents.speedKmh}), 0)::float8`,
      })
      .from(detectionEvents)
      .where(eq(detectionEvents.roomId, roomId));

    const moods = await db
      .select({
        mood: detectionEvents.mood,
        count: sql<number>`count(*)::int`,
      })
      .from(detectionEvents)
      .where(eq(detectionEvents.roomId, roomId))
      .groupBy(detectionEvents.mood);

    const alerts = await db
      .select()
      .from(threatAlerts)
      .where(eq(threatAlerts.roomId, roomId))
      .orderBy(desc(threatAlerts.createdAt))
      .limit(20);

    return NextResponse.json({ ok: true, totals, moods, alerts });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "unknown" },
      { status: 500 },
    );
  }
}