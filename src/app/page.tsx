"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import MatrixRain from "@/components/MatrixRain";

const BOOT_LINES = [
  "ARGUS KERNEL v4.2.1 // AERIAL HUMAN INTELLIGENCE SYSTEM",
  "loading edge-inference stack ......... [ OK ]",
  "tensorflow.js runtime ................ [ OK ]",
  "mediapipe face-mesh geometry ......... [ OK ]",
  "webrtc p2p transport (dtls-srtp) ..... [ OK ]",
  "privacy guard: identity storage ...... [ DISABLED BY POLICY ]",
  "all inference executes on-device. no frames leave the mesh.",
];

function makeRoom() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let s = "";
  for (let i = 0; i < 6; i++) s += alphabet[Math.floor(Math.random() * alphabet.length)];
  return s;
}

export default function Home() {
  const [room, setRoom] = useState("");
  const [visible, setVisible] = useState(0);
  const [isMobile, setIsMobile] = useState(false);
  const [joinCode, setJoinCode] = useState("");

  useEffect(() => {
    const url = new URL(window.location.href);
    const r = url.searchParams.get("room");
    setRoom(r ? r.toUpperCase() : makeRoom());
    setIsMobile(
      /android|iphone|ipad|ipod|mobile/i.test(navigator.userAgent) ||
        (window.innerWidth < 820 && "ontouchstart" in window),
    );
  }, []);

  useEffect(() => {
    const t = setInterval(() => setVisible((v) => (v >= BOOT_LINES.length ? v : v + 1)), 190);
    return () => clearInterval(t);
  }, []);

  const invited = useMemo(() => {
    if (typeof window === "undefined") return false;
    return new URLSearchParams(window.location.search).has("room");
  }, []);

  return (
    <main className="relative min-h-dvh overflow-hidden hud-grid">
      <MatrixRain opacity={0.13} />
      <div className="vignette pointer-events-none fixed inset-0 z-10" />

      <div className="relative z-20 mx-auto flex min-h-dvh max-w-5xl flex-col justify-center px-5 py-10">
        <div className="mb-6">
          <h1 className="text-4xl sm:text-6xl font-bold tracking-[0.18em] glow crt-flicker">ARGUS</h1>
          <p className="mt-1 text-[11px] sm:text-xs tracking-[0.34em] text-cyan-300/80">
            AERIAL HUMAN INTELLIGENCE SYSTEM
          </p>
          <p className="mt-1 text-[10px] tracking-[0.2em] text-[#00ff41]/45">
            CLASSIFICATION: OPEN-SOURCE // OPERATOR EYES ONLY
          </p>
        </div>

        <div className="panel p-4 text-[11px] leading-relaxed mb-7 max-h-56 overflow-hidden">
          {BOOT_LINES.slice(0, visible).map((l, i) => (
            <div key={i} className={i === 5 ? "text-amber-400" : "text-[#00ff41]/85"}>
              <span className="text-cyan-400/70">argus@boot:~$ </span>
              {l}
            </div>
          ))}
          <span className="blink text-[#00ff41]">█</span>
        </div>

        {invited ? (
          <div className="panel p-6">
            <div className="panel-title mb-3">INCOMING PAIRING REQUEST // ROOM {room}</div>
            <p className="text-sm text-[#00ff41]/80 mb-5">
              This device has been invited to join surveillance mesh{" "}
              <span className="text-cyan-300">{room}</span>. Deploy as the aerial optical sensor?
            </p>
            <div className="flex flex-wrap gap-3">
              <Link href={`/drone?room=${room}`} className="btn btn-active">
                ▶ USE AS CAMERA (DRONE EYE)
              </Link>
              <Link href={`/command?room=${room}`} className="btn btn-cyan">
                ▶ OPEN COMMAND CENTER
              </Link>
            </div>
          </div>
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            <Link
              href={`/command?room=${room}`}
              className="panel group block p-6 transition hover:shadow-[0_0_28px_rgba(0,255,65,0.25)]"
            >
              <div className="text-3xl mb-2">▣</div>
              <div className="panel-title mb-2">NODE 01 // COMMAND CENTER</div>
              <div className="text-sm text-[#00ff41]/75 mb-3">
                Run this on the laptop. Full tactical HUD, target log, environment intelligence,
                threat engine and QR pairing beacon.
              </div>
              <div className="text-[10px] tracking-[0.2em] text-cyan-300/70 group-hover:text-cyan-200">
                ROOM {room} → ENTER ▶
              </div>
            </Link>

            <Link
              href={`/drone?room=${room}`}
              className="panel group block p-6 transition hover:shadow-[0_0_28px_rgba(0,255,255,0.22)]"
            >
              <div className="text-3xl mb-2">◉</div>
              <div className="panel-title mb-2 text-cyan-300">NODE 02 // DRONE EYE</div>
              <div className="text-sm text-[#00ff41]/75 mb-3">
                Run this on the phone. Mount at 20 m facing the road. Streams 1080p rear-camera
                video peer-to-peer over encrypted WebRTC.
              </div>
              <div className="text-[10px] tracking-[0.2em] text-cyan-300/70">
                SCAN QR OR ENTER CODE ▶
              </div>
            </Link>
          </div>
        )}

        {!invited && (
          <div className="panel mt-4 flex flex-wrap items-center gap-3 p-4">
            <span className="panel-title">JOIN EXISTING MESH</span>
            <input
              value={joinCode}
              onChange={(e) => setJoinCode(e.target.value.toUpperCase().slice(0, 6))}
              placeholder="ROOM-ID"
              className="w-32 border border-[#00ff41]/40 bg-black/60 px-3 py-1.5 text-sm tracking-[0.3em] text-[#00ff41] outline-none focus:border-cyan-400"
            />
            <Link
              href={`/drone?room=${joinCode || room}`}
              className={`btn ${joinCode.length === 6 ? "btn-cyan" : "opacity-40 pointer-events-none"}`}
            >
              LINK AS CAMERA
            </Link>
            <Link
              href={`/command?room=${joinCode || room}`}
              className={`btn ${joinCode.length === 6 ? "" : "opacity-40 pointer-events-none"}`}
            >
              LINK AS COMMAND
            </Link>
          </div>
        )}

        <div className="mt-6 text-[10px] tracking-[0.18em] text-[#00ff41]/40">
          PRIVACY DOCTRINE: no facial recognition, no identity matching, no face imagery persisted.
          All neural inference runs inside the browser sandbox; only anonymous aggregate metrics are
          written to the operations database.
        </div>
      </div>
    </main>
  );
}
