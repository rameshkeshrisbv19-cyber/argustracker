// Quick in-browser reachability check for the three model hosts the engine
// depends on. Run with the dev/prod server up (needs a real page origin).
const puppeteer = require("puppeteer-core");

const CHROME = "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe";
const URLS = [
  ["coco-ssd model.json", "https://storage.googleapis.com/tfjs-models/savedmodel/ssdlite_mobilenet_v2/model.json"],
  ["mediapipe wasm js", "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.0.1/wasm/vision_wasm_internal.js"],
  ["mediapipe wasm bin", "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.0.1/wasm/vision_wasm_internal.wasm"],
  ["face landmarker model", "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task"],
];

(async () => {
  const b = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  const p = await b.newPage();
  await p.goto("http://localhost:3000/command", { waitUntil: "domcontentloaded", timeout: 60000 });
  const out = await p.evaluate(async (urls) => {
    const res = [];
    for (const [name, u] of urls) {
      const t0 = performance.now();
      try {
        const r = await fetch(u, { mode: "no-cors" });
        res.push({ name, reachable: true, type: r.type, ms: Math.round(performance.now() - t0) });
      } catch (e) {
        res.push({ name, reachable: false, err: String(e), ms: Math.round(performance.now() - t0) });
      }
    }
    return res;
  }, URLS);
  await b.close();
  console.log(JSON.stringify(out, null, 2));
})().catch((e) => {
  console.error("CDN_CHECK_FATAL", e);
  process.exit(1);
});
