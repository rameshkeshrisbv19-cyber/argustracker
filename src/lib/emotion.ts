import type { Mood } from "./types";

export type Blendshape = { categoryName: string; score: number };

const MOODS: Mood[] = ["Happy", "Neutral", "Stressed", "Angry", "Sad", "Surprised"];

function get(map: Map<string, number>, ...keys: string[]) {
  let v = 0;
  for (const k of keys) v = Math.max(v, map.get(k) ?? 0);
  return v;
}

/**
 * Maps MediaPipe FaceLandmarker ARKit-style blendshape activations onto a
 * 6-class affect vector. This is expression analysis on live geometry only —
 * no face is stored, embedded or identified.
 */
export function moodFromBlendshapes(shapes: Blendshape[]): {
  mood: Mood;
  confidence: number;
  vector: Record<Mood, number>;
} {
  const m = new Map<string, number>();
  for (const s of shapes) m.set(s.categoryName, s.score);

  const smile = (get(m, "mouthSmileLeft") + get(m, "mouthSmileRight")) / 2;
  const cheekSquint = (get(m, "cheekSquintLeft") + get(m, "cheekSquintRight")) / 2;
  const frown = (get(m, "mouthFrownLeft") + get(m, "mouthFrownRight")) / 2;
  const browDown = (get(m, "browDownLeft") + get(m, "browDownRight")) / 2;
  const browInnerUp = get(m, "browInnerUp");
  const browOuterUp = (get(m, "browOuterUpLeft") + get(m, "browOuterUpRight")) / 2;
  const jawOpen = get(m, "jawOpen");
  const eyeWide = (get(m, "eyeWideLeft") + get(m, "eyeWideRight")) / 2;
  const eyeSquint = (get(m, "eyeSquintLeft") + get(m, "eyeSquintRight")) / 2;
  const mouthPress = (get(m, "mouthPressLeft") + get(m, "mouthPressRight")) / 2;
  const noseSneer = (get(m, "noseSneerLeft") + get(m, "noseSneerRight")) / 2;
  const mouthPucker = get(m, "mouthPucker");
  const mouthStretch = (get(m, "mouthStretchLeft") + get(m, "mouthStretchRight")) / 2;

  const raw: Record<Mood, number> = {
    Happy: smile * 1.75 + cheekSquint * 0.85,
    Neutral: 0.24,
    Stressed: browInnerUp * 0.85 + mouthPress * 1.05 + eyeSquint * 0.65 + mouthStretch * 0.7,
    Angry: browDown * 1.55 + noseSneer * 0.95 + mouthPress * 0.5,
    Sad: frown * 1.5 + browInnerUp * 0.75 + mouthPucker * 0.35,
    Surprised: eyeWide * 1.15 + jawOpen * 1.25 + browOuterUp * 0.95,
  };

  // suppression: an open smile shouldn't read as surprise
  raw.Surprised -= smile * 0.6;
  raw.Sad -= smile * 0.9;
  raw.Angry -= smile * 0.7;

  const vals = MOODS.map((k) => Math.max(0.001, raw[k]));
  const t = 1.6;
  const exps = vals.map((v) => Math.exp(v * t));
  const sum = exps.reduce((a, b) => a + b, 0);
  const vector = {} as Record<Mood, number>;
  MOODS.forEach((k, i) => (vector[k] = exps[i] / sum));

  let mood: Mood = "Neutral";
  let confidence = 0;
  MOODS.forEach((k) => {
    if (vector[k] > confidence) {
      confidence = vector[k];
      mood = k;
    }
  });
  return { mood, confidence, vector };
}

/** Head pose (yaw/pitch/roll in degrees) from the 4x4 facial transform matrix. */
export function headPoseFromMatrix(data: number[] | Float32Array) {
  const m = Array.from(data);
  // column-major 4x4
  const r00 = m[0];
  const r10 = m[1];
  const r20 = m[2];
  const r21 = m[6];
  const r22 = m[10];
  const pitch = Math.atan2(-r20, Math.hypot(r21, r22));
  const yaw = Math.atan2(r10, r00);
  const roll = Math.atan2(r21, r22);
  const d = 180 / Math.PI;
  return {
    yaw: Math.round(yaw * d),
    pitch: Math.round(pitch * d),
    roll: Math.round(roll * d),
  };
}

export const MOOD_COLORS: Record<Mood, string> = {
  Happy: "#00ff41",
  Neutral: "#00ffff",
  Stressed: "#ffb300",
  Angry: "#ff2d55",
  Sad: "#7a86ff",
  Surprised: "#ff00e5",
};

export const MOOD_LIST = MOODS;
