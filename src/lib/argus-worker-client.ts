// ARGUS — INFERENCE WORKER CLIENT (main-thread side)
// =================================================
//
// A single shared client that every view (command dashboard, ALL CAMERAS
// grid, multicam fullscreen) talks to. It owns ONE Web Worker that hosts the
// ArgusEngine, so the three previously-independent main-thread engines — which
// together saturated the UI thread — collapse into a single off-thread pipeline.
//
// Frame flow
// ----------
//   view loop ──(every ~90-240ms)──▶ client.step(camId, <video>, cal, …)
//       1. if the worker is busy, the request is COALESCED: only the latest
//          frame per camera is kept, older ones are dropped (no backlog, no
//          memory growth).
//       2. when free, the client grabs a frame via createImageBitmap (async,
//          yields the main thread) and transfers it to the worker (zero-copy).
//       3. the worker runs engine.step and posts back an EngineFrame; the
//          client invokes that camera's onResult callback.
//       4. the next coalesced frame is dispatched immediately (worker stays
//          fully utilised; the main thread never blocks on inference).
//
// Fallback
// --------
// If Web Workers or module workers are unavailable (very old browser / odd
// CSP), the client transparently runs the SAME ArgusEngine on the main thread
// exactly as the original implementation did — strictly no worse than before.

// ArgusEngine is only ever needed on the main thread in the (rare) fallback
// path, so it is imported as a TYPE here and dynamically imported inside
// `fallback()`. This keeps TF.js / coco-ssd / MediaPipe out of the dashboard's
// main-thread bundle entirely — they live only in the pre-bundled worker
// (public/argus-worker.js, built by `npm run worker:build`).
import type { ArgusEngine, EngineStatus, EngineFrame } from "./engine";
import type { Calibration } from "./types";

type StepOpts = { faceEnabled?: boolean };

type Pending = {
  camId: string;
  onResult: (camId: string, frame: EngineFrame | null) => void;
};

type Queued = {
  camId: string;
  src: CanvasImageSource;
  cal: Calibration;
  opts: StepOpts;
  t: number;
  onResult: (camId: string, frame: EngineFrame | null) => void;
};

type WorkerOut =
  | { type: "status"; status: EngineStatus }
  | { type: "result"; camId: string; frame: EngineFrame | null };

class ArgusWorkerClient {
  private worker: Worker | null = null;
  private mainEngine: ArgusEngine | null = null;
  private statusListeners = new Set<(s: EngineStatus) => void>();
  private currentStatus: EngineStatus = { stage: "COLD", detectorReady: false, faceReady: false };
  private ready = false;
  private busy = false;
  private inflight: Pending | null = null;
  private queue = new Map<string, Queued>();
  /** Guards against a second boot while the async worker creation is in flight. */
  private booting = false;
  /** Which engine host is currently in use (also exposed for diagnostics). */
  private mode: "none" | "route" | "asset" | "main" = "none";

  /** Register a status listener (idempotent across components — the worker is
   *  created only once). Returns immediately with the current stage. */
  init(cb?: (s: EngineStatus) => void) {
    if (cb) {
      this.statusListeners.add(cb);
      cb(this.currentStatus);
    }
    if (this.worker || this.mainEngine || this.booting) return;
    this.booting = true;
    this.boot();
  }

  /**
   * Boot the off-thread engine.
   *
   * PRIMARY: `/argus-worker` — a Next.js Route Handler that serves the bundled
   *   worker with the correct MIME type. Because it is part of the Next.js build
   *   itself, it cannot be lost to a host that fails to copy the /public folder
   *   or serves a static file with the wrong content type. That failure is
   *   exactly what broke on Netlify, where the module worker died silently and
   *   inference fell back onto the main thread (the "laggy / frozen camera"
   *   bug). The 1.7 MB worker bundle is imported only by that server route, so
   *   it never reaches the client bundle.
   * FALLBACK: the static asset at /argus-worker.js, then the main-thread engine
   *   (strictly no worse than the original implementation).
   */
  private boot() {
    if (this.attachWorker("/argus-worker", "route")) return;
    if (this.attachWorker("/argus-worker.js", "asset")) return;
    this.booting = false;
    this.fallback();
  }

  private attachWorker(url: string, mode: "route" | "asset"): boolean {
    try {
      this.mode = mode;
      this.attach(new Worker(url, { type: "module" }));
      return true;
    } catch {
      return false;
    }
  }

  private attach(w: Worker) {
    this.worker = w;
    (globalThis as Record<string, unknown>).__argusMode = this.mode;
    w.onmessage = (e: MessageEvent<WorkerOut>) => this.onMessage(e.data);
    w.onerror = () => this.onWorkerError();
    w.postMessage({ type: "init" });
  }

  /**
   * The worker errored at runtime (script failed to evaluate, or the host
   * blocked it). If the route handler failed, retry the static asset before
   * surrendering to the main thread.
   */
  private onWorkerError() {
    const failed = this.mode;
    try {
      this.worker?.terminate();
    } catch {
      /* ignore */
    }
    this.worker = null;
    if (failed === "route" && this.attachWorker("/argus-worker.js", "asset")) return;
    this.fallback();
  }

  private fallback() {
    // Worker died or never started. Run the engine on the main thread.
    if (this.mainEngine) return;
    this.mode = "main";
    (globalThis as Record<string, unknown>).__argusMode = "main";
    try {
      this.worker?.terminate();
    } catch {
      /* ignore */
    }
    this.worker = null;
    // Lazy-load the engine only when we must run on the main thread. This keeps
    // TF.js out of the dashboard's primary bundle.
    void import("./engine")
      .then(({ ArgusEngine }) => {
        this.mainEngine = new ArgusEngine();
        this.busy = false;
        this.inflight = null;
        return this.mainEngine
          .init((s) => {
            this.currentStatus = s;
            this.ready = true;
            this.statusListeners.forEach((cb) => cb(s));
          })
          .then(() => this.pump());
      })
      .catch(() => undefined);
  }

  private onMessage(msg: WorkerOut) {
    if (msg.type === "status") {
      this.currentStatus = msg.status;
      // Frames may flow as soon as the DETECTOR is ready. Tracking must not
      // wait for the (much heavier) face mesh to finish downloading — that was
      // the bulk of the "tracking takes minutes to appear" delay.
      if (msg.status.stage === "ONLINE" || msg.status.error || msg.status.detectorReady) this.ready = true;
      (globalThis as Record<string, unknown>).__argusFaceError = msg.status.faceError ?? null;
      (globalThis as Record<string, unknown>).__argusFaceDelegate = msg.status.faceDelegate ?? null;
      (globalThis as Record<string, unknown>).__argusEngineError = msg.status.error ?? null;
      (globalThis as Record<string, unknown>).__argusFaceReady = msg.status.faceReady ?? null;
      this.statusListeners.forEach((cb) => cb(msg.status));
      return;
    }
    // result
    const done = this.inflight;
    this.busy = false;
    this.inflight = null;
    // Diagnostic: how many targets / faces the last frame produced.
    (globalThis as Record<string, unknown>).__argusTargets = msg.frame?.targets.length ?? 0;
    (globalThis as Record<string, unknown>).__argusFaces = msg.frame?.faces?.length ?? 0;
    if (done) done.onResult(msg.camId, msg.frame);
    this.pump();
  }

  private dispatch(
    camId: string,
    src: CanvasImageSource,
    cal: Calibration,
    t: number,
    opts: StepOpts,
    onResult: (camId: string, frame: EngineFrame | null) => void,
  ) {
    if (this.worker) {
      // createImageBitmap is itself offloaded by the browser, so the main
      // thread yields while the decode happens. The bitmap is transferred
      // (not copied) into the worker.
      createImageBitmap(src as CanvasImageSource)
        .then((bitmap) => {
          this.worker!.postMessage(
            { type: "frame", camId, bitmap, cal, faceEnabled: opts.faceEnabled ?? true, t },
            [bitmap],
          );
        })
        .catch(() => {
          this.busy = false;
          this.inflight = null;
          this.pump();
        });
    } else if (this.mainEngine) {
      this.mainEngine
        .step(src, cal, t, { faceEnabled: opts.faceEnabled ?? true })
        .then((frame) => {
          this.busy = false;
          this.inflight = null;
          onResult(camId, frame);
          this.pump();
        })
        .catch(() => {
          this.busy = false;
          this.inflight = null;
          this.pump();
        });
    } else {
      this.busy = false;
      this.inflight = null;
    }
  }

  private pump() {
    if (this.busy || this.inflight || !this.ready) return;
    const firstKey = this.queue.keys().next().value as string | undefined;
    if (firstKey === undefined) return;
    const q = this.queue.get(firstKey)!;
    this.queue.delete(firstKey);
    this.busy = true;
    this.inflight = { camId: q.camId, onResult: q.onResult };
    this.dispatch(q.camId, q.src, q.cal, q.t, q.opts, q.onResult);
  }

  /**
   * Enqueue one inference pass for `camId`. Results arrive asynchronously via
   * `onResult` — never block on the return value. Frames are coalesced per
   * camera and the worker is kept fully busy, so the main thread only ever
   * does a cheap async createImageBitmap + a JSON post.
   */
  step(
    camId: string,
    src: CanvasImageSource,
    cal: Calibration,
    now: number,
    opts: StepOpts,
    onResult: (camId: string, frame: EngineFrame | null) => void,
  ) {
    if (!this.ready) return; // engine still arming — drop this tick
    if (this.busy || this.inflight) {
      // Coalesce: keep only the latest request per camera.
      this.queue.set(camId, { camId, src, cal, opts, t: now, onResult });
      return;
    }
    this.busy = true;
    this.inflight = { camId, onResult };
    this.dispatch(camId, src, cal, now, opts, onResult);
  }

  reset() {
    if (this.worker) this.worker.postMessage({ type: "reset" });
    else this.mainEngine?.reset();
  }

  getStage(): string {
    return this.currentStatus.stage;
  }
}

export const argusWorker = new ArgusWorkerClient();
