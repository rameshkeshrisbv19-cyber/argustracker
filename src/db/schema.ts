import {
  pgTable,
  serial,
  text,
  integer,
  doublePrecision,
  timestamp,
  jsonb,
  index,
} from "drizzle-orm/pg-core";

/**
 * ARGUS persistence layer.
 * PRIVACY: only anonymous, aggregate-safe analytics are stored.
 * No face images, no embeddings, no identity data ever leaves the browser.
 */

export const sessions = pgTable("argus_sessions", {
  id: serial("id").primaryKey(),
  roomId: text("room_id").notNull().unique(),
  role: text("role").notNull().default("command"),
  status: text("status").notNull().default("STANDBY"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  lastSeen: timestamp("last_seen", { withTimezone: true }).notNull().defaultNow(),
  meta: jsonb("meta").$type<Record<string, unknown>>(),
});

export const detectionEvents = pgTable(
  "argus_detection_events",
  {
    id: serial("id").primaryKey(),
    roomId: text("room_id").notNull(),
    targetId: text("target_id").notNull(),
    mood: text("mood"),
    moodConfidence: doublePrecision("mood_confidence"),
    speedKmh: doublePrecision("speed_kmh"),
    heading: text("heading"),
    posture: text("posture"),
    activity: text("activity"),
    clothingColor: text("clothing_color"),
    ageRange: text("age_range"),
    genderGuess: text("gender_guess"),
    dwellMs: integer("dwell_ms"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("argus_events_room_idx").on(table.roomId, table.createdAt)],
);

export const threatAlerts = pgTable("argus_threat_alerts", {
  id: serial("id").primaryKey(),
  roomId: text("room_id").notNull(),
  level: text("level").notNull(),
  code: text("code").notNull(),
  message: text("message").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const envSnapshots = pgTable("argus_env_snapshots", {
  id: serial("id").primaryKey(),
  roomId: text("room_id").notNull(),
  envTime: text("env_time"),
  envConfidence: doublePrecision("env_confidence"),
  lux: doublePrecision("lux"),
  colorTempK: doublePrecision("color_temp_k"),
  skyState: text("sky_state"),
  roadState: text("road_state"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
