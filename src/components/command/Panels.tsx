"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import type { Alert, Calibration, EnvReading, LogLine, Mood, TargetSnapshot } from "@/lib/types";
import { MOOD_COLORS, MOOD_LIST } from "@/lib/emotion";
import type { WeatherPayload } from "@/app/api/weather/route";

export function Panel({
  title,
  right,
  children,
  className = "",
}: {
  title: string;
  right?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={`panel flex min-h-0 flex-col ${className}`}>
      <header className="flex items-center justify-between border-b border-[#00ff41]/20 px-2 py-1">
        <span className="panel-title">{title}</span>
        <span className="text-[9px] text-cyan-300/70">{right}</span>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">{children}</div>
    </section>
  );
}

/* ------------------------------ TARGET LOG ------------------------------ */
export function TargetLog({ lines }: { lines: LogLine[] }) {
  const tone: Record<LogLine["tone"], string> = {
    green: "text-[#00ff41]/85",
    cyan: "text-cyan-300/90",
    amber: "text-amber-400",
    red: "text-[#ff2d55]",
  };
  return (
    <Panel title="01 // TARGET LOG" right={`${lines.length} EVT`} className="h-full">
      <div className="space-y-0.5 text-[10px] leading-[1.35]">
        {lines.length === 0 && (
          <div className="text-[#00ff41]/35">awaiting first optical contact…</div>
        )}
        {lines.map((l, i) => (
          <div key={`${l.ts}-${i}`} className={tone[l.tone]}>
            {l.text}
          </div>
        ))}
      </div>
    </Panel>
  );
}

/* ------------------------------ SYSTEM STATS ------------------------------ */
export function SystemStats({
  targets,
  totalSeen,
  dbTotals,
}: {
  targets: TargetSnapshot[];
  totalSeen: number;
  dbTotals: { total: number; uniqueTargets: number; avgSpeed: number } | null;
}) {
  const counts = useMemo(() => {
    const c = {} as Record<Mood, number>;
    MOOD_LIST.forEach((m) => (c[m] = 0));
    targets.forEach((t) => {
      if (t.face) c[t.face.mood]++;
    });
    return c;
  }, [targets]);

  const total = MOOD_LIST.reduce((a, m) => a + counts[m], 0);
  const avgSpeed = targets.length
    ? targets.reduce((a, t) => a + t.speedKmh, 0) / targets.length
    : 0;
  const dominant = MOOD_LIST.reduce((a, b) => (counts[b] > counts[a] ? b : a), "Neutral" as Mood);

  let acc = 0;
  const slices = MOOD_LIST.filter((m) => counts[m] > 0).map((m) => {
    const frac = counts[m] / Math.max(1, total);
    const start = acc * 2 * Math.PI - Math.PI / 2;
    acc += frac;
    const end = acc * 2 * Math.PI - Math.PI / 2;
    const large = end - start > Math.PI ? 1 : 0;
    const r = 30;
    const x1 = 34 + r * Math.cos(start);
    const y1 = 34 + r * Math.sin(start);
    const x2 = 34 + r * Math.cos(end);
    const y2 = 34 + r * Math.sin(end);
    return {
      mood: m,
      d: `M34,34 L${x1.toFixed(2)},${y1.toFixed(2)} A${r},${r} 0 ${large} 1 ${x2.toFixed(2)},${y2.toFixed(2)} Z`,
      pct: Math.round(frac * 100),
    };
  });

  const postures = ["WALKING", "STANDING", "RUNNING", "LOITERING", "FALLEN"] as const;

  return (
    <Panel title="03 // SYSTEM STATS" right={`Σ ${totalSeen}`}>
      <div className="grid grid-cols-2 gap-2 text-[10px]">
        <Stat label="CROWD COUNT" value={String(targets.length)} accent />
        <Stat label="AVG SPEED" value={`${avgSpeed.toFixed(1)} km/h`} />
        <Stat label="SESSION IDS" value={String(totalSeen)} />
        <Stat label="DB EVENTS" value={String(dbTotals?.total ?? 0)} />
      </div>

      <div className="mt-2 flex items-center gap-3">
        <svg viewBox="0 0 68 68" className="h-[68px] w-[68px] shrink-0">
          <circle cx="34" cy="34" r="31" fill="none" stroke="#00ff4133" />
          {slices.length === 0 && <circle cx="34" cy="34" r="30" fill="#00ff4111" />}
          {slices.map((s) => (
            <path key={s.mood} d={s.d} fill={MOOD_COLORS[s.mood]} opacity={0.82} />
          ))}
          <circle cx="34" cy="34" r="14" fill="#050505" stroke="#00ff4144" />
        </svg>
        <div className="flex-1 space-y-0.5 text-[9px]">
          {MOOD_LIST.map((m) => (
            <div key={m} className="flex items-center gap-1.5">
              <span
                className="inline-block h-1.5 w-1.5"
                style={{ background: MOOD_COLORS[m], boxShadow: `0 0 6px ${MOOD_COLORS[m]}` }}
              />
              <span className="w-16 text-[#00ff41]/70">{m.toUpperCase()}</span>
              <div className="h-1 flex-1 bg-[#00ff41]/10">
                <div
                  className="h-1"
                  style={{
                    width: `${(counts[m] / Math.max(1, total)) * 100}%`,
                    background: MOOD_COLORS[m],
                  }}
                />
              </div>
              <span className="w-5 text-right text-[#00ff41]/60">{counts[m]}</span>
            </div>
          ))}
        </div>
      </div>
      <div className="mt-1.5 text-[9px] tracking-[0.15em] text-cyan-300/80">
        DOMINANT AFFECT: <span className="glow">{total ? dominant.toUpperCase() : "—"}</span> · AVG
        DB SPEED {(dbTotals?.avgSpeed ?? 0).toFixed(2)} km/h
      </div>
      <div className="mt-1.5 grid grid-cols-5 gap-1 text-[8px]">
        {postures.map((p) => {
          const n = targets.filter((t) => t.posture === p).length;
          return (
            <div key={p} className="border border-[#00ff41]/20 px-1 py-0.5 text-center">
              <div className="text-[#00ff41]/50">{p.slice(0, 5)}</div>
              <div className={n ? "text-[#00ff41] glow" : "text-[#00ff41]/40"}>{n}</div>
            </div>
          );
        })}
      </div>
    </Panel>
  );
}

function Stat({ label, value, accent }: { label: string; value: string; accent?: boolean }) {
  return (
    <div className="border border-[#00ff41]/20 bg-black/40 px-2 py-1">
      <div className="text-[8px] tracking-[0.2em] text-[#00ff41]/50">{label}</div>
      <div className={`text-sm ${accent ? "text-cyan-300 glow" : "text-[#00ff41]"}`}>{value}</div>
    </div>
  );
}

/* ------------------------------ ENVIRONMENT ------------------------------ */
export function EnvPanel({ env, roomId }: { env: EnvReading | null; roomId: string }) {
  const [coords, setCoords] = useState<{ lat: number; lon: number; acc: number } | null>(null);
  const [weather, setWeather] = useState<WeatherPayload | null>(null);
  const [geoState, setGeoState] = useState("REQUESTING GEO-FIX…");

  useEffect(() => {
    if (!navigator.geolocation) {
      setGeoState("GEO HARDWARE ABSENT");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (p) => {
        setCoords({ lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy });
        setGeoState("GPS LOCK");
      },
      () => setGeoState("GEO DENIED — USING DEFAULT SECTOR"),
      { enableHighAccuracy: true, timeout: 8000 },
    );
  }, []);

  useEffect(() => {
    const lat = coords?.lat ?? 28.6139;
    const lon = coords?.lon ?? 77.209;
    const load = async () => {
      try {
        const r = await fetch(`/api/weather?lat=${lat}&lon=${lon}`);
        const j = (await r.json()) as WeatherPayload;
        if (j.ok) setWeather(j);
      } catch {
        /* uplink retry next cycle */
      }
    };
    void load();
    const id = setInterval(load, 300000);
    return () => clearInterval(id);
  }, [coords]);

  const maxTemp = weather ? Math.max(...weather.hourly.map((h) => h.tempC), 1) : 1;
  const minTemp = weather ? Math.min(...weather.hourly.map((h) => h.tempC)) : 0;

  return (
    <Panel title="04 // ENVIRONMENT INTEL" right={weather?.provider ?? "UPLINK…"}>
      <div className="space-y-1.5 text-[10px]">
        <div className="flex items-center justify-between border border-[#00ff41]/20 px-2 py-1">
          <span className="text-[#00ff41]/60">ENV_TIME</span>
          <span className="text-cyan-300 glow">
            {env?.envTime ?? "—"} [{env ? Math.round(env.confidence * 100) : 0}%]
          </span>
          <span className="text-amber-400">LUX {env?.lux ?? 0}</span>
        </div>
        <div className="grid grid-cols-3 gap-1 text-[9px]">
          <MiniStat label="COLOR TEMP" value={`${env?.colorTempK ?? 0}K`} />
          <MiniStat label="SHADOW IDX" value={`${env?.shadowIndex ?? 0}`} />
          <MiniStat label="CONTRAST" value={`${env?.contrast ?? 0}`} />
          <MiniStat label="SKY (CV)" value={env?.skyState ?? "—"} />
          <MiniStat label="ROAD (CV)" value={env?.roadState ?? "—"} />
          <MiniStat label="WET IDX" value={`${env?.wetIndex ?? 0}`} />
        </div>

        {weather ? (
          <>
            <div className="mt-1 flex items-baseline justify-between">
              <div>
                <span className="text-2xl text-cyan-300 glow">{weather.current.tempC}°C</span>
                <span className="ml-2 text-[#00ff41]/80">{weather.current.condition}</span>
              </div>
              <div className="text-right text-[9px] text-[#00ff41]/70">
                <div>HUM {weather.current.humidity}%</div>
                <div>WIND {weather.current.windKmh} km/h</div>
              </div>
            </div>
            <div className="grid grid-cols-3 gap-1 text-[9px]">
              <MiniStat label="FEELS" value={`${weather.current.feelsLikeC}°`} />
              <MiniStat label="CLOUD" value={`${weather.current.cloudPct}%`} />
              <MiniStat label="VIS" value={`${weather.current.visibilityKm}km`} />
            </div>

            <div className="mt-1 text-[9px] tracking-[0.15em] text-[#00ff41]/60">
              NEXT 6 HOURS // TEMP + RAIN PROBABILITY
            </div>
            <svg viewBox="0 0 240 62" className="h-16 w-full">
              <defs>
                <linearGradient id="tg" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#00ffff" stopOpacity="0.55" />
                  <stop offset="100%" stopColor="#00ffff" stopOpacity="0" />
                </linearGradient>
              </defs>
              {weather.hourly.map((h, i) => {
                const x = 12 + i * 42;
                const barH = (h.precipProb / 100) * 40;
                return (
                  <g key={h.ts}>
                    <rect
                      x={x - 9}
                      y={48 - barH}
                      width="18"
                      height={barH}
                      fill="#0088ff"
                      opacity="0.45"
                    />
                    <text x={x} y={60} fontSize="6" textAnchor="middle" fill="#00ff4199">
                      {h.label}
                    </text>
                    <text x={x} y={46 - barH} fontSize="6" textAnchor="middle" fill="#66ccff">
                      {h.precipProb}%
                    </text>
                  </g>
                );
              })}
              <polyline
                fill="none"
                stroke="#00ffff"
                strokeWidth="1.4"
                points={weather.hourly
                  .map((h, i) => {
                    const x = 12 + i * 42;
                    const y =
                      44 - ((h.tempC - minTemp) / Math.max(1, maxTemp - minTemp)) * 30 - 4;
                    return `${x},${y.toFixed(1)}`;
                  })
                  .join(" ")}
              />
              {weather.hourly.map((h, i) => {
                const x = 12 + i * 42;
                const y = 44 - ((h.tempC - minTemp) / Math.max(1, maxTemp - minTemp)) * 30 - 4;
                return (
                  <g key={`t${h.ts}`}>
                    <circle cx={x} cy={y} r="1.8" fill="#00ffff" />
                    <text x={x} y={y - 4} fontSize="6" textAnchor="middle" fill="#00ffff">
                      {Math.round(h.tempC)}°
                    </text>
                  </g>
                );
              })}
            </svg>

            <div
              className={`border px-2 py-1 text-[9px] ${
                weather.rainIn2h >= 40
                  ? "border-amber-400/60 text-amber-400"
                  : "border-[#00ff41]/25 text-[#00ff41]/75"
              }`}
            >
              RAIN PROBABILITY IN 2 HOURS: {weather.rainIn2h}% — {weather.advisory}
            </div>
          </>
        ) : (
          <div className="text-[#00ff41]/40">weather uplink negotiating…</div>
        )}

        <div className="mt-1 border-t border-[#00ff41]/15 pt-1 text-[9px] text-[#00ff41]/70">
          <div>
            GPS: {coords ? `${coords.lat.toFixed(5)}, ${coords.lon.toFixed(5)}` : "—"}{" "}
            <span className="text-cyan-300/70">
              {coords ? `±${Math.round(coords.acc)}m` : geoState}
            </span>
          </div>
          <div>SECTOR: {weather?.place ?? "—"} · MESH {roomId}</div>
        </div>
      </div>
    </Panel>
  );
}

function MiniStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="border border-[#00ff41]/15 bg-black/30 px-1 py-0.5">
      <div className="text-[7px] tracking-[0.15em] text-[#00ff41]/45">{label}</div>
      <div className="text-[10px] text-[#00ff41]">{value}</div>
    </div>
  );
}

/* ------------------------------ THREAT ------------------------------ */
export function ThreatPanel({ alerts }: { alerts: Alert[] }) {
  const color: Record<Alert["level"], string> = {
    LOW: "text-[#00ff41] border-[#00ff41]/40",
    MEDIUM: "text-amber-400 border-amber-400/50",
    HIGH: "text-[#ff2d55] border-[#ff2d55]/60",
    CRITICAL: "text-[#ff2d55] border-[#ff2d55] bg-[#ff2d55]/10",
  };
  const worst = alerts[0]?.level ?? "LOW";
  return (
    <Panel
      title="05 // THREAT / ANOMALY"
      right={
        <span className={worst === "LOW" ? "text-[#00ff41]" : "text-[#ff2d55] blink"}>
          DEFCON {worst === "CRITICAL" ? "1" : worst === "HIGH" ? "2" : worst === "MEDIUM" ? "3" : "5"}
        </span>
      }
    >
      <div className="space-y-1 text-[10px]">
        <AnimatePresence initial={false}>
          {alerts.slice(0, 12).map((a) => (
            <motion.div
              key={a.id}
              initial={{ opacity: 0, x: 14 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0 }}
              className={`border px-2 py-1 ${color[a.level]}`}
            >
              <div className="flex justify-between text-[8px] tracking-[0.2em] opacity-70">
                <span>{a.code}</span>
                <span>{new Date(a.ts).toLocaleTimeString("en-GB")}</span>
              </div>
              <div>{a.message}</div>
            </motion.div>
          ))}
        </AnimatePresence>
        {alerts.length === 0 && (
          <div className="text-[#00ff41]/40">no anomalies. pattern-of-life nominal.</div>
        )}
      </div>
    </Panel>
  );
}

/* ------------------------------ CALIBRATION ------------------------------ */
export function CalibrationPanel({
  cal,
  onChange,
  mpp,
}: {
  cal: Calibration;
  onChange: (c: Calibration) => void;
  mpp: number;
}) {
  const row = (
    label: string,
    key: keyof Calibration,
    min: number,
    max: number,
    step: number,
    unit: string,
  ) => (
    <div className="flex items-center gap-2 text-[9px]">
      <span className="w-24 text-[#00ff41]/60">{label}</span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={cal[key] as number}
        onChange={(e) => onChange({ ...cal, [key]: Number(e.target.value) })}
        className="flex-1"
      />
      <span className="w-14 text-right text-cyan-300">
        {(cal[key] as number).toFixed(step < 1 ? 2 : 0)}
        {unit}
      </span>
    </div>
  );
  return (
    <Panel title="06 // PERSPECTIVE CALIBRATION" right={`${mpp.toFixed(4)} m/px`}>
      <div className="space-y-1.5">
        {row("CAMERA HEIGHT", "cameraHeightM", 3, 80, 1, "m")}
        {row("ROAD WIDTH", "roadWidthM", 2, 40, 0.5, "m")}
        {row("ROAD SPAN", "roadSpanFrac", 0.2, 1, 0.01, "×W")}
        {row("LENS FOV", "fovDeg", 40, 120, 1, "°")}
        {row("TILT OFF-NADIR", "tiltDeg", 0, 70, 1, "°")}
        <div className="pt-1 text-[8px] leading-relaxed text-[#00ff41]/45">
          GSD model: mpp = √(2·H·tan(FOV/2)/W · roadWidth/spanPx). Speed = |Kalman velocity| × mpp ×
          perspective-gain × 3.6.
        </div>
      </div>
    </Panel>
  );
}

/* ------------------------------ PROFILE CARD ------------------------------ */
export function ProfileCard({ target }: { target: TargetSnapshot }) {
  return (
    <motion.div
      initial={{ opacity: 0, scale: 0.95 }}
      animate={{ opacity: 1, scale: 1 }}
      className="pointer-events-none absolute z-[6] w-64 border border-cyan-400/70 bg-black/92 p-2 text-[10px] shadow-[0_0_28px_rgba(0,255,255,0.35)]"
      style={{
        left: `min(calc(100% - 17rem), ${(target.box.x + target.box.w) * 100}%)`,
        top: `min(calc(100% - 15rem), ${target.box.y * 100}%)`,
      }}
    >
      <div className="mb-1 flex items-center justify-between border-b border-cyan-400/30 pb-1">
        <span className="text-cyan-300 glow">{target.label}</span>
        <span className="text-[8px] text-[#00ff41]/60">
          CONF {(target.confidence * 100).toFixed(0)}%
        </span>
      </div>
      <Row k="SPEED" v={`${target.speedKmh.toFixed(1)} km/h`} />
      <Row k="HEADING" v={target.heading} />
      <Row k="POSTURE" v={target.posture} />
      <Row k="DWELL" v={`${(target.dwellMs / 1000).toFixed(1)} s`} />
      <Row k="SLANT RANGE" v={`${target.distanceM} m`} />
      <Row k="AGE BAND" v={target.ageRange} />
      <Row
        k="GENDER EST"
        v={`${target.gender} (${Math.round(target.genderConfidence * 100)}%)`}
      />
      <Row k="CLOTHING" v={target.clothing.name} swatch={target.clothing.hex} />
      <Row k="ACTIVITY" v={target.activity.join(" / ") || "NONE"} />
      {target.face ? (
        <>
          <Row
            k="HEAD POSE"
            v={`Y${target.face.yaw}° P${target.face.pitch}° R${target.face.roll}°`}
          />
          <Row k="EYES OPEN" v={`${Math.round(target.face.eyesOpen * 100)}%`} />
          <div className="mt-1 border-t border-cyan-400/20 pt-1">
            {MOOD_LIST.map((m) => (
              <div key={m} className="flex items-center gap-1">
                <span className="w-14 text-[8px] text-[#00ff41]/60">{m.toUpperCase()}</span>
                <div className="h-1 flex-1 bg-white/10">
                  <div
                    className="h-1"
                    style={{
                      width: `${(target.face!.moodVector[m] * 100).toFixed(0)}%`,
                      background: MOOD_COLORS[m],
                    }}
                  />
                </div>
                <span className="w-7 text-right text-[8px]">
                  {(target.face!.moodVector[m] * 100).toFixed(0)}%
                </span>
              </div>
            ))}
          </div>
        </>
      ) : (
        <div className="mt-1 text-[9px] text-amber-400/80">FACE GEOMETRY NOT RESOLVED</div>
      )}
      <div className="mt-1 border-t border-cyan-400/20 pt-1 text-[8px] text-[#00ff41]/40">
        ANONYMOUS ANALYTICS ONLY — NO IDENTITY MATCHING
      </div>
    </motion.div>
  );
}

function Row({ k, v, swatch }: { k: string; v: string; swatch?: string }) {
  return (
    <div className="flex justify-between gap-2">
      <span className="text-[#00ff41]/50">{k}</span>
      <span className="flex items-center gap-1 text-[#00ff41]">
        {swatch && (
          <span className="inline-block h-2 w-2 border border-white/30" style={{ background: swatch }} />
        )}
        {v}
      </span>
    </div>
  );
}

/* ------------------------------ QR BEACON ------------------------------ */
export function QrBeacon({ roomId, connected }: { roomId: string; connected: boolean }) {
  const [url, setUrl] = useState("");
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const link = `${window.location.origin}/drone?room=${roomId}`;
    setUrl(link);
    void (async () => {
      try {
        const QR = (await import("qrcode")).default;
        if (canvasRef.current) {
          await QR.toCanvas(canvasRef.current, link, {
            width: 210,
            margin: 1,
            color: { dark: "#00ff41ff", light: "#050505ff" },
            errorCorrectionLevel: "M",
          });
        }
      } catch (e) {
        // Never let a QR failure become an unhandled rejection — the panel
        // still shows the room code and the copyable link.
        console.warn("Argus beacon-QR unavailable:", e);
      }
    })();
  }, [roomId]);

  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
      <div className="text-xs tracking-[0.3em] text-cyan-300/80 blink">
        {connected ? "OPTIC LINKED" : "AWAITING DRONE-EYE UPLINK"}
      </div>
      <div className="relative border border-[#00ff41]/60 p-2 shadow-[0_0_30px_rgba(0,255,65,0.25)]">
        <canvas ref={canvasRef} />
        <div className="sweep" />
      </div>
      <div className="text-lg tracking-[0.4em] glow">{roomId}</div>
      <p className="max-w-md text-[11px] leading-relaxed text-[#00ff41]/65">
        Scan with the phone that will act as the aerial optic, or open{" "}
        <span className="text-cyan-300">{url}</span> on it. Mount the device at ~20 m facing the
        road. Video <span className="text-cyan-300">and microphone audio</span> travel
        device-to-device over encrypted WebRTC — never through a server. Allow{" "}
        <span className="text-amber-400">camera + microphone</span> on the phone; the operator can
        then key the <span className="text-amber-400">walkie</span> to speak out of its speaker.
      </p>
    </div>
  );
}
