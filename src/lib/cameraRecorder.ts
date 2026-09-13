/**
 * Per-camera recorder.
 *
 * Records ONE camera at a time (each camera owns its own handle) with:
 *   - voice:      the camera stream's audio track is muxed in, so playback has sound
 *   - timer:      elapsed time is drawn into every frame AND returned in the result
 *   - identity:   camera label / timestamp / REC badge baked into the picture
 *
 * It reuses the capture technique that fixed the main recorder's stutter:
 * `canvas.captureStream(0)` opens the track in MANUAL mode and we call
 * `requestFrame()` once per tick, driven by a drift-corrected setTimeout pump.
 * Trusting the browser's own canvas sampler measurably under-delivers frames
 * (~16 fps when 30 was requested), which is what made exports look choppy.
 */

export type CameraRecording = {
  blob: Blob;
  name: string;
  durationMs: number;
  mime: string;
  hasAudio: boolean;
};

export type CameraRecorderHandle = {
  stop: () => Promise<CameraRecording | null>;
  isRecording: () => boolean;
  elapsedMs: () => number;
};

export type StartCameraRecordingArgs = {
  stream: MediaStream;
  label: string;
  fileName?: string;
  fps?: number;
  onError?: (message: string) => void;
};

function pickMime(hasAudio: boolean): string | undefined {
  if (typeof MediaRecorder === "undefined") return undefined;
  const candidates = hasAudio
    ? [
        "video/webm;codecs=vp9,opus",
        "video/webm;codecs=vp8,opus",
        "video/webm;codecs=h264,opus",
        "video/webm",
        "video/mp4",
      ]
    : ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm", "video/mp4"];
  for (const type of candidates) {
    try {
      if (MediaRecorder.isTypeSupported?.(type)) return type;
    } catch {
      /* keep looking */
    }
  }
  return undefined;
}

function sanitize(text: string): string {
  return text.replace(/[^a-zA-Z0-9-_]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 48) || "camera";
}

function stamp(ms: number): string {
  const total = Math.floor(ms / 1000);
  const mm = String(Math.floor(total / 60)).padStart(2, "0");
  const ss = String(total % 60).padStart(2, "0");
  return `${mm}:${ss}`;
}

export async function startCameraRecording(
  args: StartCameraRecordingArgs,
): Promise<CameraRecorderHandle | null> {
  const { stream, label, fileName, fps = 30, onError } = args;

  if (typeof MediaRecorder === "undefined") {
    onError?.("MediaRecorder is unavailable in this browser.");
    return null;
  }
  if (!stream.getVideoTracks().length) {
    onError?.(`${label}: no video track to record.`);
    return null;
  }

  // Offscreen <video> used purely as a frame source for the composite canvas.
  const video = document.createElement("video");
  video.srcObject = stream;
  video.muted = true;
  video.playsInline = true;
  video.autoplay = true;

  try {
    await video.play();
  } catch {
    /* autoplay of a muted stream is normally allowed; continue regardless */
  }

  // Wait for real dimensions (bounded) so the canvas isn't sized 0x0.
  await new Promise<void>((resolve) => {
    if (video.videoWidth > 0) return resolve();
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      video.removeEventListener("loadedmetadata", finish);
      window.clearTimeout(timer);
      resolve();
    };
    const timer = window.setTimeout(finish, 3000);
    video.addEventListener("loadedmetadata", finish);
  });

  const srcW = video.videoWidth || 640;
  const srcH = video.videoHeight || 480;
  // Cap the composite resolution: this runs on the main thread for every camera.
  const scale = Math.min(1, 960 / srcW);
  const width = Math.max(160, Math.round(srcW * scale));
  const height = Math.max(120, Math.round(srcH * scale));

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    onError?.(`${label}: could not acquire a 2D canvas.`);
    return null;
  }

  // ---- manual capture track (the anti-stutter technique) ----
  let capture = canvas.captureStream(0);
  let track = capture.getVideoTracks()[0] as
    | (MediaStreamTrack & { requestFrame?: () => void })
    | undefined;
  const manual = !!(track && typeof track.requestFrame === "function");
  if (!manual) {
    capture.getVideoTracks().forEach((t) => t.stop());
    capture = canvas.captureStream(fps);
    track = capture.getVideoTracks()[0];
  }

  // Voice: mux this camera's live audio tracks into the recording.
  const audioTracks = stream.getAudioTracks().filter((t) => t.readyState === "live");
  audioTracks.forEach((t) => capture.addTrack(t));
  const hasAudio = audioTracks.length > 0;

  // Optional voice meter so the baked overlay shows audio is really present.
  let audioCtx: AudioContext | null = null;
  let analyser: AnalyserNode | null = null;
  let meterData: Uint8Array<ArrayBuffer> | null = null;
  let level = 0;
  try {
    if (hasAudio) {
      const Ctor: typeof AudioContext | undefined =
        window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (Ctor) {
        audioCtx = new Ctor();
        analyser = audioCtx.createAnalyser();
        analyser.fftSize = 512;
        audioCtx.createMediaStreamSource(stream).connect(analyser);
        meterData = new Uint8Array(analyser.fftSize);
      }
    }
  } catch {
    analyser = null;
  }

  const mimeType = pickMime(hasAudio);
  let rec: MediaRecorder;
  try {
    rec = new MediaRecorder(capture, {
      ...(mimeType ? { mimeType } : {}),
      videoBitsPerSecond: Math.max(1_200_000, Math.min(4_000_000, Math.round(width * height * fps * 0.09))),
      ...(hasAudio ? { audioBitsPerSecond: 128_000 } : {}),
    });
  } catch (error) {
    capture.getVideoTracks().forEach((t) => t.stop());
    void audioCtx?.close().catch(() => undefined);
    onError?.(error instanceof Error ? error.message : `${label}: recorder init failed.`);
    return null;
  }

  const chunks: Blob[] = [];
  const startedAt = Date.now();
  let running = true;
  let timerId: number | null = null;
  let intervalId: number | null = null;
  let rafId = 0;

  const drawOverlay = (elapsed: number) => {
    const pad = Math.max(8, Math.round(height * 0.03));

    // Voice meter (bottom-left) — proves audio is being captured.
    if (hasAudio) {
      const bars = 12;
      const barW = Math.max(2, Math.round(width * 0.006));
      const gap = Math.max(2, Math.round(barW * 0.8));
      const baseY = height - pad;
      const maxH = Math.round(height * 0.09);
      for (let i = 0; i < bars; i++) {
        const active = level * bars;
        const h = Math.max(2, Math.round(maxH * Math.min(1, Math.max(0, active - i))));
        ctx.fillStyle = i < active ? "rgba(0,255,65,0.85)" : "rgba(0,255,65,0.18)";
        ctx.fillRect(pad + i * (barW + gap), baseY - h, barW, h);
      }
    }

    // Top strip: REC badge + elapsed timer.
    ctx.font = `700 ${Math.max(10, Math.round(height * 0.045))}px ui-monospace, monospace`;
    ctx.textBaseline = "top";
    const recText = `● REC ${stamp(elapsed)}`;
    const recW = ctx.measureText(recText).width;
    ctx.fillStyle = "rgba(0,0,0,0.55)";
    ctx.fillRect(pad, pad, recW + pad * 1.2, Math.round(height * 0.075));
    ctx.fillStyle = "#ff2d55";
    ctx.fillText(recText, pad + pad * 0.6, pad + Math.round(height * 0.012));

    // Camera label (bottom-left, above the meter).
    ctx.font = `600 ${Math.max(10, Math.round(height * 0.042))}px ui-monospace, monospace`;
    ctx.textBaseline = "bottom";
    ctx.fillStyle = "rgba(0,0,0,0.55)";
    const labelText = label.slice(0, 40);
    const labelW = ctx.measureText(labelText).width;
    const labelY = height - pad - (hasAudio ? Math.round(height * 0.12) : 0);
    ctx.fillRect(pad, labelY - Math.round(height * 0.06), labelW + pad * 1.2, Math.round(height * 0.06));
    ctx.fillStyle = "#00ff41";
    ctx.fillText(labelText, pad + pad * 0.6, labelY - Math.round(height * 0.008));

    // Timestamp (top-right).
    ctx.textBaseline = "top";
    ctx.font = `${Math.max(9, Math.round(height * 0.032))}px ui-monospace, monospace`;
    const timeText = new Date().toISOString().replace("T", " ").slice(0, 19);
    const timeW = ctx.measureText(timeText).width;
    ctx.fillStyle = "rgba(0,0,0,0.5)";
    ctx.fillRect(width - pad - timeW - pad * 0.6, pad, timeW + pad * 0.9, Math.round(height * 0.055));
    ctx.fillStyle = "rgba(0,255,65,0.9)";
    ctx.fillText(timeText, width - pad - timeW - pad * 0.15, pad + Math.round(height * 0.008));

    // Framing border.
    ctx.strokeStyle = "rgba(255,45,85,0.55)";
    ctx.lineWidth = Math.max(1, Math.round(height * 0.004));
    ctx.strokeRect(ctx.lineWidth, ctx.lineWidth, width - ctx.lineWidth * 2, height - ctx.lineWidth * 2);
  };

  const tick = () => {
    if (!running) return;

    if (analyser && meterData) {
      analyser.getByteTimeDomainData(meterData);
      let sum = 0;
      for (let i = 0; i < meterData.length; i++) {
        const v = (meterData[i] - 128) / 128;
        sum += v * v;
      }
      const rms = Math.sqrt(sum / meterData.length);
      level = Math.min(1, rms * 4);
    }

    // Letterbox the camera frame so nothing is stretched.
    ctx.fillStyle = "#050505";
    ctx.fillRect(0, 0, width, height);
    if (video.readyState >= 2 && video.videoWidth > 0) {
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      const s = Math.min(width / vw, height / vh);
      const dw = vw * s;
      const dh = vh * s;
      try {
        ctx.drawImage(video, (width - dw) / 2, (height - dh) / 2, dw, dh);
      } catch {
        /* frame not decodable yet */
      }
    }
    drawOverlay(Date.now() - startedAt);

    if (manual && track && typeof track.requestFrame === "function") {
      try {
        track.requestFrame();
      } catch {
        /* track already ended */
      }
    }
  };

  const frameMs = Math.max(8, Math.round(1000 / fps));

  if (manual) {
    // Drift-corrected pump: one frame every frameMs, resyncing after stalls.
    let nextAt = performance.now();
    const pump = () => {
      if (!running) return;
      const now = performance.now();
      if (now >= nextAt) {
        tick();
        nextAt += frameMs;
        if (nextAt <= now) nextAt = now + frameMs;
      }
      const wait = Math.max(1, Math.min(8, nextAt - performance.now()));
      timerId = window.setTimeout(pump, wait);
    };
    timerId = window.setTimeout(pump, 0);
  } else {
    intervalId = window.setInterval(tick, Math.max(4, Math.round(frameMs / 2)));
    const rafLoop = () => {
      if (!running) return;
      tick();
      rafId = requestAnimationFrame(rafLoop);
    };
    rafId = requestAnimationFrame(rafLoop);
  }

  const teardown = () => {
    running = false;
    if (timerId !== null) window.clearTimeout(timerId);
    if (intervalId !== null) window.clearInterval(intervalId);
    if (rafId) cancelAnimationFrame(rafId);
    capture.getVideoTracks().forEach((t) => t.stop());
    try {
      video.pause();
    } catch {
      /* already paused */
    }
    video.srcObject = null;
    void audioCtx?.close().catch(() => undefined);
  };

  rec.ondataavailable = (event) => {
    if (event.data && event.data.size > 0) chunks.push(event.data);
  };
  rec.onerror = () => {
    teardown();
    onError?.(`${label}: recorder faulted.`);
  };

  const finished = new Promise<CameraRecording | null>((resolve) => {
    rec.onstop = () => {
      teardown();
      const durationMs = Date.now() - startedAt;
      const type = mimeType || "video/webm";
      const ext = type.includes("mp4") ? "mp4" : "webm";
      const blob = new Blob(chunks, { type });
      chunks.length = 0;
      if (blob.size === 0) {
        resolve(null);
        return;
      }
      resolve({
        blob,
        name: fileName ?? `argus_${sanitize(label)}_${Date.now()}.${ext}`,
        durationMs,
        mime: type,
        hasAudio,
      });
    };
  });

  try {
    rec.start(1000);
  } catch (error) {
    teardown();
    onError?.(error instanceof Error ? error.message : `${label}: recorder start failed.`);
    return null;
  }

  return {
    stop: async () => {
      if (rec.state !== "inactive") {
        try {
          rec.stop();
          return await finished;
        } catch {
          /* fall through */
        }
      }
      teardown();
      return null;
    },
    isRecording: () => running && rec.state === "recording",
    elapsedMs: () => Date.now() - startedAt,
  };
}
