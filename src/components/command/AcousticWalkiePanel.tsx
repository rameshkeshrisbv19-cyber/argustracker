"use client";

import { Panel } from "./Panels";

type Camp = { id: string; label: string; peerId?: string; kind: string; status: string };

export default function AcousticWalkiePanel({
  listening,
  onToggleListen,
  volume,
  onVolume,
  remoteLevel,
  micLevel,
  walkieActive,
  walkieMode,
  onWalkieMode,
  onWalkieDown,
  onWalkieUp,
  walkieAllActive,
  onWalkieAllDown,
  onWalkieAllUp,
  droneMicOn,
  onToggleDroneMic,
  ttsText,
  onTtsText,
  onSpeak,
  linked,
  camps,
  selectedCamps,
  onToggleCamp,
  onSelectAllCamps,
  onClearCamps,
  campMsg,
  onCampMsg,
  onBroadcastCamps,
}: {
  listening: boolean;
  onToggleListen: () => void;
  volume: number;
  onVolume: (v: number) => void;
  remoteLevel: number;
  micLevel: number;
  walkieActive: boolean;
  walkieMode: "PTT" | "OPEN";
  onWalkieMode: (m: "PTT" | "OPEN") => void;
  onWalkieDown: () => void;
  onWalkieUp: () => void;
  /** Live-voice broadcast to EVERY connected camera device at once. */
  walkieAllActive: boolean;
  onWalkieAllDown: () => void;
  onWalkieAllUp: () => void;
  droneMicOn: boolean;
  onToggleDroneMic: () => void;
  ttsText: string;
  onTtsText: (v: string) => void;
  onSpeak: () => void;
  linked: boolean;
  /** Live camera list mirrored up from <CameraBay>. */
  camps: Camp[];
  /** Ids ticked in the "Devices or Camps" selector. */
  selectedCamps: string[];
  onToggleCamp: (id: string) => void;
  onSelectAllCamps: () => void;
  onClearCamps: () => void;
  campMsg: string;
  onCampMsg: (v: string) => void;
  onBroadcastCamps: () => void;
}) {
  const Meter = ({ level, on, label }: { level: number; on: boolean; label: string }) => (
    <div className="flex items-center gap-2">
      <span className="w-16 text-[8px] tracking-[0.16em] text-[#00ff41]/55">{label}</span>
      <div className="flex h-2 flex-1 gap-[2px]">
        {Array.from({ length: 22 }).map((_, i) => (
          <span
            key={i}
            className="flex-1 transition-opacity"
            style={{
              background:
                on && level * 22 > i
                  ? i > 17
                    ? "#ff2d55"
                    : i > 13
                      ? "#ffb300"
                      : "#00ff41"
                  : "rgba(0,255,65,0.12)",
              boxShadow: on && level * 22 > i ? "0 0 6px currentColor" : "none",
            }}
          />
        ))}
      </div>
      <span className="w-8 text-right text-[8px] text-[#00ff41]/60">
        {on ? `${Math.round(level * 100)}` : "--"}
      </span>
    </div>
  );

  const remoteCamps = camps.filter((c) => c.peerId);

  return (
    <Panel
      title="02 // ACOUSTIC & WALKIE"
      right={
        walkieActive ? (
          <span className="text-amber-400 blink">◀ TX LIVE</span>
        ) : listening ? (
          <span className="text-[#00ff41]">▶ RX LIVE</span>
        ) : (
          <span className="text-[#00ff41]/40">IDLE</span>
        )
      }
    >
      <div className="space-y-2">
        <Meter level={remoteLevel} on={listening} label="DRONE RX" />
        <Meter level={micLevel} on={walkieActive} label="CMD TX" />

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            className={`btn ${listening ? "btn-active" : "btn-cyan"}`}
            onClick={onToggleListen}
            disabled={!linked}
          >
            {listening ? "🔊 LISTENING" : "🔇 ENABLE AUDIO"}
          </button>
          <button
            className={`btn ${droneMicOn ? "" : "btn-red"}`}
            onClick={onToggleDroneMic}
            disabled={!linked}
          >
            {droneMicOn ? "♫ DRONE MIC ON" : "✕ DRONE MIC OFF"}
          </button>
        </div>

        <div className="flex items-center gap-2 text-[9px]">
          <span className="w-16 text-[#00ff41]/55">VOLUME</span>
          <input
            type="range"
            min={0}
            max={1}
            step={0.02}
            value={volume}
            onChange={(e) => onVolume(Number(e.target.value))}
            className="flex-1"
          />
          <span className="w-8 text-right text-cyan-300">{Math.round(volume * 100)}%</span>
        </div>

        <div className="border-t border-[#00ff41]/15 pt-1.5">
          <div className="mb-1 flex items-center justify-between">
            <span className="text-[9px] tracking-[0.2em] text-amber-400/85">WALKIE DOWNLINK</span>
            <div className="flex gap-1">
              {(["PTT", "OPEN"] as const).map((m) => (
                <button
                  key={m}
                  onClick={() => onWalkieMode(m)}
                  className={`border px-1.5 py-0.5 text-[8px] tracking-[0.15em] ${
                    walkieMode === m
                      ? "border-amber-400 bg-amber-400/20 text-amber-300"
                      : "border-[#00ff41]/25 text-[#00ff41]/55"
                  }`}
                >
                  {m}
                </button>
              ))}
            </div>
          </div>

          <button
            disabled={!linked}
            onMouseDown={walkieMode === "PTT" ? onWalkieDown : undefined}
            onMouseUp={walkieMode === "PTT" ? onWalkieUp : undefined}
            onMouseLeave={walkieMode === "PTT" && walkieActive ? onWalkieUp : undefined}
            onTouchStart={
              walkieMode === "PTT"
                ? (e) => {
                    e.preventDefault();
                    onWalkieDown();
                  }
                : undefined
            }
            onTouchEnd={
              walkieMode === "PTT"
                ? (e) => {
                    e.preventDefault();
                    onWalkieUp();
                  }
                : undefined
            }
            onClick={
              walkieMode === "OPEN" ? (walkieActive ? onWalkieUp : onWalkieDown) : undefined
            }
            className={`w-full select-none border-2 py-2.5 text-xs tracking-[0.24em] transition-all ${
              walkieActive
                ? "border-amber-400 bg-amber-400/25 text-amber-200 shadow-[0_0_26px_rgba(255,179,0,0.55)]"
                : "border-[#00ff41]/45 bg-[#00ff41]/5 text-[#00ff41] hover:bg-[#00ff41]/15"
            } ${linked ? "" : "cursor-not-allowed opacity-35"}`}
          >
            {walkieActive
              ? "◀ TRANSMITTING — RELEASE TO STOP"
              : walkieMode === "PTT"
                ? "🎙 HOLD TO TALK  [SPACE]"
                : "🎙 OPEN CHANNEL"}
          </button>
          <div className="mt-0.5 text-[8px] tracking-[0.15em] text-[#00ff41]/40">
            {walkieMode === "PTT"
              ? "HOLD BUTTON OR SPACEBAR — VOICE EXITS THE PHONE SPEAKER"
              : "CLICK TO LATCH CHANNEL OPEN / CLOSED"}
          </div>

          {/* WALKIE → ALL CAMERAS — the operator's LIVE voice (exact voice, at
              its exact speed) is streamed to every connected camera device at
              once, so e.g. "Hey, everyone." comes out of every phone speaker.
              This is the live-voice counterpart to the typed TTS broadcast. */}
          <button
            disabled={remoteCamps.length === 0}
            onMouseDown={onWalkieAllDown}
            onMouseUp={onWalkieAllUp}
            onMouseLeave={walkieAllActive ? onWalkieAllUp : undefined}
            onTouchStart={(e) => {
              e.preventDefault();
              onWalkieAllDown();
            }}
            onTouchEnd={(e) => {
              e.preventDefault();
              onWalkieAllUp();
            }}
            className={`mt-1.5 w-full select-none border-2 py-2 text-[10px] tracking-[0.18em] transition-all ${
              walkieAllActive
                ? "border-amber-400 bg-amber-400/25 text-amber-200 shadow-[0_0_26px_rgba(255,179,0,0.55)]"
                : "border-cyan-400/50 bg-cyan-400/5 text-cyan-200 hover:bg-cyan-400/15"
            } ${remoteCamps.length === 0 ? "cursor-not-allowed opacity-35" : ""}`}
            title="Hold to broadcast your live voice to every connected camera device"
          >
            {walkieAllActive ? "◀ LIVE TO ALL CAMERAS — RELEASE TO STOP" : "📢 WALKIE ALL CAMERAS (HOLD)"}
          </button>
          <div className="mt-0.5 text-[8px] tracking-[0.15em] text-[#00ff41]/40">
            YOUR REAL VOICE, LIVE, ON EVERY CONNECTED CAMERA DEVICE.
          </div>

          <div className="mt-1.5 flex gap-1">
            <input
              value={ttsText}
              onChange={(e) => onTtsText(e.target.value)}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter") onSpeak();
              }}
              placeholder="TYPE → PHONE SPEAKS IT"
              className="min-w-0 flex-1 border border-[#00ff41]/35 bg-black/60 px-2 py-1 text-[10px] outline-none focus:border-cyan-400"
            />
            <button className="btn btn-cyan px-2" onClick={onSpeak} disabled={!linked}>
              SAY
            </button>
          </div>
        </div>

        {/* ---------------- Devices or Camps — per-camp broadcast ---------------- */}
        <div className="border-t border-[#00ff41]/15 pt-1.5">
          <div className="mb-1 flex items-center justify-between">
            <span className="text-[9px] tracking-[0.2em] text-cyan-300/90">DEVICES OR CAMPS</span>
            <span className="text-[8px] tracking-[0.15em] text-[#00ff41]/45">
              {selectedCamps.length} SEL{selectedCamps.length === 1 ? "" : "S"}
            </span>
          </div>

          <div className="mb-1.5 flex flex-wrap items-center gap-1">
            <button
              className="btn btn-cyan px-2 py-1 text-[8px]"
              onClick={onSelectAllCamps}
              disabled={remoteCamps.length === 0}
              title="Select every linked camp device"
            >
              ⦿ ALL CAMERAS
            </button>
            <button
              className="btn px-2 py-1 text-[8px]"
              onClick={onClearCamps}
              disabled={selectedCamps.length === 0}
            >
              ✕ CLEAR
            </button>
          </div>

          {camps.length === 0 ? (
            <p className="px-1 py-1.5 text-[8px] leading-relaxed tracking-[0.1em] text-[#00ff41]/40">
              NO DEVICES LINKED — add cameras / connect phones to enable camp broadcast.
            </p>
          ) : (
            <div className="flex max-h-[132px] flex-col gap-1 overflow-y-auto pr-1">
              {camps.map((c) => {
                const isRemote = Boolean(c.peerId);
                const on = selectedCamps.includes(c.id);
                return (
                  <button
                    key={c.id}
                    onClick={() => onToggleCamp(c.id)}
                    className={`flex items-center justify-between gap-2 border px-2 py-1 text-left text-[9px] transition-all ${
                      on
                        ? "border-cyan-400 bg-cyan-400/20 text-cyan-100 shadow-[0_0_14px_rgba(34,211,238,0.4)]"
                        : isRemote
                          ? "border-[#00ff41]/30 text-[#00ff41]/80 hover:border-[#00ff41]/60"
                          : "border-[#00ff41]/15 text-[#00ff41]/45"
                    }`}
                    title={isRemote ? `Camp code ${c.peerId}` : "Local camera — no remote device to broadcast to"}
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span
                        className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                          on ? "bg-cyan-300" : isRemote ? "bg-[#00ff41]" : "bg-[#00ff41]/30"
                        }`}
                      />
                      <span className="truncate">{c.label}</span>
                    </span>
                    <span className="shrink-0 font-mono text-[8px] tracking-[0.12em] text-[#00ff41]/50">
                      {isRemote ? c.peerId : "LOCAL"}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          <div className="mt-1.5 flex gap-1">
            <input
              value={campMsg}
              onChange={(e) => onCampMsg(e.target.value)}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter") onBroadcastCamps();
              }}
              placeholder="MESSAGE → SELECTED CAMPS SPEAK IT"
              className="min-w-0 flex-1 border border-cyan-400/35 bg-black/60 px-2 py-1 text-[10px] outline-none focus:border-cyan-400"
            />
            <button
              className="btn btn-cyan px-2"
              onClick={onBroadcastCamps}
              disabled={selectedCamps.length === 0 || !campMsg.trim()}
              title="Broadcast the message to every selected camp"
            >
              📡 BROADCAST
            </button>
          </div>
          <div className="mt-0.5 text-[8px] tracking-[0.15em] text-[#00ff41]/40">
            PICK A SINGLE CAMP, SEVERAL, OR “ALL CAMERAS” — THE PHONE(S) SPEAK IT ALOUD.
          </div>
        </div>
      </div>
    </Panel>
  );
}
