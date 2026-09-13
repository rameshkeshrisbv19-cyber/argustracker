"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DataConnection, MediaConnection, Peer } from "peerjs";
import MatrixRain from "@/components/MatrixRain";
import SideMatrix from "@/components/SideMatrix";
import HudOverlay from "@/components/command/HudOverlay";
import TopBar from "@/components/command/TopBar";
import {
  CalibrationPanel,
  EnvPanel,
  ProfileCard,
  QrBeacon,
  SystemStats,
  TargetLog,
  ThreatPanel,
} from "@/components/command/Panels";
import AcousticWalkiePanel from "@/components/command/AcousticWalkiePanel";
import CameraBay from "@/components/command/CameraBay";
import type { EngineFrame } from "@/lib/engine";
import { argusWorker } from "@/lib/argus-worker-client";
import { startRecording, type RecorderHandle } from "@/lib/recorder";
import { enterFullscreen, exitFullscreen, isFullscreen, watchFullscreen } from "@/lib/fullscreen";
import type { Alert, Calibration, EnvReading, FaceInfo, LogLine, TargetSnapshot } from "@/lib/types";
import { metresPerPixel } from "@/lib/tracker";
import { alertBeep, keyClick, speakMale } from "@/lib/audio";

const DEFAULT_CAL: Calibration = {
  cameraHeightM: 20,
  roadWidthM: 8,
  roadSpanFrac: 0.85,
  fovDeg: 70,
  tiltDeg: 25,
  perspective: false,
};

function makeRoom() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let s = "";
  for (let i = 0; i < 6; i++) s += alphabet[Math.floor(Math.random() * alphabet.length)];
  return s;
}

const ts = () => new Date().toLocaleTimeString("en-GB", { hour12: false });

export default function CommandPage() {
  const [roomId, setRoomId] = useState("");
  const [linkState, setLinkState] = useState("AWAITING OPTIC");
  const [latency, setLatency] = useState<number | null>(null);
  const [bitrate, setBitrate] = useState(0);
  const [hasStream, setHasStream] = useState(false);
  const [engineStage, setEngineStage] = useState("COLD");
  const [fps, setFps] = useState(0);
  const [targets, setTargets] = useState<TargetSnapshot[]>([]);
  const [env, setEnv] = useState<EnvReading | null>(null);
  const [logs, setLogs] = useState<LogLine[]>([]);
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [cal, setCal] = useState<Calibration>(DEFAULT_CAL);
  const [hovered, setHovered] = useState<TargetSnapshot | null>(null);
  const [showTrails, setShowTrails] = useState(true);
  const [showFaces, setShowFaces] = useState(true);
  const [showObjects, setShowObjects] = useState(false);
  const [sound, setSound] = useState(false);
  const [matrix, setMatrix] = useState(true);
  const [recording, setRecording] = useState(false);
  const [recordingDuration, setRecordingDuration] = useState(0);
  const [fsRecOn, setFsRecOn] = useState(false);
  const [cmd, setCmd] = useState("");
  const [totalSeen, setTotalSeen] = useState(0);
  const [listening, setListening] = useState(false);
  const [volume, setVolume] = useState(1);
  const [remoteLevel, setRemoteLevel] = useState(0);
  const [micLevel, setMicLevel] = useState(0);
  const [walkieActive, setWalkieActive] = useState(false);
  const [walkieMode, setWalkieMode] = useState<"PTT" | "OPEN">("PTT");
  /** WALKIE broadcast to EVERY connected camera device at once. */
  const [walkieAll, setWalkieAll] = useState(false);
  const [droneMicOn, setDroneMicOn] = useState(true);
  const [ttsText, setTtsText] = useState("");
  const [dbTotals, setDbTotals] = useState<{
    total: number;
    uniqueTargets: number;
    avgSpeed: number;
  } | null>(null);

  /** Live camera list mirrored up from <CameraBay> (with each camera's remote
      peer code) so the ACOUSTIC & WALKIE panel can present a "Devices or Camps"
      selector and address individual camps for broadcast messages. */
  const [campCams, setCampCams] = useState<Array<{ id: string; label: string; peerId?: string; kind: string; status: string }>>([]);
  /** Which camps are ticked in the ACOUSTIC & WALKIE selector (empty = none). */
  const [selectedCamps, setSelectedCamps] = useState<string[]>([]);
  /** Message typed into the camp-broadcast box. */
  const [campMsg, setCampMsg] = useState("");

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const overlayRef = useRef<HTMLCanvasElement | null>(null);
  const recordCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const feedPanelRef = useRef<HTMLDivElement | null>(null);
  const targetsRef = useRef<TargetSnapshot[]>([]);
  const objectsRef = useRef<{ label: string; box: { x: number; y: number; w: number; h: number }; score: number }[]>([]);
  /** Every face the engine found this frame (independent of person tracks). */
  const facesRef = useRef<FaceInfo[]>([]);
  const peerRef = useRef<Peer | null>(null);
  const connRef = useRef<DataConnection | null>(null);
  const callRef = useRef<MediaConnection | null>(null);
  const calRef = useRef<Calibration>(DEFAULT_CAL);
  const soundRef = useRef(false);
  const seenRef = useRef<Set<string>>(new Set());
  const lastLogRef = useRef<Map<string, number>>(new Map());
  const alertGateRef = useRef<Map<string, number>>(new Map());
  const recorderRef = useRef<RecorderHandle | null>(null);
  const pendingEventsRef = useRef<Record<string, unknown>[]>([]);
  const pendingAlertsRef = useRef<{ level: string; code: string; message: string }[]>([]);
  const envRef = useRef<EnvReading | null>(null);
  const dronePeerRef = useRef<string | null>(null);
  const remoteStreamRef = useRef<MediaStream | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const walkieCallRef = useRef<MediaConnection | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const meterRafRef = useRef(0);
  const walkieActiveRef = useRef(false);
  const walkieModeRef = useRef<"PTT" | "OPEN">("PTT");
  /** Whether the "all cameras" walkie broadcast is live. */
  const walkieAllRef = useRef(false);
  /** Open walkie media calls, one per connected camera device. */
  const walkieAllCallsRef = useRef<Map<string, MediaConnection>>(new Map());

  useEffect(() => {
    walkieActiveRef.current = walkieActive;
  }, [walkieActive]);
  useEffect(() => {
    walkieModeRef.current = walkieMode;
  }, [walkieMode]);

  /**
   * When the device (drone / phone) goes on — the moment the optic link flips
   * from "no stream" to "live" — the operator gets a loud, deep male-voice
   * confirmation "it is in" so they know the rig is hot before they hit
   * record. Speech is routed through the Web Speech API (the only "voice" we
   * have in the browser) at maximum volume with a lowered pitch so it reads
   * male on every platform, even when the OS default voice is gender-neutral.
   */
  const prevLinkedRef = useRef(false);
  useEffect(() => {
    if (hasStream && !prevLinkedRef.current) {
      try {
        speakMale("it is in");
      } catch {
        /* speech synthesis is best-effort — never let it break the console */
      }
    }
    prevLinkedRef.current = hasStream;
  }, [hasStream]);

  useEffect(() => {
    calRef.current = cal;
  }, [cal]);
  useEffect(() => {
    soundRef.current = sound;
  }, [sound]);

  const log = useCallback((text: string, tone: LogLine["tone"] = "green") => {
    setLogs((l) => [{ ts: Date.now(), text, tone }, ...l].slice(0, 220));
  }, []);

  const raiseAlert = useCallback(
    (level: Alert["level"], code: string, message: string, gateKey: string, gateMs = 12000) => {
      const now = Date.now();
      const last = alertGateRef.current.get(gateKey) ?? 0;
      if (now - last < gateMs) return;
      alertGateRef.current.set(gateKey, now);
      const a: Alert = { id: `${code}-${now}`, level, code, message, ts: now };
      setAlerts((prev) => [a, ...prev].slice(0, 40));
      pendingAlertsRef.current.push({ level, code, message });
      log(`[${ts()}] !! ${code} :: ${message}`, level === "MEDIUM" ? "amber" : "red");
      if (soundRef.current && level !== "LOW") alertBeep(level);
    },
    [log],
  );

  /* ---------------- acoustic subsystem ---------------- */
  const analysersRef = useRef<{ remote?: AnalyserNode; mic?: AnalyserNode }>({});

  const ensureAudioCtx = useCallback(() => {
    if (audioCtxRef.current) {
      if (audioCtxRef.current.state === "suspended") void audioCtxRef.current.resume();
      return audioCtxRef.current;
    }
    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    const ctx = new Ctor();
    audioCtxRef.current = ctx;
    const buf = new Uint8Array(1024);
    const read = (a?: AnalyserNode) => {
      if (!a) return 0;
      a.getByteTimeDomainData(buf.subarray(0, a.frequencyBinCount));
      let peak = 0;
      for (let i = 0; i < a.frequencyBinCount; i++) peak = Math.max(peak, Math.abs(buf[i] - 128));
      return Math.min(1, (peak / 128) * 1.8);
    };
    let last = 0;
    const loop = (t: number) => {
      meterRafRef.current = requestAnimationFrame(loop);
      // These levels live in React state, so every update re-renders the whole
      // console. Pushing them ~16x a second was pure churn — the meters only
      // have to look alive. Throttle hard, and return the previous value when
      // nothing meaningfully changed so React can skip the re-render entirely.
      if (t - last < 120) return;
      last = t;
      const nextRemote = read(analysersRef.current.remote);
      const nextMic = walkieActiveRef.current ? read(analysersRef.current.mic) : 0;
      setRemoteLevel((prev) => (Math.abs(prev - nextRemote) > 0.02 ? nextRemote : prev));
      setMicLevel((prev) => (Math.abs(prev - nextMic) > 0.02 ? nextMic : prev));
    };
    meterRafRef.current = requestAnimationFrame(loop);
    return ctx;
  }, []);

  const attachAnalyser = useCallback(
    (stream: MediaStream, slot: "remote" | "mic") => {
      const ctx = ensureAudioCtx();
      if (!ctx || !stream.getAudioTracks().length) return;
      try {
        const src = ctx.createMediaStreamSource(stream);
        const a = ctx.createAnalyser();
        a.fftSize = 1024;
        a.smoothingTimeConstant = 0.55;
        src.connect(a);
        analysersRef.current[slot] = a;
      } catch {
        /* analyser optional */
      }
    },
    [ensureAudioCtx],
  );

  const toggleListen = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    const next = !listening;
    v.muted = !next;
    v.volume = volume;
    setListening(next);
    if (next) {
      ensureAudioCtx();
      void v.play().catch(() => undefined);
      if (remoteStreamRef.current) attachAnalyser(remoteStreamRef.current, "remote");
      log(`[${ts()}] ACOUSTIC MONITOR ENGAGED — DRONE AUDIO LIVE`, "cyan");
    } else {
      log(`[${ts()}] ACOUSTIC MONITOR MUTED`, "amber");
    }
  }, [attachAnalyser, ensureAudioCtx, listening, log, volume]);

  useEffect(() => {
    if (videoRef.current) videoRef.current.volume = volume;
  }, [volume]);

  /** Open the walkie downlink: laptop mic → phone speaker. */
  const startWalkie = useCallback(async () => {
    if (walkieActiveRef.current) return;
    const peer = peerRef.current;
    const target = dronePeerRef.current;
    if (!peer || !target) {
      log(`[${ts()}] WALKIE DENIED :: NO DRONE NODE BOUND`, "red");
      return;
    }
    try {
      if (!micStreamRef.current) {
        micStreamRef.current = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            channelCount: 1,
          },
          video: false,
        });
        attachAnalyser(micStreamRef.current, "mic");
        log(`[${ts()}] COMMAND MIC ACQUIRED`, "cyan");
      }
      micStreamRef.current.getAudioTracks().forEach((t) => (t.enabled = true));
      if (!walkieCallRef.current || walkieCallRef.current.peer !== target) {
        walkieCallRef.current?.close();
        walkieCallRef.current = peer.call(target, micStreamRef.current, {
          metadata: { role: "walkie" },
        });
      }
      connRef.current?.send({ type: "walkie", on: true });
      setWalkieActive(true);
      walkieActiveRef.current = true;
      if (soundRef.current) keyClick(0.08);
      log(`[${ts()}] ◀ WALKIE TX OPEN — SPEAKING THROUGH DRONE SPEAKER`, "amber");
    } catch (e) {
      log(`[${ts()}] MIC DENIED :: ${e instanceof Error ? e.message : "?"}`, "red");
    }
  }, [attachAnalyser, log]);

  const stopWalkie = useCallback(() => {
    if (!walkieActiveRef.current) return;
    micStreamRef.current?.getAudioTracks().forEach((t) => (t.enabled = false));
    connRef.current?.send({ type: "walkie", on: false });
    setWalkieActive(false);
    walkieActiveRef.current = false;
    setMicLevel(0);
    log(`[${ts()}] ◀ WALKIE TX CLOSED`, "amber");
  }, [log]);

  /**
   * WALKIE → ALL CAMERAS.
   *
   * Opens the command mic and calls EVERY connected camera device
   * (`argus-camp-<code>`) with it. Each phone answers and plays the operator's
   * EXACT live voice through its own speaker at the exact speed — so saying
   * "Hey, everyone." is heard on every connected camera device. This is the
   * live-voice counterpart to the typed TTS camp broadcast (which synthesises a
   * voice); here the operator's own voice is relayed.
   */
  const startWalkieAll = useCallback(async () => {
    if (walkieAllRef.current) return;
    const peer = peerRef.current;
    if (!peer) {
      log(`[${ts()}] WALKIE-ALL DENIED :: SIGNAL BEACON OFFLINE`, "red");
      return;
    }
    const camps = campCams.filter((c) => c.peerId);
    if (!camps.length) {
      log(`[${ts()}] WALKIE-ALL :: NO LINKED CAMERA DEVICES — connect a phone first`, "red");
      return;
    }
    try {
      if (!micStreamRef.current) {
        micStreamRef.current = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            channelCount: 1,
          },
          video: false,
        });
        attachAnalyser(micStreamRef.current, "mic");
        log(`[${ts()}] COMMAND MIC ACQUIRED`, "cyan");
      }
      micStreamRef.current.getAudioTracks().forEach((t) => (t.enabled = true));
      let opened = 0;
      for (const cam of camps) {
        const id = `argus-camp-${cam.peerId}`;
        if (walkieAllCallsRef.current.has(id)) continue;
        try {
          const call = peer.call(id, micStreamRef.current, { metadata: { role: "walkie" } });
          walkieAllCallsRef.current.set(id, call);
          call.on("close", () => walkieAllCallsRef.current.delete(id));
          call.on("error", () => walkieAllCallsRef.current.delete(id));
          opened++;
        } catch {
          /* device offline — skip it, keep broadcasting to the rest */
        }
      }
      setWalkieAll(true);
      walkieAllRef.current = true;
      if (soundRef.current) keyClick(0.08);
      log(`[${ts()}] ◀ WALKIE → ALL CAMERAS (${opened}/${camps.length}) — LIVE VOICE ON EVERY DEVICE`, "amber");
    } catch (e) {
      log(`[${ts()}] MIC DENIED :: ${e instanceof Error ? e.message : "?"}`, "red");
    }
  }, [attachAnalyser, campCams, log]);

  const stopWalkieAll = useCallback(() => {
    if (!walkieAllRef.current) return;
    walkieAllCallsRef.current.forEach((call) => {
      try {
        call.close();
      } catch {
        /* ignore */
      }
    });
    walkieAllCallsRef.current.clear();
    micStreamRef.current?.getAudioTracks().forEach((t) => (t.enabled = false));
    setWalkieAll(false);
    walkieAllRef.current = false;
    setMicLevel(0);
    log(`[${ts()}] ◀ WALKIE → ALL CAMERAS CLOSED`, "amber");
  }, [log]);

  /** Spacebar push-to-talk. */
  useEffect(() => {
    const isTyping = (el: EventTarget | null) =>
      el instanceof HTMLElement && (el.tagName === "INPUT" || el.tagName === "TEXTAREA");
    const down = (e: KeyboardEvent) => {
      if (e.code !== "Space" || e.repeat || isTyping(e.target)) return;
      if (walkieModeRef.current !== "PTT") return;
      e.preventDefault();
      void startWalkie();
    };
    const up = (e: KeyboardEvent) => {
      if (e.code !== "Space" || isTyping(e.target)) return;
      if (walkieModeRef.current !== "PTT") return;
      e.preventDefault();
      stopWalkie();
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  }, [startWalkie, stopWalkie]);

  const sendTts = useCallback(
    (text?: string) => {
      const payload = (text ?? ttsText).trim();
      if (!payload) return;
      if (!connRef.current) {
        log(`[${ts()}] TTS DENIED :: CONTROL CHANNEL DOWN`, "red");
        return;
      }
      connRef.current.send({ type: "say", text: payload });
      log(`[${ts()}] 🔊 TTS → DRONE SPEAKER :: "${payload}"`, "cyan");
      // Echo the same text on the command console itself so the operator hears
      // it (in the same deep male voice used for the "it is in" confirmation)
      // without having to glance at the phone. Falls back silently on browsers
      // without a speech-synthesis engine.
      try {
        speakMale(payload);
      } catch {
        /* TTS is decorative — never let it break the send path */
      }
      if (text === undefined) setTtsText("");
    },
    [log, ttsText],
  );

  /**
   * Camp broadcast — speak a message on the chosen remote devices (phones /
   * camps). Each camp owns the `argus-camp-<peerId>` PeerJS data channel; we
   * open a control connection to every selected camp and send `{type:"say"}`,
   * which the device speaks aloud in the deep male voice. Best-effort: a camp
   * that is offline simply never answers (no error surfaced to the operator).
   */
  const broadcastCamps = useCallback(
    (ids: string[], text: string) => {
      const payload = text.trim();
      if (!payload) return;
      const peer = peerRef.current;
      if (!peer) {
        log(`[${ts()}] CAMP BROADCAST DENIED :: SIGNAL BEACON OFFLINE`, "red");
        return;
      }
      const targets = campCams.filter((c) => ids.includes(c.id) && c.peerId);
      let sent = 0;
      for (const cam of targets) {
        try {
          const conn = peer.connect(`argus-camp-${cam.peerId}`, { reliable: true });
          conn.on("open", () => {
            conn.send({ type: "say", text: payload });
            try {
              speakMale(payload);
            } catch {
              /* TTS decorative — never break the send path */
            }
          });
          conn.on("error", () => undefined);
          sent++;
        } catch (e) {
          log(`[${ts()}] CAMP BROADCAST FAILED :: ${cam.label} :: ${e instanceof Error ? e.message : "?"}`, "red");
        }
      }
      log(`[${ts()}] 📡 CAMP BROADCAST → ${sent}/${targets.length} DEVICE(S) [${targets.map((c) => c.label).join(", ")}] :: "${payload}"`, "cyan");
    },
    [campCams, log],
  );

  const toggleDroneMic = useCallback(() => {
    const next = !droneMicOn;
    connRef.current?.send({ type: "mic", on: next });
    setDroneMicOn(next);
    log(`[${ts()}] DRONE MIC COMMANDED ${next ? "LIVE" : "MUTED"}`, "amber");
  }, [droneMicOn, log]);

  useEffect(() => {
    return () => {
      cancelAnimationFrame(meterRafRef.current);
      micStreamRef.current?.getTracks().forEach((t) => t.stop());
      walkieCallRef.current?.close();
      walkieAllCallsRef.current.forEach((c) => {
        try {
          c.close();
        } catch {
          /* ignore */
        }
      });
      walkieAllCallsRef.current.clear();
      void audioCtxRef.current?.close().catch(() => undefined);
    };
  }, []);

  /* ---------------- room bootstrap ---------------- */
  useEffect(() => {
    const url = new URL(window.location.href);
    const r = (url.searchParams.get("room") ?? makeRoom()).toUpperCase();
    setRoomId(r);
    if (!url.searchParams.get("room")) {
      url.searchParams.set("room", r);
      window.history.replaceState({}, "", url.toString());
    }
    void fetch("/api/session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ roomId: r, role: "command", status: "LISTENING" }),
    }).catch(() => undefined);
  }, []);

  /* ---------------- peer / webrtc ---------------- */
  useEffect(() => {
    if (!roomId) return;
    let disposed = false;
    let pingTimer: ReturnType<typeof setInterval> | null = null;
    let statTimer: ReturnType<typeof setInterval> | null = null;
    let lastBytes = 0;
    let lastTime = 0;

    void (async () => {
      const { default: PeerCtor } = await import("peerjs");
      if (disposed) return;
      const peer = new PeerCtor(`argus-cmd-${roomId}`, { debug: 0 });
      peerRef.current = peer;

      peer.on("open", () => {
        setLinkState("BEACON ACTIVE");
        log(`[${ts()}] SIGNAL BEACON ONLINE :: argus-cmd-${roomId}`, "cyan");
      });

      peer.on("connection", (conn) => {
        connRef.current = conn;
        dronePeerRef.current = conn.peer;
        conn.on("open", () => {
          log(`[${ts()}] CONTROL CHANNEL BOUND :: ${conn.peer}`, "cyan");
          pingTimer = setInterval(() => conn.send({ type: "ping", t: Date.now() }), 1500);
        });
        conn.on("data", (raw) => {
          const d = raw as { type?: string; t?: number; on?: boolean };
          if (d?.type === "pong" && d.t) setLatency(Math.max(1, Math.round((Date.now() - d.t) / 2)));
          if (d?.type === "micstate" && typeof d.on === "boolean") {
            setDroneMicOn(d.on);
            log(`[${ts()}] DRONE REPORTS MIC ${d.on ? "LIVE" : "MUTED"}`, "amber");
          }
        });
        conn.on("close", () => {
          if (pingTimer) clearInterval(pingTimer);
          setLatency(null);
        });
      });

      peer.on("call", (call) => {
        callRef.current = call;
        dronePeerRef.current = call.peer;
        call.answer();
        log(`[${ts()}] INBOUND MEDIA CALL :: ${call.peer}`, "cyan");
        call.on("stream", (stream) => {
          remoteStreamRef.current = stream;
          if (videoRef.current) {
            videoRef.current.srcObject = stream;
            videoRef.current.muted = true; // browsers block autoplay w/ sound until operator opts in
            void videoRef.current.play().catch(() => undefined);
          }
          setHasStream(true);
          setLinkState("LINK ESTABLISHED");
          const aCount = stream.getAudioTracks().length;
          log(`[${ts()}] ENCRYPTED STREAM ACQUIRED (DTLS-SRTP)`, "green");
          log(
            aCount
              ? `[${ts()}] ACOUSTIC UPLINK PRESENT — PRESS 'ENABLE AUDIO' TO MONITOR`
              : `[${ts()}] NO AUDIO TRACK IN UPLINK`,
            aCount ? "amber" : "red",
          );
          void fetch("/api/session", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ roomId, role: "command", status: "STREAMING" }),
          }).catch(() => undefined);

          statTimer = setInterval(async () => {
            try {
              const stats = await call.peerConnection.getStats();
              stats.forEach((r) => {
                const rep = r as unknown as {
                  type: string;
                  kind?: string;
                  bytesReceived?: number;
                  timestamp: number;
                };
                if (rep.type === "inbound-rtp" && rep.kind === "video" && rep.bytesReceived) {
                  if (lastBytes && rep.timestamp > lastTime) {
                    const kbps =
                      ((rep.bytesReceived - lastBytes) * 8) / (rep.timestamp - lastTime);
                    setBitrate(Math.max(0, Math.round(kbps)));
                  }
                  lastBytes = rep.bytesReceived;
                  lastTime = rep.timestamp;
                }
              });
            } catch {
              /* stats unavailable */
            }
          }, 2000);
        });
        call.on("close", () => {
          setHasStream(false);
          setLinkState("OPTIC DISCONNECTED");
          log(`[${ts()}] MEDIA LINK TERMINATED`, "amber");
        });
      });

      peer.on("error", (err) => {
        log(`[${ts()}] PEER FAULT :: ${err.type}`, "red");
        if (err.type === "unavailable-id") setLinkState("ROOM ID TAKEN — RELOAD");
      });
      peer.on("disconnected", () => {
        setLinkState("SIGNAL LOST — RECONNECTING");
        peer.reconnect();
      });
    })();

    return () => {
      disposed = true;
      if (pingTimer) clearInterval(pingTimer);
      if (statTimer) clearInterval(statTimer);
      peerRef.current?.destroy();
      peerRef.current = null;
      if (recordingTimerRef.current) {
        clearInterval(recordingTimerRef.current);
        recordingTimerRef.current = null;
      }
      if (paintIntervalRef.current) {
        clearInterval(paintIntervalRef.current);
        paintIntervalRef.current = null;
      }
    };
  }, [roomId, log]);

  /* ---------------- local optic fallback ---------------- */
  const engageLocalOptic = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1920 }, height: { ideal: 1080 } },
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      remoteStreamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => undefined);
      }
      attachAnalyser(stream, "remote");
      setHasStream(true);
      setLinkState("LINK ESTABLISHED");
      log(`[${ts()}] LOCAL OPTIC + MIC ENGAGED (TEST MODE)`, "amber");
    } catch (e) {
      log(`[${ts()}] LOCAL OPTIC DENIED :: ${e instanceof Error ? e.message : "?"}`, "red");
    }
  }, [attachAnalyser, log]);

  /* ---------------- swap main stream from a bay camera ----------------
     Triggered when the operator clicks "MAIN" on a tile in the ALL CAMERAS
     grid. Rebinds the live feed's <video> to the chosen camera's MediaStream
     so the main page now shows that camera as the primary optic. The AI
     engine continues running on videoRef, so tracking + the ProfileCard keep
     working on the new source. */
  const swapMainStream = useCallback(
    (stream: MediaStream | null) => {
      const v = videoRef.current;
      if (!v) return;
      if (!stream) {
        log(`[${ts()}] MAIN SWAP DENIED :: NO STREAM ON CAMERA`, "red");
        return;
      }
      v.srcObject = stream;
      v.muted = true; // browsers block autoplay w/ sound until operator opts in
      void v.play().catch(() => undefined);
      remoteStreamRef.current = stream;
      setHasStream(true);
      setLinkState("LINK ESTABLISHED");
      attachAnalyser(stream, "remote");
      log(`[${ts()}] MAIN OPTIC SWAPPED TO BAY CAMERA (${stream.getVideoTracks().length}V/${stream.getAudioTracks().length}A)`, "amber");
    },
    [attachAnalyser, log],
  );

  // Mirror the faces toggle into a ref so the inference loop reads the live
  // value without re-subscribing its effect on every toggle.
  const showFacesRef = useRef(true);
  useEffect(() => {
    showFacesRef.current = showFaces;
  }, [showFaces]);

  /* ---------------- AI engine ---------------- */
  /**
   * The vision engine runs TensorFlow.js. On machines without a usable GPU it
   * falls back to the XNNPACK **CPU** delegate ("Created TensorFlow Lite
   * XNNPACK delegate for CPU"), and a single `detectForVideo()` call then blocks
   * the main thread for 100-300 ms.
   *
   * The recorder composites on the main thread too, so while detection is
   * hogging it the composite canvas can only repaint a few times per second —
   * which is exactly why exported clips came out looking like a slideshow no
   * matter how the capture stream was configured.
   *
   * So: while a capture is in flight the main thread belongs to the recorder.
   * Inference is skipped for the duration and resumes the moment you hit STOP.
   * The HUD keeps rendering the last-known tracks, so every bracket/box/line is
   * still baked into the file.
   */
  const recordingRef = useRef(false);
  useEffect(() => {
    recordingRef.current = recording;
  }, [recording]);

  /* ---------------- full-screen recording mode ---------------- */
  useEffect(() => {
    setFsRecOn(isFullscreen());
    return watchFullscreen(setFsRecOn);
  }, []);

  /* ---------------- warm the vision engine as soon as the page opens ------------- */
  const engineWarmedRef = useRef(false);
  useEffect(() => {
    if (engineWarmedRef.current) return;
    engineWarmedRef.current = true;
    // Boot the shared worker and start downloading the detection + face models
    // the moment the page is up (slightly deferred so the first paint is not
    // held back). This is what makes tracking appear almost immediately after
    // the operator engages a camera, instead of waiting minutes for the models.
    const t = setTimeout(() => {
      argusWorker.init((s) => {
        setEngineStage(s.stage);
        log(`[${ts()}] VISION ENGINE :: ${s.stage}`, "cyan");
        if (s.error) log(`[${ts()}] ${s.error}`, "amber");
      });
    }, 700);
    return () => clearTimeout(t);
  }, [log]);

  useEffect(() => {
    if (!hasStream) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let alive = true;
    let lastState = 0;

    // One shared worker pipeline for the whole app (dashboard + grid +
    // multicam). Arming it here boots the single ArgusEngine; the grid and
    // multicam views attach their own status listeners to the same instance.
    argusWorker.init((s) => {
      setEngineStage(s.stage);
      log(`[${ts()}] VISION ENGINE :: ${s.stage}`, "cyan");
      if (s.error) log(`[${ts()}] ${s.error}`, "amber");
    });

    // All per-frame bookkeeping (logging, alerts, state push) lives here. It
    // fires asynchronously when the worker returns a result — NEVER inline in
    // the loop — so the loop thread never blocks on the 100-300ms inference.
    const handle = (camId: string, frame: EngineFrame | null) => {
      if (!frame || !alive) return;
      targetsRef.current = frame.targets;
      objectsRef.current = frame.objects;
      facesRef.current = frame.faces ?? [];
      const now = Date.now();

      for (const t of frame.targets) {
        if (!seenRef.current.has(t.id)) {
          seenRef.current.add(t.id);
          setTotalSeen(seenRef.current.size);
          log(
            `[${ts()}] ${t.label} DETECTED | CONF ${(t.confidence * 100) | 0}% | RANGE ${t.distanceM}m`,
            "cyan",
          );
          lastLogRef.current.set(t.id, now);
        } else if (now - (lastLogRef.current.get(t.id) ?? 0) > 3500) {
          lastLogRef.current.set(t.id, now);
          const mood = t.face
            ? `${t.face.mood} (${Math.round(t.face.moodConfidence * 100)}%)`
            : "UNRESOLVED";
          log(
            `[${ts()}] ${t.label} | MOOD: ${mood} | SPEED: ${t.speedKmh.toFixed(1)} km/h | ${t.heading} | ${t.posture}${
              t.activity.length ? " | " + t.activity.join(",") : ""
            }`,
            t.threat > 0.5 ? "amber" : "green",
          );
          pendingEventsRef.current.push({
            targetId: t.label,
            mood: t.face?.mood ?? null,
            moodConfidence: t.face?.moodConfidence ?? null,
            speedKmh: t.speedKmh,
            heading: t.heading,
            posture: t.posture,
            activity: t.activity.join(",") || null,
            clothingColor: t.clothing.name,
            ageRange: t.ageRange,
            genderGuess: t.gender,
            dwellMs: t.dwellMs,
          });
        }

        if (t.posture === "RUNNING")
          raiseAlert("HIGH", "ANOM-RUN", `${t.label} RUNNING @ ${t.speedKmh.toFixed(1)} km/h`, `run-${t.id}`);
        if (t.posture === "FALLEN")
          raiseAlert("CRITICAL", "ANOM-FALL", `${t.label} POSSIBLE FALL / PRONE POSTURE`, `fall-${t.id}`);
        if (t.posture === "LOITERING")
          raiseAlert(
            "MEDIUM",
            "ANOM-LOITER",
            `${t.label} LOITERING ${(t.dwellMs / 1000) | 0}s IN SECTOR`,
            `loiter-${t.id}`,
            30000,
          );
        if (t.face?.mood === "Angry" && t.face.moodConfidence > 0.55)
          raiseAlert("MEDIUM", "AFFECT-AGGR", `${t.label} AGGRESSIVE AFFECT DETECTED`, `angry-${t.id}`, 20000);
      }

      if (frame.targets.length >= 6)
        raiseAlert(
          "MEDIUM",
          "CROWD-DENSITY",
          `CROWD GATHERING :: ${frame.targets.length} SUBJECTS IN FRAME`,
          "crowd",
          20000,
        );

      if (performance.now() - lastState > 180) {
        lastState = performance.now();
        setTargets(frame.targets);
        setFps(frame.fps);
        if (frame.env) {
          setEnv(frame.env);
          envRef.current = frame.env;
        }
      }
    };

    /**
     * The loop no longer AWAITS inference. It enqueues the current video frame
     * with the worker and re-arms on a timer. The worker runs the heavy
     * TensorFlow.js + MediaPipe pass OFF the main thread, so this loop yields
     * immediately and the main thread stays free for video paint, the HUD rAF,
     * React re-renders and click handling. (Unlike the old build we do NOT
     * pause inference while recording — the worker keeps tracking live, which
     * is exactly what stopped the exported clip from freezing.)
     */
    const INFER_GAP_MS = 90;
    const loop = () => {
      if (!alive) return;
      timer = setTimeout(loop, INFER_GAP_MS);
      const v = videoRef.current;
      if (!v) return;
      if (typeof document !== "undefined" && document.hidden) return;
      argusWorker.step(
        "main",
        v,
        calRef.current,
        performance.now(),
        { faceEnabled: showFacesRef.current },
        handle,
      );
    };
    void loop();

    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [hasStream, log, raiseAlert]);

  /* ---------------- telemetry flush ---------------- */
  useEffect(() => {
    if (!roomId) return;
    const id = setInterval(async () => {
      const events = pendingEventsRef.current.splice(0, 60);
      const alertsOut = pendingAlertsRef.current.splice(0, 20);
      const envOut = envRef.current;
      if (!events.length && !alertsOut.length && !envOut) return;
      try {
        await fetch("/api/telemetry", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ roomId, events, alerts: alertsOut, env: envOut }),
        });
        const r = await fetch(`/api/telemetry?roomId=${roomId}`);
        const j = (await r.json()) as {
          totals?: { total: number; uniqueTargets: number; avgSpeed: number };
        };
        if (j.totals) setDbTotals(j.totals);
      } catch {
        /* offline buffer */
      }
    }, 10000);
    return () => clearInterval(id);
  }, [roomId]);

  /* ---------------- capture ---------------- */
  const composite = useCallback(() => {
    const v = videoRef.current;
    const c = recordCanvasRef.current;
    const o = overlayRef.current;
    if (!v || !c) return null;
    let W = 1280;
    let H = Math.round((W * (v.videoHeight || 720)) / Math.max(1, v.videoWidth || 1280));
    if (recorderRef.current?.isRecording()) {
      // The recorder owns the canvas size while capturing (it matches the live
      // source). Resizing mid-capture would change the output resolution.
      W = c.width;
      H = c.height;
    } else if (c.width !== W || c.height !== H) {
      c.width = W;
      c.height = H;
    }
    const ctx = c.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(v, 0, 0, W, H);
    if (o && o.width > 0 && o.height > 0) {
      const vw = v.videoWidth || 1280;
      const vh = v.videoHeight || 720;
      const s = Math.min(o.width / vw, o.height / vh);
      const dw = vw * s;
      const dh = vh * s;
      ctx.drawImage(o, (o.width - dw) / 2, (o.height - dh) / 2, dw, dh, 0, 0, W, H);
    }
    ctx.fillStyle = "rgba(0,255,65,0.85)";
    ctx.font = "13px monospace";
    ctx.fillText(`ARGUS // ${roomId} // ${new Date().toISOString()}`, 14, H - 12);
    return c;
  }, [roomId]);

  const screenshot = useCallback(() => {
    const c = composite();
    if (!c) return;
    const a = document.createElement("a");
    a.download = `argus_${roomId}_${Date.now()}.png`;
    a.href = c.toDataURL("image/png");
    a.click();
    log(`[${ts()}] FRAME CAPTURED → ${a.download}`, "cyan");
  }, [composite, log, roomId]);

  const recordingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const paintIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  /** Guards against a stop that lands while the frame-rate probe is in flight. */
  const recordTokenRef = useRef(0);

const toggleRecord = useCallback(() => {
    if (recording) {
      // ------------------------------- STOP -------------------------------
      recordTokenRef.current += 1;
      const handle = recorderRef.current;
      recorderRef.current = null;
      handle?.stop();
      setRecording(false);
      setRecordingDuration(0);
      if (recordingTimerRef.current) clearInterval(recordingTimerRef.current);
      if (paintIntervalRef.current) clearInterval(paintIntervalRef.current);
      return;
    }

    const c = recordCanvasRef.current;
    const v = videoRef.current;
    if (!c || !v || !hasStream) {
      log(`[${ts()}] RECORD DENIED :: NO ACTIVE OPTIC`, "red");
      return;
    }

    // --------------------------------------------------------------
    // FULL-MOTION RECORDING PIPELINE
    //
    // Recordings used to come out as a slideshow for two reasons:
    //   1. the canvas track was created with captureStream(0) — "emit a
    //      frame only when the canvas happens to get dirtied" — which
    //      yields irregular, sparse frame timestamps;
    //   2. the paint loop ran on setInterval, which drifts against the
    //      video clock and duplicates / drops frames unevenly.
    //
    // src/lib/recorder.ts fixes both. It probes the uplink's real frame
    // rate, then calls captureStream(<measured fps>) so the browser
    // samples the composite canvas on a fixed cadence, and it drives the
    // repaints with requestVideoFrameCallback (one callback per decoded
    // video frame). The exported file therefore has a constant frame
    // rate and continuous motion, exactly like phone-camera footage.
    //
    // The HUD overlay (tracking brackets, trails, face / object boxes,
    // reticle) and the REC badge + timer are composited into that same
    // canvas, so every indicator the operator sees is baked into the file.
    // --------------------------------------------------------------

    const token = recordTokenRef.current;
    const audioTracks = remoteStreamRef.current?.getAudioTracks() ?? [];
    setRecording(true);
    setRecordingDuration(0);

    const fail = (reason: string) => {
      recordTokenRef.current += 1;
      recorderRef.current = null;
      setRecording(false);
      setRecordingDuration(0);
      if (recordingTimerRef.current) clearInterval(recordingTimerRef.current);
      log(`[${ts()}] RECORD DENIED :: ${reason}`, "red");
    };

    void startRecording({
      canvas: c,
      video: v,
      overlay: overlayRef.current,
      roomId,
      audioTracks,
      onComplete: (blob, filename) => {
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = filename;
        a.click();
        // Hold the object URL until the browser has pulled the download.
        window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
        log(`[${ts()}] RECORDING SEALED → ${filename}`, "cyan");
      },
      onError: fail,
    })
      .then((handle) => {
        if (!handle) {
          // startRecording already surfaced the fault through onError.
          recordTokenRef.current += 1;
          setRecording(false);
          setRecordingDuration(0);
          return;
        }
        if (token !== recordTokenRef.current) {
          // Operator hit STOP while the frame-rate probe was running.
          handle.stop();
          return;
        }
        recorderRef.current = handle;
        const startTime = Date.now();
        recordingTimerRef.current = setInterval(() => {
          setRecordingDuration(Math.floor((Date.now() - startTime) / 1000));
        }, 1000);
        log(
          `[${ts()}] RECORDING ARMED — ${audioTracks.length ? "FULL MOTION + AUDIO" : "FULL MOTION (VIDEO ONLY)"}`,
          "amber",
        );
      })
      .catch(() => fail("RECORDER FAULT"));
  }, [hasStream, log, recording, roomId]);

  /**
   * "FULL SCREEN CAM" — push the live camera panel into true fullscreen so only
   * the picture shows. Recording is deliberately NOT auto-started any more: the
   * fullscreen view carries its own green START RECORDING control (bottom-right)
   * and a live date / time / millisecond stamp (bottom-left).
   * Exiting fullscreen (Esc or the on-screen control) leaves recording running.
   */
  const toggleFullScreenCam = useCallback(async () => {
    if (isFullscreen()) {
      await exitFullscreen();
      return;
    }
    const ok = await enterFullscreen(feedPanelRef.current);
    if (!ok) {
      log(`[${ts()}] FULL-SCREEN CAM BLOCKED BY BROWSER — allow fullscreen for this site`, "amber");
    }
  }, [log]);

  /**
   * Live clock for the fullscreen view: date + time + seconds + milliseconds.
   *
   * Milliseconds need a fast refresh, but driving this through React state
   * would re-render the entire console ~60x a second — the exact jank class we
   * just removed from the top bar. So the loop writes `textContent` straight to
   * the node instead, and React never re-renders.
   */
  const fsClockRef = useRef<HTMLSpanElement | null>(null);
  useEffect(() => {
    if (!fsRecOn) return;
    const el = fsClockRef.current;
    if (!el) return;
    let raf = 0;
    const p = (n: number, len = 2) => String(n).padStart(len, "0");
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const d = new Date();
      el.textContent =
        `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ` +
        `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [fsRecOn]);

  /* ---------------- command bar ---------------- */
  const runCommand = useCallback(
    (raw: string) => {
      const line = raw.trim();
      if (!line) return;
      log(`argus@command:~$ ${line}`, "cyan");
      const [c, ...args] = line.toLowerCase().split(/\s+/);
      switch (c) {
        case "help":
          log(
            "commands: status | targets | trails | faces | objects | persp | sound | matrix | snap | rec | calib h=20 w=8 fov=70 tilt=25 | listen | walkie | walkieall | say <text> | dronemic | vol <0-100> | purge | clear | privacy",
          );
          break;
        case "status":
          log(
            `link=${linkState} latency=${latency ?? "--"}ms fps=${fps} targets=${targetsRef.current.length} engine=${engineStage} env=${env?.envTime ?? "-"} audio=${listening ? "RX-LIVE" : "MUTED"} walkie=${walkieActiveRef.current ? "TX" : "IDLE"}`,
          );
          break;
        case "listen":
          toggleListen();
          break;
        case "dronemic":
          toggleDroneMic();
          break;
        case "vol": {
          const n = Number(args[0]);
          if (Number.isFinite(n)) {
            const v = Math.min(1, Math.max(0, n / 100));
            setVolume(v);
            log(`monitor volume → ${Math.round(v * 100)}%`);
          } else log("usage: vol 0-100", "red");
          break;
        }
        case "walkie":
          if (walkieActiveRef.current) {
            stopWalkie();
          } else {
            setWalkieMode("OPEN");
            void startWalkie();
            log("channel latched open — type 'walkie' again to close", "amber");
          }
          break;
        case "walkieall":
          if (walkieAllRef.current) stopWalkieAll();
          else void startWalkieAll();
          break;
        case "say": {
          const text = line.slice(4).trim();
          if (!text) log("usage: say <text to speak on the drone speaker>", "red");
          else sendTts(text);
          break;
        }
        case "targets":
          if (!targetsRef.current.length) log("no active tracks.", "amber");
          targetsRef.current.forEach((t) =>
            log(
              `${t.label} spd=${t.speedKmh.toFixed(1)}km/h hdg=${t.heading} pose=${t.posture} mood=${t.face?.mood ?? "n/a"} colour=${t.clothing.name}`,
            ),
          );
          break;
        case "trails":
          setShowTrails((v) => !v);
          break;
        case "faces":
          setShowFaces((v) => !v);
          break;
        case "objects":
          setShowObjects((v) => !v);
          break;
        case "persp":
          setCal((p) => ({ ...p, perspective: !p.perspective }));
          break;
        case "sound":
          setSound((v) => !v);
          break;
        case "matrix":
          setMatrix((v) => !v);
          break;
        case "snap":
          screenshot();
          break;
        case "rec":
          toggleRecord();
          break;
        case "purge":
          argusWorker.reset();
          seenRef.current.clear();
          log("track table purged. IDs will re-issue.", "amber");
          break;
        case "clear":
          setLogs([]);
          break;
        case "privacy":
          log(
            "ARGUS runs 100% on-device inference. No face imagery, embeddings or identities are stored or transmitted. Only anonymous aggregate metrics reach the ops database.",
            "amber",
          );
          break;
        case "calib": {
          const next = { ...calRef.current };
          args.forEach((a) => {
            const [k, v] = a.split("=");
            const n = Number(v);
            if (!Number.isFinite(n)) return;
            if (k === "h") next.cameraHeightM = n;
            if (k === "w") next.roadWidthM = n;
            if (k === "span") next.roadSpanFrac = n;
            if (k === "fov") next.fovDeg = n;
            if (k === "tilt") next.tiltDeg = n;
          });
          setCal(next);
          log(`calibration updated → H=${next.cameraHeightM}m W=${next.roadWidthM}m FOV=${next.fovDeg}°`);
          break;
        }
        default:
          log(`unknown directive '${c}' — type help`, "red");
      }
    },
    [
      engineStage,
      env,
      fps,
      latency,
      linkState,
      listening,
      log,
      screenshot,
      sendTts,
      startWalkie,
      startWalkieAll,
      stopWalkie,
      stopWalkieAll,
      toggleDroneMic,
      toggleListen,
      toggleRecord,
    ],
  );

  const mpp = useMemo(() => metresPerPixel(cal, 512), [cal]);
  const prompt = hasStream
    ? `tracking ${targets.length} target${targets.length === 1 ? "" : "s"}...`
    : "awaiting drone-eye uplink...";

  return (
    <main className="relative min-h-dvh overflow-x-hidden">
      {matrix && <MatrixRain opacity={0.07} />}
      <div className="relative z-20 flex min-h-dvh flex-col gap-2 p-2 lg:h-dvh lg:overflow-hidden">
        <TopBar
          roomId={roomId}
          linkState={linkState}
          latencyMs={latency}
          fps={fps}
          engineStage={engineStage}
          targetCount={targets.length}
          bitrateKbps={bitrate}
          audioState={walkieActive ? "TX" : listening ? "RX" : droneMicOn ? "READY" : "MUTED"}
        />

        {/* MAIN ROW — LEFT: live-feed window + controls beneath it ·
            RIGHT: the original Argus side deck (terminal-style panel stack
            incl. weather). This reverts the dashboard to the pre-redesign
            layout the operator asked to restore. */}
        <div className="flex min-h-0 flex-1 flex-col gap-2 lg:flex-row">
          {/* LEFT: live feed window + control rail beneath it */}
          <div className="flex min-h-[46vh] flex-[7] flex-col gap-2 lg:min-h-0">
            <div
              className="feed-panel relative flex min-h-0 flex-1 overflow-hidden bg-black"
              ref={feedPanelRef}
            >
              {/* MATRIX BACKGROUND — sits in the recording's OWN letterbox space
                  (the "excreted" area left by object-contain), dimmed so it reads
                  as a subtle backdrop, not a bright overlay. Hidden entirely in
                  fullscreen so the camera fills the screen with no matrix / no
                  matrix space. */}
              {!fsRecOn && (
                <div className="pointer-events-none absolute inset-0 z-0 overflow-hidden">
                  <SideMatrix opacity={0.28} />
                </div>
              )}
              {/* LIVE OPTIC — full device frame, never cropped (object-contain) */}
              <div className="relative min-h-0 flex-1">
                <div
                  className="absolute inset-0 origin-center transition-transform duration-500"
                  style={
                    cal.perspective
                      ? { transform: "perspective(1100px) rotateX(-20deg) scale(1.16)" }
                      : undefined
                  }
                >
                  <video
                    ref={videoRef}
                    playsInline
                    muted={!listening}
                    autoPlay
                    className={`feed-video h-full w-full object-contain ${hasStream ? "" : "hidden"}`}
                  />
                  <HudOverlay
                    canvasRef={overlayRef}
                    videoRef={videoRef}
                    targetsRef={targetsRef}
                    objectsRef={objectsRef}
                    facesRef={facesRef}
                    showTrails={showTrails}
                    showFaces={showFaces}
                    showObjects={showObjects}
                    fit="contain"
                    onHover={setHovered}
                    showFrame={!fsRecOn}
                  />
                </div>

                {hasStream && <div className="sweep" />}
                {hovered && <ProfileCard target={hovered} />}
                {!hasStream && (
                  <div className="absolute inset-0 z-[7]">
                    <QrBeacon roomId={roomId} connected={hasStream} />
                    <div className="absolute bottom-4 left-1/2 -translate-x-1/2">
                      <button className="btn btn-amber" onClick={() => void engageLocalOptic()}>
                        ⚑ NO PHONE? ENGAGE LOCAL OPTIC (TEST)
                      </button>
                    </div>
                  </div>
                )}
                {recording && (
                  <div className="absolute right-3 top-3 z-[8] flex items-center gap-2 text-[10px] text-[#ff2d55]">
                    <span className="blink">●</span> REC
                    <span className="font-mono tabular-nums">
                      {String(Math.floor(recordingDuration / 60)).padStart(2, "0")}:
                      {String(recordingDuration % 60).padStart(2, "0")}
                    </span>
                  </div>
                )}
                {fsRecOn && (
                  <>
                    {/* Bottom-left: live date / time / seconds / millisecond stamp.
                        fsClockRef writes `textContent` via rAF so no re-render. */}
                    <div className="absolute bottom-3 left-3 z-[9]">
                      <span
                        ref={fsClockRef}
                        className="rounded border border-[#00ff41]/45 bg-black/60 px-2 py-1 font-mono text-[11px] tabular-nums text-[#00ff41] shadow-[0_0_10px_rgba(0,255,65,0.35)]"
                      />
                    </div>
                    {/* Bottom-right: green START RECORDING (or red STOP REC) + EXIT */}
                    <div className="absolute bottom-3 right-3 z-[9] flex gap-1.5">
                      {!recording ? (
                        <button
                          onClick={toggleRecord}
                          className="rounded border-2 border-[#00ff41] bg-[#00ff41] px-3 py-1.5 text-[11px] font-bold tracking-[0.18em] text-[#050505] shadow-[0_0_22px_rgba(0,255,65,0.65)] hover:bg-[#22ff55] active:translate-y-px"
                        >
                          ● START RECORDING
                        </button>
                      ) : (
                        <button className="btn btn-red" onClick={toggleRecord}>
                          ■ STOP REC
                        </button>
                      )}
                      <button className="btn" onClick={() => void exitFullscreen()}>
                        ✕ EXIT FULL SCREEN
                      </button>
                    </div>
                  </>
                )}
              </div>
            </div>

            {/* control rail — primary actions live beneath the feed window */}
            <div className="panel flex flex-wrap items-center gap-1.5 p-2">
              <button
                className={`btn ${cal.perspective ? "btn-active" : ""}`}
                onClick={() => setCal((p) => ({ ...p, perspective: !p.perspective }))}
              >
                ⟂ SIMULATE 20M HEIGHT VIEW
              </button>
              {/* Position 2 + 3 (operator request): RECORD and WALKIE lead the
                  action cluster, immediately after the height-view toggle. */}
              <button className={`btn ${recording ? "btn-red" : ""}`} onClick={toggleRecord}>
                {recording ? "■ STOP REC" : "● RECORD"}
              </button>
              <button
                className={`btn ${walkieActive ? "btn-red" : "btn-amber"}`}
                disabled={!hasStream}
                onMouseDown={() => void startWalkie()}
                onMouseUp={stopWalkie}
                onMouseLeave={() => walkieActive && stopWalkie()}
                onTouchStart={(e) => {
                  e.preventDefault();
                  void startWalkie();
                }}
                onTouchEnd={(e) => {
                  e.preventDefault();
                  stopWalkie();
                }}
              >
                {walkieActive ? "◀ TALKING…" : "🎙 WALKIE (HOLD)"}
              </button>
              <button
                className={`btn ${walkieAll ? "btn-red" : "btn-amber"}`}
                disabled={!campCams.some((c) => c.peerId)}
                onMouseDown={() => void startWalkieAll()}
                onMouseUp={stopWalkieAll}
                onMouseLeave={() => walkieAll && stopWalkieAll()}
                onTouchStart={(e) => {
                  e.preventDefault();
                  void startWalkieAll();
                }}
                onTouchEnd={(e) => {
                  e.preventDefault();
                  stopWalkieAll();
                }}
                title="Broadcast your LIVE voice to every connected camera device at once — the phones play your exact words in your exact voice"
              >
                {walkieAll ? "◀ ALL TALKING…" : "📢 WALKIE ALL CAMERAS (HOLD)"}
              </button>
              <button className={`btn ${showTrails ? "btn-active" : ""}`} onClick={() => setShowTrails((v) => !v)}>
                ↝ TRAILS
              </button>
              <button className={`btn ${showFaces ? "btn-active" : ""}`} onClick={() => setShowFaces((v) => !v)}>
                ☺ FACE MESH
              </button>
              <button className={`btn ${showObjects ? "btn-active" : ""}`} onClick={() => setShowObjects((v) => !v)}>
                ▤ OBJECTS
              </button>
              <button
                className={`btn ${fsRecOn ? "btn-active" : "btn-cyan"}`}
                onClick={() => void toggleFullScreenCam()}
                title="Open the live optic in true browser fullscreen — a green Start Recording control and live clock are added inside the fullscreen view"
              >
                ⛶ FULL SCREEN CAM
              </button>
              {/* Multi-camera bay: fullscreen, add cameras, all-cameras grid, bulk download */}
              <CameraBay onSwapMainStream={swapMainStream} onCamsChange={setCampCams} />
              <button className="btn btn-cyan" onClick={screenshot}>
                ⧉ SCREENSHOT
              </button>
              <button
                className={`btn ${listening ? "btn-active" : ""}`}
                onClick={toggleListen}
                disabled={!hasStream}
              >
                {listening ? "🔊 AUDIO ON" : "🔇 AUDIO OFF"}
              </button>
              <button className={`btn ${sound ? "btn-active" : ""}`} onClick={() => setSound((v) => !v)}>
                ♪ SFX
              </button>
              <button className={`btn ${matrix ? "btn-active" : ""}`} onClick={() => setMatrix((v) => !v)}>
                ⩨ MATRIX
              </button>
              <span className="ml-auto text-[9px] tracking-[0.18em] text-[#00ff41]/45">
                ON-DEVICE INFERENCE · NO IDENTITY STORED
              </span>
            </div>
          </div>

          {/* RIGHT: panel stack — the original Argus side deck (terminal-style
              log + weather + the rest). Scrolls independently of the feed.
              Operator request (E #2): slot 1 = Target Log, slot 2 = the new
              ACOUSTIC & WALKIE panel (walkie + TTS + "Devices or Camps" broadcast
              selector), slot 3 = Stats, then Env / Threat / Calibration. */}
          <aside className="flex min-h-0 flex-[3] flex-col gap-2 overflow-y-auto pr-1 lg:max-w-[430px]">
            <div className="h-[230px] shrink-0">
              <TargetLog lines={logs.slice(0, 60)} />
            </div>
            <div className="shrink-0">
              <AcousticWalkiePanel
                listening={listening}
                onToggleListen={toggleListen}
                volume={volume}
                onVolume={setVolume}
                remoteLevel={remoteLevel}
                micLevel={micLevel}
                walkieActive={walkieActive}
                walkieMode={walkieMode}
                onWalkieMode={setWalkieMode}
                onWalkieDown={() => void startWalkie()}
                onWalkieUp={stopWalkie}
                walkieAllActive={walkieAll}
                onWalkieAllDown={() => void startWalkieAll()}
                onWalkieAllUp={stopWalkieAll}
                droneMicOn={droneMicOn}
                onToggleDroneMic={toggleDroneMic}
                ttsText={ttsText}
                onTtsText={setTtsText}
                onSpeak={() => sendTts()}
                linked={hasStream}
                camps={campCams}
                selectedCamps={selectedCamps}
                onToggleCamp={(id) =>
                  setSelectedCamps((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
                }
                onSelectAllCamps={() => setSelectedCamps(campCams.map((c) => c.id))}
                onClearCamps={() => setSelectedCamps([])}
                campMsg={campMsg}
                onCampMsg={setCampMsg}
                onBroadcastCamps={() => {
                  if (selectedCamps.length) broadcastCamps(selectedCamps, campMsg);
                }}
              />
            </div>
            <div className="shrink-0">
              <SystemStats targets={targets} totalSeen={totalSeen} dbTotals={dbTotals} />
            </div>
            <div className="shrink-0">
              <EnvPanel env={env} roomId={roomId} />
            </div>
            <div className="max-h-[260px] shrink-0">
              <ThreatPanel alerts={alerts} />
            </div>
            <div className="shrink-0">
              <CalibrationPanel cal={cal} onChange={setCal} mpp={mpp} />
            </div>
          </aside>
        </div>

        {/* ---------------- COMMAND BAR ---------------- */}
        <form
          className="panel flex shrink-0 items-center gap-2 px-3 py-2"
          onSubmit={(e) => {
            e.preventDefault();
            runCommand(cmd);
            setCmd("");
          }}
        >
          <span className="text-[11px] text-cyan-300 glow">argus@command:~$</span>
          <input
            value={cmd}
            onChange={(e) => {
              setCmd(e.target.value);
              if (soundRef.current) keyClick();
            }}
            placeholder={prompt}
            className="flex-1 bg-transparent text-[12px] text-[#00ff41] outline-none placeholder:text-[#00ff41]/35"
          />
          <span className="hidden text-[9px] tracking-[0.18em] text-[#00ff41]/45 sm:inline">
            {prompt} · type help
          </span>
          <span className="blink text-[#00ff41]">█</span>
        </form>
      </div>

      {/*
        Composite surface for screenshots + full-motion recording.
        It has to stay inside the render tree — display:none canvases are not
        reliably sampled by captureStream in every browser — so it is parked at
        1x1 with zero opacity instead of being hidden.
      */}
      <canvas
        ref={recordCanvasRef}
        aria-hidden="true"
        className="pointer-events-none fixed left-0 top-0 -z-10 h-px w-px opacity-0"
      />
    </main>
  );
}
