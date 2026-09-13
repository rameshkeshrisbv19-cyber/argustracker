"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { DataConnection, MediaConnection, Peer } from "peerjs";
import MatrixRain from "@/components/MatrixRain";
import { speakMale } from "@/lib/audio";

type Phase = "PROMPT" | "SCAN" | "CAMERA" | "LINKED" | "ERROR";

export default function DronePage() {
  const [room, setRoom] = useState("");
  const [phase, setPhase] = useState<Phase>("PROMPT");
  const [status, setStatus] = useState("STANDBY");
  const [error, setError] = useState("");
  const [res, setRes] = useState("—");
  const [facing, setFacing] = useState<"environment" | "user">("environment");
  const [log, setLog] = useState<string[]>([]);
  const [pings, setPings] = useState(0);
  const [micOn, setMicOn] = useState(true);
  const [micLevel, setMicLevel] = useState(0);
  const [walkieIn, setWalkieIn] = useState(false);
  const [spoken, setSpoken] = useState("");

  const walkieAudioRef = useRef<HTMLAudioElement | null>(null);
  const walkieCallRef = useRef<MediaConnection | null>(null);
  const meterRafRef = useRef(0);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const scanVideoRef = useRef<HTMLVideoElement | null>(null);
  const scanCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const peerRef = useRef<Peer | null>(null);
  const callRef = useRef<MediaConnection | null>(null);
  const connRef = useRef<DataConnection | null>(null);
  const scanRaf = useRef<number>(0);
  const wakeRef = useRef<{ release: () => Promise<void> } | null>(null);

  const push = useCallback((line: string) => {
    setLog((l) => [`${new Date().toLocaleTimeString("en-GB")} ${line}`, ...l].slice(0, 40));
  }, []);

  useEffect(() => {
    const r = new URLSearchParams(window.location.search).get("room");
    if (r) setRoom(r.toUpperCase());
  }, []);

  const stopScan = useCallback(() => {
    cancelAnimationFrame(scanRaf.current);
    const v = scanVideoRef.current;
    if (v?.srcObject) {
      (v.srcObject as MediaStream).getTracks().forEach((t) => t.stop());
      v.srcObject = null;
    }
  }, []);

  const startScan = useCallback(async () => {
    setPhase("SCAN");
    setStatus("OPTICAL QR ACQUISITION");
    try {
      const s = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" } },
        audio: false,
      });
      const v = scanVideoRef.current;
      if (!v) return;
      v.srcObject = s;
      await v.play();
      const jsQR = (await import("jsqr")).default;
      const canvas = scanCanvasRef.current!;
      const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
      const tick = () => {
        scanRaf.current = requestAnimationFrame(tick);
        if (v.readyState < 2) return;
        canvas.width = 320;
        canvas.height = Math.round((320 * v.videoHeight) / Math.max(1, v.videoWidth));
        ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
        const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const code = jsQR(img.data, img.width, img.height, { inversionAttempts: "dontInvert" });
        if (code?.data) {
          let found = code.data.trim().toUpperCase();
          try {
            const u = new URL(code.data);
            found = (u.searchParams.get("room") ?? found).toUpperCase();
          } catch {
            /* raw code */
          }
          if (/^[A-Z0-9]{4,10}$/.test(found)) {
            setRoom(found);
            push(`QR LOCK → ROOM ${found}`);
            stopScan();
            setPhase("PROMPT");
            setStatus("QR DECODED");
          }
        }
      };
      tick();
    } catch (e) {
      setError(e instanceof Error ? e.message : "camera denied");
      setPhase("ERROR");
    }
  }, [push, stopScan]);

  /** Live VU meter on the on-board microphone. */
  const attachMicMeter = useCallback((stream: MediaStream) => {
    try {
      const Ctor =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return;
      audioCtxRef.current?.close().catch(() => undefined);
      const ctx = new Ctor();
      audioCtxRef.current = ctx;
      const src = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      src.connect(analyser);
      const buf = new Uint8Array(analyser.frequencyBinCount);
      cancelAnimationFrame(meterRafRef.current);
      const loop = () => {
        meterRafRef.current = requestAnimationFrame(loop);
        analyser.getByteTimeDomainData(buf);
        let peak = 0;
        for (let i = 0; i < buf.length; i++) peak = Math.max(peak, Math.abs(buf[i] - 128));
        setMicLevel(Math.min(1, (peak / 128) * 1.7));
      };
      loop();
    } catch {
      /* meter is cosmetic */
    }
  }, []);

  /**
   * Text-to-speech relay: command types, phone speaks. Routed through
   * `speakMale` so the device speaks in the same deep, loud male voice used
   * everywhere else (volume pinned to 1.0, pitch dropped to 0.7, male-named
   * voice preferred) — "as loud as you make it" with a male timbre on every
   * platform.
   */
  const speak = useCallback(
    (text: string) => {
      if (!text) return;
      try {
        speakMale(text);
      } catch {
        /* TTS decorative */
      }
      setSpoken(text);
      push(`TTS RELAY :: "${text}"`);
      setTimeout(() => setSpoken((s) => (s === text ? "" : s)), 6000);
    },
    [push],
  );

  const connectPeer = useCallback(
    async (stream: MediaStream, roomId: string) => {
      const { default: PeerCtor } = await import("peerjs");
      const peer = new PeerCtor(`argus-drone-${roomId}-${Math.floor(Math.random() * 9999)}`, {
        debug: 0,
      });
      peerRef.current = peer;
      const target = `argus-cmd-${roomId}`;

      peer.on("open", () => {
        setStatus("SIGNALLING // DIALING COMMAND");
        push(`P2P SOCKET OPEN → DIAL ${target}`);
        const conn = peer.connect(target, { reliable: true, metadata: { role: "drone" } });
        connRef.current = conn;
        conn.on("open", () => {
          push("CONTROL CHANNEL ESTABLISHED");
          conn.send({ type: "hello", role: "drone", ts: Date.now() });
        });
        conn.on("data", (raw) => {
          const d = raw as {
            type?: string;
            t?: number;
            torch?: boolean;
            on?: boolean;
            text?: string;
          };
          if (d?.type === "ping") {
            setPings((p) => p + 1);
            conn.send({ type: "pong", t: d.t });
          }
          if (d?.type === "torch") void setTorch(!!d.torch);
          if (d?.type === "walkie") {
            setWalkieIn(!!d.on);
            push(d.on ? "◀ WALKIE: COMMAND KEYED MIC" : "◀ WALKIE: COMMAND RELEASED");
          }
          if (d?.type === "say" && d.text) speak(d.text);
          if (d?.type === "mic" && typeof d.on === "boolean") {
            const track = streamRef.current?.getAudioTracks()[0];
            if (track) {
              track.enabled = d.on;
              setMicOn(d.on);
              push(`AUDIO UPLINK ${d.on ? "UNMUTED" : "MUTED"} BY COMMAND`);
            }
          }
        });
        const call = peer.call(target, stream, { metadata: { role: "drone" } });
        callRef.current = call;
        call.on("stream", () => undefined);
        call.on("close", () => {
          setStatus("LINK DROPPED — RETRYING");
          push("MEDIA CALL CLOSED");
        });
        setPhase("LINKED");
        setStatus("LINK ESTABLISHED // ENCRYPTED (DTLS-SRTP)");
        // The optic just came on — tell the person holding the device in the
        // same loud, deep male voice ("it is in") so they know the rig is hot.
        try {
          speakMale("it is in");
        } catch {
          /* speech synthesis is best-effort */
        }
      });

      // WALKIE DOWNLINK: command node calls us with its microphone.
      peer.on("call", (incoming) => {
        walkieCallRef.current = incoming;
        incoming.answer();
        push("◀ WALKIE CHANNEL OPENED BY COMMAND");
        incoming.on("stream", (remote) => {
          const el = walkieAudioRef.current;
          if (!el) return;
          el.srcObject = remote;
          el.volume = 1;
          void el.play().catch(() => push("TAP SCREEN TO ENABLE SPEAKER OUTPUT"));
          setWalkieIn(true);
        });
        incoming.on("close", () => {
          setWalkieIn(false);
          push("◀ WALKIE CHANNEL CLOSED");
        });
      });

      peer.on("error", (err) => {
        push(`PEER ERROR: ${err.type}`);
        if (err.type === "peer-unavailable") {
          setStatus("COMMAND NODE OFFLINE — RETRY IN 3s");
          setTimeout(() => {
            if (streamRef.current) void connectPeer(streamRef.current, roomId);
          }, 3000);
          peer.destroy();
        } else {
          setStatus(`ERROR: ${err.type}`);
        }
      });

      peer.on("disconnected", () => {
        setStatus("SIGNAL LOST — RECONNECTING");
        peer.reconnect();
      });
    },
    [push],
  );

  const setTorch = async (on: boolean) => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track) return;
    try {
      await track.applyConstraints({
        advanced: [{ torch: on } as unknown as MediaTrackConstraintSet],
      });
      push(`TORCH ${on ? "ON" : "OFF"}`);
    } catch {
      push("TORCH UNSUPPORTED ON THIS OPTIC");
    }
  };

  const startCamera = useCallback(
    async (mode: "environment" | "user" = facing) => {
      if (!room) {
        void startScan();
        return;
      }
      setPhase("CAMERA");
      setStatus("OPENING OPTIC…");
      try {
        streamRef.current?.getTracks().forEach((t) => t.stop());
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: mode },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
            frameRate: { ideal: 30, max: 30 },
          },
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            channelCount: 1,
          },
        });
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.muted = true; // never monitor locally — prevents feedback howl
          await videoRef.current.play().catch(() => undefined);
        }
        const s = stream.getVideoTracks()[0].getSettings();
        setRes(`${s.width ?? "?"}×${s.height ?? "?"} @ ${Math.round(s.frameRate ?? 30)}fps`);
        push(`OPTIC ONLINE ${s.width}×${s.height}`);
        const aTrack = stream.getAudioTracks()[0];
        if (aTrack) {
          aTrack.enabled = true;
          setMicOn(true);
          attachMicMeter(stream);
          push(`ACOUSTIC UPLINK ONLINE :: ${aTrack.label || "DEFAULT MIC"}`);
        } else {
          setMicOn(false);
          push("NO MICROPHONE AVAILABLE — VIDEO ONLY");
        }
        try {
          const nav = navigator as Navigator & {
            wakeLock?: { request: (t: "screen") => Promise<{ release: () => Promise<void> }> };
          };
          wakeRef.current = (await nav.wakeLock?.request("screen")) ?? null;
        } catch {
          /* wake lock optional */
        }
        await fetch("/api/session", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ roomId: room, role: "drone", status: "STREAMING" }),
        }).catch(() => undefined);
        await connectPeer(stream, room);
      } catch (e) {
        setError(e instanceof Error ? e.message : "camera unavailable");
        setPhase("ERROR");
      }
    },
    [connectPeer, facing, push, room, startScan],
  );

  useEffect(() => {
    return () => {
      stopScan();
      cancelAnimationFrame(meterRafRef.current);
      streamRef.current?.getTracks().forEach((t) => t.stop());
      callRef.current?.close();
      walkieCallRef.current?.close();
      void audioCtxRef.current?.close().catch(() => undefined);
      peerRef.current?.destroy();
      void wakeRef.current?.release();
    };
  }, [stopScan]);

  const toggleMic = useCallback(() => {
    const track = streamRef.current?.getAudioTracks()[0];
    if (!track) {
      push("NO MIC TRACK TO TOGGLE");
      return;
    }
    track.enabled = !track.enabled;
    setMicOn(track.enabled);
    push(`ACOUSTIC UPLINK ${track.enabled ? "LIVE" : "MUTED"}`);
    connRef.current?.send({ type: "micstate", on: track.enabled });
  }, [push]);

  const linked = phase === "LINKED";

  return (
    <main className="relative min-h-dvh overflow-hidden">
      <MatrixRain opacity={0.08} />
      <div className="relative z-20 flex min-h-dvh flex-col p-3">
        <header className="mb-2 flex items-center justify-between">
          <div>
            <div className="text-xl font-bold tracking-[0.2em] glow">ARGUS::DRONE-EYE</div>
            <div className="text-[10px] tracking-[0.25em] text-cyan-300/70">
              NODE 02 // AERIAL OPTIC SENSOR
            </div>
          </div>
          <div className="text-right text-[10px]">
            <div className={linked ? "text-[#00ff41] glow" : "text-amber-400"}>
              {linked ? "● LINKED" : "○ " + phase}
            </div>
            <div className="text-[#00ff41]/60">ROOM {room || "—"}</div>
          </div>
        </header>

        <div className="panel relative flex-1 overflow-hidden scanlines">
          <video
            ref={videoRef}
            playsInline
            muted
            autoPlay
            className={`h-full w-full object-cover ${phase === "CAMERA" || linked ? "" : "hidden"}`}
          />
          <video ref={scanVideoRef} playsInline muted className={phase === "SCAN" ? "h-full w-full object-cover" : "hidden"} />
          <canvas ref={scanCanvasRef} className="hidden" />

          {phase === "SCAN" && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <div className="h-56 w-56 border-2 border-[#00ff41] shadow-[0_0_30px_rgba(0,255,65,0.6)]" />
              <div className="absolute bottom-6 text-xs tracking-[0.2em] text-[#00ff41] glow blink">
                POINT AT COMMAND-CENTER QR
              </div>
            </div>
          )}

          {phase === "PROMPT" && (
            <div className="flex h-full flex-col items-center justify-center gap-5 p-6 text-center">
              <div className="text-5xl">◉</div>
              <div className="text-lg tracking-[0.2em] glow">USE THIS DEVICE AS CAMERA?</div>
              <p className="max-w-sm text-xs leading-relaxed text-[#00ff41]/70">
                Mount the phone at ~20 m altitude facing the road. The rear optic streams 1080p video
                <span className="text-cyan-300"> plus live microphone audio</span> directly to the
                command node over encrypted peer-to-peer WebRTC. The command operator can also key a
                <span className="text-amber-400"> walkie downlink</span> and talk out of this
                phone&apos;s speaker. Nothing is uploaded to any server.
              </p>
              <div className="text-[9px] tracking-[0.18em] text-amber-400/80">
                ⚠ ALLOW BOTH CAMERA AND MICROPHONE WHEN PROMPTED
              </div>
              <div className="flex flex-col gap-3">
                <button onClick={() => void startCamera("environment")} className="btn btn-active px-6 py-3 text-sm">
                  ▶ YES — ACTIVATE REAR OPTIC {room ? `(ROOM ${room})` : ""}
                </button>
                <button onClick={() => void startScan()} className="btn btn-cyan px-6 py-3 text-sm">
                  ⬚ SCAN COMMAND QR CODE
                </button>
              </div>
              <input
                value={room}
                onChange={(e) => setRoom(e.target.value.toUpperCase().slice(0, 8))}
                placeholder="OR TYPE ROOM ID"
                className="w-44 border border-[#00ff41]/40 bg-black/60 px-3 py-2 text-center text-sm tracking-[0.3em] outline-none focus:border-cyan-400"
              />
            </div>
          )}

          {phase === "ERROR" && (
            <div className="flex h-full flex-col items-center justify-center gap-4 p-6 text-center">
              <div className="text-4xl text-[#ff2d55]">⚠</div>
              <div className="text-sm text-[#ff2d55]">OPTIC FAULT: {error}</div>
              <button onClick={() => setPhase("PROMPT")} className="btn btn-red">
                RETRY
              </button>
            </div>
          )}

          {(phase === "CAMERA" || linked) && (
            <>
              <div className="sweep" />
              <div className="pointer-events-none absolute left-3 top-3 space-y-1 text-[10px] tracking-[0.18em]">
                <div className="text-[#00ff41] glow">● REC-LINK {res}</div>
                <div className="text-cyan-300/80">{status}</div>
                <div className="text-[#00ff41]/60">CONTROL PINGS: {pings}</div>
                <div className={micOn ? "text-[#00ff41]" : "text-[#ff2d55]"}>
                  {micOn ? "♫ MIC LIVE" : "✕ MIC MUTED"}
                </div>
                <div className="flex h-1.5 w-28 gap-[2px]">
                  {Array.from({ length: 14 }).map((_, i) => (
                    <span
                      key={i}
                      className="flex-1"
                      style={{
                        background:
                          micOn && micLevel * 14 > i
                            ? i > 10
                              ? "#ff2d55"
                              : i > 7
                                ? "#ffb300"
                                : "#00ff41"
                            : "rgba(0,255,65,0.14)",
                      }}
                    />
                  ))}
                </div>
              </div>
              <div className="pointer-events-none absolute inset-6 border border-[#00ff41]/25" />

              {walkieIn && (
                <div className="pointer-events-none absolute inset-x-0 top-1/3 flex flex-col items-center gap-2">
                  <div className="border-2 border-amber-400 bg-black/85 px-5 py-3 text-center shadow-[0_0_40px_rgba(255,179,0,0.55)]">
                    <div className="text-sm tracking-[0.28em] text-amber-400 glow blink">
                      ◀ COMMAND TRANSMITTING
                    </div>
                    <div className="mt-1 text-[9px] tracking-[0.2em] text-amber-400/70">
                      WALKIE DOWNLINK ACTIVE — SPEAKER OUTPUT LIVE
                    </div>
                  </div>
                </div>
              )}
              {spoken && (
                <div className="pointer-events-none absolute inset-x-4 bottom-16 border border-cyan-400/60 bg-black/85 px-3 py-2 text-center text-[11px] text-cyan-300">
                  🔊 “{spoken}”
                </div>
              )}
            </>
          )}
        </div>

        {(phase === "CAMERA" || linked) && (
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              className="btn"
              onClick={() => {
                const next = facing === "environment" ? "user" : "environment";
                setFacing(next);
                void startCamera(next);
              }}
            >
              ⟳ FLIP OPTIC
            </button>
            <button className={`btn ${micOn ? "btn-active" : "btn-red"}`} onClick={toggleMic}>
              {micOn ? "♫ MIC LIVE" : "✕ MIC MUTED"}
            </button>
            <button
              className="btn btn-cyan"
              onClick={() => {
                void walkieAudioRef.current?.play().catch(() => undefined);
                speak("Argus speaker test. Walkie downlink is online.");
              }}
            >
              🔊 TEST SPEAKER
            </button>
            <button className="btn btn-amber" onClick={() => void setTorch(true)}>
              ☀ TORCH ON
            </button>
            <button className="btn btn-amber" onClick={() => void setTorch(false)}>
              ☾ TORCH OFF
            </button>
            <button
              className="btn btn-red"
              onClick={() => {
                cancelAnimationFrame(meterRafRef.current);
                streamRef.current?.getTracks().forEach((t) => t.stop());
                callRef.current?.close();
                walkieCallRef.current?.close();
                peerRef.current?.destroy();
                setWalkieIn(false);
                setPhase("PROMPT");
                setStatus("TERMINATED");
              }}
            >
              ■ KILL LINK
            </button>
          </div>
        )}

        <audio ref={walkieAudioRef} autoPlay playsInline className="hidden" />

        <div className="panel mt-2 max-h-28 overflow-y-auto p-2 text-[10px] leading-relaxed">
          {log.length === 0 && <div className="text-[#00ff41]/40">awaiting uplink events…</div>}
          {log.map((l, i) => (
            <div key={i} className="text-[#00ff41]/80">
              <span className="text-cyan-400/60">›</span> {l}
            </div>
          ))}
        </div>
      </div>
    </main>
  );
}
