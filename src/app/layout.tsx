import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { Share_Tech_Mono, JetBrains_Mono } from "next/font/google";
import "./globals.css";

const shareTech = Share_Tech_Mono({
  weight: "400",
  subsets: ["latin"],
  variable: "--font-share-tech",
  display: "swap",
});

const jet = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-jet",
  display: "swap",
});

export const metadata: Metadata = {
  title: "ARGUS // Aerial Human Intelligence System",
  description:
    "Military-grade browser-native aerial surveillance HUD. WebRTC drone link, on-device TensorFlow.js human analytics, zero identity storage.",
};

export const viewport: Viewport = {
  themeColor: "#050505",
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${shareTech.variable} ${jet.variable}`}>
      {/* suppressHydrationWarning is scoped to THIS element's attributes/text.
          Some Chrome extensions inject marker attributes (e.g.
          __processed_<uuid>__="true") onto <body> before React hydrates, which
          React cannot patch up and reports as a hydration mismatch. We verified
          the app has no intrinsic SSR/client mismatch, so silence the warning
          here rather than masking a real bug in the tree below. */}
      <body
        className="bg-[#050505] text-[#00ff41] antialiased overflow-x-hidden"
        suppressHydrationWarning
      >
        {children}
      </body>
    </html>
  );
}
