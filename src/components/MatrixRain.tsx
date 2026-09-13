"use client";

import { useEffect, useRef } from "react";

export default function MatrixRain({ opacity = 0.12 }: { opacity?: number }) {
  const ref = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let raf = 0;
    let cols = 0;
    let drops: number[] = [];
    const glyphs = "アイウエオカキクケコサシスセソﾊﾋﾌﾍﾎ0123456789ARGUS<>/\\|=+*";
    const size = 14;

    const resize = () => {
      canvas.width = window.innerWidth;
      canvas.height = window.innerHeight;
      cols = Math.ceil(canvas.width / size);
      drops = new Array(cols).fill(0).map(() => Math.random() * -80);
    };
    resize();
    window.addEventListener("resize", resize);

    let last = 0;
    const draw = (t: number) => {
      raf = requestAnimationFrame(draw);
      // This is a 12%-opacity decorative backdrop; ~14fps is indistinguishable
      // from 18fps but leaves noticeably more main-thread headroom for the
      // live video, the HUD and inference handoff.
      if (t - last < 72) return;
      last = t;
      // Don't burn a full-screen repaint on a backgrounded tab.
      if (document.hidden) return;
      ctx.fillStyle = "rgba(5,5,5,0.14)";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.font = `${size}px monospace`;
      for (let i = 0; i < cols; i++) {
        const ch = glyphs[Math.floor(Math.random() * glyphs.length)];
        const y = drops[i] * size;
        ctx.fillStyle = Math.random() > 0.985 ? "#ccffdd" : "#00ff41";
        ctx.fillText(ch, i * size, y);
        if (y > canvas.height && Math.random() > 0.975) drops[i] = 0;
        drops[i]++;
      }
    };
    raf = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", resize);
    };
  }, []);

  return (
    <canvas
      ref={ref}
      aria-hidden
      className="pointer-events-none fixed inset-0 z-0"
      style={{ opacity }}
    />
  );
}
