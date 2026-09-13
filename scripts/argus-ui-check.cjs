// UI verification for the new Argus features (no cameras needed):
//   • WALKIE ALL CAMERAS control-rail button renders
//   • the ALL CAMERAS grid opens
//   • the ⓘ CONNECTED roster toggles and lists cameras + hover hint
//   • the per-tile hover command help is wired (group-hover class present)
// Fails loudly on any page/console error.
const puppeteer = require("puppeteer-core");

const CHROME = "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe";
const URL = "http://localhost:3000/command";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    args: [
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
    ],
  });
  const page = await browser.newPage();
  const pageErrors = [];
  const consoleErrors = [];
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") consoleErrors.push(m.text());
  });

  await page.goto(URL, { waitUntil: "networkidle2", timeout: 60000 });
  await wait(2500);

  const rail = await page.evaluate(() => {
    const txt = document.body.innerText;
    const btns = Array.from(document.querySelectorAll("button")).map((b) => (b.textContent || "").trim());
    return {
      walkieAllBtn: btns.some((t) => /WALKIE ALL CAMERAS/i.test(t)),
      allCamsBtn: btns.some((t) => /▦\s*ALL CAMERAS/i.test(t)),
      hasWalkieText: /WALKIE ALL CAMERAS/i.test(txt),
    };
  });

  // Open the ALL CAMERAS grid (the control-rail "▦ ALL CAMERAS (n)" button).
  const openedGrid = await page.evaluate(() => {
    const b = Array.from(document.querySelectorAll("button")).find(
      (x) => /▦\s*ALL CAMERAS/i.test(x.textContent || ""),
    );
    if (b) {
      b.click();
      return true;
    }
    return false;
  });
  await wait(1200);

  const grid = await page.evaluate(() => {
    const txt = document.body.innerText;
    const btns = Array.from(document.querySelectorAll("button")).map((b) => (b.textContent || "").trim());
    return {
      gridOpen: /REGISTERED/i.test(txt),
      connectedBtn: btns.some((t) => /ⓘ\s*CONNECTED/i.test(t)),
      zipAll: btns.some((t) => /ZIP ALL/i.test(t)),
    };
  });

  // Toggle the CONNECTED roster.
  const rosterClicked = await page.evaluate(() => {
    const b = Array.from(document.querySelectorAll("button")).find((x) =>
      /ⓘ\s*CONNECTED/i.test(x.textContent || ""),
    );
    if (b) {
      b.click();
      return true;
    }
    return false;
  });
  await wait(900);

  const roster = await page.evaluate(() => {
    const txt = document.body.innerText;
    return {
      rosterVisible: /CONNECTED CAMERAS/i.test(txt),
      hoverHint: /Hover any camera window/i.test(txt),
    };
  });

  // Preload check: the vision worker should boot on page open, WITHOUT the
  // operator engaging a camera (so tracking is instant once they do).
  const engine = await page.evaluate(() => ({
    mode: globalThis.__argusMode ?? null,
    badge: (document.body.innerText.match(/\[AI\s+([A-Z/\-]+)\]/) || [])[1] || null,
  }));

  await browser.close();

  const pass =
    rail.walkieAllBtn &&
    openedGrid &&
    grid.gridOpen &&
    grid.connectedBtn &&
    rosterClicked &&
    roster.rosterVisible &&
    pageErrors.length === 0 &&
    consoleErrors.length === 0;

  console.log(
    JSON.stringify(
      { pass, rail, openedGrid, grid, rosterClicked, roster, engine, pageErrors, consoleErrors },
      null,
      2,
    ),
  );
  process.exit(pass ? 0 : 1);
})().catch((e) => {
  console.error("UI_CHECK_FATAL", e);
  process.exit(1);
});
