"use client";

import { useEffect, useRef, useState } from "react";

function useNtp() {
  const [offset, setOffset] = useState(0);
  const [rtt, setRtt] = useState(0);
  const [synced, setSynced] = useState(false);

  useEffect(() => {
    let dead = false;
    const sync = async () => {
      const samples: { off: number; rtt: number }[] = [];
      for (let i = 0; i < 4; i++) {
        const t0 = Date.now();
        try {
          const r = await fetch(`/api/time?t0=${t0}`, { cache: "no-store" });
          const j = (await r.json()) as { t1: number; t2: number };
          const t3 = Date.now();
          samples.push({ off: (j.t1 - t0 + (j.t2 - t3)) / 2, rtt: t3 - t0 - (j.t2 - j.t1) });
        } catch {
          /* retry */
        }
      }
      if (dead || !samples.length) return;
      samples.sort((a, b) => a.rtt - b.rtt);
      setOffset(samples[0].off);
      setRtt(Math.max(0, samples[0].rtt));
      setSynced(true);
    };
    void sync();
    const id = setInterval(sync, 60000);
    return () => {
      dead = true;
      clearInterval(id);
    };
  }, []);

  return { offset, rtt, synced };
}

export default function TopBar({
  roomId,
  linkState,
  latencyMs,
  fps,
  engineStage,
  targetCount,
  bitrateKbps,
  audioState,
}: {
  roomId: string;
  linkState: string;
  latencyMs: number | null;
  fps: number;
  engineStage: string;
  targetCount: number;
  bitrateKbps: number;
  audioState: "TX" | "RX" | "READY" | "MUTED" | string;
}) {
  const { offset, rtt, synced } = useNtp();
  const [clock, setClock] = useState("--:--:--:---");
  const clockRef = useRef<HTMLSpanElement | null>(null);
  const raf = useRef(0);

  /**
   * The clock shows milliseconds, so it has to be repainted ~60x a second —
   * but it does NOT have to re-render React 60x a second. Doing that with
   * setState reconciled this whole bar (and everything under it) on every
   * single frame, on top of the vision engine, the HUD canvas and the audio
   * meters all competing for the same main thread.
   *
   * So the animation frame writes straight into the DOM node. React never
   * touches this text after the first render (its virtual value never
   * changes), so the direct write is safe and sticks.
   */
  useEffect(() => {
    const tick = () => {
      raf.current = requestAnimationFrame(tick);
      if (document.hidden) return;
      const el = clockRef.current;
      if (!el) return;
      const d = new Date(Date.now() + offset);
      const ist = new Date(d.getTime() + (330 + d.getTimezoneOffset()) * 60000);
      const p = (n: number, l = 2) => String(n).padStart(l, "0");
      el.textContent = `${p(ist.getHours())}:${p(ist.getMinutes())}:${p(ist.getSeconds())}:${p(
        ist.getMilliseconds(),
        3,
      )} IST`;
    };
    raf.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf.current);
  }, [offset]);

  // `clock` stays at its initial value forever — the rAF loop owns the text.
  void clock;

  const linked = linkState.includes("LINK ESTABLISHED");

  return (
    <div className="panel flex flex-wrap items-center gap-x-5 gap-y-1 px-3 py-2 text-[10px] tracking-[0.16em]">
      <div className="flex items-baseline gap-2">
        <span className="text-base font-bold tracking-[0.22em] glow">ARGUS</span>
        <span className="text-cyan-300/70">v4.2.1</span>
      </div>

      <div className="flex items-center gap-2">
        <span className="text-[#00ff41]/50">TIME</span>
        <span ref={clockRef} className="font-bold text-cyan-300 glow tabular-nums">
          {clock} IST
        </span>
        <span className={synced ? "text-[#00ff41]" : "text-amber-400 blink"}>
          [{synced ? `SYNCED ±${Math.round(rtt / 2)}ms` : "SYNCING…"}]
        </span>
      </div>

      <div className={linked ? "text-[#00ff41] glow" : "text-amber-400 blink"}>
        [{linked ? "LINK ESTABLISHED" : linkState}]
      </div>
      <div className={linked ? "text-[#00ff41]" : "text-[#00ff41]/35"}>[ENCRYPTED STREAM]</div>
      <div className="text-cyan-300">
        [LATENCY: {latencyMs == null ? "--" : latencyMs}ms]
      </div>
      <div className="text-[#00ff41]/70">[FPS {fps.toFixed(1)}]</div>
      <div className="text-[#00ff41]/70">[BR {bitrateKbps} kbps]</div>
      <div className="text-amber-400">[AI {engineStage}]</div>
      <div
        className={
          audioState === "TX"
            ? "text-[#ff2d55] blink"
            : audioState === "RX"
              ? "text-[#00ff41] glow"
              : "text-[#00ff41]/45"
        }
      >
        [AUDIO: {audioState === "TX" ? "WALKIE TX" : audioState}]
      </div>
      <div className="text-[#00ff41]/70">[TARGETS {String(targetCount).padStart(2, "0")}]</div>
      <div className="ml-auto text-[#00ff41]/50">ROOM {roomId}</div>
    </div>
  );
}
