/**
 * Fullscreen API helper with the vendor prefixes that still matter.
 *
 * Works identically in a normal browser tab and in an installed app / desktop
 * window (PWA `display: standalone`) — both expose the same Fullscreen API.
 *
 * All entry points resolve to a boolean so callers can show a helpful message
 * instead of failing silently when fullscreen is blocked (e.g. inside an
 * iframe without `allow="fullscreen"`, or a webview that disallows it).
 */

type VendorDocument = Document & {
  webkitFullscreenElement?: Element | null;
  msFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
  msExitFullscreen?: () => void;
};

type VendorElement = HTMLElement & {
  webkitRequestFullscreen?: () => Promise<void> | void;
  msRequestFullscreen?: () => void;
};

export function fullscreenElement(): Element | null {
  const d = document as VendorDocument;
  return d.fullscreenElement ?? d.webkitFullscreenElement ?? d.msFullscreenElement ?? null;
}

export function isFullscreen(): boolean {
  return fullscreenElement() !== null;
}

export function isFullscreenSupported(): boolean {
  const el = document.documentElement as VendorElement;
  return (
    typeof el.requestFullscreen === "function" ||
    typeof el.webkitRequestFullscreen === "function" ||
    typeof el.msRequestFullscreen === "function"
  );
}

export async function enterFullscreen(target?: HTMLElement | null): Promise<boolean> {
  const el = (target ?? document.documentElement) as VendorElement;
  try {
    if (typeof el.requestFullscreen === "function") {
      await el.requestFullscreen({ navigationUI: "hide" });
      return true;
    }
    if (typeof el.webkitRequestFullscreen === "function") {
      await el.webkitRequestFullscreen();
      return true;
    }
    if (typeof el.msRequestFullscreen === "function") {
      el.msRequestFullscreen();
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export async function exitFullscreen(): Promise<boolean> {
  const d = document as VendorDocument;
  try {
    if (typeof d.exitFullscreen === "function") {
      await d.exitFullscreen();
      return true;
    }
    if (typeof d.webkitExitFullscreen === "function") {
      await d.webkitExitFullscreen();
      return true;
    }
    if (typeof d.msExitFullscreen === "function") {
      d.msExitFullscreen();
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/** Returns the resulting fullscreen state (true = now fullscreen). */
export async function toggleFullscreen(target?: HTMLElement | null): Promise<boolean> {
  if (isFullscreen()) {
    await exitFullscreen();
    return false;
  }
  const ok = await enterFullscreen(target);
  return ok ? isFullscreen() : false;
}

export function watchFullscreen(onChange: (active: boolean) => void): () => void {
  const handler = () => onChange(isFullscreen());
  const events = ["fullscreenchange", "webkitfullscreenchange", "msfullscreenchange"];
  for (const event of events) document.addEventListener(event, handler);
  return () => {
    for (const event of events) document.removeEventListener(event, handler);
  };
}
