// Import order matters: the shim patches console.error/warn before the vision
// engine initialises so the benign "XNNPACK delegate for CPU" notice is filtered.
import "@/lib/console-shim";
import type { BBox, Calibration, EnvReading, Heading, Posture, TargetSnapshot, FaceInfo, Mood } from "./types";
import { KalmanCV, assign, centroid, headingFrom, metresPerPixel, perspectiveGain, postureFrom } from "./tracker";
import { analyseFrame, dominantClothing, estimateDemographics } from "./scene";
import { moodFromBlendshapes, headPoseFromMatrix } from "./emotion";
// These three are pulled in statically so the worker can be bundled by esbuild
// into a single self-contained module (public/argus-worker.js) and run fully
// off the main thread. TF.js is intentionally NOT imported by the main-thread
// client (it uses `import type` + a dynamic import only in the fallback path),
// so the heavy vision code never lands in the dashboard's main-thread bundle.
import * as tf from "@tensorflow/tfjs";
import * as cocoSsd from "@tensorflow-models/coco-ssd";
import * as vision from "@mediapipe/tasks-vision";

// Self-hosted MediaPipe wasm — copied out of node_modules by `worker:build`
// (scripts/gen-worker-src.mjs). Serving the ~12 MB wasm from our OWN origin is
// faster and far more reliable than a third-party CDN, and it gets cached at
// the hosting edge. The CDN is kept as a fallback in case it is ever missing.
const WASM_LOCAL = "/mediapipe/wasm";
const WASM_CDN = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.0.1/wasm";
const FACE_MODEL =
  "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";
// Self-hosted model copies (fetched into /public by `worker:build`). A cold
// start then no longer depends on Google Cloud Storage, which is slow or
// blocked in some regions. The CDN above/below stays as the fallback.
const COCO_LOCAL = "/models/coco-ssd/model.json";
const FACE_MODEL_LOCAL = "/models/face_landmarker.task";

/**
 * Best-effort description of the WebGL renderer. Works both on the main thread
 * and inside a worker (via OffscreenCanvas). Returns "" when unknown.
 */
function webglRendererInfo(): string {
  try {
    const canvas =
      typeof OffscreenCanvas !== "undefined"
        ? new OffscreenCanvas(1, 1)
        : typeof document !== "undefined"
          ? document.createElement("canvas")
          : null;
    if (!canvas) return "";
    const gl = (canvas as HTMLCanvasElement).getContext("webgl") as WebGLRenderingContext | null;
    if (!gl) return "";
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    return ext
      ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) ?? "")
      : String(gl.getParameter(gl.RENDERER) ?? "");
  } catch {
    return "";
  }
}

/**
 * True when WebGL is emulated in software (SwiftShader / llvmpipe / Microsoft
 * Basic Render Driver). On such machines TF.js's WebGL backend compiles every
 * kernel shader on the CPU — which is *far* slower to start than the plain CPU
 * kernels, and no faster per frame — so the CPU backend is the better choice.
 * This is a very common cause of a "minutes to start, then sluggish" dashboard.
 */
function isSoftwareRenderer(info: string): boolean {
  return /swiftshader|software|llvmpipe|basic render|mesa offscreen/i.test(info);
}

type Track = {
  id: number;
  kf: KalmanCV;
  box: BBox;
  confidence: number;
  hits: number;
  misses: number;
  firstSeen: number;
  lastSeen: number;
  lastUpdate: number;
  origin: { x: number; y: number };
  trail: { x: number; y: number; t: number }[];
  speedKmh: number;
  heading: Heading;
  posture: Posture;
  clothing: { name: string; hex: string };
  ageRange: string;
  gender: string;
  genderConfidence: number;
  activity: string[];
  face: FaceInfo | null;
  moodHold: { mood: Mood; conf: number; vector: Record<Mood, number> } | null;
  logged: boolean;
};

export type EngineStatus = {
  stage: string;
  detectorReady: boolean;
  faceReady: boolean;
  error?: string;
  /** Last face-mesh runtime error (surfaced for diagnostics). */
  faceError?: string;
  /** Which delegate the face landmarker is running on. */
  faceDelegate?: "GPU" | "CPU";
  /** Which TF.js backend ended up in use ("webgl" / "cpu"). */
  backend?: string;
  /** WebGL renderer string, surfaced so a software GPU is visible. */
  renderer?: string;
  /** True when the WebGL renderer looks software-emulated (SwiftShader…). */
  softwareGl?: boolean;
  /** Where the detector weights were loaded from. */
  detectorSource?: "self-hosted" | "cdn";
};

export type EngineFrame = {
  targets: TargetSnapshot[];
  env: EnvReading | null;
  fps: number;
  inferenceMs: number;
  objects: { label: string; box: BBox; score: number }[];
  /**
   * Every face found this frame, as a normalised box, INDEPENDENT of whether it
   * was matched to a person track. This is what lets the HUD always draw a face
   * box — including a lone close-up face with no body detected.
   */
  faces: FaceInfo[];
};

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

export class ArgusEngine {
  // In a Web Worker `this.work` is an OffscreenCanvas; both coco-ssd (via
  // tf.browser.fromPixels, which treats any getContext-bearing surface as
  // canvas-like) and MediaPipe (ImageSource) accept it at runtime, so the
  // signatures are widened to the union here.
  private detector: { detect: (i: HTMLCanvasElement | OffscreenCanvas, n?: number, t?: number) => Promise<{ bbox: [number, number, number, number]; class: string; score: number }[]> } | null = null;
  private faceLandmarker: {
    detectForVideo: (i: HTMLCanvasElement | OffscreenCanvas, ts: number) => {
      faceLandmarks: { x: number; y: number; z: number }[][];
      faceBlendshapes?: { categories: { categoryName: string; score: number }[] }[];
      facialTransformationMatrixes?: { data: number[] }[];
    };
  } | null = null;

  private tracks: Track[] = [];
  private nextId = 1;
  // Canvas may be an OffscreenCanvas when this engine runs inside a Web Worker.
  private work: HTMLCanvasElement | OffscreenCanvas | null = null;
  private wctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null = null;
  private tiny: HTMLCanvasElement | OffscreenCanvas | null = null;
  private tctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null = null;
  private frameCount = 0;
  private lastTs = 0;
  private fpsEma = 0;
  private env: EnvReading | null = null;
  private busy = false;
  /** Resolved MediaPipe wasm fileset, kept so the face landmarker can be
   *  rebuilt on the CPU delegate if the GPU one fails at runtime. */
  private faceFileset: Awaited<ReturnType<typeof vision.FilesetResolver.forVisionTasks>> | null = null;
  /** True once a CPU-delegate rebuild has been attempted. */
  private faceCpuTried = false;
  /** True when WebGL is software-emulated (see isSoftwareRenderer). */
  private softwareGl = false;
  /** Model path the current face landmarker was built from. */
  private faceModelPath = FACE_MODEL_LOCAL;

  readonly status: EngineStatus = { stage: "COLD", detectorReady: false, faceReady: false };

  /** Build the face landmarker on the requested delegate + model path. */
  private async makeFaceLandmarker(delegate: "GPU" | "CPU", modelPath: string) {
    if (!this.faceFileset) throw new Error("no wasm fileset");
    const fl = await vision.FaceLandmarker.createFromOptions(this.faceFileset, {
      baseOptions: { modelAssetPath: modelPath, delegate },
      runningMode: "VIDEO",
      numFaces: 6,
      outputFaceBlendshapes: true,
      outputFacialTransformationMatrixes: true,
    });
    this.status.faceDelegate = delegate;
    return fl as unknown as ArgusEngine["faceLandmarker"];
  }

  get width() {
    return this.work?.width ?? 512;
  }
  get height() {
    return this.work?.height ?? 288;
  }

  async init(onStatus: (s: EngineStatus) => void) {
    this.status.stage = "BOOT/TFJS";
    onStatus({ ...this.status });

    // Record which renderer we are on — useful diagnostics, and it tells us when
    // Chrome has fallen back to software rendering.
    const renderer = webglRendererInfo();
    this.softwareGl = isSoftwareRenderer(renderer);
    this.status.renderer = renderer || "unknown";
    this.status.softwareGl = this.softwareGl;

    // Backend choice: ALWAYS prefer WebGL. Measured on a software-GL machine,
    // TF.js's plain-JS "cpu" backend took ~80 s for a single coco-ssd inference
    // (~0.3 s on WebGL/SwiftShader) — i.e. unusable — so it is only used when
    // WebGL cannot initialise at all.
    try {
      await tf.setBackend("webgl");
    } catch {
      await tf.setBackend("cpu");
    }
    await tf.ready();
    this.status.backend = tf.getBackend();

    this.status.stage = "LOAD/COCO-SSD";
    onStatus({ ...this.status });

    // Kick off BOTH model loads at once. They are independent downloads, so
    // running them sequentially used to make the operator wait for the sum of
    // the two (the face mesh alone is ~13 MB of wasm + model) before ANY
    // tracking appeared. In parallel it is the slower of the two, and tracking
    // becomes available the moment the detector is ready — the face mesh keeps
    // loading in the background.
    const detectorP = this.loadDetector();
    const faceP = this.loadFaceLandmarker();

    let model: Awaited<typeof detectorP> | null = null;
    try {
      model = await detectorP;
    } catch (e) {
      this.status.error = `DETECTOR OFFLINE: ${e instanceof Error ? e.message : "unknown"}`;
    }

    if (model) {
      this.detector = model as unknown as ArgusEngine["detector"];
      this.status.detectorReady = true;
    }
    this.status.stage = "LOAD/FACE-MESH";
    onStatus({ ...this.status });

    if (await faceP) this.status.faceReady = true;
    this.status.stage = "ONLINE";
    onStatus({ ...this.status });
  }

  /**
   * Load the coco-ssd detector, preferring the self-hosted copy over the one on
   * Google Cloud Storage (slow or blocked in some regions). Falls back to GCP.
   */
  private async loadDetector() {
    const base = { base: "lite_mobilenet_v2" as const };
    try {
      const m = await cocoSsd.load({ ...base, modelUrl: COCO_LOCAL });
      this.status.detectorSource = "self-hosted";
      return m;
    } catch {
      this.status.detectorSource = "cdn";
      return await cocoSsd.load(base);
    }
  }

  /**
   * Load the MediaPipe face landmarker. Returns true on success; records the
   * reason in `status.error` on failure (faces are optional — detection and
   * tracking still run without them).
   */
  private async loadFaceLandmarker(): Promise<boolean> {
    // MediaPipe's wasm loader injects a classic <script> on the main thread, but
    // inside a worker it falls back to `import()` because `importScripts` is
    // illegal in a module worker. The DEFAULT loader it asks for is the classic,
    // non-module build — which an ESM `import()` cannot execute, so the
    // landmarker dies with "ModuleFactory not set." In a worker we must
    // therefore request the ES-module wasm variant
    // (vision_wasm_module_internal.js), whose `globalThis.ModuleFactory = …` +
    // `export default` makes `import()` work.
    const inWorker = typeof document === "undefined";
    // (wasm base, model path) — self-hosted first, then the public CDNs.
    const attempts: [string, string][] = [
      [WASM_LOCAL, FACE_MODEL_LOCAL],
      [WASM_CDN, FACE_MODEL],
    ];
    for (const [base, model] of attempts) {
      try {
        this.faceFileset = await vision.FilesetResolver.forVisionTasks(base, inWorker);
        this.faceModelPath = model;
        try {
          this.faceLandmarker = await this.makeFaceLandmarker("GPU", model);
        } catch {
          // Fall back to the CPU delegate so faces still work.
          this.faceLandmarker = await this.makeFaceLandmarker("CPU", model);
        }
        this.status.error = undefined;
        return true;
      } catch (e) {
        this.faceLandmarker = null;
        this.status.error = `FACE-MESH (${base}) FAILED: ${e instanceof Error ? e.message : "unknown"}`;
      }
    }
    return false;
  }

  private ensureCanvas(vw: number, vh: number) {
    const targetW = 512;
    const targetH = Math.max(2, Math.round((targetW * vh) / Math.max(1, vw)));
    if (!this.work) {
      // In a Web Worker `document` does not exist, so fall back to a plain
      // offscreen surface. Both code paths yield a 2D context with
      // willReadFrequently, which the scene/clothing samplers rely on.
      const make = (w: number, h: number) => {
        if (typeof document === "undefined" && typeof OffscreenCanvas !== "undefined") {
          const c = new OffscreenCanvas(w, h);
          return { canvas: c, ctx: c.getContext("2d", { willReadFrequently: true }) };
        }
        const c = document.createElement("canvas");
        c.width = w;
        c.height = h;
        return { canvas: c, ctx: c.getContext("2d", { willReadFrequently: true }) };
      };
      const a = make(1, 1);
      this.work = a.canvas;
      this.wctx = a.ctx;
      const b = make(96, 54);
      this.tiny = b.canvas;
      this.tctx = b.ctx;
    }
    if (this.work.width !== targetW || this.work.height !== targetH) {
      this.work.width = targetW;
      this.work.height = targetH;
    }
  }

  reset() {
    this.tracks = [];
    this.nextId = 1;
  }

  async step(
    video: CanvasImageSource,
    cal: Calibration,
    now: number,
    opts?: { faceEnabled?: boolean },
  ): Promise<EngineFrame | null> {
    if (this.busy || !this.detector) return null;
    this.busy = true;
    const t0 = performance.now();
    try {
      // Works for both HTMLVideoElement (main-thread fallback) and the
      // ImageBitmap an OffscreenCanvas-backed Web Worker receives each frame.
      const anySrc = video as { videoWidth?: number; videoHeight?: number; width?: number; height?: number };
      const vw = anySrc.videoWidth || anySrc.width || 640;
      const vh = anySrc.videoHeight || anySrc.height || 360;
      this.ensureCanvas(vw, vh);
      const W = this.work!.width;
      const H = this.work!.height;
      this.wctx!.drawImage(video, 0, 0, W, H);

      // High-recall detection pass. A lower detector threshold plus more
      // candidate boxes lets the tracker latch onto distant / partially
      // occluded people and small moving objects — the previous conservative
      // settings (20 boxes, 0.35 detector / 0.42 person) dropped them entirely,
      // which is why subjects "passing through" were never tracked. Inference
      // still runs in the worker, so this costs the main thread nothing.
      const raw = await this.detector.detect(this.work!, 40, 0.2);
      const people = raw.filter((r) => r.class === "person" && r.score > 0.3);
      const props = raw.filter((r) => r.class !== "person");

      const detections: BBox[] = people.map((p) => ({
        x: p.bbox[0],
        y: p.bbox[1],
        w: p.bbox[2],
        h: p.bbox[3],
      }));

      const dt = this.lastTs ? Math.min(0.5, (now - this.lastTs) / 1000) : 0.066;
      this.lastTs = now;
      this.fpsEma = this.fpsEma ? this.fpsEma * 0.85 + (1 / Math.max(0.001, dt)) * 0.15 : 1 / dt;

      for (const t of this.tracks) t.kf.predict(dt);
      const matches = assign(this.tracks, detections);
      const matchedDet = new Set<number>();

      matches.forEach((di, ti) => {
        matchedDet.add(di);
        const tr = this.tracks[ti];
        const det = detections[di];
        const c = centroid(det);
        tr.kf.update(c.x, c.y);
        tr.box = {
          x: tr.box.x * 0.45 + det.x * 0.55,
          y: tr.box.y * 0.45 + det.y * 0.55,
          w: tr.box.w * 0.6 + det.w * 0.4,
          h: tr.box.h * 0.6 + det.h * 0.4,
        };
        tr.confidence = people[di].score;
        tr.hits++;
        tr.misses = 0;
        tr.lastSeen = now;
        tr.trail.push({ x: c.x / W, y: c.y / H, t: now });
        if (tr.trail.length > 48) tr.trail.shift();
      });

      detections.forEach((det, di) => {
        if (matchedDet.has(di)) return;
        const c = centroid(det);
        this.tracks.push({
          id: this.nextId++,
          kf: new KalmanCV(c.x, c.y),
          box: det,
          confidence: people[di].score,
          hits: 1,
          misses: 0,
          firstSeen: now,
          lastSeen: now,
          lastUpdate: now,
          origin: { x: c.x, y: c.y },
          trail: [{ x: c.x / W, y: c.y / H, t: now }],
          speedKmh: 0,
          heading: "STATIC",
          posture: "STANDING",
          clothing: { name: "SCANNING", hex: "#333333" },
          ageRange: "UNRESOLVED",
          gender: "UNKNOWN",
          genderConfidence: 0,
          activity: [],
          face: null,
          moodHold: null,
          logged: false,
        });
      });

      this.tracks.forEach((tr, i) => {
        if (!matches.has(i)) tr.misses++;
      });
      // Keep a track alive through a longer run of dropped detections so an ID
      // survives a person walking behind cover / through a blurry patch.
      this.tracks = this.tracks.filter((t) => t.misses < 22);

      // ---- face mesh pass ----
      const faces: {
        box: BBox;
        mood: Mood;
        conf: number;
        vector: Record<Mood, number>;
        yaw: number;
        pitch: number;
        roll: number;
        quality: number;
        eyesOpen: number;
      }[] = [];
      // The face-mesh pass (MediaPipe FaceLandmarker on the GPU delegate) is
      // the single most expensive call in the pipeline, so it normally only
      // runs when there is someone on screen. But a FACE can fill the frame on
      // its own — a close-up, or a body the detector missed — and the operator
      // still wants it boxed. So also sweep every third frame regardless. Faces
      // are emitted as first-class boxes below, independent of any person track.
      const landmarker = this.faceLandmarker;
      const faceScan =
        landmarker && (opts?.faceEnabled ?? true) && (people.length > 0 || this.frameCount % 3 === 0);
      if (faceScan) {
        try {
          const res = landmarker.detectForVideo(this.work!, now);
          res.faceLandmarks?.forEach((lm, idx) => {
            let minX = 1;
            let minY = 1;
            let maxX = 0;
            let maxY = 0;
            for (const p of lm) {
              if (p.x < minX) minX = p.x;
              if (p.y < minY) minY = p.y;
              if (p.x > maxX) maxX = p.x;
              if (p.y > maxY) maxY = p.y;
            }
            const box: BBox = {
              x: minX * W,
              y: minY * H,
              w: (maxX - minX) * W,
              h: (maxY - minY) * H,
            };
            const shapes = res.faceBlendshapes?.[idx]?.categories ?? [];
            const { mood, confidence, vector } = moodFromBlendshapes(shapes);
            const mtx = res.facialTransformationMatrixes?.[idx]?.data;
            const pose = mtx ? headPoseFromMatrix(mtx) : { yaw: 0, pitch: 0, roll: 0 };
            const blink =
              (shapes.find((s) => s.categoryName === "eyeBlinkLeft")?.score ?? 0) +
              (shapes.find((s) => s.categoryName === "eyeBlinkRight")?.score ?? 0);
            const areaFrac = (box.w * box.h) / (W * H);
            const quality = clamp01(0.58 + Math.sqrt(areaFrac) * 2.4 + (shapes.length ? 0.12 : 0));
            faces.push({
              box,
              mood,
              conf: confidence,
              vector,
              ...pose,
              quality,
              eyesOpen: clamp01(1 - blink / 2),
            });
          });
        } catch (e) {
          // A GPU-delegate failure (common on machines without hardware WebGL)
          // must not silently kill face boxes — rebuild ONCE on the CPU
          // delegate, then keep tracking even if that also fails.
          const msg = e instanceof Error ? e.message : "face detect failed";
          this.status.faceError = msg;
          if (!this.faceCpuTried && this.status.faceDelegate !== "CPU") {
            this.faceCpuTried = true;
            try {
              this.faceLandmarker = await this.makeFaceLandmarker("CPU", this.faceModelPath);
              this.status.faceError = `GPU FACE FAILED — SWITCHED TO CPU: ${msg}`;
            } catch {
              /* faces unavailable — detection still runs */
            }
          }
        }
      }

      // ---- env analysis every 8 frames ----
      this.frameCount++;
      if (this.frameCount % 8 === 1 && this.tctx && this.tiny) {
        this.tctx.drawImage(this.work!, 0, 0, this.tiny.width, this.tiny.height);
        const img = this.tctx.getImageData(0, 0, this.tiny.width, this.tiny.height);
        this.env = analyseFrame(img.data, this.tiny.width, this.tiny.height);
      }

      const mpp = metresPerPixel(cal, W);
      const targets: TargetSnapshot[] = [];

      for (const tr of this.tracks) {
        // Show a track from its very first detection — previously a target had
        // to be seen TWICE before it appeared, so anyone crossing the frame at a
        // low inference rate could be gone before they were ever drawn. Keep it
        // visible through a short run of dropped frames so the ID does not blink
        // out mid-pass.
        if (tr.misses > 6) continue;
        const c = centroid(tr.box);
        const yNorm = c.y / H;
        const gain = perspectiveGain(cal, yNorm);
        const pxPerSec = Math.hypot(tr.kf.vx, tr.kf.vy);
        const instKmh = pxPerSec * mpp * gain * 3.6;
        tr.speedKmh = tr.speedKmh * 0.78 + Math.min(38, instKmh) * 0.22;
        if (tr.speedKmh < 0.06) tr.speedKmh = 0;
        tr.heading = headingFrom(tr.kf.vx, tr.kf.vy);

        const dwell = now - tr.firstSeen;
        const net = Math.hypot(c.x - tr.origin.x, c.y - tr.origin.y);
        tr.posture = postureFrom(
          tr.speedKmh,
          tr.box.h / Math.max(1, tr.box.w),
          dwell,
          net,
          Math.hypot(tr.box.w, tr.box.h),
        );

        // face association (face centre must sit in the upper 55% of the body box)
        let bestFace: (typeof faces)[number] | null = null;
        let bestScore = 0;
        for (const f of faces) {
          const fc = centroid(f.box);
          const inside =
            fc.x > tr.box.x - tr.box.w * 0.15 &&
            fc.x < tr.box.x + tr.box.w * 1.15 &&
            fc.y > tr.box.y - tr.box.h * 0.15 &&
            fc.y < tr.box.y + tr.box.h * 0.62;
          if (!inside) continue;
          const s = 1 - Math.abs(fc.x - (tr.box.x + tr.box.w / 2)) / Math.max(1, tr.box.w);
          if (s > bestScore) {
            bestScore = s;
            bestFace = f;
          }
        }
        if (bestFace) {
          const prev = tr.moodHold;
          const vector = { ...bestFace.vector };
          if (prev) {
            (Object.keys(vector) as Mood[]).forEach((k) => {
              vector[k] = prev.vector[k] * 0.7 + vector[k] * 0.3;
            });
          }
          let mood: Mood = "Neutral";
          let conf = 0;
          (Object.keys(vector) as Mood[]).forEach((k) => {
            if (vector[k] > conf) {
              conf = vector[k];
              mood = k;
            }
          });
          tr.moodHold = { mood, conf, vector };
          tr.face = {
            box: bestFace.box,
            confidence: bestFace.quality,
            mood,
            moodConfidence: conf,
            moodVector: vector,
            yaw: bestFace.yaw,
            pitch: bestFace.pitch,
            roll: bestFace.roll,
            eyesOpen: bestFace.eyesOpen,
          };
          const demo = estimateDemographics(tr.box, bestFace.box);
          tr.ageRange = demo.ageRange;
          tr.gender = demo.gender;
          tr.genderConfidence = demo.genderConfidence;
        } else if (tr.misses > 2) {
          tr.face = null;
        }

        // clothing colour (refresh every 12 frames per track)
        if (this.frameCount % 12 === (tr.id % 12) || tr.clothing.name === "SCANNING") {
          tr.clothing = dominantClothing(this.wctx!, tr.box);
        }

        // activity from co-detected objects
        const acts: string[] = [];
        for (const p of props) {
          const b: BBox = { x: p.bbox[0], y: p.bbox[1], w: p.bbox[2], h: p.bbox[3] };
          const bc = centroid(b);
          const near =
            bc.x > tr.box.x - tr.box.w * 0.35 &&
            bc.x < tr.box.x + tr.box.w * 1.35 &&
            bc.y > tr.box.y - tr.box.h * 0.2 &&
            bc.y < tr.box.y + tr.box.h * 1.2;
          if (!near) continue;
          if (p.class === "cell phone") acts.push("USING PHONE");
          else if (["handbag", "backpack", "suitcase"].includes(p.class)) acts.push("CARRYING BAG");
          else if (p.class === "umbrella") acts.push("UMBRELLA UP");
          else if (["bicycle", "motorcycle"].includes(p.class)) acts.push("ON 2-WHEELER");
          else if (p.class === "dog") acts.push("WITH ANIMAL");
        }
        for (const other of this.tracks) {
          if (other.id === tr.id || other.hits < 2) continue;
          if (other.box.h < tr.box.h * 0.68) {
            const oc = centroid(other.box);
            if (Math.abs(oc.x - c.x) < tr.box.w * 1.1 && Math.abs(oc.y - c.y) < tr.box.h * 0.75) {
              acts.push("WITH CHILD");
            }
          }
        }
        if (tr.face && Math.abs(tr.face.pitch) > 22 && tr.speedKmh > 0.4 && !acts.includes("USING PHONE")) {
          acts.push("HEAD-DOWN GAIT");
        }
        tr.activity = Array.from(new Set(acts)).slice(0, 3);

        const offsetPx = Math.hypot(c.x - W / 2, c.y - H / 2);
        const groundOffset = offsetPx * mpp * gain;
        const distanceM = Math.sqrt(cal.cameraHeightM ** 2 + groundOffset ** 2);

        let threat = 0;
        if (tr.posture === "RUNNING") threat += 0.45;
        if (tr.posture === "FALLEN") threat += 0.9;
        if (tr.posture === "LOITERING") threat += 0.3;
        if (tr.face?.mood === "Angry") threat += 0.25 * tr.face.moodConfidence;
        if (tr.face?.mood === "Stressed") threat += 0.15 * tr.face.moodConfidence;

        targets.push({
          id: `T${String(tr.id).padStart(3, "0")}`,
          label: `TARGET_${String(tr.id).padStart(2, "0")}`,
          box: { x: tr.box.x / W, y: tr.box.y / H, w: tr.box.w / W, h: tr.box.h / H },
          confidence: tr.confidence,
          speedKmh: Math.round(tr.speedKmh * 10) / 10,
          heading: tr.heading,
          posture: tr.posture,
          activity: tr.activity,
          clothing: tr.clothing,
          ageRange: tr.ageRange,
          gender: tr.gender,
          genderConfidence: tr.genderConfidence,
          dwellMs: dwell,
          face: tr.face
            ? {
                ...tr.face,
                box: {
                  x: tr.face.box.x / W,
                  y: tr.face.box.y / H,
                  w: tr.face.box.w / W,
                  h: tr.face.box.h / H,
                },
              }
            : null,
          trail: tr.trail.map((p) => ({ x: p.x, y: p.y })),
          distanceM: Math.round(distanceM * 10) / 10,
          threat: Math.min(1, threat),
        });
      }

      // First-class face boxes (normalised), emitted whether or not the face was
      // matched to a person track — so a face always gets a box on the HUD.
      const facesOut: FaceInfo[] = faces.map((f) => ({
        box: { x: f.box.x / W, y: f.box.y / H, w: f.box.w / W, h: f.box.h / H },
        confidence: f.quality,
        mood: f.mood,
        moodConfidence: f.conf,
        moodVector: f.vector,
        yaw: f.yaw,
        pitch: f.pitch,
        roll: f.roll,
        eyesOpen: f.eyesOpen,
      }));

      return {
        targets,
        env: this.env,
        fps: Math.round(this.fpsEma * 10) / 10,
        inferenceMs: Math.round(performance.now() - t0),
        objects: props.map((p) => ({
          label: p.class,
          box: { x: p.bbox[0] / W, y: p.bbox[1] / H, w: p.bbox[2] / W, h: p.bbox[3] / H },
          score: p.score,
        })),
        faces: facesOut,
      };
    } finally {
      this.busy = false;
    }
  }
}
