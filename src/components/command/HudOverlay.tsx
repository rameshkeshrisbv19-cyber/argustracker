"use client";

import { useEffect, useRef } from "react";
import type { RefObject } from "react";
import type { FaceInfo, TargetSnapshot } from "@/lib/types";
import { MOOD_COLORS } from "@/lib/emotion";

type Props = {
  canvasRef: RefObject<HTMLCanvasElement | null>;
  videoRef: RefObject<HTMLVideoElement | null>;
  targetsRef: RefObject<TargetSnapshot[]>;
  showTrails: boolean;
  showFaces: boolean;
  showObjects: boolean;
  objectsRef: RefObject<{ label: string; box: { x: number; y: number; w: number; h: number }; score: number }[]>;
  /**
   * Every face found this frame (normalised boxes), independent of person
   * tracks. When supplied, a face box is drawn for EVERY detected face — even a
   * lone close-up with no body — instead of only faces matched to a target.
   */
  facesRef?: RefObject<FaceInfo[]>;
  onHover: (t: TargetSnapshot | null) => void;
  /**
   * Draw the decorative frame furniture (the four corner reticle brackets
   * around the panel edge). In true fullscreen the operator wants ONLY the
   * recording plus the tracking — no extra lines — so this is turned off there.
   */
  showFrame?: boolean;
  /**
   * How the <video> underneath is fitted inside the panel.
   *  - "cover"   → object-fit: cover  (video fills the box, overflow is cropped)
   *  - "contain" → object-fit: contain (whole frame visible, letterbox bars)
   * The mapping below MUST match, or every bracket drifts off the subject.
   */
  fit?: "cover" | "contain";
  /**
   * Overlay refresh cap (fps). The dashboard feed uses the default 30; the
   * ALL CAMERAS grid passes a lower value because it mounts one overlay per
   * tile, so dozens of glowing canvases were repainting at 30fps each.
   */
  fps?: number;
};

const HEADING_ANGLE: Record<string, number> = {
  NORTH: -90,
  "NORTH-EAST": -45,
  EAST: 0,
  "SOUTH-EAST": 45,
  SOUTH: 90,
  "SOUTH-WEST": 135,
  WEST: 180,
  "NORTH-WEST": -135,
  STATIC: 0,
};

export default function HudOverlay({
  canvasRef,
  videoRef,
  targetsRef,
  showTrails,
  showFaces,
  showObjects,
  objectsRef,
  facesRef,
  onHover,
  showFrame = true,
  fit = "cover",
  fps = 30,
}: Props) {
  const mouse = useRef<{ x: number; y: number } | null>(null);
  const hoveredId = useRef<string | null>(null);
  const lastHoverPush = useRef(0);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    let raf = 0;

    const move = (e: MouseEvent) => {
      const r = canvas.getBoundingClientRect();
      mouse.current = { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
    };
    const leave = () => {
      mouse.current = null;
    };
    canvas.addEventListener("mousemove", move);
    canvas.addEventListener("mouseleave", leave);

    let last = 0;
    const minInterval = 1000 / Math.max(1, fps);
    const draw = (tFrame: number) => {
      raf = requestAnimationFrame(draw);
      // Every bracket box, trail and heading arrow is stroked with shadowBlur,
      // one of the most expensive 2D-canvas operations. There is one of these
      // overlays per camera tile in the ALL CAMERAS grid, so a full-rate redraw
      // on each of them was a large slice of the lag. Capping the refresh keeps
      // a HUD looking identical while cutting the cost (hardest on the grid).
      if (tFrame - last < minInterval) return;
      last = tFrame;
      const parent = canvas.parentElement;
      if (!parent) return;
      const W = parent.clientWidth;
      const H = parent.clientHeight;
      if (canvas.width !== W || canvas.height !== H) {
        canvas.width = W;
        canvas.height = H;
      }
      ctx.clearRect(0, 0, W, H);
      const t = performance.now();
      const targets = targetsRef.current ?? [];
      // Bound the per-frame cost so a crowded scene cannot saturate the main
      // thread (the "the tracking makes the site freeze" symptom). Past a dozen
      // targets the expensive glow is dropped entirely; past ~18 the per-target
      // stats panel is skipped. The boxes and labels still draw, so every target
      // stays visible — only the decorative extras degrade, never the tracking.
      const crowded = targets.length > 12;
      const glow = targets.length > 12 ? 0 : targets.length > 6 ? 0.45 : targets.length > 3 ? 0.7 : 1;
      const drawTrails = showTrails && !crowded;
      const drawStats = targets.length <= 18;

      // map normalised model coords -> the rect the video actually occupies
      const v = videoRef.current;
      const vw = v?.videoWidth || W;
      const vh = v?.videoHeight || H;
      // cover: scale up until the box is full (overflow is cropped).
      // contain: scale down until the whole frame fits (letterbox bars).
      const scale = fit === "cover" ? Math.max(W / vw, H / vh) : Math.min(W / vw, H / vh);
      const CW = vw * scale;
      const CH = vh * scale;
      const OX = (W - CW) / 2;
      const OY = (H - CH) / 2;
      const mx = (n: number) => OX + n * CW;
      const my = (n: number) => OY + n * CH;

      // --- frame furniture: corner reticle + centre crosshair ---
      // Hidden in true fullscreen, where the operator wants ONLY the
      // recording plus the tracking boxes — no extra lines.
      ctx.save();
      if (showFrame) {
        ctx.strokeStyle = "rgba(0,255,65,0.25)";
        ctx.lineWidth = 1;
        const m = 16;
        const arm = 26;
        const corners = [
          [m, m, 1, 1],
          [W - m, m, -1, 1],
          [m, H - m, 1, -1],
          [W - m, H - m, -1, -1],
        ];
        corners.forEach(([cx, cy, sx, sy]) => {
          ctx.beginPath();
          ctx.moveTo(cx, cy + sy * arm);
          ctx.lineTo(cx, cy);
          ctx.lineTo(cx + sx * arm, cy);
          ctx.stroke();
        });
        ctx.setLineDash([3, 6]);
        ctx.strokeStyle = "rgba(0,255,255,0.16)";
        ctx.beginPath();
        ctx.moveTo(W / 2, 0);
        ctx.lineTo(W / 2, H);
        ctx.moveTo(0, H / 2);
        ctx.lineTo(W, H / 2);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.restore();

      if (showObjects) {
        for (const o of objectsRef.current ?? []) {
          const x = mx(o.box.x);
          const y = my(o.box.y);
          ctx.strokeStyle = "rgba(255,179,0,0.55)";
          ctx.lineWidth = 1;
          ctx.setLineDash([4, 3]);
          ctx.strokeRect(x, y, o.box.w * CW, o.box.h * CH);
          ctx.setLineDash([]);
          ctx.fillStyle = "rgba(255,179,0,0.85)";
          ctx.font = "9px monospace";
          ctx.fillText(`${o.label.toUpperCase()} ${(o.score * 100) | 0}%`, x, y - 3);
        }
      }

      let hovered: TargetSnapshot | null = null;

      for (const tgt of targets) {
        const x = mx(tgt.box.x);
        const y = my(tgt.box.y);
        const w = tgt.box.w * CW;
        const h = tgt.box.h * CH;
        const mrx = mouse.current ? (mouse.current.x * W - OX) / CW : -1;
        const mry = mouse.current ? (mouse.current.y * H - OY) / CH : -1;
        const isHover =
          !!mouse.current &&
          mrx > tgt.box.x &&
          mrx < tgt.box.x + tgt.box.w &&
          mry > tgt.box.y &&
          mry < tgt.box.y + tgt.box.h;
        if (isHover) hovered = tgt;

        const threat = tgt.threat;
        const base =
          threat > 0.6 ? "#ff2d55" : threat > 0.3 ? "#ffb300" : isHover ? "#00ffff" : "#00ff41";

        // trail
        if (drawTrails && tgt.trail.length > 2) {
          ctx.beginPath();
          tgt.trail.forEach((p, i) => {
            const px = mx(p.x);
            const py = my(p.y);
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          });
          ctx.strokeStyle = "rgba(0,255,255,0.5)";
          ctx.lineWidth = 1.4;
          ctx.shadowColor = "rgba(0,255,255,0.7)";
          ctx.shadowBlur = 5 * glow;
          ctx.stroke();
          ctx.shadowBlur = 0;
        }

        // glow bracket box
        ctx.save();
        ctx.strokeStyle = base;
        ctx.shadowColor = base;
        ctx.shadowBlur = (isHover ? 14 : 8) * glow;
        ctx.lineWidth = isHover ? 2 : 1.4;
        const c = Math.min(w, h) * 0.28 + 6;
        const pts: [number, number, number, number][] = [
          [x, y, 1, 1],
          [x + w, y, -1, 1],
          [x, y + h, 1, -1],
          [x + w, y + h, -1, -1],
        ];
        pts.forEach(([cx, cy, sx, sy]) => {
          ctx.beginPath();
          ctx.moveTo(cx, cy + sy * c);
          ctx.lineTo(cx, cy);
          ctx.lineTo(cx + sx * c, cy);
          ctx.stroke();
        });
        ctx.globalAlpha = 0.28;
        ctx.setLineDash([2, 4]);
        ctx.lineWidth = 1;
        ctx.strokeRect(x, y, w, h);
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;

        // scanning bar inside box
        const scanY = y + ((t / 12 + tgt.id.charCodeAt(1) * 30) % Math.max(10, h));
        ctx.globalAlpha = 0.35;
        ctx.beginPath();
        ctx.moveTo(x, scanY);
        ctx.lineTo(x + w, scanY);
        ctx.stroke();
        ctx.globalAlpha = 1;
        ctx.restore();

        // label chip
        ctx.font = "bold 11px monospace";
        const label = `${tgt.label}`;
        const tw = ctx.measureText(label).width + 10;
        ctx.fillStyle = "rgba(0,0,0,0.78)";
        ctx.fillRect(x, y - 16, tw, 14);
        ctx.fillStyle = base;
        ctx.fillText(label, x + 5, y - 5);

        // stats under box
        if (drawStats) {
          ctx.font = "10px monospace";
          ctx.fillStyle = "rgba(0,0,0,0.7)";
          const lines = [
            `SPD ${tgt.speedKmh.toFixed(1)} km/h`,
            `${tgt.posture} • ${tgt.heading}`,
            tgt.face ? `${tgt.face.mood.toUpperCase()} ${(tgt.face.moodConfidence * 100) | 0}%` : "FACE: N/A",
          ];
          const bw = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 8;
          ctx.fillRect(x, y + h + 2, bw, lines.length * 12 + 4);
          lines.forEach((l, i) => {
            ctx.fillStyle = i === 2 && tgt.face ? MOOD_COLORS[tgt.face.mood] : base;
            ctx.fillText(l, x + 4, y + h + 14 + i * 12);
          });
        }

        // face box — only when the HUD is NOT fed a standalone face list (then
        // the dedicated pass below draws every face, associated or not).
        if (showFaces && tgt.face && !facesRef) {
          const fx = mx(tgt.face.box.x);
          const fy = my(tgt.face.box.y);
          const fw = tgt.face.box.w * CW;
          const fh = tgt.face.box.h * CH;
          ctx.strokeStyle = MOOD_COLORS[tgt.face.mood];
          ctx.shadowColor = MOOD_COLORS[tgt.face.mood];
          ctx.shadowBlur = 6 * glow;
          ctx.lineWidth = 1;
          ctx.strokeRect(fx, fy, fw, fh);
          ctx.shadowBlur = 0;
          ctx.font = "9px monospace";
          ctx.fillStyle = MOOD_COLORS[tgt.face.mood];
          ctx.fillText(`FACE ${(tgt.face.confidence * 100) | 0}%`, fx, fy - 3);
          // confidence bar
          ctx.fillStyle = "rgba(0,0,0,0.6)";
          ctx.fillRect(fx, fy + fh + 2, fw, 3);
          ctx.fillStyle = MOOD_COLORS[tgt.face.mood];
          ctx.fillRect(fx, fy + fh + 2, fw * tgt.face.moodConfidence, 3);
        }

        // direction arrow
        if (tgt.heading !== "STATIC") {
          const ang = (HEADING_ANGLE[tgt.heading] * Math.PI) / 180;
          const cx = x + w / 2;
          const cy = y + h / 2;
          const len = 26 + Math.min(34, tgt.speedKmh * 5);
          const ex = cx + Math.cos(ang) * len;
          const ey = cy + Math.sin(ang) * len;
          ctx.strokeStyle = "#00ffff";
          ctx.fillStyle = "#00ffff";
          ctx.shadowColor = "#00ffff";
          ctx.shadowBlur = 5 * glow;
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.lineTo(ex, ey);
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(ex, ey);
          ctx.lineTo(ex - Math.cos(ang - 0.4) * 8, ey - Math.sin(ang - 0.4) * 8);
          ctx.lineTo(ex - Math.cos(ang + 0.4) * 8, ey - Math.sin(ang + 0.4) * 8);
          ctx.closePath();
          ctx.fill();
          ctx.shadowBlur = 0;
        }
      }

      // ---- face boxes -------------------------------------------------------
      // Drawn from the frame's own face list, independent of whether a face was
      // matched to a person track — so a face ALWAYS gets a box, including a
      // lone close-up with no detected body.
      if (showFaces && facesRef?.current?.length) {
        for (const f of facesRef.current) {
          const fx = mx(f.box.x);
          const fy = my(f.box.y);
          const fw = f.box.w * CW;
          const fh = f.box.h * CH;
          const col = MOOD_COLORS[f.mood];
          ctx.strokeStyle = col;
          ctx.shadowColor = col;
          ctx.shadowBlur = 6 * glow;
          ctx.lineWidth = 1.4;
          ctx.strokeRect(fx, fy, fw, fh);
          ctx.shadowBlur = 0;
          // corner ticks
          const tick = Math.min(fw, fh) * 0.22;
          ctx.lineWidth = 2;
          const fc: [number, number, number, number][] = [
            [fx, fy, 1, 1],
            [fx + fw, fy, -1, 1],
            [fx, fy + fh, 1, -1],
            [fx + fw, fy + fh, -1, -1],
          ];
          fc.forEach(([cx, cy, sx, sy]) => {
            ctx.beginPath();
            ctx.moveTo(cx, cy + sy * tick);
            ctx.lineTo(cx, cy);
            ctx.lineTo(cx + sx * tick, cy);
            ctx.stroke();
          });
          // label chip
          ctx.font = "bold 9px monospace";
          const flabel = `FACE ${f.mood.toUpperCase()} ${(f.moodConfidence * 100) | 0}%`;
          const ftw = ctx.measureText(flabel).width + 8;
          ctx.fillStyle = "rgba(0,0,0,0.8)";
          ctx.fillRect(fx, fy - 13, ftw, 12);
          ctx.fillStyle = col;
          ctx.fillText(flabel, fx + 4, fy - 4);
          // confidence bar
          ctx.fillStyle = "rgba(0,0,0,0.6)";
          ctx.fillRect(fx, fy + fh + 2, fw, 3);
          ctx.fillStyle = col;
          ctx.fillRect(fx, fy + fh + 2, fw * f.confidence, 3);
        }
      }

      // HUD footer strip
      ctx.font = "10px monospace";
      ctx.fillStyle = "rgba(0,255,65,0.55)";
      ctx.fillText(`TARGETS LOCKED: ${targets.length}`, 22, H - 22);
      const stamp = new Date().toISOString().replace("T", " ").slice(0, 23);
      ctx.fillText(stamp, W - 190, H - 22);

      const hid = hovered?.id ?? null;
      if (hid !== hoveredId.current) {
        hoveredId.current = hid;
        lastHoverPush.current = t;
        onHover(hovered);
      } else if (hovered && t - lastHoverPush.current > 250) {
        lastHoverPush.current = t;
        onHover(hovered);
      }
    };
    raf = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(raf);
      canvas.removeEventListener("mousemove", move);
      canvas.removeEventListener("mouseleave", leave);
    };
  }, [canvasRef, videoRef, targetsRef, objectsRef, facesRef, showTrails, showFaces, showObjects, onHover, showFrame, fit, fps]);

  return <canvas ref={canvasRef} className="absolute inset-0 z-[3] h-full w-full" />;
}
