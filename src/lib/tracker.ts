import type { BBox, Calibration, Heading, Posture } from "./types";

/**
 * Constant-velocity Kalman filter over the centroid (x, y) with
 * exponentially smoothed box dimensions. Prevents ID flicker and
 * gives a de-noised velocity estimate used for speed computation.
 */
export class KalmanCV {
  x: number;
  y: number;
  vx = 0;
  vy = 0;
  // covariance (diagonal-ish, 4x4 stored compactly)
  private p = [500, 500, 500, 500];
  private q = 0.35; // process noise
  private r = 6; // measurement noise

  constructor(x: number, y: number) {
    this.x = x;
    this.y = y;
  }

  predict(dt: number) {
    this.x += this.vx * dt;
    this.y += this.vy * dt;
    for (let i = 0; i < 4; i++) this.p[i] += this.q * dt * 100;
    return { x: this.x, y: this.y };
  }

  update(mx: number, my: number) {
    const kx = this.p[0] / (this.p[0] + this.r);
    const ky = this.p[1] / (this.p[1] + this.r);
    const rx = mx - this.x;
    const ry = my - this.y;
    this.x += kx * rx;
    this.y += ky * ry;
    // velocity correction from innovation
    const kv = 0.35;
    this.vx += (kv * rx) / Math.max(0.016, 0.05);
    this.vy += (kv * ry) / Math.max(0.016, 0.05);
    this.vx *= 0.72;
    this.vy *= 0.72;
    this.p[0] *= 1 - kx;
    this.p[1] *= 1 - ky;
    this.p[2] *= 0.9;
    this.p[3] *= 0.9;
  }
}

export function iou(a: BBox, b: BBox) {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const uni = a.w * a.h + b.w * b.h - inter;
  return uni <= 0 ? 0 : inter / uni;
}

export function centroid(b: BBox) {
  return { x: b.x + b.w / 2, y: b.y + b.h / 2 };
}

/** Greedy IoU + centroid-distance assignment (Hungarian-lite). */
export function assign(
  tracks: { box: BBox }[],
  detections: BBox[],
  iouThreshold = 0.12,
): Map<number, number> {
  const pairs: { t: number; d: number; score: number }[] = [];
  tracks.forEach((tr, ti) => {
    detections.forEach((det, di) => {
      const ov = iou(tr.box, det);
      const c1 = centroid(tr.box);
      const c2 = centroid(det);
      const dist = Math.hypot(c1.x - c2.x, c1.y - c2.y);
      const diag = Math.hypot(tr.box.w, tr.box.h) + 1;
      const proximity = Math.max(0, 1 - dist / (diag * 1.6));
      const score = ov * 0.65 + proximity * 0.35;
      // Looser gates than before: a fast-walking subject can move further than
      // the old thresholds allowed between worker frames, which used to break
      // the association and mint a fresh ID every frame (flicker / "not
      // tracking"). Wider gates keep one stable ID on one person.
      if (ov > iouThreshold || proximity > 0.42) pairs.push({ t: ti, d: di, score });
    });
  });
  pairs.sort((a, b) => b.score - a.score);
  const usedT = new Set<number>();
  const usedD = new Set<number>();
  const out = new Map<number, number>();
  for (const p of pairs) {
    if (usedT.has(p.t) || usedD.has(p.d)) continue;
    usedT.add(p.t);
    usedD.add(p.d);
    out.set(p.t, p.d);
  }
  return out;
}

/**
 * Metres-per-pixel on the ground plane for a nadir-ish aerial camera.
 * Combines the FOV/altitude model with the operator's road-width calibration.
 */
export function metresPerPixel(cal: Calibration, frameWidth: number) {
  const fovRad = (cal.fovDeg * Math.PI) / 180;
  const groundWidth = 2 * cal.cameraHeightM * Math.tan(fovRad / 2);
  const mppFov = groundWidth / Math.max(1, frameWidth);
  const mppRoad = cal.roadWidthM / Math.max(1, cal.roadSpanFrac * frameWidth);
  return Math.sqrt(Math.max(mppFov, 1e-6) * Math.max(mppRoad, 1e-6));
}

/**
 * Perspective foreshortening compensation: with the camera tilted off nadir,
 * ground distance per pixel grows towards the top (far field) of the frame.
 */
export function perspectiveGain(cal: Calibration, yNorm: number) {
  if (!cal.perspective || cal.tiltDeg <= 1) return 1;
  const t = Math.min(1, Math.max(0, 1 - yNorm));
  const k = Math.tan((cal.tiltDeg * Math.PI) / 180);
  return 1 + k * t * 1.15;
}

export function headingFrom(vx: number, vy: number): Heading {
  const speed = Math.hypot(vx, vy);
  if (speed < 1.2) return "STATIC";
  const deg = (Math.atan2(-vy, vx) * 180) / Math.PI;
  const dirs: Heading[] = [
    "EAST",
    "NORTH-EAST",
    "NORTH",
    "NORTH-WEST",
    "WEST",
    "SOUTH-WEST",
    "SOUTH",
    "SOUTH-EAST",
  ];
  const idx = Math.round(((deg + 360) % 360) / 45) % 8;
  return dirs[idx];
}

export function postureFrom(
  speedKmh: number,
  aspect: number,
  dwellMs: number,
  netDisplacementPx: number,
  boxDiag: number,
): Posture {
  if (aspect < 0.72 && speedKmh < 1.6 && dwellMs > 1800) return "FALLEN";
  if (speedKmh > 7.4) return "RUNNING";
  if (speedKmh < 0.55) {
    if (dwellMs > 12000 && netDisplacementPx < boxDiag * 1.4) return "LOITERING";
    return "STANDING";
  }
  return "WALKING";
}
