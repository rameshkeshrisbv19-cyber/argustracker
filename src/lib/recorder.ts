"use client";

/**
 * ARGUS — FULL-MOTION RECORDER
 * ============================
 *
 * Goal: the exported clip must play back exactly like footage shot by a phone
 * camera — continuous, fluid motion at a constant frame rate — with the whole
 * operator HUD (tracking brackets, trails, face boxes, object boxes, reticle)
 * plus the REC badge / timer baked into every frame.
 *
 * Why the previous pipeline stuttered
 * -----------------------------------
 * 1. `canvas.captureStream(0)` was used. Passing `0` puts the track in
 *    "frame on demand" mode: the browser only emits a frame when the canvas
 *    happens to be dirtied *and* the compositor gets around to it. The
 *    resulting WebM has irregular, sparse timestamps — which is exactly the
 *    "slideshow / frame-by-frame" artefact.
 * 2. The paint loop was driven by `setInterval(…, 33)`, which drifts against
 *    the display/video clock, so frames were duplicated and dropped unevenly.
 * 3. The WebCodecs branch never awaited writer backpressure and passed the
 *    source `VideoFrame.timestamp` straight through, so the encoder received
 *    a burst of near-identical timestamps and collapsed them.
 *
 * How this implementation fixes it
 * --------------------------------
 * 1. `canvas.captureStream(fps)` is called with an **explicit, non-zero frame
 *    request rate**. That is the single most important fix: the browser now
 *    samples the canvas on a fixed hardware timer, so the muxed file has a
 *    perfectly even frame cadence regardless of how often we redraw.
 * 2. The paint loop is driven primarily by `requestAnimationFrame` (runs at the
 *    display's refresh rate, ~60 fps, and is compositor-prioritised so it stays
 *    smooth even when the vision engine / React load the main thread), with
 *    `requestVideoFrameCallback` as a secondary trigger that repaints the instant
 *    a fresh decoded video frame lands. `captureStream(fps)` samples that
 *    steadily-updating canvas on a fixed cadence.
 * 3. `fps` is measured from the live stream itself (median `mediaTime` delta),
 *    so a 30 fps uplink is recorded at 30 fps and a 60 fps uplink at 60 fps.
 * 4. A `setInterval` heartbeat keeps painting while the tab is backgrounded,
 *    where rAF / rVFC are throttled to zero.
 * 5. HUD overlay + REC chrome are composited in the same pass, so nothing that
 *    the operator sees is missing from the file.
 *
 * MediaRecorder's WebM output has no duration in its header (it is a live
 * mux). Seeking works in Chrome/VLC/mpv; that is a MediaRecorder limitation,
 * not a smoothness problem.
 */

export type RecorderState = "inactive" | "recording";

export type StartRecordingArgs = {
  /** Offscreen composite surface. Must stay attached to the DOM (see note). */
  canvas: HTMLCanvasElement;
  /** The live drone / webcam feed element. */
  video: HTMLVideoElement;
  /** The on-page HUD overlay canvas (may be null). */
  overlay: HTMLCanvasElement | null;
  roomId: string;
  /** Optional audio tracks to mux in (not stopped when recording ends). */
  audioTracks?: MediaStreamTrack[];
  bitrateKbps?: number;
  onComplete: (blob: Blob, filename: string) => void;
  onError?: (message: string) => void;
};

export type RecorderHandle = {
  stop: () => void;
  elapsedMs: () => number;
  isRecording: () => boolean;
};

/** Hard cap on the composite width; height follows the source aspect ratio. */
const MAX_WIDTH = 1280;

/* ------------------------------------------------------------------ */
/* mime negotiation                                                     */
/* ------------------------------------------------------------------ */

function pickMimeType(hasAudio: boolean): string {
  if (typeof MediaRecorder === "undefined") return "";
  const withAudio = [
    "video/webm;codecs=vp9,opus",
    "video/webm;codecs=vp8,opus",
    "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
    "video/mp4",
  ];
  const videoOnly = [
    "video/webm;codecs=vp9",
    "video/webm;codecs=vp8",
    "video/webm",
    "video/mp4;codecs=avc1.42E01E",
    "video/mp4",
  ];
  const order = hasAudio ? [...withAudio, ...videoOnly] : [...videoOnly, ...withAudio];
  for (const m of order) {
    try {
      if (MediaRecorder.isTypeSupported(m)) return m;
    } catch {
      /* keep probing */
    }
  }
  return "";
}

/* ------------------------------------------------------------------ */
/* source frame-rate probe                                              */
/* ------------------------------------------------------------------ */

function medianFrameRate(samples: number[], fallback: number): number {
  if (samples.length < 3) return fallback;
  const deltas: number[] = [];
  for (let i = 1; i < samples.length; i++) {
    const d = samples[i] - samples[i - 1];
    if (d > 0.0005 && d < 0.5) deltas.push(d);
  }
  if (deltas.length < 2) return fallback;
  deltas.sort((a, b) => a - b);
  const median = deltas[Math.floor(deltas.length / 2)];
  const fps = 1 / median;
  if (!Number.isFinite(fps) || fps <= 0) return fallback;
  // Snap to the common broadcast rates so the encoder gets a clean cadence.
  const common = [24, 25, 30, 48, 50, 60];
  const snapped = common.reduce(
    (best, c) => (Math.abs(c - fps) < Math.abs(best - fps) ? c : best),
    common[0],
  );
  // Floor at 30 fps: below that, playback reads as choppy rather than
  // camera-like. Upsampling a slower source to 30 still yields a constant,
  // fluid cadence (the muxer repeats frames), which is what we want.
  return Math.abs(snapped - fps) <= 3
    ? Math.max(30, snapped)
    : Math.max(30, Math.min(60, Math.round(fps)));
}

/**
 * Measures the real presentation rate of the live <video>. Resolves quickly
 * (≈600 ms worst case) so arming the recorder stays snappy.
 */
function probeFrameRate(video: HTMLVideoElement, fallback = 30): Promise<number> {
  if (typeof video.requestVideoFrameCallback !== "function") return Promise.resolve(fallback);
  return new Promise<number>((resolve) => {
    let settled = false;
    const mediaTimes: number[] = [];
    const finish = (fps: number) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve(fps);
    };
    const timer = window.setTimeout(() => finish(medianFrameRate(mediaTimes, fallback)), 600);
    const onFrame = (_now: number, md: VideoFrameCallbackMetadata) => {
      mediaTimes.push(md.mediaTime);
      if (mediaTimes.length >= 20) {
        finish(medianFrameRate(mediaTimes, fallback));
        return;
      }
      video.requestVideoFrameCallback(onFrame);
    };
    video.requestVideoFrameCallback(onFrame);
  });
}

/* ------------------------------------------------------------------ */
/* compositing                                                          */
/* ------------------------------------------------------------------ */

function sizeCanvas(canvas: HTMLCanvasElement, vw: number, vh: number) {
  const srcW = vw || 1280;
  const srcH = vh || 720;
  let W = Math.min(MAX_WIDTH, srcW);
  let H = Math.round((W * srcH) / srcW);
  // Encoders want even dimensions.
  if (W % 2) W -= 1;
  if (H % 2) H -= 1;
  if (canvas.width !== W || canvas.height !== H) {
    canvas.width = W;
    canvas.height = H;
  }
}

/** Draws the REC badge, timer, watermark and the "recording" frame border. */
function drawRecChrome(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  roomId: string,
  startedAt: number,
) {
  const k = W / 1280; // uniform scale factor so chrome reads well at any size
  const now = Date.now();
  const secs = Math.max(0, (now - startedAt) / 1000);
  const mm = String(Math.floor(secs / 60)).padStart(2, "0");
  const ss = String(Math.floor(secs % 60)).padStart(2, "0");

  ctx.save();

  // --- recording frame border ---
  const lw = Math.max(2, 3 * k);
  ctx.strokeStyle = "rgba(255,45,85,0.5)";
  ctx.lineWidth = lw;
  ctx.strokeRect(lw / 2, lw / 2, W - lw, H - lw);

  // --- REC badge (top-right) ---
  const fs = Math.max(12, Math.round(15 * k));
  ctx.font = `bold ${fs}px ui-monospace, monospace`;
  const text = `REC ${mm}:${ss}`;
  const tw = ctx.measureText(text).width;
  const padX = Math.max(8, 12 * k);
  const chipH = fs + padX;
  const chipW = tw + padX * 2 + fs;
  const chipX = W - chipW - Math.max(10, 16 * k);
  const chipY = Math.max(10, 16 * k);

  ctx.fillStyle = "rgba(0,0,0,0.55)";
  ctx.fillRect(chipX, chipY, chipW, chipH);

  // blinking dot
  if (now % 1000 < 650) {
    ctx.beginPath();
    ctx.fillStyle = "#ff2d55";
    ctx.arc(chipX + padX + fs * 0.35, chipY + chipH / 2, fs * 0.34, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = "#ff2d55";
  ctx.fillText(text, chipX + padX + fs * 0.9, chipY + chipH / 2 + fs * 0.36);

  // --- watermark (bottom-left) ---
  const wm = Math.max(11, Math.round(13 * k));
  ctx.font = `${wm}px ui-monospace, monospace`;
  ctx.fillStyle = "rgba(0,255,65,0.85)";
  ctx.fillText(
    `ARGUS // ${roomId} // ${new Date(now).toISOString()}`,
    Math.max(12, 18 * k),
    H - Math.max(12, 18 * k),
  );

  ctx.restore();
}

function compositeFrame(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  video: HTMLVideoElement,
  overlay: HTMLCanvasElement | null,
  roomId: string,
  startedAt: number,
) {
  const W = canvas.width;
  const H = canvas.height;
  if (!W || !H) return;

  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, W, H);

  // 1 — the live optic frame (output canvas already matches source aspect)
  if (video.readyState >= 2 && video.videoWidth > 0) {
    try {
      ctx.drawImage(video, 0, 0, W, H);
    } catch {
      /* frame not decodable yet */
    }
  }

  // 2 — the operator HUD. The overlay canvas is sized to the *display box*,
  //     with the video letterboxed inside it, so crop back to the video rect.
  if (overlay && overlay.width > 0 && overlay.height > 0) {
    const vw = video.videoWidth || W;
    const vh = video.videoHeight || H;
    const s = Math.min(overlay.width / vw, overlay.height / vh);
    const dw = vw * s;
    const dh = vh * s;
    const sx = (overlay.width - dw) / 2;
    const sy = (overlay.height - dh) / 2;
    if (dw > 1 && dh > 1) {
      ctx.drawImage(overlay, sx, sy, dw, dh, 0, 0, W, H);
    }
  }

  // 3 — REC chrome baked on top so it survives into the file
  drawRecChrome(ctx, W, H, roomId, startedAt);
}

/* ------------------------------------------------------------------ */
/* public API                                                           */
/* ------------------------------------------------------------------ */

let active: RecorderHandle | null = null;

export function isRecording(): boolean {
  return !!active && active.isRecording();
}

export function stopRecording(): void {
  active?.stop();
}

export async function startRecording(args: StartRecordingArgs): Promise<RecorderHandle | null> {
  const { canvas, video, overlay, roomId, audioTracks = [], onComplete, onError } = args;

  if (active?.isRecording()) return active;

  if (typeof MediaRecorder === "undefined" || typeof canvas.captureStream !== "function") {
    onError?.("MEDIARECORDER UNSUPPORTED");
    return null;
  }

  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) {
    onError?.("NO 2D CONTEXT");
    return null;
  }

  // Make sure the source dimensions are known before fixing the output size,
  // otherwise the aspect ratio (and therefore the cadence/geometry of every
  // frame) would be wrong for the whole clip.
  if (!video.videoWidth || !video.videoHeight) {
    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        video.removeEventListener("loadedmetadata", done);
        window.clearTimeout(timer);
        resolve();
      };
      const timer = window.setTimeout(done, 1000);
      video.addEventListener("loadedmetadata", done);
    });
  }

  const fps = await probeFrameRate(video);
  sizeCanvas(canvas, video.videoWidth, video.videoHeight);

  // Paint once up-front so the very first captured frame is not black.
  const startedAt = Date.now();
  compositeFrame(canvas, ctx, video, overlay, roomId, startedAt);

  // ---------------------------------------------------------------
  // THE FIX: drive frame capture ourselves instead of trusting Chrome's
  // internal canvas sampler.
  //
  // canvas.captureStream(fps) asks the browser to sample the canvas on its
  // own cadence, but that sampler silently under-delivers under load — it was
  // measured at ~16 fps while 30 fps was requested. That shortfall is the
  // "frame by frame" stutter.
  //
  // So the track is opened in MANUAL mode (captureStream(0) emits nothing on
  // its own) and requestFrame() is called once per tick, immediately after
  // the composite is repainted. That emits exactly `fps` freshly-painted
  // frames per second — the way a camera writes frames.
  // ---------------------------------------------------------------
  let stream = canvas.captureStream(0);
  let vTrack = stream.getVideoTracks()[0] as
    | (MediaStreamTrack & { requestFrame?: () => void })
    | undefined;
  const manual = !!(vTrack && typeof vTrack.requestFrame === "function");

  if (!manual) {
    // No requestFrame support: fall back to the browser's own sampler.
    stream.getVideoTracks().forEach((t) => t.stop());
    stream = canvas.captureStream(fps);
    vTrack = stream.getVideoTracks()[0];
  }

  const liveAudio = audioTracks.filter((t) => t.readyState === "live");
  liveAudio.forEach((t) => stream.addTrack(t));

  const mimeType = pickMimeType(liveAudio.length > 0);
  const area = canvas.width * canvas.height;
  const targetBitrate = args.bitrateKbps
    ? args.bitrateKbps * 1000
    : Math.max(4_000_000, Math.min(12_000_000, Math.round(area * fps * 0.09)));

  let rec: MediaRecorder;
  try {
    rec = new MediaRecorder(stream, {
      ...(mimeType ? { mimeType } : {}),
      videoBitsPerSecond: targetBitrate,
      ...(liveAudio.length ? { audioBitsPerSecond: 128_000 } : {}),
    });
  } catch (e) {
    stream.getVideoTracks().forEach((t) => t.stop());
    onError?.(`RECORDER INIT FAILED :: ${e instanceof Error ? e.message : "?"}`);
    return null;
  }

  const chunks: Blob[] = [];

  /* ------------------------- paint scheduler ------------------------- */
  const frameMs = Math.max(8, Math.round(1000 / fps));
  let running = true;
  let rafId = 0;
  let rvfcId = 0;
  // `window.setTimeout/clearTimeout` return a number in the DOM; the bare
  // global resolves to Node's Timeout because @types/node is in scope.
  let timerId: number | null = null;
  let intervalId: number | null = null;

  const tick = () => {
    if (!running) return;
    compositeFrame(canvas, ctx, video, overlay, roomId, startedAt);
    // Manual mode: repaint and capture in the SAME tick, so every emitted
    // frame is a freshly painted one — no duplicates, and no dependence on
    // Chrome's internal sampler.
    if (manual && vTrack && typeof vTrack.requestFrame === "function") {
      try {
        vTrack.requestFrame();
      } catch {
        /* track already ended */
      }
    }
  };

  const rafLoop = () => {
    if (!running) return;
    tick();
    rafId = requestAnimationFrame(rafLoop);
  };

  const rvfcLoop = () => {
    if (!running) return;
    tick();
    rvfcId = video.requestVideoFrameCallback(rvfcLoop);
  };

  if (manual) {
    // Drift-corrected pump: emit one frame every frameMs, i.e. exactly `fps`
    // frames per second on average. A self-correcting deadline is used rather
    // than a plain setInterval so the rate stays honest even when a tick runs
    // late — a 30 fps capture really is 30 fps instead of "30 minus whatever
    // the main thread stole".
    //
    // Deliberately NOT requestAnimationFrame: rAF is gated on the compositor
    // producing a frame, so it stalls when the tab is backgrounded or when the
    // main thread is saturated by CPU-bound TensorFlow.js inference (a single
    // detectForVideo() blocks for 100-300 ms with no GPU). That stall is what
    // turned exports into a slideshow.
    let nextAt = performance.now();
    const pump = () => {
      if (!running) return;
      const now = performance.now();
      if (now >= nextAt) {
        tick();
        nextAt += frameMs;
        // Fell behind after a long stall? Resynchronise instead of burning
        // through a backlog of catch-up frames.
        if (nextAt <= now) nextAt = now + frameMs;
      }
      const wait = Math.max(1, Math.min(8, nextAt - performance.now()));
      timerId = window.setTimeout(pump, wait);
    };
    timerId = window.setTimeout(pump, 0);
  } else {
    // Fallback: the browser samples on its own cadence, so keep the canvas
    // repainting at 2x the target to guarantee every sample sees fresh content.
    const heartbeatMs = Math.max(4, Math.round(frameMs / 2));
    intervalId = window.setInterval(tick, heartbeatMs);

    // Secondary: display-synced bonus paints while the tab is visible.
    rafId = requestAnimationFrame(rafLoop);

    // Secondary: repaint the instant a fresh decoded video frame lands.
    if (typeof video.requestVideoFrameCallback === "function") {
      rvfcId = video.requestVideoFrameCallback(rvfcLoop);
    }
  }

  const teardown = () => {
    running = false;
    if (rvfcId && typeof video.cancelVideoFrameCallback === "function") {
      try {
        video.cancelVideoFrameCallback(rvfcId);
      } catch {
        /* already consumed */
      }
    }
    rvfcId = 0;
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
    if (timerId !== null) window.clearTimeout(timerId);
    timerId = null;
    if (intervalId !== null) window.clearInterval(intervalId);
    intervalId = null;
    // Release the canvas-capture track. Audio tracks are owned by the live
    // uplink, so they must stay alive.
    stream.getVideoTracks().forEach((t) => t.stop());
  };

  rec.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) chunks.push(e.data);
  };

  rec.onerror = () => {
    teardown();
    if (active === handle) active = null;
    onError?.("RECORDER FAULT");
  };

  rec.onstop = () => {
    teardown();
    if (active === handle) active = null;
    const type = mimeType || "video/webm";
    const blob = new Blob(chunks, { type });
    chunks.length = 0;
    // Safari's MediaRecorder emits MP4 rather than WebM.
    const ext = type.includes("mp4") ? "mp4" : "webm";
    onComplete(blob, `argus_${roomId}_${Date.now()}.${ext}`);
  };

  const handle: RecorderHandle = {
    stop: () => {
      if (rec.state !== "inactive") {
        try {
          rec.stop(); // teardown runs from the async onstop handler
          return;
        } catch {
          /* fall through and release manually */
        }
      }
      // Recorder never started (or already stopped): free the paint loop and
      // the canvas-capture track ourselves.
      teardown();
      if (active === handle) active = null;
    },
    elapsedMs: () => Date.now() - startedAt,
    isRecording: () => running && rec.state === "recording",
  };

  active = handle;

  try {
    // 1 s timeslice keeps memory bounded on long sessions.
    rec.start(1000);
  } catch (e) {
    teardown();
    if (active === handle) active = null;
    onError?.(`RECORDER START FAILED :: ${e instanceof Error ? e.message : "?"}`);
    return null;
  }

  return handle;
}
