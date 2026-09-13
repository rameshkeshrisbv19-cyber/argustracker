"use client";

/* ------------------------------------------------------------------
 * MultiCamFullscreen
 * ------------------------------------------------------------------
 * A browser-fullscreen multi-camera wall: every connected camera is
 * rendered as a vertical column whose width can be resized by:
 *   - dragging the divider between two columns with the mouse, or
 *   - tapping the ◀ / ▶ arrow buttons on the divider.
 *
 * Each column has a camera picker so the operator can rearrange which
 * camera sits where. The layout scales from 2 cameras (left | right) up
 * to many cameras (horizontal row of resizable columns). With more
 * cameras than the viewport can comfortably show, the row scrolls
 * horizontally.
 *
 * TRACKING (Request D #1): every pane now runs the same Argus vision
 * engine as the main feed and the ALL CAMERAS grid, so each column shows
 * the live tracking system — face movement, speed and objects — exactly
 * like a single-camera view. A single shared engine is fed round-robin
 * to every live (non cross-origin) pane, mirroring the ALL CAMERAS grid
 * approach, so we never spin up N vision engines (which would exhaust
 * the browser's WebGL context budget on a 10–20 camera wall).
 * ------------------------------------------------------------------ */

import { useEffect, useRef, useState, type MutableRefObject } from "react";
import HudOverlay from "@/components/command/HudOverlay";
import { ProfileCard } from "@/components/command/Panels";
import { argusWorker } from "@/lib/argus-worker-client";
import type { Calibration, TargetSnapshot } from "@/lib/types";

type ObjectBox = { label: string; box: { x: number; y: number; w: number; h: number }; score: number };

type PaneReg = {
  /** Stable ref to the pane's <video> element (read by the engine loop). */
  video: MutableRefObject<HTMLVideoElement | null>;
  /** Live targets written by the engine loop, read by the HUD each frame. */
  targets: MutableRefObject<TargetSnapshot[]>;
  /** Live objects written by the engine loop, read by the HUD each frame. */
  objects: MutableRefObject<ObjectBox[]>;
};

export type MultiCam = {
  id: string;
  label: string;
  stream: MediaStream | null;
  url: string | null;
  status: string;
  hasAudio: boolean;
  muted: boolean;
};

type Pane = {
  /** Stable id for React keys + drag state. */
  paneId: string;
  /** Which camera this pane is currently displaying. */
  camId: string;
  /** Width weight. Rendered as flex-basis percentage of total. */
  weight: number;
};

function makePaneId(): string {
  return `pane_${Math.random().toString(36).slice(2, 9)}`;
}

/** Fallback used only if a pane references a camera that no longer exists
 *  (e.g. the registry changed mid-render). Renders the NO SIGNAL state. */
const EMPTY_CAM: MultiCam = {
  id: "",
  label: "—",
  stream: null,
  url: null,
  status: "off",
  hasAudio: false,
  muted: true,
};

const MIN_WEIGHT = 0.4;
const MAX_WEIGHT = 6;
/** Calibration shared by the multi-cam wall (same 20 m aerial vantage as
 *  the ALL CAMERAS grid). Per-pane distance/angle tweaks are out of scope
 *  here; the operator sets those on the individual tiles. */
const MC_CAL: Calibration = {
  cameraHeightM: 20,
  roadWidthM: 8,
  roadSpanFrac: 0.85,
  fovDeg: 70,
  tiltDeg: 25,
  perspective: false,
};
/** Cadence between inferences. Coco-SSD lite on a 512px frame runs in
 *  30–80 ms on a GPU delegate; 160 ms leaves the main thread idle so the
 *  HUD + drag stay smooth while we still sweep every pane quickly. */
const MULTI_STEP_MS = 160;

function clampWeight(w: number): number {
  return Math.max(MIN_WEIGHT, Math.min(MAX_WEIGHT, w));
}

/* ------------------------------------------------------------------
 * PaneView — one column's video + tracking HUD.
 * Owns its own refs and registers them with the parent's registry so the
 * single shared engine can feed this pane's inference results in.
 * ------------------------------------------------------------------ */
function PaneView({
  paneId,
  cam,
  registry,
  onToggleMute,
}: {
  paneId: string;
  cam: MultiCam;
  registry: MutableRefObject<Map<string, PaneReg>>;
  onToggleMute: (camId: string) => void;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const targetsRef = useRef<TargetSnapshot[]>([]);
  const objectsRef = useRef<ObjectBox[]>([]);
  const [hovered, setHovered] = useState<TargetSnapshot | null>(null);

  // Register this pane's refs so the parent engine loop can find them.
  useEffect(() => {
    registry.current.set(paneId, { video: videoRef, targets: targetsRef, objects: objectsRef });
    return () => {
      registry.current.delete(paneId);
    };
  }, [paneId, registry]);

  // Bind the stream / url to the <video> and keep it playing.
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    if (cam.stream) {
      if (v.srcObject !== cam.stream) v.srcObject = cam.stream;
    } else if (cam.url) {
      v.srcObject = null;
      if (v.getAttribute("src") !== cam.url) v.setAttribute("src", cam.url);
    } else {
      v.srcObject = null;
      v.removeAttribute("src");
    }
    v.muted = cam.muted;
    v.volume = 1;
    void v.play().catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cam.stream, cam.url, cam.muted]);

  return (
    <>
      {cam && (cam.stream || cam.url) ? (
        <video
          ref={videoRef}
          className="absolute inset-0 h-full w-full object-contain"
          autoPlay
          playsInline
          muted={cam.muted}
        />
      ) : (
        <div className="absolute inset-0 flex items-center justify-center text-[10px] tracking-[0.18em] text-[#00ff41]/40">
          {cam ? (cam.status === "live" ? "NO SIGNAL" : cam.status.toUpperCase()) : "PANE EMPTY"}
        </div>
      )}

      {/* Tracking HUD — no decorative frame furniture (showFrame=false) so the
          operator sees ONLY the recording plus the tracking boxes in true
          fullscreen, exactly like the single-camera FULL SCREEN CAM view. */}
      <HudOverlay
        canvasRef={canvasRef}
        videoRef={videoRef}
        targetsRef={targetsRef}
        objectsRef={objectsRef}
        showTrails
        showFaces
        showObjects
        showFrame={false}
        fit="contain"
        onHover={setHovered}
      />

      {/* Hover detail card — mirrors the main feed's ProfileCard so the
          focused camera shows full face / mood / clothing analytics. */}
      {hovered && <ProfileCard target={hovered} />}
    </>
  );
}

export default function MultiCamFullscreen({
  cams,
  initialCamId,
  onClose,
  onToggleMute,
}: {
  cams: MultiCam[];
  initialCamId?: string | null;
  onClose: () => void;
  onToggleMute: (camId: string) => void;
}) {
  /* Build the initial pane list. The order mirrors the camera registry:
     if a pinned camera is given, it leads; otherwise the first camera. */
  const initialPanes: Pane[] = cams.map((c) => ({
    paneId: makePaneId(),
    camId: c.id,
    weight: 1,
  }));

  const [panes, setPanes] = useState<Pane[]>(() => {
    if (initialCamId) {
      const idx = initialPanes.findIndex((p) => p.camId === initialCamId);
      if (idx > 0) {
        const lead = initialPanes[idx];
        return [lead, ...initialPanes.slice(0, idx), ...initialPanes.slice(idx + 1)];
      }
    }
    return initialPanes;
  });

  // Live copies for the engine loop (which runs once on mount).
  const panesRef = useRef(panes);
  panesRef.current = panes;
  const camsRef = useRef(cams);
  camsRef.current = cams;

  // Registry of pane refs, fed by the shared engine loop.
  const registry = useRef<Map<string, PaneReg>>(new Map());
  const schedRef = useRef(0);
  const [aiState, setAiState] = useState<"idle" | "arming" | "online" | "offline">("arming");

  const containerRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    paneIndex: number;
    startX: number;
    startWeights: number[];
    containerWidth: number;
    totalWeight: number;
  } | null>(null);

  /* ---------- shared vision engine: round-robin across all live panes ----------
   * One ArgusEngine instance, fed to every pane that has a local (non
   * cross-origin) stream. This paints the same targeted lines & boxes from
   * the main screen across every column. We do NOT reset the engine between
   * panes (mirrors the ALL CAMERAS grid) so each pane shows live tracking.
   */
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;

    // The shared worker pipeline (a single ArgusEngine in a Web Worker) is
    // booted once by the command page. This view only attaches its status
    // listener (for the multicam "AI: ONLINE/OFFLINE" badge) and feeds the
    // worker one pane per tick. Inference runs off-thread so the multicam grid
    // never blocks the UI.
    argusWorker.init((s) => {
      setAiState(s.error ? "offline" : s.stage === "ONLINE" ? "online" : "arming");
    });

    const loop = () => {
      if (!alive) return;
      timer = setTimeout(loop, MULTI_STEP_MS);
      if (typeof document !== "undefined" && document.hidden) return;
      const curPanes = panesRef.current;
      if (!curPanes.length) return;
      const curCams = camsRef.current;
      const pane = curPanes[schedRef.current % curPanes.length];
      schedRef.current += 1;
      const cam = curCams.find((c) => c.id === pane.camId);
      if (!cam || !cam.stream || cam.url) return; // skip url / no-stream panes
      const reg = registry.current.get(pane.paneId);
      const v = reg?.video.current;
      if (!v || v.readyState < 2) return;
      // Enqueue this pane with the worker; results arrive async and write
      // straight into the pane's refs so the HUD keeps drawing.
      argusWorker.step(
        pane.camId,
        v,
        MC_CAL,
        performance.now(),
        { faceEnabled: true },
        (camId, frame) => {
          if (frame && reg) {
            reg.targets.current = frame.targets;
            reg.objects.current = frame.objects;
          }
        },
      );
    };
    void loop();

    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
    // Run once on mount; the loop reads live panes/cams from refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---------- enter browser fullscreen on mount ---------- */
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    let cancelled = false;
    (async () => {
      try {
        if (document.fullscreenElement !== el && el.requestFullscreen) {
          await el.requestFullscreen();
        }
      } catch {
        /* user denied or unsupported — still usable as an overlay */
      }
      if (cancelled) return;
    })();
    // Only close on EXIT, not on enter. The fullscreenchange event fires for
    // both directions; without this guard our own requestFullscreen() call
    // would unmount the overlay a frame after it mounts.
    const onFsExit = () => {
      if (!document.fullscreenElement) onClose();
    };
    document.addEventListener("fullscreenchange", onFsExit);
    return () => {
      cancelled = true;
      document.removeEventListener("fullscreenchange", onFsExit);
      if (document.fullscreenElement === el && document.exitFullscreen) {
        void document.exitFullscreen().catch(() => undefined);
      }
    };
    // We intentionally re-run only when the container mounts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---------- keyboard: Esc to close ---------- */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  /* ---------- drag-to-resize between panes ---------- */
  const beginDrag = (e: React.MouseEvent, paneIndex: number) => {
    if (panes.length < 2) return;
    e.preventDefault();
    e.stopPropagation();
    const containerWidth = containerRef.current?.clientWidth ?? window.innerWidth;
    const totalWeight = panes.reduce((acc, p) => acc + p.weight, 0);
    dragRef.current = {
      paneIndex,
      startX: e.clientX,
      startWeights: panes.map((p) => p.weight),
      containerWidth,
      totalWeight,
    };
    window.addEventListener("mousemove", onDragMove);
    window.addEventListener("mouseup", endDrag);
  };

  const onDragMove = (e: MouseEvent) => {
    const drag = dragRef.current;
    if (!drag) return;
    const dx = e.clientX - drag.startX;
    // Convert pixel delta → weight delta. 1% of container width = 1% of totalWeight.
    const weightDelta = (dx / drag.containerWidth) * drag.totalWeight;
    setPanes((prev) => {
      if (prev.length < 2) return prev;
      const next = prev.map((p) => ({ ...p }));
      const i = drag.paneIndex;
      const wA = drag.startWeights[i];
      const wB = drag.startWeights[i + 1];
      // Move weight from A to B (positive dx → A wider, B narrower).
      let newA = clampWeight(wA + weightDelta);
      let newB = clampWeight(wB - weightDelta);
      // If one clamped, push the leftover into the other so the visual delta
      // still feels responsive.
      if (newA === wA + weightDelta && newB === wB - weightDelta) {
        // nothing clamped
      } else {
        if (newA !== wA + weightDelta) {
          // A clamped: give the remainder back to B.
          const overshoot = wA + weightDelta - newA;
          newB = clampWeight(wB - weightDelta + overshoot);
        }
        if (newB !== wB - weightDelta) {
          const overshoot = wB - weightDelta - newB;
          newA = clampWeight(wA + weightDelta - overshoot);
        }
      }
      next[i].weight = newA;
      next[i + 1].weight = newB;
      return next;
    });
  };

  const endDrag = () => {
    dragRef.current = null;
    window.removeEventListener("mousemove", onDragMove);
    window.removeEventListener("mouseup", endDrag);
  };

  /* ---------- arrow-button resize ---------- */
  const STEP = 0.18; // ~ a few percent of the row
  const nudge = (i: number, dir: -1 | 1) => {
    setPanes((prev) => {
      if (prev.length < 2) return prev;
      const next = prev.map((p) => ({ ...p }));
      const wA = next[i].weight;
      const wB = next[i + 1].weight;
      let newA = clampWeight(wA + STEP * dir);
      let newB = clampWeight(wB - STEP * dir);
      if (newA === wA && newB !== wB) {
        // A couldn't move, see if B can absorb the full delta.
        newB = clampWeight(wB - STEP * 2 * dir);
      }
      next[i].weight = newA;
      next[i + 1].weight = newB;
      return next;
    });
  };

  /* ---------- pick a different camera for a pane ---------- */
  const setPaneCamera = (paneIndex: number, camId: string) => {
    setPanes((prev) => {
      const next = prev.map((p, i) => (i === paneIndex ? { ...p, camId } : p));
      return next;
    });
  };

  const totalWeight = panes.reduce((acc, p) => acc + p.weight, 0) || 1;

  const aiBadge =
    aiState === "arming"
      ? "AI TRACKING ARMING…"
      : aiState === "online"
        ? "AI TRACKING ARMED"
        : aiState === "offline"
          ? "TRACKING OFFLINE"
          : "AI TRACKING";

  return (
    <div
      ref={containerRef}
      className="fixed inset-0 z-[400] flex flex-col bg-black text-[#00ff41]"
      data-multicam-fullscreen
    >
      {/* header bar */}
      <div className="flex items-center gap-3 border-b border-[#00ff41]/30 bg-black/85 px-3 py-2">
        <span className="text-[11px] tracking-[0.28em] text-[#00ff41] glow">
          ▦ MULTI-CAM FULL SCREEN — {panes.length} PANE{panes.length === 1 ? "" : "S"}
        </span>
        <span
          className={`rounded-sm border px-1.5 py-0.5 text-[9px] tracking-[0.16em] ${
            aiState === "online"
              ? "border-[#00ff41]/50 text-[#00ff41]"
              : aiState === "offline"
                ? "border-[#ff2d55]/50 text-[#ff2d55]"
                : "border-[#ffb300]/50 text-[#ffb300]"
          }`}
        >
          {aiBadge}
        </span>
        <span className="text-[9px] tracking-[0.14em] text-[#00ff41]/55">
          {cams.length} CAMERA{cams.length === 1 ? "" : "S"} AVAILABLE · DRAG DIVIDERS · ◀ ▶ ARROWS · ESC TO EXIT
        </span>
        <span className="ml-auto flex gap-1.5">
          <button className="btn" onClick={onClose} title="Exit (Esc)">
            ✕ EXIT
          </button>
        </span>
      </div>

      {/* column row */}
      <div className="flex min-h-0 flex-1 flex-row overflow-x-auto">
        {panes.length === 0 ? (
          <div className="flex flex-1 items-center justify-center text-[12px] tracking-[0.18em] text-[#00ff41]/55">
            NO CAMERAS REGISTERED
          </div>
        ) : (
          panes.map((pane, i) => {
            const cam = cams.find((c) => c.id === pane.camId);
            const pct = (pane.weight / totalWeight) * 100;
            return (
              <div
                key={pane.paneId}
                className="relative flex min-w-[180px] flex-col bg-black"
                style={{ flexBasis: `${pct}%`, flexGrow: 0, flexShrink: 1 }}
              >
                {/* pane header */}
                <div className="flex items-center gap-1 border-b border-[#00ff41]/25 bg-black/85 px-2 py-1">
                  <select
                    value={pane.camId}
                    onChange={(e) => setPaneCamera(i, e.target.value)}
                    className="flex-1 bg-black/80 border border-[#00ff41]/40 px-1 py-0.5 text-[10px] tracking-[0.14em] text-[#00ff41] outline-none"
                    title="Pick which camera this pane shows"
                  >
                    {cams.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                  {cam && (
                    <button
                      className={`btn !px-2 !py-0.5 !text-[9px] ${cam.muted ? "" : "btn-active"}`}
                      onClick={() => onToggleMute(cam.id)}
                      title={cam.muted ? "Unmute this camera" : "Mute this camera"}
                    >
                      {cam.muted ? "🔇" : "🔊"}
                    </button>
                  )}
                </div>

                {/* video + tracking HUD body */}
                <div className="relative min-h-0 flex-1 bg-black">
                  <PaneView paneId={pane.paneId} cam={cam ?? EMPTY_CAM} registry={registry} onToggleMute={onToggleMute} />
                </div>

                {/* footer label */}
                <div className="flex items-center justify-between border-t border-[#00ff41]/25 bg-black/80 px-2 py-1 text-[9px] tracking-[0.18em] text-[#00ff41]/80">
                  <span className="truncate">{cam?.label ?? "—"}</span>
                  <span>{cam?.status === "live" ? "LIVE" : (cam?.status ?? "—").toUpperCase()}</span>
                </div>

                {/* drag handle + arrow buttons between this pane and the next */}
                {i < panes.length - 1 && (
                  <div
                    role="separator"
                    aria-orientation="vertical"
                    onMouseDown={(e) => beginDrag(e, i)}
                    onDoubleClick={(e) => {
                      // double-click resets the two adjacent weights to 1 each.
                      e.preventDefault();
                      setPanes((prev) =>
                        prev.map((p, j) =>
                          j === i || j === i + 1 ? { ...p, weight: 1 } : p,
                        ),
                      );
                    }}
                    className="absolute right-0 top-0 z-10 flex h-full w-3 -translate-x-1/2 cursor-col-resize items-center justify-center bg-[#00ff41]/0 hover:bg-[#00ff41]/10"
                    title="Drag to resize · double-click to reset"
                  >
                    <div className="flex h-16 w-1 flex-col items-center justify-center gap-0.5 rounded-sm bg-[#00ff41]/40">
                      <button
                        className="block h-3 w-3 -translate-y-0.5 cursor-pointer text-[8px] leading-none text-[#00ff41] hover:text-[#aaffaa]"
                        onMouseDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          nudge(i, -1);
                        }}
                        title="Shrink this pane, expand next"
                        aria-label="Shrink left"
                      >
                        ◀
                      </button>
                      <button
                        className="block h-3 w-3 translate-y-0.5 cursor-pointer text-[8px] leading-none text-[#00ff41] hover:text-[#aaffaa]"
                        onMouseDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          nudge(i, 1);
                        }}
                        title="Expand this pane, shrink next"
                        aria-label="Expand left"
                      >
                        ▶
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
