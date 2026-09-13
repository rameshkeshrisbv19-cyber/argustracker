// ARGUS — INFERENCE WEB WORKER
// ============================
//
// This module runs the ENTIRE vision pipeline (TensorFlow.js coco-ssd object
// detection + MediaPipe FaceLandmarker affect/demographic mesh) OFF the main
// thread. The dashboard / grid / multicam views all feed it frames as
// `ImageBitmap`s; it ships back `EngineFrame` JSON. Because the heavy GPU/CPU
// bound work happens here, the main thread stays free to paint the live video,
// drive the HUD rAF loop, re-render React, handle clicks and — critically —
// keep the recorder's composite canvas repainting smoothly. That is what
// eliminates the "camera frozen / website laggy / recording stuck" symptom.
//
// The client (`argus-worker-client.ts`) owns the Worker instance and the
// frame queue. This file is intentionally thin: receive a frame, run one
// `engine.step`, post the result, close the bitmap.

import { ArgusEngine, type EngineStatus, type EngineFrame } from "./engine";
import type { Calibration } from "./types";

type FrameReq = {
  type: "frame";
  camId: string;
  bitmap: ImageBitmap;
  cal: Calibration;
  faceEnabled: boolean;
  t: number;
};
type InitReq = { type: "init" };
type ResetReq = { type: "reset" };
type WorkerIn = InitReq | FrameReq | ResetReq;

type WorkerOut =
  | { type: "status"; status: EngineStatus }
  | { type: "result"; camId: string; frame: EngineFrame | null };

// Cast `self` to a minimal worker surface so this file type-checks without
// pulling the (conflicting) webworker lib into the project's tsconfig.
const ctx = self as unknown as {
  postMessage: (msg: WorkerOut) => void;
  addEventListener: (type: "message", listener: (ev: MessageEvent<WorkerIn>) => void) => void;
};

const engine = new ArgusEngine();

ctx.addEventListener("message", (ev) => {
  const msg = ev.data;
  if (msg.type === "init") {
    void engine
      .init((status) => ctx.postMessage({ type: "status", status }))
      .catch(() => undefined);
  } else if (msg.type === "reset") {
    engine.reset();
  } else if (msg.type === "frame") {
    void (async () => {
      try {
        const frame = await engine.step(msg.bitmap, msg.cal, msg.t, { faceEnabled: msg.faceEnabled });
        ctx.postMessage({ type: "result", camId: msg.camId, frame });
      } catch {
        ctx.postMessage({ type: "result", camId: msg.camId, frame: null });
      } finally {
        // The bitmap was transferred to us; free its memory immediately.
        try {
          msg.bitmap.close();
        } catch {
          /* already closed */
        }
      }
    })();
  }
});
