/**
 * Multi-camera registry for the Argus command deck.
 *
 * Browser APIs only (getUserMedia / MediaRecorder / Fullscreen) so the app
 * stays a static site deployable to Netlify or Vercel — no server, no
 * signalling backend of our own.
 *
 * A "camera" is a logical source. It can be:
 *   - webcam : a local video input (built-in or USB), opened with getUserMedia
 *   - qr     : registered by scanning a QR code with the PC camera (jsQR)
 *   - manual : typed in by hand (a media URL, a peer/room code, or just a name)
 *
 * There is deliberately NO cap on the number of registered cameras: the grid
 * handles 10+ by scrolling.
 */

export type CameraKind = "webcam" | "qr" | "manual";

export type CameraStatus = "idle" | "connecting" | "live" | "denied" | "error";

export type CameraEntry = {
  id: string;
  label: string;
  kind: CameraKind;
  /** For webcams: the deviceId from enumerateDevices(). */
  deviceId?: string;
  /** For URL cameras: an http(s) media URL played directly by a <video>. */
  url?: string;
  /** For QR/room codes: a PeerJS-style id to link later. */
  peerId?: string;
  status: CameraStatus;
  error?: string;
  hasAudio: boolean;
};

export const CAMERA_STORE_KEY = "argus.cameras.v1";

let seq = 0;
export function newId(): string {
  seq += 1;
  return `cam_${Date.now().toString(36)}_${seq.toString(36)}`;
}

/** Human-readable, actionable message for every way getUserMedia can fail. */
export function describeMediaError(error: unknown): string {
  const name = (error as { name?: string } | null)?.name ?? "";
  const message = (error as { message?: string } | null)?.message ?? "";

  switch (name) {
    case "NotAllowedError":
    case "PermissionDeniedError":
      return "Permission denied. Allow camera/microphone for this site via the icon in the address bar, then retry.";
    case "NotFoundError":
    case "DevicesNotFoundError":
      return "No camera or microphone was found on this device.";
    case "NotReadableError":
    case "TrackStartError":
      return "The camera is already in use by another application, or the hardware could not be started.";
    case "OverconstrainedError":
      return "This camera does not support the requested resolution or settings.";
    case "SecurityError":
      return "Camera blocked by the browser — the page must be served over HTTPS or localhost.";
    case "AbortError":
      return "Camera start was interrupted. Please try again.";
    case "TypeError":
      return "Camera API unavailable — this browser or context does not expose getUserMedia.";
    default:
      return message ? `Camera error: ${message}` : "Camera could not be started.";
  }
}

/**
 * List available video inputs.
 *
 * Device labels are only populated once permission has been granted, so we
 * briefly open (and immediately close) a stream to unlock them. Failure is
 * non-fatal: we still return the device list, just without labels.
 */
export async function listVideoInputs(): Promise<MediaDeviceInfo[]> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.enumerateDevices) return [];
  try {
    const probe = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
    probe.getTracks().forEach((t) => t.stop());
  } catch {
    /* labels stay blank — acceptable */
  }
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter((d) => d.kind === "videoinput");
  } catch {
    return [];
  }
}

export type OpenCameraResult = {
  stream: MediaStream;
  hasAudio: boolean;
  /** Set when video succeeded but the microphone was unavailable/denied. */
  audioError?: string;
};

/**
 * Open a local camera, degrading gracefully: if the microphone is denied or
 * missing we still return the video stream (voice simply won't be recorded)
 * rather than failing the whole camera.
 */
export async function openCamera(opts: { deviceId?: string; wantAudio?: boolean } = {}): Promise<OpenCameraResult> {
  const { deviceId, wantAudio = true } = opts;
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
    throw new Error("getUserMedia is unavailable in this browser/context.");
  }

  const video: MediaTrackConstraints = { width: { ideal: 1280 }, height: { ideal: 720 } };
  if (deviceId) video.deviceId = { exact: deviceId };

  let audioFailure: string | undefined;

  if (wantAudio) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video, audio: true });
      return { stream, hasAudio: stream.getAudioTracks().length > 0 };
    } catch (error) {
      audioFailure = describeMediaError(error);
      // Fall through and try video-only before giving up.
    }
  }

  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video, audio: false });
    return { stream, hasAudio: false, audioError: audioFailure };
  } catch (error) {
    // Video itself failed — surface the most informative error we have.
    throw error instanceof Error ? error : new Error(describeMediaError(error));
  }
}

export type CameraPayload = {
  label?: string;
  url?: string;
  peerId?: string;
};

/**
 * Interpret a QR code or a manually typed value.
 *
 * Accepts:
 *   https://host/stream.mp4?name=Lobby   -> URL camera
 *   argus://camera?url=...&name=...      -> URL camera
 *   ABC123 (4-24 alphanumerics)          -> peer/room code to link later
 *   anything else                        -> plain label (placeholder camera)
 */
export function parseCameraPayload(raw: string): CameraPayload {
  const value = raw.trim();
  if (!value) return {};

  try {
    const url = new URL(value);
    if (url.protocol === "argus:") {
      return {
        url: url.searchParams.get("url") ?? undefined,
        peerId: url.searchParams.get("peer") ?? undefined,
        label: url.searchParams.get("name") ?? undefined,
      };
    }
    if (url.protocol === "http:" || url.protocol === "https:") {
      return { url: value, label: url.searchParams.get("name") ?? undefined };
    }
  } catch {
    /* not a URL — fall through */
  }

  if (/^[A-Z0-9]{4,24}$/i.test(value)) return { peerId: value.toUpperCase() };
  return { label: value };
}

/** Split a multi-line paste into one camera per non-empty line (bulk add). */
export function parseBulkEntries(text: string): CameraPayload[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map(parseCameraPayload);
}

/** Short display label for a URL so tiles don't overflow. */
export function labelFromUrl(url: string): string {
  try {
    const u = new URL(url);
    const last = u.pathname.split("/").filter(Boolean).pop();
    return (last || u.hostname).slice(0, 28);
  } catch {
    return url.slice(0, 28);
  }
}

function isCameraEntry(value: unknown): value is CameraEntry {
  const v = value as Partial<CameraEntry> | null;
  return !!v && typeof v.id === "string" && typeof v.label === "string";
}

/**
 * Safety ceiling on restored cameras.
 *
 * A bug once made the "add cameras" dialog re-run its generate step on every
 * render, appending a camera each time; the store could end up holding
 * hundreds of entries, and rehydrating that many tiles (each with its own
 * <video> and HUD canvas) made the console unusable. Nothing legitimate needs
 * more than this, so the restore is capped.
 */
const MAX_RESTORED_CAMERAS = 24;

/**
 * Restore registered cameras from localStorage. Streams cannot be persisted,
 * so every restored camera comes back "idle" and is re-opened on demand.
 */
export function loadCameras(): CameraEntry[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(CAMERA_STORE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(isCameraEntry)
      .slice(0, MAX_RESTORED_CAMERAS)
      .map((c) => ({ ...c, status: "idle" as CameraStatus, error: undefined }));
  } catch {
    return [];
  }
}

export function saveCameras(cameras: CameraEntry[]): void {
  if (typeof window === "undefined") return;
  try {
    const meta = cameras.map((c) => ({
      id: c.id,
      label: c.label,
      kind: c.kind,
      deviceId: c.deviceId,
      url: c.url,
      peerId: c.peerId,
      hasAudio: c.hasAudio,
    }));
    window.localStorage.setItem(CAMERA_STORE_KEY, JSON.stringify(meta));
  } catch {
    /* storage full or blocked — registration still works for this session */
  }
}

/** True when the browser says camera access is already granted (no prompt). */
export async function cameraPermissionState(): Promise<"granted" | "denied" | "prompt" | "unknown"> {
  try {
    const perms = navigator.permissions;
    if (!perms?.query) return "unknown";
    const status = await perms.query({ name: "camera" as PermissionName });
    if (status.state === "granted") return "granted";
    if (status.state === "denied") return "denied";
    return "prompt";
  } catch {
    return "unknown";
  }
}
