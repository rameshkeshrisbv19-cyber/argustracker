// Headless responsiveness probe for Argus Tracker /command.
// Proves the vision engine runs off the main thread (Web Worker) and that the
// main thread stays responsive (no 100-300ms inference blocks) while inference
// is active. Uses Chrome's fake media device so no real camera is needed.
const puppeteer = require("puppeteer-core");

const CHROME = "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe";
const URL = "http://localhost:3000/command";
const RUN_MS = Number(process.env.PROBE_RUN_MS) || 75000;
const POLL_MS = 2000;
// Optional: a Y4M file to feed as the fake camera (e.g. a face) so the face
// pipeline can be exercised headlessly.
const FACE_VIDEO = process.env.PROBE_FACE_VIDEO || "";
// PROBE_GPU=1 uses the real GPU instead of forcing SwiftShader software GL.
const USE_GPU = process.env.PROBE_GPU === "1";

// In-browser CDN reachability — distinguishes a sandbox network block (the
// headless browser can't fetch the model) from a real code fault. no-cors
// yields an opaque response on success; a thrown error means the network is
// blocked, which would explain a worker that stalls at LOAD/*.
const CDN_CHECKS = [
  { name: "coco-ssd model.json", url: "https://storage.googleapis.com/tfjs-models/savedmodel/ssdlite_mobilenet_v2/model.json" },
  { name: "mediapipe wasm", url: "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.0.1/wasm/vision_wasm_internal.js" },
  { name: "mediapipe face model", url: "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task" },
];

(async () => {
  const workers = [];
  const allTargets = [];
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    args: [
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
      ...(FACE_VIDEO ? [`--use-file-for-fake-video-capture=${FACE_VIDEO}`] : []),
      ...(USE_GPU
        ? ["--ignore-gpu-blocklist", "--enable-unsafe-swiftshader"]
        : ["--use-gl=angle", "--use-angle=swiftshader", "--ignore-gpu-blocklist", "--enable-unsafe-swiftshader"]),
    ],
  });

  browser.on("targetcreated", (t) => {
    if (t.type() === "worker" || t.type() === "service_worker") workers.push(t.url());
    allTargets.push({ type: t.type(), url: t.url() });
  });

  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  const consoleErrors = [];
  const pageErrors = [];
  page.on("console", (m) => {
    if (m.type() === "error") consoleErrors.push(m.text());
  });
  page.on("pageerror", (e) => pageErrors.push(String(e)));

  await page.goto(URL, { waitUntil: "networkidle2", timeout: 60000 });

  // Install a main-thread responsiveness monitor BEFORE engaging the optic.
  await page.evaluate(() => {
    const m = { rafDeltas: [], timeoutLatencies: [], longTasks: 0, longTaskMs: 0, frames: 0, longTaskAttr: [] };
    window.__m = m;
    let last = performance.now();
    function raf() {
      const now = performance.now();
      m.rafDeltas.push(now - last);
      last = now;
      m.frames++;
      requestAnimationFrame(raf);
    }
    requestAnimationFrame(raf);
    // Self-rescheduling setTimeout(0) latency sampler — if the main thread is
    // blocked by inference, scheduled callbacks fire late and latencies spike.
    function spin() {
      const t0 = performance.now();
      setTimeout(() => {
        m.timeoutLatencies.push(performance.now() - t0);
        spin();
      }, 0);
    }
    spin();
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          m.longTasks++;
          m.longTaskMs += e.duration;
          if (m.longTaskAttr.length < 12) {
            m.longTaskAttr.push({
              d: Math.round(e.duration),
              name: e.name,
              attr: (e.attribution || []).map((a) => ({ type: a.containerType, src: (a.containerSrc || "").slice(-60), id: a.containerId, name: a.name })),
            });
          }
        }
      }).observe({ entryTypes: ["longtask"] });
    } catch (_) {}
  });

  // In-browser CDN reachability — does the headless browser itself have
  // network to the model hosts? (Separates a sandbox network block from a code
  // fault. no-cors => opaque response on success; a thrown error = blocked.)
  const cdn = await page.evaluate(async (checks) => {
    const out = [];
    for (const c of checks) {
      const t0 = performance.now();
      try {
        const r = await fetch(c.url, { mode: "no-cors" });
        out.push({ name: c.name, reachable: true, type: r.type, ms: Math.round(performance.now() - t0) });
      } catch (e) {
        out.push({ name: c.name, reachable: false, error: String(e), ms: Math.round(performance.now() - t0) });
      }
    }
    return out;
  }, CDN_CHECKS);

  // Let the page settle, then snapshot main-thread health BEFORE engaging the
  // optic, so page-load cost can be told apart from inference/engage cost.
  await new Promise((r) => setTimeout(r, 6000));
  const baseline = await page.evaluate(() => {
    const m = window.__m;
    const stat = (arr) => {
      if (!arr.length) return { n: 0, avg: 0, max: 0, p95: 0 };
      const s = [...arr].sort((a, b) => a - b);
      return {
        n: s.length,
        avg: s.reduce((a, b) => a + b, 0) / s.length,
        max: s[s.length - 1],
        p95: s[Math.floor(s.length * 0.95)],
      };
    };
    return {
      frames: m.frames,
      raf: stat(m.rafDeltas),
      timeout: stat(m.timeoutLatencies),
      longTasks: m.longTasks,
      longTaskMs: Math.round(m.longTaskMs),
    };
  });
  // Reset counters so the FINAL metrics reflect only the engaged period.
  await page.evaluate(() => {
    const m = window.__m;
    m.frames = 0;
    m.rafDeltas = [];
    m.timeoutLatencies = [];
    m.longTasks = 0;
    m.longTaskMs = 0;
    m.longTaskAttr = [];
  });

  // Engage the local optic (synthetic fake stream).
  const clicked = await page.evaluate(() => {
    const btns = Array.from(document.querySelectorAll("button"));
    const b = btns.find((x) => /ENGAGE LOCAL OPTIC/.test(x.textContent || ""));
    if (b) { b.click(); return true; }
    return false;
  });

  // Poll the [AI <stage>] badge every POLL_MS and record the trajectory so we
  // can watch the engine walk BOOT → LOAD/* → ONLINE (or see where it stalls).
  // Also capture the engine mode (url/blob/main) and the live target count.
  const trajectory = [];
  const start = Date.now();
  let lastKey = "";
  let maxTargets = 0;
  let maxFaces = 0;
  let firstFrameMs = null;
  while (Date.now() - start < RUN_MS) {
    const snap = await page.evaluate(() => ({
      stage: (document.body.innerText.match(/\[AI\s+([A-Z/\-]+)\]/) || [])[1] || "?",
      mode: globalThis.__argusMode || "unknown",
      targets: globalThis.__argusTargets ?? null,
      faces: globalThis.__argusFaces ?? null,
    }));
    if (typeof snap.targets === "number") {
      maxTargets = Math.max(maxTargets, snap.targets);
      if (firstFrameMs === null) firstFrameMs = Date.now() - start;
    }
    if (typeof snap.faces === "number") maxFaces = Math.max(maxFaces, snap.faces);
    const key = `${snap.stage}|${snap.mode}`;
    if (key !== lastKey) {
      trajectory.push({ t: Date.now() - start, ...snap });
      lastKey = key;
    }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
  const seen = { firstFrameMs, maxTargets, maxFaces };

  const metrics = await page.evaluate(() => {
    const m = window.__m;
    const stat = (arr) => {
      if (!arr.length) return { n: 0, avg: 0, max: 0, p95: 0 };
      const s = [...arr].sort((a, b) => a - b);
      const avg = s.reduce((a, b) => a + b, 0) / s.length;
      return { n: s.length, avg, max: s[s.length - 1], p95: s[Math.floor(s.length * 0.95)] };
    };
    // Read the [AI <stage>] badge from the TopBar.
    const aiText = (document.body.innerText.match(/\[AI\s+([A-Z/\-]+)\]/) || [])[1] || "?";
    return {
      frames: m.frames,
      raf: stat(m.rafDeltas),
      timeout: stat(m.timeoutLatencies),
      longTasks: m.longTasks,
      longTaskMs: Math.round(m.longTaskMs),
      longTaskAttr: m.longTaskAttr,
      aiStage: aiText,
    };
  });

  // After the run, how many worker targets existed over the whole session?
  const workerCount = workers.length;
  const workerUrls = workers.slice();

  // Definitive mode/stage from the client's diagnostic hooks.
  const diag = await page.evaluate(() => ({
    mode: globalThis.__argusMode || "unknown",
    stage: globalThis.__argusStage || "unknown",
    targets: globalThis.__argusTargets ?? null,
    faces: globalThis.__argusFaces ?? null,
    faceError: globalThis.__argusFaceError ?? null,
    faceDelegate: globalThis.__argusFaceDelegate ?? null,
    engineError: globalThis.__argusEngineError ?? null,
    faceReady: globalThis.__argusFaceReady ?? null,
    backend: globalThis.__argusBackend ?? null,
    renderer: globalThis.__argusRenderer ?? null,
    inferenceMs: globalThis.__argusInferenceMs ?? null,
    engineFps: globalThis.__argusFps ?? null,
    detectorSource: globalThis.__argusDetectorSource ?? null,
    softwareGl: globalThis.__argusSoftwareGl ?? null,
  }));

  // Screenshot the live feed so the drawn HUD (target + FACE box) can be seen.
  if (process.env.PROBE_SHOT) {
    await page.screenshot({ path: process.env.PROBE_SHOT }).catch(() => undefined);
  }

  await browser.close();

  console.log(JSON.stringify({
    clickedEngage: clicked,
    cdn,
    baseline,
    seen,
    workers: { count: workerCount, urls: workerUrls },
    diag,
    trajectory,
    allTargets: allTargets,
    metrics,
    consoleErrors: consoleErrors.slice(0, 10),
    pageErrors: pageErrors.slice(0, 10),
  }, null, 2));
})().catch((e) => {
  console.error("PROBE_FATAL", e);
  process.exit(1);
});
