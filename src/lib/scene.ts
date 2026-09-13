import type { BBox, EnvReading } from "./types";

/** Analyse a downsampled frame for environmental intelligence. */
export function analyseFrame(data: Uint8ClampedArray, w: number, h: number): EnvReading {
  let rs = 0;
  let gs = 0;
  let bs = 0;
  let lumSum = 0;
  let lumSq = 0;
  let darkPixels = 0;
  let brightPixels = 0;
  const n = w * h;

  // sky band = top 25%, road band = bottom 40%
  let skyLum = 0;
  let skySat = 0;
  let skyCount = 0;
  let roadLum = 0;
  let roadLumSq = 0;
  let roadSpec = 0;
  let roadCount = 0;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      rs += r;
      gs += g;
      bs += b;
      lumSum += lum;
      lumSq += lum * lum;
      if (lum < 42) darkPixels++;
      if (lum > 205) brightPixels++;

      const mx = Math.max(r, g, b);
      const mn = Math.min(r, g, b);
      const sat = mx === 0 ? 0 : (mx - mn) / mx;

      if (y < h * 0.25) {
        skyLum += lum;
        skySat += sat;
        skyCount++;
      } else if (y > h * 0.6) {
        roadLum += lum;
        roadLumSq += lum * lum;
        if (lum > 200 && sat < 0.22) roadSpec++;
        roadCount++;
      }
    }
  }

  const brightness = lumSum / n;
  const variance = Math.max(0, lumSq / n - brightness * brightness);
  const contrast = Math.sqrt(variance);
  const avgR = rs / n;
  const avgG = gs / n;
  const avgB = bs / n;

  // McCamy-style approximation of correlated colour temperature
  const sum = avgR + avgG + avgB || 1;
  const rN = avgR / sum;
  const gN = avgG / sum;
  const nCCT = (rN - 0.332) / (0.1858 - gN || 1e-6);
  let colorTempK = 449 * nCCT ** 3 + 3525 * nCCT ** 2 + 6823.3 * nCCT + 5520.33;
  if (!Number.isFinite(colorTempK)) colorTempK = 5500;
  colorTempK = Math.min(12000, Math.max(1500, colorTempK));

  // photometric estimate: perceptual brightness -> approximate scene illuminance
  const lux = Math.round(Math.pow(brightness / 255, 2.2) * 12000 + brightness * 3.2);

  const shadowIndex = Math.min(1, (darkPixels / n) * 1.8 + contrast / 255);
  const warmth = (avgR - avgB) / 255;

  let envTime: EnvReading["envTime"];
  let confidence: number;
  if (brightness < 46) {
    envTime = "NIGHT";
    confidence = 0.72 + Math.min(0.26, (46 - brightness) / 60);
  } else if (brightness < 95) {
    envTime = warmth > 0.06 ? "DUSK" : "DAWN";
    confidence = 0.6 + Math.min(0.3, Math.abs(warmth) * 2.6);
  } else if (brightness < 132 && warmth > 0.1) {
    envTime = "DUSK";
    confidence = 0.66 + Math.min(0.24, warmth);
  } else {
    envTime = "DAY";
    confidence = 0.74 + Math.min(0.24, (brightness - 132) / 180 + contrast / 400);
  }
  // strong shadows only exist under direct sun -> reinforces DAY
  if (envTime === "DAY" && shadowIndex > 0.35) confidence = Math.min(0.98, confidence + 0.06);

  const skyB = skyCount ? skyLum / skyCount : 0;
  const skyS = skyCount ? skySat / skyCount : 0;
  let skyState: EnvReading["skyState"] = "NO-SKY";
  if (skyCount > 0) {
    if (skyB > 150 && skyS > 0.24) skyState = "CLEAR";
    else if (skyB > 150 && skyS <= 0.24) skyState = "OVERCAST";
    else if (skyB > 90) skyState = "CLOUDY";
    else skyState = envTime === "NIGHT" ? "NO-SKY" : "OVERCAST";
  }

  const roadMean = roadCount ? roadLum / roadCount : 0;
  const roadVar = roadCount ? Math.max(0, roadLumSq / roadCount - roadMean * roadMean) : 0;
  const specRatio = roadCount ? roadSpec / roadCount : 0;
  const wetIndex = Math.min(1, specRatio * 6 + Math.sqrt(roadVar) / 190);
  const roadState: EnvReading["roadState"] =
    wetIndex > 0.62 ? "WET" : wetIndex > 0.36 ? "DAMP" : "DRY";

  return {
    envTime,
    confidence: Math.min(0.99, confidence),
    lux,
    colorTempK: Math.round(colorTempK),
    brightness: Math.round(brightness),
    contrast: Math.round(contrast),
    shadowIndex: Math.round(shadowIndex * 100) / 100,
    skyState,
    roadState,
    wetIndex: Math.round(wetIndex * 100) / 100,
    brightPixels: brightPixels,
  } as EnvReading & { brightPixels: number };
}

const COLOR_TABLE: { name: string; rgb: [number, number, number] }[] = [
  { name: "BLACK", rgb: [22, 22, 24] },
  { name: "CHARCOAL", rgb: [70, 70, 74] },
  { name: "GREY", rgb: [140, 140, 144] },
  { name: "WHITE", rgb: [236, 236, 236] },
  { name: "RED", rgb: [200, 40, 40] },
  { name: "MAROON", rgb: [120, 30, 40] },
  { name: "ORANGE", rgb: [232, 130, 30] },
  { name: "YELLOW", rgb: [232, 214, 60] },
  { name: "GREEN", rgb: [50, 160, 70] },
  { name: "OLIVE", rgb: [110, 120, 60] },
  { name: "CYAN", rgb: [60, 190, 200] },
  { name: "BLUE", rgb: [50, 80, 200] },
  { name: "NAVY", rgb: [30, 40, 90] },
  { name: "PURPLE", rgb: [130, 60, 180] },
  { name: "PINK", rgb: [225, 140, 170] },
  { name: "BROWN", rgb: [115, 80, 50] },
  { name: "BEIGE", rgb: [214, 197, 160] },
];

function toHex(r: number, g: number, b: number) {
  return `#${[r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("")}`;
}

/**
 * Dominant torso colour via coarse 3D colour-histogram voting
 * (mini k-means substitute, deterministic and fast).
 */
export function dominantClothing(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  box: BBox,
): { name: string; hex: string } {
  const sx = Math.max(0, Math.round(box.x + box.w * 0.28));
  const sy = Math.max(0, Math.round(box.y + box.h * 0.24));
  const sw = Math.max(2, Math.round(box.w * 0.44));
  const sh = Math.max(2, Math.round(box.h * 0.3));
  let img: ImageData;
  try {
    img = ctx.getImageData(sx, sy, sw, sh);
  } catch {
    return { name: "UNKNOWN", hex: "#444444" };
  }
  const bins = new Map<number, { c: number; r: number; g: number; b: number }>();
  const d = img.data;
  for (let i = 0; i < d.length; i += 16) {
    const r = d[i];
    const g = d[i + 1];
    const b = d[i + 2];
    const key = ((r >> 5) << 10) | ((g >> 5) << 5) | (b >> 5);
    const cur = bins.get(key) ?? { c: 0, r: 0, g: 0, b: 0 };
    cur.c++;
    cur.r += r;
    cur.g += g;
    cur.b += b;
    bins.set(key, cur);
  }
  let best = { c: 0, r: 128, g: 128, b: 128 };
  bins.forEach((v) => {
    if (v.c > best.c) best = v;
  });
  const r = best.r / Math.max(1, best.c);
  const g = best.g / Math.max(1, best.c);
  const b = best.b / Math.max(1, best.c);
  let name = "UNKNOWN";
  let bestDist = Infinity;
  for (const c of COLOR_TABLE) {
    const dist = (c.rgb[0] - r) ** 2 + (c.rgb[1] - g) ** 2 + (c.rgb[2] - b) ** 2;
    if (dist < bestDist) {
      bestDist = dist;
      name = c.name;
    }
  }
  return { name, hex: toHex(r, g, b) };
}

/**
 * Anthropometric age-band + build-based gender estimate.
 * Uses head:body ratio (Stratz curve) and shoulder-to-height ratio,
 * NOT identity recognition. Deliberately reported as a broad range.
 */
export function estimateDemographics(
  personBox: BBox,
  faceBox: BBox | null,
): { ageRange: string; gender: string; genderConfidence: number } {
  if (!faceBox || personBox.h <= 0) {
    return { ageRange: "UNRESOLVED", gender: "UNKNOWN", genderConfidence: 0 };
  }
  const ratio = faceBox.h / personBox.h; // head height / body height
  let ageRange: string;
  if (ratio > 0.235) ageRange = "03-07";
  else if (ratio > 0.2) ageRange = "08-12";
  else if (ratio > 0.175) ageRange = "13-17";
  else if (ratio > 0.152) ageRange = "18-29";
  else if (ratio > 0.135) ageRange = "30-45";
  else if (ratio > 0.12) ageRange = "45-60";
  else ageRange = "60+";

  const shoulderRatio = personBox.w / Math.max(1, personBox.h);
  const faceAspect = faceBox.w / Math.max(1, faceBox.h);
  const maleScore = (shoulderRatio - 0.36) * 3.2 + (faceAspect - 0.78) * 2.1;
  const gender = maleScore > 0 ? "M" : "F";
  const genderConfidence = Math.min(0.93, 0.5 + Math.abs(maleScore) * 0.55);
  return { ageRange, gender, genderConfidence };
}
