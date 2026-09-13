"use client";

/**
 * CameraBay — multi-camera control deck.
 *
 * Adds, alongside the existing RECORD control:
 *   ⛶ FULL SCREEN        — true browser fullscreen (Fullscreen API)
 *   ＋ ADD CAMERAS        — connect a phone (QR + share link) or register PC/webcam / URL cameras
 *   ▦ ALL CAMERAS         — one mouse-navigable grid showing every registered camera
 *   ⛶ RECORD ALL CAMERAS — start / stop recording on every live camera at once
 *
 * The "Add Cameras" window offers two ways to bring a camera in:
 *   1. CONNECT PHONE — generates a room code, shows a QR + pasteable link that a
 *      phone opens to stream its camera+mic into the dashboard as a live tile.
 *   2. PC / WEBCAM   — the built-in or USB camera on this machine (or "as a test").
 *   (a MANUAL / URL tab remains for pasting media-URL cameras.)
 *
 * The "All Cameras" grid is a full recording view: every connected camera plays
 * live, carrying the Argus HUD (targeted lines & boxes) across all screens.
 * Hovering / tapping a tile reveals mute, record and "Camera Full Screen".
 *
 * Browser APIs only — no server, so the site stays deployable to Netlify/Vercel.
 */

import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import {
  cameraPermissionState,
  describeMediaError,
  labelFromUrl,
  listVideoInputs,
  loadCameras,
  newId,
  openCamera,
  parseBulkEntries,
  saveCameras,
  type CameraEntry,
} from "@/lib/cameras";
import { startCameraRecording, type CameraRecorderHandle, type CameraRecording } from "@/lib/cameraRecorder";
import { enterFullscreen, isFullscreen, toggleFullscreen, watchFullscreen } from "@/lib/fullscreen";
import { makeZip, uniqueNames, type ZipEntry } from "@/lib/zip";
import QRCode from "qrcode";
import { argusWorker } from "@/lib/argus-worker-client";
import type { Calibration, FaceInfo, TargetSnapshot } from "@/lib/types";
import HudOverlay from "@/components/command/HudOverlay";
import { ProfileCard } from "@/components/command/Panels";
import MultiCamFullscreen, { type MultiCam } from "@/components/command/MultiCamFullscreen";
import type { Peer } from "peerjs";

type LiveCam = CameraEntry & {
  stream: MediaStream | null;
  recHandle: CameraRecorderHandle | null;
  recording: boolean;
  recStartedAt: number | null;
  clip: CameraRecording | null;
};

type AddTab = "connect" | "webcam" | "manual";

type ObjectBox = { label: string; box: { x: number; y: number; w: number; h: number }; score: number };
type TileRefs = {
  targets: MutableRefObject<TargetSnapshot[]>;
  objects: MutableRefObject<ObjectBox[]>;
  faces: MutableRefObject<FaceInfo[]>;
};

/** Per-camera tuning (Request D #3). Stored independently per camera id. */
type CamSetting = {
  /** Master tracking switch for this camera (gates the grid inference loop). */
  tracking: boolean;
  /** Mirror the video horizontally (e.g. a rear-facing optic). */
  flip: boolean;
  /** Night-vision style green tint + brightness boost. */
  night: boolean;
  /** Assumed camera height (m) used to derive speed / distance for this cam. */
  distanceM: number;
  /** Down-tilt angle (deg) used to derive speed / distance for this cam. */
  angleDeg: number;
};
const DEFAULT_CAM_SETTING: CamSetting = {
  tracking: true,
  flip: false,
  night: false,
  distanceM: 20,
  angleDeg: 25,
};


const TILE_CAL: Calibration = {
  cameraHeightM: 20,
  roadWidthM: 8,
  roadSpanFrac: 0.85,
  fovDeg: 70,
  tiltDeg: 25,
  perspective: false,
};

const toLive = (entry: CameraEntry): LiveCam => ({
  ...entry,
  stream: null,
  recHandle: null,
  recording: false,
  recStartedAt: null,
  clip: null,
});

const toEntry = (cam: LiveCam): CameraEntry => ({
  id: cam.id,
  label: cam.label,
  kind: cam.kind,
  deviceId: cam.deviceId,
  url: cam.url,
  peerId: cam.peerId,
  status: cam.status,
  error: cam.error,
  hasAudio: cam.hasAudio,
});


function makeCode(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let s = "";
  for (let i = 0; i < 6; i++) s += alphabet[Math.floor(Math.random() * alphabet.length)];
  return s;
}

function mmss(ms: number): string {
  const total = Math.floor(Math.max(0, ms) / 1000);
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

/** Map a tile size step (1..4) to a Tailwind col-span class at each breakpoint.
    The grid is `grid-cols-2 md:grid-cols-3 lg:grid-cols-4`, so a "full row"
    at every width means spanning the full grid count. */
function sizeToColSpan(s: 1 | 2 | 3 | 4): string {
  switch (s) {
    case 1:
      return "col-span-1 md:col-span-1 lg:col-span-1";
    case 2:
      return "col-span-2 md:col-span-2 lg:col-span-2";
    case 3:
      return "col-span-2 md:col-span-3 lg:col-span-3";
    case 4:
      return "col-span-2 md:col-span-3 lg:col-span-4";
  }
}

function sizeLabel(s: 1 | 2 | 3 | 4): string {
  return s === 1 ? "1×" : s === 2 ? "2×" : s === 3 ? "3×" : "FULL";
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export default function CameraBay({
  onSwapMainStream,
  onCamsChange,
}: {
  /** Rebind the main page's live <video> to a bay camera's MediaStream
      (the "MAIN" button on a tile). */
  onSwapMainStream?: (stream: MediaStream | null) => void;
  /** Reports the live camera list up to the command page so the side deck
      (e.g. the ACOUSTIC & WALKIE panel) can build a "Devices or Camps"
      selector and address each camp for broadcast messages. */
  onCamsChange?: (cams: Array<{ id: string; label: string; peerId?: string; kind: string; status: string }>) => void;
} = {}) {
  const [cams, setCams] = useState<LiveCam[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [fsOn, setFsOn] = useState(false);

  const [showAdd, setShowAdd] = useState(false);
  const [addTab, setAddTab] = useState<AddTab>("connect");
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [deviceErr, setDeviceErr] = useState<string | null>(null);

  const [connectCode, setConnectCode] = useState<string | null>(null);
  const [connectQr, setConnectQr] = useState<string | null>(null);
  const [connectErr, setConnectErr] = useState<string | null>(null);

  const [manualText, setManualText] = useState("");

  const [showGrid, setShowGrid] = useState(false);
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [playerUrl, setPlayerUrl] = useState<string | null>(null);

  const [now, setNow] = useState(() => Date.now());
  // AI tracking spins up a *second* TensorFlow.js stack (the main feed already
  // owns one), which is why it was originally opt-in. The operator explicitly
  // wants the ALL CAMERAS tiles to show the same tracking boxes, face
  // recognition and speed readout as the main camera, so it now defaults ON.
  // It can still be switched off with the ◎ AI TRACK toggle in the grid header.
  // The engine is only booted while the grid is open (see the effect below),
  // and inference round-robins across tiles with the pinned camera prioritised.
  const [aiOn, setAiOn] = useState(true);
  const [aiBooting, setAiBooting] = useState(false);
  const [unmuted, setUnmuted] = useState<Set<string>>(new Set());
  const [pinnedId, setPinnedId] = useState<string | null>(null);
  /** Per-tile window size: 1 = default, 2 = double, 3 = triple, 4 = full row. */
  const [tileSize, setTileSize] = useState<Record<string, 1 | 2 | 3 | 4>>({});
  /** Multi-camera fullscreen: draggable columns showing every bay camera. */
  const [multiFsOpen, setMultiFsOpen] = useState(false);
  /** "Connected cameras" roster panel — a compact inventory of every
   *  registered camera and its link details, shown inside the ALL CAMERAS view. */
  const [showRoster, setShowRoster] = useState(false);
  /** Per-camera settings (Request D #3): each camera carries its own tracking
   *  toggle, mirror / night-vision flags and distance / angle calibration so
   *  the operator can tune any single optic independently of the others. */
  const [camSettings, setCamSettings] = useState<Record<string, CamSetting>>({});
  /** Which tile's per-camera settings popover is open (only one at a time). */
  const [camSettingsId, setCamSettingsId] = useState<string | null>(null);
  /** Live mirror of camSettings so the inference loop reads current values
   *  without re-initialising the engine on every settings tweak. */
  const camSettingsRef = useRef<Record<string, CamSetting>>(camSettings);
  camSettingsRef.current = camSettings;

  const camsRef = useRef<LiveCam[]>([]);
  const videoElsRef = useRef(new Map<string, HTMLVideoElement>());
  // One PeerJS listener per peer/room-coded camera (mirrors the drone uplink
  // protocol: a remote device calls `argus-cmd-<code>` and pushes its stream).
  const peerMapRef = useRef(new Map<string, Peer>());
  const tileRefsRef = useRef(new Map<string, TileRefs>());
  const tileElsRef = useRef(new Map<string, HTMLElement>());
  const hydratedRef = useRef(false);
  const autoGridRef = useRef(false);
  const schedIndexRef = useRef(0);
  /** Alternates pinned / round-robin ticks so a pinned camera cannot starve
      the other tiles (see the inference loop comment). */
  const pinTickRef = useRef(0);

  useEffect(() => {
    camsRef.current = cams;
  }, [cams]);

  // Report the live camera list up to the command page so the side deck can
  // build a "Devices or Camps" selector for camp broadcasts. `setState` setters
  // are stable, so this effect only re-fires when the camera set actually
  // changes (add / remove / link / rename) — never on every render.
  useEffect(() => {
    onCamsChange?.(cams.map((c) => ({ id: c.id, label: c.label, peerId: c.peerId, kind: c.kind, status: c.status })));
  }, [cams, onCamsChange]);

  const notify = useCallback((message: string) => {
    setNotice(message);
    window.setTimeout(() => setNotice((current) => (current === message ? null : current)), 6000);
  }, []);

  /**
   * Arm a peer/room-coded camera: open `argus-cmd-<code>` and wait for a device
   * to call in (same protocol as the drone uplink — the remote pushes its
   * stream to us). Answering with NO stream makes the call receive-only, which
   * is exactly right for an inbound camera feed (e.g. a phone running /broadcast).
   *
   * This MUST be a stable `useCallback`. `genConnectCode` lists it as a
   * dependency, and `genConnectCode` is itself a dependency of the "dialog
   * opened" effect. With an unstable identity (this used to be a plain function
   * re-created on every render) that effect re-ran on every single render, and
   * each pass minted a brand-new room code, a brand-new camera tile and a
   * brand-new PeerJS connection. That is what produced the "Maximum update
   * depth exceeded" error and the hundreds of `argus-cmd-*` WebSocket failures
   * that brought the whole page to its knees.
   */
  const linkCamera = useCallback(
    async (id: string, camOverride?: LiveCam) => {
      const cam = camOverride ?? camsRef.current.find((c) => c.id === id);
      if (!cam?.peerId) return;
      if (peerMapRef.current.has(id)) return; // already armed

      setCams((prev) => prev.map((c) => (c.id === id ? { ...c, status: "connecting", error: undefined } : c)));

      try {
        const { default: PeerCtor } = await import("peerjs");
        const peer = new PeerCtor(`argus-cmd-${cam.peerId}`, { debug: 0 });
        peerMapRef.current.set(id, peer);

        peer.on("open", () => {
          setCams((prev) => prev.map((c) => (c.id === id ? { ...c, status: "idle", error: undefined } : c)));
          notify(`${cam.label}: armed — waiting for a device on code ${cam.peerId}`);
        });

        peer.on("call", (call) => {
          call.answer(); // receive-only
          call.on("stream", (remote: MediaStream) => {
            setCams((prev) =>
              prev.map((c) =>
                c.id === id
                  ? { ...c, stream: remote, status: "live", hasAudio: remote.getAudioTracks().length > 0 }
                  : c,
              ),
            );
            notify(`${cam.label}: linked — receiving video`);
          });
          call.on("close", () => {
            setCams((prev) => prev.map((c) => (c.id === id ? { ...c, stream: null, status: "idle" } : c)));
          });
        });

        peer.on("error", (err: { type?: string; message?: string }) => {
          const type = err?.type ?? "";
          const message =
            type === "unavailable-id"
              ? `Code ${cam.peerId} already in use by another tab/window.`
              : type === "network" || type === "server-error"
                ? "Signalling server unreachable — check your connection."
                : err?.message || "Peer link error.";
          setCams((prev) => prev.map((c) => (c.id === id ? { ...c, status: "error", error: message } : c)));
          notify(`${cam.label}: ${message}`);
        });
      } catch (error) {
        const message = "PeerJS unavailable.";
        setCams((prev) => prev.map((c) => (c.id === id ? { ...c, status: "error", error: message } : c)));
        notify(`${cam.label}: ${message} ${error instanceof Error ? error.message : ""}`);
      }
    },
    [notify],
  );

  /* ---------------- persistence ---------------- */
  useEffect(() => {
    const stored = loadCameras().map(toLive);
    setCams(stored);
    hydratedRef.current = true;

    // Re-open previously registered local cameras, but only when the browser
    // says access is already granted — never surprise the user with a prompt.
    if (stored.length) {
      void (async () => {
        if ((await cameraPermissionState()) !== "granted") return;
        for (const entry of stored) {
          if (entry.kind !== "webcam" || !entry.deviceId) continue;
          try {
            const { stream, hasAudio } = await openCamera({ deviceId: entry.deviceId });
            setCams((prev) =>
              prev.map((c) => (c.id === entry.id ? { ...c, stream, hasAudio, status: "live", error: undefined } : c)),
            );
          } catch {
            /* stays idle — user can reconnect manually */
          }
        }
      })();
    }
  }, []);

  useEffect(() => {
    if (!hydratedRef.current) return;
    saveCameras(cams.map(toEntry));
  }, [cams]);

  // Auto-reveal the grid once more than 10 cameras are registered.
  useEffect(() => {
    if (cams.length > 10 && !autoGridRef.current) {
      autoGridRef.current = true;
      setShowGrid(true);
    }
  }, [cams.length]);

  /* ---------------- fullscreen ---------------- */
  useEffect(() => {
    setFsOn(isFullscreen());
    return watchFullscreen(setFsOn);
  }, []);

  const onToggleFs = useCallback(async () => {
    // WEBSITE fullscreen. The operator asked the "FULL SCREEN" button to expand
    // the ENTIRE dashboard (live optic + every side deck) to the OS fullscreen,
    // while the separate "FULL SCREEN CAM" control keeps the camera-only view.
    const active = await toggleFullscreen(document.documentElement);
    setFsOn(active);
    if (!active && !isFullscreen()) {
      const stillFull = isFullscreen();
      if (!stillFull && document.fullscreenEnabled === false) {
        notify("Fullscreen is blocked in this context (iframe/embedded view). Try opening the site in a normal tab.");
      }
    }
  }, [notify]);

  /* ---------------- recording timer tick ---------------- */
  const anyRecording = cams.some((c) => c.recording);
  useEffect(() => {
    if (!anyRecording) return;
    const id = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(id);
  }, [anyRecording]);

  /* ---------------- cleanup ---------------- */
  useEffect(
    () => () => {
      camsRef.current.forEach((c) => {
        c.stream?.getTracks().forEach((t) => t.stop());
      });
      peerMapRef.current.forEach((p) => p.destroy());
      peerMapRef.current.clear();
    },
    [],
  );

  /* ---------------- add: webcam ---------------- */
  const refreshDevices = useCallback(async () => {
    setDeviceErr(null);
    try {
      setDevices(await listVideoInputs());
    } catch (error) {
      setDeviceErr(describeMediaError(error));
    }
  }, []);

  const addWebcam = useCallback(
    async (deviceId?: string, label?: string) => {
      try {
        const { stream, hasAudio, audioError } = await openCamera({ deviceId });
        const trackLabel = stream.getVideoTracks()[0]?.label || label || "PC CAMERA";
        const entry: LiveCam = {
          ...toLive({
            id: newId(),
            label: label || trackLabel,
            kind: "webcam",
            deviceId: deviceId ?? stream.getVideoTracks()[0]?.getSettings().deviceId,
            status: "live",
            hasAudio,
          }),
          stream,
        };
        setCams((prev) => [...prev, entry]);
        if (audioError) notify(`${entry.label}: video OK, but no voice — ${audioError}`);
      } catch (error) {
        notify(describeMediaError(error));
      }
    },
    [notify],
  );

  const addAllDetected = useCallback(async () => {
    const list = devices.length ? devices : await listVideoInputs();
    setDevices(list);
    for (const device of list) {
      await addWebcam(device.deviceId, device.label || undefined);
    }
    if (!list.length) notify("No cameras detected on this device.");
  }, [addWebcam, devices, notify]);

  /* ---------------- add: connect phone (QR + link) ---------------- */
  const genConnectCode = useCallback(
    async (addEntry: boolean) => {
      const code = makeCode();
      setConnectCode(code);
      setConnectErr(null);
      try {
        // Camp mode: the phone joins as its own device (`?code=`), owns the
        // `argus-camp-<code>` data channel and pushes video to this tile's
        // `argus-cmd-<code>` peer — so the operator can address it individually
        // from the ACOUSTIC & WALKIE panel's "Devices or Camps" selector.
        const url = `${window.location.origin}/broadcast?code=${code}`;
        let dataUrl: string;
        try {
          dataUrl = await QRCode.toDataURL(url, {
            width: 240,
            margin: 1,
            color: { dark: "#00ff41", light: "#050505" },
          });
        } catch (canvasErr) {
          // The PNG path needs a real <canvas>. When the browser is under memory
          // pressure it can refuse to allocate one, which used to leave the
          // panel blank with no way to connect a phone. The SVG renderer is
          // pure JavaScript (no canvas at all), so fall back to it: an <img>
          // happily renders a data:image/svg+xml source.
          const svg = await QRCode.toString(url, {
            type: "svg",
            margin: 1,
            width: 240,
            color: { dark: "#00ff41", light: "#050505" },
          });
          dataUrl = `data:image/svg+xml;base64,${window.btoa(unescape(encodeURIComponent(svg)))}`;
          console.warn("Argus connect-QR: PNG renderer unavailable, used SVG fallback.", canvasErr);
        }
        setConnectQr(dataUrl);
        if (addEntry) {
          const entry = toLive({
            id: newId(),
            label: `PHONE · ${code}`,
            kind: "qr",
            peerId: code,
            status: "idle",
            hasAudio: false,
          });
          setCams((prev) => [...prev, entry]);
          void linkCamera(entry.id, entry);
          notify(`Connect code ${code} ready — open the QR / link on a phone to go live.`);
        }
      } catch (e) {
        console.error("Argus connect-QR generation failed:", e);
        setConnectErr(
          `Could not build the connect QR code (${e instanceof Error ? e.message : "unknown error"}). The share link below still works.`,
        );
      }
    },
    [linkCamera, notify],
  );

  const copyConnectLink = useCallback(() => {
    if (!connectCode) return;
    const url = `${window.location.origin}/broadcast?code=${connectCode}`;
    void navigator.clipboard?.writeText(url).then(
      () => notify("Connect link copied to clipboard."),
      () => notify(`Link: ${url}`),
    );
  }, [connectCode, notify]);

  /* ---------------- add: manual / bulk ---------------- */
  const addManual = useCallback(() => {
    const payloads = parseBulkEntries(manualText);
    if (!payloads.length) {
      notify("Enter one camera per line (a media URL, or a room/peer code).");
      return;
    }
    const entries = payloads.map<LiveCam>((payload) =>
      toLive({
        id: newId(),
        label:
          payload.label ||
          (payload.url ? labelFromUrl(payload.url) : undefined) ||
          payload.peerId ||
          "CAMERA",
        kind: "manual",
        url: payload.url,
        peerId: payload.peerId,
        status: payload.url ? "live" : "idle",
        hasAudio: false,
      }),
    );
    setCams((prev) => [...prev, ...entries]);
    setManualText("");
    setShowAdd(false);
    notify(`Registered ${entries.length} camera${entries.length === 1 ? "" : "s"}.`);
  }, [manualText, notify]);

  /* ---------------- per-camera actions ---------------- */
  const connectCam = useCallback(
    async (id: string) => {
      const cam = camsRef.current.find((c) => c.id === id);
      if (!cam) return;
      setCams((prev) => prev.map((c) => (c.id === id ? { ...c, status: "connecting", error: undefined } : c)));
      try {
        const { stream, hasAudio, audioError } = await openCamera({ deviceId: cam.deviceId });
        setCams((prev) =>
          prev.map((c) => (c.id === id ? { ...c, stream, hasAudio, status: "live", error: audioError } : c)),
        );
        if (audioError) notify(`${cam.label}: connected without voice — ${audioError}`);
      } catch (error) {
        const message = describeMediaError(error);
        setCams((prev) => prev.map((c) => (c.id === id ? { ...c, status: "denied", error: message } : c)));
        notify(message);
      }
    },
    [notify],
  );

  /** Connect (local webcam) or arm the link (peer/room code). */
  const connectOrLink = useCallback(
    (id: string) => {
      const cam = camsRef.current.find((c) => c.id === id);
      if (!cam) return;
      if (cam.peerId) void linkCamera(id);
      else void connectCam(id);
    },
    [connectCam, linkCamera],
  );

  /** A recordable stream: the camera's own stream, else capture off its <video>. */
  const streamFor = useCallback((cam: LiveCam): MediaStream | null => {
    if (cam.stream && cam.stream.getVideoTracks().length) return cam.stream;
    const el = videoElsRef.current.get(cam.id);
    if (!el) return null;
    try {
      const capture = (el as HTMLVideoElement & { captureStream?: (fps?: number) => MediaStream }).captureStream?.(30);
      return capture && capture.getVideoTracks().length ? capture : null;
    } catch {
      return null; // cross-origin feed — browsers refuse to capture it
    }
  }, []);

  const toggleRecordCam = useCallback(
    async (id: string) => {
      const cam = camsRef.current.find((c) => c.id === id);
      if (!cam) return;

      if (cam.recording && cam.recHandle) {
        const clip = await cam.recHandle.stop();
        setCams((prev) =>
          prev.map((c) =>
            c.id === id ? { ...c, recording: false, recHandle: null, recStartedAt: null, clip: clip ?? c.clip } : c,
          ),
        );
        notify(
          clip
            ? `${cam.label}: saved ${mmss(clip.durationMs)}${clip.hasAudio ? " with voice" : " (no voice)"}`
            : `${cam.label}: recording produced no data.`,
        );
        return;
      }

      const source = streamFor(cam);
      if (!source) {
        notify(`${cam.label}: no recordable stream. Cross-origin or placeholder feeds cannot be captured.`);
        return;
      }

      const handle = await startCameraRecording({
        stream: source,
        label: cam.label,
        onError: (message) => notify(message),
      });
      if (!handle) return;
      setCams((prev) =>
        prev.map((c) => (c.id === id ? { ...c, recording: true, recHandle: handle, recStartedAt: Date.now() } : c)),
      );
    },
    [notify, streamFor],
  );

  /** Start / stop recording on every live camera at once. */
  const recordAllCameras = useCallback(async () => {
    if (camsRef.current.some((c) => c.recording)) {
      for (const c of camsRef.current) if (c.recording && c.recHandle) await toggleRecordCam(c.id);
      return;
    }
    let started = 0;
    for (const c of camsRef.current) {
      if (streamFor(c)) {
        await toggleRecordCam(c.id);
        started += 1;
      }
    }
    notify(started ? `Recording ${started} camera${started === 1 ? "" : "s"}…` : "No live cameras to record yet.");
  }, [notify, streamFor, toggleRecordCam]);

  const removeCam = useCallback((id: string) => {
    const cam = camsRef.current.find((c) => c.id === id);
    if (cam?.recHandle) void cam.recHandle.stop();
    cam?.stream?.getTracks().forEach((t) => t.stop());
    peerMapRef.current.get(id)?.destroy();
    peerMapRef.current.delete(id);
    videoElsRef.current.delete(id);
    tileElsRef.current.delete(id);
    tileRefsRef.current.delete(id);
    setCams((prev) => prev.filter((c) => c.id !== id));
    setPlayingId((current) => (current === id ? null : current));
    setPinnedId((current) => (current === id ? null : current));
  }, []);

  const toggleMuteCam = useCallback((id: string) => {
    setUnmuted((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const enterTileFullscreen = useCallback((id: string) => {
    const el = tileElsRef.current.get(id);
    if (el) void enterFullscreen(el);
  }, []);

  /* ---------------- playback (only the opened camera plays) ---------------- */
  useEffect(() => {
    if (!playingId) return;
    const cam = camsRef.current.find((c) => c.id === playingId);
    if (!cam?.clip) return;
    const url = URL.createObjectURL(cam.clip.blob);
    setPlayerUrl(url);
    return () => {
      URL.revokeObjectURL(url);
      setPlayerUrl(null);
    };
  }, [playingId]);

  /* ---------------- downloads ---------------- */
  const downloadClip = useCallback((id: string) => {
    const cam = camsRef.current.find((c) => c.id === id);
    if (!cam?.clip) return;
    triggerDownload(cam.clip.blob, cam.clip.name);
  }, []);

  const downloadAll = useCallback(async () => {
    const withClips = camsRef.current.filter((c) => c.clip);
    if (!withClips.length) {
      notify("No recordings yet — record at least one camera first.");
      return;
    }
    const entries: ZipEntry[] = [];
    for (const cam of withClips) {
      const clip = cam.clip as CameraRecording;
      entries.push({ name: clip.name, data: new Uint8Array(await clip.blob.arrayBuffer()) });
    }
    const zip = makeZip(uniqueNames(entries));
    triggerDownload(zip, `argus_all_cameras_${Date.now()}.zip`);
    notify(`Downloaded ${entries.length} recording${entries.length === 1 ? "" : "s"} as one ZIP.`);
  }, [notify]);

  /*
   * Stable per-tile handlers.
   *
   * These are passed down to every CameraTile. Handing each tile a fresh arrow
   * function on every render invalidated the tile's `onRegisterRefs` effect, so
   * with N tiles the grid tore down and re-registered N ref pairs (and React
   * re-attached N <video> + N HUD refs) on *every* parent render — including
   * the twice-a-second recording-timer tick. Passing the id through one stable
   * callback keeps the tiles quiet unless their own data actually changes.
   */
  const handleVideoRef = useCallback((id: string, el: HTMLVideoElement | null) => {
    if (el) videoElsRef.current.set(id, el);
    else videoElsRef.current.delete(id);
  }, []);

  const handlePanelRef = useCallback((id: string, el: HTMLElement | null) => {
    if (el) tileElsRef.current.set(id, el);
    else tileElsRef.current.delete(id);
  }, []);

  const handleRegisterRefs = useCallback((id: string, refs: TileRefs) => {
    tileRefsRef.current.set(id, refs);
  }, []);

  const handleUnregisterRefs = useCallback((id: string) => {
    tileRefsRef.current.delete(id);
  }, []);

  const handleRecord = useCallback((id: string) => void toggleRecordCam(id), [toggleRecordCam]);
  const handlePlay = useCallback((id: string) => setPlayingId(id), []);
  const handleDownload = useCallback((id: string) => downloadClip(id), [downloadClip]);
  const handleConnect = useCallback((id: string) => connectOrLink(id), [connectOrLink]);
  const handleRemove = useCallback((id: string) => removeCam(id), [removeCam]);
  const handleMute = useCallback((id: string) => toggleMuteCam(id), [toggleMuteCam]);
  const handleTileFullscreen = useCallback((id: string) => enterTileFullscreen(id), [enterTileFullscreen]);
  const handlePin = useCallback((id: string) => setPinnedId((p) => (p === id ? null : id)), []);
  const handleCycleTileSize = useCallback((id: string) => {
    setTileSize((prev) => {
      const cur = prev[id] ?? 1;
      const next = ((cur % 4) + 1) as 1 | 2 | 3 | 4;
      return { ...prev, [id]: next };
    });
  }, []);
  const handleMakeMain = useCallback(
    (cam: LiveCam) => {
      if (!onSwapMainStream) {
        console.warn("[CameraBay] MAIN swap unavailable — no onSwapMainStream wired");
        return;
      }
      onSwapMainStream(cam.stream);
      // Close the grid so the operator sees the main feed swap immediately.
      setShowGrid(false);
    },
    [onSwapMainStream],
  );

  /* ---------------- dialog open/close helpers ---------------- */
  // Generate a connect code exactly ONCE per dialog opening, not once per
  // render. Every pass used to append another camera tile and open another
  // PeerJS socket, so a few seconds with the dialog open was enough to exhaust
  // the browser's WebSocket pool and wedge the tab.
  const autoGenRef = useRef(false);
  useEffect(() => {
    if (!showAdd) {
      autoGenRef.current = false;
      return;
    }
    if (addTab === "webcam") void refreshDevices();
    if (addTab === "connect" && !autoGenRef.current) {
      autoGenRef.current = true;
      void genConnectCode(true);
    }
  }, [showAdd, addTab, refreshDevices, genConnectCode]);

  /* ---------------- shared vision engine for the grid ---------------- */
  // One ArgusEngine instance, fed round-robin to every live (non cross-origin)
  // tile while the grid is open and AI tracking is enabled. This paints the
  // same targeted lines & boxes from the main screen across every tile.
  useEffect(() => {
    if (!aiOn) {
      setAiBooting(false);
      tileRefsRef.current.forEach((r) => {
        r.targets.current = [];
        r.objects.current = [];
        r.faces.current = [];
      });
      return;
    }
    if (!showGrid) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;

    // The shared worker pipeline (a single ArgusEngine in a Web Worker) is
    // booted once by the command page. Here we only attach this grid's status
    // listener — so the "ARMING" badge reflects the real engine state — and
    // feed the worker one tile per tick. Inference is off the main thread, so
    // the grid no longer competes with the dashboard for the UI thread.
    argusWorker.init((s) => {
      setAiBooting(s.stage !== "ONLINE" && !s.error);
    });

    const loop = () => {
      if (!alive) return;
      // 240ms gap keeps the worker from being flooded and leaves the main
      // thread free; the worker coalesces per-camera frames so a slower client
      // still gets every tile tracked.
      timer = setTimeout(loop, 240);
      if (typeof document !== "undefined" && document.hidden) return;
      const live = camsRef.current.filter(
        (c) => (c.stream && c.stream.getVideoTracks().length) || c.url,
      );
      if (!live.length) return;
      // Favour the camera the operator has chosen (pinned) so its face /
      // clothing / mood HUD stays live — but ALTERNATE with the round-robin
      // instead of monopolising every tick. The previous version served the
      // pinned camera on *every* tick and never advanced the schedule, so
      // every other tile was starved and showed no tracking boxes at all.
      // Now: pinned gets every other tick (~480ms), the rest are served in
      // turn, so all tiles track.
      const pinnedLive =
        pinnedId && (camSettingsRef.current[pinnedId]?.tracking ?? true)
          ? live.find((c) => c.id === pinnedId)
          : null;
      let cam: LiveCam;
      if (pinnedLive && live.length > 1) {
        pinTickRef.current += 1;
        if (pinTickRef.current % 2 === 1) {
          cam = pinnedLive; // this tick: the chosen camera
        } else {
          cam = live[schedIndexRef.current % live.length];
          schedIndexRef.current += 1;
        }
      } else {
        cam = pinnedLive ?? live[schedIndexRef.current % live.length];
        schedIndexRef.current += 1;
      }
      // Per-camera tracking toggle (Request D #3): a camera the operator has
      // switched off is skipped entirely by the inference loop.
      if (!(camSettingsRef.current[cam.id]?.tracking ?? true)) return;
      const video = videoElsRef.current.get(cam.id);
      const refs = tileRefsRef.current.get(cam.id);
      if (!video || !refs || video.readyState < 2) return;
      // Cross-origin media URLs taint the canvas and can't be analysed.
      if (cam.url) return;
      // Per-camera distance / angle calibration (Request D #3). Falls back to
      // the shared TILE_CAL when the operator hasn't tuned this camera.
      const cs = camSettingsRef.current[cam.id];
      const cal: Calibration = cs
        ? { ...TILE_CAL, cameraHeightM: cs.distanceM, tiltDeg: cs.angleDeg }
        : TILE_CAL;
      // Enqueue this tile with the worker. Results arrive async via the
      // callback, which writes straight into the tile's refs so the HUD keeps
      // drawing — the loop itself never blocks on the 100-300ms inference.
      argusWorker.step(
        cam.id,
        video,
        cal,
        performance.now(),
        { faceEnabled: true },
        (cid, frame) => {
          if (!frame) return;
          const r = tileRefsRef.current.get(cid);
          if (r) {
            r.targets.current = frame.targets;
            r.objects.current = frame.objects;
            r.faces.current = frame.faces ?? [];
          }
        },
      );
    };
    void loop();

    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [showGrid, aiOn, pinnedId]);

  const recordedCount = cams.filter((c) => c.clip).length;
  const connectUrl = connectCode ? `${typeof window !== "undefined" ? window.location.origin : ""}/broadcast?room=${connectCode}` : "";

  return (
    <>
      {/* ---- control-rail buttons ---- */}
      <button
        className={`btn ${fsOn ? "btn-active" : ""}`}
        onClick={() => void onToggleFs()}
        title="True browser fullscreen (works in a tab and in the installed app window)"
      >
        ⛶ FULL SCREEN
      </button>

      <button className="btn btn-cyan" onClick={() => setShowAdd(true)} title="Connect a phone or register cameras">
        ＋ ADD CAMERAS
      </button>

      <button
        className={`btn ${showGrid ? "btn-active" : ""}`}
        onClick={() => setShowGrid((v) => !v)}
        title="Show every registered camera in one grid"
      >
        ▦ ALL CAMERAS ({cams.length})
      </button>

      <button
        className={`btn ${anyRecording ? "btn-red" : "btn-amber"}`}
        onClick={() => void recordAllCameras()}
        title="Start / stop recording on every live camera at once"
      >
        {anyRecording ? `■ STOP ALL REC (${cams.filter((c) => c.recording).length})` : "⛶ RECORD ALL CAMERAS"}
      </button>

      {notice && (
        <span className="w-full text-[9px] tracking-[0.14em] text-[#ffb300]" role="status">
          {notice}
        </span>
      )}

      {/* ---- ADD CAMERAS dialog ---- */}
      {showAdd && (
        <div className="fixed inset-0 z-[300] flex items-center justify-center bg-black/85 p-4">
          <div className="panel w-full max-w-2xl p-3">
            <div className="mb-3 flex items-center justify-between">
              <span className="panel-title">＋ ADD CAMERAS</span>
              <button className="btn" onClick={() => setShowAdd(false)}>
                ✕ CLOSE
              </button>
            </div>

            <div className="mb-3 flex gap-1.5">
              {(["connect", "webcam", "manual"] as AddTab[]).map((tab) => (
                <button
                  key={tab}
                  className={`btn ${addTab === tab ? "btn-active" : ""}`}
                  onClick={() => setAddTab(tab)}
                >
                  {tab === "connect" ? "📱 CONNECT PHONE" : tab === "webcam" ? "📷 PC / WEBCAM" : "⌨ MANUAL / URL"}
                </button>
              ))}
            </div>

            {addTab === "connect" && (
              <div className="space-y-2">
                <p className="text-[10px] leading-relaxed text-[#00ff41]/70">
                  Scan this QR with a smartphone (or open the link in any browser) to stream that device&apos;s camera +
                  mic into the dashboard as a live camera tile. No app install — it opens the in-browser broadcaster.
                </p>
                {connectErr && <p className="text-[10px] text-[#ff2d55]">{connectErr}</p>}
                <div className="mx-auto w-full max-w-[260px] border border-[#00ff41]/30 bg-[#050505] p-2">
                  {connectQr ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={connectQr} alt="Connect QR code" className="w-full" />
                  ) : (
                    <div className="flex h-[240px] items-center justify-center text-[10px] text-[#00ff41]/50">
                      GENERATING…
                    </div>
                  )}
                </div>
                <div className="text-center text-[10px] text-[#00ff41]/70">
                  ROOM CODE: <span className="font-mono text-[#00ff41]">{connectCode}</span>
                </div>
                <div className="flex items-center gap-1">
                  <input
                    readOnly
                    value={connectUrl}
                    onFocus={(e) => e.currentTarget.select()}
                    className="flex-1 truncate border border-[#00ff41]/30 bg-black/70 p-1.5 font-mono text-[10px] text-[#00ff41] outline-none"
                  />
                  <button className="btn" onClick={copyConnectLink} disabled={!connectCode}>
                    COPY
                  </button>
                </div>
                <div className="flex gap-1.5">
                  <button className="btn btn-cyan" onClick={() => void genConnectCode(true)}>
                    ⟳ NEW CODE
                  </button>
                </div>
                <p className="text-[9px] text-[#00ff41]/45">
                  A tile appears as “AWAITING LINK” and goes live the moment the phone connects.
                </p>
              </div>
            )}

            {addTab === "webcam" && (
              <div className="space-y-2">
                <p className="text-[10px] leading-relaxed text-[#00ff41]/70">
                  Built-in and USB cameras detected on this machine. Add one, or add every detected camera at once.
                </p>
                {deviceErr && <p className="text-[10px] text-[#ffb300]">{deviceErr}</p>}
                <div className="max-h-56 space-y-1 overflow-y-auto">
                  {devices.length === 0 && (
                    <p className="text-[10px] text-[#00ff41]/50">No cameras detected. Connect one and press REFRESH.</p>
                  )}
                  {devices.map((device, index) => (
                    <div key={device.deviceId || index} className="flex items-center gap-2">
                      <span className="flex-1 truncate text-[10px] text-[#00ff41]/80">
                        {device.label || `Camera ${index + 1}`}
                      </span>
                      <button
                        className="btn"
                        onClick={() => void addWebcam(device.deviceId, device.label || undefined)}
                      >
                        ADD
                      </button>
                    </div>
                  ))}
                </div>
                <div className="flex gap-1.5">
                  <button className="btn btn-cyan" onClick={() => void addAllDetected()}>
                    ＋ ADD ALL DETECTED
                  </button>
                  <button className="btn" onClick={() => void refreshDevices()}>
                    ⟳ REFRESH
                  </button>
                  <button
                    className="btn"
                    onClick={() => void addWebcam(undefined, "DEFAULT CAMERA")}
                    title="Open the browser's default camera"
                  >
                    📷 DEFAULT
                  </button>
                </div>
              </div>
            )}

            {addTab === "manual" && (
              <div className="space-y-2">
                <p className="text-[10px] leading-relaxed text-[#00ff41]/70">
                  One camera per line — paste a media URL (mp4/webm) or a room/peer code. Each becomes a tile that
                  plays or awaits a link.
                </p>
                <textarea
                  value={manualText}
                  onChange={(event) => setManualText(event.target.value)}
                  rows={8}
                  placeholder={"https://example.com/stream.mp4\nAB12CD"}
                  className="w-full border border-[#00ff41]/30 bg-black/70 p-2 font-mono text-[11px] text-[#00ff41] outline-none placeholder:text-[#00ff41]/30"
                />
                <div className="flex gap-1.5">
                  <button className="btn btn-cyan" onClick={addManual}>
                    ＋ ADD LINE{manualText.trim().split(/\r?\n/).filter(Boolean).length === 1 ? "" : "S"}
                  </button>
                  <button className="btn" onClick={() => setManualText("")}>
                    CLEAR
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ---- ALL CAMERAS grid ---- */}
      {showGrid && (
        <div className="fixed inset-0 z-[290] flex flex-col bg-black/95 p-3">
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <span className="panel-title">▦ ALL CAMERAS — {cams.length} REGISTERED</span>
            <span className="text-[9px] tracking-[0.14em] text-[#00ff41]/45">
              {recordedCount} RECORDING{recordedCount === 1 ? "" : "S"} READY
            </span>
            <span className="ml-auto flex gap-1.5">
              <button
                className={`btn ${aiOn ? "btn-active" : ""}`}
                onClick={() => setAiOn((v) => !v)}
                title="Draw the Argus tracking HUD (targeted lines & boxes) on every tile"
              >
                {!aiOn ? "◎ AI TRACK OFF" : aiBooting ? "◎ AI ARMING…" : "◎ AI TRACK ON"}
              </button>
              <button className="btn btn-amber" onClick={() => void downloadAll()}>
                ⤓ ZIP ALL
              </button>
              <button
                className={`btn ${showRoster ? "btn-active" : "btn-cyan"}`}
                onClick={() => setShowRoster((v) => !v)}
                title="Show every connected camera and its link details"
              >
                ⓘ CONNECTED ({cams.filter((c) => c.stream && c.stream.getVideoTracks().length).length})
              </button>
              <button className="btn btn-cyan" onClick={() => setShowAdd(true)}>
                ＋ ADD CAMERAS
              </button>
              <button
                className="btn"
                onClick={() => setMultiFsOpen(true)}
                title="Open a draggable multi-camera fullscreen — every camera in its own resizable column, drag the dividers or use the arrow keys"
              >
                ⛶ ALL CAM FULL SCREEN
              </button>
              <button className="btn" onClick={() => setShowGrid(false)}>
                ✕ CLOSE
              </button>
            </span>
          </div>

          {/* ---- CONNECTED CAMERAS roster — every registered camera + link ---- */}
          {showRoster && (
            <div className="absolute right-3 top-14 z-[295] max-h-[74vh] w-[min(360px,92vw)] overflow-y-auto border border-[#00ff41]/40 bg-black/95 p-2 text-[#00ff41] shadow-[0_0_30px_rgba(0,255,65,0.18)]">
              <div className="mb-1.5 flex items-center justify-between">
                <span className="text-[10px] tracking-[0.2em] text-cyan-300">
                  ⓘ CONNECTED CAMERAS ({cams.length})
                </span>
                <button className="btn !px-1.5 !py-0.5 !text-[8px]" onClick={() => setShowRoster(false)}>
                  ✕
                </button>
              </div>
              {cams.length === 0 ? (
                <p className="text-[9px] text-[#00ff41]/50">No cameras registered.</p>
              ) : (
                <div className="flex flex-col gap-1">
                  {cams.map((c, i) => {
                    const vt = c.stream?.getVideoTracks()[0];
                    const live = Boolean(vt);
                    const st = vt?.getSettings?.();
                    const res = st?.width && st?.height ? `${st.width}×${st.height}` : c.url ? "URL FEED" : "—";
                    return (
                      <div key={c.id} className="border border-[#00ff41]/20 p-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-[10px]">
                            {i + 1}. {c.label}
                          </span>
                          <span
                            className={`shrink-0 text-[8px] tracking-[0.12em] ${
                              live ? "text-[#00ff41]" : "text-[#00ff41]/45"
                            }`}
                          >
                            {live ? "● LIVE" : c.status.toUpperCase()}
                          </span>
                        </div>
                        <div className="mt-0.5 grid grid-cols-2 gap-x-2 gap-y-0.5 text-[8px] text-[#00ff41]/60">
                          <span>ID {c.id.slice(-6)}</span>
                          <span>KIND {c.kind.toUpperCase()}</span>
                          <span>RES {res}</span>
                          <span>AUDIO {c.hasAudio ? "YES" : "NO"}</span>
                          {c.peerId && <span>CODE {c.peerId}</span>}
                          <span>TRACK {(camSettings[c.id]?.tracking ?? true) ? "ON" : "OFF"}</span>
                          <span>{c.recording ? "● RECORDING" : "IDLE"}</span>
                          {c.clip && <span className="text-cyan-300">CLIP READY</span>}
                        </div>
                        {c.error && <div className="mt-0.5 truncate text-[8px] text-[#ff2d55]">{c.error}</div>}
                      </div>
                    );
                  })}
                </div>
              )}
              <p className="mt-1.5 text-[8px] leading-relaxed tracking-[0.08em] text-[#00ff41]/40">
                Hover any camera window for a list of its commands.
              </p>
            </div>
          )}

          {cams.length === 0 ? (
            <div className="flex flex-1 items-center justify-center text-[11px] text-[#00ff41]/50">
              No cameras registered yet — use “＋ ADD CAMERAS”.
            </div>
          ) : (
            <div className="grid flex-1 grid-cols-2 content-start gap-2 overflow-y-auto pr-1 md:grid-cols-3 lg:grid-cols-4 auto-rows-min">
              {cams.map((cam) => {
                const size = tileSize[cam.id] ?? 1;
                const span = sizeToColSpan(size);
                return (
                <CameraTile
                  key={cam.id}
                  cam={cam}
                  now={now}
                  audioMuted={!unmuted.has(cam.id)}
                  paused={playingId !== null}
                  pinned={pinnedId === cam.id}
                  isRecordingAny={anyRecording}
                  onVideoRef={handleVideoRef}
                  onPanelRef={handlePanelRef}
                  onRegisterRefs={handleRegisterRefs}
                  onUnregisterRefs={handleUnregisterRefs}
                  onRecord={handleRecord}
                  onPlay={handlePlay}
                  onDownload={handleDownload}
                  onConnect={handleConnect}
                  onRemove={handleRemove}
                  onToggleMute={handleMute}
                  onTileFullscreen={handleTileFullscreen}
                  onTogglePin={handlePin}
                  onMakeMain={() => handleMakeMain(cam)}
                  onCycleSize={() => handleCycleTileSize(cam.id)}
                  tileSizeLabel={sizeLabel(size)}
                  sizeColSpan={span}
                  camSetting={camSettings[cam.id] ?? DEFAULT_CAM_SETTING}
                  camSettingsOpen={camSettingsId === cam.id}
                  onCameraSettings={() => setCamSettingsId((cur) => (cur === cam.id ? null : cam.id))}
                  onUpdateCamSetting={(patch) =>
                    setCamSettings((p) => ({
                      ...p,
                      [cam.id]: { ...(p[cam.id] ?? DEFAULT_CAM_SETTING), ...patch },
                    }))
                  }
                />
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ---- per-camera playback ---- */}
      {playingId && (
        <div className="fixed inset-0 z-[310] flex items-center justify-center bg-black/92 p-4">
          <div className="panel w-full max-w-4xl p-3">
            <div className="mb-2 flex items-center justify-between">
              <span className="panel-title">
                ▶ PLAYBACK :: {camsRef.current.find((c) => c.id === playingId)?.label ?? ""}
              </span>
              <button className="btn" onClick={() => setPlayingId(null)}>
                ✕ CLOSE
              </button>
            </div>
            {playerUrl ? (
              <video src={playerUrl} controls autoPlay className="w-full bg-black" />
            ) : (
              <p className="p-6 text-center text-[11px] text-[#00ff41]/50">No recording available for this camera.</p>
            )}
            <p className="mt-2 text-[9px] tracking-[0.14em] text-[#00ff41]/45">
              ONLY THIS CAMERA PLAYS — all other tiles are muted and paused.
            </p>
          </div>
        </div>
      )}

      {/* ---- multi-camera fullscreen wall ---- */}
      {multiFsOpen && cams.length > 0 && (
        <MultiCamFullscreen
          cams={cams.map<MultiCam>((c) => ({
            id: c.id,
            label: c.label,
            stream: c.stream,
            url: c.url ?? null,
            status: c.status,
            hasAudio: c.hasAudio,
            muted: !unmuted.has(c.id),
          }))}
          initialCamId={pinnedId}
          onClose={() => setMultiFsOpen(false)}
          onToggleMute={(id) => toggleMuteCam(id)}
        />
      )}
    </>
  );
}

/* ------------------------------------------------------------------ */

function CameraTile({
  cam,
  now,
  audioMuted,
  paused,
  pinned,
  isRecordingAny,
  onVideoRef,
  onPanelRef,
  onRegisterRefs,
  onUnregisterRefs,
  onRecord,
  onPlay,
  onDownload,
  onConnect,
  onRemove,
  onToggleMute,
  onTileFullscreen,
  onTogglePin,
  onMakeMain,
  onCycleSize,
  tileSizeLabel,
  sizeColSpan,
  camSetting,
  camSettingsOpen,
  onCameraSettings,
  onUpdateCamSetting,
}: {
  cam: LiveCam;
  now: number;
  audioMuted: boolean;
  paused: boolean;
  pinned: boolean;
  isRecordingAny: boolean;
  onVideoRef: (id: string, el: HTMLVideoElement | null) => void;
  onPanelRef: (id: string, el: HTMLElement | null) => void;
  onRegisterRefs: (id: string, refs: TileRefs) => void;
  onUnregisterRefs: (id: string) => void;
  onRecord: (id: string) => void;
  onPlay: (id: string) => void;
  onDownload: (id: string) => void;
  onConnect: (id: string) => void;
  onRemove: (id: string) => void;
  onToggleMute: (id: string) => void;
  onTileFullscreen: (id: string) => void;
  onTogglePin: (id: string) => void;
  /** Swap the main page's live feed to this camera. */
  onMakeMain: () => void;
  /** Cycle this tile's window size (1× / 2× / 3× / FULL). */
  onCycleSize: () => void;
  tileSizeLabel: string;
  sizeColSpan: string;
  /** Per-camera tuning (Request D #3): this tile's current settings. */
  camSetting: CamSetting;
  /** Whether this tile's per-camera settings popover is open. */
  camSettingsOpen: boolean;
  /** Toggle this tile's per-camera settings popover. */
  onCameraSettings: () => void;
  /** Patch this camera's settings (tracking / flip / night / distance / angle). */
  onUpdateCamSetting: (patch: Partial<CamSetting>) => void;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const overlayRef = useRef<HTMLCanvasElement | null>(null);
  const targetsRef = useRef<TargetSnapshot[]>([]);
  const objectsRef = useRef<ObjectBox[]>([]);
  const facesRef = useRef<FaceInfo[]>([]);
  const [hovered, setHovered] = useState<TargetSnapshot | null>(null);
  const id = cam.id;

  useEffect(() => {
    onRegisterRefs(id, { targets: targetsRef, objects: objectsRef, faces: facesRef });
    return () => onUnregisterRefs(id);
  }, [id, onRegisterRefs, onUnregisterRefs]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    if (cam.stream) {
      if (video.srcObject !== cam.stream) video.srcObject = cam.stream;
    } else if (cam.url) {
      video.srcObject = null;
      if (video.getAttribute("src") !== cam.url) video.setAttribute("src", cam.url);
    } else {
      video.srcObject = null;
      video.removeAttribute("src");
    }
    video.muted = audioMuted;
    video.volume = 1;
    void video.play().catch(() => undefined);

    // Playback isolation: pause live previews while a recording is open.
    if (paused) video.pause();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cam.stream, cam.url, audioMuted, paused]);

  const statusColor =
    cam.status === "live"
      ? "text-[#00ff41]"
      : cam.status === "denied" || cam.status === "error"
        ? "text-[#ff2d55]"
        : "text-[#00ff41]/50";

  return (
    <div
      ref={(el) => onPanelRef(id, el)}
      className={`argus-tile panel group relative flex flex-col ${sizeColSpan} ${hovered || pinned ? "overflow-visible" : "overflow-hidden"}`}
    >
      <div
        className="tile-video relative aspect-video w-full cursor-pointer bg-black"
        onClick={() => onTogglePin(id)}
      >
        <video
          ref={(el) => {
            videoRef.current = el;
            onVideoRef(id, el);
          }}
          className="h-full w-full object-cover"
          muted={audioMuted}
          playsInline
          autoPlay
          style={{
            transform: camSetting.flip ? "scaleX(-1)" : undefined,
            filter: camSetting.night
              ? "grayscale(1) brightness(1.35) sepia(1) hue-rotate(55deg) saturate(3)"
              : undefined,
          }}
        />
        <HudOverlay
          canvasRef={overlayRef}
          videoRef={videoRef}
          targetsRef={targetsRef}
          objectsRef={objectsRef}
          facesRef={facesRef}
          showTrails
          showFaces
          showObjects
          fps={20}
          onHover={setHovered}
        />
        {/* Hover detail card — mirrors the main feed's ProfileCard so the
            focused camera shows full face / mood / clothing / dress analytics. */}
        {hovered && <ProfileCard target={hovered} />}

        {cam.recording && (
          <div className="absolute left-1.5 top-1.5 z-[8] flex items-center gap-1 bg-black/60 px-1.5 py-0.5">
            <span className="text-[9px] font-bold text-[#ff2d55]">● REC</span>
            <span className="font-mono text-[10px] text-[#ff2d55]">
              {mmss(cam.recStartedAt ? now - cam.recStartedAt : 0)}
            </span>
          </div>
        )}
        {!cam.stream && !cam.url && (
          <div className="absolute inset-0 z-[6] flex items-center justify-center text-[9px] tracking-[0.16em] text-[#00ff41]/40">
            {cam.peerId ? `AWAITING LINK · ${cam.peerId}` : "NO SIGNAL"}
          </div>
        )}
        {cam.hasAudio && (
          <span className="absolute right-1.5 top-1.5 z-[8] bg-black/60 px-1 text-[9px] text-[#00ff41]" title="Voice available">
            🎙 VOICE
          </span>
        )}

        {/* Hover command help — a compact list of what this window's controls
            do, so moving the cursor over any camera explains its commands. */}
        <div className="pointer-events-none absolute inset-x-0 top-0 z-[6] bg-gradient-to-b from-black/90 via-black/65 to-transparent p-1.5 opacity-0 transition-opacity duration-150 group-hover:opacity-100">
          <div className="text-[8px] leading-[1.55] tracking-[0.08em] text-[#00ff41]/85">
            <div className="text-cyan-300">COMMANDS — {cam.label}</div>
            <div>▶ MAIN send to main feed · ▣ SIZE cycle 1×→FULL</div>
            <div>● REC record · ▶ PLAY replay · ⤓ download · 🔊 MUTE</div>
            <div>⛶ CAM FULL SCREEN · ⚙ CAMERA settings · ⟳ reconnect · ✕ REMOVE</div>
          </div>
        </div>

        {/* hover / tap controls */}
        <div
          className={`absolute inset-x-0 bottom-0 z-[7] flex flex-col gap-1 bg-gradient-to-t from-black/85 to-transparent p-1.5 transition-opacity duration-150 ${
            pinned ? "opacity-100" : "opacity-0 group-hover:opacity-100"
          }`}
        >
          <div className="flex flex-wrap gap-1">
            <button
              className={`btn flex-1 !px-2 !py-1 !text-[9px] ${audioMuted ? "" : "btn-active"}`}
              onClick={(e) => {
                e.stopPropagation();
                onToggleMute(id);
              }}
              title={audioMuted ? "Unmute this camera's audio" : "Mute this camera's audio"}
            >
              {audioMuted ? "🔇 UNMUTE" : "🔊 MUTE"}
            </button>
            <button
              className={`btn ${cam.recording ? "btn-red" : ""} flex-1 !px-2 !py-1 !text-[9px]`}
              onClick={(e) => {
                e.stopPropagation();
                onRecord(id);
              }}
            >
              {cam.recording ? "■ STOP" : "● REC"}
            </button>
            <button
              className="btn btn-cyan !px-2 !py-1 !text-[9px]"
              onClick={(e) => {
                e.stopPropagation();
                onTileFullscreen(id);
              }}
              title="Show just this camera full-screen"
            >
              ⛶ CAM FULL SCREEN
            </button>
          </div>
          <div className="flex flex-wrap gap-1">
            <button
              className="btn btn-amber !px-2 !py-1 !text-[9px] font-bold tracking-[0.14em]"
              onClick={(e) => {
                e.stopPropagation();
                onMakeMain();
              }}
              disabled={!cam.stream}
              title="Connect this camera as the main live feed on the command page"
            >
              ▶ MAIN
            </button>
            <button
              className="btn btn-cyan !px-2 !py-1 !text-[9px]"
              onClick={(e) => {
                e.stopPropagation();
                onPlay(id);
              }}
              disabled={!cam.clip}
            >
              ▶ PLAY
            </button>
            <button
              className="btn !px-2 !py-1 !text-[9px]"
              onClick={(e) => {
                e.stopPropagation();
                onDownload(id);
              }}
              disabled={!cam.clip}
              title="Download this camera's recording"
            >
              ⤓
            </button>
            {!cam.stream && (cam.kind === "webcam" || cam.peerId) && (
              <button
                className="btn !px-2 !py-1 !text-[9px]"
                onClick={(e) => {
                  e.stopPropagation();
                  onConnect(id);
                }}
                title={cam.peerId ? `Arm link for code ${cam.peerId}` : "Reconnect this camera"}
              >
                ⟳
              </button>
            )}
            <button
              className="btn btn-red !px-2 !py-1 !text-[9px]"
              onClick={(e) => {
                e.stopPropagation();
                onRemove(id);
              }}
              title="Remove camera"
            >
              ✕
            </button>
            {/* Window size — sits to the RIGHT of the close (✕) button, as
                requested. Cycles 1× / 2× / 3× / FULL so the operator can resize
                individual tiles without leaving the grid. */}
            <button
              className="btn btn-cyan !px-2 !py-1 !text-[9px]"
              onClick={(e) => {
                e.stopPropagation();
                onCycleSize();
              }}
              title="Cycle this tile's window size (1× / 2× / 3× / FULL row)"
            >
              ▣ {tileSizeLabel}
            </button>
            {/* Per-camera settings (Request D #3): the new last control. Each
                camera's settings are independent of every other tile. */}
            <button
              className={`btn !px-2 !py-1 !text-[9px] ${camSettingsOpen ? "btn-active" : "btn-amber"}`}
              onClick={(e) => {
                e.stopPropagation();
                onCameraSettings();
              }}
              title="Open this camera's individual settings (tracking, mirror, night vision, distance, angle)"
            >
              ⚙ CAMERA
            </button>
          </div>
        </div>

        {/* Per-camera settings popover (Request D #3) — appears above the
            control row while this tile is hovered/pinned. */}
        {camSettingsOpen && (
          <div
            className="absolute inset-x-1 bottom-10 z-[8] panel border border-[#00ff41]/40 bg-black/95 p-2 text-[#00ff41]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-1 flex items-center justify-between gap-2">
              <span className="truncate text-[9px] tracking-[0.14em]">⚙ CAMERA :: {cam.label}</span>
              <button className="btn !px-1.5 !py-0.5 !text-[8px]" onClick={onCameraSettings}>✕</button>
            </div>
            <div className="flex flex-wrap gap-1">
              <button
                className={`btn !px-2 !py-0.5 !text-[8px] ${camSetting.tracking ? "btn-active" : ""}`}
                onClick={() => onUpdateCamSetting({ tracking: !camSetting.tracking })}
              >
                {camSetting.tracking ? "● TRACK ON" : "○ TRACK OFF"}
              </button>
              <button
                className={`btn !px-2 !py-0.5 !text-[8px] ${camSetting.flip ? "btn-active" : ""}`}
                onClick={() => onUpdateCamSetting({ flip: !camSetting.flip })}
              >
                {camSetting.flip ? "⇋ MIRROR ON" : "⇋ MIRROR OFF"}
              </button>
              <button
                className={`btn !px-2 !py-0.5 !text-[8px] ${camSetting.night ? "btn-active" : ""}`}
                onClick={() => onUpdateCamSetting({ night: !camSetting.night })}
              >
                {camSetting.night ? "🌙 NIGHT ON" : "🌙 NIGHT OFF"}
              </button>
            </div>
            <label className="mt-1 flex items-center gap-2 text-[8px] tracking-[0.12em]">
              <span className="w-16 shrink-0">DIST {camSetting.distanceM}m</span>
              <input
                type="range"
                min={5}
                max={80}
                step={1}
                value={camSetting.distanceM}
                onChange={(e) => onUpdateCamSetting({ distanceM: Number(e.target.value) })}
                className="flex-1 accent-[#00ff41]"
              />
            </label>
            <label className="mt-1 flex items-center gap-2 text-[8px] tracking-[0.12em]">
              <span className="w-16 shrink-0">ANGLE {camSetting.angleDeg}°</span>
              <input
                type="range"
                min={0}
                max={60}
                step={1}
                value={camSetting.angleDeg}
                onChange={(e) => onUpdateCamSetting({ angleDeg: Number(e.target.value) })}
                className="flex-1 accent-[#00ff41]"
              />
            </label>
          </div>
        )}
      </div>

      <div className="tile-foot flex flex-col gap-1 p-1.5">
        <span className="truncate text-[10px] text-[#00ff41]/90" title={cam.label}>
          {cam.label}
        </span>
        <span className={`text-[8px] tracking-[0.14em] ${statusColor}`} title={cam.error}>
          {cam.error ? cam.error.slice(0, 40) : cam.status.toUpperCase()}
        </span>
        {isRecordingAny && cam.recording && (
          <span className="text-[8px] tracking-[0.14em] text-[#ff2d55]">● REC {mmss(cam.recStartedAt ? now - cam.recStartedAt : 0)}</span>
        )}
      </div>
    </div>
  );
}
