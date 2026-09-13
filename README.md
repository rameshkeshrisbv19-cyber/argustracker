# ARGUS — Aerial Intelligence System

A browser-native aerial-surveillance HUD. Live camera feeds, on-device object /
person tracking, face mesh (mood, head pose, blink), clothing + environment
analysis, multi-camera wall, recording, and a WebRTC walkie/voice link to phone
cameras.

Everything vision-related runs **on the device** — there is no vision server.
The heavy pipeline runs in a **Web Worker** so the UI and the recording never
freeze.

## Stack

- **Next.js 16.2.6** (Turbopack) · **React 19** · **TypeScript 5.9** (strict) · **Tailwind v4**
- **TensorFlow.js + coco-ssd** (person / object detection) and **MediaPipe FaceLandmarker** (face mesh)
- **PeerJS** (WebRTC) for phone cameras, remote mic and TTS broadcast
- No database required for the core app (a couple of optional `/api/*` routes exist)

## Requirements

- **Node.js 20+** (22 LTS recommended) and npm
- A modern Chromium-based browser or Firefox for camera access
- Camera access is only granted over **HTTPS** or on **localhost**

## Run locally

```bash
npm install
npm run dev
```

Then open **http://localhost:3000/command**.

Useful pages:

| Route | Purpose |
| --- | --- |
| `/command` | Operator console (main dashboard) |
| `/broadcast` | Open on a phone to stream its camera into the console |
| `/drone` | Drone view |

### Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Builds the vision worker, then starts the dev server |
| `npm run build` | Builds the vision worker, then the production build |
| `npm start` | Serves the production build |
| `npm run worker:build` | Bundles the vision worker (see below) |
| `npm run typecheck` | TypeScript check (also rebuilds the worker) |
| `npm run lint` | ESLint |

## How the vision worker is delivered

`npm run worker:build` compiles `src/lib/argus.worker.ts` into **two** artifacts:

1. `src/lib/argus-worker-src.ts` — served at **`/argus-worker`** by a Next.js
   route handler (`src/app/argus-worker/route.ts`). This is the primary path and
   cannot be lost to host static-file handling.
2. `public/argus-worker.js` — a static fallback.

The client (`src/lib/argus-worker-client.ts`) tries `/argus-worker`, then the
static file, then a main-thread engine as a last resort. Both generated files are
git-ignored — `dev`, `build` and `typecheck` create them automatically, so a
fresh clone works with just `npm install && npm run dev`.

## Deploy

Both platforms build with **`npm run build`** (this is required — it runs
`worker:build` first). Config is committed for both.

### Vercel

1. Push this repo to GitHub (see below).
2. In Vercel: **Add New → Project → Import** the repo.
3. Framework preset **Next.js** is auto-detected; leave the build command as
   `npm run build` (already set in `vercel.json`).
4. Deploy.

### Netlify

`netlify.toml` is committed (build `npm run build`, publish `.next-build`,
`@netlify/plugin-nextjs`). Connect the repo and deploy.

### Push to GitHub

```bash
# from this folder (a git repo is already initialised with a first commit)
git remote add origin https://github.com/<you>/<repo>.git
git branch -M main
git push -u origin main
```

## Project layout

```
src/
  app/
    command/        operator console
    broadcast/      phone camera page
    drone/          drone view
    argus-worker/   route handler that serves the vision worker
    api/            small server routes (health, session, telemetry, time, weather)
  components/command/   HUD, camera bay, panels, walkie
  lib/
    engine.ts             the vision pipeline (runs in the worker)
    argus.worker.ts       worker entry
    argus-worker-client.ts main-thread client + frame queue
    tracker.ts            Kalman tracking + assignment
    scene.ts / emotion.ts clothing, environment, mood, head pose
scripts/            worker bundling + headless verification tools
```

## Notes

- Camera / microphone access requires **HTTPS** in production (both platforms
  provide it automatically).
- The first load downloads the detection + face models from public CDNs and
  caches them; after that the engine starts almost instantly.
- For the walkie link to reach a phone, both the console and the phone must be
  online (PeerJS signalling) and the console must have the camera linked.
