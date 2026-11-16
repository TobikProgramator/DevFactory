import type { Metadata } from "next";
import { JetBrains_Mono, Manrope, Space_Grotesk } from "next/font/google";

import { AppShell } from "@/components/app-shell";
import { PREPAINT_SCRIPT } from "@/lib/prefs";

import "./globals.css";

// Manrope for the interface, Space Grotesk for headings, JetBrains Mono for ids, models, paths and other metadata.
const sans = Manrope({ subsets: ["latin"], weight: ["400", "500", "600", "700"], variable: "--font-sans" });
const display = Space_Grotesk({ subsets: ["latin"], weight: ["500", "600", "700"], variable: "--font-display" });
const mono = JetBrains_Mono({ subsets: ["latin"], weight: ["400", "500", "600"], variable: "--font-mono" });

export const metadata: Metadata = {
  title: "DevFactory",
  description: "Autonomous AI software development company",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" data-theme="dark" className={`${sans.variable} ${display.variable} ${mono.variable}`} suppressHydrationWarning>
      <head>
        {/* Applies the cached theme, accent, density and motion before first paint, so there is no flash. */}
        <script dangerouslySetInnerHTML={{ __html: PREPAINT_SCRIPT }} />
      </head>
      <body className="font-sans text-base">
        <AppShell>{children}</AppShell>
      </body>
    </html>
  );
}
