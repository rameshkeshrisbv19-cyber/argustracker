import type { NextConfig } from "next";
import path from "node:path";

const nextConfig: NextConfig = {
  // Standard Next.js build output directory (`.next`) — what Vercel and Netlify
  // expect out of the box. (An earlier revision used a custom distDir purely for
  // local sandbox reasons; the default is safer for hosting.)
  // Lock the Turbopack workspace root to this project so Next.js stops
  // inferring `C:\Users\rajio` (it finds a stray package-lock.json there)
  // and serving the app from a mismatched root.
  turbopack: {
    root: path.resolve("."),
  },
  // The dev server is reached via 127.0.0.1 (and the LAN IP shown in the
  // banner). Without listing those hosts here, Next.js 16 blocks the
  // dev-resource (HMR) requests as cross-origin and the client runtime
  // does not hydrate correctly.
  allowedDevOrigins: ["127.0.0.1", "localhost", "192.168.31.188"],
};

export default nextConfig;
