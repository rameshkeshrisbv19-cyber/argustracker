"use client";

/**
 * Broadcast page — opened on a phone (or any browser) from the QR / link
 * generated in the dashboard's "Add Cameras → Connect Phone" panel.
 *
 * Captures this device's camera + mic and streams it to the Argus dashboard
 * over WebRTC (PeerJS): it calls `argus-cmd-<room>` and the dashboard answers
 * receive-only, dropping the feed straight into a camera tile. No install, no
 * server of our own — pure browser APIs, so the whole app stays static-deployable.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { Peer, DataConnection } from "peerjs";
import { speakMale } from "@/lib/audio";

type Status = "idle" | "starting" | "live" | "error" | "closed";

export default function BroadcastPage() {
  const [room, setRoom] = useState<string | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [roomInput, setRoomInput] = useState("");
  const [status, setStatus] = useState<Status>("idle");
  const [statusMsg, setStatusMsg] = useState("");
  const [facing, setFacing] = useState<"environment" | "user">("environment");

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const peerRef = useRef<Peer | null>(null);
  const connRef = useRef<DataConnection | null>(null);
  /** Plays the operator's LIVE WALKIE voice, streamed from the dashboard. */
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [walkieRx, setWalkieRx] = useState(false);

  // Read ?room=CODE (a room device) or ?code=CAMPCODE (a camp device) on mount.
  // Camp mode is addressed individually: the dashboard's ACOUSTIC & WALKIE panel
  // can speak a message to THIS device alone. Client-only — avoids a Suspense
  // boundary.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const r = (params.get("room") ?? "").trim().toUpperCase();
    const c = (params.get("code") ?? "").trim().toUpperCase();
    if (r) setRoom(r);
    if (c) setCode(c);
  }, []);

  const stop = useCallback(() => {
    connRef.current?.close();
    connRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    peerRef.current?.destroy();
    peerRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setStatus("idle");
    setStatusMsg("");
  }, []);

  useEffect(() => () => stop(), [stop]);

  /**
   * When THIS device goes live, speak a loud, deep male-voice "it is in" right
   * on the phone so the person holding it knows the link is hot. (The operator
   * console also says it — the user asked for it to be spoken on the device.)
   * Edge-triggered so it fires once per go-live, not on every re-render.
   */
  const prevLiveRef = useRef(false);
  useEffect(() => {
    if (status === "live" && !prevLiveRef.current) {
      try {
        speakMale("it is in");
      } catch {
        /* speech synthesis is best-effort on mobile */
      }
    }
    prevLiveRef.current = status === "live";
  }, [status]);

  const start = useCallback(async () => {
    if (!room && !code) return;
    setStatus("starting");
    setStatusMsg("Requesting camera + mic…");
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: { echoCancellation: true, noiseSuppression: true },
      });
    } catch (e) {
      setStatus("error");
      setStatusMsg(`Camera/mic blocked: ${e instanceof Error ? e.message : "permission denied"}`);
      return;
    }
    streamRef.current = stream;
    if (videoRef.current) {
      videoRef.current.srcObject = stream;
      void videoRef.current.play().catch(() => undefined);
    }

    try {
      const { default: PeerCtor } = await import("peerjs");
      // Camp devices OWN their `argus-camp-<code>` data id so the dashboard can
      // address them individually; room devices get a random id and connect to
      // `argus-cmd-<room>` like before.
      const peer = code ? new PeerCtor(`argus-camp-${code}`) : new PeerCtor();
      peerRef.current = peer;

      // WALKIE downlink — the dashboard calls THIS device and streams the
      // operator's live microphone. Answer and play it through the phone
      // speaker so the operator's EXACT voice (at its exact speed) comes out of
      // the device that carries the camera. Previously only typed text (TTS)
      // was relayed here; live voice had no receiver.
      peer.on("call", (call) => {
        try {
          call.answer(); // receive-only
        } catch {
          /* ignore */
        }
        call.on("stream", (remote: MediaStream) => {
          const el = audioRef.current;
          if (!el) return;
          el.srcObject = remote;
          el.muted = false;
          el.volume = 1;
          void el.play().catch(() => undefined);
          setWalkieRx(true);
          setStatusMsg("◀ WALKIE — live voice from the command console.");
        });
        call.on("close", () => {
          setWalkieRx(false);
          if (audioRef.current) audioRef.current.srcObject = null;
        });
        call.on("error", () => {
          setWalkieRx(false);
          if (audioRef.current) audioRef.current.srcObject = null;
        });
      });

      peer.on("open", () => {
        setStatusMsg("Signalling online — connecting to dashboard…");

        const controlId = code ? `argus-cmd-${code}` : `argus-cmd-${room}`;
        const isCamp = Boolean(code);

        if (isCamp) {
          // As a camp device we LISTEN for the operator's "say" commands on our
          // own `argus-camp-<code>` channel, and still push video to the tile's
          // `argus-cmd-<code>` peer. Also answer pings so latency stays live.
          peer.on("connection", (dc) => {
            dc.on("open", () => {
              setStatusMsg("Control channel bound — dashboard can speak through this phone.");
            });
            dc.on("data", (raw) => {
              const d = raw as { type?: string; text?: string; t?: number };
              if (d?.type === "say" && typeof d.text === "string" && d.text.trim()) {
                try {
                  speakMale(d.text.trim());
                } catch {
                  /* TTS decorative */
                }
              } else if (d?.type === "ping" && typeof d.t === "number") {
                try {
                  dc.send({ type: "pong", t: d.t });
                } catch {
                  /* keep-alive best-effort */
                }
              }
            });
            dc.on("close", () => undefined);
            dc.on("error", () => undefined);
          });
        } else {
          // Open a control data channel back to the dashboard so the operator's
          // typed "say" / TTS commands are relayed to THIS device and spoken
          // aloud here (the phone), not only echoed on the console. Also answers
          // the dashboard's 1.5s pings with a pong so the link latency stays live.
          try {
            const dc = peer.connect(controlId, { reliable: true });
            connRef.current = dc;
            dc.on("open", () => {
              setStatusMsg("Control channel bound — dashboard can speak through this phone.");
            });
            dc.on("data", (raw) => {
              const d = raw as { type?: string; text?: string; t?: number; on?: boolean };
              if (d?.type === "say" && typeof d.text === "string" && d.text.trim()) {
                try {
                  speakMale(d.text.trim());
                } catch {
                  /* TTS decorative */
                }
              } else if (d?.type === "ping" && typeof d.t === "number") {
                try {
                  dc.send({ type: "pong", t: d.t });
                } catch {
                  /* keep-alive best-effort */
                }
              }
            });
            dc.on("close", () => {
              if (connRef.current === dc) connRef.current = null;
            });
            dc.on("error", () => {
              if (connRef.current === dc) connRef.current = null;
            });
          } catch {
            /* data channel is best-effort; the media call still works */
          }
        }

        const call = peer.call(controlId, stream);
        call.on("stream", () => undefined); // dashboard sends nothing back
        call.on("close", () => {
          setStatus("closed");
          setStatusMsg("Link closed by the dashboard.");
        });
        call.on("error", (err: { type?: string; message?: string }) => {
          setStatus("error");
          setStatusMsg(`Call error: ${err?.type ?? err?.message ?? "unknown"}`);
        });
        setStatus("live");
        setStatusMsg("LIVE — streaming to the Argus dashboard.");
      });

      peer.on("error", (err: { type?: string; message?: string }) => {
        setStatus("error");
        setStatusMsg(
          `Link error: ${err?.type ?? err?.message ?? "unknown"} (is the dashboard's connect code armed?)`,
        );
      });
    } catch (e) {
      setStatus("error");
      setStatusMsg(`PeerJS unavailable: ${e instanceof Error ? e.message : "unknown"}`);
    }
  }, [room, code, facing]);

  const statusColor =
    status === "live"
      ? "text-[#00ff41]"
      : status === "error"
        ? "text-[#ff2d55]"
        : status === "starting"
          ? "text-[#ffb300]"
          : "text-[#00ff41]/60";

  return (
    <main className="relative flex min-h-dvh flex-col items-center gap-4 bg-[#050505] p-4 text-[#00ff41]">
      <div className="panel w-full max-w-md p-4">
        <div className="mb-3 flex items-center justify-between">
          <span className="panel-title">📡 ARGUS · MOBILE BROADCAST</span>
        </div>

        {!room && !code ? (
          <div className="space-y-2">
            <p className="text-[11px] leading-relaxed text-[#00ff41]/70">
              Enter the 6-character room code shown on the dashboard&apos;s “Connect Phone” panel.
            </p>
            <input
              value={roomInput}
              onChange={(e) => setRoomInput(e.target.value.toUpperCase())}
              placeholder="ROOM CODE"
              className="w-full border border-[#00ff41]/30 bg-black/70 p-2 text-center font-mono text-lg tracking-[0.3em] text-[#00ff41] outline-none"
            />
            <button
              className="btn btn-cyan w-full"
              onClick={() => setRoom(roomInput.trim().toUpperCase())}
              disabled={roomInput.trim().length < 4}
            >
              SET ROOM & CONTINUE
            </button>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex items-center justify-between text-[10px]">
              <span className="tracking-[0.2em] text-[#00ff41]/60">
                {code ? "CAMP" : "ROOM"}
              </span>
              <span className="font-mono text-[#00ff41]">{code ?? room}</span>
            </div>

            <div className="relative aspect-video w-full overflow-hidden border border-[#00ff41]/30 bg-black">
              <video ref={videoRef} className="h-full w-full object-cover" muted playsInline autoPlay />
              {/* Hidden sink for the operator's live WALKIE voice. Kept in the
                  tree (not display:none) so it reliably plays on every browser. */}
              <audio ref={audioRef} autoPlay playsInline className="pointer-events-none absolute h-px w-px opacity-0" />
              {status !== "live" && (
                <div className="absolute inset-0 flex items-center justify-center bg-black/40 text-[10px] tracking-[0.2em] text-[#00ff41]/60">
                  {status === "idle" ? "PRESS START TO PREVIEW" : statusMsg || "…"}
                </div>
              )}
              {status === "live" && (
                <div className="absolute left-2 top-2 flex items-center gap-1 bg-black/60 px-1.5 py-0.5">
                  <span className="blink text-[10px] font-bold text-[#ff2d55]">●</span>
                  <span className="text-[9px] text-[#ff2d55]">LIVE</span>
                </div>
              )}
              {walkieRx && (
                <div className="absolute right-2 top-2 flex items-center gap-1 bg-black/70 px-1.5 py-0.5">
                  <span className="blink text-[10px] font-bold text-amber-400">◀</span>
                  <span className="text-[9px] text-amber-300">WALKIE RX</span>
                </div>
              )}
            </div>

            <p className={`text-center text-[10px] tracking-[0.1em] ${statusColor}`}>{statusMsg}</p>

            <div className="flex flex-wrap gap-1.5">
              {status !== "live" && status !== "starting" && (
                <button className="btn btn-cyan flex-1" onClick={() => void start()}>
                  ▶ START BROADCAST
                </button>
              )}
              {(status === "live" || status === "starting") && (
                <button className="btn btn-red flex-1" onClick={stop}>
                  ■ STOP
                </button>
              )}
              <button
                className="btn flex-1"
                onClick={() => setFacing((f) => (f === "environment" ? "user" : "environment"))}
                disabled={status === "live" || status === "starting"}
                title="Switch camera"
              >
                ⟲ FLIP CAM
              </button>
            </div>

            <button
              className="btn w-full !text-[9px]"
              onClick={() => {
                stop();
                setRoom(null);
                setCode(null);
                setRoomInput("");
              }}
            >
              ✕ CHANGE ROOM
            </button>

            <p className="text-[9px] leading-relaxed tracking-[0.08em] text-[#00ff41]/45">
              Your camera + mic stream directly to the dashboard over an encrypted WebRTC link. Nothing is recorded or
              stored on any server.
            </p>
          </div>
        )}
      </div>
    </main>
  );
}
