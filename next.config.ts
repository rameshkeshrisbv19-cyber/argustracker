import type { NextConfig } from "next";
import path from "node:path";

const nextConfig: NextConfig = {
  // Build output is isolated in a dedicated dir so a full `next build` never
  // has to delete the large default `.next` cache (which trips sandbox
  // bulk-delete guards during finalization). Harmless and reversible.
  distDir: ".next-build",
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
