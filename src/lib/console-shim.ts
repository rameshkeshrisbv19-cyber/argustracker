// Silence the benign MediaPipe / TensorFlow Lite "XNNPACK delegate for CPU"
// notice.
//
// On machines without a usable GPU, the MediaPipe TFLite WASM backend logs:
//   INFO: Created TensorFlow Lite XNNPACK delegate for CPU.
// via console.error. It is purely informational (the CPU delegate is the
// automatic fallback when no GPU delegate is available) and NOT a real error,
// but Chrome surfaces it as a red console error, which is alarming and noisy.
//
// We strip ONLY that exact signature. Every other console.error / console.warn
// passes through untouched, so genuine errors are never hidden.
//
// This module must be imported as early as possible on the client — it is
// pulled in by lib/engine.ts, which runs in the browser before the vision
// engine initialises.

const BENIGN = [
  /Created TensorFlow Lite XNNPACK delegate for CPU/i,
  /TensorFlow Lite XNNPACK delegate/i,
  /XNNPACK delegate for CPU/i,
];

// Some Chrome extensions stamp marker attributes (e.g. bis_skin_checked="1")
// onto arbitrary elements in the DOM before React hydrates. React then reports
// a hydration mismatch for every one of those elements, flooding the console
// with a warning we cannot act on — the app itself has no mismatch.
// Only silenced when BOTH halves match, so a genuine hydration bug (which
// would never mention the extension's attribute) still surfaces.
function isExtensionHydrationNoise(text: string) {
  return (
    /hydrated but some attributes/i.test(text) &&
    /bis_skin_checked/i.test(text)
  );
}

function patch(level: "error" | "warn") {
  const consoleAny = console as unknown as Record<string, ((...a: unknown[]) => void) | undefined>;
  const original = consoleAny[level];
  if (typeof original !== "function") return;
  consoleAny[level] = (...args: unknown[]) => {
    const text = args
      .map((a) => (typeof a === "string" ? a : (a as { message?: string })?.message ?? ""))
      .join(" ");
    if (BENIGN.some((re) => re.test(text))) return;
    if (isExtensionHydrationNoise(text)) return;
    original(...args);
  };
}

patch("error");
patch("warn");

export {};
