"use client";

import { useEffect, useRef } from "react";

/**
 * A matrix "digital rain" strip that fills its PARENT element (not the whole
 * window), so it can sit as a dedicated column beside the live optic inside the
 * broadcast frame. Glyphs fall top→bottom; the column is sized via ResizeObserver
 * so it tracks the feed box exactly.
 */
export default function SideMatrix({ opacity = 0.6 }: { opacity?: number }) {
  const ref = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let raf = 0;
    let cols = 0;
    let drops: number[] = [];
    const glyphs = "アイウエオカキクケコサシスセソﾊﾋﾌﾍﾎ0123456789ARGUS<>=+*#";
    const size = 12;

    const resize = () => {
      const p = canvas.parentElement;
      if (!p) return;
      canvas.width = p.clientWidth;
      canvas.height = p.clientHeight;
      cols = Math.max(1, Math.ceil(canvas.width / size));
      drops = new Array(cols).fill(0).map(() => Math.random() * -40);
    };
    resize();
    const ro =
      typeof ResizeObserver !== "undefined" && canvas.parentElement
        ? new ResizeObserver(resize)
        : null;
    if (ro && canvas.parentElement) ro.observe(canvas.parentElement);

    let last = 0;
    const draw = (t: number) => {
      raf = requestAnimationFrame(draw);
      if (t - last < 60) return; // ~16fps is plenty for a background strip
      last = t;
      if (document.hidden) return;
      const W = canvas.width;
      const H = canvas.height;
      if (!W || !H) return;
      // Heavier black wash per frame → trails fade faster → the overall
      // canvas reads dimmer (less bright-green accumulation).
      ctx.fillStyle = "rgba(0,0,0,0.42)";
      ctx.fillRect(0, 0, W, H);
      ctx.font = `${size}px monospace`;
      for (let i = 0; i < cols; i++) {
        const ch = glyphs[Math.floor(Math.random() * glyphs.length)];
        const y = drops[i] * size;
        // Dim glyphs (alpha ~0.42) so the rain reads as a subtle backdrop,
        // not a bright green wash.
        ctx.fillStyle = Math.random() > 0.97 ? "rgba(190,255,210,0.55)" : "rgba(0,255,65,0.42)";
        ctx.fillText(ch, i * size, y);
        if (y > H && Math.random() > 0.975) drops[i] = 0;
        drops[i]++;
      }
    };
    raf = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(raf);
      ro?.disconnect();
    };
  }, []);

  return (
    <canvas
      ref={ref}
      aria-hidden
      className="pointer-events-none h-full w-full"
      style={{ opacity }}
    />
  );
}
